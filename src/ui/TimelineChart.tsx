import { isBinarySex } from "../gedcom/sex";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Dataset } from "../gedcom/types";
import { buildTimeline, familyDepth, type TimelineRow } from "../chart/timeline";
import { blurYear } from "../chart/lineageYears";
import { ageStandalone, formatMarriage, lifespanLine, livingLabelFor, marriageApprox, placeLine } from "../chart/nodeDisplay";
import { lifespanAge, lifespanTooltipOf } from "../gedcom/age";
import { PAD, type ChartNode } from "../chart/treeLayout";
import { useTreeCanvas } from "./useTreeCanvas";
import { ChartZoom } from "./ChartZoom";
import { ChartFindBox } from "./ChartFindBox";
import { useChartFind } from "./useChartFind";
import { createKinshipResolver, lineageClass } from "../match/kinship";
import { individualFieldRows } from "../review/fields";
import { ChartPage } from "./ChartPage";
import { ChartRootTitle } from "./ChartRootTitle";
import { YearsText } from "./YearsText";
import { lifespanApproxOf, type YearsApprox } from "../gedcom/lifespan";
import { useStableHandler } from "./edit/useStableHandler";
import { collectFirstFilePath, TreeNodePhoto } from "./PersonMedia";
import { useMediaFolder } from "./MediaFolderContext";
import { sexClass, sexColorVar } from "./sex";
import { TreeNodePanel } from "./TreeNodePanel";
import { ZoomControls } from "./ZoomControls";
import { chartSlug } from "./exportSvg";
import { ChartExportMenu } from "./ChartExportMenu";
import { ChartSettings } from "./ChartSettings";
import { marriedNameOverride, useChartSettings } from "./ChartSettingsContext";
import { useDateDisplayKey, useNameOf, useSettingsSlice } from "./SettingsContext";
import { useLivingNameOf } from "./useLivingName";
import { useChartShortcuts } from "../keyboard/useChartShortcuts";
import { useNodeColorer } from "./useNodeColorer";
import { positionsById, useBloodTrees } from "./useBloodTrees";
import { OWN_BRANCH } from "../chart/kinshipWheel";
import { ChartLegend } from "./ChartLegend";
import { usePublishedSettings } from "./PublishedView";
import { useHistoryEvents } from "./useHistoryEvents";
import { TimelineLayoutTabs } from "./ChartKindTabs";

// Full-page family Timeline: the root person and their immediate family
// (parents, siblings, spouses, children) as horizontal lifespan bars on a
// shared year axis — a "family through time" strip. Dated life events show as
// dots on the root's bar and marriages as ⚭ markers; clicking a bar opens the
// shared detail panel, from which the timeline can be re-rooted.

// The root person's bar keeps the full-strength accent; family bars are the
// same pine faded toward the panel, so the root stands out by intensity in
// both themes (in light mode --accent and --node-main are nearly the same
// green, so a hue difference alone wouldn't read).
/** The preferences this file reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). */
const SETTINGS_KEYS = ["showKinship"] as const;

const COLOR_PERSON = "var(--accent)";
const COLOR_FAMILY = "color-mix(in srgb, var(--node-main) 45%, var(--panel))";

// ── Geometry (native, pre-zoom pixels) ───────────────────────────────────────
const PX_PER_YEAR = 14;
// How much of the years before the root person the chart opens on (see `laid`) —
// about a generation, so their parents are already on the bar when it opens.
const OPEN_LEAD_YEARS = 30;
/** Top ruler band holding the year labels. */
const AXIS_H = 26;
const ROW_H = 46;
/** Bar band inside a row: the name line sits above it. */
const BAR_Y = 24;
/** Photo thumbnail, drawn above the bar with its left edge on the birth year.
 *  While photos show, rows grow by {@link PHOTO_SHIFT} and the bar band moves
 *  down the same amount, so the thumbnail never covers the bar. */
const PHOTO_SIZE = 34;
const PHOTO_Y = 4;
const PHOTO_SHIFT = 18;
const BAR_H = 12;
/** Height of the name line at the usual text size: a larger Text size pushes
 *  the bar down by what the line grows. */
const NAME_H = 13;
/** Room kept for the label of a bar that starts near the right edge. */
const LABEL_ROOM = 220;
/** Residence strip: a thin band just under the bar; rows grow by its height
 *  (plus a gap) when it's on, pushing the under-bar label lane down. */
const STRIP_H = 4;
const STRIP_GAP = 2;
/** Estimated half-width per character of a 10.5px lane label, for greedy
 *  collision-skipping (labels that would overlap are dropped; tooltips remain). */
const LANE_CHAR_HW = 2.75;
/** Minimum spacing between on-bar event marks; closer ones merge into one
 *  mark with a combined tooltip (a glyph half over a dot reads as clutter). */
