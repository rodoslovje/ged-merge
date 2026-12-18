import { EDITABLE_FAM_EVENT_TAGS, INDI_EVENT_TAG_ORDER, eventDisplayLabel, familyEventLabel } from "./eventTags";
import type { Association, Dataset, GedNode, Sex } from "./types";
import { associationsIn, isVoidAssociation } from "./assoc";
import { parseDate } from "./date";
import type { ChangeReport, FieldChange, FamilySpouseInfo } from "../merge/merge";
import { displayName, nameTypeLabel } from "../match/relatives";
import { childrenByTag, firstChild, nodesEqual, recordLookup } from "./node";
import { parseName } from "./name";
import { placeNodeCoord } from "./place";
import { ADDRESS_CONTACT_TAGS, ADDRESS_PART_TAGS } from "./address";
import { isPrivateNode } from "./private";
import { exidTypeLabel, readExid } from "./exid";
import { buildObjeIndex, isPointer, objeInfoOf, sourceTitle } from "./source";
import { xrefLabel } from "./nameDisplay";
import { EDITABLE_LINK_TAGS } from "./edit/shared";
import { formatCoord } from "../geo/points";
import { NOTE_TAGS } from "./builder";
import { NO_TAGS } from "./negative";
import { RESEARCH_TAG, isResearchPointer, readResearchNote, researchText } from "./research";
import type { Translate } from "../locales/i18n";

/** Individual events the report diffs — the canonical set minus MARR, which
 *  the individual editor doesn't surface. */
const INDIVIDUAL_EVENT_TAGS = new Set(INDI_EVENT_TAG_ORDER);

const FAMILY_EVENT_TAGS = new Set(EDITABLE_FAM_EVENT_TAGS);

/** Record-level links: exactly the tags Edit shows and rewrites as links, so
 *  a removed `_LINK` cannot vanish from the preview. */
const RECORD_LINK_TAGS = new Set<string>(EDITABLE_LINK_TAGS);

/** Record children handled by their own dedicated diff passes (names, notes,
 *  links, citations, media, memberships, audit stamps) — never diffed as
 *  events, whatever their substructure. */
const NON_EVENT_TAGS = new Set([
  "NAME", "SEX", ...NOTE_TAGS, "SOUR", "OBJE", "FAMS", "FAMC", "HUSB", "WIFE", "CHIL",
  "CHAN", "CREA", "RESN", "RIN", "SUBM", "ASSO", "ALIA", "ANCI", "DESI", "EXID", ...NO_TAGS,
  ...RECORD_LINK_TAGS,
]);

/** Substructure that marks a child as event-shaped. Any tag outside the
 *  canonical event lists that carries one of these (CHRA, BAPL, MARB/MARL,
 *  vendor events, …) is still diffed as an event — bulk tools (geocode,
 *  place rename) write into every PLAC, so a whitelist here would let those
 *  changes silently vanish from the save preview. */
const EVENT_SHAPE_TAGS = new Set(["DATE", "PLAC", "ADDR", "TYPE", "CAUS", "AGNC", "AGE", "TEMP", "STAT"]);

function isEventShaped(node: GedNode): boolean {
  return node.children.some((c) => EVENT_SHAPE_TAGS.has(c.tag));
}

/** Tags to diff as events on a record: the known set, plus anything
 *  event-shaped that no dedicated pass owns. */
function eventTagsOf(before: GedNode, after: GedNode, known: Set<string>): Set<string> {
  const isEvent = (c: GedNode) => known.has(c.tag) || (!NON_EVENT_TAGS.has(c.tag) && isEventShaped(c));
  return new Set([...before.children, ...after.children].filter(isEvent).map((c) => c.tag));
}

function nodeChild(node: GedNode, tag: string): string {
  return firstChild(node, tag)?.value?.trim() ?? "";
}

function getNameParts(node: GedNode): { given: string; surname: string; nickname: string } {
  const nameNode = firstChild(node, "NAME");
  if (!nameNode) return { given: "", surname: "", nickname: "" };
  const subTags = new Map(nameNode.children.map((c) => [c.tag, c.value?.trim() ?? ""]));
  const parsed = parseName(nameNode.value, subTags);
  return { given: parsed.given ?? "", surname: parsed.surname ?? "", nickname: parsed.nickname ?? "" };
}

/** A record's display name read straight off its raw `NAME` line. */
export function displayNameFromRaw(node: GedNode): string {
  const nameNode = firstChild(node, "NAME");
  if (!nameNode) return "";
  const subTags = new Map(nameNode.children.map((c) => [c.tag, c.value?.trim() ?? ""]));
  return displayName(parseName(nameNode.value, subTags));
}

/** Summaries of every `NAME` record beyond the primary one (married/maiden/aka/…). */
function additionalNameSummaries(node: GedNode, t: Translate): string[] {
  return node.children
    .filter((c) => c.tag === "NAME")
    .slice(1)
    .map((n) => {
      const subTags = new Map(n.children.map((c) => [c.tag, c.value?.trim() ?? ""]));
      const label = displayName(parseName(n.value, subTags));
      const type = subTags.get("TYPE");
      return type ? `${nameTypeLabel(type, t)}: ${label}` : label;
    });
}

/** An external id as the report shows it: the id with the authority its TYPE
 *  names (`94TH-MVL (familysearch.org/tree/person)`). */
function exidText(value: string, node: GedNode): string {
  const type = exidTypeLabel(readExid(node)?.type);
  return type ? `${value} (${type})` : value;
}

function diffAdditionalNames(id: string, before: GedNode, after: GedNode, t: Translate): FieldChange[] {
  const diffs: FieldChange[] = [];
  const beforeNames = additionalNameSummaries(before, t);
  const afterNames = additionalNameSummaries(after, t);
  const fieldLabel = t("field.additionalNames");
  for (const v of beforeNames) {
    if (!afterNames.includes(v)) diffs.push({ recordId: id, field: fieldLabel, from: v, to: "", action: "incoming" });
  }
  for (const v of afterNames) {
    if (!beforeNames.includes(v)) diffs.push({ recordId: id, field: fieldLabel, from: "", to: v, action: "both" });
  }
  return diffs;
}

/** One-line description of a `SOUR` citation node — the cited record's title
 *  (or the inline citation text) plus the cited page. Pointers resolve through
 *  the *current* records, mirroring the media resolver's caveat. */
type SourceResolver = (node: GedNode) => string | undefined;

function makeSourceResolver(records: GedNode[]): SourceResolver {
  const titles = new Map<string, string>();
  for (const r of records) {
    if (r.tag !== "SOUR" || !r.xref) continue;
    const title = firstChild(r, "TITL")?.value?.trim();
    if (title) titles.set(r.xref, title);
  }
  return (node) => {
    const v = node.value?.trim();
    if (!v) return undefined;
    const base = isPointer(v) ? titles.get(v) ?? v : v;
    const page = firstChild(node, "PAGE")?.value?.trim();
    return page ? `${base} (${page})` : base;
  };
}

/** Diff a record's own `SOUR` citations, describing each added/removed one by
 *  its source title + page rather than the raw pointer. Multiset semantics —
 *  two citations of the same source/page are two entries. */
function diffSourceCitations(id: string, before: GedNode, after: GedNode, fieldLabel: string, resolve: SourceResolver): FieldChange[] {
  const lines = (node: GedNode) => childrenByTag(node, "SOUR").map(resolve).filter((s): s is string => !!s);
  const beforeVals = lines(before);
  const afterVals = lines(after);
  const diffs: FieldChange[] = [];
  const unmatchedAfter = [...afterVals];
  for (const v of beforeVals) {
    const i = unmatchedAfter.indexOf(v);
    if (i !== -1) unmatchedAfter.splice(i, 1);
    else diffs.push({ recordId: id, field: fieldLabel, from: v, to: "", action: "incoming" });
  }
  const unmatchedBefore = [...beforeVals];
  for (const v of afterVals) {
    const i = unmatchedBefore.indexOf(v);
    if (i !== -1) unmatchedBefore.splice(i, 1);
    else diffs.push({ recordId: id, field: fieldLabel, from: "", to: v, action: "both" });
  }
  return diffs;
}

/** An event's sub-fields kept apart (rather than joined into one display string)
 *  so a modified — not newly added/removed — event can be diffed field by field. */
type EventFieldKey =
  | "type" | "value" | "date" | "place" | "coord" | "addr" | "age" | "agency" | "note" | "cause" | "temple" | "status" | "sources" | "media";

