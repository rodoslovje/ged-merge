import {
  bumpSourceCacheVersion,
  EDITABLE_LINK_TAGS,
  EVENT_CHILD_ORDER,
  EVENT_LINK_TAG,
  getMediaAndSourceCtx,
  getSourceLookup,
  INDI_CHILD_ORDER,
  insertGrouped,
  insertOrdered,
  insertRecords,
  markEventTouched,
  NAME_CHILD_ORDER,
  preferredFsIdTag,
  SOUR_TRAILING_TAGS,
  writeNameValue,
  type FsIdTag,
} from "../gedcom/edit";
import { buildObjeIndex, buildSourceIndex, findExistingSource, matchesPage, newSourceCitations, fullerSourceOf, sourceContentKey, type ObjeIndex } from "../gedcom/source";
import { detectPrivacyStyle, isPrivateNode, setPrivateFlag } from "../gedcom/private";
import { ALL_EVENT_TAGS, eventDisplayLabel, isChangeStampEvent, isOccurrenceFlag, SINGLE_EVENT_TAGS } from "../gedcom/eventTags";
import { allowsChild, eventTakesText } from "../tools/conformance/allows";
import { relaAsRole } from "../gedcom/assoc";
import { contactTagOf } from "../gedcom/address";
import type { Dataset, Family, GedcomVersion, GedNode, PersonName, SourceCitation } from "../gedcom/types";
import { childrenByTag, childText, cloneNode, firstChild, hasChild, nodeFingerprint, removeChildren } from "../gedcom/node";
import { relevel } from "../gedcom/mediaForm";
import { parseDate } from "../gedcom/date";
import { insertNegativeAssertion, negativeAssertionsOf, NO_TAGS } from "../gedcom/negative";
import { nodeSortDate, orderingDate } from "../gedcom/sortDate";
import { fsIdNode, isFsIdNode } from "../gedcom/exid";
import { TRANSLATION_TAGS } from "../gedcom/translation";
import { NOTE_TAGS } from "../gedcom/builder";
import { parseName } from "../gedcom/name";
import { isPointer, looksLikeUrl } from "../gedcom/uri";
import { linkKey } from "../normalize/links";
import { recognizeSourceUrl } from "../tools/sourceReshape";
import { writeVersionOf, type FormatOverrides } from "../normalize/formatOverrides";
import { conformingXref, xrefConforms } from "../gedcom/xrefShape";
import { lifespanAnchors, zoneSortKey } from "../review/fields";
import { defaultChoice, EVENT_TEXT_SUBS, type CandidateDecision, type FieldChoice, type FieldRow } from "../review/types";
import { incomingCitationPage, incomingPageObje, placeCitation, placeEventLink, placeRecordLink, type LinkPlacement, type PlacedLink } from "./linkPlacement";
import type { ChangeReport, CustomTagNode, FieldChange } from "./merge";

// The link-format detection lives with the placement rules that consume it;
// re-exported here so the merge and the duplicate-merge tool keep their import.
export { detectLinkFormat, linkPlacementFor, type LinkFormat, type LinkPlacement, type PlacedLink } from "./linkPlacement";

type Row = FieldRow;

/** The sub-fields an event row key can end in — the `<sub>` of a `TAG.<sub>`
 *  or `TAG.<n>.<sub>` key minted by `individualFieldRows`. */
const EVENT_SUB_FIELDS = [...EVENT_TEXT_SUBS, "sources", "assoc"] as const;
export type EventSubField = (typeof EVENT_SUB_FIELDS)[number];

function isEventSubField(sub: string | undefined): sub is EventSubField {
  return !!sub && (EVENT_SUB_FIELDS as readonly string[]).includes(sub);
}

/** An individual event row key, parsed into its typed parts. */
export interface ParsedEventRowKey {
  /** GEDCOM event tag ("BIRT", "RESI", …). */
  tag: string;
  /** Which sub-field of the event the row edits. */
  sub: EventSubField;
  /** Row-key prefix identifying the event instance ("BIRT", "RESI.0", …) —
   *  ties the row to its `.header` group in the save preview. */
  eventKey: string;
}

/** Parse an event row key ("BIRT.date", "RESI.0.place", …); undefined for
 *  non-event keys ("given", "father", "notes", …). */
export function parseEventRowKey(key: string): ParsedEventRowKey | undefined {
  const parts = key.split(".");
  // Multi-instance keys carry an output-order index in the middle: TAG.<n>.<sub>.
  const [tag, sub] = parts.length === 3 && /^\d+$/.test(parts[1])
    ? [parts[0], parts[2]]
    : parts.length === 2
      ? [parts[0], parts[1]]
      : [undefined, undefined];
  if (!tag || !isEventSubField(sub)) return undefined;
  return { tag, sub, eventKey: key.slice(0, -(sub.length + 1)) };
}

export interface EventSubEdit {
  sub: EventSubField;
  field: string;
  from: string;
  to: string;
  action: FieldChoice;
}

/** Map an event sub-field key suffix to its GEDCOM sub-tag. */
export const SUB_TAG: Record<string, string> = {
  type: "TYPE", date: "DATE", place: "PLAC", addr: "ADDR", note: "NOTE", agency: "AGNC", cause: "CAUS", temple: "TEMP", status: "STAT",
  // The stated age: the event's own, or a family event's spouse's — whose
  // whole `2 HUSB` / `3 AGE` structure is what is copied.
  age: "AGE", husbage: "HUSB", wifeage: "WIFE",
};

/** Translation key for a bare sub-field label (event name shown separately as the group header). */
export const SUB_LABEL_KEY: Record<string, string> = {
  value: "event.colValue",
  type: "event.colType",
  date: "event.colDate",
  place: "event.colPlace",
  addr: "event.colAddr",
  age: "event.colAge",
  husbage: "event.husbandAge",
  wifeage: "event.wifeAge",
  note: "event.colNote",
  agency: "event.colAgency",
  cause: "event.colCause",
  temple: "event.colTemple",
  status: "event.colStatus",
  assoc: "assoc.heading",
};

/** Order in which an event's changed sub-fields are joined into one preview line. */
export const SUB_JOIN_ORDER: readonly string[] = EVENT_TEXT_SUBS;

/** The event sub-fields that may legally repeat under one event, so "both" can
 *  genuinely append a second one. Everything else (TYPE, DATE, PLAC, ADDR,
 *  AGNC, CAUS, the line value) is {0:1} per event. */
const REPEATABLE_EVENT_SUBS = new Set<EventSubField>(["note", "sources", "assoc"]);

/** The choice to actually apply for an event sub-field: "both" on a
 *  single-cardinality sub means "replace" — a second DATE/PLAC under one event
 *  would be invalid GEDCOM, and overwriting while reporting "added" hid what
 *  really happened. Shared by the individual row loop and the family-event
 *  application in applyRelations. */
export function effectiveEventSubChoice(sub: EventSubField, choice: FieldChoice): FieldChoice {
  return choice === "both" && !REPEATABLE_EVENT_SUBS.has(sub) ? "incoming" : choice;
}

/** "Both" on the line value of an event a person may have many of (two
 *  occupations, two titles — a kajžar who later worked on the railway) keeps
 *  the main's event as it is and adds the incoming one beside it as an event
 *  of its own, every sub-field with it. Birth, death and burial happen once. */
function splitsEvent(parsed: ParsedEventRowKey): boolean {
  return parsed.sub === "value" && !SINGLE_EVENT_TAGS.has(parsed.tag);
}

/**
 * Whether "both" genuinely keeps both values for this row. False for the
 * single-cardinality fields (SEX, NICK, an event's TYPE/DATE/PLAC/… sub-tag or
 * line value — individual or family), where the engine treats "both" as
 * "incoming"; the review panels use this to offer only the choices that mean
 * what they say.
 */
export function rowCanKeepBoth(key: string): boolean {
  if (key === "sex" || key === "nickname") return false;
  const parsed = parseEventRowKey(key);
  if (parsed) return effectiveEventSubChoice(parsed.sub, "both") === "both" || splitsEvent(parsed);
  // Family event rows: fam.<incFamId>.<TAG>.<sub>.
  const parts = key.split(".");
  const famSub = key.startsWith("fam.") && parts.length >= 4 ? parts[parts.length - 1] : undefined;
  if (isEventSubField(famSub)) return effectiveEventSubChoice(famSub, "both") === "both";
  return true;
}

/**
 * Combines an event's changed sub-fields (date/value/place/addr/note/agency) into
 * one preview line — e.g. "Occupation: + šivilja v pokoju · 1998" — instead of a
 * separate "Date:"/"Occupation:" line each, matching the single-line look already
 * used when a whole event is added or removed as a unit. Falls back to one row per
 * sub-field when they don't share the same action (the user picked "incoming" for
 * one and "both"/"main" for another), since a single from/to pair can't represent that.
 */
export function combineEventEdits(recordId: string, group: string, entries: EventSubEdit[]): FieldChange[] {
  if (entries.length === 0) return [];
  if (entries.length === 1) {
    const e = entries[0];
    return [{ recordId, field: e.field, from: e.from, to: e.to, action: e.action, group, unedited: e.action === "incoming" }];
  }
  const action = entries[0].action;
  if (!entries.every((e) => e.action === action)) {
    return entries.map((e) => ({ recordId, field: e.field, from: e.from, to: e.to, action: e.action, group, unedited: e.action === "incoming" }));
  }
  const ordered = [...entries].sort((a, b) => SUB_JOIN_ORDER.indexOf(a.sub) - SUB_JOIN_ORDER.indexOf(b.sub));
  return [{
    recordId,
    field: group,
    from: ordered.map((e) => e.from).filter(Boolean).join(" · "),
    to: ordered.map((e) => e.to).filter(Boolean).join(" · "),
    action,
    group,
    unedited: action === "incoming",
  }];
}

/**
 * Whether `applyRows` may write this row's incoming value over the main's —
 * i.e. whether it is a scalar/event field this module owns. Relatives and
 * family rows are stitched structurally elsewhere and never overwrite, and an
 * event's link row is additive. The record-level "links" (Sources) row *is*
 * included: its "incoming" choice strips the main's SOUR citations, which is
 * exactly the destructive overwrite the edited-after-confirm gate exists to
 * stop — a citation added in Edit after confirming must not be silently
 * replaced at save time.
 *
 * Shared by `applyRows` and {@link snapshotMainValues} so the set of rows the
 * merge can overwrite is the same set the confirm-time snapshot records.
 *
 * A family's event, note and private rows (`fam.<id>.…`) are overwritable too
 * — `applyIndividualFamilies` holds them to the same gate — while its partner
 * and children rows only ever link people and stay out.
 */
export function isOverwritableRow(row: Row, handled: Set<string>): boolean {
  if (row.isGroupHeader || row.isEventHeader) return false;
  if (handled.has(row.key)) return false;
  if (row.key.endsWith(".links")) return false;
  if (row.key.startsWith("fam.") && (row.key.endsWith(".partner") || row.key.endsWith(".children"))) return false;
  return true;
}

/**
 * The main side's current value for every overwritable row, for stamping onto a
 * decision as it is confirmed (see `CandidateDecision.mainFields`).
 *
 * An event row is recorded under its incoming event (`"<tag>:<n>.<sub>"`), not
 * its row key, so the snapshot still finds it after Edit re-keys the rows.
 *
 * Empty values are omitted: a missing key and an empty string mean the same
 * thing here — the main had nothing in that field — so storing every blank row
 * would only bloat the persisted session.
 *
 * Callers must build `rows` the way the merge does (`individualFieldRows` with
 * the same dataset pair and no `showAge`), or the strings won't be comparable.
 */
export function snapshotMainValues(rows: Row[], handled: Set<string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    if (!isOverwritableRow(row, handled) || !row.main) continue;
    out[snapshotKey(row)] = row.main;
  }
  return out;
}

/**
 * The incoming event an event row belongs to, as `"<tag>:<compareIdx>"` (the
 * `rejectedEvents` form) — stable for the session, unlike the row's key, whose
 * shape (`TAG.<sub>` vs `TAG.<n>.<sub>`) and index follow the main's event count
 * and pairing. Undefined for non-event rows and main-only events.
 */
