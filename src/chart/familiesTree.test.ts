import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { familiesCount } from "./completeTree";
import { buildFamiliesTree, flattenFamilies, layoutFamilies } from "./familiesTree";
import { COL_STEP, NODE_H, NODE_W, ROW_GAP, type Placed } from "./treeLayout";
import { COMPACT_ROW_H, layoutCompactFamilies } from "./compactTree";
import type { TreeNode } from "./personTree";

const tr = (key: string) => key;
const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;
const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const indi = (id: string, name: string, sex: string, links = "") => `0 @${id}@ INDI\n1 NAME ${name}\n1 SEX ${sex}\n${links}`;

// Rok's four great-grandparent couples (P1+Q1 … P4+Q4). Each has the
// grandparent G and two more children, one born before G (E) and one after
// (L). Rok has an uncle on either side (FU, MU) and a wife whose father is on
// file. `extra` adds people and families for a case of its own.
const four = (extra = "", g1Links = "", g2Links = "") =>
  dataset(
    wrap(
      [1, 2, 3, 4]
        .map(
          (i) =>
            indi(`P${i}`, `Praded${i} /Rod${i}/`, "M", `1 FAMS @A${i}@\n`) +
            indi(`Q${i}`, `Prababica${i} /Tuja${i}/`, "F", `1 FAMS @A${i}@\n`) +
            indi(`E${i}`, `Starejsi${i} /Rod${i}/`, "M", `1 FAMC @A${i}@\n`) +
            indi(`G${i}`, `Stari${i} /Rod${i}/`, i % 2 ? "M" : "F", `1 FAMC @A${i}@\n1 FAMS @B${i < 3 ? 1 : 2}@\n${i === 1 ? g1Links : i === 2 ? g2Links : ""}`) +
            indi(`L${i}`, `Mlajsi${i} /Rod${i}/`, "F", `1 FAMC @A${i}@\n`) +
            `0 @A${i}@ FAM\n1 HUSB @P${i}@\n1 WIFE @Q${i}@\n1 CHIL @E${i}@\n1 CHIL @G${i}@\n1 CHIL @L${i}@\n`,
        )
        .join("") +
        indi("F", "France /Rod1/", "M", "1 FAMC @B1@\n1 FAMS @C@\n") +
        indi("FU", "Filip /Rod1/", "M", "1 FAMC @B1@\n") +
        indi("MU", "Miha /Rod3/", "M", "1 FAMC @B2@\n") +
        indi("M", "Marija /Rod3/", "F", "1 FAMC @B2@\n1 FAMS @C@\n") +
        indi("R", "Rok /Rod1/", "M", "1 FAMC @C@\n1 FAMS @D@\n") +
        indi("S", "Sara /Golob/", "F", "1 FAMC @SF@\n1 FAMS @D@\n") +
        indi("ST", "Stane /Golob/", "M", "1 FAMS @SF@\n") +
        indi("K", "Klara /Rod1/", "F", "1 FAMC @D@\n") +
        "0 @B1@ FAM\n1 HUSB @G1@\n1 WIFE @G2@\n1 CHIL @F@\n1 CHIL @FU@\n" +
        "0 @B2@ FAM\n1 HUSB @G3@\n1 WIFE @G4@\n1 CHIL @MU@\n1 CHIL @M@\n" +
        "0 @C@ FAM\n1 HUSB @F@\n1 WIFE @M@\n1 CHIL @R@\n" +
        "0 @D@ FAM\n1 HUSB @R@\n1 WIFE @S@\n1 CHIL @K@\n" +
        "0 @SF@ FAM\n1 HUSB @ST@\n1 CHIL @S@\n" +
        extra,
    ),
  );

const FOUR = four();
const build = (ds: typeof FOUR, id = "@R@") => buildFamiliesTree(tr, ds.individuals.get(id)!, ds);

/** Every box of a laid chart, in breadth order. */
function boxes(ds: typeof FOUR, id = "@R@", alignment: "lr" | "tb" = "lr", grid = false) {
  const laid = layoutFamilies(build(ds, id), alignment, NODE_H, grid)!;
  const flat = flattenFamilies(laid, alignment, NODE_H, undefined, grid);
  const at = (personId: string): Placed[] => flat.nodes.filter((n) => n.main?.id === personId);
  return { laid, flat, at, one: (personId: string) => at(personId)[0] };
}

