import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { rebuildIndividual, removeIndividual } from "../gedcom/edit";
import type { GedEvent, Individual, PersonName } from "../gedcom/types";
import type { MatchDecisionStatus } from "../review/types";
import {
  buildSearchRows,
  updateSearchRows,
  startSearchIndex,
  nameCollator,
  searchPeople,
  hasActiveFilters,
  matchesQuery,
  matchesTerms,
  queryTerms,
  NO_FILTERS,
  MAX_RESULTS,
  type FilterContext,
  type GlobalFilters,
} from "./globalSearch";

let seq = 0;
const indi = (names: PersonName[], events: Individual["events"] = [], extra: Partial<Individual> = {}): Individual => ({
  id: `@I${++seq}@`,
  names,
  sex: "U",
  events,
  childOf: [],
  spouseOf: [],
  raw: { level: 0, tag: "INDI", children: [] },
  ...extra,
});

const birth = (year: number, place?: string): GedEvent => ({
  tag: "BIRT",
  date: { raw: String(year), qualifier: "exact", year },
  ...(place ? { place: { raw: place, parts: place.split(", ") } } : {}),
});
const death = (year: number): GedEvent => ({ tag: "DEAT", date: { raw: String(year), qualifier: "exact", year } });

const nameOf = (i: Individual) => i.names[0]?.full ?? "";
const toMap = (list: Individual[]) => new Map(list.map((i) => [i.id, i]));
const noCtx: FilterContext = { isEdited: () => false, decisionOf: () => undefined, kinshipHops: () => undefined, fullText: () => "" };
const filters = (over: Partial<GlobalFilters> = {}): GlobalFilters => ({ ...NO_FILTERS, ...over });

describe("buildSearchRows", () => {
  it("projects name, lifespan, birth year, place, and attachment flags", () => {
    const p = indi(
      [{ full: "Marija Kovačič", given: "Marija", surname: "Kovačič" }],
      [birth(1841, "Šentvid, Kranj"), death(1902)],
      { sex: "F", links: ["https://example.org"], notes: ["a note"] },
    );
    const [row] = buildSearchRows(toMap([p]), nameOf);
    expect(row.name).toBe("Marija Kovačič");
    expect(row.span).toBe("1841–1902");
    expect(row.birthYear).toBe(1841);
    expect(row.sex).toBe("F");
    // placeText is diacritic-folded (accent-blind haystack), so "Šentvid" → "sentvid".
    expect(row.placeText).toContain("sentvid");
    expect(row.hasLinks).toBe(true);
    expect(row.hasNotes).toBe(true);
    expect(row.hasSources).toBe(false);
  });

  it("is searched by the name on show as well as the names recorded", () => {
    const p = indi([{ full: "Cvetka Jekovec", given: "Cvetka", surname: "Jekovec" }], [birth(1950)]);
    const withMarried = (i: Individual) => `${i.names[0].full} (Renko)`;
    const rows = buildSearchRows(toMap([p]), withMarried);
    expect(searchPeople(rows, "cvetka renko", filters(), noCtx).map((r) => r.id)).toEqual([p.id]);
    expect(searchPeople(rows, "jekov 1950", filters(), noCtx).map((r) => r.id)).toEqual([p.id]);
  });

  it("sorts rows by display name", () => {
    const rows = buildSearchRows(
      toMap([indi([{ full: "Zora" }]), indi([{ full: "Ana" }]), indi([{ full: "Marko" }])]),
      nameOf,
    );
    expect(rows.map((r) => r.name)).toEqual(["Ana", "Marko", "Zora"]);
  });

  it("orders namesakes by birth date, then death year, undated last", () => {
    const rows = buildSearchRows(
      toMap([
        indi([{ full: "Ana Simonič" }]),
        indi([{ full: "Ana Simonič" }], [death(1879)]),
        indi([{ full: "Ana Simonič" }], [birth(1888)]),
        indi(
          [{ full: "Ana Simonič" }],
          [{ tag: "BIRT", date: { raw: "3 MAR 1888", qualifier: "exact", year: 1888, month: 3, day: 3 } }],
        ),
      ]),
      nameOf,
    );
    expect(rows.map((r) => r.span)).toEqual(["1888", "1888", "–1879", ""]);
    // Same birth year: the dated-to-the-day record follows the year-only one.
    expect(rows[1].birthKey).toBeGreaterThan(rows[0].birthKey);
  });
});

