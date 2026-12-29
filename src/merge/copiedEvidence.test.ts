import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { decisionKey, type CandidateDecision } from "../review/types";
import { targetFormatOverrides } from "../normalize/target";
import { validateConformance } from "../tools/conformance/conformance";
import type { FormatOverrides } from "../normalize/formatOverrides";
import { mergeDecisions } from "./merge";

// A person and a family the merge copies whole — a grafted son, his parents'
// marriage — cite their register pages the way the main does, as a matched
// person's citations are written: by the page's number, with the page's image
// under the main's own source.
const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const wrap = (version: string, body: string) => `0 HEAD\n1 GEDC\n2 VERS ${version}\n1 CHAR UTF-8\n${body}0 TRLR\n`;
const tr = (key: string) => key;

const PAGE_58 = "https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58";
const PAGE_90 = "https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=90";
const MAIN = (version: string) =>
  wrap(
    version,
    "0 @I1@ INDI\n1 NAME Jože /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE 56\n" +
      "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
      `0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n${
        version === "7.0" ? "2 FORM text/html\n" : "2 FORM htm\n"
      }`,
  );
const COMPARE = (version: string) =>
  wrap(
    version,
    "0 @P1@ INDI\n1 NAME Jože /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @G1@\n" +
      "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
      `0 @P3@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1880\n2 SOUR @CS1@\n3 PAGE ${PAGE_58}\n1 FAMC @G1@\n` +
      `0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P3@\n1 MARR\n2 DATE 1878\n2 SOUR @CS1@\n3 PAGE ${PAGE_90}\n` +
      "0 @CS1@ SOUR\n1 TITL Šenčur, krstna knjiga\n",
  );

function graft(version: string, overrides?: FormatOverrides): { out: string; records: ReturnType<typeof mergeDecisions>["records"] } {
  const decisions = new Map<string, CandidateDecision>([[decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }]]);
  const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
  const { records } = mergeDecisions(dataset(MAIN(version)), dataset(COMPARE(version)), decisions, matches, tr, [
    { incomingId: "@P1@", direction: "descendants" },
  ], overrides);
  return { out: serializeGedcom(records), records };
}

describe("evidence on records the merge copies whole", () => {
  it("cites a grafted person's and family's pages the main's way (Master file)", () => {
    const { out } = graft("5.5.1");
    expect(out).not.toContain("PAGE https://");
    expect(out).toMatch(/1 NAME Tone \/Novak\/\n1 SEX M\n1 BIRT\n2 DATE 1880\n2 SOUR @S1@\n3 PAGE 58/);
    expect(out).toMatch(/1 MARR\n2 DATE 1878\n2 SOUR @S1@\n3 PAGE 90/);
    // Each page's image joins the main's own source.
    expect(out).toMatch(new RegExp(`0 @O\\d+@ OBJE\\n1 FILE ${PAGE_58.replace(/[?.]/g, "\\$&")}`));
    expect(out).toMatch(new RegExp(`0 @O\\d+@ OBJE\\n1 FILE ${PAGE_90.replace(/[?.]/g, "\\$&")}`));
    // Nothing cites the incoming file's own record of the book any more.
    expect(out.match(/^0 @\w+@ SOUR/gm)).toHaveLength(1);
  });

  it.each(["5.5.1", "7.0"] as const)("leaves a strict %s file nothing to find", (version) => {
    const main = dataset(MAIN(version));
    const before = validateConformance(main);
    const { out, records } = graft(version, targetFormatOverrides({}, { strict: true, version }));
    expect(out).not.toContain("PAGE https://");
    expect(out).toMatch(/2 DATE 1880\n2 SOUR @S1@\n3 PAGE 58/);
    expect(validateConformance({ records })).toEqual(before);
  });

  it("brings an event's own register link across as a citation", () => {
    const compare = COMPARE("5.5.1").replace(`2 SOUR @CS1@\n3 PAGE ${PAGE_58}\n`, `2 _LINK ${PAGE_58}\n`);
    const decisions = new Map<string, CandidateDecision>([[decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }]]);
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const { records } = mergeDecisions(dataset(MAIN("5.5.1")), dataset(compare), decisions, matches, tr, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    const out = serializeGedcom(records);
    expect(out).toMatch(/2 DATE 1880\n2 SOUR @S1@\n3 PAGE 58/);
    expect(out).not.toContain(`_LINK ${PAGE_58}`);
  });

  it("copies a citation that names no page address as it is", () => {
    const compare = COMPARE("5.5.1").replace(`3 PAGE ${PAGE_58}`, "3 PAGE fol. 12");
    const decisions = new Map<string, CandidateDecision>([[decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }]]);
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const { records } = mergeDecisions(dataset(MAIN("5.5.1")), dataset(compare), decisions, matches, tr, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    expect(serializeGedcom(records)).toMatch(/2 DATE 1880\n2 SOUR @\w+@\n3 PAGE fol\. 12/);
  });
});

describe("a source the merge mints in a main that keeps PERI but writes no flat coverage", () => {
  it("keeps the periodical on its own line and states the agency in DATA", () => {
    const main = wrap("5.5.1", "0 @I1@ INDI\n1 NAME Jože /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n0 @S5@ SOUR\n1 TITL Obituary\n1 PERI Slovenec\n");
    const compare = COMPARE("5.5.1").replace("1 TITL Šenčur, krstna knjiga\n", "1 TITL Šenčur, krstna knjiga\n1 PERI Matricula\n1 AGNC NŠAL\n");
    const decisions = new Map<string, CandidateDecision>([[decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }]]);
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const { records } = mergeDecisions(dataset(main), dataset(compare), decisions, matches, tr, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    const minted = records.filter((r) => r.tag === "SOUR" && r.xref !== "@S5@");
    expect(minted).toHaveLength(1);
    const out = serializeGedcom([minted[0]]);
    expect(out).toContain("1 PERI Matricula");
    expect(out).not.toMatch(/^1 AGNC/m);
    expect(out).toContain("1 DATA\n2 AGNC NŠAL");
  });
});
