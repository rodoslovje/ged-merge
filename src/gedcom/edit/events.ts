import { todayGedcom } from "../chanCrea";
import { famEventNodesByTag, indiEventNodes } from "../eventTags";
import { childrenByTag, cloneNode, firstChild, nodeFingerprint, removeChildren } from "../node";
import { isPointer } from "../uri";
import { NOTE_TAGS } from "../builder";
import { SORT_DATE_TAGS } from "../sortDate";
import type { Family, GedNode, GeoCoord, Individual, NoteRef } from "../types";
import { reconcilePlaceForm, setPlaceCoord } from "./geo";
import {
  ADDR_CHILD_ORDER, AGE_CHILD_ORDER, EDITABLE_LINK_TAGS, EVENT_CHILD_ORDER, EVENT_LINK_TAG, FAM_CHILD_ORDER,
  getOrCreateChild, INDI_CHILD_ORDER, insertOrdered, markEventTouched, setOrRemoveValue,
} from "./shared";
import { ADDRESS_PART_TAGS, type AddressParts } from "../address";
import { applyNoteRefs, removeNoteRecordIfOrphaned, setSharedNoteText, type SharedNoteCtx } from "./notes";
import { attachSourceCitation, linkPageMedia, type NewCitation } from "./sources";

export interface EventFieldUpdate {
  /** New direct value on the event line (e.g. occupation text), or `""` to remove. */
  value?: string;
  /** New SDATE (sort date) value, or `""` to remove it. Omit to leave unchanged. */
  sortDate?: string;
  /** The tag a *new* sort date is written with — the file's own dialect (see
   *  `sortDateTag`). An existing line keeps its tag. */
  sortDateTag?: "SDATE" | "_SDATE";
  /** New DATE value, or `""` to remove the date. Omit to leave unchanged. */
  date?: string;
  /** New TIME under the DATE (`14:30`), or `""` to remove it. Omit to leave
   *  unchanged — only the event row, whose date field carries the time, sets
   *  it; every other writer of a date leaves an existing time alone. */
  time?: string;
  /** The line a time is written on — the target's (see `eventTimeTag`): 7.0's
   *  `TIME`, 5.5.1's `_TIME`. A time on the other one is moved to it. */
  timeTag?: "TIME" | "_TIME";
  /** New PLAC value, or `""` to remove the place. Omit to leave unchanged. */
  place?: string;
  /** `PLAC`.`FORM` naming the jurisdiction level of each part of `place`. Set
   *  only where the levels are actually known: a place completed from a
   *  register, whose chain the app composed itself, or one the file already
   *  labels elsewhere under this very name. A place invented by typing gets
   *  none — its parts can be counted but not identified. See
   *  {@link reconcilePlaceForm} for what happens to a FORM already there. */
  placeForm?: string;
  /** New ADDR value, or `""` to remove the address. Omit to leave unchanged. */
  address?: string;
  /** Every note on the event, replacing the ones it has — pointer notes keep
   *  their pointer (their text edit goes into the shared record) and each
   *  carries its own private flag, exactly as a record's notes do. Takes
   *  precedence over `note`; needs a `SharedNoteCtx` to work with. */
  noteRefs?: NoteRef[];
  /** Coordinates for this event's place (standard `PLAC`.`MAP`), or `null` to
   *  remove them. Omit to leave unchanged. Per event, because the same place
   *  value may be coordinated on one event and not another — and, once an
   *  address is resolved, at the house rather than the settlement. */
  coord?: GeoCoord | null;
  /** GOV id of the place, written as the GEDCOM-L `PLAC._GOV` beside the
   *  coordinate. Only read together with a `coord` — it identifies the place
   *  that coordinate came from. */
  govId?: string;
  /** New NOTE value, or `""` to remove the first inline note. Omit to leave unchanged. */
  note?: string;
  /** New AGNC value (recording agency, e.g. parish), or `""` to remove it. Omit to leave unchanged. */
  agency?: string;
  /** New TYPE value (event sub-type, e.g. "religious"), or `""` to remove it. Omit to leave unchanged. */
  type?: string;
  /** New CAUS value (cause, e.g. of death), or `""` to remove it. Omit to leave unchanged. */
  cause?: string;
  /** New TEMP value (an LDS ordinance's temple), or `""` to remove it. Omit to leave unchanged. */
  temple?: string;
  /** New STAT value (an LDS ordinance's status), or `""` to remove it — see
   *  {@link applyOrdinanceStatus} for the date the status line carries. Omit
   *  to leave unchanged. */
  status?: string;
  /** The address's labelled lines (`ADDR` → `ADR1`…`CTRY`): each key given is
   *  set, or removed when `""`; the ADDR's own line and every key not given
   *  are left alone, so a file that writes only the line keeps writing only
   *  the line. */
  addressParts?: AddressParts;
  /** The first `PHON` / `EMAIL` / `FAX` beside the address, or `""` to remove
   *  it. Any further ones the event carries stay. */
  phone?: string;
  email?: string;
  fax?: string;
  /** New `AGE` value — already in the file's grammar (see `writeAgeValue`) —
   *  or `""` to remove it. A PHRASE the old value carried goes with it. */
  age?: string;
  /** A 7.0 `PHRASE` for the new `age` (a keyword's words: "Child"). */
  agePhrase?: string;
  /** A family event's spouse ages (`HUSB`/`WIFE` → `AGE`), or `""` to remove. */
  husbandAge?: string;
  wifeAge?: string;
  /** New set of links, replacing all existing ones. `[]` removes them all. */
  links?: string[];
  /** Attach a new `SOUR` citation pointer (with its optional `PAGE`/`QUAY`) —
   * the `SOUR` (and `OBJE`) records themselves must already exist in the
   * dataset. `pageObjeXref` additionally links the cited page's image on the
   * event beside the citation (the "on events" page-media style). */
  addSource?: NewCitation & { pageObjeXref?: string };
}

