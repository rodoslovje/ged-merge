// Shared shapes and fact-line helpers for the report builders (the Ahnentafel
// ancestor list and the descendant register). Pure dataset → entries logic,
// kept apart from the builders so both compose the same vocabulary: compact
// glyph fact lines (* born, ~ baptized, ⚭ married, † died, ▭ buried).

import type { Dataset, Family, GedDate, GedEvent, Individual, Sex, SourceCitation } from "../gedcom/types";
import { BIRTH_TAGS, birthSortKey, birthYear, deathYear, formatLifespan, isDeceased, isPresumedLiving, lifespanApproxOf, type YearsApprox } from "../gedcom/lifespan";
import { dateText } from "../gedcom/date";
import { orderingDate } from "../gedcom/sortDate";
import { familiesByMarriage } from "../gedcom/familySort";
import { ageAtDate } from "../gedcom/age";
import { ageWholeYears, parseAge } from "../gedcom/ageValue";
import type { Translate } from "../locales/i18n";
import { EVENT_GLYPHS, SEPARATION_TAGS, UNMARRIED_UNION_GLYPH, eventGlyph } from "../gedcom/eventTags";
import { unionMark, unionMarriage } from "../gedcom/union";
import { richNoteFor, withoutPrivateNotes } from "../gedcom/builder";

/** Name formatter injected by the UI (honours the Name-display settings). */
export type { NameOf } from "../chart/timeline";
import type { NameOf } from "../chart/timeline";

/** One fact line under an entry: `⚭ 4 FEB 1866, Škofja Loka — Marija Oblak`. */
export interface FactLine {
  /** The event tag the line came from (BIRT, BAPM, MARR, DEAT, OCCU, …). */
  tag: string;
  /** Classic genealogy symbol (* ~ ⚭ † ▭ ⚒ ⌂ — see {@link EVENT_GLYPHS}). */
  glyph: string;
  /** The event's own value, leading the line ("Farmer" on an occupation). */
  value?: string;
  /** Original date text, exactly as recorded. */
  date?: string;
  /** The structured date, for renderers that re-phrase it (narrative prose). */
  parsed?: GedDate;
  /** The event's sort date (SDATE), which orders the line when it has a year. */
  sortDate?: GedDate;
  place?: string;
  /** The land and country the place belonged to when the event happened
   *  ("Duchy of Carniola, Austria-Hungary"), set in parentheses after the
   *  place. Present only when the report was asked for it and it is known. */
  period?: string;
  /** The recorded street address alone (ADDR), for renderers that phrase it
   *  differently from the place ("at Dunajska 5" vs "in Kranj"). */
  addr?: string;
  /** The event's AGNC — the parish, school or office behind the event; the
   *  narrative appends it to the sentence ("at Župnija Stražišče"). */
  agency?: string;
  /** The event's CAUS (practically: cause of death), appended by the
   *  narrative as a nominative-safe aside ("(vzrok: pljučnica)"). */
  cause?: string;
  /** A vital event's TYPE — what the record says about the event itself
   *  ("illegitimate child" on a birth), appended in parentheses. */
  type?: string;
  /** The place hierarchy parts (most specific first), so the narrative can
   *  drop duplicated jurisdictions and re-space the commas. */
  placeParts?: string[];
  /** Marriage lines carry the partner's display name. */
  spouse?: string;
  /** The partner's xref, so a renderer can replace a living partner's name
   *  with their kinship / "Living" label under the privacy option. */
  spouseId?: string;
  /** Whether the named partner is presumed living — the narrative needs the
   *  tense ("njegova žena je" vs "je bila"). Undefined when unknown. */
  spouseLiving?: boolean;
  /** Partner's lifespan for the ⚭ line ("1832–1901"); the renderer drops it
   *  for a living partner under the privacy option. */
  spouseYears?: string;
  /** Partner's sex — picks the origin clause's word (son / daughter / child). */
  spouseSex?: Sex;
  /** Partner's parents, for the ⚭ line's NGSQ origin clause ("daughter of X
   *  and Y"). A living parent's name stays out under the privacy option. */
  spouseFather?: { name: string; living: boolean };
  spouseMother?: { name: string; living: boolean };
  /** Marriage lines carry the union's family xref, so the narrative can pair
   *  each marriage sentence with that union's children. */
  fam?: string;
  /** The union line of a couple the file records as never married (see
   *  {@link unionMarriage}) — ⚯ in the list, partner wording in the narrative. */
  unmarried?: boolean;
  /** The union line of a couple the file says nothing about — no MARR, no
   *  divorce, no status: the narrative names a partner, never a spouse. */
  unrecorded?: boolean;
  /** Union lines: the earliest birth (or baptism) among the union's children —
   *  it places an undated union in the story and tells a couple who had
   *  children before their wedding. */
  firstChildBorn?: GedDate;
  /** Union lines: the partner's death date — a later marriage after it is a
   *  widower's / widow's remarriage. */
  spouseDied?: GedDate;
  /** Union lines: the divorce (`DIV`), annulment (`ANUL`) or separation
   *  (`SEPA`) that ended the couple's life together, as its own fact (date
   *  and place when recorded). */
  ended?: FactLine;
  /** The event's note, shown under the fact line when notes are enabled. */
  note?: string;
  /** That note's HTML, when it was written with formatting. */
  noteRich?: string;
  /** The event's formatted source citations, when enabled. */
  sources?: SourceLine[];
  /** The subject's own whole-years age at this dated event (personal events
   *  only — not birth/marriage, which carry {@link ages} instead). */
  age?: number;
  /** Sex-tagged ages for events about a couple: a marriage carries both
   *  spouses ("♂32", "♀28"); a birth carries the parents. */
  ages?: string[];
  /** {@link ages} without those of people presumed living — set whenever one
   *  was left out, so it can be empty. What a renderer shows under the privacy
   *  option: beside a dated event, an age is a birth year (see
   *  {@link withPublicAges}). */
  agesPublic?: string[];
}

