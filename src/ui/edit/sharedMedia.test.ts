import { describe, expect, it } from "vitest";
import { sharedMediaMutation } from "./sharedMedia";
import type { RecordPatch } from "../historyTypes";
import type { GedNode } from "../../gedcom/types";
import { parseGedcom } from "../../gedcom/parser";
import { buildDataset } from "../../gedcom/builder";
import { serializeGedcom } from "../../gedcom/serialize";
import { attachInlineMedia } from "../../gedcom/edit";
import { collectMediaRefs, mediaRefOnEvent } from "../../gedcom/media";
import { validateConformance } from "../../tools/conformance/conformance";

const records = (): GedNode[] => [
  { level: 0, tag: "HEAD", children: [] },
  { level: 0, tag: "INDI", xref: "@I1@", children: [] },
  { level: 0, tag: "OBJE", xref: "@O1@", children: [{ level: 1, tag: "FILE", value: "old.jpg", children: [] }] },
  { level: 0, tag: "TRLR", children: [] },
];

// Regression: the shared OBJE record was created before the commit ran, so a
// commit that bailed out (no person on screen) left it orphaned in the file —
// with no undo patch and nothing marked unsaved.
describe("sharedMediaMutation", () => {
  it("creates the media record only when the commit runs the mutation", () => {
    const recs = records();
    const patches: RecordPatch[] = [];
    const mutate = sharedMediaMutation(recs, "new.jpg", "5.5.1", undefined, patches);
    expect(recs).toHaveLength(4); // a bailing commit never calls it: nothing created
    const person = recs[1];
    mutate(person);
    const created = recs.find((r) => r.tag === "OBJE" && r.xref !== "@O1@")!;
    expect(created.children[0].value).toBe("new.jpg");
    expect(person.children.map((c) => `${c.tag} ${c.value}`)).toEqual([`OBJE ${created.xref}`]);
    expect(patches).toEqual([expect.objectContaining({ type: "record", id: created.xref, before: null })]);
  });

  it("reuses a record with the same file", () => {
    const recs = records();
    const patches: RecordPatch[] = [];
    sharedMediaMutation(recs, "old.jpg", "5.5.1", undefined, patches)(recs[1]);
    expect(recs).toHaveLength(4);
    expect(patches).toEqual([]);
    expect(recs[1].children[0].value).toBe("@O1@");
  });
});

const file = (vers: string, ...body: string[]) =>
  buildDataset(parseGedcom(new TextEncoder().encode(["0 HEAD", "1 GEDC", `2 VERS ${vers}`, ...body, "0 TRLR", ""].join("\n")).buffer));

const FAMILY = [
  "0 @I1@ INDI", "1 NAME Ana /Novak/", "1 FAMS @F1@",
  "1 BURI", "2 DATE 3 MAR 1950", "2 PLAC Kranj", "2 NOTE Buried beside her mother",
  "1 BURI", "2 DATE 1951",
  "0 @I2@ INDI", "1 NAME Jan /Novak/", "1 FAMS @F1@",
  "0 @F1@ FAM", "1 HUSB @I2@", "1 WIFE @I1@", "1 MARR", "2 DATE 1920",
];

