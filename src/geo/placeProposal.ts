import { decomposePlace, looksLikeStreet, numbersItsHouses, placeAddressDetail, stripHouseNumber } from "../gedcom/place";
import { canonicalPlaceToken, placeCompareKey } from "../match/place";
import { reformatPlace } from "../normalize/placeReformat";
import { placeFormFor } from "../normalize/profile";
import type { PlaceTargetFormat } from "../normalize/types";
import type { GeoCoord } from "../gedcom/types";
import type { GazEntry } from "./gazetteer";
import { namesUnitKind, stripUnitWords, type PlaceParentLevels } from "./placeLevels";
import type { GovResult } from "./gov";
import type { NominatimResult } from "./nominatim";
import type { RnResult, StreetResult } from "./rn";
import { formerNameLabel } from "./formerStreets";
import { addressRegisterId, sameStreet, type RegisterCountry } from "./addressRegister";

// Turning a register hit into a place the *file* would have written.
//
// The lookups already existed for coordinates: they answer "where is this place
// the file names?". This module answers the other direction — "the file does not
// name this place yet; write it the way this file writes places" — so a village
// typed into an event can be completed from GURS/GOV/OpenStreetMap with its
// jurisdiction chain, its house address and its coordinate in one pick.
//
// The shaping is not new: composing a raw place and running it through
// `reformatPlace` is exactly what a merge does to an incoming event, so a
// proposal lands in the main's own layout, separator and country spelling.

/** One completed place a register offers for a partially typed one. */
export interface PlaceProposal {
  /** PLAC text, in the file's own layout. */
  plac: string;
  /** ADDR text, when the source named a house and the layout keeps it apart. */
  addr?: string;
  /**
   * The one house this offer stands on, where the text it writes names more
   * than that — a value listing several numbers of a renumbered house keeps
   * them all ({@link proposalFromRn}). What the offer's row shows, and what
   * tells two such offers apart, since they write the same text.
   */
  house?: string;
  /**
   * `PLAC`.`FORM` naming what each part of `plac` is, in this file's own
   * wording — written because the chain was composed here (settlement, then
   * administrative parent, then country), so the levels are known rather than
   * counted. Absent when the file writes no FORM, or none for this shape.
   */
  form?: string;
  /** Where the register puts it — picked along with the text. */
  coord: GeoCoord;
  /** Badge text naming the answering register ("SI-GURS", "SI-ADR", "GOV", "OSM", "SI"). */
  source: string;
  /** Whether that register is an official one (badge styling). */
  official?: boolean;
  /** The source's own full line, kept for the row's tooltip. */
  detail?: string;
  /** GOV id of the place, written back as `PLAC._GOV` when it has one. */
  govId?: string;
}

/** How this file writes places, plus what the UI language can name. */
export interface PlaceStyle {
  /** The main's layout/separator/country spellings — {@link inferPlaceExportFormat}. */
  fmt: PlaceTargetFormat;
  /**
   * How many jurisdiction levels the file's own places carry (modal comma-part
   * count). A register knows more levels than most files use, and a proposal
   * that spelled out every one of them would not look like its neighbours —
   * so the chain is trimmed to what this file writes.
   */
  depth: number;
  /**
   * The file's habit per country ({@link canonicalPlaceToken} of the country →
   * {@link CountryDepth}). A file writes its American places deeper than its
   * Slovenian ones — "Chicago, Cook, Illinois, United States" beside
   * "Kranj, Kranj, Slovenija" — so a proposal matches the habit for *its*
   * country; {@link depth} answers for a country the file has never written,
   * and for a chain naming no country at all.
   */
  byCountry?: ReadonlyMap<string, CountryDepth>;
  /** UI language, used to name a country the file has never written. */
  language: string;
  /**
   * Which register level this file writes above a settlement, per country — a
   * municipality for most files, the county above it for the files that write
   * that instead. Absent (or {@link MUNICIPALITY_LEVELS}) means the
   * municipality, which is what every proposal named before the level was read.
   */
  parentLevels?: PlaceParentLevels;
}