/** One rendered citation: the "§ title" text, the cited page kept separate
 *  (so renderers can label it in the report language — "stran 23"), plus the
 *  best link the citation resolver found (exact cited page, source image, or
 *  repository). Compose the display text with {@link sourceLabel}. */
export interface SourceLine {
  text: string;
  page?: string;
  url?: string;
}

/** A citation's display text with the localized page label:
 *  "§ Krstna knjiga, page 23" / "…, stran 23". */
export function sourceLabel(t: Translate, src: SourceLine): string {
  return src.page ? `${src.text}, ${t("report.source.page", { page: src.page })}` : src.text;
}

/** The optional fact lines a report can add beyond the vitals. */
export interface ReportFactOptions {
  occupation?: boolean;
  education?: boolean;
  residence?: boolean;
  /** Show the age reached at each dated fact: the person's own age on their
   *  personal events, and the sex-tagged pair (♂ / ♀) on a marriage (both
   *  spouses) and a birth (the parents). */
  age?: boolean;
  /** Person notes after the fact lines, event notes under their fact line. */
  notes?: boolean;
  /** Person sources after the person notes, event sources under their fact line. */
  sources?: boolean;
  /** Names the land and country an event's place belonged to at the time, for
   *  {@link FactLine.period}. Injected, like `nameOf`: the report stays pure
   *  and the caller owns where the answer comes from. */
  periodOf?: (e: GedEvent) => string | undefined;
  /** Write a place by its first part alone ("Ljubljana", not "Ljubljana,
   *  Ljubljana, Slovenia"); the address is kept. See `factWhere` for the one
   *  case that keeps the whole place. */
  shortPlace?: boolean;
}

