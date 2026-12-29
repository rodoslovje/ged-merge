import { describe, expect, it } from "vitest";
import { EVENT_GLYPHS } from "../gedcom/eventTags";
import { unionMark } from "../gedcom/union";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import {
  detectPlaceLayout,
  inferDateProfile,
  inferMainProfile,
  inferNameLayout,
  inferPlaceExportFormat,
  placeFormFor,
} from "./profile";
import { normalizeDataset } from "./normalize";
import { entryDate, formatGedDate } from "./date";
import { parseDate } from "../gedcom/date";
import { validateConformance } from "../tools/conformance/conformance";
import { applyFormatOverrides } from "./formatOverrides";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}

// Main uses lowercase full month names, zero-padded days, and the spelling
// "Wien" / "Österreich". Compare uses standard uppercase abbreviations and
// lowercase place names. (Cross-language month translation is out of scope:
// detection covers month case, abbreviated-vs-full, and day padding.)
const MAIN = `0 HEAD
1 GEDC
2 VERS 5.5.1
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Franz /Müller/
1 BIRT
2 DATE 05 january 1880
2 PLAC Wien, Österreich
1 DEAT
2 DATE 03 march 1950
2 PLAC Wien, Österreich
0 TRLR
`;

const COMPARE = `0 HEAD
1 GEDC
2 VERS 5.5.1
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Anna /Müller/
1 BIRT
2 DATE 5 JAN 1885
2 PLAC wien, österreich
0 TRLR
`;

describe("inferMainProfile", () => {
  it("detects lowercase full-month style and day padding", () => {
    const profile = inferMainProfile(dataset(MAIN));
    expect(profile.date.monthTokens[1]).toBe("january");
    expect(profile.date.monthTokens[3]).toBe("march");
    expect(profile.date.padDay).toBe(true);
  });

  it("captures canonical place casing/spelling", () => {
    const profile = inferMainProfile(dataset(MAIN));
    expect(profile.place.partCanonical.get("wien")).toBe("Wien");
    expect(profile.place.partCanonical.get("österreich")).toBe("Österreich");
    expect(profile.place.modalDepth).toBe(2);
  });
});

describe("formatGedDate", () => {
  it("renders qualifiers and ranges in main style", () => {
    const profile = inferMainProfile(dataset(MAIN));
    expect(formatGedDate(parseDate("12 FEB 1900"), profile.date)).toBe("12 february 1900");
    expect(formatGedDate(parseDate("ABT 1900"), profile.date)).toBe("ABT 1900");
    expect(formatGedDate(parseDate("BET 1900 AND 1905"), profile.date)).toBe(
      "BET 1900 AND 1905",
    );
    expect(formatGedDate(parseDate("FROM 1900 TO 1905"), profile.date)).toBe(
      "FROM 1900 TO 1905",
    );
  });
});