describe("buildSearchRows — research notes", () => {
  it("puts the research notes filed under a person and their events in the note text", () => {
    const line = (level: number, tag: string, value?: string, children: Individual["raw"][] = []) => ({ level, tag, value, children });
    const raw = {
      ...line(0, "INDI", undefined, [
        line(1, "DEAT", undefined, [line(2, "_RESEARCH", "@RN2@")]),
        line(1, "_RESEARCH", "@RN1@"),
      ]),
      xref: "@I900@",
    };
    const note = (xref: string, text: string) => ({ ...line(0, "_RESEARCH", undefined, [line(1, "NOTE", text)]), xref });
    const records = [raw, note("@RN1@", "Where did the family come from?"), note("@RN2@", "Check the passenger lists"), note("@RN3@", "Someone else's")];
    const p = indi([{ full: "Franc Novak", given: "Franc", surname: "Novak" }], [], { raw });
    const [row] = buildSearchRows(toMap([p]), nameOf, records);
    expect(row.noteText).toContain("where did the family come from?");
    expect(row.noteText).toContain("passenger lists");
    expect(row.noteText).not.toContain("someone else");
    // Without the record list there is nothing to read them from.
    expect(buildSearchRows(toMap([p]), nameOf)[0].noteText).toBe("");
  });
});

