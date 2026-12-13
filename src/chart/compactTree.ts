// The compact tree: the layered chart without its boxes. Each person is one
// line of text, a spouse the line below — under the line of their marriage,
// where it has a date or a place — and every generation a column — the
// outline a wall print of several hundred descendants needs, where a box per
// person runs out of paper long before the family does.
//
// Lanes follow the grid (`layoutGrid`): a person's first child shares their
// lane, the later ones stack below. Columns are as wide as their longest line,
// so the text has to be measured — the caller hands in the widths, which keeps
// this module free of the DOM.

import type { YearsApprox } from "../gedcom/lifespan";
import type { TreeNode } from "./personTree";
import { ANCESTOR_KEY_PREFIX, PAD, type Flat, type Placed } from "./treeLayout";

/** Height of one line of text, in canvas px. */
export const COMPACT_ROW_H = 14;
/** From a column's trunk to where its text starts. */
export const COMPACT_STUB = 10;
/** From the end of a column's longest line to the next column's trunk. */
const COL_GAP = 28;
/** Space between a line's text and the connector that leaves or reaches it. */
const TEXT_GAP = 3;
/** A later union's trunk stands this far left of the one before it, so two
 *  families of one person never share a line. */
const TRUNK_STEP = 5;
const TRUNK_MAX = 3;
/** A link between two families turns this far left of the column it reaches:
 *  clear of every trunk there. */
const LINK_STEP = TRUNK_MAX * TRUNK_STEP + 6;
/** A link stops this far either side of a line it crosses. */
const LINK_GAP = 3;
/** Empty lanes between two families' trees. */
const FAMILY_GAP = 2;

/** One line of the compact tree, as text: the marriage ahead of a spouse's
 *  name, the name, the lifespan (`approx` — which of its years are not exact),
 *  what follows it (the place), and a closing marker ("+12" not shown, "→"
 *  drawn elsewhere). */
export interface CompactLine {
  lead?: string;
  name: string;
  years?: string;
  approx?: YearsApprox;
  rest?: string;
  mark?: string;
}

export type CompactPart = "lead" | "name" | "years" | "rest" | "mark";

/** The parts of a line with the spaces between them, in drawing order — one
 *  rule for what is measured and what is drawn. */
export function compactSegments(line: CompactLine): { text: string; part: CompactPart }[] {
  const out: { text: string; part: CompactPart }[] = [];
  if (line.lead) out.push({ text: `${line.lead} `, part: "lead" });
  out.push({ text: line.name, part: "name" });
  if (line.years) out.push({ text: ` ${line.years}`, part: "years" });
  if (line.rest) out.push({ text: `${line.years ? "," : ""} ${line.rest}`, part: "rest" });
  if (line.mark) out.push({ text: ` ${line.mark}`, part: "mark" });
  return out;
}

/** A line of its own above a person's: the marriage that joins them to the
 *  person above. Placed as a node is; `key` is the key of the person below. */
export interface CompactNote { key: string; x: number; y: number }

/** A node's line as the layout needs it: how wide its text draws, and how wide
 *  the note above it, when it has one. */
export interface CompactWidths {
  line: (node: TreeNode) => number;
  note?: (node: TreeNode) => number | undefined;
}

export interface CompactLaid {
  root: Placed;
  width: number;
  height: number;
  /** Every line and its connectors. A node's `x` is its column's trunk — the
   *  text starts {@link COMPACT_STUB} further in — and `y` the top of its row. */
  flat: Flat;
  notes: CompactNote[];
}

interface Slot {
  node: TreeNode;
  depth: number;
  lane: number;
  note?: number;
  groups: Group[];
  partners: Slot[];
  /** A spouse whose children hang from the person's line rather than their own. */
  exit?: Slot;
  /** Which of the trunks beside the next column is this one's children's: the
   *  person's own, or a spouse's union's. */
  trunk?: number;
}
/** One family's children and the line they hang from. */
interface Group { from: Slot; kids: Slot[]; union?: number; owner: Slot }
/** A drawn trunk: where it stands, and whose children hang from it. */
interface Trunk { x: number; top: number; bottom: number; owner: Slot }

/** A tree given its lanes and columns, before anything is drawn. */
interface Measured {
  top: Slot;
  /** Each column's trunk, from the root's at 0, and its longest line. */
  colX: number[];
  colWidth: number[];
  lanes: number;
  /** How far the columns reach from the root's trunk. */
  extent: number;
}

/** Where a tree starts, when it is one of several on a chart: its top
 *  person's column and lane, the column widths the trees share, and every
 *  slot by its node's key. */
interface Shared { depth: number; lane: number; colWidth: number[]; slots: Map<string, Slot> }

