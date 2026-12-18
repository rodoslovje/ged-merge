import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { decisionKey, type CandidateDecision } from "../review/types";
import { mergeDecisions } from "./merge";

const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;
const tr = (key: string) => key;

function confirmed(fields: Record<string, "main" | "incoming" | "both"> = {}): Map<string, CandidateDecision> {
  return new Map([[decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields } as CandidateDecision]]);
}

const MAIN = wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n");
const COMPARE = wrap(
  "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
    "1 DEAT\n2 DATE 1900\n2 RESN privacy\n2 OBJE @O1@\n2 _CUSTOM x\n" +
    "0 @O1@ OBJE\n1 FILE grob.jpg\n2 FORM jpg\n",
);

describe("an event the merge adds from the incoming file", () => {
  it("keeps the lines no review row covers: RESN, media, custom tags", () => {
    const { records, report } = mergeDecisions(dataset(MAIN), dataset(COMPARE), confirmed(), { individuals: [], families: [] }, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 DEAT\n2 DATE 1900\n");
    expect(out).toMatch(/1 DEAT\n(2 .*\n)*2 RESN privacy\n/);
    expect(out).toMatch(/1 DEAT\n(2 .*\n)*2 OBJE @O1@\n/);
    expect(out).toMatch(/1 DEAT\n(2 .*\n)*2 _CUSTOM x\n/);
    // The media record the carried link names follows it in.
    expect(out).toContain("0 @O1@ OBJE\n1 FILE grob.jpg");
    expect(report.customTags["_CUSTOM"]).toHaveLength(1);
  });

  it("carries nothing when the event's rows were all declined", () => {
    const { records } = mergeDecisions(dataset(MAIN), dataset(COMPARE), confirmed({ "DEAT.date": "main" }), { individuals: [], families: [] }, tr);
    expect(serializeGedcom(records)).not.toContain("RESN");
  });
});

describe("a pointer the incoming file leaves dangling", () => {
  it("is not bound to the main's unrelated record of the same id", () => {
    const main = wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n0 @S5@ SOUR\n1 TITL Unrelated main source\n");
    const compare = wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 DEAT\n2 DATE 1900\n2 SOUR @S5@\n3 PAGE p. 4\n");
    const { records } = mergeDecisions(dataset(main), dataset(compare), confirmed(), { individuals: [], families: [] }, tr);
    const out = serializeGedcom(records);
    expect(out).toMatch(/1 DEAT\n2 DATE 1900\n2 SOUR @S\d+@\n3 PAGE p\. 4\n/);
    expect(out).not.toContain("2 SOUR @S5@");
    expect(out).toContain("0 @S5@ SOUR\n1 TITL Unrelated main source");
  });
});
