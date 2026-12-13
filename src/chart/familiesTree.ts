// The 4 Families chart: the descendants of every ancestor couple
// FAMILY_GENERATIONS up from a person (their four pairs of great-grandparents,
// when every line is known that far), drawn as one connected chart with each
// person in it once.
//
// It is the families scope of the Complete Tree (`completeTree.ts`) with its
// trees joined. Each family is still a descendant tree, laid out as any other,
// and the trees stand side by side in pedigree order, the generations in line.
// Where two of them meet in a marriage of the root's ancestors, the couple is
// drawn in one tree only; the other tree gives up its copy of the spouse and
// sends a connector across to the spouse's box instead (a "link").
//
// For the links to stay short the root's line hugs the middle of the chart,
// in every layout alike: on the father's half every ancestor is the last of
// their brothers and sisters and a couple hangs in the mother's tree, on the
// mother's half the first and in the father's. Where an ancestor's parent
// married more than once, the union the ancestor was born to takes the same
// edge — the last of them on the father's half, the first on the mother's. The
// root's parents then stand next to each other between the two halves, and
// the root's own family lies between its father's side and its mother's.
//
// A spouse with another family keeps their place, since only their own tree
// can draw it: the couple is then drawn there, and the other one gives up
// their copy. The two trees change places, so the couple's is still the one
// next to the middle.
//
// A link breaks off where it crosses another line (`pathBreaks.ts`).
//
// Pure: no React, no DOM.

import type { Dataset, Individual } from "../gedcom/types";
import type { Translate } from "../locales/i18n";
import { COMPLETE_MAX_PEOPLE, FAMILY_GENERATIONS, buildPanels } from "./completeTree";
import { breakAtCrossings } from "./pathBreaks";
import { firstParent, type NameFormatter, type TreeNode } from "./personTree";
import {
  COL_GAP,
  COL_STEP,
  NODE_H,
  NODE_W,
  PAD,
  ROW_GAP,
  ROW_GAP_TB,
  flatten,
  layout,
  layoutGrid,
  type ChartAlignment,
  type Flat,
  type Placed,
} from "./treeLayout";

/** Which half of the chart an ancestor's family stands in. */
type Side = "root" | "left" | "right";

/** A person of the root's direct line, with the lines of their parents. A top
 *  couple is one line: the tree hangs from the first of the two. */
interface Line {
  person: Individual;
  /** Generations above the root. */
  level: number;
  side: Side;
  father?: Line;
  mother?: Line;
  /** The parents are drawn in the tree of the one a couple does not usually
   *  hang under (see `buildOrder`). */
  swapped?: boolean;
}

function pedigree(root: Individual, ds: Dataset, generations: number): Line {
  const seen = new Set<string>();
  const walk = (person: Individual, level: number, side: Side): Line | undefined => {
    // An ancestor reached down two lines carries one of them.
    if (seen.has(person.id)) return undefined;
    seen.add(person.id);
    const line: Line = { person, level, side };
    if (level >= generations) return line;
    const father = firstParent(person, ds, "husband");
    const mother = firstParent(person, ds, "wife");
    const top = level + 1 === generations;
    if (father) line.father = walk(father, level + 1, side === "root" ? "left" : side);
    if (mother && !(top && father)) line.mother = walk(mother, level + 1, side === "root" ? "right" : side);
    return line;
  };
  return walk(root, 0, "root")!;
}

const parentLines = (line: Line): Line[] => [line.father, line.mother].filter((l): l is Line => !!l);

/** The lines no parent is known (or drawn) above, the father's side first. */
function topLines(line: Line): Line[] {
  const parents = parentLines(line);
  // The tree a couple is drawn in stands on the inner side of its half.
  if (line.swapped && line.side !== "root") parents.reverse();
  return parents.length ? parents.flatMap(topLines) : [line];
}

/** The tops in the order their trees are built: the parent a couple hangs
 *  under first, so that tree claims the union. */
function buildOrder(line: Line): Line[] {
  const parents = parentLines(line);
  if (!parents.length) return [line];
  if (line.side === "left") parents.reverse();
  return parents.flatMap(buildOrder);
}

function allLines(line: Line): Line[] {
  return [line, ...parentLines(line).flatMap(allLines)];
}

/** One family's descendant tree. */
export interface FamilyTree {
  tree: TreeNode;
  /** Generations its top person stands above the root. */
  level: number;
}

