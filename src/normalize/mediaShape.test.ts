import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import type { Dataset, GedNode } from "../gedcom/types";
import { firstChild } from "../gedcom/node";
import { collectMediaRefs, detectMediaHabit } from "../gedcom/media";
import { serializeGedcom } from "../gedcom/serialize";
import { validateConformance } from "../tools/conformance/conformance";
import { inferMainProfile } from "./profile";
import { applyFormatOverrides } from "./formatOverrides";
import { normalizeDataset } from "./normalize";
import { diffNormalized, applyNormPatch } from "./normPatch";
import { bulkNormalize } from "../tools/bulkNormalize";

function load(text: string): Dataset {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer as ArrayBuffer));
}

const head = (v: string) => `0 HEAD\n1 GEDC\n2 VERS ${v}\n`;

const INLINE_MAIN = (v = "5.5.1") =>
  head(v) + "0 @I1@ INDI\n1 NAME Franc /Novak/\n1 OBJE\n2 FILE franc.jpg\n3 FORM jpg\n2 TITL Franc\n0 TRLR\n";
const SHARED_MAIN = (v = "5.5.1") =>
  head(v) + "0 @I1@ INDI\n1 NAME Franc /Novak/\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE franc.jpg\n2 FORM jpg\n2 TITL Franc\n0 TRLR\n";

/** Two people and a wedding showing the same inline photo, one more of their own. */
const INLINE_COMPARE =
  head("5.5.1") +
  "0 @I1@ INDI\n1 NAME Ana /Novak/\n1 OBJE\n2 FILE poroka.jpg\n3 FORM jpg\n2 TITL Poroka\n2 _PRIM Y\n" +
  "1 OBJE\n2 FILE ana.jpg\n3 FORM jpg\n" +
  "1 FAMS @F1@\n" +
  "0 @I2@ INDI\n1 NAME Janez /Novak/\n1 OBJE\n2 FORM jpg\n2 FILE poroka.jpg\n2 TITL Poroka\n1 FAMS @F1@\n" +
  "0 @F1@ FAM\n1 HUSB @I2@\n1 WIFE @I1@\n1 MARR\n2 DATE 1900\n2 OBJE\n3 FILE poroka.jpg\n4 FORM jpg\n3 TITL Poroka\n" +
  "1 SOUR @S1@\n2 OBJE\n3 FILE stran.jpg\n4 FORM jpg\n" +
  "0 @S1@ SOUR\n1 TITL Krstna knjiga\n0 TRLR\n";

/** The same photos as media records. */
const SHARED_COMPARE = (v: "5.5.1" | "7.0") => {
  const form = v === "7.0" ? "image/jpeg" : "jpg";
  const file = (f: string) => (v === "7.0" ? `${f}` : f);
  return (
    head(v) +
    "0 @I1@ INDI\n1 NAME Ana /Novak/\n1 OBJE @O1@\n2 _PRIM Y\n1 OBJE @O2@\n1 FAMS @F1@\n" +
    "0 @I2@ INDI\n1 NAME Janez /Novak/\n1 OBJE @O1@\n1 FAMS @F1@\n" +
    "0 @F1@ FAM\n1 HUSB @I2@\n1 WIFE @I1@\n1 MARR\n2 DATE 1900\n2 OBJE @O1@\n" +
    `0 @O1@ OBJE\n1 FILE ${file("poroka.jpg")}\n2 FORM ${form}\n2 TITL Poroka\n1 CHAN\n2 DATE 1 JAN 2020\n` +
    `0 @O2@ OBJE\n1 FILE ${file("ana.jpg")}\n2 FORM ${form}\n` +
    // Cited from a source: stays a record.
    `0 @O3@ OBJE\n1 FILE ${file("stran.jpg")}\n2 FORM ${form}\n` +
    "0 @I3@ INDI\n1 NAME Micka /Novak/\n1 OBJE @O3@\n" +
    "0 @S1@ SOUR\n1 TITL Krstna knjiga\n1 OBJE @O3@\n" +
    "0 TRLR\n"
  );
};

/** Findings outside the header, the records read under a `version` HEAD. */
function findings(records: GedNode[], version: "5.5.1" | "7.0"): string[] {
  const body = records.filter((r) => r.tag !== "HEAD" && r.tag !== "TRLR");
  const ds = load(head(version) + serializeGedcom(body).replace(/\r?\n?$/, "\n") + "0 TRLR\n");
  return validateConformance(ds)
    .filter((i) => i.recordTag !== "HEAD" && i.recordTag !== "TRLR")
    .map((i) => `${i.recordId ?? i.recordTag} ${i.messageKey} ${i.sample ?? ""}`);
}

