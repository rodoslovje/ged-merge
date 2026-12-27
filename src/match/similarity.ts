import type { Dataset, GedDate, GedPlace, Individual, PersonName } from "../gedcom/types";
import { parseDate } from "../gedcom/date";
import { birthYear } from "../gedcom/lifespan";
import { localityParts } from "../gedcom/place";
import { canonicalPlaceToken } from "./place";
import { cachedFatherName, cachedFindEvent, cachedMotherName, cachedPartnerNames } from "./profileCache";
import { marriedSurnamesOf, primaryName } from "./relatives";
import { compareKey, foldToken, givenTokens, isPlaceholderName, jaroWinkler } from "./text";
import { foldedGivenTokenSimilarity, givenTokenSimilarity } from "./givenVariants";

/**
 * Field-level similarity functions. Each returns a score in 0..1, or
 * `undefined` when there isn't enough data on both sides to compare — callers
 * skip undefined components rather than penalizing missing data.
 */

/**
 * A name reduced to its comparable parts: placeholder tokens ("Living",
 * "NN", "?Ime?", "?" — see {@link isPlaceholderName}) are dropped, because
 * two placeholders compare as a perfect match while identifying nothing.
 * Returns the input object unchanged when nothing needed filtering, and
 * undefined when no part survives — callers then treat the name as missing
 * (key-field penalty, skipped component, no blocking key), exactly as if the
 * record had no name at all.
 */
export function comparableName(n: PersonName | undefined): PersonName | undefined {
  if (!n) return undefined;
  const hit = comparableCache.get(n);
  if (hit !== undefined) return hit ?? undefined;
  const out = filterPlaceholders(n);
  comparableCache.set(n, out ?? null);
  return out;
}

/** {@link comparableName} per name object: a relative's name is filtered for
 *  every pair the relative's kin are scored in — on a 500k-person match that
 *  was a fifth of the scoring time. Keyed by object identity; an edit builds
 *  new name objects, so a stale entry is orphaned, never wrong. */
const comparableCache = new WeakMap<PersonName, PersonName | null>();

function filterPlaceholders(n: PersonName): PersonName | undefined {
  const given = n.given && !isPlaceholderName(n.given) ? n.given : undefined;
  const surname = n.surname && !isPlaceholderName(n.surname) ? n.surname : undefined;
  const full = n.full && !isPlaceholderName(n.full) ? n.full : "";
  if (given === n.given && surname === n.surname && full === n.full) return n;
  if (!given && !surname && !full) return undefined;
  return { ...n, given, surname, full };
}

const ownNameCache = new WeakMap<Individual, PersonName | undefined>();

/**
 * {@link comparableName} of the person's primary name, memoized per
 * individual. The placeholder test behind it runs a Unicode regex over each
 * name part, and every gate, veto and score reads both sides' names — on a
 * 50k-person scan that was a fifth of the whole run spent re-deriving the
 * same answer. Keyed by object identity like `profileCache`: an edit rebuilds
 * the `Individual`, so a stale entry is orphaned, never wrong.
 */
export function ownComparableName(indi: Individual): PersonName | undefined {
  if (ownNameCache.has(indi)) return ownNameCache.get(indi);
  const n = comparableName(primaryName(indi));
  ownNameCache.set(indi, n);
  return n;
}

/**
 * Given-name similarity bands for one parental role. Distinct parents measure
 * ≤ 0.6 (Anton/Jakob exactly 0.600, Primož/Janez 0.46, Mihael/Florijan 0.53)
 * while recording variants of one parent sit at 0.69+ (Miko/Mihael 0.69,
 * Janez/Johann 0.73, Anton/Antonius 0.93) — so a conflict is only called
 * below 0.65, agreement only from 0.75 up, and the gap between the bands
 * stays "unknown" rather than forcing an unreliable call either way. (An
 * earlier single 0.6 threshold counted Anton/Jakob as an *agreement*, which
 * let same-named cousins through the duplicate vetoes.)
 */
