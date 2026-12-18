import { describe, expect, it } from "vitest";
import { VersionedMap } from "./versionedMap";

describe("VersionedMap", () => {
  it("its token changes with every change, and differs between maps", () => {
    const m = new VersionedMap<string, number>([["a", 1]]);
    expect(m.get("a")).toBe(1);
    const t0 = m.token();
    expect(m.token()).toBe(t0); // reading changes nothing
    m.set("b", 2);
    const t1 = m.token();
    expect(t1).not.toBe(t0);
    m.delete("b");
    expect(m.token()).not.toBe(t1);
    const t2 = m.token();
    m.clear();
    expect(m.token()).not.toBe(t2);
    expect(new VersionedMap().token()).not.toBe(new VersionedMap().token());
  });
});