/** How one country's places are written in this file. */
export interface CountryDepth {
  /** Modal comma-part count of the file's places in this country. */
  depth: number;
  /**
   * Whether the file writes this country's parent levels bare of the words
   * naming their kind — "Cook" rather than "Kane County", "Sevnica" rather
   * than "Občina Sevnica". Only ever true on evidence, and by majority: most
   * of the file's parent levels for this country carry no such word (an
   * import's stray "Orange County" does not outvote a file of bare counties);
   * a register's parent is then stripped to match ({@link stripUnitWords}).
   */
  bare: boolean;
}

/** The file's place depths: the overall modal comma-part count, and the
 *  per-country habit — see {@link PlaceStyle.byCountry}. */
export interface PlaceDepths {
  depth: number;
  byCountry: Map<string, CountryDepth>;
}

/** The modal count, ties to the smaller — trimming a level is recoverable from
 *  the register, an invented one is not. */
function modalOf(counts: ReadonlyMap<number, number>): number {
  let best = 0;
  let bestCount = 0;
  for (const [n, count] of counts) {
    if (count > bestCount || (count === bestCount && n < best)) {
      best = n;
      bestCount = count;
    }
  }
  return best;
}

/** Modal number of comma-separated parts across the file's own PLAC values,
 *  overall and per country the values themselves name. Falls back to 2
 *  (locality + country) for a file with no places yet. */
export function placeDepthsOf(places: readonly string[]): PlaceDepths {
  const global = new Map<number, number>();
  const perCountry = new Map<string, { counts: Map<number, number>; withParents: number; unitWorded: number }>();
  for (const p of places) {
    const n = p.split(",").filter((s) => s.trim()).length;
    if (n === 0) continue;
    global.set(n, (global.get(n) ?? 0) + 1);
    const components = decomposePlace(p);
    const country = components.country;
    if (!country) continue;
    const key = canonicalPlaceToken(country);
    const entry = perCountry.get(key) ?? { counts: new Map<number, number>(), withParents: 0, unitWorded: 0 };
    entry.counts.set(n, (entry.counts.get(n) ?? 0) + 1);
    // The levels between the locality and the country show whether this file
    // writes them bare ("Cook") or with their kind spelt out ("Kane County").
    // Counted per value, not per level: a state is bare in every style, so
    // level-counting would let the states outvote the counties.
    const parents = components.jurisdiction.slice(1).filter((j) => j.toLowerCase() !== country.toLowerCase());
    if (parents.length) {
      entry.withParents++;
      if (parents.some(namesUnitKind)) entry.unitWorded++;
    }
    perCountry.set(key, entry);
  }
  const byCountry = new Map<string, CountryDepth>();
  for (const [key, entry] of perCountry) {
    // Bare on a strict majority: most values with a parent level carry no unit
    // word. A half-and-half file keeps the register's own wording.
    const bare = entry.withParents > 0 && entry.unitWorded * 2 < entry.withParents;
    byCountry.set(key, { depth: modalOf(entry.counts), bare });
  }
  return { depth: modalOf(global) || 2, byCountry };
}

/** {@link placeDepthsOf}, reduced to the file-wide mode. */
export function placeDepthOf(places: readonly string[]): number {
  return placeDepthsOf(places).depth;
}

/** The country's name in the UI language ("SI" → "Slovenija"), or undefined
 *  when the runtime cannot name it. */
export function countryNameOf(code: string, language: string): string | undefined {
  if (!code || code.length !== 2) return undefined;
  try {
    const name = new Intl.DisplayNames([language], { type: "region" }).of(code.toUpperCase());
    return name && name !== code.toUpperCase() ? name : undefined;
  } catch {
    return undefined;
  }
}

/** The file's own spelling of a country, when it writes that country at all.
 *  `reformatPlace` does this for the layouts it reshapes; a pass-through layout
 *  would otherwise keep the UI language's spelling. */
function preferredCountry(name: string | undefined, fmt: PlaceTargetFormat): string | undefined {
  if (!name || !fmt.countryPreferred) return name;
  return fmt.countryPreferred.get(canonicalPlaceToken(name)) ?? name;
}