export const PARENT_GIVEN_AGREE = 0.75;
export const PARENT_GIVEN_CONFLICT = 0.65;

/** Verdict for one parental role given the two (real, non-placeholder) given
 *  names — see the band constants above. "unknown" when either is absent or
 *  the similarity falls between the bands. */
export function parentGivenVerdict(
  a: string | undefined,
  b: string | undefined,
): "agree" | "conflict" | "unknown" {
  if (!a || !b) return "unknown";
  const sim = givenSimilarity(a, b);
  if (sim >= PARENT_GIVEN_AGREE) return "agree";
  if (sim < PARENT_GIVEN_CONFLICT) return "conflict";
  return "unknown";
}

/**
 * Record-level same-person veto predicates, shared by the match engine's
 * incoming-duplicate consolidation, the within-file duplicate finder and the
 * pair scorer, so all three call "distinct relatives, not one person" at the
 * same boundaries.
 */

/** Minimum given-name similarity (0..1) for two records to be the same person
 *  rather than distinct relatives. Sits in the gap between distinct given names
 *  (Franjo/Jakov ≈ 0.58, twins Anton/Alojz ≈ 0.64) and transcription variants of
 *  one name (Jože/Jožef ≈ 0.96). Stricter than the merge name gate (0.5), which
 *  is tuned to let nickname/cross-language variants through across two files. */
export const SAME_PERSON_GIVEN = 0.85;

/** {@link SAME_PERSON_GIVEN} for two children of one family. A child entered
 *  twice there keeps their name (a table variant, or a spelling slip like
 *  Jože/Jožef ≈ 0.96), while siblings carry different names that spelling
 *  alone can put above 0.85 — Anka/Alenka ≈ 0.90. */
export const SAME_FAMILY_GIVEN = 0.95;

/** True when both records have a given name and they're too dissimilar to be
 *  one person (distinct sibling names rather than spelling variants of one) —
 *  a separate hard veto, because the weighted-average pair score lets
 *  surname/birth/place drown out a clear given-name conflict. */
export function differentGiven(a: Individual, b: Individual, threshold = SAME_PERSON_GIVEN): boolean {
  const ga = ownComparableName(a)?.given;
  const gb = ownComparableName(b)?.given;
  if (!ga || !gb) return false;
  return givenSimilarity(ga, gb) < threshold;
}

/** A given-name token this short is a particle ("ap", "de", "of"), not a name:
 *  two records sharing one share nothing that identifies a person. */
const GIVEN_PARTICLE_MAX = 2;

/**
 * True when neither record's given name has a counterpart in the other's — the
 * *cross-file* form of {@link differentGiven}.
 *
 * Two files spell one person's given name with different extras: "Maredudd ap"
 * against "Maredudd (Meredith)", a second given name one file carries and the
 * other doesn't. Averaging every token (what {@link givenSimilarity} does, and
 * what suits records written to one file's own conventions) reads those extras
 * as disagreement and calls a shared name a conflict. Across files the question
 * is narrower: is there a name here these two people have in common? One is
 * enough to keep the pair alive; none is the evidence that they are two people.
 */
export function noGivenNameInCommon(a: Individual, b: Individual): boolean {
  const ga = ownComparableName(a)?.given;
  const gb = ownComparableName(b)?.given;
  if (!ga || !gb) return false;
  const names = (given: string) =>
    foldToken(given).split(" ").filter((tok) => tok.length > GIVEN_PARTICLE_MAX);
  const na = names(ga);
  const nb = names(gb);
  // Nothing but particles on a side: no token to hold up, so fall back to
  // comparing the given names whole.
  if (na.length === 0 || nb.length === 0) return differentGiven(a, b);
  return !na.some((x) => nb.some((y) => givenTokenSimilarity(x, y) >= SAME_PERSON_GIVEN));
}

/** Max birth-year gap two records can show and still be one person. Small
 *  enough to reject a namesake parent/child (decades apart) but to allow a
 *  transcription slip, or a year read off a baptism a season later. */
