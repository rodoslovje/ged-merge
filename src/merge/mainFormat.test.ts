import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { cloneNode } from "../gedcom/node";
import type { Dataset, GedNode } from "../gedcom/types";
import { decisionKey, type CandidateDecision, type FieldChoice } from "../review/types";
import { individualFieldRows } from "../review/fields";
import { inferMainProfile } from "../normalize/profile";
import { normalizeDataset } from "../normalize/normalize";
import { applyFormatOverrides, type FormatOverrides } from "../normalize/formatOverrides";
import { targetFormatOverrides } from "../normalize/target";
import { validateConformance } from "../tools/conformance/conformance";
import { consolidateDuplicates } from "../tools/mergeDuplicate";
import { prepareDownload } from "../save/outputFile";
import { applyExids, applyNameTranslations } from "./applyFields";
import { linkPlacementFor } from "./linkPlacement";
import { mergeDecisions } from "./merge";

/**
 * Lines a merge writes follow the main file, never the incoming one: in
 * Master file mode the main's own habit, else the standard form; in a strict
 * mode that version's form (gedcom-standard.md, "Merging and importing").
 */

const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const tr = (key: string) => key;
const NO_MATCHES = { individuals: [], families: [] };
const head = (version: "5.5.1" | "7.0", sour = "test") =>
  `0 HEAD\n1 SOUR ${sour}\n1 GEDC\n2 VERS ${version}\n${version === "5.5.1" ? "2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n" : ""}`;
const file = (version: "5.5.1" | "7.0", body: string, sour?: string) => `${head(version, sour)}${body}0 TRLR\n`;

type Mode = "master" | "strict";
const overridesFor = (mode: Mode, version: "5.5.1" | "7.0"): FormatOverrides =>
  targetFormatOverrides({}, { strict: mode === "strict", version });

/** The compare as the app hands it to the merge: reshaped to the main. */
function prepared(main: Dataset, compareText: string, overrides: FormatOverrides): Dataset {
  return normalizeDataset(dataset(compareText), applyFormatOverrides(inferMainProfile(main), overrides)).dataset;
}

/** Bring the whole compare across as new people. */
function mergeAll(main: Dataset, compareText: string, overrides: FormatOverrides) {
  const compare = prepared(main, compareText, overrides);
  return mergeDecisions(main, compare, new Map(), NO_MATCHES, tr, [], overrides, { pending: "new" });
}

function confirmed(fields: Record<string, FieldChoice> = {}): Map<string, CandidateDecision> {
  return new Map([[decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields }]]);
}

/** The person whose primary name is `name`, as written. */
function personText(out: string, name: string): string {
  const block = out.split("\n0 ").find((b) => b.includes(`1 NAME ${name}\n`));
  expect(block, name).toBeDefined();
  return block!;
}

/** The merged file in the target's version, as Save writes it, adds no finding. */
function expectConforms(records: GedNode[], main: Dataset, version: "5.5.1" | "7.0"): void {
  const out = records.map(cloneNode);
  prepareDownload(out, main, version, new Date(2026, 0, 1), { name: "Tester" }, false, true);
  expect(validateConformance({ records: out }), version).toEqual([]);
}

const PERSON = "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n";