function setLinks(event: GedNode, links: string[]): void {
  // Remove every link-bearing tag, not only the WWW we write: an event-level
  // URL/_URL/_LINK/_WEBTAG shows as a link, so "remove" must really remove it
  // (and replacing must not leave the original beside the new WWW copy).
  removeChildren(event, EDITABLE_LINK_TAGS);
  for (const link of links) {
    const trimmed = link.trim();
    if (!trimmed) continue;
    insertOrdered(
      event,
      { level: event.level + 1, tag: EVENT_LINK_TAG, value: trimmed, children: [] },
      EVENT_CHILD_ORDER,
    );
  }
}

/**
 * Apply the single-note field of an event update — the one an editor with one
 * note box sends. It addresses the event's *first* note and leaves any others
 * where they are: `setOrRemoveValue` keeps one node per tag, so routing a note
 * through it deleted every sibling note as collateral of editing the first.
 *
 * When that first note is a pointer to a shared record (and a `SharedNoteCtx`
 * is given), the edit is applied inside the record — the pointer survives, and
 * removing the note releases the reference (deleting the record only once
 * nothing else uses it).
 */
function applyEventNote(eventNode: GedNode, note: string, notes?: SharedNoteCtx): void {
  // The same first note the builder reads into `event.note` — a 7.0 `SNOTE`
  // pointer included.
  const noteNode = firstChild(eventNode, NOTE_TAGS);
  const ptr = noteNode?.value?.trim();
  if (noteNode && ptr && isPointer(ptr) && notes) {
    if (!note.trim()) {
      const i = eventNode.children.indexOf(noteNode);
      if (i !== -1) eventNode.children.splice(i, 1);
      removeNoteRecordIfOrphaned(notes, ptr);
    } else {
      setSharedNoteText(notes, ptr, note);
    }
    return;
  }
  const trimmed = note.trim();
  if (!noteNode) {
    if (trimmed) insertOrdered(eventNode, { level: eventNode.level + 1, tag: "NOTE", value: trimmed, children: [] }, EVENT_CHILD_ORDER);
    return;
  }
  if (trimmed) {
    noteNode.value = trimmed;
    // Text written in place is an inline note, which only `NOTE` can carry.
    noteNode.tag = "NOTE";
    return;
  }
  const i = eventNode.children.indexOf(noteNode);
  if (i !== -1) eventNode.children.splice(i, 1);
}

