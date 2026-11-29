// The compact tree: the layered chart without its boxes. Each person is one
// line of text, a spouse the line below, and every generation a column — the
// outline a wall print of several hundred descendants needs, where a box per
// person runs out of paper long before the family does.
//
// Lanes follow the grid (`layoutGrid`): a person's first child shares their
// lane, the later ones stack below. Columns are as wide as their longest line,
// so the text has to be measured — the caller hands in the widths, which keeps
// this module free of the DOM.

import type { TreeNode } from "./personTree";
import { PAD, type Flat, type Placed } from "./treeLayout";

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
 *  name, the name, what follows it (lifespan, place), and a closing marker
 *  ("+12" not shown, "→" drawn elsewhere). */
export interface CompactLine {
  lead?: string;
  name: string;
  rest?: string;
  mark?: string;
}

/** The parts of a line with the spaces between them, in drawing order — one
 *  rule for what is measured and what is drawn. */
export function compactSegments(line: CompactLine): { text: string; part: keyof CompactLine }[] {
  const out: { text: string; part: keyof CompactLine }[] = [];
  if (line.lead) out.push({ text: `${line.lead} `, part: "lead" });
  out.push({ text: line.name, part: "name" });
  if (line.rest) out.push({ text: ` ${line.rest}`, part: "rest" });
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

/**
 * Lay `root` out as a compact tree. `widthOf` is the drawn width of a node's
 * line of text.
 *
 * A person takes a lane, each spouse the next one down. The children start on
 * the person's own lane in the next column and stack downwards; a branch that
 * has children of its own is followed by an empty lane, so the families of one
 * column read apart. A later union's children hang from that spouse's line.
 */
export function layoutCompact(root: TreeNode, widthOf: (node: TreeNode) => number): CompactLaid {
  interface Slot { node: TreeNode; depth: number; lane: number; groups: Group[]; partners: Slot[] }
  /** One family's children and the line they hang from. */
  interface Group { from: Slot; kids: Slot[]; union?: number }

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

  const nodes: Placed[] = [];
  const edges: Flat["edges"] = [];
  const midY = (s: Slot) => s.lane * COMPACT_ROW_H + COMPACT_ROW_H / 2;
  const build = (slot: Slot): Placed => {
    const x = colX[slot.depth];
    const placed: Placed = { ...slot.node, x, y: slot.lane * COMPACT_ROW_H, children: [], partners: [] };
    nodes.push(placed);
    const partners: Placed[] = slot.partners.map((p) => {
      const pp: Placed = { ...p.node, x, y: p.lane * COMPACT_ROW_H, children: [], partners: [] };
      nodes.push(pp);
      return pp;
    });
    placed.partners = partners;
    slot.groups.forEach((group, gi) => {
      const kids = group.kids.map(build);
      // The tree keeps a union's children under its spouse, wherever the
      // connector leaves from.
      (group.union === undefined ? placed : partners[group.union]).children = kids;

      const fromX = x + COMPACT_STUB + widthOf(group.from.node) + TEXT_GAP;
      const fromY = midY(group.from);
      const childX = colX[slot.depth + 1];
      const trunkX = childX - Math.min(gi, TRUNK_MAX) * TRUNK_STEP;
      const lastY = midY(group.kids[group.kids.length - 1]);
      let d = `M${fromX},${fromY} H${trunkX}`;
      if (lastY > fromY) d += ` V${lastY}`;
      for (const kid of group.kids) d += ` M${trunkX},${midY(kid)} H${childX + COMPACT_STUB - TEXT_GAP}`;
      edges.push({ id: `${group.from.node.key}->${group.kids[0].node.key}`, d });
    });
    return placed;
  };
  const placedRoot = build(top);

  const last = colWidth.length - 1;
  return {
    root: placedRoot,
    width: colX[last] + COMPACT_STUB + colWidth[last] + PAD * 2,
    height: lanes * COMPACT_ROW_H + PAD * 2,
    flat: { nodes, edges },
  };
}
