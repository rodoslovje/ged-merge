import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { CALLOUT, framePins, layoutCallouts, mapFlags, mapRegions, nearestFirst, residencePins, type MapPin } from "./mapPins";

const resi = (year: number | undefined, place: string, lat?: string, lon?: string) => [
  "1 RESI", ...(year ? [`2 DATE ${year}`] : []), `2 PLAC ${place}`,
  ...(lat && lon ? ["3 MAP", `4 LATI ${lat}`, `4 LONG ${lon}`] : []),
];

const ds = buildDataset(parseGedcom(new TextEncoder().encode([
  "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
  // Moved from Kranj to Ljubljana: the later residence counts.
  "0 @I1@ INDI", "1 NAME Ana /Novak/", ...resi(2010, "Kranj, Slovenija", "N46.2389", "E14.3556"), ...resi(2020, "Ljubljana, Slovenija", "N46.0511", "E14.5051"),
  "0 @I2@ INDI", "1 NAME Marko /Horvat/", ...resi(2020, "Ljubljana, Slovenija", "N46.0511", "E14.5051"),
  "0 @I3@ INDI", "1 NAME Luka /Novak/", ...resi(2015, "Maribor, Slovenija", "N46.5547", "E15.6459"),
  // The last residence has no coordinates: the one before it that has stands.
  "0 @I4@ INDI", "1 NAME Tim /Novak/", ...resi(2012, "Koper, Slovenija", "N45.5481", "E13.7302"), ...resi(2022, "Nekje"),
  // Born into a dated home, living at an undated one: the undated is the present.
  "0 @I6@ INDI", "1 NAME Danaja /Novak/", ...resi(1996, "Radovljica, Slovenija", "N46.3444", "E14.1744"), ...resi(undefined, "Mlaka pri Kranju, Slovenija", "N46.2700", "E14.3400"),
  // No residence with coordinates: the birth place stands in.
  "0 @I5@ INDI", "1 NAME Eva /Horvat/", "1 BIRT", "2 PLAC Celje, Slovenija", "3 MAP", "4 LATI N46.2309", "4 LONG E15.2604",
  // Neither a residence nor a birth place with coordinates.
  "0 @I7@ INDI", "1 NAME Rok /Horvat/", "1 BIRT", "2 PLAC Nekje",
  "0 TRLR", "",
].join("\n")).buffer));

describe("residencePins", () => {
  const pins = residencePins(ds, ["@I1@", "@I2@", "@I3@", "@I4@", "@I5@", "@I7@", "@I1@"]);

  it("gathers the people of one place under one pin, the fullest first", () => {
    expect(pins[0]).toMatchObject({ place: "Ljubljana", ids: ["@I1@", "@I2@"] });
    expect(pins.map((p) => p.place).sort()).toEqual(["Celje", "Koper", "Ljubljana", "Maribor"]);
  });

  it("takes the residence without a date for the present one", () => {
    expect(residencePins(ds, ["@I6@"]).map((p) => p.place)).toEqual(["Mlaka pri Kranju"]);
  });

  it("goes by the last residence that carries coordinates, else by the birth place", () => {
    expect(pins.find((p) => p.ids.includes("@I5@"))?.place).toBe("Celje");
    expect(pins.some((p) => p.ids.includes("@I7@"))).toBe(false);
    expect(pins.find((p) => p.ids.includes("@I4@"))?.place).toBe("Koper");
  });

  it("goes by the birth place alone when asked where the family was born", () => {
    const born = residencePins(ds, ["@I1@", "@I4@", "@I5@", "@I7@"], "birth");
    expect(born.map((p) => [p.place, p.ids])).toEqual([["Celje", ["@I5@"]]]);
  });
});

