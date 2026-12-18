import type { Dataset, Family, GedNode, Individual, Sex } from "../gedcom/types";
import type { CropRegion } from "../gedcom/source";
import { lifespanOf, birthYear, birthSortKey, deathYear } from "../gedcom/lifespan";
import { NOTE_TAGS } from "../gedcom/builder";
import { researchNotesUnder } from "../gedcom/edit";
import { researchText } from "../gedcom/research";
import { isPointer } from "../gedcom/uri";
import { recordLookup } from "../gedcom/node";
import { nameSearchText } from "../match/relatives";
import type { MatchDecisionStatus } from "../review/types";
import { collectFirstImage } from "./PersonMedia";

/**
 * One searchable projection of an individual, precomputed once per dataset so a
 * whole-file search doesn't re-derive name/place text on every keystroke.
 * `searchText` is the shared {@link personSearchText}, so a person is found
 * here as in every other person box. The remaining fields back the
 * attribute facets (sex, birth year, place, attachments).
 */
export interface SearchRow {
  id: string;
  /** Display name honouring the user's name-display settings. */
  name: string;
  /** Lifespan suffix (e.g. "1841–1902"), or "" when no dates are known. */
  span: string;
  /** Folded haystack — see {@link personSearchText}. */
  searchText: string;
  sex: Sex;
  birthYear?: number;
  /** Sort keys behind the display name: full birth date, then death year, both
   *  `Infinity` when unknown so undated people sort last within a name. */
  birthKey: number;
  deathKey: number;
  /** Lower-cased text of every event place/address, for the place facet. */
  placeText: string;
  /** Lower-cased text of every note the person carries, record-level and on
   *  their events, for the note filter. Read from the verbatim note text rather
   *  than the display copy: the display one has its URLs stripped out, which
   *  would hide exactly the notes that are nothing *but* a URL. */
  noteText: string;
  hasLinks: boolean;
  hasNotes: boolean;
  hasSources: boolean;
  /** The person's profile photo (first local image, with its crop region when
   *  marked), shown as a row thumbnail once a media folder is loaded. */
  photo?: { file: string; crop?: CropRegion };
}

/** Cap on rendered results — a whole-file query can match thousands. */
export const MAX_RESULTS = 50;

/**
 * Lower-case and strip diacritics so a query typed without the accents still
 * finds accented names — "Ziva" matches "Živa", "Skofja" matches "Škofja".
 * Applied to both the indexed haystack and the query so the comparison is
 * accent-blind on both sides. (NFD splits a letter from its combining mark,
 * which `\p{Diacritic}` then removes — the same fold the matcher uses.)
 */
