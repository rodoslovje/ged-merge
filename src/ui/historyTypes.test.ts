import { describe, it, expect } from "vitest";
import { applyRecordPatches, coalescePatches, dropNoopPatches, markMechanical, noteChangePatches, snapshotRecords, patchesFromSnapshots, type RecordPatch } from "./historyTypes";
import { applyNoteRefs, familyMembers, insertRecordAt, noteCtx, removeIndividual, removeNoteRecordIfOrphaned } from "../gedcom/edit";
import { fixConformance } from "../tools/fixConformance";
import { parseGedcom } from "../gedcom/parser";
import { buildDataset } from "../gedcom/builder";
import { serializeGedcom } from "../gedcom/serialize";
import { recordsNaming } from "../gedcom/assoc";
import type { Dataset, GedNode, Individual } from "../gedcom/types";

// ── helpers ────────────────────────────────────────────────────────────────

function rec(tag: string, xref: string, value?: string): GedNode {
  return { level: 0, tag, xref, children: [], ...(value !== undefined ? { value } : {}) };
}

/** Minimal dataset stub: only the fields snapshot/patch plumbing touches. */
function datasetOf(records: GedNode[]): Dataset {
  const individuals = new Map<string, Individual>();
  const families = new Map<string, never>();
  for (const r of records) {
    if (r.tag === "INDI" && r.xref) individuals.set(r.xref, { id: r.xref, raw: r } as unknown as Individual);
    if (r.tag === "FAM" && r.xref) families.set(r.xref, { id: r.xref, raw: r } as never);
  }
  return { records, individuals, families } as unknown as Dataset;
}

// ── deletion patches carry the record's original position ──────────────────
// Regression: undo of a deletion used to re-insert the record at the end of
// its tag block, silently reordering the file against the original.

describe("deletion patch index", () => {
  it("snapshotRecords records each snapshotted record's index", () => {
    const records = [rec("HEAD", "@H@"), rec("INDI", "@I1@"), rec("INDI", "@I2@"), rec("FAM", "@F1@"), rec("TRLR", "@T@")];
    const ds = datasetOf(records);
    const snaps = snapshotRecords(ds, ["@I2@"], ["@F1@"]);
    expect(snaps.indices.get("@I2@")).toBe(2);
    expect(snaps.indices.get("@F1@")).toBe(3);
  });

  it("finds each record's index afresh after the list has changed", () => {
    // Positions are remembered between snapshots; a list that moved since —
    // by one record or by hundreds — must still give the current index.
    const people = Array.from({ length: 300 }, (_, i) => rec("INDI", `@I${i}@`));
    const records = [rec("HEAD", "@H@"), ...people, rec("TRLR", "@T@")];
    const ds = datasetOf(records);
    expect(snapshotRecords(ds, ["@I250@"], []).indices.get("@I250@")).toBe(251);
    records.splice(1, 1);
    expect(snapshotRecords(ds, ["@I250@"], []).indices.get("@I250@")).toBe(250);
    records.splice(1, 100);
    expect(snapshotRecords(ds, ["@I250@"], []).indices.get("@I250@")).toBe(150);
    records.splice(1, 0, rec("NOTE", "@N1@"));
    expect(snapshotRecords(ds, ["@I250@", "@I101@"], []).indices).toEqual(new Map([["@I250@", 151], ["@I101@", 2]]));
  });

  it("patchesFromSnapshots sets index on deletion patches only", () => {
    const records = [rec("INDI", "@I1@"), rec("INDI", "@I2@", "orig"), rec("FAM", "@F1@")];
    const ds = datasetOf(records);
    const snaps = snapshotRecords(ds, ["@I1@", "@I2@"], []);
    // Delete @I1@ (index 0), modify @I2@ in place.
    ds.records.splice(0, 1);
    ds.individuals.delete("@I1@");
    ds.individuals.get("@I2@")!.raw.value = "changed";
    const patches = patchesFromSnapshots(ds, snaps);
    const deleted = patches.find((p) => p.id === "@I1@")!;
    const modified = patches.find((p) => p.id === "@I2@")!;
    expect(deleted.after).toBeNull();
    expect(deleted.index).toBe(0);
    expect(modified.after).not.toBeNull();
    expect(modified.index).toBeUndefined();
  });

  it("insertRecordAt restores a record at its original index", () => {
    const records = [rec("INDI", "@I1@"), rec("INDI", "@I3@"), rec("TRLR", "@T@")];
    insertRecordAt(records, rec("INDI", "@I2@"), 1);
    expect(records.map((r) => r.xref)).toEqual(["@I1@", "@I2@", "@I3@", "@T@"]);
  });

  it("insertRecordAt never inserts past TRLR and falls back without an index", () => {
    const records = [rec("INDI", "@I1@"), rec("TRLR", "@T@")];
    insertRecordAt(records, rec("INDI", "@I2@"), 5); // out of range → tag-group fallback
    expect(records.map((r) => r.xref)).toEqual(["@I1@", "@I2@", "@T@"]);
    insertRecordAt(records, rec("INDI", "@I3@"), 3); // index would land on/after TRLR
    expect(records[records.length - 1].tag).toBe("TRLR");
  });
});

