import {
  addressStreetName,
  decomposePlace,
  disambiguatesLocality,
  isCountryName,
  isUnknownPlaceValue,
  parseCoordPair,
  parsePlace,
  stripHouseNumber,
} from "../gedcom/place";
import { canonicalPlaceToken } from "../match/place";
import { LINK_TAGS, looksLikeUrl } from "../gedcom/builder";
import { detectPrivacyStyle } from "../gedcom/private";
import { keepsSourceTag } from "../gedcom/edit/sources";
import { firstChild } from "../gedcom/node";
import { countBaptismTarget, detectSourceCoverage, hasSourceCoverage, sourceContentKey } from "../gedcom/source";
import type { Dataset, DateOrder, GedNode } from "../gedcom/types";
import type {
  DateFormatProfile,
  MainProfile,
  NumericDateFormat,
  PlaceFormatProfile,
  PlaceFormVocabulary,
  PlaceHierarchy,
  PlaceLayout,
  PlaceTargetFormat,
} from "./types";
import { detectLinkLangs, recordLinksOf } from "./links";
import { inferNameVariants } from "./nameVariants";
import { analyzeUnknownNames } from "./unknownName";
import { walkNodes } from "./walk";
import { DialectTally, type FileDialect } from "./target";
import { detectNoteShapesIfAny } from "../tools/noteReshape";
import { readAddressParts } from "../gedcom/address";
import { detectMediaHabit } from "../gedcom/media";

/** Whether a node is an ADDR the layout counts: one with a line, or one that
 *  writes the address only in its labelled lines (ADR1, CITY, …). */
function writesAddress(node: GedNode): boolean {
  return node.tag === "ADDR" && (node.value !== undefined || !!readAddressParts(node));
}

// Re-exported so existing importers (worker, tests) keep getting it from here.
export { inferNameLayout, inferNameVariants } from "./nameVariants";

/** The placeholder token a file uses for unknown names (e.g. "NN"), or undefined
 *  when it leaves unknown name parts blank. Shown on the loader summary. */
export function detectUnknownNameToken(dataset: Dataset): string | undefined {
  return analyzeUnknownNames(dataset).token;
}

const MONTHS_ABBR = [
  "", "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
  "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
];
const MONTHS_FULL = [
  "", "JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE",
  "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER",
];

type Casing = "upper" | "lower" | "title";

const DEFAULT_QUALIFIER_TOKENS: DateFormatProfile["qualifierTokens"] = {
  exact: "",
  about: "ABT",
  before: "BEF",
  after: "AFT",
  between: "BET",
  from: "FROM",
  to: "TO",
  range: "FROM",
  interpreted: "INT",
  unknown: "",
};

/**
 * Infer the main's date and place conventions by sampling its records.
 * Conservative: when the main gives no signal we fall back to GEDCOM-standard
 * formatting (uppercase three-letter English months, no day padding).
 */
export function inferMainProfile(main: Dataset): MainProfile {
  const dateValues: string[] = [];
  const placeValues: string[] = [];
  const links: string[] = [];
  let addrCount = 0;
  const dialectTally = new DialectTally();
  walkNodes(main.records, (node) => {
    dialectTally.visit(node);
    if (writesAddress(node)) addrCount++;
    if (node.value === undefined) return;
    if (node.tag === "DATE") dateValues.push(node.value);
    else if (node.tag === "PLAC") placeValues.push(node.value);
    else if (LINK_TAGS.has(node.tag) && looksLikeUrl(node.value)) links.push(node.value);
  });

  return {
    version: main.version,
    date: inferDateProfile(countValues(dateValues)),
    place: inferPlaceProfile(countValues(placeValues), addrCount),
    linkLangs: detectLinkLangs(links),
    placeFmt: inferPlaceExportFormat(main),
    nameVariants: inferNameVariants(main),
    unknownName: analyzeUnknownNames(main).target,
    // The standard RESN where the main keeps no marker of its own.
    privacyStyle: detectPrivacyStyle(main.records),
    sourceTags: { FILN: keepsSourceTag(main.records, "FILN"), PERI: keepsSourceTag(main.records, "PERI") },
    sourceCoverage: hasSourceCoverage(main.records) ? detectSourceCoverage(main.records) : undefined,
    baptism: countBaptismTarget(main.records),
    sourceKeys: sourceKeysOf(main.records),
    recordLinks: recordLinksOf(main.records),
    mediaMode: detectMediaHabit(main.records),
    notes: detectNoteShapesIfAny(main.records),
    ...dialectFields(dialectTally.dialect(main.records)),
  };
}

