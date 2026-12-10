// The family calendar's map: where the people it celebrates live — each one's
// last residence that carries coordinates, or for want of one their birth place. Pure; the map and its flags are the
// view's.

import type { Dataset, GeoCoord } from "../gedcom/types";
import { lastResidence } from "../chart/nodeDisplay";
import { relativesInScope } from "./model";

export interface MapPin {
  coord: GeoCoord;
  /** The place's own name: its most specific part. */
  place: string;
  /** The level above it — the municipality of "Kokrica, Kranj, Slovenia" —
   *  where the place names one below the country. */
  area?: string;
  /** Everyone living there, in the order given. */
  ids: string[];
  /** Each one's place in that order, so pins that share a flag keep it. */
  ranks: number[];
}

/**
 * The people nearest the recipient first: a box has room for a few names, and
 * those should be the ones the recipient knows best — themselves, then their
 * children and parents, then grandchildren and siblings, and so on outwards by
 * the steps of kinship between them. A partner stands right after the relative
 * they are with. Among equals the order given is kept.
 */
export function nearestFirst(ds: Dataset, rootId: string | readonly string[], ids: Iterable<string>): string[] {
  const blood = relativesInScope(ds, rootId, 3);
  const steps = (id: string): number => {
    const own = blood.get(id);
    if (own) return own.up + own.down;
    let nearest = Infinity;
    for (const famId of ds.individuals.get(id)?.spouseOf ?? []) {
      const fam = ds.families.get(famId);
      const partner = fam && blood.get(fam.husband === id ? fam.wife ?? "" : fam.husband ?? "");
      if (partner) nearest = Math.min(nearest, partner.up + partner.down + 0.5);
    }
    return nearest;
  };
  const list = [...new Set(ids)].map((id, i) => ({ id, i, far: steps(id) }));
  return list.sort((a, b) => a.far - b.far || a.i - b.i).map((x) => x.id);
}

/** What a person's pin stands on: where they live — the last residence, or for
 *  want of one the birth place — or where they were born. */
export type MapPlace = "residence" | "birth";
export const MAP_PLACES: MapPlace[] = ["residence", "birth"];

/** Two residences closer than this (about a hundred metres) are one pin. */
const SAME_PLACE = 3;

/** One pin per place the given people live at, the fullest first: the last
 *  residence that carries coordinates, else the birth place that does — or,
 *  asked for the birth places, that one alone. A person with neither has no pin. */
export function residencePins(ds: Dataset, ids: Iterable<string>, by: MapPlace = "residence"): MapPin[] {
  const pins = new Map<string, MapPin>();
  let rank = 0;
  for (const id of new Set(ids)) {
    rank++;
    const indi = ds.individuals.get(id);
    // Someone with no residence on record is taken to live where they were born.
    const place = indi && ((by === "residence" ? lastResidence(indi, (e) => e.place?.coord) : undefined) ?? indi.events.find((e) => e.tag === "BIRT" && e.place?.coord))?.place;
    if (!place?.coord) continue;
    const key = `${place.coord.lat.toFixed(SAME_PLACE)},${place.coord.lon.toFixed(SAME_PLACE)}`;
    const pin = pins.get(key) ?? { coord: place.coord, place: place.parts[0] || place.raw, area: (place.parts.length > 2 && place.parts[1]) || undefined, ids: [], ranks: [] };
    pin.ids.push(id);
    pin.ranks.push(rank);
    pins.set(key, pin);
  }
  return [...pins.values()].sort((a, b) => b.ids.length - a.ids.length);
}

/** A point on the drawn map, as fractions of its width and height. */
export interface MapSpot {
  x: number;
  y: number;
}

export interface MapFlag extends MapSpot {
  place: string;
  ids: string[];
}

/**
 * The flags a drawn map carries: a flag for each place. Places whose dots
 * would touch (within `reach` of the map's width) share a flag only where
 * they share the level above them, and stand under its name — the crowded
 * villages of one municipality under the municipality's, all in one flag —
 * so nobody stands under a neighbouring village's name. `spots[i]` is where
 * `pins[i]` fell on the map, `aspect` its width over its height.
 */