export const SAME_PERSON_YEAR_GAP = 3;

/**
 * True when the pair carries evidence the identity can be *judged* on at all:
 * a given name on both sides (which {@link noGivenNameInCommon} then vets), or
 * a birth year on both (vetted by {@link birthYearsApart}). A pair with
 * neither — a bare-surname spouse stub against a fully-named, dated main
 * person — passes both vetoes *because there is nothing for them to read*, and
 * that absence must not count as agreement when nobody confirmed the match.
 */
export function identityEvidence(a: Individual, b: Individual): boolean {
  const ga = ownComparableName(a)?.given;
  const gb = ownComparableName(b)?.given;
  if (ga && gb) return true;
  return birthYear(a) !== undefined && birthYear(b) !== undefined;
}

/** True when both records date the birth and the years are too far apart to be
 *  one person — the hard veto beside {@link differentGiven}, for the same
 *  reason: a weighted average lets an agreeing surname and place drown out a
 *  birth year that settles the question on its own. */
export function birthYearsApart(a: Individual, b: Individual): boolean {
  const ya = birthYear(a);
  const yb = birthYear(b);
  if (ya === undefined || yb === undefined) return false;
  return Math.abs(ya - yb) > SAME_PERSON_YEAR_GAP;
}

/** True when both records carry an exact birth date and the years differ —
 *  distinct people, never one person twice. Approximate/bounded dates
 *  (ABT/BEF/…) are left to the scorer, which already treats them as fuzzy. */
export function conflictingBirthYears(a: Individual, b: Individual): boolean {
  const da = cachedFindEvent(a, "BIRT")?.date;
  const db = cachedFindEvent(b, "BIRT")?.date;
  if (da?.qualifier !== "exact" || db?.qualifier !== "exact") return false;
  if (da.year === undefined || db.year === undefined) return false;
  return da.year !== db.year;
}

/** Verdict for the two records' father given names, each side resolved through
 *  its own dataset (pass the same dataset twice for a within-file compare). */
export function fatherGivenVerdict(
  a: Individual, dsA: Dataset,
  b: Individual, dsB: Dataset,
): "agree" | "conflict" | "unknown" {
  return parentGivenVerdict(
    comparableName(cachedFatherName(a, dsA))?.given,
    comparableName(cachedFatherName(b, dsB))?.given,
  );
}

/**
 * Minimum surname similarity for two mothers' maiden names to be spellings of
 * one name rather than two different women. Well below the 0.8 the record-level
 * name gate asks for: this one only has to catch the flat disagreements
 * (Rajgelj against Fajfar), and a cross-language pair it calls wrongly costs a
 * demotion the relationship passes can undo.
 */
export const PARENT_SURNAME_CONFLICT = 0.7;

/**
 * Verdict for the two records' mother — by given name, and by her surname where
 * that surname is her own.
 *
 * Mothers' given names are dominated by a handful of ubiquitous ones, so a
 * Marija reading as agreement with a Marjeta is worth nothing, while Rajgelj
 * against Fajfar settles the question outright. A clear surname conflict is
 * therefore a conflict whatever the given names said — otherwise that hollow
 * agreement disarms the both-parents penalty and a child is scored into a
 * family that was never hers.
 *
 * The surname counts only when it is hers rather than her husband's: a file
 * that files mothers under their married name writes the child's own surname
 * there, which discriminates nothing and would read as a conflict against the
 * other file's maiden name.
 */
export function motherVerdict(
  a: Individual, dsA: Dataset,
  b: Individual, dsB: Dataset,
): "agree" | "conflict" | "unknown" {
  const ma = comparableName(cachedMotherName(a, dsA));
  const mb = comparableName(cachedMotherName(b, dsB));
  const sa = maidenSurname(ma, a);
  const sb = maidenSurname(mb, b);
  if (sa && sb && jaroWinkler(foldToken(sa), foldToken(sb)) < PARENT_SURNAME_CONFLICT) return "conflict";
  return parentGivenVerdict(ma?.given, mb?.given);
}

