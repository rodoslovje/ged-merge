import { memo, useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { GedNode } from "../gedcom/types";
import { PAD } from "../chart/treeLayout";
import type { FanChart, FanSegment } from "../chart/fanLayout";
import { SIBLING_KEY_PREFIX } from "../chart/butterflyFan";
import type { TreeNode } from "../chart/personTree";
import { TreeNodePhoto } from "./PersonMedia";
import type { MediaRefContext } from "./MediaViewer";
import { NodeBadge } from "./TreeNodeBox";
import { sexColorVar } from "./sex";
import { YearsText } from "./YearsText";

/** A small badge dot a host can attach to a segment (decision / modified / import). */
export interface FanBadge {
  /** Class for themed circle + text fill (e.g. `tree-node-decision confirmed`). */
  cls?: string;
  letter: string;
  /** Explicit circle fill / text fill when not driven by a class. */
  fill?: string;
  textFill?: string;
  /** Hover explanation, when the badge means more than its letter. */
  title?: string;
}

interface Props {
  chart: FanChart;
  /** State colour for a node's wedge border + tinted fill (matches `TreeNodeBox`).
   *  The segment is handed along so a host can tell where on the chart the
   *  wedge sits — which half of a bowtie, and whether it is a spouse's band. */
  colorOf: (node: TreeNode, seg: FanSegment) => string;
  /** Fill strength (percent of the colour in the panel) for every wedge,
   *  overriding the segments' own; a Color axis in force asks for a stronger
   *  one than the plain chart's. */
  tint?: number;
  /** Give each wedge a native `<title>` tooltip; off where the host shows its
   *  own hover card (see ChartHoverCard). */
  nativeTooltip?: boolean;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  /** Segment just jumped to by find-in-chart; flashes so it's spotted at a glance. */
  flashKey?: string | null;
  /** Photo sources, shared with the tree views' `TreeNodePhoto`. */
  mainRecords: GedNode[];
  compareRecords?: GedNode[];
  mainRefCtx?: MediaRefContext;
  compareRefCtx?: MediaRefContext;
  /** Optional badge dot per node. */
  badgeOf?: (node: TreeNode) => FanBadge | undefined;
  /** Whether to mark repeated positions (`TreeNode.repeat`) — follows the same
   *  Badges display setting as the layered tree's marker. */
  showRepeat?: boolean;
  /** Take the view to the segment a repeat points at. */
  onRepeatJump?: (key: string) => void;
  /** Tooltip for the "+N above this person isn't drawn" marker; omit to leave
   *  the count off. `limit` is the cap that hid them — the chart's own ring
   *  count when the rings, rather than the generation setting, ran out. */
  hiddenTitle?: (count: number, limit: number | undefined, key: string) => string;
  /** Continue the chart from a person the generation limit cut above. */
  onHiddenJump?: (node: TreeNode) => void;
}

/** The marker on a wedge's outer edge, where the rings stop: either a repeat's
 *  jump arrow or the generation limit's "+N". Never both — a repeat carries no
 *  line of its own, so nothing of it can be cut. */
interface OuterMarker {
  letter: string;
  cls: string;
  title: string;
  onClick: () => void;
}

// Keyed on the segment's key, not its ring and slot: the radial bowtie draws
// two halves whose rings and slots coincide, and a shared id sent one half's
// curved lines down the other half's arcs.
const segArcId = (seg: FanSegment, i: number) => `fa-${seg.key.replace(/[^\w-]/g, "_")}-${i}`;

/**
 * The radial body for the Fan / Circle ancestor charts. Renders the same
 * `svg.tree-svg` skeleton the layered tree views use (so pan, the minimap, and
 * the SVG/PDF export all work unchanged), filling it with one annular sector per
 * ancestor: a state-coloured wedge, a given-name / surname / lifespan label that
 * curves along the ring (or reads radially on the narrow outer rings), an
 * optional inner-ring photo rotated to the arc, and an optional status badge.
 */
// Memoized like TreeSvg: the canvas re-renders on every scroll/zoom tick, and
// the wedges + curved text must not re-diff for any of that. Zoom is applied
// by the ChartZoom wrapper, so no prop here changes with it.
export const FanChartBody = memo(function FanChartBody({
  chart,
  colorOf,
  selectedKey,
  onSelect,
  flashKey,
  mainRecords,
  compareRecords,
  mainRefCtx,
  compareRefCtx,
  badgeOf,
  showRepeat = false,
  onRepeatJump,
  hiddenTitle,
  onHiddenJump,
  tint,
  nativeTooltip = true,
}: Props) {
  const { t } = useTranslation();
  // The arcs' ids carry the instance's own: two fans in one document (the
  // calendar's pages, its print) would otherwise write along each other's arcs.
  const uid = useId().replace(/[^\w-]/g, "_");
  const curved = chart.segments.filter((s) => s.curved);
  // Where a repeat marker jumps to. `TreeNode.repeatOf` names a tree position,
  // which the radial chart addresses as `gen:slot` instead — so translate. A
  // carrier outside the drawn rings (cut by the generation limit) has no
  // segment, and the marker is left off rather than promising a jump.
  const segmentByNodeKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of chart.segments) m.set(s.node.key, s.key);
    return m;
  }, [chart]);
  const outerMarkerOf = (seg: FanSegment): OuterMarker | undefined => {
    const { node } = seg;
    const to = showRepeat && node.repeat && node.repeatOf ? segmentByNodeKey.get(node.repeatOf) : undefined;
    if (to) {
      return {
        letter: "→",
        cls: "tree-node-repeat-badge",
        title: t("tree.node.repeatHint"),
        onClick: () => onRepeatJump?.(to),
      };
    }
    // Cut by the generation setting, or — on the last ring the chart can draw —
    // by the rings themselves; the tooltip names whichever cap it was.
    const cut = node.hidden ?? seg.hidden;
    if (hiddenTitle && cut !== undefined) {
      return {
        letter: `+${cut}`,
        cls: "tree-node-repeat-badge tree-node-hidden-badge",
        title: hiddenTitle(cut, node.hidden !== undefined ? undefined : seg.cap ?? chart.maxGen, seg.key),
        onClick: () => onHiddenJump?.(node),
      };
    }
    return undefined;
  };
  return (
    <svg className="tree-svg" width={chart.width} height={chart.height} viewBox={`0 0 ${chart.width} ${chart.height}`} role="img">
      <g transform={`translate(${PAD},${PAD})`}>
        {/* Per-line baselines the curved labels ride on. Kept in the same
            translated group as the wedges so their coordinates line up. */}
        <defs>
          {curved.map((seg) => (
            <g key={seg.key}>
              {seg.lines.map((l, i) => l.arc && <path key={i} id={uid + segArcId(seg, i)} d={l.arc} />)}
            </g>
          ))}
          {chart.marriages.map((m, i) =>
            m.lines.map((l, j) => <path key={`${m.key}-${j}`} id={`${uid}fm-${i}-${j}`} d={l.arc} />),
          )}
        </defs>
        {chart.segments.map((seg) => (
          <Segment
            key={seg.key}
            seg={seg}
            uid={uid}
            color={colorOf(seg.node, seg)}
            tint={tint}
            nativeTooltip={nativeTooltip}
            selected={seg.key === selectedKey}
            flashed={seg.key === flashKey}
            onSelect={onSelect}
            clickHint={t("tree.node.clickHint")}
            mainRecords={mainRecords}
            compareRecords={compareRecords}
            mainRefCtx={mainRefCtx}
            compareRefCtx={compareRefCtx}
            badge={badgeOf?.(seg.node)}
            outer={outerMarkerOf(seg)}
          />
        ))}
        {/* Marriage collars: a thin band in the reserved lane between each couple
            and their child, with the year / place centred on it. */}
        {chart.marriages.map((m) => (
          <path key={m.key} className="fan-marriage-band" d={m.d} />
        ))}
        {chart.marriages.map((m, i) =>
          m.lines.map((l, j) => (
            <text
              key={`${m.key}-${j}`}
              className="fan-marriage gm-data"
              fontSize={m.fontPx}
              dominantBaseline="middle"
            >
              <textPath href={`#${uid}fm-${i}-${j}`} startOffset="50%" textAnchor="middle">
                <YearsText text={l.text} approx={l.approx} svg />
              </textPath>
            </text>
          )),
        )}
      </g>
    </svg>
  );
});

