import { describe, expect, it } from "vitest";
import type { TreeNode } from "./personTree";
import { COMPACT_ROW_H, COMPACT_STUB, compactSegments, layoutCompact, layoutCompactBowtie, layoutCompactFamilies } from "./compactTree";

function node(key: string, children: TreeNode[] = [], partners: TreeNode[] = []): TreeNode {
  return { key, status: "main-only", name: key, years: "", living: false, sex: "U", detail: "", children, partners } as TreeNode;
}
const lane = (laid: ReturnType<typeof layoutCompact>, key: string) =>
  laid.flat.nodes.find((n) => n.key === key)!.y / COMPACT_ROW_H;
const col = (laid: ReturnType<typeof layoutCompact>, key: string) => laid.flat.nodes.find((n) => n.key === key)!.x;
const width = { line: (n: TreeNode) => n.key.length * 10 };
const lineWidth = width.line;

describe("layoutCompact", () => {
  it("puts the first child on the parent's lane and a spouse on the next", () => {
    // root ⚭ wife: a, b (b has a child), c
    const tree = node("root", [], [node("wife", [node("a"), node("b", [node("b1"), node("b2")]), node("c")])]);
    const laid = layoutCompact(tree, width);
    expect(lane(laid, "root")).toBe(0);
    expect(lane(laid, "wife")).toBe(1);
    expect(lane(laid, "a")).toBe(0);
    expect(lane(laid, "b")).toBe(1);
    expect(lane(laid, "b1")).toBe(1);
    expect(lane(laid, "b2")).toBe(2);
    // An empty lane after a branch with children of its own.
    expect(lane(laid, "c")).toBe(4);
    expect(laid.height).toBe(5 * COMPACT_ROW_H + 48);
  });

  it("keeps a union's children under its spouse", () => {
    const tree = node("root", [], [node("w1", [node("a")]), node("w2", [node("b")])]);
    const laid = layoutCompact(tree, width);
    const root = laid.root;
    expect(root.partners.map((p) => p.children.map((c) => c.key))).toEqual([["a"], ["b"]]);
    // The second family hangs from the second wife's line, never above it.
    expect(lane(laid, "w2")).toBe(2);
    expect(lane(laid, "b")).toBe(2);
    expect(laid.flat.edges).toHaveLength(2);
  });

  it("sizes each column to its longest line", () => {
    const tree = node("r", [node("short", [node("x")]), node("a-much-longer-line", [node("y")])]);
    const laid = layoutCompact(tree, width);
    expect(col(laid, "short")).toBe(col(laid, "a-much-longer-line"));
    expect(col(laid, "x")).toBe(col(laid, "y"));
    expect(col(laid, "x") - col(laid, "short")).toBeGreaterThan(lineWidth(node("a-much-longer-line")));
  });

  it("draws every person once, spouses included", () => {
    const tree = node("root", [node("k")], [node("w", [node("a"), node("b")])]);
    expect(layoutCompact(tree, width).flat.nodes.map((n) => n.key).sort()).toEqual(["a", "b", "k", "root", "w"]);
  });
});

describe("layoutCompact with several spouses", () => {
  it("hangs each family from its own spouse's line", () => {
    const tree = node("root", [], [node("first", [node("a"), node("a2")]), node("second", [node("b")])]);
    const laid = layoutCompact(tree, width);
    expect(lane(laid, "first")).toBe(1);
    expect(lane(laid, "second")).toBe(2);
    // The first family starts on the person's lane, as a couple's does, and
    // its trunk rises there from the spouse's line.
    expect(lane(laid, "a")).toBe(0);
    expect(lane(laid, "a2")).toBe(1);
    // A later one is never above its spouse's line.
    expect(lane(laid, "b")).toBe(2);
    expect(laid.flat.edges.map((e) => e.id).sort()).toEqual(["first->a", "second->b"]);
    const trunk = col(laid, "a");
    const y = (l: number) => l * COMPACT_ROW_H + COMPACT_ROW_H / 2;
    expect(laid.flat.edges.find((e) => e.id === "first->a")!.d).toContain(`H${trunk} M${trunk},${y(0)} V${y(1)} `);
  });

  it("hangs a couple's children from the person, as on paper", () => {
    const laid = layoutCompact(node("root", [], [node("wife", [node("a")])]), width);
    expect(lane(laid, "a")).toBe(0);
    expect(laid.flat.edges.map((e) => e.id)).toEqual(["root->a"]);
  });
});

