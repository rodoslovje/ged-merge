import { memo } from "react";
import { useTranslation } from "react-i18next";
import type { GedNode } from "../gedcom/types";
import { LABEL_LINE_H, NODE_W, PAD, type Flat, type Placed } from "../chart/treeLayout";
import { PANEL_TITLE_H, type PanelBox } from "../chart/completeTree";
import { ageStandalone, APPROX_YEAR, livingLabelFor, nodeTooltip, type NodeDisplayOptions } from "../chart/nodeDisplay";
import { YearsText } from "./YearsText";
import { hiddenName, useLivingNameOf, type LivingNameOf } from "./useLivingName";
import type { Lineage } from "../match/kinship";
import type { MediaRefContext } from "./MediaViewer";
import { NodeBadge, nodeStatusBadges, TreeNodeBox } from "./TreeNodeBox";

// The layered (tidy-tree / grid) diagram body shared by the Edit Tree and the
// Compare Tree: the connector paths and marriage labels from `flatten`, then
// one TreeNodeBox per node — coloured, badged, kinship-labelled and photo'd by
// the host's callbacks. The radial (fan/circle) counterpart is FanChartBody.

interface Props {
  flat: Flat;
  width: number;
  height: number;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  /** Node just jumped to by find-in-chart; flashes so it's spotted at a glance. */
  flashKey?: string | null;
  /** State colour for a node's border + tinted fill. */
  colorOf: (n: Placed) => string;
  /** Letter badge in themed status colours (decision / import), when any. */
  badgeOf?: (n: Placed) => { status: string; letter: string; title?: string } | undefined;
  /** "Modified" badge for a main record with unsaved edits. */
  modifiedOf?: (n: Placed) => boolean;
  /** Whether to mark repeated positions (`TreeNode.repeat`) — follows the same
   *  Badges toggle as the status chips, so a badge-free chart stays clean. */
  showRepeat?: boolean;
  /** Take the view to the position a repeat points at (`TreeNode.repeatOf`). */
  onRepeatJump?: (key: string) => void;
  /** Tooltip for the "+N, not shown" marker a generation-limited chart puts on
   *  its last drawn generation (`TreeNode.hidden`). Without it the marker is
   *  skipped — a view that never limits draws no markers. */
  hiddenTitle?: (count: number, node: Placed) => string;
  /** Continue from a cut-off person: re-roots the chart on them. */
  onHiddenJump?: (n: Placed) => void;
  kinshipOf?: (n: Placed) => string | undefined;
  lineageOf?: (n: Placed) => Lineage | undefined;
  directOf?: (n: Placed) => boolean;
  /** Photo sources; the compare side is optional (single-file views). */
  mainRecords: GedNode[];
  compareRecords?: GedNode[];
  mainRefCtx?: MediaRefContext;
  compareRefCtx?: MediaRefContext;
  display: NodeDisplayOptions;
  nodeH: number;
  /** Fill strength for every box (see TreeNodeBox); a Color axis in force
   *  asks for more than the plain chart's. */
  tint?: number;
  /** Give each node a native `<title>` tooltip; off where the host shows its
   *  own hover card (see ChartHoverCard), which would otherwise double it. */
  nativeTooltip?: boolean;
  /** The Complete Tree's panel frames, drawn behind the connectors — each
   *  titled with its number and its topmost person. */
  panels?: PanelBox[];
  /** The view's own naming of the living, in place of the privacy setting's. */
  livingNameOf?: LivingNameOf;
}

