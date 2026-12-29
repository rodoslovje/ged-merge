import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { individualFieldRows } from "../review/fields";
import { decisionKey, type CandidateDecision, type FieldChoice } from "../review/types";
import { mergeDecisions } from "./merge";

const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;
const tr = (key: string) => key;
const NO_MATCHES = { individuals: [], families: [] };

describe("taking a partner into a slot the main already fills", () => {
  // Both files have Janez and his one marriage. The review reads his wife,
  // spelled Ana Kos here and Anna Koss there, as a conflict on one row; the
  // matcher has paired nobody with her, and the user takes the incoming side.
  const main = dataset(wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @F1@\n" +
      "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1830\n1 FAMS @F1@\n" +
      "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 4 FEB 1876\n",
  ));
  const compare = dataset(wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @G1@\n" +
      "0 @P2@ INDI\n1 NAME Anna /Koss/\n1 SEX F\n1 BIRT\n2 DATE 1830\n1 FAMS @G1@\n" +
      "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 4 FEB 1876\n",
  ));
  const rows = individualFieldRows(tr, main.individuals.get("@I1@")!, compare.individuals.get("@P1@")!, main, compare);
  const fields: Record<string, FieldChoice> = {};
  for (const row of rows) fields[row.key] = "incoming";
  const decisions = new Map<string, CandidateDecision>([
    [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields }],
  ]);
  const { records } = mergeDecisions(main, compare, decisions, NO_MATCHES, tr);
  const people = records.filter((r) => r.tag === "INDI");

  it("leaves nobody in the file who belongs to no family", () => {
    const unlinked = people.filter((p) => !p.children.some((c) => c.tag === "FAMS" || c.tag === "FAMC"));
    expect(unlinked.map((p) => p.children.find((c) => c.tag === "NAME")?.value)).toEqual([]);
  });

  it("keeps the main's wife where she was", () => {
    const families = records.filter((r) => r.tag === "FAM");
    const f1 = families.find((r) => r.xref === "@F1@")!;
    expect(f1.children.find((c) => c.tag === "WIFE")?.value).toBe("@I2@");
  });
});

describe("swapped HUSB/WIFE slot between main and incoming", () => {
  it("links the incoming partner into the open opposite slot without a bogus spouse conflict", () => {
    const main = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 MARR\n2 DATE 1880\n",
    ));
    // Incoming lists the matched person as WIFE and their partner as HUSB.
    const compare = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Marija /Kovac/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P2@\n1 WIFE @P1@\n1 MARR\n2 DATE 1880\n",
    ));
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, NO_MATCHES, tr);
    const f1 = records.find((r) => r.xref === "@F1@")!;
    const husb = f1.children.find((c) => c.tag === "HUSB")?.value;
    const wife = f1.children.find((c) => c.tag === "WIFE")?.value;
    expect(husb).toBe("@I1@");
    expect(wife).toBeTruthy();
    expect(wife).not.toBe("@I1@");
    const partner = records.find((r) => r.xref === wife)!;
    expect(partner.children.find((c) => c.tag === "NAME")?.value).toBe("Marija /Kovac/");
    expect(partner.children.some((c) => c.tag === "FAMS" && c.value === "@F1@")).toBe(true);
    expect(report.deferred.filter((d) => d.reasonKey === "merge.reason.mainHasSpouse")).toEqual([]);
  });
});

describe("family event defaults and change report", () => {
  it("preserves main family citations when the default choice is 'both' (incomingAddsOnly)", () => {
    const main = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 4 FEB 1876\n2 SOUR @S1@\n3 PAGE 10\n" +
        "0 @S1@ SOUR\n1 TITL Main Register\n",
    ));
    const compare = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 4 FEB 1876\n2 SOUR @S1@\n3 PAGE 10\n2 SOUR @S2@\n3 PAGE 22\n" +
        "0 @S1@ SOUR\n1 TITL Main Register\n" +
        "0 @S2@ SOUR\n1 TITL Extra Register\n",
    ));
    // Untouched defaults (`fields: {}`): row defaults to "both" via incomingAddsOnly.
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, NO_MATCHES, tr);
    const f1 = records.find((r) => r.xref === "@F1@")!;
    const marr = f1.children.find((c) => c.tag === "MARR")!;
    const sours = marr.children.filter((c) => c.tag === "SOUR");
    expect(sours.length).toBe(2);
    expect(sours.some((s) => s.value === "@S1@")).toBe(true);
  });

  it("reports the replaced main value in `from` when overwriting family events and notes", () => {
    const main = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1875\n2 PLAC Kranj\n1 NOTE Old family note\n",
    ));
    const compare = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 4 FEB 1876\n2 PLAC Ljubljana\n1 NOTE New family note\n",
    ));
    const decisions = new Map<string, CandidateDecision>([
      [
        decisionKey("individual", "@I1@", "@P1@"),
        {
          status: "confirmed",
          fields: {
            "fam.@G1@.MARR.date": "incoming",
            "fam.@G1@.MARR.place": "incoming",
            "fam.@G1@.notes": "incoming",
          },
        },
      ],
    ]);
    const { report } = mergeDecisions(main, compare, decisions, NO_MATCHES, tr);
    const marrChange = report.changes.find((c) => c.recordId === "@F1@" && c.group === "event.MARR");
    const noteChange = report.changes.find((c) => c.recordId === "@F1@" && c.field === "field.notes");
    expect(marrChange?.from).toContain("1875");
    expect(marrChange?.from).toContain("Kranj");
    expect(noteChange?.from).toBe("Old family note");
  });
});
