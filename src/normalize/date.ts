import { parseDate } from "../gedcom/date";
import type { DateOrder, GedDate, GedNode } from "../gedcom/types";
import type { DateFormatProfile } from "./types";

/** A bare year–year range, e.g. "1830-1850" or "1785 / 1810" — see parseDate. */
const DASH_YEAR_RANGE = /^\d{3,4}\s*[-/]\s*\d{3,4}$/;
/** A year with its old/new-style second reading, e.g. "1850/51" or
 *  "1700/1701" — and not a slashed year-first date ("1850/06/05"), whose
 *  second part goes on. The parser reads up to four digits after the slash. */
const DUAL_YEAR = /(?:^|\s)\d{3,4}\/\d{1,4}(?![\d/])/;

/** True for a value carrying old/new-style dual dating ("1850/51"), which no
 *  house style has a slot for — re-rendering it would keep the first year only.
 *  A bare "1785/1810" is a year range (see `DASH_YEAR_RANGE`), not a dual year. */
export function hasDualYear(value: string): boolean {
  return DUAL_YEAR.test(value) && !DASH_YEAR_RANGE.test(value.trim());
}

/**
 * Render a structured date back into a GEDCOM date string using the main's
 * format. Falls back to the original raw text whenever we cannot faithfully
 * reconstruct the value (so normalization never loses information).
 */
export function formatGedDate(date: GedDate, profile: DateFormatProfile, opts?: { formalRanges?: boolean }): string {
  // A date that names its calendar, or counts backwards from year 1, carries
  // part of its meaning in text the main's layout has no slot for: re-rendering
  // "@#DJULIAN@ 14 JAN 1700" as "14.01.1700" would quietly restate it as a
  // Gregorian date ten days from where the file put it. Keep it as written —
  // and a year before 100 too, which a two-digit layout would read back as
  // 19xx ("5 JAN 50" is not "05.01.50").
  if (date.calendar !== undefined || isEarlyYear(date.year) || isEarlyYear(date.year2)) return date.raw;
  // So does a dual year — GEDCOM 5.5.1's "15 FEB 1699/00", the year as both
  // the old style (beginning in March) and the new counted it. No layout has
  // a slot for the second reading, and dropping it loses what the record says.
  if (hasDualYear(date.raw)) return date.raw;
  // A date phrase in parentheses ("(ABT 1810)") is text the file chose not to
  // state as a date; restating it as the formal "ABT 1810" would.
  if (/^\(.*\)$/.test(date.raw.trim())) return date.raw;

  const first = formatParts(date.year, date.month, date.day, profile);
  const second = formatParts(date.year2, date.month2, date.day2, profile);
  const q = profile.qualifierTokens;

  switch (date.qualifier) {
    case "exact":
      return first || date.raw;
    case "about":
      // CAL and EST say how the date was arrived at; only ABT is the house's to restyle.
      return first ? `${date.approx ?? q.about} ${first}` : date.raw;
    case "before":
    case "after":
    case "from":
    case "to":
      return first ? `${q[date.qualifier]} ${first}` : date.raw;
    case "between":
      // A loose dash/slash year range ("1830-1850", "1785 - 1810") is the
      // user's shorthand; keep it exactly as written rather than rewriting it
      // to the formal BET … AND … form.
      if (!opts?.formalRanges && DASH_YEAR_RANGE.test(date.raw.trim())) return date.raw;
      return first && second ? `BET ${first} AND ${second}` : date.raw;
    case "range":
      return first && second ? `FROM ${first} TO ${second}` : date.raw;
    case "interpreted":
      return date.raw;
    case "unknown":
      // A flagged all-unknown placeholder date (".__.____") is re-rendered in the
      // main's placeholder layout when it has one; otherwise kept verbatim.
      return formatAllUnknown(date.placeholder === true, profile) ?? date.raw;
  }
}

/** A year before 100, including any year before the common era. */
function isEarlyYear(year: number | undefined): boolean {
  return year !== undefined && year < 100;
}

/**
 * Render a fully-unknown placeholder date ("__.__.____") in the main's numeric
 * layout. Returns undefined when the value isn't a flagged placeholder or the
 * main has no placeholder convention — the caller then keeps the raw text.
 */
