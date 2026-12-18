import { describe, expect, it } from "vitest";
import type { GedNode } from "../types";
import { insertRecordAt, insertRecordsAt } from "./shared";

const TAGS = ["INDI", "FAM", "SOUR", "NOTE", "OBJE"];
const rec = (tag: string, xref?: string): GedNode => ({ level: 0, tag, ...(xref ? { xref } : {}), children: [] });
const shape = (records: GedNode[]) => records.map((r) => r.xref ?? r.tag);

/** A small deterministic generator, so a failure reproduces. */
function rng(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

describe("insertRecordsAt", () => {
  it("places every record where inserting them one by one, in order, would", () => {
    const rand = rng(7);
    for (let round = 0; round < 500; round++) {
      const n = Math.floor(rand() * 12);
      const base: GedNode[] = [rec("HEAD")];
      for (let i = 0; i < n; i++) base.push(rec(TAGS[Math.floor(rand() * TAGS.length)], `@X${i}@`));
      if (rand() < 0.8) base.push(rec("TRLR"));
      const k = 1 + Math.floor(rand() * 8);
      // Undo's order: ascending index, records without one last.
      const items = Array.from({ length: k }, (_, i) => ({
        tag: TAGS[Math.floor(rand() * TAGS.length)],
        xref: `@A${i}@`,
        index: rand() < 0.15 ? undefined : Math.floor(rand() * (n + 6)),
      })).sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
      const oneByOne = base.slice();
      const trlr: { at?: number } = {};
      for (const it of items) insertRecordAt(oneByOne, rec(it.tag, it.xref), it.index, trlr);
      const batch = base.slice();
      insertRecordsAt(batch, items.map((it) => ({ record: rec(it.tag, it.xref), index: it.index })));
      expect(shape(batch), `round ${round}`).toEqual(shape(oneByOne));
    }
  });

  it("puts 20,000 records back into a list of 500,000 in one pass", () => {
    const records: GedNode[] = [rec("HEAD")];
    for (let i = 0; i < 500_000; i++) records.push(rec("INDI", `@I${i}@`));
    records.push(rec("TRLR"));
    const items = Array.from({ length: 20_000 }, (_, i) => ({ record: rec("INDI", `@R${i}@`), index: 1 + i * 25 }));
    const start = performance.now();
    insertRecordsAt(records, items);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(records).toHaveLength(520_002);
    expect(records[1].xref).toBe("@R0@");
    expect(records[26].xref).toBe("@R1@");
    expect(records.at(-1)!.tag).toBe("TRLR");
  });
});