describe("normalizeDataset", () => {
  it("converts compare dates to main conventions but leaves place text as-is", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const { dataset: out, report } = normalizeDataset(dataset(COMPARE), profile);

    const anna = out.individuals.get("@I1@")!;
    const birth = anna.events.find((e) => e.tag === "BIRT")!;
    expect(birth.date?.raw).toBe("05 january 1885");
    // Place names keep their original casing/spelling — not recased to main.
    expect(birth.place?.raw).toBe("wien, österreich");

    expect(report.datesChanged).toBe(1);
    expect(report.dateExamples[0]).toEqual({ before: "5 JAN 1885", after: "05 january 1885" });
  });

  it("leaves a two-digit year as written, for the health check to report", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const compare = "0 HEAD\n0 @I1@ INDI\n1 NAME Ana /Kos/\n1 BIRT\n2 DATE 12.4.89\n1 DEAT\n2 DATE 5 JAN 1950\n0 TRLR\n";
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const events = out.individuals.get("@I1@")!.events;
    expect(events.find((e) => e.tag === "BIRT")!.date?.raw).toBe("12.4.89");
    expect(events.find((e) => e.tag === "DEAT")!.date?.raw).toBe("05 january 1950");
  });

  it("compacts place whitespace silently (not counted or listed)", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const messy = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC zgornje   bitnje  52,  kranj
0 TRLR
`;
    const { dataset: out } = normalizeDataset(dataset(messy), profile);
    const birth = out.individuals.get("@I1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birth.place?.raw).toBe("zgornje bitnje 52, kranj");
  });

  it("renames vendor-tag synonyms (_MILI → _MILT) and reports them", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 _MILI vojak JA
2 DATE 5 JAN 1945
0 TRLR
`;
    const { dataset: out, report } = normalizeDataset(dataset(compare), profile);
    const milt = out.individuals.get("@I1@")!.events.find((e) => e.tag === "_MILT");
    expect(milt?.value).toBe("vojak JA");
    expect(milt?.date?.raw).toBeTruthy();
    expect(out.individuals.get("@I1@")!.events.some((e) => e.tag === "_MILI")).toBe(false);
    expect(report.vendorTagsRenamed).toBe(1);
    expect(report.vendorTagExamples[0]).toEqual({ before: "_MILI", after: "_MILT" });
  });

  it("leaves vendor-tag synonyms alone when the pass is deselected", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 _MILI vojak JA
0 TRLR
`;
    const { dataset: out, report } = normalizeDataset(dataset(compare), profile, undefined, {
      dates: true, places: true, links: true, names: true, vendorTags: false,
    });
    expect(out.individuals.get("@I1@")!.events.some((e) => e.tag === "_MILI")).toBe(true);
    expect(report.vendorTagsRenamed).toBe(0);
  });

  it("converts a _UPD stamp into a standard CHAN when the record has none", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 _UPD 23 JUL 2011 14:39:50 GMT+1
0 @I2@ INDI
1 NAME Ana /Kos/
1 _UPD 9 MAY 2022 04:35:16 GMT -0500
1 CHAN
2 DATE 1 JAN 2023
0 TRLR
`;
    const { dataset: out, report } = normalizeDataset(dataset(compare), profile);
    const i1 = out.individuals.get("@I1@")!.raw;
    const chan = i1.children.find((c) => c.tag === "CHAN")!;
    expect(i1.children.some((c) => c.tag === "_UPD")).toBe(false);
    // A change stamp's date is an exact GEDCOM date, never restyled to the
    // main's house style (lowercase full months here).
    expect(chan.children[0]).toMatchObject({ tag: "DATE", value: "23 JUL 2011" });
    expect(chan.children[0].children[0]).toMatchObject({ tag: "TIME", value: "14:39:50" });
    // A record that already has CHAN keeps its _UPD untouched.
    const i2 = out.individuals.get("@I2@")!.raw;
    expect(i2.children.some((c) => c.tag === "_UPD")).toBe(true);
    expect(report.vendorTagExamples.some((e) => e.after.startsWith("CHAN"))).toBe(true);
  });

  it("never restyles CHAN/CREA stamp dates into a numeric house style", () => {
    for (const version of ["5.5.1", "7.0"] as const) {
      const head = `0 HEAD\n1 GEDC\n2 VERS ${version}\n1 CHAR UTF-8\n`;
      const profile = inferMainProfile(
        dataset(`${head}0 @I1@ INDI\n1 NAME Ana /Kos/\n1 BIRT\n2 DATE 05.03.1850\n1 DEAT\n2 DATE 12.11.1910\n0 TRLR\n`),
      );
      const stamps = version === "7.0" ? "1 CHAN\n2 DATE 5 MAR 1850\n1 CREA\n2 DATE 6 MAR 1850\n" : "1 CHAN\n2 DATE 5 MAR 1850\n";
      const { dataset: out } = normalizeDataset(
        dataset(`${head}0 @I1@ INDI\n1 NAME Janez /Novak/\n1 BIRT\n2 DATE 5 MAR 1850\n${stamps}0 TRLR\n`),
        profile,
      );
      const raw = out.individuals.get("@I1@")!.raw;
      // The event date takes the house style; the stamps keep the exact date.
      expect(raw.children.find((c) => c.tag === "BIRT")!.children[0].value).toBe("05.03.1850");
      expect(raw.children.find((c) => c.tag === "CHAN")!.children[0].value).toBe("5 MAR 1850");
      if (version === "7.0") expect(raw.children.find((c) => c.tag === "CREA")!.children[0].value).toBe("6 MAR 1850");
      const stampFindings = validateConformance(out).filter(
        (i) => i.recordId === "@I1@" && /CHAN|CREA/.test(JSON.stringify(i)),
      );
      expect(stampFindings, version).toEqual([]);
    }
  });

  it("converts MyHeritage's event spelling of the stamp too, and never lifts it as an event", () => {
    const profile = inferMainProfile(dataset(MAIN));
    // The older MyHeritage form: the timestamp is the EVEN's own value.
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 EVEN 31 JAN 2020 13:12:03 GMT -0500
2 TYPE _UPD
0 TRLR
`;
    // Before normalization it is already invisible: a change stamp is not a
    // life event, so it never reaches the events array the UI renders.
    expect(dataset(compare).individuals.get("@I1@")!.events).toHaveLength(0);

    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const i1 = out.individuals.get("@I1@")!.raw;
    expect(i1.children.some((c) => c.tag === "EVEN")).toBe(false);
    const chan = i1.children.find((c) => c.tag === "CHAN")!;
    expect(chan.children[0]).toMatchObject({ tag: "DATE", value: "31 JAN 2020" });
  });

  it("strips software-internal tags only when the opt-in pass is selected", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 _COLOR 3
1 _FLGS
2 __FLAG_2 Y
1 _UID AAAABBBBCCCCDDDD
1 BIRT
2 DATE 1900
2 _EVN 2
0 TRLR
`;
    // Default (load-time): nothing stripped.
    const loaded = normalizeDataset(dataset(compare), profile);
    expect(loaded.report.internalStripped).toBe(0);
    expect(loaded.dataset.individuals.get("@I1@")!.raw.children.some((c) => c.tag === "_COLOR")).toBe(true);
    // Opt-in: internal tags go, identity/media tags stay.
    const stripped = normalizeDataset(dataset(compare), profile, undefined, {
      dates: true, places: true, links: true, names: true, vendorTags: true, stripInternal: true,
    });
    const raw = stripped.dataset.individuals.get("@I1@")!.raw;
    expect(raw.children.some((c) => c.tag === "_COLOR" || c.tag === "_FLGS")).toBe(false);
    expect(raw.children.find((c) => c.tag === "BIRT")!.children.some((c) => c.tag === "_EVN")).toBe(false);
    expect(raw.children.some((c) => c.tag === "_UID")).toBe(true);
    expect(stripped.report.internalStripped).toBe(3);
  });

  it("renames MacFamilyTree's bare MISE fact to the _MILT military event", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 MISE Gefreiter, k.k. Landsturm
2 DATE 1915
0 TRLR
`;
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const milt = out.individuals.get("@I1@")!.events.find((e) => e.tag === "_MILT");
    expect(milt?.value).toBe("Gefreiter, k.k. Landsturm");
  });

  it("renames _SEPR to SEPA where the main writes SEPA bare", () => {
    const profile = { ...inferMainProfile(dataset(MAIN)), bareTags: ["SEPA"] };
    const compare = `0 HEAD
1 CHAR UTF-8
0 @F1@ FAM
1 _SEPR
2 DATE 5 JAN 1930
0 TRLR
`;
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const fam = out.families.get("@F1@")!;
    expect(fam.events.some((e) => e.tag === "SEPA")).toBe(true);
    expect(fam.raw.children.some((c) => c.tag === "_SEPR")).toBe(false);
    // A main that writes no bare SEPA keeps the extension.
    const { dataset: kept } = normalizeDataset(dataset(compare), inferMainProfile(dataset(MAIN)));
    expect(kept.families.get("@F1@")!.raw.children.some((c) => c.tag === "_SEPR")).toBe(true);
  });

  it("keeps _SEPR in a strict target, where it still reads as a separation", () => {
    const profile = { ...inferMainProfile(dataset(MAIN)), standard: "5.5.1" as const };
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jan /Novak/
1 _MILI Landsturm
0 @F1@ FAM
1 HUSB @I1@
1 _SEPR
2 DATE 5 JAN 1930
0 TRLR
`;
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const fam = out.families.get("@F1@")!;
    expect(fam.raw.children.map((c) => c.tag)).toEqual(["HUSB", "_SEPR"]);
    expect(fam.events.map((e) => [e.tag, e.date?.year])).toEqual([["_SEPR", 1930]]);
    expect(unionMark(fam)).toEqual({ glyph: EVENT_GLYPHS.SEPA, ended: "separated" });
    // An alias that keeps its underscore is still applied.
    expect(out.individuals.get("@I1@")!.raw.children.some((c) => c.tag === "_MILT")).toBe(true);
  });

  it("consolidates partnership-status encodings into _MSTAT", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @F1@ FAM
1 EVEN
2 TYPE MYHERITAGE:REL_PARTNERS
0 @F2@ FAM
1 _NMR
1 _MSTAT Partners
1 _MARRIED N
0 @F3@ FAM
1 _NMR
0 @F4@ FAM
1 _STAT Divorced
0 TRLR
`;
    const { dataset: out, report } = normalizeDataset(dataset(compare), profile);
    const tags = (id: string) => out.families.get(id)!.raw.children.map((c) => `${c.tag}${c.value ? " " + c.value : ""}`);
    // MyHeritage relationship event becomes the canonical status tag.
    expect(tags("@F1@")).toEqual(["_MSTAT Partners"]);
    // The BK trio collapses to its value-bearing member.
    expect(tags("@F2@")).toEqual(["_MSTAT Partners"]);
    // A lone never-married flag carries the assertion itself.
    expect(tags("@F3@")).toEqual(["_MSTAT Partners"]);
    // FTM's _STAT is the same fact under another name.
    expect(tags("@F4@")).toEqual(["_MSTAT Divorced"]);
    expect(report.vendorTagsRenamed).toBe(5); // F1 + F2 (2 drops) + F3 + F4
    // The typed model lifts _MSTAT as a family event with its value.
    expect(out.families.get("@F1@")!.events.find((e) => e.tag === "_MSTAT")?.value).toBe("Partners");
  });

  it("converts agreeing _FREL/_MREL into FAMC PEDI and drops the birth-pair noise", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Adopted /Child/
1 FAMC @F1@
0 @I2@ INDI
1 NAME Natural /Child/
1 FAMC @F1@
0 @I3@ INDI
1 NAME Mixed /Child/
1 FAMC @F1@
0 @F1@ FAM
1 CHIL @I1@
2 _FREL Adopted
2 _MREL Adopted
1 CHIL @I2@
2 _FREL Natural
2 _MREL Natural
1 CHIL @I3@
2 _FREL Natural
2 _MREL Adopted
0 TRLR
`;
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const famc = (id: string) => out.individuals.get(id)!.raw.children.find((c) => c.tag === "FAMC")!;
    const chil = (id: string) => out.families.get("@F1@")!.raw.children.find((c) => c.tag === "CHIL" && c.value === id)!;
    // Agreeing adopted pair → standard PEDI on the child's FAMC, vendor tags gone.
    expect(famc("@I1@").children.find((c) => c.tag === "PEDI")?.value).toBe("adopted");
    expect(chil("@I1@").children).toHaveLength(0);
    // Default natural pair is dropped without a PEDI.
    expect(famc("@I2@").children.some((c) => c.tag === "PEDI")).toBe(false);
    expect(chil("@I2@").children).toHaveLength(0);
    // Per-parent mismatch is preserved verbatim — PEDI cannot express it.
    expect(chil("@I3@").children.map((c) => c.tag)).toEqual(["_FREL", "_MREL"]);
  });

  it("writes the PEDI from _FREL/_MREL uppercase for a 7.0 main", () => {
    const main7 = "0 HEAD\n1 GEDC\n2 VERS 7.0\n0 @I9@ INDI\n1 NAME Main /Person/\n0 TRLR\n";
    const profile = inferMainProfile(dataset(main7));
    const compare = "0 HEAD\n1 GEDC\n2 VERS 7.0\n" +
      "0 @I1@ INDI\n1 NAME Adopted /Child/\n1 FAMC @F1@\n" +
      "0 @F1@ FAM\n1 CHIL @I1@\n2 _FREL Adopted\n2 _MREL Adopted\n0 TRLR\n";
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const famc = out.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "FAMC")!;
    expect(famc.children.find((c) => c.tag === "PEDI")?.value).toBe("ADOPTED");
    expect(validateConformance(out).filter((f) => /PEDI/.test(JSON.stringify(f)))).toEqual([]);
  });

  describe("a link on the person record", () => {
    const compare = "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n" +
      "0 @I1@ INDI\n1 NAME Ana /Kos/\n1 WWW https://example.com/ana\n" +
      "0 @F1@ FAM\n1 WIFE @I1@\n1 URL https://example.com/fam\n0 TRLR\n";
    const recordLinks = (ds: ReturnType<typeof dataset>) =>
      ds.records.flatMap((r) => r.children.filter((c) => /^_?(WWW|URL)$/.test(c.tag)).map((c) => `${r.tag}.${c.tag}`));

    for (const version of ["5.5.1", "7.0"] as const) {
      it(`is written as _URL for a strict ${version} main`, () => {
        const form = version === "5.5.1" ? "2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n" : "";
        // The main's own habit (`1 WWW`) yields to the strict target.
        const main = dataset(`0 HEAD\n1 GEDC\n2 VERS ${version}\n${form}1 SOUR t\n0 @I9@ INDI\n1 NAME M /P/\n1 WWW https://example.com/m\n0 TRLR\n`);
        const profile = applyFormatOverrides(inferMainProfile(main), { standard: version });
        const { dataset: out, report } = normalizeDataset(dataset(compare), profile);
        expect(recordLinks(out)).toEqual(["INDI._URL", "FAM._URL"]);
        expect(report.linksConverted).toBe(2);
        expect(validateConformance({ records: [main.records[0], ...out.records.slice(1)] })).toEqual([]);
      });
    }

    it("keeps the file's own record-link tag in Master file mode", () => {
      const main = dataset(`0 HEAD\n1 GEDC\n2 VERS 5.5.1\n0 @I9@ INDI\n1 NAME M /P/\n1 WWW https://example.com/m\n0 TRLR\n`);
      const { dataset: out } = normalizeDataset(dataset(compare), inferMainProfile(main));
      expect(recordLinks(out)).toEqual(["INDI.WWW", "FAM.WWW"]);
    });

    it("writes the extension in Master file mode when the file has no habit", () => {
      const main = dataset(`0 HEAD\n1 GEDC\n2 VERS 5.5.1\n0 @I9@ INDI\n1 NAME M /P/\n0 TRLR\n`);
      const { dataset: out } = normalizeDataset(dataset(compare), inferMainProfile(main));
      expect(recordLinks(out)).toEqual(["INDI._URL", "FAM._URL"]);
    });
  });

  it("does not mutate the input dataset", () => {
    const profile = inferMainProfile(dataset(MAIN));
    const input = dataset(COMPARE);
    normalizeDataset(input, profile);
    const anna = input.individuals.get("@I1@")!;
    expect(anna.events.find((e) => e.tag === "BIRT")?.date?.raw).toBe("5 JAN 1885");
  });

  it("converts a Matricula Online link to the main's language on load", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/01/
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 WWW https://data.matricula-online.eu/de/slovenia/ljubljana/preddvor/04120/?pg=56
0 TRLR
`);
    const profile = inferMainProfile(main);
    const { dataset: out, report } = normalizeDataset(compare, profile);
    expect(out.individuals.get("@I1@")!.links).toEqual([
      "https://data.matricula-online.eu/sl/slovenia/ljubljana/preddvor/04120/?pg=56",
    ]);
    expect(report.linksConverted).toBe(1);
    expect(report.linkExamples).toHaveLength(1);
  });

  it("converts a Geneanet cemetery link to the main's language on load", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 WWW https://de.geneanet.org/friedhof/view/1111111
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 WWW https://en.geneanet.org/cemetery/view/9833663
0 TRLR
`);
    const profile = inferMainProfile(main);
    const { dataset: out, report } = normalizeDataset(compare, profile);
    expect(out.individuals.get("@I1@")!.links).toEqual(["https://de.geneanet.org/friedhof/view/9833663"]);
    expect(report.linksConverted).toBe(1);
  });
});

