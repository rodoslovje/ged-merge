import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { Dataset, Individual, PersonName } from "../gedcom/types";
import type { Submitter } from "../gedcom/newFile";
import { marriedSurnamesOf, primaryName } from "../match/relatives";
import {
  DEFAULT_NAME_DISPLAY,
  formatPersonName,
  parseMarriedSurnameMode,
  UNNAMED,
  type MarriedSurnameMode,
  type NameDisplayOptions,
  type NameOrder,
} from "../gedcom/nameDisplay";
import { sanitizeFormatOverrides, type FormatOverrides } from "../normalize/formatOverrides";
import { MAX_REMEMBERED_TARGETS, sanitizeStartPersons, sanitizeTargetFormats, type TargetMode } from "../normalize/target";
import { HOME_COUNTRY_AUTO, HOME_COUNTRY_NONE } from "../geo/homeCountry";
import { SAVE_DESTINATIONS, type SaveDestination } from "./saveTarget";
import { INDI_EVENT_TAGS } from "../gedcom/eventTags";
import { setDateDisplay } from "../gedcom/dateDisplay";
import { DATE_DISPLAY_CHOICES, DATE_DISPLAY_WORDS, dateDisplayFormatter } from "./dateDisplayFormat";
// The global i18next instance (what `locales/i18n.ts` initializes) — read
// here without importing that module, which would initialize it on import.
import i18n from "i18next";
import type { WiderFamilyDepth } from "../chart/widerFamily";
import type { NativePyramid } from "./map/tilePlan";
import { CUSTOM_BASEMAP, isKnownBasemap } from "./map/basemapPresets";
import { DEFAULT_SEARCH_SITES, SEARCH_SITES, type SearchSite } from "../online/searchLinks";

// App-wide user preferences, persisted to localStorage so they stick across
// sessions. Follows the same shape as ChartSettingsContext: one provider near
// the root, a `set(patch)` updater, and a tolerant `load()` so older saved
// blobs (missing newer keys) fall back to defaults field by field.

/** One user-configured historical map overlay: a tile URL template with a
 *  validity period. The Map chart offers configured layers in its overlay
 *  picker and highlights the ones whose years match the selected window. */
export interface MapOverlay {
  /** Stable identity (generated on add) — the picker's on/off key. */
  id: string;
  /** User-visible name. Empty for a preset-added layer (its display name comes
   *  from {@link presetKey} via i18n); a non-empty value is a manual override. */
  name: string;
  /** i18n key of the preset this layer was added from — resolved to the
   *  localized name for display unless {@link name} overrides it. */
  presetKey?: string;
  /** XYZ / WMTS-REST tile URL template with {z}/{x}/{y} placeholders — or, when
   *  {@link wms} is set, the OGC WMS service base endpoint (Leaflet appends the
   *  GetMap query itself). */
  url: string;
  /** When set, the overlay is an OGC WMS layer drawn via `L.tileLayer.wms`:
   *  {@link url} is the service endpoint and {@link layers} names the layers. */
  wms?: boolean;
  /** Comma-separated WMS layer name(s) — only used when {@link wms} is set.
   *  A layer may be repeated to stack styles (e.g. boundaries + name labels). */
  layers?: string;
  /** Comma-separated WMS `STYLES`, aligned 1:1 with {@link layers}. Empty means
   *  each layer's default style. Used to add a label style over a geometry one. */
  styles?: string;
  /** WMS tile size in px (default 256). Label styles are rendered per tile and
   *  clip at seams, so label overlays use a large tile to stay near-untiled. */
  tileSize?: number;
  /** When set (WMS only), the overlay is click-queryable: a map click fires a
   *  WMS GetFeatureInfo against these `QUERY_LAYERS` and shows the returned
   *  attributes in a popup. Often the same as {@link layers}, but may name a
   *  richer sibling (e.g. display house-number symbols, query the address). */
  queryLayers?: string;
  /** Extra WMS GetMap query params as a raw `KEY=value&KEY=value` string
   *  (e.g. `TIME=2011-01-01T00:00:00.000Z` for a time-enabled layer, or a
   *  `CQL_FILTER`). Only used when {@link wms} is set. */
  params?: string;
  /** When set (WMS only), the service will not draw this layer in Web Mercator,
   *  so tiles are requested in this CRS and reprojected in the browser (see
   *  reprojectedWmsLayer). Only CRSs with a bundled projection work. */
  nativeCrs?: string;
  /** The layer's extent in {@link nativeCrs} units, `[minX, minY, maxX, maxY]`
   *  — tiles outside it are skipped instead of requested. */
  nativeBounds?: [number, number, number, number];
  /** The layer's coarsest usable scale denominator (its WMS
   *  `MaxScaleDenominator`): above it the service returns a blank image, so a
   *  reprojected layer asks for a larger image to get under it. */
  maxScaleDenominator?: number;
  /** Take the imagery from a pre-cut WMTS tile pyramid rather than a free-form
   *  GetMap — some layers are published only through a tile cache. Reprojected
   *  layers only; see {@link NativePyramid}. */
  pyramid?: NativePyramid;
  /** Switch this layer on wherever a map is drawn — the Map chart opens with
   *  it already ticked, and the small place maps show it too. A per-map picker
   *  toggle still wins for that map's session. */
  defaultOn?: boolean;
  /** Validity period (either end open) — drives the era suggestion. */
  yearFrom?: number;
  yearTo?: number;
  /** Attribution required by the layer's source, shown on map + PNG export. */
  attribution?: string;
  /** Lowest zoom the layer is drawn at. Used by detailed sources that render
   *  nothing (or nothing legible) when zoomed out. */
  minZoom?: number;
  /** Highest zoom the source provides; deeper views scale those tiles.
   *  Ignored for WMS layers, which render at any zoom. */
  maxZoom?: number;
}

