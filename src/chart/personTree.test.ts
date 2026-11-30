import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { matchDatasets } from "../match/engine";
import {
  buildPersonTree,
  buildMatchMaps,
  countImportable,
  countImportableRelatives,
  countTreePeople,
  importableMemo,
  pruneTree,
  someTreeNode,
  treeDepth,
  type TreeMode,
  type TreeNode,
} from "./personTree";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}

/** Identity translator: tests assert on keys/states, not localized labels. */
const tr = (key: string) => key;

const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;

// A child with two parents on each side. The father's birth year differs (a
// major, key conflict), the mother only gains a birth place (a minor diff), and
// the main has an extra grandfather the incoming file lacks.
const MAIN = wrap(
  "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1900\n1 FAMC @F1@\n" +
    "0 @I2@ INDI\n1 NAME Anton /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1870\n1 FAMS @F1@\n1 FAMC @F2@\n" +
    "0 @I3@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1872\n1 FAMS @F1@\n" +
    "0 @I4@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1840\n1 FAMS @F2@\n" +
    "0 @F1@ FAM\n1 HUSB @I2@\n1 WIFE @I3@\n1 CHIL @I1@\n" +
    "0 @F2@ FAM\n1 HUSB @I4@\n1 CHIL @I2@\n",
);

const COMPARE = wrap(
  "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1900\n1 FAMC @G1@\n" +
    "0 @P2@ INDI\n1 NAME Anton /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1871\n1 FAMS @G1@\n" +
    "0 @P3@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1872\n2 PLAC Kranj\n1 FAMS @G1@\n" +
    "0 @G1@ FAM\n1 HUSB @P2@\n1 WIFE @P3@\n1 CHIL @P1@\n",
);

function find(node: TreeNode, name: string): TreeNode | undefined {
  if (node.name === name) return node;
  // Children hang off the person directly (spouseless) or off a partner (union).
  const descendants = [...node.children, ...node.partners.flatMap((p) => p.children)];
  for (const c of descendants) {
    const hit = find(c, name);
    if (hit) return hit;
  }
  return undefined;
}

describe("buildPersonTree (ancestors)", () => {
  const mainDs = dataset(MAIN);
  const compareDs = dataset(COMPARE);
  const matches = matchDatasets(mainDs, compareDs);
  const root = buildPersonTree(
    tr,
    mainDs.individuals.get("@I1@"),
    compareDs.individuals.get("@P1@"),
    mainDs,
    compareDs,
    buildMatchMaps(matches),
    "ancestors",
  )!;

  it("roots at the person and fully matches them", () => {
    expect(root.name).toBe("Janez Novak");
    expect(root.status).toBe("match");
    expect(root.children).toHaveLength(2); // father + mother
  });

  it("flags a key conflict (birth year) on the father as major", () => {
    const father = root.children.find((c) => c.sex === "M")!;
    expect(father.name).toBe("Anton Novak");
    expect(father.status).toBe("major");
    expect(father.years).toBe("1870");
  });

  it("flags a non-key difference (extra birth place) on the mother as minor", () => {
    const mother = root.children.find((c) => c.sex === "F")!;
    expect(mother.name).toBe("Marija Novak");
    expect(mother.status).toBe("minor");
    expect(mother.years).toBe("1872");
  });

  it("marks an ancestor present only in the main file", () => {
    const grandfather = find(root, "Jakob Novak")!;
    expect(grandfather.status).toBe("main-only");
  });

  it("drops the incoming side when a pairing is rejected", () => {
    const rejected = buildPersonTree(
      tr,
      mainDs.individuals.get("@I1@"),
      compareDs.individuals.get("@P1@"),
      mainDs,
      compareDs,
      buildMatchMaps(matches),
      "ancestors",
      (mainId, compareId) => mainId === "@I2@" && compareId === "@P2@",
    )!;
    const father = rejected.children.find((c) => c.sex === "M")!;
    // The rejected father keeps his main record and loses the incoming one,
    // turning the conflicted node into a clean main-only node.
    expect(father.name).toBe("Anton Novak");
    expect(father.status).toBe("main-only");
    expect(father.main?.id).toBe("@I2@");
    expect(father.incoming).toBeUndefined();
    // The main lineage above him still continues.
    expect(find(rejected, "Jakob Novak")?.status).toBe("main-only");
  });
});

