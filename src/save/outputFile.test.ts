import { describe, expect, it } from "vitest";
import { SUBMITTER_NAME } from "../gedcom/newFile";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import type { GedNode } from "../gedcom/types";
import { validateConformance } from "../tools/conformance/conformance";
import { completeStructure, convertVersion, downloadVersion, outputOptions, prepareDownload, schemaUri, writeSchema } from "./outputFile";

const TERMS = "https://gedmerge.com/terms/";

const when = new Date(Date.UTC(2026, 9, 23, 12, 0, 0));

function parse(text: string) {
  return parseGedcom(new TextEncoder().encode(text).buffer);
}

/** Load `text`, prepare it as a download in `version` (default: its own) and
 *  write it out. */
function download(text: string, version?: "5.5.1" | "7.0") {
  const ds = parse(text);
  const records: GedNode[] = ds.records;
  const prepared = prepareDownload(records, ds, version, when);
  const out = serializeGedcom(records, outputOptions(ds, version ?? (ds.version === "7.0" ? "7.0" : "5.5.1")));
  return { ...prepared, records, out, lines: out.trimEnd().split("\n") };
}

describe("convertVersion — saving in the other GEDCOM version", () => {
  const v551 = [
    "0 HEAD", "1 SOUR Other", "1 SUBM @U1@", "1 SUBN @S1@", "1 FILE old.ged", "1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8",
    "0 @I1@ INDI", "1 NAME Ana /Novak/", "1 EMAIL ana@@example.si", "1 NOTE @N1@", "1 _UID 42",
    "1 BIRT", "2 DATE @#DJULIAN@ 1 JAN 1700",
    "0 @N1@ NOTE A shared note",
    "0 @U1@ SUBM", "1 NAME Ana",
    "0 @S1@ SUBN",
    "0 TRLR", "",
  ].join("\n");

  it("5.5.1 → 7.0: version, header, shared notes, dates, schema and escapes", () => {
    const { conversion, lines } = download(v551, "7.0");
    expect(conversion?.length).toBeGreaterThan(0);
    expect(lines.slice(0, 3)).toEqual(["0 HEAD", "1 GEDC", "2 VERS 7.0"]);
    expect(lines).not.toContain("2 FORM LINEAGE-LINKED");
    expect(lines).not.toContain("1 CHAR UTF-8");
    expect(lines).not.toContain("1 FILE old.ged");
    expect(lines).toContain("0 @N1@ SNOTE A shared note");
    expect(lines).toContain("1 SNOTE @N1@");
    expect(lines).toContain("2 DATE JULIAN 1 JAN 1700");
    expect(lines).toContain("1 EMAIL ana@example.si");
    expect(lines).toContain("0 @S1@ _SUBN");
    expect(lines).toContain("1 _SUBN @S1@");
    expect(lines).toContain("1 SCHMA");
    expect(lines).toContain(`2 TAG _SUBN ${TERMS}gedmerge/_SUBN`);
    // _UID has a standard form in 7.0, so it is converted, not declared.
    expect(lines).toContain("1 UID 42");
    expect(lines.some((l) => l.includes("_UID"))).toBe(false);
    // The submitter stays: optional in 7.0, but the file's own.
    expect(lines).toContain("0 @U1@ SUBM");
    const back = parse(lines.join("\n") + "\n");
    expect(back.version).toBe("7.0");
    expect(back.records.find((r) => r.xref === "@I1@")?.children.find((c) => c.tag === "EMAIL")?.value).toBe("ana@example.si");
  });

  it("7.0 → 5.5.1: version, FORM, CHAR, submitter, notes, no schema", () => {
    const v7 = [
      "0 HEAD", "1 GEDC", "2 VERS 7.0", "1 SCHMA", "2 TAG _UID https://example.org/uid",
      "0 @I1@ INDI", "1 EMAIL ana@example.si", "1 SNOTE @N1@", "1 _UID 42",
      "0 @N1@ SNOTE Shared",
      "0 TRLR", "",
    ].join("\n");
    const { fixes, lines } = download(v7, "5.5.1");
    expect(fixes).toEqual(expect.arrayContaining(["subm", "char"]));
    const gedc = lines.indexOf("1 GEDC");
    expect(lines.slice(gedc, gedc + 3)).toEqual(["1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED"]);
    expect(lines).toContain("1 CHAR UTF-8");
    expect(lines).toContain("0 @U1@ SUBM");
    expect(lines).toContain("0 @N1@ NOTE Shared");
    expect(lines).toContain("1 NOTE @N1@");
    expect(lines).toContain("1 EMAIL ana@@example.si");
    expect(lines.some((l) => l.includes("SCHMA"))).toBe(false);
    expect(parse(lines.join("\n") + "\n").version).toBe("5.5.1");
  });

  it("a converted file follows the target's at-sign rule, whatever the source spelled", () => {
    const bare551 = "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n0 @I1@ INDI\n1 EMAIL ana@example.si\n1 NOTE a@@b\n0 TRLR\n";
    expect(download(bare551).out).toContain("1 EMAIL ana@example.si\n"); // untouched, own version
    const to7 = download(bare551, "7.0").out;
    expect(to7).toContain("1 EMAIL ana@example.si\n");
    expect(to7).toContain("1 NOTE a@b\n");
    const v7 = "0 HEAD\n1 GEDC\n2 VERS 7.0\n0 @I1@ INDI\n1 EMAIL ana@example.si\n1 NOTE a@@b\n0 TRLR\n";
    const to551 = download(v7, "5.5.1").out;
    expect(to551).toContain("1 EMAIL ana@@example.si\n");
    expect(to551).toContain("1 NOTE a@@@@b\n");
  });

  it("5.5.1 → 7.0: record ids 7.0 does not accept get ones it does, pointers with them", () => {
    const { lines } = download([
      "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8", "1 SUBM @f1_SUB1@",
      "0 @f1_SUB1@ SUBM", "1 NAME Ana",
      "0 @f1_I1@ INDI", "1 NAME Ana /Novak/", "1 FAMS @F-1@",
      "0 @F_1@ FAM", "0 @F-1@ FAM", "1 WIFE @f1_I1@",
      "0 @void@ INDI",
      "0 TRLR", "",
    ].join("\n"), "7.0");
    expect(lines).toContain("1 SUBM @F1_SUB1@");
    expect(lines).toContain("0 @F1_SUB1@ SUBM");
    expect(lines).toContain("0 @F1_I1@ INDI");
    // @F-1@ would become @F_1@, which another family already holds.
    expect(lines).toContain("1 FAMS @F_1_2@");
    expect(lines).toContain("0 @F_1_2@ FAM");
    expect(lines).toContain("1 WIFE @F1_I1@");
    expect(lines).toContain("0 @VOID_2@ INDI");
  });

  it("7.0 → 5.5.1: record ids 5.5.1 does not accept get ones it does, pointers with them", () => {
    const { lines, conversion, records } = download([
      "0 HEAD", "1 GEDC", "2 VERS 7.0",
      "0 @_PERSON@ INDI", "1 NAME Ana /Novak/", "1 FAMS @A_FAMILY_ID_OF_THIRTY_CHARACTERS@",
      "0 @A_FAMILY_ID_OF_THIRTY_CHARACTERS@ FAM", "1 WIFE @_PERSON@",
      "0 @I2@ INDI", "1 NAME Jan /Novak/",
      "0 TRLR", "",
    ].join("\n"), "5.5.1");
    expect(lines).toContain("0 @X_PERSON@ INDI");
    expect(lines).toContain("1 WIFE @X_PERSON@");
    expect(lines).toContain("0 @A_FAMILY_ID_OF_THIRT@ FAM");
    expect(lines).toContain("1 FAMS @A_FAMILY_ID_OF_THIRT@");
    expect(lines).toContain("0 @I2@ INDI");
    expect(conversion).toEqual(expect.arrayContaining(["INDI @_PERSON@ → INDI @X_PERSON@"]));
    expect(validateConformance({ records }).filter((f) => f.category === "xrefShape")).toEqual([]);
  });

  it("7.0 → 5.5.1: a phrase beside a qualified date becomes a note, and the output is strict 5.5.1", () => {
    const { lines, records } = download([
      "0 HEAD", "1 GEDC", "2 VERS 7.0",
      "0 @I1@ INDI", "1 NAME Ana /Novak/",
      "1 BIRT", "2 DATE ABT 1900", "3 PHRASE around the war",
      "1 RESI", "2 DATE FROM 1920 TO 1925", "3 PHRASE between the moves",
      "1 DEAT", "2 DATE 1950", "3 PHRASE as the stone says",
      "1 SNOTE @MISSING@",
      "0 TRLR", "",
    ].join("\n"), "5.5.1");
    expect(lines).toContain("2 DATE ABT 1900");
    expect(lines).toContain("2 NOTE around the war");
    expect(lines).toContain("2 DATE FROM 1920 TO 1925");
    expect(lines).toContain("2 NOTE between the moves");
    expect(lines).toContain("2 DATE INT 1950 (as the stone says)");
    expect(lines.some((l) => l.includes("PHRASE"))).toBe(false);
    // A pointer to a note that is not there is still a 5.5.1 NOTE line.
    expect(lines).toContain("1 NOTE @MISSING@");
    expect(lines.some((l) => l.includes("SNOTE"))).toBe(false);
    expect(validateConformance({ records })).toEqual([]);
  });

  it("converts nothing when saved in the file's own version", () => {
    expect(download(v551).conversion).toBeNull();
    expect(convertVersion(parse(v551).records, "5.5.1", "5.5.1")).toEqual([]);
  });
});

