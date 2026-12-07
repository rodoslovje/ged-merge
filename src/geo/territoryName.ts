// A module of its own, free of the tile decoder: the published family website
// names territories too, and must not carry the vector-tile reader to do it.

/** The name to write on a territory: the interface's language where OHM has it
 *  (`name_sl`), then English, then the territory's own name.
 *
 *  English is in the middle because OHM's `name` is the territory's own, in its
 *  own script — the Ottoman Empire's is دولت علیه عثمانیه — and half of what a
 *  Slovenian reader meets here has no `name_sl`. A name in the Latin alphabet
 *  they can read beats a faithful one they cannot. Where the two are the same
 *  language, as for the Monarchy's German crownlands, the fallback never
 *  fires. */
export function pickName(props: Record<string, number | string | boolean>, lang?: string): string | undefined {
  const str = (value: number | string | boolean | undefined) => (typeof value === "string" && value ? value : undefined);
  const local = lang ? str(props[`name_${lang}`]) : undefined;
  return local ?? str(props.name_en) ?? str(props.name);
}
