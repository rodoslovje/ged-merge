import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import type { TreeNode } from "./personTree";
import { buildCompleteTree, connectedCount, familiesCount, layoutComplete, packSkyline } from "./completeTree";

const tr = (key: string) => key;
const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;
const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));

const indi = (id: string, name: string, sex: string, links = "") =>
  `0 @${id}@ INDI\n1 NAME ${name}\n1 SEX ${sex}\n${links}`;

// Rok's father's line goes up to a grandfather; his mother's family, his
// wife's family, and his aunt's husband's other marriage each need a panel.
const DS = dataset(
  wrap(
    indi("GF", "Gregor /Kos/", "M", "1 FAMS @F0@\n") +
      indi("F", "France /Kos/", "M", "1 FAMC @F0@\n1 FAMS @F1@\n") +
      indi("M", "Marija /Novak/", "F", "1 FAMC @F2@\n1 FAMS @F1@\n") +
      indi("MF", "Matija /Novak/", "M", "1 FAMS @F2@\n") +
      indi("MM", "Mojca /Zupan/", "F", "1 FAMS @F2@\n") +
      indi("A", "Ana /Novak/", "F", "1 FAMC @F2@\n1 FAMS @F4@\n") +
      indi("W", "Viktor /Hribar/", "M", "1 FAMS @F4@\n1 FAMS @F5@\n") +
      indi("X", "Xenija /Bizjak/", "F", "1 FAMS @F5@\n") +
      indi("H", "Helena /Hribar/", "F", "1 FAMC @F5@\n") +
      indi("R", "Rok /Kos/", "M", "1 FAMC @F1@\n1 FAMS @F3@\n") +
      indi("S", "Sara /Golob/", "F", "1 FAMC @F6@\n1 FAMS @F3@\n") +
      indi("SF", "Stane /Golob/", "M", "1 FAMS @F6@\n") +
      indi("C", "Cene /Kos/", "M", "1 FAMC @F3@\n") +
      "0 @F0@ FAM\n1 HUSB @GF@\n1 CHIL @F@\n" +
      "0 @F1@ FAM\n1 HUSB @F@\n1 WIFE @M@\n1 CHIL @R@\n" +
      "0 @F2@ FAM\n1 HUSB @MF@\n1 WIFE @MM@\n1 CHIL @M@\n1 CHIL @A@\n" +
      "0 @F3@ FAM\n1 HUSB @R@\n1 WIFE @S@\n1 CHIL @C@\n" +
      "0 @F4@ FAM\n1 HUSB @W@\n1 WIFE @A@\n" +
      "0 @F5@ FAM\n1 HUSB @W@\n1 WIFE @X@\n1 CHIL @H@\n" +
      "0 @F6@ FAM\n1 HUSB @SF@\n1 CHIL @S@\n",
  ),
);

function nodes(root: TreeNode): { n: TreeNode; partner: boolean }[] {
  const out: { n: TreeNode; partner: boolean }[] = [];
  const visit = (n: TreeNode, partner: boolean) => {
    out.push({ n, partner });
    for (const p of n.partners) {
      out.push({ n: p, partner: true });
      p.children.forEach((c) => visit(c, false));
    }
    n.children.forEach((c) => visit(c, false));
  };
  visit(root, false);
  return out;
}