/** How many non-empty comma parts a place value carries. */
function nonEmptyParts(value: string): number {
  return value.split(",").filter((s) => s.trim()).length;
}

/**
 * Compose the register's levels into a raw place string and reshape it into the
 * file's layout. The chain is locality → administrative parents (smallest
 * first) → country, cut to the file's own depth: the parent (občina/Kreis) is
 * what a two-level file drops, since it is the disambiguator rather than the
 * address, and a deeper file keeps as many parents as its own places carry —
 * "place, county, state, country" where the register named both levels.
 */
function shape(
  parts: { locality: string; town?: string; admins?: readonly (string | undefined)[]; country?: string },
  addrRaw: string | undefined,
  style: PlaceStyle,
): { plac: string; addr?: string } | undefined {
  let locality = parts.locality.trim();
  if (!locality) return undefined;
  // A municipality named after its own seat is *not* collapsed: a three-level
  // file writes exactly "Kranj,Kranj,Slovenija" for the town of Kranj, and a
  // proposal that dropped the repetition would not match its neighbours.
  const country = preferredCountry(parts.country?.trim() || undefined, style.fmt);
  // The habit the file writes *this* country with, before its overall one — a
  // file of three-level Slovenian places still writes its American ones in four.
  const habit = country ? style.byCountry?.get(canonicalPlaceToken(country)) : undefined;
  const depth = habit?.depth ?? style.depth;
  let admins = (parts.admins ?? [])
    .map((a) => a?.trim())
    .filter((a): a is string => !!a)
    // A file whose parent levels are bare gets the register's stripped to
    // match: "Kane County" is written "Kane" beside the file's own "Cook".
    .map((a) => (habit?.bare ? stripUnitWords(a) : a));

  // The town above the locality, when the register named both ("West Pullman"
  // in Chicago). It joins the chain as the smallest parent where the file's
  // habit has room for two settlement levels; where it does not, the locality
  // yields to its town rather than costing a jurisdiction — the file that
  // writes four-level American places wants "Chicago, Cook, Illinois, United
  // States" from a West Pullman house, whose neighbourhood the address line
  // already pins down. A town the admins already name (Kranj both city and
  // občina) adds no level and is left out.
  const townToken = parts.town?.trim() ? canonicalPlaceToken(parts.town) : undefined;
  const town =
    townToken &&
    townToken !== canonicalPlaceToken(locality) &&
    !admins.some((a) => canonicalPlaceToken(a) === townToken)
      ? parts.town!.trim()
      : undefined;
  if (town) {
    if (2 + admins.length + (country ? 1 : 0) > depth) locality = town;
    else admins = [town, ...admins];
  }

  let chain: string[];
  if (depth <= 1) chain = [locality];
  else if (depth === 2) chain = [locality, country ?? admins[0]].filter(Boolean) as string[];
  // The file writes depth − 2 levels between the locality and the country; when
  // the register names more, the ones nearest the country stay — a deep file
  // writes the formal hierarchy (county, state) and omits the township, so the
  // trim drops from the settlement end.
  else chain = [locality, ...admins.slice(-(depth - (country ? 2 : 1))), country].filter(Boolean) as string[];

  const raw = chain.join(style.fmt.separator);
  // The reformatter fills in the levels this file's own places write above the
  // locality — meant for an incoming file that omits a municipality. A register
  // names its whole chain, and the file's chain for the place may be the very
  // error under review: one value writing "Jelovec, Sodražica, Sodražica"
  // taught it that Jelovec wants two parents, so the register's three-part
  // answer came back as the four-part value it was to correct. A fill that
  // carries the answer past the depth it was just cut to is refused, and the
  // chain is reshaped without the file's hints.
  let out = reformatPlace(raw, addrRaw, style.fmt);
  if (out.plac && style.fmt.hierarchy && nonEmptyParts(out.plac) > depth)
    out = reformatPlace(raw, addrRaw, { ...style.fmt, hierarchy: undefined });
  if (!out.plac) return undefined;
  // The reformatter re-parses the composed text with the file's heuristics —
  // and a real village named with a facility word ("Bela Cerkev", "Grad",
  // "Nova Cerkev") re-parses as a church or castle *detail*, vanishing from
  // its own proposal (and, picked, being written wrong). Here the locality is
  // not a guess — the register said so — so when the reshaped text lost it,
  // keep the plainly composed chain instead.
  const plac = canonicalPlaceToken(out.plac).includes(canonicalPlaceToken(locality)) ? out.plac : raw;
  // Declare the levels, in the file's own wording. Read off the reshaped text
  // rather than `chain`: the layout may have filled in a jurisdiction level the
  // register didn't name, and the FORM has to label what was actually written.
  const form = placeFormFor(style.fmt, plac, country);
  return { plac, ...(out.addr ? { addr: out.addr } : {}), ...(form ? { form } : {}) };
}