/** A mother's surname when it is her own — undefined when the file recorded her
 *  under her married name (the child's surname), which says nothing about her. */
function maidenSurname(mother: PersonName | undefined, child: Individual): string | undefined {
  const surname = mother?.surname;
  if (!surname) return undefined;
  const own = ownComparableName(child)?.surname;
  if (own && jaroWinkler(foldToken(surname), foldToken(own)) >= 0.9) return undefined;
  return surname;
}

/**
 * How the two records' parents relate: "agree" if a comparable father or mother
 * matches (siblings and true duplicates both share parents), "conflict" if some
 * comparable role clearly conflicts and none agrees (different families →
 * same-named cousins, not one person twice), "unknown" if there's too little
 * linked-parent data on either side to tell. Uses the three-band per-role
 * verdict (see {@link parentGivenVerdict}), so a similarity in the ambiguous
 * gap between the bands neither vetoes nor rescues.
 */
export function parentsVerdict(a: Individual, b: Individual, ds: Dataset): "agree" | "conflict" | "unknown" {
  return parentsVerdictAcross(a, ds, b, ds);
}

/** {@link parentsVerdict} for two records that live in different files, each
 *  side's parents resolved through its own dataset. */
export function parentsVerdictAcross(
  a: Individual, dsA: Dataset,
  b: Individual, dsB: Dataset,
): "agree" | "conflict" | "unknown" {
  const father = fatherGivenVerdict(a, dsA, b, dsB);
  const mother = motherVerdict(a, dsA, b, dsB);
  if (father === "agree" || mother === "agree") return "agree";
  if (father === "conflict" || mother === "conflict") return "conflict";
  return "unknown";
}

/**
 * True when the two records are married to different people: both name a
 * partner and no partner of one can be a partner of the other (Martin Stojnič
 * against Jurij Pezdirc), or both carry a married surname and they share none
 * (Stojnič against Pezdirc). Two same-named women of one parish, a year apart,
 * otherwise score as one person — nothing else in the pair says they are two.
 *
 * Strict on purpose: a widow whose two copies each know only one of her
 * husbands reads as two people too, and stays two records rather than one.
 */
export function differentPartners(a: Individual, dsA: Dataset, b: Individual, dsB: Dataset): boolean {
  const ma = marriedSurnamesOf(a);
  const mb = marriedSurnamesOf(b);
  if (ma.length && mb.length && !ma.some((x) => mb.some((y) => sameSurname(x, y)))) return true;
  const pa = cachedPartnerNames(a, dsA).map(comparableName).filter(isPresent);
  const pb = cachedPartnerNames(b, dsB).map(comparableName).filter(isPresent);
  if (!pa.length || !pb.length) return false;
  const ownA = ownComparableName(a)?.surname;
  const ownB = ownComparableName(b)?.surname;
  return !pa.some((x) => pb.some((y) => partnersAgree(x, ownA, y, ownB)));
}

/** Two surnames close enough to be spellings of one (Stojnič / Stojnić) — the
 *  bar the mother's maiden name is held to ({@link PARENT_SURNAME_CONFLICT}). */
function sameSurname(a: string, b: string): boolean {
  return jaroWinkler(foldToken(a), foldToken(b)) >= PARENT_SURNAME_CONFLICT;
}

/** Whether two partner names can be one person. A part missing on either side
 *  cannot refute it; nor can a surname that is the person's own — a wife filed
 *  under her married name — against a maiden name in the other copy. */
function partnersAgree(x: PersonName, ownX: string | undefined, y: PersonName, ownY: string | undefined): boolean {
  if (x.given && y.given && givenSimilarity(x.given, y.given) < SAME_PERSON_GIVEN) return false;
  const sx = x.surname && !(ownX && sameSurname(x.surname, ownX)) ? x.surname : undefined;
  const sy = y.surname && !(ownY && sameSurname(y.surname, ownY)) ? y.surname : undefined;
  return !(sx && sy && !sameSurname(sx, sy));
}

