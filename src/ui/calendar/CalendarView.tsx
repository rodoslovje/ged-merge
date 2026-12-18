import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Dataset, Individual } from "../../gedcom/types";
import { leadingSurname, reducedName } from "../../gedcom/nameDisplay";
import { ancestorGens, buildCalendar, byDay, relativesInScope, spousesOf, factKey, type CalendarOptions, type CalendarScope, type Fact, type MemorialMode } from "../../calendar/model";
import { HOLIDAY_COUNTRIES, holidaysFor, type HolidayCountry } from "../../calendar/holidays";
import { NAME_CALENDARS, type NameCalendar } from "../../calendar/nameDays";
import { noteToText } from "../../gedcom/noteHtml";
import { MAP_PLACES, nearestFirst, residencePins, type MapPlace } from "../../calendar/mapPins";
import { MapPicture } from "./MapPicture";
import { renderBasemap } from "./basemap";
import { RichNoteInput } from "../edit/RichNoteInput";
import { LIVING_NAMES, calendarNaming, nameAndKinship, factDate, factSentence, monthName, yearsAgo, type LivingNames, type PersonWords } from "../../calendar/text";
import { livingLabelFor } from "../../chart/nodeDisplay";
import { createKinshipResolver } from "../../match/kinship";
import { marriedSurnamesOf, primaryName } from "../../match/relatives";
import { isDeceased, isPresumedLiving, lifespanOf } from "../../gedcom/lifespan";
import { ChartPage } from "../ChartPage";
import { ChartRootTitle } from "../ChartRootTitle";
import { StartPersonSelector } from "../StartPersonSelector";
import { sexClass } from "../sex";
import { useNameOf } from "../SettingsContext";
import { useChartSettings } from "../ChartSettingsContext";
import { useMediaFolder } from "../MediaFolderContext";
import { collectFirstFilePath } from "../PersonMedia";
import { isPointer, looksLikeUrl, objeInfoOf, objeNodesFor } from "../../gedcom/source";
import { mediaKindOf } from "../mediaPath";
import { useBloodTrees } from "../useBloodTrees";
import { useFanChart } from "../useFanChart";
import { FanChartBody } from "../FanChartBody";
import { TreeSvg } from "../TreeSvg";
import { CompactTreeSvg } from "../CompactTreeSvg";
import { layCompact, type CompactChart } from "../compactLines";
import { sexColorVar } from "../sex";
import { flatten, layout, nodeHeight, PAD } from "../../chart/treeLayout";
import type { TreeNode } from "../../chart/personTree";
import { ANCESTOR_KEY_PREFIX } from "../../chart/treeLayout";
import { buildSiblingRow } from "../../chart/siblingRow";
import { embedImages, escapeHtml, prepareDiagram, printDocument, siteLinkOf } from "../exportSvg";
import { storedSiteAddress } from "../../publish/stored";
import { clearSavedCalendars, readCalendarProgress, readSavedCalendar, savedCalendarPhotoIds, writeCalendarProgress, writeSavedCalendar } from "../../calendar/stored";
import { readSessionCalendar, sessionPhotos, writeSessionCalendar } from "../../calendar/session";
import { clearCalendarPhotos, getCalendarPhoto, newPhotoId, pruneCalendarPhotos, putCalendarPhoto, type StoredPhoto } from "../../calendar/photoStore";
import { packCalendarArchive, unpackCalendarArchive } from "../../calendar/archive";
import { useSettingsSlice } from "../SettingsContext";
import { CALENDAR_CSS, calendarPrintCss } from "./calendarCss";
import { CALENDAR_SCHEMES, PALETTES, type CalendarScheme } from "./schemes";
import { CALENDAR_FORMATS, CoverPage, formatOrientation, MonthPages, printGeometry, type CalendarFormat, type PagePhoto } from "./CalendarPage";
import { CalendarPrintPanel } from "./CalendarPrintPanel";
import { measurePhotos } from "./photoQuality";
import type { PaperSize } from "../../chart/sheets";
import { PhotoArea } from "./PhotoArea";
import { StatsCard } from "./StatsCard";
import { BackPage, WhoIsWho, YearOverview } from "./BackPage";
import { familyStats } from "../../calendar/stats";
import type { FanChart, FanSegment } from "../../chart/fanLayout";
import { AXIS_TINT, CHART_AXES, createNodeColorer, fanPosition, indexPositions, type ColorAxis } from "../../chart/nodeColor";
import { Segmented } from "../Segmented";
import { SelectMenu } from "../DropdownMenu";
import { afterPaint } from "../busyCursor";
import { ZoomControls } from "../ZoomControls";
import { MAX_ZOOM, ZOOM_STEP } from "../useTreeCanvas";
import { useChartShortcuts } from "../../keyboard/useChartShortcuts";
import { COLLAGE_STYLES, MAX_PHOTOS, type CollageStyle } from "../../calendar/collage";

// The Charts hub's "Calendar" kind: a family calendar to give as a present,
// seen from the hub's root person (the one who gets it). A wizard — settings,
// then the cover, then each month with its picture and its moments from the
// family's past picked from a few suggestions, then a last look and print.
// Not on the family website: it shows the birthdays of the living.

interface Props {
  mainDs: Dataset;
  /** The main file's name, for the family website's address in the footer. */
  mainFileName?: string;
  /** The hub's person. The calendar is for them until it is begun; from then
   *  on it keeps its own recipient, see `begun` below. */
  rootId: string;
  backLabel: string;
  onBack: () => void;
  onRootChange: (id: string) => void;
  kindSwitcher?: React.ReactNode;
}

const SCOPES: CalendarScope[] = ["descendants", 0, 1, 2, 3];
const MEMORIALS: MemorialMode[] = ["off", "lifetime", 1, 2];
/** How many people's photos a page offers. */
const PHOTO_CHOICES = 8;
/** How many people a group photo's own caption names before it stops. */
const GROUP_NAMES = 4;
/** Generations each way on the calendar's charts: the choices, and the one a
 *  new calendar starts with. */
const CHART_GENERATIONS = [3, 4, 5, 6];
const DEFAULT_GENERATIONS = 4;
/** Steps: settings, cover, twelve months, review. */
const MONTH_STEP0 = 2;
const BACK_STEP = MONTH_STEP0 + 12;
const REVIEW_STEP = BACK_STEP + 1;
/** The preview's smallest zoom; 1 is the page at the width the preview gives it. */
const MIN_PREVIEW_ZOOM = 0.25;
const clampPreviewZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_PREVIEW_ZOOM, z));
/** The calendar's charts hang on a wall: the living show by the names choice only — no
 *  years or age — and no couple's wedding year is written. */
const FAN_DISPLAY_OFF = {
  showKinship: false, showPhoto: false, privacyLiving: true, showMarriageDate: false, showMarriagePlace: false,
} as const;

/** Breathing room kept around a calendar chart's drawing, in SVG px — just
 *  enough that outer strokes are not clipped at the edge. */
const CHART_CROP_PAD = 4;

/** Tighten a calendar chart's viewBox to what it actually draws (a fan canvas
 *  is a full circle's square even when half is empty, and every chart carries
 *  canvas padding), so the diagram fills its slot on screen and in print.
 *  Fans measure their wedge paths directly — in Firefox/Safari a `<textPath>`
 *  or empty text line can pull `svg.getBBox()` back to `(0, 0)`. */
function cropChartSvg(el: HTMLElement | null) {
  const svg = el?.querySelector<SVGSVGElement>("svg");
  if (!svg) return;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  try {
    const sectors = svg.querySelectorAll<SVGGraphicsElement>("path.fan-sector");
    if (sectors.length > 0) {
      for (const s of sectors) {
        const r = s.getBBox();
        if (!(r.width > 0 || r.height > 0)) continue;
        minX = Math.min(minX, r.x + PAD);
        minY = Math.min(minY, r.y + PAD);
        maxX = Math.max(maxX, r.x + r.width + PAD);
        maxY = Math.max(maxY, r.y + r.height + PAD);
      }
    } else {
      const b = svg.getBBox();
      if (b.width > 0 && b.height > 0) {
        minX = b.x;
        minY = b.y;
        maxX = b.x + b.width;
        maxY = b.y + b.height;
      }
    }
  } catch {
    return;
  }
  if (!(maxX > minX && maxY > minY)) return;
  const x = minX - CHART_CROP_PAD;
  const y = minY - CHART_CROP_PAD;
  const w = maxX - minX + CHART_CROP_PAD * 2;
  const h = maxY - minY + CHART_CROP_PAD * 2;
  svg.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
}