/** An offline gazetteer entry (GURS settlements, OpenStreetMap, GeoNames).
 *
 *  The parent it names is the one this file's own places name for that country:
 *  its municipality, or the county above it where the file writes counties — a
 *  proposal that named the other level would not look like its neighbours. */
/**
 * A place typed with its house in it — "Žirovnica 7", "Grosova ulica 18, Kranj",
 * as files without an `ADDR` line write them — split into what a directory can
 * answer (the settlement and the levels above it) and the address it cannot.
 * `locality` is the settlement the address belongs to: only a directory entry of
 * that name may carry the address, since "Žirovnica 7" says nothing about a
 * house in another village the search also offers. No address: `place` is the
 * text as typed.
 */
export function splitPlaceQuery(text: string): { place: string; address?: string; locality?: string } {
  const d = decomposePlace(text);
  const address = placeAddressDetail(d);
  if (!address || !d.locality) return { place: text };
  // A street is its own segment of the value and names no jurisdiction —
  // whether the parser kept it apart ("Kidričeva 38/a" in "Kranj") or read it
  // as the locality ("Grosova ulica 18, Kranj").
  const street = canonicalPlaceToken(stripHouseNumber(d.street ?? (looksLikeStreet(d.locality) ? d.locality : "")));
  const levels = street ? d.jurisdiction.filter((j) => canonicalPlaceToken(j) !== street) : d.jurisdiction;
  if (!levels.length) return { place: text };
  return { place: levels.join(", "), address, locality: levels[0] };
}

export function proposalFromGazEntry(entry: GazEntry, style: PlaceStyle, address?: string): PlaceProposal | undefined {
  const admin = style.parentLevels ? style.parentLevels.parentOf(entry) : entry.admin;
  const country = countryNameOf(entry.country, style.language);
  // The division above the parent — a US state — joins as a second parent
  // where the file's own habit for the country keeps a level for it: a file
  // writing "place, county, state, country" composes all four, while a
  // three-level Croatian file keeps the one level parentOf chose — handing
  // the chain both would trim away the very level that file writes.
  const habit = country ? style.byCountry?.get(canonicalPlaceToken(preferredCountry(country, style.fmt) ?? country)) : undefined;
  const division =
    (habit?.depth ?? style.depth) >= 4 ? style.parentLevels?.divisionNameOf(entry) : undefined;
  const admins =
    division && canonicalPlaceToken(division) !== (admin ? canonicalPlaceToken(admin) : "")
      ? [admin, division]
      : [admin];
  // The address, when given, goes where this file keeps addresses — its ADDR
  // line, or the PLAC itself in a packed file — exactly as a register house's.
  const shaped = shape({ locality: entry.name, admins, country }, address, style);
  if (!shaped) return undefined;
  return {
    ...shaped,
    coord: { lat: entry.lat, lon: entry.lon },
    // The full directory id: register code, download key ("HR-OSM"), or the
    // bare country code, which by convention means the GeoNames file.
    source: entry.register ?? entry.source ?? entry.country,
    official: !!entry.register,
    detail: [entry.name, entry.admin].filter(Boolean).join(", "),
  };
}