interface EventFields extends Record<EventFieldKey, string> {
  /** Flagged private — carried alongside the text fields rather than among
   *  them: it is not part of what the event says, so it must stay out of the
   *  summary, the pairing score and the segment list. */
  private?: boolean;
}

const EVENT_FIELD_KEYS: EventFieldKey[] = ["type", "value", "date", "place", "coord", "addr", "age", "agency", "note", "cause", "temple", "status", "sources", "media"];

/** The whole address as the preview shows it: the ADDR's line, its labelled
 *  lines and the contact lines beside it — an edit to any of them must show. */
function addressFieldText(node: GedNode): string {
  const addr = firstChild(node, "ADDR");
  const lines = addr ? [addr.value, ...ADDRESS_PART_TAGS.map((tag) => firstChild(addr, tag)?.value)] : [];
  const contact = ADDRESS_CONTACT_TAGS.map((tag) => firstChild(node, tag)?.value);
  return [...lines, ...contact].map((v) => v?.trim()).filter(Boolean).join(", ");
}

/** The ages the event states: its own `AGE`, or a family event's spouses'
 *  (`♂27y ♀<20y`). */
function ageFieldText(node: GedNode): string {
  const spouseAge = (tag: string) => {
    const spouse = node.children.find((c) => c.tag === tag && !c.value?.trim());
    return spouse && firstChild(spouse, "AGE")?.value?.trim();
  };
  const own = firstChild(node, "AGE")?.value?.trim();
  const husb = spouseAge("HUSB");
  const wife = spouseAge("WIFE");
  return [own, husb && `♂${husb}`, wife && `♀${wife}`].filter(Boolean).join(" ");
}

/** The location-ish sub-fields, kept in one place so the "same event, moved"
 *  pairing pass below stays in sync when another location field is added. */
const PLACE_FIELD_KEYS: EventFieldKey[] = ["place", "coord", "addr"];

/** Keys that count towards "same event" pairing. `coord` is excluded: it is
 *  derived from the place, and after bulk geocoding many distinct PLAC
 *  strings share one village coordinate — a coord-only match must not glue
 *  two unrelated events into one "modified" row. */
const OVERLAP_KEYS = EVENT_FIELD_KEYS.filter((k) => k !== "coord");

/** The place's MAP coordinate as a display string ("46.05110, 14.50510" —
 *  the shared 5-decimal spelling, so a move of a few metres shows), so a
 *  geocode write-back (MAP LATI/LONG added under an existing PLAC) shows in
 *  the diff instead of silently disappearing. */
function placeCoord(node: GedNode): string {
  const plac = firstChild(node, "PLAC");
  const coord = plac && placeNodeCoord(plac);
  return coord ? formatCoord(coord) : "";
}

/**
 * Whether a record's `NOTE` child is flagged private. An inline note carries
 * the marker itself; a pointer note keeps it on the shared `0 @N…@ NOTE`
 * record — that is where the editor writes it (see `edit/notes`), so reading
 * only the pointer would call every shared private note public.
 */
function makeNotePrivacyResolver(records: GedNode[]): (node: GedNode) => boolean {
  const privateShared = new Set(
    records.filter((r) => NOTE_TAGS.includes(r.tag) && r.xref && isPrivateNode(r)).map((r) => r.xref!),
  );
  return (node) => {
    const v = node.value?.trim();
    return v && isPointer(v) ? privateShared.has(v) : isPrivateNode(node);
  };
}

/**
 * What a note row should say: a pointer note reads as the text of the record it
 * names, not as `@N1@`. The reader is being asked to approve a note; its xref
 * is bookkeeping and tells them nothing about what the note says.
 */
function makeNoteTextResolver(records: GedNode[]): (value: string) => string {
  const texts = new Map<string, string>();
  for (const r of records) {
    if (NOTE_TAGS.includes(r.tag) && r.xref) texts.set(r.xref, (r.value ?? "").replace(/\s+/g, " ").trim());
  }
  return (value) => (isPointer(value) ? texts.get(value) || value : value);
}

function eventFields(node: GedNode, resolveSource: SourceResolver, nameMedia: MediaNamer): EventFields {
  const get = (tag: string) => firstChild(node, tag)?.value?.trim() ?? "";
  // node.value carries the event's own title (e.g. "1 OCCU Engineer") for
  // tags like OCCU/EDUC/RETI — include it or a title-only edit won't change
  // the summary and the diff silently drops the change. Citations are part of
  // the summary for the same reason — adding a source to an event must show.
  const sources = childrenByTag(node, "SOUR").map(resolveSource).filter(Boolean).join(", ");
  // …and so is the page image beside them: a file whose habit is to keep page
  // links on events gets one attached with every citation the source tools
  // write, and a preview that showed the citation alone left the reader asking
  // whether the page came with it.
  const media = childrenByTag(node, "OBJE").map(nameMedia).filter(Boolean).join(", ");
  return { type: get("TYPE"), value: node.value?.trim() ?? "", date: get("DATE"), place: get("PLAC"), coord: placeCoord(node), addr: addressFieldText(node), age: ageFieldText(node), agency: get("AGNC"), note: firstChild(node, NOTE_TAGS)?.value?.trim() ?? "", cause: get("CAUS"), temple: get("TEMP"), status: get("STAT"), sources, media, private: isPrivateNode(node) || undefined };
}

function eventSummary(f: EventFields): string {
  return EVENT_FIELD_KEYS.map((k) => f[k]).filter(Boolean).join(" · ") || "…";
}

/** Count of sub-fields two event instances share — used to recognize a before/after
 *  pair as "the same event, modified" rather than an unrelated add+remove pair. */
function eventOverlapScore(a: EventFields, b: EventFields): number {
  return OVERLAP_KEYS.reduce((n, k) => n + (a[k] && a[k] === b[k] ? 1 : 0), 0);
}

/** Builds the segmented diff for one event instance that was modified in place:
 *  each present sub-field is marked "changed" (highlighted), "same" (left in its
 *  normal incoming-data color), or "removed" (struck through) — instead of treating
 *  the whole event summary as one freshly added/removed value. */
function diffEventOccurrence(id: string, before: EventFields, after: EventFields, fieldLabel: string): FieldChange {
  const segments: FieldChange["segments"] = [];
  for (const k of EVENT_FIELD_KEYS) {
    if (after[k])
      segments.push({
        text: after[k],
        state: after[k] === before[k] ? "same" : "changed",
        // What is being given up, where the piece replaced something: a place
        // rewritten to the register's wording read as a plain green line, with
        // no way to see what it had been.
        ...(before[k] && before[k] !== after[k] ? { from: before[k] } : {}),
      });
    else if (before[k]) segments.push({ text: before[k], state: "removed" });
  }
  // The flag as the event will stand in the saved file — an edit that marked it
  // private is exactly what the preview must show.
  return {
    recordId: id,
    field: fieldLabel,
    from: eventSummary(before),
    to: eventSummary(after),
    action: "both",
    group: fieldLabel,
    segments,
    private: after.private,
    ...(!!before.private !== !!after.private ? { privacyChanged: true } : {}),
  };
}

