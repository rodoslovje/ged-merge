import { describe, expect, it } from "vitest";
import type { TreeNode } from "./personTree";
import {
  ANCESTOR_KEY_PREFIX,
  COL_STEP,
  NODE_H,
  NODE_W,
  TEXT_X_PLAIN,
  nameFit,
  PAD,
  ROW_STEP,
  bowtieHalf,
  flatten,
  flattenBowtie,
  layout,
  layoutBowtie,
  layoutGrid,
  minimapFit,
  mirrorDepth,
  wrapLabel,
} from "./treeLayout";

/** Minimal TreeNode for geometry tests — only the layout-relevant fields matter. */
function node(key: string, children: TreeNode[] = [], partners: TreeNode[] = []): TreeNode {
  return { key, status: "main-only", name: key, years: "", living: false, sex: "U", detail: "", children, partners };
}

describe("layout alignment", () => {
  // A root with two children: one generation deep, two breadth rows.
  const root = () => node("root", [node("a"), node("b")]);

  it("grows along x for left→right and along y for top→bottom", () => {
    const lr = layout(root(), "lr");
    const tb = layout(root(), "tb");

    // Root is pinned to the leading edge of the depth axis (x in LR, y in TB).
    expect(lr.root.x).toBe(0);
    expect(tb.root.y).toBe(0);

    // The next generation advances along the depth axis only.
    const [lrA] = lr.root.children;
    const [tbA] = tb.root.children;
    expect(lrA.x).toBeGreaterThan(lr.root.x); // LR: children to the right
    expect(tbA.y).toBeGreaterThan(tb.root.y); // TB: children below
  });

  it("centres the parent on its children across the breadth axis", () => {
    const lr = layout(root(), "lr");
    const tb = layout(root(), "tb");

    const [lrA, lrB] = lr.root.children;
    expect(lr.root.y).toBeCloseTo((lrA.y + lrB.y) / 2); // breadth = y in LR

    const [tbA, tbB] = tb.root.children;
    expect(tb.root.x).toBeCloseTo((tbA.x + tbB.x) / 2); // breadth = x in TB
  });

  it("keeps siblings in the same generation: aligned on the depth axis", () => {
    const lr = layout(root(), "lr");
    const tb = layout(root(), "tb");

    const [lrA, lrB] = lr.root.children;
    // LR: same depth column (x), different breadth rows (y).
    expect(lrA.x).toBe(lrB.x);
    expect(lrA.y).not.toBe(lrB.y);

    const [tbA, tbB] = tb.root.children;
    // TB: same depth row (y), different breadth columns (x).
    expect(tbA.y).toBe(tbB.y);
    expect(tbA.x).not.toBe(tbB.x);
  });

  it("keeps a spouse adjacent to the person, centred over their shared children", () => {
    // Descendants couple: person A married to B with three children.
    const kids = [node("c"), node("d"), node("e")];
    const couple = () => node("A", [], [node("B", kids)]);

    const lr = layout(couple(), "lr");
    const [lrB] = lr.root.partners;
    // LR breadth is vertical: spouse one row below the person (not pushed away).
    expect(Math.abs(lrB.y - lr.root.y)).toBeCloseTo(ROW_STEP);

    const tb = layout(couple(), "tb");
    const [tbB] = tb.root.partners;
    // TB breadth is horizontal: spouse in the adjacent column.
    expect(Math.abs(tbB.x - tb.root.x)).toBeCloseTo(COL_STEP);
    // The couple straddles the centre of the children.
    const kidXs = tbB.children.map((k) => k.x);
    const kidsCentre = (Math.min(...kidXs) + Math.max(...kidXs)) / 2;
    expect((tb.root.x + tbB.x) / 2).toBeCloseTo(kidsCentre);
  });

  it("spreads later spouses over their own children when there are several unions", () => {
    // Person A with two marriages: P1 (kids a, b) and P2 (kids e, f).
    const a = () =>
      node("A", [], [
        node("P1", [node("a"), node("b")]),
        node("P2", [node("e"), node("f")]),
      ]);

    const tb = layout(a(), "tb");
    const [P1, P2] = tb.root.partners;
    const centre = (ps: typeof P1[]) => {
      const xs = ps.map((p) => p.x);
      return (Math.min(...xs) + Math.max(...xs)) / 2;
    };

    // The person sits beside the first spouse; the couple straddles its children.
    const firstGap = Math.abs(P1.x - tb.root.x);
    expect(firstGap).toBeCloseTo(COL_STEP);
    expect((tb.root.x + P1.x) / 2).toBeCloseTo(centre(P1.children));

    // The second spouse is pushed out over its own children — clearly separated.
    expect(P2.x).toBeCloseTo(centre(P2.children));
    expect(Math.abs(P2.x - P1.x)).toBeGreaterThan(firstGap + 1);
  });

  it("emits one connector per parent→child edge in both orientations", () => {
    expect(flatten(layout(root(), "lr").root, "lr").edges).toHaveLength(2);
    expect(flatten(layout(root(), "tb").root, "tb").edges).toHaveLength(2);
  });

  it("labels the partner connector with the marriage when requested", () => {
    const spouse = node("spouse");
    spouse.marriage = { year: "1900", place: "Ljubljana" };
    const couple = () => node("person", [], [spouse]);
    const label = (n: TreeNode) => (n.marriage ? `⚭ ${n.marriage.year}` : undefined);

    const partnerEdge = flatten(layout(couple(), "lr").root, "lr", "curve", NODE_H, label).edges.find(
      (e) => e.partner,
    )!;
    expect(partnerEdge.label?.text).toBe("⚭ 1900");
    // The label rides the connector at the boxes' horizontal centre in LR.
    expect(partnerEdge.label?.x).toBe(NODE_W / 2);

    // No callback → no label.
    const plain = flatten(layout(couple(), "lr").root, "lr").edges.find((e) => e.partner)!;
    expect(plain.label).toBeUndefined();
  });

  it("wraps a marriage label to the gap between side-by-side spouses", () => {
    // 80px between the boxes fits ~10 characters a line, 56px four lines.
    expect(wrapLabel("⚭ 1850 Lozice pri Podnanosu (Dolenje)", 72, 56)).toEqual(["⚭ 1850", "Lozice pri", "Podnanosu", "(Dolenje)"]);
    // A word too long for the line is cut; text past the last line ends in "…".
    expect(wrapLabel("Podnanosu", 40, NODE_H)).toEqual(["Podn…"]);
    expect(wrapLabel("⚭ 1850 Lozice pri Podnanosu (Dolenje)", 72, 26)).toEqual(["⚭ 1850", "Lozice pr…"]);
    // Top-to-bottom spouses get the gap's room; stacked ones a box-wide line.
    const couple = () => node("person", [], [node("spouse")]);
    const tb = flatten(layout(couple(), "tb").root, "tb", "curve", NODE_H, () => "⚭ 1850 Lozice pri Podnanosu").edges.find((e) => e.partner)!;
    expect(tb.label!.lines.length).toBeGreaterThan(1);
    const lr = flatten(layout(couple(), "lr").root, "lr", "curve", NODE_H, () => "⚭ 1850 Lozice pri Podnanosu").edges.find((e) => e.partner)!;
    expect(lr.label!.lines).toEqual(["⚭ 1850 Lozice pri Podnanosu"]);
  });

  it("brackets the two parents with the marriage label in ancestor mode", () => {
    // Ancestor: child whose marriage = its parents' union.
    const child = node("child", [node("father"), node("mother")]);
    child.marriage = { year: "1900", place: "Ljubljana" };
    const label = (n: TreeNode) => (n.marriage ? `⚭ ${n.marriage.year}` : undefined);

    const { edges } = flatten(layout(child, "lr").root, "lr", "curve", NODE_H, label, true);
    const bracket = edges.find((e) => e.id.endsWith("=m"))!;
    expect(bracket.partner).toBe(true);
    expect(bracket.label?.text).toBe("⚭ 1900");
    expect(bracket.d).toMatch(/^M/); // a real line between the two parents

    // Without the ancestor flag there's no bracket (descendant treatment only).
    const desc = flatten(layout(child, "lr").root, "lr", "curve", NODE_H, label, false);
    expect(desc.edges.some((e) => e.id.endsWith("=m"))).toBe(false);
  });
});