describe("downloadVersion — the version every download is written in", () => {
  it("follows a strict target, else the file's own version", () => {
    const v551 = { version: "5.5.1" as const };
    const v70 = { version: "7.0" as const };
    expect(downloadVersion(v551, { strict: true, version: "7.0" })).toBe("7.0");
    expect(downloadVersion(v70, { strict: true, version: "5.5.1" })).toBe("5.5.1");
    expect(downloadVersion(v551, { strict: false, version: "5.5.1" })).toBe("5.5.1");
    expect(downloadVersion(v70, { strict: false, version: "7.0" })).toBe("7.0");
  });
});

describe("prepareDownload — a 5.5 or 5.5.5 file in a strict 5.5.1 target", () => {
  const prepared = (vers: string, body: string[], strict: boolean) => {
    const ds = parse(["0 HEAD", "1 SOUR Other", "1 SUBM @U1@", "1 GEDC", ...vers.split("|"), "1 CHAR ANSEL",
      "0 @U1@ SUBM", "1 NAME Ana", ...body, "0 TRLR", ""].join("\n"));
    const { conversion } = prepareDownload(ds.records, ds, "5.5.1", when, undefined, false, strict);
    const back = parse(serializeGedcom(ds.records, outputOptions(ds, "5.5.1")));
    return { conversion, back, issues: validateConformance(back) };
  };
  const media = ["0 @I1@ INDI", "1 OBJE", "2 FORM jpg", "2 FILE a.jpg", "2 TITL Portrait", "0 @O1@ OBJE", "1 FORM jpg", "1 TITL Grave", "1 FILE b.jpg"];

  it("restates 5.5 as 5.5.1: the version, and media lines moved under FILE", () => {
    const { conversion, back, issues } = prepared("2 VERS 5.5|2 FORM LINEAGE-LINKED", media, true);
    expect(issues).toEqual([]);
    const head = back.records.find((r) => r.tag === "HEAD")!;
    expect(head.children.find((c) => c.tag === "GEDC")!.children.map((c) => `${c.tag} ${c.value}`)).toEqual(["VERS 5.5.1", "FORM LINEAGE-LINKED"]);
    expect(serializeGedcom(back.records)).toContain("1 OBJE\n2 FILE a.jpg\n3 FORM jpg\n3 TITL Portrait\n");
    expect(serializeGedcom(back.records)).toContain("0 @O1@ OBJE\n1 FILE b.jpg\n2 FORM jpg\n2 TITL Grave\n");
    expect(conversion).toContain("GEDC.VERS 5.5 → GEDC.VERS 5.5.1");
  });

  it("restates 5.5.5 as 5.5.1: the version, and no VERS under FORM", () => {
    const { conversion, back, issues } = prepared("2 VERS 5.5.5|2 FORM LINEAGE-LINKED|3 VERS 5.5.5", [], true);
    expect(issues).toEqual([]);
    expect(serializeGedcom(back.records)).toContain("1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n");
    expect(conversion).toEqual(["GEDC.VERS 5.5.5 → GEDC.VERS 5.5.1", "FORM.VERS 5.5.5 → —"]);
  });

  it("keeps the declared version of a file kept with its variations", () => {
    const { conversion, back } = prepared("2 VERS 5.5|2 FORM LINEAGE-LINKED", media, false);
    expect(conversion).toBeNull();
    expect(serializeGedcom(back.records)).toContain("2 VERS 5.5\n");
  });
});