describe("a photo added to an event", () => {
  it("hangs on the event named, ahead of its notes, and reads back as that event's", () => {
    const ds = file("7.0", ...FAMILY);
    const person = ds.individuals.get("@I1@")!.raw;
    const patches: RecordPatch[] = [];
    sharedMediaMutation(ds.records, "obituary.jpg", "7.0", undefined, patches, { eventTag: "BURI", eventIndex: 0 })(person);
    const out = serializeGedcom(ds.records);
    expect(out).toContain("2 PLAC Kranj\n2 OBJE @O1@\n2 NOTE Buried beside her mother");
    expect(out).toContain("0 @O1@ OBJE\n1 FILE obituary.jpg\n2 FORM image/jpeg");
    expect(patches).toHaveLength(1);
    expect(collectMediaRefs(person, ds.records)).toEqual([
      expect.objectContaining({ file: "obituary.jpg", eventTag: "BURI", eventIndex: 0, objeIndex: 0 }),
    ]);
  });

  it("goes to the second of two events of a kind when that is the one named", () => {
    const ds = file("7.0", ...FAMILY);
    const person = ds.individuals.get("@I1@")!.raw;
    sharedMediaMutation(ds.records, "stone.jpg", "7.0", undefined, [], { eventTag: "BURI", eventIndex: 1 })(person);
    expect(serializeGedcom(ds.records)).toContain("1 BURI\n2 DATE 1951\n2 OBJE @O1@");
  });

  it("creates no record for an event that is no longer there", () => {
    const ds = file("7.0", ...FAMILY);
    const count = ds.records.length;
    const patches: RecordPatch[] = [];
    sharedMediaMutation(ds.records, "x.jpg", "7.0", undefined, patches, { eventTag: "CREM", eventIndex: 0 })(ds.individuals.get("@I1@")!.raw);
    expect(ds.records).toHaveLength(count);
    expect(patches).toEqual([]);
  });

  it.each(["5.5.1", "7.0"] as const)("leaves a strict %s file nothing to find, on a person's event and a family's", (version) => {
    const ds = file(version, ...FAMILY);
    const before = validateConformance(ds);
    sharedMediaMutation(ds.records, "obituary.jpg", version, undefined, [], { eventTag: "BURI", eventIndex: 0 })(ds.individuals.get("@I1@")!.raw);
    sharedMediaMutation(ds.records, "wedding.png", version, undefined, [], { eventTag: "MARR", eventIndex: 0 })(ds.families.get("@F1@")!.raw);
    expect(serializeGedcom(ds.records)).toContain("1 MARR\n2 DATE 1920\n2 OBJE @O2@");
    expect(validateConformance(ds)).toEqual(before);
  });

  it("is an inline block in a 5.5.1 file that keeps its photos inline, and still valid", () => {
    const ds = file("5.5.1", ...FAMILY);
    const before = validateConformance(ds);
    const buri = ds.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "BURI")!;
    attachInlineMedia(buri, "obituary.jpg");
    expect(serializeGedcom(ds.records)).toContain("2 PLAC Kranj\n2 OBJE\n3 FILE obituary.jpg\n4 FORM jpg\n2 NOTE");
    expect(validateConformance(ds)).toEqual(before);
  });
});

describe("the photos an event row counts and opens", () => {
  const WITH_MEDIA = [
    "0 @I1@ INDI", "1 NAME Ana /Novak/",
    "1 OBJE @O1@",
    "1 BURI", "2 DATE 1950", "2 OBJE @O1@", "2 OBJE @O2@", "2 OBJE @O3@",
    "1 BURI", "2 DATE 1951",
    "0 @O1@ OBJE", "1 FILE obituary.jpg", "2 FORM image/jpeg",
    "0 @O2@ OBJE", "1 FILE stone.jpg", "2 FORM image/jpeg",
    "0 @O3@ OBJE", "1 FILE https://example.org/register/12", "2 FORM text/html",
  ];

  it("counts an event's local files, not its links to web pages", () => {
    const person = file("7.0", ...WITH_MEDIA).individuals.get("@I1@")!;
    const burials = person.events.filter((e) => e.tag === "BURI");
    expect(burials.map((e) => e.mediaFiles)).toEqual([2, undefined]);
  });

  it("finds the event's photos, the one shown under the person's own link too", () => {
    const ds = file("7.0", ...WITH_MEDIA);
    const refs = collectMediaRefs(ds.individuals.get("@I1@")!.raw, ds.records);
    const on = (eventIndex: number) => refs.filter((r) => mediaRefOnEvent(r, { eventTag: "BURI", eventIndex })).map((r) => r.file);
    expect(on(0)).toEqual(["obituary.jpg", "stone.jpg"]);
    expect(on(1)).toEqual([]);
  });
});
