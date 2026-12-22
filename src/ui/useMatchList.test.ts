import { describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/fakeReact";
import { useMatchList } from "./useMatchList";
import { NO_FILTERS, type Candidate, type SortState } from "./matchView";
import type { MatchResult } from "../match/types";

vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import("../testing/fakeReact")) }));

const cand = (mainId: string, score: number, newCount: number): Candidate =>
  ({ mainId, compareId: `C${mainId}`, name: mainId, score, newCount }) as Candidate;
const result = (individuals: Candidate[]) => ({ individuals }) as unknown as MatchResult;
const byNew: SortState[] = [{ key: "newCount", dir: "desc" }, { key: "score", dir: "desc" }];
const decisions = new Map();

describe("useMatchList — a recount keeps the order", () => {
  const first = result([cand("A", 97, 1), cand("B", 96, 1), cand("C", 99, 0)]);
  // Confirming B took its new data in: its count drops to 0.
  const recount = result([cand("A", 97, 1), cand("B", 96, 0), cand("C", 99, 0)]);

  const render = () =>
    renderHook((p: { matches: MatchResult; sort: SortState[]; recounted: boolean }) =>
      useMatchList({ ...p, filters: NO_FILTERS, decisions, selectedId: null }),
      { matches: first, sort: byNew, recounted: false });

  it("leaves a recounted row where it stood, showing its fresh counts", () => {
    const hook = render();
    expect(hook.result.current.allSorted.map((c) => c.mainId)).toEqual(["A", "B", "C"]);
    hook.rerender({ matches: recount, sort: byNew, recounted: true });
    expect(hook.result.current.allSorted.map((c) => c.mainId)).toEqual(["A", "B", "C"]);
    expect(hook.result.current.allSorted[1].newCount).toBe(0);
  });

  it("re-sorts on the fresh counts once the sort is chosen again, or a new list arrives", () => {
    const hook = render();
    hook.rerender({ matches: recount, sort: byNew, recounted: true });
    hook.rerender({ matches: recount, sort: [...byNew], recounted: true });
    expect(hook.result.current.allSorted.map((c) => c.mainId)).toEqual(["A", "C", "B"]);
    const hook2 = render();
    hook2.rerender({ matches: recount, sort: byNew, recounted: false });
    expect(hook2.result.current.allSorted.map((c) => c.mainId)).toEqual(["A", "C", "B"]);
  });
});
