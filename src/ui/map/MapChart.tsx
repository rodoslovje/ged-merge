import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Dataset } from "../../gedcom/types";
import { isPresumedLiving, lifespanOf } from "../../gedcom/lifespan";
import { lifespanAge } from "../../gedcom/age";
import { lifespanLine } from "../../chart/nodeDisplay";
import { createKinshipResolver, lineageClass } from "../../match/kinship";
import type { ChartDirection } from "../../chart/treeLayout";
import { Segmented, type SegmentedItem } from "../Segmented";
import {
  branchDepth,
  branchIds,
  filterPoints,
  MAP_EVENT_KINDS,
  projectPoints,
  yearRange,
  type MapEventKind,
  type MapPoint,
} from "../../geo/points";
import { clusterPoints, type MapCluster } from "../../geo/cluster";
import { buildPersonPaths } from "../../geo/paths";
import { ChartPage } from "../ChartPage";
import { ChartExportMenu } from "../ChartExportMenu";
import { PersonLink } from "../PersonLink";
import { ChartSettings } from "../ChartSettings";
import { useChartSettings } from "../ChartSettingsContext";
import { overlayDisplayName, useNameOf, useSettings } from "../SettingsContext";
import { resolveOverlay } from "./overlayPresets";
import { sexClass } from "../sex";
import { ChartRootTitle } from "../ChartRootTitle";
import { useChartShortcuts } from "../../keyboard/useChartShortcuts";
import { chartSlug } from "../exportSvg";
import { ImageIcon } from "../icons/FormatIcons";
import { ChartIcon } from "../icons/ChartIcon";
import { exportMapPng, type ExportPane } from "./exportMapPng";
import {
  ARROW_MAX_TOTAL,
  ARROW_MIN_SEG_PX,
  ARROW_MIN_SEG_SELECTED_PX,
  clusterColorVar,
  markerSize,
  PATH_STYLE,
  pathArrows,
} from "./markerStyle";
import { YearRangeSlider } from "./YearRangeSlider";
import { bordersLayer, borderColors } from "./bordersLayer";
import { usePeriodTerritories } from "./usePeriodTerritories";
import { territoryName } from "../../geo/periodTerritory";
import { OHM_CREDIT } from "../../geo/ohmBorders";
import { createBaseLayer } from "./baseLayer";
import { basemapCredit } from "./basemapPresets";
import { arrowMarker, pathLegNumbers } from "./pathStops";
import { addFitControl, boundsOfCoords } from "./fitControl";
import { removeMap } from "./removeMap";
import { OVERLAY_DEFAULT_OPACITY } from "./overlayConfig";
import { identifyAt, identifyPopupHtml, queryableOverlays } from "./overlayIdentify";
import { syncOverlayLayers, type LiveOverlays } from "./overlayLayer";
import { useDocTheme } from "./useDocTheme";
import { ChartFindBox } from "../ChartFindBox";
import { useChartFind } from "../useChartFind";
import type { FindSource } from "../chartFind";

// Full-page places Map: the events of the root person's branch — the shared
// hub Ancestors/Descendants choice, like the pedigree charts — as clustered
// markers on a Leaflet map, with event-kind / year filters. (A whole-file
// places view belongs to the Tools tab, not a per-person chart.) Base tiles
// are opt-in (requests reveal the viewed region to the provider); until
// enabled the map draws on the bundled offline world outline. Marker colour =
// event kind (see the --map-* tokens); clicking a cluster zooms in, or opens
// the event list panel once it's small or the map is deep enough.

/** Cluster click: zoom in while it still holds this many points and the map
 *  isn't already deep; otherwise open the event-list panel. */
const PANEL_MAX_POINTS = 30;
const PANEL_MIN_ZOOM = 13;

/** The panel lists at most this many events (the rest summarized). */
const PANEL_MAX_ROWS = 150;

/** At most this many life paths drawn at once (a selected one always is). */
const PATHS_MAX = 300;

/** Zoom the find box pulls in to, when the map is further out than this — close
 *  enough to tell neighbouring places apart. */
const FIND_ZOOM = 12;

/** At most this many place lines in a marker's tooltip. */
const TOOLTIP_MAX_PLACES = 4;

/** A marker's hover tooltip: the place(s) it stands for, each with the house it
 *  names, and for a cluster the event count. Distinct place+house pairs, capped
 *  like any other tooltip line — a marker standing for nine events at one
 *  settlement is usually several houses that have not been placed themselves,
 *  and naming only the settlement left the tooltip repeating one line the
 *  cluster's own count already said. Built as DOM, not HTML: the labels are
 *  file data. */