const midY = (s: Slot) => s.lane * COMPACT_ROW_H + COMPACT_ROW_H / 2;

/** Each column's trunk, the first at 0, and how far the columns reach. */
function columns(colWidth: number[]): Pick<Measured, "colX" | "extent"> {
  const colX: number[] = [];
  for (let d = 0; d < colWidth.length; d++) {
    colX[d] = d === 0 ? 0 : colX[d - 1] + COMPACT_STUB + (colWidth[d - 1] ?? 0) + COL_GAP;
  }
  const last = colWidth.length - 1;
  return { colX, extent: colX[last] + COMPACT_STUB + (colWidth[last] ?? 0) };
}

/**
 * Give every person of `root` a lane and a column.
 *
 * A person takes a lane, each spouse the next one down. The children start on
 * the person's own lane in the next column and stack downwards; a branch that
 * has children of its own is followed by an empty lane, so the families of one
 * column read apart. A later union's children hang from that spouse's line.
 * A note takes the lane above its person: a lane of its own, or the empty one
 * that already parts two branches.
 */
function measure(root: TreeNode, { line: widthOf, note: noteOf }: CompactWidths, shared?: Shared): Measured {
  const colWidth = shared?.colWidth ?? [];
  const widen = (depth: number, width: number) => {
    colWidth[depth] = Math.max(colWidth[depth] ?? 0, width);
  };

  let lanes = 0;
  /** Place `node` on `lane`; returns its slot and the first lane free below it. */
  const place = (node: TreeNode, depth: number, lane: number): { slot: Slot; bottom: number } => {
    widen(depth, widthOf(node));
    const slot: Slot = { node, depth, lane, groups: [], partners: [] };
    shared?.slots.set(node.key, slot);
    let next = lane + 1;
    slot.partners = node.partners.map((p, i) => {
      widen(depth, widthOf(p));
      const noteW = noteOf?.(p);
      if (noteW !== undefined) widen(depth, noteW);
      const note = noteW !== undefined ? next++ : undefined;
      const partner: Slot = { node: p, depth, lane: next++, note, groups: [], partners: [] };
      // The first family leaves from the person, as a couple's children do on
      // paper; any further one from the spouse it belongs to.
      if (i === 0 && node.children.length === 0) partner.exit = slot;
      shared?.slots.set(p.key, partner);
      return partner;
    });
    let cursor = lane;
    let gapDue = false;
    const family = (from: Slot, kids: TreeNode[], union?: number) => {
      const owner = union === undefined ? slot : slot.partners[union];
      owner.trunk = Math.min(slot.groups.length, TRUNK_MAX) * TRUNK_STEP;
      if (kids.length === 0) return;
      const group: Group = { from, kids: [], union, owner };
      // Never above the line the family hangs from.
      cursor = Math.max(cursor, from.lane);
      for (const kid of kids) {
        const noteW = noteOf?.(kid);
        if (gapDue || noteW !== undefined) cursor++;
        const placed = place(kid, depth + 1, cursor);
        if (noteW !== undefined) {
          widen(depth + 1, noteW);
          placed.slot.note = cursor - 1;
        }
        group.kids.push(placed.slot);
        gapDue = placed.slot.groups.length > 0;
        cursor = placed.bottom;
      }
      slot.groups.push(group);
    };
    family(slot, node.children);
    node.partners.forEach((p, i) => family(slot.partners[i].exit ?? slot.partners[i], p.children, i));
    const bottom = Math.max(next, cursor);
    lanes = Math.max(lanes, bottom);
    return { slot, bottom };
  };
  const top = place(root, shared?.depth ?? 0, shared?.lane ?? 0).slot;
  return { top, colWidth, lanes, ...columns(colWidth) };
}

/**
 * Draw a measured tree with its root's trunk at `ox`. `mirror` draws it the
 * other way — columns running left, every line ending at its trunk — and
 * leaves the root out: the half of a bowtie that hangs the ancestors off a
 * root the other half has already drawn. Its keys take the ancestors' prefix.
 */