describe("inferNameLayout", () => {
  it("detects the inline-tag storage style", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Kovač/
2 _MARNM Maček
0 @I2@ INDI
1 NAME Ana /Novak/
2 _MARNM Kovač
0 TRLR
`);
    expect(inferNameLayout(ds)).toBe("tags");
  });

  it("detects the typed-record storage style", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Težak/
1 NAME /Simonič/
2 TYPE married
0 TRLR
`);
    expect(inferNameLayout(ds)).toBe("records");
  });

  it("returns none when no alternate names are recorded", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Kovač/
0 TRLR
`);
    expect(inferNameLayout(ds)).toBe("none");
  });
});

describe("normalizeDataset (married-name reshaping)", () => {
  const marnmMain = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Kovač/
2 _MARNM Maček
0 TRLR
`);
  const recordMain = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Težak/
1 NAME /Simonič/
2 TYPE married
0 TRLR
`);

  it("converts a separate TYPE married record into inline _MARNM when the main uses _MARNM", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 NAME /Kovač/
2 TYPE married
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(marnmMain));
    const name = out.individuals.get("@I1@")!.names;
    expect(name).toHaveLength(1);
    expect(name[0].married).toBe("Kovač");
    expect(report.nameVariantsReshaped).toBe(1);
    expect(report.nameVariantExamples).toHaveLength(1);
  });

  it("converts inline _MARNM into a separate TYPE married record when the main uses records", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
2 _MARNM Kovač
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(recordMain));
    const names = out.individuals.get("@I1@")!.names;
    expect(names).toHaveLength(2);
    expect(names[0].married).toBeUndefined();
    expect(names[1].type).toBe("married");
    expect(names[1].surname).toBe("Kovač");
    expect(report.nameVariantsReshaped).toBe(1);
  });

  it("writes married names in the standard record form when the main records none", () => {
    const noneMain = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Kovač/
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
2 _MARNM Kovač
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(noneMain));
    // The main shows no habit, so the standard form, not the incoming `_MARNM`.
    expect(serializeGedcom(out.records)).toContain("1 NAME Ana /Novak/\n1 NAME /Kovač/\n2 TYPE married\n");
    expect(report.nameVariantsReshaped).toBe(1);
  });
});

describe("normalizeDataset (name-variant reshaping)", () => {
  // Main uses separate, lowercase TYPE records for every variant.
  const recordMain = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Težak/
1 NAME /Simonič/
2 TYPE married
1 NAME Marija /Kovač/
2 TYPE birth
1 NAME Betty //
2 TYPE aka
1 NAME Bea //
2 TYPE nick
0 TRLR
`);
  // Main uses inline custom tags.
  const tagMain = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Kovač/
