import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type { GeoCoord } from "../gedcom/types";
import type { TileCoords } from "./ohmBorders";
import { pickName } from "./territoryName";

// Which country an event's place stood in *when the event happened*.
//
// The period-borders layer already draws OpenHistoricalMap's territories for a
// year; the same tiles answer the reverse question for a point. Every territory
// in a tile carries the years it existed for, so one tile read gives a
// coordinate its whole history — the Holy Roman Empire, the Illyrian Provinces,
// Austria-Hungary, the Kingdom of SHS … — and any date is answered from that
// list afterwards, with no further request (see ./territoryLookup.ts, which
// keeps the list in the browser).
//
// This module is the pure half: which tile holds a coordinate, which of its
// territories contain the point, and which of those stood at a date.

/** The zoom the lookup reads its tiles at. One zoom-6 tile is some 600 km
 *  across — Slovenia and its neighbours in a single fetch — and is generalized
 *  to roughly 150 m, far finer than a settlement's coordinate. A deeper zoom
 *  would sharpen the border by a few metres and multiply the tiles a file
 *  needs. */
export const TERRITORY_ZOOM = 6;

/** Countries (2), their halves and circles (3) and crownlands (4). Districts
 *  and communes below that are not what "which country was this" asks, and OHM
 *  maps them only patchily. */
const TERRITORY_MAX_LEVEL = 4;

/** One territory a point lies in, with the years it stood for. */
export interface Territory {
  /** OHM's id. */
  id: number;
  level: number;
  /** OHM's name properties as it wrote them — `name`, `name_en` and one
   *  `name_<lang>` per interface language — so the reader's language is chosen
   *  when the name is shown ({@link territoryName}), not when it is stored. */
  names: Record<string, string>;
  /** Decimal years; either end missing means it reaches on from there. */
  start?: number;
  end?: number;
}

/** The tile a coordinate falls in, and where in it: `u`/`v` are fractions of
 *  the tile's width and height from its top-left corner. */
export function territoryTile(coord: GeoCoord, zoom = TERRITORY_ZOOM): { tile: TileCoords; u: number; v: number } {
  const n = 2 ** zoom;
  // Web Mercator stops short of the poles.
  const lat = Math.max(-85.05, Math.min(85.05, coord.lat));
  const sin = Math.sin((lat * Math.PI) / 180);
  const fx = Math.min(n - 1e-9, Math.max(0, ((coord.lon + 180) / 360) * n));
  const fy = Math.min(n - 1e-9, Math.max(0, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n));
  const x = Math.floor(fx);
  const y = Math.floor(fy);
  return { tile: { z: zoom, x, y }, u: fx - x, v: fy - y };
}

/**
 * Every territory of one tile that contains each of the given points — the
 * points' whole histories, all eras at once. `buf` is the tile as served;
 * `langs` are the interface languages whose names are worth keeping.
 *
 * One pass over the tile for all its points: a file has thousands of places in
 * the same tile, and the geometry is the expensive part to read.
 */
export function territoriesInTile(
  buf: ArrayBuffer,
  points: readonly { u: number; v: number }[],
  langs: readonly string[],
): Territory[][] {
  const layer = new VectorTile(new PbfReader(new Uint8Array(buf))).layers.boundaries;
  const found: Map<number, Territory>[] = points.map(() => new Map());
  if (!layer) return found.map(() => []);
  // The points in order of height, so that an edge can find the few points
  // whose horizontal line it crosses by bisection instead of being tried
  // against every point. A whole file's places in one tile is thousands of
  // points against hundreds of thousands of edges; this way each point costs
  // only the edges that actually pass its height.
  const order = points.map((_, k) => k).sort((a, b) => points[a].v - points[b].v);
  const xs = order.map((k) => points[k].u * layer.extent);
  const ys = order.map((k) => points[k].v * layer.extent);
  const n = order.length;
  /** The first sorted point at or above `y`. */
  const firstAt = (y: number): number => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ys[mid] < y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  // Even-odd crossing parity per point for the feature in hand, and which
  // points it touched, so the next feature starts clean without a full reset.
  const odd = new Uint8Array(n);
  const touched: number[] = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const level = f.properties.admin_level;
    const id = f.properties.osm_id;
    if (typeof level !== "number" || typeof id !== "number" || level > TERRITORY_MAX_LEVEL) continue;
    // Over all the feature's rings, so a hole is outside.
    for (const ring of f.loadGeometry()) {
      for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        const pa = ring[a];
        const pb = ring[b];
        if (pa.y === pb.y) continue;
        // Half-open in height, so a vertex is one crossing and not two.
        const low = Math.min(pa.y, pb.y);
        const high = Math.max(pa.y, pb.y);
        for (let s = firstAt(low); s < n && ys[s] < high; s++) {
          if (xs[s] < ((pb.x - pa.x) * (ys[s] - pa.y)) / (pb.y - pa.y) + pa.x) {
            if (!odd[s]) touched.push(s);
            odd[s] ^= 1;
          }
        }
      }
    }
    if (!touched.length) continue;
    let territory: Territory | undefined;
    for (const s of touched) {
      // A point crossed twice is back outside; it stays listed but is skipped.
      if (!odd[s]) continue;
      odd[s] = 0;
      territory ??= territoryOf(id, level, f.properties, langs);
      if (territory) found[order[s]].set(id, territory);
    }
    touched.length = 0;
  }
  return found.map((m) => [...m.values()]);
}

