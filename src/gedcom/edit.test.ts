import { describe, expect, it } from "vitest";
import { parseGedcom } from "./parser";
import { buildDataset } from "./builder";
import { childrenByTag, firstChild } from "./node";
import { serializeGedcom } from "./serialize";
import { cropOf } from "./source";
import { collectMediaRefs } from "./media";
import type { Dataset, GedNode } from "./types";
import { validateConformance } from "../tools/conformance/conformance";
import { famEventNodesByTag } from "./eventTags";
import {
  addAdditionalName,
  addChild,
  addEventField,
  addEventNode,
  addFamilyEventNode,
  addObjeToSource,
  addParent,
  addPartner,
  attachInlineMedia,
  attachMediaPointer,
  attachSourceCitation,
  linkPageMedia,
  createMediaRecord,
  mediaTitleLine,
  writeMediaTitle,
  findSharedMediaByFile,
  nextXref,
  pruneUnreferencedMedia,
  pruneUnreferencedSource,
  removeMediaAt,
  removeMediaLinkByUrl,
  setMediaLinkUrl,
  reorderMedia,
  setCropRegion,
  setMediaInfo,
  changeEventTagAtIndex,
  changeFamilyEventTag,
  connectExistingChild,
  connectExistingParent,
  connectExistingPartner,
  createSourceRecord,
  detachChildFromFamily,
  detachSpouseRole,
  foldAdditionalNameToMarnm,
  INDI_CHILD_ORDER,
  insertRecord,
  copyEventToFamily,
  familyCopyBlock,
  copyEventToIndividual,
  rebuildFamily,
  rebuildIndividual,
  removeAdditionalName,
  removeEventAtIndex,
  removeFamilyEvent,
  removeFamily,
  removeIndividual,
  familiesNaming,
  removeSourceCitationAtIndex,
  setAdditionalName,
  setEventField,
  setEventFieldAtIndex,
  setFamilyEventField,
  noteCtx,
  setFamilyNotes,
  setFsIds,
  preferredFsIdTag,
  setIndividualLinks,
  setMarriedName,
  setName,
  setNickname,
  setNotes,
  setSex,
  setSourceRecordFields,
  sourceRecordEditFields,
  updateSourceCitation,
} from "./edit";

function buildFromText(text: string) {
  const buf = new TextEncoder().encode(text);
  const parsed = parseGedcom(buf.buffer);
  return buildDataset(parsed);
}

/** Deep-clone a GedNode (as cloneNode does). */
function clone<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

/**
 * Simulate the applyEditPatches logic from EditView for a single patch.
 * direction "undo" restores patch.before; "redo" restores patch.after.
 */
function applyPatch(
  ds: Dataset,
  patch: { type: "individual" | "family"; id: string; before: GedNode | null; after: GedNode | null },
  dir: "undo" | "redo",
): void {
  const raw = dir === "undo" ? patch.before : patch.after;
  if (raw === null) {
    const ri = ds.records.findIndex((r) => r.xref === patch.id);
    if (ri !== -1) ds.records.splice(ri, 1);
    if (patch.type === "individual") ds.individuals.delete(patch.id);
    else ds.families.delete(patch.id);
    return;
  }
  const snap = clone(raw);
  if (patch.type === "individual") {
    const ex = ds.individuals.get(patch.id);
    if (ex) { ex.raw.value = snap.value; ex.raw.children = snap.children; rebuildIndividual(ds, ex); }
    else { insertRecord(ds.records, snap); rebuildIndividual(ds, { raw: snap } as never); }
  } else {
    const ex = ds.families.get(patch.id);
    if (ex) { ex.raw.value = snap.value; ex.raw.children = snap.children; rebuildFamily(ds, ex); }
    else { insertRecord(ds.records, snap); rebuildFamily(ds, { raw: snap } as never); }
  }
}

const BASE = [
  "0 HEAD",
  "1 GEDC",
  "2 VERS 5.5.1",
  "0 @I1@ INDI",
  "1 NAME Janez /Novak/",
  "1 SEX M",
  "1 FAMC @F1@",
  "0 TRLR",
  "",
].join("\n");

const FAM_BASE = [
  "0 HEAD",
  "1 GEDC",
  "2 VERS 5.5.1",
  "0 @I1@ INDI",
  "1 NAME Janez /Novak/",
  "1 FAMS @F1@",
  "0 @I2@ INDI",
  "1 NAME Ana /Kos/",
  "1 FAMS @F1@",
  "0 @I3@ INDI",
  "1 NAME Bine /Novak/",
  "1 FAMC @F1@",
  "0 @F1@ FAM",
  "1 HUSB @I1@",
  "1 WIFE @I2@",
  "1 CHIL @I3@",
  "0 TRLR",
  "",
].join("\n");

// ─── setEventField ────────────────────────────────────────────────────────────

describe("setEventField", () => {
  it("returns the new event node, so callers can attach further sub-nodes (e.g. SOUR) right after", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const node = setEventField(indi, "BIRT", { date: "12 JAN 1850" });
    expect(node?.tag).toBe("BIRT");
    expect(indi.raw.children).toContain(node);
  });

  it("returns undefined when there's nothing to set and no event already exists", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    expect(setEventField(indi, "BIRT", {})).toBeUndefined();
  });

  it("clears the note it was given and leaves the event's other notes standing", () => {
    // This used to remove every NOTE on the event, so that clearing the one the
    // editor showed could not be followed by a second one appearing in its
    // place. The editor now shows them all, each clearable on its own, so
    // taking the others with it is plain data loss.
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 BIRT",
      "2 DATE 12 JAN 1850",
      "2 NOTE First note",
      "2 NOTE Second note",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    expect(indi.events[0].note).toBe("First note");

    setEventField(indi, "BIRT", { note: "" });

    const updated = rebuildIndividual(ds, indi);
    expect(updated.events[0].note).toBe("Second note");
    expect(updated.events[0].noteRefs?.map((r) => r.text)).toEqual(["Second note"]);
    expect(serializeGedcom(ds.records)).not.toContain("First note");
  });

  it("creates a new event with date and place, ordered before FAMC", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "BIRT", { date: "12 JAN 1850", place: "Kranj, Slovenija" });

    expect(serializeGedcom(ds.records)).toBe([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 SEX M",
      "1 BIRT",
      "2 DATE 12 JAN 1850",
      "2 PLAC Kranj, Slovenija",
      "1 FAMC @F1@",
      "0 TRLR",
      "",
    ].join("\n"));

    const updated = rebuildIndividual(ds, indi);
    expect(updated.events[0].date?.raw).toBe("12 JAN 1850");
    expect(updated.events[0].place?.raw).toBe("Kranj, Slovenija");
    expect(ds.individuals.get("@I1@")).toBe(updated);
  });

  it("updates an existing DATE in place", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 BIRT",
      "2 DATE 12 JAN 1850",
      "2 PLAC Kranj",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "BIRT", { date: "15 FEB 1851" });

    const updated = rebuildIndividual(ds, indi);
    expect(updated.events[0].date?.raw).toBe("15 FEB 1851");
    expect(updated.events[0].place?.raw).toBe("Kranj");
  });

  it("removes the DATE line and the whole event once it's empty", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 BIRT",
      "2 DATE 12 JAN 1850",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "BIRT", { date: "" });

    expect(serializeGedcom(ds.records)).toBe([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "0 TRLR",
      "",
    ].join("\n"));
  });

  it("sets and clears event links", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;

    setEventField(indi, "DEAT", { date: "1920", links: ["https://example.com/a", "https://example.com/b"] });
    let updated = rebuildIndividual(ds, indi);
    expect(updated.events[0].links).toEqual(["https://example.com/a", "https://example.com/b"]);

    setEventField(indi, "DEAT", { links: [] });
    updated = rebuildIndividual(ds, indi);
    expect(updated.events[0].links).toBeUndefined();
  });

  it("does nothing when there's no event and no content to add", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "DEAT", { date: "", place: "" });
    expect(serializeGedcom(ds.records)).toBe(BASE);
  });

  it("sets and clears the event address", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;

    setEventField(indi, "RESI", { address: "Glavni trg 1, Kranj" });
    let updated = rebuildIndividual(ds, indi);
    expect(updated.events[0].address?.raw).toBe("Glavni trg 1, Kranj");
    expect(serializeGedcom(ds.records)).toContain("2 ADDR Glavni trg 1, Kranj");

    setEventField(indi, "RESI", { address: "" });
    updated = rebuildIndividual(ds, indi);
    expect(updated.events).toHaveLength(0);
  });
});

describe("addEventField", () => {
  it("creates its own node rather than reusing one just created for another pending row of the same tag", () => {
    // Mirrors two unresolved incoming-only RESI rows in Edit mode: committing
    // a field on the first materializes a main node; committing a field on
    // the second must not overwrite that node (see EditView's extra-row
    // commitField, which used to call setEventField — tag-only lookup — and
    // silently clobbered the first row's just-created event).
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;

    addEventField(indi, "RESI", { date: "Oct 1997", place: "Ljubljana, Slovenia" });
    addEventField(indi, "RESI", { date: "BEF 1997", place: "Zagreb, Croatia" });

    const updated = rebuildIndividual(ds, indi);
    const resiEvents = updated.events.filter((e) => e.tag === "RESI");
    expect(resiEvents).toHaveLength(2);
    expect(resiEvents[0].place?.raw).toBe("Ljubljana, Slovenia");
    expect(resiEvents[1].place?.raw).toBe("Zagreb, Croatia");
  });

  it("returns undefined and adds nothing when there's no content", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    expect(addEventField(indi, "RESI", {})).toBeUndefined();
    expect(serializeGedcom(ds.records)).toBe(BASE);
  });
});

// ─── copyEventToIndividual / copyEventToFamily ───────────────────────────────

describe("copyEventToIndividual", () => {
  const HOUSEHOLD = [
    "0 HEAD",
    "1 GEDC",
    "2 VERS 5.5.1",
    "0 @I1@ INDI",
    "1 NAME Janez /Novak/",
    "1 RESI",
    "2 DATE 1920",
    "2 PLAC Kranj, Slovenija",
    "3 MAP",
    "4 LATI N46.239",
    "4 LONG E14.355",
    "2 ADDR Koroška cesta 14",
    "2 NOTE Preselil se je po poroki",
    "2 SOUR @S1@",
    "3 PAGE 12",
    "0 @I2@ INDI",
    "1 NAME Ana /Kos/",
    "0 @S1@ SOUR",
    "1 TITL Popis 1920",
    "0 TRLR",
    "",
  ].join("\n");

  it("brings the whole event subtree — place coordinate, address, note and citation — to the target", () => {
    const ds = buildFromText(HOUSEHOLD);
    const source = ds.individuals.get("@I1@")!;
    const target = ds.individuals.get("@I2@")!;
    const resiNode = source.raw.children.find((c) => c.tag === "RESI")!;

    expect(copyEventToIndividual(target, resiNode)).toBeDefined();

    const updated = rebuildIndividual(ds, target);
    const resi = updated.events.find((e) => e.tag === "RESI")!;
    expect(resi.date?.raw).toBe("1920");
    expect(resi.place?.raw).toBe("Kranj, Slovenija");
    expect(resi.place?.coord).toEqual({ lat: 46.239, lon: 14.355 });
    expect(resi.address?.raw).toBe("Koroška cesta 14");
    expect(resi.note).toContain("Preselil se je po poroki");
    expect(resi.sources?.[0]?.page).toBe("12");
  });

  it("leaves the source record untouched", () => {
    const ds = buildFromText(HOUSEHOLD);
    const source = ds.individuals.get("@I1@")!;
    const before = clone(source.raw);
    copyEventToIndividual(ds.individuals.get("@I2@")!, source.raw.children.find((c) => c.tag === "RESI")!);
    expect(source.raw).toEqual(before);
  });

  it("refuses a second identical copy, so re-running the same copy adds nothing", () => {
    const ds = buildFromText(HOUSEHOLD);
    const resiNode = ds.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "RESI")!;
    const target = ds.individuals.get("@I2@")!;

    copyEventToIndividual(target, resiNode);
    expect(copyEventToIndividual(target, resiNode)).toBeUndefined();
    expect(rebuildIndividual(ds, target).events.filter((e) => e.tag === "RESI")).toHaveLength(1);
  });

  it("still copies a different event of a tag the target already uses", () => {
    const ds = buildFromText(HOUSEHOLD);
    const resiNode = ds.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "RESI")!;
    const target = ds.individuals.get("@I2@")!;
    setEventField(target, "RESI", { date: "1899", place: "Ljubljana" });

    expect(copyEventToIndividual(target, resiNode)).toBeDefined();
    expect(rebuildIndividual(ds, target).events.filter((e) => e.tag === "RESI")).toHaveLength(2);
  });

  it("marks the copy as new, so save-time audit stamping treats it as added", () => {
    const ds = buildFromText(HOUSEHOLD);
    const resiNode = ds.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "RESI")!;
    const copy = copyEventToIndividual(ds.individuals.get("@I2@")!, resiNode)!;
    expect(copy.auditStamp).toBe("new");
    expect(resiNode.auditStamp).toBeUndefined();
  });
});

describe("copyEventToFamily", () => {
  const TWO_FAMILIES = [
    "0 HEAD",
    "1 GEDC",
    "2 VERS 5.5.1",
    "0 @F1@ FAM",
    "1 MARR",
    "2 DATE 4 MAY 1901",
    "2 PLAC Kranj, Slovenija",
    "0 @F2@ FAM",
    "0 TRLR",
    "",
  ].join("\n");

  it("copies the event onto another family", () => {
    const ds = buildFromText(TWO_FAMILIES);
    const marr = ds.families.get("@F1@")!.raw.children.find((c) => c.tag === "MARR")!;
    const target = ds.families.get("@F2@")!;

    expect(copyEventToFamily(target, marr)).toBeDefined();
    const updated = rebuildFamily(ds, target);
    expect(updated.events.find((e) => e.tag === "MARR")?.date?.raw).toBe("4 MAY 1901");
  });

  it("adds the copy beside a family's own event of this tag — a second wedding", () => {
    const ds = buildFromText(TWO_FAMILIES);
    const marr = ds.families.get("@F1@")!.raw.children.find((c) => c.tag === "MARR")!;
    const target = ds.families.get("@F2@")!;
    setFamilyEventField(target, "MARR", { date: "1899" });

    expect(copyEventToFamily(target, marr)).toBeDefined();
    const updated = rebuildFamily(ds, target);
    expect(updated.events.filter((e) => e.tag === "MARR").map((e) => e.date?.raw)).toEqual(["1899", "4 MAY 1901"]);
  });

  it("refuses a copy identical to an event the family already has", () => {
    const ds = buildFromText(TWO_FAMILIES);
    const marr = ds.families.get("@F1@")!.raw.children.find((c) => c.tag === "MARR")!;
    const target = ds.families.get("@F2@")!;
    copyEventToFamily(target, marr);

    expect(familyCopyBlock(target, marr)).toBe("duplicate");
    expect(copyEventToFamily(target, marr)).toBeUndefined();
    expect(rebuildFamily(ds, target).events).toHaveLength(1);
  });
});

// ─── addEventNode / removeEventAtIndex ───────────────────────────────────────

describe("addEventNode", () => {
  it("appends a new empty event in canonical order", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    addEventNode(indi, "DEAT");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.events.some((e) => e.tag === "DEAT")).toBe(true);
  });

  it("appends a second RESI event after the first", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "RESI", { date: "1900" });
    rebuildIndividual(ds, indi);
    addEventNode(indi, "RESI");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.events.filter((e) => e.tag === "RESI")).toHaveLength(2);
    // Second RESI should immediately follow the first in raw children
    const resiNodes = indi.raw.children.filter((c) => c.tag === "RESI");
    const firstIdx = indi.raw.children.indexOf(resiNodes[0]);
    const secondIdx = indi.raw.children.indexOf(resiNodes[1]);
    expect(secondIdx).toBe(firstIdx + 1);
  });
});