/**
 * Set an LDS ordinance's status. Both standards give the `STAT` line the date
 * the status was set (`STAT`.`DATE`, required in 5.5.1 and 7.0 alike), so a
 * status that changes is dated today — it was set now — while one that stays
 * keeps the date it had. An empty status removes the line with its date.
 */
function applyOrdinanceStatus(eventNode: GedNode, status: string): void {
  const before = firstChild(eventNode, "STAT")?.value?.trim() ?? "";
  setOrRemoveValue(eventNode, "STAT", status, EVENT_CHILD_ORDER);
  const stat = firstChild(eventNode, "STAT");
  if (!stat || stat.value === before) return;
  setOrRemoveValue(stat, "DATE", todayGedcom(), ["DATE"]);
}

/** Remove one child node from its parent. */
function detach(parent: GedNode, child: GedNode): void {
  const i = parent.children.indexOf(child);
  if (i !== -1) parent.children.splice(i, 1);
}

/**
 * Set the ADDR's own line. An ADDR that carries labelled lines keeps them:
 * emptying its line empties the line, not the address — the lines still say
 * where the house is, and they were never on screen to be cleared with it.
 */
function setAddressLine(eventNode: GedNode, text: string): void {
  const addr = firstChild(eventNode, "ADDR");
  const hasParts = !!addr?.children.some((c) => c.tag !== "CONT");
  if (!addr || !hasParts) {
    setOrRemoveValue(eventNode, "ADDR", text, EVENT_CHILD_ORDER);
    return;
  }
  addr.value = text.trim() || undefined;
}

/** Write the ADDR's labelled lines, creating an ADDR with no line of its own
 *  when the event had none, and dropping one that ends up saying nothing. */
function setAddressParts(eventNode: GedNode, parts: AddressParts): void {
  let addr = firstChild(eventNode, "ADDR");
  for (const tag of ADDRESS_PART_TAGS) {
    const v = parts[tag];
    if (v === undefined) continue;
    if (!addr) {
      if (!v.trim()) continue;
      addr = getOrCreateChild(eventNode, "ADDR", EVENT_CHILD_ORDER);
    }
    setOrRemoveValue(addr, tag, v, ADDR_CHILD_ORDER);
  }
  if (addr && !addr.value?.trim() && addr.children.length === 0) detach(eventNode, addr);
}

/** Set (or remove) the first of an event's `tags` lines — a contact line may
 *  repeat, and the others are the file's, not this edit's. */
function setFirstValue(eventNode: GedNode, tag: string, value: string, tags: string[]): void {
  const existing = firstChild(eventNode, tags);
  const trimmed = value.trim();
  if (existing) {
    if (trimmed) existing.value = trimmed;
    else detach(eventNode, existing);
  } else if (trimmed) {
    insertOrdered(eventNode, { level: eventNode.level + 1, tag, value: trimmed, children: [] }, EVENT_CHILD_ORDER);
  }
}

/** Write an `AGE` line under `parent` (the event, or a family event's
 *  spouse). A PHRASE described the old value, so it is replaced, not kept. */
function writeAge(parent: GedNode, value: string, phrase: string | undefined, order: string[]): void {
  const trimmed = value.trim();
  if (!trimmed) {
    removeChildren(parent, "AGE");
    return;
  }
  const age = getOrCreateChild(parent, "AGE", order);
  if (age.value !== trimmed) {
    age.value = trimmed;
    removeChildren(age, "PHRASE");
  }
  if (phrase?.trim()) setOrRemoveValue(age, "PHRASE", phrase, AGE_CHILD_ORDER);
}

/** A family event's spouse age: `2 HUSB` / `3 AGE …`. The spouse line is the
 *  event's own pointer-less one, never the family's `1 HUSB @I1@`, and it goes
 *  when its age does (it says nothing else). */