// ── coalescePatches ────────────────────────────────────────────────────────

const node = (value: string): GedNode => ({ level: 0, tag: "INDI", value, children: [] });

describe("coalescePatches", () => {
  it("merges two patches of one record into first-before / last-after", () => {
    const patches: RecordPatch[] = [
      { type: "individual", id: "@I1@", before: node("original"), after: node("renamed") },
      { type: "individual", id: "@I1@", before: node("renamed"), after: node("renamed+map") },
      { type: "individual", id: "@I2@", before: node("x"), after: node("y") },
    ];
    const merged = coalescePatches(patches);
    expect(merged).toHaveLength(2);
    expect((merged[0].before as GedNode).value).toBe("original");
    expect((merged[0].after as GedNode).value).toBe("renamed+map");
    expect(merged[1].id).toBe("@I2@");
  });

  it("keeps a trailing delete, with its index", () => {
    const patches: RecordPatch[] = [
      { type: "individual", id: "@I1@", before: node("a"), after: node("b") },
      { type: "individual", id: "@I1@", before: node("b"), after: null, index: 3 },
    ];
    const merged = coalescePatches(patches);
    expect(merged).toHaveLength(1);
    expect((merged[0].before as GedNode).value).toBe("a");
    expect(merged[0].after).toBeNull();
    expect(merged[0].index).toBe(3);
  });

  it("keeps mechanical only when every merged patch is mechanical", () => {
    const merged = coalescePatches([
      { type: "individual", id: "@I1@", before: node("a"), after: node("b"), mechanical: true },
      { type: "individual", id: "@I1@", before: node("b"), after: node("c"), mechanical: true },
      { type: "individual", id: "@I2@", before: node("x"), after: node("y"), mechanical: true },
      { type: "individual", id: "@I2@", before: node("y"), after: node("z") },
    ]);
    expect(merged.find((p) => p.id === "@I1@")?.mechanical).toBe(true);
    expect(merged.find((p) => p.id === "@I2@")?.mechanical).toBeUndefined();
  });
});

// ── markMechanical ─────────────────────────────────────────────────────────

describe("markMechanical", () => {
  it("flags modifications and deletions but never creations", () => {
    const patches: RecordPatch[] = [
      { type: "individual", id: "@I1@", before: node("a"), after: node("b") },
      { type: "individual", id: "@I2@", before: node("gone"), after: null },
      { type: "record", id: "@S1@", before: null, after: node("born") },
    ];
    markMechanical(patches);
    expect(patches[0].mechanical).toBe(true);
    expect(patches[1].mechanical).toBe(true);
    expect(patches[2].mechanical).toBeUndefined();
  });
});

// ── dropNoopPatches ────────────────────────────────────────────────────────
// Regression: adding a relative into an existing family pushed an unchanged
// patch for the anchor person, falsely marking them dirty and CHAN-stamping
// an untouched record at save time.

describe("dropNoopPatches", () => {
  it("drops patches whose before and after are identical, keeping real ones", () => {
    const patches: RecordPatch[] = [
      { type: "individual", id: "@I1@", before: node("same"), after: node("same") },
      { type: "individual", id: "@I2@", before: node("old"), after: node("new") },
    ];
    expect(dropNoopPatches(patches).map((p) => p.id)).toEqual(["@I2@"]);
  });

  it("always keeps creations and deletions", () => {
    const patches: RecordPatch[] = [
      { type: "individual", id: "@I3@", before: null, after: node("born") },
      { type: "family", id: "@F1@", before: node("gone"), after: null, index: 4 },
    ];
    expect(dropNoopPatches(patches)).toEqual(patches);
  });
});

// ── undo puts a pruned shared record back where it was ─────────────────────
// Regression: undo re-added a deleted NOTE/SOUR/OBJE record after the last
// record of its tag, ignoring its recorded index — the file came back
// reordered, and later index-based restores landed one slot off.