/** The main's dialect as {@link MainProfile} carries it. */
function dialectFields(dialect: FileDialect | undefined): Pick<MainProfile, "bareTags" | "nestedStamps"> {
  return {
    ...(dialect?.bareTags.length ? { bareTags: dialect.bareTags } : {}),
    ...(dialect?.nestedStamps ? { nestedStamps: true } : {}),
  };
}

/** See `MainProfile.sourceKeys`. */
function sourceKeysOf(records: GedNode[]): Set<string> {
  const keys = new Set<string>();
  for (const rec of records) {
    if (rec.tag !== "SOUR" || !rec.xref) continue;
    const key = sourceContentKey(rec);
    if (key) keys.add(key);
  }
  return keys;
}

export function inferDateProfile(values: Values): DateFormatProfile {
  let upper = 0;
  let lower = 0;
  let title = 0;
  let full = 0;
  let abbr = 0;
  let paddedDay = 0;
  let dayCount = 0;

  let monthWordValues = 0;
  const numeric = new NumericTally();

  for (const [v, n] of countValues(values)) {
    let hasMonthWord = false;
    for (const token of v.match(/[A-Za-z]{3,}/g) ?? []) {
      if (!isMonthWord(token)) continue;
      hasMonthWord = true;
      if (token.length > 3) full += n;
      else abbr += n;
      switch (casingOf(token)) {
        case "upper": upper += n; break;
        case "lower": lower += n; break;
        case "title": title += n; break;
      }
    }
    if (hasMonthWord) {
      monthWordValues += n;
      // Day token: 1-2 digits immediately before a month word.
      const m = v.match(/(?:^|\s)(\d{1,2})\s+[A-Za-z]{3,}/);
      if (m) {
        dayCount += n;
        if (/^0\d$/.test(m[1])) paddedDay += n;
      }
    } else {
      numeric.observe(v, n);
    }
  }

  const base = full > abbr ? MONTHS_FULL : MONTHS_ABBR;
  // Ties, and a file with no month words at all, fall to the standard's casing.
  const casing: Casing =
    upper >= lower && upper >= title ? "upper" : lower >= title ? "lower" : "title";
  const monthTokens = base.map((t, i) => (i === 0 ? "" : applyCasing(t, casing)));
  const padDay = dayCount > 0 && paddedDay * 2 > dayCount; // majority padded

  const profile: DateFormatProfile = {
    monthTokens,
    padDay,
    qualifierTokens: DEFAULT_QUALIFIER_TOKENS,
  };
  // Prefer numeric output only when it's the main's dominant style.
  if (numeric.count > monthWordValues && numeric.count > 0) {
    const resolved = numeric.resolve();
    const placeholder = detectDatePlaceholder(values);
    if (placeholder) resolved.placeholder = placeholder;
    profile.numeric = resolved;
  }
  return profile;
}

/**
 * The character a file uses to mark an unknown date component ("_" or "?"), or
 * undefined when it doesn't use placeholder dates. Detected from values where a
 * placeholder run sits in a numeric date slot (bounded by separators or the
 * ends), e.g. "__.05.1900" or ".__.____". Requires at least two such values so a
 * single stray entry isn't mistaken for a house convention.
 */
export function detectDatePlaceholder(values: Values): string | undefined {
  let underscore = 0;
  let question = 0;
  for (const [v, n] of countValues(values)) {
    if (!/(?:^|[./-])\s*[_?]{1,4}\s*(?:[./-]|$)/.test(v)) continue;
    if (v.includes("_")) underscore += n;
    else question += n;
  }
  if (underscore + question < 2) return undefined;
  return underscore >= question ? "_" : "?";
}