function rowEventAnchor(row: Row): string | undefined {
  const parsed = parseEventRowKey(row.key);
  if (!parsed || row.eventCompareIdx === undefined || row.eventCompareIdx < 0) return undefined;
  return `${parsed.tag}:${row.eventCompareIdx}`;
}

/** The key a row's main value is snapshotted under: anchored to its incoming
 *  event where it has one (see {@link rowEventAnchor}), else the row key. */
function snapshotKey(row: Row): string {
  const anchor = rowEventAnchor(row);
  return anchor ? `${anchor}.${parseEventRowKey(row.key)!.sub}` : row.key;
}

/** The snapshotted main value for a row; reads the plain row key too, which is
 *  how snapshots stamped before the anchored form held every row. */
function snapshotValue(row: Row, snap: Record<string, string>): string {
  const key = snapshotKey(row);
  return (key in snap ? snap[key] : snap[row.key]) ?? "";
}

/**
 * A decision's field choices keyed by the rows as they stand now: each choice
 * with an anchor (`CandidateDecision.fieldAnchors`) moves to the current row of
 * the same incoming event and sub-field — so an event added or removed in Edit,
 * which re-keys the rows, cannot detach a choice from the value it was made
 * for. A choice whose incoming event has no row any more is dropped (nothing is
 * left to apply it to); unanchored choices are kept as they are.
 */
export function currentFieldChoices(
  fields: Record<string, FieldChoice>,
  anchors: Record<string, string> | undefined,
  rows: Row[],
): Record<string, FieldChoice> {
  if (!anchors || Object.keys(anchors).length === 0) return fields;
  const keyNow = new Map<string, string>();
  for (const row of rows) {
    const anchor = rowEventAnchor(row);
    if (anchor) keyNow.set(`${anchor}.${parseEventRowKey(row.key)!.sub}`, row.key);
  }
  const kept: Record<string, FieldChoice> = {};
  const moved: Record<string, FieldChoice> = {};
  for (const [key, choice] of Object.entries(fields)) {
    const anchor = anchors[key];
    const sub = anchor ? parseEventRowKey(key)?.sub : undefined;
    if (!anchor || !sub) { kept[key] = choice; continue; }
    const now = keyNow.get(`${anchor}.${sub}`);
    if (now) moved[now] = choice;
  }
  return { ...kept, ...moved };
}

/**
 * Stamp a decision being saved as confirmed: the main's current value for every
 * row the merge could overwrite (`mainFields`, see {@link snapshotMainValues}),
 * and the incoming event every event-row choice was made for (`fieldAnchors`).
 *
 * A choice this update made or changed (it differs from `prev`) was made
 * against `rows`; every other choice keeps the event it was anchored to and is
 * moved onto that event's current row — so the stored keys always match the
 * rows the review shows at the time of the stamp.
 *
 * `rows` must be built the way the merge builds them (see `mergeDecisions`).
 */
export function stampConfirmedDecision(
  next: CandidateDecision,
  prev: CandidateDecision | undefined,
  rows: Row[],
  handled: Set<string>,
): CandidateDecision {
  const prevFields = prev?.fields ?? {};
  const prevAnchors = prev?.fieldAnchors ?? {};
  const fresh: Record<string, FieldChoice> = {};
  const earlier: Record<string, FieldChoice> = {};
  for (const [key, choice] of Object.entries(next.fields)) {
    if (prevFields[key] === choice && prevAnchors[key]) earlier[key] = choice;
    else fresh[key] = choice;
  }
  const fields = { ...currentFieldChoices(earlier, prevAnchors, rows), ...fresh };
  const anchorOf = new Map<string, string>();
  for (const row of rows) {
    const anchor = rowEventAnchor(row);
    if (anchor) anchorOf.set(row.key, anchor);
  }
  const fieldAnchors: Record<string, string> = {};
  for (const key of Object.keys(fields)) {
    const anchor = anchorOf.get(key);
    if (anchor) fieldAnchors[key] = anchor;
  }
  const stamped: CandidateDecision = { ...next, fields, mainFields: snapshotMainValues(rows, handled) };
  if (Object.keys(fieldAnchors).length) stamped.fieldAnchors = fieldAnchors;
  else delete stamped.fieldAnchors;
  return stamped;
}

export function applyRows(
  target: GedNode,
  incomingRecord: GedNode,
  recordId: string,
  rows: Row[],
  fields: Record<string, FieldChoice>,
  report: ChangeReport,
  touched: Set<string>,
  handled: Set<string>,
  t: (key: string, opts?: Record<string, unknown>) => string,
  placement: LinkPlacement,
  records: GedNode[],
  sourMap: SourXrefMap,
  /** The main's values when the match was confirmed — see `mainFields`. Absent
   *  for decisions confirmed before this was recorded, which keep the old
   *  behaviour (the incoming choice always wins). */
  mainAtConfirm?: Record<string, string>,
): void {
  // Map each event's row-key prefix (e.g. "BIRT", "BIRT.0") to its display
  // name, so date/place/note/source changes can be grouped under one header
  // in the save preview instead of repeating the event name on every line.
  const eventGroups = new Map<string, string>();
  // New main events created for an incoming-only event (eventMainIdx -1),
  // keyed by `${tag}:${eventCompareIdx}` — that pair uniquely identifies the
  // incoming event across this record's rows. Without this cache, each of a
  // new event's sub-fields (date/place/value/…) would create its own separate
  // node instead of all landing on the one node for that event.
  const newEventNodes = new Map<string, GedNode>();
  for (const row of rows) {
    if (row.isEventHeader) eventGroups.set(row.key.replace(/\.header$/, ""), row.label);
  }
  // Sub-field edits (date/value/place/addr/note/agency) for each event instance,
  // collected here instead of pushed straight to `report.changes` so they can be
  // combined into one preview line via `combineEventEdits` once the row loop ends.
  const eventEdits = new Map<string, EventSubEdit[]>();
  // The record-level "Sources" row's plain links, held back until the loop ends
  // — see the `row.key === "links"` branch.
  let pendingLinks: Row | undefined;
  // Paired events whose line value was kept "both" (see `splitsEvent`): the
  // incoming event is added as one of its own, so every row of it — agreeing
  // ones too — writes to that new event, and the main's is left alone.
  const splitEvents = new Set<string>();
  for (const row of rows) {
    const parsed = parseEventRowKey(row.key);
    if (parsed && splitsEvent(parsed) && fields[row.key] === "both" && (row.eventMainIdx ?? 0) >= 0
        && (row.state === "conflict" || row.state === "incoming-only")) {
      splitEvents.add(parsed.eventKey);
    }
  }
  for (const row of rows) {
    const parsed = parseEventRowKey(row.key);
    const split = !!parsed && splitEvents.has(parsed.eventKey);
    // Nothing on the incoming side to take, or the two already agree.
    if (row.state === "main-only" || (row.state === "agree" && !split)) continue;
    // Handled elsewhere (family spouses/children go through applyFamilyStructure).
    if (handled.has(row.key) || row.key.startsWith("fam.")) continue;
    let choice = split ? "both" : fields[row.key] ?? defaultChoice(row as never);
    if (choice === "main") continue;

    // "Both" on a field that can hold only one value (SEX, NICK, an event's
    // TYPE/DATE/PLAC/… sub-tag or line value) cannot keep two: writing a second
    // sub-node would be invalid GEDCOM, so it means "replace" — i.e. exactly
    // "incoming", held to the same edited-after-confirm gate below. Only the
    // genuinely repeatable rows (names, notes, sources, links, ids) append.
    if (choice === "both" && !split && !rowCanKeepBoth(row.key)) choice = "incoming";

    // An Edit-mode change made *after* this match was confirmed wins over the
    // incoming value: the field choice was made against a value the user has
    // since replaced, so honouring it would silently undo the later edit. Only
    // "incoming" is gated — a surviving "both" appends and destroys nothing.
    if (
      choice === "incoming" &&
      mainAtConfirm &&
      isOverwritableRow(row, handled) &&
      row.main !== snapshotValue(row, mainAtConfirm)
    ) {
      report.deferred.push({ recordId, field: row.label, reason: t("merge.reason.editedAfterConfirm") });
      continue;
    }

    if (row.key === "links") {
      // The record-level "Sources" row carries both SOUR citations and plain
      // link icons (same shape as an event's sources row), so apply each.
      if (applyRecordSources(target, incomingRecord, choice, INDI_CHILD_ORDER, sourMap, records, placement, report.customTags)) {
        report.changes.push({ recordId, field: row.label, from: "", to: "", action: choice, unedited: choice === "incoming", sources: newSourceCitations(row.mainSources, row.incomingSources) });
        touched.add(recordId);
      }
      // The links themselves wait until every row has been applied: one may
      // belong on an event this very merge is bringing in (a grave link on the
      // burial it documents), which does not exist yet at this point.
      pendingLinks = row;
      continue;
    }
    if (row.key.endsWith(".links")) {
      report.deferred.push({ recordId, field: row.label, reason: t("merge.reason.linkNotImplemented") });
      continue;
    }

    let applied = false;
    // What this row's own links became, when it carried any (see
    // `FieldRow.incomingRecordLinks`) — reported as citations, not addresses.
    const placedLinks: PlacedLink[] = [];
    if (row.key === "given" || row.key === "surname") {
      applied = applyNamePart(target, incomingRecord, row.key, choice, sourMap, report.customTags);
    } else if (isRecordField(row.key)) {
      applied = applyRecordField(target, incomingRecord, row.key, choice, sourMap, records, INDI_CHILD_ORDER, report.customTags, placement.overrides, placement.fsIdTag);
    } else if (row.isEventHeader && row.eventCompareIdx !== undefined && row.eventCompareIdx >= 0) {
      // An incoming event no field row brings (`1 DEAT Y`, see
      // `buildEventRows`); the lines under it follow as for any event the
      // merge creates.
      applied = applyBareEvent(target, incomingRecord, row.key.split(".")[0], row.eventCompareIdx, writeVersionOf(placement.overrides), INDI_CHILD_ORDER, newEventNodes);
    } else if (parsed) {
      const { tag, sub } = parsed;
      // The row's own true per-side array positions, not a position parsed
      // back out of `key` — that numeric suffix is an output-order index from
      // date/place pairing, not necessarily either side's real array index
      // once a tag has more than one instance (see `FieldRow.eventMainIdx`).
      const mainIdx = split ? -1 : row.eventMainIdx ?? 0;
      const compareIdx = row.eventCompareIdx ?? 0;
      if (sub === "value") {
        applied = applyEventValue(target, incomingRecord, tag, choice, mainIdx, compareIdx, writeVersionOf(placement.overrides), INDI_CHILD_ORDER, newEventNodes);
      } else if (sub === "sources") {
        applied = applyEventSources(target, incomingRecord, tag, choice, mainIdx, compareIdx, INDI_CHILD_ORDER, sourMap, records, placement, report.customTags, newEventNodes, row.incomingRecordLinks, placedLinks);
      } else if (sub === "assoc") {
        applied = applyEventAssociations(target, incomingRecord, tag, choice, mainIdx, compareIdx, INDI_CHILD_ORDER, sourMap, report.customTags, writeVersionOf(placement.overrides), newEventNodes);
      } else {
        // Places are already reshaped into the main's layout when the
        // incoming file was loaded, so the raw incoming node can be copied
        // directly like any other field.
        applied = applyEventSub(target, incomingRecord, tag, SUB_TAG[sub], choice, mainIdx, compareIdx, INDI_CHILD_ORDER, sourMap, report.customTags, newEventNodes);
      }
    }

    if (applied) {
      const group = parsed ? eventGroups.get(parsed.eventKey) : undefined;
      if (parsed && group && parsed.sub !== "sources") {
        let entries = eventEdits.get(parsed.eventKey);
        if (!entries) { entries = []; eventEdits.set(parsed.eventKey, entries); }
        entries.push({ sub: parsed.sub, field: row.label, from: row.main, to: row.incoming, action: choice });
      } else if (parsed?.sub === "sources") {
        // Render added citations as the same 📖/🔗 icons the main UI uses,
        // inline on the event's line — not as a separate "Source: …" text row.
        // A record-level link this row carried is reported as the citation it
        // became, beside them; one that stayed a plain link as itself.
        const cited = placedLinks.map((p) => p.citation).filter((c): c is SourceCitation => !!c);
        const plain = placedLinks.filter((p) => !p.citation).map((p) => p.url);
        report.changes.push({ recordId, field: row.label, from: "", to: "", action: choice, group, unedited: choice === "incoming", sources: [...newSourceCitations(row.mainSources, row.incomingSources), ...cited], links: plain.length ? plain : undefined });
      } else {
        const identity = row.key === "given" || row.key === "surname" || row.key === "sex";
        report.changes.push({ recordId, field: row.label, from: row.main, to: row.incoming, action: choice, group, unedited: choice === "incoming", identity: identity || undefined });
      }
      touched.add(recordId);
    }
  }
  for (const [eventKey, entries] of eventEdits) {
    report.changes.push(...combineEventEdits(recordId, eventGroups.get(eventKey)!, entries));
  }
  for (const [key, created] of newEventNodes) {
    carryUncoveredIncomingLines(created, incomingRecord, key, sourMap, placement, report.customTags);
  }
  if (pendingLinks) {
    const choice = fields[pendingLinks.key] ?? defaultChoice(pendingLinks as never);
    const placed = applyLinks(target, pendingLinks.incomingLinkIcons ?? [], pendingLinks.mainLinkIcons ?? [], placement, records, reservedXrefs(sourMap));
    for (const change of linkChanges(recordId, pendingLinks.label, choice, placed, eventGroups, t)) {
      report.changes.push(change);
      touched.add(recordId);
    }
  }
}