const MARK_MIN_GAP = 10;
/** Baseline shift that puts a glyph's *ink* centre on a target line, measured
 *  once per glyph by drawing it on a canvas and scanning the painted rows.
 *  Font-metric guessing (dominant-baseline) can't do this: the ink of * and ~
 *  sits high in the em box, and ⌂ often comes from a fallback font whose
 *  metrics differ from the app face entirely. */
const glyphShiftCache = new Map<string, number>();
function glyphDy(glyph: string): number {
  let v = glyphShiftCache.get(glyph);
  if (v === undefined) {
    v = 4; // fallback ≈ half a cap height, if canvas is unavailable
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      const baseline = 24;
      ctx.font = `600 11px ${getComputedStyle(document.body).fontFamily}`;
      ctx.textAlign = "center";
      ctx.fillText(glyph, 16, baseline);
      const data = ctx.getImageData(0, 0, 32, 32).data;
      let minY = -1;
      let maxY = -1;
      for (let yy = 0; yy < 32; yy++) {
        for (let xx = 0; xx < 32; xx++) {
          if (data[(yy * 32 + xx) * 4 + 3] > 0) {
            if (minY < 0) minY = yy;
            maxY = yy;
            break;
          }
        }
      }
      if (maxY >= 0) v = baseline - (minY + maxY) / 2;
    }
    glyphShiftCache.set(glyph, v);
  }
  return v;
}
/** Length of the open-end taper (unknown death / still living). */
const TAPER_W = 12;

/** Axis ticks come every decade — at the fixed year scale they're always
 *  140px apart, so density never needs to adapt to the span. */
const TICK_STEP = 10;
const NO_ROWS: TimelineRow[] = [];

/** Historical-event labels: lanes between the year ruler and the first row.
 *  A label that fits no lane is dropped; its rule keeps the tooltip. */
const HIST_LANE_H = 19;
const HIST_LANES = 4;
/** Estimated width per character of an 11px label, for lane packing. */
const HIST_CHAR_W = 5.8;

interface Props {
  mainDs: Dataset;
  rootId: string;
  startId?: string;
  /** Main ids with unsaved edits — those rows show the "M" chip. */
  /** Translated label for where Back lands (App knows the hub's origin). */
  backLabel: string;
  onBack: () => void;
  /** Jump to a person in Edit mode (closes the hub). */
  onNavigate?: (id: string) => void;
  /** The Charts-hub kind switcher, rendered in the controls row. */
  kindSwitcher?: React.ReactNode;
  /** Re-root on another person. The hub owns the root (and records it in browser
   *  history), so a re-root here comes back down as a new `rootId`. */
  onRootChange: (id: string) => void;
}