/**
 * A human-readable pattern for an inferred date profile, e.g. "DD.MM.YYYY" or
 * "D JAN YYYY". The month-word form uses the file's own month token so its
 * abbreviation and casing show through.
 */
export function describeDateFormat(profile: DateFormatProfile): string {
  if (profile.numeric) {
    const { order, separator, padDay, padMonth } = profile.numeric;
    const d = padDay ? "DD" : "D";
    const m = padMonth ? "MM" : "M";
    const fields = order === "YMD" ? ["YYYY", m, d] : order === "MDY" ? [m, d, "YYYY"] : [d, m, "YYYY"];
    // The unknown-component marker (e.g. "__") is reported separately so it can
    // live in the format row's tooltip instead of cluttering the short label.
    return fields.join(separator);
  }
  const d = profile.padDay ? "DD" : "D";
  const token = profile.monthTokens[1] || "JAN";
  // Conventional month placeholder (MMM abbreviated / MMMM full), cased to match
  // the file's own month tokens (e.g. "Mmm" for title case, "mmm" for lower).
  const month = applyCasing(token.length > 3 ? "MMMM" : "MMM", casingOf(token));
  return `${d} ${month} YYYY`;
}

/** Detect and describe a dataset's date format; undefined when it has no dates. */
export function inferDateLayout(dataset: Dataset): string | undefined {
  return dateLayoutFromValues(collectDateValues(dataset));
}

/** Detect a dataset's unknown-date placeholder marker ("_"/"?"), or undefined. */
export function inferDatePlaceholder(dataset: Dataset): string | undefined {
  return detectDatePlaceholder(collectDateValues(dataset));
}

/** How much of a file's places carry coordinates — the "location used" signal
 *  for the loader card. `withCoord` counts PLAC lines with a usable `MAP`. */
export interface CoordUsage {
  withCoord: number;
  total: number;
}

/**
 * Count PLAC lines and how many of them carry a parseable coordinate. Reported
 * on load so it is obvious whether a file uses coordinates at all — and, when it
 * does, how far the coverage goes, which is what decides whether geocoding is
 * worth a pass.
 */
export function detectCoordUsage(dataset: Dataset): CoordUsage {
  let withCoord = 0;
  let total = 0;
  walkNodes(dataset.records, (node) => {
    if (node.tag !== "PLAC" || !node.value?.trim()) return;
    total++;
    const map = firstChild(node, "MAP");
    const lati = map?.children.find((c) => c.tag === "LATI")?.value;
    const long = map?.children.find((c) => c.tag === "LONG")?.value;
    if (lati && long && parseCoordPair(lati, long)) withCoord++;
  });
  return { withCoord, total };
}

/** Pure: describe a date layout from already-collected DATE values (undefined when there are none). */
export function dateLayoutFromValues(values: Values): string | undefined {
  const counted = countValues(values);
  return counted.size === 0 ? undefined : describeDateFormat(inferDateProfile(counted));
}

function collectDateValues(dataset: Dataset): string[] {
  const values: string[] = [];
  walkNodes(dataset.records, (node) => {
    if (node.tag === "DATE" && node.value !== undefined) values.push(node.value);
  });
  return values;
}

/** DATE and PLAC/ADDR values collected from one walk of a dataset's record tree. */
export interface LayoutValues {
  dateValues: string[];
  placeValues: string[];
  addrCount: number;
}

/**
 * Collect DATE and PLAC/ADDR values in a single tree walk, for callers (the
 * compare-file load path) that need both the date and place layout — and, for
 * the normalizer, the date values again to infer the source's numeric date
 * order — without walking the same tree three separate times.
 */