function formatAllUnknown(isPlaceholder: boolean, profile: DateFormatProfile): string | undefined {
  const fmt = profile.numeric;
  if (!isPlaceholder || !fmt?.placeholder) return undefined;
  const ph = fmt.placeholder;
  return joinNumeric(ph.repeat(2), ph.repeat(2), ph.repeat(4), fmt);
}

/**
 * Strip all-placeholder `DATE` nodes (".__.____", "__.__.____") from a record
 * tree, returning each removed raw value (for the report). Such a date carries
 * no information — a deliberate "date unknown" marker, not a real value — so
 * when the main has no placeholder-date convention of its own we drop it
 * entirely rather than carry a foreign "__.__.____" into the compare/merge
 * views and the merged file. This is the date analog of how
 * {@link reshapeUnknownNames} blanks placeholder names under the main's blank
 * convention; callers gate it on the main having no placeholder layout (when
 * it *does*, {@link formatGedDate} reshapes these to that layout and keeps them).
 */
export function dropPlaceholderDates(node: GedNode): string[] {
  const removed: string[] = [];
  const kept: GedNode[] = [];
  for (const child of node.children) {
    if (child.tag === "DATE" && child.value !== undefined && parseDate(child.value).placeholder) {
      removed.push(child.value.trim());
      continue; // drop this DATE node
    }
    removed.push(...dropPlaceholderDates(child));
    kept.push(child);
  }
  node.children = kept;
  return removed;
}

/**
 * Re-render a raw DATE string into main format; raw is returned unchanged
 * when nothing about it differs. `sourceOrder` disambiguates numeric dates in
 * the source file (e.g. whether `05/06/1989` is D/M or M/D).
 */
export function normalizeDateString(
  raw: string,
  profile: DateFormatProfile,
  sourceOrder?: DateOrder,
): string {
  return formatGedDate(parseDate(raw, sourceOrder), profile);
}

/**
 * What a date typed into a date field is written as: read with the day/month
 * order the file (or the reader's language) implies, then written in the
 * file's own style with the standard keywords — so `~1850`, `okoli 1850` and
 * `ca. 1850` all land as `ABT 1850`, and `1850-1860` as `BET 1850 AND 1860`
 * (typed shorthand, unlike a file's own, is not kept). Anything the grammar
 * cannot read, and any value naming a calendar or an era, is kept as typed.
 */
export function entryDate(
  raw: string,
  profile: DateFormatProfile,
  order: DateOrder,
  opts?: TypedDateOptions,
): string {
  const typed = raw.trim();
  if (!typed) return "";
  // Old/new-style dual dating ("1850/51") has no slot in any house style.
  if (hasDualYear(typed)) return typed;
  const date = parseTypedDate(typed, order, opts);
  if (!isReadable(date)) return typed;
  return formatGedDate(date, profile, { formalRanges: true }) || typed;
}

export interface TypedDateOptions {
  /** The field holds a span of time — a source's coverage — so "1850-1900"
   *  is the period FROM 1850 TO 1900, not a date somewhere between the two. */
  period?: boolean;
}

/** Parse a date as typed by hand: "5. 3. 1850", spaced the way Slovenian is
 *  written, reads as "5.3.1850" does, and the signs the date display writes
 *  read back as their keywords (see `signsToKeywords`). */
export function parseTypedDate(typed: string, order: DateOrder, opts?: TypedDateOptions): GedDate {
  const spaced = typed.trim().replace(/(\d)\.\s+(?=\d)/g, "$1.");
  const signed = signsToKeywords(spaced, opts);
  const read = signed !== spaced ? parseDate(signed, order) : undefined;
  // A sign whose sides are not both dates ("~ 1850 - 1860") is left to the plain grammar.
  const date = read && endpointsRead(read) ? read : parseDate(spaced, order);
  return opts?.period && date.qualifier === "between" && DASH_YEAR_RANGE.test(typed.trim())
    ? { ...date, qualifier: "range" }
    : date;
}

/**
 * The range and period signs the date display writes, as GEDCOM keywords:
 * `a → b` FROM a TO b, `a →` FROM a, `→ b` TO b, and `a – b` BET a AND b — or
 * the period FROM a TO b in a field that holds a span. The dash is an en dash,
 * a hyphen with a space on each side, or a lone hyphen with a year on each
 * side ("5.3.1850-6.4.1860"), so an ISO date's own hyphens never split.
 */