describe("buildCompleteTree", () => {
  const tree = buildCompleteTree(tr, DS.individuals.get("@R@")!, DS);
  const tops = tree.panels.map((p) => p.tree.main?.id);
  const inPanel = (n: number) => nodes(tree.panels[n - 1].tree);

  it("starts from the root's topmost ancestor, then each spouse's family in turn", () => {
    expect(tops).toEqual(["@GF@", "@MF@", "@SF@", "@W@"]);
  });

  it("draws every person's line once, and counts everyone connected", () => {
    const lines = tree.panels.flatMap((p) => nodes(p.tree)).filter((x) => !x.partner && !x.n.repeat);
    const ids = lines.map((x) => x.n.main!.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(tree.people).toBe(DS.individuals.size);
    expect(tree.truncated).toBe(false);
    expect(tree.rootKey).toBe("@R@|");
  });

  it("numbers a spouse box with the panel that carries their line", () => {
    const spouse = (panel: number, id: string) =>
      inPanel(panel).find((x) => x.partner && x.n.main?.id === id)!.n;
    expect(spouse(1, "@M@").continuesOn).toBe(2);
    expect(spouse(1, "@S@").continuesOn).toBe(3);
    // Back the other way: the union already drawn in panel 1.
    expect(spouse(2, "@F@").continuesOn).toBe(1);
    expect(spouse(2, "@W@").continuesOn).toBe(4);
    expect(spouse(4, "@A@").continuesOn).toBe(2);
    // A spouse with no family of their own carries no number.
    expect(spouse(2, "@MM@").continuesOn).toBeUndefined();
    expect(spouse(2, "@MM@").repeat).toBeFalsy();
  });

  it("keeps the union's children with the first panel to reach it", () => {
    expect(inPanel(1).some((x) => x.n.main?.id === "@C@")).toBe(true);
    expect(inPanel(3).some((x) => x.n.main?.id === "@C@")).toBe(false);
    expect(inPanel(4).some((x) => x.n.main?.id === "@H@")).toBe(true);
  });

  it("stops starting panels at the people cap", () => {
    const capped = buildCompleteTree(tr, DS.individuals.get("@R@")!, DS, undefined, 3);
    expect(capped.panels).toHaveLength(1);
    expect(capped.truncated).toBe(true);
  });

  it("draws a person with no relatives as a panel of one", () => {
    const lone = dataset(wrap(indi("L", "Luka /Sam/", "M")));
    const t = buildCompleteTree(tr, lone.individuals.get("@L@")!, lone);
    expect(t.panels).toHaveLength(1);
    expect(t.people).toBe(1);
  });
});

describe("buildCompleteTree, families scope", () => {
  // Rok's four great-grandparent couples (P1+Q1 … P4+Q4), a grandparent in
  // each (G1 … G4), a great-uncle U with a wife from another family, and Rok's
  // own wife with a father on file.
  const FOUR = dataset(
    wrap(
      [1, 2, 3, 4].map((i) =>
        indi(`P${i}`, `Praded${i} /Rod${i}/`, "M", `1 FAMS @A${i}@\n`) +
        indi(`Q${i}`, `Prababica${i} /Tuja${i}/`, "F", `1 FAMS @A${i}@\n`) +
        indi(`G${i}`, `Stari${i} /Rod${i}/`, i % 2 ? "M" : "F", `1 FAMC @A${i}@\n1 FAMS @B${i < 3 ? 1 : 2}@\n`),
      ).join("") +
        indi("U", "Urban /Rod2/", "M", "1 FAMC @A2@\n1 FAMS @UF@\n") +
        indi("UW", "Urša /Drugam/", "F", "1 FAMC @UWF@\n1 FAMS @UF@\n") +
        indi("UWP", "Oče /Drugam/", "M", "1 FAMS @UWF@\n") +
        indi("F", "France /Rod1/", "M", "1 FAMC @B1@\n1 FAMS @C@\n") +
        indi("M", "Marija /Rod3/", "F", "1 FAMC @B2@\n1 FAMS @C@\n") +
        indi("R", "Rok /Rod1/", "M", "1 FAMC @C@\n1 FAMS @D@\n") +
        indi("S", "Sara /Golob/", "F", "1 FAMC @SFam@\n1 FAMS @D@\n") +
        indi("SF", "Stane /Golob/", "M", "1 FAMS @SFam@\n") +
        indi("K", "Klara /Rod1/", "F", "1 FAMC @D@\n") +
        [1, 2, 3, 4].map((i) => `0 @A${i}@ FAM\n1 HUSB @P${i}@\n1 WIFE @Q${i}@\n1 CHIL @G${i}@\n${i === 2 ? "1 CHIL @U@\n" : ""}`).join("") +
        "0 @B1@ FAM\n1 HUSB @G1@\n1 WIFE @G2@\n1 CHIL @F@\n" +
        "0 @B2@ FAM\n1 HUSB @G3@\n1 WIFE @G4@\n1 CHIL @M@\n" +
        "0 @C@ FAM\n1 HUSB @F@\n1 WIFE @M@\n1 CHIL @R@\n" +
        "0 @D@ FAM\n1 HUSB @R@\n1 WIFE @S@\n1 CHIL @K@\n" +
        "0 @UF@ FAM\n1 HUSB @U@\n1 WIFE @UW@\n" +
        "0 @UWF@ FAM\n1 HUSB @UWP@\n1 CHIL @UW@\n" +
        "0 @SFam@ FAM\n1 HUSB @SF@\n1 CHIL @S@\n",
    ),
  );
  const build = (ds: typeof FOUR, id: string) => buildCompleteTree(tr, ds.individuals.get(id)!, ds, undefined, undefined, "families");
  const tree = build(FOUR, "@R@");
  const inPanel = (n: number) => nodes(tree.panels[n - 1].tree);
  const spouse = (panel: number, id: string) => inPanel(panel).find((x) => x.partner && x.n.main?.id === id)!.n;

  it("hangs one tree from each great-grandparent couple, the father's side first", () => {
    expect(tree.panels.map((p) => p.tree.main?.id)).toEqual(["@P1@", "@P2@", "@P3@", "@P4@"]);
    expect(tree.truncated).toBe(false);
  });

  it("carries the root and their descendants in the first tree", () => {
    expect(tree.rootKey).toBe("@R@|");
    expect(inPanel(1).some((x) => !x.partner && x.n.main?.id === "@K@")).toBe(true);
  });

  it("numbers the spouses whose family is another of the trees", () => {
    expect(spouse(1, "@G2@").continuesOn).toBe(2);
    expect(spouse(1, "@M@").continuesOn).toBe(3);
    expect(spouse(2, "@G1@").continuesOn).toBe(1);
    expect(spouse(3, "@G4@").continuesOn).toBe(4);
    expect(spouse(3, "@F@").continuesOn).toBe(1);
    expect(spouse(4, "@G3@").continuesOn).toBe(3);
  });

  it("draws no tree for a family someone married into", () => {
    const drawn = new Set(tree.panels.flatMap((p) => nodes(p.tree)).map((x) => x.n.main?.id));
    expect(drawn.has("@UW@")).toBe(true);
    expect(drawn.has("@UWP@")).toBe(false);
    expect(drawn.has("@SF@")).toBe(false);
    expect(spouse(2, "@UW@").continuesOn).toBeUndefined();
    expect(spouse(1, "@S@").continuesOn).toBeUndefined();
    // Everyone but the two in-laws' fathers, each counted once.
    expect(tree.people).toBe(FOUR.individuals.size - 2);
  });

  it("starts a line that ends sooner from its last known ancestor", () => {
    // Seen from Rok's father, the lines are one generation shorter.
    expect(build(FOUR, "@F@").panels.map((p) => p.tree.main?.id)).toEqual(["@P1@", "@P2@"]);
    // The shared fixture: the father's line and the mother's, one up each.
    expect(build(DS, "@R@").panels.map((p) => p.tree.main?.id)).toEqual(["@GF@", "@MF@"]);
    const lone = dataset(wrap(indi("L", "Luka /Sam/", "M")));
    expect(build(lone, "@L@").panels).toHaveLength(1);
  });

  it("draws a couple reached down two lines once", () => {
    // Zala's parents are cousins: both descend from Peter and Polona.
    const cousins = dataset(
      wrap(
        indi("P", "Peter /Vrh/", "M", "1 FAMS @T@\n") +
          indi("Q", "Polona /Dol/", "F", "1 FAMS @T@\n") +
          indi("X", "Xaver /Vrh/", "M", "1 FAMC @T@\n1 FAMS @X1@\n") +
          indi("Y", "Yvona /Vrh/", "F", "1 FAMC @T@\n1 FAMS @Y1@\n") +
          indi("XS", "Ema /Breg/", "F", "1 FAMS @X1@\n") +
          indi("YS", "Ivo /Log/", "M", "1 FAMS @Y1@\n") +
          indi("A", "Anže /Vrh/", "M", "1 FAMC @X1@\n1 FAMS @Z1@\n") +
          indi("B", "Bara /Log/", "F", "1 FAMC @Y1@\n1 FAMS @Z1@\n") +
          indi("Z", "Zala /Vrh/", "F", "1 FAMC @Z1@\n") +
          "0 @T@ FAM\n1 HUSB @P@\n1 WIFE @Q@\n1 CHIL @X@\n1 CHIL @Y@\n" +
          "0 @X1@ FAM\n1 HUSB @X@\n1 WIFE @XS@\n1 CHIL @A@\n" +
          "0 @Y1@ FAM\n1 HUSB @YS@\n1 WIFE @Y@\n1 CHIL @B@\n" +
          "0 @Z1@ FAM\n1 HUSB @A@\n1 WIFE @B@\n1 CHIL @Z@\n",
      ),
    );
    const t = build(cousins, "@Z@");
    // Bara's father has no family above him: he is a spouse box in the one tree.
    expect(t.panels.map((p) => p.tree.main?.id)).toEqual(["@P@"]);
    const lines = t.panels.flatMap((p) => nodes(p.tree)).filter((x) => !x.partner && !x.n.repeat).map((x) => x.n.main!.id);
    expect(new Set(lines).size).toBe(lines.length);
    expect(familiesCount(cousins, "@Z@")).toBe(t.people);
  });

  it("is counted by familiesCount without building it", () => {
    expect(familiesCount(FOUR, "@R@")).toBe(tree.people);
    expect(familiesCount(FOUR, "@F@")).toBe(build(FOUR, "@F@").people);
    expect(familiesCount(DS, "@R@")).toBe(build(DS, "@R@").people);
    expect(familiesCount(DS, "@nobody@")).toBe(0);
  });
});

describe("connectedCount", () => {
  it("counts the people the uncapped chart draws", () => {
    expect(connectedCount(DS, "@R@")).toBe(buildCompleteTree(tr, DS.individuals.get("@R@")!, DS).people);
    expect(connectedCount(DS, "@nobody@")).toBe(0);
  });
});

describe("layoutComplete", () => {
  it("frames each panel apart and opens on the root", () => {
    const laid = layoutComplete(buildCompleteTree(tr, DS.individuals.get("@R@")!, DS))!;
    expect(laid.panels).toHaveLength(4);
    expect(laid.root.main?.id).toBe("@R@");
    const overlap = (a: (typeof laid.panels)[number], b: (typeof laid.panels)[number]) =>
      a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (let i = 0; i < laid.panels.length; i++)
      for (let j = i + 1; j < laid.panels.length; j++) expect(overlap(laid.panels[i], laid.panels[j])).toBe(false);
    // Every node sits inside its own panel's frame.
    laid.trees.forEach((t, i) => {
      const f = laid.panels[i];
      for (const { n } of nodes(t)) {
        const p = n as unknown as { x: number; y: number };
        expect(p.x).toBeGreaterThanOrEqual(f.x);
        expect(p.y).toBeGreaterThanOrEqual(f.y);
        expect(p.x).toBeLessThan(f.x + f.w);
        expect(p.y).toBeLessThan(f.y + f.h);
      }
    });
  });
});

describe("packSkyline", () => {
  it("fills the gap beside a tall rectangle before starting below it", () => {
    const spots = packSkyline([{ w: 100, h: 300 }, { w: 100, h: 100 }, { w: 100, h: 100 }, { w: 100, h: 100 }], 210, 10);
    expect(spots).toEqual([
      { x: 0, y: 0 },
      { x: 110, y: 0 },
      { x: 110, y: 110 },
      { x: 110, y: 220 },
    ]);
  });

  it("never overlaps, whatever the sizes", () => {
    const sizes = Array.from({ length: 40 }, (_, i) => ({ w: 50 + ((i * 37) % 200), h: 40 + ((i * 53) % 300) }));
    const spots = packSkyline(sizes, 600, 8);
    for (let i = 0; i < sizes.length; i++)
      for (let j = i + 1; j < sizes.length; j++) {
        const a = { ...spots[i], ...sizes[i] };
        const b = { ...spots[j], ...sizes[j] };
        expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      }
  });
});
