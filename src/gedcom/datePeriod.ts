/**
 * GEDCOM's date period: the value a source's coverage (`SOUR.DATA.EVEN.DATE`)
 * and 7.0's `NO.DATE` take — `FROM <date>`, `TO <date>` or `FROM <date> TO
 * <date>` — in 5.5.1 (`DATE_PERIOD`) and 7.0 (`DatePeriod`) alike. A plain
 * date or a range (`BET … AND …`) is not one.
 */

/** One date inside a period: an optional calendar, day, month (any
 *  calendar's three- or four-letter name, never a qualifier) and year — a
 *  dual year and an era allowed — with no qualifier of its own. */
const ATOM = String.raw`(?:(?:@#D[A-Z ]+@|GREGORIAN|JULIAN|HEBREW|FRENCH_R)\s+)?(?:\d{1,2}\s+)?(?:(?!(?:ABT|CAL|EST|BEF|AFT|BET|AND|FROM|TO|INT)\b)[A-Z]{3,4}\s+)?\d{1,4}(?:/\d{1,4})?(?:\s+(?:BCE|B\.C\.))?`;
const PERIOD_70 = new RegExp(String.raw`^(?:FROM ${ATOM}(?: TO ${ATOM})?|TO ${ATOM})$`);
/** 5.5.1 spells its keywords and months in capitals too, but readers take
 *  them in any case and with any spacing — so does the check. */
const PERIOD_551 = new RegExp(String.raw`^(?:FROM\s+${ATOM}(?:\s+TO\s+${ATOM})?|TO\s+${ATOM})$`, "i");
const ATOM_ONLY = new RegExp(`^${ATOM}$`, "i");

/** Whether `value` is a date period in the version's grammar. 7.0 also takes
 *  an empty one (a period with only a `PHRASE`). */
export function isDatePeriod(value: string, is70: boolean): boolean {
  const v = value.trim();
  if (!v) return is70;
  return (is70 ? PERIOD_70 : PERIOD_551).test(v);
}

/**
 * `value` written as a period when it says one plainly, else undefined:
 *  - already a period → itself;
 *  - a year span `1896-1911` → `FROM 1896 TO 1911`;
 *  - `BET a AND b` → `FROM a TO b`; `AFT a` → `FROM a`; `BEF a` → `TO a`;
 *  - a single date (a census year) → `FROM a TO a`, the period of that one day
 *    or year.
 * An estimate (`ABT 1850`) says no period, so it gets none.
 */
export function datePeriodOf(value: string | undefined): string | undefined {
  const v = value?.trim().replace(/\s+/g, " ");
  if (!v) return undefined;
  if (PERIOD_551.test(v)) return v.toUpperCase();
  const span = /^(\d{3,4})\s*[-–]\s*(\d{3,4})$/.exec(v);
  if (span) return `FROM ${span[1]} TO ${span[2]}`;
  const atom = (s: string): string | undefined => (ATOM_ONLY.test(s) ? s.toUpperCase() : undefined);
  const bet = /^BET (.+) AND (.+)$/i.exec(v);
  if (bet) {
    const [a, b] = [atom(bet[1]), atom(bet[2])];
    return a && b ? `FROM ${a} TO ${b}` : undefined;
  }
  const aft = /^AFT (.+)$/i.exec(v);
  if (aft) return atom(aft[1]) && `FROM ${atom(aft[1])}`;
  const bef = /^BEF (.+)$/i.exec(v);
  if (bef) return atom(bef[1]) && `TO ${atom(bef[1])}`;
  const one = atom(v);
  return one && `FROM ${one} TO ${one}`;
}

/** The years a source's title says its collection covers, as a period —
 *  record indexes are named that way ("Death Index, 1940-1997" → `FROM 1940
 *  TO 1997`, "Cemetery Index, 1500-current" → `FROM 1500`) — else undefined. */
export function titlePeriodOf(title: string | undefined): string | undefined {
  const m = /(?<![\d-])(\d{3,4})\s*[-–]\s*(\d{3,4}|current|present|today)(?![\w-])/i.exec(title ?? "");
  if (!m) return undefined;
  if (!/^\d/.test(m[2])) return `FROM ${m[1]}`;
  return Number(m[2]) >= Number(m[1]) ? `FROM ${m[1]} TO ${m[2]}` : undefined;
}

/**
 * A source's coverage (`SOUR.DATA.EVEN.DATE`) as a period, from its date and
 * the source's title: a single date — often only the year the index was
 * published — or one that states no period gives way to the years the title
 * names; else {@link datePeriodOf}.
 */
export function coveragePeriodOf(value: string | undefined, title: string | undefined): string | undefined {
  const own = datePeriodOf(value);
  const single = !!own && /^FROM (.+) TO \1$/.test(own) && !/^FROM\b/i.test(value!.trim());
  return (!own || single ? titlePeriodOf(title) : undefined) ?? own;
}
