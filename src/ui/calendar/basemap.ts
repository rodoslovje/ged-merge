// The base map under the calendar's flags: CARTO's Voyager, drawn from vector
// tiles by MapLibre into a picture of the page's shape. Vector tiles draw at
// any size, so the picture is made large enough to print sharp on A3 — a
// raster tile would blur there. The library is a lazy chunk of its own: only
// a calendar that shows a map loads it.
//
// The family website's viewer is built without this module (see
// publish/vitePlugin.ts): it shows no calendar, and must not carry the library.

import type { GeoCoord } from "../../gedcom/types";
import type { MapSpot } from "../../calendar/mapPins";
import { CARTO_KEY } from "../map/basemapPresets";

/** The shape a map is drawn in. */
export interface MapShape {
  /** Width over height. */
  aspect: number;
  /** The picture's width on the page, in the page's em. */
  widthEm: number;
  /** The share of the width kept clear of places at the left and at the right,
   *  where the boxes stand. */
  clear: [number, number];
}

export interface Basemap {
  /** The picture, as an object URL kept for the visit. */
  url: string;
  /** Where each coordinate fell on it. */
  spots: MapSpot[];
}

const STYLE = `https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json?key=${CARTO_KEY}`;
/** The credit CARTO and OpenStreetMap ask for, written on the picture's edge. */
export const BASEMAP_CREDIT = "© OpenStreetMap contributors © CARTO";

/** The picture's width in CSS pixels to the page's em, and its bounds; and how
 *  many device pixels each is drawn with — some 240 dpi on an A3 page's picture. */
const PX_PER_EM = 15;
const MIN_WIDTH = 240;
const MAX_WIDTH = 900;
const PIXEL_RATIO = 3.5;
/** The longest side a drawing may have, in device pixels. */
const MAX_PIXELS = 4000;
/** The closest a map of one town zooms in. */
const MAX_ZOOM = 9;
/** How long the tiles may take before the map is given up on. */
const TIMEOUT_MS = 30_000;

const drawn = new Map<string, Promise<Basemap>>();
/** How many pictures are kept, the most recently asked for; each is a JPEG of
 *  a megabyte or more. Generous: a calendar shows a few maps, in a shape or
 *  two each, and a picture still shown must not be let go. */
const KEEP = 16;

/**
 * The map that holds all of `coords`, `aspect` wide for its height. Drawn
 * once per set of places and shape, and kept: the same picture serves the
 * wizard's preview, the review and the print. A failed drawing is forgotten,
 * so the next ask tries again; past {@link KEEP} pictures the one asked for
 * least recently is let go.
 */
export const renderBasemap: ((coords: GeoCoord[], shape: MapShape) => Promise<Basemap>) | undefined = (coords, shape) => {
  const key = `${JSON.stringify(shape)} ${coords.map((c) => `${c.lat},${c.lon}`).join(" ")}`;
  let map = drawn.get(key);
  if (map) {
    drawn.delete(key); // to the back: asked for last
  } else {
    map = draw(coords, shape);
    map.catch(() => { if (drawn.get(key) === map) drawn.delete(key); });
  }
  drawn.set(key, map);
  keepRecent(drawn, KEEP, (old) => void old.then((m) => URL.revokeObjectURL(m.url), () => {}));
  return map;
};

/** Drop the oldest entries of `cache` (in the order they were set) beyond
 *  `keep`, handing each to `release`. */
export function keepRecent<K, V>(cache: Map<K, V>, keep: number, release: (value: V) => void): void {
  for (const [key, value] of cache) {
    if (cache.size <= keep) break;
    cache.delete(key);
    release(value);
  }
}

async function draw(coords: GeoCoord[], { aspect, widthEm, clear }: MapShape): Promise<Basemap> {
  // Drawn at so many pixels to the page's em, so the base map's own place
  // names are of a size with the page's text whatever the picture's width.
  const WIDTH = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, widthEm * PX_PER_EM)));
  const [{ Map: GlMap, setWorkerUrl }, { default: workerUrl }] = await Promise.all([
    import("maplibre-gl"),
    import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
  ]);
  setWorkerUrl(workerUrl);
  const height = Math.round(WIDTH / aspect);
  // Off the screen, but laid out: the library draws into a box with a size.
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:-20000px;top:0;width:${WIDTH}px;height:${height}px;`;
  document.body.appendChild(box);
  let removeMap = () => {};
  try {
    const lats = coords.map((c) => c.lat);
    const lons = coords.map((c) => c.lon);
    const map = new GlMap({
      container: box,
      style: STYLE,
      interactive: false,
      attributionControl: false,
      // A tall picture is drawn a little coarser, to stay inside what a
      // graphics card draws in one piece.
      pixelRatio: Math.min(PIXEL_RATIO, MAX_PIXELS / Math.max(WIDTH, height)),
      fadeDuration: 0,
      // The picture is read back off the canvas once it is drawn.
      canvasContextAttributes: { preserveDrawingBuffer: true },
      bounds: [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
      // The places keep to the middle: a column of boxes stands down each side.
      fitBoundsOptions: {
        padding: { top: height * 0.1, bottom: height * 0.12, left: WIDTH * clear[0], right: WIDTH * clear[1] },
        maxZoom: MAX_ZOOM,
      },
    });
    removeMap = () => map.remove();
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("basemap: timed out")), TIMEOUT_MS);
      map.once("idle", () => {
        window.clearTimeout(timer);
        resolve();
      });
      // Offline, or the style refused: give up now rather than at the
      // timeout. A single tile that fails still leaves a map to draw.
      map.on("error", (e) => {
        if ((e as { tile?: unknown }).tile) return;
        window.clearTimeout(timer);
        reject(new Error(`basemap: ${e.error?.message ?? "failed to load"}`));
      });
    });
    const spots = coords.map((c) => {
      const p = map.project([c.lon, c.lat]);
      return { x: p.x / WIDTH, y: p.y / height };
    });
    const blob = await new Promise<Blob | null>((resolve) => map.getCanvas().toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("basemap: no picture");
    return { url: URL.createObjectURL(blob), spots };
  } finally {
    removeMap();
    box.remove();
  }
}