function draw(
  m: Measured,
  { line: widthOf, note: noteOf }: CompactWidths,
  ox: number,
  mirror: boolean,
  flat: Flat,
  notes: CompactNote[],
  trunks?: Trunk[],
): Placed {
  // Mirrored about the root's text start, so the first connector leaves the
  // root's line as far to its left as an ordinary one does to the right.
  const at = (x: number) => (mirror ? ox + 2 * COMPACT_STUB - x : ox + x);
  const prefix = mirror ? ANCESTOR_KEY_PREFIX : "";
  const placeNode = (s: Slot): Placed => {
    const colX = m.colX[s.depth];
    const placed: Placed = {
      ...s.node,
      key: prefix + s.node.key,
      ...(s.node.repeatOf ? { repeatOf: prefix + s.node.repeatOf } : null),
      // A node's x is where its text starts, less the stub — also mirrored,
      // where the text ends at the trunk instead.
      x: mirror ? ox - colX - widthOf(s.node) : ox + colX,
      y: s.lane * COMPACT_ROW_H,
      children: [],
      partners: [],
    };
    if (!(mirror && s === m.top)) flat.nodes.push(placed);
    if (s.note !== undefined) {
      notes.push({
        key: placed.key,
        x: mirror ? ox - colX - (noteOf?.(s.node) ?? 0) : ox + colX,
        y: s.note * COMPACT_ROW_H,
      });
    }
    return placed;
  };
  const build = (slot: Slot): Placed => {
    const placed = placeNode(slot);
    placed.partners = slot.partners.map(placeNode);
    slot.groups.forEach((group, gi) => {
      const kids = group.kids.map(build);
      // The tree keeps a union's children under its spouse, wherever the
      // connector leaves from.
      (group.union === undefined ? placed : placed.partners[group.union]).children = kids;

      const fromX = m.colX[slot.depth] + COMPACT_STUB + widthOf(group.from.node) + TEXT_GAP;
      const fromY = midY(group.from);
      const childX = m.colX[slot.depth + 1];
      const trunkX = at(childX - Math.min(gi, TRUNK_MAX) * TRUNK_STEP);
      const lastY = midY(group.kids[group.kids.length - 1]);
      trunks?.push({ x: trunkX, top: fromY, bottom: lastY, owner: group.owner });
      let d = `M${at(fromX)},${fromY} H${trunkX}`;
      if (lastY > fromY) d += ` V${lastY}`;
      for (const kid of group.kids) d += ` M${trunkX},${midY(kid)} H${at(childX + COMPACT_STUB - TEXT_GAP)}`;
      flat.edges.push({ id: `${prefix}${group.from.node.key}->${group.kids[0].node.key}`, d });
    });
    return placed;
  };
  return build(m.top);
}

/** Lay `root` out as a compact tree. `widths` are the drawn widths of a node's
 *  line of text and of the note above it. */
export function layoutCompact(root: TreeNode, widths: CompactWidths): CompactLaid {
  const m = measure(root, widths);
  const flat: Flat = { nodes: [], edges: [] };
  const notes: CompactNote[] = [];
  return {
    root: draw(m, widths, 0, false, flat, notes),
    width: m.extent + PAD * 2,
    height: m.lanes * COMPACT_ROW_H + PAD * 2,
    flat,
    notes,
  };
}

/**
 * The compact bowtie: the descendants as {@link layoutCompact} draws them, and
 * the ancestors mirrored to the root's left, both from the root's own line at
 * the top. The root is drawn once, with the descendants; the ancestors' keys
 * carry {@link ANCESTOR_KEY_PREFIX}, as in the boxed bowtie.
 */
export function layoutCompactBowtie(
  ancestors: TreeNode,
  descendants: TreeNode,
  widths: CompactWidths,
): CompactLaid {
  // The ancestors' root is not drawn: its column is the root's own line.
  const ancWidths: CompactWidths = { ...widths, line: (n) => (n === ancestors ? 0 : widths.line(n)) };
  const a = measure(ancestors, ancWidths);
  const d = measure(descendants, widths);
  // Everything left of the root's trunk: the ancestor columns past the root's.
  const ox = a.colX.length > 1 ? a.extent - 2 * COMPACT_STUB : 0;
  const flat: Flat = { nodes: [], edges: [] };
  const notes: CompactNote[] = [];
  const root = draw(d, widths, ox, false, flat, notes);
  draw(a, ancWidths, ox, true, flat, notes);
  return {
    root,
    width: ox + d.extent + PAD * 2,
    height: Math.max(a.lanes, d.lanes) * COMPACT_ROW_H + PAD * 2,
    flat,
    notes,
  };
}

interface Point { x: number; y: number }
type Segment = [Point, Point];

/** The straight pieces of a connector's path (its `M`, `H` and `V` commands). */
function pathSegments(d: string): Segment[] {
  const out: Segment[] = [];
  let at: Point = { x: 0, y: 0 };
  for (const [, cmd, a, b] of d.matchAll(/([MHV])([-\d.]+)(?:,([-\d.]+))?/g)) {
    const to = cmd === "M" ? { x: +a, y: +b } : cmd === "H" ? { x: +a, y: at.y } : { x: at.x, y: +a };
    if (cmd !== "M") out.push([at, to]);
    at = to;
  }
  return out;
}