describe("removeEventAtIndex", () => {
  it("removes BIRT at index 0", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 BIRT",
      "2 DATE 12 JAN 1850",
      "1 DEAT",
      "2 DATE 1920",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    expect(indi.events[0].tag).toBe("BIRT");
    removeEventAtIndex(indi, 0);
    const updated = rebuildIndividual(ds, indi);
    expect(updated.events).toHaveLength(1);
    expect(updated.events[0].tag).toBe("DEAT");
  });

  it("addresses events by their index in `events`, skipping a MyHeritage change stamp that precedes them", () => {
    // The `EVEN` + `TYPE _UPD` stamp carries an event tag but is not lifted
    // into `events`; an index that counted it would delete RESI's neighbour.
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 BIRT",
      "2 DATE 1850",
      "1 EVEN 31 JAN 2020 13:12:03 GMT -0500",
      "2 TYPE _UPD",
      "1 RESI",
      "2 DATE 1880",
      "1 DEAT",
      "2 DATE 1920",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    expect(indi.events.map((e) => e.tag)).toEqual(["BIRT", "RESI", "DEAT"]);
    removeEventAtIndex(indi, 1); // RESI
    let updated = rebuildIndividual(ds, indi);
    expect(updated.events.map((e) => e.tag)).toEqual(["BIRT", "DEAT"]);
    expect(firstChild(updated.raw, "EVEN")?.value).toBe("31 JAN 2020 13:12:03 GMT -0500");
    changeEventTagAtIndex(updated, 1, "BURI"); // DEAT, not the stamp
    updated = rebuildIndividual(ds, updated);
    expect(updated.events.map((e) => e.tag)).toEqual(["BIRT", "BURI"]);
    setEventFieldAtIndex(updated, 1, { date: "1921" });
    updated = rebuildIndividual(ds, updated);
    expect(updated.events[1].date?.raw).toBe("1921");
    expect(firstChild(updated.raw, "EVEN")?.children.some((c) => c.tag === "DATE")).toBe(false);
  });

  it("removes a middle event leaving others intact", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 BIRT",
      "2 DATE 1850",
      "1 RESI",
      "2 DATE 1880",
      "1 DEAT",
      "2 DATE 1920",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    removeEventAtIndex(indi, 1); // remove RESI
    const updated = rebuildIndividual(ds, indi);
    expect(updated.events.map((e) => e.tag)).toEqual(["BIRT", "DEAT"]);
  });
});

describe("changeEventTagAtIndex", () => {
  it("changes an OCCU event into an EDUC event, keeping its fields", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "OCCU", { value: "Farmer", date: "1880" });
    rebuildIndividual(ds, indi);
    changeEventTagAtIndex(indi, 0, "EDUC");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.events).toHaveLength(1);
    expect(updated.events[0].tag).toBe("EDUC");
    expect(updated.events[0].value).toBe("Farmer");
    expect(updated.events[0].date?.raw).toBe("1880");
  });

  it("keeps the event's original position among siblings rather than moving it to its new tag's canonical position", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 BIRT",
      "2 DATE 1850",
      "1 OCCU Farmer",
      "1 DEAT",
      "2 DATE 1920",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    changeEventTagAtIndex(indi, 1, "BURI"); // OCCU at index 1 → BURI, canonically belongs after DEAT
    const updated = rebuildIndividual(ds, indi);
    expect(updated.events.map((e) => e.tag)).toEqual(["BIRT", "BURI", "DEAT"]);
  });

  it("is a no-op for an out-of-range index or an unchanged tag", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "OCCU", { value: "Farmer" });
    rebuildIndividual(ds, indi);
    changeEventTagAtIndex(indi, 5, "EDUC");
    changeEventTagAtIndex(indi, 0, "OCCU");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.events.map((e) => e.tag)).toEqual(["OCCU"]);
  });
});

// ─── setFamilyEventField ─────────────────────────────────────────────────────

describe("setFamilyEventField", () => {
  const FAM_INDI_BASE = [
    "0 HEAD",
    "1 GEDC",
    "2 VERS 5.5.1",
    "0 @I1@ INDI",
    "1 NAME Janez /Novak/",
    "1 FAMS @F1@",
    "0 @I2@ INDI",
    "1 NAME Ana /Kos/",
    "1 FAMS @F1@",
    "0 @F1@ FAM",
    "1 HUSB @I1@",
    "1 WIFE @I2@",
    "0 TRLR",
    "",
  ].join("\n");

  it("creates a new MARR event with date and place, ordered after HUSB/WIFE", () => {
    const ds = buildFromText(FAM_INDI_BASE);
    const fam = ds.families.get("@F1@")!;
    setFamilyEventField(fam, "MARR", { date: "5 MAY 1880", place: "Ljubljana" });

    expect(serializeGedcom(ds.records)).toContain([
      "0 @F1@ FAM",
      "1 HUSB @I1@",
      "1 WIFE @I2@",
      "1 MARR",
      "2 DATE 5 MAY 1880",
      "2 PLAC Ljubljana",
    ].join("\n"));

    const updated = rebuildFamily(ds, fam);
    expect(updated.events[0].date?.raw).toBe("5 MAY 1880");
    expect(updated.events[0].place?.raw).toBe("Ljubljana");
    expect(ds.families.get("@F1@")).toBe(updated);
  });

  it("removes the MARR event once it's empty", () => {
    const ds = buildFromText(FAM_INDI_BASE);
    const fam = ds.families.get("@F1@")!;
    setFamilyEventField(fam, "MARR", { date: "1880" });
    setFamilyEventField(fam, "MARR", { date: "" });

    expect(serializeGedcom(ds.records)).toBe(FAM_INDI_BASE);
  });
});

// ─── addFamilyEventNode / removeFamilyEvent ───────────────────────────────────

/** A civil and a church wedding: two `MARR` on one family. */
const TWO_MARR = [
  "0 HEAD",
  "1 GEDC",
  "2 VERS 5.5.1",
  "2 FORM LINEAGE-LINKED",
  "1 CHAR UTF-8",
  "0 @F1@ FAM",
  "1 MARR",
  "2 DATE 4 MAY 1901",
  "2 PLAC Kranj",
  "1 MARR",
  "2 DATE 9 JUN 1901",
  "2 PLAC Ljubljana",
  "1 DIV",
  "2 DATE 1920",
  "0 TRLR",
  "",
].join("\n");

describe("repeated family events, addressed by instance", () => {
  it("updates the second MARR and leaves the first alone", () => {
    const ds = buildFromText(TWO_MARR);
    const fam = ds.families.get("@F1@")!;
    setFamilyEventField(fam, "MARR", { date: "10 JUN 1901" }, undefined, 1);
    const updated = rebuildFamily(ds, fam);
    expect(updated.events.map((e) => e.date?.raw)).toEqual(["4 MAY 1901", "10 JUN 1901", "1920"]);
    expect(famEventNodesByTag(fam.raw, "MARR")[1].auditStamp).toBe("changed");
    expect(famEventNodesByTag(fam.raw, "MARR")[0].auditStamp).toBeUndefined();
  });

  it("instance 0 keeps addressing the first, as before", () => {
    const ds = buildFromText(TWO_MARR);
    const fam = ds.families.get("@F1@")!;
    setFamilyEventField(fam, "MARR", { place: "Kranj, Slovenija" });
    expect(rebuildFamily(ds, fam).events.map((e) => e.place?.raw)).toEqual(["Kranj, Slovenija", "Ljubljana", undefined]);
  });

  it("writes an instance the family lacks as a new event after the tag's last", () => {
    const ds = buildFromText(TWO_MARR);
    const fam = ds.families.get("@F1@")!;
    setFamilyEventField(fam, "MARR", { date: "1950" }, undefined, 2);
    const updated = rebuildFamily(ds, fam);
    expect(updated.events.map((e) => `${e.tag} ${e.date?.raw}`)).toEqual(["MARR 4 MAY 1901", "MARR 9 JUN 1901", "MARR 1950", "DIV 1920"]);
  });

  it("removes the instance asked for, not the first", () => {
    const ds = buildFromText(TWO_MARR);
    const fam = ds.families.get("@F1@")!;
    removeFamilyEvent(fam, "MARR", 1);
    expect(rebuildFamily(ds, fam).events.map((e) => e.date?.raw)).toEqual(["4 MAY 1901", "1920"]);
    removeFamilyEvent(fam, "MARR", 0);
    expect(rebuildFamily(ds, fam).events.map((e) => e.date?.raw)).toEqual(["1920"]);
    removeFamilyEvent(fam, "MARR", 3);
    expect(rebuildFamily(ds, fam).events).toHaveLength(1);
  });

  it("adds a second MARR after the first, so it is the tag's next instance", () => {
    const ds = buildFromText(TWO_MARR);
    const fam = ds.families.get("@F1@")!;
    removeFamilyEvent(fam, "MARR", 1);
    addFamilyEventNode(fam, "MARR");
    setFamilyEventField(fam, "MARR", { date: "1902" }, undefined, 1);
    expect(rebuildFamily(ds, fam).events.map((e) => `${e.tag} ${e.date?.raw}`)).toEqual(["MARR 4 MAY 1901", "MARR 1902", "DIV 1920"]);
  });

  it("writes lines strict 5.5.1 and 7.0 accept", () => {
    for (const vers of ["5.5.1", "7.0"]) {
      const ds = buildFromText(TWO_MARR.replace("2 VERS 5.5.1", `2 VERS ${vers}`));
      const before = validateConformance(ds).length;
      const fam = ds.families.get("@F1@")!;
      setFamilyEventField(fam, "MARR", { date: "10 JUN 1901", place: "Ljubljana, Slovenija" }, undefined, 1);
      addFamilyEventNode(fam, "MARR");
      setFamilyEventField(fam, "MARR", { date: "1950" }, undefined, 2);
      removeFamilyEvent(fam, "MARR", 0);
      expect(validateConformance(ds)).toHaveLength(before);
    }
  });
});

describe("addFamilyEventNode", () => {
  it("appends a new ENGA event in canonical order after MARR", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    setFamilyEventField(fam, "MARR", { date: "1880" });
    addFamilyEventNode(fam, "ENGA");
    const updated = rebuildFamily(ds, fam);
    const tags = updated.events.map((e) => e.tag);
    expect(tags).toContain("ENGA");
    const marrIdx = fam.raw.children.findIndex((c) => c.tag === "MARR");
    const engaIdx = fam.raw.children.findIndex((c) => c.tag === "ENGA");
    expect(engaIdx).toBeGreaterThan(marrIdx);
  });
});

describe("removeFamilyEvent", () => {
  it("removes an ENGA event from the family raw node", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    addFamilyEventNode(fam, "ENGA");
    setFamilyEventField(fam, "ENGA", { date: "1878" });
    rebuildFamily(ds, fam);
    expect(fam.raw.children.some((c) => c.tag === "ENGA")).toBe(true);

    removeFamilyEvent(fam, "ENGA");
    const updated = rebuildFamily(ds, fam);
    expect(updated.events.some((e) => e.tag === "ENGA")).toBe(false);
  });

  it("is a no-op when the tag is absent", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    const before = clone(fam.raw);
    removeFamilyEvent(fam, "DIV");
    expect(JSON.stringify(fam.raw)).toBe(JSON.stringify(before));
  });
});

describe("changeFamilyEventTag", () => {
  it("changes an ENGA event into a MARR event, keeping its fields and position", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    addFamilyEventNode(fam, "ENGA");
    setFamilyEventField(fam, "ENGA", { date: "1878", place: "Kranj" });
    setFamilyEventField(fam, "DIV", { date: "1900" });
    rebuildFamily(ds, fam);

    changeFamilyEventTag(fam, "ENGA", "MARR");
    const updated = rebuildFamily(ds, fam);
    expect(updated.events.map((e) => e.tag)).toEqual(["MARR", "DIV"]);
    expect(updated.events[0].date?.raw).toBe("1878");
    expect(updated.events[0].place?.raw).toBe("Kranj");
  });

  it("retags into a tag the family already has, the two events kept apart", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    setFamilyEventField(fam, "MARR", { date: "1880" });
    setFamilyEventField(fam, "DIV", { date: "1900" });

    changeFamilyEventTag(fam, "MARR", "DIV");
    const updated = rebuildFamily(ds, fam);
    expect(updated.events.map((e) => `${e.tag} ${e.date?.raw}`)).toEqual(["DIV 1880", "DIV 1900"]);
  });

  it("retags the given instance, not the first of its tag", () => {
    const ds = buildFromText(TWO_MARR);
    const fam = ds.families.get("@F1@")!;
    changeFamilyEventTag(fam, "MARR", "ENGA", 1);
    const updated = rebuildFamily(ds, fam);
    expect(updated.events.map((e) => `${e.tag} ${e.date?.raw}`)).toEqual(["MARR 4 MAY 1901", "ENGA 9 JUN 1901", "DIV 1920"]);
  });

  it("is a no-op when the source tag is absent or unchanged", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    setFamilyEventField(fam, "MARR", { date: "1880" });
    const before = clone(fam.raw);

    changeFamilyEventTag(fam, "ENGA", "DIV");
    changeFamilyEventTag(fam, "MARR", "MARR");
    expect(JSON.stringify(fam.raw)).toBe(JSON.stringify(before));
  });
});

// ─── setName ─────────────────────────────────────────────────────────────────

describe("setName", () => {
  it("updates the NAME value", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setName(indi, { given: "Janez Karel", surname: "Novak" });

    const updated = rebuildIndividual(ds, indi);
    expect(updated.names[0].full).toBe("Janez Karel Novak");
    expect(serializeGedcom(ds.records)).toContain("1 NAME Janez Karel /Novak/");
  });

  it("keeps existing GIVN/SURN sub-tags (MacFamilyTree style) in sync with the edit", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "2 GIVN Janez",
      "2 SURN Novak",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setName(indi, { given: "Janez Karel", surname: "Kovač" });

    const text = serializeGedcom(ds.records);
    expect(text).toContain("1 NAME Janez Karel /Kovač/");
    expect(text).toContain("2 GIVN Janez Karel");
    expect(text).toContain("2 SURN Kovač");
    expect(rebuildIndividual(ds, indi).names[0].surname).toBe("Kovač");
  });

  it("does not add GIVN/SURN sub-tags to a slash-form-only name", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setName(indi, { given: "Janez", surname: "Kovač" });

    const text = serializeGedcom(ds.records);
    expect(text).toContain("1 NAME Janez /Kovač/");
    expect(text).not.toContain("GIVN");
    expect(text).not.toContain("SURN");
  });

  it("removes an emptied GIVN/SURN sub-tag when a name part is cleared", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "2 GIVN Janez",
      "2 SURN Novak",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setName(indi, { given: "Janez" });

    const text = serializeGedcom(ds.records);
    expect(text).toContain("1 NAME Janez");
    expect(text).toContain("2 GIVN Janez");
    expect(text).not.toContain("SURN");
  });

  it("keeps an inline trailing suffix when rewriting the parts", () => {
    // "Jr" lives in the slash value but belongs to neither part — editing the
    // given name must not delete it from the saved file.
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME John /Smith/ Jr",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setName(indi, { given: "Johann", surname: "Smith" });

    expect(serializeGedcom(ds.records)).toContain("1 NAME Johann /Smith/ Jr");
    expect(rebuildIndividual(ds, indi).names[0].suffix).toBe("Jr");
  });

  it("does not mistake a surname-first trailing given name for a suffix", () => {
    // "/Novak/ Janez" is a surname-first writer: the trailing token is the
    // given name being replaced, not a suffix to preserve.
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME /Novak/ Janez",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setName(indi, { given: "Tone", surname: "Novak" });

    expect(serializeGedcom(ds.records)).toContain("1 NAME Tone /Novak/");
    expect(serializeGedcom(ds.records)).not.toContain("Janez");
  });

  it("replaces a / typed into a name part with a space (slash-form delimiter)", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setName(indi, { given: "Janez/Ivan", surname: "Novak" });

    expect(serializeGedcom(ds.records)).toContain("1 NAME Janez Ivan /Novak/");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.names[0].given).toBe("Janez Ivan");
    expect(updated.names[0].surname).toBe("Novak");
  });

  it("creates a NAME line when missing", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 SEX M",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setName(indi, { given: "Ana" });

    expect(serializeGedcom(ds.records)).toBe([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Ana",
      "1 SEX M",
      "0 TRLR",
      "",
    ].join("\n"));
  });
});

// ─── setNickname ──────────────────────────────────────────────────────────────

describe("setNickname", () => {
  it("adds and removes the primary name's NICK sub-tag", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setNickname(indi, "Janezek");

    let updated = rebuildIndividual(ds, indi);
    expect(updated.names[0].nickname).toBe("Janezek");
    expect(serializeGedcom(ds.records)).toContain("2 NICK Janezek");

    setNickname(indi, "");
    updated = rebuildIndividual(ds, indi);
    expect(updated.names[0].nickname).toBeUndefined();
  });
});