/**
 * The save-preview lines for the links a record took in. Links that stayed plain
 * keep the one 🔗 row they always had; a link that became a citation is reported
 * as that citation — under the event's header when it landed on one, so the
 * preview shows it exactly where the file now carries it.
 */
export function linkChanges(
  recordId: string,
  field: string,
  choice: FieldChoice,
  placed: PlacedLink[],
  eventGroups: Map<string, string>,
  t: (key: string, opts?: Record<string, unknown>) => string,
): FieldChange[] {
  const changes: FieldChange[] = [];
  const plain = placed.filter((p) => !p.citation).map((p) => p.url);
  if (plain.length) {
    changes.push({ recordId, field, from: "", to: "", action: choice, unedited: choice === "incoming", links: plain });
  }
  // One line per group of citations sharing a destination, so a record whose
  // links all documented the same burial reads as one burial row.
  const byGroup = new Map<string, { group?: string; citations: SourceCitation[] }>();
  for (const p of placed) {
    if (!p.citation) continue;
    const group = p.event ? eventLabelOf(p.event.tag, eventGroups, t) : undefined;
    const entry = byGroup.get(group ?? "");
    if (entry) entry.citations.push(p.citation);
    else byGroup.set(group ?? "", { group, citations: [p.citation] });
  }
  for (const { group, citations } of byGroup.values()) {
    changes.push({ recordId, field, from: "", to: "", action: choice, unedited: choice === "incoming", group, sources: citations });
  }
  return changes;
}

/** The preview's name for an event a citation moved onto — the header this
 *  record's own rows already built for it, else the plain event name. */
function eventLabelOf(
  tag: string,
  eventGroups: Map<string, string>,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  for (const [key, label] of eventGroups) {
    if (key === tag || key.startsWith(`${tag}.`)) return label;
  }
  return eventDisplayLabel(tag, t);
}

/**
 * Write each incoming link the main doesn't already have (by `linkKey`) into
 * the main record, and return what became of each — see `placeIncomingLink`
 * for the citation-over-plain-link rules and where a citation lands.
 *
 * Called after the row loop has finished, so an event the merge itself brought
 * in (the burial a grave link documents, say) already exists to receive the
 * citation.
 */
export function applyLinks(
  target: GedNode,
  incomingLinks: string[],
  mainLinks: string[],
  placement: LinkPlacement,
  records: GedNode[],
  /** Output xrefs already promised to compare shared records (the values of
   *  the SourXrefMap) — a minted link record must not squat on one, or the
   *  promised import would be skipped and its pointers would resolve here. */
  reservedXrefs?: ReadonlySet<string>,
): PlacedLink[] {
  const existing = new Set(mainLinks.map(linkKey));
  const added: PlacedLink[] = [];
  for (const url of incomingLinks) {
    const key = linkKey(url);
    if (existing.has(key)) continue;
    existing.add(key);
    added.push(placeRecordLink(target, url, records, placement, reservedXrefs));
  }
  return added;
}

/** Build the sub-tag map `parseName` expects from a NAME node's children.
 *  `SECG` is left out: parseName folds it into the given name, and writing
 *  that fold back into the slash value would duplicate the sub-tag's content. */
function parseNameNode(name: GedNode): PersonName {
  const subTags = new Map<string, string>();
  for (const c of name.children) {
    if (c.tag === "SECG" || subTags.has(c.tag) || !c.value?.trim()) continue;
    subTags.set(c.tag, c.value.trim());
  }
  return parseName(name.value, subTags);
}

/**
 * Apply one name-part row (given or surname) on its own, so the two rows'
 * choices are honoured independently — given=incoming with surname=main must
 * not smuggle the incoming surname in.
 *
 * "both" keeps both full names by appending the incoming NAME as an
 * additional name record (once — the other part row choosing "both" finds it
 * already there). A scalar "incoming" rewrites only that part of the main's
 * primary NAME value, keeping the other part, any inline suffix, and all
 * sub-structure (NICK, SOUR, NSFX, …): the nickname and additional-names rows
 * own their own merges, and swapping the whole node would overrule them.
 */
export function applyNamePart(
  target: GedNode,
  incomingRecord: GedNode,
  part: "given" | "surname",
  choice: FieldChoice,
  sourMap: SourXrefMap,
  customTags: Record<string, CustomTagNode[]>,
): boolean {
  const incName = firstChild(incomingRecord, "NAME");
  if (!incName) return false;
  if (choice === "both") {
    const clone = cloneNodeRemapped(incName, sourMap);
    const cloneValue = (clone.value ?? "").trim();
    if (childrenByTag(target, "NAME").some((n) => (n.value ?? "").trim() === cloneValue)) return false;
    collectCustomTags(clone, customTags);
    const idx = target.children.findIndex((c) => c.tag === "NAME");
    if (idx < 0) insertOrdered(target, clone, INDI_CHILD_ORDER);
    else insertAt(target, idx + 1, clone);
    return true;
  }
  const incParsed = parseNameNode(incName);
  const incPart = part === "given" ? incParsed.given : incParsed.surname;
  if (!incPart) return false;
  let name = firstChild(target, "NAME");
  if (!name) {
    name = newNode("NAME");
    insertOrdered(target, name, INDI_CHILD_ORDER);
  }
  const current = parseNameNode(name);
  const given = part === "given" ? incPart : current.given ?? "";
  const surname = part === "surname" ? incPart : current.surname ?? "";
  const before = name.value;
  writeNameValue(name, given, surname);
  return name.value !== before;
}

/**
 * Copy NOTE children from the incoming record. "incoming" replaces any existing
 * notes; "both" appends the ones the target does not already carry (the same
 * text, or the same shared note once its pointer is remapped). Used for
 * individual, family and event notes — pass the matching canonical order so a
 * brand-new NOTE lands before any trailing CHAN/CREA rather than after it.
 */
export function applyNotes(
  target: GedNode,
  incoming: GedNode,
  choice: FieldChoice,
  sourMap: SourXrefMap,
  order: string[],
  customTags: Record<string, CustomTagNode[]>,
): boolean {
  // A shared note (`1 SNOTE @N1@`) is a note like an inline one: the row
  // shows both, so both are taken, replaced and deduplicated together, each
  // keeping its own tag.
  const isNote = (c: GedNode) => NOTE_TAGS.includes(c.tag);
  const incNotes = incoming.children.filter(isNote);
  if (!incNotes.length) return false;
  if (choice !== "both") target.children = target.children.filter((c) => !isNote(c));
  const present = new Set(target.children.filter(isNote).map(nodeShape));
  // The canonical orders rank NOTE only; a SNOTE sits in the same place.
  const noteOrder = order.flatMap((tag) => (tag === "NOTE" ? ["NOTE", "SNOTE"] : [tag]));
  let added = false;
  for (const n of incNotes) {
    const clone = cloneNodeRemapped(n, sourMap);
    const shape = nodeShape(clone);
    if (present.has(shape)) continue;
    present.add(shape);
    collectCustomTags(clone, customTags);
    insertOrdered(target, clone, noteOrder);
    added = true;
  }
  return added || choice !== "both";
}

/**
 * Add the private flag to `target` (in the main file's own dialect) when the
 * incoming side declares it. Additive only: merging never *removes* a
 * main-side privacy marker (that row is "main-only" and never reaches here).
 */
export function applyPrivateFlag(target: GedNode, records: GedNode[], overrides?: FormatOverrides): boolean {
  if (isPrivateNode(target)) return false;
  // A strict target forces RESN (Settings → GEDCOM), like every Edit path.
  setPrivateFlag(target, true, overrides?.privacy ?? detectPrivacyStyle(records), writeVersionOf(overrides));
  return true;
}

/**
 * Copy the incoming record's negative assertions (`NO MARR` — "did not
 * happen") onto the main record, each one the main does not already make for
 * the same event, with its date, notes and citations. Additive whatever the
 * choice: a statement the main record makes is never taken away by a merge.
 * The compare file has already been migrated to the main's version, so the
 * lines arrive in the main's own spelling (`NO`, or 5.5.1's `_NO`).
 */
export function applyNoEvents(target: GedNode, incomingRecord: GedNode, sourMap: SourXrefMap): boolean {
  const have = new Set(negativeAssertionsOf(target).map((a) => a.tag));
  let added = false;
  for (const node of incomingRecord.children) {
    if (!NO_TAGS.includes(node.tag)) continue;
    const tag = node.value?.trim().toUpperCase();
    if (!tag || have.has(tag)) continue;
    have.add(tag);
    insertNegativeAssertion(target, cloneNodeRemapped(node, sourMap));
    added = true;
  }
  return added;
}

/**
 * Copy the incoming record's FamilySearch id(s) onto the main record,
 * uppercased to the ids' canonical form. New ids are written with the
 * record's own fs-tag dialect when it has one, else the file's (`preferred`,
 * see `preferredFsIdTag`), never the incoming file's; and — like a
 * carried `_UID` — placed with {@link insertGrouped} so they stay ahead of any
 * trailing CHAN/CREA audit stamps. On a conflict, "incoming" replaces the
 * main's first id in place; "both" keeps both. Ids differing only in case
 * count as already present.
 */
export function applyFsIds(
  target: GedNode,
  incomingRecord: GedNode,
  choice: FieldChoice,
  /** A strict target's version: 7.0 writes `EXID`; 5.5.1, which has no EXID,
   *  keeps the file's extension (else `_FSFTID`), as `preferredFsIdTag` does. */
  standard?: FormatOverrides["standard"],
  /** The main file's tag for a FamilySearch id (`LinkPlacement.fsIdTag`). */
  preferred?: FsIdTag,
): boolean {
  const incoming = incomingRecord.children.filter((c) => isFsIdNode(c) && c.value?.trim());
  if (!incoming.length) return false;
  const existing = target.children.filter(isFsIdNode);
  const have = new Set(existing.map((c) => (c.value ?? "").trim().toUpperCase()));
  const fresh = incoming
    .map((c) => c.value!.trim().toUpperCase())
    .filter((v, i, a) => !have.has(v) && a.indexOf(v) === i);
  if (!fresh.length) return false;
  const own = existing[existing.length - 1]?.tag ?? preferred ?? incoming[0].tag;
  const tag = standard === "7.0" ? "EXID" : standard && own === "EXID" ? (preferred !== "EXID" && preferred) || "_FSFTID" : own;
  let rest = fresh;
  if (choice !== "both" && existing.length) {
    // In place; a strict target also writes it in its own tag, so a 7.0
    // file's `_FSFTID` becomes the `EXID` the new ids are written as.
    if (!standard || existing[0].tag === tag) existing[0].value = fresh[0];
    else target.children[target.children.indexOf(existing[0])] = fsIdNode(tag, fresh[0], existing[0].level);
    rest = fresh.slice(1);
  }
  for (const value of rest) {
    insertGrouped(target, fsIdNode(tag, value, target.level + 1), ["CHAN", "CREA"]);
  }
  return true;
}