describe("prepareDownload — a strict save in the file's own version", () => {
  const text = ["0 HEAD", "1 GEDC", "2 VERS 7.0", "1 SUBM @u1@", "0 @u1@ SUBM", "1 NAME Ana",
    "0 @i1@ INDI", "1 NAME Ana /Novak/", "1 FAMS @f1@", "0 @f1@ FAM", "1 WIFE @i1@", "0 TRLR", ""].join("\n");
  const prepared = (strict: boolean) => {
    const ds = parse(text);
    const { conversion } = prepareDownload(ds.records, ds, "7.0", when, undefined, false, strict);
    const back = parse(serializeGedcom(ds.records, outputOptions(ds, "7.0")));
    return { conversion, back };
  };

  it("gives a 7.0 file's lowercase ids the uppercase 7.0 requires, pointers and all", () => {
    const { conversion, back } = prepared(true);
    expect(validateConformance(back)).toEqual([]);
    expect(back.records.map((r) => r.xref).filter(Boolean)).toEqual(["@U1@", "@I1@", "@F1@"]);
    expect(serializeGedcom(back.records)).toContain("1 FAMS @F1@\n");
    expect(conversion).toContain("INDI @i1@ → INDI @I1@");
  });

  it("keeps them in a file kept with its variations", () => {
    const { conversion, back } = prepared(false);
    expect(conversion).toBeNull();
    expect(back.records.map((r) => r.xref).filter(Boolean)).toEqual(["@u1@", "@i1@", "@f1@"]);
  });
});

