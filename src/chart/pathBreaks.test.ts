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

  it("does not break a connector that turns off a line it ran along", () => {
    // A child's connector leaves its parents along the stem its brothers and
    // sisters share, and turns off before the stem does.
    const d = "M0,50 H10 V0 H40";
    expect(breakAtCrossings(d, ["M0,50 H20 V80 H40"])).toBe(d);
    // Nor one that a line's corner only touches.
    expect(breakAtCrossings("M0,0 V40", ["M10,10 H0 H10"])).toBe("M0,0 V40");
  });

  it("counts a crossing at the corner of the other line once", () => {
    expect(breakAtCrossings("M0,10 H40", ["M20,0 V10 V20"])).toBe("M0,10 L17,10 M23,10 L40,10");
  });

  it("breaks a curve where another curve crosses it", () => {
    // Two S-curves between the same columns, one going down and one up.
    const d = breakAtCrossings("M0,0 C50,0 50,100 100,100", ["M0,100 C50,100 50,0 100,0"]);
    const pieces = d.split(" M");
    expect(pieces).toHaveLength(2);
    // They meet in the middle, at a slant: the break is longer than across a
    // line met square, and as long on either side.
    const end = pieces[0].split(" L").pop()!.split(",").map(Number);
    const start = pieces[1].split(" L")[0].split(",").map(Number);
    const before = Math.hypot(end[0] - 50, end[1] - 50);
    expect(before).toBeGreaterThan(3);
    expect(before).toBeLessThan(6);
    expect(Math.hypot(start[0] - 50, start[1] - 50)).toBeCloseTo(before, 0);
  });

  it("breaks off longer where the crossing is shallow, to stand as clear of the line", () => {
    // A line 1 in 10 off the connector's own direction.
    const d = breakAtCrossings("M0,0 H200", ["M50,-5 L150,5"]);
    const [x1, x2] = [Number(/L([\d.]+),0 M/.exec(d)![1]), Number(/ M([\d.]+),0/.exec(d)![1])];
    expect(100 - x1).toBeCloseTo(30.1, 0);
    expect(x2 - 100).toBeCloseTo(30.1, 0);
  });

  it("caps the break of a crossing that is all but parallel", () => {
    const d = breakAtCrossings("M0,0 H400", ["M0,-1 L400,1"]);
    expect(d).toBe("M0,0 L164,0 M236,0 L400,0");
  });

  it("breaks link after link against one growing list as against a fresh one", () => {
    // Charts break each link against the lines drawn so far, kept in one list
    // whose lines are parsed once: the answers must not depend on that.
    const grown: string[] = ["M0,50 H400", "M200,0 V400", "M0,0 C100,100 300,100 400,0"];
    for (let i = 0; i < 12; i++) {
      const d = `M${10 + i * 30},${20 + i * 25} H${380 - i * 7} V${390 - i * 11}`;
      const fresh = breakAtCrossings(d, [...grown]);
      expect(breakAtCrossings(d, grown)).toBe(fresh);
      grown.push(fresh);
    }
  });
});
