import { dateToSortKey } from "../gedcom/date";
import type { GedEvent, GeoCoord } from "../gedcom/types";
import { getTerritories, putTerritories, type StoredTerritories } from "../persist/geoDb";
import type { TileCoords } from "./ohmBorders";
import { fetchOhmTile } from "./ohmTileCache";
import { dateKeySpan, territoriesInTile, territoryAt, territoryTile, type Territory } from "./periodTerritory";

// The territories a coordinate has lain in, fetched once and kept.
//
// OpenHistoricalMap lets a browser keep a tile for sixty seconds, so its own
// cache is no help: every look at a place would be another megabyte. What is
// kept here instead is the *answer* — for each coordinate, the short list of
// territories that ever contained it, with their years. That list answers any
// date, costs a few hundred bytes, and is read from three places in turn:
//
//  1. this session's memory,
//  2. the browser's IndexedDB (see ../persist/geoDb.ts), across sessions,
//  3. OpenHistoricalMap — one tile for every coordinate that falls in it.
//
// So a file's places are asked about once, a tile at a time, and from then on
// the country of an event is known offline.

/** A stored answer older than this is asked again when the network allows:
 *  OHM is a living map and its gaps keep being filled. An old answer still
 *  beats none, so it stays in use until the fresh one arrives. */
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** One coordinate's cache key. Four decimals is about ten metres — two events
 *  at one house share an answer, and no border is drawn finer than that. */
export function territoryKey(coord: GeoCoord): string {
  return `${coord.lat.toFixed(4)},${coord.lon.toFixed(4)}`;
}

const memory = new Map<string, Territory[]>();
/** Keys a lookup is already on its way for, so two callers share one. */
const inFlight = new Map<string, Promise<void>>();

/** What this session already knows about a coordinate — synchronously, for a
 *  render. Undefined until {@link loadTerritories} has resolved it. */
export function knownTerritories(coord: GeoCoord): Territory[] | undefined {
  return memory.get(territoryKey(coord));
}

/**
 * A lookup of the territories of the time for a whole set of events, resolved
 * up front — for an export, which writes its answers out and cannot wait for a
 * redraw. The returned function answers at once, smallest territory first (the
 * land, then the country); events without a coordinate or a year, and ones
 * OpenHistoricalMap has nothing for, get an empty list.
 */
export async function periodLookup(
  events: Iterable<GedEvent>,
  langs: readonly string[],
): Promise<(e: GedEvent) => Territory[]> {
  const placed = (e: GedEvent) => (e.date?.year != null ? e.place?.coord : undefined);
  const coords: GeoCoord[] = [];
  for (const e of events) {
    const coord = placed(e);
    if (coord) coords.push(coord);
  }
  await loadTerritories(coords, langs);
  return (e) => {
    const coord = placed(e);
    const history = coord && knownTerritories(coord);
    if (!history) return [];
    const [from, to] = dateKeySpan(dateToSortKey(e.date));
    const period = territoryAt(history, from, to);
    return [period.region, period.country].filter((t): t is Territory => !!t);
  };
}

// ── Ask-and-it-arrives, for renders ─────────────────────────────────────────
//
// A view that shows the country of an event's time does not know in advance
// which coordinates it will meet — a report finds them as it builds, the
// statistics as they count. So a render simply asks: what is known is answered
// at once, what is not is queued, the queue is resolved in one batch behind the
// paint, and the subscribers are told to draw again.

/** After a lookup that could not reach the service, its coordinates are left
 *  alone this long — otherwise every redraw would ask again, and a redraw is
 *  exactly what a finished (failed) lookup causes. */
const RETRY_AFTER_MS = 60_000;

const queue = new Map<string, GeoCoord>();
const failedAt = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
let flushTimer: ReturnType<typeof setTimeout> | undefined;

/** How many batches have landed — the snapshot a view re-renders on. */
export function territoryVersion(): number {
  return version;
}