2 _MARNM Maček
2 _BIRN Zelzer
2 _AKA Mojca
0 TRLR
`);

  it("folds inline _BIRN into a TYPE birth record when the main uses records", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Franc /Celcer/
2 _BIRN Zelzer
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(recordMain));
    const names = out.individuals.get("@I1@")!.names;
    expect(names).toHaveLength(2);
    expect(names[1].type).toBe("birth");
    expect(names[1].surname).toBe("Zelzer");
  });

  it("folds a TYPE birth record into inline _BIRN when the main uses tags", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Franc /Celcer/
1 NAME Franc /Zelzer/
2 TYPE birth
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(tagMain));
    const indi = out.individuals.get("@I1@")!;
    expect(indi.names).toHaveLength(1);
    expect(indi.raw.children.find((c) => c.tag === "NAME")!.children.some((c) => c.tag === "_BIRN" && c.value === "Zelzer")).toBe(true);
  });

  it("renames a sibling AKA tag (_AKAN) to the main's preferred tag (_AKA)", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Davor /Gregorc/
2 _AKAN Cic
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(tagMain));
    const nameNode = out.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "NAME")!;
    expect(nameNode.children.some((c) => c.tag === "_AKA" && c.value === "Cic")).toBe(true);
    expect(nameNode.children.some((c) => c.tag === "_AKAN")).toBe(false);
    expect(report.nameVariantsReshaped).toBe(1);
  });

  it("keeps an AKA record that has a surname as a record (no lossy fold to a tag)", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Alphonse /Mivez/
1 NAME Betty /Blevins/
2 TYPE aka
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(tagMain));
    const names = out.individuals.get("@I1@")!.names;
    expect(names).toHaveLength(2);
    expect(names[1].type).toBe("aka");
  });

  it("recases TYPE tokens to the main's spelling (MARRIED→married), a maiden name staying one beside the main's birth names", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 NAME /Kovač/
2 TYPE MARRIED
1 NAME Ana /Pirc/
2 TYPE maiden
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(recordMain));
    const names = out.individuals.get("@I1@")!.names;
    expect(names[1].type).toBe("married");
    expect(names[2].type).toBe("maiden");
    expect(report.nameVariantsReshaped).toBe(1);
  });

  it("converts a NICK sub-tag into a TYPE nick record when the main uses records", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Kovač/
2 NICK Mimi
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(recordMain));
    const names = out.individuals.get("@I1@")!.names;
    expect(names[0].nickname).toBeUndefined();
    expect(names.some((n) => n.type === "nick" && n.given === "Mimi")).toBe(true);
  });
});

describe("normalizeDataset (place reshaping)", () => {
  it("splits a packed incoming place into the main's structured PLAC + ADDR on load", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kuželj,Kostel,Slovenia
2 ADDR Kuželj 22
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 BIRT
2 PLAC Kranj (Slovenija), Kidričeva 38/a (porodnišnica)
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(main));
    const birth = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birth.place?.raw).toBe("Kranj,Slovenia");
    expect(birth.address?.raw).toBe("Kidričeva 38/a (porodnišnica)");
    expect(report.placesReshaped).toBe(1);
    expect(report.placeExamples).toHaveLength(1);
  });

  describe("historical upper levels take the main's chain", () => {
    const people = (places: string[]) =>
      places.map((p, i) => `0 @I${i + 1}@ INDI\n1 BIRT\n2 PLAC ${p}\n2 ADDR x ${i + 1}\n`).join("");
    const main = dataset(`0 HEAD\n1 CHAR UTF-8\n${people([
      "Griblje,Črnomelj,Slovenia",
      "Griblje,Slovenia",
      "Podzemelj,Metlika,Slovenia",
      "Dragatuš,Črnomelj,Slovenia",
      "Vinica,Črnomelj,Slovenia",
      "Gorenja vas,Škofja Loka,Slovenia",
      "Gorenja vas,Trebnje,Slovenia",
      "Trst,Trst,Italija",
    ])}0 TRLR\n`);
    const OLD = "Vojvodina Kranjska,Avstrijsko cesarstvo";
    const normalizedPlaces = (places: string[]) => {
      const compare = dataset(`0 HEAD\n1 CHAR UTF-8\n${people(places)}0 TRLR\n`);
      const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
      return places.map((_, i) => out.individuals.get(`@I${i + 1}@`)!.events[0].place?.raw);
    };

    it("rewrites a village's crown land and empire to the main's municipality and country", () => {
      const out = normalizedPlaces([`Griblje,${OLD}`, `Podzemelj,${OLD}`, `Dragatuš,${OLD}`, `Vinica,${OLD}`]);
      expect(out).toEqual([
        "Griblje,Črnomelj,Slovenia",
        "Podzemelj,Metlika,Slovenia",
        "Dragatuš,Črnomelj,Slovenia",
        "Vinica,Črnomelj,Slovenia",
      ]);
    });

    it("keeps a level the main already writes and renames only the foreign ones", () => {
      const out = normalizedPlaces([
        "Griblje,Črnomelj,Vojvodina Kranjska",
        "Dragatuš,Črnomelj,Vojvodina Kranjska",
        "Vinica,Vojvodina Kranjska",
      ]);
      expect(out).toEqual(["Griblje,Črnomelj,Slovenia", "Dragatuš,Črnomelj,Slovenia", "Vinica,Črnomelj,Slovenia"]);
    });

    it("trusts an old name only once enough villages show it", () => {
      expect(normalizedPlaces([`Griblje,${OLD}`, `Vinica,${OLD}`])).toEqual([`Griblje,${OLD}`, `Vinica,${OLD}`]);
    });

    it("leaves a village the main writes under two municipalities as written", () => {
      const out = normalizedPlaces([`Griblje,${OLD}`, `Dragatuš,${OLD}`, `Vinica,${OLD}`, `Gorenja vas,${OLD}`]);
      expect(out[3]).toBe(`Gorenja vas,${OLD}`);
      expect(out[0]).toBe("Griblje,Črnomelj,Slovenia");
    });

    it("leaves a level naming another place of the main's as written — a real disagreement", () => {
      const out = normalizedPlaces([`Griblje,${OLD}`, `Dragatuš,${OLD}`, `Vinica,${OLD}`, "Podzemelj,Trebnje,Vojvodina Kranjska"]);
      expect(out[3]).toBe("Podzemelj,Trebnje,Vojvodina Kranjska");
    });

    it("does not carry an old name across to a village in another country of the main's", () => {
      const out = normalizedPlaces([`Griblje,${OLD}`, `Dragatuš,${OLD}`, `Vinica,${OLD}`, `Trst,${OLD}`]);
      expect(out[3]).toBe(`Trst,${OLD}`);
    });

    it("learns nothing from an old name spread across the main's countries", () => {
      const mixed = "Avstrijsko primorje,Avstrijsko cesarstvo";
      const twoCountries = dataset(`0 HEAD\n1 CHAR UTF-8\n${people([
        "Griblje,Črnomelj,Slovenia",
        "Dragatuš,Črnomelj,Slovenia",
        "Vinica,Črnomelj,Slovenia",
        "Trst,Trst,Italija",
        "Milje,Milje,Italija",
      ])}0 TRLR\n`);
      const places = ["Griblje", "Dragatuš", "Vinica", "Trst", "Milje"].map((v) => `${v},${mixed}`);
      const compare = dataset(`0 HEAD\n1 CHAR UTF-8\n${people(places)}0 TRLR\n`);
      const { dataset: out } = normalizeDataset(compare, inferMainProfile(twoCountries));
      expect(places.map((_, i) => out.individuals.get(`@I${i + 1}@`)!.events[0].place?.raw)).toEqual(places);
    });

    it("leaves the main's own places alone when it is the file being normalized", () => {
      const own = dataset(`0 HEAD\n1 CHAR UTF-8\n${people(["Griblje,Črnomelj,Slovenia", "Gorenja vas,Trebnje,Slovenia"])}0 TRLR\n`);
      const { dataset: out } = normalizeDataset(own, inferMainProfile(main));
      expect(out.individuals.get("@I2@")!.events[0].place?.raw).toBe("Gorenja vas,Trebnje,Slovenia");
    });
  });

  it("folds a structured incoming PLAC + ADDR into the main's packed PLAC on load", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kranj (Slovenija)
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 BIRT
2 PLAC Kranj,Slovenija
2 ADDR Kranj 15
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const birth = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birth.place?.raw).toBe("Kranj (Slovenija), Kranj 15");
    expect(birth.address?.raw).toBeUndefined();
  });

  it("reads a main whose addresses are written only in labelled lines as PLAC + ADDR", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kuželj,Kostel,Slovenia
2 ADDR
3 ADR1 Kuželj 22
3 CITY Kuželj
1 DEAT
2 PLAC Kranj,Kranj,Slovenia
2 ADDR
3 ADR1 Kidričeva 38
0 TRLR
`);
    expect(inferMainProfile(main).place.layout).toBe("structured-addr");
    expect(inferPlaceExportFormat(main).layout).toBe("structured-addr");
  });

  it("keeps an ADDR's labelled lines when folding into the main's packed PLAC", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kranj (Slovenija)
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 BIRT
2 PLAC Kranj,Slovenija
2 ADDR
3 ADR1 Kranj 15
3 CITY Kranj
1 DEAT
2 PLAC Kranj,Slovenija
2 ADDR Kranj 16
3 ADR1 Kranj 16
3 POST 4000
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const [birth, death] = ["BIRT", "DEAT"].map((tag) => out.individuals.get("@P1@")!.events.find((e) => e.tag === tag)!);
    // The structured address is the event's whole answer — neither dropped nor
    // folded into the place, where its labelled lines would be lost.
    expect(birth.addressParts).toEqual({ ADR1: "Kranj 15", CITY: "Kranj" });
    expect(death.address?.raw).toBe("Kranj 16");
    expect(death.addressParts).toEqual({ ADR1: "Kranj 16", POST: "4000" });
  });

  it("leaves a PLAC with an explicit FORM untouched, keeping all its parts", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kuželj,Kostel,Slovenia
2 ADDR Kuželj 22
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 RESI
2 PLAC Hickory,,Caldwell,North Carolina,United States
3 FORM Place,Municipality,County,State,Country
3 MAP
4 LONG W81.328300055555559
4 LATI N35.737800122222225
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(main));
    const resi = out.individuals.get("@P1@")!.raw.children.find((c) => c.tag === "RESI")!;
    const placNode = resi.children.find((c) => c.tag === "PLAC")!;
    // FORM declares 5 parts; the empty Municipality slot must be kept so the
    // comma parts stay aligned with the FORM labels.
    expect(placNode.value).toBe("Hickory,,Caldwell,North Carolina,United States");
    expect(report.placesReshaped).toBe(0);
  });

  it("preserves a reshaped PLAC's MAP children and its position", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kuželj,Kostel,Slovenia
2 ADDR Kuželj 22
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 RESI
2 DATE 21 FEB 2011
2 PLAC Kranj (Slovenija)
3 MAP
4 LONG E14.0
4 LATI N46.0
2 NOTE later
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const resi = out.individuals.get("@P1@")!.raw.children.find((c) => c.tag === "RESI")!;
    const placNode = resi.children.find((c) => c.tag === "PLAC")!;
    // The reshape changed the value but kept the MAP sub-node...
    expect(placNode.value).toBe("Kranj,Slovenia");
    const map = placNode.children.find((c) => c.tag === "MAP")!;
    expect(map.children.find((c) => c.tag === "LONG")?.value).toBe("E14.0");
    expect(map.children.find((c) => c.tag === "LATI")?.value).toBe("N46.0");
    // ...and left PLAC where it was, between DATE and NOTE rather than appended.
    expect(resi.children.map((c) => c.tag)).toEqual(["DATE", "PLAC", "NOTE"]);
  });

  it("appends a leftover parish detail to an existing AGNC rather than duplicating it", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kuželj,Kostel,Slovenia
2 ADDR Kuželj 22
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 BIRT
2 PLAC Kranj (Slovenija), Tatjane Odrove 4 - župnija Kranj
2 AGNC Maribor hospital
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const birth = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birth.agency).toBe("Maribor hospital; župnija Kranj");
  });

  it("keeps a facility-only ADDR unchanged instead of duplicating it in parentheses", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kuželj,Kostel,Slovenia
2 ADDR Kuželj 22
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 BURI
2 ADDR Pokopališče Zgornje Bitnje
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(main));
    const buri = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BURI")!;
    // The cemetery name is a facility; it must not be echoed as "X (X)".
    expect(buri.address?.raw).toBe("Pokopališče Zgornje Bitnje");
    expect(report.placesReshaped).toBe(0);
  });

  it("does not reshape (or count) places when the main's layout doesn't call for it", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kranj, Slovenia
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 BIRT
2 PLAC Tržič (Slovenija), Kidričeva 38/a
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(main));
    const birth = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    // Tržič is no place of the main's, so nothing of it is taken apart either
    // (see addressOntoKnownPlace.test.ts for a place the main does have).
    expect(birth.place?.raw).toBe("Tržič (Slovenija), Kidričeva 38/a");
    expect(report.placesReshaped).toBe(0);
  });
});