describe("startSearchIndex", () => {
  it("reaches the one-shot result in slices, reporting progress on the way", () => {
    const people = toMap(
      Array.from({ length: 600 }, (_, i) => indi([{ full: `Person ${(i * 7919) % 600}` }], [birth(1800 + (i % 90))])),
    );
    const expected = buildSearchRows(people, nameOf);
    const build = startSearchIndex(people, nameOf);
    expect(build.rows).toEqual([]);
    const seen: number[] = [];
    let steps = 0;
    while (!build.step(0)) {
      seen.push(build.progress);
      steps++;
    }
    expect(steps).toBeGreaterThan(1);
    expect(seen.every((p, i) => p >= 0 && p <= 1 && (i === 0 || p >= seen[i - 1]))).toBe(true);
    expect(build.progress).toBe(1);
    expect(build.rows).toEqual(expected);
  });

  it("sorts a crowd of namesakes and near-namesakes in the collator's order", () => {
    // Well over the bucket limit sharing "ma…": the build has to split the
    // bucket by longer prefixes, and the 2500 identical names cannot be split
    // at all — both paths must still end in the plain sorted order.
    const list: Individual[] = [];
    for (let i = 0; i < 2500; i++) list.push(indi([{ full: "Marija Novak" }], [birth(1700 + (i % 200))]));
    for (let i = 0; i < 2500; i++) {
      const surname = ["Novak", "Kovac", "Mali", "Zupan", "Kos"][i % 5];
      list.push(indi([{ full: `Ma${"rtijk"[i % 6]}${"aeiou"[i % 5]} ${surname}` }], i % 3 ? [birth(1800 + (i % 50))] : []));
    }
    const rows = buildSearchRows(toMap(list), nameOf);
    const plain = [...rows].sort(
      (a, b) =>
        nameCollator.compare(a.name, b.name) ||
        a.birthKey - b.birthKey ||
        a.deathKey - b.deathKey ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    expect(rows.map((r) => r.id)).toEqual(plain.map((r) => r.id));
  });
});

describe("searchPeople — query", () => {
  const rows = buildSearchRows(
    toMap([
      indi([{ full: "Marija Kovačič", given: "Marija", surname: "Kovačič" }], [birth(1841)]),
      indi([{ full: "Marko Novak", given: "Marko", surname: "Novak" }], [birth(1870)]),
    ]),
    nameOf,
  );

  it("returns all rows for an empty query and no facets", () => {
    expect(searchPeople(rows, "   ", NO_FILTERS, noCtx)).toHaveLength(2);
  });

  it("requires every term to match, in any order", () => {
    expect(searchPeople(rows, "kov marija", NO_FILTERS, noCtx).map((r) => r.name)).toEqual(["Marija Kovačič"]);
    expect(searchPeople(rows, "marija novak", NO_FILTERS, noCtx)).toHaveLength(0);
  });

  it("matches accented names typed without the accents (and vice versa)", () => {
    expect(searchPeople(rows, "kovacic", NO_FILTERS, noCtx).map((r) => r.name)).toEqual(["Marija Kovačič"]);
    expect(searchPeople(rows, "Kovačič", NO_FILTERS, noCtx).map((r) => r.name)).toEqual(["Marija Kovačič"]);
  });

  it("matches accented birth places typed without the accents", () => {
    const placed = buildSearchRows(
      toMap([indi([{ full: "Ana Test" }], [birth(1850, "Škofja Loka")])]),
      nameOf,
    );
    expect(searchPeople(placed, "", filters({ place: "skofja" }), noCtx)).toHaveLength(1);
  });

  it("finds a person by record id, with or without the @s, in any case", () => {
    const id = rows.find((r) => r.name === "Marko Novak")!.id;
    for (const q of [id, id.replace(/@/g, ""), ` ${id.toLowerCase()} `]) {
      expect(searchPeople(rows, q, NO_FILTERS, noCtx).map((r) => r.name)).toEqual(["Marko Novak"]);
    }
    expect(searchPeople(rows, "@I999999@", NO_FILTERS, noCtx)).toHaveLength(0);
  });

  it("caps the result count", () => {
    const many = buildSearchRows(
      toMap(Array.from({ length: MAX_RESULTS + 10 }, () => indi([{ full: "Ana Test" }]))),
      nameOf,
    );
    expect(searchPeople(many, "ana", NO_FILTERS, noCtx)).toHaveLength(MAX_RESULTS);
  });
});

describe("searchPeople — facets", () => {
  const male = indi([{ full: "Marko Novak" }], [birth(1870, "Kranj")], { sex: "M" });
  const female = indi([{ full: "Marija Kovačič" }], [birth(1841, "Šentvid")], { sex: "F", sources: [{ sourceId: "@S1@", exact: false }] });
  const rows = buildSearchRows(toMap([male, female]), nameOf);

  it("filters by sex", () => {
    expect(searchPeople(rows, "", filters({ sex: "F" }), noCtx).map((r) => r.name)).toEqual(["Marija Kovačič"]);
  });

  it("filters by birth-year range (excludes people with no birth year)", () => {
    const undated = buildSearchRows(toMap([indi([{ full: "No Dates" }])]), nameOf);
    expect(searchPeople(rows, "", filters({ bornFrom: 1850 }), noCtx).map((r) => r.name)).toEqual(["Marko Novak"]);
    expect(searchPeople(rows, "", filters({ bornTo: 1850 }), noCtx).map((r) => r.name)).toEqual(["Marija Kovačič"]);
    expect(searchPeople(undated, "", filters({ bornFrom: 1800 }), noCtx)).toHaveLength(0);
  });

  it("filters by place substring", () => {
    expect(searchPeople(rows, "", filters({ place: "šentvid" }), noCtx).map((r) => r.name)).toEqual(["Marija Kovačič"]);
  });

  it("filters by text in any field via context", () => {
    const ctx: FilterContext = { ...noCtx, fullText: (id) => (id === male.id ? "kovac ljubljana" : "") };
    expect(searchPeople(rows, "", filters({ anyField: "Ljubljana Kovač" }), ctx).map((r) => r.name)).toEqual(["Marko Novak"]);
    expect(hasActiveFilters(filters({ anyField: "  " }))).toBe(false);
  });

  it("filters by attachments", () => {
    expect(searchPeople(rows, "", filters({ hasSources: true }), noCtx).map((r) => r.name)).toEqual(["Marija Kovačič"]);
  });

  it("filters by edit status via context", () => {
    const ctx: FilterContext = { isEdited: (id) => id === female.id, decisionOf: () => undefined, kinshipHops: () => undefined, fullText: () => "" };
    expect(searchPeople(rows, "", filters({ edited: true }), ctx).map((r) => r.name)).toEqual(["Marija Kovačič"]);
  });

  it("filters by decision status via context", () => {
    const decision: MatchDecisionStatus = "confirmed";
    const ctx: FilterContext = { isEdited: () => false, decisionOf: (id) => (id === male.id ? decision : undefined), kinshipHops: () => undefined, fullText: () => "" };
    expect(searchPeople(rows, "", filters({ decision }), ctx).map((r) => r.name)).toEqual(["Marko Novak"]);
  });

  it("filters by max kinship hops (excludes unreachable people)", () => {
    const ctx: FilterContext = {
      isEdited: () => false,
      decisionOf: () => undefined,
      kinshipHops: (id) => (id === male.id ? 2 : id === female.id ? 6 : undefined),
      fullText: () => "",
    };
    expect(searchPeople(rows, "", filters({ maxKinship: 4 }), ctx).map((r) => r.name)).toEqual(["Marko Novak"]);
    expect(searchPeople(rows, "", filters({ maxKinship: 8 }), ctx).map((r) => r.name)).toEqual(["Marija Kovačič", "Marko Novak"]);
  });

  it("combines a query with facets", () => {
    expect(searchPeople(rows, "mar", filters({ sex: "M" }), noCtx).map((r) => r.name)).toEqual(["Marko Novak"]);
  });
});

describe("queryTerms / matchesTerms", () => {
  const hay = "sebastjan kalan 1828-";

  it("matches the opening letters of each name part, in any order", () => {
    expect(matchesTerms(hay, queryTerms("sebas kala"))).toBe(true);
    expect(matchesTerms(hay, queryTerms("kala sebas"))).toBe(true);
    expect(matchesTerms(hay, queryTerms("  seb   kal  "))).toBe(true);
  });

  it("requires every term and folds accents on both sides", () => {
    expect(matchesTerms(hay, queryTerms("sebas novak"))).toBe(false);
    expect(matchesTerms("marija kovacic", queryTerms("Kovačič"))).toBe(true);
  });

  it("treats a blank query as no restriction", () => {
    expect(queryTerms("   ")).toEqual([]);
    expect(matchesTerms(hay, queryTerms("   "))).toBe(true);
  });

  it("matchesQuery folds raw text, so a place list reads like a name box", () => {
    expect(matchesQuery("Zgornje Bitnje, Kranj, Slovenija", queryTerms("Zg Bitnj"))).toBe(true);
    expect(matchesQuery("Pokopališče Zgornje Bitnje", queryTerms("pok zg"))).toBe(true);
    expect(matchesQuery("Škofja Loka", queryTerms("skofja"))).toBe(true);
    expect(matchesQuery("Spodnje Bitnje", queryTerms("Zg Bitnj"))).toBe(false);
  });
});

describe("hasActiveFilters", () => {
  it("is false for the default filters", () => {
    expect(hasActiveFilters(NO_FILTERS)).toBe(false);
  });
  it("is true when any facet is set", () => {
    expect(hasActiveFilters(filters({ sex: "M" }))).toBe(true);
    expect(hasActiveFilters(filters({ place: "kranj" }))).toBe(true);
    expect(hasActiveFilters(filters({ edited: true }))).toBe(true);
    expect(hasActiveFilters(filters({ maxKinship: 4 }))).toBe(true);
  });
});

describe("updateSearchRows", () => {
  const ds = () => buildDataset(parseGedcom(new TextEncoder().encode(
    "0 HEAD\n" +
    "0 @I1@ INDI\n1 NAME Ana /Kos/\n1 BIRT\n2 DATE 1900\n" +
    "0 @I2@ INDI\n1 NAME Bor /Novak/\n1 FAMS @F1@\n" +
    "0 @I3@ INDI\n1 NAME Cene /Zupan/\n1 NOTE @N1@\n" +
    "0 @I4@ INDI\n1 NAME Ana /Kos/\n1 BIRT\n2 DATE 1880\n" +
    "0 @F1@ FAM\n1 HUSB @I2@\n" +
    "0 @N1@ NOTE a shared remark\n0 TRLR\n",
  ).buffer));
  const nameOf = (i: Individual) => i.names[0]?.full ?? i.id;

  it("re-projects edited people and drops removed ones, as a rebuild would order them", () => {
    const d = ds();
    const before = buildSearchRows(d.individuals, nameOf, d.records);
    // Renamed into another place in the order, and one person removed.
    const bor = d.individuals.get("@I2@")!;
    bor.raw.children.find((c) => c.tag === "NAME")!.value = "Aaron /Novak/";
    rebuildIndividual(d, bor);
    removeIndividual(d, d.individuals.get("@I4@")!);
    const updated = updateSearchRows(before, new Set(["@I2@", "@I4@", "@F1@"]), d, nameOf);
    expect(updated).toEqual(buildSearchRows(d.individuals, nameOf, d.records));
    expect(updated!.map((r) => r.id)).toEqual(["@I2@", "@I1@", "@I3@"]);
  });

  it("asks for a rebuild when a shared record changed", () => {
    const d = ds();
    const rows = buildSearchRows(d.individuals, nameOf, d.records);
    expect(updateSearchRows(rows, new Set(["@N1@"]), d, nameOf)).toBeNull();
  });
});