describe("grid layout", () => {
  it("starts the root top-left and steps one column per generation", () => {
    // Ancestors: child → father (FF, FM), mother.
    const root = node("child", [node("father", [node("FF"), node("FM")]), node("mother")]);
    const { root: placed } = layoutGrid(root, "lr");
    // Root pinned to the top-left corner.
    expect(placed.x).toBe(0);
    expect(placed.y).toBe(0);
    const [father, mother] = placed.children;
    const [FF, FM] = father.children;
    // Each generation is a fixed column one COL_STEP further right.
    expect(father.x).toBe(COL_STEP);
    expect(mother.x).toBe(COL_STEP);
    expect(FF.x).toBe(2 * COL_STEP);
    expect(FM.x).toBe(2 * COL_STEP);
  });

  it("keeps an only-child lineage on one lane, spending a lane only on extra siblings", () => {
    // child → father (FF, FM), mother. The father line stays inline with the
    // child; FM is the first extra sibling, then the mother.
    const root = node("child", [node("father", [node("FF"), node("FM")]), node("mother")]);
    const { root: placed } = layoutGrid(root, "lr");
    const [father, mother] = placed.children;
    const [FF, FM] = father.children;
    // The direct father line shares the top lane; siblings step down one each.
    expect([placed, father, FF].map((n) => n.y)).toEqual([0, 0, 0]);
    expect(FM.y).toBe(ROW_STEP);
    expect(mother.y).toBe(2 * ROW_STEP);
  });

  it("hoists the union's first child onto the person's lane; the second shares the spouse's", () => {
    // Descendants: A, spouse B, children c and d.
    const root = node("A", [], [node("B", [node("c"), node("d")])]);
    const { root: placed } = layoutGrid(root, "lr");
    const [B] = placed.partners;
    const [c, d] = B.children;
    // c rises to A's own lane; spouse B sits pinned below A; d shares B's lane.
    expect([placed.y, B.y, c.y, d.y]).toEqual([0, ROW_STEP, 0, ROW_STEP]);
    expect(B.x).toBe(placed.x);
    expect(c.x).toBe(placed.x + COL_STEP);
    expect(d.x).toBe(c.x);
  });

  it("forks every child of a union off one shared trunk on the spouse", () => {
    const root = node("A", [], [node("B", [node("c"), node("d")])]);
    const { edges } = flatten(layoutGrid(root, "lr").root, "lr", "elbow");
    const toC = edges.find((e) => e.id === "B->c")!;
    const toD = edges.find((e) => e.id === "B->d")!;
    // d runs straight on from B's right edge; c branches up to the hoisted
    // lane from the junction in the column gap. The stem they share is drawn
    // once, by d: drawn by both, it would show heavier than c's branch.
    const [junction, lane] = [NODE_W + 40, ROW_STEP + NODE_H / 2];
    expect(toD.d).toBe(`M${NODE_W},${lane} H${junction} V${lane} H${COL_STEP}`);
    expect(toC.d).toBe(`M${junction},${lane} L${junction},${NODE_H / 2} L${COL_STEP},${NODE_H / 2}`);
    // No child of the union hangs off the person directly any more.
    expect(edges.some((e) => e.id === "A->c")).toBe(false);
  });

  it("drops the second child below the first child's whole subtree", () => {
    // c's own union (spouse S, kids g and h) occupies lanes 0–1, so d lands on lane 2.
    const c = node("c", [], [node("S", [node("g"), node("h")])]);
    const root = node("A", [], [node("B", [c, node("d")])]);
    const { root: placed } = layoutGrid(root, "lr");
    const [B] = placed.partners;
    const [placedC, d] = B.children;
    const [S] = placedC.partners;
    const [g, h] = S.children;
    expect([placedC.y, S.y, g.y, h.y]).toEqual([0, ROW_STEP, 0, ROW_STEP]);
    expect(d.y).toBe(2 * ROW_STEP);
  });

  it("leaves later unions on their own lanes, first child sharing the spouse's", () => {
    const root = node("A", [], [
      node("P1", [node("a"), node("b")]),
      node("P2", [node("e"), node("f")]),
    ]);
    const { root: placed } = layoutGrid(root, "lr");
    const [P1, P2] = placed.partners;
    const [a, b] = P1.children;
    const [e, f] = P2.children;
    // First union compacted; the second keeps the classic spouse-lane sharing.
    expect([a.y, P1.y, b.y]).toEqual([0, ROW_STEP, ROW_STEP]);
    expect([P2.y, e.y, f.y]).toEqual([2 * ROW_STEP, 2 * ROW_STEP, 3 * ROW_STEP]);
  });

  it("keeps a childless spouse beside the person, whatever the children's lanes", () => {
    // A's own child c has a spouse S and a child g, taking lanes 0–1 in the
    // next columns; the childless wife W still sits right below A, and a
    // second childless spouse V below her.
    const c = node("c", [], [node("S", [node("g")])]);
    const root = node("A", [c, node("d")], [node("W"), node("V")]);
    const { root: placed, height } = layoutGrid(root, "lr");
    const [W, V] = placed.partners;
    const [placedC, d] = placed.children;
    expect([placed.y, W.y, V.y]).toEqual([0, ROW_STEP, 2 * ROW_STEP]);
    expect([placedC.y, placedC.partners[0].y, d.y]).toEqual([0, ROW_STEP, 2 * ROW_STEP]);
    expect([W.x, V.x]).toEqual([placed.x, placed.x]);
    expect(height).toBe(2 * ROW_STEP + NODE_H + 2 * PAD);

    // After a union with children, a childless spouse follows that union's spouse.
    const two = layoutGrid(node("A", [], [node("P1", [node("a"), node("b"), node("e")]), node("W")]), "lr").root;
    expect(two.partners.map((p) => p.y)).toEqual([ROW_STEP, 2 * ROW_STEP]);
  });

  it("transposes to top→bottom: depth runs down, lanes run across", () => {
    const root = node("child", [node("father"), node("mother")]);
    const tb = layoutGrid(root, "tb").root;
    const [father, mother] = tb.children;
    // Parents are one generation deeper → further down (y); each in its own lane (x).
    expect(father.y).toBeGreaterThan(tb.y);
    expect(father.y).toBe(mother.y);
    expect(father.x).not.toBe(mother.x);
  });

  it("forks both parent connectors from one point on the box's right edge", () => {
    const root = node("child", [node("father"), node("mother")]);
    const { edges } = flatten(layoutGrid(root, "lr").root, "lr", "elbow");
    expect(edges).toHaveLength(2);
    // Right-angle paths, never a cubic (C) curve.
    for (const e of edges) expect(e.d).not.toContain("C");
    // The father's starts at the box's right edge, mid-height; the mother's
    // turns off it at the junction, so the stem is drawn once.
    const start = (d: string) => d.split(" ")[0];
    const [toFather, toMother] = edges;
    expect(start(toFather.d)).toBe(`M${NODE_W},${NODE_H / 2}`);
    expect(start(toMother.d)).toBe(`M${NODE_W + 40},${NODE_H / 2}`);
  });

  it("draws the trunk of a family once, however many children hang from it", () => {
    const root = node("A", [], [node("B", [node("c"), node("d"), node("e"), node("f")])]);
    const { edges } = flatten(layoutGrid(root, "lr").root, "lr", "elbow");
    const junction = NODE_W + 40;
    // Only the lowest child's connector runs down the trunk; the ones between
    // are the stub from the trunk into their box.
    const down = edges.filter((e) => !e.partner && e.d.split(/[ML]/).filter((p) => p.startsWith(`${junction},`)).length > 1);
    expect(down.map((e) => e.id)).toEqual(["B->c", "B->f"]);
    expect(edges.find((e) => e.id === "B->e")!.d).toBe(`M${junction},${2 * ROW_STEP + NODE_H / 2} L${COL_STEP},${2 * ROW_STEP + NODE_H / 2}`);
  });
});