function setSpouseAge(eventNode: GedNode, tag: "HUSB" | "WIFE", value: string): void {
  let spouse = eventNode.children.find((c) => c.tag === tag && !c.value?.trim());
  if (!spouse) {
    if (!value.trim()) return;
    spouse = { level: eventNode.level + 1, tag, children: [] };
    insertOrdered(eventNode, spouse, EVENT_CHILD_ORDER);
  }
  writeAge(spouse, value, undefined, ["AGE"]);
  if (spouse.children.length === 0) detach(eventNode, spouse);
}

/** Apply date/place/address/links to an existing event node; remove the node if it becomes empty. */
export function applyEventNodeUpdate(record: GedNode, eventNode: GedNode, update: EventFieldUpdate, notes?: SharedNoteCtx): void {
  if (update.value !== undefined) eventNode.value = update.value.trim() || undefined;
  if (update.date !== undefined) setOrRemoveValue(eventNode, "DATE", update.date, EVENT_CHILD_ORDER);
  if (update.time !== undefined) {
    // The time lives under the date and goes when the date does.
    const dateNode = firstChild(eventNode, "DATE");
    if (dateNode) {
      const tag = update.timeTag ?? "TIME";
      removeChildren(dateNode, tag === "TIME" ? "_TIME" : "TIME");
      setOrRemoveValue(dateNode, tag, update.time, ["TIME", "_TIME", "PHRASE"]);
    }
  }
  if (update.sortDate !== undefined) {
    const tag = firstChild(eventNode, SORT_DATE_TAGS)?.tag ?? update.sortDateTag ?? "SDATE";
    setOrRemoveValue(eventNode, tag, update.sortDate, EVENT_CHILD_ORDER);
  }
  const prevPlace =
    update.place !== undefined ? firstChild(eventNode, "PLAC")?.value : undefined;
  if (update.place !== undefined) setOrRemoveValue(eventNode, "PLAC", update.place, EVENT_CHILD_ORDER);
  if (update.place !== undefined || update.placeForm) {
    // Same rule as the coordinate below: the place has to exist to describe.
    const plac = eventNode.children.find((c) => c.tag === "PLAC" && c.value?.trim());
    if (plac) reconcilePlaceForm(plac, update.placeForm, prevPlace);
  }
  if (update.address !== undefined) setAddressLine(eventNode, update.address);
  if (update.addressParts) setAddressParts(eventNode, update.addressParts);
  for (const [key, tag] of [["phone", "PHON"], ["email", "EMAIL"], ["fax", "FAX"]] as const) {
    const v = update[key];
    if (v !== undefined) setFirstValue(eventNode, tag, v, tag === "EMAIL" ? ["EMAIL", "EMAI"] : [tag]);
  }
  if (update.age !== undefined) writeAge(eventNode, update.age, update.agePhrase, EVENT_CHILD_ORDER);
  if (update.husbandAge !== undefined) setSpouseAge(eventNode, "HUSB", update.husbandAge);
  if (update.wifeAge !== undefined) setSpouseAge(eventNode, "WIFE", update.wifeAge);
  if (update.coord !== undefined) {
    // The place has to exist to hang a MAP on; a coordinate with no place is
    // dropped rather than inventing a PLAC line.
    const plac = eventNode.children.find((c) => c.tag === "PLAC" && c.value?.trim());
    if (plac) {
      if (update.coord === null) removeChildren(plac, "MAP");
      else setPlaceCoord(plac, update.coord, update.govId);
    }
  }
  // The whole note list wins over the single-note field when both are sent:
  // an editor that shows every note speaks in `noteRefs`, and it already knows
  // what the first one says.
  if (update.noteRefs !== undefined && notes) {
    applyNoteRefs(notes, eventNode, update.noteRefs, EVENT_CHILD_ORDER);
  } else if (update.note !== undefined) {
    applyEventNote(eventNode, update.note, notes);
  }
  if (update.agency !== undefined) setOrRemoveValue(eventNode, "AGNC", update.agency, EVENT_CHILD_ORDER);
  if (update.type !== undefined) setOrRemoveValue(eventNode, "TYPE", update.type, EVENT_CHILD_ORDER);
  if (update.cause !== undefined) setOrRemoveValue(eventNode, "CAUS", update.cause, EVENT_CHILD_ORDER);
  if (update.temple !== undefined) setOrRemoveValue(eventNode, "TEMP", update.temple, EVENT_CHILD_ORDER);
  if (update.status !== undefined) applyOrdinanceStatus(eventNode, update.status);
  if (update.links !== undefined) setLinks(eventNode, update.links);
  if (update.addSource) {
    attachSourceCitation(eventNode, update.addSource.sourceXref, update.addSource.page, EVENT_CHILD_ORDER, update.addSource.quay);
    linkPageMedia(eventNode, update.addSource.pageObjeXref, EVENT_CHILD_ORDER);
  }
  if (eventNode.children.length === 0 && eventNode.value === undefined) {
    const i = record.children.indexOf(eventNode);
    if (i !== -1) record.children.splice(i, 1);
  }
}