// Memoized: the canvas re-renders on every scroll/zoom tick (viewport state),
// and this body — hundreds of node boxes — must not re-diff for any of that.
// Zoom is applied by the ChartZoom wrapper, so no prop here changes with it.
export const TreeSvg = memo(function TreeSvg({
  flat,
  width,
  height,
  selectedKey,
  onSelect,
  flashKey,
  colorOf,
  badgeOf,
  modifiedOf,
  showRepeat = false,
  onRepeatJump,
  hiddenTitle,
  onHiddenJump,
  kinshipOf,
  lineageOf,
  directOf,
  mainRecords,
  compareRecords,
  mainRefCtx,
  compareRefCtx,
  display,
  nodeH,
  tint,
  nativeTooltip = true,
  panels,
  livingNameOf: livingNameOverride,
}: Props) {
  const { t } = useTranslation();
  const modifiedLetter = t("edit.tree.modified").charAt(0);
  const livingNameOf = useLivingNameOf(livingNameOverride);
  return (
    <svg className="tree-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img">
      <g transform={`translate(${PAD},${PAD})`}>
        {panels?.map((p) => (
          <g key={`panel-${p.number}`} className="tree-panel" transform={`translate(${p.x},${p.y})`}>
            <rect className="tree-panel-frame" width={p.w} height={p.h} rx={12} ry={12} />
            <text className="tree-panel-title" x={16} y={PANEL_TITLE_H / 2 + 4} dominantBaseline="central">
              <tspan className="tree-panel-number">{p.number}</tspan>
              <tspan dx={10}>
                {hiddenName(t, display.privacyLiving, livingNameOf, p.top.main ?? p.top.incoming, p.top.living, p.top.sex)
                  ?? (p.top.years ? `${p.top.name} (${p.top.years})` : p.top.name)}
              </tspan>
            </text>
          </g>
        ))}
        {flat.edges.map((e) => (
          <path
            key={e.id}
            className={e.partner ? "tree-edge tree-edge-partner" : "tree-edge"}
            d={e.d}
          />
        ))}
        {flat.edges.map(
          (e) =>
            e.label && (
              <text
                key={`${e.id}-m`}
                className="tree-edge-label gm-data"
                x={e.label.x}
                y={e.label.y}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {/* Wrapped to the gap between the boxes, centred on the line; the full text on hover. */}
                {e.label.lines.join(" ") !== e.label.text && <title>{e.label.text}</title>}
                {e.label.lines.map((line, i) => (
                  <tspan key={i} x={e.label!.x} dy={i ? LABEL_LINE_H : (-(e.label!.lines.length - 1) / 2) * LABEL_LINE_H}>
                    <YearsText text={line} approx={i === e.label!.approxLine ? APPROX_YEAR : undefined} svg />
                  </tspan>
                ))}
              </text>
            ),
        )}
        {flat.nodes.map((n) => {
          const badges = nodeStatusBadges(badgeOf?.(n), modifiedOf?.(n) ?? false, modifiedLetter);
          // The repeat marker sits in the box's own bottom-right corner rather
          // than after the lifespan: it belongs to the node, not to its status
          // row, and there it can't collide with the badges above.
          const repeatTo = showRepeat && n.repeat ? n.repeatOf : undefined;
          const livingName = display.privacyLiving && n.living ? livingNameOf(n.main ?? n.incoming) : undefined;
          return (
            <g
              key={n.key}
              // Also in the DOM, not just as React's list key: the printable-sheet
              // export re-uses these rendered boxes, looking each one up by key.
              data-key={n.key}
              transform={`translate(${n.x},${n.y})`}
              className={`tree-node${n.key === selectedKey ? " selected" : ""}${n.key === flashKey ? " find-hit" : ""}`}
              // A person on the chart is reached with Tab and taken with Enter,
              // like a button; the ⌥+arrow family walk starts from the one focused.
              tabIndex={0}
              role="button"
              aria-label={n.years ? `${n.name}, ${n.years}` : n.name}
              aria-pressed={n.key === selectedKey}
              onClick={() => onSelect(n.key)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                onSelect(n.key);
              }}
            >
              {nativeTooltip && (
                <title>
                  {`${nodeTooltip(display, {
                    name: n.name,
                    years: n.years,
                    age: n.age,
                    ageText: n.age !== undefined ? ageStandalone(t, n.sex, n.age) : undefined,
                    place: n.place,
                    address: n.address,
                    kinship: kinshipOf?.(n),
                    living: n.living,
                    livingLabel: livingLabelFor(t, n.sex),
                    livingName,
                  })}\n${t("tree.node.clickHint")}`}
                </title>
              )}
              <TreeNodeBox
                tint={tint}
                name={n.name}
                years={n.years}
                yearsApprox={n.yearsApprox}
                dates={n.dates}
                age={n.age}
                place={n.place}
                address={n.address}
                familyCounts={n.familyCounts}
                sex={n.sex}
                color={colorOf(n)}
                kinship={kinshipOf?.(n)}
                kinshipLineage={lineageOf?.(n)}
                kinshipDirect={directOf?.(n)}
                photo={{ node: n, mainRecords, compareRecords, mainRefCtx, compareRefCtx }}
                display={display}
                living={n.living}
                livingName={livingName}
                nodeH={nodeH}
                badges={badges}
              />
              {repeatTo && (
                <g
                  className="tree-node-repeat"
                  onClick={(e) => {
                    e.stopPropagation(); // the jump replaces the node's own select
                    onRepeatJump?.(repeatTo);
                  }}
                >
                  {n.continuesOn !== undefined ? (
                    // The Complete Tree: the number of the panel their line is in.
                    <NodeBadge
                      x={NODE_W - 14 - String(n.continuesOn).length * 3}
                      y={nodeH - 12}
                      letter={`→${n.continuesOn}`}
                      cls="tree-node-repeat-badge"
                      title={t("tree.node.continuesOn", { n: n.continuesOn })}
                    />
                  ) : (
                    <NodeBadge x={NODE_W - 12} y={nodeH - 12} letter="→" cls="tree-node-repeat-badge" title={t("tree.node.repeatHint")} />
                  )}
                </g>
              )}
              {/* Same corner as the repeat marker — a repeat carries no line of
                  its own, so the two can never appear on one node. */}
              {!repeatTo && hiddenTitle && n.hidden !== undefined && (
                <g
                  className="tree-node-repeat"
                  onClick={(e) => {
                    e.stopPropagation(); // continuing replaces the node's own select
                    onHiddenJump?.(n);
                  }}
                >
                  <NodeBadge
                    x={NODE_W - 20}
                    y={nodeH - 12}
                    letter={`+${n.hidden}`}
                    cls="tree-node-repeat-badge tree-node-hidden-badge"
                    title={hiddenTitle(n.hidden, n)}
                  />
                </g>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
});