export interface FamiliesTree {
  /** The families' trees, in the order they stand on the chart. */
  trees: FamilyTree[];
  /** Connectors between two trees: from the box a child would hang from, in
   *  their parents' tree, to the box they are drawn in, beside their spouse. */
  links: { from: string; to: string }[];
  /** Keys of the people whose (one) spouse is drawn before them rather than
   *  after: the spouse's own family is the tree before. */
  partnerFirst: ReadonlySet<string>;
  rootKey?: string;
  people: number;
  /** The people cap stopped the walk before every family had its tree. */
  truncated: boolean;
}

interface Spot {
  node: TreeNode;
  parent?: TreeNode;
  /** A spouse box rather than a blood member of its tree. */
  partner: boolean;
}

export function buildFamiliesTree(
  t: Translate,
  root: Individual,
  ds: Dataset,
  nameOf?: NameFormatter,
  maxPeople = COMPLETE_MAX_PEOPLE,
): FamiliesTree {
  const ped = pedigree(root, ds, FAMILY_GENERATIONS);
  const built = buildPanels(t, root, ds, nameOf, maxPeople, buildOrder(ped).map((l) => l.person));

  const spots = new Map<string, Spot>();
  const index = (node: TreeNode, parent: TreeNode | undefined, partner: boolean): void => {
    spots.set(node.key, { node, parent, partner });
    for (const p of node.partners) {
      spots.set(p.key, { node: p, parent: node, partner: true });
      p.children.forEach((c) => index(c, p, false));
    }
    node.children.forEach((c) => index(c, node, false));
  };
  for (const { tree } of built.panels) index(tree, undefined, false);
  // The numbers are the panels', and there are none here.
  spots.forEach((s) => delete s.node.continuesOn);

  const links: FamiliesTree["links"] = [];
  const partnerFirst = new Set<string>();
  /** Key of a copy given up → key of the box the person is drawn in. */
  const moved = new Map<string, string>();
  const pull = (list: TreeNode[], node: TreeNode): boolean => {
    const i = list.indexOf(node);
    if (i >= 0) list.splice(i, 1);
    return i >= 0;
  };

  /** Stand `node` last (or first) of `list`. */
  const settle = (list: TreeNode[], node: TreeNode, last: boolean): void => {
    if (!pull(list, node)) return;
    if (last) list.push(node);
    else list.unshift(node);
  };

  for (const line of allLines(ped)) {
    const key = built.lineKey.get(line.person.id);
    const own = key ? spots.get(key) : undefined;
    if (!own?.parent) continue;
    // The root's line keeps to the inner edge of its half.
    if (line.side !== "root" && pull(own.parent.children, own.node)) {
      if (line.side === "left") own.parent.children.push(own.node);
      else own.parent.children.unshift(own.node);
    }
    // The couple this person hangs under: `spouse` is the parent drawn as a
    // spouse box, beside the parent whose tree this is.
    const spouse = own.parent;
    const holder = spots.get(spouse.key);
    if (!holder?.partner || !holder.parent || !spouse.main) continue;
    const person = holder.parent;
    // The spouse's own family stands before this tree on the father's half,
    // after it otherwise; the spouse box faces it.
    const before = line.side === "left";
    // The union keeps to the inner edge as its children do: the last of the
    // person's unions, or the first on the mother's half.
    const last = line.side !== "right";
    settle(person.partners, spouse, last);

    // The spouse's copy in their own family's tree: given up when it holds
    // nothing but this same union.
    const copyKey = built.lineKey.get(spouse.main.id);
    const copy = copyKey ? spots.get(copyKey) : undefined;
    if (!copy?.parent || copy.partner) continue;
    const { node } = copy;
    // The copy's box for this same union: the person again, as a repeat.
    const twin = node.partners.find((p) => p.repeat && p.repeatOf === spouse.key);
    if (!twin) continue;
    if (node.children.length === 0 && node.partners.length === 1) {
      if (!pull(copy.parent.children, node)) continue;
      links.push({ from: copy.parent.key, to: spouse.key });
      moved.set(node.key, spouse.key);
      delete spouse.repeat;
      delete spouse.repeatOf;
      if (before && person.partners.length === 1) partnerFirst.add(person.key);
      continue;
    }
    // The spouse has another family, which only their own tree can draw. The
    // couple then moves there, beside it, and it is the person who gives up
    // their place among their brothers and sisters — when they have no other
    // family themselves.
    const from = spots.get(person.key);
    if (!from?.parent || from.partner || person.children.length || person.partners.length !== 1) continue;
    if (!pull(from.parent.children, person)) continue;
    twin.children = spouse.children;
    for (const child of twin.children) spots.get(child.key)!.parent = twin;
    delete twin.repeat;
    delete twin.repeatOf;
    links.push({ from: from.parent.key, to: twin.key });
    moved.set(person.key, twin.key);
    moved.set(spouse.key, node.key);
    line.swapped = true;
    settle(node.partners, twin, last);
  }
  // A repeat that pointed at a copy given up points at the box that replaced it.
  spots.forEach(({ node }) => {
    const to = node.repeatOf ? moved.get(node.repeatOf) : undefined;
    if (to) node.repeatOf = to;
  });

  const byTop = new Map(built.panels.map((p) => [p.tree.main?.id, p.tree]));
  const trees = topLines(ped).flatMap((l) => {
    const tree = byTop.get(l.person.id);
    return tree ? [{ tree, level: l.level }] : [];
  });
  const rootKey = built.rootKey ? moved.get(built.rootKey) ?? built.rootKey : undefined;
  return { trees, links, partnerFirst, rootKey, people: built.people, truncated: built.truncated };
}

