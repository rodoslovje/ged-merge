import type { PersonName } from "./types";

/** How a person's given name and surname are ordered for display. */
export type NameOrder = "given-surname" | "surname-given";

/** How a person's married surname is shown alongside (or in place of) their birth surname. */
export type MarriedSurnameMode = "off" | "after" | "married-birth" | "married";

/** Every married-surname display mode, in the order Settings offers them. */
export const MARRIED_SURNAME_MODES: readonly MarriedSurnameMode[] = [
  "off",
  "after",
  "married-birth",
  "married",
];

/** User-configurable name-display preferences (see the Settings panel). */
export interface NameDisplayOptions {
  order: NameOrder;
  /** Render the surname in UPPERCASE (a common genealogy convention). */
  uppercaseSurname: boolean;
  /**
   * How a married surname is displayed:
   * - `"off"`: birth/primary surname only (`Ana Novak`)
   * - `"after"`: birth surname, married surname(s) in parentheses (`Ana Novak (Kovač)`)
   * - `"married-birth"`: last married surname, birth surname in parentheses (`Ana Kovač (née Novak)`)
   * - `"married"`: last married surname only (`Ana Kovač`)
   */
  marriedSurname: MarriedSurnameMode;
  /**
   * Prefix placed before the birth surname in `"married-birth"` mode
   * (e.g. `"née"` in English, `"roj."` in Slovenian, `"rođ."` in Croatian).
   * Pure modules carry no i18n; `useNameOf` fills this from the active locale.
   */
  bornPrefix?: string;
}

/**
 * Stand-in for a person the file names nowhere. A sentinel, not copy: the
 * modules that build names are pure (the worker imports them, so they can hold
 * no i18n), and every one of them returns this exact string. Whoever puts a
 * name on screen swaps it for the translated `name.unnamed` — `useNameOf` for
 * the app's own name formatting, the review rows for theirs.
 */
export const UNNAMED = "(unnamed)";

/** Bare record id for display, without the surrounding `@`s (e.g. `@I12@` → `I12`). */
export function xrefLabel(id: string): string {
  return id.replace(/@/g, "");
}

/** The neutral defaults — these reproduce the app's historical `displayName`. */
export const DEFAULT_NAME_DISPLAY: NameDisplayOptions = {
  order: "given-surname",
  uppercaseSurname: false,
  marriedSurname: "off",
};

/**
 * Coerce a stored preference value into a {@link MarriedSurnameMode}, migrating
 * the legacy boolean (`true` → `"after"`, `false` → `"off"`).
 */
export function parseMarriedSurnameMode(
  v: unknown,
  fallback: MarriedSurnameMode = DEFAULT_NAME_DISPLAY.marriedSurname,
): MarriedSurnameMode {
  if (v === "off" || v === "after" || v === "married-birth" || v === "married") return v;
  if (typeof v === "boolean") return v ? "after" : "off";
  return fallback;
}

/** Last non-empty entry from a possibly comma-separated married-surname string. */
export function lastMarriedSurname(married: string | undefined): string | undefined {
  return married
    ?.split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .at(-1);
}

/**
 * The surname shown first for a person under `mode`: the last married surname
 * in `"married-birth"` / `"married"` modes when one is present, otherwise the
 * birth/primary surname.
 */
export function leadingSurname(
  birth: string | undefined,
  married: string | undefined,
  mode: MarriedSurnameMode,
): string | undefined {
  if (mode === "married-birth" || mode === "married") {
    const last = lastMarriedSurname(married);
    if (last) return last;
  }
  return birth?.trim() || undefined;
}

/** Historical display: the reconstructed full name, with sensible fallbacks. */
function displayBase(n: PersonName): string {
  return n.full?.trim() || [n.given, n.surname].filter(Boolean).join(" ") || UNNAMED;
}

/**
 * Format a structured name for display according to the user's preferences.
 * With {@link DEFAULT_NAME_DISPLAY} this is identical to the old `displayName`.
 *
 * Any parenthetical surname attaches to the *surname*, so it stays next to it
 * in either order — "Ana Novak (Kovač)" / "Novak (Kovač), Ana", and
 * "Ana Kovač (née Novak)" / "Kovač (née Novak), Ana".
 */