describe("buildPersonTree — the full dates behind a node's years", () => {
  // The years a node writes are read off whichever side dates the person; the
  // hover that explains them has to be read off the same side, or the two
  // disagree about who was born when.
  const main = dataset(
    wrap("0 @I1@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 12 FEB 1841\n1 DEAT\n2 DATE 3 MAR 1902\n"),
  );
  const compare = dataset(
    wrap("0 @P1@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE ABT 1841\n"),
  );
  const tree = (m?: string, c?: string) =>
    buildPersonTree(
      tr,
      m ? main.individuals.get(m) : undefined,
      c ? compare.individuals.get(c) : undefined,
      main,
      compare,
      buildMatchMaps(matchDatasets(main, compare)),
      "ancestors",
    )!;

  it("writes the file's own date text for both ends", () => {
    const node = tree("@I1@", "@P1@");
    expect(node.years).toBe("1841–1902");
    expect(node.dates).toBe("12 FEB 1841 – 3 MAR 1902");
  });

  it("falls back to the incoming side, approximate date and all", () => {
    const node = tree(undefined, "@P1@");
    expect(node.years).toBe("1841");
    expect(node.dates).toBe("ABT 1841");
  });

  it("carries no dates for a person neither file dates", () => {
    const undated = dataset(wrap("0 @I9@ INDI\n1 NAME Neža /Kos/\n1 SEX F\n"));
    const node = buildPersonTree(
      tr,
      undated.individuals.get("@I9@"),
      undefined,
      undated,
      compare,
      buildMatchMaps(matchDatasets(undated, compare)),
      "ancestors",
    )!;
    expect(node.years).toBe("");
    expect(node.dates).toBeUndefined();
  });
});

describe("buildPersonTree (descendants)", () => {
  const mainDs = dataset(MAIN);
  const compareDs = dataset(COMPARE);
  const matches = matchDatasets(mainDs, compareDs);

  it("walks children downward from a parent", () => {
    const root = buildPersonTree(
      tr,
      mainDs.individuals.get("@I2@"),
      compareDs.individuals.get("@P2@"),
      mainDs,
      compareDs,
      buildMatchMaps(matches),
      "descendants",
    )!;
    expect(root.name).toBe("Anton Novak");
    const child = find(root, "Janez Novak")!;
    expect(child.status).toBe("match");
  });

  it("shows the spouse as a partner node beside the person", () => {
    const root = buildPersonTree(
      tr,
      mainDs.individuals.get("@I2@"),
      compareDs.individuals.get("@P2@"),
      mainDs,
      compareDs,
      buildMatchMaps(matches),
      "descendants",
    )!;
    expect(root.partners.map((p) => p.name)).toContain("Marija Novak");
  });

  it("hangs the union's children off the partner, not the main person", () => {
    const root = buildPersonTree(
      tr,
      mainDs.individuals.get("@I2@"),
      compareDs.individuals.get("@P2@"),
      mainDs,
      compareDs,
      buildMatchMaps(matches),
      "descendants",
    )!;
    // Anton has no spouseless children; Janez belongs to his union with Marija.
    expect(root.children).toHaveLength(0);
    const marija = root.partners.find((p) => p.name === "Marija Novak")!;
    expect(marija.children.map((c) => c.name)).toContain("Janez Novak");
  });

  it("omits partners in ancestor mode", () => {
    const root = buildPersonTree(
      tr,
      mainDs.individuals.get("@I1@"),
      compareDs.individuals.get("@P1@"),
      mainDs,
      compareDs,
      buildMatchMaps(matches),
      "ancestors",
    )!;
    expect(root.partners).toHaveLength(0);
  });
});