// ─── Layout ───────────────────────────────────────────────────────────────────

export interface FamiliesLaid {
  /** The root person's position — where the canvas opens. */
  root: Placed;
  /** Each family's laid tree, in chart order. */
  trees: Placed[];
  links: { from: Placed; to: Placed }[];
  width: number;
  height: number;
}

/** Whether a laid chart is the 4 Families one. */
export function isFamilies(laid: object): laid is FamiliesLaid {
  return "links" in laid;
}

const eachPlaced = (n: Placed, fn: (n: Placed) => void): void => {
  fn(n);
  n.partners.forEach((p) => eachPlaced(p, fn));
  n.children.forEach((c) => eachPlaced(c, fn));
};

/** Lay every family out as the direction charts do (tidy or grid) and stand
 *  them side by side, each as far down the generations as its top person is
 *  from the oldest one drawn. */
export function layoutFamilies(
  families: FamiliesTree,
  alignment: ChartAlignment = "lr",
  nodeH: number = NODE_H,
  grid = false,
): FamiliesLaid | undefined {
  if (families.trees.length === 0) return undefined;
  const lr = alignment === "lr";
  const lay = grid ? layoutGrid : layout;
  const depthStep = lr ? COL_STEP : nodeH + ROW_GAP_TB;
  const breadthGap = lr ? ROW_GAP : COL_GAP;
  const oldest = Math.max(...families.trees.map((f) => f.level));

  const byKey = new Map<string, Placed>();
  let breadth = 0;
  let depthExtent = 0;
  const trees = families.trees.map(({ tree, level }) => {
    const l = lay(tree, alignment, nodeH);
    const down = (oldest - level) * depthStep;
    const across = breadth;
    eachPlaced(l.root, (n) => {
      if (lr) { n.x += down; n.y += across; } else { n.y += down; n.x += across; }
      byKey.set(n.key, n);
    });
    // The layout's extents come back padded.
    breadth += (lr ? l.height : l.width) - PAD * 2 + breadthGap;
    depthExtent = Math.max(depthExtent, down + (lr ? l.width : l.height) - PAD * 2);
    return l.root;
  });
  for (const key of families.partnerFirst) {
    const person = byKey.get(key);
    const spouse = person?.partners[0];
    if (!person || !spouse) continue;
    [person.x, spouse.x] = [spouse.x, person.x];
    [person.y, spouse.y] = [spouse.y, person.y];
  }
  const links = families.links.flatMap(({ from, to }) => {
    const a = byKey.get(from);
    const b = byKey.get(to);
    return a && b ? [{ from: a, to: b }] : [];
  });
  const breadthExtent = breadth - breadthGap;
  return {
    root: (families.rootKey ? byKey.get(families.rootKey) : undefined) ?? trees[0],
    trees,
    links,
    width: (lr ? depthExtent : breadthExtent) + PAD * 2,
    height: (lr ? breadthExtent : depthExtent) + PAD * 2,
  };
}

/** How far a link stops clear of a line it crosses: the boxed charts' lines
 *  are heavier than the compact chart's hairlines. */
const LINK_GAP = 5;

/** A link's connector: an elbow, as every connector of this chart is (see
 *  `flattenFamilies`). It turns a quarter of
 *  the way into the gap between the generations rather than halfway, where it
 *  would run along the bus of the family it passes and read as part of it. It
 *  also reaches its box off the middle of the edge, on the side it comes from:
 *  the middle is where the box beside it — on the same lane, a generation
 *  older — sends the stem to its own children, and a link arriving along that
 *  stem would read as theirs. */