describe("layoutCompact notes", () => {
  const noted = (keys: string[], w = 30) => ({ ...width, note: (n: TreeNode) => (keys.includes(n.key) ? w : undefined) });
  const noteLane = (laid: ReturnType<typeof layoutCompact>, key: string) =>
    laid.notes.find((n) => n.key === key)!.y / COMPACT_ROW_H;

  it("gives a spouse's note the lane between the couple", () => {
    const tree = node("root", [], [node("w1", [node("a")]), node("w2")]);
    const laid = layoutCompact(tree, noted(["w1", "w2"]));
    expect(noteLane(laid, "w1")).toBe(1);
    expect(lane(laid, "w1")).toBe(2);
    expect(noteLane(laid, "w2")).toBe(3);
    expect(lane(laid, "w2")).toBe(4);
    expect(laid.height).toBe(5 * COMPACT_ROW_H + 48);
  });

  it("puts a parent's note in the empty lane a branch already leaves", () => {
    // Ancestors: the father has parents of his own, so a lane parts him from
    // the mother with or without the note.
    const tree = node("r", [node("father", [node("gf"), node("gm")]), node("mother")]);
    const plain = layoutCompact(tree, width);
    const laid = layoutCompact(tree, noted(["mother"]));
    expect(lane(laid, "mother")).toBe(lane(plain, "mother"));
    expect(noteLane(laid, "mother")).toBe(lane(laid, "mother") - 1);
    expect(laid.height).toBe(plain.height);
  });

  it("makes room for a note where there is none", () => {
    const laid = layoutCompact(node("r", [node("father"), node("mother")]), noted(["mother"]));
    expect(lane(laid, "father")).toBe(0);
    expect(noteLane(laid, "mother")).toBe(1);
    expect(lane(laid, "mother")).toBe(2);
  });

  it("widens the column for a note longer than its lines", () => {
    const tree = node("r", [node("a", [node("x")]), node("b")]);
    const far = (laid: ReturnType<typeof layoutCompact>) => col(laid, "x") - col(laid, "a");
    expect(far(layoutCompact(tree, noted(["b"], 200)))).toBeGreaterThan(far(layoutCompact(tree, width)));
  });
});

describe("layoutCompactBowtie", () => {
  const anc = node("root", [node("father", [node("grandfather")]), node("mother")]);
  const desc = node("root", [], [node("wife", [node("kid")])]);
  const laid = layoutCompactBowtie(anc, desc, width);
  const at = (key: string) => laid.flat.nodes.find((n) => n.key === key)!;

  it("draws the root once and prefixes the ancestors' keys", () => {
    expect(laid.flat.nodes.map((n) => n.key).sort()).toEqual(["a:father", "a:grandfather", "a:mother", "kid", "root", "wife"]);
    expect(new Set(laid.flat.edges.map((e) => e.id)).size).toBe(laid.flat.edges.length);
  });

  it("puts the ancestors left of the root, each line ending at its column's trunk", () => {
    const end = (key: string, name: string) => at(key).x + COMPACT_STUB + lineWidth(node(name));
    expect(end("a:father", "father")).toBe(end("a:mother", "mother"));
    expect(end("a:father", "father")).toBeLessThan(at("root").x);
    expect(end("a:grandfather", "grandfather")).toBeLessThan(at("a:father").x);
    expect(at("kid").x).toBeGreaterThan(at("root").x);
    expect(Math.min(...laid.flat.nodes.map((n) => n.x))).toBeGreaterThanOrEqual(-COMPACT_STUB);
  });

  it("starts both halves on the root's lane", () => {
    expect(at("root").y).toBe(0);
    expect(at("a:father").y).toBe(0);
    expect(at("kid").y).toBe(0);
  });
});