/** The Edit view's Wider family panel: open or folded, and its three depths. */
export interface WiderFamilySettings extends WiderFamilyDepth {
  open: boolean;
  /** The depth steppers and the partners tick box are shown, not folded away. */
  controls: boolean;
}

export interface AppSettings extends NameDisplayOptions {
  /** Show each person's record id (xref) alongside their name. */
  showXref: boolean;
  /** Show the kinship-to-start-person label/badge throughout the app (person
   *  headers, relative cards, match candidates, tree nodes). When off, no
   *  kinship is shown anywhere even if a start person is set. */
  showKinship: boolean;
  /** Set the start person's direct line — ancestors and descendants — in bold,
   *  name and kinship alike (charts keep their own switch). */
  emphasizeDirect: boolean;
  /** Show ages: at death after the lifespan (current age for the living), the
   *  person's age next to each event date, and the parents'/spouses' ages on
   *  birth and family events. */
  showAge: boolean;
  /** How dates appear on screen: "" as the file writes them, "words" in the
   *  reader's language ("about 5 March 1850"), or one of the date patterns
   *  ("DD.MM.YYYY"). Display only — the file keeps its format, and a date
   *  field shows the file's text while it is being edited. See
   *  `gedcom/dateDisplay.ts` and {@link DATE_DISPLAY_CHOICES}. */
  dateDisplay: string;
  /** Allow looking up link metadata through the public CORS relay (opt-in:
   *  this is the one feature that sends a URL off the user's machine). */
  allowLinkFetch: boolean;
  /** The reader's own contributor name(s) on the genealogical index, comma
   *  separated: their own tree is left out of index search hits. */
  indexContributor: string;
  /** The same for the Croatian genealogical index (indeks.rodoslovlje.hr). */
  indexContributorHr: string;
  /** Which sites the Edit view's search rail offers — the external search
   *  links and, for the two genealogical indexes, their own hit lists. */
  searchSites: Record<SearchSite, boolean>;
  /** Index searches match names exactly instead of the index's fuzzy match. */
  indexExact: boolean;
  /** Allow the Map chart to load base-map tiles from the tile provider
   *  (opt-in: tile requests reveal the viewed region). Until enabled the map
   *  draws on the bundled offline world outline. */
  allowMapTiles: boolean;
  /** Name, beside an event's place, the land and country that place belonged
   *  to when the event happened (from OpenHistoricalMap — so it only takes
   *  effect while {@link allowMapTiles} is on). */
  showPeriodCountry: boolean;
  /** Show the small per-person places map under the Edit view's events. */
  showEditMap: boolean;
  /** The Edit view's "Wider family" panel: whether it is open, and how far
   *  it reaches (see widerFamily in src/chart/widerFamily.ts). */
  widerFamily: WiderFamilySettings;
  /** Which base map the Map chart draws: a {@link BASEMAPS} preset id ("" =
   *  the default), or CUSTOM_BASEMAP to use {@link mapTileUrl}. */
  mapBasemap: string;
  /** Custom XYZ tile URL template ({z}/{x}/{y}), used when `mapBasemap` is
   *  CUSTOM_BASEMAP. */
  mapTileUrl: string;
  /** Historical map overlay layers (bring-your-own tile URLs + presets). */
  mapOverlays: MapOverlay[];
  /** User overrides for the detected file-format conventions (dates, places,
   *  names, sources, links…). Absent fields mean "Detected" — the tools
   *  follow the file's own habit. See {@link FormatOverrides}. */
  formatOverrides: FormatOverrides;
  /** Each main file's target format (see `normalize/target.ts`), by
   *  `targetFileKey` of its name — so a MacFamilyTree file can keep its own
   *  format while another file is held to GEDCOM 7.0. A file with no entry
   *  gets the one proposed for it, which is then remembered here. */
  targetFormats: Record<string, TargetMode>;
  /** The files (by `targetFileKey`) whose "keeps its own format" notice the
   *  reader silenced with Don't show again. */
  targetNoticeHidden: string[];
  /** Each main file's start person (an INDI xref), by `targetFileKey` of its
   *  name — so opening the file again brings back the person last chosen.
   *  Used only while that person still exists in the file. */
  startPersons: Record<string, string>;
  /** Cache the loaded files + progress to IndexedDB so a reload restores the
   *  workspace. Opt-in: off by default, and only when on may the browser be
   *  asked for persistent storage. */
  persistWorkspace: boolean;
  /** Download the change report next to the saved GEDCOM. Opt-in: the save
   *  preview already shows the same changes, and some browsers take only one
   *  file from a burst of two downloads. */
  saveReport: boolean;
  /** Where a save goes: a download, a folder the reader picks, or over the
   *  file they opened (see `ui/saveTarget.ts`). The save dialog falls back to
   *  a download wherever the remembered choice cannot be honoured. */
  saveDestination: SaveDestination;
  /** Which reading of the pending save the preview opens on: the field rows
   *  (`false`, the default) or the GEDCOM lines the file will receive
   *  (`true`). Remembered because it is a habit, not a per-save decision — a
   *  reader who checks saves line by line does so every time. */
  saveDiffView: boolean;
  /** Quick-add event buttons on the Edit person card, in order — digits 1–9
   *  add them from the keyboard. Empty = no quick row. */
  quickEventTags: string[];
  /** Adding a wife to a husband with a known surname records his surname as
   *  her married name (in the file's own convention). Opt-in. */
  marriedNameFromPartner: boolean;
  /** Which country a place that names none is taken to be in:
   *  {@link HOME_COUNTRY_AUTO} to follow the file (the country most of its
   *  places name), {@link HOME_COUNTRY_NONE} to assume nothing, or an ISO
   *  3166-1 alpha-2 code. Genealogists leave their own country out, so the
   *  file's silent majority is usually its home country. */
  homeCountry: string;
  /** The reader's own name, written as the file's author (the GEDCOM
   *  submitter, SUBM) where a file needs one and has none: a new file, and a
   *  5.5.1 save without a submitter. Empty = the program's name. Stored as
   *  typed; trimmed where it is written. */
  authorName: string;
  /** The reader's e-mail and website, written beside the name into such a
   *  submitter record (EMAIL, WWW); empty = left out. */
  authorEmail: string;
  authorWww: string;
}