describe("buildPersonTree (union with no spouse on either side)", () => {
  // A father with one recorded child and no wife, in both files.
  const SOLO = (p: string, f: string) =>
    wrap(
      `0 @${p}1@ INDI\n1 NAME Janez /Bončina/\n1 SEX M\n1 BIRT\n2 DATE 1695\n1 FAMS @${f}1@\n` +
        `0 @${p}2@ INDI\n1 NAME Katarina /Bončina/\n1 SEX F\n1 BIRT\n2 DATE 1725\n1 FAMC @${f}1@\n` +
        `0 @${f}1@ FAM\n1 HUSB @${p}1@\n1 CHIL @${p}2@\n`,
    );
  const mainDs = dataset(SOLO("I", "F"));
  const compareDs = dataset(SOLO("P", "G"));
  const maps = {
    mainToCompare: new Map([["@I1@", "@P1@"], ["@I2@", "@P2@"]]),
    compareToMain: new Map([["@P1@", "@I1@"], ["@P2@", "@I2@"]]),
  };

  it("aligns the two families, so the matched child is drawn once, as a match", () => {
    const root = buildPersonTree(tr, mainDs.individuals.get("@I1@"), compareDs.individuals.get("@P1@"), mainDs, compareDs, maps, "descendants")!;
    expect(root.partners).toHaveLength(0);
    expect(root.children).toHaveLength(1);
    expect(root.children[0].main?.id).toBe("@I2@");
    expect(root.children[0].incoming?.id).toBe("@P2@");
    expect(root.children[0].status).toBe("match");
  });
});

describe("buildPersonTree (spouse the matcher never paired)", () => {
  const mainDs = dataset(MAIN);
  const compareDs = dataset(COMPARE);
  // Only the root couple's husband is a candidate — the wife is missing from the
  // match map, as happens with a genealogical-index import (only the people the
  // index itself listed become pairs).
  const maps = {
    mainToCompare: new Map([["@I2@", "@P2@"]]),
    compareToMain: new Map([["@P2@", "@I2@"]]),
  };
  const build = (ds = compareDs, m = maps) =>
    buildPersonTree(tr, mainDs.individuals.get("@I2@"), ds.individuals.get("@P2@"), mainDs, ds, m, "descendants")!;

  it("pairs the spouses by name and birth year", () => {
    const root = build();
    expect(root.partners).toHaveLength(1);
    const marija = root.partners[0];
    expect(marija.main?.id).toBe("@I3@");
    expect(marija.incoming?.id).toBe("@P3@");
    // Their union is one family, so the children pair up under it too.
    expect(marija.children.map((c) => c.status)).toEqual(["match"]);
  });

  it("leaves a different spouse as two one-sided nodes", () => {
    const other = dataset(
      COMPARE.replace("Marija /Novak/", "Terezija /Novak/").replace("2 DATE 1872\n2 PLAC Kranj", "2 DATE 1880"),
    );
    const root = build(other);
    expect(root.partners.map((p) => p.status).sort()).toEqual(["incoming-only", "main-only"]);
  });

  it("never overrides a pairing the match map already made", () => {
    // The wife is matched to someone else entirely: her incoming namesake must
    // stay a separate, incoming-only node rather than being pulled onto her.
    const claimed = {
      mainToCompare: new Map([...maps.mainToCompare, ["@I3@", "@P1@"]]),
      compareToMain: new Map([...maps.compareToMain, ["@P1@", "@I3@"]]),
    };
    const root = build(compareDs, claimed);
    expect(root.partners.map((p) => p.status).sort()).toEqual(["incoming-only", "main-only"]);
  });
});