describe("layoutCompactFamilies", () => {
  // Two families: the husband's, from his grandparents down, and the wife's,
  // whose top couple is a generation younger. The wife is drawn beside her
  // husband, and her parents' tree sends a link there.
  const his = node("old", [], [node("older", [node("grandpa", [], [node("grandma", [node("uncle"), node("husband", [], [node("wife", [node("kid")])])])])])]);
  const hers = node("her-father", [], [node("her-mother", [node("her-brother-in-law")])]);
  const laid = layoutCompactFamilies(
    [{ tree: his, level: 3 }, { tree: hers, level: 2 }],
    [{ from: "her-mother", to: "wife" }],
    "kid",
    width,
  );

  it("stands the trees one below another, two lanes apart", () => {
    // The husband's family takes three lanes: uncle, husband, wife.
    expect(lane(laid, "old")).toBe(0);
    expect(lane(laid, "wife")).toBe(2);
    expect(lane(laid, "her-father")).toBe(5);
    expect(lane(laid, "her-mother")).toBe(6);
    expect(laid.height).toBe(7 * COMPACT_ROW_H + 48);
  });

  it("lines the generations up across the trees", () => {
    expect(col(laid, "old")).toBe(0);
    expect(col(laid, "her-father")).toBe(col(laid, "grandpa"));
    expect(col(laid, "her-brother-in-law")).toBe(col(laid, "husband"));
    // A column is as wide as its longest line in any tree.
    expect(col(laid, "kid")).toBe(col(laid, "husband") + COMPACT_STUB + lineWidth(node("her-brother-in-law")) + 28);
  });

  it("opens on the root", () => {
    expect(laid.root.key).toBe("kid");
  });

  it("draws a link from the line the family hangs from to the child's line", () => {
    const link = laid.flat.edges.find((e) => e.id === "her-mother->wife")!;
    const y = (key: string) => lane(laid, key) * COMPACT_ROW_H + COMPACT_ROW_H / 2;
    // The couple's children leave from the father's line, and so does the link.
    const start = col(laid, "her-father") + COMPACT_STUB + lineWidth(node("her-father")) + 3;
    expect(link.d.startsWith(`M${start},${y("her-father")} H`)).toBe(true);
    expect(link.d.endsWith(` V${y("wife")} H${col(laid, "wife") + COMPACT_STUB - 3}`)).toBe(true);
    // It carries on the trunk of the child's brothers and sisters.
    expect(link.d).toContain(` H${col(laid, "wife")} V`);
  });

  it("turns a link left of every trunk where its own would run over another family's", () => {
    // The husband is the first child now: his parents' trunk runs past his wife's line.
    const first = node("old", [], [node("older", [node("grandpa", [], [node("grandma", [node("husband", [], [node("wife")]), node("uncle")])])])]);
    const l = layoutCompactFamilies([{ tree: first, level: 3 }, { tree: hers, level: 2 }], [{ from: "her-mother", to: "wife" }], "husband", width);
    // (The trunk it then crosses cuts the path into straight pieces.)
    const turn = Number(/ L([\d.]+),/.exec(l.flat.edges.find((e) => e.id === "her-mother->wife")!.d)![1]);
    expect(turn).toBeLessThan(col(l, "wife") - 15);
    expect(turn).toBeGreaterThan(col(l, "her-father") + COMPACT_STUB + lineWidth(node("her-father")));
  });

  it("breaks a link off where it crosses another family's line", () => {
    const first = node("old", [], [node("older", [node("grandpa", [], [node("grandma", [node("husband", [], [node("wife")]), node("uncle")])])])]);
    const l = layoutCompactFamilies([{ tree: first, level: 3 }, { tree: hers, level: 2 }], [{ from: "her-mother", to: "wife" }], "husband", width);
    const d = l.flat.edges.find((e) => e.id === "her-mother->wife")!.d;
    // The trunk of the husband and his brother runs past the wife's line.
    const trunk = col(l, "wife");
    const y = lane(l, "wife") * COMPACT_ROW_H + COMPACT_ROW_H / 2;
    expect(d.endsWith(` L${trunk - 3},${y} M${trunk + 3},${y} L${trunk + COMPACT_STUB - 3},${y}`)).toBe(true);
  });
});

describe("compactSegments", () => {
  it("joins the parts with single spaces", () => {
    expect(compactSegments({ lead: "⚭ 1726", name: "Neža Traven", rest: "(1704)", mark: "+3" }).map((s) => s.text).join(""))
      .toBe("⚭ 1726 Neža Traven (1704) +3");
    expect(compactSegments({ name: "Neža Traven", years: "1704–1760", rest: "Kranj" }).map((s) => s.text).join(""))
      .toBe("Neža Traven 1704–1760, Kranj");
  });
});