function FittedChart({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { cropChartSvg(ref.current); });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => cropChartSvg(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={ref} className="cal-chart">{children}</div>;
}

/** A tree laid out for a page: descendants top-down, ancestors left to right. */
function laidTree(tree: TreeNode | undefined, ancestors: boolean, nodeH: number) {
  if (!tree) return undefined;
  const alignment = ancestors ? "lr" : "tb";
  const laid = layout(tree, alignment, nodeH);
  return { ...laid, flat: flatten(laid.root, alignment, "curve", nodeH, undefined, ancestors) };
}

type CountryChoice = HolidayCountry | "none";

/** The years a calendar can be made for. */
const yearChoices = (thisYear: number) => [thisYear, thisYear + 1, thisYear + 2];

const NO_URLS: Map<string, string | null> = new Map();

const CALENDAR_SETTINGS_KEYS = ["persistWorkspace", "marriedSurname"] as const;

/** Everything the reader chooses in the wizard. */
interface CalendarWork {
  format: CalendarFormat;
  scheme: CalendarScheme;
  livingNames: LivingNames;
  showAge: boolean;
  captions: boolean;
  large: boolean;
  showList: boolean;
  showFacts: boolean;
  country: CountryChoice;
  /** The relatives' name days, as entries of their own. */
  nameDays: boolean;
  /** The saints of each day, beside its number. */
  saints: boolean;
  /** The calendar of names both go by. */
  nameCalendar: NameCalendar;
  opts: CalendarOptions;
  /** What the charts write under a name: the years, the place. */
  chartYears: boolean;
  chartPlaces: boolean;
  /** Generations each way on a chart. */
  chartGenerations: number;
  /** What a person's fill on a chart says. */
  chartColor: ColorAxis;
  /** The maps: what a pin stands on, whom they show, how far up the ancestors
   *  go, whether a box names its people, whether a far-off region gets a map
   *  of its own, and the reader's line above them. */
  mapPlace: MapPlace;
  mapPeople: MapPeople;
  mapGenerations: number;
  mapNames: boolean;
  mapSplit: boolean;
  mapTitle: string;
  /** The cover's title; empty for the calendar's own ("Family calendar"). */
  title: string;
  /** The cover's subtitle; undefined keeps the recipient's name, empty hides it. */
  coverName?: string;
  cover: Picture;
  dedication: string;
  back: Back;
  /** The givers' own line in the back page's colophon. */
  signature: string;
  /** Per month: the picture chosen, or undefined for the month's default. */
  monthPictures: (Picture | undefined | null)[];
  /** Per month: the facts picked (by {@link factKey}), or undefined for the default. */
  monthFacts: (string[] | undefined | null)[];
}

function defaultWork(lang: string, thisYear: number): CalendarWork {
  return {
    format: "wallTop",
    scheme: "gedmerge",
    livingNames: "initial",
    showAge: true,
    captions: true,
    large: false,
    showList: false,
    showFacts: true,
    country: lang === "hr" ? "hr" : lang === "sl" ? "si" : "none",
    nameDays: false,
    saints: false,
    nameCalendar: lang === "hr" ? "hr" : "si",
    // From September on, the calendar is for the year to come.
    opts: { year: new Date().getMonth() >= 8 ? thisYear + 1 : thisYear, scope: 1, partners: true, memorial: "off" },
    chartYears: true,
    chartPlaces: false,
    chartColor: "plain",
    chartGenerations: DEFAULT_GENERATIONS,
    mapPlace: "residence",
    mapPeople: "relatives",
    mapGenerations: DEFAULT_GENERATIONS,
    mapNames: true,
    mapSplit: true,
    mapTitle: "",
    title: "",
    cover: { kind: "fan" },
    dedication: "",
    back: { kind: "overview" },
    signature: "",
    monthPictures: [],
    monthFacts: [],
  };
}

/** A picture as it can be kept: own files keep their stable id and name (their
 *  bytes live in IndexedDB or inside a saved calendar archive, not the ephemeral
 *  object URL). */
function keptPicture(pic: Picture | undefined | null): Record<string, unknown> | null {
  if (!pic) return null;
  if (pic.kind !== "photos") return pic;
  return {
    ...pic,
    items: pic.items.map((it) => (it.kind === "file" ? { kind: "file", id: it.id, name: it.name } : it)),
  };
}

function keptWork(w: CalendarWork): Record<string, unknown> {
  return { ...w, cover: keptPicture(w.cover), monthPictures: w.monthPictures.map(keptPicture) };
}

/** A kept picture, when it still reads as one. */
function readPicture(v: unknown): Picture | undefined {
  if (!v || typeof v !== "object") return undefined;
  const p = v as { kind?: unknown; items?: unknown; collage?: unknown };
  if (!PICTURE_KINDS.includes(p.kind as Picture["kind"])) return undefined;
  if (p.kind !== "photos") return { kind: p.kind as Exclude<Picture["kind"], "photos"> };
  const items: PhotoItem[] = [];
  if (Array.isArray(p.items)) {
    for (const it of p.items) {
      if (!it || typeof it !== "object") continue;
      const o = it as { kind?: unknown; id?: unknown; name?: unknown };
      if (o.kind === "person" && typeof o.id === "string") items.push({ kind: "person", id: o.id });
      else if (o.kind === "file" && typeof o.id === "string" && typeof o.name === "string") items.push({ kind: "file", id: o.id, url: "", name: o.name });
    }
  }
  const collage = COLLAGE_STYLES.includes(p.collage as CollageStyle) ? (p.collage as CollageStyle) : "scattered";
  return { kind: "photos", items, collage };
}

/** `saved` laid over `base`, field by field: anything of the wrong kind (an
 *  older version, a hand edit) keeps the base's value. */
function mergeWork(base: CalendarWork, saved: Record<string, unknown>, thisYear: number): CalendarWork {
  const pick = <K extends keyof CalendarWork>(k: K, ok: (v: unknown) => boolean): CalendarWork[K] =>
    (ok(saved[k]) ? saved[k] : base[k]) as CalendarWork[K];
  const one = (list: readonly unknown[]) => (v: unknown) => list.includes(v);
  const bool = (v: unknown) => typeof v === "boolean";
  const o = saved.opts && typeof saved.opts === "object" ? (saved.opts as Record<string, unknown>) : {};
  return {
    format: pick("format", one(CALENDAR_FORMATS)),
    scheme: pick("scheme", one(CALENDAR_SCHEMES)),
    livingNames: pick("livingNames", one(LIVING_NAMES)),
    showAge: pick("showAge", bool),
    captions: pick("captions", bool),
    large: pick("large", bool),
    showList: pick("showList", bool),
    showFacts: pick("showFacts", bool),
    country: pick("country", one(["none", ...HOLIDAY_COUNTRIES])),
    nameDays: pick("nameDays", bool),
    saints: pick("saints", bool),
    nameCalendar: pick("nameCalendar", one(NAME_CALENDARS)),
    chartYears: pick("chartYears", bool),
    chartPlaces: pick("chartPlaces", bool),
    chartColor: pick("chartColor", one(CHART_COLORS)),
    chartGenerations: pick("chartGenerations", one(CHART_GENERATIONS)),
    mapPlace: pick("mapPlace", one(MAP_PLACES)),
    mapPeople: pick("mapPeople", one(MAP_PEOPLE)),
    mapGenerations: pick("mapGenerations", one(CHART_GENERATIONS)),
    mapNames: pick("mapNames", bool),
    mapSplit: pick("mapSplit", bool),
    mapTitle: typeof saved.mapTitle === "string" ? saved.mapTitle : "",
    title: typeof saved.title === "string" ? saved.title : "",
    coverName: typeof saved.coverName === "string" ? saved.coverName : undefined,
    opts: {
      // A calendar kept in an earlier year: its year is no longer on offer.
      year: yearChoices(thisYear).includes(o.year as number) ? (o.year as number) : base.opts.year,
      scope: SCOPES.includes(o.scope as CalendarScope) ? (o.scope as CalendarScope) : base.opts.scope,
      partners: typeof o.partners === "boolean" ? o.partners : base.opts.partners,
      memorial: MEMORIALS.includes(o.memorial as MemorialMode) ? (o.memorial as MemorialMode) : base.opts.memorial,
    },
    cover: readPicture(saved.cover) ?? base.cover,
    dedication: typeof saved.dedication === "string" ? saved.dedication : "",
    back: saved.back && typeof saved.back === "object" && BACK_KINDS.includes((saved.back as Back).kind)
      ? { kind: (saved.back as Back).kind } as Back
      : base.back,
    signature: typeof saved.signature === "string" ? saved.signature : "",
    monthPictures: Array.isArray(saved.monthPictures) ? saved.monthPictures.slice(0, 12).map(readPicture) : [],
    monthFacts: Array.isArray(saved.monthFacts)
      ? saved.monthFacts.slice(0, 12).map((v) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined))
      : [],
  };
}
type PhotoItem = { kind: "person"; id: string } | { kind: "file"; id: string; url: string; name: string };
/** What fills a page's picture area: photos (one, or a collage), or a chart. */
type Picture =
  | { kind: "photos"; items: PhotoItem[]; collage: CollageStyle }
  | { kind: "fan" | "fanAnc" | "fanDesc" | "treeDesc" | "treeAnc" | "compactDesc" | "compactAnc" | "stats" | "map" };
/** What the back page shows: the year at a glance, who is who, nothing, or a
 *  chart or the numbers, as a month's picture can. */
type Back = { kind: "overview" } | { kind: "gallery" } | { kind: "none" } | Exclude<Picture, { kind: "photos" }>;
/** The map of where the family lives, where this build can draw one. */
const MAP_KINDS: "map"[] = renderBasemap ? ["map"] : [];
const BACK_KINDS: Back["kind"][] = ["overview", "gallery", "fan", "fanAnc", "fanDesc", "treeDesc", "treeAnc", "compactDesc", "compactAnc", "stats", ...MAP_KINDS, "none"];
/** A back-page choice's name: its own for the year, the gallery and none,
 *  the picture's for a chart or the numbers. */
function backKindLabel(t: (key: string) => string, kind: Back["kind"], mapPlace: MapPlace): string {
  return kind === "overview" || kind === "gallery" || kind === "none" ? t(`calendar.back.${kind}`) : pictureLabel(t, kind, mapPlace);
}
/** A picture's name; the map's says what its pins stand on. */
function pictureLabel(t: (key: string) => string, kind: Picture["kind"], mapPlace: MapPlace): string {
  return t(kind === "map" && mapPlace === "birth" ? "calendar.picture.mapBirth" : `calendar.picture.${kind}`);
}
/** Whom a map shows: the living whom the calendar celebrates, the recipient's
 *  ancestors, or both. */
type MapPeople = "relatives" | "both" | "ancestors";
const MAP_PEOPLE: MapPeople[] = ["relatives", "both", "ancestors"];
const PICTURE_KINDS: Picture["kind"][] = ["photos", "fan", "fanAnc", "fanDesc", "treeDesc", "treeAnc", "compactDesc", "compactAnc", "stats", ...MAP_KINDS];

/** What a calendar's chart can be coloured by: the axes that read without a
 *  legend, which a printed page does not carry. */
const CHART_COLORS: ColorAxis[] = ["plain", "generation", "branch", "sex"];

/** A picture drawn as a chart — a fan or a tree — rather than photos or numbers. */
const isChart = (kind: Picture["kind"] | Back["kind"]) => kind.startsWith("fan") || kind.startsWith("tree") || kind.startsWith("compact");

const sameItem = (a: PhotoItem, b: PhotoItem) => a.kind === b.kind && a.id === b.id;