function territoryOf(
  id: number,
  level: number,
  props: Record<string, number | string | boolean>,
  langs: readonly string[],
): Territory | undefined {
  const names: Record<string, string> = {};
  for (const key of ["name", "name_en", ...langs.map((l) => `name_${l}`)]) {
    const value = props[key];
    if (typeof value === "string" && value) names[key] = value;
  }
  if (!Object.keys(names).length) return undefined;
  const territory: Territory = { id, level, names };
  if (typeof props.start_decdate === "number") territory.start = props.start_decdate;
  if (typeof props.end_decdate === "number") territory.end = props.end_decdate;
  return territory;
}

/** A territory's name in the reader's language, on the same ladder the borders
 *  layer writes its labels with: that language, then English, then its own. */
export function territoryName(territory: Territory, lang?: string): string {
  return pickName(territory.names, lang) ?? "";
}

/**
 * The stretch of time a date key (`dateToSortKey`) stands for, in decimal
 * years: one day, one month or one year, by how precisely the event is dated.
 *
 * Precision matters exactly where the question is interesting. "1918" spans the
 * Monarchy and the Kingdom that followed it; "3 DEC 1918" does not.
 */
export function dateKeySpan(dateKey: number): [number, number] {
  const year = Math.floor(dateKey / 10000);
  const rest = dateKey - year * 10000;
  const month = Math.floor(rest / 100);
  const day = rest % 100;
  if (month < 1 || month > 12) return [year, year + 1];
  if (day < 1 || day > 31) return [year + (month - 1) / 12, year + month / 12];
  const at = year + (month - 1) / 12 + (day - 0.5) / 366;
  return [at, at];
}

/** The country and the land inside it that a place belonged to at one time. */
export interface PeriodTerritory {
  /** The sovereign state (OHM admin level 2). */
  country?: Territory;
  /** The crownland or province (level 4), else the half or circle (level 3). */
  region?: Territory;
}

/** How much of `[from, to]` a territory stood for — a positive number when it
 *  did at all, so that a single day still counts. */
function overlap(territory: Territory, from: number, to: number): number {
  const start = territory.start ?? -Infinity;
  const end = territory.end ?? Infinity;
  if (start > to || end < from) return 0;
  return Math.min(end, to) - Math.max(start, from) + Number.EPSILON;
}

/**
 * Of a point's territories, the ones that stood during `[from, to]` (decimal
 * years, see {@link dateKeySpan}).
 *
 * Where an event dated only to a year straddles a change of state, the
 * territory that held the place for the larger part of that year is named; a
 * tie goes to the one that began later, which is the more specific record of
 * the two. Nothing is named where OHM has mapped no territory for that time —
 * a gap in the source is shown as a gap, not papered over with a neighbour.
 */
export function territoryAt(history: readonly Territory[], from: number, to: number): PeriodTerritory {
  const best = (level: number): Territory | undefined => {
    let pick: Territory | undefined;
    let most = 0;
    for (const t of history) {
      if (t.level !== level) continue;
      const share = overlap(t, from, to);
      if (!share) continue;
      if (!pick || share > most || (share === most && (t.start ?? -Infinity) > (pick.start ?? -Infinity))) {
        pick = t;
        most = share;
      }
    }
    return pick;
  };
  const result: PeriodTerritory = {};
  const country = best(2);
  const region = best(4) ?? best(3);
  if (country) result.country = country;
  if (region) result.region = region;
  return result;
}