describe("buildPersonTree (child the matcher pairs outside the family)", () => {
  const mainDs = dataset(MAIN);
  const compareDs = dataset(COMPARE);
  const build = (maps: { mainToCompare: Map<string, string>; compareToMain: Map<string, string> }) =>
    buildPersonTree(tr, mainDs.individuals.get("@I2@"), compareDs.individuals.get("@P2@"), mainDs, compareDs, maps, "descendants")!;
  const kids = (root: TreeNode) => root.partners.flatMap((p) => p.children);

  it("pairs the main child with its incoming namesake and flags the matcher's other pairing", () => {
    // Janez (main @I1@) is matched to an incoming record outside this family
    // (@P9@); his incoming twin @P1@ has no candidate. One node, not two.
    const root = build({
      mainToCompare: new Map([["@I2@", "@P2@"], ["@I3@", "@P3@"], ["@I1@", "@P9@"]]),
      compareToMain: new Map([["@P2@", "@I2@"], ["@P3@", "@I3@"], ["@P9@", "@I1@"]]),
    });
    expect(kids(root)).toHaveLength(1);
    const janez = kids(root)[0];
    expect(janez.main?.id).toBe("@I1@");
    expect(janez.incoming?.id).toBe("@P1@");
    expect(janez.matchedElsewhere).toEqual({ compareId: "@P9@", mainId: undefined });
  });

  it("flags the incoming child's pairing with a main record outside the family", () => {
    const root = build({
      mainToCompare: new Map([["@I2@", "@P2@"], ["@I3@", "@P3@"], ["@I9@", "@P1@"]]),
      compareToMain: new Map([["@P2@", "@I2@"], ["@P3@", "@I3@"], ["@P1@", "@I9@"]]),
    });
    const janez = kids(root)[0];
    expect(kids(root)).toHaveLength(1);
    expect(janez.matchedElsewhere).toEqual({ compareId: undefined, mainId: "@I9@" });
  });

  it("leaves a child paired by the match map or by likeness alone unflagged", () => {
    const byMap = build({
      mainToCompare: new Map([["@I2@", "@P2@"], ["@I1@", "@P1@"]]),
      compareToMain: new Map([["@P2@", "@I2@"], ["@P1@", "@I1@"]]),
    });
    expect(kids(byMap)[0].matchedElsewhere).toBeUndefined();
    const byLikeness = build({ mainToCompare: new Map([["@I2@", "@P2@"]]), compareToMain: new Map([["@P2@", "@I2@"]]) });
    expect(kids(byLikeness)[0].incoming?.id).toBe("@P1@");
    expect(kids(byLikeness)[0].matchedElsewhere).toBeUndefined();
  });
});