// ─── additional names ─────────────────────────────────────────────────────────

describe("additional names", () => {
  it("adds, edits and removes an additional NAME record", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;

    addAdditionalName(indi, "married");
    let updated = rebuildIndividual(ds, indi);
    expect(updated.names).toHaveLength(2);
    expect(updated.names[1].type).toBe("married");

    setAdditionalName(indi, 0, { given: "Janez", surname: "Kovac" });
    updated = rebuildIndividual(ds, indi);
    expect(updated.names[1].full).toBe("Janez Kovac");
    expect(updated.names[1].type).toBe("married");
    expect(serializeGedcom(ds.records)).toContain("1 NAME Janez /Kovac/");

    setAdditionalName(indi, 0, { type: "maiden" });
    updated = rebuildIndividual(ds, indi);
    expect(updated.names[1].type).toBe("maiden");

    removeAdditionalName(indi, 0);
    updated = rebuildIndividual(ds, indi);
    expect(updated.names).toHaveLength(1);
  });

  it("sets and clears the primary name's inline _MARNM married surname", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;

    setMarriedName(indi, "Kovač");
    let updated = rebuildIndividual(ds, indi);
    expect(updated.names[0].married).toBe("Kovač");
    expect(serializeGedcom(ds.records)).toContain("2 _MARNM Kovač");

    setMarriedName(indi, "");
    updated = rebuildIndividual(ds, indi);
    expect(updated.names[0].married).toBeUndefined();
    expect(serializeGedcom(ds.records)).not.toContain("_MARNM");
  });

  it("folds an additional married NAME record into the primary name's _MARNM", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;

    addAdditionalName(indi, "married");
    setAdditionalName(indi, 0, { surname: "Kovač" });
    const withMarried = rebuildIndividual(ds, indi);

    foldAdditionalNameToMarnm(withMarried, 0);
    const updated = rebuildIndividual(ds, withMarried);
    expect(updated.names).toHaveLength(1);
    expect(updated.names[0].married).toBe("Kovač");
  });
});

// ─── setNotes / setFamilyNotes ────────────────────────────────────────────────

describe("setNotes", () => {
  it("adds notes to an individual", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setNotes(noteCtx(ds.records, "5.5.1"), indi, [{ text: "First note" }, { text: "Second note" }]);
    const updated = rebuildIndividual(ds, indi);
    expect(updated.notes).toEqual(["First note", "Second note"]);
  });

  it("replaces existing notes", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setNotes(noteCtx(ds.records, "5.5.1"), indi, [{ text: "Old note" }]);
    setNotes(noteCtx(ds.records, "5.5.1"), indi, [{ text: "New note" }]);
    const updated = rebuildIndividual(ds, indi);
    expect(updated.notes).toEqual(["New note"]);
  });

  it("removes all notes when given an empty array", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setNotes(noteCtx(ds.records, "5.5.1"), indi, [{ text: "A note" }]);
    setNotes(noteCtx(ds.records, "5.5.1"), indi, []);
    const updated = rebuildIndividual(ds, indi);
    expect(updated.notes ?? []).toHaveLength(0);
    expect(serializeGedcom(ds.records)).not.toContain("NOTE");
  });
});

describe("setFamilyNotes", () => {
  it("adds notes to a family", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    setFamilyNotes(noteCtx(ds.records, "5.5.1"), fam, [{ text: "Family note" }]);
    const updated = rebuildFamily(ds, fam);
    expect(updated.notes).toEqual(["Family note"]);
  });

  it("clears family notes", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    setFamilyNotes(noteCtx(ds.records, "5.5.1"), fam, [{ text: "Note" }]);
    setFamilyNotes(noteCtx(ds.records, "5.5.1"), fam, []);
    const updated = rebuildFamily(ds, fam);
    expect(updated.notes ?? []).toHaveLength(0);
  });
});

// ─── setIndividualLinks ───────────────────────────────────────────────────────

describe("setIndividualLinks", () => {
  it("adds links to an individual", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setIndividualLinks(indi, ["https://example.com/a", "https://example.com/b"], "WWW");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.links).toEqual(["https://example.com/a", "https://example.com/b"]);
  });

  it("replaces existing links", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setIndividualLinks(indi, ["https://old.example.com"], "WWW");
    setIndividualLinks(indi, ["https://new.example.com"], "WWW");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.links).toEqual(["https://new.example.com"]);
  });

  it("removes all links when given an empty array", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setIndividualLinks(indi, ["https://example.com"], "WWW");
    setIndividualLinks(indi, [], "WWW");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.links ?? []).toHaveLength(0);
    expect(serializeGedcom(ds.records)).not.toContain("WWW");
  });

  it("really removes a link stored under a vendor tag (_LINK)", () => {
    // The editors used to each keep their own link-tag subset: a `_LINK`
    // showed as a link but survived "remove", and committing then wrote a
    // duplicate WWW beside the original — which resurrected on the next open.
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 _LINK https://example.com/vendor",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    expect(indi.links).toEqual(["https://example.com/vendor"]);
    setIndividualLinks(indi, [], "WWW");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.links ?? []).toHaveLength(0);
    expect(serializeGedcom(ds.records)).not.toContain("_LINK");
  });

  it("replacing an event's vendor-tag link doesn't leave the original beside the copy", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 DEAT",
      "2 DATE 1920",
      "2 URL https://example.com/old",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "DEAT", { links: ["https://example.com/new"] });
    const updated = rebuildIndividual(ds, indi);
    expect(updated.events.find((e) => e.tag === "DEAT")?.links).toEqual(["https://example.com/new"]);
    expect(serializeGedcom(ds.records)).not.toContain("https://example.com/old");
  });
});

// ─── setFsIds ─────────────────────────────────────────────────────────────────

describe("setFsIds", () => {
  it("adds a FamilySearch id with the preferred tag, uppercased", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setFsIds(indi, ["gpzg-cxl"], preferredFsIdTag(ds));
    const updated = rebuildIndividual(ds, indi);
    expect(updated.fsids).toEqual(["GPZG-CXL"]);
    expect(serializeGedcom(ds.records)).toContain("1 _FSFTID GPZG-CXL");
  });

  it("keeps the tag and position of an existing id when editing", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 _FID GW82-GKR",
      "1 SEX M",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    setFsIds(indi, ["GPZG-CXL"], "_FSFTID");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.fsids).toEqual(["GPZG-CXL"]);
    const tags = indi.raw.children.map((c) => c.tag);
    expect(tags.indexOf("_FID")).toBeLessThan(tags.indexOf("SEX"));
    expect(serializeGedcom(ds.records)).toContain("1 _FID GPZG-CXL");
    expect(serializeGedcom(ds.records)).not.toContain("_FSFTID");
  });

  it("removes the id nodes when given an empty list", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setFsIds(indi, ["GPZG-CXL"], "_FID");
    setFsIds(indi, [], "_FID");
    const updated = rebuildIndividual(ds, indi);
    expect(updated.fsids).toBeUndefined();
    expect(serializeGedcom(ds.records)).not.toContain("_FID");
  });

  it("preferredFsIdTag follows the file's existing dialect", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME A /B/",
      "1 _FID GW82-GKR",
      "0 TRLR",
      "",
    ].join("\n"));
    expect(preferredFsIdTag(ds)).toBe("_FID");
    expect(preferredFsIdTag(buildFromText(BASE))).toBe("_FSFTID");
  });

  it("preferredFsIdTag uses MacFamilyTree's _FID for MacFamilyTree files", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 SOUR MacFamilyTree",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME A /B/",
      "0 TRLR",
      "",
    ].join("\n"));
    expect(preferredFsIdTag(ds)).toBe("_FID");
  });
});

// ─── addParent ────────────────────────────────────────────────────────────────

describe("addParent", () => {
  it("creates a new family and FAMC link when the person has none", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;

    const father = addParent(ds, indi, undefined, "father");

    expect(father.sex).toBe("M");
    const fam = [...ds.families.values()].find((f) => f.husband === father.id)!;
    expect(fam.children).toContain(indi.id);
    expect(ds.individuals.get(indi.id)!.childOf).toContain(fam.id);
  });

  it("fills the missing HUSB/WIFE slot of an existing family", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;

    // First add a child, which creates a family with `indi` as HUSB and no WIFE.
    const child = addChild(ds, indi, undefined);
    const fam = [...ds.families.values()].find((f) => f.husband === indi.id)!;
    expect(fam.wife).toBeUndefined();

    const mother = addParent(ds, ds.individuals.get(child.id)!, fam, "mother");

    expect(mother.sex).toBe("F");
    expect(rebuildFamily(ds, fam).wife).toBe(mother.id);
  });
});

// ─── addPartner ───────────────────────────────────────────────────────────────

describe("addPartner", () => {
  it("creates a new family with the person and partner in opposite roles", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!; // sex M

    const partner = addPartner(ds, indi, undefined);

    expect(partner.sex).toBe("F");
    const fam = [...ds.families.values()].find((f) => f.husband === indi.id)!;
    expect(fam.wife).toBe(partner.id);
    expect(ds.individuals.get(indi.id)!.spouseOf).toContain(fam.id);
    expect(partner.spouseOf).toContain(fam.id);
  });

  it("fills the missing HUSB/WIFE slot of an existing family", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!; // sex M
    const child = addChild(ds, indi, undefined);
    const fam = [...ds.families.values()].find((f) => f.husband === indi.id)!;

    const partner = addPartner(ds, ds.individuals.get(indi.id)!, fam);

    expect(partner.sex).toBe("F");
    expect(rebuildFamily(ds, fam).wife).toBe(partner.id);
    expect(rebuildIndividual(ds, ds.individuals.get(child.id)!).childOf).toContain(fam.id);
  });
});

// ─── addChild ─────────────────────────────────────────────────────────────────

describe("addChild", () => {
  it("creates a new spouse family for the person and adds the child to it", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!; // sex M

    const child = addChild(ds, indi, undefined);

    const fam = [...ds.families.values()].find((f) => f.husband === indi.id)!;
    expect(fam.children).toContain(child.id);
    expect(child.childOf).toContain(fam.id);
  });

  it("adds another child to an existing family", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const first = addChild(ds, indi, undefined);
    const fam = [...ds.families.values()].find((f) => f.husband === indi.id)!;

    const second = addChild(ds, ds.individuals.get(indi.id)!, fam);
    const updatedFam = rebuildFamily(ds, fam);
    expect(updatedFam.children).toEqual([first.id, second.id]);
  });
});

// ─── child birth-order insertion ────────────────────────────────────────────

describe("connectExistingChild (birth order)", () => {
  // A family with two children born 1805 and 1811, plus a loose individual
  // born 1807 to be attached between them.
  const TEXT =
    "0 @I1@ INDI\n1 SEX M\n" +
    "0 @C1@ INDI\n1 BIRT\n2 DATE 1805\n" +
    "0 @C2@ INDI\n1 BIRT\n2 DATE 1811\n" +
    "0 @C3@ INDI\n1 BIRT\n2 DATE 1807\n" +
    "0 @F1@ FAM\n1 HUSB @I1@\n1 CHIL @C1@\n1 CHIL @C2@\n";

  it("inserts an attached child in birth order, not at the end", () => {
    const ds = buildFromText(TEXT);
    const person = ds.individuals.get("@I1@")!;
    const fam = ds.families.get("@F1@")!;

    connectExistingChild(ds, person, "@C3@", fam);

    const updatedFam = rebuildFamily(ds, fam);
    expect(updatedFam.children).toEqual(["@C1@", "@C3@", "@C2@"]);
  });

  it("places a child with no known birth date after the dated children", () => {
    const ds = buildFromText(TEXT);
    const person = ds.individuals.get("@I1@")!;
    const fam = ds.families.get("@F1@")!;
    const newborn = addChild(ds, person, fam); // empty individual, no birth

    const updatedFam = rebuildFamily(ds, fam);
    expect(updatedFam.children).toEqual(["@C1@", "@C2@", newborn.id]);
  });
});

// ─── one birth family per person ────────────────────────────────────────────

describe("connectExistingChild (birth family)", () => {
  // A child born into @F1@, and a second couple @F2@ to be taken as parents.
  const TEXT =
    "0 @I1@ INDI\n1 SEX M\n1 FAMS @F1@\n" +
    "0 @I2@ INDI\n1 SEX F\n1 FAMS @F1@\n" +
    "0 @I3@ INDI\n1 SEX M\n1 FAMS @F2@\n" +
    "0 @I4@ INDI\n1 SEX F\n1 FAMS @F2@\n" +
    "0 @C1@ INDI\n1 BIRT\n2 DATE 1805\n1 FAMC @F1@\n" +
    "0 @C2@ INDI\n1 BIRT\n2 DATE 1807\n1 FAMC @F1@\n" +
    "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @C1@\n1 CHIL @C2@\n" +
    "0 @F2@ FAM\n1 HUSB @I3@\n1 WIFE @I4@\n";

  it("moves the child out of their birth family instead of adding a second one", () => {
    const ds = buildFromText(TEXT);
    const father = ds.individuals.get("@I3@")!;

    connectExistingChild(ds, father, "@C1@", ds.families.get("@F2@")!);

    expect(ds.individuals.get("@C1@")!.childOf).toEqual(["@F2@"]);
    expect(ds.families.get("@F1@")!.children).toEqual(["@C2@"]);
    expect(ds.families.get("@F2@")!.children).toEqual(["@C1@"]);
  });

  it("drops a birth family the move leaves with a lone parent", () => {
    const ds = buildFromText(TEXT);
    // @F1@ keeps only @I1@, @I2@ and one child; taking both children away
    // leaves a childless couple, so take the whole of a one-parent family.
    detachChildFromFamily(ds, ds.families.get("@F1@")!, "@C2@");
    detachSpouseRole(ds, ds.families.get("@F1@")!, "WIFE");

    connectExistingChild(ds, ds.individuals.get("@I3@")!, "@C1@", ds.families.get("@F2@")!);

    expect(ds.families.has("@F1@")).toBe(false);
    expect(ds.individuals.get("@I1@")!.spouseOf).toEqual([]);
    expect(ds.individuals.get("@C1@")!.childOf).toEqual(["@F2@"]);
  });

  it("leaves an adoptive link alone — that is a legitimate second family", () => {
    const ds = buildFromText(
      "0 @I3@ INDI\n1 SEX M\n1 FAMS @F2@\n" +
        "0 @I4@ INDI\n1 SEX F\n1 FAMS @F2@\n" +
        "0 @C1@ INDI\n1 FAMC @FA@\n2 PEDI adopted\n" +
        "0 @F2@ FAM\n1 HUSB @I3@\n1 WIFE @I4@\n" +
        "0 @FA@ FAM\n1 CHIL @C1@\n",
    );

    connectExistingChild(ds, ds.individuals.get("@I3@")!, "@C1@", ds.families.get("@F2@")!);

    expect(ds.individuals.get("@C1@")!.childOf).toEqual(["@FA@", "@F2@"]);
  });
});

// ─── detachSpouseRole ─────────────────────────────────────────────────────────

describe("detachSpouseRole", () => {
  it("removes the HUSB from the family and the matching FAMS from the individual", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;

    detachSpouseRole(ds, fam, "HUSB");

    const updatedFam = rebuildFamily(ds, fam);
    expect(updatedFam.husband).toBeUndefined();
    const updatedIndi = ds.individuals.get("@I1@")!;
    expect(updatedIndi.spouseOf).not.toContain("@F1@");
    expect(serializeGedcom(ds.records)).not.toContain("1 HUSB @I1@");
  });

  it("removes the WIFE from the family and the matching FAMS from the individual", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;

    detachSpouseRole(ds, fam, "WIFE");

    const updatedFam = rebuildFamily(ds, fam);
    expect(updatedFam.wife).toBeUndefined();
    const wife = ds.individuals.get("@I2@")!;
    expect(wife.spouseOf).not.toContain("@F1@");
  });

  it("prunes the family when detaching its last remaining member", () => {
    const ds = buildFromText([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
      "0 @I1@ INDI", "1 NAME Janez /Novak/", "1 FAMS @F1@",
      "0 @F1@ FAM", "1 HUSB @I1@",
      "0 TRLR", "",
    ].join("\n"));
    const fam = ds.families.get("@F1@")!;

    detachSpouseRole(ds, fam, "HUSB");

    expect(ds.families.has("@F1@")).toBe(false);
    expect(ds.records.some((r) => r.xref === "@F1@")).toBe(false);
    expect(ds.individuals.get("@I1@")!.spouseOf).not.toContain("@F1@");
  });

  it("prunes a childless couple when one spouse is detached, unlinking the other", () => {
    const ds = buildFromText([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
      "0 @I1@ INDI", "1 NAME Janez /Novak/", "1 FAMS @F1@",
      "0 @I2@ INDI", "1 NAME Ana /Kos/", "1 FAMS @F1@",
      "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@",
      "0 TRLR", "",
    ].join("\n"));
    const fam = ds.families.get("@F1@")!;

    detachSpouseRole(ds, fam, "HUSB");

    expect(ds.families.has("@F1@")).toBe(false);
    expect(ds.individuals.get("@I1@")!.spouseOf).not.toContain("@F1@");
    expect(ds.individuals.get("@I2@")!.spouseOf).not.toContain("@F1@");
  });
});