describe("undo of a pruned shared note", () => {
  it("restores the record at its index, byte-identical", () => {
    const text = [
      "0 HEAD", "0 @I1@ INDI", "1 NOTE @N1@", "0 @N1@ NOTE First", "0 @N2@ NOTE Second",
      "0 @I2@ INDI", "1 NOTE @N2@", "0 TRLR",
    ].join("\n");
    const ds = buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
    const before = serializeGedcom(ds.records);
    const snap = snapshotRecords(ds, ["@I1@"], []);
    const indi = ds.individuals.get("@I1@")!;
    indi.raw.children = indi.raw.children.filter((c) => c.tag !== "NOTE");
    const ctx = noteCtx(ds.records, "5.5.1");
    removeNoteRecordIfOrphaned(ctx, "@N1@");
    const patches = [
      ...patchesFromSnapshots(ds, snap),
      ...noteChangePatches(ctx.changes, { kind: "individual", id: "@I1@" }),
    ];
    expect(ds.records.some((r) => r.xref === "@N1@")).toBe(false);
    applyRecordPatches(ds, patches, "undo");
    expect(serializeGedcom(ds.records)).toBe(before);
  });

  it("restores records of every type in one ascending pass", () => {
    const records = [rec("HEAD", "@H@"), rec("INDI", "@I1@"), rec("NOTE", "@N1@"), rec("INDI", "@I2@"), rec("NOTE", "@N2@"), rec("TRLR", "@T@")];
    const ds = datasetOf(records);
    const patches: RecordPatch[] = [
      { type: "record", id: "@N1@", before: rec("NOTE", "@N1@"), after: null, index: 2 },
      { type: "individual", id: "@I2@", before: rec("INDI", "@I2@"), after: null, index: 3 },
    ];
    applyRecordPatches(ds, patches, "redo");
    expect(ds.records.map((r) => r.xref)).toEqual(["@H@", "@I1@", "@N2@", "@T@"]);
    applyRecordPatches(ds, patches, "undo");
    expect(ds.records.map((r) => r.xref)).toEqual(["@H@", "@I1@", "@N1@", "@I2@", "@N2@", "@T@"]);
  });
});

describe("undo of a source record edit", () => {
  it("shows the restored title on the people citing it", () => {
    const text = [
      "0 HEAD", "0 @I1@ INDI", "1 BIRT", "2 SOUR @S1@", "0 @S1@ SOUR", "1 TITL Old title", "0 TRLR",
    ].join("\n");
    const ds = buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
    const src = ds.records.find((r) => r.xref === "@S1@")!;
    const before = structuredClone(src);
    src.children[0].value = "New title";
    const after = structuredClone(src);
    applyRecordPatches(ds, [{ type: "record", id: "@S1@", before, after }], "redo");
    expect(ds.individuals.get("@I1@")!.events[0].sources?.[0].title).toBe("New title");
    expect(applyRecordPatches(ds, [{ type: "record", id: "@S1@", before, after }], "undo")).toBe(true);
    expect(ds.individuals.get("@I1@")!.events[0].sources?.[0].title).toBe("Old title");
  });
});

// ── a delete leaves no pointer to the person behind ────────────────────────
// Regression: deleting a person stripped only ASSO/_ASSO lines at levels 1–2;
// an ALIA, ANCI/DESI, a level-3 _ASSO or a vendor pointer kept naming them.

describe("deleting a person named by non-association pointers", () => {
  it("drops every line naming them, and undo puts each back", () => {
    const text = [
      "0 HEAD",
      "0 @I1@ INDI", "1 ALIA @I2@", "1 ANCI @I2@", "1 BAPM", "2 SOUR @S1@", "3 _ASSO @I2@", "4 RELA Witness",
      "0 @I2@ INDI", "1 NAME Ana /Novak/",
      "0 @I3@ INDI", "1 _LINK @I2@", "1 DESI @I2@",
      "0 @S1@ SOUR", "0 TRLR",
    ].join("\n");
    const ds = buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
    const before = serializeGedcom(ds.records);
    const naming = recordsNaming(ds.records, new Set(["@I2@"]));
    expect(naming.sort()).toEqual(["@I1@", "@I3@"]);
    const snap = snapshotRecords(ds, ["@I2@", ...naming], naming);
    removeIndividual(ds, ds.individuals.get("@I2@")!);
    expect(serializeGedcom(ds.records)).not.toContain("@I2@");
    applyRecordPatches(ds, patchesFromSnapshots(ds, snap), "undo");
    expect(serializeGedcom(ds.records)).toBe(before);
  });
});