describe("mapFlags", () => {
  const pins = residencePins(ds, ["@I1@", "@I2@", "@I3@", "@I4@"]);

  it("gives places apart a flag each", () => {
    const flags = mapFlags(pins, [{ x: 0.5, y: 0.5 }, { x: 0.9, y: 0.2 }, { x: 0.1, y: 0.8 }], 1.5);
    expect(flags.map((f) => f.place)).toEqual(pins.map((p) => p.place));
  });

  it("keeps places that would stand on each other apart, each under its own name", () => {
    const flags = mapFlags(pins, [{ x: 0.5, y: 0.5 }, { x: 0.52, y: 0.51 }, { x: 0.1, y: 0.8 }], 1.5);
    expect(flags.map((f) => f.place)).toEqual(pins.map((p) => p.place));
  });

  it("lets touching places of one municipality share a flag under its name", () => {
    const pin = (place: string, area: string | undefined, ids: string[], ranks: number[]): MapPin => ({ coord: { lat: 46, lon: 14 }, place, area, ids, ranks });
    const near = [{ x: 0.5, y: 0.5 }, { x: 0.51, y: 0.5 }, { x: 0.52, y: 0.5 }, { x: 0.9, y: 0.9 }, { x: 0.6, y: 0.6 }, { x: 0.61, y: 0.6 }];
    const flags = mapFlags([
      pin("Kokrica", "Kranj", ["a", "b"], [2, 3]),
      pin("Zgornje Bitnje", "Kranj", ["c"], [1]),
      // A neighbour of another municipality, and a village of the first too far to touch.
      pin("Šenčur", "Šenčur", ["d"], [4]),
      pin("Žabnica", "Kranj", ["e"], [5]),
      // Two more of the first that touch each other further off: the same flag, not a second "Kranj".
      pin("Britof", "Kranj", ["f"], [6]),
      pin("Predoslje", "Kranj", ["g"], [7]),
    ], near, 1.5);
    // The people of the crowded villages, in the order they were given in.
    expect(flags.map((f) => [f.place, f.ids])).toEqual([["Kranj", ["c", "a", "b", "f", "g"]], ["Šenčur", ["d"]], ["Žabnica", ["e"]]]);
    // One place drawn at two spots that touch keeps its own name.
    expect(mapFlags([pin("Kokrica", "Kranj", ["a"], [1]), pin("Kokrica", "Kranj", ["b"], [2])], near, 1.5).map((f) => f.place)).toEqual(["Kokrica"]);
  });

  it("reads the municipality from a place of three parts or more", () => {
    const three = buildDataset(parseGedcom(new TextEncoder().encode([
      "0 HEAD", "1 CHAR UTF-8",
      "0 @I1@ INDI", "1 BIRT", "2 PLAC Kokrica, Kranj, Slovenia", "3 MAP", "4 LATI N46.26", "4 LONG E14.35",
      "0 @I2@ INDI", "1 BIRT", "2 PLAC Windsor, Canada", "3 MAP", "4 LATI N42.31", "4 LONG W83.03",
      "0 TRLR", "",
    ].join("\n")).buffer));
    expect(residencePins(three, ["@I1@", "@I2@"]).map((p) => [p.place, p.area])).toEqual([["Kokrica", "Kranj"], ["Windsor", undefined]]);
  });
});

describe("framePins", () => {
  const pin = (place: string, lat: number, lon: number, people: number): MapPin =>
    ({ place, coord: { lat, lon }, ids: Array.from({ length: people }, (_, i) => `${place}${i}`), ranks: [] });
  const home = [pin("Kranj", 46.24, 14.36, 40), pin("Ljubljana", 46.05, 14.51, 30), pin("Maribor", 46.55, 15.65, 10)];

  it("leaves a lone place overseas off the map", () => {
    const { on, away } = framePins([...home, pin("Windsor", 42.3, -83.0, 1)]);
    expect(on.map((p) => p.place)).toEqual(["Kranj", "Ljubljana", "Maribor"]);
    expect(away.map((p) => p.place)).toEqual(["Windsor"]);
  });

  it("keeps a place that lies about as near as the rest", () => {
    const { on, away } = framePins([...home, pin("Koper", 45.55, 13.73, 1)]);
    expect(on).toHaveLength(4);
    expect(away).toEqual([]);
  });

  it("frames the larger half of a family split between two countries", () => {
    const { on, away } = framePins([pin("Kranj", 46.24, 14.36, 6), pin("Windsor", 42.3, -83.0, 5)]);
    expect(on.map((p) => p.place)).toEqual(["Kranj"]);
    expect(away.map((p) => p.place)).toEqual(["Windsor"]);
  });
});