export function collectLayoutValues(dataset: { records: GedNode[] }): LayoutValues {
  const dateValues: string[] = [];
  const placeValues: string[] = [];
  let addrCount = 0;
  walkNodes(dataset.records, (node) => {
    if (writesAddress(node)) addrCount++;
    if (node.value === undefined) return;
    if (node.tag === "DATE") dateValues.push(node.value);
    else if (node.tag === "PLAC") placeValues.push(node.value);
  });
  return { dateValues, placeValues, addrCount };
}

/**
 * Accumulates evidence about numeric date values to infer their layout: field
 * order (DMY/MDY/YMD), separator, and zero-padding.
 */
class NumericTally {
  count = 0;
  private sep = new Map<string, number>();
  private yearFirst = 0;
  private yearLast = 0;
  private dmyVotes = 0; // year-last values where the first field can't be a month
  private mdyVotes = 0; // year-last values where the second field can't be a month
  private padFields = 0;
  private fieldCount = 0;

  /** Observe a value seen `by` times. */
  observe(value: string, by = 1): void {
    const m = value.trim().match(/^(\d{1,4})([./-])(\d{1,4})\2(\d{1,4})$/);
    if (!m) return;
    const [, g1, separator, g2, g3] = m;
    let dayMonth: [string, string];
    if (isYearField(g1)) {
      this.yearFirst += by;
      dayMonth = [g2, g3];
    } else if (isYearField(g3)) {
      this.yearLast += by;
      dayMonth = [g1, g2];
      if (+g1 > 12 && +g2 <= 12) this.dmyVotes += by;
      else if (+g2 > 12 && +g1 <= 12) this.mdyVotes += by;
    } else {
      return; // No identifiable year — not usable evidence.
    }
    this.count += by;
    bumpStr(this.sep, separator, by);
    // Only single-digit values carry padding signal: "05" is padded, "5" is
    // not; a value like "20" is intrinsically two digits and tells us nothing.
    for (const g of dayMonth) {
      if (+g >= 10) continue;
      this.fieldCount += by;
      if (g.length === 2) this.padFields += by;
    }
  }

  resolve(): NumericDateFormat {
    const separator = mostFrequentStr(this.sep) ?? ".";
    let order: DateOrder;
    if (this.yearFirst > this.yearLast) order = "YMD";
    else if (this.dmyVotes > this.mdyVotes) order = "DMY";
    else if (this.mdyVotes > this.dmyVotes) order = "MDY";
    else order = separator === "/" ? "MDY" : "DMY"; // ambiguous default
    const pad = this.fieldCount > 0 && this.padFields * 2 > this.fieldCount;
    return { order, separator, padDay: pad, padMonth: pad };
  }
}

/** A 3+ digit run, or any value too large to be a day, is taken to be a year. */
function isYearField(g: string): boolean {
  return g.length >= 3 || +g > 31;
}

function inferPlaceProfile(values: Values, addrCount: number): PlaceFormatProfile {
  const depthCounts = new Map<number, number>();
  // part -> casing form -> count
  const partForms = new Map<string, Map<string, number>>();
  const fullForms = new Map<string, Map<string, number>>();

  for (const [v, n] of countValues(values)) {
    const { parts, raw } = parsePlace(v);
    if (parts.length === 0) continue;
    bump(depthCounts, parts.length, n);

    for (const part of parts) {
      const key = part.toLowerCase();
      const forms = partForms.get(key) ?? new Map<string, number>();
      bumpStr(forms, part, n);
      partForms.set(key, forms);
    }

    const fullKey = parts.map((p) => p.toLowerCase()).join("|");
    const forms = fullForms.get(fullKey) ?? new Map<string, number>();
    bumpStr(forms, raw, n);
    fullForms.set(fullKey, forms);
  }

  return {
    layout: detectPlaceLayout(values, addrCount),
    modalDepth: mostFrequentKey(depthCounts) ?? 0,
    partCanonical: pickCanonical(partForms),
    fullCanonical: pickCanonical(fullForms),
  };
}

/** Parish marker (Slovenian "župnija"/"župnije", Croatian "župa"/"župe", or English "parish"). */
const PARISH_MARK = /\b(?:župnij[ae]|žup[ae]|parish)\b/i;
/** A bracketed aside on the first comma part — Brother's Keeper
 *  "Locality (Country)"; square brackets are the same convention. */
