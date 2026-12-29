import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import type { GedNode } from "../gedcom/types";
import { validateConformance } from "../tools/conformance/conformance";
import { applyFormatOverrides, type FormatOverrides } from "./formatOverrides";
import { forestDiff } from "./forestDiff.testutil";
import { ALL_PASSES, normalizeDataset } from "./normalize";
import { applyNormPatch, diffNormalized, diffNormalizedFromBytes } from "./normPatch";
import { collectLayoutValues, inferMainProfile } from "./profile";
import { individualFieldRows } from "../review/fields";

/**
 * An incoming file arrives in the main's note shape: a Legacy/FTM file's
 * shared `0 @N12@ NOTE` records become inline text in a main that writes notes
 * inline, and the reverse — at load, before review, so the merge copies no
 * foreign shape and no stray NOTE record.
 */

const enc = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const ds = (text: string) => buildDataset(parseGedcom(enc(text)));

const head = (version: "5.5.1" | "7.0") =>
  version === "5.5.1"
    ? "0 HEAD\n1 SOUR t\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n"
    : "0 HEAD\n1 GEDC\n2 VERS 7.0\n";

/** MyHeritage-style: every note inline, at both levels. */
const inlineMain = (v: "5.5.1" | "7.0") =>
  head(v) +
  "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 NOTE Farmer.\n1 BIRT\n2 DATE 1 JAN 1850\n2 NOTE At home.\n0 TRLR\n";

/** Legacy/FTM-style: every note a shared record, at both levels. */
const sharedMain = (v: "5.5.1" | "7.0") => {
  const tag = v === "7.0" ? "SNOTE" : "NOTE";
  return (
    head(v) +
    `0 @I1@ INDI\n1 NAME Janez /Novak/\n1 ${tag} @N1@\n1 BIRT\n2 DATE 1 JAN 1850\n2 ${tag} @N2@\n` +
    `0 @N1@ ${tag} Farmer.\n0 @N2@ ${tag} At home.\n0 TRLR\n`
  );
};

/** An incoming Legacy file: one note shared by two people, one event note. */
const sharedCompare = (v: "5.5.1" | "7.0") => {
  const tag = v === "7.0" ? "SNOTE" : "NOTE";
  return (
    head(v) +
    `0 @I1@ INDI\n1 NAME Ana /Kos/\n1 ${tag} @N12@\n1 BIRT\n2 DATE 3 MAR 1801\n2 ${tag} @N13@\n` +
    `0 @I2@ INDI\n1 NAME Jože /Kos/\n1 ${tag} @N12@\n` +
    `0 @N12@ ${tag} Lived in Ljubljana.\n1 CONT Second line.\n0 @N13@ ${tag} Born at home.\n0 TRLR\n`
  );
};

const inlineCompare = (v: "5.5.1" | "7.0") =>
  head(v) +
  "0 @I1@ INDI\n1 NAME Ana /Kos/\n1 NOTE Lived in Ljubljana.\n2 CONT Second line.\n1 BIRT\n2 DATE 3 MAR 1801\n2 NOTE Born at home.\n" +
  "0 @I2@ INDI\n1 NAME Jože /Kos/\n1 NOTE Lived in Ljubljana.\n2 CONT Second line.\n0 TRLR\n";

const noteRecords = (records: GedNode[]) => records.filter((r) => r.tag === "NOTE" || r.tag === "SNOTE");
const notesOf = (rec: GedNode) => rec.children.filter((c) => c.tag === "NOTE" || c.tag === "SNOTE");

function normalize(mainText: string, compareText: string, overrides?: FormatOverrides) {
  const main = ds(mainText);
  const profile = applyFormatOverrides(inferMainProfile(main), overrides);
  const raw = ds(compareText);
  const result = normalizeDataset(raw, profile, collectLayoutValues(raw).dateValues);
  return { main, raw, ...result };
}

