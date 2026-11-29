import { describe, expect, it } from "vitest";
import type { TreeNode } from "./personTree";
import { COMPACT_ROW_H, COMPACT_STUB, compactSegments, layoutCompact, layoutCompactBowtie } from "./compactTree";

function node(key: string, children: TreeNode[] = [], partners: TreeNode[] = []): TreeNode {
  return { key, status: "main-only", name: key, years: "", living: false, sex: "U", detail: "", children, partners } as TreeNode;
}
const lane = (laid: ReturnType<typeof layoutCompact>, key: string) =>
  laid.flat.nodes.find((n) => n.key === key)!.y / COMPACT_ROW_H;
const col = (laid: ReturnType<typeof layoutCompact>, key: string) => laid.flat.nodes.find((n) => n.key === key)!.x;
const width = (n: TreeNode) => n.key.length * 10;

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
    expect(col(laid, "x") - col(laid, "short")).toBeGreaterThan(width(node("a-much-longer-line")));
  });

  it("draws every person once, spouses included", () => {
    const tree = node("root", [node("k")], [node("w", [node("a"), node("b")])]);
    expect(layoutCompact(tree, width).flat.nodes.map((n) => n.key).sort()).toEqual(["a", "b", "k", "root", "w"]);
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
    const end = (key: string, name: string) => at(key).x + COMPACT_STUB + width(node(name));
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

describe("compactSegments", () => {
  it("joins the parts with single spaces", () => {
    expect(compactSegments({ lead: "⚭ 1726", name: "Neža Traven", rest: "(1704)", mark: "+3" }).map((s) => s.text).join(""))
      .toBe("⚭ 1726 Neža Traven (1704) +3");
    expect(compactSegments({ name: "Neža Traven", years: "1704–1760", rest: "Kranj" }).map((s) => s.text).join(""))
      .toBe("Neža Traven 1704–1760, Kranj");
  });
});
