import { describe, expect, it } from "vitest";
import { parseGedcom } from "./parser";
import { buildDataset } from "./builder";
import { serializeGedcom } from "./serialize";
import { extractBranch } from "./branchExport";
import { findDanglingXrefs } from "../tools/structure";
import { validateConformance } from "../tools/conformance/conformance";
import { isPlaceholderName } from "../match/text";
import type { GedNode } from "./types";

function buildFromText(text: string) {
  const buf = new TextEncoder().encode(text);
  return buildDataset(parseGedcom(buf.buffer));
}

// Root @I1@ with parents (@I2@ × @I3@ via @F1@), a sibling @I4@, a spouse
// @I5@ (via @F2@), an unrelated person @I9@, plus a source chain
// (@S1@ → @R1@, @N1@) and a submitter referenced from HEAD.
const BASE = [
  "0 HEAD",
  "1 SOUR TEST",
  "1 SUBM @U1@",
  "1 GEDC",
  "2 VERS 5.5.1",
  "1 CHAR UTF-8",
  "0 @U1@ SUBM",
  "1 NAME Tester",
  "0 @I1@ INDI",
  "1 NAME Janez /Novak/",
  "1 FAMC @F1@",
  "1 FAMS @F2@",
  "1 ASSO @I9@",
  "1 BIRT",
  "2 DATE 1 JAN 1900",
  "2 SOUR @S1@",
  "3 PAGE 12",
  "0 @I2@ INDI",
  "1 NAME Franc /Novak/",
  "1 FAMS @F1@",
  "0 @I3@ INDI",
  "1 NAME Marija /Kranjc/",
  "1 FAMS @F1@",
  "0 @I4@ INDI",
  "1 NAME Ana /Novak/",
  "1 FAMC @F1@",
  "0 @I5@ INDI",
  "1 NAME Neža /Dolenc/",
  "1 FAMS @F2@",
  "0 @I9@ INDI",
  "1 NAME Tone /Zupan/",
  "0 @F1@ FAM",
  "1 HUSB @I2@",
  "1 WIFE @I3@",
  "1 CHIL @I1@",
  "1 CHIL @I4@",
  "1 MARR",
  "2 DATE 1890",
  "2 SOUR @S1@",
  "0 @F2@ FAM",
  "1 HUSB @I1@",
  "1 WIFE @I5@",
  "0 @S1@ SOUR",
  "1 TITL Parish book",
  "1 REPO @R1@",
  "1 NOTE @N1@",
  "0 @R1@ REPO",
  "1 NAME Archive",
  "0 @N1@ NOTE Shared note",
  "0 TRLR",
].join("\n") + "\n";

const xrefs = (records: GedNode[]) => records.filter((r) => r.xref).map((r) => r.xref);