export function nameSimilarity(a: PersonName, b: PersonName): number | undefined {
  const parts: Array<[number, number]> = []; // [weight, score]

  if (a.surname && b.surname) {
    parts.push([0.6, jaroWinkler(foldToken(a.surname), foldToken(b.surname))]);
  }
  if (a.given && b.given) {
    parts.push([0.4, givenSimilarity(a.given, b.given)]);
  }
  if (parts.length === 0) {
    // Fall back to comparing the full reconstructed names.
    if (a.full && b.full) return jaroWinkler(foldToken(a.full), foldToken(b.full));
    return undefined;
  }
  const wsum = parts.reduce((s, [w]) => s + w, 0);
  return parts.reduce((s, [w, v]) => s + w * v, 0) / wsum;
}

/**
 * The most an agreement through an *additional* name can score. Milena known
 * also as Helena is the same woman as an incoming Helena — well over the 0.85
 * same-person bar — but two primary names that differ are not an exact key,
 * so an alias never lifts a pair to the flat 100 the identity key reserves for
 * one.
 */
export const ALIAS_GIVEN_CEILING = 0.95;

/**
 * {@link givenSimilarity} of the two primary given names, or — when either
 * person carries other given names in additional `NAME` records (aka, birth,
 * religious name…) — of the closest pair across all of them, an agreement
 * that only an alias makes counting at most {@link ALIAS_GIVEN_CEILING}.
 * An alias counts only once it names the same person ({@link SAME_PERSON_GIVEN}):
 * a nickname Roza merely resembling Jožefa lifted Rozalija Pirnat's pair with
 * her sister out of the given-name conflict penalty.
 * `aNames`/`bNames` are the people's names, primary first.
 */
export function knownGivenSimilarity(aNames: readonly PersonName[], bNames: readonly PersonName[]): number | undefined {
  const aGiven = comparableName(aNames[0])?.given;
  const bGiven = comparableName(bNames[0])?.given;
  if (!aGiven || !bGiven) return undefined;
  let best = givenSimilarity(aGiven, bGiven);
  if (best >= ALIAS_GIVEN_CEILING || (aNames.length < 2 && bNames.length < 2)) return best;
  for (const an of aNames) {
    const ag = comparableName(an)?.given;
    if (!ag) continue;
    for (const bn of bNames) {
      if (an === aNames[0] && bn === bNames[0]) continue;
      const bg = comparableName(bn)?.given;
      const sim = bg ? givenSimilarity(ag, bg) : 0;
      if (sim >= SAME_PERSON_GIVEN) best = Math.max(best, Math.min(ALIAS_GIVEN_CEILING, sim));
    }
  }
  return best;
}

/** Compare given names token-wise so middle names / ordering matter less.
 *  Tokens are compared with {@link givenTokenSimilarity}, so a name written in
 *  Latin on one side and Slovenian on the other ("Bartholomeus"/"Jernej")
 *  counts as the same name rather than as two. */
export function givenSimilarity(a: string, b: string): number {
  const at = givenTokens(a);
  const bt = givenTokens(b);
  if (at.length === 0 || bt.length === 0) return givenTokenSimilarity(a, b);
  // Best-match average from the shorter set into the longer set.
  const [small, large] = at.length <= bt.length ? [at, bt] : [bt, at];
  let total = 0;
  for (const x of small) {
    let best = 0;
    for (const y of large) {
      const s = foldedGivenTokenSimilarity(x, y);
      if (s > best) best = s;
    }
    total += best;
  }
  return total / small.length;
}