const PAREN_ON_FIRST = /^[^,]*(?:\([^)]+\)|\[[^\]]+\])/;

/**
 * Classify a file's place-formatting convention from its PLAC values and how
 * many ADDR lines accompany them. See {@link PlaceLayout} for the categories.
 */
export function detectPlaceLayout(values: Values, addrCount: number): PlaceLayout {
  // A value standing in for an unknown place ("____") says nothing about how
  // this file writes the places it does know, and there can be a great many of
  // them: one parish file writes it on 41% of its events. Counted in, they
  // drowned the evidence — that file's "Name 52" share read 28% instead of 47%,
  // under every bar here, and the file came out with no layout at all.
  let n = 0;
  let parenCountry = 0;
  let parish = 0;
  let withNumber = 0;
  let multiPart = 0;
  for (const [v, count] of countValues(values)) {
    if (isUnknownPlaceValue(v)) continue;
    n += count;
    if (PAREN_ON_FIRST.test(v)) parenCountry += count;
    if (PARISH_MARK.test(v)) parish += count;
    if (/\d/.test(v)) withNumber += count;
    if (v.split(",").filter((p) => p.trim()).length >= 2) multiPart += count;
  }
  if (n === 0) return "unknown";
  const frac = (x: number) => x / n;

  // Brother's Keeper packed form: country in parentheses and/or parish markers.
  if (frac(parenCountry) > 0.3 || frac(parish) > 0.15) return "packed-plac";
  // Structured hierarchy with house numbers kept in separate ADDR lines.
  if (addrCount / n > 0.15 && frac(multiPart) > 0.4) return "structured-addr";
  // The same convention in a file that knows few houses: a comma hierarchy that
  // (next to) never writes a number into a place, but keeps the house numbers
  // it has in ADDR lines — a file geocoded place by place, with three addresses
  // among forty places. The numbers belong in ADDR there too.
  if (addrCount >= 2 && frac(withNumber) < 0.02 && frac(multiPart) > 0.4) return "structured-addr";
  // Mostly single-part "Name 52" values.
  if (frac(multiPart) < 0.2 && frac(withNumber) > 0.4) return "address-only";
  // Comma hierarchy with no embedded addresses.
  if (frac(multiPart) > 0.4) return "plain-structured";
  return "unknown";
}

/**
 * Which comma form a file writes between place jurisdictions — `"comma-space"`
 * for `Kranj, Slovenija` (the form GEDCOM 5.5.1's own grammar and examples
 * use), `"comma"` for the packed `Kranj,Slovenija`. Majority wins, ties go to
 * the spec form. Undefined when no place has a comma at all: no signal.
 */
export function detectPlaceSeparator(values: Values): "comma" | "comma-space" | undefined {
  let withSpace = 0;
  let withoutSpace = 0;
  for (const [v, n] of countValues(values)) {
    for (const m of v.matchAll(/,(\s?)/g)) {
      if (m[1]) withSpace += n;
      else withoutSpace += n;
    }
  }
  if (withSpace + withoutSpace === 0) return undefined;
  return withoutSpace > withSpace ? "comma" : "comma-space";
}

/** The literal string a {@link detectPlaceSeparator} value writes. */
export function placeSeparatorText(kind: "comma" | "comma-space"): string {
  return kind === "comma" ? "," : ", ";
}

export type PlaceExportFormat = {
  layout: PlaceLayout;
  separator: string;
  countryPreferred?: Map<string, string>;
  hierarchy: PlaceHierarchy;
  forms?: PlaceFormVocabulary;
};
const placeExportFormatCache = new WeakMap<Dataset, PlaceExportFormat>();

/** Seed {@link inferPlaceExportFormat}'s answer for a dataset — the worker
 *  computes it during the load and posts it, so the main thread's first
 *  place field does not walk the whole file again. */
export function primePlaceExportFormat(dataset: Dataset, fmt: PlaceExportFormat): void {
  placeExportFormatCache.set(dataset, fmt);
}