describe("extractBranch", () => {
  it("exports an ancestors branch: connecting family, cited sources, no dangling xrefs", () => {
    const ds = buildFromText(BASE);
    const out = extractBranch(ds, ["@I1@", "@I2@", "@I3@"]);

    expect(out.individuals).toBe(3);
    expect(out.families).toBe(1); // @F1@ connects all three; @F2@ has only one member left
    // Source chain and header submitter ride along.
    expect(xrefs(out.records)).toEqual(["@U1@", "@I1@", "@I2@", "@I3@", "@F1@", "@S1@", "@R1@", "@N1@"]);
    expect(out.supporting).toBe(4);

    // Structural pointers out of the branch are gone…
    const i1 = out.records.find((r) => r.xref === "@I1@")!;
    expect(i1.children.some((c) => c.tag === "FAMS")).toBe(false);
    expect(i1.children.some((c) => c.tag === "ASSO")).toBe(false);
    expect(i1.children.some((c) => c.tag === "FAMC" && c.value === "@F1@")).toBe(true);
    const f1 = out.records.find((r) => r.xref === "@F1@")!;
    expect(f1.children.filter((c) => c.tag === "CHIL").map((c) => c.value)).toEqual(["@I1@"]);
    // …while the citation under BIRT survives, PAGE and all.
    const birt = i1.children.find((c) => c.tag === "BIRT")!;
    const sour = birt.children.find((c) => c.tag === "SOUR")!;
    expect(sour.value).toBe("@S1@");
    expect(sour.children.some((c) => c.tag === "PAGE")).toBe(true);

    // The invariant the whole module exists for.
    expect(findDanglingXrefs(out.records)).toEqual([]);

    // The output is a loadable GEDCOM that reparses into the same people.
    const round = buildFromText(serializeGedcom(out.records));
    expect([...round.individuals.keys()]).toEqual(["@I1@", "@I2@", "@I3@"]);
    expect([...round.families.keys()]).toEqual(["@F1@"]);
    expect(round.warnings).toEqual([]);
  });

  it("keeps a couple's family when both spouses are included", () => {
    const ds = buildFromText(BASE);
    const out = extractBranch(ds, ["@I1@", "@I5@"]);
    expect(out.families).toBe(1);
    const famIds = xrefs(out.records).filter((x) => x!.startsWith("@F"));
    expect(famIds).toEqual(["@F2@"]);
    expect(findDanglingXrefs(out.records)).toEqual([]);
  });

  it("exports a single person with every family link scrubbed", () => {
    const ds = buildFromText(BASE);
    const out = extractBranch(ds, ["@I1@"]);
    expect(out.individuals).toBe(1);
    expect(out.families).toBe(0);
    const i1 = out.records.find((r) => r.xref === "@I1@")!;
    expect(i1.children.some((c) => c.tag === "FAMC" || c.tag === "FAMS")).toBe(false);
    expect(findDanglingXrefs(out.records)).toEqual([]);
  });

  it("ignores unknown ids and leaves vendor subtrees untouched", () => {
    const withVendor = BASE.replace("1 ASSO @I9@", "1 ASSO @I9@\n1 _VENDOR @N1@\n2 _KIND friend");
    const ds = buildFromText(withVendor);
    const out = extractBranch(ds, ["@I1@", "@NOPE@"]);
    expect(out.individuals).toBe(1);
    const i1 = out.records.find((r) => r.xref === "@I1@")!;
    // The standard ASSO pointer is scrubbed; the vendor subtree keeps its
    // pointer verbatim (the validator skips vendor subtrees too).
    expect(i1.children.some((c) => c.tag === "ASSO")).toBe(false);
    const vendor = i1.children.find((c) => c.tag === "_VENDOR")!;
    expect(vendor.value).toBe("@N1@");
    expect(vendor.children).toHaveLength(1);
    expect(findDanglingXrefs(out.records)).toEqual([]);
  });

  it("carries nothing reachable only through a person left out of the branch", () => {
    // @I1@'s ASSO and _ASSO name @I9@, who stays behind; the source and note
    // cited beneath them are about that association, so they stay behind too.
    const text = BASE.replace(
      "1 ASSO @I9@",
      "1 ASSO @I9@\n2 RELA Godfather\n2 SOUR @S9@\n1 _ASSO @I9@\n2 NOTE @N9@",
    ).replace("0 TRLR", "0 @S9@ SOUR\n1 TITL Baptisms\n0 @N9@ NOTE About Tone\n0 TRLR");
    const out = extractBranch(buildFromText(text), ["@I1@", "@I2@", "@I3@"]);
    expect(xrefs(out.records)).not.toContain("@S9@");
    expect(xrefs(out.records)).not.toContain("@N9@");
    const i1 = out.records.find((r) => r.xref === "@I1@")!;
    expect(i1.children.some((c) => c.tag === "ASSO" || c.tag === "_ASSO")).toBe(false);
    // No pointer at any depth, vendor subtrees included, names a missing record.
    const defined = new Set(xrefs(out.records));
    const pointers: string[] = [];
    const walk = (n: GedNode) => {
      if (n.value && /^@[^@#][^@]*@$/.test(n.value.trim())) pointers.push(n.value.trim());
      n.children.forEach(walk);
    };
    out.records.forEach(walk);
    expect(pointers.filter((p) => !defined.has(p))).toEqual([]);
  });

  describe("with living people private", () => {
    // @I1@ born 1990 is living; his parents, dated only through him, count as
    // living too, so @F1@ is a living couple's family.
    const LIVING = BASE.replace("1 NAME Janez /Novak/", "1 NAME Janez /Novak/\n1 SEX M\n1 NOTE Lives in Kranj")
      .replace("2 DATE 1 JAN 1900", "2 DATE 1 JAN 1990");
    const tags = (rec: GedNode | undefined) => rec?.children.map((c) => c.tag);

    it("keeps only sex and family links of a living person, only the members of a living couple's family", () => {
      const out = extractBranch(buildFromText(LIVING), ["@I1@", "@I2@", "@I3@"], { redactLiving: true });
      const i1 = out.records.find((r) => r.xref === "@I1@");
      expect(tags(i1)).toEqual(["NAME", "SEX", "FAMC"]);
      expect(i1!.children[0].value).toBe("<living>");
      // Matching reads it as no name, so two hidden people never pair on it.
      expect(isPlaceholderName("<living>")).toBe(true);
      expect(tags(out.records.find((r) => r.xref === "@F1@"))).toEqual(["HUSB", "WIFE", "CHIL"]);
      // The source cited only by the hidden birth and marriage stays behind.
      expect(xrefs(out.records)).not.toContain("@S1@");
      for (const version of ["5.5.1", "7.0"]) {
        const text = version === "5.5.1"
          ? LIVING.replace("2 VERS 5.5.1", "2 VERS 5.5.1\n2 FORM LINEAGE-LINKED")
          : LIVING.replace("2 VERS 5.5.1", "2 VERS 7.0").replace("1 CHAR UTF-8\n", "");
        const { records } = extractBranch(buildFromText(text), ["@I1@", "@I2@", "@I3@"], { redactLiving: true });
        expect(validateConformance({ records })).toEqual([]);
      }
    });

    it("writes the part of the name the privacy choice keeps", () => {
      const ds = buildFromText(LIVING);
      const nameOf = (livingName: "anonymous" | "initials" | "given" | "name") =>
        extractBranch(ds, ["@I1@", "@I2@", "@I3@"], { redactLiving: true, livingName })
          .records.find((r) => r.xref === "@I1@")!.children[0].value;
      expect(nameOf("anonymous")).toBe("<living>");
      expect(nameOf("initials")).toBe("J. /N./");
      expect(nameOf("given")).toBe("Janez");
      expect(nameOf("name")).toBe("Janez /Novak/");
      // Only the name comes back: the details stay out.
      const out = extractBranch(ds, ["@I1@", "@I2@", "@I3@"], { redactLiving: true, livingName: "initials" });
      expect(tags(out.records.find((r) => r.xref === "@I1@"))).toEqual(["NAME", "SEX", "FAMC"]);
      for (const version of ["5.5.1", "7.0"]) {
        const text = version === "5.5.1"
          ? LIVING.replace("2 VERS 5.5.1", "2 VERS 5.5.1\n2 FORM LINEAGE-LINKED")
          : LIVING.replace("2 VERS 5.5.1", "2 VERS 7.0").replace("1 CHAR UTF-8\n", "");
        const { records } = extractBranch(buildFromText(text), ["@I1@", "@I2@", "@I3@"], { redactLiving: true, livingName: "initials" });
        expect(validateConformance({ records })).toEqual([]);
      }
    });

    it("keeps no note or source under a living person's family link, nor the records they point to", () => {
      const text = LIVING.replace("1 FAMC @F1@", "1 FAMC @F1@\n2 PEDI adopted\n2 NOTE @N2@\n2 SOUR @S1@\n3 PAGE 4")
        .replace("0 TRLR", "0 @N2@ NOTE Adopted from the orphanage\n0 TRLR");
      const out = extractBranch(buildFromText(text), ["@I1@", "@I2@", "@I3@"], { redactLiving: true });
      const famc = out.records.find((r) => r.xref === "@I1@")!.children.find((c) => c.tag === "FAMC")!;
      expect(tags(famc)).toEqual(["PEDI"]);
      expect(xrefs(out.records)).not.toContain("@N2@");
      expect(xrefs(out.records)).not.toContain("@S1@");
    });

    it("keeps no name of a person flagged private", () => {
      const ds = buildFromText(LIVING.replace("1 NOTE Lives in Kranj", "1 NOTE Lives in Kranj\n1 RESN privacy"));
      const out = extractBranch(ds, ["@I1@", "@I2@", "@I3@"], { redactLiving: true, livingName: "name" });
      expect(out.records.find((r) => r.xref === "@I1@")!.children[0].value).toBe("<living>");
    });

    it("leaves the dead whole and exports everyone in full without the option", () => {
      const out = extractBranch(buildFromText(BASE), ["@I1@", "@I2@", "@I3@"], { redactLiving: true });
      expect(tags(out.records.find((r) => r.xref === "@I1@"))).toEqual(["NAME", "FAMC", "BIRT"]);
      const full = extractBranch(buildFromText(LIVING), ["@I1@"]);
      expect(tags(full.records.find((r) => r.xref === "@I1@"))).toContain("NOTE");
    });
  });

  describe("pointers the branch cannot keep as they are", () => {
    // @I1@ was sealed to the parents of @F1@, which a branch of @I1@ and his
    // wife @I2@ leaves out; his birth cites a source the file does not record.
    const file = (version: "5.5.1" | "7.0") => [
      "0 HEAD",
      "1 SOUR TEST",
      "1 GEDC",
      ...(version === "7.0" ? ["2 VERS 7.0"] : ["2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8", "1 SUBM @U1@"]),
      ...(version === "7.0" ? [] : ["0 @U1@ SUBM", "1 NAME Tester"]),
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 FAMC @F1@",
      "1 FAMS @F2@",
      "1 SLGC",
      "2 DATE 1 JAN 1950",
      "2 FAMC @F1@",
      ...(version === "7.0"
        ? ["1 BIRT", "2 DATE 1 JAN 1900", "2 SOUR @VOID@", "3 PAGE Parish book, p. 12", "1 ASSO @VOID@", "2 PHRASE Ana Kos", "2 ROLE GODP"]
        : []),
      "0 @I2@ INDI",
      "1 NAME Neža /Dolenc/",
      "1 FAMS @F2@",
      "0 @I3@ INDI",
      "1 NAME Franc /Novak/",
      "1 FAMS @F1@",
      "0 @F1@ FAM",
      "1 HUSB @I3@",
      "1 CHIL @I1@",
      "0 @F2@ FAM",
      "1 HUSB @I1@",
      "1 WIFE @I2@",
      "0 TRLR",
    ].join("\n") + "\n";
    const person = (records: GedNode[]) => records.find((r) => r.xref === "@I1@")!;

    it("keeps a 7.0 @VOID@ citation and association with their lines", () => {
      const { records } = extractBranch(buildFromText(file("7.0")), ["@I1@", "@I2@"]);
      const i1 = person(records);
      const birt = i1.children.find((c) => c.tag === "BIRT")!;
      const sour = birt.children.find((c) => c.tag === "SOUR");
      expect(sour?.value).toBe("@VOID@");
      expect(sour?.children.map((c) => [c.tag, c.value])).toEqual([["PAGE", "Parish book, p. 12"]]);
      const asso = i1.children.find((c) => c.tag === "ASSO");
      expect(asso?.value).toBe("@VOID@");
      expect(asso?.children.map((c) => c.tag)).toEqual(["PHRASE", "ROLE"]);
      expect(validateConformance({ records })).toEqual([]);
    });

    it("points a 7.0 sealing to a family left out at @VOID@", () => {
      const { records } = extractBranch(buildFromText(file("7.0")), ["@I1@", "@I2@"]);
      const slgc = person(records).children.find((c) => c.tag === "SLGC");
      expect(slgc?.children.map((c) => [c.tag, c.value])).toEqual([["DATE", "1 JAN 1950"], ["FAMC", "@VOID@"]]);
      expect(validateConformance({ records })).toEqual([]);
    });

    it("drops a 5.5.1 sealing to a family left out, which it cannot point to", () => {
      const { records } = extractBranch(buildFromText(file("5.5.1")), ["@I1@", "@I2@"]);
      expect(person(records).children.map((c) => c.tag)).toEqual(["NAME", "FAMS"]);
      expect(validateConformance({ records })).toEqual([]);
    });

    it("writes the sealing in the version it is exported in", () => {
      const { records } = extractBranch(buildFromText(file("7.0")), ["@I1@", "@I2@"], { version: "5.5.1" });
      expect(person(records).children.some((c) => c.tag === "SLGC")).toBe(false);
    });
  });

  it("does not touch the source dataset", () => {
    const ds = buildFromText(BASE);
    const before = serializeGedcom(ds.records);
    extractBranch(ds, ["@I1@", "@I2@", "@I3@"]);
    expect(serializeGedcom(ds.records)).toBe(before);
  });
});