export function dateSimilarity(a: GedDate | undefined, b: GedDate | undefined): number | undefined {
  if (!a?.year || !b?.year) return undefined;

  // BEF/AFT/BET..AND/FROM/TO assert a *bound* on the true date, not a fuzzy
  // point estimate around it (unlike ABT): a date arbitrarily far on the
  // correct side of the boundary is fully consistent, not a disagreement.
  const bound = boundSimilarity(a, b);
  if (bound !== undefined) return bound;

  const approx = isApprox(a) || isApprox(b);
  const tolerance = approx ? 10 : 4;
  const diff = Math.abs(a.year - b.year);
  if (diff > tolerance) return 0;
  if (diff !== 0) return 1 - diff / (tolerance + 1);

  // Same year. A perfect 1.0 is reserved for two exact *day-precision* dates
  // that agree in full. Anything less is a strong but imperfect match:
  //  - a genuine disagreement (different month, or different day same month),
  //  - a precision mismatch, e.g. a full date vs a bare year ("12 JAN 1900" vs
  //    "1900") — they're consistent but not the same assertion,
  //  - an approximate qualifier (ABT/EST/~) — the year isn't asserted exactly,
  //  - two bare years (or bare months) that agree: "1709" ~ "1709" merely
  //    shares a year — in a dense cluster two same-named people born the same
  //    year are routine, and scoring this like a day-exact birth match
  //    inflated sparse pairs into the strong band (and, via the perfect
  //    identity key, to flat 100s).
  if (a.month && b.month && a.month !== b.month) return 0.55; // different month
  if (a.day && b.day && a.day !== b.day) return 0.9; // same month, different day

  const dayPrecise = (d: GedDate) => d.day !== undefined && d.month !== undefined;
  const exact = !approx && dayPrecise(a) && dayPrecise(b);
  return exact ? 1 : 0.9;
}

function isApprox(d: GedDate): boolean {
  return d.qualifier !== "exact";
}

/** Qualifiers that assert a bound on the true date rather than a fuzzy point
 *  estimate around it. */
const BOUND_QUALIFIERS = new Set<GedDate["qualifier"]>(["before", "after", "between", "range", "from", "to"]);

/** The [lo, hi] year range a date's qualifier asserts the true date falls
 *  within (a point — [year, year] — for non-bound qualifiers). */
function boundRange(d: GedDate): [number, number] {
  switch (d.qualifier) {
    case "before":
    case "to":
      return [-Infinity, d.year!];
    case "after":
    case "from":
      return [d.year!, Infinity];
    case "between":
    case "range": {
      const hi = d.year2 ?? d.year!;
      return d.year! <= hi ? [d.year!, hi] : [hi, d.year!];
    }
    default:
      return [d.year!, d.year!];
  }
}

/**
 * Similarity for a pair where at least one side asserts a bound (BEF/AFT/
 * BET..AND/FROM/TO); undefined when neither does, so the caller falls back
 * to the point-estimate comparison above. A date inside the other side's
 * asserted bound is fully consistent regardless of how far from the boundary
 * it sits — short of an exact match (1.0 is reserved for that), but no real
 * disagreement either. A date outside the bound is a genuine conflict,
 * scored down by how far outside using the same decay curve as the
 * point-estimate case.
 */
function boundSimilarity(a: GedDate, b: GedDate): number | undefined {
  if (!BOUND_QUALIFIERS.has(a.qualifier) && !BOUND_QUALIFIERS.has(b.qualifier)) return undefined;
  const [aLo, aHi] = boundRange(a);
  const [bLo, bHi] = boundRange(b);
  if (aLo <= bHi && bLo <= aHi) return 0.9; // ranges overlap (or one is a point inside the other's)
  const gap = aLo > bHi ? aLo - bHi : bLo - aHi;
  const tolerance = 10;
  return gap > tolerance ? 0 : 1 - gap / (tolerance + 1);
}