function diffEventSet(
  id: string,
  before: GedNode,
  after: GedNode,
  tags: Set<string>,
  label: (tag: string) => string,
  resolveSource: SourceResolver,
  nameMedia: MediaNamer,
): FieldChange[] {
  const diffs: FieldChange[] = [];
  for (const tag of tags) {
    const beforeFields = childrenByTag(before, tag).map((c) => eventFields(c, resolveSource, nameMedia));
    const afterFields  = childrenByTag(after, tag).map((c) => eventFields(c, resolveSource, nameMedia));
    const fieldLabel = label(tag);
    const usedB = new Set<number>();
    const usedA = new Set<number>();

    // Exact matches are unchanged events — drop them before pairing the rest.
    // The private flag is not part of the summary (it says nothing about what
    // the event *is*, and must not split a pairing), so it is compared here on
    // its own: marking an event private is a real change, and dropping the pair
    // as identical would leave the save preview with nothing to show for it.
    for (let bi = 0; bi < beforeFields.length; bi++) {
      for (let ai = 0; ai < afterFields.length; ai++) {
        if (usedA.has(ai)) continue;
        if (
          eventSummary(beforeFields[bi]) === eventSummary(afterFields[ai]) &&
          !!beforeFields[bi].private === !!afterFields[ai].private
        ) {
          usedB.add(bi); usedA.add(ai);
          break;
        }
      }
    }

    // Among what's left, greedily pair instances that still share a sub-field —
    // that's the same event with an edit, not an unrelated add+remove.
    const candidates: { bi: number; ai: number; score: number }[] = [];
    for (let bi = 0; bi < beforeFields.length; bi++) {
      if (usedB.has(bi)) continue;
      for (let ai = 0; ai < afterFields.length; ai++) {
        if (usedA.has(ai)) continue;
        const score = eventOverlapScore(beforeFields[bi], afterFields[ai]);
        if (score >= 1) candidates.push({ bi, ai, score });
      }
    }
    candidates.sort((x, y) => y.score - x.score);
    for (const { bi, ai } of candidates) {
      if (usedB.has(bi) || usedA.has(ai)) continue;
      usedB.add(bi); usedA.add(ai);
      diffs.push(diffEventOccurrence(id, beforeFields[bi], afterFields[ai], fieldLabel));
    }

    // Secondary pass: pair place/addr-only events where all other sub-fields
    // agree (including both empty). eventOverlapScore requires a truthy match,
    // so place-only events score 0 and miss the first pass — but they are
    // clearly the same event with an edited location, not a remove+add pair.
    const nonPlaceKeys = EVENT_FIELD_KEYS.filter((k) => !PLACE_FIELD_KEYS.includes(k));
    for (let bi = 0; bi < beforeFields.length; bi++) {
      if (usedB.has(bi)) continue;
      for (let ai = 0; ai < afterFields.length; ai++) {
        if (usedA.has(ai)) continue;
        if (nonPlaceKeys.every(k => beforeFields[bi][k] === afterFields[ai][k])) {
          usedB.add(bi); usedA.add(ai);
          diffs.push(diffEventOccurrence(id, beforeFields[bi], afterFields[ai], fieldLabel));
          break;
        }
      }
    }

    // Whatever's still unmatched is a genuine removal or a genuine new event.
    for (let bi = 0; bi < beforeFields.length; bi++) {
      if (usedB.has(bi)) continue;
      diffs.push({ recordId: id, field: fieldLabel, from: eventSummary(beforeFields[bi]), to: "", action: "incoming", group: fieldLabel, private: beforeFields[bi].private });
    }
    for (let ai = 0; ai < afterFields.length; ai++) {
      if (usedA.has(ai)) continue;
      diffs.push({ recordId: id, field: fieldLabel, from: "", to: eventSummary(afterFields[ai]), action: "both", group: fieldLabel, private: afterFields[ai].private });
    }
  }
  return diffs;
}

function diffStringSet(
  id: string,
  before: GedNode,
  after: GedNode,
  tagFilter: (tag: string) => boolean,
  fieldLabel: string,
  asLinks = false,
  /** Whether the node carrying a value is flagged private. Defaults to reading
   *  the node itself; the NOTE call passes a resolver that also follows a
   *  pointer note to the shared record holding its flag. */
  isPrivate: (node: GedNode) => boolean = isPrivateNode,
  /** How a stored value reads in the report — see {@link makeNoteTextResolver}.
   *  Identity for every caller but the NOTE one. */
  display: (value: string, node: GedNode) => string = (v) => v,
): FieldChange[] {
  const diffs: FieldChange[] = [];
  // Kept as node/value pairs rather than bare strings: a NOTE may be flagged
  // private, and the preview marks the row with the 🔒 the editor shows on it.
  const valuesOf = (node: GedNode) =>
    node.children
      .filter((c) => tagFilter(c.tag))
      .map((c) => {
        const value = c.value?.trim() ?? "";
        // Matching stays on the stored value (a pointer is only "the same note"
        // as the same pointer); only what the row *shows* is resolved.
        return { value, text: display(value, c), private: isPrivate(c) || undefined };
      })
      .filter((v) => v.value);
  const beforeVals = valuesOf(before);
  const afterVals = valuesOf(after);
  const has = (list: { value: string }[], v: string) => list.some((x) => x.value === v);
  for (const v of beforeVals) {
    if (!has(afterVals, v.value)) diffs.push({ recordId: id, field: fieldLabel, from: v.text, to: "", action: "incoming", private: v.private });
  }
  const added = afterVals.filter((v) => !has(beforeVals, v.value));
  if (asLinks) {
    // Render added record-level links as the same 🔗 icons (with the URL as a
    // tooltip) the main UI uses, rather than a separate "+ url" text row.
    if (added.length) diffs.push({ recordId: id, field: fieldLabel, from: "", to: "", action: "both", links: added.map((v) => v.value) });
  } else {
    for (const v of added) {
      diffs.push({ recordId: id, field: fieldLabel, from: "", to: v.text, action: "both", private: v.private });
    }
    // A note whose text stayed put but whose privacy flag moved. Nothing a
    // value diff can see changed, so this row would not exist — and marking an
    // existing note private is exactly the kind of change the last screen
    // before a download has to show. The value is carried as an unchanged
    // segment, so it reads as context rather than as something newly added.
    for (const v of afterVals) {
      const was = beforeVals.find((b) => b.value === v.value);
      if (!was || !!was.private === !!v.private) continue;
      diffs.push({
        recordId: id,
        field: fieldLabel,
        from: v.text,
        to: v.text,
        action: "both",
        segments: [{ text: v.text, state: "same" }],
        private: v.private,
        privacyChanged: true,
      });
    }
  }
  return diffs;
}

/** A photo's full file path plus a one-line summary of its descriptive
 *  metadata (title/date/place/description), used to detect added/removed/edited
 *  photos in the diff. */
interface MediaDesc {
  path: string;
  meta: string;
}

/**
 * A resolver from a record's `OBJE` child to its {@link MediaDesc} — read from
 * the inline node, or (for a `@O@` pointer) the shared record's content via
 * `objeIndex`. URL-only objects (web links, not photos) and unresolvable
 * pointers (e.g. a shared record pruned on removal) return undefined.
 *
 * Note: a pointer resolves through the *current* records on both sides of the
 * diff, so a metadata-only edit to a shared `OBJE` isn't detectable here — only
 * inline photos surface metadata changes.
 */
type MediaResolver = (node: GedNode) => MediaDesc | undefined;

/**
 * What one `OBJE` child is called on an event's line — the media's own title
 * where it has one (the source tools name a page after its book), else the
 * file name or the address it points at. Unlike {@link MediaResolver} this
 * speaks for web links too: a register page attached beside its citation is a
 * link, and it is the thing the reader is checking for.
 */
type MediaNamer = (node: GedNode) => string;

function makeMediaNamer(records: GedNode[]): MediaNamer {
  const objeIndex = buildObjeIndex(records);
  return (node) => {
    const ptr = node.value?.trim();
    const info = ptr && isPointer(ptr) ? objeIndex.get(ptr) : objeInfoOf(node);
    if (!info) return ptr ?? "";
    // A local file is known by its own name, a page by its address. Splitting a
    // URL on "/" the way a path is split named an untitled register page after
    // its query string — a chip reading "?pg=24" says nothing about the page it
    // opens, and nothing about which book it belongs to.
    const name = info.title?.trim() || (info.url ? info.url : info.file?.split(/[\\/]/).pop()) || ptr || "";
    return name ? `${info.url ? "🔗" : "🖼"} ${name}` : "";
  };
}

/** What a page image linked on the record *itself* is called — the same
 *  `🔗 name` the event lines carry. Photos are {@link diffMedia}'s business,
 *  which describes them by file path and deliberately skips URL media; a page
 *  image attached beside a record-level citation fell between the two and left
 *  the record marked as changed with nothing said about it. */
function makePageMediaNamer(records: GedNode[]): MediaNamer {
  const objeIndex = buildObjeIndex(records);
  return (node) => {
    const ptr = node.value?.trim();
    const info = ptr && isPointer(ptr) ? objeIndex.get(ptr) : objeInfoOf(node);
    if (!info?.url) return "";
    return `🔗 ${info.title?.trim() || info.url}`;
  };
}

/** Page images added to or removed from a record's own `OBJE` children. */
function diffPageMedia(id: string, before: GedNode, after: GedNode, fieldLabel: string, name: MediaNamer): FieldChange[] {
  const named = (node: GedNode) => new Set(childrenByTag(node, "OBJE").map(name).filter(Boolean));
  const beforeSet = named(before);
  const afterSet = named(after);
  const diffs: FieldChange[] = [];
  for (const v of beforeSet) {
    if (!afterSet.has(v)) diffs.push({ recordId: id, field: fieldLabel, from: v, to: "", action: "incoming", noLabel: true });
  }
  for (const v of afterSet) {
    if (!beforeSet.has(v)) diffs.push({ recordId: id, field: fieldLabel, from: "", to: v, action: "both", noLabel: true });
  }
  return diffs;
}