describe("buildPersonTree (pedigree collapse)", () => {
  // The root's father and mother are siblings (children of the same couple), so
  // the grandparents appear twice in the ancestor tree — once above each parent.
  const COLLAPSE = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @F1@\n" +
      "0 @I2@ INDI\n1 NAME Anton /Novak/\n1 SEX M\n1 FAMS @F1@\n1 FAMC @F2@\n" +
      "0 @I3@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 FAMS @F1@\n1 FAMC @F2@\n" +
      "0 @I4@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n1 FAMS @F2@\n" +
      "0 @I5@ INDI\n1 NAME Meta /Novak/\n1 SEX F\n1 FAMS @F2@\n" +
      "0 @F1@ FAM\n1 HUSB @I2@\n1 WIFE @I3@\n1 CHIL @I1@\n" +
      "0 @F2@ FAM\n1 HUSB @I4@\n1 WIFE @I5@\n1 CHIL @I2@\n1 CHIL @I3@\n",
  );
  const ds = dataset(COLLAPSE);
  const emptyMaps = { mainToCompare: new Map<string, string>(), compareToMain: new Map<string, string>() };

  /** Every node in the tree, partners included, in walk order. */
  function allNodes(root: TreeNode): TreeNode[] {
    const out: TreeNode[] = [];
    const walk = (n: TreeNode) => {
      out.push(n);
      n.children.forEach(walk);
      n.partners.forEach(walk);
    };
    walk(root);
    return out;
  }

  it("gives every occurrence of a repeated ancestor its own key", () => {
    const root = buildPersonTree(tr, ds.individuals.get("@I1@"), undefined, ds, ds, emptyMaps, "ancestors")!;
    const nodes = allNodes(root);
    const keys = nodes.map((n) => n.key);
    expect(new Set(keys).size).toBe(keys.length);
    // The grandparents really do occur twice — as two nodes for the same person.
    const jakob = nodes.filter((n) => n.main?.id === "@I4@");
    expect(jakob).toHaveLength(2);
    expect(jakob[0].key).not.toBe(jakob[1].key);
  });

  it("counts a repeated ancestor once", () => {
    const root = buildPersonTree(tr, ds.individuals.get("@I1@"), undefined, ds, ds, emptyMaps, "ancestors")!;
    // Father, mother, and the shared grandparents: 4 people, not 6 positions.
    expect(countTreePeople(root)).toBe(4);
    // Only the later occurrence of each grandparent is flagged as a repeat, and
    // each points at the occurrence that does carry their line.
    const nodes = allNodes(root);
    const repeats = nodes.filter((n) => n.repeat);
    expect(repeats.map((n) => n.main?.id)).toEqual(["@I4@", "@I5@"]);
    for (const r of repeats) {
      const first = nodes.find((n) => n.key === r.repeatOf)!;
      expect(first.main?.id).toBe(r.main?.id);
      expect(first.repeat).toBeUndefined();
    }
  });

  it("draws a shared ancestor in full where they stand nearest the root", () => {
    // Root @R1@: father @A1@ is a grandson of the couple @C1@+@C2@ (through
    // @B1@); mother @A2@ is their daughter. Depth-first, the father's line
    // reached them first — three generations out — and the mother's own
    // parents were cut to repeats.
    const uneven = dataset(wrap(
      "0 @R1@ INDI\n1 NAME Root /X/\n1 SEX M\n1 FAMC @F1@\n" +
        "0 @A1@ INDI\n1 NAME Oče /X/\n1 SEX M\n1 FAMS @F1@\n1 FAMC @F2@\n" +
        "0 @A2@ INDI\n1 NAME Mati /Y/\n1 SEX F\n1 FAMS @F1@\n1 FAMC @F3@\n" +
        "0 @B1@ INDI\n1 NAME Ded /X/\n1 SEX M\n1 FAMS @F2@\n1 FAMC @F3@\n" +
        "0 @C1@ INDI\n1 NAME Praded /Y/\n1 SEX M\n1 FAMS @F3@\n" +
        "0 @C2@ INDI\n1 NAME Prababica /Y/\n1 SEX F\n1 FAMS @F3@\n" +
        "0 @F1@ FAM\n1 HUSB @A1@\n1 WIFE @A2@\n1 CHIL @R1@\n" +
        "0 @F2@ FAM\n1 HUSB @B1@\n1 CHIL @A1@\n" +
        "0 @F3@ FAM\n1 HUSB @C1@\n1 WIFE @C2@\n1 CHIL @B1@\n1 CHIL @A2@\n",
    ));
    const root = buildPersonTree(tr, uneven.individuals.get("@R1@"), undefined, uneven, uneven, emptyMaps, "ancestors")!;
    const mother = root.children[1];
    expect(mother.children.map((n) => [n.main?.id, !!n.repeat])).toEqual([["@C1@", false], ["@C2@", false]]);
    const grandfather = root.children[0].children[0];
    const far = grandfather.children;
    expect(far.map((n) => [n.main?.id, !!n.repeat])).toEqual([["@C1@", true], ["@C2@", true]]);
    expect(far.map((n) => n.repeatOf)).toEqual(mother.children.map((n) => n.key));
  });

  it("keeps keys unique when a person is both spouse and child (descendants)", () => {
    // From the grandparents' view, Ana appears as a child of @F2@ and as
    // Anton's partner; the partner occurrence must not block the child's
    // expansion, and both occurrences need distinct keys.
    const root = buildPersonTree(tr, ds.individuals.get("@I4@"), undefined, ds, ds, emptyMaps, "descendants")!;
    const nodes = allNodes(root);
    const keys = nodes.map((n) => n.key);
    expect(new Set(keys).size).toBe(keys.length);
    const ana = nodes.filter((n) => n.main?.id === "@I3@");
    expect(ana.length).toBeGreaterThanOrEqual(2);
    // The grandson is still reachable (Ana's child occurrence expanded).
    expect(nodes.some((n) => n.main?.id === "@I1@")).toBe(true);
  });

  it("draws a couple's children once when both spouses descend from the root", () => {
    // Anton and Ana are both children of @F2@ and married to each other, so
    // their union is reached down each of their lines. It expands under the
    // first of them only — the shared child is not drawn (nor counted) twice.
    const root = buildPersonTree(tr, ds.individuals.get("@I4@"), undefined, ds, ds, emptyMaps, "descendants")!;
    const nodes = allNodes(root);
    expect(nodes.filter((n) => n.main?.id === "@I1@")).toHaveLength(1);
    expect(countTreePeople(root)).toBe(3); // Anton, Ana, Janez

    // The second occurrence keeps the couple and their marriage, flagged as a
    // repeat so an empty node doesn't read as a childless marriage.
    const repeats = nodes.filter((n) => n.repeat);
    expect(repeats).toHaveLength(1);
    expect(repeats[0].main?.id).toBe("@I2@"); // Anton, as Ana's partner
    expect(repeats[0].children).toHaveLength(0);

    // It points at the position that does carry them — Ana beside Anton — so
    // the marker can take the user there.
    const carrier = nodes.find((n) => n.key === repeats[0].repeatOf)!;
    expect(carrier.main?.id).toBe("@I3@");
    expect(carrier.children.map((c) => c.main?.id)).toEqual(["@I1@"]);
  });

  it("still expands a second marriage of a spouse already in the tree", () => {
    // Ana remarries outside the tree: that union is a different family and must
    // expand normally — the guard is per union, not per person.
    const remarried = dataset(
      COLLAPSE.replace("1 NAME Ana /Novak/\n1 SEX F\n1 FAMS @F1@\n", "1 NAME Ana /Novak/\n1 SEX F\n1 FAMS @F1@\n1 FAMS @F3@\n").replace(
        "0 TRLR\n",
        "0 @I6@ INDI\n1 NAME Lovro /Kos/\n1 SEX M\n1 FAMS @F3@\n" +
          "0 @I7@ INDI\n1 NAME Neza /Kos/\n1 SEX F\n1 FAMC @F3@\n" +
          "0 @F3@ FAM\n1 HUSB @I6@\n1 WIFE @I3@\n1 CHIL @I7@\n0 TRLR\n",
      ),
    );
    const root = buildPersonTree(tr, remarried.individuals.get("@I4@"), undefined, remarried, remarried, emptyMaps, "descendants")!;
    expect(allNodes(root).some((n) => n.main?.id === "@I7@")).toBe(true);
  });

  it("counts what an import would bring in exactly as the built tree does", () => {
    // The incoming file is the collapsed family; the main knows one person of
    // it, matched, with no relatives — so every relative is incoming-only, and
    // the grandparents are reached twice (ancestors) and the couple's union
    // twice (descendants).
    const main = dataset(wrap("0 @M1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n0 @M4@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n"));
    const maps = {
      mainToCompare: new Map([["@M1@", "@I1@"], ["@M4@", "@I4@"]]),
      compareToMain: new Map([["@I1@", "@M1@"], ["@I4@", "@M4@"]]),
    };
    const memo = importableMemo();
    for (const [m, c] of [["@M1@", "@I1@"], ["@M4@", "@I4@"]]) {
      for (const mode of ["ancestors", "descendants"] as const) {
        const tree = buildPersonTree(tr, main.individuals.get(m), ds.individuals.get(c), main, ds, maps, mode)!;
        const walked = countImportableRelatives(main.individuals.get(m), ds.individuals.get(c), main, ds, maps, mode, memo);
        expect(walked, `${m} ${mode}`).toBe(countImportable(tree));
      }
    }
    // Father, mother and both grandparents twice — the repeats are nodes too.
    const janez = buildPersonTree(tr, main.individuals.get("@M1@"), ds.individuals.get("@I1@"), main, ds, maps, "ancestors")!;
    expect(countImportable(janez)).toBe(6);
  });
});