/**
 * A GURS address-register house: a full place *and* its address.
 *
 * `numbers` is the list of house numbers the looked-up value writes, when it
 * writes several ("11 / 82 / 63" — see `writtenHouseNumbers` in rn.ts). The
 * register answers each with a house of one number, and the pick says where
 * the house stands, not which of its numbers to forget: the address offered
 * keeps the whole list on the register's spelling of the street, and
 * {@link PlaceProposal.house} names the house that answered.
 */
export function proposalFromRn(
  result: RnResult,
  style: PlaceStyle,
  numbers?: string,
  country: RegisterCountry = "SI",
): PlaceProposal | undefined {
  // The register's line without its own number — the name the list hangs off.
  const host = numbers && !result.former ? result.address.replace(new RegExp(`\\s+${result.number}\\S*$`), "") : "";
  const listed = host && host !== result.address ? `${host} ${numbers}` : undefined;
  const shaped = shape(
    {
      locality: result.settlement,
      admins: [result.municipality],
      country: countryNameOf(country, style.language),
    },
    // A house found under a former street name is offered under both names,
    // today's first: "Cankarjeva cesta / Aleksandrova cesta 5" — how a file
    // records a renamed street, and whoever wants one name only deletes the
    // other. The number stays with the name the record gave it: streets were
    // often renumbered when they were renamed, so the record's 5 is not known
    // to be today's 5, and writing it there would state what nobody recorded.
    // (The register's answer is the street for the same reason — see
    // searchFormerNames in rn.ts — so the number is the query's, kept on it.
    // Only a file that itself writes the house under today's name gets that
    // house back, and then its address carries the number it was written with.)
    result.former && result.street
      ? `${result.address} / ${result.former.name} ${result.number}${result.suffix ?? ""}`
      : (listed ?? result.address),
    style,
  );
  if (!shaped) return undefined;
  return {
    ...shaped,
    ...(listed ? { house: result.address } : {}),
    coord: result.coord,
    source: addressRegisterId(country),
    official: true,
    detail: result.label,
  };
}

/**
 * A street of the address register, for an address that names no house on it:
 * the place, the street as its address, and the middle of the street as the
 * coordinate. A street found under a former name is offered under both names,
 * as a house is ({@link proposalFromRn}).
 */
export function proposalFromStreet(
  result: StreetResult,
  style: PlaceStyle,
  country: RegisterCountry = "SI",
): PlaceProposal | undefined {
  const shaped = shape(
    {
      locality: result.settlement,
      admins: [result.municipality],
      country: countryNameOf(country, style.language),
    },
    result.former ? `${result.street} / ${result.former.name}` : result.street,
    style,
  );
  if (!shaped) return undefined;
  const detail =
    `${result.street}, ${result.settlement}` + (result.former ? ` ← ${formerNameLabel(result.former)}` : "");
  return {
    ...shaped,
    coord: result.coord,
    source: addressRegisterId(country),
    official: true,
    detail,
  };
}

/** A GOV object. GOV names no country, so the chain stops at the parent — for
 *  a historical place that is usually the level a file names anyway. */
export function proposalFromGov(result: GovResult, style: PlaceStyle): PlaceProposal | undefined {
  const shaped = shape({ locality: result.name, admins: [result.admin] }, undefined, style);
  if (!shaped) return undefined;
  return { ...shaped, coord: result.coord, source: "GOV", detail: result.label, govId: result.govId };
}

/** Segments of a Nominatim display line that are not jurisdiction levels. */
const NOISE = /^\d[\d\s-]*$/;

/**
 * A Nominatim hit. Its structured parts are read where the service returned
 * them; where it didn't, the display line's head (the feature), the level above
 * it and its tail (the country) are — the rest of that line mixes postcodes and
 * administrative units of every rank and would not survive a re-parse as a
 * jurisdiction chain anyway.
 *
 * A hit on a house is the case the parts are indispensable for: there the
 * feature's own "name" is the bare house number, and the settlement it belongs
 * to is only ever a named part.
 */