const DEFAULTS: AppSettings = {
  ...DEFAULT_NAME_DISPLAY,
  showXref: false,
  showKinship: true,
  emphasizeDirect: true,
  showAge: false,
  dateDisplay: "",
  allowLinkFetch: false,
  indexContributor: "",
  indexContributorHr: "",
  searchSites: DEFAULT_SEARCH_SITES,
  indexExact: false,
  allowMapTiles: false,
  showPeriodCountry: true,
  showEditMap: true,
  widerFamily: { open: true, controls: false, ancestors: 2, descendants: 1, others: 1, partners: false },
  mapBasemap: "",
  mapTileUrl: "",
  mapOverlays: [],
  formatOverrides: {},
  targetFormats: {},
  targetNoticeHidden: [],
  startPersons: {},
  persistWorkspace: false,
  saveReport: false,
  saveDestination: "download",
  saveDiffView: false,
  quickEventTags: ["BIRT", "RESI", "OCCU", "DEAT", "BURI"],
  marriedNameFromPartner: false,
  homeCountry: HOME_COUNTRY_AUTO,
  authorName: "",
  authorEmail: "",
  authorWww: "",
};

/** GEDCOM's NAME, EMAIL and WWW lines are short (5.5.1 caps each at 120); a
 *  longer stored value is cut, not rejected. */