/**
 * The main's place layout plus its PLAC part separator ("," vs ", "), used at
 * export to reshape incoming places to match the main.
 * Cached by dataset identity — the result never changes for the same object.
 */
export function inferPlaceExportFormat(dataset: Dataset): PlaceExportFormat {
  const cached = placeExportFormatCache.get(dataset);
  if (cached) return cached;
  const values: string[] = [];
  const formTally = new Map<string, Map<string, number>>();
  let addrCount = 0;
  walkNodes(dataset.records, (node) => {
    if (writesAddress(node)) addrCount++;
    else if (node.tag === "PLAC" && node.value !== undefined) {
      values.push(node.value);
      tallyPlaceForm(formTally, node.value, firstChild(node, "FORM")?.value);
    }
  });
  // Build preferred country form map: canonical-key → most-used display form in main.
  const counted = countValues(values);
  const countryForms = new Map<string, Map<string, number>>();
  for (const [v, n] of counted) {
    const country = decomposeCached(v).country;
    if (!country) continue;
    const canonical = canonicalPlaceToken(country);
    const forms = countryForms.get(canonical) ?? new Map<string, number>();
    bumpStr(forms, country, n);
    countryForms.set(canonical, forms);
  }
  const countryPreferred = new Map<string, string>();
  for (const [canonical, forms] of countryForms) {
    const preferred = mostFrequentStr(forms);
    if (preferred) countryPreferred.set(canonical, preferred);
  }

  const forms = resolvePlaceForms(formTally);
  const result: PlaceExportFormat = {
    layout: detectPlaceLayout(counted, addrCount),
    separator: placeSeparatorText(detectPlaceSeparator(counted) ?? "comma-space"),
    ...(countryPreferred.size > 0 ? { countryPreferred } : {}),
    hierarchy: inferPlaceHierarchy(dataset),
    ...(forms.size > 0 ? { forms } : {}),
  };
  placeExportFormatCache.set(dataset, result);
  return result;
}

/** Key into a {@link PlaceFormVocabulary}: the country a place ends in and how
 *  many parts it has. An absent country keys the depth-only entry. */
function placeFormKey(country: string | undefined, parts: number): string {
  return `${country ? canonicalPlaceToken(country) : ""}|${parts}`;
}

/** Count the comma parts of a place value, the way a FORM's labels count. */
function placeParts(value: string): number {
  return value.split(",").filter((s) => s.trim()).length;
}

/** Tally one attested place → FORM pairing, under both its country-specific
 *  key and the depth-only one. */
function tallyPlaceForm(
  tally: Map<string, Map<string, number>>,
  place: string,
  form: string | undefined,
): void {
  if (!form?.trim()) return;
  const parts = placeParts(place);
  // A FORM whose label count doesn't match the place it sits on describes
  // neither reliably ("Slovenia,Slovenia" under three labels) — learning from
  // it would spread one file's mistake onto every place we write next.
  if (parts === 0 || parts !== placeParts(form)) return;
  const country = decomposeCached(place).country;
  for (const key of [placeFormKey(country, parts), placeFormKey(undefined, parts)]) {
    const forms = tally.get(key) ?? new Map<string, number>();
    bumpStr(forms, form.trim());
    tally.set(key, forms);
  }
}

/** Reduce each key's tally to its most-used wording. A depth-only key that the
 *  file spells more than one way is dropped: it means this file *does* vary its
 *  labels by country, so guessing across countries would write the wrong ones. */
function resolvePlaceForms(tally: Map<string, Map<string, number>>): PlaceFormVocabulary {
  const out: PlaceFormVocabulary = new Map();
  for (const [key, forms] of tally) {
    if (key.startsWith("|") && forms.size > 1) continue;
    const best = mostFrequentStr(forms);
    if (best) out.set(key, best);
  }
  return out;
}

/**
 * The `FORM` this file would write for a place, or undefined when it wouldn't:
 * it writes no FORM at all, it has never labelled a place of this shape, or the
 * layout packs addresses into the PLAC so its parts aren't jurisdictions.
 *
 * Only ever answers with wording the file itself already uses.
 */