/**
 * Copy the translations of the incoming primary name (`TRAN`, or the 5.5.1
 * `ROMN`/`FONE` the migration made of them) onto the main primary name, each
 * one whose text the main name does not already carry. Additive: a name in
 * another script is another way to find the same person, never a correction.
 */
export function applyNameTranslations(target: GedNode, incomingRecord: GedNode): boolean {
  const incName = firstChild(incomingRecord, "NAME");
  const name = firstChild(target, "NAME");
  if (!incName || !name) return false;
  const have = new Set(name.children.filter((c) => TRANSLATION_TAGS.includes(c.tag)).map((c) => c.value?.trim()));
  let added = false;
  for (const c of incName.children) {
    if (!TRANSLATION_TAGS.includes(c.tag) || !c.value?.trim() || have.has(c.value.trim())) continue;
    have.add(c.value.trim());
    name.children.push(cloneNodeRemapped(c, NO_REMAP));
    added = true;
  }
  return added;
}

/**
 * Copy the incoming record's other external identifiers (`EXID` + `TYPE`, see
 * `gedcom/exid`) onto the main record, each one the main does not already
 * carry with the same type. Additive: an identifier says which record some
 * other system means, and the merged person is still that record there.
 */
export function applyExids(target: GedNode, incomingRecord: GedNode): boolean {
  const key = (n: GedNode) => `${firstChild(n, "TYPE")?.value?.trim() ?? ""}|${n.value?.trim() ?? ""}`;
  const have = new Set(target.children.filter((c) => c.tag === "EXID").map(key));
  let added = false;
  for (const node of incomingRecord.children) {
    if (node.tag !== "EXID" || isFsIdNode(node) || !node.value?.trim() || have.has(key(node))) continue;
    have.add(key(node));
    insertGrouped(target, cloneNodeRemapped(node, NO_REMAP), ["CHAN", "CREA"]);
    added = true;
  }
  return added;
}

/** Set the NICK sub-node on the primary NAME record from the incoming side. */
export function applyNickname(
  target: GedNode,
  incomingRecord: GedNode,
  choice: FieldChoice,
  sourMap: SourXrefMap,
  customTags: Record<string, CustomTagNode[]>,
): boolean {
  const incName = firstChild(incomingRecord, "NAME");
  if (!incName) return false;
  const incNick = firstChild(incName, "NICK");
  if (!incNick) return false;
  let name = firstChild(target, "NAME");
  if (!name) {
    name = newNode("NAME");
    insertAt(target, 0, name);
  }
  return setChild(name, "NICK", incName, choice, NAME_CHILD_ORDER, sourMap, incNick, customTags);
}

/** Copy the incoming record's additional NAME nodes (everything after the first). */
export function applyAdditionalNames(
  target: GedNode,
  incoming: GedNode,
  choice: FieldChoice,
  sourMap: SourXrefMap,
  customTags: Record<string, CustomTagNode[]>,
): boolean {
  let firstSeen = false;
  const incExtra: GedNode[] = [];
  for (const c of incoming.children) {
    if (c.tag !== "NAME") continue;
    if (!firstSeen) { firstSeen = true; continue; }
    incExtra.push(c);
  }
  if (incExtra.length === 0) return false;
  const nameOf = (n: GedNode) => (n.value ?? "").trim();
  let changed = false;
  if (choice !== "both") {
    // Strip target's extra NAMEs, keeping only the primary one — and the
    // incoming record's own primary name, where the name row kept it beside
    // the main's ("both", see applyNamePart): that one was added a moment ago
    // by this same merge, and stripping it lost the name the report says was
    // kept.
    const incPrimary = nameOf(firstChild(incoming, "NAME")!);
    let primaryKept = false;
    const kept = target.children.filter((c) => {
      if (c.tag !== "NAME") return true;
      if (!primaryKept) { primaryKept = true; return true; }
      return nameOf(c) === incPrimary;
    });
    changed = kept.length !== target.children.length;
    target.children = kept;
  }
  // A name the target already carries is not added again: two files of the
  // same person usually share their alternate names, and each merge doubled
  // them.
  const have = new Set(childrenByTag(target, "NAME").map(nameOf));
  for (const n of incExtra) {
    if (have.has(nameOf(n))) continue;
    have.add(nameOf(n));
    const clone = cloneNodeRemapped(n, sourMap);
    collectCustomTags(clone, customTags);
    insertOrdered(target, clone, INDI_CHILD_ORDER);
    changed = true;
  }
  return changed;
}

/**
 * A record's events under `tag`, in file order — the nodes a review row's
 * `mainIdx` / `compareIdx` count, which are indices into the typed events.
 * MyHeritage writes its change stamp as an event line (`1 EVEN <time>` +
 * `2 TYPE _UPD`) that the typed events leave out: counted here, every index
 * after it pointed one line too early — an incoming place was written under
 * the stamp, and the stamp was imported in place of the real event.
 */
function eventsByTag(record: GedNode, tag: string): GedNode[] {
  return childrenByTag(record, tag).filter((c) => !isChangeStampEvent(c));
}

/**
 * Find the main event a row should write to: `mainEvents[mainIdx]`
 * when the row has a real main-side event, otherwise the new node created
 * for this incoming-only event's `(tag, compareIdx)` — reusing it across that
 * one event's sub-fields via `newEventNodes` instead of minting a separate
 * node per field.
 */
function resolveEventNode(
  target: GedNode,
  tag: string,
  mainIdx: number,
  compareIdx: number,
  order: string[],
  newEventNodes?: Map<string, GedNode>,
): GedNode {
  if (mainIdx >= 0) {
    const existing = eventsByTag(target, tag)[mainIdx];
    if (existing) {
      markEventTouched(existing, "changed");
      return existing;
    }
  }
  const cacheKey = `${tag}:${compareIdx}`;
  const cached = newEventNodes?.get(cacheKey);
  if (cached) return cached;
  const created = newNode(tag);
  markEventTouched(created, "new");
  // The incoming sealing's `FAMC` names a family of the other file; the
  // sealing joins the main person to their own birth family instead.
  const famc = tag === "SLGC" ? firstChild(target, "FAMC")?.value : undefined;
  if (famc) created.children.push(newNode("FAMC", famc));
  insertOrdered(target, created, order);
  newEventNodes?.set(cacheKey, created);
  return created;
}

/** Event sub-tags a review row decides on (or the sealing's own `FAMC`):
 *  everything else under an incoming event has no row of its own. */
const ROW_COVERED_EVENT_TAGS = new Set([
  ...Object.values(SUB_TAG), "NOTE", "SNOTE", "SOUR", "ASSO", "_ASSO", "FAMC", ...EDITABLE_LINK_TAGS,
]);

/**
 * Copy onto an event the merge created for an incoming one (`key` is its
 * `${tag}:${compareIdx}`) the incoming event's lines no review row covers —
 * `RESN`, `SDATE`, media, custom `_` tags. Without this a new event arrived
 * with only its date and place, and an event marked private lost the mark.
 * An `OBJE` naming a web address is left to the sources row, which offers it.
 */
function carryUncoveredIncomingLines(
  created: GedNode,
  incomingRecord: GedNode,
  key: string,
  sourMap: SourXrefMap,
  placement: LinkPlacement,
  customTags: Record<string, CustomTagNode[]>,
): void {
  const sep = key.lastIndexOf(":");
  const incEvent = eventsByTag(incomingRecord, key.slice(0, sep))[Number(key.slice(sep + 1))];
  if (!incEvent) return;
  const webObje = new Set(eventObjeLinks(incEvent, placement.incoming?.sourceCtx.objeIndex).map((l) => l.node));
  const have = new Set(created.children.map(nodeFingerprint));
  for (const line of incEvent.children) {
    if (ROW_COVERED_EVENT_TAGS.has(line.tag) || webObje.has(line)) continue;
    const clone = cloneNodeRemapped(line, sourMap);
    if (have.has(nodeFingerprint(clone))) continue;
    insertOrdered(created, clone, EVENT_CHILD_ORDER);
    if (clone.tag.startsWith("_")) (customTags[clone.tag] ??= []).push({ parent: created, node: clone });
    collectCustomTags(clone, customTags);
  }
}

/**
 * Give each sealing to parents (`SLGC`) this merge created without a `FAMC`
 * the person's birth family. The sealing's rows apply before the person's
 * parents are stitched, so a person whose birth family the same merge creates
 * had none when the sealing was written — and SLGC requires its FAMC.
 */
export function fillSealingFamilies(target: GedNode): void {
  const famc = firstChild(target, "FAMC")?.value;
  if (!famc) return;
  for (const sealing of childrenByTag(target, "SLGC")) {
    if (sealing.auditStamp === "new" && !firstChild(sealing, "FAMC")) sealing.children.push(newNode("FAMC", famc));
  }
}

/** Copy the direct value on an event line (e.g. occupation text) from incoming
 *  to main. Where `version` (the main's target) gives the line no text — 7.0's
 *  `DEAT` and `RETI` take only `Y` — the text becomes the event's note
 *  instead, the way the version conversion keeps it. */
export function applyEventValue(
  target: GedNode,
  incomingRecord: GedNode,
  tag: string,
  choice: FieldChoice,
  mainIdx: number,
  compareIdx: number,
  version: "5.5.1" | "7.0",
  order: string[] = [],
  newEventNodes?: Map<string, GedNode>,
): boolean {
  const incEvent = compareIdx >= 0 ? eventsByTag(incomingRecord, tag)[compareIdx] : undefined;
  if (!incEvent?.value) return false;
  if (choice === "incoming" || choice === "both") {
    const event = resolveEventNode(target, tag, mainIdx, compareIdx, order, newEventNodes);
    const text = incEvent.value.trim();
    if (tag !== "EVEN" && tag !== "FACT" && !isOccurrenceFlag(text) && eventTakesText(version, tag) === false) {
      if (childrenByTag(event, "NOTE").some((n) => n.value?.trim() === text)) return false;
      insertOrdered(event, { level: event.level + 1, tag: "NOTE", value: text, children: [] }, EVENT_CHILD_ORDER);
      return true;
    }
    event.value = incEvent.value;
    return true;
  }
  return false;
}

/**
 * Add an incoming event the main lacks and no field row brings — a bare
 * `1 DEAT Y`, the bare record that the person died — with its line value.
 * The review marks its group header for it (see `buildEventRows`).
 */
export function applyBareEvent(
  target: GedNode,
  incomingRecord: GedNode,
  tag: string,
  compareIdx: number,
  version: "5.5.1" | "7.0",
  order: string[],
  newEventNodes?: Map<string, GedNode>,
): boolean {
  if (!eventsByTag(incomingRecord, tag)[compareIdx]) return false;
  resolveEventNode(target, tag, -1, compareIdx, order, newEventNodes);
  applyEventValue(target, incomingRecord, tag, "incoming", -1, compareIdx, version, order, newEventNodes);
  return true;
}