describe("normalizeDataset (main-learned place hierarchy)", () => {
  // The main attests "Kranj,Kranj,Slovenia" and "Stražišče,Kranj,Slovenia"
  // elsewhere, plus a street tying Stražišče to "Hafnarjeva pot" — so an
  // incoming place naming only "Kranj" can be completed and, where the street
  // says more, sharpened. (A parish is not a sharpening hint — it spans villages.)
  const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kranj,Kranj,Slovenia
0 @I2@ INDI
1 BIRT
2 PLAC Stražišče,Kranj,Slovenia
2 ADDR Hafnarjeva pot 5
2 AGNC župnija Šmartin
0 TRLR
`);

  it("inserts the municipality level the main always writes for a known locality", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 BIRT
2 PLAC Kranj,Slovenia
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const birth = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birth.place?.raw).toBe("Kranj,Kranj,Slovenia");
  });

  it("sharpens a generic locality using the street, keeping the existing AGNC", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 RESI
2 PLAC Kranj,Slovenia
2 ADDR Hafnarjeva pot 21/a
2 AGNC župnija Šmartin
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const resi = out.individuals.get("@P1@")!.events.find((e) => e.tag === "RESI")!;
    expect(resi.place?.raw).toBe("Stražišče,Kranj,Slovenia");
    expect(resi.address?.raw).toBe("Hafnarjeva pot 21/a");
    // The AGNC was already in its own field — left as-is, not duplicated.
    expect(resi.agency).toBe("župnija Šmartin");
  });

  it("sharpens a generic locality when the incoming place is a single packed PLAC (no separate ADDR/AGNC)", () => {
    // The real-world case: a Brother's Keeper-style source packs locality,
    // street+number, and parish into one PLAC value — decomposePlace's
    // `.street` keeps the house number attached ("Hafnarjeva pot 21/a"), so
    // the street hint must be stripped before it's compared to the learned
    // (number-free) key.
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 RESI
2 PLAC Kranj (Slovenija), Hafnarjeva pot 21/a - župnija Šmartin
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const resi = out.individuals.get("@P1@")!.events.find((e) => e.tag === "RESI")!;
    expect(resi.place?.raw).toBe("Stražišče,Kranj,Slovenia");
    expect(resi.address?.raw).toBe("Hafnarjeva pot 21/a");
  });

  it("prefers a rare, correctly-narrowed locality over many generic ones on the same street", () => {
    // Realistic noisy data: most family members on "Hafnarjeva pot" were
    // entered loosely as "Kranj,Kranj,Slovenia"; only one record was ever
    // corrected to the actual hamlet "Stražišče". A naive majority vote would
    // pick "Kranj" (it's outnumbered 4 to 1) — the generic ones must be
    // excluded from the tally instead of just outweighed.
    const noisyMain = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 RESI
2 PLAC Kranj,Kranj,Slovenia
2 ADDR Hafnarjeva pot 3
0 @I2@ INDI
1 RESI
2 PLAC Kranj,Kranj,Slovenia
2 ADDR Hafnarjeva pot 9
0 @I3@ INDI
1 RESI
2 PLAC Kranj,Kranj,Slovenia
2 ADDR Hafnarjeva pot 12
0 @I4@ INDI
1 RESI
2 PLAC Kranj,Kranj,Slovenia
2 ADDR Hafnarjeva pot 15
0 @I5@ INDI
1 RESI
2 PLAC Stražišče,Kranj,Slovenia
2 ADDR Hafnarjeva pot 21a / 53
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 RESI
2 PLAC Kranj,Slovenia
2 ADDR Hafnarjeva pot 21/a
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(noisyMain));
    const resi = out.individuals.get("@P1@")!.events.find((e) => e.tag === "RESI")!;
    expect(resi.place?.raw).toBe("Stražišče,Kranj,Slovenia");
  });

  it("sharpens a generic locality from a main address using the old/new dual house-number form", () => {
    // Main's own ADDR for @I2@ uses "21a / 53" (a historical house number
    // alongside the later official one) — decomposePlace must strip the whole
    // tail to learn "Hafnarjeva pot" cleanly, not a garbled locality.
    const mainDual = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Kranj,Kranj,Slovenia
0 @I2@ INDI
1 BIRT
2 PLAC Stražišče,Kranj,Slovenia
2 ADDR Hafnarjeva pot 21a / 53
0 TRLR
`);
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 RESI
2 PLAC Kranj,Slovenia
2 ADDR Hafnarjeva pot 21/a
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(mainDual));
    const resi = out.individuals.get("@P1@")!.events.find((e) => e.tag === "RESI")!;
    expect(resi.place?.raw).toBe("Stražišče,Kranj,Slovenia");
    expect(resi.address?.raw).toBe("Hafnarjeva pot 21/a");
  });

  it("does not relocate an already-specific locality whose ADDR just echoes it before a house number", () => {
    // Main ties the *street* "Zgornje Bitnje" to the hamlet "Stražišče" (people
    // on that road were filed under Stražišče). An incoming record already named
    // "Zgornje Bitnje" with ADDR "Zgornje Bitnje 165" must stay put — the ADDR is
    // "locality + house number", not a disambiguating street.
    let g = `0 HEAD\n1 CHAR UTF-8\n`;
    for (let i = 1; i <= 8; i++)
      g += `0 @S${i}@ INDI\n1 BIRT\n2 PLAC Stražišče,Kranj,Slovenia\n2 ADDR Zgornje Bitnje ${i}\n`;
    g += `0 TRLR\n`;
    const main = dataset(g);
    const compare = dataset(
      `0 HEAD\n1 CHAR UTF-8\n0 @P1@ INDI\n1 BIRT\n` +
      `2 PLAC Zgornje Bitnje,Kranj,Slovenia\n2 ADDR Zgornje Bitnje 165\n0 TRLR\n`,
    );
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const birt = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birt.place?.raw).toBe("Zgornje Bitnje,Kranj,Slovenia");
    expect(birt.address?.raw).toBe("Zgornje Bitnje 165");
  });

  it("does not relocate a village-numbered address that shortens the locality's name", () => {
    // Village numbering often writes the settlement short: houses in "Breg ob
    // Savi" are addressed "Breg N". That name is not a street and identifies no
    // village of its own, so a record already filed in *another* Breg —
    // "Breg ob Kokri", a different municipality entirely — must stay where it
    // is. It used to be moved to Breg ob Savi while keeping Preddvor as its
    // municipality, inventing a place that exists nowhere.
    let g = `0 HEAD\n1 CHAR UTF-8\n`;
    for (let i = 1; i <= 8; i++)
      g += `0 @S${i}@ INDI\n1 BIRT\n2 PLAC Breg ob Savi,Kranj,Slovenia\n2 ADDR Breg ${i}\n`;
    g += `0 TRLR\n`;
    const main = dataset(g);
    const compare = dataset(
      `0 HEAD\n1 CHAR UTF-8\n0 @P1@ INDI\n1 BIRT\n` +
      `2 PLAC Breg ob Kokri,Preddvor,Slovenia\n2 ADDR Breg 12 (pd Boštek)\n0 TRLR\n`,
    );
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(main));
    const birt = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birt.place?.raw).toBe("Breg ob Kokri,Preddvor,Slovenia");
    expect(birt.address?.raw).toBe("Breg 12 (pd Boštek)");
    expect(report.placesReshaped).toBe(0);
  });

  it("does not carry a record into another municipality on the strength of a street name", () => {
    // The main ties "Hafnarjeva pot" to Stražišče, under Kranj. A record that
    // names Naklo — a municipality of its own — is not made more precise by
    // that: street names repeat from place to place, and Stražišče is nowhere
    // under Naklo. The street may narrow a locality, never replace one.
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 RESI
2 PLAC Naklo,Naklo,Slovenia
2 ADDR Hafnarjeva pot 5
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const resi = out.individuals.get("@P1@")!.events.find((e) => e.tag === "RESI")!;
    expect(resi.place?.raw).toBe("Naklo,Naklo,Slovenia");
  });

  it("does not append a country to itself as its own parent level", () => {
    // One record written "Italy, Italy" (an import repeating the country as a
    // municipality) used to teach that the parent of Italy is Italy, so every
    // plain "Italy" in the file was doubled. Nothing stands above a country.
    const main = dataset(
      `0 HEAD\n1 CHAR UTF-8\n` +
      `0 @I1@ INDI\n1 BIRT\n2 PLAC Italy, Italy\n` +
      `0 @I2@ INDI\n1 BIRT\n2 PLAC Kranj, Kranj, Slovenia\n2 ADDR Kidričeva 38\n0 TRLR\n`,
    );
    const compare = dataset(
      `0 HEAD\n1 CHAR UTF-8\n0 @P1@ INDI\n1 BIRT\n2 PLAC Italy\n0 TRLR\n`,
    );
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const birt = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birt.place?.raw).toBe("Italy");
  });

  it("keeps a 'po domače' house name once when a dangling dash precedes it in the ADDR", () => {
    const main = dataset(
      `0 HEAD\n1 CHAR UTF-8\n` +
      `0 @I1@ INDI\n1 BIRT\n2 PLAC Zgornje Bitnje,Kranj,Slovenia\n2 ADDR Zgornje Bitnje 7\n0 TRLR\n`,
    );
    const compare = dataset(
      `0 HEAD\n1 CHAR UTF-8\n0 @P1@ INDI\n1 BIRT\n` +
      `2 PLAC Zgornje Bitnje,Kranj,Slovenia\n2 ADDR Zgornje Bitnje 42 - (pd V dolini)\n0 TRLR\n`,
    );
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const birt = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birt.address?.raw).toBe("Zgornje Bitnje 42 (pd V dolini)");
  });

  it("sharpens a generic locality from the street alone when there's no AGNC", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @P1@ INDI
1 BIRT
2 PLAC Kranj,Slovenia
2 ADDR Hafnarjeva pot 7
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(main));
    const birth = out.individuals.get("@P1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birth.place?.raw).toBe("Stražišče,Kranj,Slovenia");
  });
});

// --- place-layout detection ------------------------------------------------

describe("detectPlaceLayout", () => {
  it("detects Renko-style structured PLAC + separate ADDR", () => {
    const placs = [
      "Kuželj,Kostel,Slovenia",
      "Srednje Bitnje,Kranj,Slovenia",
      "Spodnje Bitnje,Kranj,Slovenia",
      "Stara Sušica,Primorje-Gorski Kotar,Croatia",
    ];
    // ~30% of places carry an ADDR line, as in the Renko file.
    expect(detectPlaceLayout(placs, 2)).toBe("structured-addr");
  });

  it("detects Brother's Keeper packed PLAC (country in parens, parish inline)", () => {
    const placs = [
      "Kranj (Slovenija), Kidričeva 38/a (porodnišnica)",
      "Jesenice (Slovenija), Cesta revolucije 2/b - župnija Jesenice",
      "Jesenice (Slovenija)",
      "Podčetrtek (Slovenija), Podčetrtek 52 - župnija Šmarje pri Jelšah",
    ];
    expect(detectPlaceLayout(placs, 0)).toBe("packed-plac");
  });

  it("detects address-only single-part places", () => {
    expect(detectPlaceLayout(["Zgornje Bitnje 52", "Kuželj 22", "Krasinec 16"], 0)).toBe(
      "address-only",
    );
  });

  it("detects structured PLAC + ADDR when only a few places have a house", () => {
    // Geocoded place by place: forty places, three house numbers — all in ADDR.
    const placs = [
      ...Array.from({ length: 30 }, () => "Vrba, Žirovnica, Slovenija"),
      ...Array.from({ length: 10 }, () => "Kranj, Kranj, Slovenija"),
    ];
    expect(detectPlaceLayout(placs, 3)).toBe("structured-addr");
    // A house number written into the places themselves is another convention.
    expect(detectPlaceLayout([...placs, "Vrba 1", "Vrba 7"], 3)).toBe("plain-structured");
    // One ADDR line is no convention yet.
    expect(detectPlaceLayout(placs, 1)).toBe("plain-structured");
  });

  it("detects a plain comma hierarchy with no embedded addresses", () => {
    expect(detectPlaceLayout(["Kranj, Slovenia", "Bled, Slovenia"], 0)).toBe(
      "plain-structured",
    );
  });

  it("returns unknown when there are no places", () => {
    expect(detectPlaceLayout([], 0)).toBe("unknown");
  });

  it("is not talked out of a layout by the places the file says it does not know", () => {
    // A parish file writing "____" on two events in five: the placeholders say
    // nothing about how the known places are written, and counted in they put
    // every share under its bar and left the file with no layout at all.
    const real = ["Zgornje Bitnje 52", "Kuželj 22", "Krasinec 16", "Poljane", "Lučine"];
    const placs = [...real, ...Array.from({ length: 20 }, () => "____")];
    expect(detectPlaceLayout(placs, 0)).toBe("address-only");
  });

  it("still has nothing to say about a file whose places are all placeholders", () => {
    expect(detectPlaceLayout(["____", "----", "…"], 0)).toBe("unknown");
  });
});