describe("buildFamiliesTree", () => {
  const tree = build(FOUR);

  it("stands the four families in pedigree order, the generations in line", () => {
    expect(tree.trees.map((f) => f.tree.main?.id)).toEqual(["@P1@", "@P2@", "@P3@", "@P4@"]);
    expect(tree.trees.map((f) => f.level)).toEqual([3, 3, 3, 3]);
    expect(tree.truncated).toBe(false);
  });

  it("draws every person once, with no repeat left", () => {
    const { flat } = boxes(FOUR);
    const ids = flat.nodes.map((n) => n.main!.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(flat.nodes.some((n) => n.repeat || n.continuesOn !== undefined)).toBe(false);
    expect(ids).toHaveLength(tree.people);
    expect(tree.people).toBe(familiesCount(FOUR, "@R@"));
    // The wife's father is of no family of Rok's.
    expect(ids).not.toContain("@ST@");
  });

  it("links each spouse's box to their parents in the family beside", () => {
    const { laid } = boxes(FOUR);
    const pairs = laid.links.map((l) => `${l.from.main!.id}>${l.to.main!.id}`).sort();
    expect(pairs).toEqual(["@G4@>@M@", "@Q1@>@G1@", "@Q4@>@G4@"]);
    expect(tree.rootKey).toBe("@R@|");
  });
});

describe("layoutFamilies", () => {
  it("keeps the root's line to the middle: the parents side by side, their families outwards", () => {
    const { one } = boxes(FOUR);
    const y = (id: string) => one(id).y;
    // Left to right along the breadth: family 1, family 2 ending in the
    // grandparents and the father; then the mother, her parents, families 3 and 4.
    expect(y("@E1@")).toBeLessThan(y("@L1@"));
    expect(y("@L1@")).toBeLessThan(y("@E2@"));
    expect(y("@L2@")).toBeLessThan(y("@G1@"));
    expect(y("@G1@")).toBeLessThan(y("@G2@"));
    expect(y("@FU@")).toBeLessThan(y("@F@"));
    expect(y("@F@")).toBeLessThan(y("@M@"));
    expect(y("@M@")).toBeLessThan(y("@MU@"));
    expect(y("@G3@")).toBeLessThan(y("@G4@"));
    expect(y("@G4@")).toBeLessThan(y("@E3@"));
    expect(y("@L3@")).toBeLessThan(y("@E4@"));
    // The couples stand together.
    expect(y("@M@") - y("@F@")).toBe(NODE_H + ROW_GAP);
    expect(y("@G2@") - y("@G1@")).toBe(NODE_H + ROW_GAP);
    expect(y("@G4@") - y("@G3@")).toBe(NODE_H + ROW_GAP);
  });

  it("puts each generation in one column", () => {
    const { one } = boxes(FOUR);
    const col = (id: string) => one(id).x / COL_STEP;
    expect(["@P1@", "@Q2@", "@P4@"].map(col)).toEqual([0, 0, 0]);
    expect(["@G1@", "@G2@", "@G3@", "@G4@", "@L4@"].map(col)).toEqual([1, 1, 1, 1, 1]);
    expect(["@F@", "@M@", "@MU@"].map(col)).toEqual([2, 2, 2]);
    expect(["@R@", "@S@"].map(col)).toEqual([3, 3]);
    expect(col("@K@")).toBe(4);
  });

  it("overlaps no two boxes, in either direction or layout", () => {
    for (const alignment of ["lr", "tb"] as const) {
      for (const grid of [false, true]) {
        const { flat, laid } = boxes(FOUR, "@R@", alignment, grid);
        const seen = new Set<string>();
        for (const n of flat.nodes) {
          const spot = `${n.x},${n.y}`;
          expect(seen.has(spot)).toBe(false);
          seen.add(spot);
          expect(n.x).toBeGreaterThanOrEqual(0);
          expect(n.y).toBeGreaterThanOrEqual(0);
          expect(n.x).toBeLessThan(laid.width);
          expect(n.y).toBeLessThan(laid.height);
        }
        expect(flat.edges.filter((e) => !e.partner)).toHaveLength(
          // Every box but the four tops and the spouses hangs from one
          // connector, and so do the three spouses a link reaches.
          flat.nodes.length - 4 - flat.edges.filter((e) => e.partner).length + laid.links.length,
        );
      }
    }
  });

  it("starts a shorter line lower, level with its generation", () => {
    // Seen from Rok's father: two families, a generation less. On his
    // father's half a couple hangs in the wife's tree — here from her alone.
    const { laid, one } = boxes(FOUR, "@F@");
    expect(laid.trees.map((t) => t.main?.id)).toEqual(["@Q1@", "@P2@"]);
    expect(one("@G1@").x).toBe(one("@G2@").x);

    // No parents on file for the father's father: his wife's family carries him.
    const short = dataset(
      wrap(
        indi("GF", "Gregor /Kos/", "M", "1 FAMS @B@\n") +
          indi("P", "Peter /Vrh/", "M", "1 FAMS @A@\n") +
          indi("GM", "Greta /Vrh/", "F", "1 FAMC @A@\n1 FAMS @B@\n") +
          indi("F", "France /Kos/", "M", "1 FAMC @B@\n1 FAMS @C@\n") +
          indi("M", "Marija /Novak/", "F", "1 FAMS @C@\n") +
          indi("R", "Rok /Kos/", "M", "1 FAMC @C@\n") +
          "0 @A@ FAM\n1 HUSB @P@\n1 CHIL @GM@\n" +
          "0 @B@ FAM\n1 HUSB @GF@\n1 WIFE @GM@\n1 CHIL @F@\n" +
          "0 @C@ FAM\n1 HUSB @F@\n1 WIFE @M@\n1 CHIL @R@\n",
      ),
    );
    const s = boxes(short);
    expect(s.laid.trees.map((t) => t.main?.id)).toEqual(["@P@"]);
    expect(s.flat.nodes.map((n) => n.main!.id).sort()).toEqual(["@F@", "@GF@", "@GM@", "@M@", "@P@", "@R@"]);
    expect(s.one("@GF@").x).toBe(s.one("@GM@").x);
  });

  // Rok's father's father married twice; only his own tree can draw his first family.
  const twice = (g2Links = "", extra = "") =>
    four(
      indi("W0", "Prva /Zena/", "F", "1 FAMS @B0@\n") + indi("H", "Polbrat /Rod1/", "M", "1 FAMC @B0@\n") + "0 @B0@ FAM\n1 HUSB @G1@\n1 WIFE @W0@\n1 CHIL @H@\n" + extra,
      "1 FAMS @B0@\n",
      g2Links,
    );

  it("draws a couple in the tree of the spouse who married twice, everyone once", () => {
    const { flat, at, one, laid } = boxes(twice());
    const ids = flat.nodes.map((n) => n.main!.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(flat.nodes.some((n) => n.repeat)).toBe(false);
    // The grandmother stands beside her husband, linked to her parents.
    expect(laid.links.map((l) => `${l.from.main!.id}>${l.to.main!.id}`).sort()).toEqual(["@G4@>@M@", "@Q2@>@G2@", "@Q4@>@G4@"]);
    // His tree is the couple's, so it is the one next to the middle now.
    expect(laid.trees.map((t) => t.main!.id)).toEqual(["@P2@", "@P1@", "@P3@", "@P4@"]);
    expect(laid.trees[1].partners[0].children.map((c) => c.main!.id)).toEqual(["@E1@", "@L1@", "@G1@"]);
    const g1 = one("@G1@");
    // The union the root descends from is the one next to the middle.
    expect(g1.partners.map((p) => p.main!.id)).toEqual(["@W0@", "@G2@"]);
    expect(g1.partners[0].children.map((c) => c.main!.id)).toEqual(["@H@"]);
    expect(g1.partners[1].children.map((c) => c.main!.id)).toEqual(["@FU@", "@F@"]);
    expect(at("@R@")).toHaveLength(1);
  });

  it("keeps a repeat only where both of a couple married twice", () => {
    const both = twice(
      "1 FAMS @B9@\n",
      indi("H9", "Drugi /Moz/", "M", "1 FAMS @B9@\n") + "0 @B9@ FAM\n1 HUSB @H9@\n1 WIFE @G2@\n",
    );
    const { flat, at } = boxes(both);
    expect(at("@G1@")).toHaveLength(2);
    const repeats = flat.nodes.filter((n) => n.repeat);
    expect(repeats.map((n) => n.main!.id).sort()).toEqual(["@G1@", "@G2@"]);
    const keys = new Set(flat.nodes.map((n) => n.key));
    for (const n of repeats) expect(keys.has(n.repeatOf!)).toBe(true);
  });
});

describe("a link between two families", () => {
  it("reaches its box off the middle of the edge, on the side it comes from", () => {
    // The middle is where the box beside it sends the stem to its own children.
    const { laid, flat } = boxes(FOUR, "@R@", "lr", true);
    expect(laid.links.length).toBeGreaterThan(0);
    for (const { from, to } of laid.links) {
      const d = flat.edges.find((e) => e.id === `${from.key}->${to.key}`)!.d;
      const y = to.y + NODE_H * (from.y > to.y ? 0.75 : 0.25);
      expect(d.endsWith(`${y} H${to.x}`) || d.endsWith(`L${to.x},${y}`)).toBe(true);
    }
  });
});

describe("the Tree layout's connectors", () => {
  it("are elbows with rounded corners, a family's children on one trunk", () => {
    const { flat, one } = boxes(FOUR);
    // The three children of the first great-grandparents: one stem, one trunk.
    const top = one("@P2@").partners[0];
    const kids = flat.edges.filter((e) => e.id.startsWith(`${top.key}->`));
    expect(kids).toHaveLength(3);
    const trunk = top.x + NODE_W + (COL_STEP - NODE_W) / 2;
    // The stem from the box is drawn once; the others turn off it or off the trunk.
    expect(kids.filter((e) => e.d.startsWith(`M${top.x + NODE_W},${top.y + NODE_H / 2}`))).toHaveLength(1);
    // Straight to the trunk, or turning into it through a curve that ends on it.
    for (const e of kids) expect(e.d.includes(` ${trunk},`) || e.d.includes(`M${trunk},`) || e.d.includes(`H${trunk}`)).toBe(true);
    expect(kids.some((e) => e.d.includes(" C"))).toBe(true);
    // The Grid's corners stay square.
    expect(boxes(FOUR, "@R@", "lr", true).flat.edges.some((e) => !e.partner && e.d.includes("C"))).toBe(false);
  });
});

describe("the compact 4 Families chart", () => {
  const stacked = build(FOUR);
  const laid = layoutCompactFamilies(stacked.trees, stacked.links, stacked.rootKey, { line: (n: TreeNode) => n.name.length * 7 });
  const at = (id: string) => laid.flat.nodes.filter((n) => n.main?.id === id);
  const lane = (id: string) => at(id)[0].y / COMPACT_ROW_H;

  it("draws each person once and opens on the root", () => {
    for (const id of ["@G1@", "@G2@", "@G3@", "@G4@", "@F@", "@M@", "@R@"]) expect(at(id)).toHaveLength(1);
    expect(laid.flat.nodes.some((n) => n.repeat)).toBe(false);
    expect(laid.root.main?.id).toBe("@R@");
  });

  it("stands the four families one below another, the generations in columns", () => {
    const tops = ["@P1@", "@P2@", "@P3@", "@P4@"];
    expect(tops.map(lane)).toEqual([...tops.map(lane)].sort((a, b) => a - b));
    expect(new Set(tops.map((id) => at(id)[0].x)).size).toBe(1);
    expect(at("@G1@")[0].x).toBe(at("@G4@")[0].x);
    expect(at("@F@")[0].x).toBe(at("@M@")[0].x);
  });

  it("keeps the root's line to the middle: last on the father's half, first on the mother's", () => {
    expect(lane("@G2@")).toBeGreaterThan(lane("@L2@"));
    expect(lane("@F@")).toBeGreaterThan(lane("@FU@"));
    expect(lane("@G3@")).toBeLessThan(lane("@E3@"));
  });

  it("moves the whole union to the middle where an ancestor's parent married twice", () => {
    // Either great-grandfather next to the middle has a later wife and a child by her.
    const later = (i: number) =>
      indi(`W${i}`, `Druga${i} /Zena/`, "F", `1 FAMS @Z${i}@\n`) + indi(`X${i}`, `Pol${i} /Rod${i}/`, "M", `1 FAMC @Z${i}@\n`) + `0 @Z${i}@ FAM\n1 HUSB @P${i}@\n1 WIFE @W${i}@\n1 CHIL @X${i}@\n`;
    const ds = dataset(
      wrap(
        indi("P2", "Praded2 /Rod2/", "M", "1 FAMS @A2@\n1 FAMS @Z2@\n") + indi("Q2", "Prababica2 /Tuja2/", "F", "1 FAMS @A2@\n") +
          indi("P3", "Praded3 /Rod3/", "M", "1 FAMS @Z3@\n1 FAMS @A3@\n") + indi("Q3", "Prababica3 /Tuja3/", "F", "1 FAMS @A3@\n") +
          indi("G2", "Stara2 /Rod2/", "F", "1 FAMC @A2@\n1 FAMS @B1@\n") + indi("G1", "Stari1 /Rod1/", "M", "1 FAMS @B1@\n") +
          indi("G3", "Stari3 /Rod3/", "M", "1 FAMC @A3@\n1 FAMS @B2@\n") + indi("G4", "Stara4 /Rod4/", "F", "1 FAMS @B2@\n") +
          indi("F", "France /Rod1/", "M", "1 FAMC @B1@\n1 FAMS @C@\n") + indi("M", "Marija /Rod3/", "F", "1 FAMC @B2@\n1 FAMS @C@\n") +
          indi("R", "Rok /Rod1/", "M", "1 FAMC @C@\n") +
          "0 @A2@ FAM\n1 HUSB @P2@\n1 WIFE @Q2@\n1 CHIL @G2@\n0 @A3@ FAM\n1 HUSB @P3@\n1 WIFE @Q3@\n1 CHIL @G3@\n" +
          "0 @B1@ FAM\n1 HUSB @G1@\n1 WIFE @G2@\n1 CHIL @F@\n0 @B2@ FAM\n1 HUSB @G3@\n1 WIFE @G4@\n1 CHIL @M@\n" +
          "0 @C@ FAM\n1 HUSB @F@\n1 WIFE @M@\n1 CHIL @R@\n" +
          later(2) + later(3),
      ),
    );
    const ft = build(ds);
    const l = layoutCompactFamilies(ft.trees, ft.links, ft.rootKey, { line: (n: TreeNode) => n.name.length * 7 });
    const y = (id: string) => l.flat.nodes.find((n) => n.main?.id === id)!.y;
    expect(l.flat.nodes.some((n) => n.repeat)).toBe(false);
    // Father's half: the later wife's child above, the root's line at the bottom.
    expect(y("@X2@")).toBeLessThan(y("@G2@"));
    // Mother's half: the root's line at the top, the earlier wife's child below.
    expect(y("@G3@")).toBeLessThan(y("@X3@"));
    // Nothing of either family then lies between the root's parents.
    const between = l.flat.nodes.filter((n) => n.y > y("@M@") && n.y < y("@G3@")).map((n) => n.main!.id);
    expect(between).toEqual([]);
    // The boxed layouts order the families the same way.
    for (const grid of [false, true]) {
      const b = boxes(ds, "@R@", "lr", grid);
      expect(b.one("@X2@").y).toBeLessThan(b.one("@G2@").y);
      expect(b.one("@G3@").y).toBeLessThan(b.one("@X3@").y);
    }
  });

  it("joins the families with a link per couple of the root's line", () => {
    const linked = stacked.links.map((l) => laid.flat.nodes.find((n) => n.key === l.to)?.main?.id).sort();
    expect(linked).toEqual(["@G1@", "@G4@", "@M@"]);
    for (const l of stacked.links) expect(laid.flat.edges.some((e) => e.id === `${l.from}->${l.to}`)).toBe(true);
  });
});