export function formatPersonName(n: PersonName | undefined, opts: NameDisplayOptions): string {
  if (!n) return UNNAMED;

  const given = n.given?.trim();
  const surname = n.surname?.trim();
  const mode = opts.marriedSurname;

  // Married surname leading ("married-birth" or "married"): replace the birth
  // surname with the last married surname, optionally keeping the birth surname
  // in parentheses with the locale's "born" prefix.
  if (mode === "married-birth" || mode === "married") {
    const lastMarried = lastMarriedSurname(n.married);
    if (lastMarried && lastMarried.toLowerCase() !== surname?.toLowerCase()) {
      const marriedSur = opts.uppercaseSurname ? lastMarried.toUpperCase() : lastMarried;
      const showBirth = mode === "married-birth" && !!surname;
      const birthSur = showBirth ? (opts.uppercaseSurname ? surname.toUpperCase() : surname) : undefined;
      const prefix = opts.bornPrefix?.trim();
      const birthTail = birthSur ? (prefix ? ` (${prefix} ${birthSur})` : ` (${birthSur})`) : "";
      const surToken = `${marriedSur}${birthTail}`;
      const effectiveGiven = given || (!surname ? n.full?.trim() || undefined : undefined);

      if (opts.order === "surname-given") {
        return effectiveGiven ? `${surToken}, ${effectiveGiven}` : surToken;
      }
      return effectiveGiven ? `${effectiveGiven} ${surToken}` : surToken;
    }
  }

  // The married surname to show in parentheses, if any (skipped when it equals the maiden one).
  const married = mode === "after" ? n.married?.trim() : undefined;
  const marriedShown =
    married && married.toLowerCase() !== surname?.toLowerCase()
      ? opts.uppercaseSurname ? married.toUpperCase() : married
      : undefined;
  const marriedTail = marriedShown ? ` (${marriedShown})` : "";

  // No surname to format/re-order: keep the historical full string, just append
  // any married surname at the end.
  if (!surname) {
    const base = displayBase(n);
    return base === UNNAMED ? base : `${base}${marriedTail}`;
  }

  const sur = opts.uppercaseSurname ? surname.toUpperCase() : surname;
  const surToken = `${sur}${marriedTail}`;

  if (opts.order === "surname-given") {
    return given ? `${surToken}, ${given}` : surToken;
  }

  // Given-surname order. Reconstruct from parts only when uppercasing is needed;
  // otherwise reuse the exact historical full string so default output is byte
  // -for-byte identical to the old behaviour.
  const base = opts.uppercaseSurname ? [given, sur].filter(Boolean).join(" ") : displayBase(n);
  return `${base}${marriedTail}`;
}

/**
 * How much of a living person's name is shown when their details are withheld
 * — one vocabulary for the charts' privacy setting and the family website:
 * no name at all, the initials, the given name alone, or the whole name.
 */
export type LivingNameMode = "anonymous" | "initials" | "given" | "name";

/** A name's first letter as an initial: "ana" → "A.". */
function nameInitial(s: string | undefined): string | undefined {
  const c = s?.trim()[0];
  return c ? `${c.toUpperCase()}.` : undefined;
}

/**
 * A name cut down for a living person: its initials ("A." / "N."), or the given
 * name alone — a name written without slashes counts as all given name. The
 * result carries no married surname, so a formatter shows exactly this.
 */
export function reducedName(n: PersonName | undefined, mode: "initials" | "given"): PersonName | undefined {
  if (!n) return undefined;
  if (mode === "initials") {
    const given = nameInitial(n.given);
    const surname = nameInitial(n.surname);
    const full = [given, surname].filter(Boolean).join(" ");
    return full ? { full, given, surname } : undefined;
  }
  const given = n.given?.trim() || (n.surname ? undefined : n.full.replace(/\//g, "").trim()) || undefined;
  return given ? { full: given, given } : undefined;
}