describe("writeSchema — GEDCOM 7 extension tags", () => {
  it("declares every extension tag a 7.0 file uses, after GEDC, in uppercase as the lines are written", () => {
    const { lines } = download([
      "0 HEAD", "1 GEDC", "2 VERS 7.0", "1 SOUR MYHERITAGE",
      "0 @I1@ INDI", "1 _UID 123", "1 NAME Ana /Novak/", "2 _MARNM Kos", "1 _myTag x", "2 _UID 4", "1 _UPD 1 JAN 2020",
      "0 TRLR", "",
    ].join("\n"));
    expect(lines.slice(0, 8)).toEqual([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 7.0",
      "1 SCHMA",
      `2 TAG _MARNM ${TERMS}myheritage/_MARNM`,
      `2 TAG _MYTAG ${TERMS}unknown/#_MYTAG`,
      `2 TAG _UID ${TERMS}myheritage/_UID`,
      `2 TAG _UPD ${TERMS}myheritage/_UPD`,
    ]);
    // A 7.0 file saved as 7.0 keeps its vendor lines: no conversion.
    expect(lines).toContain("1 _UID 123");
    // 7.0 allows only uppercase letters in a tag.
    expect(lines).toContain("1 _MYTAG x");
  });

  it("points each tag at the program the file comes from, or the one the registry names", () => {
    const records = (sour: string) => [
      "0 HEAD", "1 GEDC", "2 VERS 7.0", `1 SOUR ${sour}`,
      "0 @I1@ INDI", "1 _MILT", "2 DATE 1915", "1 _UID 1", "1 _UPD x",
      "0 TRLR", "",
    ].join("\n");
    const tags = (sour: string) => download(records(sour)).lines.filter((l) => l.startsWith("2 TAG"));
    expect(tags("FTM")).toEqual([`2 TAG _MILT ${TERMS}ftm/_MILT`, `2 TAG _UID ${TERMS}ftm/_UID`, `2 TAG _UPD ${TERMS}myheritage/_UPD`]);
    expect(tags("Geneanet")).toEqual([`2 TAG _MILT ${TERMS}brotherskeeper/_MILT`, `2 TAG _UID ${TERMS}common/_UID`, `2 TAG _UPD ${TERMS}myheritage/_UPD`]);
    // Saved by GED Merge before: the stamp names it, and its own tags are its own.
    expect(tags("GEDMERGE")).toContain(`2 TAG _UID ${TERMS}gedmerge/_UID`);
  });

  it("gives a tag the FamilySearch registry documents its registry URI, in the registered place only", () => {
    const { lines } = download([
      "0 HEAD", "1 GEDC", "2 VERS 7.0",
      "0 @S1@ SOUR", "1 REPO @R1@", "2 _DATE 1 JAN 1900", "1 _SOUR @S2@",
      "0 @F1@ FAM", "1 _MSTAT Partners",
      "0 TRLR", "",
    ].join("\n"));
    expect(lines.filter((l) => l.startsWith("2 TAG"))).toEqual([
      "2 TAG _DATE https://github.com/dthaler/gedcom-citations/_DATE",
      `2 TAG _MSTAT ${TERMS}brotherskeeper/_MSTAT`,
      "2 TAG _SOUR https://github.com/dthaler/gedcom-citations/_SOUR",
    ]);
    expect(schemaUri("_DATE", ["INDI", "OBJE"], "MYHERITAGE")).toBe(`${TERMS}myheritage/_DATE`);
    expect(schemaUri("_MSTAT", ["_CENR", "INDI"], undefined)).toBe("https://armidalesoftware.com/issue/tags/MSTAT.htm");
    // 7.0 tags are case-sensitive: another spelling is not the registered tag.
    expect(schemaUri("_date", ["SOUR", "REPO"], undefined)).not.toContain("dthaler");
  });

  it("declares a tag once, by the first place it appears", () => {
    const { lines } = download([
      "0 HEAD", "1 GEDC", "2 VERS 7.0", "1 SOUR MYHERITAGE",
      "0 @I1@ INDI", "1 OBJE @O1@", "2 _DATE 2001",
      "0 @S1@ SOUR", "1 REPO @R1@", "2 _DATE 1900",
      "0 TRLR", "",
    ].join("\n"));
    expect(lines.filter((l) => l.startsWith("2 TAG"))).toEqual([`2 TAG _DATE ${TERMS}myheritage/_DATE`]);
  });

  it("keeps the header's own entries and never repeats one", () => {
    const { lines } = download([
      "0 HEAD", "1 GEDC", "2 VERS 7.0", "1 SCHMA", "2 TAG _UID https://example.org/uid",
      "0 @I1@ INDI", "1 _UID 1", "1 _FSFTID ABCD-123",
      "0 TRLR", "",
    ].join("\n"));
    expect(lines.filter((l) => l.startsWith("2 TAG"))).toEqual([
      "2 TAG _UID https://example.org/uid",
      `2 TAG _FSFTID ${TERMS}rootsmagic/_FSFTID`,
    ]);
    expect(lines.filter((l) => l === "1 SCHMA")).toHaveLength(1);
  });

  it("reads an entry spelled in lowercase as the uppercase tag the file writes", () => {
    const { lines } = download([
      "0 HEAD", "1 GEDC", "2 VERS 7.0", "1 SCHMA", "2 TAG _mytag https://example.org/mytag",
      "0 @I1@ INDI", "1 _mytag x",
      "0 TRLR", "",
    ].join("\n"));
    expect(lines.filter((l) => l.startsWith("2 TAG"))).toEqual(["2 TAG _MYTAG https://example.org/mytag"]);
    expect(lines).toContain("1 _MYTAG x");
  });

  it("writes no schema for a 7.0 file without extensions, nor for 5.5.1", () => {
    expect(writeSchema(parse("0 HEAD\n1 GEDC\n2 VERS 7.0\n0 @I1@ INDI\n0 TRLR\n").records)).toEqual([]);
    expect(writeSchema([])).toEqual([]);
    expect(download("0 HEAD\n1 GEDC\n2 VERS 5.5.1\n0 @I1@ INDI\n1 _UID 1\n0 TRLR\n").out).not.toContain("SCHMA");
  });

  it("declares nothing for the vendor tags a conversion to 7.0 turns standard", () => {
    const { lines } = download([
      "0 HEAD", "1 SOUR MYHERITAGE", "1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8",
      "0 @I1@ INDI", "1 NAME Ana /Novak/", "2 _MARNM Kos", "1 _UID 1", "1 _FID GPZG-CXL", "1 _UPD x",
      "0 TRLR", "",
    ].join("\n"), "7.0");
    expect(lines.filter((l) => l.startsWith("2 TAG"))).toEqual([`2 TAG _UPD ${TERMS}myheritage/_UPD`]);
    expect(lines).toContain("1 SOUR GEDMERGE");
  });
});