export const MAX_AUTHOR_NAME = 120;

/** The settings that make up the file's author — for `useSettingsSlice`. */
export const AUTHOR_KEYS = ["authorName", "authorEmail", "authorWww"] as const;

/** The reader as a file's author, for the writers (`completeStructure`,
 *  `newGedcomText`). */
export function submitterOf(s: Pick<AppSettings, (typeof AUTHOR_KEYS)[number]>): Submitter {
  return { name: s.authorName, email: s.authorEmail, www: s.authorWww };
}

/** One line of text, cut to {@link MAX_AUTHOR_NAME}; anything else = "". */
const authorField = (value: unknown): string =>
  typeof value === "string" ? value.replace(/[\r\n]+/g, " ").slice(0, MAX_AUTHOR_NAME) : "";

/** Digits 1–9 trigger the quick-add buttons, so the list is capped at nine. */
export const MAX_QUICK_EVENTS = 9;

/** Known individual-event tags only, deduped, at most nine. A saved empty list
 *  is the user's "no quick buttons" choice and stays empty — only a blob from
 *  before this setting existed falls back to the defaults. */
function sanitizeQuickEventTags(v: unknown): string[] {
  if (!Array.isArray(v)) return DEFAULTS.quickEventTags;
  const seen = new Set<string>();
  for (const tag of v) {
    if (typeof tag === "string" && INDI_EVENT_TAGS.has(tag) && tag !== "MARR") seen.add(tag);
    if (seen.size === MAX_QUICK_EVENTS) break;
  }
  return [...seen];
}

/** A saved home country: the two policies, or an ISO 3166-1 alpha-2 code.
 *  Anything else (a blob from another version, a hand-edited value) falls back
 *  to following the file. */
function sanitizeHomeCountry(v: unknown): string {
  if (v === HOME_COUNTRY_AUTO || v === HOME_COUNTRY_NONE) return v;
  return typeof v === "string" && /^[a-z]{2}$/i.test(v) ? v.toLowerCase() : DEFAULTS.homeCountry;
}

/** The ranges the Wider family steppers offer. */
export const WIDER_FAMILY_LIMITS = {
  ancestors: [1, 4],
  descendants: [1, 3],
  others: [0, 3],
} as const satisfies Record<string, readonly [number, number]>;

/** A saved Wider family panel state, each depth clamped to its stepper's range. */
function sanitizeWiderFamily(v: unknown): WiderFamilySettings {
  const d = DEFAULTS.widerFamily;
  if (!v || typeof v !== "object") return d;
  const o = v as Partial<Record<keyof WiderFamilySettings, unknown>>;
  const depth = (k: keyof typeof WIDER_FAMILY_LIMITS) => {
    const [lo, hi] = WIDER_FAMILY_LIMITS[k];
    const n = o[k];
    return typeof n === "number" && Number.isInteger(n) ? Math.min(hi, Math.max(lo, n)) : d[k];
  };
  return {
    open: typeof o.open === "boolean" ? o.open : d.open,
    controls: typeof o.controls === "boolean" ? o.controls : d.controls,
    ancestors: depth("ancestors"),
    descendants: depth("descendants"),
    others: depth("others"),
    partners: typeof o.partners === "boolean" ? o.partners : d.partners,
  };
}

const STORAGE_KEY = "gedmerge.settings";

interface SettingsCtx {
  settings: AppSettings;
  set: (patch: Partial<AppSettings>) => void;
}

/**
 * Preferences held outside React and read by subscription rather than handed
 * down as a context *value*.
 *
 * A plain value context re-renders every consumer on every change, and the
 * consumers here include the whole App component plus both mounted views — so
 * adjusting one preference re-rendered the entire app, however unrelated it
 * was. (Typing a map overlay's name in Settings did it once per keystroke.)
 * With a store the context value never changes; each component subscribes to
 * the fields it actually reads through {@link useSettingsSlice} and sits out
 * changes to the rest.
 */