export function CalendarView({ mainDs, mainFileName, rootId: hubRootId, backLabel, onBack, onRootChange, kindSwitcher }: Props) {
  const { t, i18n } = useTranslation();
  const nameOf = useNameOf();
  const thisYear = new Date().getFullYear();
  const { persistWorkspace, marriedSurname } = useSettingsSlice(CALENDAR_SETTINGS_KEYS);

  // A calendar once begun — a setting changed, a page turned, a recipient
  // picked — keeps its recipient and its page whoever the charts are opened
  // from next: a look into Edit for a date comes back to the same calendar.
  // Only a change of person made here (the picker, the trail, H) moves it on.
  const [progress] = useState(() => {
    const kept = mainFileName ? readCalendarProgress(mainFileName, persistWorkspace) : undefined;
    return kept && mainDs.individuals.has(kept.rootId) ? kept : undefined;
  });
  const [begun, setBegun] = useState(progress?.rootId);
  const rootId = begun ?? hubRootId;
  const partners = useMemo(() => spousesOf(mainDs, rootId), [mainDs, rootId]);
  const [partnerChoice, setPartnerChoice] = useState<string | undefined>(() => progress?.partnerId);
  const partnerId = partnerChoice && partners.includes(partnerChoice) ? partnerChoice : undefined;
  const roots = useMemo(() => (partnerId ? [rootId, partnerId] : [rootId]), [rootId, partnerId]);
  const begin = () => { if (!begun) setBegun(rootId); };
  const [seenHubRoot, setSeenHubRoot] = useState(hubRootId);
  if (seenHubRoot !== hubRootId) {
    setSeenHubRoot(hubRootId);
    if (begun) { setBegun(hubRootId); setPartnerChoice(undefined); }
  }
  const [step, setStepState] = useState(Math.min(progress?.step ?? 0, REVIEW_STEP));
  const setStep = (s: number) => { begin(); setStepState(s); };
  useEffect(() => {
    if (begun && mainFileName) {
      writeCalendarProgress(mainFileName, { rootId: begun, ...(partnerId ? { partnerId } : null), step }, persistWorkspace);
    }
  }, [begun, partnerId, step, mainFileName, persistWorkspace]);

  // The whole work in one state: kept per file and recipient (or couple) while
  // the workspace is kept in the browser, and restored when either comes back.
  const defaults = useMemo(() => defaultWork(i18n.language, thisYear), [i18n.language, thisYear]);
  const restore = useCallback(
    (base: CalendarWork) => {
      // This visit's work first: a switch to another chart and back must find
      // the calendar as it was left, kept in the browser or not.
      const saved = mainFileName
        ? readSessionCalendar(mainFileName, rootId, partnerId) ?? (persistWorkspace ? readSavedCalendar(mainFileName, rootId, partnerId) : undefined)
        : undefined;
      // A recipient with nothing kept keeps the settings, not the choices.
      return saved
        ? mergeWork(base, saved, thisYear)
        : { ...base, title: "", coverName: undefined, cover: defaults.cover, dedication: "", back: defaults.back, signature: "", mapTitle: "", monthPictures: [], monthFacts: [] };
    },
    [persistWorkspace, mainFileName, rootId, partnerId, defaults, thisYear],
  );
  const [work, setWork] = useState<CalendarWork>(() => restore(defaults));
  const workKey = `${mainFileName ?? ""} ${rootId} ${partnerId ?? ""}`;
  const [loadedKey, setLoadedKey] = useState(workKey);
  useEffect(() => {
    if (loadedKey === workKey) return;
    setWork((w) => restore(w));
    setLoadedKey(workKey);
  }, [workKey, loadedKey, restore]);
  // Saved only once the state is the one loaded for this key, so a switch of
  // recipient never writes the last one's work under the new one's name.
  useEffect(() => {
    if (mainFileName && loadedKey === workKey) writeSessionCalendar(mainFileName, rootId, keptWork(work), partnerId);
    if (!persistWorkspace) { clearSavedCalendars(); void clearCalendarPhotos(); return; }
    if (mainFileName && loadedKey === workKey) writeSavedCalendar(mainFileName, rootId, keptWork(work), partnerId);
  }, [work, persistWorkspace, mainFileName, rootId, partnerId, loadedKey, workKey]);

  // User-added photos: bytes kept in memory (for .zip export) and in IndexedDB
  // when workspace persistence is on, hydrated back into object URLs on reload.
  // The bytes outlive this view (see `sessionPhotos`), so a chart switch keeps them.
  const ownBlobsRef = useRef<Map<string, StoredPhoto>>(sessionPhotos);
  const storedIdsRef = useRef<Set<string>>(new Set()); // ids known to be in IndexedDB
  const [ownUrls, setOwnUrls] = useState<Map<string, string>>(() => new Map());
  const ownUrlOf = useCallback((f: Extract<PhotoItem, { kind: "file" }>) => f.url || ownUrls.get(f.id) || "", [ownUrls]);
  const addOwnFiles = useCallback(
    (files: File[]): PhotoItem[] =>
      files.map((f) => {
        const id = newPhotoId();
        const url = URL.createObjectURL(f);
        ownBlobsRef.current.set(id, { blob: f, name: f.name });
        setOwnUrls((prev) => new Map(prev).set(id, url));
        return { kind: "file", id, url, name: f.name };
      }),
    [],
  );
  const referencedFileIds = useMemo(() => {
    const ids = new Set<string>();
    for (const pic of [work.cover, ...work.monthPictures]) {
      if (pic?.kind === "photos") for (const it of pic.items) if (it.kind === "file") ids.add(it.id);
    }
    return [...ids];
  }, [work.cover, work.monthPictures]);
  useEffect(() => {
    // Photos already held this visit only need a URL for this view.
    const unshown = referencedFileIds.filter((id) => ownBlobsRef.current.has(id));
    if (unshown.length) {
      setOwnUrls((prev) => {
        if (unshown.every((id) => prev.has(id))) return prev;
        const next = new Map(prev);
        for (const id of unshown) if (!next.has(id)) next.set(id, URL.createObjectURL(ownBlobsRef.current.get(id)!.blob));
        return next;
      });
    }
    const missing = referencedFileIds.filter((id) => !ownBlobsRef.current.has(id));
    if (!missing.length) return;
    let live = true;
    void Promise.all(missing.map(async (id) => [id, await getCalendarPhoto(id)] as const)).then((got) => {
      if (!live) return;
      const added: [string, string][] = [];
      for (const [id, stored] of got) {
        if (!stored || ownBlobsRef.current.has(id)) continue;
        ownBlobsRef.current.set(id, stored);
        storedIdsRef.current.add(id);
        added.push([id, URL.createObjectURL(stored.blob)]);
      }
      if (added.length) setOwnUrls((prev) => new Map([...prev, ...added]));
    });
    return () => { live = false; };
  }, [referencedFileIds]);
  // While the workspace is kept, every photo the calendar shows is in
  // IndexedDB — also one added before caching was switched on — and a photo
  // no kept calendar shows any more is deleted.
  useEffect(() => {
    if (!persistWorkspace) { storedIdsRef.current.clear(); return; }
    const toStore = referencedFileIds.filter((id) => !storedIdsRef.current.has(id) && ownBlobsRef.current.has(id));
    void Promise.all(
      toStore.map((id) => {
        storedIdsRef.current.add(id);
        const { blob, name } = ownBlobsRef.current.get(id)!;
        return putCalendarPhoto(id, blob, name);
      }),
    ).then(() => pruneCalendarPhotos(new Set([...savedCalendarPhotoIds(), ...referencedFileIds])));
  }, [referencedFileIds, persistWorkspace]);
  // Object URLs are released with the view.
  const ownUrlsRef = useRef(ownUrls);
  useEffect(() => { ownUrlsRef.current = ownUrls; }, [ownUrls]);
  useEffect(() => () => { for (const url of ownUrlsRef.current.values()) URL.revokeObjectURL(url); }, []);

  const archiveInputRef = useRef<HTMLInputElement>(null);
  // What went wrong with the last archive or print, shown under the buttons
  // rather than lost as an unhandled rejection.
  const [archiveError, setArchiveError] = useState<"calendar.archive.invalid" | "calendar.archive.saveFailed" | "calendar.printFailed">();
  const saveArchive = async () => {
    setArchiveError(undefined);
    try {
      await writeArchive();
    } catch (err) {
      console.error("[ged-merge] calendar save failed:", err);
      setArchiveError("calendar.archive.saveFailed");
    }
  };
  const writeArchive = async () => {
    const photos = new Map<string, StoredPhoto>();
    for (const id of referencedFileIds) {
      const stored = ownBlobsRef.current.get(id) ?? (await getCalendarPhoto(id));
      if (stored) photos.set(id, stored);
    }
    const bytes = await packCalendarArchive({ rootId, partnerId, work: keptWork(work), photos });
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `calendar-${work.opts.year}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const loadArchive = async (file: File) => {
    setArchiveError(undefined);
    let unpacked: Awaited<ReturnType<typeof unpackCalendarArchive>>;
    try {
      unpacked = await unpackCalendarArchive(await file.arrayBuffer());
    } catch (err) {
      console.error("[ged-merge] calendar load failed:", err);
      unpacked = undefined;
    }
    if (!unpacked) { setArchiveError("calendar.archive.invalid"); return; }
    const addedUrls: [string, string][] = [];
    for (const [id, stored] of unpacked.photos) {
      ownBlobsRef.current.set(id, stored);
      addedUrls.push([id, URL.createObjectURL(stored.blob)]);
    }
    if (addedUrls.length) setOwnUrls((prev) => new Map([...prev, ...addedUrls]));
    const nextRoot = unpacked.rootId && mainDs.individuals.has(unpacked.rootId) ? unpacked.rootId : rootId;
    const nextPartner =
      unpacked.partnerId && spousesOf(mainDs, nextRoot).includes(unpacked.partnerId) ? unpacked.partnerId : undefined;
    const nextWork = mergeWork(defaults, unpacked.work, thisYear);
    setBegun(nextRoot);
    setPartnerChoice(nextPartner);
    setLoadedKey(`${mainFileName ?? ""} ${nextRoot} ${nextPartner ?? ""}`);
    setWork(nextWork);
  };

  const { format, scheme, livingNames, showAge, captions, large, country, opts, cover, dedication, monthPictures, monthFacts } = work;
  /** A change made by hand, which begins the calendar. */
  const edit = (f: (w: CalendarWork) => CalendarWork) => { begin(); setWork(f); };
  const patch = (p: Partial<CalendarWork>) => edit((w) => ({ ...w, ...p }));
  const setFormat = (format: CalendarFormat) => patch({ format });
  const setScheme = (scheme: CalendarScheme) => patch({ scheme });
  const setLivingNames = (livingNames: LivingNames) => patch({ livingNames });
  const setShowAge = (showAge: boolean) => patch({ showAge });
  const setCaptions = (captions: boolean) => patch({ captions });
  const setLarge = (large: boolean) => patch({ large });
  const setShowList = (showList: boolean) => patch({ showList });
  const setShowFacts = (showFacts: boolean) => patch({ showFacts });
  const setCountry = (country: CountryChoice) => patch({ country });
  const setOpts = (opts: CalendarOptions) => patch({ opts });
  const setCover = (cover: Picture) => patch({ cover });
  const setDedication = (dedication: string) => patch({ dedication });
  const setBack = (back: Back) => patch({ back });
  const setSignature = (signature: string) => patch({ signature });
  const setMonthPictures = (f: (prev: CalendarWork["monthPictures"]) => CalendarWork["monthPictures"]) =>
    edit((w) => ({ ...w, monthPictures: f(w.monthPictures) }));
  const setMonthFacts = (f: (prev: CalendarWork["monthFacts"]) => CalendarWork["monthFacts"]) =>
    edit((w) => ({ ...w, monthFacts: f(w.monthFacts) }));
  const entryOpts = useMemo(() => ({ names: livingNames, age: showAge, large }), [livingNames, showAge, large]);

  const root = mainDs.individuals.get(rootId);
  const partner = partnerId ? mainDs.individuals.get(partnerId) : undefined;
  const recipientName = root ? (partner ? t("calendar.couple", { a: nameOf(root), b: nameOf(partner) }) : nameOf(root)) : "";
  const coverName = work.coverName ?? recipientName;
  // The family website's address, as set in Tools → Website for this file.
  const site = useMemo(() => {
    const address = mainFileName ? storedSiteAddress(mainFileName) : undefined;
    return address ? siteLinkOf(address).label : undefined;
  }, [mainFileName]);
  const { nameDays, saints, nameCalendar } = work;
  const data = useMemo(
    () => buildCalendar(mainDs, roots, { ...opts, nameDays: nameDays ? nameCalendar : undefined }, thisYear),
    [mainDs, roots, opts, nameDays, nameCalendar, thisYear],
  );
  const title = noteToText(work.title).trim() ? work.title : t("calendar.cover.title");
  const holidays = useMemo(() => (country === "none" ? [] : holidaysFor(country, opts.year)), [country, opts.year]);


  const kinshipA = useMemo(() => createKinshipResolver(mainDs, rootId, t), [mainDs, rootId, t]);
  const kinshipB = useMemo(() => (partnerId ? createKinshipResolver(mainDs, partnerId, t) : undefined), [mainDs, partnerId, t]);
  const coupleKinship = useMemo(() => {
    if (!partnerId || !kinshipB) return (id: string) => (id === rootId ? undefined : kinshipA.label(id));
    const distMap = (id: string) => {
      const m = new Map<string, number>();
      for (const [k, pos] of relativesInScope(mainDs, id, 3)) m.set(k, pos.up + pos.down);
      for (const [k, up] of ancestorGens(mainDs, id, Infinity)) if (!m.has(k) || up < m.get(k)!) m.set(k, up);
      return m;
    };
    const distA = distMap(rootId);
    const distB = distMap(partnerId);
    const steps = (m: Map<string, number>, id: string): number => {
      const own = m.get(id);
      if (own !== undefined) return own;
      let best = Infinity;
      for (const s of spousesOf(mainDs, id)) {
        const sd = m.get(s);
        if (sd !== undefined) best = Math.min(best, sd + 0.5);
      }
      return best;
    };
    return (id: string) => {
      if (id === rootId || id === partnerId) return undefined;
      const dA = steps(distA, id);
      const dB = steps(distB, id);
      return dB < dA ? (kinshipB.label(id) ?? kinshipA.label(id)) : (kinshipA.label(id) ?? kinshipB.label(id));
    };
  }, [mainDs, rootId, partnerId, kinshipA, kinshipB]);
  const leadingSurnameOf = useCallback(
    (p: Individual | undefined): string | undefined => {
      if (!p) return undefined;
      return leadingSurname(primaryName(p)?.surname, marriedSurnamesOf(p, mainDs).join(", "), marriedSurname);
    },
    [marriedSurname, mainDs],
  );
  // The living go by the names choice everywhere on the calendar — the day
  // cells, the lines, the captions and the charts; the dead by their full name.
  const livingNameOf = useCallback(
    (p: Individual | undefined): string | undefined => {
      if (!p || p.private) return undefined; // flagged private: no name under any choice
      const n = primaryName(p);
      if (livingNames === "full") return nameOf(p);
      const sur = leadingSurnameOf(p);
      if (livingNames === "initial") {
        const given = n?.given?.trim();
        const initial = sur?.charAt(0).toLocaleUpperCase();
        if (given) return nameOf({ full: initial ? `${given} ${initial}.` : given, given, surname: initial && `${initial}.` });
      }
      const reduced =
        livingNames === "initials"
          ? reducedName(n ? { ...n, surname: sur } : undefined, "initials")
          : reducedName(n, "given");
      return reduced ? nameOf(reduced) : undefined;
    },
    [livingNames, nameOf, leadingSurnameOf],
  );
  const naming = useCallback(
    (id: string) => {
      const p = mainDs.individuals.get(id);
      if (!p) return { name: id, given: id };
      return calendarNaming({
        hidden: isPresumedLiving(p, mainDs) || !!p.private,
        private: !!p.private,
        full: nameOf(p),
        firstGiven: primaryName(p)?.given?.split(/\s+/)[0],
        kept: livingNameOf(p),
        surname: leadingSurnameOf(p),
        fallback: () => coupleKinship(id) ?? livingLabelFor(t, p.sex),
      });
    },
    [mainDs, nameOf, coupleKinship, livingNameOf, leadingSurnameOf, t],
  );
  const words: PersonWords = useMemo(() => ({
    name: (id) => naming(id).name,
    given: (id) => naming(id).given,
    surname: (id) => naming(id).surname,
    kinship: coupleKinship,
    sex: (id) => mainDs.individuals.get(id)?.sex,
  }), [mainDs, naming, coupleKinship]);

  // Photos: each person's first image, resolved through the linked media folder.
  const media = useMediaFolder();
  // Who is on each photo file, and the photo's own title: a group photo is
  // captioned by its title (where the file usually says what it shows), or
  // else by the people on it. Each person's local images, in file order.
  const { photoIndex, imagesOf } = useMemo(() => {
    const objes = objeNodesFor(mainDs.records);
    const photoIndex = new Map<string, { ids: string[]; title?: string }>();
    const imagesOf = new Map<string, string[]>();
    for (const indi of mainDs.individuals.values()) {
      for (const link of indi.raw.children) {
        if (link.tag !== "OBJE") continue;
        const v = link.value?.trim();
        const node = v && isPointer(v) ? objes.get(v) : link;
        if (!node) continue;
        const file = node.children.find((c) => c.tag === "FILE")?.value?.trim();
        if (!file || looksLikeUrl(file) || mediaKindOf(file) !== "image") continue;
        const title = objeInfoOf(node).title;
        const entry = photoIndex.get(file) ?? { ids: [], title };
        if (!entry.ids.includes(indi.id)) entry.ids.push(indi.id);
        entry.title ??= title;
        photoIndex.set(file, entry);
        const own = imagesOf.get(indi.id) ?? [];
        if (!own.includes(file)) own.push(file);
        imagesOf.set(indi.id, own);
      }
    }
    return { photoIndex, imagesOf };
  }, [mainDs]);
  /** A person's portrait: their marked or first photo when they are alone on
   *  it, else the first photo of them alone — a group photo only when they
   *  have nothing else, so two people from one big group do not bring the
   *  same picture twice. */
  const photoPath = useCallback((id: string): string | null => {
    const p = mainDs.individuals.get(id);
    const primary = p ? collectFirstFilePath(p.raw, mainDs.records) : null;
    const files = [...(primary ? [primary] : []), ...(imagesOf.get(id) ?? [])];
    return files.find((f) => (photoIndex.get(f)?.ids.length ?? 1) === 1) ?? files[0] ?? null;
  }, [mainDs, imagesOf, photoIndex]);
  // The addresses belong to the folder they were resolved in: linking another
  // one revokes them all, so they are read anew.
  const resolveFile = media.resolveFile;
  const [resolved, setResolved] = useState<{ by: unknown; map: Map<string, string | null> }>({ by: resolveFile, map: NO_URLS });
  const urls = resolved.by === resolveFile ? resolved.map : NO_URLS;
  const withPhoto = useCallback((ids: string[]) => {
    const out: string[] = [];
    for (const id of ids) if (!out.includes(id) && photoPath(id)) out.push(id);
    return out.slice(0, PHOTO_CHOICES);
  }, [photoPath]);
  const coverPeople = useMemo(() => withPhoto([...roots, ...data.people]), [withPhoto, roots, data.people]);
  const monthPeople = useMemo(
    () => data.months.map((m) => withPhoto([...m.entries.flatMap((e) => e.ids), ...m.candidates.flatMap((f) => f.ids)])),
    [data.months, withPhoto],
  );
  useEffect(() => {
    if (!media.folderName) return;
    const wanted = new Set([...coverPeople, ...monthPeople.flat()].map(photoPath).filter((p): p is string => !!p));
    const missing = [...wanted].filter((p) => !urls.has(p));
    if (!missing.length) return;
    let live = true;
    void Promise.all(missing.map(async (p) => [p, await resolveFile(p)] as const)).then((got) => {
      if (live) setResolved((prev) => ({ by: resolveFile, map: new Map([...(prev.by === resolveFile ? prev.map : []), ...got]) }));
    });
    return () => { live = false; };
  }, [media.folderName, resolveFile, coverPeople, monthPeople, photoPath, urls]);

  const listFormat = useMemo(() => new Intl.ListFormat(i18n.language, { type: "conjunction" }), [i18n.language]);

  const personPhoto = useCallback((id: string): PagePhoto | undefined => {
    const path = photoPath(id);
    const url = path ? urls.get(path) : undefined;
    if (!url) return undefined;
    const group = photoIndex.get(path!);
    if (group && group.ids.length > 1) {
      // The person it was picked for first, then the others on it.
      const ids = [id, ...group.ids.filter((x) => x !== id)];
      const names = listFormat.format(ids.slice(0, GROUP_NAMES).map(words.name));
      return { url, caption: group.title || (ids.length > GROUP_NAMES ? `${names} …` : names) };
    }
    // The name and the kinship ("Tim Novak, great-grandson"), so whoever looks
    // at the page knows who is who; the years only for the dead.
    const p = mainDs.individuals.get(id);
    const years = isDeceased(p) ? lifespanOf(p) : "";
    return { url, caption: `${nameAndKinship(words, id)}${years ? ` (${years})` : ""}` };
  }, [photoPath, urls, mainDs, words, photoIndex, listFormat]);

  // The people whose birthday or wedding anniversary the month marks, with a photo.
  const monthCelebrated = useMemo(
    () => data.months.map((m) => withPhoto(m.entries.filter((e) => e.kind !== "memorial").flatMap((e) => e.ids)).slice(0, MAX_PHOTOS)),
    [data.months, withPhoto],
  );
  /** A month's picture until one is chosen: a collage of everyone it
   *  celebrates — so the page shows the faces behind its birthdays — or, with
   *  none of them pictured, its first suggested person. */
  const monthPicture = (i: number): Picture => {
    if (monthPictures[i]) return monthPictures[i];
    const celebrated = monthCelebrated[i].filter((id, k, all) => all.findIndex((x) => photoPath(x) === photoPath(id)) === k);
    const ids = celebrated.length ? celebrated : monthPeople[i].slice(0, 1);
    return { kind: "photos", items: ids.map((id) => ({ kind: "person", id })), collage: "scattered" };
  };

  const factsOf = useCallback((i: number): Fact[] => {
    const m = data.months[i];
    const picked = monthFacts[i];
    return picked ? m.candidates.filter((f) => picked.includes(factKey(f))).sort(byDay) : m.facts;
  }, [data.months, monthFacts]);

  // The cover's fan: the recipient's (or couple's) ancestors above, descendants
  // below, and — for a single recipient — their brothers and sisters at the sides.
  const trees = useBloodTrees(mainDs, rootId, work.chartGenerations);
  const partnerTrees = useBloodTrees(mainDs, partnerId ?? "", work.chartGenerations);
  const partnerAnc = partnerId ? partnerTrees.ancestors : undefined;
  // For a couple, the descendant tree focuses on their union: the partner rides
  // beside the root in layered/compact trees, and sits in the split centre disk
  // of fan charts (so their children start directly on ring 1).
  const coupleDescTree = useMemo(() => {
    const desc = trees.descendants;
    if (!partnerId || !desc) return desc;
    const match = desc.partners.find((p) => p.main?.id === partnerId);
    return match ? { ...desc, partners: [match], children: [] } : desc;
  }, [trees.descendants, partnerId]);
  const fanDescTree = useMemo(() => {
    if (!partnerId || !coupleDescTree) return coupleDescTree;
    const match = coupleDescTree.partners.find((p) => p.main?.id === partnerId);
    return match ? { ...coupleDescTree, partners: [], children: match.children } : coupleDescTree;
  }, [coupleDescTree, partnerId]);
  const siblings = useMemo(() => (!partnerId && root ? buildSiblingRow(t, root, mainDs, nameOf) : undefined), [t, partnerId, root, mainDs, nameOf]);
  const { settings } = useChartSettings();
  const { chartYears, chartPlaces, chartColor } = work;
  const fanDisplay = useMemo(
    () => ({ ...settings, ...FAN_DISPLAY_OFF, showLifespan: chartYears, showPlace: chartPlaces }),
    [settings, chartYears, chartPlaces],
  );
  // The same two choices under every chart picked: they hold for all of them.
  const chartChecks = (
    <>
      <label className="cal-field">
        <span>{t("calendar.chart.color")}</span>
        <SelectMenu
          value={chartColor}
          onChange={(v) => patch({ chartColor: v as ColorAxis })}
          options={CHART_COLORS.map((a) => ({ value: a, label: t(`chartColor.axis.${a}`) }))}
        />
      </label>
      <label className="cal-field">
        <span>{t("calendar.chart.generations")}</span>
        <SelectMenu
          value={String(work.chartGenerations)}
          onChange={(v) => patch({ chartGenerations: Number(v) })}
          options={CHART_GENERATIONS.map((n) => ({ value: String(n), label: String(n) }))}
        />
      </label>
      <label className="cal-check">
        <input type="checkbox" checked={chartYears} onChange={(e) => patch({ chartYears: e.target.checked })} />
        <span>{t("calendar.chart.years")}</span>
      </label>
      <label className="cal-check">
        <input type="checkbox" checked={chartPlaces} onChange={(e) => patch({ chartPlaces: e.target.checked })} />
        <span>{t("calendar.chart.places")}</span>
      </label>
    </>
  );
  const noPhoto = useCallback(() => false, []);
  const { fan } = useFanChart(trees.ancestors, "circle", { mode: "both", other: fanDescTree, siblings, partner: partnerAnc, hasPhoto: noPhoto, display: fanDisplay, livingNameOf });
  const { fan: fanAnc } = useFanChart(trees.ancestors, "fan", { mode: "ancestors", partner: partnerAnc, hasPhoto: noPhoto, display: fanDisplay, livingNameOf });
  const { fan: fanDesc } = useFanChart(fanDescTree, "fan", { mode: "descendants", partner: partnerAnc, hasPhoto: noPhoto, display: fanDisplay, livingNameOf });
  // A chart coloured by something: each chart's own colours, from the people
  // it draws. Undefined on the plain choice — the two halves' own colours —
  // and for a spouse riding beside a line, of whom a chart-reading axis says nothing.
  const painter = useCallback(
    (anc: TreeNode | undefined, desc: TreeNode | undefined, drawn: { n: Pick<TreeNode, "key" | "main">; seg?: FanSegment }[], extraAnc?: TreeNode) => {
      if (chartColor === "plain") return undefined;
      const upA = indexPositions(anc, "ancestors");
      const up = extraAnc ? indexPositions(extraAnc, "ancestors", "", upA.positions, upA.branches) : upA;
      const { positions, branches } = indexPositions(desc, "descendants", "", up.positions, up.branches);
      const posOf = (n: Pick<TreeNode, "key">, seg?: FanSegment) =>
        seg ? fanPosition(seg, anc ? "ancestors" : "descendants", positions) : positions.get(n.key);
      const colorer = createNodeColorer(
        chartColor,
        { ds: mainDs, t, lang: i18n.language, home: "", branches },
        drawn.map(({ n, seg }) => ({ indi: n.main, pos: posOf(n, seg) })),
      );
      return (n: Pick<TreeNode, "key" | "main">, seg?: FanSegment) =>
        seg?.band && CHART_AXES.has(chartColor) ? undefined : colorer.colorFor(n.main, posOf(n, seg));
    },
    [chartColor, mainDs, t, i18n.language],
  );
  const segs = (chart: FanChart | undefined) => (chart?.segments ?? []).map((seg) => ({ n: seg.node, seg }));
  const tint = chartColor === "plain" ? undefined : AXIS_TINT;
  const fanBody = (chart: FanChart | undefined, desc: (key: string, gen: number) => boolean, anc?: TreeNode, down?: TreeNode, extraAnc?: TreeNode) => {
    const paint = painter(anc, down, segs(chart), extraAnc);
    return chart ? (
      <FanChartBody
        chart={chart}
        colorOf={(n, seg) => paint?.(n, seg) ?? (desc(seg.key, seg.gen) ? "var(--node-desc)" : "var(--node-main)")}
        tint={tint}
        selectedKey={null}
        onSelect={() => {}}
        mainRecords={mainDs.records}
        nativeTooltip={false}
      />
    ) : undefined;
  };
  // The trees: descendants top-down, the root above them; ancestors as the
  // classic pedigree, the root on the left and each generation to its right.
  const treeNodeH = nodeHeight(fanDisplay);
  const treeDesc = useMemo(() => laidTree(coupleDescTree, false, treeNodeH), [coupleDescTree, treeNodeH]);
  const treeAnc = useMemo(() => laidTree(trees.ancestors, true, treeNodeH), [trees.ancestors, treeNodeH]);
  const partnerTreeAnc = useMemo(() => laidTree(partnerAnc, true, treeNodeH), [partnerAnc, treeNodeH]);
  const treeBody = (t: ReturnType<typeof laidTree>, desc: boolean, ancNode?: TreeNode) => {
    const paint = t && painter(desc ? undefined : (ancNode ?? trees.ancestors), desc ? coupleDescTree : undefined, t.flat.nodes.map((n) => ({ n })));
    return t ? (
      <TreeSvg
        flat={t.flat}
        width={t.width}
        height={t.height}
        selectedKey={null}
        onSelect={() => {}}
        colorOf={(n) => (paint || undefined)?.(n) ?? (desc && n.key !== t.root.key ? "var(--node-desc)" : "var(--node-main)")}
        tint={tint}
        mainRecords={mainDs.records}
        display={fanDisplay}
        livingNameOf={livingNameOf}
        nodeH={treeNodeH}
        nativeTooltip={false}
      />
    ) : undefined;
  };
  // The compact trees: the same people as a line of text each, no boxes —
  // more of the family in the same picture. No "+N" markers: on paper there
  // is nowhere to continue to.
  const compactDesc = useMemo(
    () => coupleDescTree && layCompact(t, fanDisplay, livingNameOf, { tree: coupleDescTree, mode: "descendants" }, false),
    [t, coupleDescTree, fanDisplay, livingNameOf],
  );
  const compactAnc = useMemo(
    () => trees.ancestors && layCompact(t, fanDisplay, livingNameOf, { tree: trees.ancestors, mode: "ancestors" }, false),
    [t, trees.ancestors, fanDisplay, livingNameOf],
  );
  const partnerCompactAnc = useMemo(
    () => partnerAnc && layCompact(t, fanDisplay, livingNameOf, { tree: partnerAnc, mode: "ancestors" }, false),
    [t, partnerAnc, fanDisplay, livingNameOf],
  );
  const compactBody = (c: CompactChart | undefined, desc: boolean, ancNode?: TreeNode) => {
    const paint = c && painter(desc ? undefined : (ancNode ?? trees.ancestors), desc ? coupleDescTree : undefined, c.flat.nodes.map((n) => ({ n })));
    return c ? (
      <CompactTreeSvg
        flat={c.flat}
        width={c.width}
        height={c.height}
        lines={c.lines}
        notes={c.notes}
        selectedKey={null}
        onSelect={() => {}}
        colorOf={(n) => (paint || undefined)?.(n) ?? sexColorVar(n.sex)}
      />
    ) : undefined;
  };
  const charts = {
    compactDesc: compactBody(compactDesc, true),
    compactAnc: partnerCompactAnc ? (
      <div className="cal-tree-pair">{compactBody(compactAnc, false, trees.ancestors)}{compactBody(partnerCompactAnc, false, partnerAnc)}</div>
    ) : compactBody(compactAnc, false),
    fan: fanBody(fan, (key, gen) => gen > 0 && !key.startsWith(ANCESTOR_KEY_PREFIX), trees.ancestors, fanDescTree, partnerAnc),
    fanAnc: fanBody(fanAnc, () => false, trees.ancestors, undefined, partnerAnc),
    fanDesc: fanBody(fanDesc, (_key, gen) => gen > 0, undefined, fanDescTree),
    treeDesc: treeBody(treeDesc, true),
    treeAnc: partnerTreeAnc ? (
      <div className="cal-tree-pair">{treeBody(treeAnc, false, trees.ancestors)}{treeBody(partnerTreeAnc, false, partnerAnc)}</div>
    ) : treeBody(treeAnc, false),
  };
  const stats = useMemo(() => familyStats(mainDs, roots, thisYear), [mainDs, roots, thisYear]);

  // The map: where the living whom the calendar celebrates last lived — or
  // were born — and, when asked for, the recipient's ancestors; the
  // recipient's nearest first, as they are the names a crowded box writes out.
  const { mapPlace, mapPeople, mapGenerations, mapNames, mapSplit, mapTitle } = work;
  const mapPins = useMemo(() => {
    const relatives = mapPeople === "ancestors" ? [] : data.months.flatMap((m) => m.entries.filter((e) => e.kind !== "memorial").flatMap((e) => e.ids));
    const ancestors = mapPeople === "relatives" ? [] : ancestorGens(mainDs, roots, mapGenerations).keys();
    return residencePins(mainDs, nearestFirst(mainDs, roots, [...relatives, ...ancestors]), mapPlace);
  }, [mainDs, roots, data.months, mapPlace, mapPeople, mapGenerations]);
  const mapKin = useMemo(() => ({
    blood: new Set(relativesInScope(mainDs, roots, 3).keys()),
    descendants: new Set(relativesInScope(mainDs, roots, "descendants").keys()),
  }), [mainDs, roots]);
  // The choices under every map picked: they hold for all of them.
  const mapChecks = (
    <>
      <label className="cal-field">
        <span>{t("calendar.map.place")}</span>
        <SelectMenu
          value={mapPlace}
          onChange={(v) => patch({ mapPlace: v as MapPlace })}
          options={MAP_PLACES.map((k) => ({ value: k, label: t(`calendar.map.place.${k}`) }))}
        />
      </label>
      <label className="cal-field">
        <span>{t("calendar.map.people")}</span>
        <SelectMenu
          value={mapPeople}
          onChange={(v) => patch({ mapPeople: v as MapPeople })}
          options={MAP_PEOPLE.map((k) => ({ value: k, label: t(`calendar.map.people.${k}`) }))}
        />
      </label>
      {mapPeople !== "relatives" && (
        <label className="cal-field">
          <span>{t("calendar.map.generations")}</span>
          <SelectMenu
            value={String(mapGenerations)}
            onChange={(v) => patch({ mapGenerations: Number(v) })}
            options={CHART_GENERATIONS.map((n) => ({ value: String(n), label: String(n) }))}
          />
        </label>
      )}
      <label className="cal-check">
        <input type="checkbox" checked={mapNames} onChange={(e) => patch({ mapNames: e.target.checked })} />
        <span>{t("calendar.map.names")}</span>
      </label>
      <label className="cal-check">
        <input type="checkbox" checked={mapSplit} onChange={(e) => patch({ mapSplit: e.target.checked })} />
        <span>{t("calendar.map.split")}</span>
      </label>
      <label className="cal-field">
        <span>{t("calendar.map.title")}</span>
        <input className="settings-text-input" value={mapTitle} onChange={(e) => patch({ mapTitle: e.target.value })} />
      </label>
    </>
  );
  // The back page carries the map's title as its own, so the map goes without.
  const renderPicture = (pic: Picture, titled = true, onChangePic?: (next: Picture) => void): React.ReactNode => {
    if (pic.kind === "stats") return <StatsCard stats={stats} nameOf={words.name} sexOf={words.sex} />;
    if (pic.kind === "map") {
      return <MapPicture pins={mapPins} nameOf={words.name} names={mapNames} place={mapPlace} split={mapSplit} kin={mapKin} title={titled ? mapTitle.trim() || undefined : undefined} />;
    }
    if (pic.kind !== "photos") return <FittedChart>{charts[pic.kind]}</FittedChart>;
    const resolvedItems: { itemIdx: number; photo: PagePhoto }[] = [];
    const seenUrls = new Set<string>();
    pic.items.forEach((it, itemIdx) => {
      let photo: PagePhoto | undefined;
      if (it.kind !== "file") photo = personPhoto(it.id);
      else {
        const url = ownUrlOf(it);
        if (url) photo = { url };
      }
      if (!photo || seenUrls.has(photo.url)) return;
      seenUrls.add(photo.url);
      resolvedItems.push({ itemIdx, photo: captions ? photo : { url: photo.url } });
    });
    const onSwap =
      onChangePic && resolvedItems.length > 1
        ? (from: number, to: number) => {
            const a = resolvedItems[from]?.itemIdx;
            const b = resolvedItems[to]?.itemIdx;
            if (a === undefined || b === undefined || a === b) return;
            const items = [...pic.items];
            [items[a], items[b]] = [items[b], items[a]];
            onChangePic({ ...pic, items });
          }
        : undefined;
    return <PhotoArea photos={resolvedItems.map((x) => x.photo)} collage={pic.collage} onSwap={onSwap} />;
  };

  const coverPage = (
    <CoverPage
      format={format}
      scheme={scheme}
      year={opts.year}
      title={title}
      name={coverName}
      picture={renderPicture(cover, true, step === 1 ? setCover : undefined)}
      site={site}
      dedication={dedication}
      sideTitle={formatOrientation(format) === "landscape" && cover.kind.startsWith("fan")}
    />
  );
  // Who is who: everyone the calendar celebrates who has a portrait, in the
  // order of the year, one picture each.
  const galleryPeople = useMemo(() => {
    const ids: string[] = [];
    for (const m of data.months) for (const e of m.entries) if (e.kind !== "memorial") for (const id of e.ids) if (!ids.includes(id)) ids.push(id);
    const seen = new Set<string>();
    return ids
      .map((id) => personPhoto(id))
      .filter((p): p is PagePhoto => !!p && !seen.has(p.url) && !!seen.add(p.url));
  }, [data.months, personPhoto]);
  const back = work.back;
  const backPage = back.kind === "none" ? null : (
    <BackPage
      format={format}
      scheme={scheme}
      title={back.kind === "overview" ? String(opts.year) : (back.kind === "map" && mapTitle.trim()) || backKindLabel(t, back.kind, mapPlace)}
      signature={work.signature}
      site={site}
    >
      {back.kind === "overview" ? (
        <YearOverview months={data.months} words={words} entryOpts={entryOpts} />
      ) : back.kind === "gallery" ? (
        <WhoIsWho people={galleryPeople} />
      ) : (
        renderPicture(back, false)
      )}
    </BackPage>
  );

  const monthPage = (i: number) => (
    <MonthPages
      key={i}
      format={format}
      scheme={scheme}
      year={opts.year}
      month={data.months[i]}
      facts={factsOf(i)}
      holidays={holidays}
      picture={renderPicture(monthPicture(i), true, step !== REVIEW_STEP ? (pic) => setMonthPicture(i, pic) : undefined)}
      site={site}
      words={words}
      entryOpts={entryOpts}
      showList={work.showList}
      showFacts={work.showFacts}
      saints={saints ? nameCalendar : undefined}
    />
  );

  // What the pages in front of the reader cannot show whole: a day with more
  // names than its cell holds (the grid marks it "+N"), or a page whose
  // content runs past its foot. Read from the pages as drawn — the print is a
  // copy of them.
  const previewRef = useRef<HTMLDivElement>(null);
  const [tight, setTight] = useState({ days: false, page: false });
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const check = () => {
      const days = !!el.querySelector(".cal-more");
      const page = Array.from(el.querySelectorAll<HTMLElement>(".cal-page")).some((p) => {
        const foot = p.querySelector(".cal-foot");
        const body = p.querySelector<HTMLElement>(".cal-back-body");
        return (!!foot && foot.getBoundingClientRect().bottom > p.getBoundingClientRect().bottom + 1)
          || (!!body && body.scrollHeight > body.clientHeight + 1);
      });
      setTight((prev) => (prev.days === days && prev.page === page ? prev : { days, page }));
    };
    check();
    const seen = new MutationObserver(check);
    seen.observe(el, { childList: true, subtree: true, characterData: true, attributes: true });
    return () => seen.disconnect();
  }, []);

  // The preview's zoom scales the page's width (its em follows), or the
  // review's thumbnails. What sat in the middle of the pane stays there.
  const [zoom, setZoom] = useState(1);
  const shownZoom = useRef(1);
  useLayoutEffect(() => {
    const el = previewRef.current;
    const k = zoom / shownZoom.current;
    shownZoom.current = zoom;
    if (!el || k === 1) return;
    el.scrollLeft = (el.scrollLeft + el.clientWidth / 2) * k - el.clientWidth / 2;
    el.scrollTop = (el.scrollTop + el.clientHeight / 2) * k - el.clientHeight / 2;
  }, [zoom]);
  const zoomTo = (z: number) => setZoom(clampPreviewZoom(z));
  const zoomIn = () => setZoom((z) => clampPreviewZoom(z * ZOOM_STEP));
  const zoomOut = () => setZoom((z) => clampPreviewZoom(z / ZOOM_STEP));
  const resetZoom = () => setZoom(1);
  // The whole page in the pane: never wider than the preview gives it, and
  // smaller where the page is taller than the pane.
  const fitToScreen = () => {
    const el = previewRef.current;
    const sheet = el?.querySelector<HTMLElement>(":scope > .cal-sheet");
    if (!el || !sheet?.offsetHeight) return setZoom(1);
    const cs = getComputedStyle(el);
    const room = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    setZoom(clampPreviewZoom(Math.min(1, room / (sheet.offsetHeight / zoom))));
  };
  useChartShortcuts({ zoomIn, zoomOut, resetZoom, fitToScreen });

  const reviewRef = useRef<HTMLDivElement>(null);
  // Building the print document reads every photo and redraws every chart: the
  // button spins from the press until the print dialog is about to open.
  const [printing, setPrinting] = useState(false);
  // The photos as the review draws them, for the print panel: how sharp each
  // prints depends on the paper picked there. Measured again as photos load
  // and collages settle; nothing is known about a file before it has loaded.
  const [reviewPhotos, setReviewPhotos] = useState<{ sheet: number; px: number }[]>([]);
  const reviewing = step === REVIEW_STEP;
  useEffect(() => {
    const el = reviewRef.current;
    if (!reviewing || !el) return;
    const check = () => {
      const next = measurePhotos(el);
      setReviewPhotos((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    check();
    el.addEventListener("load", check, true); // an image's load does not bubble
    const seen = new MutationObserver(check);
    seen.observe(el, { childList: true, subtree: true, attributes: true });
    return () => {
      el.removeEventListener("load", check, true);
      seen.disconnect();
    };
  }, [reviewing]);
  const sheetLabel = (i: number) =>
    i === 0 ? t("calendar.step.cover")
      : i <= data.months.length ? monthName(i18n.language, i)
      : t("calendar.step.back");
  const print = async (paper: PaperSize) => {
    const el = reviewRef.current;
    if (!el || printing) return;
    setPrinting(true);
    setArchiveError(undefined);
    try {
      await afterPaint();
      const doc = await printSource(el, paper);
      await new Promise<void>((opened) => printDocument(doc, opened));
    } catch (err) {
      console.error("[ged-merge] calendar print failed:", err);
      setArchiveError("calendar.printFailed");
    } finally {
      setPrinting(false);
    }
  };
  const printSource = async (el: HTMLElement, paper: PaperSize) => {
    // Photos point at object URLs, which mean nothing outside this page: each
    // goes into the print document as data, read once however often it is used.
    const images = new Map<string, string>();
    const pages = await Promise.all(Array.from(el.querySelectorAll<HTMLElement>(".cal-page")).map(async (page) => {
      const clone = page.cloneNode(true) as HTMLElement;
      // A chart is drawn with the app's stylesheet; the print document has
      // none, so each goes over as a standalone SVG with its styles baked in.
      const live = page.querySelectorAll<SVGSVGElement>(".cal-chart svg");
      const clones = clone.querySelectorAll<SVGSVGElement>(".cal-chart svg");
      for (let k = 0; k < live.length; k++) {
        clones[k]?.replaceWith((await prepareDiagram(live[k])).clone);
      }
      await embedImages(clone, images);
      return `<div class="cal-leaf">${clone.outerHTML}</div>`;
    }));
    const coverNameText = noteToText(coverName).replace(/\s+/g, " ").trim();
    const docTitle = `${noteToText(title).replace(/\s+/g, " ").trim()} ${opts.year}${coverNameText ? ` — ${coverNameText}` : ""}`;
    return (`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(docTitle)}</title>
<style>${CALENDAR_CSS}${calendarPrintCss(printGeometry(format, paper))}</style></head><body><div class="cal-sheet">${pages.join("")}</div></body></html>`);
  };
  // The review draws every page at once: the spinner is painted before it does.
  const [opening, setOpening] = useState(false);
  const openReview = () => {
    setOpening(true);
    void afterPaint().then(() => {
      setStep(REVIEW_STEP);
      setOpening(false);
    });
  };

  const setMonthPicture = (i: number, pic: Picture) => setMonthPictures((prev) => { const next = [...prev]; next[i] = pic; return next; });
  const toggleFact = (i: number, k: number) => setMonthFacts((prev) => {
    const next = [...prev];
    const m = data.months[i];
    const cur = next[i] ?? m.facts.map(factKey);
    const key = factKey(m.candidates[k]);
    next[i] = cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key];
    return next;
  });

  const monthIndex = step - MONTH_STEP0;
  const stepName = (s: number) =>
    s === 0 ? t("calendar.step.settings")
      : s === 1 ? t("calendar.step.cover")
        : s === REVIEW_STEP ? t("calendar.step.review")
          : s === BACK_STEP ? t("calendar.step.back")
          : `${monthName(i18n.language, s - MONTH_STEP0 + 1)} (${s - MONTH_STEP0 + 1}/12)`;
  const goToStep = (s: number) => (s === REVIEW_STEP ? openReview() : setStep(s));

  let panel: React.ReactNode;
  let preview: React.ReactNode;
  if (step === 0) {
    panel = (
      <>
        <label className="cal-field">
          <span>{t("calendar.recipient")}</span>
          <StartPersonSelector
            individuals={mainDs.individuals}
            startId={rootId}
            onChange={(id) => { setBegun(id); setPartnerChoice(undefined); onRootChange(id); }}
            icon="search"
            placeholder={t("calendar.recipient")}
            tooltip={t("calendar.recipient.tooltip")}
          />
        </label>
        {partners.length === 1 && (
          <label className="cal-check">
            <input
              type="checkbox"
              checked={!!partnerId}
              onChange={(e) => { begin(); setPartnerChoice(e.target.checked ? partners[0] : undefined); }}
            />
            <span>{t("calendar.couple.with", { name: nameOf(mainDs.individuals.get(partners[0])!) })}</span>
          </label>
        )}
        {partners.length > 1 && (
          <label className="cal-field">
            <span>{t("calendar.couple.partner")}</span>
            <SelectMenu
              value={partnerId ?? ""}
              onChange={(v) => { begin(); setPartnerChoice(v || undefined); }}
              options={[
                { value: "", label: t("calendar.couple.none") },
                ...partners.map((id) => ({ value: id, label: nameOf(mainDs.individuals.get(id)!) })),
              ]}
            />
          </label>
        )}
        <label className="cal-field">
          <span>{t("calendar.year")}</span>
          <SelectMenu
            value={String(opts.year)}
            onChange={(v) => setOpts({ ...opts, year: Number(v) })}
            options={yearChoices(thisYear).map((y) => ({ value: String(y), label: String(y) }))}
          />
        </label>
        <label className="cal-field">
          <span>{t("calendar.format")}</span>
          <SelectMenu
            value={format}
            onChange={(v) => setFormat(v as CalendarFormat)}
            options={CALENDAR_FORMATS.map((f) => ({ value: f, label: t(`calendar.format.${f}`) }))}
          />
        </label>
        <div className="cal-field">
          <span>{t("calendar.scheme")}</span>
          <div className="cal-schemes" role="radiogroup" aria-label={t("calendar.scheme")}>
            {CALENDAR_SCHEMES.map((k) => {
              const p = PALETTES[k];
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={scheme === k}
                  className={`nav-btn cal-scheme${scheme === k ? " active" : ""}`}
                  onClick={() => setScheme(k)}
                >
                  <span className="cal-swatches" aria-hidden="true">
                    {[p.accent, p.anniversary, p.holiday, p.tint].map((c, i) => <span key={i} style={{ background: c }} />)}
                  </span>
                  {t(`calendar.scheme.${k}`)}
                </button>
              );
            })}
          </div>
        </div>
        <label className="cal-field">
          <span>{t("calendar.scope")}</span>
          <SelectMenu
            value={String(opts.scope)}
            onChange={(v) => setOpts({ ...opts, scope: v === "descendants" ? "descendants" : (Number(v) as CalendarScope) })}
            options={SCOPES.map((s) => ({ value: String(s), label: t(`calendar.scope.${s}`) }))}
          />
        </label>
        <label className="cal-field">
          <span>{t("calendar.names")}</span>
          <SelectMenu
            value={livingNames}
            onChange={(v) => setLivingNames(v as LivingNames)}
            options={LIVING_NAMES.map((k) => ({ value: k, label: t(`calendar.names.${k}`) }))}
          />
        </label>
        <label className="cal-check">
          <input type="checkbox" checked={showAge} disabled={large} onChange={(e) => setShowAge(e.target.checked)} />
          <span>{t("calendar.showAge")}</span>
        </label>
        <label className="cal-check">
          <input type="checkbox" checked={large} onChange={(e) => setLarge(e.target.checked)} />
          <span>{t("calendar.large")}</span>
        </label>
        <label className="cal-check">
          <input type="checkbox" checked={work.showList} disabled={large} onChange={(e) => setShowList(e.target.checked)} />
          <span>{t("calendar.showList")}</span>
        </label>
        <label className="cal-check">
          <input type="checkbox" checked={work.showFacts} onChange={(e) => setShowFacts(e.target.checked)} />
          <span>{t("calendar.showFacts")}</span>
        </label>
        <label className="cal-check">
          <input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} />
          <span>{t("calendar.captions")}</span>
        </label>
        <label className="cal-check">
          <input type="checkbox" checked={opts.partners} onChange={(e) => setOpts({ ...opts, partners: e.target.checked })} />
          <span>{t("calendar.partners")}</span>
        </label>
        <label className="cal-field">
          <span>{t("calendar.memorial")}</span>
          <SelectMenu
            value={String(opts.memorial)}
            onChange={(v) => setOpts({ ...opts, memorial: v === "off" || v === "lifetime" ? v : (Number(v) as MemorialMode) })}
            options={MEMORIALS.map((m) => ({ value: String(m), label: t(`calendar.memorial.${m}`) }))}
          />
        </label>
        <label className="cal-field">
          <span>{t("calendar.holidays")}</span>
          <SelectMenu
            value={country}
            onChange={(v) => setCountry(v as CountryChoice)}
            options={[
              { value: "none", label: t("calendar.holidays.none") },
              ...HOLIDAY_COUNTRIES.map((c) => ({ value: c, label: t(`calendar.holidays.${c}`) })),
            ]}
          />
        </label>
        <label className="cal-check">
          <input type="checkbox" checked={nameDays} onChange={(e) => patch({ nameDays: e.target.checked })} />
          <span>{t("calendar.nameDays")}</span>
        </label>
        <label className="cal-check">
          <input type="checkbox" checked={saints} onChange={(e) => patch({ saints: e.target.checked })} />
          <span>{t("calendar.saints")}</span>
        </label>
        {(nameDays || saints) && (
          <label className="cal-field">
            <span>{t("calendar.nameCalendar")}</span>
            <SelectMenu
              value={nameCalendar}
              onChange={(v) => patch({ nameCalendar: v as NameCalendar })}
              options={NAME_CALENDARS.map((c) => ({ value: c, label: t(`calendar.holidays.${c}`) }))}
            />
          </label>
        )}
        {nameDays && <p className="settings-hint">{t("calendar.nameDays.hint")}</p>}
        <p className="settings-hint">{t("calendar.summary", { n: data.months.reduce((n, m) => n + m.entries.length, 0) })}</p>
      </>
    );
    preview = monthPage(new Date().getMonth());
  } else if (step === 1) {
    panel = (
      <>
        {/* Formatted as a note is: bold, italic, a link. */}
        <div className="cal-field">
          <span>{t("calendar.title")}</span>
          <RichNoteInput
            text={work.title}
            onInput={(title) => patch({ title })}
            onBlur={() => {}}
            onClear={() => patch({ title: "" })}
            className="edit-input"
            placeholder={t("calendar.cover.title")}
            title={t("calendar.title")}
            t={t}
          />
        </div>
        <div className="cal-field">
          <span>{t("calendar.coverName")}</span>
          <RichNoteInput
            text={coverName}
            onInput={(v) => patch({ coverName: v })}
            onBlur={() => {}}
            onClear={() => patch({ coverName: "" })}
            className="edit-input"
            placeholder={t("calendar.coverName.placeholder")}
            title={t("calendar.coverName")}
            t={t}
          />
        </div>
        <div className="cal-field">
          <span>{t("calendar.dedication")}</span>
          <RichNoteInput
            text={dedication}
            onInput={setDedication}
            onBlur={() => {}}
            onClear={() => setDedication("")}
            className="edit-input cal-dedication-input"
            placeholder={t("calendar.dedication.placeholder")}
            title={t("calendar.dedication")}
            t={t}
          />
        </div>
        <PicturePicker people={coverPeople} value={cover} onChange={setCover} personPhoto={personPhoto} words={words} chartChecks={chartChecks} mapChecks={mapChecks} mapPlace={mapPlace} ownUrlOf={ownUrlOf} addOwnFiles={addOwnFiles} />
      </>
    );
    preview = coverPage;
  } else if (step === REVIEW_STEP) {
    panel = (
      <>
        <p className="settings-hint">{t("calendar.review.hint")}</p>
        <CalendarPrintPanel
          key={format}
          format={format}
          photos={reviewPhotos.map((p) => ({ label: sheetLabel(p.sheet), px: p.px }))}
          printing={printing}
          onPrint={(paper) => void print(paper)}
        />
      </>
    );
    preview = (
      <div className="cal-review" ref={reviewRef}>
        <div className="cal-sheet">{coverPage}</div>
        {data.months.map((_, i) => <div key={i} className="cal-sheet cal-review-month">{monthPage(i)}</div>)}
        {backPage && <div className="cal-sheet">{backPage}</div>}
      </div>
    );
  } else if (step === BACK_STEP) {
    panel = (
      <>
        <label className="cal-field">
          <span>{t("calendar.back")}</span>
          <SelectMenu
            value={work.back.kind}
            onChange={(v) => setBack({ kind: v } as Back)}
            options={BACK_KINDS.map((k) => ({ value: k, label: backKindLabel(t, k, mapPlace) }))}
          />
        </label>
        {isChart(work.back.kind) && chartChecks}
        {work.back.kind === "map" && mapChecks}
        {work.back.kind !== "none" && (
          <label className="cal-field">
            <span>{t("calendar.signature")}</span>
            <input
              className="settings-text-input"
              value={work.signature}
              placeholder={t("calendar.signature.placeholder")}
              onChange={(e) => setSignature(e.target.value)}
            />
          </label>
        )}
      </>
    );
    preview = backPage ?? <p className="settings-hint">{t("calendar.back.none")}</p>;
  } else {
    const m = data.months[monthIndex];
    const picked = monthFacts[monthIndex] ?? m.facts.map(factKey);
    panel = (
      <>
        <h3 className="cal-panel-head">{t("calendar.photo")}</h3>
        <PicturePicker
          people={monthPeople[monthIndex]}
          value={monthPicture(monthIndex)}
          onChange={(pic) => setMonthPicture(monthIndex, pic)}
          personPhoto={personPhoto}
          words={words}
          chartChecks={chartChecks}
          mapChecks={mapChecks}
          mapPlace={mapPlace}
          ownUrlOf={ownUrlOf}
          addOwnFiles={addOwnFiles}
        />
        <h3 className="cal-panel-head">{t("calendar.facts.title")}</h3>
        {m.candidates.length ? (
          <ul className="cal-fact-list">
            {m.candidates.map((f, k) => (
              <li key={k}>
                <label className="cal-check">
                  <input type="checkbox" checked={picked.includes(factKey(f))} onChange={() => toggleFact(monthIndex, k)} />
                  <span>
                    <span className="cal-fact-when-ui">{factDate(t, i18n.language, f.date)} · {yearsAgo(t, f.yearsAgo)}</span>
                    {" "}{factSentence(t, words, f)}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="settings-hint">{t("calendar.facts.none")}</p>
        )}
      </>
    );
    preview = monthPage(monthIndex);
  }

  return (
    <ChartPage
      backLabel={backLabel}
      onBack={onBack}
      title={root ? <ChartRootTitle name={recipientName} sexCls={partner ? "" : sexClass(root.sex)} years={partner ? "" : lifespanOf(root)} kind={t("calendar.button")} /> : t("calendar.button")}
      controlsLeft={kindSwitcher}
    >
      <style>{CALENDAR_CSS}</style>
      <div className="cal-wizard">
        <div className="cal-panel">
          <div className="cal-steps">
            <button type="button" className="nav-btn icon-only" disabled={step === 0 || opening} onClick={() => setStep(step - 1)} title={t("calendar.prev")} aria-label={t("calendar.prev")}>‹</button>
            <span className="cal-step-label" aria-busy={opening}>
              <SelectMenu
                value={String(step)}
                onChange={(v) => goToStep(Number(v))}
                options={Array.from({ length: REVIEW_STEP + 1 }, (_, s) => ({ value: String(s), label: stepName(s) }))}
                ariaLabel={t("calendar.step.pick")}
                disabled={opening}
              />
              {opening && <span className="spinner" aria-hidden="true" />}
            </span>
            <button type="button" className="nav-btn icon-only" disabled={step === REVIEW_STEP || opening} onClick={() => goToStep(step + 1)} title={t("calendar.next")} aria-label={t("calendar.next")}>›</button>
          </div>
          <div className="cal-panel-body">{panel}</div>
          {step !== REVIEW_STEP && (
            <button type="button" className="nav-btn cal-to-review" disabled={opening} onClick={openReview}>{t("calendar.toReview")}</button>
          )}
          <div className="cal-archive-row">
            <button type="button" className="nav-btn" onClick={() => void saveArchive()}>{t("calendar.archive.save")}</button>
            <button type="button" className="nav-btn" onClick={() => archiveInputRef.current?.click()}>{t("calendar.archive.load")}</button>
            <input
              ref={archiveInputRef}
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void loadArchive(file);
                e.target.value = "";
              }}
            />
          </div>
          {archiveError && <p className="settings-hint cal-tight" role="alert">{t(archiveError)}</p>}
          {tight.days && <p className="settings-hint cal-tight" role="status">{t("calendar.overflow.days")}</p>}
          {tight.page && <p className="settings-hint cal-tight" role="status">{t("calendar.overflow.page")}</p>}
          {!persistWorkspace && <p className="settings-hint">{t("calendar.notKept")}</p>}
        </div>
        <div className="cal-preview-wrap" style={{ "--cal-zoom": zoom } as React.CSSProperties}>
          <div ref={previewRef} className={`cal-preview cal-preview-${format}`}>
            {step === REVIEW_STEP ? preview : <div className="cal-sheet">{preview}</div>}
          </div>
          <ZoomControls zoom={zoom} onZoomIn={zoomIn} onZoomOut={zoomOut} onFit={fitToScreen} onSetZoom={zoomTo} />
        </div>
      </div>
    </ChartPage>
  );
}

/** Choose what fills a page's picture area: photos — a suggested person's, or
 *  files of your own, up to {@link MAX_PHOTOS}, laid out as a collage when
 *  there are several — or a chart. */
function PicturePicker({
  people, value, onChange, personPhoto, words, chartChecks, mapChecks, mapPlace, ownUrlOf, addOwnFiles,
}: {
  /** What the charts write under a name, offered while a chart is picked. */
  chartChecks: React.ReactNode;
  /** What the maps show, offered while the map is picked. */
  mapChecks: React.ReactNode;
  mapPlace: MapPlace;
  people: string[];
  value: Picture;
  onChange: (pic: Picture) => void;
  personPhoto: (id: string) => PagePhoto | undefined;
  words: PersonWords;
  ownUrlOf: (f: Extract<PhotoItem, { kind: "file" }>) => string;
  addOwnFiles: (files: File[]) => PhotoItem[];
}) {
  const { t } = useTranslation();
  const media = useMediaFolder();
  const fileRef = useRef<HTMLInputElement>(null);
  const photos = value.kind === "photos" ? value : { kind: "photos" as const, items: [], collage: "scattered" as CollageStyle };
  const toggle = (it: PhotoItem) => {
    const has = photos.items.some((x) => sameItem(x, it));
    const items = has ? photos.items.filter((x) => !sameItem(x, it)) : [...photos.items, it].slice(-MAX_PHOTOS);
    onChange({ ...photos, items });
  };
  const files = photos.items.filter((x): x is Extract<PhotoItem, { kind: "file" }> => x.kind === "file");
  return (
    <div className="cal-picture-picker">
      <label className="cal-field">
        <span>{t("calendar.picture")}</span>
        <SelectMenu
          value={value.kind}
          onChange={(v) => {
            const k = v as Picture["kind"];
            onChange(k === "photos" ? photos : { kind: k });
          }}
          options={PICTURE_KINDS.map((k) => ({ value: k, label: pictureLabel(t, k, mapPlace) }))}
        />
      </label>
      {isChart(value.kind) && chartChecks}
      {value.kind === "map" && mapChecks}
      {value.kind === "photos" && (
        <>
          <div className="cal-photo-picker">
            {people.map((id) => {
              const p = personPhoto(id);
              const active = photos.items.some((x) => x.kind === "person" && x.id === id);
              return (
                <button key={id} type="button" aria-pressed={active} className={`cal-thumb${active ? " active" : ""}`} title={words.name(id)} onClick={() => toggle({ kind: "person", id })}>
                  {p ? <img src={p.url} alt="" /> : <span>{words.given(id)}</span>}
                </button>
              );
            })}
            {files.map((f) => {
              const url = ownUrlOf(f);
              return (
                <button key={f.id} type="button" aria-pressed className="cal-thumb active" title={f.name} onClick={() => toggle(f)}>
                  {url ? <img src={url} alt="" /> : <span>{f.name}</span>}
                </button>
              );
            })}
            <button type="button" className="nav-btn" onClick={() => fileRef.current?.click()}>{t("calendar.photo.own")}</button>
            <button type="button" className={`nav-btn${photos.items.length ? "" : " active"}`} onClick={() => onChange({ ...photos, items: [] })}>{t("calendar.photo.none")}</button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                const added = addOwnFiles([...(e.target.files ?? [])]);
                if (added.length) onChange({ ...photos, items: [...photos.items, ...added].slice(-MAX_PHOTOS) });
                e.target.value = "";
              }}
            />
          </div>
          <p className="settings-hint">{t("calendar.photo.max", { n: MAX_PHOTOS })}</p>
          {photos.items.length > 1 && (
            <Segmented
              label={t("calendar.collage")}
              value={photos.collage}
              onChange={(collage) => onChange({ ...photos, collage })}
              items={COLLAGE_STYLES.map((k) => ({ key: k, label: t(`calendar.collage.${k}`) }))}
            />
          )}
          {!media.folderName && (
            <p className="settings-hint">
              {t("calendar.photo.noFolder")}{" "}
              <button type="button" className="link-button" onClick={() => void media.openFolder()}>{t("calendar.photo.linkFolder")}</button>
            </p>
          )}
        </>
      )}
    </div>
  );
}