// --- numeric date formats --------------------------------------------------

describe("formatGedDate — CAL and EST", () => {
  it("writes the approximation keyword back instead of ABT", () => {
    const profile = inferDateProfile(["20.02.1989", "01.12.1990", "31.07.1888"]);
    expect(formatGedDate(parseDate("CAL 5 MAR 1850"), profile)).toBe("CAL 05.03.1850");
    expect(formatGedDate(parseDate("Estimated 1850"), profile)).toBe("EST 1850");
    expect(formatGedDate(parseDate("ca. 1850"), profile)).toBe("ABT 1850");
  });
});

describe("entryDate — a typed date in the file's style", () => {
  const numeric = inferDateProfile(["20.02.1989", "01.12.1990", "31.07.1888"]);
  const words = inferDateProfile([]);

  it("writes shorthand and local words as the standard keywords", () => {
    expect(entryDate("~1850", words, "DMY")).toBe("ABT 1850");
    expect(entryDate("okoli 5. 3. 1850", words, "DMY")).toBe("ABT 5 MAR 1850");
    expect(entryDate("<1850", words, "DMY")).toBe("BEF 1850");
    expect(entryDate("1850-1860", words, "DMY")).toBe("BET 1850 AND 1860");
    expect(entryDate("med 1850 in 1860", words, "DMY")).toBe("BET 1850 AND 1860");
    expect(entryDate("od 1850 do 1860", words, "DMY")).toBe("FROM 1850 TO 1860");
  });

  it("reads back the signs the date display writes", () => {
    expect(entryDate(">5. 3. 1850", numeric, "DMY")).toBe("AFT 05.03.1850");
    expect(entryDate("1850–1860", words, "DMY")).toBe("BET 1850 AND 1860");
    expect(entryDate("5. 3. 1850 – 6. 4. 1860", words, "DMY")).toBe("BET 5 MAR 1850 AND 6 APR 1860");
    expect(entryDate("5.3.1850-6.4.1860", words, "DMY")).toBe("BET 5 MAR 1850 AND 6 APR 1860");
    expect(entryDate("1850-06-03 – 1860-06-03", words, "DMY")).toBe("BET 3 JUN 1850 AND 3 JUN 1860");
    expect(entryDate("1850 → 1860", words, "DMY")).toBe("FROM 1850 TO 1860");
    expect(entryDate("1850 →", words, "DMY")).toBe("FROM 1850");
    expect(entryDate("→ 1860", words, "DMY")).toBe("TO 1860");
    expect(entryDate("5.3.1850–6.4.1860", words, "DMY", { period: true })).toBe("FROM 5 MAR 1850 TO 6 APR 1860");
    // An ISO date's own hyphens never split it into a range.
    expect(entryDate("1850-06-03", words, "DMY")).toBe("3 JUN 1850");
    expect(entryDate("1850-06", words, "DMY")).toBe("1850-06");
    expect(entryDate("~ 1850 - 1860", words, "DMY")).toBe("~ 1850 - 1860");
  });

  it("writes the file's own layout, reading numbers in the file's order", () => {
    expect(entryDate("5 mar 1850", numeric, "DMY")).toBe("05.03.1850");
    expect(entryDate("5.3.1850", words, "DMY")).toBe("5 MAR 1850");
    expect(entryDate("5.3.1850", words, "MDY")).toBe("3 MAY 1850");
  });

  it("reads a year span as a period in a field that holds one", () => {
    expect(entryDate("1850-1900", words, "DMY", { period: true })).toBe("FROM 1850 TO 1900");
    expect(entryDate("BET 1850 AND 1900", words, "DMY", { period: true })).toBe("BET 1850 AND 1900");
    expect(entryDate("1850-1900", words, "DMY")).toBe("BET 1850 AND 1900");
  });

  it("keeps what it cannot restate as typed", () => {
    expect(entryDate("  ", words, "DMY")).toBe("");
    expect(entryDate("pred vojno", words, "DMY")).toBe("pred vojno");
    expect(entryDate("1850/51", words, "DMY")).toBe("1850/51");
    expect(entryDate("@#DJULIAN@ 5 MAR 1700", words, "DMY")).toBe("@#DJULIAN@ 5 MAR 1700");
  });
});

describe("inferDateProfile (numeric)", () => {
  it("detects DD.MM.YYYY (European, dotted)", () => {
    const p = inferDateProfile(["20.02.1989", "01.12.1990", "31.07.1888"]);
    expect(p.numeric).toEqual({
      order: "DMY",
      separator: ".",
      padDay: true,
      padMonth: true,
    });
  });

  it("detects MM/DD/YYYY (US, slashed) from a day > 12", () => {
    const p = inferDateProfile(["02/20/1989", "7/4/1776"]);
    expect(p.numeric?.order).toBe("MDY");
    expect(p.numeric?.separator).toBe("/");
  });

  it("defaults ambiguous slashed dates to MDY", () => {
    const p = inferDateProfile(["02/03/1989", "05/06/1990"]);
    expect(p.numeric?.order).toBe("MDY");
  });

  it("detects YYYY-MM-DD (ISO)", () => {
    const p = inferDateProfile(["1989-02-20", "1990-12-01"]);
    expect(p.numeric).toMatchObject({ order: "YMD", separator: "-" });
  });

  it("leaves month-word mains non-numeric", () => {
    const p = inferDateProfile(["20 FEB 1989", "1 JAN 1990"]);
    expect(p.numeric).toBeUndefined();
  });
});

describe("formatGedDate (numeric output)", () => {
  it("renders into a DD.MM.YYYY main style", () => {
    const profile = inferDateProfile(["20.02.1989"]);
    expect(formatGedDate(parseDate("12 FEB 1900"), profile)).toBe("12.02.1900");
    expect(formatGedDate(parseDate("FEB 1900"), profile)).toBe("02.1900");
    expect(formatGedDate(parseDate("1900"), profile)).toBe("1900");
    expect(formatGedDate(parseDate("ABT 5 JAN 1880"), profile)).toBe("ABT 05.01.1880");
  });

  it("renders into a YYYY-MM-DD main style", () => {
    const profile = inferDateProfile(["1989-02-20"]);
    expect(formatGedDate(parseDate("12 FEB 1900"), profile)).toBe("1900-02-12");
  });

  it("writes a month and year with the month word in a year-first style, so it reads back", () => {
    // "1850-03" and "1850.03.__" are not dates, and "1850/03" reads as a dual year.
    for (const sample of ["1989-02-20", "1989.02.20", "1989/02/20"]) {
      const profile = inferDateProfile([sample]);
      expect(formatGedDate(parseDate("MAR 1850"), profile)).toBe("MAR 1850");
      expect(formatGedDate(parseDate("ABT MAR 1850"), profile)).toBe("ABT MAR 1850");
      expect(parseDate(formatGedDate(parseDate("03.1850"), profile))).toMatchObject({ year: 1850, month: 3 });
      expect(formatGedDate(parseDate("MAR 1850"), { ...profile, numeric: { ...profile.numeric!, placeholder: "_" } })).toBe("MAR 1850");
    }
  });

  it("keeps a dual year of four digits, as of two", () => {
    const profile = inferDateProfile(["20.02.1989"]);
    expect(formatGedDate(parseDate("5 FEB 1700/1701"), profile)).toBe("5 FEB 1700/1701");
    expect(formatGedDate(parseDate("5 FEB 1700/01"), profile)).toBe("5 FEB 1700/01");
    expect(entryDate("5 FEB 1700/1701", profile, "DMY")).toBe("5 FEB 1700/1701");
    // A bare year range is still a range, not a dual year.
    expect(entryDate("1785/1810", profile, "DMY")).toBe("BET 1785 AND 1810");
  });

  it("keeps a date phrase in brackets as the phrase it is", () => {
    const profile = inferDateProfile(["20.02.1989"]);
    expect(formatGedDate(parseDate("(ABT 1810)"), profile)).toBe("(ABT 1810)");
  });

  it("keeps a date that names its calendar exactly as written", () => {
    // Reshaping "@#DJULIAN@ 14 JAN 1700" to "14.01.1700" would restate a Julian
    // date as a Gregorian one ten days from where the file put it.
    const profile = inferDateProfile(["20.02.1989"]);
    for (const raw of [
      "@#DJULIAN@ 14 JAN 1700",
      "JULIAN 14 JAN 1700",
      "ABT @#DJULIAN@ 1700",
      "@#DGREGORIAN@ 14 JAN 1700",
      "@#DHEBREW@ 5 TSH 5760",
      "@#DFRENCH R@ 1 VEND 1",
    ]) {
      expect(formatGedDate(parseDate(raw), profile)).toBe(raw);
    }
  });

  it("keeps a date before the common era exactly as written", () => {
    const profile = inferDateProfile(["20.02.1989"]);
    expect(formatGedDate(parseDate("1 JAN 44 B.C."), profile)).toBe("1 JAN 44 B.C.");
    expect(formatGedDate(parseDate("44 BCE"), profile)).toBe("44 BCE");
  });

  it("keeps a date in the first century exactly as written", () => {
    // "05.01.50" would read back as 1950.
    const profile = inferDateProfile(["20.02.1989"]);
    expect(formatGedDate(parseDate("5 JAN 050"), profile)).toBe("5 JAN 050");
    expect(formatGedDate(parseDate("BET 1900 AND 3 MAR 012"), profile)).toBe("BET 1900 AND 3 MAR 012");
  });
});

