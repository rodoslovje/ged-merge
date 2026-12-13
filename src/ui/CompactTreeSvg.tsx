import { memo } from "react";
import { PAD, type Flat, type Placed } from "../chart/treeLayout";
import { YearsText } from "./YearsText";
import { COMPACT_ROW_H, COMPACT_STUB, compactSegments, type CompactLine, type CompactNote } from "../chart/compactTree";

// The compact tree's body: a line of text per person and the connectors
// between them (see `chart/compactTree.ts`). It answers to the same canvas as
// the boxed tree — `svg.tree-svg`, a `[data-key]` group per person — so
// selection, the hover card, find-in-chart, the SVG export and the print take
// it as they take TreeSvg.

/** The text styles a line is drawn in, as canvas fonts, for measuring it. */
let measureCtx: CanvasRenderingContext2D | null | undefined;
const FONT_PX = 12;
const YEARS_PX = 11;

/** The drawn width of a note: a line of plain text. */
export function compactNoteWidth(text: string): number {
  return compactLineWidth({ name: "", rest: text }, true);
}

/** The drawn width of a line. Measured once per layout, in the page's own
 *  font; without a canvas (tests) an average glyph stands in. `trim` leaves
 *  the space between its parts out, for a line of one part. */
export function compactLineWidth(line: CompactLine, trim = false): number {
  if (measureCtx === undefined) {
    measureCtx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  }
  const family = measureCtx ? getComputedStyle(document.body).fontFamily : "";
  // The lifespan is set as data is everywhere else: the mono face, a size down.
  const mono = measureCtx ? getComputedStyle(document.documentElement).getPropertyValue("--font-mono") || family : "";
  let w = 0;
  for (const seg of compactSegments(line)) {
    const text = trim ? seg.text.trim() : seg.text;
    if (!measureCtx) {
      w += text.length * 6.5;
      continue;
    }
    measureCtx.font = seg.part === "years"
      ? `400 ${YEARS_PX}px ${mono}`
      : `${seg.part === "name" ? 600 : 400} ${FONT_PX}px ${family}`;
    w += measureCtx.measureText(text).width;
  }
  return Math.ceil(w);
}

interface Props {
  flat: Flat;
  width: number;
  height: number;
  /** The line of each drawn position, by node key, with its measured width. */
  lines: Map<string, CompactLine & { width: number }>;
  /** The lines that stand between two people: a couple's marriage. */
  notes?: (CompactNote & { text: string })[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  /** Node just jumped to by find-in-chart. */
  flashKey?: string | null;
  /** The name's colour, when the Color axis hands colours out. */
  colorOf?: (n: Placed) => string | undefined;
  /** What a line's closing marker does and says: jump to the position that
   *  carries the line, or continue from a person the generation limit cut. */
  onMark?: (n: Placed) => void;
  markTitle?: (n: Placed) => string | undefined;
}

// Memoized for the reason TreeSvg is: the canvas re-renders on every scroll
// and zoom tick, and a wall chart is thousands of lines.
export const CompactTreeSvg = memo(function CompactTreeSvg({
  flat, width, height, lines, notes, selectedKey, onSelect, flashKey, colorOf, onMark, markTitle,
}: Props) {
  return (
    <svg className="tree-svg compact-tree" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img">
      <g transform={`translate(${PAD},${PAD})`}>
        {flat.edges.map((e) => (
          <path key={e.id} className={`tree-edge compact-edge${e.link ? " compact-link" : ""}`} d={e.d} />
        ))}
        {notes?.map((note) => (
          <text key={note.key} className="compact-line compact-note" x={note.x + COMPACT_STUB} y={note.y + COMPACT_ROW_H / 2} dominantBaseline="central">
            {note.text}
          </text>
        ))}
        {flat.nodes.map((n) => {
          const line = lines.get(n.key);
          if (!line) return null;
          const title = line.mark ? markTitle?.(n) : undefined;
          return (
            <g
              key={n.key}
              data-key={n.key}
              transform={`translate(${n.x},${n.y})`}
              className={`tree-node compact-node${n.key === selectedKey ? " selected" : ""}${n.key === flashKey ? " find-hit" : ""}`}
              tabIndex={0}
              role="button"
              aria-label={line.years ? `${line.name}, ${line.years}` : line.name}
              aria-pressed={n.key === selectedKey}
              onClick={() => onSelect(n.key)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                onSelect(n.key);
              }}
            >
              <rect className="compact-hit" x={COMPACT_STUB - 3} y={0.5} width={line.width + 6} height={COMPACT_ROW_H - 1} rx={3} ry={3} />
              <text className="compact-line" xmlSpace="preserve" x={COMPACT_STUB} y={COMPACT_ROW_H / 2} dominantBaseline="central">
                {compactSegments(line).map((seg) =>
                  seg.part === "name" ? (
                    <tspan key={seg.part} className="compact-name" style={{ fill: colorOf?.(n) }}>{seg.text}</tspan>
                  ) : seg.part === "mark" ? (
                    <tspan
                      key={seg.part}
                      className="compact-mark"
                      onClick={(e) => {
                        e.stopPropagation(); // the marker's jump replaces the select
                        onMark?.(n);
                      }}
                    >
                      {title && <title>{title}</title>}
                      {seg.text}
                    </tspan>
                  ) : seg.part === "years" ? (
                    <tspan key={seg.part} className="compact-years gm-data">
                      {" "}
                      <YearsText text={line.years!} approx={line.approx} svg />
                    </tspan>
                  ) : (
                    <tspan key={seg.part}>{seg.text}</tspan>
                  ),
                )}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
});