export function mapFlags(pins: MapPin[], spots: MapSpot[], aspect: number, reach = 0.025): MapFlag[] {
  const flags: (MapFlag & { people: [number, string][]; area?: string; places: Set<string> })[] = [];
  // What two pins must share to share a flag: the level above, or for want
  // of one the place's own name.
  const kin = (pin: MapPin) => pin.area ?? ` ${pin.place}`;
  const shared = new Map<string, (typeof flags)[number]>();
  pins.forEach((pin, i) => {
    const at = spots[i];
    if (!at) return;
    // Distances in widths, so the reach is the same in both directions.
    const crowded = pins.some((q, j) => j !== i && spots[j] && kin(q) === kin(pin) && Math.hypot(spots[j].x - at.x, (spots[j].y - at.y) / aspect) < reach);
    let flag = crowded ? shared.get(kin(pin)) : undefined;
    if (!flag) {
      flag = { ...at, place: pin.place, ids: [], people: [], area: pin.area, places: new Set() };
      flags.push(flag);
      if (crowded) shared.set(kin(pin), flag);
    }
    flag.people.push(...pin.ids.map((id, k): [number, string] => [pin.ranks[k] ?? k, id]));
    flag.places.add(pin.place);
  });
  // The people of the pins a flag gathers, back in the order they were given in.
  return flags.map(({ people, area, places, ...flag }) => ({
    ...flag,
    place: places.size > 1 && area ? area : flag.place,
    ids: people.sort((a, b) => a[0] - b[0]).map(([, id]) => id),
  }));
}

/** A place joins a map when it is no further from the map's middle than this
 *  many times the furthest place already on it. */
const FRAME_STRETCH = 1.5;
/** A map of a town or two has little reach to stretch: so many kilometres
 *  stand in — fewer for the family's home region, which is drawn close, than
 *  for a branch abroad, whose few places lie further apart. */
const HOME_REACH_KM = 100;
const BRANCH_REACH_KM = 250;

/** Distance between two coordinates, in kilometres — near enough for ranking. */
function km(a: GeoCoord, b: GeoCoord): number {
  const dy = (a.lat - b.lat) * 111;
  const dx = (a.lon - b.lon) * 111 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(dx, dy);
}

/** The value half of the people lie at or below. */
function weightedMedian(pins: MapPin[], of: (p: MapPin) => number): number {
  const sorted = [...pins].sort((a, b) => of(a) - of(b));
  const half = pins.reduce((n, p) => n + p.ids.length, 0) / 2;
  let seen = 0;
  for (const p of sorted) {
    seen += p.ids.length;
    if (seen >= half) return of(p);
  }
  return of(sorted[0]);
}

/**
 * The pins a map is framed on, and the ones left off it. One cousin overseas
 * would shrink the whole family's home to a dot, so the map holds one region:
 * the places around the middle of where the people live, outwards until the
 * next one lies a leap further than the rest ({@link FRAME_STRETCH}). The
 * others are `away` — for a map of their own, or a line beside this one.
 */
export function framePins(pins: MapPin[], minReachKm = HOME_REACH_KM): { on: MapPin[]; away: MapPin[] } {
  if (pins.length < 2) return { on: pins, away: [] };
  const middle = { lat: weightedMedian(pins, (p) => p.coord.lat), lon: weightedMedian(pins, (p) => p.coord.lon) };
  const byReach = pins.map((pin) => ({ pin, far: km(pin.coord, middle) })).sort((a, b) => a.far - b.far);
  const on = new Set<MapPin>();
  let reach = 0;
  for (const { pin, far } of byReach) {
    if (on.size && far > Math.max(reach, minReachKm) * FRAME_STRETCH) break;
    on.add(pin);
    reach = far;
  }
  // Both in the order given: the fullest place first.
  return { on: pins.filter((p) => on.has(p)), away: pins.filter((p) => !on.has(p)) };
}