export function foldSearch(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/**
 * Split a query into folded search terms; empty for a blank query.
 * Every person-search box in the app runs the query through this, so a typed
 * name never has to be contiguous: the terms are matched independently.
 */
export function queryTerms(query: string): string[] {
  return foldSearch(query.trim()).split(/\s+/).filter(Boolean);
}

/**
 * True when every term appears somewhere in the (already folded) haystack, in
 * any order — so "sebas kala" finds "Sebastjan Kalan" and "kov marija" finds
 * "Marija Kovačič". No terms means no restriction.
 */
export function matchesTerms(text: string, terms: readonly string[]): boolean {
  return terms.every((term) => text.includes(term));
}

/**
 * `matchesTerms` over text that is still raw — folded here, per call. The
 * list filters (places, addresses, sources, the places tree) read a row's own
 * text this way; an index built once up front (the search rows, the place
 * dropdown's lists) folds ahead of time and calls `matchesTerms` directly.
 */
export function matchesQuery(text: string, terms: readonly string[]): boolean {
  return matchesTerms(foldSearch(text), terms);
}

/**
 * The text a person is searched by, in every person search box of the app —
 * so a person found in one is found in all, on the same typing. It holds every
 * name form the record carries (maiden, married, aka, nickname, other scripts),
 * the name as it is shown (`shownName` — what the reader sees can always be
 * typed), the years, and the record id.
 * Folded, for {@link matchesTerms}.
 */
export function personSearchText(indi: Individual, shownName: string, span: string = lifespanOf(indi)): string {
  return foldSearch(`${nameSearchText(indi)} ${shownName} ${span} ${indi.id}`);
}

/** True when the individual carries a URL on the record or any of its events. */
function anyLinks(indi: Individual): boolean {
  return (indi.links?.length ?? 0) > 0 || indi.events.some((e) => (e.links?.length ?? 0) > 0);
}
function anyNotes(indi: Individual): boolean {
  return (indi.notes?.length ?? 0) > 0 || indi.events.some((e) => !!e.note);
}
function anySources(indi: Individual): boolean {
  return (indi.sources?.length ?? 0) > 0 || indi.events.some((e) => (e.sources?.length ?? 0) > 0);
}
function noteText(indi: Individual, records?: GedNode[]): string {
  const parts: string[] = [];
  // The research notes filed under the person or one of their events: the
  // reader's own questions about them are found by the same filter.
  if (records) for (const { note } of researchNotesUnder(records, indi.raw)) parts.push(researchText(note));
  // `noteRefs` carries every record-level note verbatim, including the ones the
  // display copy hides because only a URL was left after stripping — which is
  // the case this filter exists for.
  for (const ref of indi.noteRefs ?? []) parts.push(ref.text);
  for (const e of indi.events) {
    const note = e.noteWithLinks ?? e.note;
    if (note) parts.push(note);
  }
  return foldSearch(parts.join(" "));
}

/**
 * Every text the person's own record carries, folded — names, dates, places,
 * addresses, occupations, citation pages, notes — plus the events of every
 * union they are a partner in (the marriage's date, place, notes…): each
 * line's value, with the shared note a pointer names read in place of the
 * pointer. Other pointers and bare `Y` occurrence flags carry no text and are
 * left out.
 */
export function personFullText(
  indi: Individual,
  families: ReadonlyMap<string, Family>,
  sharedNotes: ReadonlyMap<string, GedNode>,
): string {
  const parts: string[] = [];
  const line = (node: GedNode) => {
    const v = node.value?.trim();
    if (v && isPointer(v)) {
      const note = NOTE_TAGS.includes(node.tag) ? sharedNotes.get(v) : undefined;
      if (note) {
        if (note.value) parts.push(note.value);
        note.children.forEach(line);
      }
    } else if (v && v !== "Y") {
      parts.push(v);
    }
    node.children.forEach(line);
  };
  indi.raw.children.forEach(line);
  for (const famId of indi.spouseOf) {
    const fam = families.get(famId);
    if (!fam || fam.events.length === 0) continue;
    // The union's lines that are its events — the ones the app lifts into
    // `events` — not its partner/child pointers or record-level bookkeeping.
    const eventTags = new Set(fam.events.map((e) => e.tag));
    for (const child of fam.raw.children) if (eventTags.has(child.tag)) line(child);
  }
  return foldSearch(parts.join("\n"));
}

/**
 * A lazy `id → full text` lookup for the "any field" filters. Nothing is
 * indexed up front — holding every person's whole record as text would double
 * a large file's memory for a filter most sessions never use — so each
 * person's text is built the first time a scan asks and kept for the next
 * keystroke. Make a new lookup when the dataset changes.
 */
export function fullTextLookup({ individuals, families, records }: Pick<Dataset, "individuals" | "families" | "records">): (id: string) => string {
  let sharedNotes: Map<string, GedNode> | undefined;
  const cache = new Map<string, string>();
  return (id) => {
    let text = cache.get(id);
    if (text === undefined) {
      sharedNotes ??= new Map(
        records.filter((r) => r.xref && NOTE_TAGS.includes(r.tag)).map((r) => [r.xref!, r]),
      );
      const indi = individuals.get(id);
      text = indi ? personFullText(indi, families, sharedNotes) : "";
      cache.set(id, text);
    }
    return text;
  };
}

function placeText(indi: Individual): string {
  const parts: string[] = [];
  for (const e of indi.events) {
    if (e.place?.raw) parts.push(e.place.raw);
    if (e.address?.raw) parts.push(e.address.raw);
  }
  return foldSearch(parts.join(" "));
}

/** One collator for every name sort over the whole file. Bare
 *  `a.localeCompare(b)` re-derives the locale machinery per comparison, which
 *  on a sort over tens of thousands of rows is most of the sort's cost. */
export const nameCollator = new Intl.Collator();

/** One projected row; the sort happens afterwards in {@link startSearchIndex}. */
function rowOf(indi: Individual, nameOf: (indi: Individual) => string, records?: GedNode[]): SearchRow {
  const span = lifespanOf(indi);
  const name = nameOf(indi);
  return {
    id: indi.id,
    name,
    span,
    searchText: personSearchText(indi, name, span),
    sex: indi.sex,
    birthYear: birthYear(indi),
    birthKey: birthSortKey(indi),
    deathKey: deathYear(indi) ?? Infinity,
    placeText: placeText(indi),
    noteText: noteText(indi, records),
    hasLinks: anyLinks(indi),
    hasNotes: anyNotes(indi),
    hasSources: anySources(indi),
    photo: records ? collectFirstImage(indi.raw, records) ?? undefined : undefined,
  };
}

/** Display name, then birth date, then death year (both `Infinity` when
 *  unknown, so undated namesakes come last), then the record id so the order
 *  is total. The id compares as a plain string: the collator's locale rules
 *  add nothing to `@I123@` and cost most of a large file's sort. */
function compareRows(a: SearchRow, b: SearchRow): number {
  return (
    (a.name === b.name ? 0 : nameCollator.compare(a.name, b.name)) ||
    a.birthKey - b.birthKey ||
    a.deathKey - b.deathKey ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Individuals projected per clock check while building rows. */
const ROW_BATCH = 256;
/** Rows dealt into buckets per clock check while splitting a large bucket. */
const SPLIT_BATCH = 4096;
/** A bucket of more rows than this is split by a longer name prefix before
 *  it is sorted, so no single step sorts more than a couple of thousand rows. */
const BUCKET_LIMIT = 2000;
/** Prefix length the split starts at, and how much longer each further split
 *  looks. */
const PREFIX_START = 2;
const PREFIX_STEP = 2;

/**
 * An index build that runs in slices — see {@link startSearchIndex}.
 * `step` does about `budgetMs` of work and says whether the build finished;
 * `progress` runs 0…1 and `rows` is empty until the build is complete.
 */
export interface SearchIndexBuild {
  step(budgetMs: number): boolean;
  readonly progress: number;
  readonly rows: SearchRow[];
}

/** Rows still to sort: a bucket of rows sharing the first `depth` characters
 *  of their lower-cased display name (`depth` 0 = everything). */
interface Bucket {
  rows: SearchRow[];
  depth: number;
}

/** A large bucket part-way through being dealt into sub-buckets by a longer
 *  prefix — the whole list is one such bucket at first, and dealing half a
 *  million rows takes longer than a slice. */
interface Splitting extends Bucket {
  buckets: Map<string, SearchRow[]>;
  next: number;
}

/**
 * Start building the search index for a dataset, to be driven by `step` in
 * time-bounded slices so a file of half a million people can be indexed in
 * idle moments without stalling the page. `nameOf` is the caller's
 * name-display formatter (from `useNameOf`) so results read the same as
 * everywhere else. The rows come out sorted by display name and then by birth
 * date (death year as a fallback), so namesakes read oldest-first instead of
 * in file order.
 *
 * The sort is bucketed so it too can be sliced: rows are grouped by a prefix
 * of the lower-cased name, the buckets are ordered by the collator on their
 * prefix, and each bucket is sorted on its own — a bucket still too large is
 * split again by a longer prefix. Within a bucket the comparison is the full
 * one, so the result is the collator's order of the whole list, reached in
 * many small sorts instead of one that would hold the page for seconds.
 */
export function startSearchIndex(
  individuals: Map<string, Individual>,
  nameOf: (indi: Individual) => string,
  /** The dataset's records, for resolving shared-`OBJE` profile photos into
   *  `photo`. Callers that never show thumbnails (batch tool) may omit it. */
  records?: GedNode[],
): SearchIndexBuild {
  const total = individuals.size;
  const source = individuals.values();
  const unsorted: SearchRow[] = [];
  const sorted: SearchRow[] = [];
  // Set once every individual has a row; the sort phase then works it down.
  let pending: Bucket[] | undefined;
  let splitting: Splitting | undefined;
  let done = total === 0;

  const sortInto = (rows: SearchRow[]) => {
    rows.sort(compareRows);
    for (const row of rows) sorted.push(row);
  };

  /** Deal the next batch of a large bucket into sub-buckets; true when dealt. */
  const dealSome = (s: Splitting): boolean => {
    const { rows, depth, buckets } = s;
    const end = Math.min(rows.length, s.next + SPLIT_BATCH);
    for (; s.next < end; s.next++) {
      const row = rows[s.next];
      const key = row.name.slice(0, depth).toLowerCase();
      const list = buckets.get(key);
      if (list) list.push(row);
      else buckets.set(key, [row]);
    }
    return s.next >= rows.length;
  };

  const finishSplit = ({ rows, depth, buckets }: Splitting, stack: Bucket[]) => {
    if (buckets.size === 1) {
      // Everyone shares this prefix: look further along the name, unless the
      // names end here — then they are equal and only the full sort orders them.
      if (rows.some((row) => row.name.length > depth)) stack.push({ rows, depth: depth + PREFIX_STEP });
      else sortInto(rows);
      return;
    }
    // Pushed in reverse so the buckets pop, and land in `sorted`, in order.
    const keys = [...buckets.keys()].sort(nameCollator.compare);
    for (let i = keys.length - 1; i >= 0; i--) {
      stack.push({ rows: buckets.get(keys[i])!, depth: depth + PREFIX_STEP });
    }
  };

  return {
    get progress() {
      if (done) return 1;
      // The projection and the sort take about the same time on a large file.
      return (unsorted.length + sorted.length) / (2 * total);
    },
    get rows() {
      return done ? sorted : [];
    },
    step(budgetMs: number): boolean {
      if (done) return true;
      const deadline = performance.now() + budgetMs;
      if (!pending) {
        do {
          for (let i = 0; i < ROW_BATCH; i++) {
            const next = source.next();
            if (next.done) {
              pending = [{ rows: unsorted, depth: PREFIX_START }];
              break;
            }
            unsorted.push(rowOf(next.value, nameOf, records));
          }
        } while (!pending && performance.now() < deadline);
        if (!pending) return false;
      }
      for (;;) {
        if (splitting) {
          while (!dealSome(splitting)) {
            if (performance.now() >= deadline) return false;
          }
          finishSplit(splitting, pending);
          splitting = undefined;
        } else if (pending.length === 0) {
          break;
        } else {
          const bucket = pending.pop()!;
          if (bucket.rows.length > BUCKET_LIMIT) splitting = { ...bucket, buckets: new Map(), next: 0 };
          else sortInto(bucket.rows);
        }
        if (performance.now() >= deadline) return splitting === undefined && pending.length === 0 && (done = true);
      }
      done = true;
      return true;
    },
  };
}

/**
 * Build the whole search index at once — {@link startSearchIndex} run to the
 * end. For callers that need the rows now (the batch tool, tests); the search
 * dialog's index is built in slices by `useSearchIndex`.
 */
export function buildSearchRows(
  individuals: Map<string, Individual>,
  nameOf: (indi: Individual) => string,
  records?: GedNode[],
): SearchRow[] {
  const build = startSearchIndex(individuals, nameOf, records);
  while (!build.step(Infinity)) { /* one slice with no budget finishes it */ }
  return build.rows;
}

/** Above this many changed records an update is not worth it over a rebuild. */
const UPDATE_LIMIT = 2000;

/**
 * The index after an edit, from the one before it: the rows of the people
 * `changed` names re-projected, a removed person's row dropped, the rest kept —
 * one pass over the rows instead of re-projecting and re-sorting half a million
 * of them for one typo fixed. `changed` is the journal's list of records edited
 * since `rows` were made (see `ChangeJournal.since`). Null when the edit is not
 * one an update can follow: too many records, or a shared record (a note's
 * text and a photo show on the rows of everyone who points at them).
 */
export function updateSearchRows(
  rows: readonly SearchRow[],
  changed: ReadonlySet<string>,
  { individuals, families, records }: Pick<Dataset, "individuals" | "families" | "records">,
  nameOf: (indi: Individual) => string,
): SearchRow[] | null {
  if (changed.size === 0) return [...rows];
  if (changed.size > UPDATE_LIMIT) return null;
  const recordOf = recordLookup(records);
  const stale = new Set<string>();
  const fresh: SearchRow[] = [];
  for (const id of changed) {
    const indi = individuals.get(id);
    if (indi) {
      stale.add(id);
      fresh.push(rowOf(indi, nameOf, records));
    } else if (families.has(id)) {
      // A family's own lines are on no person's row.
    } else if (recordOf(id)) {
      return null; // a shared record
    } else {
      stale.add(id); // removed — a person's row goes with them
    }
  }
  fresh.sort(compareRows);
  // Merge the re-projected rows into the kept ones, both already in order.
  const out: SearchRow[] = [];
  let f = 0;
  for (const row of rows) {
    if (stale.has(row.id)) continue;
    while (f < fresh.length && compareRows(fresh[f], row) < 0) out.push(fresh[f++]);
    out.push(row);
  }
  while (f < fresh.length) out.push(fresh[f++]);
  return out;
}

/** Active attribute facets layered on top of the free-text query. */
export interface GlobalFilters {
  /** Restrict to a sex, or undefined for any. */
  sex?: Sex;
  /** Inclusive birth-year bounds (undefined = open-ended). */
  bornFrom?: number;
  bornTo?: number;
  /** Case-insensitive substring over event places. */
  place: string;
  /** Terms that must all appear somewhere in the person's record — any field
   *  (see {@link personFullText}). */
  anyField: string;
  hasLinks: boolean;
  hasNotes: boolean;
  hasSources: boolean;
  /** Keep only people with unsaved edits. */
  edited: boolean;
  /** Keep only people whose match carries this decision, or undefined for any. */
  decision?: MatchDecisionStatus;
  /** Keep only people within this many relationship hops of the start person
   *  (undefined = any). Unreachable people are excluded when this is set. */
  maxKinship?: number;
}

export const NO_FILTERS: GlobalFilters = {
  place: "",
  anyField: "",
  hasLinks: false,
  hasNotes: false,
  hasSources: false,
  edited: false,
};

/** The cross-cutting state a filter needs but that isn't baked into a row
 *  (it changes without the dataset changing): edit and merge-decision status. */
export interface FilterContext {
  isEdited: (id: string) => boolean;
  decisionOf: (id: string) => MatchDecisionStatus | undefined;
  /** Relationship hops from the start person, or undefined when unreachable / no start. */
  kinshipHops: (id: string) => number | undefined;
  /** The person's whole record as folded text (see {@link fullTextLookup}). */
  fullText: (id: string) => string;
}

/** True when at least one facet is narrowing the result set. */
export function hasActiveFilters(f: GlobalFilters): boolean {
  return (
    f.sex !== undefined ||
    f.bornFrom !== undefined ||
    f.bornTo !== undefined ||
    f.place.trim() !== "" ||
    f.anyField.trim() !== "" ||
    f.hasLinks ||
    f.hasNotes ||
    f.hasSources ||
    f.edited ||
    f.decision !== undefined ||
    f.maxKinship !== undefined
  );
}

function matchesFilters(row: SearchRow, f: GlobalFilters, ctx: FilterContext): boolean {
  if (f.sex !== undefined && row.sex !== f.sex) return false;
  if (f.bornFrom !== undefined && (row.birthYear === undefined || row.birthYear < f.bornFrom)) return false;
  if (f.bornTo !== undefined && (row.birthYear === undefined || row.birthYear > f.bornTo)) return false;
  const place = foldSearch(f.place.trim());
  if (place && !row.placeText.includes(place)) return false;
  if (f.hasLinks && !row.hasLinks) return false;
  if (f.hasNotes && !row.hasNotes) return false;
  if (f.hasSources && !row.hasSources) return false;
  if (f.edited && !ctx.isEdited(row.id)) return false;
  if (f.decision !== undefined && ctx.decisionOf(row.id) !== f.decision) return false;
  if (f.maxKinship !== undefined) {
    const hops = ctx.kinshipHops(row.id);
    if (hops === undefined || hops > f.maxKinship) return false;
  }
  // Last: the only facet that may have to build the person's text first.
  const anyField = queryTerms(f.anyField);
  if (anyField.length > 0 && !matchesTerms(ctx.fullText(row.id), anyField)) return false;
  return true;
}

/**
 * Filter rows by the free-text query and the active attribute facets, capped at
 * {@link MAX_RESULTS}. Every whitespace-separated query term must appear in the
 * row's search text (any order) — so "kov marija" finds "Marija Kovačič". Facets
 * then narrow by sex, birth-year range, place, attachments, edit and decision
 * status. An empty query with no facets returns the (name/birth-sorted) list.
 */
export function searchPeople(
  rows: SearchRow[],
  query: string,
  filters: GlobalFilters,
  ctx: FilterContext,
): SearchRow[] {
  // A record id — "@I1262@", or "I1262" without the @s — names one person
  // exactly, whatever the facets say. No name or year has this shape, so an id
  // with no such record falls through to the ordinary search (and finds no one).
  const idQuery = /^@?([a-z][a-z0-9_]*\d[a-z0-9_]*)@?$/i.exec(query.trim());
  if (idQuery) {
    const id = `@${idQuery[1]}@`.toUpperCase();
    const hit = rows.find((r) => r.id.toUpperCase() === id);
    if (hit) return [hit];
  }
  const terms = queryTerms(query);
  const active = hasActiveFilters(filters);
  const out: SearchRow[] = [];
  for (const row of rows) {
    if (!matchesTerms(row.searchText, terms)) continue;
    if (active && !matchesFilters(row, filters, ctx)) continue;
    out.push(row);
    if (out.length >= MAX_RESULTS) break;
  }
  return out;
}