export function TimelineChart({ mainDs, rootId: currentRootId, startId, backLabel, onBack, onNavigate, kindSwitcher, onRootChange }: Props) {
  const { t } = useTranslation();
  const { settings } = useChartSettings();
  const nameOf = useNameOf(marriedNameOverride(settings.showMarriedName));
  const livingNameOf = useLivingNameOf();
  const appSettings = useSettingsSlice(SETTINGS_KEYS);
  // Identity-stable, so the memoized row handlers below don't rebuild every
  // render just because App passes a fresh callback.
  const changeRoot = useStableHandler(onRootChange);

  // Kinship-to-start adds nothing while the timeline is rooted on the start
  // person themselves — every row's role already says the same thing.
  const showKinship = settings.showKinship && appSettings.showKinship && !!startId && startId !== currentRootId;

  // How far the chart reaches: the shared Generations choice, which for the
  // timeline counts both ways at once — ancestors above, descendants below.
  const limit = settings.maxGenerations;
  // The family website leaves out the living it publishes without details:
  // their rows would be empty bars. With nobody left, the chart says so.
  const reduced = usePublishedSettings()?.reduced;
  const dateDisplay = useDateDisplayKey();
  const data = useMemo(() => {
    // The rows carry dates as the screen writes them: a new Date display builds them anew.
    void dateDisplay;
    const built = buildTimeline(t, mainDs, currentRootId, nameOf, undefined, limit);
    if (!built || !reduced?.size) return built;
    const rows = built.rows.filter((r) => !reduced.has(r.id));
    return rows.length ? { ...built, rows } : { rows };
  }, [t, mainDs, currentRootId, nameOf, limit, reduced, dateDisplay]);
  // What the stepper's "of N" counts: the deeper of the two directions, always
  // the full family, so raising the limit never has to rebuild anything first.
  const depth = useMemo(() => familyDepth(mainDs, currentRootId), [mainDs, currentRootId]);

  // Photos need a loaded media folder.
  const { folderName } = useMediaFolder();
  const photosOn = settings.showPhoto && !!folderName;

  // Timeline-only options: whose bars carry event dots, the under-bar event
  // labels, and the residence strip (which shifts the label lane down).
  const eventsScope = settings.timelineEvents;
  const labelsOn = settings.timelineEventLabels;
  const stripOn = settings.showResidence;
  // A larger Text size makes the name line taller: the photo, the bar and
  // everything under it move down by the difference.
  const textScale = settings.timelineTextScale;
  const textShift = Math.round((textScale - 1) * NAME_H);
  const barY = BAR_Y + textShift + (photosOn ? PHOTO_SHIFT : 0);
  const rowH = ROW_H + textShift + (photosOn ? PHOTO_SHIFT : 0) + (stripOn ? STRIP_H + STRIP_GAP : 0);
  const laneY = barY + BAR_H + 10 + (stripOn ? STRIP_H + STRIP_GAP : 0);

  // Historical events over the axis, picked by where and when the people on
  // the chart lived.
  const history = useHistoryEvents(
    mainDs,
    data?.rows ?? NO_ROWS,
    data?.minYear === undefined ? undefined : Math.floor(data.minYear / TICK_STEP) * TICK_STEP,
    data?.maxYear === undefined ? undefined : Math.ceil(data.maxYear / TICK_STEP) * TICK_STEP,
  );

  // Axis domain: the data range rounded outward to whole decades, so the chart
  // always opens and closes on a labelled gridline (e.g. 1930 … 2030).
  const geom = useMemo(() => {
    if (!data || data.minYear === undefined || data.maxYear === undefined) return undefined;
    const x0 = Math.floor(data.minYear / TICK_STEP) * TICK_STEP;
    const x1 = Math.ceil(data.maxYear / TICK_STEP) * TICK_STEP;
    const contentW = (x1 - x0) * PX_PER_YEAR;
    const xOf = (year: number) => (year - x0) * PX_PER_YEAR;
    const ticks: number[] = [];
    for (let y = x0; y <= x1; y += TICK_STEP) ticks.push(y);
    // Pack the event labels greedily into the lanes under the ruler, in year
    // order, each into the first lane where it clears its left neighbour.
    const laneEnd: number[] = [];
    const events = history.map((e) => {
      const text = e.text;
      const x = xOf(e.from);
      let lane: number | undefined = laneEnd.findIndex((end) => x >= end);
      if (lane < 0) lane = laneEnd.length < HIST_LANES ? laneEnd.length : undefined;
      const w = e.to !== undefined ? (e.to - e.from) * PX_PER_YEAR : 0;
      // A span's bracket holds the lane to its last year, so the next label
      // there can't sit over it.
      if (lane !== undefined) laneEnd[lane] = x + Math.max(text.length * HIST_CHAR_W, w) + 10;
      return { ...e, text, x, w, lane };
    });
    // The rows start below the ruler and the lanes in use.
    const topH = AXIS_H + laneEnd.length * HIST_LANE_H;
    const contentH = topH + data.rows.length * rowH;
    return { x0, x1, contentW, contentH, topH, xOf, ticks, events };
  }, [data, rowH, history]);

  // Kinship-to-start resolver: one start-side pedigree walk, per-target caching.
  const kinship = useMemo(
    () => (startId ? createKinshipResolver(mainDs, startId, t) : undefined),
    [mainDs, startId, t],
  );

  // Kinship from the chart's own root, which is what a row's role means; the
  // resolver above answers the other question (kinship to the start person).
  const rootKinship = useMemo(
    () => createKinshipResolver(mainDs, currentRootId, t),
    [mainDs, currentRootId, t],
  );

  // Redact people inferred to be living: label only (a bar would betray the
  // dates), name replaced by their kinship to the start person or "Living".
  const redacted = useCallback(
    (row: TimelineRow) => settings.privacyLiving && (row.living || !!row.private),
    [settings.privacyLiving],
  );
  const rowName = useCallback(
    (row: TimelineRow) => {
      if (!redacted(row)) return row.name;
      return livingNameOf(mainDs.individuals.get(row.id)) || kinship?.label(row.id) || livingLabelFor(t, row.sex);
    },
    [redacted, kinship, t, livingNameOf, mainDs],
  );

  // Position each row for useTreeCanvas (rows satisfy ChartNode once they get
  // an x/y); the root person's row pins the initial scroll.
  const rows = useMemo(() => data?.rows ?? [], [data]);
  // Where a hidden person's bar starts: the middle of their birth decade.
  // Siblings who land on the same blurred year would sit exactly one under the
  // other, so each younger one (rows run oldest first) moves on two years.
  const blurredFrom = useMemo(() => {
    const out = new Map<string, number>();
    const taken = new Map<string, number>();
    for (const r of rows) {
      if (r.from === undefined || !redacted(r)) continue;
      const year = blurYear(r.from);
      const family = mainDs.individuals.get(r.id)?.childOf[0] ?? r.id;
      const key = `${family}:${year}`;
      const n = taken.get(key) ?? 0;
      taken.set(key, n + 1);
      out.set(r.key, year + 2 * n);
    }
    return out;
  }, [rows, redacted, mainDs]);
  // The shared Color axis over everyone on the chart; on the plain axis the
  // root's bar keeps the accent and the family the muted green.
  // A row's family line is where the person stands in the blood trees — a
  // grandparent's line above the root, a child's below; everyone else (the
  // root, parents, siblings, spouses) shares the root's own.
  const trees = useBloodTrees(mainDs, currentRootId);
  const lineOf = useMemo(() => positionsById(trees), [trees]);
  const posOf = useCallback(
    (r: TimelineRow) => ({ gen: r.gen, branch: lineOf.get(r.id)?.branch ?? OWN_BRANCH }),
    [lineOf],
  );
  const subjects = useMemo(
    () => rows.map((r) => ({ indi: mainDs.individuals.get(r.id), pos: posOf(r) })),
    [rows, mainDs, posOf],
  );
  const colorer = useNodeColorer(mainDs, subjects, trees.branches);
  const colorFor = useMemo(
    () => (row: (typeof rows)[number]) =>
      colorer.colorFor(mainDs.individuals.get(row.id), posOf(row)) ?? (row.role === "person" ? COLOR_PERSON : COLOR_FAMILY),
    [colorer, mainDs, posOf],
  );
  const nodesByKey = useMemo(() => {
    const m = new Map<string, TimelineRow & ChartNode>();
    rows.forEach((r, i) => {
      const x = geom && r.from !== undefined ? geom.xOf(r.from) : 0;
      m.set(r.key, { ...r, x, y: (geom?.topH ?? AXIS_H) + i * rowH });
    });
    return m;
  }, [rows, geom, rowH]);
  const laid = useMemo(() => {
    if (!geom) return undefined;
    const rootRow = rows.find((r) => r.role === "person");
    const placed = (rootRow && nodesByKey.get(rootRow.key)) ?? [...nodesByKey.values()][0];
    if (!placed) return undefined;
    // Open on the person's own bar, one generation of years to its left — far
    // enough back that the parents' bars are already running, near enough that
    // the person is on screen. The left edge won't do: with ancestors on the
    // chart the axis can start two centuries before them, and the chart then
    // opens on an empty stretch of gridlines. A person with no dated event has
    // no bar to aim at (x is 0), and keeps the left edge.
    const root = { ...placed, x: Math.max(0, placed.x - OPEN_LEAD_YEARS * PX_PER_YEAR) };
    return { root, width: geom.contentW + 2 * PAD, height: geom.contentH + 2 * PAD };
  }, [geom, rows, nodesByKey]);

  const { canvasRef, zoomLayerRef, viewport, panning, scrollBy, canvasProps, selectedKey, setSelectedKey, selectNode, revealNode, zoom, zoomIn, zoomOut, resetZoom, setZoomTo, fitToScreen } =
    useTreeCanvas(laid, nodesByKey, "lr", false, rowH, `${currentRootId}:${limit ?? "all"}`);

  // Find-in-chart. The timeline only draws the root's immediate family, so a
  // name that isn't here is common — the box then offers to re-root on them.
  const findSources = useMemo(
    () => rows.map((r) => ({ key: r.key, people: [mainDs.individuals.get(r.id)] })),
    [rows, mainDs],
  );
  const find = useChartFind(findSources, mainDs.individuals, revealNode, changeRoot);

  // +/− zoom, 0 reset, F fit, Esc leaves (kind digits are the Charts hub's).

  const selectedRow = rows.find((r) => r.key === selectedKey);
  useChartShortcuts({
    zoomIn, zoomOut, resetZoom, fitToScreen, scrollBy,
    onEdit: selectedRow?.id && onNavigate ? () => onNavigate(selectedRow.id) : undefined,
    onLeave: onBack,
  });
  const selectedIndi = selectedRow ? mainDs.individuals.get(selectedRow.id) : undefined;
  const selectedRows = useMemo(
    () => (selectedIndi ? individualFieldRows(t, selectedIndi, undefined, mainDs) : []),
    [t, selectedIndi, mainDs],
  );
  const mainNav = useMemo(
    () => ({
      linkable: (id: string) => mainDs.individuals.has(id),
      onNavigate: (id: string) => { changeRoot(id); setSelectedKey(null); },
    }),
    [mainDs, setSelectedKey, changeRoot],
  );

  const rootRow = rows.find((r) => r.role === "person");
  const nowYear = new Date().getFullYear();

  // Shared title for the page heading and the SVG / PDF export header. The title
  // always shows the lifespan, so force it on and let Age append "(N)".
  const pageKind = t("timeline.pageTitle");
  const rootYears =
    rootRow && !redacted(rootRow)
      ? lifespanLine(
          { showLifespan: true, showAge: settings.showAge },
          { years: rootRow.years, age: lifespanAge(mainDs.individuals.get(rootRow.id)) },
        )
      : undefined;
  const exportTitle = [rootRow && rowName(rootRow), rootYears, "—", pageKind].filter(Boolean).join(" ");

  // Marriage ⚭ marks always draw; the two Marriage toggles add the visible
  // `⚭ 1925 Kranj` label text beside them (the tooltip carries it regardless).
  const marriageFields =
    settings.showMarriageDate || settings.showMarriagePlace
      ? { date: settings.showMarriageDate, place: settings.showMarriagePlace, full: settings.fullDates }
      : undefined;

  /** One row's second (muted) label line: lifespan · place. The role chip is
   *  {@link rowRole}, rendered as its own tspan after this so it can carry the
   *  blood-lineage colour; the kinship-to-start tspan follows it in turn. */
  const rowMeta = (row: TimelineRow): string => {
    if (redacted(row)) return "";
    const age = lifespanAge(mainDs.individuals.get(row.id));
    const lifespan = lifespanLine(settings, {
      years: row.years,
      dates: row.dates,
      age,
      ageText: age !== undefined ? ageStandalone(t, row.sex, age) : undefined,
    });
    return [lifespan, placeLine(settings, row)].filter(Boolean).join(" · ");
  };
  /** The row's role chip. The root person carries none — the highlight already
   *  marks them. "Great-grandmother" says what "Ancestor" cannot, and the
   *  kinship resolver already speaks both languages; the plain role stays as
   *  the fallback for a line it can't name (an adoptive step it doesn't
   *  follow, say). Coloured by blood lineage from the root, like the kinship
   *  labels on the tree charts (paternal blue / maternal purple). */
  const rowRole = (row: TimelineRow): string | undefined => {
    if (row.role === "person") return undefined;
    return row.role === "ancestor" || row.role === "descendant"
      ? rootKinship.label(row.id) || t(`timeline.role.${row.role}`)
      : t(`timeline.role.${roleKey(row)}`);
  };

  /** The year ruler, the decade grid, today's rule and the historical events,
   *  drawn down to `height` — the whole chart, or just the header that the
   *  sticky copy repeats over the scrolling rows. */
  const backdrop = (g: NonNullable<typeof geom>, height: number) => (
    <>
      {g.ticks.map((year) => (
        <g key={year}>
          <line className="timeline-grid" x1={g.xOf(year)} y1={AXIS_H - 8} x2={g.xOf(year)} y2={height} />
          <text className="timeline-axis gm-data" x={g.xOf(year)} y={AXIS_H - 14} textAnchor="middle">
            {year}
          </text>
        </g>
      ))}
      {nowYear >= g.x0 && nowYear <= g.x1 && (
        <line className="timeline-now" x1={g.xOf(nowYear)} y1={AXIS_H - 8} x2={g.xOf(nowYear)} y2={height} />
      )}
      {/* Historical spans shade the years behind the rows. The shading is
          one flat tint however many spans overlap — solid shapes under one
          group opacity — so two spans never stack into a darker stripe; which
          span runs from when to when is the bracket under its label. */}
      <g className="timeline-history-bands">
        {g.events.map((e) =>
          e.w > 0 ? (
            <rect key={e.key} x={e.x} y={AXIS_H - 8} width={e.w} height={height - AXIS_H + 8}>
              <title>{e.text}</title>
            </rect>
          ) : null,
        )}
      </g>
      {/* A single year is a dotted rule; every event's label sits in a lane
          under the ruler, a span's with a bracket over its exact years. */}
      {g.events.map((e) => {
        const laneY = e.lane !== undefined ? AXIS_H + e.lane * HIST_LANE_H : 0;
        return (
          <g key={e.key} className="timeline-history">
            <title>{e.text}</title>
            {e.w === 0 && <line className="timeline-history-line" x1={e.x} y1={AXIS_H - 8} x2={e.x} y2={height} />}
            {e.lane !== undefined && (
              <>
                <text className="timeline-history-label" x={e.x + 3} y={laneY + 11}>
                  {e.text}
                </text>
                {e.w > 0 && (
                  <path
                    className="timeline-history-span"
                    d={`M ${e.x} ${laneY + 11} V ${laneY + 15} H ${e.x + e.w} V ${laneY + 11}`}
                  />
                )}
              </>
            )}
          </g>
        );
      })}
    </>
  );

  return (
    <ChartPage
      backLabel={backLabel}
      onBack={onBack}
      title={
        rootRow ? (
          <ChartRootTitle
            name={rowName(rootRow)}
            sexCls={sexClass(rootRow.sex)}
            years={rootYears}
            yearsApprox={lifespanApproxOf(mainDs.individuals.get(rootRow.id))}
            yearsTitle={lifespanTooltipOf(mainDs.individuals.get(rootRow.id), settings.showAge, t)}
            kinship={showKinship ? kinship?.label(currentRootId) : undefined}
            lineage={kinship?.lineage(currentRootId)}
            direct={kinship?.direct(currentRootId)}
            kind={pageKind}
          />
        ) : (
          pageKind
        )
      }
      actions={
        <>
          <ChartSettings lockedType="timeline" availableGenerations={depth} />
          <ChartExportMenu
            disabled={!laid}
            slug={chartSlug(rootRow && rowName(rootRow), pageKind)}
            title={exportTitle}
            legend={colorer.legend}
            gedcom={{ ds: mainDs, personIds: rows.map((r) => r.id) }}
            canvasRef={canvasRef}
          />
        </>
      }
      controlsLeft={
        <>
          {kindSwitcher}
          <TimelineLayoutTabs />
        </>
      }
      controlsRight={<ChartFindBox find={find} />}
    >
      <div className="tree-canvas-wrap">
        <ChartLegend entries={colorer.legend} />
        <div className={`tree-canvas${panning ? " panning" : ""}`} ref={canvasRef} {...canvasProps}>
          {laid && geom ? (
            <ChartZoom width={laid.width} height={laid.height} zoom={zoom} layerRef={zoomLayerRef}>
            <svg
              className="tree-svg"
              width={laid.width}
              height={laid.height}
              viewBox={`0 0 ${laid.width} ${laid.height}`}
              role="img"
              style={{ "--timeline-text-scale": textScale } as React.CSSProperties}
            >
              <g transform={`translate(${PAD},${PAD})`}>
                {backdrop(geom, geom.contentH)}

                {rows.map((row, i) => {
                  const y = geom.topH + i * rowH;
                  const hidden = redacted(row);
                  const meta = rowMeta(row);
                  // A hidden person is already named by their kinship; the role chip
                  // would only say it twice ("Father  Father").
                  const role = hidden && rowRole(row) === rowName(row) ? undefined : rowRole(row);
                  const color = colorFor(row);
                  // A hidden person's bar runs from the middle of their birth
                  // decade (±5 years) — to today while they live — so the
                  // generations still read but no date shows, the name's
                  // place on the axis included.
                  const from = hidden ? blurredFrom.get(row.key) : row.from;
                  const to = row.to !== undefined && hidden && !row.living ? blurYear(row.to) : row.to;
                  const barX = from !== undefined ? geom.xOf(from) : 0;
                  const barW = from !== undefined && to !== undefined
                    ? Math.max(3, (to - from) * PX_PER_YEAR)
                    : 0;
                  // Keep the label on-canvas even when the bar starts far right.
                  const labelX = Math.max(4, Math.min(barX, geom.contentW - LABEL_ROOM * textScale));
                  const indi = mainDs.individuals.get(row.id);
                  const photoPath = photosOn && !hidden && indi ? collectFirstFilePath(indi.raw, mainDs.records) : null;
                  // The avatar's left edge sits on the birth year; text clears its right edge.
                  const photoX = row.from !== undefined ? barX : labelX;
                  const nameX = photoPath ? photoX + PHOTO_SIZE + 8 : labelX;
                  const showEvents = !hidden && (eventsScope === "all" || (eventsScope === "person" && row.role === "person"));
                  // The under-bar text lane: marriage labels plus (when enabled)
                  // the events' compact labels, greedily skipping any label that
                  // would overlap its left neighbour — the dots and tooltips
                  // still carry everything a skipped label would have said.
                  const lane: { x: number; text: string; title: string; marriage: boolean; approx?: YearsApprox }[] = [];
                  if (!hidden) {
                    for (const m of row.marks) {
                      if (m.kind === "marriage") {
                        // A wedding whose couple includes a living partner is
                        // that person's data: with privacy on it leaves the
                        // chart entirely, since the mark's place on the year
                        // axis would give the date away with no label at all.
                        if (settings.privacyLiving && m.marriage?.living) continue;
                        const text = (marriageFields && m.marriage && formatMarriage(m.marriage, marriageFields)) || "⚭";
                        lane.push({
                          x: geom.xOf(m.year),
                          text,
                          title: m.label,
                          marriage: true,
                          approx: marriageApprox(m.marriage, text),
                        });
                      } else if (labelsOn && showEvents && m.short) {
                        lane.push({ x: geom.xOf(m.year), text: m.short, title: m.label, marriage: false });
                      }
                    }
                    lane.sort((a, b) => a.x - b.x);
                    let lastEnd = -Infinity;
                    for (let k = 0; k < lane.length; ) {
                      const hw = lane[k].text.length * LANE_CHAR_HW;
                      if (lane[k].x - hw < lastEnd + 6) {
                        lane.splice(k, 1);
                      } else {
                        lastEnd = lane[k].x + hw;
                        k++;
                      }
                    }
                  }
                  // On-bar event marks, clustered: same-year (or near-same-year)
                  // events would draw a glyph half over a dot, so marks within a
                  // glyph's width collapse into one mark whose tooltip lists all
                  // of them (first recorded glyph wins over the generic dot).
                  const dots: { x: number; glyph?: string; labels: string[] }[] = [];
                  if (showEvents) {
                    for (const m of row.marks) {
                      if (m.kind !== "event") continue;
                      const x = geom.xOf(m.year);
                      const last = dots[dots.length - 1];
                      if (last && x - last.x < MARK_MIN_GAP) {
                        last.labels.push(m.label);
                        last.glyph ??= m.glyph;
                      } else {
                        dots.push({ x, glyph: m.glyph, labels: [m.label] });
                      }
                    }
                  }
                  return (
                    <g
                      key={row.key}
                      transform={`translate(0,${y})`}
                      className={`timeline-row${row.key === selectedKey ? " selected" : ""}${row.key === find.hitKey ? " find-hit" : ""}${row.role === "person" ? " is-person" : ""}`}
                      data-key={row.key}
                      tabIndex={0}
                      role="button"
                      aria-label={row.years ? `${row.name}, ${row.years}` : row.name}
                      aria-pressed={row.key === selectedKey}
                      onClick={() => selectNode(row.key)}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter" && e.key !== " ") return;
                        e.preventDefault();
                        selectNode(row.key);
                      }}
                    >
                      <title>{t("tree.node.clickHint")}</title>
                      {/* Full-width hit/selection strip. */}
                      <rect className="timeline-row-bg" x={0} y={0} width={geom.contentW} height={rowH} />
                      {hidden && from !== undefined && to !== undefined && (
                        <rect
                          className="timeline-bar estimated"
                          x={barX}
                          y={barY}
                          width={barW}
                          height={BAR_H}
                          rx={3}
                          fill={color}
                          stroke={color}
                        >
                          <title>{t("timeline.lines.blurred")}</title>
                        </rect>
                      )}
                      {!hidden && row.from !== undefined && row.to !== undefined && (
                        <>
                          <rect
                            className="timeline-bar"
                            x={barX}
                            y={barY}
                            width={barW}
                            height={BAR_H}
                            rx={3}
                            fill={color}
                          />
                          {/* Open ends taper off: unknown birth fades in, an
                              unrecorded death / living person fades out. */}
                          {row.openStart && (
                            <path className="timeline-bar-open" d={`M ${barX} ${barY} L ${barX - TAPER_W} ${barY + BAR_H / 2} L ${barX} ${barY + BAR_H} Z`} fill={color} />
                          )}
                          {row.openEnd && (
                            <path className="timeline-bar-open" d={`M ${barX + barW} ${barY} L ${barX + barW + TAPER_W} ${barY + BAR_H / 2} L ${barX + barW} ${barY + BAR_H} Z`} fill={color} />
                          )}
                        </>
                      )}
                      {/* Residence periods: a thin strip just under the bar;
                          adjacent segments alternate opacity to show breaks. */}
                      {stripOn && !hidden &&
                        row.residences.map((p, j) => (
                          <rect
                            key={`r${j}`}
                            className={`timeline-residence${j % 2 ? " alt" : ""}`}
                            x={geom.xOf(p.from)}
                            y={barY + BAR_H + STRIP_GAP}
                            width={Math.max(2, (p.to - p.from) * PX_PER_YEAR)}
                            height={STRIP_H}
                          >
                            <title>{p.label}</title>
                          </rect>
                        ))}
                      {dots.map((d, j) =>
                        // Known event types draw their genealogy glyph
                        // (* ~ † ▭ ⌂ …); the rest keep the generic dot.
                        d.glyph ? (
                          <text
                            key={j}
                            className="timeline-mark-glyph"
                            x={d.x}
                            y={barY + BAR_H / 2 + glyphDy(d.glyph)}
                            textAnchor="middle"
                          >
                            {d.glyph}
                            <title>{d.labels.join("\n")}</title>
                          </text>
                        ) : (
                          <circle key={j} className="timeline-mark" cx={d.x} cy={barY + BAR_H / 2} r={3.5}>
                            <title>{d.labels.join("\n")}</title>
                          </circle>
                        ),
                      )}
                      {lane.map((l, j) => (
                        <text
                          key={`l${j}`}
                          className={l.marriage ? "timeline-mark-marriage" : "timeline-mark-label"}
                          x={l.x}
                          y={laneY}
                          textAnchor="middle"
                        >
                          <YearsText text={l.text} approx={l.approx} svg />
                          <title>{l.title}</title>
                        </text>
                      ))}
                      {photoPath && indi && (
                        <TreeNodePhoto
                          node={{ main: { raw: indi.raw } }}
                          mainRecords={mainDs.records}
                          mainRefCtx={{ dataset: mainDs, onNavigate: changeRoot }}
                          x={photoX}
                          y={PHOTO_Y + textShift}
                          size={PHOTO_SIZE}
                        />
                      )}
                      {/* With photos on, the name drops to the photo's bottom
                          edge — just above the bar — so both read as one block. */}
                      <text className="timeline-row-name" x={nameX} y={(photosOn ? PHOTO_Y + PHOTO_SIZE : 16) + textShift} style={{ fill: sexColorVar(row.sex) }}>
                        <tspan className={kinship?.direct(row.id) ? "kinship-direct" : undefined}>{rowName(row)}</tspan>
                        {meta && (
                          <tspan className="timeline-row-meta" dx={8}>
                            <YearsText text={meta} approx={settings.showLifespan ? lifespanApproxOf(indi) : undefined} svg />
                          </tspan>
                        )}
                        {/* The role chip, coloured by blood lineage from the
                            chart root — non-relatives (spouses, families) get
                            no lineage and stay muted. */}
                        {role && (
                          <tspan
                            className={`timeline-row-meta timeline-row-kinship ${lineageClass(rootKinship.lineage(row.id))}`}
                            dx={8}
                          >
                            {meta ? `· ${role}` : role}
                          </tspan>
                        )}
                        {/* Kinship-to-start in its own tspan, coloured by blood
                            lineage (paternal blue / maternal purple) like the
                            tree charts, so it reads apart from the role chip. */}
                        {showKinship && !hidden && (
                          <tspan
                            className={`timeline-row-meta timeline-row-kinship ${lineageClass(kinship?.lineage(row.id), kinship?.direct(row.id))}`}
                            dx={8}
                          >
                            {kinship?.label(row.id)}
                          </tspan>
                        )}
                        {!hidden && row.from === undefined && (
                          <tspan className="timeline-row-meta" dx={8}>{t("timeline.undated")}</tspan>
                        )}
                      </text>
                    </g>
                  );
                })}
              </g>
            </svg>
            </ChartZoom>
          ) : (
            <p className="muted">{t("timeline.empty")}</p>
          )}
        </div>

        {laid && (
          <ZoomControls zoom={zoom} onZoomIn={zoomIn} onZoomOut={zoomOut} onFit={fitToScreen} onSetZoom={setZoomTo} />
        )}
        {/* The year ruler and the event labels ride above the scrolling rows —
            scrolled away, a label no longer says which band is which. Same
            sticky header as the Kinship bars (outside the canvas, carrying its
            PAD and scroll offset); only once the chart has scrolled. */}
        {laid && geom && viewport.top > 1 && (
          <div className="kin-sticky" style={{ height: (geom.topH + PAD) * zoom }} aria-hidden>
            <svg
              width={laid.width * zoom}
              height={(geom.topH + PAD) * zoom}
              viewBox={`0 0 ${laid.width} ${geom.topH + PAD}`}
              style={{ transform: `translateX(${-viewport.left}px)` }}
            >
              <g transform={`translate(${PAD},${PAD})`}>{backdrop(geom, geom.topH)}</g>
            </svg>
          </div>
        )}

        {selectedRow && selectedIndi && (
          <TreeNodePanel
            node={selectedRow}
            personId={selectedRow.id}
            swatch={colorFor(selectedRow)}
            rows={selectedRows}
            mainPerson={mainNav}
            mainLabel={t("tree.main")}
            singleColumn
            onClose={() => setSelectedKey(null)}
            onSetRoot={() => {
              changeRoot(selectedRow.id);
              setSelectedKey(null);
            }}
            extraActions={
              onNavigate ? (
                <button className="nav-btn tree-compare-root" onClick={() => onNavigate(selectedRow.id)}>
                  {t("relpath.openInEdit")}
                </button>
              ) : undefined
            }
          />
        )}
      </div>
    </ChartPage>
  );
}

/** The i18n suffix for a row's relation-to-root label — sex-exact where the
 *  sex is recorded (Brother/Sister, Son/Daughter, Stepmother, Half-brother…),
 *  the neutral word otherwise. */
function roleKey(row: TimelineRow): string {
  if (row.role === "parent") return row.sex === "F" ? "mother" : "father";
  if (row.role === "stepparent" && isBinarySex(row.sex)) return row.sex === "F" ? "stepmother" : "stepfather";
  if (row.role === "sibling" && isBinarySex(row.sex)) return row.sex === "F" ? "sister" : "brother";
  if (row.role === "halfsibling" && isBinarySex(row.sex)) return row.sex === "F" ? "halfsister" : "halfbrother";
  if (row.role === "child" && isBinarySex(row.sex)) return row.sex === "F" ? "daughter" : "son";
  if (row.role === "stepchild" && isBinarySex(row.sex)) return row.sex === "F" ? "stepdaughter" : "stepson";
  return row.role;
}
