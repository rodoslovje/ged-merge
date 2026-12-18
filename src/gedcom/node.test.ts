import { describe, expect, it } from "vitest";
import type { GedNode } from "./types";
import {
  childrenByTag,
  childText,
  childValue,
  cloneNode,
  findByPath,
  firstChild,
  hasChild,
  recordLookup,
  sameClone,
  removeChildren,
  upsertChild,
} from "./node";

function n(tag: string, value?: string, children: GedNode[] = [], level = 1): GedNode {
  return value !== undefined ? { level, tag, value, children } : { level, tag, children };
}

function indi(): GedNode {
  return n("INDI", undefined, [
    n("NAME", "John /Smith/"),
    n("NAME", "Johnny /Smith/"),
    n("SEX", "M"),
    n("BIRT", undefined, [n("DATE", "1900", [], 2), n("PLAC", "  Springfield  ", [], 2)]),
    n("NOTE", "   "),
  ], 0);
}

describe("firstChild / childrenByTag / hasChild", () => {
  it("finds the first matching child and all of them", () => {
    const i = indi();
    expect(firstChild(i, "NAME")?.value).toBe("John /Smith/");
    expect(childrenByTag(i, "NAME").map((c) => c.value)).toEqual(["John /Smith/", "Johnny /Smith/"]);
    expect(firstChild(i, "MARR")).toBeUndefined();
    expect(childrenByTag(i, "MARR")).toEqual([]);
  });

  it("matches any tag when given a list", () => {
    const i = indi();
    expect(firstChild(i, ["DEAT", "SEX", "NAME"])?.tag).toBe("NAME");
    expect(childrenByTag(i, ["SEX", "NOTE"]).map((c) => c.tag)).toEqual(["SEX", "NOTE"]);
  });

  it("is case-sensitive (does not fold tag case)", () => {
    const i = indi();
    expect(firstChild(i, "name")).toBeUndefined();
    expect(hasChild(i, "name")).toBe(false);
  });

  it("reports presence", () => {
    const i = indi();
    expect(hasChild(i, "SEX")).toBe(true);
    expect(hasChild(i, ["FAMC", "BIRT"])).toBe(true);
    expect(hasChild(i, "FAMC")).toBe(false);
  });
});

describe("childValue / childText", () => {
  it("childValue returns the raw (untrimmed) value", () => {
    const i = indi();
    expect(childValue(firstChild(i, "BIRT")!, "PLAC")).toBe("  Springfield  ");
    expect(childValue(i, "MARR")).toBeUndefined();
  });

  it("childText trims and collapses empty to undefined", () => {
    const i = indi();
    expect(childText(firstChild(i, "BIRT")!, "PLAC")).toBe("Springfield");
    expect(childText(i, "NOTE")).toBeUndefined(); // whitespace-only
    expect(childText(i, "SEX")).toBe("M");
  });
});

describe("findByPath", () => {
  it("walks a tag chain taking the first match at each step", () => {
    const i = indi();
    expect(findByPath(i, ["BIRT", "DATE"])?.value).toBe("1900");
    expect(findByPath(i, ["BIRT", "MARR"])).toBeUndefined();
    expect(findByPath(i, [])).toBe(i);
  });
});

describe("upsertChild", () => {
  it("creates a child at the right level when absent", () => {
    const i = indi();
    const sex = upsertChild(i, "FAMC", "@F1@");
    expect(sex).toEqual({ level: 1, tag: "FAMC", value: "@F1@", children: [] });
    expect(childValue(i, "FAMC")).toBe("@F1@");
  });

  it("returns the existing child without overwriting its value", () => {
    const i = indi();
    const before = firstChild(i, "SEX")!;
    const got = upsertChild(i, "SEX", "F");
    expect(got).toBe(before);
    expect(got.value).toBe("M"); // not overwritten
    expect(childrenByTag(i, "SEX")).toHaveLength(1);
  });
});