describe("layoutCallouts", () => {
  const flag = (place: string, x: number, y: number, people = 1) =>
    ({ place, x, y, ids: Array.from({ length: people }, (_, i) => `${place}${i}`) });
  const byPlace = (list: ReturnType<typeof layoutCallouts>) => Object.fromEntries(list.map((c) => [c.place, c]));

  it("puts a box on the side its place is nearer, beside it", () => {
    const c = byPlace(layoutCallouts([flag("West", 0.3, 0.5), flag("East", 0.7, 0.2)], 40, 30));
    expect(c.West.side).toBe("left");
    expect(c.East.side).toBe("right");
    expect(c.East.top).toBeLessThan(c.West.top);
  });

  it("pushes boxes of one side apart, and keeps them on the map", () => {
    const list = layoutCallouts([flag("A", 0.3, 0.5, 3), flag("B", 0.35, 0.5, 3), flag("C", 0.3, 0.99, 3)], 40, 30, 1);
    const left = list.sort((a, b) => a.top - b.top);
    for (let i = 1; i < left.length; i++) expect((left[i].top - left[i - 1].top) * 30).toBeGreaterThanOrEqual(4 * CALLOUT.line + CALLOUT.pad);
    expect(left[2].top * 30 + 4 * CALLOUT.line + CALLOUT.pad).toBeLessThanOrEqual(29);
  });

  it("writes out fewer names when a side has more boxes than room", () => {
    const many = Array.from({ length: 12 }, (_, i) => flag(`P${i}`, 0.3, i / 12, 6));
    expect(layoutCallouts(many, 40, 80)[0].names).toBe(CALLOUT.names);
    expect(layoutCallouts(many, 40, 20)[0].names).toBeLessThan(2);
    // Asked for the places alone, no box writes a name out, whatever the room.
    expect(layoutCallouts(many, 40, 80, 0, 0.5, false, 0)[0].names).toBe(0);
  });

  it("hands a crowded side's places to the other before it drops names", () => {
    // Twelve places west of the middle: one column holds them only without
    // names, the two together with three each.
    const west = Array.from({ length: 12 }, (_, i) => flag(`P${i}`, 0.2 + i * 0.02, i / 12, 6));
    const list = layoutCallouts(west, 40, 30);
    const right = list.filter((c) => c.side === "right");
    expect(right.length).toBeGreaterThan(0);
    expect(Math.min(...list.map((c) => c.names))).toBeGreaterThanOrEqual(2);
    // The ones handed over are those nearest the middle.
    expect(Math.min(...right.map((c) => c.x))).toBeGreaterThan(Math.max(...list.filter((c) => c.side === "left").map((c) => c.x)));
    // One column, as on a narrow map, cannot: the names go.
    expect(layoutCallouts(west, 40, 30, 0, 0.5, true)[0].names).toBe(0);
  });

  it("lets a side with room write out more names than a crowded one", () => {
    const list = layoutCallouts([...Array.from({ length: 8 }, (_, i) => flag(`W${i}`, 0.1 + i * 0.01, i / 8, 6)), flag("East", 0.9, 0.5, 6)], 40, 30);
    const east = list.find((c) => c.place === "East")!;
    expect(east.names).toBeGreaterThan(Math.min(...list.map((c) => c.names)));
  });

  it("lets two neighbours change places rather than cross their lines", () => {
    // A coast and its hinterland: places at one height but far apart across
    // the map, with boxes pushed well below them by the ones above.
    const W = 40, H = 30;
    const flags = [flag("Top", 0.3, 0.3, 4), flag("Mid", 0.32, 0.34, 4), flag("Inland", 0.46, 0.4), flag("Coast", 0.25, 0.42), flag("South", 0.4, 0.44)];
    const list = layoutCallouts(flags, W, H);
    const inner = 0.5 + CALLOUT.width;
    const turn = (p: number[], q: number[], r: number[]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    const line = (c: (typeof list)[number]) => [[c.x * W, c.y * H], [inner, c.tie * H]];
    for (const a of list) {
      for (const b of list) {
        if (a === b) continue;
        const [p, q] = line(a);
        const [r, s] = line(b);
        expect(turn(p, q, r) !== turn(p, q, s) && turn(r, s, p) !== turn(r, s, q), `${a.place} × ${b.place}`).toBe(false);
      }
    }
  });
});

describe("nearestFirst", () => {
  // I4 ⚭ I5 (grandparents) → I2 ⚭ I3 → I1 (recipient) ⚭ I9 → I8; I6 (uncle) ⚭ I11 → I7 (cousin) → I10.
  const family = buildDataset(parseGedcom(new TextEncoder().encode(
    readFileSync(new URL("../__fixtures__/calendar-family.ged", import.meta.url), "utf-8"),
  ).buffer));

  it("orders people by the steps of kinship to the recipient, a partner after their relative", () => {
    const order = nearestFirst(family, "@I1@", ["@I10@", "@I7@", "@I11@", "@I6@", "@I8@", "@I9@", "@I3@", "@I1@"]);
    expect(order).toEqual(["@I1@", "@I9@", "@I8@", "@I3@", "@I6@", "@I11@", "@I7@", "@I10@"]);
  });
});

describe("mapRegions", () => {
  const pin = (place: string, lat: number, lon: number, people: number): MapPin =>
    ({ place, coord: { lat, lon }, ids: Array.from({ length: people }, (_, i) => `${place}${i}`), ranks: [] });

  it("gives a branch overseas a map of its own, the most peopled region first", () => {
    const { regions, away } = mapRegions([
      pin("Windsor", 42.3, -83.0, 3), pin("Toronto", 43.65, -79.38, 2),
      pin("Kranj", 46.24, 14.36, 40), pin("Ljubljana", 46.05, 14.51, 30),
    ]);
    expect(regions.map((r) => r.map((p) => p.place))).toEqual([["Kranj", "Ljubljana"], ["Windsor", "Toronto"]]);
    expect(away).toEqual([]);
  });

  it("names whoever lives beyond the third region", () => {
    const { regions, away } = mapRegions([
      pin("Kranj", 46.24, 14.36, 40), pin("Windsor", 42.3, -83.0, 3), pin("Melbourne", -37.8, 144.96, 2), pin("Altea", 38.6, -0.05, 1),
    ]);
    expect(regions).toHaveLength(3);
    expect(away.map((p) => p.place)).toHaveLength(1);
  });

  it("gives a far-off region a map only where a blood relative lives", () => {
    const pins = [pin("Kranj", 46.24, 14.36, 40), pin("La Châtre", 46.58, 1.99, 1), pin("Wrocław", 51.1, 17.03, 1)];
    const none = new Set<string>();
    const { regions, away } = mapRegions(pins, 3, { blood: new Set(["Kranj0", "Wrocław0"]), descendants: none });
    expect(regions.map((r) => r.map((p) => p.place))).toEqual([["Kranj"], ["Wrocław"]]);
    expect(away.map((p) => p.place)).toEqual(["La Châtre"]);
    // The first region is the family's home whoever lives there.
    expect(mapRegions(pins, 3, { blood: none, descendants: none }).regions.map((r) => r[0].place)).toEqual(["Kranj"]);
    // With room for one far-off map, a descendant's region comes before a fuller one of other relatives.
    const far = [pin("Kranj", 46.24, 14.36, 40), pin("Windsor", 42.3, -83.0, 5), pin("Melbourne", -37.8, 144.96, 1)];
    const blood = new Set(["Windsor0", "Melbourne0"]);
    expect(mapRegions(far, 2, { blood, descendants: none }).regions[1][0].place).toBe("Windsor");
    expect(mapRegions(far, 2, { blood, descendants: new Set(["Melbourne0"]) }).regions[1][0].place).toBe("Melbourne");
  });
});