describe("married names", () => {
  const compare = (v: "5.5.1" | "7.0") =>
    file(v, "0 @P1@ INDI\n1 NAME Ana /Kos/\n2 GIVN Ana\n2 SURN Kos\n2 NICK Anica\n2 _MARNM Novak\n1 SEX F\n");

  for (const version of ["5.5.1", "7.0"] as const) {
    const type = version === "7.0" ? "MARRIED" : "married";
    it(`a ${version} main with no married names of its own gets NAME + TYPE ${type}, in Master file mode too`, () => {
      for (const mode of ["master", "strict"] as const) {
        const main = dataset(file(version, PERSON));
        const { records } = mergeAll(main, compare(version), overridesFor(mode, version));
        const ana = personText(serializeGedcom(records), "Ana /Kos/");
        expect(ana, mode).toContain(`1 NAME /Novak/\n2 TYPE ${type}\n`);
        expect(ana, mode).not.toContain("_MARNM");
        expect(ana, mode).toContain("2 NICK Anica\n");
        expectConforms(records, main, version);
      }
    });
  }

  it("a Master file main that writes _MARNM keeps getting _MARNM", () => {
    const main = dataset(file("5.5.1", "0 @I1@ INDI\n1 NAME Marija /Kos/\n2 _MARNM Zupan\n1 SEX F\n"));
    const text = file("5.5.1", "0 @P1@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 NAME Ana /Novak/\n2 TYPE married\n");
    const ana = personText(serializeGedcom(mergeAll(main, text, overridesFor("master", "5.5.1")).records), "Ana /Kos/");
    expect(ana).toContain("2 _MARNM Novak");
    expect(ana).not.toContain("TYPE married");
  });
});

describe("privacy markers", () => {
  const compare = file("5.5.1", "0 @P1@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 _PRIV Y\n0 @P2@ INDI\n1 NAME Eva /Kos/\n1 SEX F\n1 PRIV\n");

  for (const version of ["5.5.1", "7.0"] as const) {
    const resn = version === "7.0" ? "PRIVACY" : "privacy";
    it(`a ${version} main with no markers of its own gets RESN ${resn} on new people, in Master file mode too`, () => {
      for (const mode of ["master", "strict"] as const) {
        const main = dataset(file(version, PERSON));
        const { records } = mergeAll(main, compare.replace("VERS 5.5.1", `VERS ${version}`), overridesFor(mode, version));
        const out = serializeGedcom(records);
        for (const name of ["Ana /Kos/", "Eva /Kos/"]) {
          const person = personText(out, name);
          expect(person, `${mode} ${name}`).toContain(`1 RESN ${resn}`);
          expect(person, `${mode} ${name}`).not.toMatch(/1 _?PRIV/);
        }
        expectConforms(records, main, version);
      }
    });
  }

  it("a Master file main that writes _PRIV keeps getting _PRIV", () => {
    const main = dataset(file("5.5.1", `${PERSON}1 _PRIV Y\n`));
    const out = serializeGedcom(mergeAll(main, compare, overridesFor("master", "5.5.1")).records);
    expect(personText(out, "Eva /Kos/")).toContain("1 _PRIV Y");
  });
});

describe("FamilySearch ids", () => {
  it("a merged id and a new person's ids take the main's tag (Legacy _FSFTID), not the incoming _FID", () => {
    const main = dataset(file("5.5.1", `${PERSON}0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 _FSFTID AAAA-111\n`, "Legacy"));
    const text = file(
      "5.5.1",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _FID BBBB-222\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 _FID CCCC-333\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n",
      "MacFamilyTree",
    );
    const overrides = overridesFor("master", "5.5.1");
    const compare = prepared(main, text, overrides);
    const { records } = mergeDecisions(main, compare, confirmed({ fsid: "both" }), NO_MATCHES, tr, [], overrides);
    const out = serializeGedcom(records);
    expect(personText(out, "Janez /Novak/")).toContain("1 _FSFTID BBBB-222");
    expect(personText(out, "Ana /Kos/")).toContain("1 _FSFTID CCCC-333");
    expect(out).not.toContain("_FID");
  });

  it("a strict 7.0 main writes both as EXID", () => {
    const main = dataset(file("7.0", PERSON));
    const text = file(
      "7.0",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _FID BBBB-222\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 _FID CCCC-333\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n",
    );
    for (const version of ["5.5.1", "7.0"] as const) {
      const overrides = overridesFor("strict", version);
      const m = dataset(serializeGedcom(main.records).replace("2 VERS 7.0\n", `2 VERS ${version}\n${version === "5.5.1" ? "2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n" : ""}`));
      const compare = prepared(m, text.replace("2 VERS 7.0\n", `2 VERS ${version}\n`), overrides);
      const { records } = mergeDecisions(m, compare, confirmed({ fsid: "both" }), NO_MATCHES, tr, [], overrides);
      const out = serializeGedcom(records);
      if (version === "7.0") expect(personText(out, "Ana /Kos/")).toContain("1 EXID CCCC-333");
      expect(out, version).not.toContain("_FID");
      expectConforms(records, m, version);
    }
  });
});