describe("minimap fit", () => {
  const viewport = { left: 0, top: 0, width: 1400, height: 800 };

  it("scales an ordinary chart uniformly inside the box caps", () => {
    // 3:1 chart — the width cap (32%) binds first, the height follows in step.
    const fit = minimapFit(3000, 1000, viewport);
    expect(fit.scaleX).toBeCloseTo(fit.scaleY, 10);
    expect(fit.w).toBeCloseTo(1400 * 0.32, 6);
    expect(fit.h).toBeCloseTo(fit.w / 3, 6);
  });

  it("stretches only the short axis when a uniform fit would leave a hairline", () => {
    // 9 generations top-down: ~256 leaf boxes across, 9 rows down (~68:1).
    const cw = 256 * COL_STEP;
    const ch = 9 * (NODE_H + 70);
    const fit = minimapFit(cw, ch, viewport);
    expect(fit.w).toBeCloseTo(1400 * 0.32, 6); // long axis untouched, still at its cap
    expect(fit.h).toBeCloseTo(80, 6); // short axis lifted to the thickness floor
    expect(minimapFit(cw, ch, viewport).scaleX).toBeLessThan(fit.scaleY);
  });

  it("applies the same floor to a tall, narrow chart", () => {
    const fit = minimapFit(300, 40000, viewport);
    expect(fit.h).toBeCloseTo(800 * 0.24, 6);
    expect(fit.w).toBeCloseTo(80, 6);
  });

  it("leaves an axis alone once the uniform fit already clears the floor", () => {
    // 3:1 again, whose uniform height (149px) is comfortably over the floor.
    const fit = minimapFit(3000, 1000, viewport);
    expect(fit.h).toBeGreaterThan(80);
    expect(fit.scaleX).toBeCloseTo(fit.scaleY, 10); // so no stretch is applied
  });
});