/** The path through `points`, each leg horizontal or vertical, broken off
 *  {@link LINK_GAP} either side of every one of `others` a leg crosses. */
function brokenPath(points: Point[], others: Segment[]): string {
  let d = "";
  let pen: Point | undefined;
  const line = (from: Point, to: Point) => {
    if (from.x === to.x && from.y === to.y) return;
    if (pen?.x !== from.x || pen.y !== from.y) d += `${d ? " " : ""}M${from.x},${from.y}`;
    d += from.y === to.y ? ` H${to.x}` : ` V${to.y}`;
    pen = to;
  };
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    // Along the leg runs `u`, across it `v`.
    const flatLeg = a.y === b.y;
    const u = (p: Point) => (flatLeg ? p.x : p.y);
    const v = (p: Point) => (flatLeg ? p.y : p.x);
    const [lo, hi] = [Math.min(u(a), u(b)), Math.max(u(a), u(b))];
    const cuts = others
      .filter(([p, q]) => u(p) === u(q) && u(p) > lo && u(p) < hi && Math.min(v(p), v(q)) < v(a) && Math.max(v(p), v(q)) > v(a))
      .map(([p]) => u(p))
      .sort((m, n) => (u(a) < u(b) ? m - n : n - m));
    const dir = Math.sign(u(b) - u(a));
    const point = (w: number): Point => (flatLeg ? { x: w, y: a.y } : { x: a.x, y: w });
    let from = u(a);
    for (const cut of cuts) {
      const stop = cut - dir * LINK_GAP;
      if ((stop - from) * dir > 0) line(point(from), point(stop));
      const resume = cut + dir * LINK_GAP;
      if ((resume - from) * dir > 0) from = resume;
    }
    if ((u(b) - from) * dir > 0) line(point(from), b);
    else pen = undefined;
  }
  return d;
}

/**
 * The compact 4 Families chart (see `familiesTree.ts`): every family's tree as
 * {@link layoutCompact} draws it, one below another, the generations sharing
 * their columns — a tree starts as many columns in as its top person is
 * generations below the oldest one drawn. A link is drawn as a child's
 * connector is, from the parent's line in one tree to the line the child has
 * beside their spouse in another: along the trunk of their brothers and
 * sisters, carried on — or left of every trunk, where that would run over
 * another family's. Where it crosses a line it breaks off, so the crossing
 * does not read as a child hanging there. `trees` holds at least one.
 */
export function layoutCompactFamilies(
  trees: { tree: TreeNode; level: number }[],
  links: { from: string; to: string }[],
  rootKey: string | undefined,
  widths: CompactWidths,
): CompactLaid {
  const oldest = Math.max(...trees.map((f) => f.level));
  const shared = { colWidth: [] as number[], slots: new Map<string, Slot>() };
  let lane = 0;
  const measured = trees.map(({ tree, level }) => {
    const m = measure(tree, widths, { ...shared, depth: oldest - level, lane });
    lane = m.lanes + FAMILY_GAP;
    return m;
  });
  const cols = columns(shared.colWidth);
  const flat: Flat = { nodes: [], edges: [] };
  const notes: CompactNote[] = [];
  const trunks: Trunk[] = [];
  const tops = measured.map((m) => draw({ ...m, ...cols }, widths, 0, false, flat, notes, trunks));
  for (const { from, to } of links) {
    const parent = shared.slots.get(from);
    const child = shared.slots.get(to);
    if (!parent || !child) continue;
    const out = parent.exit ?? parent;
    const fromX = cols.colX[out.depth] + COMPACT_STUB + widths.line(out.node) + TEXT_GAP;
    const childX = cols.colX[child.depth];
    const [top, bottom] = [midY(out), midY(child)].sort((a, b) => a - b);
    const own = childX - (parent.trunk ?? 0);
    const taken = trunks.some((t) => t.owner !== parent && t.x === own && t.top <= bottom && t.bottom >= top);
    const turnX = taken ? childX - LINK_STEP : own;
    flat.edges.push({
      id: `${from}->${to}`,
      d: brokenPath(
        [
          { x: fromX, y: midY(out) },
          { x: turnX, y: midY(out) },
          { x: turnX, y: midY(child) },
          { x: childX + COMPACT_STUB - TEXT_GAP, y: midY(child) },
        ],
        flat.edges.flatMap((e) => pathSegments(e.d)),
      ),
    });
  }
  return {
    root: (rootKey ? flat.nodes.find((n) => n.key === rootKey) : undefined) ?? tops[0],
    width: cols.extent + PAD * 2,
    height: (lane - FAMILY_GAP) * COMPACT_ROW_H + PAD * 2,
    flat,
    notes,
  };
}