/** Be told when a queued batch has landed. Returns the unsubscribe. */
export function subscribeTerritories(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * A coordinate's territories if this session knows them; otherwise undefined,
 * with the coordinate queued so that they are known soon (see above). `langs`
 * are the interface languages whose names are kept.
 */
export function requestTerritories(coord: GeoCoord, langs: readonly string[]): Territory[] | undefined {
  const key = territoryKey(coord);
  const known = memory.get(key);
  if (known) return known;
  const failed = failedAt.get(key);
  if (queue.has(key) || inFlight.has(key) || (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS)) {
    return undefined;
  }
  queue.set(key, coord);
  flushTimer ??= setTimeout(() => {
    flushTimer = undefined;
    const batch = [...queue.values()];
    queue.clear();
    void loadTerritories(batch, langs).then(() => {
      const now = Date.now();
      for (const c of batch) {
        const k = territoryKey(c);
        if (memory.has(k)) failedAt.delete(k);
        else failedAt.set(k, now);
      }
      version++;
      for (const listener of listeners) listener();
    });
  }, 0);
  return undefined;
}

/**
 * Resolve the territories of the given coordinates into memory, from the
 * browser's store where it has them and from OpenHistoricalMap where it does
 * not. `langs` are the interface languages whose names are kept.
 *
 * Never rejects: a coordinate that could not be resolved (offline, the service
 * down) simply stays unknown, and is tried again the next time it is asked for.
 */
export async function loadTerritories(coords: readonly GeoCoord[], langs: readonly string[]): Promise<void> {
  const wanted = new Map<string, GeoCoord>();
  const waits: Promise<void>[] = [];
  for (const coord of coords) {
    const key = territoryKey(coord);
    if (memory.has(key) || wanted.has(key)) continue;
    const flight = inFlight.get(key);
    if (flight) waits.push(flight);
    else wanted.set(key, coord);
  }
  if (wanted.size) {
    const run = resolve(wanted, langs).finally(() => {
      for (const key of wanted.keys()) inFlight.delete(key);
    });
    for (const key of wanted.keys()) inFlight.set(key, run);
    waits.push(run);
  }
  await Promise.all(waits);
}

async function resolve(wanted: Map<string, GeoCoord>, langs: readonly string[]): Promise<void> {
  const now = Date.now();
  const stale = new Map<string, Territory[]>();
  for (const row of await getTerritories([...wanted.keys()])) {
    if (now - row.ts <= MAX_AGE_MS) {
      memory.set(row.key, row.territories);
      wanted.delete(row.key);
    } else {
      stale.set(row.key, row.territories);
    }
  }

  // The rest by tile: one request answers every coordinate inside it.
  const byTile = new Map<string, { tile: TileCoords; keys: string[]; points: { u: number; v: number }[] }>();
  for (const [key, coord] of wanted) {
    const { tile, u, v } = territoryTile(coord);
    const id = `${tile.z}/${tile.x}/${tile.y}`;
    let group = byTile.get(id);
    if (!group) byTile.set(id, (group = { tile, keys: [], points: [] }));
    group.keys.push(key);
    group.points.push({ u, v });
  }
  const fresh: StoredTerritories[] = [];
  // One tile at a time: they are a megabyte each, and OHM is a volunteer
  // service.
  for (const group of byTile.values()) {
    try {
      // Through the stored tiles too (see ohmTileCache): a place geocoded
      // tomorrow in a tile read today asks for nothing.
      const found = territoriesInTile(await fetchOhmTile(group.tile), group.points, langs);
      group.keys.forEach((key, i) => {
        memory.set(key, found[i]);
        fresh.push({ key, territories: found[i], ts: now });
      });
    } catch {
      // Unreachable: fall back on an answer past its age where there is one.
      for (const key of group.keys) {
        const old = stale.get(key);
        if (old) memory.set(key, old);
      }
    }
  }
  await putTerritories(fresh);
}