/** Whether the update sets at least one non-blank field — i.e. applying it to
 *  a brand-new event node would leave the node non-empty. */
function eventUpdateHasContent(update: EventFieldUpdate): boolean {
  return (
    !!update.value?.trim() || !!update.date?.trim() || !!update.sortDate?.trim() || !!update.place?.trim() ||
    !!update.address?.trim() || !!update.note?.trim() || !!update.agency?.trim() ||
    !!update.type?.trim() || !!update.cause?.trim() || !!update.temple?.trim() || !!update.status?.trim() ||
    !!update.age?.trim() || !!update.husbandAge?.trim() || !!update.wifeAge?.trim() ||
    !!update.phone?.trim() || !!update.email?.trim() || !!update.fax?.trim() ||
    Object.values(update.addressParts ?? {}).some((v) => !!v?.trim()) ||
    !!update.links?.some((l) => l.trim()) || !!update.addSource
  );
}

/**
 * Update an event's date, place, address and/or links — finding (or
 * creating) the event subtree, e.g. `1 BIRT`/`1 MARR` with `2 DATE`/`2 PLAC`/
 * `2 ADDR`/`2 WWW` children. Fields set to `""`/`[]` remove the corresponding
 * lines; an event left with no children and no value is removed entirely.
 * `existing` is the event to update; when there is none, one is created.
 */
function setRecordEventField(
  record: GedNode, tag: string, update: EventFieldUpdate, order: string[], notes: SharedNoteCtx | undefined,
  existing: GedNode | undefined,
): GedNode | undefined {
  let event = existing;
  const isNewEvent = !event;
  if (!event) {
    if (!eventUpdateHasContent(update)) return undefined;
    event = { level: record.level + 1, tag, children: [] };
    insertOrdered(record, event, order);
  }
  applyEventNodeUpdate(record, event, update, notes);
  // `applyEventNodeUpdate` removes the node from `record.children` if the
  // update left it empty — don't hand back a now-detached node.
  if (!record.children.includes(event)) return undefined;
  markEventTouched(event, isNewEvent ? "new" : "changed");
  return event;
}

/** Update an individual event's date, place, address and/or links — see
 * `setRecordEventField`. Returns the event node touched (or created), or
 * `undefined` if there was nothing to set and no event already existed. */
export function setEventField(indi: Individual, tag: string, update: EventFieldUpdate, notes?: SharedNoteCtx): GedNode | undefined {
  return setRecordEventField(indi.raw, tag, update, INDI_CHILD_ORDER, notes, firstChild(indi.raw, tag));
}

/** Update an individual event at position `index` in `indi.events` (0-based). */
export function setEventFieldAtIndex(indi: Individual, index: number, update: EventFieldUpdate, notes?: SharedNoteCtx): void {
  const eventNodes = indiEventNodes(indi.raw);
  const eventNode = eventNodes[index];
  if (eventNode) {
    applyEventNodeUpdate(indi.raw, eventNode, update, notes);
    if (indi.raw.children.includes(eventNode)) markEventTouched(eventNode, "changed");
  }
}

/** Change the tag of an individual event at position `index` in `indi.events`
 * (e.g. turn an Occupation into an Education event) in place, keeping its
 * position among siblings — e.g. an imported file that orders events
 * chronologically rather than by `INDI_CHILD_ORDER` keeps that order, instead
 * of the retagged event jumping to its tag's canonical position. No-op if
 * the event doesn't exist or the tag is unchanged. */