describe("unknown-date placeholders", () => {
  // A main that pads unknown components ("__.05.1900", ".__.____").
  const profile = inferDateProfile(["20.02.1989", "__.05.1888", ".__.____"]);

  it("detects the main's placeholder character", () => {
    expect(profile.numeric).toMatchObject({ order: "DMY", separator: ".", placeholder: "_" });
  });

  it("fills a missing day beneath a known month", () => {
    expect(formatGedDate(parseDate("FEB 1900"), profile)).toBe("__.02.1900");
    expect(formatGedDate(parseDate("_.9.1911"), profile)).toBe("__.09.1911");
  });

  it("re-renders a fully-unknown date in the main's placeholder layout", () => {
    expect(formatGedDate(parseDate(".__.____"), profile)).toBe("__.__.____");
    expect(formatGedDate(parseDate("__.__.____"), profile)).toBe("__.__.____");
  });

  it("keeps year-only and full dates unchanged", () => {
    expect(formatGedDate(parseDate("1900"), profile)).toBe("1900");
    expect(formatGedDate(parseDate(".__.1945"), profile)).toBe("1945");
    expect(formatGedDate(parseDate("12 FEB 1900"), profile)).toBe("12.02.1900");
  });

  it("without a placeholder convention, drops unknown parts and keeps raw", () => {
    const plain = inferDateProfile(["20.02.1989"]);
    expect(formatGedDate(parseDate("FEB 1900"), plain)).toBe("02.1900");
    expect(formatGedDate(parseDate(".__.____"), plain)).toBe(".__.____");
  });
});

describe("normalizeDataset (placeholder-date dropping)", () => {
  const COMPARE_PH = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jožef /Porenta/
1 BIRT
2 DATE ABT 1745
1 DEAT
2 DATE .__.____
2 PLAC Spodnje Bitnje
0 TRLR
`;

  it("strips an all-placeholder DATE when the main has no placeholder convention", () => {
    // Main writes real numeric dates only — no "__.__.____" house style.
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 20.02.1989
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(dataset(COMPARE_PH), inferMainProfile(main));
    const death = out.individuals.get("@I1@")!.events.find((e) => e.tag === "DEAT")!;
    expect(death.date).toBeUndefined();
    expect(death.place?.raw).toBe("Spodnje Bitnje"); // the rest of the event is untouched
    expect(report.dateExamples).toContainEqual({ before: ".__.____", after: "(blank)" });
  });

  it("keeps and reshapes a placeholder DATE when the main uses one", () => {
    // Main pads unknown components ("__.__.____") — two such values establish
    // it as a house convention, so the incoming placeholder is kept, not dropped.
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE __.05.1888
1 DEAT
2 DATE .__.____
0 @I2@ INDI
1 BIRT
2 DATE 20.02.1989
0 TRLR
`);
    const { dataset: out } = normalizeDataset(dataset(COMPARE_PH), inferMainProfile(main));
    const death = out.individuals.get("@I1@")!.events.find((e) => e.tag === "DEAT")!;
    expect(death.date?.raw).toBe("__.__.____");
  });
});

describe("normalizeDataset (placeholder-place dropping)", () => {
  const MAIN_PLAIN = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Jama, Kranj, Slovenia
0 TRLR
`;

  function normalizeCompare(compare: string) {
    const { dataset: out, report } = normalizeDataset(dataset(compare), inferMainProfile(dataset(MAIN_PLAIN)));
    return { indi: out.individuals.get("@I1@")!, report };
  }

  it("drops an all-placeholder PLAC so it stops showing as a difference", () => {
    const { indi, report } = normalizeCompare(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE ABT 1670
2 PLAC ----
1 DEAT
2 PLAC unknown
0 TRLR
`);
    expect(indi.events.find((e) => e.tag === "BIRT")!.place).toBeUndefined();
    expect(indi.events.find((e) => e.tag === "BIRT")!.date?.raw).toBe("ABT 1670"); // rest of the event untouched
    expect(indi.events.find((e) => e.tag === "DEAT")!.place).toBeUndefined();
    expect(report.placeExamples).toContainEqual({ before: "----", after: "(blank)" });
  });

  it("drops a placeholder written out part by part, and a placeholder ADDR", () => {
    const { indi } = normalizeCompare(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 RESI
2 PLAC ????, ????
2 ADDR N.N.
0 TRLR
`);
    const resi = indi.events.find((e) => e.tag === "RESI")!;
    expect(resi.place).toBeUndefined();
    expect(resi.address).toBeUndefined();
  });

  // The incoming file is being reshaped to the house style anyway, so its
  // stray spaces are tidied before they reach the merged file. (One's own file
  // is left alone — see the bulk-normalize test.)
  it("still tidies whitespace in an incoming place value", () => {
    const { indi } = normalizeCompare(
      ["0 HEAD", "1 CHAR UTF-8", "0 @I1@ INDI", "1 BIRT", "2 PLAC Jama,  Kranj, Slovenia ", "0 TRLR"].join("\n"),
    );
    const plac = indi.raw.children.find((c) => c.tag === "BIRT")!.children.find((c) => c.tag === "PLAC")!;
    expect(plac.value).toBe("Jama, Kranj, Slovenia");
  });

  it("keeps a place where any part is real", () => {
    const { indi } = normalizeCompare(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC ----, Kranj, Slovenia
0 TRLR
`);
    expect(indi.events.find((e) => e.tag === "BIRT")!.place?.raw).toBe("----, Kranj, Slovenia");
  });

  it("keeps a placeholder PLAC that carries a subtree, so nothing else is lost", () => {
    const { indi } = normalizeCompare(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC ----
3 NOTE the parish register gives no place
0 TRLR
`);
    expect(indi.events.find((e) => e.tag === "BIRT")!.place?.raw).toBe("----");
  });

  it("leaves placeholder places alone when place normalization is switched off", () => {
    const { dataset: out } = normalizeDataset(
      dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC ----
0 TRLR
`),
      inferMainProfile(dataset(MAIN_PLAIN)),
      undefined,
      { dates: true, places: false, links: true, names: true, vendorTags: true },
    );
    expect(out.individuals.get("@I1@")!.events[0].place?.raw).toBe("----");
  });
});

describe("parseDate (2-digit years)", () => {
  it("expands 2-digit years in numeric dates (window picks the 1900s for 32–99)", () => {
    expect(parseDate("20.02.89", "DMY")).toMatchObject({ day: 20, month: 2, year: 1989 });
    expect(parseDate("3/7/76", "MDY")).toMatchObject({ month: 3, day: 7, year: 1976 });
  });

  it("expands 2-digit years disambiguated by a month word", () => {
    expect(parseDate("5 JAN 89")).toMatchObject({ day: 5, month: 1, year: 1989 });
    expect(parseDate("JAN 50")).toMatchObject({ month: 1, year: 1950 });
  });

  it("re-renders an expanded 2-digit year in the main's full-year style", () => {
    const profile = inferDateProfile(["20 Feb 1989"]);
    expect(formatGedDate(parseDate("03.06.88", "DMY"), profile)).toBe("3 Jun 1988");
  });
});

describe("date qualifiers", () => {
  const profile = inferDateProfile(["20 Feb 1989"]); // D Mmm YYYY, abbr, title

  it("treats ABT / ABOUT / ~ / CCA / CIRCA / CA as the same 'about'", () => {
    for (const raw of ["ABT 1900", "ABOUT 1900", "~1900", "~ 1900",
      "CCA 1900", "CCA. 1900", "CIRCA 1900", "CA 1900", "Cir 1900"]) {
      expect(parseDate(raw).qualifier).toBe("about");
      // All normalize to a single canonical token in the output.
      expect(formatGedDate(parseDate(raw), profile)).toBe("ABT 1900");
    }
    // EST is "about" too, but a standard keyword of its own that is kept.
    expect(parseDate("EST 1900").qualifier).toBe("about");
    expect(formatGedDate(parseDate("EST 1900"), profile)).toBe("EST 1900");
  });

  it("normalizes an about-qualified full date and its inner date style", () => {
    expect(formatGedDate(parseDate("CCA 5 JAN 1880"), profile)).toBe("ABT 5 Jan 1880");
  });

  it("supports FROM…TO ranges, normalizing both endpoints", () => {
    expect(formatGedDate(parseDate("FROM 5 JAN 1900 TO 3 MAR 1905"), profile)).toBe(
      "FROM 5 Jan 1900 TO 3 Mar 1905",
    );
    // Endpoints in a numeric source are reformatted to the main style too.
    expect(formatGedDate(parseDate("FROM 05.01.1900 TO 03.03.1905", "DMY"), profile)).toBe(
      "FROM 5 Jan 1900 TO 3 Mar 1905",
    );
  });

  it("supports BET…AND ranges", () => {
    expect(formatGedDate(parseDate("BET 1900 AND 1905"), profile)).toBe(
      "BET 1900 AND 1905",
    );
  });

  it("preserves loose dash/slash year ranges as written", () => {
    expect(formatGedDate(parseDate("1830-1850"), profile)).toBe("1830-1850");
    expect(formatGedDate(parseDate("1785 - 1810"), profile)).toBe("1785 - 1810");
    expect(formatGedDate(parseDate("1770/1785"), profile)).toBe("1770/1785");
  });
});