describe("copied lines leave the incoming file's spelling behind", () => {
  it("an EXID, a translation and an event's contact lines are written in the main's form", () => {
    const target: GedNode = { level: 0, xref: "@I1@", tag: "INDI", children: [{ level: 1, tag: "NAME", value: "Janez /Novak/", children: [] }] };
    const incoming: GedNode = {
      level: 0, xref: "@P1@", tag: "INDI", children: [
        { level: 1, tag: "NAME", value: "Janez /Novak/", children: [{ level: 2, tag: "ROMN", spelling: "romn", value: "Ivan /Novak/", spaced: true, children: [] }] },
        { level: 1, tag: "EXID", spelling: "exid", value: "123", children: [{ level: 2, tag: "TYPE", value: "https://example.com/", children: [] }] },
      ],
    };
    expect(applyExids(target, incoming)).toBe(true);
    expect(applyNameTranslations(target, incoming)).toBe(true);
    const out = serializeGedcom([target]);
    expect(out).toContain("1 EXID 123\n");
    expect(out).toContain("2 ROMN Ivan /Novak/\n");
  });

  it("an incoming event's contact line is spelled the standard way", () => {
    const main = dataset(file("5.5.1", `${PERSON}1 RESI\n2 ADDR Kranj\n`));
    const compare = dataset(file("5.5.1", "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 ADDR Ljubljana\n2 email janez@example.si\n"));
    const rows = individualFieldRows(tr, main.individuals.get("@I1@"), compare.individuals.get("@P1@"));
    const addr = rows.find((r) => r.key.endsWith(".addr"))!;
    expect(addr).toBeDefined();
    const { records } = mergeDecisions(main, compare, confirmed({ [addr.key]: "incoming" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 EMAIL janez@example.si\n");
    expectConforms(records, main, "5.5.1");
  });
});

describe("consolidating incoming duplicates", () => {
  it("writes the links it carries the way the main does", () => {
    const main = dataset(file("5.5.1", `${PERSON}1 _URL https://example.com/main\n`));
    const compare = dataset(file(
      "5.5.1",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1900\n" +
        "0 @P2@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW https://example.com/b\n",
    ));
    consolidateDuplicates(compare, [{ keepId: "@P1@", mergeIds: ["@P2@"] }], linkPlacementFor(main));
    const out = serializeGedcom(compare.records);
    expect(out).toContain("1 _URL https://example.com/b");
    expect(out).not.toContain("1 WWW https://example.com/b");
  });
});

describe("a sealing to parents whose family did not come across", () => {
  it("keeps its FAMC as @VOID@ for a 5.5.1 main with a strict 7.0 target", () => {
    const main = dataset(file("5.5.1", "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n0 @F1@ FAM\n1 HUSB @I1@\n"));
    const compare = dataset(file(
      "5.5.1",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P3@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 SLGC\n2 DATE 1960\n2 TEMP LOGAN\n2 FAMC @G2@\n1 FAMC @G1@\n" +
        "0 @P9@ INDI\n1 NAME Tone /Zupan/\n1 SEX M\n1 FAMS @G2@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 CHIL @P3@\n0 @G2@ FAM\n1 HUSB @P9@\n",
    ));
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P3@"] }],
    ]);
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const overrides = overridesFor("strict", "7.0");
    const { records } = mergeDecisions(main, compare, decisions, matches, tr, [], overrides);
    expect(serializeGedcom(records)).toMatch(/1 SLGC\n2 DATE 1960\n2 TEMP LOGAN\n2 FAMC @VOID@\n/);
    expectConforms(records, main, "7.0");
  });
});