/** One numbered person in a report. */
export interface ReportEntry {
  num: number;
  id: string;
  sex: Sex;
  name: string;
  /** Lifespan label ("1817–1921", "1817–", …) — may be "". */
  years: string;
  /** Which of `years` stand on an approximate date — set in italics. */
  yearsApprox?: YearsApprox;
  living: boolean;
  /** The person already appeared under this number (pedigree collapse /
   *  descendant intermarriage) and their line continues there — this entry
   *  carries no facts of its own. */
  dupOf?: number;
  /** Register report: the parent entry this person is grouped under. */
  parentNum?: number;
  /** Register report: the descendant parent, for the group heading (children
   *  are grouped per union, and the heading names both parents like any
   *  other name — sex-coloured, with the lifespan). */
  parent?: PersonRef;
  /** Register report: the other parent. */
  parentSpouse?: PersonRef;
  /** Register report: the union's family xref (the grouping boundary — a
   *  parent's remarriage starts a new children list). */
  parentFam?: string;
  /** Register report: position among the union's children in birth order
   *  (1-based), rendered as the NGSQ roman numeral (I, II, III …). */
  childIndex?: number;
  /** Record-level person notes, shown after the fact lines when enabled. */
  notes?: string[];
  /** Each note's HTML where it was written with formatting, by its place in
   *  `notes`; absent when none was. */
  notesRich?: (string | undefined)[];
  /** Record-level source citations, when enabled. */
  sources?: SourceLine[];
  facts: FactLine[];
}

/** A person referenced by a heading: enough to render the name like an
 *  entry's (sex colour, lifespan, privacy redaction). */
export interface PersonRef {
  id: string;
  name: string;
  sex: Sex;
  years: string;
  yearsApprox?: YearsApprox;
  living: boolean;
}

/**
 * The person as a report shows them: without the events the file flags
 * private (`RESN privacy`, `_PRIV`, `PRIV` on the event itself), which no
 * report prints — not as a fact line, nor as the years or an age they would
 * give away. The person themselves when nothing is private.
 */
export function publicPerson(indi: Individual): Individual {
  return indi.events.some((e) => e.private) ? { ...indi, events: indi.events.filter((e) => !e.private) } : indi;
}

/** A person's lifespan as the report prints it — from their public events
 *  only (see {@link publicPerson}); a private death still makes them dead. */
function reportYears(indi: Individual): { years: string; yearsApprox: YearsApprox | undefined } {
  const shown = publicPerson(indi);
  return {
    years: formatLifespan(birthYear(shown), deathYear(shown), isDeceased(indi)),
    yearsApprox: lifespanApproxOf(shown),
  };
}

export function personRef(indi: Individual, nameOf: NameOf, nowYear: number, ds: Dataset): PersonRef {
  return {
    id: indi.id,
    name: nameOf(indi),
    sex: indi.sex,
    ...reportYears(indi),
    living: isPresumedLiving(indi, ds, nowYear) || !!indi.private,
  };
}

/** Uppercase roman numeral for an NGSQ child index (1 → I, 4 → IV …). */
export function romanIndex(n: number): string {
  const steps: [number, string][] = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let out = "";
  for (const [value, numeral] of steps) {
    while (n >= value) {
      out += numeral;
      n -= value;
    }
  }
  return out;
}

export interface ReportGeneration {
  /** 0 = the root person, then one step per generation away from them. */
  gen: number;
  entries: ReportEntry[];
}

export interface ReportData {
  generations: ReportGeneration[];
  /** Distinct people across all generations. A repeat entry (`dupOf` — pedigree
   *  collapse, or a couple whose both spouses descend from the root) is the same
   *  person met again and is not counted a second time. */
  total: number;
  /** Generations the chart-settings generation limit left off the end of this
   *  report. Absent when the report runs to the end of the line. */
  truncated?: number;
}

/** A generation's band heading: "Generation 2 — Grandparents" plus the
 *  number range its entries span ("nos. 4–7") and, for ancestors, how many
 *  of the generation's slots are filled ("3 of 4 known"). */
export interface GenerationHeading {
  title: string;
  range?: string;
  coverage?: string;
}