interface SettingsStore {
  /** The current preferences. Stable between changes, so it can be compared. */
  get: () => AppSettings;
  /** Register for a callback on every change; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
  set: (patch: Partial<AppSettings>) => void;
}

/** Put the "Date display" choice into force for every date shown on screen
 *  (see `gedcom/dateDisplay.ts`). The language is read per date, so a
 *  language switch needs no reinstall. */
function applyDateDisplay(s: AppSettings): void {
  setDateDisplay(dateDisplayFormatter(s.dateDisplay, () => i18n.language));
}

/** The preferences store the provider holds: read from localStorage once,
 *  written back on every change — or, with `persist` off, kept in memory
 *  only, from the defaults. Exported for its tests. */
export function createSettingsStore(persist = true): SettingsStore {
  let current = persist ? load() : DEFAULTS;
  applyDateDisplay(current);
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    set(patch) {
      current = { ...current, ...patch };
      if (persist) save(current);
      if ("dateDisplay" in patch) applyDateDisplay(current);
      // Copy first: a listener may unsubscribe as it runs.
      for (const listener of [...listeners]) listener();
    },
  };
}

/** Stand-in for a tree with no provider — the defaults, and changes go nowhere. */
const NO_STORE: SettingsStore = {
  get: () => DEFAULTS,
  subscribe: () => () => {},
  set: () => {},
};

export const SettingsContext = createContext<SettingsStore>(NO_STORE);

/** The overlay's localized display name: a manual {@link MapOverlay.name}
 *  override wins; otherwise a preset resolves through i18n; else the URL. */
export function overlayDisplayName(o: MapOverlay, translate: (key: string) => string): string {
  if (o.name) return o.name;
  if (o.presetKey) return translate(o.presetKey);
  return o.url;
}

/** True for an array of exactly `n` finite numbers. */
function isFiniteTuple(v: unknown, n: number): v is number[] {
  return Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));
}

/** Keep a stored tile-pyramid definition only if every field it needs is there
 *  — a half-read pyramid would request nonsense tiles. */
function sanitizePyramid(v: unknown): NativePyramid | undefined {
  if (!v || typeof v !== "object") return undefined;
  const p = v as Partial<NativePyramid>;
  if (typeof p.layer !== "string" || !p.layer) return undefined;
  if (typeof p.tileMatrixSet !== "string" || !p.tileMatrixSet) return undefined;
  if (typeof p.tileSize !== "number" || !Number.isFinite(p.tileSize) || p.tileSize <= 0) return undefined;
  if (!isFiniteTuple(p.origin, 2)) return undefined;
  if (!Array.isArray(p.scaleDenominators) || !p.scaleDenominators.length) return undefined;
  if (!p.scaleDenominators.every((s) => typeof s === "number" && Number.isFinite(s) && s > 0)) return undefined;
  const out: NativePyramid = {
    layer: p.layer,
    tileMatrixSet: p.tileMatrixSet,
    scaleDenominators: [...p.scaleDenominators],
    origin: [p.origin[0], p.origin[1]],
    tileSize: p.tileSize,
  };
  if (typeof p.format === "string" && p.format) out.format = p.format;
  return out;
}

/** Keep only well-formed overlay entries from a stored blob. Every field of
 *  {@link MapOverlay} must be carried through here — a field this function
 *  doesn't know is silently stripped from the user's saved config on the next
 *  load. Exported for the parity test that enforces exactly that. */
/** The per-k.o. Franciscean cadastre pyramids were retired for a single
 *  cadastre layer: a layer added from one of them (or pointing at their tiles)
 *  is dropped on load instead of lingering with no preset behind it. */
function isRetiredOverlay(o: Partial<MapOverlay>): boolean {
  return (o.presetKey?.startsWith("settings.map.overlays.preset.kataster.") ?? false) ||
    /^https:\/\/tiles\.gedmerge\.com\/kataster-/.test(o.url ?? "");
}