function makeMediaResolver(records: GedNode[]): MediaResolver {
  const objeIndex = buildObjeIndex(records);
  return (node) => {
    const ptr = node.value?.trim();
    const info = ptr && isPointer(ptr) ? objeIndex.get(ptr) : objeInfoOf(node);
    if (!info || !info.file || info.url) return undefined;
    const meta = [info.title, info.date, info.place, info.description].filter(Boolean).join(" · ");
    return { path: info.file, meta };
  };
}

/** Diff a record's photos (`OBJE`), reporting each one added, removed, or (for
 *  inline photos) edited, as a self-describing one-liner — `path` plus its
 *  metadata. Rows are `noLabel`, so the preview shows them without a prefix. */
function diffMedia(id: string, before: GedNode, after: GedNode, fieldLabel: string, resolve: MediaResolver): FieldChange[] {
  const descs = (node: GedNode) =>
    childrenByTag(node, "OBJE").map(resolve).filter((d): d is MediaDesc => !!d);
  const beforeByPath = new Map(descs(before).map((d) => [d.path, d]));
  const afterByPath = new Map(descs(after).map((d) => [d.path, d]));
  const line = (d: MediaDesc) => (d.meta ? `${d.path} — ${d.meta}` : d.path);
  const diffs: FieldChange[] = [];
  for (const [path, d] of beforeByPath) {
    if (!afterByPath.has(path)) diffs.push({ recordId: id, field: fieldLabel, from: line(d), to: "", action: "incoming", noLabel: true });
  }
  for (const [path, d] of afterByPath) {
    const prev = beforeByPath.get(path);
    if (!prev) diffs.push({ recordId: id, field: fieldLabel, from: "", to: line(d), action: "both", noLabel: true });
    else if (prev.meta !== d.meta) diffs.push({ recordId: id, field: fieldLabel, from: "", to: line(d), action: "both", noLabel: true });
  }
  return diffs;
}

function diffIndividualNodes(id: string, before: GedNode, after: GedNode, t: Translate, resolveMedia: MediaResolver, resolveSource: SourceResolver, notePrivate: (node: GedNode) => boolean, noteText: (value: string) => string, nameMedia: MediaNamer, namePageMedia: MediaNamer): FieldChange[] {
  const diffs: FieldChange[] = [];
  const check = (field: string, from: string, to: string, identity?: boolean) => {
    if (from !== to) diffs.push({ recordId: id, field, from, to, action: "incoming", identity });
  };

  const beforeName = getNameParts(before);
  const afterName = getNameParts(after);
  check(t("field.given"),   beforeName.given,    afterName.given,    true);
  check(t("field.surname"),  beforeName.surname,  afterName.surname,  true);
  check(t("field.nickname"), beforeName.nickname, afterName.nickname);
  check(t("field.sex"),      nodeChild(before, "SEX"), nodeChild(after, "SEX"), true);
  diffs.push(...diffAdditionalNames(id, before, after, t));

  const evTags = eventTagsOf(before, after, INDIVIDUAL_EVENT_TAGS);
  diffs.push(...diffEventSet(id, before, after, evTags, (tag) => eventDisplayLabel(tag, t), resolveSource, nameMedia));
  diffs.push(...diffStringSet(id, before, after, (tag) => NOTE_TAGS.includes(tag), t("field.notes"), false, notePrivate, noteText));
  diffs.push(...diffStringSet(id, before, after, (tag) => tag === "_FID" || tag === "_FSFTID", t("field.fsid")));
  diffs.push(...diffStringSet(id, before, after, (tag) => tag === "EXID", t("field.exid"), false, undefined, exidText));
  diffs.push(...diffStringSet(id, before, after, (tag) => NO_TAGS.includes(tag), t("field.noEvents"), false, undefined, (v) => eventDisplayLabel(v, t)));
  diffs.push(...diffStringSet(id, before, after, (tag) => RECORD_LINK_TAGS.has(tag), t("field.sources"), true));
  diffs.push(...diffSourceCitations(id, before, after, t("field.sources"), resolveSource));
  diffs.push(...diffMedia(id, before, after, t("field.media"), resolveMedia));
  diffs.push(...diffPageMedia(id, before, after, t("field.media"), namePageMedia));

  return diffs;
}

/** Diffs a family's HUSB/WIFE/CHIL pointers, reporting members added or removed
 *  (e.g. by deleting a person, or detaching/connecting a relative) by display name. */
function diffFamilyMembership(
  id: string,
  before: GedNode,
  after: GedNode,
  t: Translate,
  resolveName: (xref: string) => string,
): FieldChange[] {
  const diffs: FieldChange[] = [];

  for (const [tag, fieldKey] of [["HUSB", "field.husband"], ["WIFE", "field.wife"]] as const) {
    const beforeVal = nodeChild(before, tag);
    const afterVal = nodeChild(after, tag);
    if (beforeVal === afterVal) continue;
    const fieldLabel = t(fieldKey);
    if (beforeVal) diffs.push({ recordId: id, field: fieldLabel, from: resolveName(beforeVal), to: "", action: "incoming" });
    if (afterVal) diffs.push({ recordId: id, field: fieldLabel, from: "", to: resolveName(afterVal), action: "both" });
  }

  const beforeChildren = childrenByTag(before, "CHIL").map((c) => c.value?.trim() ?? "").filter(Boolean);
  const afterChildren = childrenByTag(after, "CHIL").map((c) => c.value?.trim() ?? "").filter(Boolean);
  for (const cid of beforeChildren) {
    if (!afterChildren.includes(cid)) diffs.push({ recordId: id, field: t("field.child"), from: resolveName(cid), to: "", action: "incoming" });
  }
  for (const cid of afterChildren) {
    if (!beforeChildren.includes(cid)) diffs.push({ recordId: id, field: t("field.child"), from: "", to: resolveName(cid), action: "both" });
  }

  return diffs;
}

function diffFamilyNodes(
  id: string,
  before: GedNode,
  after: GedNode,
  t: Translate,
  resolveName: (xref: string) => string,
  resolveMedia: MediaResolver,
  resolveSource: SourceResolver,
  notePrivate: (node: GedNode) => boolean,
  noteText: (value: string) => string,
  nameMedia: MediaNamer,
  namePageMedia: MediaNamer,
): FieldChange[] {
  const diffs: FieldChange[] = [];

  diffs.push(...diffFamilyMembership(id, before, after, t, resolveName));

  const evTags = eventTagsOf(before, after, FAMILY_EVENT_TAGS);
  diffs.push(...diffEventSet(id, before, after, evTags, (tag) => familyEventLabel(tag, t), resolveSource, nameMedia));
  diffs.push(...diffStringSet(id, before, after, (tag) => NO_TAGS.includes(tag), t("field.noEvents"), false, undefined, (v) => eventDisplayLabel(v, t)));
  diffs.push(...diffStringSet(id, before, after, (tag) => NOTE_TAGS.includes(tag), t("field.notes"), false, notePrivate, noteText));
  diffs.push(...diffStringSet(id, before, after, (tag) => RECORD_LINK_TAGS.has(tag), t("field.sources"), true));
  diffs.push(...diffSourceCitations(id, before, after, t("field.sources"), resolveSource));
  diffs.push(...diffMedia(id, before, after, t("field.media"), resolveMedia));
  diffs.push(...diffPageMedia(id, before, after, t("field.media"), namePageMedia));

  return diffs;
}

/**
 * The research notes a record is filed under, as the report words them: the
 * note's own text, led by the event it is about when it is about one. A note
 * is a pointer line (`_RESEARCH @RN1@`) on the record or on one of its events,
 * which no typed pass reads — left to the raw-line fallback it arrived as
 * "DEAT (+2)", and the note the reader had just written was nowhere in it.
 */
function diffResearchPointers(
  id: string,
  before: GedNode,
  after: GedNode,
  fieldLabel: string,
  eventLabel: (tag: string) => string,
  noteLabel: (xref: string) => string,
): FieldChange[] {
  const filed = (node: GedNode) => {
    const out = new Map<string, string>();
    for (const child of node.children) {
      if (isResearchPointer(child)) {
        const xref = child.value!.trim();
        out.set(xref, noteLabel(xref));
        continue;
      }
      for (const sub of child.children) {
        if (!isResearchPointer(sub)) continue;
        const xref = sub.value!.trim();
        out.set(`${child.tag} ${xref}`, `${eventLabel(child.tag)} — ${noteLabel(xref)}`);
      }
    }
    return out;
  };
  const was = filed(before);
  const now = filed(after);
  const diffs: FieldChange[] = [];
  for (const [key, text] of was) {
    if (!now.has(key)) diffs.push({ recordId: id, field: fieldLabel, from: text, to: "", action: "incoming" });
  }
  for (const [key, text] of now) {
    if (!was.has(key)) diffs.push({ recordId: id, field: fieldLabel, from: "", to: text, action: "both" });
  }
  return diffs;
}