// ─── detachChildFromFamily ────────────────────────────────────────────────────

describe("detachChildFromFamily", () => {
  it("removes the child from the family CHIL list and the FAMC from the child", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;

    detachChildFromFamily(ds, fam, "@I3@");

    const updatedFam = rebuildFamily(ds, fam);
    expect(updatedFam.children).not.toContain("@I3@");
    const child = ds.individuals.get("@I3@")!;
    expect(child.childOf).not.toContain("@F1@");
    expect(serializeGedcom(ds.records)).not.toContain("1 CHIL @I3@");
  });

  it("prunes the family when detaching its only child leaves it empty", () => {
    const ds = buildFromText([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
      "0 @I3@ INDI", "1 NAME Bine /Novak/", "1 FAMC @F1@",
      "0 @F1@ FAM", "1 CHIL @I3@",
      "0 TRLR", "",
    ].join("\n"));
    const fam = ds.families.get("@F1@")!;

    detachChildFromFamily(ds, fam, "@I3@");

    expect(ds.families.has("@F1@")).toBe(false);
    expect(ds.records.some((r) => r.xref === "@F1@")).toBe(false);
    expect(ds.individuals.get("@I3@")!.childOf).not.toContain("@F1@");
  });
});

// ─── removeIndividual ─────────────────────────────────────────────────────────

describe("removeIndividual", () => {
  it("removes the individual from the dataset and cleans up all family references", () => {
    const ds = buildFromText(FAM_BASE);
    const husband = ds.individuals.get("@I1@")!;

    removeIndividual(ds, husband);

    expect(ds.individuals.has("@I1@")).toBe(false);
    expect(ds.records.some((r) => r.xref === "@I1@")).toBe(false);
    const fam = rebuildFamily(ds, ds.families.get("@F1@")!);
    expect(fam.husband).toBeUndefined();
  });

  it("removes a child and cleans up the CHIL pointer in the family", () => {
    const ds = buildFromText(FAM_BASE);
    const child = ds.individuals.get("@I3@")!;

    removeIndividual(ds, child);

    expect(ds.individuals.has("@I3@")).toBe(false);
    const fam = rebuildFamily(ds, ds.families.get("@F1@")!);
    expect(fam.children).not.toContain("@I3@");
  });

  it("prunes a childless couple's family on the first spouse delete, unlinking the survivor", () => {
    const ds = buildFromText([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
      "0 @I1@ INDI", "1 NAME Janez /Novak/", "1 FAMS @F1@",
      "0 @I2@ INDI", "1 NAME Ana /Kos/", "1 FAMS @F1@",
      "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@",
      "2 DATE 18 JUN 2026",
      "0 TRLR", "",
    ].join("\n"));

    // Couple is two members → deleting one leaves a single-member (degenerate)
    // family, which is pruned, and the surviving spouse's FAMS is cleaned up.
    removeIndividual(ds, ds.individuals.get("@I1@")!);
    expect(ds.families.has("@F1@")).toBe(false);
    expect(ds.records.some((r) => r.xref === "@F1@")).toBe(false);
    expect(ds.individuals.get("@I2@")!.spouseOf).not.toContain("@F1@");
  });

  it("keeps a family while two members remain, prunes it when only one is left", () => {
    const ds = buildFromText(FAM_BASE); // HUSB + WIFE + one CHIL

    removeIndividual(ds, ds.individuals.get("@I1@")!);
    expect(ds.families.has("@F1@")).toBe(true); // wife + child remain

    removeIndividual(ds, ds.individuals.get("@I2@")!);
    expect(ds.families.has("@F1@")).toBe(false); // only the child was left
    expect(ds.individuals.get("@I3@")!.childOf).not.toContain("@F1@");
  });

  it("keeps a widow's marriage: a childless family with a dated, cited MARR survives the first spouse delete", () => {
    const ds = buildFromText([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
      "0 @I1@ INDI", "1 NAME Janez /Novak/", "1 FAMS @F1@",
      "0 @I2@ INDI", "1 NAME Ana /Kos/", "1 FAMS @F1@",
      "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@",
      "1 MARR", "2 DATE 1 JAN 1900", "2 PLAC Ljubljana", "2 SOUR @S1@", "3 PAGE 12",
      "0 @S1@ SOUR", "1 TITL Book",
      "0 TRLR", "",
    ].join("\n"));

    removeIndividual(ds, ds.individuals.get("@I1@")!);
    const fam = ds.families.get("@F1@")!;
    expect(fam).toBeDefined();
    expect(fam.husband).toBeUndefined();
    expect(fam.wife).toBe("@I2@");
    expect(ds.individuals.get("@I2@")!.spouseOf).toContain("@F1@");
    const marr = fam.raw.children.find((c) => c.tag === "MARR")!;
    expect(marr.children.map((c) => c.tag)).toEqual(["DATE", "PLAC", "SOUR"]);
  });

  it("still prunes a childless family that carries only stamps and empty stubs", () => {
    const ds = buildFromText([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
      "0 @I1@ INDI", "1 NAME Janez /Novak/", "1 FAMS @F1@",
      "0 @I2@ INDI", "1 NAME Ana /Kos/", "1 FAMS @F1@",
      "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@", "1 MARR", "1 _UID ABC", "1 CHAN", "2 DATE 18 JUN 2026",
      "0 TRLR", "",
    ].join("\n"));

    removeIndividual(ds, ds.individuals.get("@I1@")!);
    expect(ds.families.has("@F1@")).toBe(false);
    expect(ds.individuals.get("@I2@")!.spouseOf).not.toContain("@F1@");
  });

  it("clears a CHIL pointer the child's own record never linked back to", () => {
    // One-sided file: @F1@ lists @I2@ as a child, but @I2@ carries no FAMC.
    const ds = buildFromText([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
      "0 @I1@ INDI", "1 NAME A /X/", "1 FAMS @F1@",
      "0 @I2@ INDI", "1 NAME B /X/",
      "0 @I3@ INDI", "1 NAME C /X/", "1 FAMS @F1@",
      "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I3@", "1 CHIL @I2@",
      "0 TRLR", "",
    ].join("\n"));
    expect(familiesNaming(ds, "@I2@")).toEqual(["@F1@"]);

    removeIndividual(ds, ds.individuals.get("@I2@")!);
    const fam = ds.families.get("@F1@")!;
    expect(fam.raw.children.some((c) => c.tag === "CHIL")).toBe(false);
    expect(fam.children).toEqual([]);
    expect(ds.families.has("@F1@")).toBe(true); // the couple remains
  });

  it("clears a HUSB pointer the spouse's own record never linked back to", () => {
    const ds = buildFromText([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
      "0 @I1@ INDI", "1 NAME A /X/",
      "0 @I2@ INDI", "1 NAME B /Y/", "1 FAMS @F1@",
      "0 @I3@ INDI", "1 NAME C /X/", "1 FAMC @F1@",
      "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@", "1 CHIL @I3@",
      "0 TRLR", "",
    ].join("\n"));

    removeIndividual(ds, ds.individuals.get("@I1@")!);
    const fam = ds.families.get("@F1@")!;
    expect(fam.husband).toBeUndefined();
    expect(fam.raw.children.map((c) => `${c.tag} ${c.value}`)).toEqual(["WIFE @I2@", "CHIL @I3@"]);
  });
});

// ─── removeFamily ─────────────────────────────────────────────────────────────

describe("removeFamily", () => {
  it("removes the family and cleans FAMS/FAMC pointers from all members", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;

    removeFamily(ds, fam);

    expect(ds.families.has("@F1@")).toBe(false);
    expect(ds.records.some((r) => r.xref === "@F1@")).toBe(false);
    expect(ds.individuals.get("@I1@")!.spouseOf).not.toContain("@F1@");
    expect(ds.individuals.get("@I2@")!.spouseOf).not.toContain("@F1@");
    expect(ds.individuals.get("@I3@")!.childOf).not.toContain("@F1@");
  });
});

// ─── setSex ───────────────────────────────────────────────────────────────────

describe("setSex", () => {
  it("changes the SEX value", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setSex(indi, "F");
    expect(rebuildIndividual(ds, indi).sex).toBe("F");
    expect(serializeGedcom(ds.records)).toContain("1 SEX F");
  });

  it("removes SEX when set to unknown", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    setSex(indi, "U");
    expect(rebuildIndividual(ds, indi).sex).toBe("U");
    expect(serializeGedcom(ds.records)).not.toContain("SEX");
  });
});

// ─── undo/redo round-trips ────────────────────────────────────────────────────

describe("undo/redo round-trips", () => {
  it("name edit: undo restores original, redo re-applies edit", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const before = clone(indi.raw);

    setName(indi, { given: "Karel", surname: "Novak" });
    const after = clone(indi.raw);
    rebuildIndividual(ds, indi);
    expect(ds.individuals.get("@I1@")!.names[0].given).toBe("Karel");

    applyPatch(ds, { type: "individual", id: "@I1@", before, after }, "undo");
    expect(ds.individuals.get("@I1@")!.names[0].given).toBe("Janez");

    applyPatch(ds, { type: "individual", id: "@I1@", before, after }, "redo");
    expect(ds.individuals.get("@I1@")!.names[0].given).toBe("Karel");
  });

  it("event add: undo removes the event, redo restores it", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const before = clone(indi.raw);

    setEventField(indi, "BIRT", { date: "1 JAN 1850", place: "Kranj" });
    const after = clone(indi.raw);
    rebuildIndividual(ds, indi);
    expect(ds.individuals.get("@I1@")!.events[0].tag).toBe("BIRT");

    applyPatch(ds, { type: "individual", id: "@I1@", before, after }, "undo");
    expect(ds.individuals.get("@I1@")!.events).toHaveLength(0);

    applyPatch(ds, { type: "individual", id: "@I1@", before, after }, "redo");
    expect(ds.individuals.get("@I1@")!.events[0].date?.raw).toBe("1 JAN 1850");
  });

  it("addChild: undo removes the new person and reverts family, redo restores both", () => {
    const ds = buildFromText(BASE);
    const parent = ds.individuals.get("@I1@")!;
    const beforeParent = clone(parent.raw);

    const child = addChild(ds, parent, undefined);
    const childId = child.id;
    const fam = [...ds.families.values()].find((f) => f.children.includes(childId))!;
    const famId = fam.id;

    const afterParent = clone(ds.individuals.get("@I1@")!.raw);
    const afterChild = clone(child.raw);
    const afterFam = clone(fam.raw);

    expect(ds.individuals.has(childId)).toBe(true);
    expect(ds.families.has(famId)).toBe(true);

    // Undo: remove child and family; restore parent
    applyPatch(ds, { type: "individual", id: childId, before: null, after: afterChild }, "undo");
    applyPatch(ds, { type: "family", id: famId, before: null, after: afterFam }, "undo");
    applyPatch(ds, { type: "individual", id: "@I1@", before: beforeParent, after: afterParent }, "undo");

    expect(ds.individuals.has(childId)).toBe(false);
    expect(ds.families.has(famId)).toBe(false);
    expect(ds.individuals.get("@I1@")!.spouseOf).toHaveLength(0);

    // Redo: recreate child and family; restore parent post-add state
    applyPatch(ds, { type: "individual", id: "@I1@", before: beforeParent, after: afterParent }, "redo");
    applyPatch(ds, { type: "family", id: famId, before: null, after: afterFam }, "redo");
    applyPatch(ds, { type: "individual", id: childId, before: null, after: afterChild }, "redo");

    expect(ds.individuals.has(childId)).toBe(true);
    expect(ds.families.get(famId)!.children).toContain(childId);
    expect(ds.individuals.get("@I1@")!.spouseOf).toContain(famId);
  });

  it("removeIndividual: undo restores person and family pointers, redo deletes again", () => {
    const ds = buildFromText(FAM_BASE);
    const husband = ds.individuals.get("@I1@")!;
    const beforeHusband = clone(husband.raw);
    const beforeFam = clone(ds.families.get("@F1@")!.raw);

    removeIndividual(ds, husband);
    const afterFam = clone(ds.families.get("@F1@")!.raw);

    expect(ds.individuals.has("@I1@")).toBe(false);
    expect(ds.families.get("@F1@")!.husband).toBeUndefined();

    // Undo: restore husband, restore family
    applyPatch(ds, { type: "family", id: "@F1@", before: beforeFam, after: afterFam }, "undo");
    applyPatch(ds, { type: "individual", id: "@I1@", before: beforeHusband, after: null }, "undo");

    expect(ds.individuals.has("@I1@")).toBe(true);
    expect(ds.families.get("@F1@")!.husband).toBe("@I1@");
    expect(ds.individuals.get("@I1@")!.spouseOf).toContain("@F1@");

    // Redo: delete again
    applyPatch(ds, { type: "individual", id: "@I1@", before: beforeHusband, after: null }, "redo");
    applyPatch(ds, { type: "family", id: "@F1@", before: beforeFam, after: afterFam }, "redo");

    expect(ds.individuals.has("@I1@")).toBe(false);
    expect(ds.families.get("@F1@")!.husband).toBeUndefined();
  });

  it("family event edit: undo reverts MARR date, redo re-applies it", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    const before = clone(fam.raw);

    setFamilyEventField(fam, "MARR", { date: "5 MAY 1880" });
    const after = clone(fam.raw);
    rebuildFamily(ds, fam);

    applyPatch(ds, { type: "family", id: "@F1@", before, after }, "undo");
    expect(ds.families.get("@F1@")!.events).toHaveLength(0);

    applyPatch(ds, { type: "family", id: "@F1@", before, after }, "redo");
    expect(ds.families.get("@F1@")!.events[0].date?.raw).toBe("5 MAY 1880");
  });
});

// ─── createSourceRecord / attachSourceCitation / removal ──────────────────────

describe("createSourceRecord / attachSourceCitation", () => {
  it("creates a SOUR+OBJE pair that resolves to an exact citation", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, {
      title: "Jožef Celar",
      author: "Marta Rendla",
      url: "https://www.sistory.si/ww2/5046DECC-E88C-4EA6-8B61-82D7A78C8626",
    });
    attachSourceCitation(indi.raw, source.xref!, undefined, INDI_CHILD_ORDER);
    const updated = rebuildIndividual(ds, indi);
    expect(updated.sources).toHaveLength(1);
    expect(updated.sources![0]).toMatchObject({
      title: "Jožef Celar",
      url: "https://www.sistory.si/ww2/5046DECC-E88C-4EA6-8B61-82D7A78C8626",
      exact: true,
    });
  });

  it("attaches a PAGE on the citation pointer, not on the SOUR record", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga", url: "https://example.com/book/?pg=11" });
    attachSourceCitation(indi.raw, source.xref!, "11", INDI_CHILD_ORDER);
    const updated = rebuildIndividual(ds, indi);
    expect(updated.sources![0].page).toBe("11");
  });

  it("writes the citation's data quality after its page, and nothing when there is none", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga" });
    attachSourceCitation(indi.raw, source.xref!, "11", INDI_CHILD_ORDER, "3");
    attachSourceCitation(indi.raw, source.xref!, "12", INDI_CHILD_ORDER);
    const citations = indi.raw.children.filter((c) => c.tag === "SOUR");
    expect(citations[0].children.map((c) => `${c.tag} ${c.value}`)).toEqual(["PAGE 11", "QUAY 3"]);
    expect(citations[1].children.map((c) => c.tag)).toEqual(["PAGE"]);
  });
});

