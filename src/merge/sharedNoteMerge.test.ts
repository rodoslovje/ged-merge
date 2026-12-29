import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { decisionKey, type CandidateDecision } from "../review/types";
import { validateConformance } from "../tools/conformance/conformance";
import { cloneNodeRemapped } from "./applyFields";
import { mergeDecisions } from "./merge";

const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const wrap7 = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 7.0\n${body}0 TRLR\n`;
const tr = (key: string) => key;
const NO_MATCHES = { individuals: [], families: [] };
const confirmed = (fields: CandidateDecision["fields"] = {}) => new Map<string, CandidateDecision>([
  [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields }],
]);

describe("a person's shared notes (SNOTE) merge like inline notes", () => {
  it("brings the incoming SNOTE pointer and its record across", () => {
    const main = dataset(wrap7("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(wrap7(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 SNOTE @N1@\n" +
      "0 @N1@ SNOTE Kmet na Gorenjskem\n",
    ));
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toMatch(/0 @I1@ INDI\n1 NAME Janez \/Novak\/\n1 SEX M\n1 SNOTE @N1@\n/);
    expect(out).toContain("0 @N1@ SNOTE Kmet na Gorenjskem");
    expect(report.changes.some((c) => c.field === "field.notes")).toBe(true);
  });

  it("replaces the main's shared note when the incoming one is chosen", () => {
    const main = dataset(wrap7(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 SNOTE @N5@\n" +
      "0 @N5@ SNOTE Mlinar\n",
    ));
    const compare = dataset(wrap7(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 NOTE Kmet\n",
    ));
    const { records } = mergeDecisions(main, compare, confirmed({ notes: "incoming" }), NO_MATCHES, tr);
    const i1 = serializeGedcom(records).split("0 @N5@")[0];
    expect(i1).toContain("1 NOTE Kmet");
    expect(i1).not.toContain("1 SNOTE @N5@");
  });

  it("copies an event-level 7.0 SNOTE even when the incoming event has no inline NOTE", () => {
    const main = dataset(wrap7("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n"));
    const compare = dataset(wrap7(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SNOTE @N1@\n" +
      "0 @N1@ SNOTE Rojstna opomba\n",
    ));
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 SNOTE @N1@");
    expect(out).toContain("0 @N1@ SNOTE Rojstna opomba");
    const reparsed = dataset(out);
    expect(validateConformance(reparsed).filter((i) => i.recordId === "@I1@" || i.recordId === "@N1@")).toEqual([]);
  });

  it("copies contact-only event lines (PHON/EMAIL) even when the incoming event has no ADDR", () => {
    const main = dataset(wrap7("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 DATE 1990\n"));
    const compare = dataset(wrap7(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 DATE 1990\n2 PHON +386 1 555 0100\n2 EMAIL janez@example.com\n",
    ));
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 PHON +386 1 555 0100");
    expect(out).toContain("2 EMAIL janez@example.com");
    const reparsed = dataset(out);
    expect(validateConformance(reparsed).filter((i) => i.recordId === "@I1@")).toEqual([]);
  });

  it("taking an incoming contact-only address keeps the main's ADDR and reports nothing when the contact lines agree", () => {
    const main = dataset(wrap7("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 DATE 1990\n2 ADDR Dunajska 5\n2 PHON 01 234\n"));
    const compare = dataset(wrap7("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 DATE 1990\n2 PHON 01 234\n"));
    const { records, report } = mergeDecisions(main, compare, confirmed({ "RESI.addr": "incoming" }), NO_MATCHES, tr);
    expect(serializeGedcom(records)).toContain("1 RESI\n2 DATE 1990\n2 ADDR Dunajska 5\n2 PHON 01 234\n");
    expect(report.changes.filter((c) => c.recordId === "@I1@")).toEqual([]);
  });

  it("cloneNodeRemapped leaves the incoming file's bare-@ and spacing habits behind", () => {
    const n = { level: 1, tag: "EMAIL", value: "ana@example.si", atBare: "ana@example.si", spaced: true as const, children: [] };
    const cloned = cloneNodeRemapped(n, new Map());
    expect(cloned.atBare).toBeUndefined();
    expect(cloned.spaced).toBeUndefined();
    expect(serializeGedcom([cloned], { atEscape: "all" })).toContain("EMAIL ana@@example.si");
  });

  it("cloneNodeRemapped drops unparsed verbatim children and never remaps escaped @@N1@@ literals", () => {
    const parsed = parseGedcom(
      new TextEncoder().encode(
        "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n" +
        "0 @P1@ INDI\n1 BIRT\nBAD VERBATIM LINE\n1 NOTE @@N1@@\n0 TRLR\n",
      ).buffer,
    );
    const p1 = parsed.records.find((r) => r.xref === "@P1@")!;
    const hasVerbatim = (n: { verbatim?: string; children: Array<{ verbatim?: string; children: never[] }> }): boolean =>
      n.verbatim !== undefined || n.children.some((c) => hasVerbatim(c as never));
    expect(hasVerbatim(p1 as never)).toBe(true);
    const sourMap = new Map([["@N1@", "@N99@"]]);
    const cloned = cloneNodeRemapped(p1, sourMap);
    expect(hasVerbatim(cloned as never)).toBe(false);
    const note = cloned.children.find((c) => c.tag === "NOTE")!;
    expect(note.value).toBe("@N1@");
    expect(note.atText).toBe("@N1@");
    const out = serializeGedcom([cloned], { atEscape: "all" });
    expect(out).toContain("1 NOTE @@N1@@");
    expect(out).not.toContain("@N99@");
  });
});