export function changeEventTagAtIndex(indi: Individual, index: number, newTag: string): void {
  const eventNodes = indiEventNodes(indi.raw);
  const eventNode = eventNodes[index];
  if (!eventNode || eventNode.tag === newTag) return;
  eventNode.tag = newTag;
  markEventTouched(eventNode, "changed");
}

/** Remove an individual event at position `index` in `indi.events` (0-based). */
export function removeEventAtIndex(indi: Individual, index: number): void {
  const eventNodes = indiEventNodes(indi.raw);
  const eventNode = eventNodes[index];
  if (eventNode) {
    const i = indi.raw.children.indexOf(eventNode);
    if (i !== -1) indi.raw.children.splice(i, 1);
  }
}

/** Re-insert a previously-removed event at the end of same-tag events.
 * Uses the last same-tag node (just appended by addEventNode) so it is safe
 * even when multiple events share the same tag. */
export function restoreEvent(indi: Individual, tag: string, data: EventFieldUpdate): void {
  addEventNode(indi, tag);
  const sameTagNodes = indiEventNodes(indi.raw).filter((c) => c.tag === tag);
  const newNode = sameTagNodes[sameTagNodes.length - 1];
  if (newNode) {
    applyEventNodeUpdate(indi.raw, newNode, data);
    if (indi.raw.children.includes(newNode)) markEventTouched(newNode, "new");
  }
}

/** Materialize the first edit to an incoming-only ("extra") merge-preview
 * row into its own brand-new event node — unlike `setEventField`, this never
 * reuses an existing same-tag node. Two unresolved incoming events that share
 * a tag (e.g. two pending RESI rows) get edited independently, so editing one
 * can't silently overwrite the node just created for the other. Returns the
 * new node, or `undefined` if there was nothing to set. */
export function addEventField(indi: Individual, tag: string, update: EventFieldUpdate): GedNode | undefined {
  if (!eventUpdateHasContent(update)) return undefined;
  addEventNode(indi, tag);
  const sameTagNodes = childrenByTag(indi.raw, tag);
  const newNode = sameTagNodes[sameTagNodes.length - 1];
  applyEventNodeUpdate(indi.raw, newNode, update);
  if (!indi.raw.children.includes(newNode)) return undefined;
  markEventTouched(newNode, "new");
  return newNode;
}

/** Append a new empty event node for `tag` to an individual record, inserting
 * it after the last existing event of the same tag (or in canonical order). */
export function addEventNode(indi: Individual, tag: string): void {
  const same = childrenByTag(indi.raw, tag);
  const event: GedNode = { level: indi.raw.level + 1, tag, children: [] };
  markEventTouched(event, "new");
  // A sealing to parents names the family it seals to (`FAMC`, required by
  // the standard): the person's own birth family, when the file records one.
  if (tag === "SLGC" && indi.childOf[0]) {
    event.children.push({ level: event.level + 1, tag: "FAMC", value: indi.childOf[0], children: [] });
  }
  if (same.length > 0) {
    const lastIdx = indi.raw.children.indexOf(same[same.length - 1]);
    indi.raw.children.splice(lastIdx + 1, 0, event);
  } else {
    insertOrdered(indi.raw, event, INDI_CHILD_ORDER);
  }
}

/**
 * Why a record can't take a copy of `source` — `undefined` when it can.
 * `"duplicate"`: it already carries an identical event.
 */
export type CopyEventBlock = "duplicate";

function copyEventBlock(targetRaw: GedNode, source: GedNode): CopyEventBlock | undefined {
  const same = childrenByTag(targetRaw, source.tag);
  if (!same.length) return undefined;
  // `nodeFingerprint` ignores the audit marker, so an event already copied here
  // (and thus stamped "new") still reads as identical to its origin.
  const fp = nodeFingerprint(source);
  return same.some((c) => nodeFingerprint(c) === fp) ? "duplicate" : undefined;
}

/** Whether `indi` can take a copy of the individual event `source` — see `CopyEventBlock`. */
export function individualCopyBlock(indi: Individual, source: GedNode): CopyEventBlock | undefined {
  return copyEventBlock(indi.raw, source);
}