/** The localized band heading for a generation, per report direction. */
export function generationHeading(
  t: Translate,
  g: ReportGeneration,
  direction: "ancestors" | "descendants",
): GenerationHeading {
  // The root band needs no "no. 1" — it always holds exactly the root.
  if (g.gen === 0) return { title: t("report.gen.root") };
  const nums = g.entries.map((e) => e.num);
  const range =
    nums.length === 0
      ? undefined
      : nums.length === 1
        ? t("report.gen.no", { n: nums[0] })
        // Not `Math.min(...nums)`: a generation of a deep register can hold
        // more entries than the engine accepts as arguments.
        : t("report.gen.nos", { from: nums.reduce((a, b) => Math.min(a, b)), to: nums.reduce((a, b) => Math.max(a, b)) });
  // Ancestor generations have a fixed slot count (2^gen), so the entry count
  // doubles as a research-coverage measure. Descendant counts are open-ended.
  const coverage =
    direction === "ancestors"
      ? t("report.gen.known", { known: g.entries.length, of: 2 ** g.gen })
      : undefined;
  const genN = t("report.gen.n", { n: g.gen });
  // Beyond great-grandparents/-children there's no everyday word — the
  // numbered title stands alone.
  if (g.gen > 3) return { title: genN, range, coverage };
  const word = t(`${direction === "ancestors" ? "ahnentafel" : "register"}.gen.${g.gen}`);
  return { title: `${genN} — ${word}`, range, coverage };
}

/** The closing "N more generations are not listed" line for a report the
 *  generation limit cut short (undefined for a complete one). The limit is the
 *  generations actually printed, so it needs no extra plumbing. Shared by the
 *  page, the text / RTF downloads and the print sheet. */
export function truncationNote(t: Translate, data: ReportData): string | undefined {
  if (data.truncated === undefined) return undefined;
  return t("report.genLimit", { count: data.truncated, limit: data.generations.length - 1 });
}

/** The optional table of contents: one row per generation — the heading title
 *  with the entry-number range as the reference (the reports have no page
 *  numbers) — paired with its gen number so renderers can link the row to
 *  the section (page scroll, print anchor, RTF bookmark). */
export function tocRows(
  t: Translate,
  data: ReportData,
  direction: "ancestors" | "descendants",
): { gen: number; label: string }[] {
  return data.generations.map((g) => {
    const h = generationHeading(t, g, direction);
    return { gen: g.gen, label: [h.title, h.range].filter(Boolean).join(" · ") };
  });
}

/** Attach the record-level notes/sources the options ask for (never on dups).
 *  Notes keep their URLs — the report shows them verbatim — and a note the
 *  file flags private is never shown. */
export function personExtras(entry: ReportEntry, indi: Individual, opts: ReportFactOptions): void {
  const notes = withoutPrivateNotes(indi.notesWithLinks ?? indi.notes, indi.noteRefs);
  if (opts.notes && notes?.length) {
    entry.notes = notes;
    const rich = notes.map((note) => richNoteFor(note, indi.noteRefs));
    if (rich.some(Boolean)) entry.notesRich = rich;
  }
  if (opts.sources && indi.sources?.length) entry.sources = indi.sources.map(sourceLine);
}

export function makeEntry(
  indi: Individual,
  num: number,
  nameOf: NameOf,
  facts: FactLine[],
  nowYear: number,
  dupOf: number | undefined,
  ds: Dataset,
): ReportEntry {
  return {
    num,
    id: indi.id,
    sex: indi.sex,
    name: nameOf(indi),
    ...reportYears(indi),
    living: isPresumedLiving(indi, ds, nowYear) || !!indi.private,
    dupOf,
    facts: dupOf === undefined ? facts : [],
  };
}

/** The optional mid-life fact lines: every ⚒ occupation, 🎓 education and
 *  ⌂ residence, in record order per kind — glyphs from the shared
 *  {@link EVENT_GLYPHS}, so the Timeline draws the same marks. */
/** A fact's sortable date (year-month-day folded into one number), or
 *  undefined when it carries no parsed year. */
export function factDateKey(f: FactLine | undefined): number | undefined {
  const d = f ? orderingDate({ date: f.parsed, sortDate: f.sortDate }) : undefined;
  if (d?.year === undefined) return undefined;
  return d.year * 10000 + (d.month ?? 0) * 100 + (d.day ?? 0);
}

/** Mid-life fact lines (⚭ ⚒ 🎓 ⌂) in date order: dated lines ascending, undated
 *  ones after them in the given order — so the story between birth and death
 *  reads chronologically instead of grouped by kind. Stable, non-mutating. */
export function byFactDate(facts: FactLine[]): FactLine[] {
  return [...facts].sort((a, b) => (factDateKey(a) ?? Infinity) - (factDateKey(b) ?? Infinity));
}