export function proposalFromNominatim(result: NominatimResult, style: PlaceStyle): PlaceProposal | undefined {
  const segments = result.label.split(",").map((s) => s.trim()).filter((s) => s && !NOISE.test(s));
  const labelCountry = segments.length > 1 ? segments[segments.length - 1] : undefined;
  const parts = result.parts;
  const country = parts?.country ?? labelCountry;

  // A house: "road number", or "settlement number" where a village numbers its
  // houses directly — and the other way round, "number road", in the countries
  // that write the number first ("12100 Eggleston Avenue").
  if (parts?.house) {
    const locality = parts.locality ?? result.admin;
    if (!locality) return undefined;
    const road = parts.road ?? locality;
    const addr = numbersItsHouses(country) ? `${road} ${parts.house}` : `${parts.house} ${road}`;
    const shaped = shape(
      { locality, town: parts.town, admins: adminsOf(parts.admins ?? [parts.admin], country), country },
      addr,
      style,
    );
    return shaped && { ...shaped, coord: result.coord, source: "OSM", detail: result.label };
  }

  // A street found under a former name: the place it is in, and both names as
  // the address, today's first, the number staying with the name it was
  // written on — what the register's own former-name answer writes
  // ({@link proposalFromRn}). Without this the offer was the street's quarter
  // as a place and no address at all. The place is the town where the row
  // names one: a city street's "locality" is its quarter ("Četrtna skupnost
  // Center"), and a street is filed under its town.
  const settlement = parts?.town ?? parts?.locality;
  if (result.former && parts?.road && settlement) {
    const addr = [`${parts.road} / ${result.former.name}`, result.formerHouse].filter(Boolean).join(" ");
    const shaped = shape(
      { locality: settlement, admins: adminsOf(parts.admins ?? [parts.admin], country), country },
      addr,
      style,
    );
    return shaped && { ...shaped, coord: result.coord, source: "OSM", detail: result.label };
  }

  const locality = parts?.locality ?? result.name;
  const admins = adminsOf(parts?.admins ?? [parts?.admin ?? result.admin], country);
  const shaped = shape({ locality, admins, country }, undefined, style);
  if (!shaped) return undefined;
  return { ...shaped, coord: result.coord, source: "OSM", detail: result.label };
}

/** The administrative parents, dropping one that merely repeats the country —
 *  Nominatim returns a state for city-states and small countries, and
 *  "Monaco,Monaco" is a level, not a jurisdiction. */
function adminsOf(admins: readonly (string | undefined)[], country: string | undefined): string[] {
  return admins.filter((a): a is string => !!a && a !== country);
}

/** Stable identity of a proposal, for de-duplicating across registers — the
 *  same village answered by GURS and by OpenStreetMap is one offer. */
export function proposalKey(p: PlaceProposal): string {
  return `${placeCompareKey(p.plac)} ${(p.addr ?? "").trim().toLowerCase()}${p.house ? ` @${p.house.toLowerCase()}` : ""}`;
}

/** An address line as the street (or settlement) it names and whatever follows
 *  from the house number on: "Ulica Moše Pijade 3" is the street and "3". */
function streetAndNumber(line: string): [street: string, number: string] {
  const m = /^(.*?)\s+(\d.*)$/.exec(line.trim());
  return m ? [m[1], m[2]] : [line.trim(), ""];
}

/**
 * Whether an offered address merely completes the one typed, so that picking
 * the offer finishes the user's own wording rather than replacing it —
 * "Zrinjskega" picked as "Zrinjskega cesta". A renamed street is offered under
 * both its names ("Zoisova ulica / Ulica Moše Pijade 3"), and completing either
 * of them takes the pair. A street typed short of its kind word, before the
 * name as readily as after it, is completed too: "Moše Pijade 3" is the
 * offer's "Ulica Moše Pijade 3", the house number being the same.
 */
export function completesAddress(typed: string, offered: string | undefined): boolean {
  const own = typed.trim().toLowerCase();
  if (!own || !offered) return false;
  const [ownStreet, ownNumber] = streetAndNumber(own);
  return offered
    .toLowerCase()
    .split(" / ")
    .some((name) => {
      if (name === own || name.startsWith(`${own} `)) return true;
      const [street, number] = streetAndNumber(name);
      return number === ownNumber && sameStreet(ownStreet, street);
    });
}
