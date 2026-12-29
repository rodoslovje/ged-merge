import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { individualFieldRows } from "../review/fields";
import { decisionKey, type CandidateDecision } from "../review/types";
import { targetFormatOverrides } from "../normalize/target";
import { validateConformance } from "../tools/conformance/conformance";
import { mergeDecisions } from "./merge";

/**
 * What an incoming event says beyond its date and place — the people it names,
 * the bare fact that it happened — reaches the main file, written in the main's
 * target version.
 */

const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const wrap = (version: string, body: string) => `0 HEAD\n1 GEDC\n2 VERS ${version}\n1 CHAR UTF-8\n${body}0 TRLR\n`;
const tr = (key: string) => key;
const strict = (version: "5.5.1" | "7.0") => targetFormatOverrides({}, { strict: true, version });

describe("a family event's associations", () => {
  // The couple and a witness are in both files; the incoming wedding names the
  // witness (matched) and a second one the file records by name alone.
  const main = dataset(wrap("7.0",
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
      "0 @I3@ INDI\n1 NAME Anton /Zupan/\n1 SEX M\n" +
      "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1900\n"));
  const compare = dataset(wrap("7.0",
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
      "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
      "0 @P3@ INDI\n1 NAME Anton /Zupan/\n1 SEX M\n" +
      "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 1900\n" +
      "2 ASSO @P3@\n3 ROLE WITN\n2 ASSO @VOID@\n3 PHRASE Jakob Pirc\n3 ROLE WITN\n"));
  const matches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
      { mainId: "@I3@", compareId: "@P3@" },
    ],
  } as never;
  const decisions = () => new Map<string, CandidateDecision>([
    [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    [decisionKey("individual", "@I3@", "@P3@"), { status: "confirmed", fields: {} }],
  ]);

  it("are offered on a row of their own", () => {
    const rows = individualFieldRows(tr, main.individuals.get("@I1@"), compare.individuals.get("@P1@"), main, compare);
    const row = rows.find((r) => r.key === "fam.@G1@.MARR.assoc");
    expect(row?.state).toBe("incoming-only");
    expect(row?.incoming).toContain("Anton Zupan");
    expect(row?.incoming).toContain("Jakob Pirc");
  });

  it("are written onto the main's wedding, pointing at main records, valid 7.0", () => {
    const before = validateConformance(main);
    const { records } = mergeDecisions(main, compare, decisions(), matches, tr, [], strict("7.0"));
    const out = serializeGedcom(records);
    expect(out).toContain(
      "1 MARR\n2 DATE 1900\n2 ASSO @I3@\n3 ROLE WITN\n2 ASSO @VOID@\n3 PHRASE Jakob Pirc\n3 ROLE WITN\n",
    );
    expect(out).not.toContain("@P3@");
    expect(validateConformance({ records })).toEqual(before);
  });

  it("carry a vendor _ASSO in a 5.5.1 file as itself, adding no finding", () => {
    const main551 = dataset(wrap("5.5.1",
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I3@ INDI\n1 NAME Anton /Zupan/\n1 SEX M\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 MARR\n2 DATE 1900\n"));
    const compare551 = dataset(wrap("5.5.1",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P3@ INDI\n1 NAME Anton /Zupan/\n1 SEX M\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 MARR\n2 DATE 1900\n2 _ASSO @P3@\n3 RELA Witness\n"));
    const before = validateConformance(main551);
    const { records } = mergeDecisions(main551, compare551, decisions(), matches, tr, [], strict("5.5.1"));
    const out = serializeGedcom(records);
    expect(out).toContain("1 MARR\n2 DATE 1900\n2 _ASSO @I3@\n3 RELA Witness\n");
    expect(validateConformance({ records })).toEqual(before);
  });
});

describe("a person event's vendor _ASSO", () => {
  const mainText = (version: string) => wrap(version,
    "0 @I1@ INDI\n1 NAME Jozef /Novak/\n1 SEX M\n1 BAPM\n2 DATE 1880\n" +
      "0 @I2@ INDI\n1 NAME Franc /Kos/\n1 SEX M\n");
  const compareText = (version: string) => wrap(version,
    "0 @P1@ INDI\n1 NAME Jozef /Novak/\n1 SEX M\n1 BAPM\n2 DATE 1880\n2 _ASSO @P2@\n3 TYPE INDI\n3 RELA Godfather\n" +
      "0 @P2@ INDI\n1 NAME Franc /Kos/\n1 SEX M\n");
  const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }, { mainId: "@I2@", compareId: "@P2@" }] } as never;
  const decisions = () => new Map<string, CandidateDecision>([
    [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    [decisionKey("individual", "@I2@", "@P2@"), { status: "confirmed", fields: {} }],
  ]);

  it("becomes a standard 7.0 ASSO with a ROLE", () => {
    const main = dataset(mainText("7.0"));
    const before = validateConformance(main);
    const { records } = mergeDecisions(main, dataset(compareText("7.0")), decisions(), matches, tr, [], strict("7.0"));
    const out = serializeGedcom(records);
    expect(out).toContain("1 BAPM\n2 DATE 1880\n2 ASSO @I2@\n3 ROLE GODP\n4 PHRASE Godfather\n");
    expect(out).not.toContain("_ASSO");
    expect(validateConformance({ records })).toEqual(before);
  });

  it("stays an extension in 5.5.1, which has no event-level ASSO", () => {
    const main = dataset(mainText("5.5.1"));
    const before = validateConformance(main);
    const { records } = mergeDecisions(main, dataset(compareText("5.5.1")), decisions(), matches, tr, [], strict("5.5.1"));
    const out = serializeGedcom(records);
    expect(out).toContain("1 BAPM\n2 DATE 1880\n2 _ASSO @I2@\n3 TYPE INDI\n3 RELA Godfather\n");
    expect(validateConformance({ records })).toEqual(before);
  });
});

describe("a bare incoming death", () => {
  it.each(["5.5.1", "7.0"] as const)("reaches a %s person who has none", (version) => {
    const main = dataset(wrap(version, "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n"));
    const compare = dataset(wrap(version, "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 DEAT Y\n"));
    const rows = individualFieldRows(tr, main.individuals.get("@I1@"), compare.individuals.get("@P1@"), main, compare);
    expect(rows.find((r) => r.key === "DEAT.header")?.state).toBe("incoming-only");

    const before = validateConformance(main);
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, { individuals: [] } as never, tr, [], strict(version));
    expect(serializeGedcom(records)).toContain("1 BIRT\n2 DATE 1850\n1 DEAT Y\n");
    expect(validateConformance({ records })).toEqual(before);
  });

  it.each(["5.5.1", "7.0"] as const)("and a bare marriage reach a %s family that has none", (version) => {
    const main = dataset(wrap(version,
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n"));
    const compare = dataset(wrap(version,
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR Y\n"));
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }, { mainId: "@I2@", compareId: "@P2@" }] } as never;
    const rows = individualFieldRows(tr, main.individuals.get("@I1@"), compare.individuals.get("@P1@"), main, compare);
    expect(rows.find((r) => r.key === "fam.@G1@.MARR.header")?.state).toBe("incoming-only");

    const before = validateConformance(main);
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
      [decisionKey("individual", "@I2@", "@P2@"), { status: "confirmed", fields: {} }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr, [], strict(version));
    const out = serializeGedcom(records);
    expect(out.match(/1 MARR Y\n/g)).toHaveLength(1);
    expect(validateConformance({ records })).toEqual(before);
  });

  it("leaves a person who already died as they are", () => {
    const main = dataset(wrap("7.0", "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 DEAT\n2 DATE 1900\n"));
    const compare = dataset(wrap("7.0", "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 DEAT Y\n"));
    const rows = individualFieldRows(tr, main.individuals.get("@I1@"), compare.individuals.get("@P1@"), main, compare);
    expect(rows.find((r) => r.key === "DEAT.header")?.state).toBe("agree");
  });
});