export function placeFormFor(fmt: PlaceTargetFormat, plac: string, country: string | undefined): string | undefined {
  if (!fmt.forms || fmt.layout === "packed-plac") return undefined;
  const parts = placeParts(plac);
  if (!parts) return undefined;
  return fmt.forms.get(placeFormKey(country, parts)) ?? fmt.forms.get(placeFormKey(undefined, parts));
}

/** Joins a learned jurisdiction chain for tallying; never appears in place text. */
const CHAIN_SEP = "\u0001";

/**
 * Learn place associations from the main's own attested PLAC/ADDR/AGNC, so
 * reshaping can recognize a more specific locality than an incoming place
 * names (via a shared parish or street) and fill in jurisdiction levels it
 * omits (e.g. a municipality) — without an external geographic database, just
 * what the main tree already shows elsewhere.
 */
export function inferPlaceHierarchy(dataset: Dataset): PlaceHierarchy {
  const parentTally = new Map<string, Map<string, number>>();
  const streetTally = new Map<string, Map<string, number>>();
  const knownNames = new Set<string>();

  walkNodes(dataset.records, (node) => {
    const placNode = firstChild(node, "PLAC");
    if (!placNode?.value) return;
    const addrNode = firstChild(node, "ADDR");
    const p = decomposeCached(placNode.value);
    if (!p.locality) return;

    // Every rung of a value that names more than one is a place this file
    // knows — see PlaceHierarchy.knownNames for why the flat values stay out.
    if (p.jurisdiction.length >= 2) for (const level of p.jurisdiction) knownNames.add(level.toLowerCase());

    // A country is the top of the hierarchy: nothing stands above it. A file
    // that writes "Italy, Italy" (an import repeating the country as its own
    // municipality) must not teach that a bare "Italy" is missing a level —
    // every plain country name in the file would then be doubled.
    if (p.jurisdiction.length >= 2 && !isCountryName(p.locality)) {
      bumpStr(getForms(parentTally, p.locality.toLowerCase()), p.jurisdiction.slice(1).join(CHAIN_SEP));
    }

    // A locality written the same as its own next jurisdiction level
    // ("Kranj,Kranj,Slovenia") is a generic catch-all, not a real
    // disambiguation — it's how many records on a street get entered when
    // nobody pinned down the exact hamlet. Don't let it outvote the rarer,
    // correctly narrowed entries for that same street (e.g.
    // "Stražišče,Kranj,Slovenia"); only those are worth learning from here.
    const isGeneric = p.jurisdiction.length >= 2 && p.locality.toLowerCase() === p.jurisdiction[1].toLowerCase();
    if (isGeneric) return;

    // The street may be an inline PLAC segment (packed layout, number still
    // attached) or a separate ADDR (structured layout, already number-free).
    // We learn streets only, not parishes: a parish often spans many villages,
    // so its most-common locality is an unreliable plurality, not a real clue.
    // Learn only names that really disambiguate: village numbering repeats the
    // settlement's own name before the house number ("Breg 12" in "Breg ob
    // Kokri"), and learning that as a street would teach the reshaper to move
    // every other "Breg N" address to this village (see disambiguatesLocality).
    const streetName = (p.street && stripHouseNumber(p.street)) || addressStreetName(addrNode?.value);
    if (disambiguatesLocality(streetName, p.locality)) {
      bumpStr(getForms(streetTally, streetName!.toLowerCase()), p.locality);
    }
  });

  const parentOf = new Map<string, string[]>();
  const singleChain = new Map<string, string[]>();
  for (const [key, forms] of parentTally) {
    const best = mostFrequentStr(forms);
    if (!best) continue;
    parentOf.set(key, best.split(CHAIN_SEP));
    // One chain when the fullest form holds every level of all the others.
    const chains = [...forms.keys()].map((f) => f.split(CHAIN_SEP));
    const full = chains.reduce((a, b) => (b.length > a.length ? b : a));
    const levels = new Set(full.map(canonicalPlaceToken));
    if (chains.every((c) => c.every((l) => levels.has(canonicalPlaceToken(l))))) singleChain.set(key, full);
  }
  const localityOfStreet = new Map<string, string>();
  for (const [key, forms] of streetTally) {
    // A street the file writes under two localities names neither: street
    // names repeat from village to village ("Šolska ulica", "Gasilska cesta"),
    // and a plurality among them is a coin toss, not a clue. Only a name this
    // file ties to exactly one locality may sharpen anything.
    if (forms.size !== 1) continue;
    const [locality] = [...forms.keys()];
    localityOfStreet.set(key, locality);
  }
  return { parentOf, localityOfStreet, knownNames, singleChain };
}

