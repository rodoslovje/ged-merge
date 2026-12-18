import { describe, expect, it } from "vitest";
import { unionSize } from "./unionSize";

describe("unionSize", () => {
  it("counts each value once, as a merged set would", () => {
    const a = new Set(["@I1@", "@I2@"]);
    const b = new Set(["@F1@"]);
    const c = new Set(["@I2@", "@I3@", "@F1@"]);
    expect(unionSize(a, b, c)).toBe(new Set([...a, ...b, ...c]).size);
    expect(unionSize()).toBe(0);
    expect(unionSize(new Set(), a)).toBe(2);
  });
});