/** Apply an event's date/place/address by copying the incoming sub-node. */
export function applyEventSub(
  target: GedNode,
  incomingRecord: GedNode,
  tag: string,
  subTag: string,
  choice: FieldChoice,
  mainIdx: number,
  compareIdx: number,
  order: string[],
  sourMap: SourXrefMap,
  customTags: Record<string, CustomTagNode[]> = {},
  newEventNodes?: Map<string, GedNode>,
): boolean {
  const incEvent = compareIdx >= 0 ? eventsByTag(incomingRecord, tag)[compareIdx] : undefined;
  if (!incEvent) return false;
  // An event may carry any number of notes — inline `NOTE` or 7.0 `SNOTE` —
  // so check all note tags rather than only `NOTE`.
  if (subTag === "NOTE") {
    if (!firstChild(incEvent, NOTE_TAGS)) return false;
    const event = resolveEventNode(target, tag, mainIdx, compareIdx, order, newEventNodes);
    return applyNotes(event, incEvent, choice, sourMap, EVENT_CHILD_ORDER, customTags);
  }
  const incSub = firstChild(incEvent, subTag);
  if (subTag === "ADDR") {
    const hasContact = incEvent.children.some((c) => contactTagOf(c.tag) !== undefined);
    if (!incSub && !hasContact) return false;
    const event = resolveEventNode(target, tag, mainIdx, compareIdx, order, newEventNodes);
    const applied = incSub
      ? setChild(event, subTag, incEvent, choice, EVENT_CHILD_ORDER, sourMap, incSub, customTags)
      : false;
    // The address row compares the whole address structure, the contact lines
    // beside the ADDR included, so taking it takes those too — even when the
    // incoming event carries contact lines without an ADDR (the main's ADDR
    // then stays). Only a real change counts as one.
    const contactChanged = hasContact && takeContactLines(event, incEvent);
    return applied || contactChanged;
  }
  if (!incSub) return false;
  const event = resolveEventNode(target, tag, mainIdx, compareIdx, order, newEventNodes);
  return setChild(event, subTag, incEvent, choice, EVENT_CHILD_ORDER, sourMap, incSub, customTags);
}

/** Replace the event's phone/e-mail/fax lines with the incoming event's, when
 *  it has any (an incoming address without them leaves the main's alone). */
function takeContactLines(event: GedNode, incEvent: GedNode): boolean {
  const isContact = (c: GedNode) => contactTagOf(c.tag) !== undefined;
  const incoming = incEvent.children.filter(isContact);
  if (!incoming.length) return false;
  const current = event.children.filter(isContact);
  if (current.length === incoming.length && current.every((c, i) => nodeFingerprint(c) === nodeFingerprint(incoming[i]))) return false;
  event.children = event.children.filter((c) => !isContact(c));
  for (const c of incoming) insertOrdered(event, cloneNodeRemapped(c, NO_REMAP), EVENT_CHILD_ORDER);
  return true;
}

/**
 * Apply the godparents/witnesses (`ASSO`) an incoming event names.
 *
 * Repeatable, so "both" appends and "incoming" replaces, mirroring the sources
 * row. The copied nodes keep the compare file's xrefs and are marked
 * `foreignPointer`: which main record each names is not knowable until every
 * person the merge brings across has one, so `remapMergedAssociations` settles
 * them at the end — including the duplicates that appear when both files name
 * the same godparent at the same baptism. Their own citations and notes are
 * shared-record pointers like any other, remapped via `sourMap`.
 *
 * A vendor's `_ASSO` — the review shows it like any association — comes too:
 * as the standard `ASSO` where the main's `version` has one under this event
 * (7.0), reshaped to it, and as itself where it has none (5.5.1 keeps its
 * associations on the person record alone).
 */
export function applyEventAssociations(
  target: GedNode,
  incomingRecord: GedNode,
  tag: string,
  choice: FieldChoice,
  mainIdx: number,
  compareIdx: number,
  order: string[],
  sourMap: SourXrefMap,
  customTags: Record<string, CustomTagNode[]>,
  version: "5.5.1" | "7.0",
  newEventNodes?: Map<string, GedNode>,
): boolean {
  const incEvent = compareIdx >= 0 ? eventsByTag(incomingRecord, tag)[compareIdx] : undefined;
  const incAssocs = incEvent ? childrenByTag(incEvent, ASSOC_TAGS) : [];
  if (!incAssocs.length) return false;
  const event = resolveEventNode(target, tag, mainIdx, compareIdx, order, newEventNodes);
  if (choice !== "both") removeChildren(event, ASSOC_TAGS);
  const standard = allowsChild(version, [target.tag, tag], "ASSO");
  for (const assoc of incAssocs) {
    const clone = cloneNodeRemapped(assoc, sourMap);
    if (clone.tag === "_ASSO" && standard) vendorAssocAsStandard(clone, version);
    collectCustomTags(clone, customTags);
    clone.foreignPointer = true;
    insertOrdered(event, clone, EVENT_CHILD_ORDER);
  }
  return true;
}

/** An event's association lines: the standard tag and the vendor form. */
const ASSOC_TAGS = ["ASSO", "_ASSO"] as const;

/**
 * Turn a copied vendor `_ASSO` into the standard `ASSO` of `version`. A 7.0
 * association names a person by its `ROLE`: 5.5.1's free-text `RELA` becomes
 * one, `TYPE INDI` says nothing there, and one naming a family (`TYPE FAM`)
 * has no 7.0 form and stays the extension it was.
 */
function vendorAssocAsStandard(assoc: GedNode, version: "5.5.1" | "7.0"): void {
  if (version === "7.0") {
    const type = firstChild(assoc, "TYPE");
    if (type && type.value?.trim().toUpperCase() !== "INDI") return;
    if (type) assoc.children = assoc.children.filter((c) => c !== type);
    const rela = firstChild(assoc, "RELA");
    if (rela) relaAsRole(rela);
    else if (!firstChild(assoc, "ROLE")) assoc.children.unshift(newNode("ROLE", "OTHER"));
  }
  assoc.tag = "ASSO";
}

/**
 * Apply an INDI/FAM record's own (record-level) `SOUR` citations from the
 * incoming record — its direct `SOUR` children, not those nested under an
 * event. "incoming" replaces the main's record-level citations; "both"
 * appends them. Mirrors `applyEventSources` but for the record node itself.
 * Plain record-level links are handled separately by `applyLinks`.
 */
export function applyRecordSources(
  target: GedNode,
  incomingRecord: GedNode,
  choice: FieldChoice,
  order: string[],
  sourMap: SourXrefMap,
  records: GedNode[],
  placement: LinkPlacement,
  customTags: Record<string, CustomTagNode[]> = {},
): boolean {
  const incSours = childrenByTag(incomingRecord, "SOUR");
  if (incSours.length === 0) return false;
  if (choice !== "both") removeChildren(target, "SOUR");
  for (const s of incSours) copyCitation(target, s, order, sourMap, records, placement, customTags);
  return true;
}

/**
 * Write one incoming citation onto `container`: one that names its page — by
 * an address in its `PAGE`, or by the page image its own source keeps — is
 * written the way this file cites that page (see `placeCitation`); any other
 * is copied as it is, pointers remapped.
 */
function copyCitation(
  container: GedNode,
  citation: GedNode,
  order: string[],
  sourMap: SourXrefMap,
  records: GedNode[],
  placement: LinkPlacement | undefined,
  customTags: Record<string, CustomTagNode[]>,
): void {
  const clone = cloneNodeRemapped(citation, sourMap);
  collectCustomTags(clone, customTags);
  const page = placement && incomingCitationPage(citation, placement);
  if (
    page &&
    placeCitation(container, clone, page.url, records, placement, reservedXrefs(sourMap), page.source, incomingPageObje(page.url, placement, sourMap))
  )
    return;
  // The very citation already on the container — the main's own, kept under
  // "both" — is not written a second time.
  const shape = nodeShape(clone);
  if (childrenByTag(container, clone.tag).some((c) => nodeShape(c) === shape)) return;
  insertOrdered(container, clone, order);
}

/**
 * A record the merge copies whole — a new person, a grafted family's facts —
 * with its citations and event links written the way this file cites a page,
 * as {@link copyCitation} and {@link applyEventSources} write them on a
 * matched person: a citation naming its page by address goes through
 * `placeCitation`, an event's own link to a book the main keeps (or a
 * recognized site) through `placeEventLink`. Anything else stays as copied.
 *
 * `clone` is `original` copied by `cloneNodeRemapped` and not yet changed
 * otherwise, so its children still line up with the original's — the
 * incoming file's own citation is what names its source and page image.
 */
export function placeCopiedEvidence(
  clone: GedNode,
  original: GedNode,
  sourMap: SourXrefMap,
  records: GedNode[],
  placement: LinkPlacement,
): void {
  const pairs: [GedNode, GedNode][] = [[clone, original]];
  original.children.forEach((c, i) => {
    if (ALL_EVENT_TAGS.has(c.tag) && !isChangeStampEvent(c)) pairs.push([clone.children[i], c]);
  });
  const reserved = reservedXrefs(sourMap);
  for (const [out, inc] of pairs) {
    // Each container's own lines, read before any is moved.
    const lines = inc.children.map((c, i) => [c, out.children[i]] as const);
    for (const [incLine, outLine] of lines) {
      if (incLine.tag === "SOUR") {
        const page = incomingCitationPage(incLine, placement);
        if (!page) continue;
        const at = out.children.indexOf(outLine);
        out.children.splice(at, 1);
        if (!placeCitation(out, outLine, page.url, records, placement, reserved, page.source, incomingPageObje(page.url, placement, sourMap))) {
          out.children.splice(at, 0, outLine);
        }
      } else if (out !== clone && EVENT_LINK_TAGS.has(incLine.tag) && incLine.value?.trim() && !incLine.children.length) {
        const url = incLine.value.trim();
        // Only a link a source can be named for: any other stays as written.
        if (!recognizeSourceUrl(url) && !findExistingSource(records, url, undefined, getSourceLookup(records))) continue;
        out.children.splice(out.children.indexOf(outLine), 1);
        placeEventLink(out, url, records, placement, reserved);
      }
    }
  }
}

/** A subtree's tags and values, levels aside — equal for identical citations. */
function nodeShape(n: GedNode): string {
  return `${n.tag} ${n.value ?? ""}{${n.children.map(nodeShape).join("|")}}`;
}

/** Tags an event's own attached link can use (besides a `SOUR` citation) —
 *  the edit layer's shared list, so review, edit and merge agree. */
const EVENT_LINK_TAGS = new Set<string>(EDITABLE_LINK_TAGS);

/** An event's own plain links — everything `linksNotCitedAsSource` (review/fields.ts) excludes is already a `SOUR` citation, so this mirrors that by simply reading the raw tags. */
function eventLinkUrls(event: GedNode | undefined): string[] {
  if (!event) return [];
  return event.children.filter((c) => EVENT_LINK_TAGS.has(c.tag) && c.value?.trim()).map((c) => c.value!.trim());
}

/** An event's `OBJE` pointers to a web address — the media review shows as
 *  links beside its citations — each with the address its record names. */
function eventObjeLinks(event: GedNode | undefined, objeIndex: ObjeIndex | undefined): { node: GedNode; url: string }[] {
  if (!event || !objeIndex) return [];
  const out: { node: GedNode; url: string }[] = [];
  for (const c of childrenByTag(event, "OBJE")) {
    const url = c.value && isPointer(c.value) ? objeIndex.get(c.value)?.url : undefined;
    if (url) out.push({ node: c, url });
  }
  return out;
}

/**
 * Copy an event's `SOUR` citations and attached links (`WWW`/`_LINK`/…, or an
 * `OBJE` naming a web address — shown alongside the citations in review) from
 * incoming to main: "incoming" replaces the main's, "both" appends the
 * incoming ones alongside them.
 * Citation values that point at a compare-file `SOUR`/`REPO` record are
 * remapped to that record's id in the merged output.
 */