const objeRecords = (ds: Dataset) => ds.records.filter((r) => r.tag === "OBJE");
const rec = (ds: Dataset, xref: string) => ds.records.find((r) => r.xref === xref)!;
const files = (ds: Dataset, xref: string) => collectMediaRefs(rec(ds, xref), ds.records).map((r) => [r.file, r.title ?? ""]);

describe("media habit", () => {
  it("reads inline, shared, or nothing to tell by", () => {
    expect(detectMediaHabit(load(INLINE_MAIN()).records)).toBe("inline");
    expect(detectMediaHabit(load(SHARED_MAIN()).records)).toBe("shared");
    expect(detectMediaHabit(load(head("5.5.1") + "0 @I1@ INDI\n0 TRLR\n").records)).toBeUndefined();
    // A media record holding a web link is a link, not a photo.
    const linkOnly = head("5.5.1") + "0 @I1@ INDI\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://example.org/a\n2 FORM url\n0 TRLR\n";
    expect(detectMediaHabit(load(linkOnly).records)).toBeUndefined();
  });
});

describe("incoming media in the main's shape", () => {
  it("moves inline photos into shared records for a main that shares them, one record per photo", () => {
    const { dataset: out } = normalizeDataset(load(INLINE_COMPARE), inferMainProfile(load(SHARED_MAIN())));
    const media = objeRecords(out);
    expect(media).toHaveLength(2);
    const poroka = media.find((m) => firstChild(m, "FILE")!.value === "poroka.jpg")!;
    // The record-level FORM/TITL of Janez's copy is hung under FILE, so it is the same photo.
    expect(serializeGedcom([poroka]).replace(/@O\d+@/, "@X@")).toBe("0 @X@ OBJE\n1 FILE poroka.jpg\n2 FORM jpg\n2 TITL Poroka\n");
    const link = firstChild(rec(out, "@I1@"), "OBJE")!;
    expect(link.value).toBe(poroka.xref);
    // The primary-photo mark is the link's.
    expect(link.children.map((c) => c.tag)).toEqual(["_PRIM"]);
    expect(firstChild(rec(out, "@I2@"), "OBJE")!.value).toBe(poroka.xref);
    expect(firstChild(firstChild(rec(out, "@F1@"), "MARR")!, "OBJE")!.value).toBe(poroka.xref);
    // A citation's page image stays where it was.
    const cite = firstChild(rec(out, "@F1@"), "SOUR")!;
    expect(firstChild(cite, "OBJE")!.value).toBeUndefined();
    // The same photos, shown the same.
    const before = load(INLINE_COMPARE);
    for (const x of ["@I1@", "@I2@", "@F1@"]) expect(files(out, x)).toEqual(files(before, x));
    expect(findings(out.records, "5.5.1")).toEqual([]);
  });

  it("leaves the incoming shape alone when the main has no photos", () => {
    const main = load(head("5.5.1") + "0 @I1@ INDI\n1 NAME Franc /Novak/\n0 TRLR\n");
    const { dataset: out } = normalizeDataset(load(INLINE_COMPARE), inferMainProfile(main));
    expect(objeRecords(out)).toHaveLength(0);
  });

  it("puts shared photos inline for a 5.5.1 Master main that writes them inline", () => {
    const { dataset: out } = normalizeDataset(load(SHARED_COMPARE("5.5.1")), inferMainProfile(load(INLINE_MAIN())));
    // The cited page image stays a record; the others are gone.
    expect(objeRecords(out).map((r) => r.xref)).toEqual(["@O3@"]);
    expect(firstChild(rec(out, "@I3@"), "OBJE")!.value).toBe("@O3@");
    const link = firstChild(rec(out, "@I1@"), "OBJE")!;
    expect(link.value).toBeUndefined();
    expect(serializeGedcom([rec(out, "@I1@")])).toContain(
      "1 OBJE\n2 FILE poroka.jpg\n3 FORM jpg\n3 TITL Poroka\n2 _PRIM Y\n1 OBJE\n2 FILE ana.jpg\n3 FORM jpg\n",
    );
    expect(firstChild(firstChild(rec(out, "@F1@"), "MARR")!, "OBJE")!.value).toBeUndefined();
    const before = load(SHARED_COMPARE("5.5.1"));
    for (const x of ["@I1@", "@I2@", "@F1@", "@I3@"]) expect(files(out, x)).toEqual(files(before, x));
    expect(findings(out.records, "5.5.1")).toEqual([]);
  });

  it("puts a 7.0 file's photos inline for a 5.5.1 inline main, after its migration", () => {
    const { dataset: out } = normalizeDataset(load(SHARED_COMPARE("7.0")), inferMainProfile(load(INLINE_MAIN())));
    expect(objeRecords(out).map((r) => r.xref)).toEqual(["@O3@"]);
    expect(serializeGedcom([rec(out, "@I2@")])).toContain("1 OBJE\n2 FILE poroka.jpg\n3 FORM jpg\n3 TITL Poroka\n");
    expect(findings(out.records, "5.5.1")).toEqual([]);
  });

  it("keeps shared photos shared in a strict 5.5.1 target, where both shapes are standard", () => {
    const profile = applyFormatOverrides(inferMainProfile(load(INLINE_MAIN())), { standard: "5.5.1" });
    const { dataset: out } = normalizeDataset(load(SHARED_COMPARE("5.5.1")), profile);
    expect(objeRecords(out)).toHaveLength(3);
    expect(findings(out.records, "5.5.1")).toEqual([]);
  });

  it("gives a 5.5.1 file's inline photos one record each into a 7.0 main", () => {
    const { dataset: out, report } = normalizeDataset(load(INLINE_COMPARE), inferMainProfile(load(SHARED_MAIN("7.0"))));
    expect(report.versionMigration).toMatchObject({ from: "5.5.1", to: "7.0" });
    const media = objeRecords(out);
    // Deduplicated before the migration; the page image under the citation gets its own record from it.
    const photos = media.filter((m) => /poroka|ana/.test(firstChild(m, "FILE")!.value!));
    expect(photos).toHaveLength(2);
    expect(firstChild(firstChild(photos[0], "FILE")!, "FORM")!.value).toBe("image/jpeg");
    expect(findings(out.records, "7.0")).toEqual([]);
  });

  it("moves inline photos into records for a strict 7.0 target on a 5.5.1 main", () => {
    const profile = applyFormatOverrides(inferMainProfile(load(INLINE_MAIN())), { standard: "7.0" });
    const { dataset: out } = normalizeDataset(load(INLINE_COMPARE), profile);
    expect(objeRecords(out)).toHaveLength(2);
    expect(firstChild(rec(out, "@I2@"), "OBJE")!.value).toMatch(/^@O\d+@$/);
  });

  it("travels as a worker patch in both directions", () => {
    for (const [compare, main] of [
      [INLINE_COMPARE, SHARED_MAIN()],
      [SHARED_COMPARE("5.5.1"), INLINE_MAIN()],
    ]) {
      const raw = load(compare);
      const { dataset: out } = normalizeDataset(raw, inferMainProfile(load(main)));
      const patch = diffNormalized(raw.records, out.records);
      expect(patch).toBeDefined();
      const replay = load(compare).records;
      expect(applyNormPatch(replay, patch!)).toBe(true);
      expect(serializeGedcom(replay)).toBe(serializeGedcom(out.records));
    }
  });

  it("is a fixed point: a second pass changes nothing", () => {
    const profile = inferMainProfile(load(SHARED_MAIN()));
    const once = normalizeDataset(load(INLINE_COMPARE), profile).dataset;
    const twice = normalizeDataset(once, profile).dataset;
    expect(serializeGedcom(twice.records)).toBe(serializeGedcom(once.records));
  });

  it("leaves one's own file's media alone in the bulk tool", () => {
    const mixed = head("5.5.1") + "0 @I1@ INDI\n1 OBJE @O1@\n1 OBJE @O2@\n0 @I2@ INDI\n1 OBJE\n2 FILE c.jpg\n3 FORM jpg\n" +
      "0 @O1@ OBJE\n1 FILE a.jpg\n2 FORM jpg\n0 @O2@ OBJE\n1 FILE b.jpg\n2 FORM jpg\n0 TRLR\n";
    const { dataset: out } = bulkNormalize(load(mixed));
    expect(firstChild(rec(out, "@I2@"), "OBJE")!.value).toBeUndefined();
  });
});