describe("linkPageMedia", () => {
  it("links the cited page's image beside the citation, once", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga", url: "https://example.com/book/?pg=11" });
    const objeXref = source.children.find((c) => c.tag === "OBJE")!.value!;
    attachSourceCitation(indi.raw, source.xref!, "11", INDI_CHILD_ORDER);
    linkPageMedia(indi.raw, objeXref, INDI_CHILD_ORDER);
    // A second attempt (the same page cited again) adds no duplicate pointer.
    linkPageMedia(indi.raw, objeXref, INDI_CHILD_ORDER);
    expect(indi.raw.children.filter((c) => c.tag === "OBJE" && c.value === objeXref)).toHaveLength(1);
    // The "source only" style passes nothing, and nothing is linked.
    linkPageMedia(indi.raw, undefined, INDI_CHILD_ORDER);
    expect(indi.raw.children.filter((c) => c.tag === "OBJE")).toHaveLength(1);
  });
});

describe("addObjeToSource", () => {
  it("adds a new OBJE to an already-existing SOUR record", () => {
    const ds = buildFromText(BASE);
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga", url: "https://example.com/book/?pg=1" });
    const obje = addObjeToSource(ds.records, source.xref!, "https://example.com/book/?pg=2", "5.5.1");
    expect(source.children.filter((c) => c.tag === "OBJE")).toHaveLength(2);
    expect(obje.children[0].value).toBe("https://example.com/book/?pg=2");
  });
});

describe("setSourceRecordFields / sourceRecordEditFields", () => {
  it("round-trips a standalone source: prefill, edit fields, retarget the sole OBJE", () => {
    const ds = buildFromText(BASE);
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga", author: "Župnija", url: "https://example.com/book/?pg=1" });

    const fields = sourceRecordEditFields(ds.records, source);
    expect(fields.title).toBe("Krstna knjiga");
    expect(fields.author).toBe("Župnija");
    expect(fields.url).toBe("https://example.com/book/?pg=1");
    expect(fields.objeXref).toBeDefined();

    setSourceRecordFields(ds.records, source, { ...fields, title: "Poročna knjiga", url: "https://example.com/book/?pg=2" });
    expect(source.children.find((c) => c.tag === "TITL")?.value).toBe("Poročna knjiga");
    const obje = ds.records.find((r) => r.tag === "OBJE" && r.xref === fields.objeXref)!;
    expect(obje.children.find((c) => c.tag === "FILE")?.value).toBe("https://example.com/book/?pg=2");
  });

  it("keeps the record's field order: an edit stays in place, a new field stays ahead of the trailer", () => {
    const ds = buildFromText(BASE);
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga", url: "https://example.com/book/?pg=1" });
    source.children.push({ level: 1, tag: "CHAN", children: [{ level: 2, tag: "DATE", value: "1 JAN 2026", children: [] }] });

    const fields = sourceRecordEditFields(ds.records, source);
    setSourceRecordFields(ds.records, source, { ...fields, title: "Poročna knjiga", agency: "Župnija" });
    const tags = source.children.map((c) => c.tag);
    // TITL keeps its lead position; the new AGNC lands ahead of OBJE/CHAN,
    // never after the bookkeeping trailer.
    expect(tags[0]).toBe("TITL");
    expect(tags.indexOf("AGNC")).toBeLessThan(tags.indexOf("OBJE"));
    expect(tags[tags.length - 1]).toBe("CHAN");
  });

  it("clearing the URL prunes the source's now-orphaned OBJE", () => {
    const ds = buildFromText(BASE);
    const source = createSourceRecord(ds.records, { title: "X", url: "https://example.com/a" });
    const fields = sourceRecordEditFields(ds.records, source);
    setSourceRecordFields(ds.records, source, { ...fields, url: undefined });
    expect(source.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
  });
});

/** A fully-dressed archive source: standard coverage (DATA > AGNC, two EVEN
 *  blocks with their own PLAC), two NOTEs (the first carrying a PRIV flag),
 *  a page OBJE, and a REPO link with two CALNs (the first carrying MEDI) —
 *  every structure the Edit Source dialog does NOT display and a save must
 *  therefore leave untouched. */
const ARCHIVE_SOURCE = [
  "0 HEAD",
  "1 GEDC",
  "2 VERS 5.5.1",
  "0 @I1@ INDI",
  "1 NAME Janez /Novak/",
  "1 BIRT",
  "2 SOUR @S1@",
  "3 PAGE 12",
  "0 @S1@ SOUR",
  "1 TITL Krstna knjiga 1830-1850",
  "1 DATA",
  "2 AGNC Župnija Kranj",
  "2 EVEN BIRT, CHR",
  "3 DATE FROM 1830 TO 1850",
  "3 PLAC Kranj, Slovenija",
  "2 EVEN DEAT",
  "3 PLAC Ljubljana, Slovenija",
  "1 NOTE Prva opomba",
  "2 PRIV Y",
  "1 NOTE Druga opomba",
  "1 OBJE @O1@",
  "1 REPO @R1@",
  "2 CALN 04120",
  "3 MEDI microfilm",
  "2 CALN 999-b",
  "0 @O1@ OBJE",
  "1 FILE https://data.matricula-online.eu/sl/x/?pg=12",
  "0 @R1@ REPO",
  "1 NAME Nadškofijski arhiv",
  "0 TRLR",
  "",
].join("\n");

describe("setSourceRecordFields round-trip fidelity", () => {
  function archiveSource() {
    const ds = buildFromText(ARCHIVE_SOURCE);
    const source = ds.records.find((r) => r.xref === "@S1@")!;
    return { ds, source, fields: sourceRecordEditFields(ds.records, source) };
  }

  it("prefills from where the values live: coverage AGNC/PLAC, first NOTE, first CALN, the page URL", () => {
    const { fields } = archiveSource();
    expect(fields.agency).toBe("Župnija Kranj");
    expect(fields.place).toBe("Kranj, Slovenija");
    expect(fields.note).toBe("Prva opomba");
    expect(fields.repoCaln).toBe("04120");
    expect(fields.url).toBe("https://data.matricula-online.eu/sl/x/?pg=12");
  });

  it("saving the prefill untouched is a byte-identical no-op on every record", () => {
    const { ds, source, fields } = archiveSource();
    const before = JSON.stringify(ds.records);
    setSourceRecordFields(ds.records, source, fields);
    expect(JSON.stringify(ds.records)).toBe(before);
  });

  it("a title edit leaves every undisplayed structure in place", () => {
    const { ds, source, fields } = archiveSource();
    setSourceRecordFields(ds.records, source, { ...fields, title: "Poročna knjiga" });
    expect(firstChild(source, "TITL")?.value).toBe("Poročna knjiga");
    const notes = source.children.filter((c) => c.tag === "NOTE");
    expect(notes.map((n) => n.value)).toEqual(["Prva opomba", "Druga opomba"]);
    expect(firstChild(notes[0], "PRIV")?.value).toBe("Y");
    const calns = childrenByTag(firstChild(source, "REPO")!, "CALN");
    expect(calns.map((c) => c.value)).toEqual(["04120", "999-b"]);
    expect(firstChild(calns[0], "MEDI")?.value).toBe("microfilm");
    expect(ds.records.some((r) => r.xref === "@R1@")).toBe(true);
  });

  it("a call-number edit rewrites the first CALN in place, keeping MEDI and the second CALN", () => {
    const { ds, source, fields } = archiveSource();
    setSourceRecordFields(ds.records, source, { ...fields, repoCaln: "05000" });
    const calns = childrenByTag(firstChild(source, "REPO")!, "CALN");
    expect(calns.map((c) => c.value)).toEqual(["05000", "999-b"]);
    expect(firstChild(calns[0], "MEDI")?.value).toBe("microfilm");
  });

  it("clearing the note removes only the NOTE the dialog displayed", () => {
    const { ds, source, fields } = archiveSource();
    setSourceRecordFields(ds.records, source, { ...fields, note: undefined });
    const notes = source.children.filter((c) => c.tag === "NOTE");
    expect(notes.map((n) => n.value)).toEqual(["Druga opomba"]);
  });

  it("a place edit touches only the EVEN block whose value the dialog showed", () => {
    const { ds, source, fields } = archiveSource();
    setSourceRecordFields(ds.records, source, { ...fields, place: "Škofja Loka, Slovenija" });
    const evens = childrenByTag(firstChild(source, "DATA")!, "EVEN");
    expect(firstChild(evens[0], "PLAC")?.value).toBe("Škofja Loka, Slovenija");
    expect(firstChild(evens[0], "DATE")?.value).toBe("FROM 1830 TO 1850");
    expect(firstChild(evens[1], "PLAC")?.value).toBe("Ljubljana, Slovenija");
  });

  it("the URL field never clobbers a local scan: a typed URL becomes its own page OBJE", () => {
    const ds = buildFromText(BASE);
    const source = createSourceRecord(ds.records, { title: "X" });
    const scan: GedNode = { level: 0, xref: "@O9@", tag: "OBJE", children: [{ level: 1, tag: "FILE", value: "krst-1841.jpg", children: [] }] };
    ds.records.splice(ds.records.length - 1, 0, scan);
    source.children.push({ level: 1, tag: "OBJE", value: "@O9@", children: [] });

    const fields = sourceRecordEditFields(ds.records, source);
    expect(fields.url).toBeUndefined(); // a local filename is not a link

    // Prefill saved back untouched: the local OBJE stays linked, nothing pruned.
    setSourceRecordFields(ds.records, source, fields);
    expect(source.children.some((c) => c.tag === "OBJE" && c.value === "@O9@")).toBe(true);
    expect(ds.records.some((r) => r.xref === "@O9@")).toBe(true);

    // Typing a URL adds a page OBJE beside the scan instead of overwriting it.
    setSourceRecordFields(ds.records, source, { ...fields, url: "https://example.com/book/?pg=3" });
    expect(firstChild(ds.records.find((r) => r.xref === "@O9@")!, "FILE")?.value).toBe("krst-1841.jpg");
    const objeLinks = source.children.filter((c) => c.tag === "OBJE");
    expect(objeLinks).toHaveLength(2);
  });

  it("clearing the URL of a mixed local+link OBJE drops only the URL line", () => {
    const ds = buildFromText(BASE);
    const source = createSourceRecord(ds.records, { title: "X" });
    const mixed: GedNode = {
      level: 0, xref: "@O9@", tag: "OBJE",
      children: [
        { level: 1, tag: "FILE", value: "krst-1841.jpg", children: [] },
        { level: 1, tag: "FILE", value: "https://example.com/book/?pg=3", children: [] },
      ],
    };
    ds.records.splice(ds.records.length - 1, 0, mixed);
    source.children.push({ level: 1, tag: "OBJE", value: "@O9@", children: [] });

    const fields = sourceRecordEditFields(ds.records, source);
    expect(fields.url).toBe("https://example.com/book/?pg=3"); // the URL-bearing FILE, not the first

    setSourceRecordFields(ds.records, source, { ...fields, url: undefined });
    const obje = ds.records.find((r) => r.xref === "@O9@")!;
    expect(obje.children.filter((c) => c.tag === "FILE").map((c) => c.value)).toEqual(["krst-1841.jpg"]);
    expect(source.children.some((c) => c.tag === "OBJE" && c.value === "@O9@")).toBe(true);
  });
});

describe("removeSourceCitationAtIndex", () => {
  it("indexes over the citations the UI shows: a valueless SOUR child does not shift them", () => {
    // An exporter left `1 SOUR` with only a TEXT child — invisible to the
    // domain model, so chip index 0 is the pointer citation after it.
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 SOUR",
      "2 TEXT prepisano",
      "1 SOUR @S1@",
      "0 @S1@ SOUR",
      "1 TITL Krstna knjiga",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    expect(indi.sources).toHaveLength(1); // the UI shows one chip
    removeSourceCitationAtIndex(ds, indi.raw, 0);
    // The chip's citation went; the valueless node (not ours to touch) stays.
    expect(indi.raw.children.filter((c) => c.tag === "SOUR").map((c) => c.value)).toEqual([undefined]);
    expect(ds.records.some((r) => r.xref === "@S1@")).toBe(false);
  });

  it("removes the citation and prunes the now-unreferenced SOUR/OBJE", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "X", url: "https://example.com/a" });
    attachSourceCitation(indi.raw, source.xref!, undefined, INDI_CHILD_ORDER);
    expect(ds.records.some((r) => r.xref === source.xref)).toBe(true);

    removeSourceCitationAtIndex(ds, indi.raw, 0);
    expect(ds.records.some((r) => r.xref === source.xref)).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
    expect(rebuildIndividual(ds, indi).sources ?? []).toHaveLength(0);
  });

  it("keeps the SOUR/OBJE when another citation still references it", () => {
    const ds = buildFromText(FAM_BASE);
    const indi1 = ds.individuals.get("@I1@")!;
    const indi3 = ds.individuals.get("@I3@")!;
    const source = createSourceRecord(ds.records, { title: "Shared", url: "https://example.com/shared" });
    attachSourceCitation(indi1.raw, source.xref!, undefined, INDI_CHILD_ORDER);
    attachSourceCitation(indi3.raw, source.xref!, undefined, INDI_CHILD_ORDER);

    removeSourceCitationAtIndex(ds, indi1.raw, 0);
    expect(ds.records.some((r) => r.xref === source.xref)).toBe(true);
  });

  it("takes the citation's page-image link on the node with it", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Poročna knjiga" });
    const obje = addObjeToSource(ds.records, source.xref!, "https://example.com/book/?pg=4", "5.5.1");
    attachSourceCitation(indi.raw, source.xref!, "4", INDI_CHILD_ORDER);
    // The "on events" page-media style links the cited page beside the citation.
    indi.raw.children.push({ level: 1, tag: "OBJE", value: obje.xref, children: [] });

    removeSourceCitationAtIndex(ds, indi.raw, 0);
    expect(indi.raw.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(ds.records.some((r) => r.xref === source.xref)).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
    expect(rebuildIndividual(ds, indi).links ?? []).toHaveLength(0);
  });

  it("leaves media unrelated to the removed citation on the node", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga" });
    const page = addObjeToSource(ds.records, source.xref!, "https://example.com/book/?pg=2", "5.5.1");
    const photo = createMediaRecord(ds.records, "https://example.com/photo.jpg", "5.5.1");
    attachSourceCitation(indi.raw, source.xref!, "2", INDI_CHILD_ORDER);
    indi.raw.children.push({ level: 1, tag: "OBJE", value: page.xref, children: [] });
    indi.raw.children.push({ level: 1, tag: "OBJE", value: photo.xref, children: [] });

    removeSourceCitationAtIndex(ds, indi.raw, 0);
    const remaining = indi.raw.children.filter((c) => c.tag === "OBJE").map((c) => c.value);
    expect(remaining).toEqual([photo.xref]);
    expect(ds.records.some((r) => r.xref === photo.xref)).toBe(true);
  });

  it("sweeps a same-page orphan link (and its OBJE record) along with the citation", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    // Left behind by an earlier remove-without-unlink: a page OBJE + pointer, no SOUR.
    const orphan = createMediaRecord(ds.records, "https://example.com/book/?pg=9", "5.5.1");
    indi.raw.children.push({ level: 1, tag: "OBJE", value: orphan.xref, children: [] });
    // The same source re-added creates a fresh OBJE for the same page URL.
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga" });
    const fresh = addObjeToSource(ds.records, source.xref!, "https://example.com/book/?pg=9", "5.5.1");
    attachSourceCitation(indi.raw, source.xref!, "9", INDI_CHILD_ORDER);
    indi.raw.children.push({ level: 1, tag: "OBJE", value: fresh.xref, children: [] });

    removeSourceCitationAtIndex(ds, indi.raw, 0);
    expect(indi.raw.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(ds.records.some((r) => r.tag === "SOUR")).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
  });

  it("keeps the page link while another citation on the node still resolves to it", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "X", url: "https://example.com/a" });
    const objeXref = source.children.find((c) => c.tag === "OBJE")!.value!;
    attachSourceCitation(indi.raw, source.xref!, undefined, INDI_CHILD_ORDER);
    attachSourceCitation(indi.raw, source.xref!, undefined, INDI_CHILD_ORDER);
    indi.raw.children.push({ level: 1, tag: "OBJE", value: objeXref, children: [] });

    removeSourceCitationAtIndex(ds, indi.raw, 0);
    expect(indi.raw.children.some((c) => c.tag === "OBJE" && c.value === objeXref)).toBe(true);
    expect(ds.records.some((r) => r.xref === source.xref)).toBe(true);

    removeSourceCitationAtIndex(ds, indi.raw, 0);
    expect(indi.raw.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(ds.records.some((r) => r.xref === source.xref)).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
  });
});