export function applyEventSources(
  target: GedNode,
  incomingRecord: GedNode,
  tag: string,
  choice: FieldChoice,
  mainIdx: number,
  compareIdx: number,
  order: string[],
  sourMap: SourXrefMap,
  records: GedNode[],
  placement: LinkPlacement,
  customTags: Record<string, CustomTagNode[]> = {},
  newEventNodes?: Map<string, GedNode>,
  /** Links the incoming file keeps on its record that belong on this event —
   *  the register they name documents it (see `FieldRow.incomingRecordLinks`).
   *  They are not on the incoming event, so they arrive with the row. */
  recordLinks: string[] = [],
  /** Filled with what each of those links became, so the row that carried them
   *  can report the citation rather than the bare address. */
  placedOut?: PlacedLink[],
): boolean {
  const incEvent = compareIdx >= 0 ? eventsByTag(incomingRecord, tag)[compareIdx] : undefined;
  const incSours = incEvent ? childrenByTag(incEvent, "SOUR") : [];
  const incLinks = [...eventLinkUrls(incEvent), ...recordLinks];
  const incObjeLinks = eventObjeLinks(incEvent, placement.incoming?.sourceCtx.objeIndex);
  if (incSours.length === 0 && incLinks.length === 0 && incObjeLinks.length === 0) return false;
  const event = resolveEventNode(target, tag, mainIdx, compareIdx, order, newEventNodes);
  if (incSours.length) {
    if (choice !== "both") removeChildren(event, "SOUR");
    for (const s of incSours) copyCitation(event, s, EVENT_CHILD_ORDER, sourMap, records, placement, customTags);
  }
  if (incLinks.length || incObjeLinks.length) {
    const mainObjeLinks = eventObjeLinks(event, getMediaAndSourceCtx(records).sourceCtx.objeIndex);
    const existing = new Set([...eventLinkUrls(event), ...mainObjeLinks.map((l) => l.url)].map(linkKey));
    if (choice !== "both") {
      removeChildren(event, [...EVENT_LINK_TAGS]);
      const dropped = new Set(mainObjeLinks.map((l) => l.node));
      event.children = event.children.filter((c) => !dropped.has(c));
      existing.clear();
    }
    for (const url of incLinks) {
      const key = linkKey(url);
      if (existing.has(key)) continue;
      existing.add(key);
      // An event's own link stays on its event — `placeEventLink` cites the
      // source the main already has for it, mints one when the site is
      // recognized, and falls back to a plain link only for the rest.
      // Called first, then reported: `placedOut?.push(placeEventLink(…))`
      // would not place the link at all when nobody asked for the report.
      const placed = placeEventLink(event, url, records, placement, reservedXrefs(sourMap));
      placedOut?.push(placed);
    }
    // A link the incoming file keeps as a media record comes across as one:
    // the pointer is remapped, and the record follows with the shared records
    // (or is the main's own record of the same address).
    for (const { node, url } of incObjeLinks) {
      const key = linkKey(url);
      if (existing.has(key)) continue;
      existing.add(key);
      const clone = cloneNodeRemapped(node, sourMap);
      // The citation above may already have linked this very record beside
      // itself — its page image, brought across under the same xref.
      if (event.children.some((c) => c.tag === "OBJE" && c.value?.trim() === clone.value?.trim())) continue;
      insertOrdered(event, clone, EVENT_CHILD_ORDER);
      markEventTouched(event, "changed");
    }
  }
  return true;
}

/**
 * Copy a single-valued child (e.g. SEX, or DATE under BIRT) from the incoming
 * side. "incoming" replaces the existing child; "both" appends a second one.
 * Returns false when the incoming side has no such child. A brand-new child
 * is inserted per `order` (e.g. `EVENT_CHILD_ORDER`) rather than appended, so
 * it lands among its siblings — before any trailing CHAN/CREA — instead of
 * always landing last.
 */
export function setChild(
  parent: GedNode,
  tag: string,
  incomingParent: GedNode,
  choice: FieldChoice,
  order: string[],
  sourMap: SourXrefMap,
  incChildOverride?: GedNode,
  customTags: Record<string, CustomTagNode[]> = {},
): boolean {
  const incChild = incChildOverride ?? firstChild(incomingParent, tag);
  if (!incChild) return false;
  const clone = cloneNodeRemapped(incChild, sourMap);
  collectCustomTags(clone, customTags);
  const idx = parent.children.findIndex((c) => c.tag === tag);
  if (choice === "both" || idx < 0) {
    insertOrdered(parent, clone, order);
  } else {
    parent.children[idx] = clone;
  }
  return true;
}

export function insertAt(parent: GedNode, index: number, child: GedNode): void {
  parent.children.splice(index, 0, child);
}

/** Where the event block ends in `INDI_CHILD_ORDER` — the first of the
 *  trailing pointer/attachment tags. */
const INDI_EVENT_RANK_END = INDI_CHILD_ORDER.indexOf("FAMC");

/** How `INDI_CHILD_ORDER` ranks a top-level tag; an unlisted tag ranks last. */
function indiTagRank(tag: string): number {
  const i = INDI_CHILD_ORDER.indexOf(tag);
  return i === -1 ? Infinity : i;
}

/**
 * Whether a record child is one of the chronological events (BIRT, BAPM,
 * RESI, …). A tag the GEDCOM spec defines (ASSO, CHAN, CREA, REFN, …) is never
 * treated as an event even if it happens to carry its own DATE child (a
 * validity period for ASSO, a record-audit timestamp for CHAN/CREA, …) — only
 * a vendor-extension tag (the spec requires those to start with "_", e.g. a
 * custom `_MILT` military-service fact) gets the "has a DATE child" fallback,
 * since that's the one case where an unlisted tag can still be a genuine
 * genealogical event.
 */
function isEventChild(node: GedNode): boolean {
  const rank = indiTagRank(node.tag);
  if (rank >= 2 && rank < INDI_EVENT_RANK_END) return true;
  // `_NO` is a dated negative assertion (see gedcom/negative), not an event.
  return rank === Infinity && node.tag.startsWith("_") && node.tag !== "_NO" && hasChild(node, "DATE");
}

/**
 * The position-deciding sort key of each event, in the order given. Zone-aware,
 * the same ordering the Merge comparison and Edit views use (`orderedEventTags`
 * / `EventList`), so the saved file lists events in the exact order the user
 * saw — undated life-zone events land mid-lifespan rather than ahead of all
 * dated ones. The keys are computed for the group as a whole, since an undated
 * event's zone is read off the dated events around it.
 */
function eventSortKeys(events: readonly GedNode[]): number[] {
  const eventDate = (node: GedNode) => parseDate(firstChild(node, "DATE")?.value ?? "");
  const anchors = lifespanAnchors(events.map((node) => ({ tag: node.tag, date: eventDate(node) })));
  // An event's sort date (SDATE) orders it, as it does on screen.
  return events.map((node) => zoneSortKey(orderingDate({ date: eventDate(node), sortDate: nodeSortDate(node) }), node.tag, anchors));
}

/**
 * Sort the record's chronological event children by date, matching the order
 * the UI displays them; tag type is a tiebreaker for same-date events. Every
 * other child — NAME/SEX, FAMC/FAMS, NOTE/SOUR/OBJE, ASSO, and any other
 * non-event structure — is left at its exact original index, so a decision
 * touching one event never displaces unrelated nodes elsewhere in the record.
 */
export function sortEventsByDate(record: GedNode): void {
  const eventIndices: number[] = [];
  const events: GedNode[] = [];
  record.children.forEach((child, i) => {
    if (isEventChild(child)) {
      eventIndices.push(i);
      events.push(child);
    }
  });
  if (events.length < 2) return;

  const keys = eventSortKeys(events);
  const dateKey = new Map(events.map((node, i) => [node, keys[i]] as const));
  events.sort(
    (a, b) => (dateKey.get(a) ?? 0) - (dateKey.get(b) ?? 0) || indiTagRank(a.tag) - indiTagRank(b.tag),
  );
  eventIndices.forEach((idx, i) => {
    record.children[idx] = events[i];
  });
}

/**
 * What a record's events look like to {@link sortEventsByDate}: every event's
 * tag paired with the key that decides its position, in file order. Two
 * records with equal signatures sort identically, so comparing a person's
 * signature against their pre-edit snapshot answers whether the edit was
 * *structural* — one that added, removed, retagged or re-dated an event, and
 * so has a say in what order the events belong in — as opposed to a value fix
 * (a place completed, a note written, a source attached), which has no
 * business reordering anything. Rewriting a date in a different notation for
 * the same day is not structural either: the key, not the text, is compared.
 */
export function eventOrderSignature(record: GedNode): string {
  const events = record.children.filter(isEventChild);
  const keys = eventSortKeys(events);
  return events.map((node, i) => `${node.tag}@${keys[i]}`).join("|");
}

export function newNode(tag: string, value?: string, xref?: string): GedNode {
  const node: GedNode = { level: 0, tag, children: [] };
  if (value !== undefined) node.value = value;
  if (xref !== undefined) node.xref = xref;
  return node;
}

export { cloneNode };

/**
 * Walks a subtree just copied in from the incoming file and records any
 * non-standard tag found within it (the GEDCOM `_TAG` vendor-extension
 * convention — e.g. `_ITALIC`, `_PAREN`), so the save preview can offer to
 * drop it. `node` itself is never recorded, only its descendants, since the
 * caller always passes a known structural node (NAME, SOUR, DATE, …), never a
 * vendor extension.
 */
export function collectCustomTags(node: GedNode, registry: Record<string, CustomTagNode[]>): void {
  for (const child of node.children) {
    if (child.tag.startsWith("_")) {
      (registry[child.tag] ??= []).push({ parent: node, node: child });
    }
    collectCustomTags(child, registry);
  }
}

// ---------------------------------------------------------------------------
// Shared-record (SOUR / REPO / NOTE / SNOTE / OBJE) import helpers
// ---------------------------------------------------------------------------

/**
 * Top-level record types that other records reference by pointer and that can
 * therefore be carried across from the compare file: their pointers are
 * remapped via the xref map and the records themselves imported on demand.
 * (INDI/FAM pointers are handled structurally by the merge instead, and
 * anything else — see `stripForeignPointers` — has no import path.)
 */
const SHARED_RECORD_TAGS = new Set(["SOUR", "REPO", "NOTE", "SNOTE", "OBJE"]);

/** Fresh-xref prefix per shared record type. A 7.0 shared note (`SNOTE`,
 *  also what normalize upgrades an incoming 5.5.1 `NOTE` record to) is a
 *  note all the same. */
const SHARED_XREF_PREFIX: Record<string, string> = { SOUR: "S", REPO: "R", NOTE: "N", SNOTE: "N", OBJE: "O" };

/**
 * A content-identity key for a shared record, so a compare record describing
 * the same thing as an existing main one maps to the main's xref instead
 * of minting a duplicate. SOUR/REPO key on their descriptive fields
 * (`sourceContentKey`), a NOTE/SNOTE on its full text, an OBJE on the file/URL it
 * wraps. Undefined means "no identity-bearing content" — never match on it.
 */
function sharedContentKey(rec: GedNode): string | undefined {
  if (rec.tag === "SOUR" || rec.tag === "REPO") return sourceContentKey(rec) || undefined;
  if (rec.tag === "NOTE" || rec.tag === "SNOTE") return rec.value?.trim() || undefined;
  // OBJE: a web address by the page it names, so two spellings of one
  // FamilySearch image (with and without `?i=37&cc=…`) are one record.
  const file = childText(rec, "FILE");
  return file && looksLikeUrl(file) ? linkKey(file) : file;
}

/**
 * Map from a compare file's shared-record (SOUR/REPO/NOTE/SNOTE/OBJE) xref to the
 * xref it will carry in the merged output. Usually the same; only differs when
 * the compare xref collides with a main xref that points to a different
 * record.
 */
export type SourXrefMap = ReadonlyMap<string, string>;

/** For copying incoming lines that point at no record (a translation, an
 *  EXID, a phone number) with {@link cloneNodeRemapped}: the line's meaning
 *  comes across, the incoming file's spelling and spacing habits do not. */
const NO_REMAP: SourXrefMap = new Map();

/** The output xrefs a SourXrefMap has promised to compare shared records —
 *  cached per map, since applyRows asks once per record-level links row. */
const reservedXrefsCache = new WeakMap<SourXrefMap, Set<string>>();
export function reservedXrefs(sourMap: SourXrefMap): ReadonlySet<string> {
  let set = reservedXrefsCache.get(sourMap);
  if (!set) {
    set = new Set(sourMap.values());
    reservedXrefsCache.set(sourMap, set);
  }
  return set;
}

/** The version a merge into `main` writes in: the strict target's when the
 *  overrides name one, else the main file's own. */
export function mergeTargetVersion(main: Pick<Dataset, "version">, overrides?: FormatOverrides): "5.5.1" | "7.0" {
  return overrides?.standard ?? overrides?.writeVersion ?? (main.version === "7.0" ? "7.0" : "5.5.1");
}