describe("removeChildren", () => {
  it("removes all matching children and returns the count", () => {
    const i = indi();
    expect(removeChildren(i, "NAME")).toBe(2);
    expect(hasChild(i, "NAME")).toBe(false);
    expect(removeChildren(i, "NAME")).toBe(0);
  });

  it("removes across a tag list", () => {
    const i = indi();
    expect(removeChildren(i, ["SEX", "NOTE"])).toBe(2);
    expect(i.children.map((c) => c.tag)).toEqual(["NAME", "NAME", "BIRT"]);
  });
});

describe("cloneNode", () => {
  it("deep-clones without aliasing", () => {
    const i = indi();
    const c = cloneNode(i);
    expect(c).toEqual(i);
    c.children[0].value = "changed";
    expect(firstChild(i, "NAME")?.value).toBe("John /Smith/");
  });

  it("preserves the auditStamp marker and verbatim lines", () => {
    // The merge stamps CHAN/CREA on a *clone* of the edit-marked main, so a
    // clone that dropped the marker would lose event-level audit stamps in a
    // combined edit+merge save.
    const i = indi();
    firstChild(i, "BIRT")!.auditStamp = "changed";
    i.children.push({ level: 1, tag: "", children: [], verbatim: "1GARBLED line" });
    const c = cloneNode(i);
    expect(firstChild(c, "BIRT")?.auditStamp).toBe("changed");
    expect(c.children.at(-1)?.verbatim).toBe("1GARBLED line");
  });

  it("carries the source's CONC positions, so undo keeps the file's wrapping", () => {
    const i = indi();
    const name = firstChild(i, "NAME")!;
    name.conc = { at: [4], of: name.value! };
    const c = cloneNode(i);
    const cloned = firstChild(c, "NAME")!;
    expect(cloned.conc).toEqual({ at: [4], of: name.value });
    // A copy, not the same array — editing one record must not re-wrap another.
    cloned.conc!.at.push(9);
    expect(name.conc!.at).toEqual([4]);
  });
});

describe("recordLookup", () => {
  const rec = (xref: string | undefined, tag = "NOTE"): GedNode => ({ level: 0, tag, ...(xref ? { xref } : {}), children: [] });

  it("finds records by xref, through its scans and through its index alike", () => {
    const records = [rec(undefined, "HEAD"), ...Array.from({ length: 20 }, (_, i) => rec(`@N${i}@`)), rec(undefined, "TRLR")];
    const find = recordLookup(records);
    // More lookups than it scans for, so the later ones come from the index.
    for (let i = 0; i < 20; i++) expect(find(`@N${i}@`)).toBe(records[i + 1]);
    expect(find("@N99@")).toBeUndefined();
  });

  it("answers with the first record under a doubled xref, as a scan does", () => {
    const first = rec("@N1@");
    const records = [first, rec("@N1@")];
    const find = recordLookup(records);
    for (let i = 0; i < 8; i++) expect(find("@N1@")).toBe(first);
  });
});

describe("sameClone", () => {
  const tree = (): GedNode => ({
    level: 0, xref: "@S1@", tag: "SOUR", children: [
      { level: 1, tag: "TITL", value: "Register", children: [], conc: { at: [3], of: "Register" } },
      { level: 1, tag: "_UPD", value: "x", children: [], upgradedFrom: { tag: "UPD" } as GedNode["upgradedFrom"] },
    ],
  });
  it("agrees with comparing serialized clones", () => {
    const a = tree();
    const variants: ((n: GedNode) => void)[] = [
      () => {},
      (n) => { n.children[0].value = "Other"; },
      (n) => { n.children[0].conc = { at: [4], of: "Register" }; },
      (n) => { n.children[1].upgradedFrom = undefined; },
      (n) => { n.children[0].spaced = true; },
      (n) => { n.children[0].auditStamp = "changed"; },
      (n) => { n.children.pop(); },
      (n) => { n.children[1].level = 2; },
    ];
    for (const change of variants) {
      const b = tree();
      change(b);
      const viaJson = JSON.stringify(cloneNode(a)) === JSON.stringify(cloneNode(b));
      expect(sameClone(cloneNode(a), b)).toBe(viaJson);
    }
  });
});