// ── a delete in a one-sided file is undone whole ───────────────────────────
// Regression: @I3@'s FAMC names @F1@, which lists no CHIL. Deleting @F1@'s only
// HUSB prunes the family and strips that FAMC — so @I3@ must be in the
// snapshot, or the change is never marked dirty and undo cannot restore it.

describe("deleting a person from a one-sided family", () => {
  it("snapshots the back-linked child, so undo restores its FAMC", () => {
    const text = [
      "0 HEAD", "0 @I1@ INDI", "1 FAMS @F1@", "0 @I3@ INDI", "1 FAMC @F1@", "0 @F1@ FAM", "1 HUSB @I1@", "0 TRLR",
    ].join("\n");
    const ds = buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
    const before = serializeGedcom(ds.records);
    // What EditView's delete snapshots: the person, and every member of their families.
    const fam = ds.families.get("@F1@")!;
    const snap = snapshotRecords(ds, new Set(["@I1@", ...familyMembers(ds, fam)]), new Set(["@F1@"]));
    removeIndividual(ds, ds.individuals.get("@I1@")!);
    const patches = patchesFromSnapshots(ds, snap);
    expect(patches.map((p) => p.id).sort()).toEqual(["@F1@", "@I1@", "@I3@"]);
    applyRecordPatches(ds, patches, "undo");
    expect(serializeGedcom(ds.records)).toBe(before);
  });
});

describe("coalescing duplicate patches for safe undo", () => {
  it("coalesces create+delete in coalescePatches and dropNoopPatches", () => {
    const patches: RecordPatch[] = [
      { type: "record", id: "@N1@", before: null, after: rec("NOTE", "@N1@", "tmp") },
      { type: "record", id: "@N1@", before: rec("NOTE", "@N1@", "tmp"), after: null },
    ];
    expect(coalescePatches(patches)).toEqual([]);
    expect(dropNoopPatches([{ type: "record", id: "@N1@", before: null, after: null }])).toEqual([]);
  });

  it("noteChangePatches coalesces creating a private shared note so undo removes it without an orphan", () => {
    const text = [
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
      "0 @I1@ INDI", "1 NAME Janez /Novak/", "1 NOTE @N1@",
      "0 @N1@ NOTE Existing shared note",
      "0 TRLR", "",
    ].join("\n");
    const ds = buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
    const before = serializeGedcom(ds.records);
    const snap = snapshotRecords(ds, ["@I1@"], []);
    const ctx = noteCtx(ds.records, "5.5.1");
    applyNoteRefs(ctx, ds.individuals.get("@I1@")!.raw, [
      { xref: "@N1@", text: "Existing shared note" },
      { text: "Private shared note", private: true },
    ], ["NAME", "NOTE"]);
    const patches = [
      ...patchesFromSnapshots(ds, snap),
      ...noteChangePatches(ctx.changes, { kind: "individual", id: "@I1@" }),
    ];
    const n2Patches = patches.filter((p) => p.type === "record" && p.id === "@N2@");
    expect(n2Patches).toHaveLength(1);
    expect(n2Patches[0].before).toBeNull();
    applyRecordPatches(ds, patches, "undo");
    expect(ds.records.some((r) => r.xref === "@N2@")).toBe(false);
    expect(serializeGedcom(ds.records)).toBe(before);
  });

  it("fixConformance coalesces multiple sub-pass edits on the same record so undo restores the original", () => {
    // @I1@ triggers both byRecord (uppercase PEDI value) and stampsPass (nested CHAN under BIRT).
    const text = [
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
      "0 @I1@ INDI", "1 NAME Janez /Novak/",
      "1 BIRT", "2 DATE 1850", "2 CHAN", "3 DATE 1 JAN 2020",
      "1 FAMC @F1@", "2 PEDI Adopted",
      "0 @F1@ FAM", "1 CHIL @I1@",
      "0 TRLR", "",
    ].join("\n");
    const ds = buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
    const before = serializeGedcom(ds.records);
    const patches = fixConformance(ds);
    const i1Patches = patches.filter((p) => p.id === "@I1@");
    expect(i1Patches).toHaveLength(1);
    expect(serializeGedcom(ds.records)).not.toBe(before);
    applyRecordPatches(ds, patches, "undo");
    expect(serializeGedcom(ds.records)).toBe(before);
  });
});