type XY = [number, number];
/** Whether the segments a–b and c–d cross each other. */
function segmentsCross(a: XY, b: XY, c: XY, d: XY): boolean {
  const turn = (p: XY, q: XY, r: XY) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return turn(a, b, c) !== turn(a, b, d) && turn(c, d, a) !== turn(c, d, b);
}

/** A flag drawn as a callout: a box at the map's edge, tied to its place by a line. */
export interface Callout extends MapFlag {
  side: "left" | "right";
  /** The box's top edge, as a fraction of the map's height. */
  top: number;
  /** Where the line meets the box, as a fraction of the map's height. */
  tie: number;
  /** How many of the names the box writes out; the rest are counted. */
  names: number;
}

/** A callout's measures, in the page's em. */
export const CALLOUT = {
  /** A line of a box. */
  line: 0.875,
  /** A box's own padding, top and bottom together. */
  pad: 0.3,
  /** Between two boxes of a column, and between a column and the map's edge. */
  gap: 0.35,
  /** A box's width. */
  width: 9,
  /** The most names a box writes out. */
  names: 4,
};

/** Lines a box of `count` people takes when it writes out `names` of them:
 *  the place, the names, and a line counting the rest. */
const boxLines = (count: number, names: number) => 1 + Math.min(count, names) + (count > names && names > 0 ? 1 : 0);
const boxHeight = (count: number, names: number) => boxLines(count, names) * CALLOUT.line + CALLOUT.pad;

/**
 * The flags laid out as callouts in a column down each side of a map
 * `heightEm` tall, of which the last `footEm` are kept free. A flag goes to
 * the side its place is nearer, beside it where there is room; boxes that
 * would overlap are pushed apart. A column with more boxes than room hands
 * the places nearest the middle to the other one, and only when both are full
 * do the boxes write out fewer names — down to the place alone, with a count;
 * a column with room to spare then writes out more than the crowded one.
 * Two neighbours whose lines would cross change places, so no line crosses
 * another of its side. `widthEm` is the map's width, `edgeEm` a box's
 * distance from its edge; `oneSide` keeps every box in the right-hand column,
 * and `maxNames` is the most names a box writes out (none: places and counts).
 */
export function layoutCallouts(flags: MapFlag[], widthEm: number, heightEm: number, footEm = 0, edgeEm = 0.5, oneSide = false, maxNames: number = CALLOUT.names): Callout[] {
  const room = heightEm - footEm - CALLOUT.gap;
  const nearer = { left: [] as MapFlag[], right: [] as MapFlag[] };
  // A narrow map has room for one column: every box stands on the right.
  for (const f of flags) nearer[!oneSide && f.x < 0.5 ? "left" : "right"].push(f);
  const tall = (list: MapFlag[], names: number) => list.reduce((h, f) => h + boxHeight(f.ids.length, names) + CALLOUT.gap, CALLOUT.gap);
  // The two columns when every box writes out `names`: a side too crowded for
  // that hands the places nearest the middle to the other one, while it has room.
  const split = (names: number) => {
    const s = { left: [...nearer.left], right: [...nearer.right] };
    for (const [from, to] of oneSide ? [] : ([["left", "right"], ["right", "left"]] as const)) {
      s[from].sort((a, b) => Math.abs(b.x - 0.5) - Math.abs(a.x - 0.5));
      while (s[from].length > 1 && tall(s[from], names) > room) {
        const next = s[from][s[from].length - 1];
        if (tall(s[to], names) + boxHeight(next.ids.length, names) + CALLOUT.gap > room) break;
        s[to].push(s[from].pop()!);
      }
    }
    return s;
  };
  const most = Math.min(maxNames, CALLOUT.names);
  let least = most;
  let sides = split(least);
  while (least > 0 && (tall(sides.left, least) > room || tall(sides.right, least) > room)) sides = split(--least);

  const out: Callout[] = [];
  for (const side of ["left", "right"] as const) {
    // Where a line of this side meets its box, across the map.
    const inner = side === "left" ? edgeEm + CALLOUT.width : widthEm - edgeEm - CALLOUT.width;
    // A side with room to spare writes out more names than the crowded one.
    let names = least;
    while (names < most && tall(sides[side], names + 1) <= room) names++;
    const stack = (order: MapFlag[]) => {
      const column = order.map((f) => {
        const h = boxHeight(f.ids.length, names);
        return { f, h, top: f.y * heightEm - h / 2, tie: 0 };
      });
      // Down the column: no box above the map, none over the one before it.
      let floor = CALLOUT.gap;
      for (const box of column) {
        box.top = Math.max(box.top, floor);
        floor = box.top + box.h + CALLOUT.gap;
      }
      // And back up, where the last ones ran past the foot.
      let ceiling = room;
      for (const box of [...column].reverse()) {
        box.top = Math.min(box.top, ceiling - box.h);
        ceiling = box.top - CALLOUT.gap;
      }
      for (const box of column) box.tie = box.top + Math.min(box.h / 2, CALLOUT.line);
      return column;
    };
    type Box = ReturnType<typeof stack>[number];
    const crosses = (a: Box, b: Box) =>
      segmentsCross(
        [a.f.x * widthEm, a.f.y * heightEm], [inner, a.tie],
        [b.f.x * widthEm, b.f.y * heightEm], [inner, b.tie],
      );
    const order = sides[side].sort((a, b) => a.y - b.y);
    let column = stack(order);
    // Neighbours whose lines cross change places; a bounded number of rounds,
    // since a swap can cross the next pair.
    for (let round = 0; round < order.length; round++) {
      let swapped = false;
      for (let i = 0; i + 1 < order.length; i++) {
        if (!crosses(column[i], column[i + 1])) continue;
        [order[i], order[i + 1]] = [order[i + 1], order[i]];
        column = stack(order);
        swapped = true;
      }
      if (!swapped) break;
    }
    for (const { f, top, tie } of column) out.push({ ...f, side, names, top: top / heightEm, tie: tie / heightEm });
  }
  return out;
}