export function extraFacts(person: Individual, opts: ReportFactOptions): FactLine[] {
  const indi = publicPerson(person);
  const out: FactLine[] = [];
  if (opts.occupation) {
    for (const e of indi.events) {
      if (e.tag !== "OCCU" || (!e.value && !dated(e))) continue;
      out.push(withAge(withNote({ tag: "OCCU", glyph: EVENT_GLYPHS.OCCU, value: e.value, date: e.date && dateText(e.date), parsed: e.date, place: factPlace(e), ...factWhere(e, opts) }, e, opts), indi, e.date, undefined, opts, e.age));
    }
  }
  if (opts.education) {
    for (const e of indi.events) {
      if (e.tag !== "EDUC" || (!e.value && !dated(e))) continue;
      out.push(withAge(withNote({ tag: "EDUC", glyph: EVENT_GLYPHS.EDUC, value: e.value, date: e.date && dateText(e.date), parsed: e.date, place: factPlace(e), ...factWhere(e, opts) }, e, opts), indi, e.date, undefined, opts, e.age));
    }
  }
  if (opts.residence) {
    for (const e of indi.events) {
      if (e.tag !== "RESI" || !dated(e)) continue;
      out.push(withAge(withNote({ tag: "RESI", glyph: EVENT_GLYPHS.RESI, date: e.date && dateText(e.date), parsed: e.date, place: factPlace(e), ...factWhere(e, opts) }, e, opts), indi, e.date, undefined, opts, e.age));
    }
  }
  return out;
}

/** A fact line for the first of the given events that has a date or a place.
 *  `ds` (when given) lets a birth line carry the parents' ages. */
export function factFor(person: Individual, tags: string[], opts: ReportFactOptions = {}, ds?: Dataset): FactLine | undefined {
  const indi = publicPerson(person);
  for (const tag of tags) {
    const e = indi.events.find((ev) => ev.tag === tag);
    if (e && dated(e)) {
      const fact = withNote({ tag, glyph: eventGlyph(tag), date: e.date && dateText(e.date), parsed: e.date, place: factPlace(e), ...factWhere(e, opts), type: e.type?.trim() || undefined }, e, opts);
      return withAge(fact, indi, e.date, ds, opts, e.age);
    }
  }
  return undefined;
}

/** The union's ⚭ line: always when the partner is known — the line is the only
 *  place the report introduces them — and otherwise only when the MARR event
 *  carries a date or a place (a bare ⚭ would say nothing). An event the file
 *  flags private is left out, and a family flagged private shows none of its
 *  events: only the partner, as the Privacy tool keeps such a family. */
export function marriageFact(
  fam: Family,
  spouse: string | undefined,
  opts: ReportFactOptions = {},
  spouseLiving?: boolean,
  ds?: Dataset,
): FactLine | undefined {
  const events = fam.private ? [] : fam.events.filter((e) => !e.private);
  const marr = events.find((e) => e.tag === "MARR");
  if (!(marr && dated(marr)) && !spouse) return undefined;
  const status = unionMarriage(fam);
  const mark = unionMark(fam);
  const base: FactLine = {
    tag: "MARR",
    // The couple's mark as the file records it: ⚭, ⚯ unmarried, ⚮ divorced,
    // ⚬⚬ separated. Unlike Edit, the report gives ⚭ only to a recorded
    // marriage: a union with no record either way is a partnership here too,
    // as its narrative sentence names a partner, not a spouse.
    glyph: status === "unknown" && !mark.ended ? UNMARRIED_UNION_GLYPH : mark.glyph,
    ...(status === "unmarried" ? { unmarried: true } : null),
    ...(status === "unknown" ? { unrecorded: true } : null),
    date: marr?.date && dateText(marr.date),
    parsed: marr?.date,
    place: marr ? factPlace(marr) : undefined,
    ...(marr ? factWhere(marr, opts) : null),
    spouse,
    spouseLiving,
    fam: fam.id,
  };
  const fact = marr ? withNote(base, marr, opts) : base;
  if (opts.age && ds && marr) coupleAges(fact, fam, ds, marr.date, marr);
  // A divorce or annulment wins over a separation recorded beside it.
  const end =
    events.find((e) => e.tag === "DIV" || e.tag === "ANUL") ?? events.find((e) => SEPARATION_TAGS.has(e.tag));
  if (end) {
    fact.ended = {
      tag: end.tag,
      glyph: eventGlyph(end.tag),
      date: end.date && dateText(end.date),
      parsed: end.date,
      place: factPlace(end),
      ...factWhere(end, opts),
    };
  }
  if (ds) {
    const born = firstChildBirth(fam, ds);
    if (born) fact.firstChildBorn = born;
  }
  return fact;
}