function linkPath(from: Placed, to: Placed, alignment: ChartAlignment, nodeH: number): string {
  if (alignment === "tb") {
    const y1 = from.y + nodeH;
    const x2 = to.x + NODE_W * (from.x > to.x ? 0.75 : 0.25);
    return `M${from.x + NODE_W / 2},${y1} V${y1 + (to.y - y1) / 4} H${x2} V${to.y}`;
  }
  const x1 = from.x + NODE_W;
  const y2 = to.y + nodeH * (from.y > to.y ? 0.75 : 0.25);
  return `M${x1},${from.y + nodeH / 2} H${x1 + (to.x - x1) / 4} V${y2} H${to.x}`;
}

/** How far from a corner an elbow of the Tree layout starts to turn. */
const CORNER = 10;

const num = (v: number) => Math.round(v * 100) / 100;

/** An elbow connector (`M`, `H`, `V`) with its corners rounded. */
function rounded(d: string): string {
  if (/[LC]/.test(d)) return d;
  const pts: [number, number][] = [];
  for (const [, cmd, a, b] of d.matchAll(/([MHV])(-?[\d.]+)(?:,(-?[\d.]+))?/g)) {
    const [px, py] = pts[pts.length - 1] ?? [0, 0];
    const p: [number, number] = cmd === "M" ? [+a, +b] : cmd === "H" ? [+a, py] : [px, +a];
    if (!pts.length || p[0] !== px || p[1] !== py) pts.push(p);
  }
  if (pts.length < 3) return d;
  let out = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, p, b] = [pts[i - 1], pts[i], pts[i + 1]];
    const [lenIn, lenOut] = [Math.hypot(p[0] - a[0], p[1] - a[1]), Math.hypot(b[0] - p[0], b[1] - p[1])];
    // Two legs that run on in one line have no corner between them.
    if ((p[0] - a[0]) * (b[1] - p[1]) === (p[1] - a[1]) * (b[0] - p[0])) continue;
    // A corner takes half a leg at most: the next one may need the other half.
    const r = Math.min(CORNER, lenIn / 2, lenOut / 2);
    const from = [p[0] - ((p[0] - a[0]) / lenIn) * r, p[1] - ((p[1] - a[1]) / lenIn) * r];
    const to = [p[0] + ((b[0] - p[0]) / lenOut) * r, p[1] + ((b[1] - p[1]) / lenOut) * r];
    // The quadratic curve through the corner, written as a cubic.
    const c1 = [from[0] + ((p[0] - from[0]) * 2) / 3, from[1] + ((p[1] - from[1]) * 2) / 3];
    const c2 = [to[0] + ((p[0] - to[0]) * 2) / 3, to[1] + ((p[1] - to[1]) * 2) / 3];
    out += ` L${num(from[0])},${num(from[1])} C${num(c1[0])},${num(c1[1])} ${num(c2[0])},${num(c2[1])} ${num(to[0])},${num(to[1])}`;
  }
  const last = pts[pts.length - 1];
  return `${out} L${last[0]},${last[1]}`;
}

/** Flatten every family's tree into one draw list, as `flatten` does one tree,
 *  with the connectors that join them.
 *
 *  The connectors are elbows in the Tree layout too, where the other charts
 *  curve them: a family's children then share one trunk, which a link crosses
 *  once — it would cross the curve to every child, each at a slant. There the
 *  corners are rounded; `grid` keeps them square. */
export function flattenFamilies(
  laid: FamiliesLaid,
  alignment: ChartAlignment = "lr",
  nodeH: number = NODE_H,
  marriageLabel?: (node: TreeNode) => string | undefined,
  grid = false,
): Flat {
  const corner = grid ? (d: string) => d : rounded;
  const parts = laid.trees.map((t) => flatten(t, alignment, "elbow", nodeH, marriageLabel));
  const edges = parts.flatMap((p) => p.edges).map((e) => (e.partner ? e : { ...e, d: corner(e.d) }));
  // A link breaks off where it crosses a family's line, or a link before it.
  const lines = edges.map((e) => e.d);
  for (const { from, to } of laid.links) {
    const d = breakAtCrossings(corner(linkPath(from, to, alignment, nodeH)), lines, LINK_GAP);
    edges.push({ id: `${from.key}->${to.key}`, d });
    lines.push(d);
  }
  return { nodes: parts.flatMap((p) => p.nodes), edges };
}
