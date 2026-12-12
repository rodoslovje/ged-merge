import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Dataset } from "../gedcom/types";
import { birthYear, deathYear, lifespanApproxOf } from "../gedcom/lifespan";
import { lifespanTooltipOf } from "../gedcom/age";
import type { TreeNode } from "../chart/personTree";
import { familyDepth } from "../chart/timeline";
import { bandYear, blurYear, layoutLineage, type LineagePoint } from "../chart/lineageYears";
import { ageStandalone, lifespanLine, livingLabelFor } from "../chart/nodeDisplay";
import { PAD, type ChartNode } from "../chart/treeLayout";
import { createKinshipResolver, lineageClass } from "../match/kinship";
import { individualFieldRows } from "../review/fields";
import { useChartShortcuts } from "../keyboard/useChartShortcuts";
import { useTreeCanvas } from "./useTreeCanvas";
import { ChartZoom } from "./ChartZoom";
import { ChartFindBox } from "./ChartFindBox";
import { useChartFind } from "./useChartFind";
import { ChartPage } from "./ChartPage";
import { ChartRootTitle } from "./ChartRootTitle";
import { TreeNodePanel } from "./TreeNodePanel";
import { ZoomControls } from "./ZoomControls";
import { chartSlug } from "./exportSvg";
import { ChartExportMenu } from "./ChartExportMenu";
import { ChartSettings } from "./ChartSettings";
import { TimelineLayoutTabs } from "./ChartKindTabs";
import { useChartSettings } from "./ChartSettingsContext";
import { useLivingNameOf } from "./useLivingName";
import { useBloodTrees } from "./useBloodTrees";
import { useNodeColorer } from "./useNodeColorer";
import { ChartLegend } from "./ChartLegend";
import { useStableHandler } from "./edit/useStableHandler";
import { YearsText } from "./YearsText";
import { usePublishedSettings } from "./PublishedView";
import { sexClass, sexColorVar } from "./sex";
import { useHistoryEvents } from "./useHistoryEvents";

// The Timeline's "Lines" layout: the root person's blood line on a vertical
// year axis — ancestors at their birth year converging down onto the root,
// descendants branching out below — each parent joined to their child by a
// curve. The data and slots come from chart/lineageYears; this file turns them
// into pixels and wires the shared chart page (settings, find, export, the
// person panel) around them.

// ── Geometry (native, pre-zoom pixels) ───────────────────────────────────────
/** Width of one leaf slot. */
const SLOT_W = 58;
/** Height of a year — the least, and the most the historical-event labels may
 *  stretch it to so they fit one column (a year apart takes 12). */
const PX_PER_YEAR = 6;
const PX_PER_YEAR_MAX = 14;
/** The year column on the left. */
const AXIS_W = 46;
const TOP = 16;
/** Room right of the last slot for its name. */
const LABEL_ROOM = 150;
/** The band under the year scale for people with no year to stand at. */
const UNDATED_GAP = 46;
const DOT_R = 4.5;
const ROOT_R = 7;
const TICK_STEP = 10;
/** Estimated width per character of an 11px label, for collision checks. */
const CHAR_W = 6.4;
/** Height of a label at the usual size; a person's grows with the Text size. */
const LABEL_H = 12;
/** Vertical step per partner line beneath a descendant's name. */
const PARTNER_DY = 12;

const COLOR_ANCESTOR = "var(--node-main)";
const COLOR_DESCENDANT = "var(--node-desc)";


interface Props {
  mainDs: Dataset;
  rootId: string;
  startId?: string;
  backLabel: string;
  onBack: () => void;
  onNavigate?: (id: string) => void;
  kindSwitcher?: React.ReactNode;
  onRootChange: (id: string) => void;
}

/** A point with its pixel position, whether its label fits, and how far under
 *  (or over) the dot's own height the label had to move to fit. */
interface Placed extends LineagePoint, ChartNode {
  label: boolean;
  labelDy: number;
}