describe("removeMediaLinkByUrl", () => {
  it("removes the pointer, prunes the orphaned OBJE record, and clears mediaLinks", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const obje = createMediaRecord(ds.records, "https://example.com/book/?pg=3", "5.5.1");
    indi.raw.children.push({ level: 1, tag: "OBJE", value: obje.xref, children: [] });
    expect(rebuildIndividual(ds, indi).mediaLinks).toEqual(["https://example.com/book/?pg=3"]);

    removeMediaLinkByUrl(ds, indi.raw, "https://example.com/book/?pg=3");
    expect(indi.raw.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
    const rebuilt = rebuildIndividual(ds, indi);
    expect(rebuilt.mediaLinks).toBeUndefined();
    expect(rebuilt.links ?? []).toHaveLength(0);
  });

  it("keeps the shared OBJE record while another record still points at it", () => {
    const ds = buildFromText(FAM_BASE);
    const indi1 = ds.individuals.get("@I1@")!;
    const indi3 = ds.individuals.get("@I3@")!;
    const obje = createMediaRecord(ds.records, "https://example.com/shared-page", "5.5.1");
    indi1.raw.children.push({ level: 1, tag: "OBJE", value: obje.xref, children: [] });
    indi3.raw.children.push({ level: 1, tag: "OBJE", value: obje.xref, children: [] });

    removeMediaLinkByUrl(ds, indi1.raw, "https://example.com/shared-page");
    expect(indi1.raw.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(indi3.raw.children.some((c) => c.tag === "OBJE")).toBe(true);
    expect(ds.records.some((r) => r.xref === obje.xref)).toBe(true);
  });

  it("setMediaLinkUrl rewrites the shared record's FILE, visible to every referrer", () => {
    const ds = buildFromText(FAM_BASE);
    const indi1 = ds.individuals.get("@I1@")!;
    const indi3 = ds.individuals.get("@I3@")!;
    const obje = createMediaRecord(ds.records, "https://example.com/old", "5.5.1");
    indi1.raw.children.push({ level: 1, tag: "OBJE", value: obje.xref, children: [] });
    indi3.raw.children.push({ level: 1, tag: "OBJE", value: obje.xref, children: [] });

    setMediaLinkUrl(ds, indi1.raw, "https://example.com/old", "https://example.com/new");
    expect(rebuildIndividual(ds, indi1).mediaLinks).toEqual(["https://example.com/new"]);
    expect(rebuildIndividual(ds, indi3).mediaLinks).toEqual(["https://example.com/new"]);
  });

  it("setMediaLinkUrl rewrites an inline OBJE's own FILE", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    attachInlineMedia(indi.raw, "https://example.com/inline-old");

    setMediaLinkUrl(ds, indi.raw, "https://example.com/inline-old", "https://example.com/inline-new");
    expect(rebuildIndividual(ds, indi).mediaLinks).toEqual(["https://example.com/inline-new"]);
  });

  it("removes an inline OBJE by its url and leaves other links alone", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    attachInlineMedia(indi.raw, "https://example.com/inline-page");
    const other = createMediaRecord(ds.records, "https://example.com/other", "5.5.1");
    indi.raw.children.push({ level: 1, tag: "OBJE", value: other.xref, children: [] });

    removeMediaLinkByUrl(ds, indi.raw, "https://example.com/inline-page");
    const remaining = indi.raw.children.filter((c) => c.tag === "OBJE");
    expect(remaining).toHaveLength(1);
    expect(remaining[0].value).toBe(other.xref);
  });
});

describe("updateSourceCitation", () => {
  it("edits the shared SOUR record's fields, visible from every citation of it", () => {
    const ds = buildFromText(FAM_BASE);
    const indi1 = ds.individuals.get("@I1@")!;
    const indi3 = ds.individuals.get("@I3@")!;
    const source = createSourceRecord(ds.records, { title: "Old Title", author: "Old Author" });
    attachSourceCitation(indi1.raw, source.xref!, undefined, INDI_CHILD_ORDER);
    attachSourceCitation(indi3.raw, source.xref!, undefined, INDI_CHILD_ORDER);

    updateSourceCitation(ds.records, indi1.raw, 0, { title: "New Title", author: "New Author" });

    expect(rebuildIndividual(ds, indi1).sources![0]).toMatchObject({ title: "New Title" });
    expect(rebuildIndividual(ds, indi3).sources![0]).toMatchObject({ title: "New Title" });
  });

  it("updates the citation-local PAGE without touching the shared record", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga" });
    attachSourceCitation(indi.raw, source.xref!, "5", INDI_CHILD_ORDER);

    updateSourceCitation(ds.records, indi.raw, 0, { title: "Krstna knjiga", page: "7" });

    const updated = rebuildIndividual(ds, indi);
    expect(updated.sources![0].page).toBe("7");
    expect(updated.sources![0].title).toBe("Krstna knjiga");
  });

  it("sets, changes and clears the citation's own QUAY", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Krstna knjiga" });
    attachSourceCitation(indi.raw, source.xref!, "5", INDI_CHILD_ORDER);
    const citation = indi.raw.children.find((c) => c.tag === "SOUR")!;
    const quayOf = () => citation.children.find((c) => c.tag === "QUAY")?.value;

    updateSourceCitation(ds.records, indi.raw, 0, { title: "Krstna knjiga", page: "5", quay: "3" });
    expect(quayOf()).toBe("3");

    // A changed value rewrites the line the citation already holds — one QUAY,
    // never a second beside it.
    const node = citation.children.find((c) => c.tag === "QUAY")!;
    updateSourceCitation(ds.records, indi.raw, 0, { title: "Krstna knjiga", page: "5", quay: "2" });
    expect(citation.children.filter((c) => c.tag === "QUAY")).toEqual([node]);
    expect(quayOf()).toBe("2");

    // Emptying the field takes the value out of the file.
    updateSourceCitation(ds.records, indi.raw, 0, { title: "Krstna knjiga", page: "5", quay: "" });
    expect(quayOf()).toBeUndefined();
  });

  it("retargets only this citation's page image, leaving sibling pages of the same source untouched", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Matična knjiga" });
    addObjeToSource(ds.records, source.xref!, "https://example.com/book/?pg=1", "5.5.1");
    addObjeToSource(ds.records, source.xref!, "https://example.com/book/?pg=2", "5.5.1");
    attachSourceCitation(indi.raw, source.xref!, "1", INDI_CHILD_ORDER);
    attachSourceCitation(indi.raw, source.xref!, "2", INDI_CHILD_ORDER);

    const before = rebuildIndividual(ds, indi);
    expect(before.sources![0].url).toBe("https://example.com/book/?pg=1");
    const objeXref = before.sources![0].objeXref;
    expect(objeXref).toBeTruthy();

    updateSourceCitation(ds.records, indi.raw, 0, {
      title: "Matična knjiga",
      url: "https://example.com/book2/?pg=1",
      objeXref,
      page: "1",
    });

    const after = rebuildIndividual(ds, indi);
    expect(after.sources![0].url).toBe("https://example.com/book2/?pg=1");
    expect(after.sources![1].url).toBe("https://example.com/book/?pg=2");
  });

  it("creates a new OBJE when a url is added to a source that had none", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Listina" });
    attachSourceCitation(indi.raw, source.xref!, undefined, INDI_CHILD_ORDER);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);

    updateSourceCitation(ds.records, indi.raw, 0, { title: "Listina", url: "https://example.com/new" });

    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(true);
    expect(rebuildIndividual(ds, indi).sources![0].url).toBe("https://example.com/new");
  });

  it("edits an inline (plain-text) citation's own value, with no shared record", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    indi.raw.children.push({ level: indi.raw.level + 1, tag: "SOUR", value: "Family Bible", children: [] });

    updateSourceCitation(ds.records, indi.raw, 0, { title: "Family Bible, 2nd ed.", page: "3" });

    const updated = rebuildIndividual(ds, indi);
    expect(updated.sources![0].title).toBe("Family Bible, 2nd ed.");
    expect(updated.sources![0].page).toBe("3");
  });
});

// ─── Individual photos (OBJE) ─────────────────────────────────────────────────

describe("individual media", () => {
  it("attaches an inline OBJE/FILE block (with title)", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const node = attachInlineMedia(indi.raw, "photos/janez.jpg", "Janez 1870");
    expect(node.tag).toBe("OBJE");
    expect(node.children.find((c) => c.tag === "FILE")?.value).toBe("photos/janez.jpg");
    expect(node.children.find((c) => c.tag === "TITL")?.value).toBe("Janez 1870");
    expect(indi.raw.children).toContain(node);
    // No top-level OBJE record is created for inline mode.
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
    // 5.5.1 requires the FORM under FILE.
    expect(serializeGedcom(ds.records)).toContain("1 OBJE\n2 FILE photos/janez.jpg\n3 FORM jpg\n2 TITL Janez 1870\n");
    expect(validateConformance(ds).filter((i) => i.recordId === "@I1@")).toEqual([]);
  });

  it("states the FORM 5.5.1 requires under an inline FILE, and strict 5.5.1 finds nothing", () => {
    const ds = buildFromText(BASE);
    const before = validateConformance(ds);
    const indi = ds.individuals.get("@I1@")!;
    attachInlineMedia(indi.raw, "photos/janez.tiff", "Janez 1870");
    attachInlineMedia(indi.raw, "https://example.com/janez");
    const out = serializeGedcom(ds.records);
    expect(out).toContain("1 OBJE\n2 FILE photos/janez.tiff\n3 FORM tif\n2 TITL Janez 1870");
    expect(out).toContain("1 OBJE\n2 FILE https://example.com/janez\n3 FORM htm");
    expect(validateConformance(ds)).toEqual(before);
  });

  it("attaches a pointer to a shared top-level OBJE record", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const rec = createMediaRecord(ds.records, "photos/janez.jpg", "5.5.1", "Janez 1870");
    attachMediaPointer(indi.raw, rec.xref!);
    const ptr = indi.raw.children.find((c) => c.tag === "OBJE");
    expect(ptr?.value).toBe(rec.xref);
    expect(ds.records.filter((r) => r.tag === "OBJE")).toHaveLength(1);
  });

  it("finds an existing shared record by file, case-insensitively", () => {
    const ds = buildFromText(BASE);
    createMediaRecord(ds.records, "Photos/Janez.JPG", "5.5.1");
    expect(findSharedMediaByFile(ds.records, "photos/janez.jpg")?.tag).toBe("OBJE");
    expect(findSharedMediaByFile(ds.records, "other.jpg")).toBeUndefined();
  });

  it("removes an inline photo by index", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    attachInlineMedia(indi.raw, "a.jpg");
    attachInlineMedia(indi.raw, "b.jpg");
    removeMediaAt(ds, indi.raw, { objeIndex: 0 });
    const remaining = indi.raw.children.filter((c) => c.tag === "OBJE");
    expect(remaining).toHaveLength(1);
    expect(remaining[0].children.find((c) => c.tag === "FILE")?.value).toBe("b.jpg");
  });

  it("prunes a shared OBJE record when its last reference is removed", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const rec = createMediaRecord(ds.records, "a.jpg", "5.5.1");
    attachMediaPointer(indi.raw, rec.xref!);
    removeMediaAt(ds, indi.raw, { objeIndex: 0 });
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
  });

  it("removes every link a collapsed ref stands for, then prunes the shared record", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const rec = createMediaRecord(ds.records, "scan.jpg", "5.5.1");
    attachMediaPointer(indi.raw, rec.xref!);
    attachMediaPointer(indi.raw, rec.xref!);
    const birt = { level: 1, tag: "BIRT", children: [{ level: 2, tag: "OBJE", value: rec.xref, children: [] }] };
    indi.raw.children.push(birt);
    removeMediaAt(ds, indi.raw, {
      objeIndex: 0,
      alsoAt: [{ objeIndex: 1 }, { eventTag: "BIRT", eventIndex: 0, objeIndex: 0 }],
    });
    expect(indi.raw.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(birt.children).toHaveLength(0);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
  });

  it("keeps a shared OBJE still referenced by another person", () => {
    const ds = buildFromText(FAM_BASE);
    const i1 = ds.individuals.get("@I1@")!;
    const i2 = ds.individuals.get("@I2@")!;
    const rec = createMediaRecord(ds.records, "family.jpg", "5.5.1");
    attachMediaPointer(i1.raw, rec.xref!);
    attachMediaPointer(i2.raw, rec.xref!);
    removeMediaAt(ds, i1.raw, { objeIndex: 0 });
    expect(ds.records.some((r) => r.tag === "OBJE" && r.xref === rec.xref)).toBe(true);
  });

  it("does not prune a shared OBJE also cited as a source image", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const rec = createMediaRecord(ds.records, "scan.jpg", "5.5.1");
    attachMediaPointer(indi.raw, rec.xref!);
    // A SOUR record also points at the same media object.
    ds.records.push({
      level: 0,
      xref: "@S1@",
      tag: "SOUR",
      children: [{ level: 1, tag: "OBJE", value: rec.xref, children: [] }],
    });
    removeMediaAt(ds, indi.raw, { objeIndex: 0 });
    expect(ds.records.some((r) => r.tag === "OBJE" && r.xref === rec.xref)).toBe(true);
  });

  it("reorders OBJE children without disturbing other fields", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    attachInlineMedia(indi.raw, "a.jpg");
    attachInlineMedia(indi.raw, "b.jpg");
    attachInlineMedia(indi.raw, "c.jpg");
    reorderMedia(indi.raw, 2, 0);
    const files = indi.raw.children
      .filter((c) => c.tag === "OBJE")
      .map((o) => o.children.find((c) => c.tag === "FILE")?.value);
    expect(files).toEqual(["c.jpg", "a.jpg", "b.jpg"]);
    // NAME/SEX/FAMC are still present and ahead of the photos.
    expect(indi.raw.children[0].tag).toBe("NAME");
  });

  /** Person @I1@ with photos a–d as shared records, each link's sub-lines given. */
  const photoFile = (links: string[][]) => [
    "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
    "0 @I1@ INDI", "1 NAME Janez /Novak/",
    ...links.flatMap((sub, k) => [`1 OBJE @O${k + 1}@`, ...sub]),
    ...links.flatMap((_, k) => [`0 @O${k + 1}@ OBJE`, `1 FILE ${"abcd"[k]}.jpg`, "2 FORM jpg"]),
    "0 TRLR", "",
  ].join("\n");
  const shown = (ds: Dataset) => collectMediaRefs(ds.individuals.get("@I1@")!.raw, ds.records).map((r) => r.file);

  it("moves a primary-marked photo's marker to the photo dragged in front of it", () => {
    const ds = buildFromText(photoFile([["2 _PRIM Y"], [], [], []]));
    const raw = ds.individuals.get("@I1@")!.raw;
    reorderMedia(raw, 3, 0, ds.records);
    expect(shown(ds)).toEqual(["d.jpg", "a.jpg", "b.jpg", "c.jpg"]);
    const objes = childrenByTag(raw, "OBJE");
    expect(objes.map((o) => firstChild(o, "_PRIM")?.value)).toEqual(["Y", undefined, undefined, undefined]);
  });

  it("keeps a file's _PRIM N on the photos that are no longer first", () => {
    const ds = buildFromText(photoFile([["2 _PRIM N"], ["2 _PRIM Y"], ["2 _PRIM N"]]));
    const raw = ds.individuals.get("@I1@")!.raw;
    // Shown b, a, c: move c (link 2) in front of b (link 1).
    reorderMedia(raw, 2, 1, ds.records);
    expect(shown(ds)).toEqual(["c.jpg", "b.jpg", "a.jpg"]);
    expect(childrenByTag(raw, "OBJE").map((o) => firstChild(o, "_PRIM")?.value)).toEqual(["Y", "N", "N"]);
  });

  it("renumbers _SEQ to the new order", () => {
    const ds = buildFromText(photoFile([["2 _SEQ 1"], ["2 _SEQ 2"], ["2 _SEQ 3"], []]));
    reorderMedia(ds.individuals.get("@I1@")!.raw, 3, 0, ds.records);
    expect(shown(ds)).toEqual(["d.jpg", "a.jpg", "b.jpg", "c.jpg"]);
    expect(validateConformance(ds).filter((i) => i.recordId === "@I1@")).toEqual([]);
  });

  it("adds no ordering hints to a file that has none", () => {
    const ds = buildFromText(photoFile([[], [], []]));
    const raw = ds.individuals.get("@I1@")!.raw;
    reorderMedia(raw, 2, 0, ds.records);
    expect(shown(ds)).toEqual(["c.jpg", "a.jpg", "b.jpg"]);
    expect(childrenByTag(raw, "OBJE").every((o) => o.children.length === 0)).toBe(true);
  });

  it("pruneUnreferencedMedia is a no-op while a reference remains", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const rec = createMediaRecord(ds.records, "a.jpg", "5.5.1");
    attachMediaPointer(indi.raw, rec.xref!);
    pruneUnreferencedMedia(ds, rec.xref!);
    expect(ds.records.some((r) => r.tag === "OBJE" && r.xref === rec.xref)).toBe(true);
  });

  it("sets and clears photo metadata (title/date/place/description)", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const obje = attachInlineMedia(indi.raw, "a.jpg");
    setMediaInfo(obje, { title: "Wedding", date: "1900", place: "Ljubljana", description: "On the steps" }, ds.records);
    const child = (tag: string) => obje.children.find((c) => c.tag === tag)?.value;
    expect(child("TITL")).toBe("Wedding");
    // Neither version has a date or place on media: with no habit of its own,
    // the file gets the extensions, and the description the standard NOTE.
    expect(child("_DATE")).toBe("1900");
    expect(child("_PLACE")).toBe("Ljubljana");
    expect(child("NOTE")).toBe("On the steps");
    expect(obje.children.find((c) => c.tag === "FILE")?.value).toBe("a.jpg");

    setMediaInfo(obje, { title: "", description: "" }, ds.records);
    expect(child("TITL")).toBeUndefined();
    expect(child("NOTE")).toBeUndefined();
    expect(child("_DATE")).toBe("1900"); // omitted fields untouched
  });

  it("keeps the file's own media habits in its own format, never in a strict one", () => {
    const habit = `${BASE.replace("0 TRLR\n", "")}0 @O9@ OBJE\n1 FILE b.jpg\n2 FORM jpg\n1 DATE 1890\n1 PLAC Kranj\n1 _DSCR old\n0 TRLR\n`;
    const own = buildFromText(habit);
    const obje = own.records.find((r) => r.xref === "@O9@")!;
    setMediaInfo(obje, { date: "1891", place: "Bled", description: "new" }, own.records);
    expect(obje.children.map((c) => c.tag)).toEqual(["FILE", "DATE", "PLAC", "_DSCR"]);

    const strict = buildFromText(habit);
    const rec = strict.records.find((r) => r.xref === "@O9@")!;
    setMediaInfo(rec, { date: "1891", place: "Bled", description: "new" }, strict.records, { standard: "7.0" });
    expect(rec.children.map((c) => `${c.tag} ${c.value ?? ""}`.trim())).toEqual(["FILE b.jpg", "_DATE 1891", "_PLACE Bled", "NOTE new"]);
  });

  it("normalizes a FILE-level TITL up to the OBJE and replaces a NOTE used as description", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const obje = attachInlineMedia(indi.raw, "a.jpg");
    const fileNode = obje.children.find((c) => c.tag === "FILE")!;
    fileNode.children.push({ level: fileNode.level + 1, tag: "TITL", value: "stale", children: [] });
    obje.children.push({ level: obje.level + 1, tag: "NOTE", value: "old desc", children: [] });

    setMediaInfo(obje, { title: "New title", description: "New desc" }, ds.records);
    expect(fileNode.children.some((c) => c.tag === "TITL")).toBe(false);
    expect(obje.children.find((c) => c.tag === "TITL")?.value).toBe("New title");
    expect(obje.children.filter((c) => c.tag === "NOTE").map((c) => c.value)).toEqual(["New desc"]);
    expect(obje.children.some((c) => c.tag === "_DSCR")).toBe(false);
  });

  it("titles a media record under its FILE, where 5.5.1 and 7.0 both keep it", () => {
    const ds = buildFromText(BASE);
    const rec = createMediaRecord(ds.records, "https://example.com/page", "5.5.1", "Krst 1870");
    expect(serializeGedcom([rec])).toBe("0 @O1@ OBJE\n1 FILE https://example.com/page\n2 FORM htm\n2 TITL Krst 1870\n");

    // A caption edit moves a record-level title (the 5.5 shape) under the FILE.
    const old = buildFromText(`${BASE.replace("0 TRLR\n", "")}0 @O9@ OBJE\n1 FILE a.jpg\n2 FORM jpg\n1 TITL Old\n0 TRLR\n`);
    const obje = old.records.find((r) => r.xref === "@O9@")!;
    setMediaInfo(obje, { title: "New" }, old.records);
    expect(serializeGedcom([obje])).toBe("0 @O9@ OBJE\n1 FILE a.jpg\n2 FORM jpg\n2 TITL New\n");
  });

  it("renames a title where it stands rather than adding a second one", () => {
    const ds = buildFromText(BASE);
    const rec = createMediaRecord(ds.records, "a.jpg", "5.5.1", "First");
    writeMediaTitle(rec, "Second");
    expect(mediaTitleLine(rec)?.value).toBe("Second");
    expect(serializeGedcom([rec]).match(/TITL/g)).toHaveLength(1);
  });
});