/** One line of a record's own structure, as the file writes it — `TAG value`,
 *  with the count of lines beneath where it has any. A pointer value is
 *  labelled the way the rest of the report labels one. */
function rawLineSummary(node: GedNode, labelFor: (xref: string) => string | undefined): string {
  const value = node.value?.trim() ?? "";
  const shown = value && isPointer(value) ? labelFor(value) ?? value : value;
  const nested = node.children.length ? ` (+${node.children.length})` : "";
  return `${node.tag}${shown ? ` ${shown}` : ""}${nested}`;
}

/**
 * The people a record names — one line each, with the event they belong to and
 * the role: "Baptism — Jožefa Pezdirc (godmother)".
 *
 * Read off the raw tree so a snapshot (which has no typed projection) can be
 * summarized the same way as the live record.
 */
function associationSummaries(
  node: GedNode,
  t: Translate,
  labelFor: (xref: string) => string | undefined,
  sexFor: (xref: string) => Sex | undefined,
): string[] {
  const out: string[] = [];
  const describe = (assoc: Association, event?: GedNode) => {
    const void_ = isVoidAssociation(assoc);
    const who = void_
      ? assoc.name || assoc.targetId
      : labelFor(assoc.targetId) ?? assoc.name ?? assoc.targetId;
    // The exact word where the associate's sex is known, as the event rows
    // write it — a report that says "boter/botra" of a woman reads as a draft.
    const sex = void_ ? undefined : sexFor(assoc.targetId);
    const role =
      assoc.roleText?.trim() ||
      t(`assoc.role.${assoc.role}`, { context: sex === "M" || sex === "F" ? sex : undefined });
    // Named with its year, as the event row is: a person may have two
    // Educations, and "Education" alone does not say which one gained a name.
    let where = "";
    if (event) {
      const name = eventDisplayLabel(event.tag, t);
      const year = parseDate(firstChild(event, "DATE")?.value ?? "")?.year;
      where = `${year ? `${name} ${year}` : name} — `;
    }
    out.push(`${where}${who} (${role})`);
  };
  for (const assoc of associationsIn(node)) describe(assoc);
  for (const child of node.children) {
    if (child.tag === "ASSO" || child.tag === "_ASSO") continue;
    for (const assoc of associationsIn(child)) describe(assoc, child);
  }
  return out;
}

/**
 * Godparents, witnesses and officiants added to or taken off a record.
 *
 * Without this the save preview said "other lines: + BAPM (+9)": the event
 * passes describe an event's date, place and citations, and an association is
 * none of those, so a baptism that gained two godparents reached the reader as
 * a count of raw lines. Nobody can check that against what they meant to do.
 */
function diffAssociations(
  id: string,
  before: GedNode,
  after: GedNode,
  t: Translate,
  labelFor: (xref: string) => string | undefined,
  sexFor: (xref: string) => Sex | undefined,
): FieldChange[] {
  const was = associationSummaries(before, t, labelFor, sexFor);
  const now = associationSummaries(after, t, labelFor, sexFor);
  const field = t("assoc.heading");
  const diffs: FieldChange[] = [];
  // Compared as multisets: the same person may be named at two events, and one
  // of the two going is a change the reader must see.
  const remaining = [...was];
  for (const line of now) {
    const at = remaining.indexOf(line);
    if (at === -1) diffs.push({ recordId: id, field, from: "", to: line, action: "both" });
    else remaining.splice(at, 1);
  }
  for (const line of remaining) diffs.push({ recordId: id, field, from: line, to: "", action: "incoming" });
  return diffs;
}

/**
 * The last word on a record the typed passes had nothing to say about.
 *
 * Each pass above describes one kind of change — a name, an event, a citation,
 * a membership, a photo — and a record that changed in a way none of them
 * models reached the preview as a card marked EDITED with nothing under it: the
 * reader could see *that* the save would rewrite the record, never what. This
 * compares the record's own lines and names the ones that came, went or grew
 * underneath. Raw GEDCOM is a poor answer; it is a far better one than silence,
 * and a line showing up here is the sign that some pass above should learn to
 * describe it properly.
 */
function diffRawLines(
  id: string,
  before: GedNode,
  after: GedNode,
  fieldLabel: string,
  labelFor: (xref: string) => string | undefined,
): FieldChange[] {
  const byTag = (node: GedNode) => {
    const map = new Map<string, string[]>();
    for (const child of node.children) {
      const line = rawLineSummary(child, labelFor);
      const list = map.get(child.tag);
      if (list) list.push(line);
      else map.set(child.tag, [line]);
    }
    return map;
  };
  const beforeTags = byTag(before);
  const afterTags = byTag(after);
  const diffs: FieldChange[] = [];
  for (const tag of new Set([...beforeTags.keys(), ...afterTags.keys()])) {
    const was = (beforeTags.get(tag) ?? []).slice().sort();
    const now = (afterTags.get(tag) ?? []).slice().sort();
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    diffs.push({
      recordId: id,
      field: fieldLabel,
      from: was.join(", "),
      to: now.join(", "),
      action: now.length ? "both" : "incoming",
    });
  }
  return diffs;
}

/**
 * When a FAMS/FAMC link is lost because its family was removed, find the
 * surviving family the relationship was folded into (during a duplicate merge,
 * two records for the same couple collapse into one). The fold target is the
 * surviving family — of the same role — that absorbed the most of the dropped
 * family's other members. Returns undefined for a genuine loss (no replacement).
 */
function findFoldTarget(
  id: string,
  droppedSnap: GedNode | undefined,
  tag: "FAMS" | "FAMC",
  dataset: Dataset,
): string | undefined {
  if (!droppedSnap) return undefined;
  const indi = dataset.individuals.get(id);
  if (!indi) return undefined;
  const others = new Set(
    droppedSnap.children
      .filter((c) => c.tag === "HUSB" || c.tag === "WIFE" || c.tag === "CHIL")
      .map((c) => c.value?.trim())
      .filter((v): v is string => !!v && v !== id),
  );
  if (others.size === 0) return undefined;
  let best: string | undefined;
  let bestScore = 0;
  for (const node of indi.raw.children) {
    if (node.tag !== tag) continue;
    const fid = node.value?.trim();
    if (!fid) continue;
    const fam = dataset.families.get(fid);
    if (!fam) continue;
    const members = new Set([fam.husband, fam.wife, ...fam.children].filter((m): m is string => !!m));
    let score = 0;
    for (const m of others) if (members.has(m)) score++;
    if (score > bestScore) { bestScore = score; best = fid; }
  }
  return best;
}

/** "Husband + Wife" label for a current family, resolving names from the dataset. */
function currentFamilyLabel(famId: string, dataset: Dataset, resolveName: (xref: string) => string): string {
  const fam = dataset.families.get(famId);
  if (!fam) return famId;
  const names = [fam.husband, fam.wife].filter((m): m is string => !!m).map(resolveName).filter(Boolean);
  return names.join(" + ") || famId;
}

/**
 * Adds field-level diffs to an edit-mode ChangeReport by comparing pre-edit
 * snapshots against the current dataset. Only existing records have snapshots;
 * newly added records get no field detail (the "New" badge is enough).
 */
