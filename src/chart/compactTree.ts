// The compact tree: the layered chart without its boxes. Each person is one
// line of text, a spouse the line below, and every generation a column — the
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

export interface CompactLaid {
  root: Placed;
  width: number;
  height: number;
  /** Every line and its connectors. A node's `x` is its column's trunk — the
   *  text starts {@link COMPACT_STUB} further in — and `y` the top of its row. */
  flat: Flat;
}

interface Slot { node: TreeNode; depth: number; lane: number; groups: Group[]; partners: Slot[] }
/** One family's children and the line they hang from. */
interface Group { from: Slot; kids: Slot[]; union?: number }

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

/**
 * Give every person of `root` a lane and a column.
 *
 * A person takes a lane, each spouse the next one down. The children start on
 * the person's own lane in the next column and stack downwards; a branch that
 * has children of its own is followed by an empty lane, so the families of one
 * column read apart. A later union's children hang from that spouse's line.
 */
function measure(root: TreeNode, widthOf: (node: TreeNode) => number): Measured {
  const colWidth: number[] = [];
  const widen = (depth: number, node: TreeNode) => {
    colWidth[depth] = Math.max(colWidth[depth] ?? 0, widthOf(node));
  };

  let lanes = 0;
  /** Place `node` on `lane`; returns its slot and the first lane free below it. */
  const place = (node: TreeNode, depth: number, lane: number): { slot: Slot; bottom: number } => {
    widen(depth, node);
    const slot: Slot = { node, depth, lane, groups: [], partners: [] };
    slot.partners = node.partners.map((p, i) => {
      widen(depth, p);
      return { node: p, depth, lane: lane + 1 + i, groups: [], partners: [] };
    });
    let cursor = lane;
    let gapDue = false;
    const family = (from: Slot, kids: TreeNode[], union?: number) => {
      if (kids.length === 0) return;
      const group: Group = { from, kids: [], union };
      // Never above the line the family hangs from.
      cursor = Math.max(cursor, from.lane);
      for (const kid of kids) {
        if (gapDue) cursor++;
        const placed = place(kid, depth + 1, cursor);
        group.kids.push(placed.slot);
        gapDue = placed.slot.groups.length > 0;
        cursor = placed.bottom;
      }
      slot.groups.push(group);
    };
    family(slot, node.children);
    node.partners.forEach((p, i) => {
      // The first family leaves from the person, as a couple's children do on
      // paper; any further one from the spouse it belongs to.
      family(slot.groups.length === 0 && i === 0 ? slot : slot.partners[i], p.children, i);
    });
    const bottom = Math.max(lane + 1 + node.partners.length, cursor);
    lanes = Math.max(lanes, bottom);
    return { slot, bottom };
  };
  const top = place(root, 0, 0).slot;

  const colX: number[] = [];
  for (let d = 0; d < colWidth.length; d++) {
    colX[d] = d === 0 ? 0 : colX[d - 1] + COMPACT_STUB + colWidth[d - 1] + COL_GAP;
  }
  const last = colWidth.length - 1;
  return { top, colX, colWidth, lanes, extent: colX[last] + COMPACT_STUB + colWidth[last] };
}

/**
 * Draw a measured tree with its root's trunk at `ox`. `mirror` draws it the
 * other way — columns running left, every line ending at its trunk — and
 * leaves the root out: the half of a bowtie that hangs the ancestors off a
 * root the other half has already drawn. Its keys take the ancestors' prefix.
 */
function draw(m: Measured, widthOf: (node: TreeNode) => number, ox: number, mirror: boolean, flat: Flat): Placed {
  // Mirrored about the root's text start, so the first connector leaves the
  // root's line as far to its left as an ordinary one does to the right.
  const at = (x: number) => (mirror ? ox + 2 * COMPACT_STUB - x : ox + x);
  const prefix = mirror ? ANCESTOR_KEY_PREFIX : "";
  const midY = (s: Slot) => s.lane * COMPACT_ROW_H + COMPACT_ROW_H / 2;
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
      let d = `M${at(fromX)},${fromY} H${trunkX}`;
      if (lastY > fromY) d += ` V${lastY}`;
      for (const kid of group.kids) d += ` M${trunkX},${midY(kid)} H${at(childX + COMPACT_STUB - TEXT_GAP)}`;
      flat.edges.push({ id: `${prefix}${group.from.node.key}->${group.kids[0].node.key}`, d });
    });
    return placed;
  };
  return build(m.top);
}

/** Lay `root` out as a compact tree. `widthOf` is the drawn width of a node's
 *  line of text. */
export function layoutCompact(root: TreeNode, widthOf: (node: TreeNode) => number): CompactLaid {
  const m = measure(root, widthOf);
  const flat: Flat = { nodes: [], edges: [] };
  return {
    root: draw(m, widthOf, 0, false, flat),
    width: m.extent + PAD * 2,
    height: m.lanes * COMPACT_ROW_H + PAD * 2,
    flat,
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
  widthOf: (node: TreeNode) => number,
): CompactLaid {
  // The ancestors' root is not drawn: its column is the root's own line.
  const ancWidth = (n: TreeNode) => (n === ancestors ? 0 : widthOf(n));
  const a = measure(ancestors, ancWidth);
  const d = measure(descendants, widthOf);
  // Everything left of the root's trunk: the ancestor columns past the root's.
  const ox = a.colX.length > 1 ? a.extent - 2 * COMPACT_STUB : 0;
  const flat: Flat = { nodes: [], edges: [] };
  const root = draw(d, widthOf, ox, false, flat);
  draw(a, ancWidth, ox, true, flat);
  return {
    root,
    width: ox + d.extent + PAD * 2,
    height: Math.max(a.lanes, d.lanes) * COMPACT_ROW_H + PAD * 2,
    flat,
  };
}
