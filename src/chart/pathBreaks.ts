// A connector that runs across a chart — between two families of the 4
// Families chart — crosses the lines of the families it passes. It is broken
// off either side of each crossing, so the two lines read as not meeting.
//
// Pure geometry on SVG path data: the `M`, `H`, `V`, `L` and `C` commands the
// chart layouts write, all absolute.

interface Point { x: number; y: number }

/** A connector stops this far clear of a line it crosses — measured square to
 *  that line, so a crossing at a shallow angle gets a longer break. */
export const CROSSING_GAP = 3;
/** The longest break either side of a crossing, however shallow. */
const MAX_BREAK = 36;
/** Straight pieces a curve is read as: of the connector being cut, and of the
 *  lines it may cross. */
const CUT_STEPS = 96;
const OTHER_STEPS = 16;
const EPS = 1e-6;

/** A path as polylines, one per subpath. */
function polylines(d: string, steps: number): Point[][] {
  const out: Point[][] = [];
  let line: Point[] = [];
  let at: Point = { x: 0, y: 0 };
  for (const [, cmd, args] of d.matchAll(/([MHVLC])([^MHVLC]*)/g)) {
    const n = args.match(/-?[\d.]+(?:e-?\d+)?/g)?.map(Number) ?? [];
    if (cmd === "M") {
      at = { x: n[0], y: n[1] };
      line = [at];
      out.push(line);
      continue;
    }
    if (cmd === "C") {
      const [p0, p1, p2, p3] = [at, { x: n[0], y: n[1] }, { x: n[2], y: n[3] }, { x: n[4], y: n[5] }];
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const s = 1 - t;
        const [a, b, c, e] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
        line.push({ x: a * p0.x + b * p1.x + c * p2.x + e * p3.x, y: a * p0.y + b * p1.y + c * p2.y + e * p3.y });
      }
      at = p3;
      continue;
    }
    at = cmd === "H" ? { x: n[0], y: at.y } : cmd === "V" ? { x: at.x, y: n[0] } : { x: n[0], y: n[1] };
    line.push(at);
  }
  return out;
}

/** Where along `a→b` (0…1) the segment `c→d` crosses it, and where along
 *  `c→d`; nothing for parallel segments. */
function crossing(a: Point, b: Point, c: Point, d: Point): { t: number; u: number; sin: number } | undefined {
  const [rx, ry, sx, sy] = [b.x - a.x, b.y - a.y, d.x - c.x, d.y - c.y];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < EPS) return undefined;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
  return { t, u, sin: Math.abs(den) / (Math.hypot(rx, ry) * Math.hypot(sx, sy)) };
}

/** Which side of the line through `a` and `b` the point `p` lies on: its sign. */
const side = (a: Point, b: Point, p: Point) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));

const round = (v: number) => Math.round(v * 100) / 100;

/** A line crossed, as the pieces it is drawn of and the box around them. */
interface ParsedOther {
  lines: Point[][];
  box: { x0: number; x1: number; y0: number; y1: number };
}

/** The lines already parsed, per list of them: a chart breaks link after link
 *  against the same, growing list, and parsing every line again for each link
 *  cost a large 4 Families chart seconds. */
const parsedLists = new WeakMap<readonly string[], Map<string, ParsedOther | null>>();

function parsedOther(list: readonly string[], d: string): ParsedOther | null {
  let known = parsedLists.get(list);
  if (!known) parsedLists.set(list, (known = new Map()));
  let parsed = known.get(d);
  if (parsed === undefined) {
    const lines = polylines(d, OTHER_STEPS);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, n = 0;
    for (const line of lines) {
      for (const p of line) {
        if (p.x < x0) x0 = p.x;
        if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y;
        if (p.y > y1) y1 = p.y;
        n++;
      }
    }
    parsed = n < 2 ? null : { lines, box: { x0, x1, y0, y1 } };
    known.set(d, parsed);
  }
  return parsed;
}

/**
 * `d` with a break either side of every place it crosses one of `others`,
 * wide enough to stand `gap` clear of the line crossed; `d` itself when it
 * crosses none. A line that only touches the
 * connector — ends on it, leaves from its end, or runs along it until one of
 * them turns away — is not a crossing. A cut
 * path comes back as straight pieces, its curves included.
 */
export function breakAtCrossings(d: string, others: readonly string[], gap: number = CROSSING_GAP): string {
  const path = polylines(d, CUT_STEPS);
  if (path.length !== 1 || path[0].length < 2) return d;
  const pts = path[0];
  // Each piece's start, as a distance along the connector.
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = along[along.length - 1];

  const cuts: { at: number; half: number }[] = [];
  for (const other of others) {
    if (other === d) continue;
    const parsed = parsedOther(others, other);
    if (!parsed) continue;
    const { lines, box } = parsed;
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      if (Math.max(a.x, b.x) < box.x0 || Math.min(a.x, b.x) > box.x1 || Math.max(a.y, b.y) < box.y0 || Math.min(a.y, b.y) > box.y1) continue;
      for (const line of lines) {
        for (let j = 1; j < line.length; j++) {
          const hit = crossing(a, b, line[j - 1], line[j]);
          if (!hit || hit.t < 0 || hit.t >= 1) continue;
          // A joint between two pieces of the line counts once; its two ends
          // do not count at all.
          const lo = j === 1 ? EPS : 0;
          const hi = j === line.length - 1 ? 1 - EPS : 1;
          if (hit.u < lo || hit.u >= hi) continue;
          // At a corner — the connector's or the line's — the two cross only
          // if one really passes to the other side: a connector that turns
          // off a line it ran along has not crossed it.
          if (hit.t < EPS && i > 1 && side(line[j - 1], line[j], pts[i - 2]) * side(line[j - 1], line[j], b) >= 0) continue;
          if (hit.u < EPS && j > 1 && side(a, b, line[j - 2]) * side(a, b, line[j]) >= 0) continue;
          const at = along[i - 1] + hit.t * (along[i] - along[i - 1]);
          if (at > gap && at < total - gap) cuts.push({ at, half: Math.min(gap / hit.sin, MAX_BREAK) });
        }
      }
    }
  }
  if (cuts.length === 0) return d;
  cuts.sort((m, n) => m.at - n.at);

  /** The point `s` along the connector. */
  const pointAt = (s: number): Point => {
    let i = 1;
    while (i < pts.length - 1 && along[i] < s) i++;
    const f = along[i] === along[i - 1] ? 0 : (s - along[i - 1]) / (along[i] - along[i - 1]);
    return { x: pts[i - 1].x + f * (pts[i].x - pts[i - 1].x), y: pts[i - 1].y + f * (pts[i].y - pts[i - 1].y) };
  };
  /** The connector from `from` to `to` along it, as a subpath. */
  const piece = (from: number, to: number): string => {
    const inner = pts.filter((_, i) => along[i] > from + EPS && along[i] < to - EPS);
    return [pointAt(from), ...inner, pointAt(to)].map((p, i) => `${i ? "L" : "M"}${round(p.x)},${round(p.y)}`).join(" ");
  };
  const pieces: string[] = [];
  let from = 0;
  for (const { at, half } of cuts) {
    if (at - half > from) pieces.push(piece(from, at - half));
    from = Math.max(from, at + half);
  }
  if (from < total) pieces.push(piece(from, total));
  return pieces.join(" ");
}