export function enrichEditReport(
  report: ChangeReport,
  dataset: Dataset,
  personSnapshots: Map<string, GedNode>,
  familySnapshots: Map<string, GedNode>,
  t: Translate,
  /** A shared record as it stood before the session touched it — names a
   *  research note the save removes. */
  goneRecord?: (xref: string) => GedNode | undefined,
): ChangeReport {
  const extra: FieldChange[] = [];
  const resolveMedia = makeMediaResolver(dataset.records);
  const nameMedia = makeMediaNamer(dataset.records);
  const namePageMedia = makePageMediaNamer(dataset.records);
  const resolveSource = makeSourceResolver(dataset.records);
  const notePrivate = makeNotePrivacyResolver(dataset.records);
  const noteText = makeNoteTextResolver(dataset.records);

  const resolveIndiName = (xref: string): string => {
    const indi = dataset.individuals.get(xref);
    if (indi) return displayName(indi.names[0]) || xref;
    const snap = personSnapshots.get(xref);
    return snap ? displayNameFromRaw(snap) || xref : xref;
  };

  // What the typed passes said about each record, so a record they had nothing
  // to say about can be described from its own lines instead of arriving as a
  // card marked EDITED and left at that. The report's own rows count too: a
  // merge decision's changes are already in there.
  /** An associate's sex, for the exact role word — unknown for one the file
   *  records as nobody, or one the save removed along the way. */
  const sexOfXref = (xref: string): Sex | undefined => dataset.individuals.get(xref)?.sex;
  const described = new Set(report.changes.filter((c) => c.field).map((c) => c.recordId));
  const labelXref = makeXrefLabeler(dataset.records, (xref) => personSnapshots.get(xref) ?? familySnapshots.get(xref));
  let researchByXref: Map<string, GedNode> | undefined;
  const researchLabel = (xref: string): string => {
    if (!researchByXref) {
      researchByXref = new Map();
      for (const r of dataset.records) if (r.tag === RESEARCH_TAG && r.xref) researchByXref.set(r.xref, r);
    }
    const node = researchByXref.get(xref) ?? goneRecord?.(xref);
    return node ? sharedRecordTitle(xref, node) : xrefLabel(xref);
  };
  const describeRest = (id: string, before: GedNode, after: GedNode, from: number) => {
    if (described.has(id) || extra.slice(from).some((c) => c.recordId === id && c.field)) return;
    extra.push(...diffRawLines(id, before, after, t("field.otherLines"), labelXref));
  };

  for (const [id, kind] of Object.entries(report.recordKinds)) {
    const before = extra.length;
    if (kind === "individual") {
      const snapshot = personSnapshots.get(id);
      const current = dataset.individuals.get(id);
      if (snapshot && current) {
        extra.push(...diffIndividualNodes(id, snapshot, current.raw, t, resolveMedia, resolveSource, notePrivate, noteText, nameMedia, namePageMedia));
        extra.push(...diffAssociations(id, snapshot, current.raw, t, labelXref, sexOfXref));
        // Family-membership changes on the individual. A detach from a family
        // that still exists is shown on that family's row, so only removed
        // families (pruned, or folded away by a duplicate merge) surface as a
        // loss here. Gained memberships are reported too — otherwise a survivor
        // that only absorbed a re-pointed relationship is flagged "changed" with
        // nothing listed.
        for (const tag of ["FAMS", "FAMC"] as const) {
          const fieldKey = tag === "FAMC" ? "field.childOf" : "field.spouseOf";
          const linkVals = (node: GedNode) =>
            childrenByTag(node, tag).map((c) => c.value?.trim()).filter((v): v is string => !!v);
          const beforeLinks = linkVals(snapshot);
          const afterSet = new Set(linkVals(current.raw));
          const beforeSet = new Set(beforeLinks);
          const gained = new Set([...afterSet].filter((f) => !beforeSet.has(f)));
          for (const famId of beforeLinks) {
            if (afterSet.has(famId) || dataset.families.has(famId)) continue;
            const famLabel = report.recordLabels[famId] ?? famId;
            // If the relationship survived in another family (a duplicate merge
            // folded two records for the same couple into one), report it as a
            // move so the preview doesn't read as the relationship vanishing.
            const target = findFoldTarget(id, familySnapshots.get(famId), tag, dataset);
            if (target) {
              gained.delete(target); // the move already accounts for this new membership
              extra.push({ recordId: id, field: t(fieldKey), from: famLabel, to: currentFamilyLabel(target, dataset, resolveIndiName), action: "incoming" });
            } else {
              extra.push({ recordId: id, field: t(fieldKey), from: famLabel, to: "", action: "incoming" });
            }
          }
          for (const famId of gained) {
            extra.push({ recordId: id, field: t(fieldKey), from: "", to: currentFamilyLabel(famId, dataset, resolveIndiName), action: "both" });
          }
        }
        extra.push(...diffResearchPointers(id, snapshot, current.raw, t("research.add"), (tag) => eventDisplayLabel(tag, t), researchLabel));
        describeRest(id, snapshot, current.raw, before);
      } else if (snapshot && !current) {
        // Deleted person: list which families they belonged to
        for (const node of snapshot.children) {
          if (node.tag === "FAMC" || node.tag === "FAMS") {
            const famId = node.value?.trim();
            if (!famId) continue;
            const famLabel = report.recordLabels[famId] ?? famId;
            const fieldKey = node.tag === "FAMC" ? "field.childOf" : "field.spouseOf";
            extra.push({ recordId: id, field: t(fieldKey), from: famLabel, to: "", action: "incoming" });
          }
        }
      }
    } else {
      const snapshot = familySnapshots.get(id);
      const current = dataset.families.get(id);
      if (snapshot && current) {
        extra.push(...diffFamilyNodes(id, snapshot, current.raw, t, resolveIndiName, resolveMedia, resolveSource, notePrivate, noteText, nameMedia, namePageMedia));
        extra.push(...diffAssociations(id, snapshot, current.raw, t, labelXref, sexOfXref));
        extra.push(...diffResearchPointers(id, snapshot, current.raw, t("research.add"), (tag) => familyEventLabel(tag, t), researchLabel));
        describeRest(id, snapshot, current.raw, before);
      }
    }
  }

  if (extra.length === 0) return report;
  return { ...report, changes: [...report.changes, ...extra] };
}

/**
 * Heading for a top-level shared record in the report: its own title when it has
 * one (a source's TITL, a media object's title), otherwise `TAG xref` — a SOUR
 * or OBJE has no name to fall back on the way a person does. A source and its
 * page-image media record often share one title (the OBJE is titled after the
 * source it backs), so each carries its kind icon — 📖 source, 🔗/🖼 media,
 * 🏛 repository, the same glyphs the Sources tool uses — to keep the rows apart.
 */
export function sharedRecordLabel(id: string, node: GedNode | undefined): string {
  if (!node) return xrefLabel(id);
  // A shared note is headed by its own text, which reads like a person's name
  // ("Kmalu umrla.") without its mark.
  const icon = node.tag === "SOUR" ? "📖"
    : node.tag === "OBJE" ? (objeInfoOf(node).url ? "🔗" : "🖼")
    : node.tag === "REPO" ? "🏛"
    : NOTE_TAGS.includes(node.tag) ? "📝"
    : node.tag === RESEARCH_TAG ? "📓"
    : undefined;
  const label = sharedRecordTitle(id, node);
  return icon ? `${icon} ${label}` : label;
}

/** The label above without its kind icon — what the record calls itself, for
 *  comparing against the values it holds. */
export function sharedRecordTitle(id: string, node: GedNode): string {
  const title =
    node.tag === "SOUR" ? sourceTitle(node)
    : node.tag === "OBJE" ? objeInfoOf(node).title
    : node.tag === "REPO" ? firstChild(node, "NAME")?.value
    // A note's text *is* its name — a card headed "NOTE N1" told the reader
    // nothing about the note the save was about to write.
    : NOTE_TAGS.includes(node.tag) ? noteHeading(node.value)
    : node.tag === RESEARCH_TAG ? noteHeading(researchText(readResearchNote(node)))
    : undefined;
  return title?.trim() || `${node.tag} ${xrefLabel(id)}`;
}

/** A shared note's first line, shortened — enough to recognize it by, without
 *  spilling a paragraph into a card heading. */
function noteHeading(value: string | undefined): string | undefined {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > 70 ? `${text.slice(0, 67)}…` : text;
}

/** The same record with nothing in it — what a brand-new record is diffed
 *  against, so every line it brought reads as added. */
export function emptyLike(node: GedNode): GedNode {
  return { level: node.level, tag: node.tag, children: [] };
}

/** A line whose whole value is a pointer at another record. */
const POINTER = /^@[^@\s]+@$/;

/**
 * Name the record a pointer points at, the way the app names it everywhere
 * else. `1 REPO @R1@` is an archive with a name, and printing the xref instead
 * hands the reader a lookup to do by hand in a file they can't search.
 *
 * The xref index is built on first use, so a save that turns out to have no
 * pointers to resolve pays nothing for it.
 */