/** Where a label may stand, in label rows from its dot's height, in the order
 *  tried: beside the dot, then a row under or over it. */
const LABEL_ROWS = [0, 1, -1];
/** A person with no child on the chart has nothing drawn under their dot, so
 *  their label may step further down: children born a year apart, the last of
 *  a line most of all, would otherwise lose their names to each other. */
const LEAF_LABEL_ROWS = [...LABEL_ROWS, 2, 3, 4];

export function TimelineLines({ mainDs, rootId, startId, backLabel, onBack, onNavigate, kindSwitcher, onRootChange }: Props) {
  const { t } = useTranslation();
  const { settings } = useChartSettings();
  const livingNameOf = useLivingNameOf();
  const changeRoot = useStableHandler(onRootChange);
  const limit = settings.maxGenerations;
  const reduced = usePublishedSettings()?.reduced;
  // The Text size enlarges the people's labels and, with them, the height of a
  // year: siblings a year or two apart keep their names clear of each other,
  // and the chart grows taller rather than losing labels.
  const textScale = settings.timelineTextScale;

  // The blood line both ways, and the family lines the Color axes read: a
  // grandparent's line above the root, a child's below.
  const trees = useBloodTrees(mainDs, rootId);
  const { positions, branches } = trees;
  const depth = useMemo(() => familyDepth(mainDs, rootId), [mainDs, rootId]);

  // A living person shown without details keeps their year off the chart too:
  // on a year axis the dot's height *is* the birth year.
  // The family website's people shown without details: none of their own
  // dates is read — they stand where their generation puts them.
  const withheld = useCallback((n: TreeNode) => !!n.main && !!reduced?.has(n.main.id), [reduced]);
  const redacted = useCallback(
    (n: TreeNode) => (settings.privacyLiving && n.living) || withheld(n),
    [settings.privacyLiving, withheld],
  );
  const layout = useMemo(() => {
    // A living person under the privacy setting stands at the middle of their
    // birth decade — near enough to read the generations, ±5 years from the
    // truth. The blurred year is also what their undated relatives are
    // estimated from, so no estimate leads back to the real one.
    const l = layoutLineage(trees.ancestors, trees.descendants, (n) => {
      if (withheld(n)) return undefined;
      const year = birthYear(n.main);
      return year !== undefined && redacted(n) ? blurYear(year) : year;
    });
    const points = l.points.map((p) =>
      // Nothing of their own was read (yearOf gave none): any year they have
      // is stepped in from dated relatives, a generation at a time, and is
      // shown only as the 25-year band it falls in.
      withheld(p.node)
        ? { ...p, year: p.year === undefined ? undefined : bandYear(p.year), estimated: false }
        : redacted(p.node) && p.year !== undefined
          ? { ...p, year: blurYear(p.year), estimated: false }
          : p,
    );
    // Hidden siblings on the same blurred year: each younger one (the trees
    // list children oldest first) moves on two years, as on the bars.
    const taken = new Map<string, number>();
    for (const p of points) {
      if (p.year === undefined || !redacted(p.node)) continue;
      const key = `${p.node.main?.childOf[0] ?? p.key}:${p.year}`;
      const n = taken.get(key) ?? 0;
      taken.set(key, n + 1);
      p.year += 2 * n;
    }
    const years = points.flatMap((p) => (p.year === undefined ? [] : [p.year]));
    return {
      ...l,
      points,
      // By a loop: a line can hold more points than a spread takes as arguments.
      minYear: years.length ? years.reduce((a, b) => Math.min(a, b)) : undefined,
      maxYear: years.length ? years.reduce((a, b) => Math.max(a, b)) : undefined,
    };
  }, [trees, redacted, withheld]);

  // The year scale, whole decades either side of the dated people — down to
  // the last death, or today, while the lifelines hang below the births.
  const nowYear = new Date().getFullYear();
  const lifelines = settings.timelineLifelines;
  const lastYear = useMemo(() => {
    if (layout.maxYear === undefined || !lifelines) return layout.maxYear;
    let last = layout.maxYear;
    for (const p of layout.points) {
      if (p.year === undefined) continue;
      const end = deathYear(p.node.main) ?? (p.node.living ? nowYear : undefined);
      if (end !== undefined && end > last) last = end;
    }
    return last;
  }, [layout, lifelines, nowYear]);
  const y0 = layout.minYear === undefined ? undefined : Math.floor(layout.minYear / TICK_STEP) * TICK_STEP;
  const y1 = lastYear === undefined ? undefined : Math.ceil(lastYear / TICK_STEP) * TICK_STEP;

  // Historical events over those years, by where the chart's people lived.
  const people = useMemo(
    () =>
      layout.points.flatMap((p) =>
        p.node.main && p.year !== undefined
          ? [{ id: p.node.main.id, from: p.year, to: deathYear(p.node.main) ?? (p.node.living ? nowYear : p.year + 70) }]
          : [],
      ),
    [layout, nowYear],
  );
  const history = useHistoryEvents(mainDs, people, y0, y1);
  // Their labels get a space of their own between the year scale and the
  // people — over the drawing they would sit on the first ancestors' names —
  // in one column. Where two events stand closer than a label's height, the
  // decades grow taller until they don't (up to a limit). Events of the very
  // same year — or closer than the limit allows — step down one under the
  // other.
  const { historyLabels, historyW, pxPerYear } = useMemo(() => {
    const base = PX_PER_YEAR * textScale;
    if (y0 === undefined || !history.length) return { historyLabels: [], historyW: 0, pxPerYear: base };
    let px = PX_PER_YEAR;
    for (let i = 1; i < history.length; i++) {
      const gap = history[i].from - history[i - 1].from;
      if (gap > 0) px = Math.max(px, LABEL_H / gap);
    }
    px = Math.max(base, Math.min(Math.ceil(px), PX_PER_YEAR_MAX));
    let last = -Infinity;
    const labels = history.map((e) => {
      const y = Math.max(TOP + (e.from - y0) * px - 3, last + LABEL_H);
      last = y;
      return { ...e, x: AXIS_W + 4, y };
    });
    return {
      historyLabels: labels,
      historyW: Math.max(...labels.map((l) => l.text.length * CHAR_W)) + 12,
      pxPerYear: px,
    };
  }, [history, y0, textScale]);

  const geom = useMemo(() => {
    if (y0 === undefined || y1 === undefined) return undefined;
    const yOf = (year: number) => TOP + (year - y0) * pxPerYear;
    const xOf = (slot: number) => AXIS_W + historyW + 16 + slot * SLOT_W;
    const scaleBottom = yOf(y1);
    const undatedY = scaleBottom + UNDATED_GAP;
    const anyUndated = layout.points.some((p) => p.year === undefined);
    const ticks: number[] = [];
    for (let y = y0; y <= y1; y += TICK_STEP) ticks.push(y);
    return {
      y0, y1, yOf, xOf, ticks, scaleBottom, undatedY, anyUndated,
      width: xOf(layout.slots - 1) + LABEL_ROOM * textScale,
      height: (anyUndated ? undatedY : scaleBottom) + 24,
    };
  }, [layout, y0, y1, historyW, pxPerYear, textScale]);

  // What a dot is labelled: the name, or for a hidden living person their
  // kinship to the start person (else "Living").
  const kinship = useMemo(() => (startId ? createKinshipResolver(mainDs, startId, t) : undefined), [mainDs, startId, t]);
  const nameForNode = useCallback(
    (node: TreeNode) =>
      redacted(node)
        ? (settings.privacyLiving && livingNameOf(node.main)) || (node.main && kinship?.label(node.main.id)) || livingLabelFor(t, node.sex)
        : node.name,
    [redacted, kinship, t, settings.privacyLiving, livingNameOf],
  );
  const nameFor = useCallback((p: LineagePoint) => nameForNode(p.node), [nameForNode]);
  // The lifespan written after a name, as the Lifespan, Age and Dates choices
  // have it; a hidden person shows none.
  const { showLifespan, showAge, fullDates } = settings;
  const yearsForNode = useCallback(
    (node: TreeNode) =>
      redacted(node)
        ? undefined
        : lifespanLine(
            { showLifespan, showAge, fullDates },
            { ...node, ageText: node.age !== undefined ? ageStandalone(t, node.sex, node.age) : undefined },
          ),
    [redacted, showLifespan, showAge, fullDates, t],
  );
  const labelOf = useCallback(
    (node: TreeNode) => [nameForNode(node), yearsForNode(node)].filter(Boolean).join(" "),
    [nameForNode, yearsForNode],
  );
  // On the descendant side (root and below), partners whose union has children
  // drawn on the chart ride beneath the blood parent's name; leaf children stay
  // bare, and ancestors already stand as two dots of their own.
  const partnersOf = useCallback(
    (p: LineagePoint): TreeNode[] => {
      const list = p.gen === 0 ? (trees.descendants?.partners ?? []) : p.gen < 0 ? p.node.partners : [];
      return list.filter((u) => u.children.length > 0);
    },
    [trees.descendants],
  );

  // Every point in pixels; labels greedily, nearest generations first. One
  // that would overlap a label or dot already placed moves a row under or over
  // its dot, and is dropped only when no place is free (the dot keeps its
  // tooltip). `labelBottom` is how far down the lowest label reaches.
  const { placed, labelBottom } = useMemo(() => {
    const m = new Map<string, Placed>();
    if (!geom) return { placed: m, labelBottom: 0 };
    const all = layout.points.map((p) => ({
      ...p,
      x: geom.xOf(p.slot),
      y: p.year === undefined ? geom.undatedY : geom.yOf(p.year),
      label: false,
      labelDy: 0,
    }));
    const parents = new Set(layout.links.map((l) => l.from));
    let bottom = 0;
    // Every dot is an obstacle too: a name run over its neighbour's dot reads
    // as that neighbour's name.
    const boxes: { x0: number; x1: number; y0: number; y1: number }[] = all.map((p) => ({
      x0: p.x - DOT_R,
      x1: p.x + DOT_R,
      y0: p.y - DOT_R,
      y1: p.y + DOT_R,
    }));
    for (const p of [...all].sort((a, b) => Math.abs(a.gen) - Math.abs(b.gen))) {
      const partners = partnersOf(p);
      const w = Math.max(
        labelOf(p.node).length * CHAR_W * textScale + 4,
        ...partners.map((u) => (`⚭ ${labelOf(u)}`).length * CHAR_W * 0.92 * textScale + 4),
      );
      for (const row of parents.has(p.key) ? LABEL_ROWS : LEAF_LABEL_ROWS) {
        const dy = row * LABEL_H * textScale;
        const box = {
          x0: p.x + 7,
          x1: p.x + 7 + w,
          y0: p.y + dy - (LABEL_H * textScale) / 2,
          y1: p.y + dy + (LABEL_H / 2 + partners.length * PARTNER_DY) * textScale,
        };
        if (boxes.some((b) => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1)) continue;
        boxes.push(box);
        p.label = true;
        p.labelDy = dy;
        bottom = Math.max(bottom, box.y1);
        break;
      }
    }
    for (const p of all) m.set(p.key, p);
    return { placed: m, labelBottom: bottom };
  }, [layout, geom, labelOf, partnersOf, textScale]);

  const points = useMemo(() => [...placed.values()], [placed]);
  const subjects = useMemo(
    () => points.map((p) => ({ indi: p.node.main, pos: positions.get(p.key) })),
    [points, positions],
  );
  const colorer = useNodeColorer(mainDs, subjects, branches);
  const colorOf = useCallback(
    (p: LineagePoint) =>
      colorer.colorFor(p.node.main, positions.get(p.key)) ?? (p.gen < 0 ? COLOR_DESCENDANT : COLOR_ANCESTOR),
    [colorer, positions],
  );


  const rootPoint = points.find((p) => p.gen === 0);
  const laid = useMemo(
    () =>
      geom && rootPoint
        ? // Labels stepped under the last dots may reach below the year scale.
          { root: rootPoint, width: geom.width + 2 * PAD, height: Math.max(geom.height, labelBottom + 8) + 2 * PAD }
        : undefined,
    [geom, rootPoint, labelBottom],
  );
  const { canvasRef, zoomLayerRef, viewport, panning, scrollBy, canvasProps, selectedKey, setSelectedKey, selectNode, revealNode, zoom, zoomIn, zoomOut, resetZoom, setZoomTo, fitToScreen } =
    useTreeCanvas(laid, placed, "tb", false, LABEL_H * textScale, `lines:${rootId}:${limit ?? "all"}`, true);

  const findSources = useMemo(
    () => points.map((p) => ({ key: p.key, people: [p.node.main, ...partnersOf(p).map((u) => u.main)] })),
    [points, partnersOf],
  );
  const find = useChartFind(findSources, mainDs.individuals, revealNode, changeRoot);

  const selected = selectedKey ? placed.get(selectedKey) : undefined;
  const selectedIndi = selected?.node.main;
  useChartShortcuts({
    zoomIn, zoomOut, resetZoom, fitToScreen, scrollBy,
    onEdit: selectedIndi && onNavigate ? () => onNavigate(selectedIndi.id) : undefined,
    onLeave: onBack,
  });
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

  const pageKind = t("timeline.pageTitle");
  const root = rootPoint?.node;
  const rootYears = root && !redacted(root) ? root.years : undefined;
  const exportTitle = [root && rootPoint && nameFor(rootPoint), rootYears, "—", pageKind].filter(Boolean).join(" ");

  /** The year scale, the decade grid and the historical events, drawn across
   *  to `right` — the whole chart, or just the left column that the sticky
   *  copy repeats while the chart scrolls sideways. Spans are one flat tint
   *  however many overlap (solid fills under one group opacity); a single
   *  year is a dotted rule. */
  const yearColumn = (g: NonNullable<typeof geom>, right: number) => (
    <>
      {g.ticks.map((year) => (
        <g key={year}>
          <line className="timeline-grid" x1={AXIS_W} y1={g.yOf(year)} x2={right} y2={g.yOf(year)} />
          <text className="timeline-axis gm-data" x={AXIS_W - 8} y={g.yOf(year) + 4} textAnchor="end">
            {year}
          </text>
        </g>
      ))}
      <g className="timeline-history-bands">
        {history.map((e) =>
          e.to !== undefined ? (
            <rect key={e.key} x={AXIS_W} y={g.yOf(e.from)} width={right - AXIS_W} height={(e.to - e.from) * pxPerYear}>
              <title>{e.text}</title>
            </rect>
          ) : null,
        )}
      </g>
      {history.map((e) =>
        e.to === undefined ? (
          <line key={e.key} className="timeline-history-line" x1={AXIS_W} y1={g.yOf(e.from)} x2={right} y2={g.yOf(e.from)}>
            <title>{e.text}</title>
          </line>
        ) : null,
      )}
      {historyLabels.map((e) => (
        <text key={e.key} className="timeline-history-label timeline-lines-history" x={e.x} y={e.y}>
          {e.text}
        </text>
      ))}
    </>
  );

  return (
    <ChartPage
      backLabel={backLabel}
      onBack={onBack}
      title={
        root && rootPoint ? (
          <ChartRootTitle
            name={nameFor(rootPoint)}
            sexCls={sexClass(root.sex)}
            years={rootYears}
            yearsApprox={lifespanApproxOf(root.main)}
            yearsTitle={lifespanTooltipOf(root.main, settings.showAge, t)}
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
            slug={chartSlug(root && rootPoint ? nameFor(rootPoint) : root?.name, pageKind)}
            title={exportTitle}
            legend={colorer.legend}
            gedcom={{ ds: mainDs, personIds: points.flatMap((p) => (p.node.main ? [p.node.main.id] : [])) }}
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
                  {yearColumn(geom, geom.width)}
                  {geom.anyUndated && (
                    <text className="timeline-lines-undated" x={AXIS_W + 4} y={geom.undatedY - 22}>
                      {t("timeline.lines.undated")}
                    </text>
                  )}

                  {/* Lifelines: each life hangs from the birth dot down to the
                      death year — to today, fading, for the living. Dashed
                      where the start is not the recorded year: estimated from
                      a relative, or a hidden living person's blurred decade.
                      Behind the curves, so the family links stay on top. */}
                  {lifelines &&
                    points.map((p) => {
                      if (p.year === undefined) return null;
                      const hidden = redacted(p.node);
                      const died = hidden ? undefined : deathYear(p.node.main);
                      const end = died ?? (p.node.living ? nowYear : undefined);
                      if (end === undefined || end <= p.year) return null;
                      return (
                        <line
                          key={`life:${p.key}`}
                          className={`timeline-lines-life${p.estimated || hidden ? " estimated" : ""}${died === undefined ? " open" : ""}`}
                          x1={p.x}
                          y1={p.y}
                          x2={p.x}
                          y2={geom.yOf(end)}
                          stroke={colorOf(p)}
                        />
                      );
                    })}
                  {/* Parent → child curves, in the older person's colour. */}
                  {layout.links.map((l) => {
                    const a = placed.get(l.from);
                    const b = placed.get(l.to);
                    if (!a || !b) return null;
                    const my = (a.y + b.y) / 2;
                    return (
                      <path
                        key={`${l.from}>${l.to}`}
                        className="timeline-lines-link"
                        d={`M ${a.x} ${a.y} C ${a.x} ${my}, ${b.x} ${my}, ${b.x} ${b.y}`}
                        stroke={colorOf(b.gen >= 0 ? a : b)}
                      />
                    );
                  })}

                  {points.map((p) => {
                    const color = colorOf(p);
                    const hidden = redacted(p.node);
                    const isRoot = p.gen === 0;
                    const partners = partnersOf(p);
                    const baseTip = hidden ? nameFor(p) : [p.node.name, p.node.years].filter(Boolean).join(", ");
                    const partnerTip = partners.map((u) => `⚭ ${nameForNode(u)}`).join(", ");
                    const tip = partnerTip ? `${baseTip} (${partnerTip})` : baseTip;
                    const labelX = p.x + (isRoot ? ROOT_R + 4 : DOT_R + 3);
                    const years = yearsForNode(p.node);
                    // A label shown although it found no place (the root, the
                    // selected person) stands beside its dot.
                    const labelY = p.y + (p.label ? p.labelDy : 0);
                    return (
                      <g
                        key={p.key}
                        className={`timeline-lines-person${p.key === selectedKey ? " selected" : ""}${p.key === find.hitKey ? " find-hit" : ""}`}
                        data-key={p.key}
                        tabIndex={0}
                        role="button"
                        aria-label={tip}
                        aria-pressed={p.key === selectedKey}
                        onClick={() => selectNode(p.key)}
                        onKeyDown={(ev) => {
                          if (ev.key !== "Enter" && ev.key !== " ") return;
                          ev.preventDefault();
                          selectNode(p.key);
                        }}
                      >
                        <title>
                          {hidden && p.year !== undefined
                            ? `${tip} (${t(withheld(p.node) ? "timeline.lines.byGeneration" : "timeline.lines.blurred")})`
                            : p.estimated
                              ? `${tip} (${t("timeline.lines.estimated")})`
                              : tip}
                        </title>
                        <circle
                          className={`timeline-lines-dot${p.estimated ? " estimated" : ""}${isRoot ? " root" : ""}`}
                          cx={p.x}
                          cy={p.y}
                          r={isRoot ? ROOT_R : DOT_R}
                          fill={hidden ? "var(--muted)" : p.estimated ? "var(--panel)" : color}
                          stroke={hidden ? "var(--muted)" : color}
                        />
                        {(p.label || isRoot || p.key === selectedKey) && (
                          <>
                            {/* A label moved off its dot's height hangs from the dot by a short rule. */}
                            {labelY !== p.y && (
                              <path
                                className="timeline-lines-leader"
                                d={`M ${p.x} ${p.y + Math.sign(labelY - p.y) * (isRoot ? ROOT_R : DOT_R)} V ${labelY} H ${labelX - 1}`}
                              />
                            )}
                            <text
                              className={`timeline-lines-name${hidden ? " hidden" : ""} ${lineageClass(kinship?.lineage(p.node.main?.id ?? ""), kinship?.direct(p.node.main?.id ?? ""))}`}
                              x={labelX}
                              y={labelY + 4 * textScale}
                              style={hidden ? undefined : { fill: sexColorVar(p.node.sex) }}
                            >
                              {nameFor(p)}
                              {years && (
                                <tspan className="timeline-lines-years" dx={4 * textScale}>
                                  <YearsText text={years} approx={showLifespan ? p.node.yearsApprox : undefined} svg />
                                </tspan>
                              )}
                            </text>
                            {partners.map((partner, idx) => {
                              const pHidden = redacted(partner);
                              const pYears = yearsForNode(partner);
                              return (
                                <text
                                  key={partner.key}
                                  className={`timeline-lines-partner${pHidden ? " hidden" : ""}`}
                                  x={labelX}
                                  y={labelY + (4 + (idx + 1) * PARTNER_DY) * textScale}
                                  style={pHidden ? undefined : { fill: sexColorVar(partner.sex) }}
                                >
                                  ⚭ {nameForNode(partner)}
                                  {pYears && (
                                    <tspan className="timeline-lines-years" dx={4 * textScale}>
                                      <YearsText text={pYears} approx={showLifespan ? partner.yearsApprox : undefined} svg />
                                    </tspan>
                                  )}
                                </text>
                              );
                            })}
                          </>
                        )}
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

        {laid && <ZoomControls zoom={zoom} onZoomIn={zoomIn} onZoomOut={zoomOut} onFit={fitToScreen} onSetZoom={setZoomTo} />}
        {/* Scrolled sideways, the year scale and the event labels ride along at
            the left edge — without them a dot's height says nothing. */}
        {laid && geom && viewport.left > 1 && (
          <div className="timeline-lines-sticky" aria-hidden>
            <svg
              width={(PAD + AXIS_W + historyW) * zoom}
              height={laid.height * zoom}
              viewBox={`0 0 ${PAD + AXIS_W + historyW} ${laid.height}`}
              style={{ transform: `translateY(${-viewport.top}px)` }}
            >
              <rect className="timeline-lines-sticky-bg" x={0} y={0} width={PAD + AXIS_W + historyW} height={laid.height} />
              <g transform={`translate(${PAD},${PAD})`}>
                {yearColumn(geom, AXIS_W + historyW)}
              </g>
            </svg>
          </div>
        )}

        {selected && selectedIndi && (
          <TreeNodePanel
            node={{ name: nameFor(selected), years: redacted(selected.node) ? "" : selected.node.years, sex: selected.node.sex }}
            personId={selectedIndi.id}
            swatch={colorOf(selected)}
            rows={selectedRows}
            mainPerson={mainNav}
            mainLabel={t("tree.main")}
            singleColumn
            onClose={() => setSelectedKey(null)}
            onSetRoot={() => {
              changeRoot(selectedIndi.id);
              setSelectedKey(null);
            }}
            extraActions={
              onNavigate ? (
                <button className="nav-btn tree-compare-root" onClick={() => onNavigate(selectedIndi.id)}>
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
