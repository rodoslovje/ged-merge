import { describe, expect, it } from "vitest";
import type { TreeNode } from "../chart/personTree";
import { NODE_H, NODE_W, PAD } from "../chart/treeLayout";
import { planTiles, rollPapers } from "../chart/sheets";
import { flattenFamilies, layoutFamilies, type FamiliesTree } from "../chart/familiesTree";
import { pathBox, planPrint, planPrintScale, planSheets, tileContents, type SheetChartSource } from "./sheetExport";

// The planning half of the sheet print is pure geometry — no DOM — so the two
// numbers the dialog shows before anything is printed can be checked here: how
// many sheets, and how far the set is scaled to sit on the paper.

function node(key: string, children: TreeNode[] = []): TreeNode {
  return { key, status: "main-only", name: key, years: "", living: false, sex: "U", detail: "", children, partners: [] };
}

/** A pedigree `g` generations up — the shape that doubles every generation. */
function pedigree(g: number, p = "r"): TreeNode {
  return g === 0 ? node(p) : node(p, [pedigree(g - 1, `${p}f`), pedigree(g - 1, `${p}m`)]);
}

const source = (tree: TreeNode): SheetChartSource => ({
  tree,
  alignment: "lr",
  grid: false,
  nodeH: NODE_H,
  ancestors: true,
});

describe("planPrintScale", () => {
  it("enlarges a small chart to fill the paper instead of stranding it in white", () => {
    // Three people on A0: at native size that is a stamp in the middle of a
    // metre of paper, which is what the print used to do.
    const src = source(node("r", [node("f"), node("m")]));
    const paper = { paper: "a0", orientation: "landscape" } as const;
    expect(planPrintScale(src, { ...paper, size: "medium" }, planSheets(src, { ...paper, size: "medium" })))
      .toBeGreaterThan(1);
  });

  it("shrinks a whole pedigree onto one sheet when asked for one", () => {
    const src = source(pedigree(8));
    const paper = { paper: { wMm: 1100, hMm: 2000 }, orientation: "landscape" } as const;
    const sheets = planSheets(src, { ...paper, size: "fit" });
    expect(sheets).toHaveLength(1);
    // 511 people on one plotter sheet: it fits, and it fits by shrinking.
    const scale = planPrintScale(src, { ...paper, size: "fit" }, sheets);
    expect(scale).toBeLessThan(1);
    expect(scale).toBeGreaterThan(0);
  });

  it("never cuts, whatever the paper, once One sheet is chosen", () => {
    const src = source(pedigree(9));
    for (const paper of ["a4", "a0"] as const) {
      expect(planSheets(src, { paper, orientation: "portrait", size: "fit" })).toHaveLength(1);
    }
  });
});