export function makeXrefLabeler(
  records: GedNode[],
  /** What a record the file no longer holds looked like before it went — so
   *  the *old* half of a change still reads as a name. A repository merged
   *  away this session is exactly the record a reader needs named: printing
   *  `@40768836@` hands them a lookup in a file that no longer contains it. */
  gone?: (xref: string) => GedNode | undefined,
): (xref: string) => string | undefined {
  let index: Map<string, GedNode> | undefined;
  const label = (xref: string): string | undefined => {
    if (!index) {
      index = new Map();
      for (const r of records) if (r.xref) index.set(r.xref, r);
    }
    const node = index.get(xref) ?? gone?.(xref);
    if (!node) return undefined; // a dangling pointer stays raw — the xref is the finding
    if (node.tag === "INDI") return displayNameFromRaw(node) || undefined;
    if (node.tag === "FAM") {
      const spouses = ["HUSB", "WIFE"]
        .map((tag) => firstChild(node, tag)?.value?.trim())
        .filter((x): x is string => !!x)
        .map((x) => label(x) ?? x);
      return spouses.join(" + ") || undefined;
    }
    return sharedRecordLabel(xref, node);
  };
  return label;
}

/** Every value a record holds, in document order, pointers named. */
function recordValues(node: GedNode, labelFor?: (xref: string) => string | undefined): string[] {
  const out: string[] = [];
  const walk = (n: GedNode) => {
    for (const child of n.children) {
      const value = child.value?.trim();
      if (value) out.push(labelFor && POINTER.test(value) ? labelFor(value) ?? value : value);
      walk(child);
    }
  };
  walk(node);
  return out;
}

/**
 * A record the file is gaining, as one line: what it holds, joined the way an
 * event reads in this dialog ("date · place · source"). Nothing in it is a
 * before-and-after — it is all new — so naming the GEDCOM tag in front of each
 * value only puts the file's grammar between the reader and their data. The
 * title is left out: it is the card's own heading.
 *
 * Returns nothing for a record that holds nothing but its title.
 */
export function newSharedRecordRow(
  id: string,
  node: GedNode,
  heading: string,
  labelFor?: (xref: string) => string | undefined,
): FieldChange | undefined {
  const values = recordValues(node, labelFor).filter((v) => v !== heading);
  if (!values.length) return undefined;
  return {
    recordId: id,
    field: "",
    from: "",
    to: "",
    action: "incoming",
    noLabel: true,
    segments: values.map((text) => ({ text, state: "changed" as const })),
  };
}

/**
 * Value-level diff of a shared record (SOUR/OBJE/NOTE), which has no typed
 * projection to compare the way individuals and families do. Each line is
 * named by its path (`TAG.SUBTAG`) and paired with the line at the same place
 * in the other tree — the same tag, the same how-many-th among its siblings,
 * under the same parent — so a repaired `DATE` reads "DATA.DATE: Apr 12, 1979
 * → 12 APR 1979". The rows come in the file's order: an `EVEN`'s own `DATE`
 * and `PLAC` follow it, as they do in the GEDCOM, and a line that went away is
 * shown where it stood. (A record that is wholly new reads better as one line
 * — see {@link newSharedRecordRow}.)
 *
 * @param labelFor names the target of a pointer value (see {@link makeXrefLabeler}).
 */
export function diffSharedRecordNodes(
  id: string,
  before: GedNode,
  after: GedNode,
  labelFor?: (xref: string) => string | undefined,
): FieldChange[] {
  const show = (value: string) =>
    labelFor && POINTER.test(value) ? labelFor(value) ?? value : value;
  type Line = { key: string; path: string; value: string };
  // For a repeated list of childless pointer links (e.g. a SOUR's page `OBJE`
  // pointers), pair by pointer value rather than by position: removing one
  // duplicate `OBJE` would otherwise shift every later pointer by one slot and
  // report dozens of bogus rewrites. Single-entry tags (e.g. swapping one
  // `REPO` for another) stay positional so they still read as `old → new`.
  const countByTag = (node: GedNode) => {
    const counts = new Map<string, number>();
    for (const c of node.children) counts.set(c.tag, (counts.get(c.tag) ?? 0) + 1);
    return counts;
  };
  const beforeCounts = countByTag(before);
  const afterCounts = countByTag(after);
  const pairByPointer = (keyPrefix: string, child: GedNode, value: string | undefined): boolean =>
    keyPrefix === "" &&
    child.children.length === 0 &&
    !!value &&
    POINTER.test(value) &&
    ((beforeCounts.get(child.tag) ?? 0) > 1 || (afterCounts.get(child.tag) ?? 0) > 1);
  // Every valued line in document order, keyed by its place in the tree.
  const flatten = (node: GedNode, keyPrefix: string, pathPrefix: string, out: Line[]) => {
    const seen = new Map<string, number>();
    for (const child of node.children) {
      const value = child.value?.trim();
      const slot = pairByPointer(keyPrefix, child, value) ? `${child.tag}=${value}` : child.tag;
      const nth = seen.get(slot) ?? 0;
      seen.set(slot, nth + 1);
      const key = `${keyPrefix}/${slot}#${nth}`;
      const path = pathPrefix ? `${pathPrefix}.${child.tag}` : child.tag;
      if (value) out.push({ key, path, value });
      flatten(child, key, path, out);
    }
  };
  const beforeLines: Line[] = [];
  const afterLines: Line[] = [];
  flatten(before, "", "", beforeLines);
  flatten(after, "", "", afterLines);
  const beforeByKey = new Map(beforeLines.map((l) => [l.key, l]));
  const afterKeys = new Set(afterLines.map((l) => l.key));

  // A line only the old record had is shown after the last line before it
  // that both have (or first, when there is none).
  const goneAfter = new Map<string, Line[]>();
  let anchor = "";
  for (const line of beforeLines) {
    if (afterKeys.has(line.key)) anchor = line.key;
    else {
      const list = goneAfter.get(anchor);
      if (list) list.push(line);
      else goneAfter.set(anchor, [line]);
    }
  }

  const changes: FieldChange[] = [];
  const push = (path: string, from: string, to: string) =>
    changes.push({ recordId: id, field: path, from: from ? show(from) : "", to: to ? show(to) : "", action: "incoming" });
  const pushGone = (key: string) => {
    for (const line of goneAfter.get(key) ?? []) push(line.path, line.value, "");
  };
  pushGone("");
  for (const line of afterLines) {
    const old = beforeByKey.get(line.key);
    if (old?.value !== line.value) push(line.path, old?.value ?? "", line.value);
    pushGone(line.key);
  }
  return changes;
}

/**
 * A research note's own card: what kind of note it is, whether it is settled,
 * its links and media — in the words the note's dialog uses, not the `TYPE` and
 * `STAT` values the record stores them as. A new note is one line (its text is
 * the card's heading); an edited one is a row per field that moved.
 */
export function researchRecordRows(
  id: string,
  before: GedNode | undefined,
  after: GedNode,
  t: Translate,
  labelFor: (xref: string) => string | undefined,
): FieldChange[] {
  const now = readResearchNote(after);
  const nowText = researchText(now);
  const status = (done: boolean) => t(done ? "research.done" : "tools.notebook.status.open");
  const media = (xref: string) => labelFor(xref) ?? xrefLabel(xref);
  if (!before) {
    const heading = sharedRecordTitle(id, after);
    const values = [
      t(`research.kind.${now.kind}`),
      ...(now.done ? [status(true)] : []),
      // A text too long for the heading is cut there, so it is given whole here.
      ...(nowText && nowText.replace(/\s+/g, " ").trim() !== heading ? [nowText] : []),
      ...now.links,
      ...now.media.map(media),
    ];
    return [{
      recordId: id, field: "", from: "", to: "", action: "incoming", noLabel: true,
      segments: values.map((text) => ({ text, state: "changed" as const })),
    }];
  }
  const was = readResearchNote(before);
  const rows: FieldChange[] = [];
  const check = (field: string, from: string, to: string) => {
    if (from !== to) rows.push({ recordId: id, field, from, to, action: "incoming" });
  };
  check(t("research.field.kind"), t(`research.kind.${was.kind}`), t(`research.kind.${now.kind}`));
  check(t("research.field.status"), status(was.done), status(now.done));
  check(t("research.field.text"), researchText(was), nowText);
  const set = (field: string, from: string[], to: string[]) => {
    for (const v of from) if (!to.includes(v)) rows.push({ recordId: id, field, from: v, to: "", action: "incoming" });
    for (const v of to) if (!from.includes(v)) rows.push({ recordId: id, field, from: "", to: v, action: "both" });
  };
  set(t("research.field.links"), was.links, now.links);
  set(t("research.field.media"), was.media.map(media), now.media.map(media));
  return rows;
}