// ─── Family media (OBJE) ──────────────────────────────────────────────────────

describe("family media", () => {
  it("attaches an inline OBJE to a FAM record", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    const node = attachInlineMedia(fam.raw, "wedding.jpg", "Wedding");
    expect(fam.raw.children).toContain(node);
    expect(node.children.find((c) => c.tag === "FILE")?.value).toBe("wedding.jpg");
  });

  it("attaches a shared pointer to a FAM record and prunes on removal", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    const rec = createMediaRecord(ds.records, "wedding.jpg", "5.5.1");
    attachMediaPointer(fam.raw, rec.xref!);
    expect(fam.raw.children.find((c) => c.tag === "OBJE")?.value).toBe(rec.xref);
    removeMediaAt(ds, fam.raw, { objeIndex: 0 });
    expect(fam.raw.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
  });

  it("removes an event-level OBJE by address, leaving the event in place", () => {
    const ds = buildFromText(FAM_BASE);
    const fam = ds.families.get("@F1@")!;
    const marr: GedNode = { level: 1, tag: "MARR", children: [] };
    fam.raw.children.push(marr);
    const rec = createMediaRecord(ds.records, "wedding.jpg", "5.5.1");
    marr.children.push({ level: 2, tag: "OBJE", value: rec.xref, children: [] });

    removeMediaAt(ds, fam.raw, { eventTag: "MARR", eventIndex: 0, objeIndex: 0 });
    expect(fam.raw.children).toContain(marr); // event survives
    expect(marr.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false); // shared record pruned
  });
});

// ─── setCropRegion ────────────────────────────────────────────────────────────

describe("setCropRegion", () => {
  it("writes an integer CROP block on the link node and clears it with null", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const link = attachInlineMedia(indi.raw, "group.jpg");

    setCropRegion(link, { top: 10.6, left: 0, width: 120.2, height: 140 }, "7.0");
    const crop = link.children.find((c) => c.tag === "CROP")!;
    const v = (tag: string) => crop.children.find((c) => c.tag === tag)?.value;
    expect(v("TOP")).toBe("11");
    expect(v("LEFT")).toBe("0");
    expect(v("WIDTH")).toBe("120");
    expect(v("HEIGHT")).toBe("140");

    // Replacing overwrites rather than duplicating.
    setCropRegion(link, { top: 1, left: 2, width: 3, height: 4 }, "7.0");
    expect(link.children.filter((c) => c.tag === "CROP")).toHaveLength(1);

    setCropRegion(link, null, "7.0");
    expect(link.children.some((c) => c.tag === "CROP")).toBe(false);
  });

  it("writes the region as _CROP in a 5.5.1 file, replacing a bare CROP an earlier version wrote there", () => {
    const ds = buildFromText(BASE);
    const link = attachInlineMedia(ds.individuals.get("@I1@")!.raw, "group.jpg");
    setCropRegion(link, { top: 1, left: 2, width: 3, height: 4 }, "7.0"); // as older builds wrote it, whatever the file
    setCropRegion(link, { top: 5, left: 6, width: 7, height: 8 }, "5.5.1");
    expect(link.children.filter((c) => /CROP/.test(c.tag)).map((c) => c.tag)).toEqual(["_CROP"]);
    // Read back the same, under either tag.
    expect(cropOf(link)).toEqual({ top: 5, left: 6, width: 7, height: 8 });
    setCropRegion(link, null, "5.5.1");
    expect(cropOf(link)).toBeUndefined();
  });

  it("rejects a degenerate region", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const link = attachInlineMedia(indi.raw, "group.jpg");
    setCropRegion(link, { top: 0, left: 0, width: 0, height: 10 }, "7.0");
    expect(link.children.some((c) => c.tag === "CROP")).toBe(false);
  });
});

// ─── nextXref allocation cache ────────────────────────────────────────────────

describe("nextXref", () => {
  it("allocates sequential unused xrefs per prefix", () => {
    const ds = buildFromText(FAM_BASE); // @I1@..@I3@, @F1@
    expect(nextXref(ds.records, "I")).toBe("@I4@");
    expect(nextXref(ds.records, "F")).toBe("@F2@");
    expect(nextXref(ds.records, "S")).toBe("@S1@");
  });

  it("consecutive allocations never repeat, even before the record is inserted", () => {
    const ds = buildFromText(FAM_BASE);
    const a = nextXref(ds.records, "I");
    const b = nextXref(ds.records, "I");
    expect(a).not.toBe(b);
    expect(b).toBe("@I5@");
  });

  it("stays ahead of records inserted with a bypassing allocator (merge, undo)", () => {
    const ds = buildFromText(FAM_BASE);
    expect(nextXref(ds.records, "I")).toBe("@I4@"); // warms the cache
    // Merge's gap-filling allocator / undo restoring a delete insert directly.
    insertRecord(ds.records, { level: 0, xref: "@I40@", tag: "INDI", children: [] });
    expect(nextXref(ds.records, "I")).toBe("@I41@");
  });

  it("removals leave gaps rather than reusing freed numbers", () => {
    const ds = buildFromText(FAM_BASE);
    expect(nextXref(ds.records, "I")).toBe("@I4@");
    const ri = ds.records.findIndex((r) => r.xref === "@I3@");
    ds.records.splice(ri, 1);
    expect(nextXref(ds.records, "I")).toBe("@I5@"); // @I3@ not reused — safe overestimate
  });
});

// ─── pruneUnreferencedSource OBJE cascade ─────────────────────────────────────

describe("pruneUnreferencedSource cascade", () => {
  it("keeps a source page image that a person still references directly", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    // A source with a page image, plus the same OBJE attached to the person.
    const source = createSourceRecord(ds.records, { title: "Book", url: "http://x" });
    const objeXref = source.children.find((c) => c.tag === "OBJE")!.value!;
    attachMediaPointer(indi.raw, objeXref);
    // Nothing cites the source → the SOUR record goes, but the shared photo stays.
    pruneUnreferencedSource(ds, source.xref!);
    expect(ds.records.some((r) => r.tag === "SOUR" && r.xref === source.xref)).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE" && r.xref === objeXref)).toBe(true);
  });

  it("prunes a page image nothing else references", () => {
    const ds = buildFromText(BASE);
    const source = createSourceRecord(ds.records, { title: "Book", url: "http://x" });
    const objeXref = source.children.find((c) => c.tag === "OBJE")!.value!;
    pruneUnreferencedSource(ds, source.xref!);
    expect(ds.records.some((r) => r.tag === "SOUR" && r.xref === source.xref)).toBe(false);
    expect(ds.records.some((r) => r.tag === "OBJE" && r.xref === objeXref)).toBe(false);
  });

  it("is a no-op while a citation remains", () => {
    const ds = buildFromText(BASE);
    const indi = ds.individuals.get("@I1@")!;
    const source = createSourceRecord(ds.records, { title: "Book", url: "http://x" });
    attachSourceCitation(indi.raw, source.xref!, undefined, INDI_CHILD_ORDER);
    pruneUnreferencedSource(ds, source.xref!);
    expect(ds.records.some((r) => r.tag === "SOUR" && r.xref === source.xref)).toBe(true);
  });
});

// ─── connecting an existing person as a relative ────────────────────────────

