import { GEO_FETCH_TIMEOUT_MS, timeoutSignal } from "./net";
import { ohmTileUrl, type TileCoords } from "./ohmBorders";

// OpenHistoricalMap's boundary tiles, kept in the browser.
//
// OHM lets a browser keep a tile for sixty seconds, so without this every
// return to a region — and every pan back over ground already drawn — is the
// same megabyte again. The tiles change slowly (a mapper fixes a border now
// and then), so they are kept in the browser's Cache Storage for a month and
// re-asked after that; a tile past its age still serves when the network does
// not answer, which is what makes a region already seen work offline.
//
// Stored gzipped where the browser can: a boundary tile is mostly repeated
// coordinates and names, and shrinks to about a quarter.

const CACHE_NAME = "gedmerge-ohm-tiles";

/** A stored tile is asked for again after this. */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** At most this many tiles are kept; the oldest go first. A screenful is a
 *  dozen, so this is several regions at several zooms — and bounded, because
 *  the wide-view tiles are megabytes each. */
const MAX_TILES = 120;

const STORED_AT = "x-gedmerge-stored-at";
const GZIPPED = "x-gedmerge-gzip";

function storage(): Promise<Cache> | undefined {
  return typeof caches === "undefined" ? undefined : caches.open(CACHE_NAME);
}

async function pack(buf: ArrayBuffer): Promise<Response> {
  const headers: Record<string, string> = { [STORED_AT]: String(Date.now()) };
  if (typeof CompressionStream === "undefined") return new Response(buf, { headers });
  headers[GZIPPED] = "1";
  return new Response(new Response(buf).body!.pipeThrough(new CompressionStream("gzip")), { headers });
}

async function unpack(res: Response): Promise<ArrayBuffer> {
  if (!res.headers.get(GZIPPED)) return res.arrayBuffer();
  return new Response(res.body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

/** Drop the oldest tiles past {@link MAX_TILES}. */
async function prune(cache: Cache): Promise<void> {
  const keys = await cache.keys();
  if (keys.length <= MAX_TILES) return;
  const aged = await Promise.all(
    keys.map(async (key) => ({ key, at: Number((await cache.match(key))?.headers.get(STORED_AT) ?? 0) })),
  );
  aged.sort((a, b) => a.at - b.at);
  await Promise.all(aged.slice(0, keys.length - MAX_TILES).map(({ key }) => cache.delete(key)));
}

/**
 * One boundary tile's bytes: from the browser's store while it is fresh, from
 * OpenHistoricalMap otherwise — and from the store even past its age when the
 * service does not answer. Rejects only when there is neither.
 *
 * The store is best-effort throughout: a browser without Cache Storage, or one
 * that refuses a write, simply fetches every time.
 */
export async function fetchOhmTile(coords: TileCoords): Promise<ArrayBuffer> {
  const url = ohmTileUrl(coords);
  let cache: Cache | undefined;
  let held: Response | undefined;
  try {
    cache = await storage();
    held = await cache?.match(url);
  } catch {
    cache = undefined;
  }
  if (held && Date.now() - Number(held.headers.get(STORED_AT) ?? 0) <= MAX_AGE_MS) {
    try {
      return await unpack(held);
    } catch {
      // Unreadable (a truncated write): fall through and fetch it again.
      held = undefined;
    }
  }
  try {
    const res = await fetch(url, { signal: timeoutSignal(GEO_FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`OHM tile ${coords.z}/${coords.x}/${coords.y}: ${res.status}`);
    const buf = await res.arrayBuffer();
    if (cache) {
      const store = cache;
      // Behind the caller's back: the tile is in hand, the write can follow.
      void pack(buf)
        .then((packed) => store.put(url, packed))
        .then(() => prune(store))
        .catch(() => undefined);
    }
    return buf;
  } catch (err) {
    if (held) return unpack(held);
    throw err;
  }
}

/** Forget every stored tile — Settings › "Clear locally stored data". Which
 *  tiles are held says which regions were looked at. */
export async function clearOhmTiles(): Promise<void> {
  try {
    if (typeof caches !== "undefined") await caches.delete(CACHE_NAME);
  } catch {
    // Nothing to clear, or nothing that will let us.
  }
}
