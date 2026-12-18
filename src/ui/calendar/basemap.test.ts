import { describe, expect, it } from "vitest";
import { keepRecent } from "./basemap";

describe("keepRecent", () => {
  it("lets go of the entries set longest ago, past the number kept", () => {
    const cache = new Map([["a", 1], ["b", 2], ["c", 3]]);
    // "a" asked for again: moved to the back, as renderBasemap does.
    cache.delete("a");
    cache.set("a", 1);
    const released: number[] = [];
    keepRecent(cache, 2, (v) => released.push(v));
    expect([...cache.keys()]).toEqual(["c", "a"]);
    expect(released).toEqual([2]);
    keepRecent(cache, 2, (v) => released.push(v));
    expect(released).toEqual([2]);
  });
});