function signsToKeywords(typed: string, opts?: TypedDateOptions): string {
  const arrow = typed.match(/^(.*?)\s*→\s*(.*)$/);
  if (arrow) {
    const [, a, b] = arrow;
    if (a && b) return `FROM ${a} TO ${b}`;
    return a ? `FROM ${a}` : b ? `TO ${b}` : typed;
  }
  const dash =
    typed.match(/^(.+?)(?:\s*–\s*|\s+-\s+)(.+)$/) ?? typed.match(/^([^-]*\d{3,4}[^-]*)-([^-]*\d{3,4}[^-]*)$/);
  if (!dash) return typed;
  return opts?.period ? `FROM ${dash[1]} TO ${dash[2]}` : `BET ${dash[1]} AND ${dash[2]}`;
}

/** Every endpoint the date's qualifier names was read as a date. */
function endpointsRead(d: GedDate): boolean {
  if (d.qualifier === "between" || d.qualifier === "range") return d.year !== undefined && d.year2 !== undefined;
  return d.year !== undefined;
}

/** A date with something to go on: a year, a declared calendar, or a
 *  deliberate all-unknown placeholder — not a qualifier word over free text
 *  ("pred vojno" parses as "before" with no date in it). */
export function isReadable(d: GedDate): boolean {
  return d.year !== undefined || d.year2 !== undefined || d.calendar !== undefined || !!d.placeholder;
}

function formatParts(
  year: number | undefined,
  month: number | undefined,
  day: number | undefined,
  profile: DateFormatProfile,
): string {
  if (profile.numeric) return formatNumeric(year, month, day, profile.numeric, profile.monthTokens);
  if (year === undefined) return "";
  if (month === undefined) return String(year);
  const mon = profile.monthTokens[month] ?? String(month);
  if (day === undefined) return `${mon} ${year}`;
  const d = profile.padDay ? String(day).padStart(2, "0") : String(day);
  return `${d} ${mon} ${year}`;
}

function formatNumeric(
  year: number | undefined,
  month: number | undefined,
  day: number | undefined,
  fmt: NonNullable<DateFormatProfile["numeric"]>,
  monthTokens: string[],
): string {
  const sep = fmt.separator;
  const ph = fmt.placeholder;

  // Year-only (or coarser): a numeric layout has no finer fields to add, so we
  // emit the bare year. We keep year-only dates bare even under a placeholder
  // convention — padding every approximate year to "__.__.1900" would rewrite a
  // huge share of dates for no real gain. Placeholders only fill a slot beneath
  // a *known* month (below) or a fully-unknown date (see formatAllUnknown).
  if (month === undefined) return year === undefined ? "" : String(year);

  const mm = fmt.padMonth ? String(month).padStart(2, "0") : String(month);
  // A known month needs a year slot; without a year and without a placeholder
  // we can't render it numerically, so signal "give up" (caller keeps raw).
  const y = year !== undefined ? String(year) : ph ? ph.repeat(4) : undefined;
  if (y === undefined) return "";

  if (day === undefined) {
    // A year-first layout has no month-year form that reads back as a date:
    // "1850-03" and "1850.03.__" are not dates, and "1850/03" reads as a dual
    // year. The month word says it in any layout.
    if (fmt.order === "YMD") return year !== undefined ? `${monthTokens[month] ?? String(month)} ${year}` : "";
    // Unknown day: fill it with a placeholder if the main uses one, otherwise
    // drop the slot ("MM.YYYY").
    if (!ph) return `${mm}${sep}${y}`;
    return joinNumeric(ph.repeat(2), mm, y, fmt);
  }
  const dd = fmt.padDay ? String(day).padStart(2, "0") : String(day);
  return joinNumeric(dd, mm, y, fmt);
}

/** Join day/month/year field strings (already formatted) in the layout's order. */
function joinNumeric(
  dd: string,
  mm: string,
  y: string,
  fmt: NonNullable<DateFormatProfile["numeric"]>,
): string {
  const sep = fmt.separator;
  switch (fmt.order) {
    case "DMY": return `${dd}${sep}${mm}${sep}${y}`;
    case "MDY": return `${mm}${sep}${dd}${sep}${y}`;
    case "YMD": return `${y}${sep}${mm}${sep}${dd}`;
  }
}
