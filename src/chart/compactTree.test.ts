import { describe, expect, it } from "vitest";
import type { TreeNode } from "./personTree";
import { COMPACT_ROW_H, compactSegments, layoutCompact } from "./compactTree";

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

describe("compactSegments", () => {
  it("joins the parts with single spaces", () => {
    expect(compactSegments({ lead: "⚭ 1726", name: "Neža Traven", rest: "(1704)", mark: "+3" }).map((s) => s.text).join(""))
      .toBe("⚭ 1726 Neža Traven (1704) +3");
  });
});