/** The earliest dated birth (else baptism/christening) among a union's
 *  children — the same pick {@link birthSortKey} sorts siblings by. */
function firstChildBirth(fam: Family, ds: Dataset): GedDate | undefined {
  let best: GedDate | undefined;
  let bestKey = Infinity;
  for (const cid of fam.children) {
    const found = ds.individuals.get(cid);
    const child = found && publicPerson(found);
    const key = birthSortKey(child);
    if (key >= bestKey) continue;
    for (const tag of BIRTH_TAGS) {
      const d = child?.events.find((e) => e.tag === tag)?.date;
      if (d?.year !== undefined) {
        best = d;
        bestKey = key;
        break;
      }
    }
  }
  return best;
}

function withNote(fact: FactLine, e: GedEvent, opts: ReportFactOptions): FactLine {
  // `note` is the event's first note, `noteRefs[0]` the same one.
  const note = e.noteRefs?.[0]?.private ? undefined : e.noteWithLinks ?? e.note;
  if (opts.notes && note) {
    fact.note = note;
    const rich = richNoteFor(note, e.noteRefs);
    if (rich) fact.noteRich = rich;
  }
  if (opts.sources && e.sources?.length) fact.sources = e.sources.map(sourceLine);
  return fact;
}

/** "♂35" / "♀30": one person's sex-tagged age at `at`, or undefined if unknown. */
function sexAge(indi: Individual | undefined, glyph: string, at: GedDate | undefined, stated?: string): string | undefined {
  const age = ageAtDate(indi && publicPerson(indi), at) ?? statedYears(stated);
  return age === undefined ? undefined : `${glyph}${age}`;
}

/** Put the sex-tagged ages of `people` on a fact: all of them as `ages`, and
 *  — when any of them is presumed living or private — the rest as
 *  `agesPublic`. */
function setAges(fact: FactLine, ds: Dataset, people: { indi: Individual | undefined; text: string | undefined }[]): void {
  const aged = people.filter((p): p is { indi: Individual | undefined; text: string } => p.text !== undefined);
  if (!aged.length) return;
  fact.ages = aged.map((p) => p.text);
  const open = aged.filter((p) => !(p.indi && (isPresumedLiving(p.indi, ds) || p.indi.private)));
  if (open.length < aged.length) fact.agesPublic = open.map((p) => p.text);
}

/** The fact as shown under the living-people privacy option: the ages of
 *  people presumed living left out. A living spouse's age on a marriage line,
 *  or a living parent's on a birth line, gives their birth year away however
 *  well their name is hidden. */
export function withPublicAges(f: FactLine): FactLine {
  return f.agesPublic ? { ...f, ages: f.agesPublic } : f;
}

/**
 * A fact line as the privacy option shows it: {@link withPublicAges}, and a
 * union with a partner presumed living (or private) cut down to the couple's
 * mark and the partner — no date, place, ages, note, sources or ending. A
 * living partner's marriage is their own life too, as the published website
 * keeps it (`publish/model.ts`).
 */
export function publicFact(f: FactLine): FactLine {
  if (f.tag !== "MARR" || !f.spouseLiving) return withPublicAges(f);
  const { tag, glyph, unmarried, unrecorded, spouse, spouseId, spouseLiving, spouseYears, spouseSex, spouseFather, spouseMother, fam, firstChildBorn } = f;
  const kept: FactLine = { tag, glyph, unmarried, unrecorded, spouse, spouseId, spouseLiving, spouseYears, spouseSex, spouseFather, spouseMother, fam, firstChildBorn };
  for (const key of Object.keys(kept) as (keyof FactLine)[]) if (kept[key] === undefined) delete kept[key];
  return kept;
}