/** Whether `fam` can take a copy of the family event `source` — see `CopyEventBlock`. */
export function familyCopyBlock(fam: Family, source: GedNode): CopyEventBlock | undefined {
  return copyEventBlock(fam.raw, source);
}

/**
 * Copy a whole event subtree onto another record of the same kind — date,
 * place (with its coordinate), address, type, cause, notes, media and source
 * citations all come along, so a residence typed once can be handed to the
 * rest of the household. Pointer children (`SOUR`/`OBJE`/`NOTE` xrefs) stay
 * valid as-is: they address top-level records both records already share, and
 * both sides sit at the same level, so the clone needs no re-levelling.
 *
 * Refuses (returns `undefined`) whenever `copyEventBlock` says so, so copying
 * the same event twice can't stack duplicates.
 */
function copyRecordEvent(targetRaw: GedNode, source: GedNode, order: string[]): GedNode | undefined {
  if (copyEventBlock(targetRaw, source)) return undefined;
  const copy = cloneNode(source);
  copy.auditStamp = undefined;
  markEventTouched(copy, "new");
  const same = childrenByTag(targetRaw, copy.tag);
  if (same.length > 0) {
    targetRaw.children.splice(targetRaw.children.indexOf(same[same.length - 1]) + 1, 0, copy);
  } else {
    insertOrdered(targetRaw, copy, order);
  }
  return copy;
}

/** Copy an individual event onto another individual — see `copyRecordEvent`. */
export function copyEventToIndividual(indi: Individual, source: GedNode): GedNode | undefined {
  return copyRecordEvent(indi.raw, source, INDI_CHILD_ORDER);
}

/** Copy a family event onto another family — see `copyRecordEvent`. A
 * family that already has an event of this tag takes the copy beside it (a
 * civil and a church wedding), unless the two are identical. */
export function copyEventToFamily(fam: Family, source: GedNode): GedNode | undefined {
  return copyRecordEvent(fam.raw, source, FAM_CHILD_ORDER);
}

/** Update a family event's (e.g. `1 MARR`) date, place, address and/or
 * links — see `setRecordEventField`. `instance` picks which of the family's
 * events of `tag` (0-based, file order — the order of `fam.events`); one the
 * family doesn't have yet is created, after the last event of that tag. */
export function setFamilyEventField(fam: Family, tag: string, update: EventFieldUpdate, notes?: SharedNoteCtx, instance = 0): void {
  setRecordEventField(fam.raw, tag, update, FAM_CHILD_ORDER, notes, famEventNodesByTag(fam.raw, tag)[instance]);
}

/** Change a family event's tag (e.g. turn an Engagement into a Marriage) in
 * place, keeping its position among siblings (see `changeEventTagAtIndex`).
 * `instance` picks which event of `oldTag` (see `setFamilyEventField`). A
 * family may hold several events of one tag, so `newTag` being in use already
 * is no obstacle. No-op if the event doesn't exist or the tag is unchanged. */
export function changeFamilyEventTag(fam: Family, oldTag: string, newTag: string, instance = 0): void {
  if (oldTag === newTag) return;
  const eventNode = famEventNodesByTag(fam.raw, oldTag)[instance];
  if (!eventNode) return;
  eventNode.tag = newTag;
  markEventTouched(eventNode, "changed");
}

/** Append a new empty family event node for `tag` — after the family's last
 * event of that tag when it has one already (see `insertOrdered`). */
export function addFamilyEventNode(fam: Family, tag: string): void {
  const event: GedNode = { level: fam.raw.level + 1, tag, children: [] };
  markEventTouched(event, "new");
  insertOrdered(fam.raw, event, FAM_CHILD_ORDER);
}

/** Remove a family event (e.g. "ENGA", "SEPA", "DIV") — the `instance`-th of
 * its tag (see `setFamilyEventField`), not merely the first. */
export function removeFamilyEvent(fam: Family, tag: string, instance = 0): void {
  const node = famEventNodesByTag(fam.raw, tag)[instance];
  if (node) detach(fam.raw, node);
}