function getForms(map: Map<string, Map<string, number>>, key: string): Map<string, number> {
  let forms = map.get(key);
  if (!forms) {
    forms = new Map<string, number>();
    map.set(key, forms);
  }
  return forms;
}

// --- helpers ---------------------------------------------------------------

export function isMonthWord(token: string): boolean {
  const u = token.toUpperCase();
  return MONTHS_ABBR.includes(u) || MONTHS_FULL.includes(u);
}

function casingOf(token: string): Casing {
  if (token === token.toUpperCase()) return "upper";
  if (token === token.toLowerCase()) return "lower";
  return "title";
}

function applyCasing(token: string, casing: Casing): string {
  switch (casing) {
    case "upper": return token.toUpperCase();
    case "lower": return token.toLowerCase();
    case "title": return token[0].toUpperCase() + token.slice(1).toLowerCase();
  }
}

function bump(map: Map<number, number>, key: number, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}
function bumpStr(map: Map<string, number>, key: string, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

/**
 * The distinct values of a list with their multiplicities, in first-occurrence
 * order. The inference passes tally every DATE and PLAC of a file, and a file
 * repeats its values — Hawlina writes a million places but only 44k distinct
 * ones, a million dates but 100k distinct — so each pass reads a value once and
 * weighs it by its count. First-occurrence order keeps every tally map's
 * insertion order, and with it every most-frequent tie, exactly as a walk over
 * the occurrences would have left them.
 */
export type ValueCounts = Map<string, number>;
/** Values as a plain list, or already counted (see {@link countValues}). */
export type Values = readonly string[] | ValueCounts;

export function countValues(values: Values): ValueCounts {
  if (values instanceof Map) return values;
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return counts;
}

/** {@link decomposePlace} memoized by value for the read-only passes here —
 *  the hierarchy and export-format passes decompose every PLAC in the file,
 *  and the result is never written to. Bounded so many files in one session
 *  don't accumulate. */
const decomposeCache = new Map<string, ReturnType<typeof decomposePlace>>();
const DECOMPOSE_CACHE_MAX = 200_000;
function decomposeCached(raw: string): ReturnType<typeof decomposePlace> {
  let p = decomposeCache.get(raw);
  if (!p) {
    if (decomposeCache.size >= DECOMPOSE_CACHE_MAX) decomposeCache.clear();
    p = decomposePlace(raw);
    decomposeCache.set(raw, p);
  }
  return p;
}

function mostFrequentKey(map: Map<number, number>): number | undefined {
  let best: number | undefined;
  let bestCount = -1;
  for (const [k, c] of map) {
    if (c > bestCount) {
      best = k;
      bestCount = c;
    }
  }
  return best;
}

function mostFrequentStr(map: Map<string, number>): string | undefined {
  let best: string | undefined;
  let bestCount = -1;
  for (const [k, c] of map) {
    if (c > bestCount) {
      best = k;
      bestCount = c;
    }
  }
  return best;
}

/** For each key, choose the most frequently-seen form. */
function pickCanonical(forms: Map<string, Map<string, number>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, formCounts] of forms) {
    let bestForm = "";
    let bestCount = -1;
    for (const [form, count] of formCounts) {
      if (count > bestCount) {
        bestForm = form;
        bestCount = count;
      }
    }
    out.set(key, bestForm);
  }
  return out;
}