function clusterTooltip(
  cluster: MapCluster,
  translate: (key: string, opts: { count: number }) => string,
): HTMLElement {
  // Dedupe through a Set, not a scan of the list: at a low zoom one cluster
  // can hold the whole file, and this runs per marker on every pan.
  const labels: { place: string; address?: string }[] = [];
  const seen = new Set<string>();
  for (const p of cluster.points) {
    if (!p.place) continue;
    const key = `${p.place}\0${p.address ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push({ place: p.place, address: p.address });
  }
  const el = document.createElement("div");
  for (const label of labels.slice(0, TOOLTIP_MAX_PLACES)) {
    const row = document.createElement("div");
    row.textContent = label.place;
    // Place then address, styled like the place picker's suggestions.
    if (label.address) {
      const addr = document.createElement("span");
      addr.className = "place-suggestion-addr";
      addr.textContent = ` · ${label.address}`;
      row.appendChild(addr);
    }
    el.appendChild(row);
  }
  if (labels.length > TOOLTIP_MAX_PLACES) {
    const more = document.createElement("div");
    more.textContent = `… +${labels.length - TOOLTIP_MAX_PLACES}`;
    el.appendChild(more);
  }
  if (cluster.points.length > 1) {
    const count = document.createElement("div");
    count.className = "map-cluster-tip-count";
    count.textContent = translate("map.clusterTooltip", { count: cluster.points.length });
    el.appendChild(count);
  }
  return el;
}

/** Stacked-layers glyph for the historical-overlays picker chip. */
function LayersIcon() {
  return (
    <svg className="map-layers-icon" viewBox="0 0 16 14" width="16" height="14" aria-hidden="true">
      <path d="M8 1 L15 4.5 L8 8 L1 4.5 Z" />
      <path d="M2.8 7.4 L1 8.3 L8 11.8 L15 8.3 L13.2 7.4 L8 10 Z" />
    </svg>
  );
}

/** A bordered territory, for the period-borders chip: an outline with the
 *  dashed run of a frontier through it. */
function BordersIcon() {
  return (
    <svg className="map-borders-icon" viewBox="0 0 16 14" width="16" height="14" aria-hidden="true">
      <path className="map-borders-icon-edge" d="M2 3.2 L7.2 1.4 L14 3.6 L12.6 11 L6.4 12.6 L1.6 9.8 Z" />
      <path className="map-borders-icon-split" d="M7.2 1.4 L6.2 6 L11 7.4 L12.6 11" />
    </svg>
  );
}

/** The life-path squiggle-with-arrow, used by the toggle chip and the panel. */
function PathIcon() {
  return (
    <svg className="map-paths-icon" viewBox="0 0 16 12" width="16" height="12" aria-hidden="true">
      <path className="map-paths-icon-line" d="M1.5 10 C5 3, 8 10.5, 12 5.5" />
      <path className="map-paths-icon-head" d="M10.6 3.4 L15.2 4.2 L11.9 7.5 Z" />
    </svg>
  );
}

interface Props {
  mainDs: Dataset;
  rootId: string;
  /** The app-wide start person, for kinship labels (header + event panel). */
  startId?: string;
  backLabel: string;
  onBack: () => void;
  /** Jump to a person in Edit mode (closes the hub). */
  onNavigate: (id: string) => void;
  /** Re-root the hub on another person (the panel's per-person button). */
  onRootChange: (id: string) => void;
  /** The Charts-hub kind switcher, rendered in the controls row. */
  kindSwitcher?: React.ReactNode;
  /** The hub-owned ancestors / descendants / both choice, shared with the
   *  pedigree charts so it survives kind switches. */
  mode: ChartDirection;
  onModeChange: (mode: ChartDirection) => void;
}

export default function MapChart({ mainDs, rootId, startId, backLabel, onBack, onNavigate, onRootChange, kindSwitcher, mode, onModeChange }: Props) {
  const { t, i18n } = useTranslation();
  const nameOf = useNameOf();
  const { settings } = useChartSettings();
  const { settings: appSettings, set: setAppSettings } = useSettings();
  const theme = useDocTheme();

  const [kinds, setKinds] = useState<ReadonlySet<MapEventKind>>(() => new Set(MAP_EVENT_KINDS));
  const [yearFrom, setYearFrom] = useState("");
  const [yearTo, setYearTo] = useState("");
  const [includeUndated, setIncludeUndated] = useState(true);
  const [showPaths, setShowPaths] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [panel, setPanel] = useState<MapCluster | null>(null);
  // Historical overlay layers (configured in Settings → Advanced): which are
  // shown and how opaque — session state; the layer definitions persist.
  // Preset-added overlays reflect the live preset definition; custom ones pass
  // through unchanged. Resolving here keeps the renderer/picker/click in sync.
  const overlays = useMemo(() => appSettings.mapOverlays.map(resolveOverlay), [appSettings.mapOverlays]);
  // Layers marked "show by default" in Settings start switched on; unticking
  // one here only affects this map's session.
  const [overlayOn, setOverlayOn] = useState<ReadonlySet<string>>(
    () => new Set(appSettings.mapOverlays.filter((o) => o.defaultOn).map((o) => o.id)),
  );
  const [overlayOpacity, setOverlayOpacity] = useState<ReadonlyMap<string, number>>(new Map());
  const [overlaysOpen, setOverlaysOpen] = useState(false);
  /** Period borders: OpenHistoricalMap's territories for the year the filter
   *  ends at — the crownland, county or banovina a place belonged to then.
   *  Off until asked for; the tiles are remote like every other layer's. */
  const [showBorders, setShowBorders] = useState(false);
  // Synchronized view: the map area splits into two panes sharing one
  // center/zoom, each drawing its own pick of the overlays — so a historical
  // layer can be read against today's map (or one survey against another)
  // side by side instead of through its transparency.
  const [splitView, setSplitView] = useState(false);
  /** The left pane's own overlay pick, used only while the view is split —
   *  starts empty, so the split opens as base map | overlays. */
  const [overlayOnLeft, setOverlayOnLeft] = useState<ReadonlySet<string>>(new Set());
  /** The right pane's Leaflet map — state, not a ref, so the base-layer,
   *  overlay, identify and marker effects re-run when it (dis)appears. */
  const [mapB, setMapB] = useState<L.Map | null>(null);
  // Bumped on every pan/zoom so the marker pass re-runs against the new view.
  const [viewGen, setViewGen] = useState(0);

  const allPoints = useMemo(() => projectPoints(mainDs), [mainDs]);
  const range = useMemo(() => yearRange(allPoints), [allPoints]);
  // Borders can only stand in one year, and the year window's far end is the
  // one the map is being read up to — narrow the window to 1918 and the
  // Monarchy is still there, to 1919 and its successors are.
  const borderYear = useMemo(() => {
    const year = yearTo ? Number(yearTo) : range?.max;
    return year !== undefined && Number.isFinite(year) ? Math.round(year) : undefined;
  }, [yearTo, range]);

  // Living-persons privacy: the shared chart toggle drops every point that
  // involves a presumed-living (or explicitly private) person.
  const excludeLiving = useMemo(() => {
    if (!settings.privacyLiving) return undefined;
    const ids = new Set<string>();
    for (const p of allPoints) {
      for (const id of p.personIds) {
        if (ids.has(id)) continue;
        const indi = mainDs.individuals.get(id);
        if (indi && (isPresumedLiving(indi, mainDs) || indi.private)) ids.add(id);
      }
    }
    return ids;
  }, [allPoints, mainDs, settings.privacyLiving]);

  // Both branch closures are computed so the A/D toggle can show its people
  // counts (the pedigree charts do the same); the active one scopes the map.
  // The shared generation limit cuts them the same way it cuts a chart.
  const limit = settings.maxGenerations ?? undefined;
  const ancestorIds = useMemo(() => branchIds(mainDs, rootId, "ancestors", limit), [mainDs, rootId, limit]);
  const descendantIds = useMemo(() => branchIds(mainDs, rootId, "descendants", limit), [mainDs, rootId, limit]);
  // "Both" plots the two branches together — the map's bowtie.
  const bothIds = useMemo(() => new Set([...ancestorIds, ...descendantIds]), [ancestorIds, descendantIds]);
  const scopeIds = mode === "ancestors" ? ancestorIds : mode === "descendants" ? descendantIds : bothIds;
  // The full reach of the current direction (the deeper one for both), for
  // the limit's "of N" readout.
  const availableGenerations = useMemo(
    () =>
      mode === "both"
        ? Math.max(branchDepth(mainDs, rootId, "ancestors"), branchDepth(mainDs, rootId, "descendants"))
        : branchDepth(mainDs, rootId, mode),
    [mainDs, rootId, mode],
  );

  const filtered = useMemo(
    () =>
      filterPoints(allPoints, {
        kinds,
        yearFrom: yearFrom ? Number(yearFrom) : undefined,
        yearTo: yearTo ? Number(yearTo) : undefined,
        includeUndated,
        personIds: scopeIds,
        excludePersonIds: excludeLiving,
      }),
    [allPoints, kinds, yearFrom, yearTo, includeUndated, scopeIds, excludeLiving],
  );

  // Life paths over the filtered points — always computed (the event panel's
  // per-person path buttons need to know who has one), only drawn when the
  // Paths toggle is on. Drawing is capped, but a selected path always shows.
  const allPaths = useMemo(() => buildPersonPaths(filtered), [filtered]);
  const shownPaths = useMemo(() => {
    if (allPaths.length <= PATHS_MAX) return allPaths;
    const head = allPaths.slice(0, PATHS_MAX);
    if (selectedPath && !head.some((p) => p.personId === selectedPath)) {
      const sel = allPaths.find((p) => p.personId === selectedPath);
      if (sel) head.push(sel);
    }
    return head;
  }, [allPaths, selectedPath]);
  const pathPersonIds = useMemo(() => new Set(allPaths.map((p) => p.personId)), [allPaths]);

  // Find-in-map: one position per drawn point, searchable by the people it
  // belongs to *and* by its place and address — on a map "where is Kranj" is as
  // natural a question as "where is Marija". Keys index `filtered`.
  const findSources = useMemo<FindSource[]>(
    () =>
      filtered.map((p, i) => ({
        key: String(i),
        people: p.personIds.map((id) => mainDs.individuals.get(id)),
        text: [p.place, p.address].filter(Boolean).join(" "),
      })),
    [filtered, mainDs],
  );
  // Fly to the point and open its event panel, so the hit names itself instead
  // of leaving the user to guess which marker moved under the cursor.
  const revealPoint = useCallback((key: string) => {
    const map = mapRef.current;
    const point = latestFiltered.current[Number(key)];
    if (!map || !point) return;
    map.flyTo([point.coord.lat, point.coord.lon], Math.max(map.getZoom(), FIND_ZOOM), { duration: 0.6 });
    setPanel({ lat: point.coord.lat, lon: point.coord.lon, points: [point] });
  }, []);
  // No re-root offer from the find box (the event panel has one): a person may be
  // missing here simply because none of their events carry coordinates.
  const find = useChartFind(findSources, mainDs.individuals, revealPoint);
  useEffect(() => {
    if (selectedPath && !pathPersonIds.has(selectedPath)) setSelectedPath(null);
  }, [pathPersonIds, selectedPath]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.Layer | null>(null);
  /** Live overlay tile layers with the definition they were built from —
   *  a changed URL/zoom/attribution recreates, an opacity change adjusts.
   *  One per pane: a Leaflet layer can't sit on two maps. */
  const overlayLayersRef = useRef<LiveOverlays>(new Map());
  const overlayLayersBRef = useRef<LiveOverlays>(new Map());
  /** The period-borders layer of each pane, kept so the year can be moved on
   *  the live layer instead of rebuilding (and refetching) it. */
  const bordersRef = useRef<ReturnType<typeof bordersLayer> | null>(null);
  const bordersBRef = useRef<ReturnType<typeof bordersLayer> | null>(null);
  const containerBRef = useRef<HTMLDivElement | null>(null);
  const baseLayerBRef = useRef<L.Layer | null>(null);
  const markersBRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<L.LayerGroup | null>(null);
  const pathsRef = useRef<L.LayerGroup | null>(null);
  /** Bumped on each identify click so a slow GetFeatureInfo response that
   *  resolves after a newer click is ignored instead of clobbering the popup. */
  const infoSeqRef = useRef(0);
  const pathRendererRef = useRef<L.Renderer | null>(null);
  const clustersRef = useRef<MapCluster[]>([]);
  const didFitRef = useRef(false);
  /** Latest filtered points / translator for the map-lifecycle effect, which
   *  runs once and must not be re-created when either changes. */
  const latestFiltered = useRef(filtered);
  latestFiltered.current = filtered;
  const tRef = useRef(t);
  tRef.current = t;

  // ── Map lifecycle ──────────────────────────────────────────────────────────
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;
    const map = L.map(el, {
      minZoom: 2,
      maxZoom: 18,
      worldCopyJump: true,
      attributionControl: false,
    });
    L.control.attribution({ position: "bottomright", prefix: false }).addTo(map);
    // A cadastral overlay is read at a scale — "is this parcel 40 m or 400 m
    // across" — which zoom level alone does not answer, so the bar says what a
    // length on screen is on the ground. Metric only: every source here is.
    L.control.scale({ position: "bottomleft", metric: true, imperial: false, maxWidth: 130 }).addTo(map);
    // Automation hook: lets capture/e2e scripts set a precise view (the UI
    // offers no way to type a center/zoom).
    (el as HTMLDivElement & { _leafletMap?: L.Map })._leafletMap = map;
    map.setView([46.1, 14.5], 5);
    // Paths render below the cluster markers as SVG — vector strokes stay
    // crisp at any page zoom / pixel ratio, where a canvas bitmap goes jagged
    // in Safari (its devicePixelRatio ignores page zoom). Thin lines stay
    // selectable via a wide transparent hit line per path (see below).
    pathRendererRef.current = L.svg();
    pathsRef.current = L.layerGroup().addTo(map);
    markersRef.current = L.layerGroup().addTo(map);
    // Reads the filtered points at click time (see latestFiltered), so the
    // button always frames what the current filters draw.
    addFitControl(map, tRef.current("map.fit"), () => boundsOfCoords(latestFiltered.current.map((p) => p.coord)));
    const bump = () => setViewGen((g) => g + 1);
    map.on("moveend zoomend", bump);
    mapRef.current = map;
    const overlayLayers = overlayLayersRef.current;
    return () => {
      map.off("moveend zoomend", bump);
      removeMap(map);
      mapRef.current = null;
      baseLayerRef.current = null;
      overlayLayers.clear();
      markersRef.current = null;
      pathsRef.current = null;
      pathRendererRef.current = null;
    };
  }, []);

  // ── Synchronized-view right pane: a second map locked to the first ────────
  useEffect(() => {
    const el = containerBRef.current;
    const mapA = mapRef.current;
    if (!splitView || !el || !mapA) return;
    const map = L.map(el, {
      minZoom: 2,
      maxZoom: 18,
      worldCopyJump: true,
      attributionControl: false,
      // The panes share one zoom; wheel/pinch still work here and sync back.
      zoomControl: false,
    });
    L.control.attribution({ position: "bottomright", prefix: false }).addTo(map);
    L.control.scale({ position: "bottomleft", metric: true, imperial: false, maxWidth: 130 }).addTo(map);
    // The same automation hook the left pane carries.
    (el as HTMLDivElement & { _leafletMap?: L.Map })._leafletMap = map;
    map.setView(mapA.getCenter(), mapA.getZoom());
    markersBRef.current = L.layerGroup().addTo(map);
    // Lock the views together. The guard stops the echo (each setView fires
    // the other pane's handler). The left pane leads live ("move" fires per
    // drag frame); the right pane syncs back only when its gesture ends —
    // its live setView echo would fire moveend on the left per frame and put
    // the marker pass in a rebuild loop.
    let syncing = false;
    const follow = (src: L.Map, dst: L.Map) => () => {
      if (syncing) return;
      syncing = true;
      dst.setView(src.getCenter(), src.getZoom(), { animate: false });
      syncing = false;
    };
    const aToB = follow(mapA, map);
    const bToA = follow(map, mapA);
    mapA.on("move zoomend", aToB);
    map.on("moveend zoomend", bToA);
    // The left pane just halved; Leaflet only watches window resizes itself.
    mapA.invalidateSize();
    setMapB(map);
    const overlayLayersB = overlayLayersBRef.current;
    return () => {
      mapA.off("move zoomend", aToB);
      map.off("moveend zoomend", bToA);
      removeMap(map);
      overlayLayersB.clear();
      markersBRef.current = null;
      baseLayerBRef.current = null;
      setMapB(null);
      // On unmount the left map is already gone — cleanups run in definition
      // order and its (earlier) lifecycle effect removed it — and resizing a
      // removed map walks its destroyed panes ("_leaflet_pos" crash). Only a
      // live left pane needs the un-halve resize.
      if (mapRef.current === mapA) mapA.invalidateSize();
    };
  }, [splitView]);

  // Base layer: opt-in provider tiles, else the bundled offline outline.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    baseLayerRef.current?.remove();
    baseLayerRef.current = createBaseLayer(
      appSettings.allowMapTiles,
      appSettings.mapBasemap,
      appSettings.mapTileUrl,
      theme,
    ).addTo(map);
  }, [appSettings.allowMapTiles, appSettings.mapBasemap, appSettings.mapTileUrl, theme]);

  // The right pane draws the same base under its overlays — a historical
  // sheet rarely covers the whole viewport, and the base gives it bearings.
  useEffect(() => {
    if (!mapB) return;
    baseLayerBRef.current?.remove();
    baseLayerBRef.current = createBaseLayer(
      appSettings.allowMapTiles,
      appSettings.mapBasemap,
      appSettings.mapTileUrl,
      theme,
    ).addTo(mapB);
  }, [mapB, appSettings.allowMapTiles, appSettings.mapBasemap, appSettings.mapTileUrl, theme]);

  // Historical overlays: keep the live tile layers in sync with the picker.
  // Overlay tiles are remote fetches like the base — the same opt-in gates
  // them (until then the picker isn't rendered either). Single view: the one
  // map draws the picked set. Synchronized view: each pane draws its own
  // column of the picker — the right keeps the ordinary pick, the left its
  // own (initially empty, so the split opens against the plain base).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    syncOverlayLayers(map, overlayLayersRef.current, overlays, {
      enabled: appSettings.allowMapTiles,
      isOn: (o) => (splitView ? overlayOnLeft.has(o.id) : overlayOn.has(o.id)),
      opacityOf: (o) => overlayOpacity.get(o.id) ?? OVERLAY_DEFAULT_OPACITY,
    });
  }, [overlays, overlayOn, overlayOnLeft, overlayOpacity, appSettings.allowMapTiles, splitView]);
  useEffect(() => {
    if (!mapB) return;
    syncOverlayLayers(mapB, overlayLayersBRef.current, overlays, {
      enabled: appSettings.allowMapTiles,
      isOn: (o) => overlayOn.has(o.id),
      opacityOf: (o) => overlayOpacity.get(o.id) ?? OVERLAY_DEFAULT_OPACITY,
    });
  }, [mapB, overlays, overlayOn, overlayOpacity, appSettings.allowMapTiles]);

  // Period borders: one layer per pane — like the base map, and unlike the
  // overlay picks, both halves of a split view show the same year's borders,
  // because what the split compares is the maps under them. The year isn't a
  // dependency: moving it is a repaint of tiles already fetched (setYear
  // below), where a rebuild would throw them away and ask for them again.
  const borderYearRef = useRef(borderYear);
  borderYearRef.current = borderYear;
  useEffect(() => {
    const map = mapRef.current;
    const year = borderYearRef.current;
    if (!map || !showBorders || !appSettings.allowMapTiles || year === undefined) return;
    const layer = bordersLayer({ year, lang: i18n.language, colors: borderColors() });
    layer.addTo(map);
    bordersRef.current = layer;
    return () => {
      layer.remove();
      bordersRef.current = null;
    };
    // The colours are read at build time (canvas takes no var()), and OHM's
    // names come per language, so a theme or language change rebuilds.
  }, [showBorders, appSettings.allowMapTiles, theme, i18n.language]);
  useEffect(() => {
    if (!mapB || !showBorders || !appSettings.allowMapTiles || borderYearRef.current === undefined) return;
    const layer = bordersLayer({ year: borderYearRef.current, lang: i18n.language, colors: borderColors() });
    layer.addTo(mapB);
    bordersBRef.current = layer;
    return () => {
      layer.remove();
      bordersBRef.current = null;
    };
  }, [mapB, showBorders, appSettings.allowMapTiles, theme, i18n.language]);
  useEffect(() => {
    if (borderYear === undefined) return;
    bordersRef.current?.setYear(borderYear);
    bordersBRef.current?.setYear(borderYear);
  }, [borderYear]);

  // A layer newly marked "show by default" in Settings (reachable from the
  // chart) switches itself on here; one the user unticked in the picker stays
  // off — only the transition to default counts.
  const seenDefaultsRef = useRef<ReadonlySet<string>>(
    new Set(appSettings.mapOverlays.filter((o) => o.defaultOn).map((o) => o.id)),
  );
  useEffect(() => {
    const now = new Set(appSettings.mapOverlays.filter((o) => o.defaultOn).map((o) => o.id));
    const fresh = [...now].filter((id) => !seenDefaultsRef.current.has(id));
    seenDefaultsRef.current = now;
    if (fresh.length) setOverlayOn((prev) => new Set([...prev, ...fresh]));
  }, [appSettings.mapOverlays]);

  // The synchronized view is only reachable from the overlays picker — if
  // that goes away (tiles opted out, layers removed in Settings), fold the
  // split back rather than stranding it with no control to close it.
  useEffect(() => {
    if (splitView && (!appSettings.allowMapTiles || !overlays.length)) setSplitView(false);
  }, [splitView, appSettings.allowMapTiles, overlays.length]);

  // Click-to-identify: with a queryable WMS overlay on, a map click fires a
  // WMS GetFeatureInfo for the clicked pixel and shows the attributes (for the
  // GURS address layer, a formatted street/number) in a popup. Each pane
  // answers for the layers it draws.
  useEffect(() => {
    const queryable = appSettings.allowMapTiles ? queryableOverlays(overlays) : [];
    const panes: { map: L.Map | null; active: ReadonlySet<string> }[] = [
      { map: mapRef.current, active: splitView ? overlayOnLeft : overlayOn },
      ...(splitView ? [{ map: mapB, active: overlayOn }] : []),
    ];
    // The GetFeatureInfo round trip can outlive this effect — opening the
    // popup on a map that was torn down meanwhile (split toggled, chart
    // left) would walk destroyed panes.
    let alive = true;
    const offs: (() => void)[] = [];
    for (const { map, active } of panes) {
      const targets = queryable.filter((o) => active.has(o.id));
      if (!map || !targets.length) continue;
      const onClick = async (e: L.LeafletMouseEvent) => {
        const seq = ++infoSeqRef.current;
        const blocks = await identifyAt(map, targets, e.latlng, (o) => overlayDisplayName(o, t), t);
        // A newer click superseded this one. Only pop up on an actual hit — a
        // click on empty ground (no house point under the cursor) stays silent.
        if (!alive || seq !== infoSeqRef.current || !blocks.length) return;
        L.popup({ className: "map-info-popup" }).setLatLng(e.latlng).setContent(identifyPopupHtml(blocks)).openOn(map);
      };
      map.on("click", onClick);
      offs.push(() => map.off("click", onClick));
    }
    return () => {
      alive = false;
      for (const off of offs) off();
    };
  }, [overlays, overlayOn, overlayOnLeft, appSettings.allowMapTiles, splitView, mapB, t]);

  // Era suggestion: overlays whose validity period intersects the selected
  // year window (layers with no period at all are never highlighted).
  const suggestedOverlays = useMemo(() => {
    const ids = new Set<string>();
    const winFrom = yearFrom ? Number(yearFrom) : range?.min;
    const winTo = yearTo ? Number(yearTo) : range?.max;
    if (winFrom === undefined || winTo === undefined) return ids;
    for (const o of overlays) {
      if (o.yearFrom === undefined && o.yearTo === undefined) continue;
      if ((o.yearFrom ?? -Infinity) <= winTo && (o.yearTo ?? Infinity) >= winFrom) ids.add(o.id);
    }
    return ids;
  }, [overlays, yearFrom, yearTo, range]);

  const toggled = (prev: ReadonlySet<string>, id: string) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };
  const toggleOverlay = (id: string) => setOverlayOn((prev) => toggled(prev, id));
  const toggleOverlayLeft = (id: string) => setOverlayOnLeft((prev) => toggled(prev, id));
  // Swap sides: the two panes exchange their layer picks (the left pane keeps
  // its zoom controls and life paths — it stays the "primary" half).
  const swapPanes = () => {
    const left = overlayOnLeft;
    setOverlayOnLeft(overlayOn);
    setOverlayOn(left);
  };
  // The chip badge counts every drawn layer, whichever pane holds it.
  const activeOverlayCount = splitView ? new Set([...overlayOn, ...overlayOnLeft]).size : overlayOn.size;

  // Zoom to the data when it first shows up — and again after a new root,
  // which can move the whole point cloud. A direction switch keeps the view:
  // the reader is comparing the branches on the ground they are looking at.
  useEffect(() => {
    didFitRef.current = false;
  }, [rootId]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || didFitRef.current || !filtered.length) return;
    didFitRef.current = true;
    const bounds = L.latLngBounds(filtered.map((p) => [p.coord.lat, p.coord.lon] as [number, number]));
    map.fitBounds(bounds.pad(0.1), { maxZoom: 10 });
  }, [filtered]);

  const openCluster = useCallback((cluster: MapCluster) => {
    const map = mapRef.current;
    if (!map) return;
    if (cluster.points.length > PANEL_MAX_POINTS && map.getZoom() < PANEL_MIN_ZOOM) {
      map.setView([cluster.lat, cluster.lon], map.getZoom() + 2);
    } else {
      setPanel(cluster);
    }
  }, []);

  // ── Markers: cluster the filtered points for the current view ─────────────
  useEffect(() => {
    const map = mapRef.current;
    const layer = markersRef.current;
    if (!map || !layer) return;
    const zoom = map.getZoom();
    const view = map.getBounds().pad(0.3);
    const clusters = clusterPoints(filtered, zoom).filter((c) => view.contains([c.lat, c.lon]));
    clustersRef.current = clusters;
    layer.clearLayers();
    // The synchronized right pane shows the same markers — the events are what
    // the historical layer is being read for. Same view/zoom, so the left
    // pane's clustering holds there too; a marker can't sit on two maps, so
    // each cluster gets one per pane.
    const layerB = splitView ? markersBRef.current : null;
    layerB?.clearLayers();
    for (const cluster of clusters) {
      const count = cluster.points.length;
      const size = markerSize(count);
      for (const target of layerB ? [layer, layerB] : [layer]) {
        const marker = L.marker([cluster.lat, cluster.lon], {
          icon: L.divIcon({
            className: "map-cluster",
            html: `<div class="map-cluster-dot" style="background:var(${clusterColorVar(cluster)});width:${size}px;height:${size}px">${count > 1 ? count : ""}</div>`,
            iconSize: [size, size],
          }),
          keyboard: false,
        });
        marker.on("click", () => openCluster(cluster));
        marker.bindTooltip(clusterTooltip(cluster, t), { direction: "top", opacity: 0.9 });
        target.addLayer(marker);
      }
    }
    // viewGen re-runs this pass after every pan/zoom.
  }, [filtered, viewGen, openCluster, splitView, mapB, t]);

  // ── Life paths: one direction-marked polyline per shown person ────────────
  useEffect(() => {
    const map = mapRef.current;
    const layer = pathsRef.current;
    const renderer = pathRendererRef.current;
    if (!map || !layer || !renderer) return;
    layer.clearLayers();
    if (!showPaths) return;
    // Stroke colours are set as literal SVG attributes (no var()) — resolve
    // the token per theme, like the offline outline does.
    const color = getComputedStyle(document.documentElement).getPropertyValue("--map-path").trim();
    const anySelected = selectedPath !== null;
    const view = map.getBounds().pad(0.5);
    let arrowBudget = ARROW_MAX_TOTAL;
    for (const path of shownPaths) {
      const isSel = path.personId === selectedPath;
      const latlngs = path.stops.map((s) => [s.coord.lat, s.coord.lon] as [number, number]);
      if (!isSel && !view.intersects(L.latLngBounds(latlngs))) continue;
      const weight = isSel ? PATH_STYLE.weightSelected : PATH_STYLE.weight;
      const opacity = anySelected
        ? isSel
          ? PATH_STYLE.opacitySelected
          : PATH_STYLE.opacityDimmed
        : PATH_STYLE.opacity;
      const line = L.polyline(latlngs, {
        renderer,
        color,
        weight,
        opacity,
        lineCap: "round",
        lineJoin: "round",
        interactive: false,
      });
      // An invisible wide twin carries the pointer events: SVG has no click
      // tolerance, so this replaces the old canvas tolerance (8px per side).
      const hit = L.polyline(latlngs, { renderer, color, weight: weight + 16, opacity: 0 });
      const indi = mainDs.individuals.get(path.personId);
      // Element content, not string: names must not be interpreted as HTML.
      const tip = document.createElement("span");
      tip.textContent = indi ? `${nameOf(indi)} · ${lifespanOf(indi)}` : path.personId;
      hit.bindTooltip(tip, { sticky: true, direction: "top", opacity: 0.9 });
      hit.on("click", () => setSelectedPath((prev) => (prev === path.personId ? null : path.personId)));
      hit.on("mouseover", () => line.setStyle({ weight: weight + 1.5, opacity: 1 }));
      hit.on("mouseout", () => line.setStyle({ weight, opacity }));
      layer.addLayer(line);
      layer.addLayer(hit);
      // The singled-out path numbers its legs along the line.
      if (isSel) for (const m of pathLegNumbers(map, path.stops.map((s) => s.coord))) layer.addLayer(m);
      // Direction chevrons — on everything while nothing is selected, and on
      // the selected path alone once there is one (the rest are dimmed).
      if ((isSel || !anySelected) && arrowBudget > 0) {
        const pts = latlngs.map((ll) => map.latLngToContainerPoint(ll));
        for (const a of pathArrows(pts, isSel ? ARROW_MIN_SEG_SELECTED_PX : ARROW_MIN_SEG_PX)) {
          if (arrowBudget-- <= 0) break;
          layer.addLayer(arrowMarker(map, a));
        }
      }
    }
    // viewGen: arrows depend on screen-space segment lengths; theme: the
    // resolved stroke colour.
  }, [shownPaths, showPaths, selectedPath, viewGen, theme, mainDs, nameOf]);

  // Keep the panel in sync: filters changing under it would show stale rows.
  useEffect(() => setPanel(null), [filtered]);

  // Panel path button: turn paths on, single out this person, frame the path.
  const showPathFor = useCallback(
    (personId: string) => {
      setShowPaths(true);
      setSelectedPath(personId);
      setPanel(null);
      const path = allPaths.find((p) => p.personId === personId);
      const map = mapRef.current;
      if (path && map) {
        const bounds = L.latLngBounds(path.stops.map((s) => [s.coord.lat, s.coord.lon] as [number, number]));
        map.fitBounds(bounds.pad(0.25), { maxZoom: 11 });
      }
    },
    [allPaths],
  );

  // A / D switch the branch direction; Esc leaves (Leaflet owns +/− itself).
  useChartShortcuts({ onMode: onModeChange, onLeave: onBack });

  const toggleKind = (kind: MapEventKind) =>
    setKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });

  const shownPersonIds = useMemo(() => {
    const ids = new Set<string>();
    for (const p of filtered) for (const id of p.personIds) ids.add(id);
    return [...ids];
  }, [filtered]);

  // Page kind with the branch direction spelled out, like the tree charts
  // ("Ancestors — Places Map"); drives the header, export title and file names.
  const pageKind =
    `${t(mode === "both" ? "tree.bothTitle" : `tree.${mode}`)} — ${t("map.pageTitle")}` +
    (limit !== undefined && limit < availableGenerations
      ? ` · ${t("tree.gen.shown", { n: limit, of: availableGenerations })}`
      : "");
  const eventLabel = (p: MapPoint) => t(`event.${p.tag}`, { defaultValue: p.tag });
  // The direction row, with each choice's head-count.
  const directions: SegmentedItem<ChartDirection>[] = [
    { key: "ancestors", label: <>{t("tree.ancestors")}<span className="tree-mode-count">{ancestorIds.size}</span></> },
    { key: "descendants", label: <>{t("tree.descendants")}<span className="tree-mode-count">{descendantIds.size}</span></> },
    { key: "both", label: <>{t("tree.both")}<span className="tree-mode-count">{bothIds.size}</span></>, title: t("tree.both.tooltip") },
  ];

  // Slider positions for the year window: unset bounds sit at the data range.
  const clampYear = (v: number) =>
    range ? Math.min(range.max, Math.max(range.min, Number.isFinite(v) ? v : range.min)) : v;

  const panelRows = useMemo(() => {
    if (!panel) return [];
    return [...panel.points].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999)).slice(0, PANEL_MAX_ROWS);
  }, [panel]);
  const periodOf = usePeriodTerritories(panelRows, appSettings.allowMapTiles);
  /** "Duchy of Carniola, Austria-Hungary" for one row, or "" when unknown —
   *  smallest first and comma-separated, the way a place value is written, so
   *  it reads as the ending the place would have had at the time. */
  const periodLabel = (p: MapPoint): string => {
    const period = periodOf(p);
    if (!period) return "";
    return [period.region, period.country]
      .map((territory) => (territory ? territoryName(territory, i18n.language) : ""))
      .filter(Boolean)
      .join(", ");
  };

  const root = mainDs.individuals.get(rootId);
  const selectedIndi = selectedPath ? mainDs.individuals.get(selectedPath) : undefined;
  // Header lifespan (+ age when the Age display toggle is on) and kinship
  // chip — the same conventions as every other chart header.
  const rootYears = root
    ? lifespanLine({ showLifespan: true, showAge: settings.showAge }, { years: lifespanOf(root), age: lifespanAge(root) })
    : undefined;
  // Export file base and PNG header line, matching the other charts.
  const slug = chartSlug(root ? nameOf(root) : undefined, pageKind);
  const exportTitle = [root && nameOf(root), rootYears, "—", pageKind].filter(Boolean).join(" ");
  const showKin = settings.showKinship && appSettings.showKinship && !!startId;
  const kinship = useMemo(
    () => (startId ? createKinshipResolver(mainDs, startId, t) : undefined),
    [mainDs, startId, t],
  );

  // PNG snapshots of the current view, named for what they hold (….overlays /
  // ….base / ….synchronized / ….left / ….right, in the interface language) so
  // the images of one view sort together and none can be mistaken for another.
  const shownOverlays = overlays.filter((o) => overlayOn.has(o.id));
  const shownOverlaysLeft = overlays.filter((o) => overlayOnLeft.has(o.id));
  /** What a PNG snapshots: the single map as drawn, or — in the synchronized
   *  view — the left half, the right half, or both side by side as one image. */
  const savePng = (target: "single" | "left" | "right" | "both") => {
    const baseAttribution = appSettings.allowMapTiles
      ? basemapCredit(appSettings.mapBasemap, appSettings.mapTileUrl)
      : "Natural Earth";
    // One spec per pane, composed from that pane's own container, base and
    // live overlay layers — tile positions are only meaningful relative to
    // the pane that drew them. Each carries its own credit line.
    const mkPane = (
      map: L.Map | null,
      el: HTMLElement | null,
      base: L.Layer | null,
      live: LiveOverlays,
      picked: typeof overlays,
      borders: L.GridLayer | null,
      withPaths: boolean,
    ): ExportPane | null => {
      if (!map || !el) return null;
      // The borders sit on top of every overlay on screen (BORDERS_Z), so they
      // are composed last — and their canvas tiles draw like any other tile.
      const bordersEl = borders?.getContainer() ?? null;
      return {
        map,
        container: el,
        tiles: {
          // Compose per layer (base, then overlays) so stacking and opacity
          // match the screen even after a base-layer rebuild. Painted
          // bottom-up, so the pick is walked in reverse: first listed is
          // topmost on screen (see overlayZIndex).
          base: base instanceof L.TileLayer ? (base.getContainer() ?? null) : null,
          overlays: [
            ...[...picked].reverse().flatMap((o) => {
              const layerEl = live.get(o.id)?.layer.getContainer();
              return layerEl ? [{ el: layerEl, opacity: overlayOpacity.get(o.id) ?? OVERLAY_DEFAULT_OPACITY }] : [];
            }),
            ...(bordersEl ? [{ el: bordersEl, opacity: 1 }] : []),
          ],
        },
        attribution: [
          baseAttribution,
          ...picked.filter((o) => o.attribution).map((o) => o.attribution!),
          ...(bordersEl ? [OHM_CREDIT] : []),
        ]
          .filter(Boolean)
          .join(" · "),
        withPaths,
      };
    };
    const left = mkPane(
      mapRef.current,
      containerRef.current,
      baseLayerRef.current,
      overlayLayersRef.current,
      splitView ? shownOverlaysLeft : shownOverlays,
      bordersRef.current,
      true,
    );
    const right =
      splitView && target !== "left"
        ? mkPane(
            mapB,
            containerBRef.current,
            baseLayerBRef.current,
            overlayLayersBRef.current,
            shownOverlays,
            bordersBRef.current,
            false,
          )
        : null;
    const panes = (target === "right" ? [right] : target === "both" ? [left, right] : [left]).filter(
      (p): p is ExportPane => p !== null,
    );
    if (!panes.length) return;
    // Named for what the image actually holds: with no layer switched on the
    // ordinary PNG *is* the base map, and says so. Split snapshots are named
    // by their side — layers can sit on either, so content can't tell the
    // sides apart — and the two-pane image for the view itself.
    const suffix = splitView
      ? target === "both"
        ? "map.export.png.suffix.split"
        : target === "right"
          ? "map.export.png.suffix.right"
          : "map.export.png.suffix.left"
      : panes[0].tiles.overlays.length
        ? "map.export.png.suffix.overlays"
        : "map.export.png.suffix.base";
    exportMapPng(
      panes,
      clustersRef.current,
      showPaths ? shownPaths : [],
      selectedPath,
      exportTitle,
      `${slug}.${t(suffix)}`,
    );
  };

  return (
    <ChartPage
      backLabel={backLabel}
      onBack={onBack}
      title={
        root ? (
          <ChartRootTitle
            name={nameOf(root)}
            sexCls={sexClass(root.sex)}
            years={rootYears}
            kinship={showKin ? kinship?.label(rootId) : undefined}
            lineage={kinship?.lineage(rootId)}
            kind={pageKind}
          />
        ) : (
          <span className="tree-title-kind">{pageKind}</span>
        )
      }
      actions={
        <>
        <ChartSettings lockedType="map" availableGenerations={availableGenerations} />
        <ChartExportMenu
          disabled={!filtered.length}
          slug={slug}
          gedcom={{ ds: mainDs, personIds: shownPersonIds }}
          extraItems={
            splitView
              ? // The synchronized view exports as it reads: both halves side
                // by side in one image, or either half alone.
                [
                  {
                    key: "png-split",
                    icon: <ImageIcon />,
                    label: t("map.export.pngSplit"),
                    title: t("map.export.pngSplit.tooltip"),
                    onSelect: () => savePng("both"),
                  },
                  {
                    key: "png-left",
                    icon: <ImageIcon />,
                    label: t("map.export.pngLeft"),
                    title: t("map.export.pngLeft.tooltip"),
                    onSelect: () => savePng("left"),
                  },
                  {
                    key: "png-right",
                    icon: <ImageIcon />,
                    label: t("map.export.pngRight"),
                    title: t("map.export.pngRight.tooltip"),
                    onSelect: () => savePng("right"),
                  },
                ]
              : // A base-only companion image needs no item of its own: the
                // synchronized view's left/right exports cover comparing a
                // layered and a bare view of the same ground.
                [
                  {
                    key: "png",
                    icon: <ImageIcon />,
                    label: t("map.export.png"),
                    title: t("map.export.png.tooltip"),
                    onSelect: () => savePng("single"),
                  },
                ]
          }
        />
        </>
      }
      controlsLeft={
        <>
          {kindSwitcher}
          <Segmented label={t("tree.direction")} value={mode} onChange={onModeChange} items={directions} />
          {/* Reads with the controls it counts for, rather than pinned to the
              far right edge opposite them. */}
          <span className="map-count gm-data">
            {t("map.count", { shown: filtered.length, total: allPoints.length })}
            {showPaths &&
              ` · ${
                allPaths.length > PATHS_MAX
                  ? t("map.pathCountOf", { shown: PATHS_MAX, total: allPaths.length })
                  : t("map.pathCount", { count: allPaths.length })
              }`}
          </span>
        </>
      }
      controlsRight={<ChartFindBox find={find} scope="map" />}
    >
      <div className="map-filters">
        <div className="map-kinds" role="group" aria-label={t("map.kinds.label")}>
          {MAP_EVENT_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`map-kind-chip${kinds.has(kind) ? " active" : ""}`}
              aria-pressed={kinds.has(kind)}
              onClick={() => toggleKind(kind)}
            >
              <span className="map-kind-dot" style={{ background: `var(--map-${kind})` }} />
              {t(`map.kind.${kind}`)}
            </button>
          ))}
          {/* Inside the group, not beside it: like the kind chips it picks what
              is drawn, and as a sibling of the whole box it was pushed onto a
              line of its own however much room the chips had left. */}
          <button
            type="button"
            className={`map-kind-chip map-paths-chip${showPaths ? " active" : ""}`}
            aria-pressed={showPaths}
            title={t("map.paths.tooltip")}
            onClick={() => setShowPaths((v) => !v)}
          >
            <PathIcon />
            {t("map.paths")}
          </button>
        </div>
        <div className="map-filters-right">
          <span className="map-years">
            <input
              type="number"
              className="map-year-input"
              value={yearFrom}
              placeholder={range ? String(range.min) : ""}
              onChange={(e) => setYearFrom(e.target.value)}
              aria-label={t("map.yearFrom")}
            />
            {range && range.min < range.max ? (
              <YearRangeSlider
                min={range.min}
                max={range.max}
                from={clampYear(yearFrom ? Number(yearFrom) : range.min)}
                to={clampYear(yearTo ? Number(yearTo) : range.max)}
                fromLabel={t("map.yearFrom")}
                toLabel={t("map.yearTo")}
                onChange={(from, to) => {
                  // A thumb parked at the data edge means "unbounded" — the
                  // inputs go back to showing the placeholder bound.
                  setYearFrom(from <= range.min ? "" : String(from));
                  setYearTo(to >= range.max ? "" : String(to));
                }}
              />
            ) : (
              "–"
            )}
            <input
              type="number"
              className="map-year-input"
              value={yearTo}
              placeholder={range ? String(range.max) : ""}
              onChange={(e) => setYearTo(e.target.value)}
              aria-label={t("map.yearTo")}
            />
          </span>
          <label className="map-undated">
            <input type="checkbox" checked={includeUndated} onChange={(e) => setIncludeUndated(e.target.checked)} />
            {t("map.undated")}
          </label>
          {appSettings.allowMapTiles && borderYear !== undefined && (
            <button
              type="button"
              className={`map-kind-chip map-borders-chip${showBorders ? " active" : ""}`}
              aria-pressed={showBorders}
              title={t("map.borders.tooltip")}
              onClick={() => setShowBorders((v) => !v)}
            >
              <BordersIcon />
              {t("map.borders")}
              {/* The year only while it is being drawn — as the overlays chip
                  counts only the layers it has switched on. */}
              {showBorders && <span className="tree-mode-count gm-data">{borderYear}</span>}
            </button>
          )}
          {appSettings.allowMapTiles && overlays.length > 0 && (
            <span className="map-overlays-wrap">
              <button
                type="button"
                className={`map-kind-chip map-overlays-chip${activeOverlayCount ? " active" : ""}`}
                aria-pressed={overlaysOpen}
                aria-expanded={overlaysOpen}
                title={t("map.overlays.tooltip")}
                onClick={() => setOverlaysOpen((v) => !v)}
              >
                <LayersIcon />
                {t("map.overlays")}
                {activeOverlayCount > 0 && <span className="tree-mode-count">{activeOverlayCount}</span>}
              </button>
              {overlaysOpen && (
                <div className="map-overlays-panel">
                  <div className="map-split-row">
                    <label className="map-overlay-pick map-split-toggle" title={t("map.overlays.split.tooltip")}>
                      <input type="checkbox" checked={splitView} onChange={(e) => setSplitView(e.target.checked)} />
                      <span className="map-overlay-name">{t("map.overlays.split")}</span>
                    </label>
                    {splitView && (
                      <button
                        type="button"
                        className="map-swap-btn"
                        title={t("map.overlays.swap.tooltip")}
                        onClick={swapPanes}
                      >
                        ⇄ {t("map.overlays.swap")}
                      </button>
                    )}
                  </div>
                  {overlays.map((o) => {
                    const on = overlayOn.has(o.id);
                    const onLeft = overlayOnLeft.has(o.id);
                    const suggested = suggestedOverlays.has(o.id);
                    const opacity = overlayOpacity.get(o.id) ?? OVERLAY_DEFAULT_OPACITY;
                    // Split: a tick box per pane, so either half can carry the
                    // layer (a div then — nested labels are invalid, and one
                    // label can't serve two inputs).
                    const PickTag = splitView ? "div" : "label";
                    return (
                      <div
                        key={o.id}
                        className={`map-overlay-row${suggested ? " suggested" : ""}`}
                        title={suggested ? t("map.overlays.suggested") : undefined}
                      >
                        <PickTag className="map-overlay-pick">
                          {splitView ? (
                            <span className="map-pane-pair">
                              <label className="map-pane-box" title={t("map.overlays.pane.left")}>
                                <input type="checkbox" checked={onLeft} onChange={() => toggleOverlayLeft(o.id)} />
                                <span className="map-pane-letter">{t("map.overlays.pane.leftLetter")}</span>
                              </label>
                              <label className="map-pane-box" title={t("map.overlays.pane.right")}>
                                <input type="checkbox" checked={on} onChange={() => toggleOverlay(o.id)} />
                                <span className="map-pane-letter">{t("map.overlays.pane.rightLetter")}</span>
                              </label>
                            </span>
                          ) : (
                            <input type="checkbox" checked={on} onChange={() => toggleOverlay(o.id)} />
                          )}
                          <span className="map-overlay-name">{overlayDisplayName(o, t)}</span>
                          {(o.yearFrom !== undefined || o.yearTo !== undefined) && (
                            <span className="gm-data map-overlay-years">
                              {o.yearFrom ?? "…"}–{o.yearTo ?? "…"}
                            </span>
                          )}
                        </PickTag>
                        {(splitView ? on || onLeft : on) && (
                          <input
                            type="range"
                            className="map-overlay-opacity"
                            min={10}
                            max={100}
                            value={Math.round(opacity * 100)}
                            aria-label={t("map.overlays.opacity")}
                            title={t("map.overlays.opacity")}
                            onChange={(e) =>
                              setOverlayOpacity((prev) => new Map(prev).set(o.id, Number(e.target.value) / 100))
                            }
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </span>
          )}
        </div>
      </div>
      <div className={`tree-canvas-wrap map-canvas-wrap${splitView ? " map-split" : ""}`}>
        <div ref={containerRef} className="map-canvas" />
        {splitView && <div ref={containerBRef} className="map-canvas map-canvas-b" />}
        {!appSettings.allowMapTiles && (
          <div className="map-tiles-notice">
            <span>{t("map.tilesNotice")}</span>
            <button type="button" onClick={() => setAppSettings({ allowMapTiles: true })}>
              {t("map.tilesEnable")}
            </button>
          </div>
        )}
        {showPaths && selectedPath && (
          <div className="map-path-selchip">
            <PathIcon />
            <span className="map-path-selchip-text">
              {t("map.pathOf")}: <b>{selectedIndi ? nameOf(selectedIndi) : selectedPath}</b>
              {selectedIndi && <span className="gm-data"> {lifespanOf(selectedIndi)}</span>}
            </span>
            <button
              className="modal-close"
              onClick={() => setSelectedPath(null)}
              title={t("help.close")}
              aria-label={t("help.close")}
            >
              ×
            </button>
          </div>
        )}
        {!allPoints.length && (
          <div className="map-empty">
            {/* The words sit on a card of their own: over map tiles, plain text
                is unreadable whatever colour it takes. */}
            <div className="map-empty-card">
              <p className="map-empty-title">{t("map.empty")}</p>
              <p className="map-empty-hint">{t("map.emptyHint")}</p>
            </div>
          </div>
        )}
        {panel && (
          <div className="map-panel">
            <div className="map-panel-header">
              <span className="map-panel-title">
                {t("map.panelTitle", { count: panel.points.length })}
              </span>
              <button className="modal-close" onClick={() => setPanel(null)} title={t("help.close")} aria-label={t("help.close")}>
                ×
              </button>
            </div>
            <ul className="map-panel-list">
              {panelRows.map((p, i) => (
                <li key={i}>
                  <span className="map-panel-fact">
                    <span className="map-kind-dot" style={{ background: `var(--map-${p.kind})` }} />
                    <span className="gm-data">{p.year ?? "····"}</span> {eventLabel(p)} · {p.place}
                    {/* The house, where the event names one: the row is one
                        event, and a list of nine at one settlement's coordinate
                        is exactly where "which house?" is the question. Written
                        "place · house" and styled as the place picker's
                        suggestions, as everywhere else the two appear together. */}
                    {p.address && <span className="place-suggestion-addr"> · {p.address}</span>}
                  </span>
                  {/* The state the place stood in when the event happened —
                      what the register that recorded it would have called the
                      country. Absent while it is being looked up, and where
                      OpenHistoricalMap has no territory for that time. */}
                  {periodLabel(p) && (
                    <span className="map-panel-period" title={t("map.periodCountry.tooltip")}>
                      {periodLabel(p)}
                    </span>
                  )}
                  <span className="map-panel-people">
                    {p.personIds.map((id) => {
                      const kin = showKin ? kinship?.label(id) : undefined;
                      return (
                        <span key={id} className="map-panel-person">
                          <PersonLink dataset={mainDs} id={id} fallback={id} onNavigate={onNavigate} />
                          {kin && <span className={`person-kinship ${lineageClass(kinship?.lineage(id), kinship?.direct(id))}`}>{kin}</span>}
                          {/* The row's controls stand apart from the text, at its right
                              edge and one above the other, framed like the toolbar's
                              icon buttons. */}
                          {(pathPersonIds.has(id) || id !== rootId) && (
                            <span className="map-panel-person-actions">
                            {pathPersonIds.has(id) && (
                              <button
                                type="button"
                                className="map-panel-pathbtn"
                                title={t("map.showPath")}
                                aria-label={t("map.showPath")}
                                onClick={() => showPathFor(id)}
                              >
                                <PathIcon />
                              </button>
                            )}
                            {id !== rootId && (
                              <button
                                type="button"
                                className="map-panel-pathbtn map-panel-rootbtn"
                                title={t("map.setRoot")}
                                aria-label={t("map.setRoot")}
                                onClick={() => {
                                  setPanel(null);
                                  onRootChange(id);
                                }}
                              >
                                <ChartIcon size={13} />
                              </button>
                            )}
                            </span>
                          )}
                        </span>
                      );
                    })}
                  </span>
                </li>
              ))}
              {panel.points.length > PANEL_MAX_ROWS && (
                <li className="map-panel-more">{t("map.panelMore", { count: panel.points.length - PANEL_MAX_ROWS })}</li>
              )}
            </ul>
          </div>
        )}
      </div>
    </ChartPage>
  );
}