export function sanitizeOverlays(v: unknown): MapOverlay[] {
  if (!Array.isArray(v)) return [];
  const out: MapOverlay[] = [];
  for (const o of v as Partial<MapOverlay>[]) {
    if (!o || typeof o.id !== "string" || typeof o.name !== "string" || typeof o.url !== "string") continue;
    if (isRetiredOverlay(o)) continue;
    const layer: MapOverlay = { id: o.id, name: o.name, url: o.url };
    if (typeof o.presetKey === "string" && o.presetKey) layer.presetKey = o.presetKey;
    if (o.wms === true) layer.wms = true;
    if (typeof o.layers === "string" && o.layers) layer.layers = o.layers;
    if (typeof o.styles === "string" && o.styles) layer.styles = o.styles;
    if (typeof o.tileSize === "number" && Number.isFinite(o.tileSize)) layer.tileSize = o.tileSize;
    if (typeof o.queryLayers === "string" && o.queryLayers) layer.queryLayers = o.queryLayers;
    if (typeof o.params === "string" && o.params) layer.params = o.params;
    if (o.defaultOn === true) layer.defaultOn = true;
    if (typeof o.yearFrom === "number" && Number.isFinite(o.yearFrom)) layer.yearFrom = o.yearFrom;
    if (typeof o.yearTo === "number" && Number.isFinite(o.yearTo)) layer.yearTo = o.yearTo;
    if (typeof o.attribution === "string" && o.attribution) layer.attribution = o.attribution;
    if (typeof o.minZoom === "number" && Number.isFinite(o.minZoom)) layer.minZoom = o.minZoom;
    if (typeof o.maxZoom === "number" && Number.isFinite(o.maxZoom)) layer.maxZoom = o.maxZoom;
    // Reprojection config. A preset layer gets this back from the preset, but a
    // layer the user has edited is detached and carries its own — drop it here
    // and that layer would come back as a plain Web Mercator request, which is
    // exactly what the service can't answer.
    if (typeof o.nativeCrs === "string" && o.nativeCrs) layer.nativeCrs = o.nativeCrs;
    if (isFiniteTuple(o.nativeBounds, 4)) layer.nativeBounds = [...o.nativeBounds] as [number, number, number, number];
    if (typeof o.maxScaleDenominator === "number" && Number.isFinite(o.maxScaleDenominator)) {
      layer.maxScaleDenominator = o.maxScaleDenominator;
    }
    const pyramid = sanitizePyramid(o.pyramid);
    if (pyramid) layer.pyramid = pyramid;
    out.push(layer);
  }
  return out;
}

/** The stored site switches over the defaults: a site added later starts at
 *  its default rather than off. */
function sanitizeSearchSites(v: unknown): Record<SearchSite, boolean> {
  const out = { ...DEFAULT_SEARCH_SITES };
  if (v && typeof v === "object") {
    for (const site of SEARCH_SITES) {
      const on = (v as Record<string, unknown>)[site];
      if (typeof on === "boolean") out[site] = on;
    }
  }
  return out;
}