describe("normalizeDataset (numeric conversion)", () => {
  const numericMain = (dates: string[]) => `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
${dates.map((d) => `1 EVEN\n2 DATE ${d}`).join("\n")}
0 TRLR
`;

  it("converts month-word compare dates to the main's DD.MM.YYYY", () => {
    const profile = inferMainProfile(dataset(numericMain(["20.02.1989", "01.05.1990"])));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 5 JAN 1885
0 TRLR
`;
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const birth = out.individuals.get("@I1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birth.date?.raw).toBe("05.01.1885");
  });

  it("converts the main's example (D Mmm YYYY) from a numeric compare file", () => {
    // Main like Renko-Rakar-Jekovec-Pezdirc.ged: "20 Feb 1989".
    const profile = inferMainProfile(dataset(numericMain(["20 Feb 1989", "1 May 1990"])));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 03.06.1885
0 TRLR
`;
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const birth = out.individuals.get("@I1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(birth.date?.raw).toBe("3 Jun 1885");
  });

  it("uses the compare file's own order to disambiguate its numeric dates", () => {
    // Main is month-word; compare is unambiguously MDY (a 02/20 proves it).
    const profile = inferMainProfile(dataset(numericMain(["20 Feb 1989"])));
    const compare = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 02/20/1885
1 DEAT
2 DATE 05/06/1950
0 TRLR
`;
    const { dataset: out } = normalizeDataset(dataset(compare), profile);
    const events = out.individuals.get("@I1@")!.events;
    expect(events.find((e) => e.tag === "BIRT")?.date?.raw).toBe("20 Feb 1885");
    // 05/06 is read as MDY (May 6), per the file's detected order.
    expect(events.find((e) => e.tag === "DEAT")?.date?.raw).toBe("6 May 1950");
  });
});

describe("normalizeDataset (unknown-name placeholders)", () => {
  // A main that leaves unknown name parts blank (Marija has no surname slot).
  const blankMain = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija //
0 @I2@ INDI
1 NAME Janez /Novak/
0 TRLR
`);

  // A main that marks unknown surnames with the literal token "NN".
  const nnMain = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /NN/
0 @I2@ INDI
1 NAME Ana /NN/
0 @I3@ INDI
1 NAME Janez /Novak/
0 TRLR
`);

  it("strips placeholder surnames when the main leaves unknown parts blank", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jožef /____/
2 GIVN Jožef
2 SURN ____
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(blankMain));
    const indi = out.individuals.get("@I1@")!;
    const nameNode = indi.raw.children.find((c) => c.tag === "NAME")!;
    expect(indi.names[0].surname).toBeUndefined();
    expect(indi.names[0].given).toBe("Jožef");
    // The empty surname slot is preserved, but the placeholder text is gone.
    expect(nameNode.value).toBe("Jožef //");
    expect(nameNode.children.some((c) => c.tag === "SURN")).toBe(false);
    expect(report.unknownNamesReshaped).toBe(1);
    expect(report.unknownNameExamples[0]).toEqual({ before: "____", after: "(blank)" });
  });

  it("rewrites placeholders to the main's token when it uses one", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jožef /????/
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(nnMain));
    expect(out.individuals.get("@I1@")!.names[0].surname).toBe("NN");
    expect(report.unknownNamesReshaped).toBe(1);
  });

  it("cleans an unknown given name too", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME ??? /Novak/
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(blankMain));
    const indi = out.individuals.get("@I1@")!;
    const name = indi.names[0];
    expect(name.given).toBeUndefined();
    expect(name.surname).toBe("Novak");
    expect(indi.raw.children.find((c) => c.tag === "NAME")!.value).toBe("/Novak/");
  });

  it("leaves a real one-letter initial untouched", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME N /Novak/
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(blankMain));
    expect(out.individuals.get("@I1@")!.names[0].given).toBe("N");
    expect(report.unknownNamesReshaped).toBe(0);
  });

  it("strips a placeholder SURN sub-tag shadowed by a real slash surname", () => {
    // The displayed surname is real, but a stale placeholder lingers in SURN.
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jožef /Novak/
2 SURN ____
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(blankMain));
    const nameNode = out.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "NAME")!;
    expect(nameNode.value).toBe("Jožef /Novak/");
    expect(nameNode.children.some((c) => c.tag === "SURN")).toBe(false);
    expect(report.unknownNamesReshaped).toBe(1);
  });

  it("cleans a placeholder surname carried only in a SURN sub-tag (no slash)", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jožef
2 GIVN Jožef
2 SURN NN
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(blankMain));
    const indi = out.individuals.get("@I1@")!;
    expect(indi.names[0].given).toBe("Jožef");
    expect(indi.names[0].surname).toBeUndefined();
    expect(indi.raw.children.find((c) => c.tag === "NAME")!.children.some((c) => c.tag === "SURN")).toBe(false);
    expect(report.unknownNamesReshaped).toBe(1);
  });

  it("counts a redundant value+SURN placeholder pair once", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jožef /NN/
2 SURN NN
0 TRLR
`);
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(blankMain));
    const nameNode = out.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "NAME")!;
    expect(nameNode.value).toBe("Jožef //");
    expect(nameNode.children.some((c) => c.tag === "SURN")).toBe(false);
    expect(report.unknownNamesReshaped).toBe(1);
  });

  it("rewrites a placeholder SURN sub-tag to the main's token", () => {
    const compare = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jožef /____/
2 SURN ____
0 TRLR
`);
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(nnMain));
    const nameNode = out.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "NAME")!;
    expect(nameNode.value).toBe("Jožef /NN/");
    expect(nameNode.children.find((c) => c.tag === "SURN")!.value).toBe("NN");
  });

  it("detects the main's NN token convention", () => {
    expect(inferMainProfile(nnMain).unknownName).toEqual({ form: "token", token: "NN" });
    expect(inferMainProfile(blankMain).unknownName).toEqual({ form: "blank" });
  });

  it("keeps the NN convention despite many half-known names", () => {
    // Ordinary incomplete data (known surname, blank given) is not blank-convention
    // evidence: it must not drown out the explicit NN token.
    const halfKnown = Array.from({ length: 20 }, (_, i) =>
      `0 @H${i}@ INDI\n1 NAME /Novak${i}/`,
    ).join("\n");
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /NN/
0 @I2@ INDI
1 NAME Ana /NN/
${halfKnown}
0 TRLR
`);
    expect(inferMainProfile(main).unknownName).toEqual({ form: "token", token: "NN" });
  });

  it("uses the blank convention when fully-blank names outnumber tokens", () => {
    const main = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME //
0 @I2@ INDI
1 NAME //
0 @I3@ INDI
1 NAME Janez /NN/
0 TRLR
`);
    expect(inferMainProfile(main).unknownName).toEqual({ form: "blank" });
  });
});

describe("place FORM vocabulary", () => {
  // Three shapes the file labels itself: a Slovenian three-part place, a
  // German one (same depth, different word for the middle level) and a
  // two-part place. The wording is per country, so it can only be reused for
  // the country it was learned from.
  const labelled = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Zabukovje,Sevnica,Slovenija
3 FORM Place,Upravna Enota,Country
1 DEAT
2 PLAC Mainz,Rheinland-Pfalz,Nemčija
3 FORM Place,Bundesland,Country
0 @I2@ INDI
1 BIRT
2 PLAC Zagreb,Hrvaška
3 FORM Place,Country
0 TRLR`;

  it("learns each country's own wording, per depth", () => {
    const fmt = inferPlaceExportFormat(dataset(labelled));
    expect(placeFormFor(fmt, "Bled,Radovljica,Slovenija", "Slovenija")).toBe("Place,Upravna Enota,Country");
    expect(placeFormFor(fmt, "Trier,Rheinland-Pfalz,Nemčija", "Nemčija")).toBe("Place,Bundesland,Country");
    expect(placeFormFor(fmt, "Split,Hrvaška", "Hrvaška")).toBe("Place,Country");
  });

  it("does not carry one country's wording over to another", () => {
    const fmt = inferPlaceExportFormat(dataset(labelled));
    // Three-part places exist in two countries and are worded differently, so
    // there is nothing to say about a third country's three-part place.
    expect(placeFormFor(fmt, "Trst,Furlanija,Italija", "Italija")).toBeUndefined();
  });

  it("reuses a wording the file applies to every country alike", () => {
    const uniform = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Zabukovje,Sevnica,Slovenija
3 FORM Place,Municipality,Country
1 DEAT
2 PLAC Mainz,Rheinland-Pfalz,Nemčija
3 FORM Place,Municipality,Country
0 TRLR`;
    const fmt = inferPlaceExportFormat(dataset(uniform));
    expect(placeFormFor(fmt, "Trst,Furlanija,Italija", "Italija")).toBe("Place,Municipality,Country");
  });

  it("ignores a FORM that doesn't label the place it sits on", () => {
    const mismatched = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Slovenija,Slovenija
3 FORM Place,Upravna Enota,Country
0 TRLR`;
    const fmt = inferPlaceExportFormat(dataset(mismatched));
    expect(fmt.forms).toBeUndefined();
  });

  it("says nothing about a file that writes no FORM", () => {
    const plain = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Zabukovje,Sevnica,Slovenija
0 TRLR`;
    const fmt = inferPlaceExportFormat(dataset(plain));
    expect(fmt.forms).toBeUndefined();
    expect(placeFormFor(fmt, "Bled,Radovljica,Slovenija", "Slovenija")).toBeUndefined();
  });
});