describe("mirrorDepth", () => {
  // A branch of ancestors printed in its own frame: two generations above R.
  const branch = () => node("R", [node("F", [node("FF"), node("FM")]), node("M")]);

  it("puts the root at the trailing end with every generation before it, extents kept", () => {
    for (const alignment of ["lr", "tb"] as const) {
      for (const lay of [layout, layoutGrid]) {
        const plain = lay(branch(), alignment);
        const laid = mirrorDepth(lay(branch(), alignment), alignment);
        const depth = (n: { x: number; y: number }) => (alignment === "lr" ? n.x : n.y);
        const breadth = (n: { x: number; y: number }) => (alignment === "lr" ? n.y : n.x);
        const box = alignment === "lr" ? NODE_W : NODE_H;
        const extent = alignment === "lr" ? laid.width : laid.height;
        expect(depth(laid.root) + box + PAD * 2).toBe(extent);
        const [f, m] = laid.root.children;
        expect(depth(f)).toBeLessThan(depth(laid.root));
        expect(depth(m)).toBe(depth(f));
        expect(depth(f.children[0])).toBe(0);
        // Only the depth axis flips: the breadth positions are the plain layout's.
        expect(breadth(f)).toBe(breadth(plain.root.children[0]));
      }
    }
  });
});

describe("layoutBowtie", () => {
  // The root with two parents (each with two parents of their own) above, and
  // a spouse with two children below.
  const ancestors = () => node("R", [node("F", [node("FF"), node("FM")]), node("M", [node("MF"), node("MM")])]);
  const descendants = () => node("R", [], [node("S", [node("c1"), node("c2")])]);
  const all = (n: { children: { key: string; x: number; y: number }[]; partners: { key: string; x: number; y: number }[]; key: string; x: number; y: number }): { key: string; x: number; y: number }[] =>
    [n, ...n.partners.flatMap((p) => all(p as never)), ...n.children.flatMap((c) => all(c as never))];

  it("puts the ancestors before the root and the descendants after it, roots aligned", () => {
    const lr = layoutBowtie(ancestors(), descendants(), "lr");
    expect(lr.root.x).toBe(lr.ancestors.x);
    expect(lr.root.y).toBe(lr.ancestors.y);
    // Two generations of ancestors: the root sits two columns in.
    expect(lr.root.x).toBe(2 * COL_STEP);
    for (const n of all(lr.ancestors).slice(1)) expect(n.x).toBeLessThan(lr.root.x);
    for (const n of all(lr.root).slice(1)) expect(n.x).toBeGreaterThanOrEqual(lr.root.x);
    // Parents one column before the root, grandparents two — the mirrored steps.
    const [f] = lr.ancestors.children;
    expect(f.x).toBe(COL_STEP);
    expect(f.children[0].x).toBe(0);

    const tb = layoutBowtie(ancestors(), descendants(), "tb");
    expect(tb.root.y).toBe(tb.ancestors.y);
    expect(tb.root.x).toBe(tb.ancestors.x);
    for (const n of all(tb.ancestors).slice(1)) expect(n.y).toBeLessThan(tb.root.y);
    for (const n of all(tb.root).slice(1)) expect(n.y).toBeGreaterThanOrEqual(tb.root.y);
  });

  it("keeps every node inside the padded extents, in both alignments and layouts", () => {
    for (const alignment of ["lr", "tb"] as const) {
      for (const grid of [false, true]) {
        const laid = layoutBowtie(ancestors(), descendants(), alignment, NODE_H, grid);
        const nodes = [...all(laid.ancestors), ...all(laid.root)];
        for (const n of nodes) {
          expect(n.x).toBeGreaterThanOrEqual(0);
          expect(n.y).toBeGreaterThanOrEqual(0);
          expect(n.x + NODE_W + PAD * 2).toBeLessThanOrEqual(laid.width);
          expect(n.y + NODE_H + PAD * 2).toBeLessThanOrEqual(laid.height);
        }
        // The extents are tight: something touches the far edge on each axis.
        expect(Math.max(...nodes.map((n) => n.x)) + NODE_W + PAD * 2).toBe(laid.width);
        expect(Math.max(...nodes.map((n) => n.y)) + NODE_H + PAD * 2).toBe(laid.height);
      }
    }
  });

  it("prefixes the ancestor half's keys and draws the root once", () => {
    const laid = layoutBowtie(ancestors(), descendants(), "lr");
    expect(laid.ancestors.key).toBe(`${ANCESTOR_KEY_PREFIX}R`);
    expect(laid.root.key).toBe("R");
    for (const n of all(laid.ancestors)) expect(bowtieHalf(n.key)).toBe("ancestors");
    for (const n of all(laid.root)) expect(bowtieHalf(n.key)).toBe("descendants");

    const flat = flattenBowtie(laid, "lr");
    expect(flat.nodes.filter((n) => n.key === "R")).toHaveLength(1);
    expect(flat.nodes.some((n) => n.key === `${ANCESTOR_KEY_PREFIX}R`)).toBe(false);
    // Six ancestors + root + spouse + two children.
    expect(flat.nodes).toHaveLength(10);
    // Root→parents and parents→grandparents, spouse line, spouse→children.
    expect(flat.edges).toHaveLength(2 + 4 + 1 + 2);
  });

  it("runs the ancestor connectors from the ancestor's trailing edge into the root", () => {
    const laid = layoutBowtie(ancestors(), descendants(), "lr");
    const flat = flattenBowtie(laid, "lr");
    const [f] = laid.ancestors.children;
    const edge = flat.edges.find((e) => e.id === `${laid.ancestors.key}->${f.key}`)!;
    // Starts at the father's right edge, ends at the root's left edge.
    expect(edge.d.startsWith(`M${f.x + NODE_W},`)).toBe(true);
    expect(edge.d.endsWith(` ${laid.root.x},${laid.root.y + NODE_H / 2}`)).toBe(true);
    // Elbows likewise: the bus sits in the gap, and the path reaches the root.
    const grid = layoutBowtie(ancestors(), descendants(), "lr", NODE_H, true);
    const gridFlat = flattenBowtie(grid, "lr", "elbow");
    const [gf] = grid.ancestors.children;
    const gridEdge = gridFlat.edges.find((e) => e.id === `${grid.ancestors.key}->${gf.key}`)!;
    expect(gridEdge.d.startsWith(`M${gf.x + NODE_W},`)).toBe(true);
    expect(gridEdge.d.endsWith(`H${grid.root.x}`)).toBe(true);
  });
});

describe("nameFit", () => {
  const long = "Uršula Jekovec (roj. Sajovic)";
  it("leaves a name that fits its measured width as drawn, however long the estimate", () => {
    expect(nameFit(long, TEXT_X_PLAIN, 170)).toEqual({});
  });
  it("squeezes a name wider than the box into it", () => {
    expect(nameFit(long, TEXT_X_PLAIN, 230)).toEqual({ textLength: NODE_W - TEXT_X_PLAIN - 12, lengthAdjust: "spacingAndGlyphs" });
  });
  it("falls back to the average glyph without a measured width", () => {
    expect(nameFit("Ana Novak", TEXT_X_PLAIN)).toEqual({});
    expect(nameFit(long, TEXT_X_PLAIN).textLength).toBe(NODE_W - TEXT_X_PLAIN - 12);
  });
});