function load(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
    const order: NameOrder = parsed.order === "surname-given" ? "surname-given" : "given-surname";
    return {
      order,
      uppercaseSurname: bool(parsed.uppercaseSurname, DEFAULTS.uppercaseSurname),
      marriedSurname: parseMarriedSurnameMode(parsed.marriedSurname, DEFAULTS.marriedSurname),
      showXref: bool(parsed.showXref, DEFAULTS.showXref),
      showKinship: bool(parsed.showKinship, DEFAULTS.showKinship),
      emphasizeDirect: bool(parsed.emphasizeDirect, DEFAULTS.emphasizeDirect),
      showAge: bool(parsed.showAge, DEFAULTS.showAge),
      dateDisplay: typeof parsed.dateDisplay === "string" && DATE_DISPLAY_CHOICES.includes(parsed.dateDisplay)
        ? parsed.dateDisplay
        : (parsed as { datesInWords?: unknown }).datesInWords === true // the first form of this choice: a checkbox
          ? DATE_DISPLAY_WORDS
          : DEFAULTS.dateDisplay,
      allowLinkFetch: bool(parsed.allowLinkFetch, DEFAULTS.allowLinkFetch),
      indexContributor: typeof parsed.indexContributor === "string" ? parsed.indexContributor : DEFAULTS.indexContributor,
      indexContributorHr: typeof parsed.indexContributorHr === "string" ? parsed.indexContributorHr : DEFAULTS.indexContributorHr,
      searchSites: sanitizeSearchSites(parsed.searchSites),
      indexExact: bool(parsed.indexExact, DEFAULTS.indexExact),
      allowMapTiles: bool(parsed.allowMapTiles, DEFAULTS.allowMapTiles),
      showPeriodCountry: bool(parsed.showPeriodCountry, DEFAULTS.showPeriodCountry),
      // Legacy home of this preference (before it moved into Settings).
      showEditMap: bool(parsed.showEditMap, localStorage.getItem("gedmerge-edit-map-hidden") !== "true"),
      widerFamily: sanitizeWiderFamily(parsed.widerFamily),
      mapTileUrl: typeof parsed.mapTileUrl === "string" ? parsed.mapTileUrl : DEFAULTS.mapTileUrl,
      mapBasemap:
        typeof parsed.mapBasemap === "string" && isKnownBasemap(parsed.mapBasemap)
          ? parsed.mapBasemap
          : // Saved before the picker existed, when a tile URL meant "custom".
            typeof parsed.mapTileUrl === "string" && parsed.mapTileUrl.trim()
            ? CUSTOM_BASEMAP
            : DEFAULTS.mapBasemap,
      mapOverlays: sanitizeOverlays(parsed.mapOverlays),
      formatOverrides: {
        // Legacy key from the first page-media release, folded into overrides.
        ...((parsed as { sourcePageMedia?: string }).sourcePageMedia === "event" ||
        (parsed as { sourcePageMedia?: string }).sourcePageMedia === "source"
          ? { pageMedia: (parsed as { sourcePageMedia?: "event" | "source" }).sourcePageMedia }
          : {}),
        ...sanitizeFormatOverrides(parsed.formatOverrides),
      },
      targetFormats: sanitizeTargetFormats(parsed.targetFormats),
      targetNoticeHidden: Array.isArray(parsed.targetNoticeHidden)
        ? parsed.targetNoticeHidden.filter((k): k is string => typeof k === "string" && !!k).slice(-MAX_REMEMBERED_TARGETS)
        : [],
      startPersons: sanitizeStartPersons(parsed.startPersons),
      persistWorkspace: bool(parsed.persistWorkspace, DEFAULTS.persistWorkspace),
      saveReport: bool(parsed.saveReport, DEFAULTS.saveReport),
      saveDestination: SAVE_DESTINATIONS.find((d) => d === parsed.saveDestination) ?? DEFAULTS.saveDestination,
      saveDiffView: bool(parsed.saveDiffView, DEFAULTS.saveDiffView),
      quickEventTags: sanitizeQuickEventTags(parsed.quickEventTags),
      marriedNameFromPartner: bool(parsed.marriedNameFromPartner, DEFAULTS.marriedNameFromPartner),
      homeCountry: sanitizeHomeCountry(parsed.homeCountry),
      authorName: authorField(parsed.authorName),
      authorEmail: authorField(parsed.authorEmail),
      authorWww: authorField(parsed.authorWww),
    };
  } catch {
    return DEFAULTS;
  }
}

function save(settings: AppSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // storage unavailable / quota — settings stay in-memory for this session
  }
}

export function SettingsProvider({ children, persist = true }: {
  children: React.ReactNode;
  /** Off for the family website: it starts from the defaults and never writes
   *  the app's stored preferences, which a site on the same origin as GED
   *  Merge would otherwise overwrite with its author's. */
  persist?: boolean;
}) {
  // Created once and never replaced, so the provider itself never re-renders
  // on a preference change — only the components subscribed to what changed.
  const [store] = useState(() => createSettingsStore(persist));
  return <SettingsContext.Provider value={store}>{children}</SettingsContext.Provider>;
}

/**
 * The fields named, re-rendering only when one of *those* changes. `keys`
 * should be a module-level constant; the returned object keeps its identity
 * for as long as every named field does, so it is safe as an effect or memo
 * dependency.
 */
export function useSettingsSlice<K extends keyof AppSettings>(keys: readonly K[]): Pick<AppSettings, K> {
  const store = useContext(SettingsContext);
  const cache = useRef<Pick<AppSettings, K> | null>(null);
  const snapshot = useCallback(() => {
    const all = store.get();
    const prev = cache.current;
    if (prev && keys.every((k) => Object.is(prev[k], all[k]))) return prev;
    const next = {} as Pick<AppSettings, K>;
    for (const k of keys) next[k] = all[k];
    cache.current = next;
    return next;
  }, [store, keys]);
  return useSyncExternalStore(store.subscribe, snapshot);
}

/** Update preferences without subscribing to them — a component that only
 *  writes never re-renders for someone else's change. */
export function useSetSettings(): (patch: Partial<AppSettings>) => void {
  return useContext(SettingsContext).set;
}

/**
 * Every preference at once. Convenient, but it re-renders the caller on *any*
 * change — prefer {@link useSettingsSlice} in anything large or repeated per
 * row, and keep this for small components and one-off dialogs.
 */