function Segment({
  seg,
  uid,
  color,
  selected,
  flashed,
  onSelect,
  clickHint,
  mainRecords,
  compareRecords,
  mainRefCtx,
  compareRefCtx,
  badge,
  outer,
  tint,
  nativeTooltip,
}: {
  seg: FanSegment;
  /** The chart instance's prefix for its arcs' ids. */
  uid: string;
  color: string;
  tint?: number;
  nativeTooltip: boolean;
  selected: boolean;
  flashed: boolean;
  onSelect: (key: string) => void;
  clickHint: string;
  mainRecords: GedNode[];
  compareRecords?: GedNode[];
  mainRefCtx?: MediaRefContext;
  compareRefCtx?: MediaRefContext;
  badge?: FanBadge;
  outer?: OuterMarker;
}) {
  const { node } = seg;
  const nameFill = sexColorVar(node.sex) ?? "var(--text)";
  const fill = `color-mix(in srgb, ${color} ${tint ?? seg.tint ?? 16}%, var(--panel))`;
  const lineProps = (l: FanSegment["lines"][number]) =>
    l.kind === "years"
      ? { className: "fan-label-year gm-data", fontSize: seg.fontPx * 0.85 }
      : {
          className: "fan-label-name",
          fontSize: seg.fontPx,
          style: { fill: nameFill, ...(seg.light ? { fontWeight: 400 } : null) },
        };
  return (
    <g
      className={`fan-node${seg.band ? " fan-spouse" : ""}${selected ? " selected" : ""}${flashed ? " find-hit" : ""}`}
      data-key={seg.key}
      tabIndex={0}
      role="button"
      aria-label={seg.title}
      aria-pressed={selected}
      onClick={() => onSelect(seg.key)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onSelect(seg.key);
      }}
    >
      {/* Who this is, whatever the wedge had room to write, then the hint. */}
      {nativeTooltip && <title>{`${seg.title}\n${clickHint}`}</title>}
      <path
        className="fan-sector"
        d={seg.d}
        fill={fill}
        stroke={selected ? color : `color-mix(in srgb, ${fill} 78%, var(--text))`}
        strokeWidth={selected ? 2.5 : seg.key.startsWith(SIBLING_KEY_PREFIX) ? 1.25 : 0.75}
        strokeDasharray={seg.half ? "4 3" : undefined}
      />
      {seg.photo && (
        <g transform={`translate(${seg.photo.cx},${seg.photo.cy}) rotate(${seg.photo.rot})`}>
          <TreeNodePhoto
            node={node}
            mainRecords={mainRecords}
            compareRecords={compareRecords}
            mainRefCtx={mainRefCtx}
            compareRefCtx={compareRefCtx}
            x={-seg.photo.size / 2}
            y={-seg.photo.size / 2}
            size={seg.photo.size}
          />
        </g>
      )}
      {seg.curved ? (
        seg.lines.map((l, i) => (
          <text key={i} {...lineProps(l)} dominantBaseline="middle">
            <textPath href={`#${uid}${segArcId(seg, i)}`} startOffset="50%" textAnchor="middle">
              <YearsText text={l.text} approx={l.approx} svg />
            </textPath>
          </text>
        ))
      ) : (
        <g transform={seg.labelTransform}>
          {seg.lines.map((l, i) => (
            <text key={i} {...lineProps(l)} x={0} y={l.dy} textAnchor={l.anchor ?? "middle"} dominantBaseline="middle">
              <YearsText text={l.text} approx={l.approx} svg />
            </text>
          ))}
        </g>
      )}
      {badge && (
        <NodeBadge
          x={seg.badge.x}
          y={seg.badge.y}
          cls={`fan-badge ${badge.cls ?? ""}`}
          fill={badge.fill}
          textFill={badge.textFill}
          letter={badge.letter}
          title={badge.title}
        />
      )}
      {/* Why the rings stop here: this position was already expanded elsewhere
          (pedigree collapse — a couple descended from the same ancestors), or
          the generation limit cut the ancestors above. Either marker sits on the
          outer edge, where those ancestors would have been. */}
      {outer && seg.outerBadge && (
        <g
          className="tree-node-repeat"
          onClick={(e) => {
            e.stopPropagation(); // the jump replaces the segment's own select
            outer.onClick();
          }}
        >
          <NodeBadge
            x={seg.outerBadge.x}
            y={seg.outerBadge.y}
            cls={`fan-badge ${outer.cls}`}
            letter={outer.letter}
            title={outer.title}
            compact
          />
        </g>
      )}
    </g>
  );
}