/**
 * Whether a record marked changed in fact leaves the file exactly as it was, so
 * the save report should pass over it. Two ways that happens, both from an edit
 * later undoing an earlier one within the session:
 *
 *  - it was created and then removed again (connecting a second parent moves the
 *    child into the couple's existing family and drops the stub the first parent
 *    made) — it never reached the file and is not there now; or
 *  - it exists but is identical to the baseline snapshot taken when it first
 *    went dirty (that stub's other parent, whose pointer to it was added and
 *    then taken away) — nothing of it is written differently.
 *
 * The dirty flag stays put either way: it only decides whether Save is offered,
 * and offering it once too often is harmless, while the report must describe
 * what the file will actually receive.
 */
function contributesNothing(raw: GedNode | undefined, isNew: boolean, snapshot: GedNode | undefined): boolean {
  if (!raw) return isNew;
  return snapshot !== undefined && nodesEqual(raw, snapshot);
}

export function buildEditReport(
  changedPersonIds: Set<string>,
  changedFamilyIds: Set<string>,
  dataset: Dataset,
  loadedPersonIds: Set<string>,
  loadedFamilyIds: Set<string>,
  personSnapshots?: Map<string, GedNode>,
  familySnapshots?: Map<string, GedNode>,
  /** Top-level shared records (SOUR/OBJE/NOTE) edited on their own, with their
   *  pre-edit snapshots — no person or family carries these changes. */
  changedRecordIds?: Set<string>,
  recordSnapshots?: Map<string, { value: GedNode; owner?: { kind: "individual" | "family"; id: string } }>,
  /** Words a research note's card; without it the note reads as its raw lines. */
  t?: Translate,
): ChangeReport {
  const changes: FieldChange[] = [];
  const recordLabels: Record<string, string> = {};
  const recordKinds: Record<string, "individual" | "family" | "record"> = {};
  const familySpouses: Record<string, FamilySpouseInfo[]> = {};
  let newPersons = 0;
  let newFamilies = 0;

  for (const id of changedPersonIds) {
    const indi = dataset.individuals.get(id);
    const isNew = !loadedPersonIds.has(id);
    if (contributesNothing(indi?.raw, isNew, personSnapshots?.get(id))) continue;
    const isRemoved = !indi && !isNew;
    let label: string;
    if (indi) {
      label = displayName(indi.names[0]) || id;
    } else {
      const snap = personSnapshots?.get(id);
      label = snap ? displayNameFromRaw(snap) || id : id;
    }
    recordLabels[id] = label;
    recordKinds[id] = "individual";
    changes.push({ recordId: id, field: "", from: "", to: "", action: "incoming", newRecord: isNew, removedRecord: isRemoved });
    if (isNew) newPersons++;
  }

  // Helper to resolve an individual's display name from dataset or snapshots
  const resolveIndiName = (indiId: string | undefined): string | undefined => {
    if (!indiId) return undefined;
    const indi = dataset.individuals.get(indiId);
    if (indi) return displayName(indi.names[0]) || undefined;
    const snap = personSnapshots?.get(indiId);
    return snap ? displayNameFromRaw(snap) || undefined : undefined;
  };

  for (const id of changedFamilyIds) {
    const fam = dataset.families.get(id);
    const famSnap = familySnapshots?.get(id);
    // Prefer current fam's HUSB/WIFE; fall back to snapshot xrefs if member was deleted
    const husbandId = fam?.husband ?? famSnap?.children.find((c) => c.tag === "HUSB")?.value?.trim();
    const wifeId = fam?.wife ?? famSnap?.children.find((c) => c.tag === "WIFE")?.value?.trim();
    const entries: FamilySpouseInfo[] = [];
    for (const spouseId of [husbandId, wifeId]) {
      const name = resolveIndiName(spouseId);
      if (name) entries.push({ id: spouseId, name });
    }
    const isNew = !loadedFamilyIds.has(id);
    if (contributesNothing(fam?.raw, isNew, famSnap)) continue;
    const isRemoved = !fam && !isNew;
    recordLabels[id] = entries.map((e) => e.name).join(" + ") || id;
    recordKinds[id] = "family";
    if (entries.length) familySpouses[id] = entries;
    changes.push({ recordId: id, field: "", from: "", to: "", action: "incoming", newRecord: isNew, removedRecord: isRemoved });
    if (isNew) newFamilies++;
  }

  const labelFor = makeXrefLabeler(dataset.records, (xref) => recordSnapshots?.get(xref)?.value);
  // Shared records edited *through* a person — a note's 🔒 ticked from someone's
  // card, a shared media item captioned from their tray. Dirty tracking hangs
  // those on the owner (the record's own raw is what changed, but the reader
  // reached it through the person), so they never reach `changedRecordIds`.
  // Where the owner's diff then has nothing to say about them — a note's flag
  // moves inside the record, leaving the person's pointer untouched — the save
  // audit was left to catch the record and could only report it as changed with
  // no detail. Diff them here instead, so they arrive described.
  const ownedRecordIds = new Set<string>();
  const recordOf = recordLookup(dataset.records); // one index, not a scan per changed record
  for (const [id, snap] of recordSnapshots ?? []) {
    if (changedRecordIds?.has(id) || !snap.owner) continue;
    const current = recordOf(id);
    if (current && nodesEqual(current, snap.value)) continue; // edited then undone
    ownedRecordIds.add(id);
  }

  for (const id of [...(changedRecordIds ?? []), ...ownedRecordIds]) {
    const current = recordOf(id);
    const snapshot = recordSnapshots?.get(id)?.value;
    recordLabels[id] = sharedRecordLabel(id, current ?? snapshot);
    recordKinds[id] = "record";
    // No snapshot means no pre-edit state was ever captured: the record was
    // created this session (snapshots are taken from every patch's `before`),
    // so it shows as New rather than Changed.
    const isNew = !!current && !snapshot;
    changes.push({ recordId: id, field: "", from: "", to: "", action: "incoming", newRecord: isNew, removedRecord: !current });
    // A record created this session has no snapshot to diff against, and
    // without this its card would carry a title and nothing else — the whole
    // point of adding a source is the title and the link it brought with it.
    if (current && t && current.tag === RESEARCH_TAG) {
      changes.push(...researchRecordRows(id, snapshot, current, t, labelFor));
    } else if (current && isNew) {
      const row = newSharedRecordRow(id, current, sharedRecordTitle(id, current), labelFor);
      if (row) changes.push(row);
    } else if (current && snapshot) {
      changes.push(...diffSharedRecordNodes(id, snapshot, current, labelFor));
    }
  }

  return {
    changes,
    deferred: [],
    graftJoins: [],
    recordsChanged: new Set(changes.map((c) => c.recordId)).size,
    newPersons,
    newFamilies,
    recordLabels,
    recordKinds,
    familySpouses,
    customTags: {},
  };
}

export function combineReports(a: ChangeReport, b: ChangeReport): ChangeReport {
  const changes = [...a.changes, ...b.changes];
  const recordIds = new Set(changes.map((c) => c.recordId));
  return {
    changes,
    deferred: [...a.deferred, ...b.deferred],
    graftJoins: [...a.graftJoins, ...b.graftJoins],
    recordsChanged: recordIds.size,
    newPersons: a.newPersons + b.newPersons,
    newFamilies: a.newFamilies + b.newFamilies,
    recordLabels: { ...a.recordLabels, ...b.recordLabels },
    recordKinds: { ...a.recordKinds, ...b.recordKinds },
    familySpouses: { ...a.familySpouses, ...b.familySpouses },
    // The incoming records the merge copied new people from: the preview reads
    // their sex, years and facts here, having no other place to find them.
    newIndividuals: { ...a.newIndividuals, ...b.newIndividuals },
    customTags: { ...a.customTags, ...b.customTags },
  };
}

export function removeRecordFromReport(report: ChangeReport, id: string): ChangeReport {
  const removed = report.changes.find((c) => c.recordId === id);
  const changes = report.changes.filter((c) => c.recordId !== id);
  const kind = report.recordKinds[id];
  const recordLabels = { ...report.recordLabels };
  delete recordLabels[id];
  const recordKinds = { ...report.recordKinds };
  delete recordKinds[id];
  const familySpouses = { ...report.familySpouses };
  delete familySpouses[id];
  const recordIds = new Set(changes.map((c) => c.recordId));
  return {
    ...report,
    changes,
    recordsChanged: recordIds.size,
    newPersons: removed?.newRecord && kind === "individual" ? report.newPersons - 1 : report.newPersons,
    newFamilies: removed?.newRecord && kind === "family" ? report.newFamilies - 1 : report.newFamilies,
    recordLabels,
    recordKinds,
    familySpouses,
  };
}
