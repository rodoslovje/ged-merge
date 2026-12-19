// Shared tree geometry for the full-page tree views (Edit Tree & Compare Tree).
// Pure, framework-free: node sizing, the left-to-right layered layout, and the
// SVG connector paths. Both views render different node contents on top of this
// identical skeleton, so the geometry lives here once.

import type { TreeMode, TreeNode } from "./personTree";
import { marriageApprox } from "./nodeDisplay";

/** Which way a layered diagram grows: left→right (default) or top→bottom. The
 *  canonical home for the type — the UI's ChartSettings re-exports it. */
export type ChartAlignment = "lr" | "tb";

// ─── Node / grid sizing ───────────────────────────────────────────────────────

export const NODE_W = 220;
// The box of a name and one detail row, with little air above and below them —
// a chart is read by the hundred boxes, and their height is its length.
export const NODE_H = 46;
// Baseline of the name.
export const NAME_Y = 18;
// Each stacked detail line (lifespan, place, kinship) below the name is this tall.
export const DETAIL_ROW_H = 16;
// Baseline of the first detail row (beneath the name).
export const DETAIL_ROW_TOP = 35;

/** Which detail rows the current settings show — lifespan, place, and kinship each
 *  get their own stacked row beneath the name. */
export interface DetailToggles {
  showLifespan: boolean;
  /** Age folds into the lifespan row, or — with the lifespan hidden — stands on
   *  its own in that same row, so either toggle reserves the one row. */
  showAge: boolean;
  /** The sibling and child counts stand at the end of the lifespan row, and
   *  keep it when neither the lifespan nor the age is shown. */
  showFamilyCounts?: boolean;
  showPlace: boolean;
  /** Alone, the address is written on the place row; with the place shown
   *  too it takes a row of its own above it. */
  showAddress: boolean;
  /** How many rows the chart's addresses need: none when nobody drawn has an
   *  address, two when one is too long for a row ({@link addressOverflows}).
   *  A chart that does not count them keeps one. */
  addressLines?: 0 | 1 | 2;
  showKinship: boolean;
}

/** How many detail rows are enabled (0–5). */
export function detailRowCount(o: DetailToggles): number {
  // The address rows stand above the place's; with the place off, a person
  // with no address writes their place on the first of them instead.
  const address = o.showAddress ? o.addressLines ?? 1 : 0;
  const place = o.showPlace ? 1 + address : o.showAddress ? Math.max(1, address) : 0;
  return (o.showLifespan || o.showAge || o.showFamilyCounts ? 1 : 0) + place + (o.showKinship ? 1 : 0);
}

/** The node-box height for the current display settings: the base box holds the
 *  name plus one detail row; each additional enabled detail row makes it taller.
 *  Threaded into the layout fns and the box renderers so spacing, connectors, and
 *  rects all agree. */
export function nodeHeight(o: DetailToggles): number {
  return NODE_H + Math.max(0, detailRowCount(o) - 1) * DETAIL_ROW_H;
}
export const PHOTO_SIZE = 50;
// Photo sits on the left, vertically centred, ~3px inside the box border.
export const PHOTO_X = 3;
/** The photo's side in a box `nodeH` tall: {@link PHOTO_SIZE}, or what the
 *  lowest box (a name and one row) leaves inside its border. */
export const photoSize = (nodeH: number): number => Math.min(PHOTO_SIZE, nodeH - 2 * PHOTO_X);
// Text begins right of the photo column when a media folder is loaded (photos
// then occupy the reserved space); otherwise it starts at the left padding.
export const TEXT_X_PHOTO = PHOTO_X + PHOTO_SIZE + 8;
export const TEXT_X_PLAIN = 16;
export const COL_GAP = 80;
export const ROW_GAP = 18;
export const COL_STEP = NODE_W + COL_GAP;
export const ROW_STEP = NODE_H + ROW_GAP;
// Top→bottom diagrams advance generations along the vertical (NODE_H) axis. The
// slim ROW_GAP that stacks siblings in LR leaves almost no room for the
// parent→child connectors, which fan out sideways across the box width — in a
// family with many children they collapse into a barely-visible smear. So TB
// gets a much larger generation gap of its own.
export const ROW_GAP_TB = 70;
export const ROW_STEP_TB = NODE_H + ROW_GAP_TB;
export const PAD = 24;

// ─── Layout types ─────────────────────────────────────────────────────────────

/** The minimal node shape the shared canvas machinery (useTreeCanvas,
 *  TreeMinimap, selection) needs: a selection key plus a position in native
 *  (pre-zoom) canvas px. Every chart's nodes satisfy it structurally — layered
 *  `Placed` boxes, fan segments, relationship boxes, timeline rows. */
export interface ChartNode {
  key: string;
  x: number;
  y: number;
}

/** A tree node with absolute pixel coordinates assigned by `layout`. */
export interface Placed extends TreeNode {
  x: number;
  y: number;
  children: Placed[];
  partners: Placed[];
}

/** A laid-out tree flattened to a draw list: every node plus its connectors. */
export interface Flat {
  nodes: Placed[];
  edges: {
    id: string;
    d: string;
    partner?: boolean;
    /** Marriage label centred on a partner connector (when enabled + recorded),
     *  wrapped into `lines` that fit between the two boxes. `approxLine` — the
     *  line whose year is not exact, set in italics (see `marriageApprox`). */
    label?: { x: number; y: number; text: string; lines: string[]; approxLine?: number };
  }[];
}