/**
 * Pre-compute the xref translation table for all compare shared records
 * (SOUR/REPO/NOTE/SNOTE/OBJE). A compare record describing the same content as an
 * existing main one (per `sharedContentKey`, regardless of xref) maps
 * straight to that main xref, so merging never mints a duplicate record for
 * content the main already has. Otherwise: records whose xref does not
 * exist in the main are mapped to themselves; xref collisions (with an
 * unrelated record) get a fresh xref of the same type (S…/R…/N…/O…) that
 * avoids all existing main xrefs. Without this, a pointer cloned from the
 * compare file could silently resolve to an unrelated main record that
 * happens to share the xref.
 */
export function buildSourXrefMap(
  compareRecords: GedNode[],
  mainRecords: GedNode[],
  /** The version the merged file is written in. An incoming id its rules do
   *  not take (`@src-krstna.knjiga@` in 7.0, one past 22 characters in 5.5.1)
   *  is replaced on the way in: only a save that converts versions renames
   *  ids, so a merge into a file kept in its version left such a one in it. */
  target?: "5.5.1" | "7.0",
): Map<string, string> {
  const map = new Map<string, string>();
  const used = new Set(mainRecords.filter((r) => r.xref).map((r) => r.xref as string));
  // A shared-record pointer the main already writes is taken too, even when
  // its record is missing: an incoming record given that xref would quietly
  // become the target of the main's dangling citation.
  const reservePointers = (n: GedNode): void => {
    if ((SHARED_RECORD_TAGS.has(n.tag) || n.tag.startsWith("_")) && n.value && /^@[^@]+@$/.test(n.value)) used.add(n.value);
    for (const c of n.children) reservePointers(c);
  };
  for (const rec of mainRecords) reservePointers(rec);

  const mainByContent = new Map<string, string>();
  for (const rec of mainRecords) {
    if (!SHARED_RECORD_TAGS.has(rec.tag) || !rec.xref) continue;
    const key = sharedContentKey(rec);
    if (key && !mainByContent.has(`${rec.tag}:${key}`)) mainByContent.set(`${rec.tag}:${key}`, rec.xref);
  }

  // A source the incoming file knows less about than the main — the same
  // title and repository, without the main's call number or DATA — is still
  // the main's source, not a new one: matching on the whole content alone
  // copied it in as a second, image-less record of the same register.
  const fuller = fullerSourceOf(compareRecords, mainRecords);

  // Where the search for a free number last stopped, per prefix. Starting
  // again at 1 for every colliding record walked the whole run each time: two
  // files from the same program number their notes alike, nearly all of them
  // collide, and eight thousand took half a minute.
  const nextFree = new Map<string, number>();
  const freshXref = (tag: string): string => {
    const prefix = SHARED_XREF_PREFIX[tag];
    let n = nextFree.get(prefix) ?? 1;
    let fresh: string;
    do { fresh = `@${prefix}${n++}@`; } while (used.has(fresh));
    nextFree.set(prefix, n);
    used.add(fresh);
    return fresh;
  };
  for (const rec of compareRecords) {
    if (!SHARED_RECORD_TAGS.has(rec.tag) || !rec.xref) continue;
    const key = sharedContentKey(rec);
    const existing = (key ? mainByContent.get(`${rec.tag}:${key}`) : undefined) ?? fuller.get(rec.xref);
    if (existing) {
      map.set(rec.xref, existing);
      continue;
    }
    if (!used.has(rec.xref)) {
      const own = target && !xrefConforms(rec.xref, target === "7.0") ? conformingXref(rec.xref, target === "7.0", used) : rec.xref;
      map.set(rec.xref, own);
      used.add(own);
    } else {
      map.set(rec.xref, freshXref(rec.tag));
    }
  }

  // A pointer the incoming file leaves dangling (`2 SOUR @S5@` with no `@S5@`
  // in that file) names nothing the merge can bring. Kept as written, it bound
  // to whatever record the main gives that id — an unrelated source. It gets
  // an id of its own instead and stays dangling, for the health check to show.
  const compareXrefs = new Set<string>();
  for (const rec of compareRecords) if (rec.xref) compareXrefs.add(rec.xref);
  const reroute = (n: GedNode): void => {
    const v = n.value;
    if (SHARED_RECORD_TAGS.has(n.tag) && v && /^@[^@]+@$/.test(v) && v !== "@VOID@"
        && !compareXrefs.has(v) && !map.has(v) && used.has(v)) {
      map.set(v, freshXref(n.tag));
    }
    for (const c of n.children) reroute(c);
  };
  for (const rec of compareRecords) for (const c of rec.children) reroute(c);
  return map;
}

/** Deep-clone `n`, substituting any SOUR/REPO/NOTE/SNOTE/OBJE pointer values —
 *  and vendor-tag pointers to a record `sourMap` knows — via `sourMap`. */
export function cloneNodeRemapped(n: GedNode, sourMap: SourXrefMap): GedNode {
  // Unparsed (`verbatim`) lines are never carried from one file into another.
  const children = n.children
    .filter((ch) => ch.verbatim === undefined)
    .map((ch) => cloneNodeRemapped(ch, sourMap));
  const c: GedNode = { level: n.level, tag: n.tag, children };
  if (n.xref !== undefined) c.xref = n.xref;
  // The escaped-literal meaning travels; the incoming file's own at-sign and
  // spacing habits (`atBare`, `spaced`) do not — the main's target decides.
  if (n.atText !== undefined) c.atText = n.atText;
  if (n.value !== undefined) {
    // An escaped `@...@` literal (`atText === value`) is text, never a pointer.
    const isEscapedLiteral = n.atText === n.value;
    // A vendor tag (`_PHOTO @O1@`) naming one of the incoming file's shared
    // records points at it as surely as the standard tag does.
    const isSharedPointer = !isEscapedLiteral && /^@[^@]+@$/.test(n.value) &&
      (SHARED_RECORD_TAGS.has(n.tag) || (n.tag.startsWith("_") && sourMap.has(n.value)));
    c.value = isSharedPointer ? (sourMap.get(n.value) ?? n.value) : n.value;
  }
  return c;
}

/**
 * Pointer-valued tags that must not travel with a node cloned wholesale from
 * the compare file: they reference individuals, families, or submitters in the
 * *compare* file's xref namespace, so in the main they would either dangle
 * or — worse — silently resolve to an unrelated record that happens to share
 * the xref. Family links (FAMC/FAMS, incl. the event-level FAMC under
 * ADOP/BIRT) are re-stitched structurally by the merge itself; associations
 * and submitter links have no import path and are dropped (reported as
 * deferred by the caller).
 */
const FOREIGN_POINTER_TAGS = new Set(["FAMC", "FAMS", "ASSO", "ALIA", "SUBM", "ANCI", "DESI"]);

/**
 * Remove every foreign-pointer node (see `FOREIGN_POINTER_TAGS`) from a
 * subtree about to be inserted into the main. Returns the tags removed, so
 * the caller can report dropped links.
 *
 * `ASSO` is the exception: an association names a person the merge is very
 * likely bringing across too, so instead of being dropped it is marked
 * `foreignPointer` and resolved once every record is placed (see
 * `remapMergedAssociations`). Only what the merge cannot resolve is dropped —
 * and it says so then, when it is actually true.
 *
 * A vendor tag (`_SHAR`, `_ASSO`, …) whose pointer names a person or family
 * of the incoming file (per `isIncomingRecord`) is an association by another
 * name and is marked the same way: no fixed list knows every vendor's tags,
 * and one left alone would land on whatever main record shares the xref.
 */
export function stripForeignPointers(node: GedNode, isIncomingRecord?: (xref: string) => boolean): string[] {
  const removed: string[] = [];
  const walk = (n: GedNode): void => {
    n.children = n.children.filter((c) => {
      const pointer = c.value && /^@[^@]+@$/.test(c.value.trim()) ? c.value.trim() : undefined;
      if (pointer && c.tag.startsWith("_") && isIncomingRecord?.(pointer)) {
        c.foreignPointer = true;
        return true;
      }
      if (FOREIGN_POINTER_TAGS.has(c.tag) && pointer) {
        // The family an LDS sealing to parents names is very likely the
        // person's own birth family, which the merge brings across too: kept
        // and marked, then pointed at its main-side record once the families
        // are placed (see `remapSealingFamilies`).
        if (c.tag === "ASSO" || (c.tag === "FAMC" && n.tag === "SLGC" && isIncomingRecord?.(pointer))) {
          c.foreignPointer = true;
          return true;
        }
        removed.push(c.tag);
        return false;
      }
      return true;
    });
    for (const c of n.children) walk(c);
  };
  walk(node);
  return removed;
}

/**
 * Point the `FAMC` of each imported LDS sealing to parents (`SLGC`) — kept and
 * marked by {@link stripForeignPointers}, still naming a family of the incoming
 * file — at the main-side family that family became: the one among the
 * person's own birth families in the merged output whose spouses are that
 * family's spouses as the merge resolved them. A sealing whose family did not
 * come across (or cannot be told apart from another) loses the pointer rather
 * than keep one that dangles or names the wrong family; each such record is
 * returned, for the caller to report.
 *
 * Runs before `remapMergedAssociations`, which resolves every other marked
 * pointer as a person.
 */
export function remapSealingFamilies(
  people: GedNode[],
  allRecords: GedNode[],
  compare: Dataset,
  resolve: (incomingId: string) => string | undefined,
  /** The main's version: 7.0 keeps a sealing whose family did not come across
   *  as `FAMC @VOID@`, since SLGC requires its FAMC. */
  version?: GedcomVersion,
): string[] {
  const dropped: string[] = [];
  const families = new Map(allRecords.filter((r) => r.tag === "FAM" && r.xref).map((r) => [r.xref!, r]));
  for (const person of people) {
    if (person.tag !== "INDI") continue;
    for (const sealing of childrenByTag(person, "SLGC")) {
      sealing.children = sealing.children.filter((c) => {
        if (c.tag !== "FAMC" || !c.foreignPointer) return true;
        delete c.foreignPointer;
        const target = sealingFamilyTarget(person, compare.families.get(c.value?.trim() ?? ""), families, resolve);
        if (target) {
          c.value = target;
          return true;
        }
        dropped.push(person.xref ?? "");
        if (version !== "7.0") return false;
        c.value = "@VOID@";
        return true;
      });
    }
  }
  return dropped;
}