export function useSettings(): SettingsCtx {
  const store = useContext(SettingsContext);
  const settings = useSyncExternalStore(store.subscribe, store.get);
  return useMemo(() => ({ settings, set: store.set }), [settings, store]);
}

/** The loaded main dataset, provided near the root so {@link useNameOf} can
 *  order a person's married surnames by their unions without every name call
 *  site threading the dataset through. */
const DatasetContext = createContext<Dataset | undefined>(undefined);

export function DatasetProvider({ dataset, children }: { dataset: Dataset | undefined; children: ReactNode }) {
  return <DatasetContext.Provider value={dataset}>{children}</DatasetContext.Provider>;
}

/**
 * A name formatter bound to the current Name-display settings. Returns a stable
 * function for either a structured `PersonName` or an `Individual` (its primary
 * name), so the existing `displayName(primaryName(indi))` call sites become
 * `nameOf(indi)`.
 */
const NAME_DISPLAY_KEYS = ["order", "uppercaseSurname", "marriedSurname"] as const;

const DATE_DISPLAY_KEYS = ["dateDisplay"] as const;

/**
 * The "Date display" choice, as a memo dependency: chart data carries dates
 * already written for the screen (a tree node's lifespan, a marriage's date),
 * so the memo that builds it lists this to build it again when the choice
 * changes.
 */
export function useDateDisplayKey(): string {
  return useSettingsSlice(DATE_DISPLAY_KEYS).dateDisplay;
}

export type NameDisplayOverrides = Omit<Partial<NameDisplayOptions>, "marriedSurname"> & {
  /** `"on"` uses the global married-surname style, falling back to `"after"` when global is `"off"`. */
  marriedSurname?: MarriedSurnameMode | "on";
};

export function useNameOf(overrides?: NameDisplayOverrides) {
  // Only the three name-display fields: this hook is called on every list row
  // in the app, and its identity change invalidates the callers' memos — so it
  // must not move when an unrelated preference does.
  const settings = useSettingsSlice(NAME_DISPLAY_KEYS);
  const ds = useContext(DatasetContext);
  // The name builders are pure and shared with the worker, so they cannot
  // translate; they hand back the UNNAMED sentinel for a person the file names
  // nowhere and this — the point where a name reaches the screen — puts it into
  // the reader's language. `t` moves only when the language does, which is
  // exactly when every displayed name has to be recomputed anyway.
  const { t } = useTranslation();
  const unnamed = useCallback(
    (name: string) => (name === UNNAMED ? t("name.unnamed", { defaultValue: UNNAMED }) : name),
    [t],
  );
  const bornPrefix = t("name.bornPrefix", { defaultValue: "née" });
  return useCallback(
    (subject: Individual | PersonName | undefined): string => {
      // Callers may pin individual display options (e.g. the reports drop the
      // married-surname parenthetical); pass a module-level constant so the
      // returned formatter keeps a stable identity.
      const marriedMode: MarriedSurnameMode =
        overrides?.marriedSurname === "on"
          ? (settings.marriedSurname !== "off" ? settings.marriedSurname : "after")
          : (overrides?.marriedSurname ?? settings.marriedSurname);
      const opts: NameDisplayOptions = {
        ...settings,
        ...overrides,
        marriedSurname: marriedMode,
        bornPrefix: overrides?.bornPrefix ?? bornPrefix,
      };
      // For an Individual, resolve the married surname(s) from the whole record
      // (inline `_MARNM` *or* separate `TYPE married` NAMEs) so both styles
      // work. In `"after"` mode multiple marriages show every married surname,
      // comma-separated, in union order (maiden-surname repeats dropped); in
      // `"married-birth"` / `"married"` modes the last married surname leads.
      if (subject && "names" in subject) {
        const primary = primaryName(subject);
        const surname = primary?.surname?.trim().toLowerCase();
        let married: string | undefined;
        if (opts.marriedSurname !== "off") {
          const all = marriedSurnamesOf(subject, ds);
          married =
            opts.marriedSurname === "after"
              ? all.filter((m) => m.toLowerCase() !== surname).join(", ") || undefined
              : all.join(", ") || undefined;
        }
        return unnamed(formatPersonName(primary ? { ...primary, married } : undefined, opts));
      }
      return unnamed(formatPersonName(subject, opts));
    },
    [settings, overrides, ds, unnamed, bornPrefix],
  );
}
