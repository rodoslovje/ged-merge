import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { validateConformance } from "../tools/conformance/conformance";
import { applyFormatOverrides } from "./formatOverrides";
import { normalizeDataset } from "./normalize";
import { inferMainProfile } from "./profile";
import { targetFormatOverrides } from "./target";

// An incoming file's source records take the main's coverage shape and date
// style on load, as its people and families do.
const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const wrap = (version: string, body: string) => `0 HEAD\n1 GEDC\n2 VERS ${version}\n1 CHAR UTF-8\n${body}0 TRLR\n`;

const FLAT =
  "0 @S1@ SOUR\n1 TITL Krstna knjiga / Taufbuch - 02329 | Stara Loka\n1 PLAC Stara Loka\n1 DATE 1790-1803\n";
const STANDARD = (date: string) =>
  `0 @S1@ SOUR\n1 TITL Krstna knjiga / Taufbuch - 02329 | Stara Loka\n1 DATA\n2 EVEN BIRT\n3 DATE ${date}\n3 PLAC Stara Loka\n`;
const PERSON = (date: string) => `0 @I1@ INDI\n1 NAME Janez /Novak/\n1 BIRT\n2 DATE ${date}\n2 SOUR @S1@\n`;

describe("incoming source records", () => {
  it("are restated in a standard main's DATA > EVEN shape (Master file)", () => {
    const main = dataset(wrap("5.5.1", PERSON("1 MAR 1800") + STANDARD("FROM 1790 TO 1803")));
    const compare = dataset(wrap("5.5.1", PERSON("1 MAR 1800") + FLAT));
    const { dataset: out, report } = normalizeDataset(compare, inferMainProfile(main));
    const text = serializeGedcom(out.records);
    expect(text).toMatch(/1 DATA\n2 EVEN BIRT\n3 DATE FROM 1790 TO 1803\n3 PLAC Stara Loka/);
    expect(text).not.toMatch(/^1 (PLAC|DATE) /m);
    expect(report.coverageReshaped).toBe(1);
  });

  it("are flattened into a vendor main's program fields (Master file)", () => {
    const main = dataset(wrap("5.5.1", PERSON("1 MAR 1800") + FLAT));
    const compare = dataset(wrap("5.5.1", PERSON("1 MAR 1800") + STANDARD("FROM 1790 TO 1803")));
    const text = serializeGedcom(normalizeDataset(compare, inferMainProfile(main)).dataset.records);
    expect(text).toMatch(/1 PLAC Stara Loka/);
    expect(text).toMatch(/1 DATE 1790-1803/);
    expect(text).not.toContain("2 EVEN");
  });

  it("follow the main's date style", () => {
    const main = dataset(wrap("5.5.1", PERSON("01.03.1800") + "0 @I2@ INDI\n1 BIRT\n2 DATE 15.11.1802\n" + STANDARD("FROM 1790 TO 1803")));
    const compare = dataset(wrap("5.5.1", PERSON("1 MAR 1800") + STANDARD("FROM 3 MAR 1790 TO 1803")));
    const text = serializeGedcom(normalizeDataset(compare, inferMainProfile(main)).dataset.records);
    expect(text).toContain("2 DATE 01.03.1800");
    expect(text).toContain("3 DATE FROM 03.03.1790 TO 1803");
  });

  it.each(["5.5.1", "7.0"] as const)("leave nothing for a strict %s main to find", (version) => {
    // The main writes no coverage of its own; the strict target asks for the
    // standard shape whatever the incoming file wrote.
    const main = dataset(wrap(version, PERSON("1 MAR 1800")));
    const compare = dataset(wrap(version, PERSON("1 MAR 1800") + FLAT));
    const profile = applyFormatOverrides(inferMainProfile(main), targetFormatOverrides({}, { strict: true, version }));
    const { dataset: out } = normalizeDataset(compare, profile);
    const text = serializeGedcom(out.records);
    expect(text).toMatch(/1 DATA\n2 EVEN BIRT\n3 DATE FROM 1790 TO 1803/);
    // The header these fixtures share is the main's too: only what the
    // sources add would differ.
    expect(validateConformance(out)).toEqual(validateConformance(main));
  });
});