/** The recipient's relatives by blood, and among them the descendants. */
export interface MapKin {
  blood: ReadonlySet<string>;
  descendants: ReadonlySet<string>;
}

/** The most maps one picture is split into. */
export const MAX_REGIONS = 3;

/**
 * The regions a family lives in, each to be drawn as a map of its own, the
 * most peopled first: a family with a branch overseas gets a map of each
 * country rather than one of the ocean between them. The first region is
 * where most live ({@link framePins}); the ones left off it are framed again,
 * and so on up to `max` (the picture has room for so many, {@link MAX_REGIONS}
 * at most). Given the recipient's `kin`, a region beyond the first gets a map
 * only where a blood relative lives, and one where a descendant lives before
 * the others. Whoever is left is `away`.
 */
export function mapRegions(pins: MapPin[], max = MAX_REGIONS, kin?: MapKin): { regions: MapPin[][]; away: MapPin[] } {
  // Every region there is, then the most peopled of them as far as the room goes.
  const all: MapPin[][] = [];
  for (let rest = pins; rest.length; ) {
    const { on, away } = framePins(rest, all.length ? BRANCH_REACH_KM : HOME_REACH_KM);
    all.push(on);
    rest = away;
  }
  const people = (r: MapPin[]) => r.reduce((n, p) => n + p.ids.length, 0);
  all.sort((a, b) => people(b) - people(a));
  const shown = Math.max(1, Math.min(max, MAX_REGIONS));
  const [home, ...far] = all;
  // A far-off region earns a map through a blood relative living there — a
  // cousin's partner alone abroad is named in the line under the maps — and
  // a child's family overseas comes before a cousin's, however many they are.
  const livesIn = (r: MapPin[], of: ReadonlySet<string>) => r.some((p) => p.ids.some((id) => of.has(id)));
  const own = far
    .filter((r) => !kin || livesIn(r, kin.blood))
    .sort((a, b) => (kin ? Number(livesIn(b, kin.descendants)) - Number(livesIn(a, kin.descendants)) : 0))
    .slice(0, shown - 1);
  return { regions: home ? [home, ...own] : [], away: far.filter((r) => !own.includes(r)).flat() };
}