function sealingFamilyTarget(
  person: GedNode,
  incomingFam: Family | undefined,
  families: Map<string, GedNode>,
  resolve: (incomingId: string) => string | undefined,
): string | undefined {
  if (!incomingFam) return undefined;
  const husband = incomingFam.husband ? resolve(incomingFam.husband) : undefined;
  const wife = incomingFam.wife ? resolve(incomingFam.wife) : undefined;
  // A parent the incoming family names but the merge did not bring across
  // leaves nothing to recognise the family by.
  if ((incomingFam.husband && !husband) || (incomingFam.wife && !wife)) return undefined;
  const candidates = childrenByTag(person, "FAMC")
    .map((f) => f.value?.trim() ?? "")
    .filter((id) => {
      const fam = families.get(id);
      if (!fam) return false;
      return (!husband || firstChild(fam, "HUSB")?.value?.trim() === husband)
        && (!wife || firstChild(fam, "WIFE")?.value?.trim() === wife);
    });
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * After all merge decisions have been applied, scan the merged output for
 * shared-record (SOUR/REPO/NOTE/SNOTE/OBJE) xref pointers that don't yet have a
 * corresponding top-level record and import them from the compare file.
 * Handles transitive dependencies (a SOUR that references a REPO or OBJE that
 * also needs importing) by iterating to fixpoint. The `sourMap` ensures
 * imported records land under the correct output xref and that any pointers
 * inside them are also remapped.
 */
export function importSourRecords(
  records: GedNode[],
  compare: Dataset,
  sourMap: SourXrefMap,
  customTags: Record<string, CustomTagNode[]>,
  /** Output xrefs to bring across even when nothing in the merge names them —
   *  a whole-file merge passes every one `sourMap` holds. One the main file
   *  already has (the same content, mapped onto the main's record) is skipped
   *  as any present record is. */
  alsoImport?: Iterable<string>,
): GedNode[] {
  const importedNodes: GedNode[] = [];
  const extra = [...(alsoImport ?? [])];
  // Reverse map: output xref → compare xref.
  const reverseMap = new Map<string, string>();
  for (const [cXref, outXref] of sourMap) reverseMap.set(outXref, cXref);

  // Indexed lookup for compare shared records.
  const compareIndex = new Map<string, GedNode>();
  for (const rec of compare.records) {
    if (SHARED_RECORD_TAGS.has(rec.tag) && rec.xref) compareIndex.set(rec.xref, rec);
  }

  // Vendor tags count too (`_PHOTO @O1@`): only an xref the map promised to an
  // incoming shared record is ever imported (below), whatever names it.
  const collectSourRefs = (node: GedNode, out: Set<string>): void => {
    if ((SHARED_RECORD_TAGS.has(node.tag) || node.tag.startsWith("_")) && node.value && /^@[^@]+@$/.test(node.value)) {
      out.add(node.value);
    }
    for (const child of node.children) collectSourRefs(child, out);
  };

  // An incoming media record that names no file (`1 FILE` with nothing after
  // it) carries nothing to show and nothing to match on: it is not imported,
  // and the links to it go too rather than pointing at nothing.
  const fileless = new Set<string>();

  // Iterate to fixpoint: importing a SOUR may introduce a REPO reference.
  // The file is scanned once; each later round reads only what the round
  // before brought in, and a round's records are inserted together — a scan
  // and an insert per imported record is quadratic on a large import.
  const presentXrefs = new Set<string>();
  for (const r of records) if (r.xref) presentXrefs.add(r.xref);
  let needed = new Set<string>(extra);
  for (const rec of records) collectSourRefs(rec, needed);
  while (needed.size > 0) {
    const batch: GedNode[] = [];
    for (const outXref of needed) {
      if (presentXrefs.has(outXref) || fileless.has(outXref)) continue;
      // Only an xref the map promised to an incoming record is imported: any
      // other missing target is a pointer the main itself left dangling.
      const cXref = reverseMap.get(outXref);
      const cRec = cXref ? compareIndex.get(cXref) : undefined;
      if (!cRec) continue;
      if (cRec.tag === "OBJE" && !childrenByTag(cRec, "FILE").some((f) => f.value?.trim())) {
        fileless.add(outXref);
        continue;
      }
      const imported = cloneNodeRemapped(cRec, sourMap);
      imported.xref = outXref;
      collectCustomTags(imported, customTags);
      presentXrefs.add(outXref);
      batch.push(imported);
      importedNodes.push(imported);
    }
    if (batch.length === 0) break;
    insertRecords(records, batch);
    needed = new Set<string>();
    for (const rec of batch) collectSourRefs(rec, needed);
  }
  if (fileless.size) {
    const drop = (node: GedNode): void => {
      node.children = node.children.filter((c) => !(c.value && fileless.has(c.value.trim())));
      for (const child of node.children) drop(child);
    };
    for (const rec of records) drop(rec);
  }
  // The inserted SOUR/OBJE/REPO records stale any cached source lookup/index
  // a later pass over this same array would otherwise reuse.
  if (importedNodes.length || fileless.size) bumpSourceCacheVersion(records);
  return importedNodes;
}

/**
 * A compare source that content-matched an existing main record is never
 * imported — but the compare file may keep page images for the very pages the
 * merged citations now cite. For every cited page the main record cannot
 * already show, this links the compare file's page `OBJE` (xref remapped)
 * onto the main record; the follow-up `importSourRecords` then imports the
 * `OBJE` records those new links reference. Without this, citations arrive
 * with `PAGE n` while their page images are silently dropped.
 */
export function foldMatchedSourcePages(records: GedNode[], compare: Dataset, sourMap: SourXrefMap): void {
  // Source xref → the pages its citations in the merged output name.
  const citedPages = new Map<string, Set<string>>();
  const collect = (node: GedNode): void => {
    if (node.tag === "SOUR" && !node.xref && node.value && /^@[^@]+@$/.test(node.value.trim())) {
      const page = childText(node, "PAGE");
      if (page) {
        const key = node.value.trim();
        let pages = citedPages.get(key);
        if (!pages) citedPages.set(key, (pages = new Set()));
        pages.add(page);
      }
    }
    for (const child of node.children) collect(child);
  };
  for (const rec of records) collect(rec);
  if (!citedPages.size) return;

  const mainObje = buildObjeIndex(records);
  const compareObje = buildObjeIndex(compare.records);
  // Built once: the loop below adds OBJE lines under source records but never
  // adds or removes a top-level record, so both indexes stay valid throughout.
  const mainSources = buildSourceIndex(records);
  const compareSources = buildSourceIndex(compare.records);
  let changed = false;
  for (const [cXref, outXref] of sourMap) {
    const pages = citedPages.get(outXref);
    if (!pages?.size) continue;
    // Only a *pre-existing* main record needs the fold: a fresh-xref import
    // brings the whole compare record across, page links included.
    const mainRec = mainSources.get(outXref);
    if (!mainRec) continue;
    const compareRec = compareSources.get(cXref);
    if (!compareRec) continue;
    const covered = mainRec.children
      .filter((c) => c.tag === "OBJE" && c.value)
      .map((c) => mainObje.get(c.value!.trim()))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    const donors = childrenByTag(compareRec, "OBJE")
      .map((c) => ({ xref: c.value?.trim(), info: c.value ? compareObje.get(c.value.trim()) : undefined }))
      .filter((d): d is { xref: string; info: NonNullable<typeof d.info> } => Boolean(d.xref && d.info?.url));
    for (const page of pages) {
      if (covered.some((c) => matchesPage(c, page))) continue;
      const donor = donors.find((d) => matchesPage(d.info, page));
      if (!donor) continue;
      const outObje = sourMap.get(donor.xref) ?? donor.xref;
      if (mainRec.children.some((c) => c.tag === "OBJE" && c.value?.trim() === outObje)) continue;
      insertGrouped(mainRec, { level: mainRec.level + 1, tag: "OBJE", value: outObje, children: [] }, SOUR_TRAILING_TAGS);
      covered.push(donor.info);
      changed = true;
    }
  }
  if (changed) bumpSourceCacheVersion(records);
}

/**
 * Copy an incoming-only event's evidence into `eventNode` — its `SOUR`
 * citations, importing whatever top-level `SOUR`/`REPO` records they reference
 * (and those records' own `REPO` references, transitively) from `compare` into
 * `dataset.records` under a non-colliding xref, and its own attached links,
 * written the way the save would write them (see {@link placeEventLink}: the
 * source the file already keeps for that book, else one minted for a
 * recognized site, else the plain link). Returns every top-level record that
 * appeared, for the caller to build undo patches from.
 *
 * Used by Edit mode when a direct field edit (e.g. correcting a place)
 * materializes a main event from an incoming-only suggestion: once that
 * happens the event is excluded from all further merge-engine consideration
 * (see EditView's `rejectIncomingEvent`), so its evidence must be brought
 * across right now via the same logic `mergeDecisions` uses, or it is lost for
 * good — as a cemetery link on a burial was, the case this exists for.
 */
export function materializeEventSources(
  dataset: Dataset,
  compare: Dataset,
  eventNode: GedNode,
  incomingEventNode: GedNode,
  /** How this file writes links and page images. Without it an attached link
   *  can only be copied as itself, never resolved into a citation. */
  placement?: LinkPlacement,
): GedNode[] {
  const incSours = childrenByTag(incomingEventNode, "SOUR");
  const incLinks = eventLinkUrls(incomingEventNode);
  if (!incSours.length && !incLinks.length) return [];
  const before = new Set(dataset.records.filter((r) => r.xref).map((r) => r.xref as string));
  const sourMap = buildSourXrefMap(compare.records, dataset.records, mergeTargetVersion(dataset));
  for (const s of incSours) copyCitation(eventNode, s, EVENT_CHILD_ORDER, sourMap, dataset.records, placement, {});
  importSourRecords(dataset.records, compare, sourMap, {});
  if (incLinks.length) {
    const existing = new Set(eventLinkUrls(eventNode).map(linkKey));
    for (const url of incLinks) {
      const key = linkKey(url);
      if (existing.has(key)) continue;
      existing.add(key);
      if (placement) placeEventLink(eventNode, url, dataset.records, placement, reservedXrefs(sourMap));
      else insertOrdered(eventNode, { level: eventNode.level + 1, tag: EVENT_LINK_TAG, value: url, children: [] }, EVENT_CHILD_ORDER);
    }
  }
  // Everything new at the top level: the records imported from the compare
  // file, and any `SOUR`/`OBJE` a recognized link minted along the way.
  const added = dataset.records.filter((r) => r.xref && !before.has(r.xref));
  // Lines built here may carry `level: 0`; set them from depth (`relevelRecords`).
  relevel(eventNode, eventNode.level);
  for (const r of added) relevel(r, 0);
  if (added.length) bumpSourceCacheVersion(dataset.records);
  return added;
}

/** The record-level rows that write one part of the record itself — no event,
 *  no relative — each applied by {@link applyRecordField}. A family carries
 *  `notes`, `private` and `noEvents` of them, under its `fam.<id>.` prefix. */
export const RECORD_FIELDS = [
  "sex", "nickname", "additionalNames", "nameTranslations", "fsid", "exid", "noEvents", "notes", "private",
] as const;
export type RecordField = (typeof RECORD_FIELDS)[number];

export function isRecordField(key: string): key is RecordField {
  return (RECORD_FIELDS as readonly string[]).includes(key);
}

/** Write one record-level row's incoming value into `target`, the way the save
 *  does: shared by `applyRows`, the family pass and Edit's take-over. */
export function applyRecordField(
  target: GedNode,
  incoming: GedNode,
  field: RecordField,
  choice: FieldChoice,
  sourMap: SourXrefMap,
  records: GedNode[],
  order: string[],
  customTags: Record<string, CustomTagNode[]>,
  overrides?: FormatOverrides,
  /** The main file's tag for a FamilySearch id (`LinkPlacement.fsIdTag`). */
  fsIdTag?: FsIdTag,
): boolean {
  switch (field) {
    case "sex": return setChild(target, "SEX", incoming, choice, order, sourMap, undefined, customTags);
    case "nickname": return applyNickname(target, incoming, choice, sourMap, customTags);
    case "additionalNames": return applyAdditionalNames(target, incoming, choice, sourMap, customTags);
    case "notes": return applyNotes(target, incoming, choice, sourMap, order, customTags);
    case "noEvents": return applyNoEvents(target, incoming, sourMap);
    case "nameTranslations": return applyNameTranslations(target, incoming);
    case "exid": return applyExids(target, incoming);
    case "fsid": return applyFsIds(target, incoming, choice, overrides?.standard, fsIdTag);
    case "private": return applyPrivateFlag(target, records, overrides);
  }
}

/**
 * Bring one record-level row of a confirmed match into `target` now, the way
 * the save would write it ({@link applyRecordField} under the reviewer's
 * `choice`), with any `SOUR`/`REPO` records the copied lines cite imported from
 * `compare`. Returns every top-level record that appeared, for the caller to
 * build undo patches from.
 *
 * Used by Edit mode when the user takes over a previewed incoming value to edit
 * it (a name, a note, an id): the row is then resolved to "main", so the value
 * must be in the record already.
 */
export function materializeRecordField(
  dataset: Dataset,
  compare: Dataset,
  target: GedNode,
  incoming: GedNode,
  field: RecordField,
  choice: FieldChoice,
  order: string[],
  /** The main file's target format, as the save writes with it. */
  overrides?: FormatOverrides,
): GedNode[] {
  const before = new Set(dataset.records.filter((r) => r.xref).map((r) => r.xref as string));
  const sourMap = buildSourXrefMap(compare.records, dataset.records, mergeTargetVersion(dataset));
  if (!applyRecordField(target, incoming, field, choice, sourMap, dataset.records, order, {}, overrides, preferredFsIdTag(dataset, overrides))) return [];
  importSourRecords(dataset.records, compare, sourMap, {});
  const added = dataset.records.filter((r) => r.xref && !before.has(r.xref));
  // Lines built here may carry `level: 0`; set them from depth (`relevelRecords`).
  relevel(target, 0);
  for (const r of added) relevel(r, 0);
  if (added.length) bumpSourceCacheVersion(dataset.records);
  return added;
}