describe("connectExistingParent", () => {
  const TEXT =
    "0 @I1@ INDI\n1 SEX M\n" +
    "0 @P1@ INDI\n1 SEX M\n" +
    "0 @P2@ INDI\n1 SEX F\n";
  /** A child who already has a parent family holding only a mother. */
  const WITH_FAM = TEXT + "0 @F1@ FAM\n1 WIFE @P2@\n1 CHIL @I1@\n";

  it("fills the empty HUSB slot of an existing parent family", () => {
    const ds = buildFromText(WITH_FAM);
    connectExistingParent(ds, ds.individuals.get("@I1@")!, "@P1@", ds.families.get("@F1@")!, "father");

    const fam = rebuildFamily(ds, ds.families.get("@F1@")!);
    expect(fam.husband).toBe("@P1@");
    expect(fam.wife).toBe("@P2@");
    expect(rebuildIndividual(ds, ds.individuals.get("@P1@")!).spouseOf).toContain("@F1@");
  });

  it("uses WIFE for a mother", () => {
    const ds = buildFromText(TEXT + "0 @F1@ FAM\n1 HUSB @P1@\n1 CHIL @I1@\n");
    connectExistingParent(ds, ds.individuals.get("@I1@")!, "@P2@", ds.families.get("@F1@")!, "mother");

    expect(rebuildFamily(ds, ds.families.get("@F1@")!).wife).toBe("@P2@");
  });

  it("creates a parent family when the child has none, linking both sides", () => {
    const ds = buildFromText(TEXT);
    const person = ds.individuals.get("@I1@")!;
    connectExistingParent(ds, person, "@P1@", undefined, "father");

    const child = rebuildIndividual(ds, person);
    expect(child.childOf).toHaveLength(1);
    const fam = rebuildFamily(ds, ds.families.get(child.childOf[0])!);
    expect(fam.husband).toBe("@P1@");
    expect(fam.children).toEqual(["@I1@"]);
    expect(rebuildIndividual(ds, ds.individuals.get("@P1@")!).spouseOf).toContain(fam.id);
  });

  it("does nothing when the parent id does not resolve", () => {
    const ds = buildFromText(TEXT);
    const before = serializeGedcom(ds.records, { eol: ds.eol, finalNewline: ds.finalNewline });
    connectExistingParent(ds, ds.individuals.get("@I1@")!, "@NOPE@", undefined, "father");

    expect(serializeGedcom(ds.records, { eol: ds.eol, finalNewline: ds.finalNewline })).toBe(before);
  });

  /** The couple already have a family (with another child and a marriage); the
   *  child is being attached to them one parent at a time. Pointers on both
   *  sides, as a real file carries them. */
  const COUPLE =
    "0 @I1@ INDI\n1 SEX M\n" +
    "0 @P1@ INDI\n1 SEX M\n1 FAMS @FX@\n" +
    "0 @P2@ INDI\n1 SEX F\n1 FAMS @FX@\n" +
    "0 @S1@ INDI\n1 SEX F\n1 FAMC @FX@\n" +
    "0 @FX@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @S1@\n1 MARR\n2 DATE 1 JAN 1890\n";

  it("puts the child in the couple's existing family instead of duplicating it", () => {
    const ds = buildFromText(COUPLE);
    const person = ds.individuals.get("@I1@")!;
    // Father first: with no parent family yet, this makes a stub holding him.
    connectExistingParent(ds, person, "@P1@", undefined, "father");
    const stubId = rebuildIndividual(ds, person).childOf[0];
    expect(stubId).not.toBe("@FX@");
    // Naming the mother completes a couple who already have @FX@.
    connectExistingParent(ds, person, "@P2@", ds.families.get(stubId)!, "mother");

    expect(rebuildIndividual(ds, person).childOf).toEqual(["@FX@"]);
    expect(rebuildFamily(ds, ds.families.get("@FX@")!).children).toContain("@I1@");
    // The stub is gone, so the pair are recorded as a couple exactly once.
    expect(ds.families.has(stubId)).toBe(false);
    expect([...ds.families.values()].filter((f) => f.husband === "@P1@" && f.wife === "@P2@")).toHaveLength(1);
    // Neither parent keeps a pointer to the family that went.
    for (const id of ["@P1@", "@P2@"]) {
      expect(rebuildIndividual(ds, ds.individuals.get(id)!).spouseOf).toEqual(["@FX@"]);
    }
  });

  it("keeps the child among the existing family's children in birth order", () => {
    const ds = buildFromText(
      "0 @I1@ INDI\n1 SEX M\n1 BIRT\n2 DATE 1 JAN 1880\n" +
      "0 @P1@ INDI\n1 SEX M\n1 FAMS @FX@\n0 @P2@ INDI\n1 SEX F\n1 FAMS @FX@\n" +
      "0 @S1@ INDI\n1 SEX F\n1 FAMC @FX@\n1 BIRT\n2 DATE 1 JAN 1875\n" +
      "0 @S2@ INDI\n1 SEX F\n1 FAMC @FX@\n1 BIRT\n2 DATE 1 JAN 1885\n" +
      "0 @FX@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @S1@\n1 CHIL @S2@\n",
    );
    const person = ds.individuals.get("@I1@")!;
    connectExistingParent(ds, person, "@P1@", undefined, "father");
    const stubId = rebuildIndividual(ds, person).childOf[0];
    connectExistingParent(ds, person, "@P2@", ds.families.get(stubId)!, "mother");

    expect(rebuildFamily(ds, ds.families.get("@FX@")!).children).toEqual(["@S1@", "@I1@", "@S2@"]);
  });

  it("leaves a parent family that holds more than the one child alone", () => {
    // @F1@ is a real mother-and-siblings family, not a stub: filling its father
    // would mean merging two families, which is not this action's call.
    const ds = buildFromText(
      COUPLE + "0 @I2@ INDI\n1 SEX M\n1 FAMC @F1@\n" +
        "0 @F1@ FAM\n1 WIFE @P2@\n1 CHIL @I1@\n1 CHIL @I2@\n",
    );
    connectExistingParent(ds, ds.individuals.get("@I1@")!, "@P1@", ds.families.get("@F1@")!, "father");

    expect(rebuildFamily(ds, ds.families.get("@F1@")!).husband).toBe("@P1@");
    expect(ds.families.has("@FX@")).toBe(true);
  });

  it("leaves a stub that carries a marriage of its own alone", () => {
    const ds = buildFromText(
      COUPLE.replace("0 @I1@ INDI\n1 SEX M\n", "0 @I1@ INDI\n1 SEX M\n1 FAMC @F1@\n") +
        "0 @F1@ FAM\n1 HUSB @P1@\n1 CHIL @I1@\n1 MARR\n2 DATE 2 FEB 1888\n",
    );
    connectExistingParent(ds, ds.individuals.get("@I1@")!, "@P2@", ds.families.get("@F1@")!, "mother");

    expect(rebuildFamily(ds, ds.families.get("@F1@")!).wife).toBe("@P2@");
    expect(rebuildIndividual(ds, ds.individuals.get("@I1@")!).childOf).toEqual(["@F1@"]);
  });

  it("still fills the slot when the couple have no family of their own", () => {
    const ds = buildFromText(TEXT);  // @P1@ and @P2@ are unconnected
    const person = ds.individuals.get("@I1@")!;
    connectExistingParent(ds, person, "@P1@", undefined, "father");
    const famId = rebuildIndividual(ds, person).childOf[0];
    connectExistingParent(ds, person, "@P2@", ds.families.get(famId)!, "mother");

    const fam = rebuildFamily(ds, ds.families.get(famId)!);
    expect([fam.husband, fam.wife]).toEqual(["@P1@", "@P2@"]);
    expect(fam.children).toEqual(["@I1@"]);
  });

  it("does not duplicate a FAMS link the parent already carries", () => {
    const ds = buildFromText(TEXT + "0 @F1@ FAM\n1 CHIL @I1@\n");
    const fam = ds.families.get("@F1@")!;
    connectExistingParent(ds, ds.individuals.get("@I1@")!, "@P1@", fam, "father");
    connectExistingParent(ds, ds.individuals.get("@I1@")!, "@P1@", fam, "father");

    const fams = ds.individuals.get("@P1@")!.raw.children.filter((c) => c.tag === "FAMS");
    expect(fams).toHaveLength(1);
  });
});

describe("connectExistingPartner", () => {
  const TEXT =
    "0 @I1@ INDI\n1 SEX M\n" +
    "0 @W1@ INDI\n1 SEX F\n" +
    "0 @I2@ INDI\n1 SEX F\n";

  it("fills the empty slot of an existing spouse family", () => {
    const ds = buildFromText(TEXT + "0 @F1@ FAM\n1 HUSB @I1@\n");
    connectExistingPartner(ds, ds.individuals.get("@I1@")!, "@W1@", ds.families.get("@F1@")!);

    const fam = rebuildFamily(ds, ds.families.get("@F1@")!);
    expect(fam.husband).toBe("@I1@");
    expect(fam.wife).toBe("@W1@");
  });

  it("puts the partner opposite the person, whichever slot the person holds", () => {
    const ds = buildFromText(TEXT + "0 @F1@ FAM\n1 WIFE @I2@\n");
    connectExistingPartner(ds, ds.individuals.get("@I2@")!, "@I1@", ds.families.get("@F1@")!);

    const fam = rebuildFamily(ds, ds.families.get("@F1@")!);
    expect(fam.wife).toBe("@I2@");
    expect(fam.husband).toBe("@I1@");
  });

  it("creates a family, seating a male person as HUSB", () => {
    const ds = buildFromText(TEXT);
    const person = ds.individuals.get("@I1@")!;
    connectExistingPartner(ds, person, "@W1@", undefined);

    const spouseOf = rebuildIndividual(ds, person).spouseOf;
    expect(spouseOf).toHaveLength(1);
    const fam = rebuildFamily(ds, ds.families.get(spouseOf[0])!);
    expect(fam.husband).toBe("@I1@");
    expect(fam.wife).toBe("@W1@");
  });

  it("creates a family, seating a female person as WIFE", () => {
    const ds = buildFromText(TEXT);
    const person = ds.individuals.get("@I2@")!;
    connectExistingPartner(ds, person, "@I1@", undefined);

    const fam = rebuildFamily(ds, ds.families.get(rebuildIndividual(ds, person).spouseOf[0])!);
    expect(fam.wife).toBe("@I2@");
    expect(fam.husband).toBe("@I1@");
  });

  it("does nothing when the partner id does not resolve", () => {
    const ds = buildFromText(TEXT);
    const before = serializeGedcom(ds.records, { eol: ds.eol, finalNewline: ds.finalNewline });
    connectExistingPartner(ds, ds.individuals.get("@I1@")!, "@NOPE@", undefined);

    expect(serializeGedcom(ds.records, { eol: ds.eol, finalNewline: ds.finalNewline })).toBe(before);
  });
});

describe("connectExistingChild (family creation)", () => {
  const TEXT =
    "0 @I1@ INDI\n1 SEX M\n" +
    "0 @M1@ INDI\n1 SEX F\n" +
    "0 @C1@ INDI\n1 BIRT\n2 DATE 1900\n";

  it("creates a spouse family for the person when none is given", () => {
    const ds = buildFromText(TEXT);
    const person = ds.individuals.get("@I1@")!;
    connectExistingChild(ds, person, "@C1@", undefined);

    const spouseOf = rebuildIndividual(ds, person).spouseOf;
    expect(spouseOf).toHaveLength(1);
    const fam = rebuildFamily(ds, ds.families.get(spouseOf[0])!);
    expect(fam.husband).toBe("@I1@");
    expect(fam.children).toEqual(["@C1@"]);
    expect(rebuildIndividual(ds, ds.individuals.get("@C1@")!).childOf).toContain(fam.id);
  });

  it("seats a female person as WIFE of the family it creates", () => {
    const ds = buildFromText(TEXT);
    const person = ds.individuals.get("@M1@")!;
    connectExistingChild(ds, person, "@C1@", undefined);

    const fam = rebuildFamily(ds, ds.families.get(rebuildIndividual(ds, person).spouseOf[0])!);
    expect(fam.wife).toBe("@M1@");
  });

  it("does not add a child the family already lists", () => {
    const ds = buildFromText(TEXT + "0 @F1@ FAM\n1 HUSB @I1@\n1 CHIL @C1@\n");
    const fam = ds.families.get("@F1@")!;
    connectExistingChild(ds, ds.individuals.get("@I1@")!, "@C1@", fam);

    expect(rebuildFamily(ds, fam).children).toEqual(["@C1@"]);
  });

  it("does nothing when the child id does not resolve", () => {
    const ds = buildFromText(TEXT);
    const before = serializeGedcom(ds.records, { eol: ds.eol, finalNewline: ds.finalNewline });
    connectExistingChild(ds, ds.individuals.get("@I1@")!, "@NOPE@", undefined);

    expect(serializeGedcom(ds.records, { eol: ds.eol, finalNewline: ds.finalNewline })).toBe(before);
  });
});

describe("a place's FORM", () => {
  const withForm = [
    "0 HEAD",
    "1 GEDC",
    "2 VERS 5.5.1",
    "0 @I1@ INDI",
    "1 NAME Janez /Novak/",
    "1 BIRT",
    "2 PLAC Kranj,Kranj,Slovenija",
    "3 FORM Place,Upravna Enota,Country",
    "3 MAP",
    "4 LATI N46.23958",
    "4 LONG E14.35629",
    "0 TRLR",
    "",
  ].join("\n");

  const placOf = (ds: Dataset) =>
    ds.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "BIRT")!.children.find((c) => c.tag === "PLAC")!;

  it("is written on a place that had none, ahead of the MAP", () => {
    const ds = buildFromText(withForm.replace("3 FORM Place,Upravna Enota,Country\n", ""));
    setEventField(ds.individuals.get("@I1@")!, "BIRT", {
      place: "Bled,Radovljica,Slovenija",
      placeForm: "Place,Upravna Enota,Country",
    });
    const plac = placOf(ds);
    expect(plac.children.map((c) => c.tag)).toEqual(["FORM", "MAP"]);
    expect(plac.children[0].value).toBe("Place,Upravna Enota,Country");
  });

  it("is replaced, not duplicated, on a place that already had one", () => {
    const ds = buildFromText(withForm);
    setEventField(ds.individuals.get("@I1@")!, "BIRT", {
      place: "Zagreb,Hrvaška",
      placeForm: "Place,Country",
    });
    const forms = placOf(ds).children.filter((c) => c.tag === "FORM");
    expect(forms).toHaveLength(1);
    expect(forms[0].value).toBe("Place,Country");
  });

  // Moving to a place nothing is known about must not leave the old schema
  // claiming to describe it — but only when it demonstrably no longer does.
  it("is dropped when the new place has a different number of parts", () => {
    const ds = buildFromText(withForm);
    setEventField(ds.individuals.get("@I1@")!, "BIRT", { place: "Zagreb,Hrvaška" });
    expect(placOf(ds).children.some((c) => c.tag === "FORM")).toBe(false);
  });

  it("is kept when the new place still has the parts it labels", () => {
    const ds = buildFromText(withForm);
    setEventField(ds.individuals.get("@I1@")!, "BIRT", { place: "Bled,Radovljica,Slovenija" });
    expect(placOf(ds).children.find((c) => c.tag === "FORM")?.value).toBe("Place,Upravna Enota,Country");
  });

  it("is lifted onto the typed model, so a pick can reuse it", () => {
    const ds = buildFromText(withForm);
    expect(ds.individuals.get("@I1@")!.events[0].place?.form).toBe("Place,Upravna Enota,Country");
  });
});

describe("createMediaRecord FORM dialect", () => {
  const formOf = (rec: GedNode) => firstChild(firstChild(rec, "FILE")!, "FORM")?.value;

  it("writes the extension token in a 5.5.1 file, tif never tiff", () => {
    const ds = buildFromText(BASE);
    expect(formOf(createMediaRecord(ds.records, "scan.tiff", "5.5.1"))).toBe("tif");
    expect(formOf(createMediaRecord(ds.records, "https://example.com/page", "5.5.1"))).toBe("htm");
  });

  it("speaks IANA media types in a 7.0 target", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 7.0",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "0 TRLR",
      "",
    ].join("\n"));
    expect(formOf(createMediaRecord(ds.records, "krst.webp", "7.0"))).toBe("image/webp");
    expect(formOf(createMediaRecord(ds.records, "https://example.com/page", "7.0"))).toBe("text/html");
  });

  it("follows the target's version, never the file's own FORMs or header", () => {
    // A 5.5.1 file that writes media types, edited for a strict 7.0 target and
    // for a strict 5.5.1 one: the target decides, not a count of the lines.
    const lines = [
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @O1@ OBJE",
      "1 FILE poroka.jpg",
      "2 FORM image/jpeg",
      "0 @O2@ OBJE",
      "1 FILE krst.jpg",
      "2 FORM image/jpeg",
      "0 TRLR",
      "",
    ].join("\n");
    expect(formOf(createMediaRecord(buildFromText(lines).records, "smrt.jpg", "5.5.1"))).toBe("jpg");
    expect(formOf(createMediaRecord(buildFromText(lines.replace("VERS 5.5.1", "VERS 7.0")).records, "smrt.jpg", "5.5.1"))).toBe("jpg");
    expect(formOf(createMediaRecord(buildFromText(lines.replace("2 FORM image/jpeg", "2 FORM jpg")).records, "smrt.jpg", "7.0"))).toBe("image/jpeg");
  });

  it.each(["5.5.1", "7.0"] as const)("writes a media record strict %s finds nothing wrong with", (version) => {
    const ds = buildFromText(`0 HEAD\n1 GEDC\n2 VERS ${version}\n0 @I1@ INDI\n1 NAME Janez /Novak/\n0 TRLR\n`);
    const before = validateConformance(ds);
    const rec = createMediaRecord(ds.records, "https://example.com/page", version, "Krst");
    attachMediaPointer(ds.individuals.get("@I1@")!.raw, rec.xref!);
    expect(validateConformance(ds)).toEqual(before);
  });

  it("states the FORM even where the file's older media leave it out", () => {
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 7.0",
      "0 @O1@ OBJE",
      "1 FILE https://en.geneanet.org/cemetery/view/1",
      "0 @O2@ OBJE",
      "1 FILE https://en.geneanet.org/cemetery/view/2",
      "0 TRLR",
      "",
    ].join("\n"));
    expect(formOf(createMediaRecord(ds.records, "https://en.geneanet.org/cemetery/view/3", "7.0"))).toBe("text/html");
  });
});

describe("createMediaRecord — the FORM a new media file gets", () => {
  it.each([
    ["5.5.1", "scans/grave.heic", "heic"],
    ["5.5.1", "C:\\letters\\letter.docx", "docx"],
    ["7.0", "scans/grave.heic", "application/x-heic"],
    ["7.0", "photo.JPG", "image/jpeg"],
    ["7.0", "scans/letter", "application/octet-stream"],
  ] as const)("in %s, %s → FORM %s, and the file stays conforming", (version, file, form) => {
    const ds = buildDataset(parseGedcom(new TextEncoder().encode(
      `0 HEAD\n1 GEDC\n2 VERS ${version}\n0 TRLR\n`).buffer));
    const before = validateConformance(ds);
    const obje = createMediaRecord(ds.records, file, version);
    expect(firstChild(firstChild(obje, "FILE")!, "FORM")?.value).toBe(form);
    expect(validateConformance(ds)).toEqual(before);
  });

  it("writes a 7.0 FILE as a URI reference", () => {
    const ds = buildDataset(parseGedcom(new TextEncoder().encode("0 HEAD\n1 GEDC\n2 VERS 7.0\n0 TRLR\n").buffer));
    expect(firstChild(createMediaRecord(ds.records, "C:\\Scans\\grob 1.jpg", "7.0"), "FILE")!.value).toBe("file:///C:/Scans/grob%201.jpg");
    expect(firstChild(createMediaRecord(ds.records, "C:\\Scans\\grob 1.jpg", "5.5.1"), "FILE")!.value).toBe("C:\\Scans\\grob 1.jpg");
  });
});
