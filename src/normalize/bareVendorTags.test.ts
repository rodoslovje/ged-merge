import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { cloneNode } from "../gedcom/node";
import { eventDisplayLabel, eventGlyph, VENDOR_EVENT_GLYPH } from "../gedcom/eventTags";
import { mergeDecisions } from "../merge/merge";
import { prepareDownload } from "../save/outputFile";
import { validateConformance } from "../tools/conformance/conformance";
import type { Dataset } from "../gedcom/types";
import { applyFormatOverrides, type FormatOverrides } from "./formatOverrides";
import { normalizeDataset } from "./normalize";
import { inferMainProfile } from "./profile";
import { targetFormatOverrides } from "./target";

/**
 * An incoming file's bare vendor tags (MacFamilyTree's `NOBI`, `DEED`,
 * `LATR`, `ILL`, `PRIV`, `SEPA`, its `CHAN` stamped on events) reach the main
 * only in a form the main may hold: kept bare where the main's own dialect
 * writes them in Master file mode, else in their standard home or as an
 * extension — and never bare in a strict target.
 */

const load = (text: string): Dataset => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const tr = (key: string) => key;
const head = (sour: string, version: string) =>
  `0 HEAD\n1 SOUR ${sour}\n1 GEDC\n2 VERS ${version}\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n`;

const MFT_COMPARE = `${head("MACFAMILYTREE", "5.5.1")}0 @P1@ INDI
1 NAME Ana /Kos/
1 SEX F
1 NOBI Baroness
2 DATE 1890
1 DEED
2 DATE 1900
2 CHAN
3 DATE 1 JAN 2020
1 LATR
2 DATE 1901
1 ILL Typhus
1 PRIV Y
1 FAMS @F1@
0 @F1@ FAM
1 WIFE @P1@
1 SEPA
2 DATE 1910
0 TRLR
`;

const LEGACY_MAIN = (version: string) => `${head("Legacy", version)}0 @I1@ INDI
1 NAME Janez /Novak/
1 SEX M
1 BIRT
2 DATE 1 JAN 1880
0 TRLR
`;

const MFT_MAIN = `${head("MACFAMILYTREE", "5.5.1")}0 @I1@ INDI
1 NAME Janez /Novak/
1 SEX M
1 NOBI Baron
1 PRIV Y
1 BIRT
2 DATE 1 JAN 1880
2 CHAN
3 DATE 2 FEB 2021
0 TRLR
`;

const BARE = ["NOBI", "DEED", "LATR", "ILL", "PRIV", "SEPA"];

/** The worker's pipeline: the incoming file normalized to the main's target,
 *  then brought across whole. */
function mergeInto(main: Dataset, overrides: FormatOverrides | undefined): Dataset {
  const profile = applyFormatOverrides(inferMainProfile(main), overrides);
  const { dataset: compare } = normalizeDataset(load(MFT_COMPARE), profile);
  const { records } = mergeDecisions(main, compare, new Map(), { individuals: [] }, tr, [], overrides, { pending: "new" });
  return load(serializeGedcom(records));
}

const bareLines = (ds: Dataset, tags: readonly string[]) =>
  serializeGedcom(ds.records).split("\n").filter((l) => tags.includes(l.split(" ")[1] ?? ""));

describe("incoming bare vendor tags", () => {
  it.each(["5.5.1", "7.0"] as const)("never reach a strict %s main bare", (version) => {
    const main = load(LEGACY_MAIN(version));
    const overrides = targetFormatOverrides({}, { strict: true, version });
    const out = mergeInto(main, overrides);
    expect(bareLines(out, BARE)).toEqual([]);
    const records = out.records.map(cloneNode);
    prepareDownload(records, out, version, new Date(0), undefined, false, true);
    const saved = load(serializeGedcom(records));
    expect(bareLines(saved, BARE)).toEqual([]);
    expect(serializeGedcom(saved.records)).not.toMatch(/^2 CHAN/m);
    expect(validateConformance(saved)).toEqual([]);
  });

  it("take their extension form in a Master main that does not write them", () => {
    const out = mergeInto(load(LEGACY_MAIN("5.5.1")), undefined);
    expect(bareLines(out, BARE)).toEqual([]);
    const text = serializeGedcom(out.records);
    expect(text).toContain("1 _NOBI Baroness\n");
    expect(text).toContain("1 _DEED\n2 DATE 1900\n");
    expect(text).toContain("1 _LATR\n");
    expect(text).toContain("1 _MEDC Typhus\n");
    expect(text).toContain("1 _SEPR\n2 DATE 1910\n");
    expect(text).toContain("1 RESN privacy\n");
    // The event's stamp moved onto the record, where the standard has it.
    expect(text).not.toMatch(/^2 CHAN/m);
    expect(text).toMatch(/^1 CHAN\n2 DATE 1 JAN 2020$/m);
    expect(validateConformance(out)).toEqual([]);
    // Read back as the events they were.
    const ana = [...out.individuals.values()].find((p) => p.names[0]?.given === "Ana")!;
    expect(ana.events.map((e) => e.tag)).toEqual(expect.arrayContaining(["_NOBI", "_DEED", "_LATR", "_MEDC"]));
    expect(ana.events.find((e) => e.tag === "_NOBI")?.value).toBe("Baroness");
  });

  it("stay bare in a Master main whose own dialect writes them, and the main's own are untouched", () => {
    const main = load(MFT_MAIN);
    const out = mergeInto(main, undefined);
    const text = serializeGedcom(out.records);
    // The main's own lines, as they were.
    expect(text).toContain("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 NOBI Baron\n1 PRIV Y\n1 BIRT\n2 DATE 1 JAN 1880\n2 CHAN\n");
    // The incoming tags the main writes stay bare; the others do not.
    expect(text).toContain("1 NOBI Baroness\n");
    expect(text).toMatch(/^1 PRIV Y$/m);
    expect(text).toContain("1 _DEED\n2 DATE 1900\n2 CHAN\n");
    expect(text).toContain("1 _LATR\n");
    expect(text).toContain("1 _SEPR\n");
  });

  it("an aliased `_SEPR` stays an extension where the main writes no bare SEPA", () => {
    const compare = load(`${head("BROSKEEP", "5.5.1")}0 @F1@ FAM\n1 _SEPR\n2 DATE 1910\n0 TRLR\n`);
    const { dataset } = normalizeDataset(compare, inferMainProfile(load(LEGACY_MAIN("5.5.1"))));
    expect(serializeGedcom(dataset.records)).toContain("1 _SEPR\n");
    const sepaMain = load(`${head("Legacy", "5.5.1")}0 @F9@ FAM\n1 SEPA\n0 TRLR\n`);
    const { dataset: kept } = normalizeDataset(compare, inferMainProfile(sepaMain));
    expect(serializeGedcom(kept.records)).toContain("1 SEPA\n2 DATE 1910\n");
  });

  it("are still drawn and named as non-standard", () => {
    const t = ((key: string, o?: { defaultValue?: string }) => (key === "event.NOBI" ? "Award" : o?.defaultValue ?? key)) as never;
    expect(eventGlyph("_NOBI")).toBe(VENDOR_EVENT_GLYPH);
    expect(eventDisplayLabel("_NOBI", t)).toBe("Award (_NOBI)");
  });
});