/** Connector shape: smooth Béziers for the tidy tree, right-angle "elbows" for
 *  the grid (where parent→child can span many lanes, so a curve reads poorly). */
export type ChartConnector = "curve" | "elbow";

/** The visible window over the canvas, in canvas pixels. */
export interface Viewport {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Whether the minimap should start expanded for a diagram of `contentW`×`contentH`
 * shown through `viewport`. It only earns the space when the chart is much larger
 * than the screen — i.e. at most a quarter of its area is visible at once. Once
 * more than 25% already fits, the minimap defaults to collapsed (the small "show"
 * toggle stays available). Returns `false` until the viewport has been measured.
 */
export function minimapDefaultOpen(contentW: number, contentH: number, viewport: Viewport): boolean {
  if (viewport.width <= 0 || contentW <= 0 || contentH <= 0) return false;
  const shownFraction =
    (Math.min(viewport.width, contentW) * Math.min(viewport.height, contentH)) / (contentW * contentH);
  return shownFraction < 0.25;
}

/** How far the canvas's flex auto-margins push a chart that is smaller than the
 *  viewport away from the leading edge — 0 as soon as the scaled chart overflows. */
export function centreOffset(client: number, content: number, zoom: number): number {
  return Math.max(0, (client - content * zoom) / 2);
}

/** The largest scroll offset the canvas can reach at this scale. */
export function maxScroll(client: number, content: number, zoom: number): number {
  return Math.max(0, content * zoom - client);
}

/** `v` brought inside what the canvas can scroll to at this scale. */
export function clampScroll(v: number, client: number, content: number, zoom: number): number {
  return Math.min(maxScroll(client, content, zoom), Math.max(0, v));
}

/**
 * The scroll offset that keeps whatever sits under `focus` (canvas-local px)
 * under it while the scale goes from `from` to `to`.
 *
 * The result is clamped to what the canvas can actually reach, which is the
 * point: a pinch paints its target as a transform and only later hands it over
 * as a real scroll, so a target the scroll range cannot reproduce is a target
 * the chart visibly snaps back from when the fingers lift.
 */
export function scrollForZoom(
  scroll: number,
  focus: number,
  client: number,
  content: number,
  from: number,
  to: number,
): number {
  const point = (scroll + focus - centreOffset(client, content, from)) / from;
  return clampScroll(point * to + centreOffset(client, content, to) - focus, client, content, to);
}

/** Fraction of the visible canvas the minimap box may occupy on each axis —
   kept small so the overview stays a corner aid rather than covering the chart. */
const MINIMAP_MAX_W_FRACTION = 0.32;
const MINIMAP_MAX_H_FRACTION = 0.24;
/** Hard pixel floor for the box caps, so a tiny tree still renders a usable,
   clickable map on a small screen. */
const MINIMAP_MIN = 120;
/** Thinnest the map may get on its short axis before that axis is stretched on
   its own. A deep top-down tree runs ~70:1 (256 leaf boxes wide, 9 rows tall),
   which a uniform fit would squash to a 6px thread — visible but unreadable. */
const MINIMAP_MIN_THICKNESS = 80;

/** Box size and per-axis scales for the overview map of a `cw`×`ch` diagram (in
 *  on-screen pixels, i.e. zoom already applied) shown through `viewport`.
 *
 *  The tree is fitted with one uniform scale — the constraining axis fills its
 *  cap, the other takes only what it needs, so proportions stay true. Extreme
 *  aspect ratios are the exception: when that leaves the short axis under
 *  {@link MINIMAP_MIN_THICKNESS}, only that axis is scaled up to the floor. The
 *  map then reads as a navigation ribbon (rows spread apart, the long axis
 *  untouched) instead of a hairline. Callers must use `scaleX`/`scaleY`
 *  separately for node dots, the viewport rectangle and click mapping alike, so
 *  navigation stays exact under the stretch.
 */
export function minimapFit(cw: number, ch: number, viewport: Viewport) {
  const maxW = Math.max(MINIMAP_MIN, viewport.width * MINIMAP_MAX_W_FRACTION);
  const maxH = Math.max(MINIMAP_MIN, viewport.height * MINIMAP_MAX_H_FRACTION);
  const fit = Math.min(maxW / cw, maxH / ch);
  // Only the non-constraining axis can fall under the floor: the constraining
  // one sits at its cap, which is never below MINIMAP_MIN (> the floor).
  const scaleX = Math.max(fit, Math.min(maxW, MINIMAP_MIN_THICKNESS) / cw);
  const scaleY = Math.max(fit, Math.min(maxH, MINIMAP_MIN_THICKNESS) / ch);
  return { scaleX, scaleY, w: cw * scaleX, h: ch * scaleY };
}

// ─── Flattening & connectors ──────────────────────────────────────────────────

/** Collect every node plus its child and partner connectors from the laid-out tree. */
export function flatten(
  root: Placed,
  alignment: ChartAlignment = "lr",
  /** `"rounded"` is the elbow with its corners rounded. */
  connector: ChartConnector | "rounded" = "curve",
  nodeH: number = NODE_H,
  /** When set, label each couple's connector with their marriage (year / place).
   *  Descendant mode reads a partner node's marriage; ancestor mode reads a node's
   *  parents' marriage (bracketed between that node's two parent children). */
  marriageLabel?: (node: TreeNode) => string | undefined,
  /** True in ancestor mode (children are parents) — switches the marriage label
   *  from the partner connector to a bracket between a node's two parents. */
  ancestors = false,
  /** The tree was laid out against the depth axis (a bowtie's ancestor half):
   *  a node's graph children sit *before* it, so every parent→child connector
   *  runs the other way. */
  mirror = false,
): Flat {
  const shape: ChartConnector = connector === "curve" ? "curve" : "elbow";
  const round = connector === "rounded";
  const link = (from: Placed, to: Placed, shared = 0) => {
    if (mirror) return edgePath(to, from, alignment, shape, nodeH);
    const d = edgePath(from, to, alignment, shape, nodeH);
    return shape === "elbow" ? elbowPath(d, shared, round) : d;
  };
  // Elbows to the children of one box run along the same stem and trunk. Each
  // stretch is drawn by one of them only: drawn once per child, a trunk grows
  // heavier with every child, most of all on a chart zoomed far out.
  const across = (n: Placed) => (alignment === "tb" ? n.x : n.y);
  const shares = (from: Placed, children: Placed[]): number[] => {
    if (shape !== "elbow" || mirror) return children.map(() => 0);
    const side = (c: Placed) => Math.sign(across(c) - across(from));
    const reach = (c: Placed) => Math.abs(across(c) - across(from));
    const far = new Map<number, Placed>();
    for (const c of children) {
      const best = far.get(side(c));
      if (side(c) !== 0 && (!best || reach(c) > reach(best))) far.set(side(c), c);
    }
    // The child straight ahead draws the stem; else the first far one does.
    let stem = children.some((c) => side(c) === 0);
    return children.map((c) => {
      if (side(c) === 0) return 0;
      if (far.get(side(c)) !== c) return 2;
      if (stem) return 1;
      stem = true;
      return 0;
    });
  };
  const nodes: Placed[] = [];
  const edges: Flat["edges"] = [];
  (function walk(n: Placed) {
    nodes.push(n);
    // Spouses sit alongside the person (in the breadth direction), chained off
    // them; each union's children branch from that spouse.
    let prev: Placed = n;
    for (const p of n.partners) {
      nodes.push(p);
      const text = marriageLabel?.(p);
      const couple = coupleLink(prev, p, alignment, nodeH);
      edges.push({
        id: `${prev.key}~${p.key}`,
        d: couple.d,
        partner: true,
        label: text ? coupleLabel(couple, text, !!marriageApprox(p.marriage, text)) : undefined,
      });
      prev = p;
      const shared = shares(p, p.children);
      for (const [i, c] of p.children.entries()) {
        // Every child of the union leaves from the same box, so they share one
        // trunk that branches to each of them — including the child grid
        // compaction hoists onto the person's own lane, which used to get its
        // own straight line from the person and so read as that person's alone
        // while its siblings hung off the spouse.
        edges.push({ id: `${p.key}->${c.key}`, d: link(p, c, shared[i]) });
        walk(c);
      }
    }
    // Ancestor mode: link the node's two parents (its children) with a partner line
    // and hang the marriage label between them — the couple have no line of their own.
    if (ancestors && n.children.length >= 2) {
      const text = marriageLabel?.(n);
      if (text) {
        const b = parentBracket(n.children, alignment, nodeH);
        edges.push({ id: `${n.key}=m`, d: b.d, partner: true, label: coupleLabel(b, text, !!marriageApprox(n.marriage, text)) });
      }
    }
    // Children of a spouseless family connect to the person directly.
    const shared = shares(n, n.children);
    for (const [i, c] of n.children.entries()) {
      edges.push({ id: `${n.key}->${c.key}`, d: link(n, c, shared[i]) });
      walk(c);
    }
  })(root);
  return { nodes, edges };
}

/** How far from a corner a rounded elbow starts to turn. */
const CORNER = 10;

const num = (v: number) => Math.round(v * 100) / 100;

/** An elbow connector (`M`, `H`, `V`) without its first `skip` legs — those a
 *  sibling's connector already draws — and, with `round`, with its corners
 *  rounded. A rounded one still sets out along the leg it leaves, so it turns
 *  off the shared line in a curve. */
export function elbowPath(d: string, skip = 0, round = false): string {
  if ((!skip && !round) || /[LC]/.test(d)) return d;
  const pts: [number, number][] = [];
  for (const [, cmd, a, b] of d.matchAll(/([MHV])(-?[\d.]+)(?:,(-?[\d.]+))?/g)) {
    const [px, py] = pts[pts.length - 1] ?? [0, 0];
    const p: [number, number] = cmd === "M" ? [+a, +b] : cmd === "H" ? [+a, py] : [px, +a];
    if (!pts.length || p[0] !== px || p[1] !== py) pts.push(p);
  }
  const first = Math.min(skip, pts.length - 2);
  if (first < 0) return d;
  let out = round && first > 0 ? "" : `M${pts[first][0]},${pts[first][1]}`;
  for (let i = Math.max(first, 1); i < pts.length - 1; i++) {
    const [a, p, b] = [pts[i - 1], pts[i], pts[i + 1]];
    if (!round) {
      if (i > first) out += ` L${p[0]},${p[1]}`;
      continue;
    }
    const [lenIn, lenOut] = [Math.hypot(p[0] - a[0], p[1] - a[1]), Math.hypot(b[0] - p[0], b[1] - p[1])];
    // Two legs that run on in one line have no corner between them.
    if ((p[0] - a[0]) * (b[1] - p[1]) === (p[1] - a[1]) * (b[0] - p[0])) {
      if (!out) out = `M${p[0]},${p[1]}`;
      continue;
    }
    // A corner takes half a leg at most: the next one may need the other half.
    const r = Math.min(CORNER, lenIn / 2, lenOut / 2);
    const from = [p[0] - ((p[0] - a[0]) / lenIn) * r, p[1] - ((p[1] - a[1]) / lenIn) * r];
    const to = [p[0] + ((b[0] - p[0]) / lenOut) * r, p[1] + ((b[1] - p[1]) / lenOut) * r];
    // The quadratic curve through the corner, written as a cubic.
    const c1 = [from[0] + ((p[0] - from[0]) * 2) / 3, from[1] + ((p[1] - from[1]) * 2) / 3];
    const c2 = [to[0] + ((p[0] - to[0]) * 2) / 3, to[1] + ((p[1] - to[1]) * 2) / 3];
    out += `${out ? " L" : "M"}${num(from[0])},${num(from[1])} C${num(c1[0])},${num(c1[1])} ${num(c2[0])},${num(c2[1])} ${num(to[0])},${num(to[1])}`;
  }
  const last = pts[pts.length - 1];
  return `${out} L${last[0]},${last[1]}`;
}

// ─── Bowtie ───────────────────────────────────────────────────────────────────

/** Which way a pedigree page draws from its root: up, down, or both at once —
 *  the bowtie, ancestors on one side of the root and descendants on the other. */
export type ChartDirection = TreeMode | "both";

/** Keys of the bowtie's ancestor half carry this prefix, so a position there
 *  never collides with one on the descendant side (the root is drawn once, on
 *  the descendant side, where its spouses are). */
export const ANCESTOR_KEY_PREFIX = "a:";

/** The half of a bowtie a laid node belongs to, by its key. */
export function bowtieHalf(key: string): TreeMode {
  return key.startsWith(ANCESTOR_KEY_PREFIX) ? "ancestors" : "descendants";
}

/** A laid-out bowtie: the descendant half's root (the root person, with their
 *  spouses and every descendant hanging off them) and the ancestor half's root
 *  (the same person again, with the ancestors hanging off it — mirrored so they
 *  sit on the trailing side). Both roots share one position. */
export interface BowtieLaid {
  root: Placed;
  ancestors: Placed;
  width: number;
  height: number;
}

/** Whether a laid chart is a bowtie (carries the mirrored ancestor half). */
export function isBowtie(laid: { root: Placed }): laid is BowtieLaid {
  return "ancestors" in laid;
}

/**
 * Flip a laid tree along the depth axis, in place: the root moves to the
 * trailing end and the tree grows back towards the leading one — how a bowtie
 * draws its ancestors, for a branch of them printed in a frame of its own.
 */
export function mirrorDepth<T extends { root: Placed; width: number; height: number }>(
  laid: T,
  alignment: ChartAlignment = "lr",
  nodeH: number = NODE_H,
): T {
  const lr = alignment === "lr";
  const extent = lr ? laid.width - 2 * PAD - NODE_W : laid.height - 2 * PAD - nodeH;
  const walk = (n: Placed): void => {
    if (lr) n.x = extent - n.x;
    else n.y = extent - n.y;
    n.partners.forEach(walk);
    n.children.forEach(walk);
  };
  walk(laid.root);
  return laid;
}

/**
 * Bowtie layout: the descendants lay out as usual from the root, the ancestors
 * lay out the same way and are then flipped along the depth axis, so they sit
 * to the left (LR) or above (TB) the root while the descendants sit to the
 * right or below. The two halves are aligned on the root's breadth position
 * and share the tidy / grid placement of the direction charts, so a bowtie
 * reads as the two familiar charts joined at the root.
 */
export function layoutBowtie(
  ancestors: TreeNode,
  descendants: TreeNode,
  alignment: ChartAlignment = "lr",
  nodeH: number = NODE_H,
  grid = false,
): BowtieLaid {
  const lay = grid ? layoutGrid : layout;
  const a = lay(ancestors, alignment, nodeH);
  const d = lay(descendants, alignment, nodeH);
  const lr = alignment === "lr";
  const depthStep = lr ? COL_STEP : nodeH + ROW_GAP_TB;
  // How far the ancestor half reaches along the depth axis: the root's
  // position once the half is flipped to end at the root.
  const ancDepth = maxDepth(ancestors) * depthStep;
  // Breadth: both roots move to the larger of their two positions, so neither
  // half is pushed into negative coordinates.
  const breadthOf = (n: Placed) => (lr ? n.y : n.x);
  const rootB = Math.max(breadthOf(a.root), breadthOf(d.root));
  const shiftA = rootB - breadthOf(a.root);
  const shiftD = rootB - breadthOf(d.root);
  const walk = (n: Placed, fn: (n: Placed) => void): void => {
    fn(n);
    n.partners.forEach((p) => walk(p, fn));
    n.children.forEach((c) => walk(c, fn));
  };
  walk(a.root, (n) => {
    if (lr) { n.x = ancDepth - n.x; n.y += shiftA; } else { n.y = ancDepth - n.y; n.x += shiftA; }
    n.key = ANCESTOR_KEY_PREFIX + n.key;
    if (n.repeatOf) n.repeatOf = ANCESTOR_KEY_PREFIX + n.repeatOf;
  });
  walk(d.root, (n) => {
    if (lr) { n.x += ancDepth; n.y += shiftD; } else { n.y += ancDepth; n.x += shiftD; }
  });
  // Each half's extents come back padded; strip the padding, join, re-pad.
  const breadthExtent = Math.max(
    (lr ? a.height : a.width) - PAD * 2 + shiftA,
    (lr ? d.height : d.width) - PAD * 2 + shiftD,
  );
  const depthExtent = ancDepth + (lr ? d.width : d.height) - PAD * 2;
  return {
    root: d.root,
    ancestors: a.root,
    width: (lr ? depthExtent : breadthExtent) + PAD * 2,
    height: (lr ? breadthExtent : depthExtent) + PAD * 2,
  };
}

/** Flatten a bowtie to one draw list: the descendant half as drawn on its own,
 *  the ancestor half mirrored, and the root only once. */
export function flattenBowtie(
  laid: BowtieLaid,
  alignment: ChartAlignment = "lr",
  connector: ChartConnector = "curve",
  nodeH: number = NODE_H,
  marriageLabel?: (node: TreeNode) => string | undefined,
): Flat {
  const d = flatten(laid.root, alignment, connector, nodeH, marriageLabel, false);
  const a = flatten(laid.ancestors, alignment, connector, nodeH, marriageLabel, true, true);
  return {
    nodes: [...d.nodes, ...a.nodes.filter((n) => n !== laid.ancestors)],
    edges: [...d.edges, ...a.edges],
  };
}

/** Parent→child connector: a smooth Bézier from the parent's trailing edge (right
 *  in LR, bottom in TB) to the child's leading edge, curving along the depth axis.
 *  In `"elbow"` mode it's instead a right-angle path that drops down a shared
 *  trunk just inside the parent and turns into each child — the indented-tree look
 *  that keeps the grid legible when children sit many lanes below their parent. */
export function edgePath(
  parent: Placed,
  child: Placed,
  alignment: ChartAlignment,
  connector: ChartConnector = "curve",
  nodeH: number = NODE_H,
): string {
  if (connector === "elbow") {
    if (alignment === "tb") {
      // Depth runs down: drop from the parent's bottom, run across, drop in. A
      // child on the parent's own lane (same x) just gets the straight drop.
      const x1 = parent.x + NODE_W / 2;
      const y1 = parent.y + nodeH;
      const x2 = child.x + NODE_W / 2;
      const y2 = child.y;
      const my = (y1 + y2) / 2;
      return `M${x1},${y1} V${my} H${x2} V${y2}`;
    }
    // Depth runs right. Every child of a node forks from one shared point — the
    // parent box's right edge, mid-height: a short stem to a junction in the
    // column gap, a vertical bus to the child's lane (up or down), then a stub
    // into its left edge. A child on the parent's own lane needs no bus, so its
    // path collapses to a straight line.
    const startX = parent.x + NODE_W;
    const startY = parent.y + nodeH / 2;
    const junctionX = parent.x + NODE_W + COL_GAP / 2;
    const y2 = child.y + nodeH / 2;
    return `M${startX},${startY} H${junctionX} V${y2} H${child.x}`;
  }
  if (alignment === "tb") {
    const x1 = parent.x + NODE_W / 2;
    const y1 = parent.y + nodeH;
    const x2 = child.x + NODE_W / 2;
    const y2 = child.y;
    const my = (y1 + y2) / 2;
    return `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`;
  }
  const x1 = parent.x + NODE_W;
  const y1 = parent.y + nodeH / 2;
  const x2 = child.x;
  const y2 = child.y + nodeH / 2;
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
}

/** Connector + label anchor joining two boxes that form a couple, drawn box-centre
 *  to box-centre across the gap between them: bottom→top in LR (stacked), right→left
 *  in TB (side by side). Robust to which box comes first. */
function coupleLink(
  a: Placed,
  b: Placed,
  alignment: ChartAlignment,
  nodeH: number = NODE_H,
): { d: string; x: number; y: number; room: { w: number; h: number } } {
  if (alignment === "tb") {
    // Side by side: link the inner (facing) edges at each box's vertical centre.
    // A label there has the gap's width and the boxes' height.
    const [l, r] = a.x <= b.x ? [a, b] : [b, a];
    const x1 = l.x + NODE_W;
    const x2 = r.x;
    const y1 = l.y + nodeH / 2;
    const y2 = r.y + nodeH / 2;
    return { d: `M${x1},${y1} L${x2},${y2}`, x: (x1 + x2) / 2, y: (y1 + y2) / 2, room: { w: x2 - x1 - 8, h: nodeH } };
  }
  // Stacked: link the inner edges at each box's horizontal centre.
  const [hi, lo] = a.y <= b.y ? [a, b] : [b, a];
  const x1 = hi.x + NODE_W / 2;
  const x2 = lo.x + NODE_W / 2;
  const y1 = hi.y + nodeH;
  const y2 = lo.y;
  // Stacked boxes leave one line of room, as wide as a box.
  return { d: `M${x1},${y1} L${x2},${y2}`, x: (x1 + x2) / 2, y: (y1 + y2) / 2, room: { w: NODE_W, h: LABEL_LINE_H } };
}

/** The marriage label on a couple's connector: at its midpoint, wrapped to the room there. */
function coupleLabel(link: ReturnType<typeof coupleLink>, text: string, approx: boolean): NonNullable<Flat["edges"][number]["label"]> {
  const lines = wrapLabel(text, link.room.w, link.room.h);
  const approxLine = approx ? lines.findIndex((l) => /\d/.test(l)) : -1;
  return { x: link.x, y: link.y, text, lines, ...(approxLine >= 0 ? { approxLine } : null) };
}

/** Marriage line between a node's two parents (ancestor mode): joins their boxes
 *  through their centres, with the label at the midpoint — sitting between husband
 *  and wife, exactly like a descendant partner line. */
function parentBracket(
  parents: Placed[],
  alignment: ChartAlignment,
  nodeH: number = NODE_H,
): ReturnType<typeof coupleLink> {
  return coupleLink(parents[0], parents[parents.length - 1], alignment, nodeH);
}

// ─── Layout ───────────────────────────────────────────────────────────────────

/**
 * Layered layout. Depth (generation) advances along one axis; siblings and
 * spouses spread along the other ("breadth"). A person and their spouse(s) occupy
 * one depth slot, their children the next. With a single union the couple sits
 * together, centred over their shared children. With several unions each spouse
 * is instead placed over its own union's children (the person beside the first),
 * so a later marriage spreads out far enough for its connectors to read clearly.
 * The exact breadth arrangement lives in `arrange`; every group reserves enough
 * rows for both its children and its couple, so no two subtrees overlap.
 *
 * The algorithm runs in left→right space (depth = x, breadth = y); for "tb" the
 * placed coordinates are transposed at the end. Because the box is much wider
 * than tall, the depth and breadth step sizes differ per alignment so generations
 * and siblings each get spacing matched to the box dimension they advance along.
 */
export function layout(
  root: TreeNode,
  alignment: ChartAlignment = "lr",
  nodeH: number = NODE_H,
): { root: Placed; width: number; height: number } {
  const lr = alignment === "lr";
  // Step along generations (depth) and along siblings/spouses (breadth). In LR
  // depth runs horizontally (NODE_W wide), breadth vertically (nodeH tall); in
  // TB they swap, so the breadth step must clear the box width and vice versa.
  const depthStep = lr ? COL_STEP : nodeH + ROW_GAP_TB;
  const breadthStep = lr ? nodeH + ROW_GAP : COL_STEP;

  // Per-node breadth arrangement, in row units (alignment-independent): the
  // breadth row of the person and each spouse ("members", person first), where
  // the children block starts, and the total rows the group reserves. A single
  // union centres the couple over its shared children; multiple unions instead
  // give each spouse its own children to sit over — with the person adjacent to
  // the first — so a later marriage spreads out and its connectors stay legible.
  interface Arrange { memberY: number[]; childStart: number; band: number }
  const arrangeMemo = new Map<TreeNode, Arrange>();
  const arrange = (node: TreeNode): Arrange => {
    const cached = arrangeMemo.get(node);
    if (cached) return cached;
    // Child rows per "group": the person's spouseless children first, then each
    // union's children, in couple order. w[0] is the person, w[i>0] the spouses.
    const w = [
      node.children.reduce((s, c) => s + groupRows(c), 0),
      ...node.partners.map((p) => p.children.reduce((s, c) => s + groupRows(c), 0)),
    ];
    const childRows = w.reduce((s, n) => s + n, 0);
    const coupleSize = w.length;

    let result: Arrange;
    if (node.partners.length <= 1) {
      // Couple centred over the (shared) children block.
      const band = Math.max(1, childRows, coupleSize);
      const coupleTop = (band - coupleSize) / 2;
      result = {
        memberY: w.map((_, i) => coupleTop + i),
        childStart: (band - childRows) / 2,
        band,
      };
    } else {
      // Spread: place each member over the centre of its own children (the
      // person over its spouseless children, each spouse over that union's),
      // pushed right only as far as needed to stay clear of the previous member.
      const start: number[] = [];
      let acc = 0;
      for (const width of w) { start.push(acc); acc += width; }
      const memberY: number[] = [];
      let prev = -Infinity;
      w.forEach((width, i) => {
        const own = width > 0 ? start[i] + (width - 1) / 2 : prev + 1;
        const y = Math.max(prev === -Infinity ? 0 : prev + 1, own);
        memberY.push(y);
        prev = y;
      });
      result = {
        memberY,
        childStart: 0,
        band: Math.max(1, childRows, memberY[memberY.length - 1] + 1),
      };
    }
    arrangeMemo.set(node, result);
    return result;
  };
  const groupRows = (node: TreeNode): number => arrange(node).band;

  const place = (node: TreeNode, depth: number, top: number): Placed => {
    const x = depth * depthStep;
    const { memberY, childStart } = arrange(node);

    // Children (direct first, then each union's, in couple order) laid out
    // contiguously from the block start. `y` is the breadth coordinate; it
    // becomes `x` after the transpose for "tb".
    let cursor = top + childStart * breadthStep;
    const placeKids = (kids: TreeNode[]): Placed[] =>
      kids.map((c) => {
        const placed = place(c, depth + 1, cursor);
        cursor += groupRows(c) * breadthStep;
        return placed;
      });
    const directChildren = placeKids(node.children);
    const partnerChildren = node.partners.map((p) => placeKids(p.children));

    const partners: Placed[] = node.partners.map((p, i) => ({
      ...p,
      x,
      y: top + memberY[i + 1] * breadthStep,
      children: partnerChildren[i],
      partners: [],
    }));
    return { ...node, x, y: top + memberY[0] * breadthStep, children: directChildren, partners };
  };

  const placed = place(root, 0, 0);
  const total = groupRows(root);
  // Computed in LR space; for TB swap each node's axes so depth runs down.
  if (!lr) transpose(placed);

  // Extents along each axis, then mapped to width/height by alignment.
  const depthExtent = maxDepth(root) * depthStep + (lr ? NODE_W : nodeH);
  const breadthExtent = (total - 1) * breadthStep + (lr ? nodeH : NODE_W);
  return {
    root: placed,
    width: (lr ? depthExtent : breadthExtent) + PAD * 2,
    height: (lr ? breadthExtent : depthExtent) + PAD * 2,
  };
}

/**
 * Grid layout — the "Excel columns" diagram. Generations form aligned columns
 * (the depth axis) exactly like the tidy tree, but each person snaps to a regular
 * lane on the breadth axis so boxes line up like a spreadsheet.
 *
 * It's compact: a node shares its lane with its *first* next-column child —
 * whether a direct child or its first union's first child — so an only-child
 * lineage stays on a single row and merely steps one column per generation: the
 * start person sits top-left and the direct line runs straight across. The
 * spouse sits pinned on the lane right below the person (same column, so it
 * can't share the row) and the union's second child shares *that* lane in turn.
 * A lane is only spent on further siblings and on each spouse. The result reads
 * like an indented spreadsheet.
 *
 * Same `{ root, width, height }` contract as `layout`, so `flatten`, the
 * connectors, the minimap and the SVG export consume it unchanged. Pair it with
 * the `"elbow"` connector in `flatten`: branches that drop several lanes below
 * their parent need the right-angle routing to stay legible.
 */
export function layoutGrid(
  root: TreeNode,
  alignment: ChartAlignment = "lr",
  nodeH: number = NODE_H,
): { root: Placed; width: number; height: number } {
  const lr = alignment === "lr";
  const depthStep = lr ? COL_STEP : nodeH + ROW_GAP_TB;
  const breadthStep = lr ? nodeH + ROW_GAP : COL_STEP;

  // Running lane index. It only ever advances, so its final value is the last
  // lane used. Computed in LR space — depth → x, lane → y — then transposed for TB.
  let lane = 0;
  const place = (node: TreeNode, depth: number): Placed => {
    const x = depth * depthStep;
    const myLane = lane; // this node sits on the current lane…

    // …which its first spouseless child shares; each later child steps down one.
    let claimed = false;
    const children = node.children.map((c) => {
      if (claimed) lane++;
      claimed = true;
      return place(c, depth + 1);
    });

    // Spouses share the person's column, so each takes a fresh lane below; a
    // spouse in turn shares its lane with its own first child.
    // The last lane this column holds one of the couple on. A spouse with no
    // children takes the one after it, beside the couple, however many lanes
    // the children placed so far run to — those are all in later columns.
    let beside = myLane;
    const partners: Placed[] = node.partners.map((p, pi) => {
      // The first union's first child rises onto the person's still-free lane,
      // so the direct line runs straight across and the union spends no lane on
      // it. The spouse stays pinned right below the person, and the second
      // child shares the spouse's lane (when the first child's subtree allows).
      if (pi === 0 && !claimed && p.children.length > 0) {
        claimed = true;
        const pLane = myLane + 1;
        const first = place(p.children[0], depth + 1);
        const rest = p.children.slice(1).map((c) => {
          lane = Math.max(lane + 1, pLane);
          return place(c, depth + 1);
        });
        lane = Math.max(lane, pLane); // the spouse's lane is spent either way
        beside = pLane;
        return { ...p, x, y: pLane * breadthStep, children: [first, ...rest], partners: [] };
      }
      if (p.children.length === 0) {
        beside++;
        lane = Math.max(lane, beside);
        return { ...p, x, y: beside * breadthStep, children: [], partners: [] };
      }
      const pLane = ++lane;
      beside = pLane;
      let pClaimed = false;
      const pChildren = p.children.map((c) => {
        if (pClaimed) lane++;
        pClaimed = true;
        return place(c, depth + 1);
      });
      return { ...p, x, y: pLane * breadthStep, children: pChildren, partners: [] };
    });

    return { ...node, x, y: myLane * breadthStep, children, partners };
  };

  const placed = place(root, 0);
  if (!lr) transpose(placed);

  const laneCount = lane + 1;
  const depthExtent = maxDepth(root) * depthStep + (lr ? NODE_W : nodeH);
  const breadthExtent = (laneCount - 1) * breadthStep + (lr ? nodeH : NODE_W);
  return {
    root: placed,
    width: (lr ? depthExtent : breadthExtent) + PAD * 2,
    height: (lr ? breadthExtent : depthExtent) + PAD * 2,
  };
}

/** Swap x/y on a placed node and its whole subtree (spouses and their children
 *  included) — turns the left→right placement into top→bottom. */
function transpose(n: Placed): void {
  [n.x, n.y] = [n.y, n.x];
  n.partners.forEach(transpose);
  n.children.forEach(transpose);
}

/** Generations deep: spouses share the person's column, but their children don't. */
function maxDepth(node: TreeNode): number {
  const kids = [...node.children, ...node.partners.flatMap((p) => p.children)];
  return kids.length === 0 ? 0 : 1 + Math.max(...kids.map(maxDepth));
}

export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Glyph width of the 10px monospace place font. */
const PLACE_CHAR_W = 6;
/** How far a place row's text is squeezed before it is broken or cut: a fifth
 *  more characters than the row holds at the font's own width. */
const PLACE_SQUEEZE = 1.2;

/** The width a box leaves a row of text that starts at `textX`. */
const rowWidth = (textX: number): number => NODE_W - textX - 12;

/** How many characters a place or address row holds, squeezed as far as it
 *  goes — fewer in a box with a photo, whose text starts further in. */
export function placeRowChars(textX: number = TEXT_X_PLAIN): number {
  return Math.floor((rowWidth(textX) / PLACE_CHAR_W) * PLACE_SQUEEZE);
}

/** SVG `<text>` props that squeeze a place or address row wider than the box's
 *  text area into it, as {@link nameFit} does a name; a row that fits renders
 *  naturally. */
export function placeFit(text: string, textX: number): { textLength?: number; lengthAdjust?: "spacingAndGlyphs" } {
  const available = rowWidth(textX);
  return text.length * PLACE_CHAR_W > available ? { textLength: available, lengthAdjust: "spacingAndGlyphs" } : {};
}

/** Glyph width of the 11px monospace lifespan font. */
const YEAR_CHAR_W = 6.5;

/** The width a lifespan row takes in a box whose text starts at `textX`, with
 *  `reserved` px of the row kept for what stands at its end (the family
 *  counts, the status badges), and the SVG `<text>` props that squeeze a row
 *  of whole dates too wide for that into it. Bare years always fit. */
export function yearsFit(text: string, textX: number, reserved = 0): { width: number; fit: ReturnType<typeof placeFit> } {
  const available = rowWidth(textX) - reserved;
  const natural = text.length * YEAR_CHAR_W;
  return natural > available
    ? { width: available, fit: { textLength: available, lengthAdjust: "spacingAndGlyphs" } }
    : { width: natural, fit: {} };
}

/** Whether an address is too long for one row of a box, even squeezed. */
export function addressOverflows(address: string | undefined, textX: number = TEXT_X_PLAIN): boolean {
  return !!address && address.length > placeRowChars(textX);
}

/**
 * An address on the rows a box has for it, `max` characters each. One row: the
 * address, cut with "…" when it is too long. Two rows: an address that fits
 * stays on the first; a longer one breaks before its bracketed house name —
 * "Bitnje 6" over "(pd Urbanov Jaka)" — or, with none there, at the last space
 * that fits. Only the second row is ever cut.
 */
export function wrapAddress(address: string, rows: 1 | 2 = 1, max: number = placeRowChars()): string[] {
  if (rows === 1 || address.length <= max) return [truncate(address, max)];
  const bracket = address.search(/\s[([]/);
  let cut = bracket > 0 && bracket <= max ? bracket : -1;
  if (cut < 0) {
    // The last break that leaves the first row within the box; a comma stays on it.
    for (let i = Math.min(max, address.length - 1); i > 0 && cut < 0; i--) {
      if (address[i] === " ") cut = i;
    }
  }
  if (cut < 0) cut = max;
  return [address.slice(0, cut).trim(), truncate(address.slice(cut).trim(), max)];
}

/** Average glyph width and line height of the 11px marriage-label font. */
const LABEL_CHAR_W = 6.7;
export const LABEL_LINE_H = 13;

/**
 * A marriage label broken at spaces into lines no wider than `width`, at most
 * as many as fit in `height` — a word too long for a line, or text past the
 * last line, ends in "…". Side-by-side spouses leave only the column gap
 * between them, and a label wider than that ran under both boxes.
 */
export function wrapLabel(text: string, width: number, height: number): string[] {
  const max = Math.max(4, Math.floor(width / LABEL_CHAR_W));
  const maxLines = Math.max(1, Math.floor(height / LABEL_LINE_H));
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.length ? lines[lines.length - 1] : undefined;
    if (last !== undefined && last.length + 1 + word.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(truncate(word, max));
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1].replace(/…$/, "");
  kept[maxLines - 1] = `${last.slice(0, max - 1)}…`;
  return kept;
}

/** Average glyph width of the 12px/600 node-name font, for overflow detection. */
const NAME_CHAR_W = 7;

/** SVG `<text>` props that squeeze an overflowing person name into the box's
 *  text area (glyphs compress horizontally); a name that fits renders
 *  naturally. Names are never ellipsized — the chart, and its SVG/PDF exports,
 *  always carry the full name. `width` is the name's drawn width, measured in
 *  the page's own font; without it an average glyph stands in. A name is only
 *  ever squeezed, never stretched: an estimate wider than the serif face's real
 *  glyphs stretched a name that fitted, so names of one chart read in
 *  different sizes. */
export function nameFit(
  name: string,
  textX: number,
  width: number = name.length * NAME_CHAR_W,
): { textLength?: number; lengthAdjust?: "spacingAndGlyphs" } {
  const available = NODE_W - textX - 12;
  return width > available
    ? { textLength: available, lengthAdjust: "spacingAndGlyphs" }
    : {};
}

