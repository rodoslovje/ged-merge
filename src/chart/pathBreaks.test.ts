import { describe, expect, it } from "vitest";
import { breakAtCrossings } from "./pathBreaks";

describe("breakAtCrossings", () => {
  it("leaves a connector that crosses nothing as it is", () => {
    const d = "M0,0 H50 V40 H90";
    expect(breakAtCrossings(d, ["M0,10 H40", "M60,0 V30"])).toBe(d);
  });

  it("breaks an elbow off either side of a line it crosses", () => {
    expect(breakAtCrossings("M0,0 H50 V40", ["M40,20 H60"])).toBe("M0,0 L50,0 L50,17 M50,23 L50,40");
  });

  it("joins the breaks of lines that stand close together", () => {
    expect(breakAtCrossings("M0,0 H40", ["M10,-5 V5", "M14,-5 V5"])).toBe("M0,0 L7,0 M17,0 L40,0");
  });

  it("does not take a line that only touches it for a crossing", () => {
    const d = "M0,0 H50 V40";
    // One ends on the connector, one leaves from its start, one runs along it.
    expect(breakAtCrossings(d, ["M20,20 H50", "M0,0 V30", "M10,0 H30"])).toBe(d);
  });

  it("counts a crossing at the corner of the other line once", () => {
    expect(breakAtCrossings("M0,10 H40", ["M20,0 V10 V20"])).toBe("M0,10 L17,10 M23,10 L40,10");
  });

  it("breaks a curve where another curve crosses it", () => {
    // Two S-curves between the same columns, one going down and one up.
    const d = breakAtCrossings("M0,0 C50,0 50,100 100,100", ["M0,100 C50,100 50,0 100,0"]);
    const pieces = d.split(" M");
    expect(pieces).toHaveLength(2);
    // They meet in the middle; the gap lies around it.
    const end = pieces[0].split(" L").pop()!.split(",").map(Number);
    const start = pieces[1].split(" L")[0].split(",").map(Number);
    expect(Math.hypot(end[0] - 50, end[1] - 50)).toBeCloseTo(3, 0);
    expect(Math.hypot(start[0] - 50, start[1] - 50)).toBeCloseTo(3, 0);
  });
});