const modes: { label: string; version: "5.5.1" | "7.0"; overrides?: FormatOverrides }[] = [
  { label: "Master file 5.5.1", version: "5.5.1" },
  { label: "Master file 7.0", version: "7.0" },
  { label: "strict 5.5.1", version: "5.5.1", overrides: { standard: "5.5.1", writeVersion: "5.5.1" } },
  { label: "strict 7.0", version: "7.0", overrides: { standard: "7.0", writeVersion: "7.0" } },
];

describe("incoming note shape", () => {
  for (const { label, version, overrides } of modes) {
    describe(label, () => {
      it("shared notes into an inline main become inline, one copy per user, and no NOTE record is left", () => {
        const { dataset: out, report } = normalize(inlineMain(version), sharedCompare(version), overrides);
        expect(noteRecords(out.records)).toEqual([]);
        const ana = out.individuals.get("@I1@")!.raw;
        const joze = out.individuals.get("@I2@")!.raw;
        for (const p of [ana, joze]) {
          const [n] = notesOf(p);
          expect(n.tag).toBe("NOTE");
          // The parser reads CONT into the value: the continuation comes along.
          expect(n.value).toBe("Lived in Ljubljana.\nSecond line.");
        }
        // Each user its own copy, not one node shared between two parents.
        expect(notesOf(ana)[0]).not.toBe(notesOf(joze)[0]);
        const birt = ana.children.find((c) => c.tag === "BIRT")!;
        expect(notesOf(birt).map((n) => `${n.tag} ${n.value}`)).toEqual(["NOTE Born at home."]);
        expect(report.notesReshaped).toBe(3);
        expect(out.individuals.get("@I2@")!.notes).toEqual(["Lived in Ljubljana.\nSecond line."]);
        if (overrides) expect(validateConformance(out)).toEqual([]);
      });

      it("inline notes into a shared main become shared records in the version's tag", () => {
        const tag = version === "7.0" ? "SNOTE" : "NOTE";
        const { dataset: out, report } = normalize(sharedMain(version), inlineCompare(version), overrides);
        const recs = noteRecords(out.records);
        expect(recs.map((r) => r.tag)).toEqual([tag, tag, tag]);
        // One record per inline note (as Normalize lifts them), the
        // continuation in its text.
        const text = "Lived in Ljubljana.\nSecond line.";
        expect(recs.map((r) => r.value)).toEqual([text, "Born at home.", text]);
        const ana = out.individuals.get("@I1@")!.raw;
        const [pointer] = notesOf(ana);
        expect(pointer.tag).toBe(tag);
        expect(pointer.value).toBe(recs[0].xref);
        expect(report.notesReshaped).toBe(3);
        // The typed model reads the same text as before the reshape.
        expect(out.individuals.get("@I1@")!.notes).toEqual(["Lived in Ljubljana.\nSecond line."]);
        // Records before TRLR.
        expect(out.records[out.records.length - 1].tag).toBe("TRLR");
        if (overrides) expect(validateConformance(out)).toEqual([]);
      });

      it("a shared note used by many stays shared in a shared main", () => {
        const { dataset: out, report } = normalize(sharedMain(version), sharedCompare(version), overrides);
        expect(report.notesReshaped).toBeUndefined();
        expect(noteRecords(out.records).map((r) => r.xref)).toEqual(["@N12@", "@N13@"]);
        expect(notesOf(out.individuals.get("@I2@")!.raw)[0].value).toBe("@N12@");
      });
    });
  }

  it("follows the Settings choice over the main's own habit, per level", () => {
    const { dataset: out } = normalize(inlineMain("5.5.1"), sharedCompare("5.5.1"), { notes: "shared" });
    // Record level kept shared (the choice); event level made inline (detected).
    expect(noteRecords(out.records).map((r) => r.xref)).toEqual(["@N12@"]);
    const birt = out.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "BIRT")!;
    expect(notesOf(birt)[0].value).toBe("Born at home.");
  });

  it("a level the main writes no notes at follows the other level; no notes at all, nothing moves", () => {
    const recordOnly = head("5.5.1") + "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 NOTE Farmer.\n0 TRLR\n";
    expect(noteRecords(normalize(recordOnly, sharedCompare("5.5.1")).dataset.records)).toEqual([]);
    const none = head("5.5.1") + "0 @I1@ INDI\n1 NAME Janez /Novak/\n0 TRLR\n";
    expect(noteRecords(normalize(none, sharedCompare("5.5.1")).dataset.records)).toHaveLength(2);
  });

  it("opposite shapes at the two levels: lifted and flattened in one load, replayable as a patch", () => {
    // Main: shared record notes, inline event notes.
    const main = head("5.5.1") +
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 NOTE @N1@\n1 BIRT\n2 NOTE At home.\n0 @N1@ NOTE Farmer.\n0 TRLR\n";
    // Compare: the reverse, its event note's record the highest-numbered one.
    const compare = head("5.5.1") +
      "0 @I1@ INDI\n1 NAME Ana /Kos/\n1 NOTE Inline.\n1 BIRT\n2 NOTE @N2@\n0 @N2@ NOTE Shared.\n0 TRLR\n";
    const { raw, dataset: out } = normalize(main, compare);
    const recs = noteRecords(out.records);
    expect(recs).toHaveLength(1);
    expect(recs[0].value).toBe("Inline.");
    // A fresh xref, not the one the flattened record gave up.
    expect(recs[0].xref).not.toBe("@N2@");
    const patch = diffNormalized(raw.records, out.records)!;
    expect(patch).toBeDefined();
    const replayed = parseGedcom(enc(compare)).records;
    expect(applyNormPatch(replayed, structuredClone(patch))).toBe(true);
    expect(forestDiff(out.records, replayed)).toBeUndefined();
  });

  for (const [label, mainText, compareText] of [
    ["shared into inline", inlineMain("5.5.1"), sharedCompare("5.5.1")],
    ["inline into shared", sharedMain("5.5.1"), inlineCompare("5.5.1")],
    ["shared into inline, 7.0", inlineMain("7.0"), sharedCompare("7.0")],
    ["inline into shared, 7.0", sharedMain("7.0"), inlineCompare("7.0")],
  ] as const) {
    it(`the worker's patch replays the reshape (${label}), copied and in place`, () => {
      const { raw, dataset: out } = normalize(mainText, compareText);
      const patch = diffNormalized(raw.records, out.records)!;
      expect(patch).toBeDefined();
      const parsed = parseGedcom(enc(compareText));
      expect(applyNormPatch(parsed.records, structuredClone(patch))).toBe(true);
      expect(forestDiff(out.records, buildDataset(parsed).records)).toBeUndefined();
      // The low-memory path: normalized in place, diffed against a second parse.
      const profile = inferMainProfile(ds(mainText));
      const again = ds(compareText);
      const heads = again.records.map((r) => ({ tag: r.tag, xref: r.xref }));
      const inPlace = normalizeDataset(again, profile, collectLayoutValues(again).dateValues, { ...ALL_PASSES, inPlace: true });
      expect(diffNormalizedFromBytes(enc(compareText), heads, inPlace.dataset.records)).toEqual(patch);
    });
  }

  it("review shows the same note text written in the other shape as agreeing", () => {
    const tr = (key: string) => key;
    const text = "Lived in Ljubljana.\nSecond line.";
    // The main's own person carries the very note the incoming one does.
    for (const [mainText, compareText] of [
      [inlineMain("5.5.1").replace("1 NOTE Farmer.", "1 NOTE Lived in Ljubljana.\n2 CONT Second line."), sharedCompare("5.5.1")],
      [sharedMain("5.5.1").replace("0 @N1@ NOTE Farmer.", "0 @N1@ NOTE Lived in Ljubljana.\n1 CONT Second line."), inlineCompare("5.5.1")],
    ]) {
      const { main, dataset: out } = normalize(mainText, compareText);
      const row = individualFieldRows(tr, main.individuals.get("@I1@"), out.individuals.get("@I1@"), main, out).find((r) => r.key === "notes")!;
      expect(row.main).toBe(text);
      expect(row.state).toBe("agree");
    }
  });
});