describe("the 4 Families chart, printed over sheets laid side by side", () => {
  // Three great-grandparent couples' worth of people is beside the point here:
  // what matters is a chart far wider than it is deep. Two families of thirty
  // children each, joined by one link, top to bottom.
  const family = (p: string): TreeNode => node(`${p}`, Array.from({ length: 30 }, (_, i) => node(`${p}c${i}`)));
  const families: FamiliesTree = {
    trees: [{ tree: family("a"), level: 1 }, { tree: family("b"), level: 1 }],
    links: [{ from: "b", to: "ac29" }],
    partnerFirst: new Set(),
    rootKey: "ac29",
    people: 62,
    truncated: false,
  };
  const src: SheetChartSource = { ...source(families.trees[0].tree), alignment: "tb", ancestors: false, families };
  const a4 = { paper: "a4", orientation: "landscape" } as const;

  it("prints whole when it fits, or when one sheet is asked for", () => {
    const fit = planPrint(src, { ...a4, size: "fit" }, undefined);
    expect([fit.whole, fit.count, fit.tiles]).toEqual([true, 1, undefined]);
    expect(fit.scale).toBeLessThan(0.2);
    // On a roll it runs as long as it is.
    const [, across] = rollPapers(600);
    const roll = planPrint(src, { paper: across, orientation: "portrait", size: 0.5, roll: true }, undefined);
    expect([roll.whole, roll.count]).toEqual([true, 1]);
    expect(roll.scale).toBeCloseTo(0.5);
    expect(roll.length).toBeGreaterThan(5000);
  });

  it("takes a row of sheets otherwise, at the scale asked for", () => {
    const plan = planPrint(src, { ...a4, size: 0.5 }, undefined);
    expect(plan.whole).toBeUndefined();
    expect(plan.tiles!.rows).toBe(1);
    expect(plan.tiles!.cols).toBe(plan.count);
    expect(plan.count).toBeGreaterThan(5);
    expect(plan.scale).toBeGreaterThanOrEqual(0.5);
    expect(plan.scale).toBeLessThan(0.6);
    // Bigger print, more sheets.
    expect(planPrint(src, { ...a4, size: 1 }, undefined).count).toBeGreaterThan(plan.count);
  });

  it("shows everyone whole on some sheet, and a connector on every sheet it crosses", () => {
    const laid = layoutFamilies(families, "tb", NODE_H)!;
    const flat = flattenFamilies(laid, "tb", "curve", NODE_H);
    const tiles = planTiles({ w: laid.width, h: laid.height }, { w: 1500, h: 2000 }, { w: NODE_W + 2 * PAD, h: NODE_H + 2 * PAD });
    expect(tiles.length).toBeGreaterThan(5);
    const shown = tileContents(flat, tiles, NODE_H);
    const drawn = new Set(shown.flatMap((s) => s.nodes.map((n) => n.key)));
    expect(drawn.size).toBe(flat.nodes.length);
    // Nobody is cut: each box drawn lies inside its sheet's window.
    shown.forEach((s, i) => {
      for (const n of s.nodes) {
        expect(n.x + PAD).toBeGreaterThanOrEqual(tiles[i].x - 0.5);
        expect(n.x + PAD + NODE_W).toBeLessThanOrEqual(tiles[i].x + tiles[i].w + 0.5);
      }
    });
    // The link between the families runs from the far tree's top to a box in
    // the first: it is on every sheet between the two, and on few others.
    const link = flat.edges.find((e) => e.id === "b->ac29")!;
    const on = shown.map((s) => s.edges.includes(link));
    expect(on.filter(Boolean).length).toBeGreaterThan(1);
    expect(on[0]).toBe(false);
    // The first family's own connectors stay off the last sheet.
    expect(shown[shown.length - 1].edges.some((e) => e.id.startsWith("a->"))).toBe(false);
  });

  it("draws a box no sheet can hold whole wherever it shows", () => {
    const laid = layoutFamilies(families, "tb", NODE_H)!;
    const flat = flattenFamilies(laid, "tb", "curve", NODE_H);
    // Sheets narrower than a box.
    const tiles = planTiles({ w: laid.width, h: laid.height }, { w: NODE_W / 2, h: 2000 }, { w: NODE_W + 2 * PAD, h: 0 });
    const shown = tileContents(flat, tiles, NODE_H);
    expect(new Set(shown.flatMap((s) => s.nodes.map((n) => n.key))).size).toBe(flat.nodes.length);
    expect(shown.filter((s) => s.nodes.some((n) => n.key === "a")).length).toBeGreaterThan(1);
  });
});

describe("pathBox", () => {
  it("spans every point of a curve, a line and an elbow", () => {
    expect(pathBox("M10,20 C10,60 300,60 300,100")).toEqual({ x0: 10, y0: 20, x1: 300, y1: 100 });
    expect(pathBox("M5,5 L-20,40")).toEqual({ x0: -20, y0: 5, x1: 5, y1: 40 });
    expect(pathBox("M100,50 V75 H-40 V120")).toEqual({ x0: -40, y0: 50, x1: 100, y1: 120 });
    expect(pathBox("M100,50 H120 V10 H300")).toEqual({ x0: 100, y0: 10, x1: 300, y1: 50 });
  });
});

describe("planPrint on a roll", () => {
  // Three generations, 80 grandchildren: left→right a strip some 800 px wide
  // and several thousand tall — the shape a descendants chart takes.
  const strip: SheetChartSource = {
    ...source(node("r", Array.from({ length: 8 }, (_, i) =>
      node(`c${i}`, Array.from({ length: 10 }, (_, j) => node(`c${i}g${j}`)))))),
    ancestors: false,
  };
  const plans = (size: 0.5 | "fit") =>
    rollPapers(600).map((paper) => planPrint(strip, { paper, orientation: "portrait", size, roll: true }, undefined));

  it("prints at the scale asked for, on as little of the roll as holds the chart", () => {
    const [down, across] = plans(0.5);
    // Run down the roll the strip is one piece, a fraction of the roll's width.
    expect(down.count).toBe(1);
    expect(down.scale).toBeCloseTo(0.5);
    // Run across it the branches stand side by side: less roll for the same print.
    expect(across.count).toBe(1);
    expect(across.packed).toBeDefined();
    expect(across.scale).toBeLessThanOrEqual(0.5);
    expect(across.length!).toBeLessThan(down.length!);
  });

  it("fills the roll's width when the chart is to stay in one piece", () => {
    const [down] = plans("fit");
    expect(down.packed).toBeUndefined();
    // Enlarged to the 600 mm the roll is wide, not shrunk to its height.
    expect(down.scale).toBeGreaterThan(1);
  });
});