/** A report's data as the privacy option shows it: every entry's fact lines
 *  through {@link publicFact}. Shared by the page and every download, so none
 *  of them can print a living partner's wedding. */
export function publicReport(data: ReportData): ReportData {
  return {
    ...data,
    generations: data.generations.map((g) => ({
      ...g,
      entries: g.entries.map((e) => (e.facts.some((f) => f.tag === "MARR" && f.spouseLiving) ? { ...e, facts: e.facts.map(publicFact) } : e)),
    })),
  };
}

/**
 * The whole years an age the record states says (`AGE 62y` → 62), for a fact
 * whose age cannot be computed — the person has no birth date, and the age at
 * the event is all the file knows. A bound or a keyword ("< 8y", "CHILD")
 * claims no number of years and gives none.
 */
function statedYears(stated: string | undefined): number | undefined {
  return ageWholeYears(parseAge(stated));
}

/** The parents' sex-tagged ages (♂ father, ♀ mother) at a person's birth —
 *  each parent taken from the first child-family that records that role. */
function parentAges(fact: FactLine, indi: Individual, ds: Dataset, at: GedDate | undefined): void {
  const families = indi.childOf.map((id) => ds.families.get(id)).filter((f): f is Family => f !== undefined);
  const father = families.find((f) => f.husband && ds.individuals.has(f.husband))?.husband;
  const mother = families.find((f) => f.wife && ds.individuals.has(f.wife))?.wife;
  const dad = father ? ds.individuals.get(father) : undefined;
  const mum = mother ? ds.individuals.get(mother) : undefined;
  setAges(fact, ds, [
    { indi: dad, text: sexAge(dad, "♂", at) },
    { indi: mum, text: sexAge(mum, "♀", at) },
  ]);
}

/** Both spouses' sex-tagged ages (♂ husband, ♀ wife) at a marriage. */
function coupleAges(fact: FactLine, fam: Family, ds: Dataset, at: GedDate | undefined, marr?: GedEvent): void {
  const husband = fam.husband ? ds.individuals.get(fam.husband) : undefined;
  const wife = fam.wife ? ds.individuals.get(fam.wife) : undefined;
  setAges(fact, ds, [
    { indi: husband, text: sexAge(husband, "♂", at, marr?.husbandAge) },
    { indi: wife, text: sexAge(wife, "♀", at, marr?.wifeAge) },
  ]);
}

/** Attach the age to a personal fact when the Age option is on: the parents'
 *  ages on a birth (the child's birth), or the subject's own age otherwise. */
function withAge(
  fact: FactLine,
  indi: Individual,
  at: GedDate | undefined,
  ds: Dataset | undefined,
  opts: ReportFactOptions,
  /** The event's own `AGE`, the fallback when no birth date gives one. */
  stated?: string,
): FactLine {
  if (!opts.age) return fact;
  if (fact.tag === "BIRT") {
    if (ds) parentAges(fact, indi, ds, at);
  } else {
    const age = ageAtDate(indi, at) ?? statedYears(stated);
    if (age !== undefined) fact.age = age;
  }
  return fact;
}

/** The parenthetical age for a fact's date in the compact list/text/RTF
 *  renderings: "(62)" for the subject's own age, "(♂32 ♀28)" for a marriage or
 *  a birth (both partners / the parents). Undefined when no age is attached. */
export function factAgeSuffix(f: FactLine): string | undefined {
  if (f.ages?.length) return `(${f.ages.join(" ")})`;
  if (f.age !== undefined) return `(${f.age})`;
  return undefined;
}

/** A citation as one compact "§ title" line, its cited page and resolved link. */
export function sourceLine(s: SourceCitation): SourceLine {
  return { text: `§ ${s.title || s.sourceId}`, page: s.page, url: s.url };
}

/** A fact's display location. Unlike the Timeline's compact one-word labels,
 *  the report keeps everything exactly as recorded: the complete street
 *  address followed by the complete place hierarchy — "Dunajska 5, Kranj,
 *  Slovenija" when both are recorded, either one alone otherwise. */