describe("buildPersonTree (marriage)", () => {
  // A child and its two married parents (family records a MARR date + place).
  const MARR = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @F1@\n" +
      "0 @I2@ INDI\n1 NAME Anton /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @I3@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 FAMS @F1@\n" +
      "0 @F1@ FAM\n1 HUSB @I2@\n1 WIFE @I3@\n1 CHIL @I1@\n1 MARR\n2 DATE 12 JAN 1900\n2 PLAC Kranj, Slovenija\n",
  );
  const ds = dataset(MARR);
  const emptyMaps = { mainToCompare: new Map(), compareToMain: new Map() };

  it("attaches the parents' marriage to the child node (ancestor mode)", () => {
    const root = buildPersonTree(tr, ds.individuals.get("@I1@"), undefined, ds, ds, emptyMaps, "ancestors")!;
    expect(root.marriage).toEqual({ year: "1900", date: "12 JAN 1900", place: "Kranj", living: true });
  });

  it("attaches the union's marriage to the partner node (descendant mode)", () => {
    const root = buildPersonTree(tr, ds.individuals.get("@I2@"), undefined, ds, ds, emptyMaps, "descendants")!;
    const spouse = root.partners.find((p) => p.name === "Marija Novak")!;
    expect(spouse.marriage).toEqual({ year: "1900", date: "12 JAN 1900", place: "Kranj", living: true });
  });

  it("flags a couple only while a partner may still be living", () => {
    // Both spouses dead and long buried: the wedding is nobody's private data,
    // so the label survives the privacy switch.
    const past = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @F1@\n" +
        "0 @I2@ INDI\n1 NAME Anton /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1870\n1 DEAT\n2 DATE 1940\n1 FAMS @F1@\n" +
        "0 @I3@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1872\n1 DEAT\n2 DATE 1945\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I2@\n1 WIFE @I3@\n1 CHIL @I1@\n1 MARR\n2 DATE 12 JAN 1900\n2 PLAC Kranj, Slovenija\n",
    ));
    const root = buildPersonTree(tr, past.individuals.get("@I1@"), undefined, past, past, emptyMaps, "ancestors")!;
    expect(root.marriage).toEqual({ year: "1900", date: "12 JAN 1900", place: "Kranj" });
  });

  it("leaves marriage undefined when the family records no MARR", () => {
    const noMarr = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME A /B/\n1 SEX M\n1 FAMC @F1@\n" +
          "0 @I2@ INDI\n1 NAME C /B/\n1 SEX M\n1 FAMS @F1@\n" +
          "0 @F1@ FAM\n1 HUSB @I2@\n1 CHIL @I1@\n",
      ),
    );
    const root = buildPersonTree(tr, noMarr.individuals.get("@I1@"), undefined, noMarr, noMarr, emptyMaps, "ancestors")!;
    expect(root.marriage).toBeUndefined();
  });
});