describe("completeStructure — header and trailer", () => {
  it("gives a headerless file a 5.5.1 header and a trailer", () => {
    const { fixes, lines } = download("0 @I1@ INDI\n1 NAME Ana /Novak/\n");
    expect(fixes).toEqual(expect.arrayContaining(["head", "trlr"]));
    expect(lines[0]).toBe("0 HEAD");
    expect(lines).toContain("1 GEDC");
    expect(lines).toContain("2 VERS 5.5.1");
    expect(lines).toContain("2 FORM LINEAGE-LINKED");
    expect(lines).toContain("1 CHAR UTF-8");
    expect(lines).toContain("1 SOUR GEDMERGE");
    expect(lines[lines.length - 1]).toBe("0 TRLR");
    // Read back, the file is a declared 5.5.1 file with no version warning.
    const back = parse(lines.join("\n") + "\n");
    expect(back.version).toBe("5.5.1");
    expect(back.warnings.filter((w) => w.kind === "version")).toEqual([]);
  });

  it("drops 5.5.1's GEDC.FORM and CHAR from a 7.0 header", () => {
    const records = parse("0 HEAD\n1 SOUR GEDMERGE\n1 CHAR UTF-8\n1 GEDC\n2 VERS 7.0.3\n2 FORM LINEAGE-LINKED\n0 TRLR\n").records;
    expect(completeStructure(records, "7.0", false)).toEqual(["gedc7"]);
    completeStructure(records, "7.0");
    const head = records.find((r) => r.tag === "HEAD")!;
    expect(head.children.map((c) => c.tag)).toEqual(["SOUR", "GEDC"]);
    expect(head.children[1].children.map((c) => c.tag)).toEqual(["VERS"]);
    expect(completeStructure(records, "7.0", false)).toEqual([]);
  });

  it("adds only what is missing, and nothing to a complete file", () => {
    const complete = "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n0 @I1@ INDI\n0 TRLR\n";
    expect(completeStructure(parse(complete).records, "5.5.1", false)).not.toContain("head");
    expect(completeStructure(parse(complete).records, "5.5.1", false)).not.toContain("gedc");
    expect(completeStructure(parse(complete).records, "5.5.1", false)).not.toContain("trlr");
    expect(completeStructure(parse(complete).records, "5.5.1", false)).not.toContain("char");

    const noTrlr = parse("0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 @I1@ INDI\n");
    expect(completeStructure(noTrlr.records, "5.5.1", false)).toEqual(expect.arrayContaining(["trlr", "gedc"]));
  });

  it("lists without changing anything when not applying", () => {
    const ds = parse("0 @I1@ INDI\n");
    const before = serializeGedcom(ds.records);
    completeStructure(ds.records, "5.5.1", false);
    expect(serializeGedcom(ds.records)).toBe(before);
  });

  it("fills a header that does not declare its version", () => {
    const { fixes, lines } = download("0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n0 TRLR\n");
    expect(fixes).toContain("gedc");
    const at = lines.indexOf("1 GEDC");
    expect(lines.slice(at, at + 4)).toEqual(["1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8"]);
  });

  it("gives a 5.5.1 file without a submitter one, named by the header", () => {
    const { fixes, lines } = download("0 HEAD\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n0 @U1@ INDI\n0 TRLR\n");
    expect(fixes).toEqual(["subm"]);
    // @U1@ is taken by a person, so the submitter takes the next free id.
    expect(lines).toContain("1 SUBM @U2@");
    expect(lines.slice(-3)).toEqual(["0 @U2@ SUBM", `1 NAME ${SUBMITTER_NAME}`, "0 TRLR"]);
    // The header's own order: SOUR, DATE, then SUBM.
    const head = lines.slice(0, lines.indexOf("1 GEDC"));
    expect(head.indexOf("1 SUBM @U2@")).toBeGreaterThan(head.findIndex((l) => l.startsWith("1 DATE")));
  });

  it("points the header at the file's own submitter, or gives a dangling pointer its record", () => {
    const own = download("0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 @S9@ SUBM\n1 NAME Ana\n0 TRLR\n");
    expect(own.lines).toContain("1 SUBM @S9@");
    expect(own.lines.filter((l) => l.endsWith(" SUBM"))).toEqual(["0 @S9@ SUBM"]);

    const dangling = download("0 HEAD\n1 SUBM @X1@\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 TRLR\n");
    expect(dangling.fixes).toContain("subm");
    expect(dangling.lines).toContain("0 @X1@ SUBM");
  });

  it("never makes the submitter under a person's id the header points at", () => {
    const { fixes, lines } = download("0 HEAD\n1 SUBM @I1@\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Ana /Novak/\n0 TRLR\n");
    expect(fixes).toContain("subm");
    expect(lines).not.toContain("0 @I1@ SUBM");
    expect(lines).toContain("1 SUBM @U1@");
    expect(lines).toContain("0 @U1@ SUBM");
    expect(lines.filter((l) => l.startsWith("0 @I1@ "))).toEqual(["0 @I1@ INDI"]);
  });

  it("names a submitter it has to make after the reader, when Settings give a name", () => {
    const text = "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n0 TRLR\n";
    const ds = parse(text);
    const { fixes } = prepareDownload(ds.records, ds, "5.5.1", when, { name: "  Ana   Novak " });
    expect(fixes).toEqual(["subm"]);
    const lines = serializeGedcom(ds.records, outputOptions(ds, "5.5.1")).trimEnd().split("\n");
    expect(lines.slice(-3)).toEqual(["0 @U1@ SUBM", "1 NAME Ana Novak", "0 TRLR"]);
    // An empty or blank setting falls back to the program's name.
    const blank = parse(text);
    prepareDownload(blank.records, blank, "5.5.1", when, { name: "   " });
    expect(blank.records.find((r) => r.tag === "SUBM")?.children[0].value).toBe(SUBMITTER_NAME);
  });

  it("gives a submitter it makes the reader's e-mail and website, valid in both versions", () => {
    const author = { name: "Ana Novak", email: "ana@example.si", www: "https://example.si" };
    const ds = parse("0 HEAD\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n0 TRLR\n");
    prepareDownload(ds.records, ds, "5.5.1", when, author);
    const subm = ds.records.find((r) => r.tag === "SUBM")!;
    expect(subm.children.map((c) => `${c.tag} ${c.value}`)).toEqual(["NAME Ana Novak", "EMAIL ana@example.si", "WWW https://example.si"]);
    const onSubmitter = (records: GedNode[]) => validateConformance({ records }).filter((f) => f.recordTag === "SUBM");
    expect(onSubmitter(ds.records)).toEqual([]);
    // 7.0 adds no submitter of its own; one written into a new file and then
    // saved as 7.0 is still valid there.
    const v7 = parse("0 HEAD\n1 GEDC\n2 VERS 7.0\n0 TRLR\n");
    v7.records.splice(1, 0, subm);
    expect(onSubmitter(v7.records)).toEqual([]);
  });

  it("never renames the file's own submitter, whatever the setting says", () => {
    const text = "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 @S9@ SUBM\n1 NAME Ana\n0 TRLR\n";
    const ds = parse(text);
    prepareDownload(ds.records, ds, "5.5.1", when, { name: "Janez Kranjec", email: "janez@example.si" });
    const subms = ds.records.filter((r) => r.tag === "SUBM");
    expect(subms).toHaveLength(1);
    expect(subms[0].children.map((c) => c.tag)).toEqual(["NAME"]);
    expect(subms[0].children.find((c) => c.tag === "NAME")?.value).toBe("Ana");
    // A 7.0 save adds none, named or not.
    const v7 = parse("0 HEAD\n1 GEDC\n2 VERS 7.0\n0 TRLR\n");
    prepareDownload(v7.records, v7, "7.0", when, { name: "Janez Kranjec" });
    expect(v7.records.some((r) => r.tag === "SUBM")).toBe(false);
  });

  it("leaves a 5.5.1 file with a submitter, and a 7.0 file without one, alone", () => {
    const ok = "0 HEAD\n1 SUBM @U1@\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n0 @U1@ SUBM\n1 NAME Ana\n0 TRLR\n";
    expect(completeStructure(parse(ok).records, "5.5.1", false)).toEqual([]);
    const v7 = "0 HEAD\n1 GEDC\n2 VERS 7.0\n0 @I1@ INDI\n0 TRLR\n";
    expect(completeStructure(parse(v7).records, "7.0", false)).toEqual([]);
  });

  it("gives a 7.0 header GEDC first and no CHAR", () => {
    const ds = parse("0 @I1@ INDI\n");
    completeStructure(ds.records, "7.0");
    const head = ds.records[0];
    expect(head.tag).toBe("HEAD");
    expect(head.children[0].tag).toBe("GEDC");
    expect(head.children.some((c) => c.tag === "CHAR")).toBe(false);
  });
});