export function factPlace(e: GedEvent): string | undefined {
  const addr = e.address?.raw;
  const loc = e.place?.raw;
  const parts = addr === loc ? [addr] : [addr, loc];
  return parts.filter(Boolean).join(", ") || undefined;
}

/** The location split for the narrative renderer: the address on its own
 *  (unless it merely repeats the place) plus the place hierarchy parts. The
 *  list renderer keeps using the verbatim `place` string. */
function factWhere(
  e: GedEvent,
  opts: ReportFactOptions,
): Pick<FactLine, "addr" | "placeParts" | "agency" | "cause" | "sortDate" | "period" | "place"> {
  const addr = e.address?.raw;
  const period = (e.place && opts.periodOf?.(e)) || undefined;
  // The short place: its first part alone — "Ljubljana (Duchy of Carniola,
  // Austria-Hungary)" rather than today's country beside the one of the time.
  // Where the report names the country of the time but has none for this
  // event, the place stays whole: a bare village name, with nothing after it,
  // could be any of several.
  const first = opts.shortPlace && (period || !opts.periodOf) ? e.place?.parts.find((p) => p.trim()) : undefined;
  return {
    period,
    ...(first ? { place: [addr !== e.place?.raw ? addr : undefined, first].filter(Boolean).join(", ") } : null),
    addr: addr && addr !== e.place?.raw ? addr : undefined,
    placeParts: first ? [first] : e.place?.parts,
    agency: e.agency,
    cause: e.cause,
    sortDate: e.sortDate,
  };
}

/** A place followed by the land and country it belonged to at the time:
 *  `Ljubljana (Vojvodina Kranjska, Avstro-Ogrska)`. Shared by the list and the
 *  narrative so the two word it alike. */
export function withPeriod(place: string | undefined, period: string | undefined): string | undefined {
  return place && period ? `${place} (${period})` : place;
}

export function dated(e: GedEvent): boolean {
  return !!e.date?.raw || !!factPlace(e);
}

/** Every union's ⚭ line for a person, in marriage order — partner named and
 *  their living status attached (the narrative's tense needs it). Used by the
 *  register for all entries and by the Ahnentafel for the root, whose spouse
 *  isn't an ancestor and would otherwise go unmentioned. */
export function marriageFacts(
  ds: Dataset,
  indi: Individual,
  nameOf: NameOf,
  opts: ReportFactOptions,
  nowYear: number,
): FactLine[] {
  return familiesByMarriage(ds, indi.spouseOf)
    .map((fam) => {
      const partnerId = fam.husband === indi.id ? fam.wife : fam.husband;
      const partner = partnerId ? ds.individuals.get(partnerId) : undefined;
      const fact = marriageFact(fam, partner && nameOf(partner), opts, partner && (isPresumedLiving(partner, ds, nowYear) || !!partner.private), ds);
      if (fact && partner) {
        fact.spouseId = partner.id;
        enrichSpouse(fact, partner, ds, nameOf, nowYear);
      }
      return fact;
    })
    .filter((f): f is FactLine => f !== undefined);
}

/** NGSQ-style partner detail on a ⚭ line: the partner's lifespan and parents
 *  ("Marija Oblak (1832–1901), daughter of Janez Oblak and Neža Zupan"). */
function enrichSpouse(fact: FactLine, partner: Individual, ds: Dataset, nameOf: NameOf, nowYear: number): void {
  const { years } = reportYears(partner);
  if (years) fact.spouseYears = years;
  fact.spouseSex = partner.sex;
  const died = publicPerson(partner).events.find((e) => e.tag === "DEAT")?.date;
  if (died?.year !== undefined) fact.spouseDied = died;
  // First family with a recorded parent = the partner's birth family.
  for (const famId of partner.childOf) {
    const fam = ds.families.get(famId);
    if (!fam) continue;
    const father = fam.husband ? ds.individuals.get(fam.husband) : undefined;
    const mother = fam.wife ? ds.individuals.get(fam.wife) : undefined;
    if (!father && !mother) continue;
    const ref = (p: Individual) => ({ name: nameOf(p), living: isPresumedLiving(p, ds, nowYear) || !!p.private });
    if (father) fact.spouseFather = ref(father);
    if (mother) fact.spouseMother = ref(mother);
    return;
  }
}