describe("treeDepth / pruneTree", () => {
  // Four generations down one line: a couple, their son and his wife, that
  // couple's two children, and the elder one's own family.
  const FOUR_GENS = wrap(
    "0 @I1@ INDI\n1 NAME Ded /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @I2@ INDI\n1 NAME Baba /Novak/\n1 SEX F\n1 FAMS @F1@\n" +
      "0 @I3@ INDI\n1 NAME Oce /Novak/\n1 SEX M\n1 FAMC @F1@\n1 FAMS @F2@\n" +
      "0 @I4@ INDI\n1 NAME Mati /Novak/\n1 SEX F\n1 FAMS @F2@\n" +
      "0 @I5@ INDI\n1 NAME Sin /Novak/\n1 SEX M\n1 FAMC @F2@\n1 FAMS @F3@\n" +
      "0 @I6@ INDI\n1 NAME Hci /Novak/\n1 SEX F\n1 FAMC @F2@\n" +
      "0 @I7@ INDI\n1 NAME Snaha /Novak/\n1 SEX F\n1 FAMS @F3@\n" +
      "0 @I8@ INDI\n1 NAME Vnuk /Novak/\n1 SEX M\n1 FAMC @F3@\n" +
      "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n" +
      "0 @F2@ FAM\n1 HUSB @I3@\n1 WIFE @I4@\n1 CHIL @I5@\n1 CHIL @I6@\n" +
      "0 @F3@ FAM\n1 HUSB @I5@\n1 WIFE @I7@\n1 CHIL @I8@\n",
  );
  const ds = dataset(FOUR_GENS);
  const emptyMaps = { mainToCompare: new Map<string, string>(), compareToMain: new Map<string, string>() };
  const tree = (id: string, mode: TreeMode) =>
    buildPersonTree(tr, ds.individuals.get(id), undefined, ds, ds, emptyMaps, mode)!;

  it("measures the generations a tree spans", () => {
    expect(treeDepth(tree("@I1@", "descendants"))).toBe(3);
    expect(treeDepth(tree("@I8@", "ancestors"))).toBe(3);
    expect(treeDepth(tree("@I8@", "descendants"))).toBe(0);
    expect(treeDepth(undefined)).toBe(0);
  });

  it("finds a person anywhere in the tree, spouses included", () => {
    const full = tree("@I1@", "descendants");
    const is = (id: string) => (n: TreeNode) => n.main?.id === id;
    expect(someTreeNode(full, is("@I8@"))).toBe(true);
    expect(someTreeNode(full, is("@I7@"))).toBe(true);
    expect(someTreeNode(full, is("@X@"))).toBe(false);
    expect(someTreeNode(undefined, () => true)).toBe(false);
  });

  it("keeps the last drawn generation's couples and counts what it cut", () => {
    const full = tree("@I1@", "descendants");
    const cut = pruneTree(full, 1)!;
    // The son is drawn (generation 1) beside his wife, but his children aren't.
    const son = cut.partners[0].children[0];
    expect(son.main?.id).toBe("@I3@");
    expect(son.partners.map((p) => p.main?.id)).toEqual(["@I4@"]);
    expect(son.partners[0].children).toEqual([]);
    expect(son.children).toEqual([]);
    // Two grandchildren and one great-grandchild went with the cut; the spouse
    // married into that branch isn't a descendant, so she isn't counted.
    expect(son.hidden).toBe(3);
    expect(countTreePeople(cut)).toBe(1);
  });

  it("prunes ancestors the same way, from the root outwards", () => {
    const cut = pruneTree(tree("@I8@", "ancestors"), 1)!;
    expect(cut.children.map((c) => c.main?.id)).toEqual(["@I5@", "@I7@"]);
    // Father's line continues (his two parents and their two parents are cut);
    // the mother married in, so nothing hangs above her and she gets no marker.
    expect(cut.children[0].hidden).toBe(4);
    expect(cut.children[1].hidden).toBeUndefined();
  });

  it("leaves the source tree untouched and does nothing above the tree's depth", () => {
    const full = tree("@I1@", "descendants");
    pruneTree(full, 1);
    expect(countTreePeople(full)).toBe(4);
    const wide = pruneTree(full, 9)!;
    expect(countTreePeople(wide)).toBe(4);
    expect(wide.partners[0].children[0].hidden).toBeUndefined();
  });
});