export function placeSimilarity(
  a: GedPlace | undefined,
  b: GedPlace | undefined,
): number | undefined {
  if (!a || !b) return undefined;

  // Compare locality (without the house number) so a fuzzy spelling match
  // doesn't accidentally equate two different houses in the same village.
  // canonicalPlaceToken folds case/diacritics and unifies country-name variants
  // (Slovenia/Slovenija) so those don't count as a difference.
  const ap = localityParts(a).map(canonicalPlaceToken).filter(Boolean);
  const bp = localityParts(b).map(canonicalPlaceToken).filter(Boolean);
  if (ap.length === 0 || bp.length === 0) {
    if (a.raw && b.raw) return jaroWinkler(foldToken(a.raw), foldToken(b.raw));
    return undefined;
  }
  const locality = partsOverlap(ap, bp);

  // House-number detail is decisive when both sides have it: same number makes
  // the place specific and strong; a different number means a different place.
  const ad = a.detail?.toLowerCase();
  const bd = b.detail?.toLowerCase();
  if (ad && bd) {
    return ad === bd ? 0.5 + 0.5 * locality : 0.5 * locality;
  }
  return locality;
}

/** Fraction of the smaller hierarchy whose parts find a close match. */
function partsOverlap(ap: string[], bp: string[]): number {
  const [small, large] = ap.length <= bp.length ? [ap, bp] : [bp, ap];
  const matched = small.reduce(
    (s, x) => s + Math.max(...large.map((y) => jaroWinkler(x, y))),
    0,
  );
  return matched / small.length;
}

/** Symmetric set similarity over names (for parents, partners, children). */
export function nameSetSimilarity(
  a: PersonName[],
  b: PersonName[],
): number | undefined {
  // Ignore blank/placeholder names so they neither match nor penalize.
  const av = a.map(comparableName).filter(isPresent).filter(hasNameContent);
  const bv = b.map(comparableName).filter(isPresent).filter(hasNameContent);
  if (av.length === 0 || bv.length === 0) return undefined;
  const oneWay = (xs: PersonName[], ys: PersonName[]) =>
    xs.reduce((s, x) => {
      const best = Math.max(...ys.map((y) => nameSimilarity(x, y) ?? 0));
      return s + best;
    }, 0) / xs.length;
  return (oneWay(av, bv) + oneWay(bv, av)) / 2;
}

function hasNameContent(n: PersonName): boolean {
  return Boolean(n.surname || n.given || n.full);
}

function isPresent<T>(x: T | undefined): x is T {
  return x !== undefined;
}

/**
 * Symmetric set similarity over given names only. For relatives who share the
 * person's own family surname by construction — children, or the father in a
 * parent comparison — full-name similarity is inflated: the surname part
 * (weighted 0.6 in `nameSimilarity`) matches for any two families the pair's
 * own surname gate already found similar, so two entirely different sets of
 * children still scored ~0.6+. Only the given names discriminate, so only
 * they are compared. Members without a given name are ignored; undefined when
 * either side has none left.
 */
export function givenNameSetSimilarity(
  a: PersonName[],
  b: PersonName[],
): number | undefined {
  const av = a.map((n) => comparableName(n)?.given).filter((g): g is string => Boolean(g));
  const bv = b.map((n) => comparableName(n)?.given).filter((g): g is string => Boolean(g));
  if (av.length === 0 || bv.length === 0) return undefined;
  const oneWay = (xs: string[], ys: string[]) =>
    xs.reduce((s, x) => s + Math.max(...ys.map((y) => givenSimilarity(x, y))), 0) / xs.length;
  return (oneWay(av, bv) + oneWay(bv, av)) / 2;
}

/**
 * Canonical comparison key for a raw date string. Semantic equivalents like
 * "Abt. 1900" and "ABT 1900" produce the same key; unparseable dates fall back
 * to `compareKey`. Used by the review diff's agree/conflict detection so it
 * agrees with `dateSimilarity`'s date parsing. ABT, CAL and EST share the
 * `about` qualifier but say different things — a calculated year is not a
 * guess — so `approx` keeps them apart and the reader gets to choose.
 */
export function dateCompareKey(value: string): string {
  const d = parseDate(value);
  if (d.qualifier === "unknown") return compareKey(value);
  return [d.qualifier, d.approx, d.year, d.month, d.day, d.year2, d.month2, d.day2].join("|");
}
