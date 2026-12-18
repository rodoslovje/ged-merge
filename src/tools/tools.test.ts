import { describe, expect, it } from "vitest";
import { validateConformance } from "./conformance/conformance";
import { fixMarriageDates } from "./fixMarriageDate";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { branchOf, validateDataset } from "./validate";
import { KNOWN_TAGS, validateStructure } from "./structure";
import { countFixableDates, dateFixContext, fixDates, fixNonStandardDates, isUnparseable, proposeDateFix } from "./fixDates";
import { formatGedDate } from "../normalize/date";
import { parseDate } from "../gedcom/date";
import type { Dataset, GedNode } from "../gedcom/types";
import { findDuplicates } from "./duplicates";
import { buildSourceTree, mediaUsedBy, usesBeyondMedia } from "./sources";
import { collectLocalMediaFiles } from "./mediaFiles";
import { buildPlaceTree, UNSPECIFIED, UNSPECIFIED_PLACE } from "./places";
import { fixBrokenLinks } from "./fixLinks";
import { countInferableSex, fixSexFromRole } from "./fixSex";
import { countSwappedRoles, fixSwappedRoles } from "./fixRoleSwap";
import { fixMarriageGodparents } from "./fixMarriageGodparents";
import { fixDuplicatePointers } from "./fixDuplicatePointers";
import { fixDuplicateFamilies } from "./fixDuplicateFamilies";
import { countDanglingRefs, fixDanglingRefs } from "./fixDanglingRefs";
import { bulkNormalize } from "./bulkNormalize";
import { serializeGedcom } from "../gedcom/serialize";
import { applyRecordPatches } from "../ui/historyTypes";
import { applyBatchAction, previewBirthEstimateDates, previewMarriageEstimates } from "./batch";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}

describe("validateDataset", () => {
  it("flags missing name, sex, vitals and orphan status", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 SEX U
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const cats = report.issues.map((i) => i.category).sort();
    expect(cats).toContain("missingName");
    expect(cats).toContain("missingSex");
    expect(cats).toContain("missingVitals");
    expect(cats).toContain("orphan");
  });

  it("flags a second birth or death record, listing each", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Adam /Troha/
1 SEX M
1 BIRT
2 DATE 23 DEC 1807
2 PLAC Stara Sušica
1 BIRT
2 DATE 23 OCT 1807
2 PLAC Ravna Gora
1 DEAT
2 DATE 15 FEB 1885
0 TRLR`);
    const found = validateDataset(ds, 2026).issues.filter((i) => i.category === "duplicateVital");
    expect(found).toHaveLength(1);
    expect(found[0].messageKey).toBe("tools.validate.issue.duplicateBirth");
    expect(found[0].messageVars?.events).toBe("23 DEC 1807, Stara Sušica; 23 OCT 1807, Ravna Gora");
  });

  it("checks the godparents and witnesses an event names", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Renko/
1 SEX M
1 BIRT
2 DATE 1958
1 BAPM
2 DATE 1958
2 ASSO @I2@
3 ROLE GODP
2 ASSO @I3@
3 ROLE GODP
2 ASSO @I4@
2 ASSO @I1@
3 ROLE WITN
0 @I2@ INDI
1 NAME Jozefa /Pezdirc/
1 SEX F
1 BIRT
2 DATE 1900
1 DEAT
2 DATE 1943
0 @I3@ INDI
1 NAME Ana /Kos/
1 SEX F
1 BIRT
2 DATE 1970
0 @I4@ INDI
1 NAME Franc /Presetnik/
1 SEX M
1 BIRT
2 DATE 1900
0 TRLR`);
    const keys = validateDataset(ds, 2026)
      .issues.filter((i) => i.category === "association")
      .map((i) => i.messageKey.replace("tools.validate.issue.", ""))
      .sort();
    // A godmother dead 15 years before the baptism, one not yet born, one whose
    // role the file never states, and the child named as his own witness.
    expect(keys).toEqual(["assocAlreadyDead", "assocNoRole", "assocNotBornYet", "assocSelf"]);
  });

  it("leaves a plausible association alone", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Renko/
1 SEX M
1 BAPM
2 DATE 1958
2 ASSO @I2@
3 ROLE GODP
2 ASSO @VOID@
3 PHRASE Anton Pezdirc
3 ROLE GODP
0 @I2@ INDI
1 NAME Jozefa /Pezdirc/
1 SEX F
1 BIRT
2 DATE 1900
0 TRLR`);
    expect(validateDataset(ds, 2026).counts.association).toBe(0);
  });

  it("detects death before birth and future dates", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
1 BIRT
2 DATE 1900
1 DEAT
2 DATE 1880
0 @I2@ INDI
1 NAME Bo /Kovač/
1 SEX M
1 BIRT
2 DATE 2099
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const cats = report.issues.map((i) => i.category);
    expect(cats).toContain("deathBeforeBirth");
    expect(cats).toContain("futureDate");
  });

  it("flags implausible ages across the family", () => {
    // Father born 1800, child born 1900 → father aged 100 at birth (> 80).
    // Mother born 1880 → mother aged 20 (ok). Spouse gap 80 (> 32).
    // Husband married 1899 at age 99 (> 90). Person who lived 1700–1850 → 150 (> 99).
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jože /Novak/
1 SEX M
1 BIRT
2 DATE 1800
1 FAMS @F1@
0 @I2@ INDI
1 NAME Ana /Novak/
1 SEX F
1 BIRT
2 DATE 1880
1 FAMS @F1@
0 @I3@ INDI
1 NAME Otrok /Novak/
1 SEX M
1 BIRT
2 DATE 1900
1 FAMC @F1@
0 @I4@ INDI
1 NAME Star /Methuselah/
1 SEX M
1 BIRT
2 DATE 1700
1 DEAT
2 DATE 1850
0 @I5@ INDI
1 NAME Oznaka /Umrl/
1 SEX M
1 BIRT
2 DATE 1800
1 DEAT Y
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
1 MARR
2 DATE 1899
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const cats = report.issues.map((i) => i.category);
    expect(cats).toContain("ageAtDeath"); // I4: 150 years
    expect(cats).toContain("ageAtMarriage"); // I1: married at 99
    expect(cats).toContain("parentAge"); // I3: father was 100
    expect(cats).toContain("spouseAgeGap"); // 80-year gap
    // I1: born 1800, no death evidence — "living" at 226.
    const tooOld = report.issues.filter((i) => i.category === "livingTooOld");
    expect(tooOld.map((i) => i.id)).toContain("@I1@");
    expect(tooOld.find((i) => i.id === "@I1@")?.messageVars).toEqual({ age: 226, max: 99 });
    // Each person-level finding carries the sex its wording agrees with; a
    // finding about a family record has nobody to agree with.
    expect(report.issues.find((i) => i.category === "ageAtDeath")?.sexContext).toBe("M");
    expect(report.issues.find((i) => i.category === "ageAtMarriage")?.sexContext).toBe("M");
    expect(report.issues.every((i) => i.scope !== "family" || i.sexContext === undefined)).toBe(true);
    // I5 is just as old but carries an undated DEAT Y — deceased, not flagged.
    expect(tooOld.map((i) => i.id)).not.toContain("@I5@");
    // The finding's own repair (the batch "mark deceased" action) settles it.
    expect(applyBatchAction(ds, tooOld.map((i) => i.id), { kind: "markDeceased" }, "5.5.1").changed).toBe(tooOld.length);
    expect(validateDataset(ds, 2026).issues.some((i) => i.category === "livingTooOld")).toBe(false);
    // The father-age finding is reported on the child record.
    expect(report.issues.find((i) => i.category === "parentAge")?.id).toBe("@I3@");
  });

  it("flags events outside the lifespan, leaving burial and probate alone", () => {
    // @I1@ lived 1850–1900: an occupation dated 1840 (before birth), a
    // residence 1910 and a marriage 1905 (after death) are wrong; the burial
    // in 1901 and probate in 1903 legitimately follow the death.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Kmet/
1 SEX M
1 BIRT
2 DATE 1850
1 DEAT
2 DATE 1900
1 BURI
2 DATE 1901
1 PROB
2 DATE 1903
1 OCCU farmer
2 DATE 1840
1 RESI
2 DATE 1910
1 FAMS @F1@
0 @I2@ INDI
1 NAME Ana /Kmet/
1 SEX F
1 BIRT
2 DATE 1855
1 DEAT
2 DATE 1930
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 MARR
2 DATE 1905
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const order = report.issues.filter((i) => i.category === "eventOrder");
    expect(order.map((i) => [i.id, i.messageVars?.tag, i.messageKey.split(".").pop()])).toEqual([
      ["@I1@", "OCCU", "eventBeforeBirth"],
      ["@I1@", "RESI", "eventAfterDeath"],
      ["@I1@", "MARR", "eventAfterDeath"],
    ]);
  });

  it("flags a child born after a parent's death, sparing the posthumous one", () => {
    // Jožef † 1897 and Marija † 1920 are the parents of: @I3@ born 1921 (24
    // years after the father, a year after the mother — both wrong), @I4@ born
    // 1898, the posthumous child the father's year of grace covers, and @I5@,
    // born 1925 but linked as adopted, whom neither death binds.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jožef /Gregorič/
1 SEX M
1 BIRT
2 DATE 1896
1 DEAT
2 DATE 1897
1 FAMS @F1@
0 @I2@ INDI
1 NAME Marija /Gregorič/
1 SEX F
1 BIRT
2 DATE 1896
1 DEAT
2 DATE 1920
1 FAMS @F1@
0 @I3@ INDI
1 NAME Ivana /Gregorin/
1 SEX F
1 BIRT
2 DATE 1921
1 FAMC @F1@
0 @I4@ INDI
1 NAME Posmrtni /Gregorič/
1 SEX M
1 BIRT
2 DATE 1898
1 FAMC @F1@
0 @I5@ INDI
1 NAME Posvojeni /Gregorič/
1 SEX M
1 BIRT
2 DATE 1925
1 FAMC @F1@
2 PEDI adopted
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
1 CHIL @I4@
1 CHIL @I5@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const found = report.issues.filter((i) => i.category === "bornAfterParentDeath");
    expect(found.map((i) => [i.id, i.messageKey.split(".").pop()])).toEqual([
      ["@I3@", "bornAfterFatherDeath"],
      ["@I3@", "bornAfterMotherDeath"],
    ]);
    expect(found[0].messageVars).toEqual({ birth: 1921, death: 1897 });
    expect(report.counts.bornAfterParentDeath).toBe(2);
  });

  it("lists a child born before the parents' dated marriage, only when the dates are certain", () => {
    const child = (id: string, birth: string, tag = "BIRT") => `0 @${id}@ INDI\n1 NAME Otrok /${id}/\n1 SEX F\n1 ${tag}\n2 DATE ${birth}\n1 FAMC @F1@\n`;
    const ds = dataset(`0 HEAD\n1 CHAR UTF-8\n` +
      child("C1", "3 MAY 1763") + // before
      child("C2", "1764") + // same year as a dated marriage — undecided
      child("C3", "ABT 1760") + // an estimate — listed as a possibility
      child("C4", "2 FEB 1764", "CHR") + // baptized before the wedding
      child("C5", "1 JUL 1764") + // after
      `0 @F1@ FAM\n1 MARR\n2 DATE 12 FEB 1764\n1 CHIL @C1@\n1 CHIL @C2@\n1 CHIL @C3@\n1 CHIL @C4@\n1 CHIL @C5@\n` +
      `0 @F2@ FAM\n1 MARR\n2 PLAC Kranj\n0 TRLR`);
    const found = validateDataset(ds, 2026).issues.filter((i) => i.category === "bornBeforeMarriage");
    expect(found.map((i) => [i.id, i.messageKey.split(".").pop()])).toEqual([
      ["@C1@", "bornBeforeMarriage"],
      ["@C3@", "bornBeforeMarriageEstimatedBirth"],
      ["@C4@", "bornBeforeMarriage"],
    ]);
    expect(found[0].messageVars).toEqual({ birth: "3 MAY 1763", marriage: "12 FEB 1764" });
    expect(found.every((i) => !i.marriageFix)).toBe(true);
  });

  it("offers an estimated or bounded marriage the date its eldest child proves", () => {
    const child = (id: string, fam: string, birth: string) => `0 @${id}@ INDI\n1 NAME Otrok /${id}/\n1 SEX M\n1 BIRT\n2 DATE ${birth}\n1 FAMC @${fam}@\n`;
    const ds = dataset(`0 HEAD\n1 CHAR UTF-8\n` +
      child("A1", "F1", "3 MAY 1770") + child("A2", "F1", "1772") + child("A3", "F1", "1776") +
      child("B1", "F2", "11 JAN 1773") + child("B2", "F2", "5 JUN 1768") +
      child("D1", "F3", "1774") +
      `0 @F1@ FAM\n1 MARR\n2 DATE ABT 1775\n1 CHIL @A1@\n1 CHIL @A2@\n1 CHIL @A3@\n` +
      `0 @F2@ FAM\n1 MARR\n2 DATE BEF 1773\n1 CHIL @B1@\n1 CHIL @B2@\n` +
      `0 @F3@ FAM\n1 MARR\n2 DATE BEF 1773\n1 CHIL @D1@\n0 TRLR`);
    const found = validateDataset(ds, 2026).issues.filter((i) => i.category === "bornBeforeMarriage");
    // ABT 1775: both children born before it; the 1776 one is not. BEF 1773:
    // only the child born before the bound (11 JAN 1773 is not); a child after
    // the bound is no finding at all.
    expect(found.map((i) => [i.id, i.messageKey.split(".").pop(), i.marriageFix?.value])).toEqual([
      ["@A1@", "bornBeforeEstimatedMarriage", "BEF 3 MAY 1770"],
      ["@A2@", "bornBeforeEstimatedMarriage", "BEF 3 MAY 1770"],
      ["@B2@", "bornBeforeEstimatedMarriage", "BEF 5 JUN 1768"],
    ]);

    // The fix writes one date per family; the findings it settles go away.
    const patches = fixMarriageDates(ds, found.map((i) => i.marriageFix!));
    expect(patches.map((p) => p.id)).toEqual(["@F1@", "@F2@"]);
    expect(ds.families.get("@F1@")!.events.find((e) => e.tag === "MARR")?.date?.raw).toBe("BEF 3 MAY 1770");
    expect(validateDataset(ds, 2026).issues.filter((i) => i.category === "bornBeforeMarriage")).toEqual([]);
  });

  it("writes a marriage date that strict 5.5.1 and 7.0 accept", () => {
    for (const vers of ["5.5.1", "7.0"]) {
      const ds = dataset(`0 HEAD\n1 GEDC\n2 VERS ${vers}\n${vers === "5.5.1" ? "2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n" : ""}` +
        "0 @C1@ INDI\n1 NAME Otrok /Novak/\n1 BIRT\n2 DATE 3 MAY 1770\n1 FAMC @F1@\n" +
        "0 @F1@ FAM\n1 MARR\n2 DATE ABT 1775\n1 CHIL @C1@\n0 TRLR\n");
      const before = validateConformance(ds).length;
      const fixes = validateDataset(ds, 2026).issues.flatMap((i) => (i.marriageFix ? [i.marriageFix] : []));
      expect(fixMarriageDates(ds, fixes)).toHaveLength(1);
      expect(validateConformance(ds)).toHaveLength(before);
    }
  });

  it("reports an undated marriage, with the estimate Batch writes", () => {
    const person = (id: string, sex: string, birth?: string, famc?: string, fams?: string) =>
      `0 @${id}@ INDI\n1 NAME Oseba /${id}/\n1 SEX ${sex}\n` +
      (birth ? `1 BIRT\n2 DATE ${birth}\n` : "") + (famc ? `1 FAMC @${famc}@\n` : "") + (fams ? `1 FAMS @${fams}@\n` : "");
    const ds = dataset(`0 HEAD\n1 CHAR UTF-8\n` +
      person("H1", "M", "1740", undefined, "F1") + person("W1", "F", "1745", undefined, "F1") +
      person("C1", "F", "3 MAY 1770", "F1") + person("C2", "M", "1772", "F1") +
      person("H2", "M", undefined, undefined, "F2") + person("W2", "F", "1752", undefined, "F2") +
      person("H3", "M", undefined, undefined, "F3") + person("W3", "F", undefined, undefined, "F3") +
      person("W4", "F", "1760", undefined, "F4") +
      `0 @F1@ FAM\n1 HUSB @H1@\n1 WIFE @W1@\n1 MARR Y\n1 CHIL @C2@\n1 CHIL @C1@\n` +
      `0 @F2@ FAM\n1 HUSB @H2@\n1 WIFE @W2@\n1 MARR\n2 PLAC Kranj\n` +
      `0 @F3@ FAM\n1 HUSB @H3@\n1 WIFE @W3@\n1 MARR Y\n` +
      `0 @F4@ FAM\n1 WIFE @W4@\n1 MARR Y\n` +
      `0 @F5@ FAM\n1 HUSB @H1@\n1 WIFE @W2@\n0 TRLR`);
    const found = validateDataset(ds, 2026).issues.filter((i) => i.category === "undatedMarriage");
    // F1: the eldest stated birth, day and month kept; F2: the wife's birth +25;
    // F3: nothing to estimate from; F4 names one parent; F5 records no marriage.
    expect(found.map((i) => [i.id, i.marriageFix?.value])).toEqual([
      ["@H1@", "BEF 3 MAY 1770"],
      ["@H2@", "ABT 1775"],
      ["@H3@", undefined],
    ]);
    const all = [...ds.individuals.keys()];
    expect(Object.fromEntries(found.flatMap((i) => (i.marriageFix ? [[i.marriageFix.famId, i.marriageFix.value]] : []))))
      .toEqual(Object.fromEntries(previewMarriageEstimates(ds, all)));
    expect(fixMarriageDates(ds, found.flatMap((i) => (i.marriageFix ? [i.marriageFix] : [])))).toHaveLength(2);
    expect(validateDataset(ds, 2026).issues.filter((i) => i.category === "undatedMarriage").map((i) => i.id)).toEqual(["@H3@"]);
  });

  it("offers the people without vital dates the birth Batch estimates", () => {
    const ds = dataset(`0 HEAD\n1 CHAR UTF-8\n` +
      "0 @P1@ INDI\n1 NAME Oče /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1801\n1 FAMS @F1@\n" +
      "0 @P2@ INDI\n1 NAME Mati /Novak/\n1 SEX F\n1 FAMS @F1@\n" +
      "0 @C1@ INDI\n1 NAME Sin /Novak/\n1 SEX M\n1 FAMC @F1@\n" +
      "0 @X1@ INDI\n1 NAME Sam /Novak/\n1 SEX M\n" +
      "0 @F1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @C1@\n0 TRLR");
    const undated = validateDataset(ds, 2026).issues.filter((i) => i.category === "missingVitals");
    expect(undated.map((i) => [i.id, i.birthEstimate])).toEqual([
      ["@P2@", "ABT 1805"],
      ["@X1@", undefined],
      ["@C1@", "ABT 1830"],
    ]);
    const ids = undated.map((i) => i.id);
    const preview = previewBirthEstimateDates(ds, ids);
    for (const i of undated) expect(i.birthEstimate).toBe(preview.get(i.id));
  });

  it("flags a mother with children by two fathers in the same years", () => {
    // Marija has Kotnik children 1862–1872 and, in the middle of that run, a
    // Žnidar child in 1866 — impossible for one mother.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Remec/
1 SEX F
1 BIRT
2 DATE 01.10.1843
1 FAMS @F1@
1 FAMS @F2@
0 @I2@ INDI
1 NAME Jožef /Kotnik/
1 SEX M
1 FAMS @F1@
0 @I3@ INDI
1 NAME Anton /Žnidar/
1 SEX M
1 FAMS @F2@
0 @I4@ INDI
1 NAME Jakob /Kotnik/
1 BIRT
2 DATE 11.07.1862
1 FAMC @F1@
0 @I5@ INDI
1 NAME Ana /Kotnik/
1 BIRT
2 DATE 12.03.1872
1 FAMC @F1@
0 @I6@ INDI
1 NAME Neža /Žnidar/
1 SEX F
1 BIRT
2 DATE 04.05.1866
1 FAMC @F2@
0 @F1@ FAM
1 HUSB @I2@
1 WIFE @I1@
1 CHIL @I4@
1 CHIL @I5@
0 @F2@ FAM
1 HUSB @I3@
1 WIFE @I1@
1 CHIL @I6@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const issue = report.issues.find((i) => i.category === "parallelFamilies");
    expect(issue?.id).toBe("@I1@"); // reported on the mother
    expect(issue?.messageVars?.child).toContain("Neža Žnidar");
    expect(issue?.messageVars?.spanA).toBe("1862–1872");
    // The sentence's inflected word is about the child it names, not the mother.
    expect(issue?.sexContext).toBe("F");
    expect(report.counts.parallelFamilies).toBe(1);
  });

  it("leaves consecutive marriages, adopted children and the father side alone", () => {
    // Ana's Novak children (1860, 1864) all precede her Kovač child (1870);
    // Jože fathers children with two women at once (possible); the child that
    // does fall inside another run is adopted.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMS @F1@
1 FAMS @F2@
0 @I2@ INDI
1 NAME Jože /Novak/
1 SEX M
1 FAMS @F1@
1 FAMS @F3@
0 @I3@ INDI
1 NAME Franc /Kovač/
1 SEX M
1 FAMS @F2@
0 @I4@ INDI
1 NAME Micka /Zupan/
1 SEX F
1 FAMS @F3@
0 @I5@ INDI
1 BIRT
2 DATE 1860
1 FAMC @F1@
0 @I6@ INDI
1 BIRT
2 DATE 1864
1 FAMC @F1@
0 @I7@ INDI
1 BIRT
2 DATE 1870
1 FAMC @F2@
0 @I8@ INDI
1 BIRT
2 DATE 1862
1 FAMC @F3@
0 @I9@ INDI
1 BIRT
2 DATE 1863
1 FAMC @F2@
2 PEDI adopted
0 @F1@ FAM
1 HUSB @I2@
1 WIFE @I1@
1 CHIL @I5@
1 CHIL @I6@
0 @F2@ FAM
1 HUSB @I3@
1 WIFE @I1@
1 CHIL @I7@
1 CHIL @I9@
0 @F3@ FAM
1 HUSB @I2@
1 WIFE @I4@
1 CHIL @I8@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    expect(report.counts.parallelFamilies).toBe(0);
  });

  it("flags a child with two birth families, naming both couples", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Tone /Novak/
1 SEX M
1 FAMC @F1@
1 FAMC @F2@
0 @I2@ INDI
1 NAME Jože /Novak/
1 SEX M
1 FAMS @F1@
0 @I3@ INDI
1 NAME Ana /Kos/
1 SEX F
1 FAMS @F1@
0 @I4@ INDI
1 NAME Janez /Zupan/
1 SEX M
1 FAMS @F2@
0 @F1@ FAM
1 HUSB @I2@
1 WIFE @I3@
1 CHIL @I1@
0 @F2@ FAM
1 HUSB @I4@
1 CHIL @I1@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const issue = report.issues.find((i) => i.category === "multipleParents");
    expect(issue?.id).toBe("@I1@");
    expect(issue?.messageVars?.count).toBe(2);
    expect(issue?.messageVars?.families).toBe("Jože Novak & Ana Kos (@F1@); Janez Zupan (@F2@)");
    expect(report.counts.multipleParents).toBe(1);
  });

  it("leaves an adoptive or foster second family alone", () => {
    // I1's second family is marked PEDI adopted; I5's is named by an ADOP event
    // (the 5.5.1 style, where the FAMC link itself carries no PEDI).
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Tone /Novak/
1 SEX M
1 FAMC @F1@
1 FAMC @F2@
2 PEDI adopted
0 @I5@ INDI
1 NAME Mica /Novak/
1 SEX F
1 ADOP
2 FAMC @F2@
1 FAMC @F1@
1 FAMC @F2@
0 @F1@ FAM
1 CHIL @I1@
1 CHIL @I5@
0 @F2@ FAM
1 CHIL @I1@
1 CHIL @I5@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    expect(report.counts.multipleParents).toBe(0);
  });

  it("flags a second parent family that records no parents, and an empty family record", () => {
    // I1 hangs off a real family (F1) and a leftover one (F2) with nobody in it
    // but him — the shape an import or a merge leaves behind. F3 has no members
    // at all. F4 is a sibling group with unknown parents: legitimate, and I5's
    // only parent family, so it stays quiet.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jure /Bajt/
1 SEX M
1 FAMC @F1@
1 FAMC @F2@
0 @I2@ INDI
1 NAME Ivan /Bajt/
1 SEX M
1 FAMS @F1@
0 @I5@ INDI
1 NAME Mica /Bajt/
1 SEX F
1 FAMC @F4@
0 @I6@ INDI
1 NAME Tone /Bajt/
1 SEX M
1 FAMC @F4@
0 @F1@ FAM
1 HUSB @I2@
1 CHIL @I1@
0 @F2@ FAM
1 CHIL @I1@
1 MARR
2 DATE 22 MAY 1844
0 @F3@ FAM
0 @F4@ FAM
1 CHIL @I5@
1 CHIL @I6@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const found = report.issues.filter((i) => i.category === "parentlessFamily");
    expect(found.map((i) => [i.id, i.messageVars?.fam])).toEqual([
      ["@F3@", undefined], // sorted by subject: the family id before the name
      ["@I1@", "@F2@"],
    ]);
    expect(report.counts.parentlessFamily).toBe(2);
  });

  it("flags a small group linked only to each other, reporting the youngest", () => {
    // The main tree (I1–I4) and a detached couple with a child (I5–I7), whose
    // youngest is the 1930 child. I8 is alone: an orphan, not an island.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jože /Novak/
1 FAMS @F1@
0 @I2@ INDI
1 NAME Ana /Novak/
1 FAMS @F1@
0 @I3@ INDI
1 NAME Tone /Novak/
1 FAMC @F1@
0 @I4@ INDI
1 NAME Mica /Novak/
1 FAMC @F1@
0 @I5@ INDI
1 NAME Franc /Kos/
1 BIRT
2 DATE 1900
1 FAMS @F2@
0 @I6@ INDI
1 NAME Neža /Kos/
1 BIRT
2 DATE 1902
1 FAMS @F2@
0 @I7@ INDI
1 NAME Pavel /Kos/
1 BIRT
2 DATE 1930
1 FAMC @F2@
0 @I8@ INDI
1 NAME Sam /Sam/
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
1 CHIL @I4@
0 @F2@ FAM
1 HUSB @I5@
1 WIFE @I6@
1 CHIL @I7@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const issue = report.issues.find((i) => i.category === "island");
    expect(report.counts.island).toBe(1);
    expect(issue?.id).toBe("@I7@"); // the youngest of the detached three
    expect(issue?.messageVars?.count).toBe(3);
    // The branch's dated events span 1900–1930.
    expect(issue?.messageKey).toBe("tools.validate.issue.islandYears");
    expect(issue?.messageVars?.years).toBe("1900–1930");
    // The lone individual stays an orphan; the main tree is nobody's island.
    expect(report.issues.filter((i) => i.category === "orphan").map((i) => i.id)).toEqual(["@I8@"]);
  });

  it("lists everyone in a person's branch", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 FAMS @F1@
0 @I2@ INDI
1 FAMS @F1@
1 FAMC @F2@
0 @I3@ INDI
1 FAMC @F1@
0 @I4@ INDI
1 FAMS @F2@
0 @I5@ INDI
1 FAMS @F3@
0 @I6@ INDI
1 FAMC @F3@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
0 @F2@ FAM
1 HUSB @I4@
1 CHIL @I2@
0 @F3@ FAM
1 HUSB @I5@
1 CHIL @I6@
0 TRLR`);
    // Through a marriage and up to the wife's father; the other group stays out.
    expect(branchOf(ds, "@I3@").sort()).toEqual(["@I1@", "@I2@", "@I3@", "@I4@"]);
    expect(branchOf(ds, "@I3@")[0]).toBe("@I3@");
    expect(branchOf(ds, "@I6@").sort()).toEqual(["@I5@", "@I6@"]);
    expect(branchOf(ds, "@I99@")).toEqual([]);
  });

  it("leaves the main tree alone, however small the file", () => {
    // One family and nothing else: the only group is the file's tree.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jože /Novak/
1 FAMS @F1@
0 @I2@ INDI
1 NAME Ana /Novak/
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 TRLR`);
    expect(validateDataset(ds, 2026).counts.island).toBe(0);
  });

  /** A couple (`@F<f>@`, husband `@I<n>@`) with `kids` children born from 1950. */
  const family = (f: number, n: number, kids: number): string => {
    const ids = Array.from({ length: kids + 2 }, (_, i) => `@I${n + i}@`);
    const people = ids.map((id, i) =>
      `0 ${id} INDI\n1 NAME P${n + i} /X/\n` +
      (i < 2 ? `1 FAMS @F${f}@\n` : `1 BIRT\n2 DATE ${1948 + i}\n1 FAMC @F${f}@\n`));
    const fam = `0 @F${f}@ FAM\n1 HUSB ${ids[0]}\n1 WIFE ${ids[1]}\n` + ids.slice(2).map((id) => `1 CHIL ${id}\n`).join("");
    return people.join("") + fam;
  };

  it("reports every detached group, however large, on its youngest", () => {
    // Main tree of 14 (I1–I14), a detached branch of 11 (I101–I111) and a
    // stray group of 3 (I201–I203) — largest first.
    const ds = dataset(`0 HEAD\n1 CHAR UTF-8\n${family(1, 1, 12)}${family(2, 101, 9)}${family(3, 201, 1)}0 TRLR`);
    const report = validateDataset(ds, 2026);
    const found = report.issues.filter((i) => i.category === "island");
    expect(found.map((i) => [i.id, i.severity, i.messageVars?.count, i.messageVars?.years])).toEqual([
      ["@I111@", "warning", 11, "1950–1958"],
      ["@I203@", "warning", 3, "1950"],
    ]);
    // A branch with no dated event says so by leaving the years out.
    const undated = dataset(`0 HEAD\n1 CHAR UTF-8\n${family(1, 1, 12)}0 @I301@ INDI\n1 FAMS @F9@\n0 @I302@ INDI\n1 FAMC @F9@\n0 @F9@ FAM\n1 HUSB @I301@\n1 CHIL @I302@\n0 TRLR`);
    const bare = validateDataset(undated, 2026).issues.find((i) => i.category === "island");
    expect(bare?.messageKey).toBe("tools.validate.issue.island");
    expect(bare?.messageVars?.years).toBeUndefined();
  });

  it("lists detached branches largest first, whatever their names", () => {
    // By name the 3-person group (P203) would come before the 11-person one (P311).
    const ds = dataset(`0 HEAD\n1 CHAR UTF-8\n${family(1, 1, 12)}${family(3, 201, 1)}${family(2, 301, 9)}0 TRLR`);
    const found = validateDataset(ds, 2026).issues.filter((i) => i.category === "island");
    expect(found.map((i) => [i.id, i.messageVars?.count])).toEqual([["@I311@", 11], ["@I203@", 3]]);
  });

  it("takes the start person's group as the main tree", () => {
    // The start person sits in the 3-person group, so the 14-person tree is
    // the one reported and the small group is not.
    const ds = dataset(`0 HEAD\n1 CHAR UTF-8\n${family(1, 1, 12)}${family(3, 201, 1)}0 TRLR`);
    const report = validateDataset(ds, 2026, "@I201@");
    expect(report.issues.filter((i) => i.category === "island").map((i) => i.id)).toEqual(["@I14@"]);
    // A start person not in the file falls back to the largest group.
    expect(validateDataset(ds, 2026, "@I999@").counts.island).toBe(1);
  });

  it("detects broken and non-reciprocal family links", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Eva /Horvat/
1 SEX F
1 FAMC @F9@
0 @F1@ FAM
1 CHIL @I7@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const broken = report.issues.filter((i) => i.category === "brokenLink");
    // I1 points at a family that doesn't exist (@F9@);
    // F1 lists a child that doesn't exist (@I7@).
    expect(broken.length).toBeGreaterThanOrEqual(2);
    expect(report.counts.brokenLink).toBe(broken.length);
  });

  it("detects a pedigree loop (a person who is their own ancestor)", () => {
    // I1 is a child of F2 (parent I2); I2 is a child of F1 (parent I1).
    // So each is their own grandparent — a FAMC cycle.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMS @F1@
1 FAMC @F2@
0 @I2@ INDI
1 NAME Bo /Novak/
1 SEX M
1 FAMS @F2@
1 FAMC @F1@
0 @F1@ FAM
1 WIFE @I1@
1 CHIL @I2@
0 @F2@ FAM
1 HUSB @I2@
1 CHIL @I1@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const loop = report.issues.filter((i) => i.category === "pedigreeLoop");
    expect(loop.map((i) => i.id).sort()).toEqual(["@I1@", "@I2@"]);
    expect(loop.every((i) => i.severity === "error")).toBe(true);
    expect(report.counts.pedigreeLoop).toBe(2);
  });

  it("does not flag a normal acyclic pedigree as a loop", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Child /Novak/
1 SEX M
1 FAMC @F1@
0 @I2@ INDI
1 NAME Father /Novak/
1 SEX M
1 FAMS @F1@
0 @I3@ INDI
1 NAME Mother /Novak/
1 SEX F
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I2@
1 WIFE @I3@
1 CHIL @I1@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    expect(report.counts.pedigreeLoop).toBe(0);
  });

  it("flags sex/role contradictions (female husband, male wife)", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMS @F1@
0 @I2@ INDI
1 NAME Bo /Novak/
1 SEX M
1 FAMS @F1@
0 @I3@ INDI
1 NAME Cita /Kos/
1 SEX U
1 FAMS @F2@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 @F2@ FAM
1 HUSB @I3@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const conflicts = report.issues.filter((i) => i.category === "roleSexConflict");
    // I1 is a female husband; I2 is a male wife; I3 (SEX U) is not flagged.
    expect(conflicts.map((i) => i.id).sort()).toEqual(["@I1@", "@I2@"]);
    expect(conflicts.every((i) => i.severity === "error")).toBe(true);
    expect(report.counts.roleSexConflict).toBe(2);
  });

  it("does not flag a genuine same-sex couple as a sex/role conflict", () => {
    // Two men — one fills the HUSB slot, one the WIFE slot (the standard way to
    // store a same-sex marriage in GEDCOM). This is not a contradiction.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX M
1 FAMS @F1@
0 @I2@ INDI
1 NAME Bo /Novak/
1 SEX M
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    expect(report.counts.roleSexConflict).toBe(0);
  });

  it("flags two different people crammed into one spouse slot", () => {
    // Two HUSB lines: the builder keeps only the last (@I2@), so @I1@ is hidden.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX M
1 FAMS @F1@
0 @I2@ INDI
1 NAME Bo /Novak/
1 SEX M
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 HUSB @I2@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    const hidden = report.issues.filter((i) => i.category === "multiSpouseSlot");
    expect(hidden).toHaveLength(1);
    expect(report.counts.multiSpouseSlot).toBe(1);
    // Names the shown (last) and hidden (earlier) partner.
    expect(hidden[0].messageVars?.shown).toContain("Bo");
    expect(hidden[0].messageVars?.hidden).toContain("Ana");
  });

  it("does not flag a repeated identical spouse pointer as a hidden partner", () => {
    // Same xref twice in HUSB — a redundant line, not two people.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX M
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 HUSB @I1@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    expect(report.counts.multiSpouseSlot).toBe(0);
  });

  it("reports a clean file as having no issues", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jan /Kos/
1 SEX M
1 BIRT
2 DATE 1950
1 FAMS @F1@
0 @I2@ INDI
1 NAME Mojca /Kos/
1 SEX F
1 BIRT
2 DATE 1952
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 TRLR`);
    const report = validateDataset(ds, 2026);
    expect(report.issues).toHaveLength(0);
  });
});

describe("validateStructure", () => {
  it("knows every tag GEDCOM 5.5.1, 5.5.5 and 7.0 define", () => {
    // The specifications' own tag lists (CONT/CONC included, though folded).
    const v551 = "ABBR ADDR ADR1 ADR2 ADR3 ADOP AFN AGE AGNC ALIA ANCE ANCI ANUL ASSO AUTH BAPL BAPM BARM BASM BIRT BLES BLOB BURI CALN CAST CAUS CENS CHAN CHAR CHIL CHR CHRA CITY CONC CONF CONL CONT COPR CORP CREM CTRY DATA DATE DEAT DESC DESI DEST DIV DIVF DSCR EDUC EMAIL EMIG ENDL ENGA EVEN FACT FAM FAMC FAMF FAMS FAX FCOM FILE FONE FORM GEDC GIVN GRAD HEAD HUSB IDNO IMMI INDI LANG LATI LONG MAP MARB MARC MARL MARR MARS MEDI NAME NATI NATU NCHI NICK NMR NOTE NPFX NSFX OBJE OCCU ORDI ORDN PAGE PEDI PHON PLAC POST PROB PROP PUBL QUAY REFN RELA RELI REPO RESI RESN RETI RFN RIN ROLE ROMN SEX SLGC SLGS SOUR SPFX SSN STAE STAT SUBM SUBN SURN TEMP TEXT TIME TITL TRLR TYPE VERS WIFE WILL WWW";
    const v70 = "ABBR ADDR ADOP ADR1 ADR2 ADR3 AGE AGNC ALIA ANCI ANUL ASSO AUTH BAPL BAPM BARM BASM BIRT BLES BURI CALN CAST CAUS CENS CHAN CHIL CHR CHRA CITY CONF CONL CONT COPR CORP CREA CREM CROP CTRY DATA DATE DEAT DESI DEST DIV DIVF DSCR EDUC EMAIL EMIG ENDL ENGA EVEN EXID FACT FAM FAMC FAMS FAX FCOM FILE FORM GEDC GIVN GRAD HEAD HEIGHT HUSB IDNO IMMI INDI INIL LANG LATI LEFT LONG MAP MARB MARC MARL MARR MARS MEDI MIME NAME NATI NATU NCHI NICK NMR NO NOTE NPFX NSFX OBJE OCCU ORDN PAGE PEDI PHON PHRASE PLAC POST PROB PROP PUBL QUAY REFN RELI REPO RESI RESN RETI ROLE SCHMA SDATE SEX SLGC SLGS SNOTE SOUR SPFX SSN STAE STAT SUBM SURN TAG TEMP TEXT TIME TITL TOP TRAN TRLR TYPE UID VERS WIDTH WIFE WILL WWW";
    const missing = [...new Set(`${v551} ${v70}`.split(" "))].filter((tag) => !KNOWN_TAGS.has(tag));
    expect(missing).toEqual([]);
  });

  it("draws no unknown-tag finding for TEMP, MIME or ALIA", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 ALIA @I1@
1 BAPL
2 TEMP SLAKE
1 NOTE <p>Hi</p>
2 MIME text/html
0 TRLR`);
    expect(validateStructure(ds).issues.filter((i) => i.category === "unknownTag")).toEqual([]);
  });

  it("flags an unknown standard tag but allows vendor (_) tags", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 ZZZZ something
1 _CUSTOM ok
0 TRLR`);
    const report = validateStructure(ds);
    const unknown = report.issues.filter((i) => i.category === "unknownTag");
    expect(unknown).toHaveLength(1);
    expect(unknown[0].messageVars?.tag).toBe("ZZZZ");
    expect(unknown[0].recordId).toBe("@I1@");
    expect(unknown[0].recordTag).toBe("INDI");
  });

  it("does not flag standard-looking tags nested under a vendor (_) subtree", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @L0@ _LABL
1 TITL Important
1 COLR red
0 TRLR`);
    const unknown = validateStructure(ds).issues.filter((i) => i.category === "unknownTag");
    expect(unknown).toHaveLength(0);
  });

  it("catalogues only outermost custom (_) tags, skipping the whole subtree below", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 _RACE White
0 @I2@ INDI
1 NAME Bo /Novak/
1 _RACE White
0 @TF1@ _STF
1 _NKY KeyName
1 _TAG CEME
0 @L0@ _LABL
1 COLR red
0 TRLR`);
    const report = validateStructure(ds);
    const custom = report.issues.filter((i) => i.category === "customTag");
    const byTag = Object.fromEntries(custom.map((i) => [i.messageVars?.tag, i.messageVars?.count]));
    // Only the outermost _ tags: nested _NKY/_TAG (under _STF) and COLR (under
    // _LABL) are part of the skipped subtree, so neither custom nor unknown.
    expect(byTag).toEqual({ _RACE: 2, _STF: 1, _LABL: 1 });
    expect(custom.every((i) => i.severity === "info")).toBe(true);
    expect(report.issues.filter((i) => i.category === "unknownTag")).toHaveLength(0);
  });

  it("classifies vendor tags the registry knows, keeping unknown ones generic", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 _UID ABC-123
1 _TOTALLY_MADE_UP x
0 TRLR`);
    const custom = validateStructure(ds).issues.filter((i) => i.category === "customTag");
    const known = custom.find((i) => i.messageVars?.tag === "_UID");
    const generic = custom.find((i) => i.messageVars?.tag === "_TOTALLY_MADE_UP");
    expect(known?.messageKey).toBe("tools.validate.struct.issue.customTagKnown");
    expect(known?.messageVars).toMatchObject({ software: "multiple programs" });
    expect(known?.messageVars?.meaningEn).toBeTruthy();
    expect(known?.messageVars?.meaningSl).toBeTruthy();
    expect(generic?.messageKey).toBe("tools.validate.struct.issue.customTag");
  });

  it("classifies bare tags declared by the file's own _STF source-template fields", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @TF35@ _STF
1 _NKY SourceTemplate_KeyName_MicrofilmRollNumber
1 _TAG ROLN
0 @S1@ SOUR
1 TITL Census 1910
1 ROLN 12345
1 BOGUS x
0 TRLR`);
    const report = validateStructure(ds);
    const roln = report.issues.find((i) => i.messageVars?.tag === "ROLN");
    expect(roln?.category).toBe("customTag");
    expect(roln?.messageKey).toBe("tools.validate.struct.issue.customTagBare");
    expect(roln?.messageVars).toMatchObject({ software: "MacFamilyTree" });
    expect(roln?.messageVars?.meaningEn).toBe("source-template field (microfilm roll number)");
    // An undeclared bare tag is still unknown.
    const bogus = report.issues.find((i) => i.messageVars?.tag === "BOGUS");
    expect(bogus?.category).toBe("unknownTag");
  });

  it("folds a MacFamilyTree SECG second given name into the parsed given when it's extra", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Sonja //
2 GIVN Sonja
2 SECG Lidija
0 @I2@ INDI
1 NAME Milan Ivan /Miklič/
2 GIVN Milan
2 SECG Ivan
0 TRLR
`);
    // Extra second given is folded in; a restated one isn't duplicated.
    expect(ds.individuals.get("@I1@")!.names[0].given).toBe("Sonja Lidija");
    expect(ds.individuals.get("@I2@")!.names[0].given).toBe("Milan Ivan");
  });

  it("classifies MacFamilyTree's bare vendor tags as the program's own, in no GEDCOM version", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
2 SECG Teresa
1 RACE White
1 MISE WWII
0 @S1@ SOUR
1 PERI Kranjski zvon, Dec 1934
0 TRLR
`);
    const report = validateStructure(ds);
    expect(report.issues.filter((i) => i.category === "unknownTag")).toHaveLength(0);
    const custom = report.issues.filter((i) => i.category === "customTag");
    expect(custom.map((i) => i.sample).sort()).toEqual(["MISE", "PERI", "RACE", "SECG"]);
    // Named for their program, but a deviation in every version.
    expect(custom.every((i) => i.severity === "warning" && i.messageKey === "tools.validate.struct.issue.customTagBare")).toBe(true);
    expect(custom[0].messageVars).toMatchObject({ software: "MacFamilyTree" });
  });

  it("tells a valid extension from one standing in for a standard structure", () => {
    const ds = dataset(`0 HEAD
1 GEDC
2 VERS 7.0
0 @I1@ INDI
1 _UID 1234
1 _UPD 1 JAN 2020
0 TRLR
`);
    const custom = validateStructure(ds).issues.filter((i) => i.category === "customTag");
    const uid = custom.find((i) => i.sample === "_UID")!;
    expect(uid).toMatchObject({ severity: "warning", messageKey: "tools.validate.struct.issue.customTagStandard", standardForm: true });
    // An extension 7.0 has nothing for is valid: an inventory line.
    expect(custom.find((i) => i.sample === "_UPD")).toMatchObject({ severity: "info", messageKey: "tools.validate.struct.issue.customTagKnown" });
  });

  it("recognizes CORP (7.0), and EDTN (5.5-EL source edition) as a program's own tag", () => {
    const ds = dataset(`0 HEAD
1 SOUR App
2 CORP Vendor Inc
0 @S1@ SOUR
1 EDTN 2nd
0 TRLR`);
    const unknown = validateStructure(ds).issues.filter((i) => i.category === "unknownTag");
    expect(unknown).toHaveLength(0);
  });

  it("clears vendor FROM/TO line-tags via the vendor-subtree rule, not a whitelist", () => {
    // MacFamilyTree writes a stored date range as FROM/TO line-tags inside its
    // private _STO record; suppressed because the subtree is vendor-defined.
    const inVendor = dataset(`0 HEAD
1 CHAR UTF-8
0 @8211043@ _STO
1 FROM 1789
1 TO 1823
0 TRLR`);
    expect(validateStructure(inVendor).issues.filter((i) => i.category === "unknownTag")).toHaveLength(0);
    // But FROM/TO as stray line-tags in a standard context are still flagged.
    const standard = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 FROM 1789
0 TRLR`);
    const flagged = validateStructure(standard).issues.filter((i) => i.category === "unknownTag");
    expect(flagged.map((i) => i.messageVars?.tag)).toContain("FROM");
  });

  it("carries the record tag so non-INDI records can be identified, not linked", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @S1@ SOUR
1 ZZZZ x
0 TRLR`);
    const unknown = validateStructure(ds).issues.filter((i) => i.category === "unknownTag");
    expect(unknown).toHaveLength(1);
    expect(unknown[0].recordId).toBe("@S1@");
    expect(unknown[0].recordTag).toBe("SOUR");
  });

  it("does not flag standard tags like DATE.TIME", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 CHAN
2 DATE 1 JAN 2020
3 TIME 12:30:00
0 TRLR`);
    const unknown = validateStructure(ds).issues.filter((i) => i.category === "unknownTag");
    expect(unknown).toHaveLength(0);
  });

  it("does not flag the GEDCOM 7 multimedia-link CROP region", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 OBJE @O1@
2 CROP
3 TOP 1187
3 LEFT 1138
3 HEIGHT 233
3 WIDTH 412
0 @O1@ OBJE
1 FILE group.jpg
2 FORM image/jpeg
0 TRLR`);
    const unknown = validateStructure(ds).issues.filter((i) => i.category === "unknownTag");
    expect(unknown).toHaveLength(0);
  });

  it("counts repeated unknown tags into a single de-duplicated issue", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 ZZZZ a
1 ZZZZ b
0 TRLR`);
    const unknown = validateStructure(ds).issues.filter((i) => i.category === "unknownTag");
    expect(unknown).toHaveLength(1);
    expect(unknown[0].messageVars?.count).toBe(2);
  });

  it("flags an unparseable date but not real or placeholder dates", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE notadate
1 DEAT
2 DATE 12 MAR 1949
1 EVEN
2 DATE __.__.____
0 TRLR`);
    const bad = validateStructure(ds).issues.filter((i) => i.category === "badDate");
    expect(bad).toHaveLength(1);
    expect(bad[0].sample).toBe("notadate");
    expect(bad[0].recordId).toBe("@I1@");
    // Tooltip shows the actual problematic line, reconstructed from the node.
    expect(bad[0].tooltip).toBe("2 DATE notadate");
    // "notadate" can't be safely repaired, so it isn't marked fixable.
    expect(bad[0].fix).toBeUndefined();
  });

  it("reports a day its month does not have, apart from unparseable dates", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 31 FEB 1850
1 DEAT
2 DATE 29 FEB 1848
0 TRLR`);
    const report = validateStructure(ds);
    expect(report.counts.badDate).toBe(0);
    const bad = report.issues.filter((i) => i.category === "impossibleDate");
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ sample: "31 FEB 1850", recordId: "@I1@", tooltip: "2 DATE 31 FEB 1850" });
    expect(bad[0].fix).toBeUndefined();
  });

  it("reports a range that ends before it starts, and a two-digit year", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE BET 1860 AND 1850
1 RESI
2 DATE FROM MAR 1850 TO JAN 1850
1 OCCU
2 DATE BET 1850 AND 1860
1 DEAT
2 DATE 5 MAR 88
0 TRLR`);
    const report = validateStructure(ds);
    expect(report.issues.filter((i) => i.category === "reversedRange").map((i) => i.sample)).toEqual([
      "BET 1860 AND 1850",
      "FROM MAR 1850 TO JAN 1850",
    ]);
    expect(report.issues.filter((i) => i.category === "shortYear").map((i) => i.sample)).toEqual(["5 MAR 88"]);
  });

  /** Every DATE value in the file, depth-first. */
  const dateValues = (ds: Dataset): string[] => {
    const out: string[] = [];
    const walk = (n: GedNode) => {
      if (n.tag === "DATE" && n.value) out.push(n.value);
      n.children.forEach(walk);
    };
    ds.records.forEach(walk);
    return out;
  };

  const STYLE_FIXTURE = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 5 MAR 1850
1 BAPM
2 DATE 06 MAR 1850
1 CHR
2 DATE 7 March 1850
1 DEAT
2 DATE 5.3.1910
1 BURI
2 DATE okoli 1910
1 RESI
2 DATE 05/06/1890
1 CHAN
2 DATE 01.02.2024
0 @I2@ INDI
1 BIRT
2 DATE 1 JAN 1900
1 DEAT
2 DATE 2 FEB 1950
0 TRLR`;

  it("reports non-standard dates with their fix, and ambiguous ones without", () => {
    const report = validateStructure(dataset(STYLE_FIXTURE));
    const nonStandard = report.issues.filter((i) => i.category === "nonStandardDate");
    // Padding and month spelling are not a format; a change stamp is the program's own.
    expect(nonStandard.map((i) => [i.sample, i.fix])).toEqual([
      ["5.3.1910", "5 MAR 1910"],
      ["okoli 1910", "ABT 1910"],
    ]);
    expect(nonStandard[0]).toMatchObject({ severity: "warning", tooltip: "2 DATE 5.3.1910 → 5 MAR 1910" });
    // A slashed date whose day and month could swap is the user's to settle.
    const ambiguous = report.issues.filter((i) => i.category === "ambiguousDate");
    expect(ambiguous.map((i) => i.sample)).toEqual(["05/06/1890"]);
    expect(ambiguous[0].fix).toBeUndefined();
    // Measured against the format chosen in Settings when there is one.
    const numeric = validateStructure(dataset(STYLE_FIXTURE), { date: "DD.MM.YYYY" }).issues.filter(
      (i) => i.category === "nonStandardDate",
    );
    expect(numeric.map((i) => i.sample)).toContain("5 MAR 1850");
    expect(numeric.map((i) => i.sample)).not.toContain("5.3.1910");
  });

  it("fixes the non-standard dates that have one reading, in one pass or one at a time", () => {
    const ds = dataset(STYLE_FIXTURE);
    const one = fixNonStandardDates(ds, undefined, { id: "@I1@", sample: "okoli 1910" });
    expect(one).toHaveLength(1);
    expect(dateValues(ds)).toContain("ABT 1910");
    expect(dateValues(ds)).toContain("5.3.1910");
    fixNonStandardDates(ds);
    const values = dateValues(ds);
    expect(values).toContain("5 MAR 1910");
    // Ambiguous, and the change stamp, are left as they were.
    expect(values).toContain("05/06/1890");
    expect(values).toContain("01.02.2024");
    expect(validateStructure(ds).counts.nonStandardDate).toBe(0);
  });

  it("holds a _DATE to the same form as a DATE: reported, and fixed by the same passes", () => {
    // A media record's date is kept as `_DATE` (the standard has none there),
    // so a date moved off `DATE` must not drop out of the date checks.
    const ds = dataset(`0 HEAD
1 GEDC
2 VERS 7.0
0 @I1@ INDI
1 BIRT
2 DATE 5 MAR 1850
1 DEAT
2 DATE 2 FEB 1910
0 @O1@ OBJE
1 FILE a.jpg
2 FORM image/jpeg
1 _DATE 5.3.1910
0 @O2@ OBJE
1 FILE b.jpg
2 FORM image/jpeg
1 _DATE spomladi nekoč
0 TRLR`);
    const report = validateStructure(ds);
    expect(report.issues.filter((i) => i.category === "nonStandardDate").map((i) => [i.recordId, i.sample, i.fix]))
      .toEqual([["@O1@", "5.3.1910", "5 MAR 1910"]]);
    expect(report.issues.filter((i) => i.category === "badDate").map((i) => [i.recordId, i.sample]))
      .toEqual([["@O2@", "spomladi nekoč"]]);
    // Still listed among the file's extension tags.
    expect(report.issues.some((i) => i.category === "customTag" && i.sample === "_DATE")).toBe(true);
    fixNonStandardDates(ds);
    const media = ds.records.filter((r) => r.tag === "OBJE").map((r) => r.children.find((c) => c.tag === "_DATE")?.value);
    expect(media).toEqual(["5 MAR 1910", "spomladi nekoč"]);
    expect(validateStructure(ds).counts.nonStandardDate).toBe(0);
  });

  it("does not flag a date that names its calendar or its era", () => {
    // These are valid dates the standard defines; reporting them as broken sent
    // the user hunting for damage in correct data.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE @#DJULIAN@ 14 JAN 1700
1 BAPM
2 DATE @#DHEBREW@ 5 TSH 5760
1 EVEN
2 DATE JULIAN 3 FEB 1701
1 DEAT
2 DATE 44 BCE
0 TRLR`);
    expect(validateStructure(ds).counts.badDate).toBe(0);
  });

  it("marks a repairable date fixable and previews the result in the file's format", () => {
    // File's dominant style is "D MMM YYYY", so the previewed fix uses it.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 12 MAR 1949
1 DEAT
2 DATE 26. 6. 1912
0 TRLR`);
    const bad = validateStructure(ds).issues.filter((i) => i.category === "badDate");
    expect(bad).toHaveLength(1);
    expect(bad[0].fix).toBe("26 JUN 1912");
    expect(bad[0].tooltip).toBe("2 DATE 26. 6. 1912 → 26 JUN 1912");
  });

  it("folds in parser warnings: a line whose level skips its parent", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
3 NAME orphaned level
0 TRLR`);
    const report = validateStructure(ds);
    expect(report.counts.level).toBeGreaterThan(0);
    expect(report.issues.some((i) => i.category === "level" && i.line != null)).toBe(true);
  });

  it("is clean for a well-formed file", () => {
    // Well-formed down to the header 5.5.1 requires (SOUR, SUBM, GEDC.FORM).
    const ds = dataset(`0 HEAD
1 SOUR TEST
1 SUBM @U1@
1 GEDC
2 VERS 5.5.1
2 FORM LINEAGE-LINKED
1 CHAR UTF-8
0 @U1@ SUBM
1 NAME Tester
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
1 BIRT
2 DATE 1900
0 TRLR`);
    expect(validateStructure(ds).issues).toHaveLength(0);
  });

  it("flags pointers to records that don't exist, but not calendar escapes", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 NOTE @N9@
1 BIRT
2 DATE @#DJULIAN@ 4 MAR 1799
2 SOUR @S1@
1 ASSO @I7@
0 @S1@ SOUR
1 TITL Krstna knjiga
0 TRLR`);
    const dangling = validateStructure(ds).issues.filter((i) => i.category === "danglingXref");
    const byXref = Object.fromEntries(dangling.map((i) => [i.messageVars?.xref, i.messageVars?.tag]));
    // @S1@ resolves; the DATE calendar escape is not a pointer.
    expect(byXref).toEqual({ "@N9@": "NOTE", "@I7@": "ASSO" });
    expect(dangling.every((i) => i.severity === "error")).toBe(true);
    expect(dangling[0].recordId).toBe("@I1@");
  });

  it("surfaces a duplicate record xref (detected at load) as its own category", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
0 @I1@ INDI
1 NAME Bo /Kos/
0 TRLR`);
    expect(ds.warnings.some((w) => w.kind === "structure" && w.message.startsWith("Duplicate xref @I1@"))).toBe(true);
    const dup = validateStructure(ds).issues.filter((i) => i.category === "duplicateXref");
    expect(dup).toHaveLength(1);
    expect(dup[0].severity).toBe("error");
  });
});

describe("fixDates", () => {
  it("repairs spaced numeric dates but leaves ambiguous ones", () => {
    // A numeric-dominant file → repaired in its own numeric style.
    const numericCtx = dateFixContext(dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 26.6.1912
0 TRLR`));
    expect(proposeDateFix("26. 6. 1912", numericCtx)).toBe("26.6.1912");
    expect(proposeDateFix("31. 3. 1931", numericCtx)).toBe("31.3.1931");
    // A comma year-pair is read as a period and formalized to FROM…TO.
    expect(proposeDateFix("1951, 1960", numericCtx)).toBe("FROM 1951 TO 1960");
    expect(proposeDateFix("1957, 1960", numericCtx)).toBe("FROM 1957 TO 1960");
    // …but only when it's two plausible, ascending years.
    expect(proposeDateFix("1960, 1951", numericCtx)).toBeUndefined();
    expect(proposeDateFix("1951, 1951", numericCtx)).toBeUndefined();
    // Already-parseable values are never touched.
    expect(proposeDateFix("26.6.1912", numericCtx)).toBeUndefined();
    expect(proposeDateFix("12 MAR 1949", numericCtx)).toBeUndefined();
  });

  it("reads a qualifier over text as unparseable, and repairs the ones it can", () => {
    const ctx = dateFixContext(dataset(`0 HEAD
1 CHAR UTF-8
0 TRLR`));
    // A qualifier word does not make a date of what follows it.
    expect(isUnparseable("pred vojno")).toBe(true);
    expect(isUnparseable("ABT 1835 - 1840")).toBe(true);
    // A date phrase in parentheses is GEDCOM's own, and a placeholder is deliberate.
    expect(isUnparseable("(pred vojno)")).toBe(false);
    expect(isUnparseable("__.__.____")).toBe(false);
    expect(isUnparseable("BEF 1850")).toBe(false);
    // "About" a span of years: the span is the date.
    expect(proposeDateFix("ABT 1835 - 1840", ctx)).toBe("BET 1835 AND 1840");
    expect(proposeDateFix("okoli 1835-1840", ctx)).toBe("BET 1835 AND 1840");
    expect(proposeDateFix("ABT 1840 - 1835", ctx)).toBeUndefined();
    // "Before the war" has no date in it to restate.
    expect(proposeDateFix("pred vojno", ctx)).toBeUndefined();
    // A spaced numeric under a qualifier is repaired like a bare one.
    expect(proposeDateFix("pred 5. 3. 1850", ctx)).toBe("BEF 5 MAR 1850");
  });

  it("keeps a dual year when it restates a date", () => {
    const words = dateFixContext(dataset(`0 HEAD
1 CHAR UTF-8
0 TRLR`)).profile;
    expect(formatGedDate(parseDate("15 FEB 1699/00"), words)).toBe("15 FEB 1699/00");
    expect(formatGedDate(parseDate("ABT 1850/51"), words)).toBe("ABT 1850/51");
    // A slashed year-first date is not a dual year.
    expect(formatGedDate(parseDate("1850/06/05"), words)).toBe("5 JUN 1850");
  });

  it("re-renders a repaired date in the file's month-word format", () => {
    // The file's dominant style is "D MMM YYYY" → the repair matches it.
    const ctx = dateFixContext(dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 26 JUN 1912
1 DEAT
2 DATE 6 APR 1975
0 TRLR`));
    expect(proposeDateFix("31. 3. 1931", ctx)).toBe("31 MAR 1931");
    expect(proposeDateFix("6. 4. 1975", ctx)).toBe("6 APR 1975");
  });

  it("repairs comma'd month-word dates, whose month word leaves nothing to guess", () => {
    const ctx = dateFixContext(dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE 26 JUN 1912
1 DEAT
2 DATE 6 APR 1975
0 TRLR`));
    // US written form, in a day-first file: the month word pins the month, so
    // the day/year are unambiguous and the result is re-rendered day-first.
    expect(proposeDateFix("Apr 12, 1979", ctx)).toBe("12 APR 1979");
    expect(proposeDateFix("Dec 27, 1975", ctx)).toBe("27 DEC 1975");
    expect(proposeDateFix("Apr. 12, 1979", ctx)).toBe("12 APR 1979");
    expect(proposeDateFix("12 Apr, 1979", ctx)).toBe("12 APR 1979");
    expect(proposeDateFix("Sep, 1979", ctx)).toBe("SEP 1979");
    // Dropping a comma must not invent a date out of free text.
    expect(proposeDateFix("1979, Ljubljana", ctx)).toBeUndefined();
    expect(proposeDateFix("spring, 1979", ctx)).toBeUndefined();
  });

  it("detects month-first (US) order and swaps month/day in the suggestion", () => {
    // File writes month-word dates month-first (JAN 26 1990) → MDY.
    const ctx = dateFixContext(dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 DATE JAN 26 1990
1 DEAT
2 DATE FEB 3 1995
0 TRLR`));
    // 6. 4. 1975 read as M.D.Y → June 4 (not April 6 as the EU test above gets).
    expect(proposeDateFix("6. 4. 1975", ctx)).toBe("4 JUN 1975");
  });

  it("rewrites fixable DATE values in place across record types and undoes cleanly", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Boris /Trampuž/
1 BIRT
2 DATE 26 JUN 1912
1 DEAT
2 DATE 26. 6. 1912
0 @O1@ OBJE
1 FILE photo.jpg
1 DATE 31. 3. 1931
1 NOTE 1951, 1960
0 TRLR`);
    expect(countFixableDates(ds)).toBe(2);

    const patches = fixDates(ds);
    // One INDI patch, one OBJE ("record") patch.
    expect(patches.map((p) => p.type).sort()).toEqual(["individual", "record"]);
    // The repaired dates now parse, so the structural check no longer flags them.
    expect(validateStructure(ds).counts.badDate).toBe(0);
    // The repaired death date is rendered in the file's month-word style.
    expect(ds.individuals.get("@I1@")?.events.find((e) => e.tag === "DEAT")?.date?.raw).toBe("26 JUN 1912");

    expect(countFixableDates(ds)).toBe(0);
  });

  it("repairs only the date a single row names", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Boris /Trampuž/
1 BIRT
2 DATE 26 JUN 1912
1 DEAT
2 DATE 26. 6. 1980
1 RESI
2 DATE 3. 4. 1950
0 TRLR`);
    expect(countFixableDates(ds)).toBe(2);
    // A row carries the record and the offending value as the check displays it.
    expect(fixDates(ds, { id: "@I1@", sample: "26. 6. 1980" })).toHaveLength(1);
    const events = ds.individuals.get("@I1@")!.events;
    expect(events.find((e) => e.tag === "DEAT")?.date?.raw).toBe("26 JUN 1980");
    // The other bad date waits for its own row.
    expect(events.find((e) => e.tag === "RESI")?.date?.raw).toBe("3. 4. 1950");
    expect(countFixableDates(ds)).toBe(1);
  });
});

describe("fixBrokenLinks", () => {
  it("removes dangling and non-reciprocal pointers, leaving a clean file", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Eva /Horvat/
1 SEX F
1 FAMC @F9@
1 FAMS @F1@
0 @I2@ INDI
1 NAME Bo /Horvat/
1 SEX M
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I2@
1 WIFE @I1@
1 CHIL @I7@
0 @F2@ FAM
1 HUSB @I9@
0 TRLR`);
    // Before: I1 FAMC→missing @F9@; F1 CHIL→missing @I7@; F2 HUSB→missing @I9@.
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(3);

    const patches = fixBrokenLinks(ds);
    // I1 (dropped FAMC), F1 (dropped CHIL), F2 (dropped HUSB) each changed once.
    expect(patches.length).toBe(3);

    const after = validateDataset(ds, 2026);
    expect(after.counts.brokenLink).toBe(0);

    // The valid reciprocal F1 ↔ I1/I2 link is untouched.
    expect(ds.individuals.get("@I1@")!.spouseOf).toContain("@F1@");
    expect(ds.families.get("@F1@")!.children).toHaveLength(0);
  });

  it("returns no patches when there is nothing to fix", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jan /Kos/
1 SEX M
0 TRLR`);
    expect(fixBrokenLinks(ds)).toHaveLength(0);
  });

  it("scoped to one pointer, repairs that finding and leaves the others", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Eva /Horvat/
1 SEX F
1 FAMC @F8@
1 FAMC @F9@
0 @F2@ FAM
1 HUSB @I9@
0 TRLR`);
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(3);

    // Only the @F9@ pointer on @I1@ — its sibling @F8@ and the family's dead
    // HUSB are other findings, each with its own row and its own fix button.
    const patches = fixBrokenLinks(ds, { id: "@I1@", target: "@F9@" });
    expect(patches).toHaveLength(1);
    expect(ds.individuals.get("@I1@")!.childOf).toEqual(["@F8@"]);
    expect(ds.families.get("@F2@")!.husband).toBe("@I9@");
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(2);

    // …then the family-side one, named by its own record and target.
    expect(fixBrokenLinks(ds, { id: "@F2@", target: "@I9@" })).toHaveLength(1);
    expect(ds.families.get("@F2@")!.husband).toBeUndefined();
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(1);
  });

  it("scoped to a record, repairs every broken pointer it carries", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Eva /Horvat/
1 SEX F
1 FAMC @F8@
1 FAMS @F9@
0 @F2@ FAM
1 HUSB @I9@
0 TRLR`);
    expect(fixBrokenLinks(ds, { id: "@I1@" })).toHaveLength(1);
    expect(ds.individuals.get("@I1@")!.childOf).toHaveLength(0);
    expect(ds.individuals.get("@I1@")!.spouseOf).toHaveLength(0);
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(1);
  });

  it("removes a broken pointer written with trailing whitespace", () => {
    const ds = dataset("0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Eva /Horvat/\n1 FAMC @F9@ \n0 @F2@ FAM\n1 CHIL @I9@ \n0 TRLR");
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(2);
    expect(fixBrokenLinks(ds)).toHaveLength(2);
    expect(ds.individuals.get("@I1@")!.childOf).toHaveLength(0);
    expect(ds.families.get("@F2@")!.children).toHaveLength(0);
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(0);
  });
});

describe("fixSexFromRole", () => {
  it("sets SEX U from HUSB → M / WIFE → F, leaving recorded sex alone", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Bo /Horvat/
0 @I2@ INDI
1 NAME Eva /Horvat/
0 @I3@ INDI
1 NAME Jan /Kos/
1 SEX M
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 TRLR`);
    // I1 (husband) and I2 (wife) are SEX U; I3 already male and not a spouse.
    expect(countInferableSex(ds)).toBe(2);

    const patches = fixSexFromRole(ds);
    expect(patches.length).toBe(2);
    expect(ds.individuals.get("@I1@")!.sex).toBe("M");
    expect(ds.individuals.get("@I2@")!.sex).toBe("F");
    // Re-running is a no-op once the sexes are filled in.
    expect(fixSexFromRole(ds)).toHaveLength(0);
  });

  it("sets the sex of only the person a single row names", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Bo /Horvat/
0 @I2@ INDI
1 NAME Eva /Horvat/
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 TRLR`);
    expect(fixSexFromRole(ds, "@I2@")).toHaveLength(1);
    expect(ds.individuals.get("@I2@")!.sex).toBe("F");
    // Her husband keeps his unrecorded sex until his own row is clicked.
    expect(ds.individuals.get("@I1@")!.sex).toBe("U");
    expect(countInferableSex(ds)).toBe(1);
  });

  it("leaves a person with conflicting roles (HUSB here, WIFE there) untouched", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ambiguous /Person/
0 @I2@ INDI
1 NAME Other /Person/
1 SEX F
0 @I3@ INDI
1 NAME Third /Person/
1 SEX M
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 @F2@ FAM
1 HUSB @I3@
1 WIFE @I1@
0 TRLR`);
    expect(countInferableSex(ds)).toBe(0);
    expect(fixSexFromRole(ds)).toHaveLength(0);
    expect(ds.individuals.get("@I1@")!.sex).toBe("U");
  });
});

describe("fixSwappedRoles", () => {
  it("puts two spouses holding each other's slots back in their own", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Tanja /Nemec/
1 SEX F
1 FAMS @F1@
0 @I2@ INDI
1 NAME Andrej /Ogris/
1 SEX M
1 FAMS @F1@
0 @I3@ INDI
1 NAME Otrok /Ogris/
1 FAMC @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
0 TRLR`);
    expect(countSwappedRoles(ds)).toBe(1);
    expect(validateDataset(ds, 2026).counts.roleSexConflict).toBe(2);

    const patches = fixSwappedRoles(ds);
    expect(patches).toHaveLength(1);
    expect(patches[0].type).toBe("family");
    const fam = ds.families.get("@F1@")!;
    expect(fam.husband).toBe("@I2@");
    expect(fam.wife).toBe("@I1@");
    // The children ride along untouched, and the finding is gone.
    expect(fam.children).toEqual(["@I3@"]);
    expect(validateDataset(ds, 2026).counts.roleSexConflict).toBe(0);
    // Re-running is a no-op once both spouses sit in their own slot.
    expect(fixSwappedRoles(ds)).toHaveLength(0);
  });

  it("swaps only the family a single row names", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
0 @I2@ INDI
1 NAME Bo /Novak/
1 SEX M
0 @I3@ INDI
1 NAME Cita /Kos/
1 SEX F
0 @I4@ INDI
1 NAME Dan /Kos/
1 SEX M
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 @F2@ FAM
1 HUSB @I3@
1 WIFE @I4@
0 TRLR`);
    expect(countSwappedRoles(ds)).toBe(2);
    // The row's own button names the person it sits on; only their family moves.
    expect(fixSwappedRoles(ds, "@I2@")).toHaveLength(1);
    expect(ds.families.get("@F1@")!.husband).toBe("@I2@");
    expect(ds.families.get("@F2@")!.husband).toBe("@I3@");
    expect(countSwappedRoles(ds)).toBe(1);
  });

  it("leaves a one-sided conflict alone — the sex may be the mistake there", () => {
    // @F1@: a female husband whose partner's sex is unrecorded. @F2@: a female
    // husband with no partner at all. Both are reported, neither is a swap:
    // nothing says whether the role or the SEX is the error.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
0 @I2@ INDI
1 NAME Eva /Novak/
0 @I3@ INDI
1 NAME Ida /Kos/
1 SEX F
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 @F2@ FAM
1 HUSB @I3@
0 TRLR`);
    expect(validateDataset(ds, 2026).counts.roleSexConflict).toBe(2);
    expect(countSwappedRoles(ds)).toBe(0);
    expect(fixSwappedRoles(ds)).toHaveLength(0);
    expect(ds.families.get("@F1@")!.husband).toBe("@I1@");
  });
});

describe("fixDuplicatePointers", () => {
  it("folds a removed twin's qualifiers into the line it keeps", () => {
    const ds = dataset(`0 HEAD
0 @I1@ INDI
1 FAMC @F1@
1 FAMC @F1@
2 PEDI adopted
0 @F1@ FAM
1 CHIL @I1@
2 _FREL Natural
1 CHIL @I1@
2 _FREL Natural
2 _MREL Adopted
0 TRLR`);
    fixDuplicatePointers(ds);
    const out = serializeGedcom(ds.records);
    expect(out).toContain("1 FAMC @F1@\n2 PEDI adopted\n");
    expect(out).toContain("1 CHIL @I1@\n2 _FREL Natural\n2 _MREL Adopted\n0 TRLR");
  });

  it("drops repeated CHIL/FAMS/FAMC lines, keeping one of each", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Bo /Horvat/
1 SEX M
1 FAMS @F1@
1 FAMS @F1@
0 @I2@ INDI
1 NAME Eva /Horvat/
1 SEX F
1 FAMS @F1@
0 @I3@ INDI
1 NAME Maj /Horvat/
1 SEX F
1 FAMC @F1@
1 FAMC @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
1 CHIL @I3@
0 TRLR`);
    // I1 (FAMS twice), I3 (FAMC twice), F1 (CHIL twice) → 3 redundant pointers.
    expect(validateDataset(ds, 2026).counts.duplicatePointer).toBe(3);

    const patches = fixDuplicatePointers(ds);
    expect(patches.length).toBe(3); // I1, I3, F1 each changed once

    const after = validateDataset(ds, 2026);
    expect(after.counts.duplicatePointer).toBe(0);
    // One pointer of each kind survives — the valid links are intact.
    expect(ds.individuals.get("@I1@")!.spouseOf).toEqual(["@F1@"]);
    expect(ds.individuals.get("@I3@")!.childOf).toEqual(["@F1@"]);
    expect(ds.families.get("@F1@")!.children).toEqual(["@I3@"]);
  });

  it("de-duplicates only the record a single row names", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Bo /Horvat/
1 SEX M
1 FAMS @F1@
1 FAMS @F1@
0 @I2@ INDI
1 NAME Eva /Horvat/
1 SEX F
1 FAMS @F1@
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 TRLR`);
    expect(fixDuplicatePointers(ds, "@I1@")).toHaveLength(1);
    expect(ds.individuals.get("@I1@")!.spouseOf).toEqual(["@F1@"]);
    // The other record keeps its duplicate until its own row is clicked.
    expect(validateDataset(ds, 2026).counts.duplicatePointer).toBe(1);
  });

  it("returns no patches when there is nothing to fix", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jan /Kos/
1 SEX M
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
0 TRLR`);
    expect(fixDuplicatePointers(ds)).toHaveLength(0);
  });
});

describe("fixDanglingRefs", () => {
  const FILE = `0 HEAD
1 CHAR UTF-8
1 SUBM @U9@
0 @I1@ INDI
1 NAME Bo /Horvat/
1 SEX M
1 FAMC @F9@
1 ADOP
2 FAMC @F8@
1 BIRT
2 DATE 1900
2 SOUR @S7@
3 PAGE p. 12
1 SOUR @S1@
1 OBJE @O9@
1 _CUSTOM @X9@
0 @S1@ SOUR
1 TITL Parish register
0 TRLR`;

  it("repairs or drops every dangling pointer except the ones the broken-links fix owns", () => {
    const ds = dataset(FILE);
    // @F9@ is the record-level FAMC (a brokenLink finding); the rest are this
    // fix's: the ADOP's nested FAMC, the citation, the media link.
    expect(countDanglingRefs(ds)).toBe(3);
    expect(validateStructure(ds).counts.danglingXref).toBe(4); // …+ HEAD.SUBM

    const patches = fixDanglingRefs(ds);
    expect(patches).toHaveLength(1); // only @I1@ changed

    const indi = ds.individuals.get("@I1@")!;
    const tags = (node: { children: { tag: string; value?: string }[] }) =>
      node.children.map((c) => `${c.tag}${c.value ? ` ${c.value}` : ""}`);
    // The good citation, the record-level FAMC and the vendor subtree stay; the
    // dangling OBJE and the ADOP's FAMC carried nothing, so they are gone.
    expect(tags(indi.raw)).toEqual([
      "NAME Bo /Horvat/", "SEX M", "FAMC @F9@", "ADOP", "BIRT", "SOUR @S1@", "_CUSTOM @X9@",
    ]);
    const birt = indi.raw.children.find((c) => c.tag === "BIRT")!;
    // A 5.5.1 file: the citation of the missing source is a text citation now,
    // its PAGE the text.
    expect(tags(birt)).toEqual(["DATE 1900", "SOUR p. 12"]);
    expect(countDanglingRefs(ds)).toBe(0);
    // Untouched: the family link is still the broken-links fix's to remove.
    expect(indi.childOf).toEqual(["@F9@"]);
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(1);
    // HEAD carries no xref, so its dangling SUBM can't take an undo patch.
    expect(validateStructure(ds).counts.danglingXref).toBe(1);
  });

  it("keeps a dangling REPO link's call number on a repository citation with no record", () => {
    const text = (vers: string) => `0 HEAD
1 GEDC
2 VERS ${vers}
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Bo /Horvat/
1 SOUR @S1@
0 @S1@ SOUR
1 TITL Krstna knjiga
1 REPO @R9@
2 CALN 007548250
3 MEDI microfilm
0 TRLR`;
    // 5.5.1: `REPO` with no value — the standard's repository citation
    // without a record — keeps the archive's call number.
    const ds = dataset(text("5.5.1"));
    const patches = fixDanglingRefs(ds);
    expect(patches.map((p) => p.id)).toEqual(["@S1@"]);
    const repo = ds.records.find((r) => r.xref === "@S1@")!.children.find((c) => c.tag === "REPO")!;
    expect(repo.value).toBeUndefined();
    expect(repo.children.map((c) => `${c.tag} ${c.value}`)).toEqual(["CALN 007548250"]);
    expect(countDanglingRefs(ds)).toBe(0);
    // 7.0 says the same with a pointer to nothing.
    const ds7 = dataset(text("7.0"));
    fixDanglingRefs(ds7);
    expect(ds7.records.find((r) => r.xref === "@S1@")!.children.find((c) => c.tag === "REPO")?.value).toBe("@VOID@");
    expect(countDanglingRefs(ds7)).toBe(0);
    // Nothing non-standard is written in its place.
    expect(ds.records.find((r) => r.xref === "@S1@")!.children.some((c) => c.tag === "FILN")).toBe(false);
  });

  it("drops a dangling REPO link that carries no call number", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @S1@ SOUR
1 TITL Krstna knjiga
1 REPO @R9@
0 TRLR`);
    fixDanglingRefs(ds);
    expect(ds.records.find((r) => r.xref === "@S1@")!.children.some((c) => c.tag === "REPO")).toBe(false);
  });

  it("drops only the one missing xref a single row names", () => {
    const ds = dataset(FILE);
    // The row names its record and the missing xref it points at — the record's
    // other dangling pointers stay until their own rows are clicked.
    expect(fixDanglingRefs(ds, { id: "@I1@", xref: "@O9@" })).toHaveLength(1);
    expect(countDanglingRefs(ds)).toBe(2);
    const indi = ds.individuals.get("@I1@")!;
    expect(indi.raw.children.some((c) => c.tag === "OBJE")).toBe(false);
    expect(indi.raw.children.some((c) => c.tag === "ADOP")).toBe(true);
  });

  it("returns no patches when every pointer resolves", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jan /Kos/
1 SOUR @S1@
0 @S1@ SOUR
1 TITL Parish register
0 TRLR`);
    expect(countDanglingRefs(ds)).toBe(0);
    expect(fixDanglingRefs(ds)).toHaveLength(0);
  });

  it("leaves GEDCOM 7's @VOID@ null pointer alone, wherever it stands", () => {
    const ds = dataset(`0 HEAD
1 GEDC
2 VERS 7.0
0 @I1@ INDI
1 NAME Bo /Horvat/
1 FAMC @VOID@
1 ASSO @VOID@
2 PHRASE Godfather Janez
2 ROLE GODP
1 BIRT
2 SOUR @void@
3 PAGE p. 12
0 @F1@ FAM
1 HUSB @VOID@
1 WIFE @I2@
1 CHIL @VOID@
0 @I2@ INDI
1 NAME Ana /Kos/
1 FAMS @F1@
0 TRLR`);
    const before = serializeGedcom(ds.records);
    expect(validateStructure(ds).counts.danglingXref ?? 0).toBe(0);
    expect(countDanglingRefs(ds)).toBe(0);
    expect(fixDanglingRefs(ds)).toHaveLength(0);
    // Not a family link either: nothing for the broken-links fix to prune.
    expect(ds.individuals.get("@I1@")!.childOf).toEqual([]);
    expect(ds.families.get("@F1@")!.husband).toBeUndefined();
    expect(ds.families.get("@F1@")!.children).toEqual([]);
    expect(validateDataset(ds, 2026).counts.brokenLink ?? 0).toBe(0);
    expect(fixBrokenLinks(ds)).toHaveLength(0);
    expect(serializeGedcom(ds.records)).toBe(before);
  });
});

describe("findDuplicates", () => {
  it("surfaces a near-identical person pair without matching anyone to themselves", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 SEX M
1 BIRT
2 DATE 12 JAN 1850
2 PLAC Ljubljana
0 @I2@ INDI
1 NAME Janez /Novak/
1 SEX M
1 BIRT
2 DATE 12 JAN 1850
2 PLAC Ljubljana
0 @I3@ INDI
1 NAME Francka /Zupan/
1 SEX F
1 BIRT
2 DATE 3 MAR 1888
0 TRLR`);
    const pairs = findDuplicates(ds);
    expect(pairs).toHaveLength(1);
    const [pair] = pairs;
    expect([pair.aId, pair.bId].sort()).toEqual(["@I1@", "@I2@"]);
    expect(pair.aId).not.toBe(pair.bId);
    expect(pair.score).toBeGreaterThanOrEqual(70);
  });

  it("reports monotonic progress over the individuals scanned", () => {
    // Enough individuals to cross the progress interval (256) at least twice.
    const people = Array.from({ length: 600 }, (_, i) =>
      `0 @I${i + 1}@ INDI\n1 NAME Oseba${i} /Priimek${i}/\n1 SEX M\n1 BIRT\n2 DATE ${1800 + (i % 100)}`,
    ).join("\n");
    const ds = dataset(`0 HEAD\n1 CHAR UTF-8\n${people}\n0 TRLR`);
    const calls: Array<[number, number]> = [];
    findDuplicates(ds, undefined, undefined, (done, total) => calls.push([done, total]));
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const [done, total] of calls) {
      expect(total).toBe(600);
      expect(done).toBeGreaterThan(0);
      expect(done).toBeLessThanOrEqual(total);
    }
    const dones = calls.map(([done]) => done);
    expect([...dones].sort((a, b) => a - b)).toEqual(dones);
  });

  it("does not flag cousins with the same surname, town and era but different parents", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Margaret Frances /Sustarich/
1 SEX F
1 BIRT
2 DATE 9 JUL 1904
2 PLAC Calumet,,Houghton,Michigan,United States
1 FAMC @F1@
0 @I2@ INDI
1 NAME Agnes Rose /Sustarich/
1 SEX F
1 BIRT
2 DATE 14 FEB 1903
2 PLAC Calumet,,Houghton,Michigan,United States
1 FAMC @F2@
0 @I3@ INDI
1 NAME Jacob Jack /Sustarich/
1 SEX M
0 @I4@ INDI
1 NAME Margaret /Butala/
1 SEX F
0 @I5@ INDI
1 NAME John /Sustarich/
1 SEX M
0 @I6@ INDI
1 NAME Annie /Sedlar/
1 SEX F
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I1@
0 @F2@ FAM
1 HUSB @I5@
1 WIFE @I6@
1 CHIL @I2@
0 TRLR`);
    expect(findDuplicates(ds).some((p) => [p.aId, p.bId].includes("@I1@"))).toBe(false);
  });

  it("does not flag two siblings (shared parents, born different years)", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 SEX M
1 BIRT
2 DATE 12 JAN 1850
2 PLAC Ljubljana
1 FAMC @F1@
0 @I2@ INDI
1 NAME Jozef /Novak/
1 SEX M
1 BIRT
2 DATE 3 MAR 1853
2 PLAC Ljubljana
1 FAMC @F1@
0 @I3@ INDI
1 NAME Anton /Novak/
1 SEX M
0 @I4@ INDI
1 NAME Marija /Kovac/
1 SEX F
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I1@
1 CHIL @I2@
0 TRLR`);
    expect(findDuplicates(ds)).toHaveLength(0);
  });

  // Anka/Alenka spell ≈ 0.90 alike — above the general 0.85 line — and an ABT
  // date dodges the exact-year veto; within one family that is two sisters.
  const sisters = (given2: string, date2: string) => dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Alenka /Pavlin/
1 SEX F
1 BIRT
2 DATE ABT 1 AUG 1962
2 PLAC Naklo
1 FAMC @F1@
0 @I2@ INDI
1 NAME ${given2} /Pavlin/
1 SEX F
1 BIRT
2 DATE ${date2}
2 PLAC Naklo
1 FAMC @F1@
0 @I3@ INDI
1 NAME Metod /Pavlin/
1 SEX M
1 FAMS @F1@
0 @I4@ INDI
1 NAME Ivana /Ravnik/
1 SEX F
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I1@
1 CHIL @I2@
0 TRLR`);

  it("does not flag siblings whose different given names merely spell alike", () => {
    expect(findDuplicates(sisters("Anka", "3 SEP 1963"))).toHaveLength(0);
  });

  it("still flags a child entered twice in one family under the same name", () => {
    expect(findDuplicates(sisters("Alenka", "1 AUG 1962"))).toHaveLength(1);
  });

  it("does not flag twins (shared parents, same birth year, different given names)", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Anton /Rogelj/
1 SEX M
1 BIRT
2 DATE 2 JUN 1888
2 PLAC Žablje,Kranj,Slovenia
1 FAMC @F1@
0 @I2@ INDI
1 NAME Alojz /Rogelj/
1 SEX M
1 BIRT
2 DATE 2 JUN 1888
2 PLAC Žablje,Kranj,Slovenia
1 FAMC @F1@
0 @I3@ INDI
1 NAME Valentin /Rogelj/
1 SEX M
0 @I4@ INDI
1 NAME Jera /Vrtnik/
1 SEX F
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I1@
1 CHIL @I2@
0 TRLR`);
    expect(findDuplicates(ds)).toHaveLength(0);
  });

  it("does not flag twins whose names are spelled alike (Marija / Marijana)", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Vončina/
1 SEX F
1 BIRT
2 DATE 3 FEB 1832
1 FAMC @F1@
0 @I2@ INDI
1 NAME Marijana /Vončina/
1 SEX F
1 BIRT
2 DATE 3 FEB 1832
1 FAMC @F1@
0 @I3@ INDI
1 NAME Jakob /Vončina/
1 SEX M
0 @F1@ FAM
1 HUSB @I3@
1 CHIL @I1@
1 CHIL @I2@
0 TRLR`);
    expect(findDuplicates(ds)).toHaveLength(0);
  });

  it("does not flag same-named cousins whose fathers differ, even with both mothers named Marija", () => {
    // The classic dense-cluster false positive: same name, same birth year
    // (different months), fathers Anton vs Jakob (similarity 0.600 — the old
    // single 0.6 threshold called that an *agreement*), and the ubiquitous
    // mother given name agreeing on both sides. The father conflict must veto;
    // the cheap mother agreement must not rescue the pair.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Sattler/
1 SEX F
1 BIRT
2 DATE 16 JUN 1903
1 FAMC @F1@
0 @I2@ INDI
1 NAME Marija /Sattler/
1 SEX F
1 BIRT
2 DATE 25 SEP 1903
1 FAMC @F2@
0 @I3@ INDI
1 NAME Anton /Sattler/
1 SEX M
0 @I4@ INDI
1 NAME Marija /Horvat/
1 SEX F
0 @I5@ INDI
1 NAME Jakob /Sattler/
1 SEX M
0 @I6@ INDI
1 NAME Marija /Zupan/
1 SEX F
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I1@
0 @F2@ FAM
1 HUSB @I5@
1 WIFE @I6@
1 CHIL @I2@
0 TRLR`);
    expect(findDuplicates(ds)).toHaveLength(0);
  });

  it("still flags a same-day pair whose mother is recorded under a cross-language variant", () => {
    // Two copies of one christening entry (identical exact birth day) with the
    // mother written Gertrud in one and Jera in the other (the same name in
    // the German vs Slovene register). The parent vetoes must not fire on a
    // day-identical pair.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Rihtaršič/
1 SEX M
1 BIRT
2 DATE 18 OCT 1869
1 FAMC @F1@
0 @I2@ INDI
1 NAME Janez /Rihtaršič/
1 SEX M
1 BIRT
2 DATE 18 OCT 1869
1 FAMC @F2@
0 @I3@ INDI
1 NAME Jakob /Rihtaršič/
1 SEX M
0 @I4@ INDI
1 NAME Gertrud /Kos/
1 SEX F
0 @I5@ INDI
1 NAME Jakob /Rihtaršič/
1 SEX M
0 @I6@ INDI
1 NAME Jera /Kos/
1 SEX F
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I1@
0 @F2@ FAM
1 HUSB @I5@
1 WIFE @I6@
1 CHIL @I2@
0 TRLR`);
    const pairs = findDuplicates(ds);
    expect(pairs.some((p) => [p.aId, p.bId].sort().join("|") === "@I1@|@I2@")).toBe(true);
  });

  it("still flags a same-day pair whose father is recorded under a cross-language variant", () => {
    // Same christening entry, father written Georg vs Jurij (similarity 0.47,
    // deep in the conflict band) — the same-exact-birth-day escape must
    // pre-empt the father veto.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Marija /Potokar/
1 SEX F
1 BIRT
2 DATE 14 NOV 1843
1 FAMC @F1@
0 @I2@ INDI
1 NAME Marija /Potokar/
1 SEX F
1 BIRT
2 DATE 14 NOV 1843
1 FAMC @F2@
0 @I3@ INDI
1 NAME Georg /Potokar/
1 SEX M
0 @I4@ INDI
1 NAME Jurij /Potokar/
1 SEX M
0 @F1@ FAM
1 HUSB @I3@
1 CHIL @I1@
0 @F2@ FAM
1 HUSB @I4@
1 CHIL @I2@
0 TRLR`);
    const pairs = findDuplicates(ds);
    expect(pairs.some((p) => [p.aId, p.bId].sort().join("|") === "@I1@|@I2@")).toBe(true);
  });

  it("does not flag different given names sharing only a surname and era", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Franjo /Troha/
1 SEX M
1 BIRT
2 DATE ABT 1880
0 @I2@ INDI
1 NAME Jakov /Troha/
1 SEX M
1 BIRT
2 DATE 30 APR 1879
2 PLAC Stara Sušica,Primorje-Gorski Kotar,Croatia
0 TRLR`);
    expect(findDuplicates(ds).some((p) => [p.aId, p.bId].includes("@I1@"))).toBe(false);
  });

  it("does not flag a namesake child (same name and parents, born after a dead sibling)", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 SEX M
1 BIRT
2 DATE 12 JAN 1850
1 DEAT
2 DATE 1852
1 FAMC @F1@
0 @I2@ INDI
1 NAME Janez /Novak/
1 SEX M
1 BIRT
2 DATE 4 MAY 1853
1 FAMC @F1@
0 @I3@ INDI
1 NAME Anton /Novak/
1 SEX M
0 @I4@ INDI
1 NAME Marija /Kovac/
1 SEX F
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I1@
1 CHIL @I2@
0 TRLR`);
    expect(findDuplicates(ds)).toHaveLength(0);
  });

  it("still flags a true duplicate that shares parents and birth year", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 SEX M
1 BIRT
2 DATE 12 JAN 1850
1 FAMC @F1@
0 @I2@ INDI
1 NAME Janez /Novak/
1 SEX M
1 BIRT
2 DATE 12 JAN 1850
1 FAMC @F1@
0 @I3@ INDI
1 NAME Anton /Novak/
1 SEX M
0 @I4@ INDI
1 NAME Marija /Kovac/
1 SEX F
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I1@
1 CHIL @I2@
0 TRLR`);
    const pairs = findDuplicates(ds);
    expect(pairs).toHaveLength(1);
    expect([pairs[0].aId, pairs[0].bId].sort()).toEqual(["@I1@", "@I2@"]);
  });
});

describe("mediaUsedBy", () => {
  it("carries each citing record's crop region for the shared photo", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 OBJE @O1@
2 CROP
3 TOP 10
3 LEFT 20
3 HEIGHT 100
3 WIDTH 80
0 @I2@ INDI
1 NAME Bo /Novak/
1 OBJE @O1@
2 CROP
3 TOP 200
3 LEFT 300
3 HEIGHT 120
3 WIDTH 90
0 @I3@ INDI
1 NAME Cita /Novak/
1 OBJE @O1@
0 @O1@ OBJE
1 FILE group.jpg
0 TRLR`);
    const uses = mediaUsedBy(ds, "@O1@");
    const byId = new Map(uses.map((u) => [u.persons[0].id, u.crop]));
    expect(byId.get("@I1@")).toEqual({ top: 10, left: 20, height: 100, width: 80 });
    expect(byId.get("@I2@")).toEqual({ top: 200, left: 300, height: 120, width: 90 });
    // A reference without a CROP carries no region.
    expect(byId.get("@I3@")).toBeUndefined();
    // Each use names its record, so the viewer can write that region back.
    expect(uses.map((u) => u.record).sort()).toEqual(["@I1@", "@I2@", "@I3@"]);
  });

  it("says which events a page image is cited on, and nothing for a record-level link", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jakob /Renka/
1 BAPM
2 DATE 1801
2 SOUR @S1@
3 OBJE @O1@
1 BURI
2 OBJE @O1@
0 @I2@ INDI
1 NAME Marija /Renka/
1 OBJE @O1@
0 @S1@ SOUR
1 TITL Krstna knjiga
0 @O1@ OBJE
1 FILE 6802215.jpg
0 TRLR`);
    const uses = mediaUsedBy(ds, "@O1@");
    const byId = new Map(uses.map((u) => [u.persons[0].id, u.eventTags]));
    expect(byId.get("@I1@")).toEqual(["BAPM", "BURI"]);
    expect(byId.get("@I2@")).toBeUndefined();
  });
});

describe("buildSourceTree", () => {
  it("lists a book's citer once when a page under it already names them", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 BIRT
2 SOUR @S1@
3 PAGE 42
2 OBJE @O1@
0 @I2@ INDI
1 NAME Ana /Novak/
1 SOUR @S1@
0 @S1@ SOUR
1 TITL Krstna knjiga
1 OBJE @O1@
0 @O1@ OBJE
1 FILE https://example.org/scan.jpg?pg=42
1 TITL Stran 42
0 TRLR`);
    const src = buildSourceTree(ds).repos.flatMap((r) => r.sources).find((s) => s.xref === "@S1@")!;
    expect(src.usedBy.map((u) => u.persons[0].id).sort()).toEqual(["@I1@", "@I2@"]);
    // Janez is under page 42 already; only Ana, who cites the book alone, stays beneath it.
    expect(usesBeyondMedia(src).map((u) => u.persons[0].id)).toEqual(["@I2@"]);
    // Read once per entry: every render of the open row asks again.
    expect(usesBeyondMedia(src)).toBe(usesBeyondMedia(src));
  });

  it("nests REPO → SOUR → OBJE and tracks the records that cite them", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 BIRT
2 DATE 1850
2 SOUR @S1@
3 OBJE @O1@
0 @R1@ REPO
1 NAME Nadškofijski arhiv
1 WWW https://example.org
0 @S1@ SOUR
1 TITL Krstna knjiga
1 REPO @R1@
1 OBJE @O1@
0 @O1@ OBJE
1 FILE https://example.org/scan.jpg
1 TITL Stran 42
0 @S2@ SOUR
1 TITL Brez hrambe
0 TRLR`);
    const tree = buildSourceTree(ds);
    expect(tree.repoCount).toBe(1);
    expect(tree.sourceCount).toBe(2);

    const repo = tree.repos.find((r) => r.xref === "@R1@");
    expect(repo?.name).toBe("Nadškofijski arhiv");
    expect(repo?.sources).toHaveLength(1);

    const src = repo!.sources[0];
    expect(src.title).toBe("Krstna knjiga");
    expect(src.usedBy.map((u) => u.persons.map((p) => p.id))).toEqual([["@I1@"]]);
    expect(src.media[0].url).toBe("https://example.org/scan.jpg");
    expect(src.media[0].usedBy.map((u) => u.persons.map((p) => p.id))).toEqual([["@I1@"]]);

    // A source with no REPO falls into the synthetic "no repository" bucket.
    const noRepo = tree.repos.find((r) => r.xref === undefined);
    expect(noRepo?.sources.map((s) => s.xref)).toEqual(["@S2@"]);
  });

  it("names a TITL-less source from PERI and lists every field in the tooltip", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 DEAT
2 SOUR @S1@
0 @S1@ SOUR
1 _STE @T37@
1 PERI Gorenjski glas, 28 Jan 1970
1 DATE 28 Jan 1970
1 REPO @R1@
0 @R1@ REPO
1 NAME dLib.si
0 TRLR`);
    const src = buildSourceTree(ds).repos.flatMap((r) => r.sources).find((s) => s.xref === "@S1@")!;
    // Falls back to PERI when there is no TITL/ABBR (no longer the bare xref).
    expect(src.title).toBe("Gorenjski glas, 28 Jan 1970");
    // Tooltip carries the descriptive fields; structural tags (REPO, _STE) are omitted.
    expect(src.tooltip).toBe("PERI: Gorenjski glas, 28 Jan 1970\nDATE: 28 Jan 1970");
  });
});

describe("buildPlaceTree", () => {
  it("arranges places country-first and groups no-country places under Unspecified", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Kos/
1 BIRT
2 PLAC Šentvid 23, Ljubljana, Slovenija
0 @I2@ INDI
1 NAME Bo /Kos/
1 BIRT
2 PLAC Kranj
0 TRLR`);
    const tree = buildPlaceTree(ds);
    expect(tree.distinctCount).toBe(2);
    expect(tree.totalUses).toBe(2);

    const si = tree.roots.find((r) => r.name === "Slovenija");
    expect(si?.children.map((c) => c.name)).toEqual(["Ljubljana"]);
    const lj = si!.children[0];
    // The locality stays a jurisdiction level of its own and the house hangs
    // off it, spelled in full — so a file that numbers houses in the place
    // value still browses by settlement.
    expect(lj.children.map((c) => c.name)).toEqual(["Šentvid"]);
    expect(lj.children[0].children.map((c) => c.name)).toEqual(["Šentvid 23"]);
    expect(lj.children[0].children[0].isAddress).toBe(true);

    const unspecified = tree.roots.find((r) => r.name === UNSPECIFIED);
    expect(unspecified?.children.map((c) => c.name)).toEqual(["Kranj"]);
    expect(unspecified?.children[0].uses.map((u) => u.persons.map((p) => p.id))).toEqual([["@I2@"]]);
  });

  it("sorts house numbers numerically, not lexicographically", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A /X/
1 RESI
2 PLAC Vas 10, Kranj, Slovenija
0 @I2@ INDI
1 NAME B /X/
1 RESI
2 PLAC Vas 2, Kranj, Slovenija
0 TRLR`);
    const tree = buildPlaceTree(ds);
    // House numbers stay combined with the locality ("Vas 2" / "Vas 10") under
    // the locality's own node; the numeric-aware collator must still order them
    // 2 before 10, not lexically.
    const kranj = tree.roots
      .find((r) => r.name === "Slovenija")!
      .children.find((c) => c.name === "Kranj")!;
    expect(kranj.children.map((c) => c.name)).toEqual(["Vas"]);
    expect(kranj.children[0].children.map((c) => c.name)).toEqual(["Vas 2", "Vas 10"]);
  });

  it("buckets a standalone ADDR (no PLAC) under Unspecified place", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Kos/
1 RESI
2 ADDR Trg Brolo 11, p.p. 114
0 TRLR`);
    const tree = buildPlaceTree(ds);
    const bucket = tree.roots.find((r) => r.name === UNSPECIFIED_PLACE);
    expect(bucket).toBeTruthy();
    const brolo = bucket!.children.find((c) => c.name === "Trg Brolo");
    expect(brolo).toBeTruthy();
    expect(brolo!.count).toBe(1);
    // The standalone address still counts toward the totals.
    expect(tree.totalUses).toBe(1);
    // A real PLAC place must not land in the address bucket.
    expect(tree.roots.some((r) => r.name === UNSPECIFIED)).toBe(false);
  });

  it("nests an event's ADDR as a level beneath its place", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Kos/
1 RESI
2 PLAC Kranj, Slovenija
2 ADDR Kidričeva 38, Kranj
0 TRLR`);
    const tree = buildPlaceTree(ds);
    const si = tree.roots.find((r) => r.name === "Slovenija");
    const kranj = si!.children.find((c) => c.name === "Kranj");
    const addr = kranj!.children.find((c) => c.name === "Kidričeva 38");
    expect(addr).toBeTruthy();
    expect(addr!.uses.map((u) => u.persons.map((p) => p.id))).toEqual([["@I1@"]]);
  });

  it("reports each path's coordinate, taking the prevailing one where they disagree", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Kos/
1 BIRT
2 PLAC Kranj, Slovenija
3 MAP
4 LATI N46.23887
4 LONG E14.35561
1 DEAT
2 PLAC Bled, Slovenija
0 @I2@ INDI
1 NAME Bo /Kos/
1 BIRT
2 PLAC Kranj, Slovenija
3 MAP
4 LATI N46.23887
4 LONG E14.35561
0 @I3@ INDI
1 NAME Cita /Kos/
1 BIRT
2 PLAC Kranj, Slovenija
3 MAP
4 LATI N46.9
4 LONG E14.9
0 TRLR`);
    const si = buildPlaceTree(ds).roots.find((r) => r.name === "Slovenija")!;
    const kranj = si.children.find((c) => c.name === "Kranj")!;
    // Two records agree, one disagrees: both spots are reported, majority first.
    expect(kranj.coords).toEqual([
      { coord: { lat: 46.23887, lon: 14.35561 }, n: 2 },
      { coord: { lat: 46.9, lon: 14.9 }, n: 1 },
    ]);
    // A place the file never geocoded reports none, and neither does the
    // country level above it: a coordinate belongs to the path that wrote it.
    expect(si.children.find((c) => c.name === "Bled")!.coords).toBeUndefined();
    expect(si.coords).toBeUndefined();
  });

  it("counts a rounding variant as the same spot, not a disagreement", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Kos/
1 BIRT
2 PLAC Kranj, Slovenija
3 MAP
4 LATI N46.23887
4 LONG E14.35561
0 @I2@ INDI
1 NAME Bo /Kos/
1 BIRT
2 PLAC Kranj, Slovenija
3 MAP
4 LATI N46.2389
4 LONG E14.3556
0 TRLR`);
    const kranj = buildPlaceTree(ds)
      .roots.find((r) => r.name === "Slovenija")!
      .children.find((c) => c.name === "Kranj")!;
    // ~4 m apart: one spot, and its count is both mentions — otherwise every
    // re-geocode would raise a false "the file disagrees with itself" flag.
    expect(kranj.coords).toEqual([{ coord: { lat: 46.23887, lon: 14.35561 }, n: 2 }]);
  });
});

describe("collectLocalMediaFiles", () => {
  it("collects inline and shared local files, skips URLs, links usages", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 OBJE
2 FILE photos/ana.jpg
1 OBJE @O1@
0 @I2@ INDI
1 NAME Bo /Novak/
1 OBJE @O1@
1 OBJE
2 FILE https://example.com/web.jpg
0 @O1@ OBJE
1 FILE shared/bo.jpg
1 TITL Portrait
0 TRLR`);
    const files = collectLocalMediaFiles(ds);
    const byFile = new Map(files.map((f) => [f.file, f]));
    // The inline file and the shared file are both collected; the URL is skipped.
    expect([...byFile.keys()].sort()).toEqual(["photos/ana.jpg", "shared/bo.jpg"]);
    // The shared file is referenced by both individuals, with its title kept.
    const shared = byFile.get("shared/bo.jpg")!;
    expect(shared.title).toBe("Portrait");
    expect(shared.usedBy.flatMap((u) => u.persons.map((p) => p.id)).sort()).toEqual(["@I1@", "@I2@"]);
  });

  it("skips a labelled URL where the link trails a caption", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Uršula /Sajovic/
1 OBJE @O1@
0 @O1@ OBJE
1 FILE #018 - https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03164/?pg=18
0 TRLR`);
    expect(collectLocalMediaFiles(ds)).toEqual([]);
  });

  it("reports a shared record cited by no individual, with no usages", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @O1@ OBJE
1 FILE orphan.jpg
0 TRLR`);
    const files = collectLocalMediaFiles(ds);
    expect(files).toHaveLength(1);
    expect(files[0].file).toBe("orphan.jpg");
    expect(files[0].usedBy).toEqual([]);
  });
});

describe("bulkNormalize source coverage", () => {
  const flatSource = [
    "0 @S1@ SOUR",
    "1 TITL Mrliška knjiga - Deaths (Umrli) 1896-1911 - Ravna Gora",
    "1 AGNC Arhiv",
    "1 PLAC Ravna Gora",
    "1 DATE 1896-1911",
  ].join("\n");
  const standardSource = [
    "0 @S2@ SOUR",
    "1 TITL Krstna knjiga Kranj",
    "1 DATA",
    "2 EVEN BIRT",
    "3 DATE FROM 1800 TO 1850",
    "3 PLAC Kranj",
  ].join("\n");
  const gedcom = (body: string) => `0 HEAD\n1 CHAR UTF-8\n${body}\n0 TRLR`;

  it("restates a flat outlier in a standard-majority file (and back with an override)", () => {
    // Two standard sources against one flat: the flat one is the outlier.
    const { dataset: out, report } = bulkNormalize(
      dataset(gedcom(`${flatSource}\n${standardSource}\n${standardSource.replace(/@S2@/, "@S3@")}`)),
    );
    const text = serializeGedcom(out.records);
    expect(report.coverageReshaped).toBe(1);
    expect(text).toMatch(/1 DATA\n2 EVEN DEAT\n3 DATE FROM 1896 TO 1911\n3 PLAC Ravna Gora\n2 AGNC Arhiv/);
    expect(text).not.toMatch(/@S1@ SOUR\n1 TITL [^\n]*\n1 AGNC/);

    // The reverse: an override to vendor flattens the standard records.
    const back = bulkNormalize(dataset(gedcom(standardSource)), undefined, { sourceCoverage: "vendor" });
    const flat = serializeGedcom(back.dataset.records);
    expect(back.report.coverageReshaped).toBe(1);
    expect(flat).toContain("1 PLAC Kranj");
    expect(flat).toContain("1 DATE 1800-1850");
    expect(flat).not.toContain("1 DATA");
  });

  it("keeps a source whose register type it cannot read", () => {
    const untyped = ["0 @S1@ SOUR", "1 TITL Kronika kraja", "1 PLAC Kranj", "1 DATE 1900"].join("\n");
    const { dataset: out, report } = bulkNormalize(dataset(gedcom(untyped)), undefined, {
      sourceCoverage: "standard",
    });
    expect(report.coverageReshaped).toBe(0);
    expect(serializeGedcom(out.records)).toContain("1 PLAC Kranj");
  });

  it("restates a cemetery index as burial coverage", () => {
    const grave = [
      "0 @S1@ SOUR",
      "1 TITL Pokopališče Predoslje - Geneanet Cemeteries",
      "1 PLAC Predoslje, Kranj, Slovenia",
    ].join("\n");
    const { dataset: out, report } = bulkNormalize(dataset(gedcom(grave)), undefined, {
      sourceCoverage: "standard",
    });
    expect(report.coverageReshaped).toBe(1);
    expect(serializeGedcom(out.records)).toMatch(/1 DATA\n2 EVEN BURI\n3 PLAC Predoslje, Kranj, Slovenia/);
  });

  it("folds FILN into an existing repository link's CALN on the way to standard", () => {
    const withRepo = [
      "0 @S1@ SOUR",
      "1 TITL Poročna knjiga Kranj",
      "1 PLAC Kranj",
      "1 DATE 1850-1900",
      "1 FILN 04406",
      "1 REPO @R1@",
      "0 @R1@ REPO",
      "1 NAME NŠAL",
    ].join("\n");
    const { dataset: out } = bulkNormalize(dataset(gedcom(withRepo)), undefined, { sourceCoverage: "standard" });
    const text = serializeGedcom(out.records);
    expect(text).toMatch(/1 REPO @R1@\n2 CALN 04406/);
    expect(text).not.toContain("1 FILN");
    expect(text).toMatch(/2 EVEN MARR\n3 DATE FROM 1850 TO 1900/);
  });
});

describe("bulkNormalize place separator", () => {
  // Three commas without a space against one with: the file's own habit is the
  // packed form, so an override is the only way to get comma + space.
  const packed = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 BIRT
2 PLAC Spodnja Besnica,Kranj,Slovenija
1 DEAT
2 PLAC Kranj, Slovenija
0 TRLR`;
  const placesOf = (ds: ReturnType<typeof dataset>) => {
    const out: string[] = [];
    for (const i of ds.individuals.values()) {
      for (const ev of i.raw.children) {
        for (const c of ev.children) if (c.tag === "PLAC" && c.value) out.push(c.value);
      }
    }
    return out;
  };

  // This file has no ADDR lines, so its layout is the pass-through
  // "plain-structured": its places are left verbatim unless the reader has
  // chosen a comma form.
  it("leaves a pass-through layout alone with no override", () => {
    const { dataset: out } = bulkNormalize(dataset(packed));
    expect(placesOf(out)).toEqual(["Spodnja Besnica,Kranj,Slovenija", "Kranj, Slovenija"]);
  });

  // Trailing and doubled spaces are invisible on screen, so rewriting them on
  // one's own file only buys a diff of thousands of lines nobody can read.
  it("leaves place whitespace exactly as the file wrote it", () => {
    const spaced = [
      "0 HEAD",
      "1 CHAR UTF-8",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 RESI",
      "2 DATE 1949",
      "2 PLAC United States, , , , ", // the trailing space is the point of this test
      "0 TRLR",
    ].join("\n");
    const { dataset: out } = bulkNormalize(dataset(spaced));
    expect(placesOf(out)).toEqual(["United States, , , , "]);
  });

  it("respells even a pass-through layout when the reader chooses one", () => {
    const { dataset: out } = bulkNormalize(dataset(packed), undefined, { placeSeparator: "comma-space" });
    expect(placesOf(out)).toEqual(["Spodnja Besnica, Kranj, Slovenija", "Kranj, Slovenija"]);
    const tight = bulkNormalize(dataset(packed), undefined, { placeSeparator: "comma" });
    expect(placesOf(tight.dataset)).toEqual(["Spodnja Besnica,Kranj,Slovenija", "Kranj,Slovenija"]);
  });

  it("writes the chosen form in a structured file, against its own majority", () => {
    const structured = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 BIRT
2 PLAC Spodnja Besnica,Kranj,Slovenija
2 ADDR Spodnja Besnica 12
1 DEAT
2 PLAC Kranj,Kranj,Slovenija
2 ADDR Kidričeva 38
0 TRLR`;
    const { dataset: out } = bulkNormalize(dataset(structured), undefined, { placeSeparator: "comma-space" });
    expect(placesOf(out)).toEqual(["Spodnja Besnica, Kranj, Slovenija", "Kranj, Kranj, Slovenija"]);
  });

  // A FORM-pinned place is held back from layout reshaping (its comma parts
  // must keep aligning with the FORM labels), but respelling moves whitespace
  // only — so the chosen comma form has to reach it too, or a file that writes
  // FORM on every place (Ancestral Quest, MacFamilyTree) converts nothing.
  const pinned = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
1 BIRT
2 PLAC Spodnja Besnica,Kranj,Slovenija
3 FORM Place,Upravna Enota,Country
2 ADDR Spodnja Besnica 12
0 TRLR`;

  it("respells a FORM-pinned place without reshaping its layout", () => {
    const { dataset: out, report } = bulkNormalize(dataset(pinned), undefined, { placeSeparator: "comma-space" });
    const birt = out.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "BIRT")!;
    const plac = birt.children.find((c) => c.tag === "PLAC")!;
    expect(plac.value).toBe("Spodnja Besnica, Kranj, Slovenija");
    // The schema still labels the same three parts in the same order — it is
    // respelled with them, so the two lines don't disagree about the comma
    // form — and the ADDR was not folded into the PLAC the way an unpinned
    // structured place would be.
    expect(plac.children.find((c) => c.tag === "FORM")?.value).toBe("Place, Upravna Enota, Country");
    expect(plac.value!.split(",")).toHaveLength(3);
    expect(birt.children.find((c) => c.tag === "ADDR")?.value).toBe("Spodnja Besnica 12");
    expect(report.placesReshaped).toBe(1);
  });

  it("still leaves a FORM-pinned place alone when no comma form is chosen", () => {
    const { dataset: out, report } = bulkNormalize(dataset(pinned));
    expect(placesOf(out)).toEqual(["Spodnja Besnica,Kranj,Slovenija"]);
    expect(report.placesReshaped).toBe(0);
  });

  // Sources are excluded from reshaping so an archive's own address is never
  // rewritten; the comma form is a whole-file convention and still applies.
  it("respells a place on a source record too", () => {
    const withSource = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Janez /Novak/
0 @S1@ SOUR
1 TITL Krstna knjiga
1 DATA
2 EVEN BIRT
3 PLAC Spodnja Besnica,Kranj,Slovenija
0 TRLR`;
    const { dataset: out } = bulkNormalize(dataset(withSource), undefined, { placeSeparator: "comma-space" });
    const sour = out.records.find((r) => r.tag === "SOUR")!;
    const plac = sour.children.find((c) => c.tag === "DATA")!.children[0].children[0];
    expect(plac.value).toBe("Spodnja Besnica, Kranj, Slovenija");
  });
});

// Normalizing one's own file re-renders its layout; it must never rewrite which
// place a record names. Both cases below did exactly that, and the report
// presented the move as a reshape.
describe("bulkNormalize never renames a place", () => {
  const placesOf = (ds: ReturnType<typeof dataset>) => {
    const out: string[] = [];
    for (const i of ds.individuals.values()) {
      for (const ev of i.raw.children) {
        for (const c of ev.children) if (c.tag === "PLAC" && c.value) out.push(c.value);
      }
    }
    return out;
  };

  it("leaves two same-named villages where they are, however their houses are numbered", () => {
    const bregs = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Breg ob Savi,Kranj,Slovenia
2 ADDR Breg 21
0 @I2@ INDI
1 BIRT
2 PLAC Breg ob Kokri,Preddvor,Slovenia
2 ADDR Breg 12 (pd Boštek)
0 TRLR`;
    const { dataset: out, report } = bulkNormalize(dataset(bregs));
    expect(placesOf(out)).toEqual(["Breg ob Savi,Kranj,Slovenia", "Breg ob Kokri,Preddvor,Slovenia"]);
    expect(report.placesReshaped).toBe(0);
  });

  it("does not double a country the file writes once as its own parent", () => {
    const italy = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 BIRT
2 PLAC Italy, Italy
0 @I2@ INDI
1 BIRT
2 PLAC Italy
0 @I3@ INDI
1 BIRT
2 PLAC Kranj, Kranj, Slovenia
2 ADDR Kidričeva 38
0 TRLR`;
    const { dataset: out } = bulkNormalize(dataset(italy));
    expect(placesOf(out)).toContain("Italy");
    expect(placesOf(out)).not.toContain("Italy, Italy, Italy");
  });
});

describe("bulkNormalize vendor-tag dialect", () => {
  const person = (headSour: string) => `0 HEAD
1 CHAR UTF-8${headSour ? `\n1 SOUR ${headSour}` : ""}
0 @I1@ INDI
1 NAME Janez /Novak/
1 MISE Gefreiter, k.k. Landsturm
2 DATE 1915
0 TRLR`;

  it("keeps MacFamilyTree's native MISE when the file is MacFamilyTree's own", () => {
    const { dataset: out, report } = bulkNormalize(dataset(person("SyniumFamilyTree")));
    const raw = out.individuals.get("@I1@")!.raw;
    expect(raw.children.some((c) => c.tag === "MISE")).toBe(true);
    expect(raw.children.some((c) => c.tag === "_MILT")).toBe(false);
    expect(report.vendorTagsRenamed).toBe(0);
  });

  it("keeps MISE in a file from a producer whose own tag _MILT is not either", () => {
    // Renaming here would trade MacFamilyTree's spelling for Brother's
    // Keeper's, and Gramps writes neither — the fact would simply be lost on
    // the way back into the program the file came from.
    const { dataset: out, report } = bulkNormalize(dataset(person("Gramps")));
    const raw = out.individuals.get("@I1@")!.raw;
    expect(raw.children.some((c) => c.tag === "MISE")).toBe(true);
    expect(raw.children.some((c) => c.tag === "_MILT")).toBe(false);
    expect(report.vendorTagsRenamed).toBe(0);

    const noHeader = bulkNormalize(dataset(person("")));
    expect(noHeader.report.vendorTagsRenamed).toBe(0);
  });

  it("keeps MyHeritage's own partnership event rather than restating it as BK's _MSTAT", () => {
    const { dataset: out, report } = bulkNormalize(dataset(`0 HEAD
1 CHAR UTF-8
1 SOUR MYHERITAGE
0 @F1@ FAM
1 EVEN
2 TYPE MYHERITAGE:REL_PARTNERS
0 TRLR`));
    const fam = out.families.get("@F1@")!.raw;
    expect(fam.children.some((c) => c.tag === "_MSTAT")).toBe(false);
    expect(fam.children.some((c) => c.tag === "EVEN")).toBe(true);
    expect(report.vendorTagsRenamed).toBe(0);
  });

  it("still consolidates the status in a Brother's Keeper file — _MSTAT is BK's own", () => {
    const { dataset: out } = bulkNormalize(dataset(`0 HEAD
1 CHAR UTF-8
1 SOUR BROSKEEP
0 @F1@ FAM
1 _NMR
0 TRLR`));
    const fam = out.families.get("@F1@")!.raw;
    expect(fam.children.some((c) => c.tag === "_MSTAT")).toBe(true);
  });

  it.each(["5.5.1", "7.0"] as const)("keeps a standard EVEN + TYPE partnership in a strict %s target", (version) => {
    // `_MSTAT` is the producer's own tag here, so only the strict target
    // keeps the standard event from becoming the extension.
    const { dataset: out } = bulkNormalize(
      dataset(`0 HEAD
1 CHAR UTF-8
1 SOUR BROSKEEP
1 GEDC
2 VERS ${version}
2 FORM LINEAGE-LINKED
0 @F1@ FAM
1 EVEN
2 TYPE MYHERITAGE:REL_PARTNERS
0 TRLR`),
      undefined,
      { standard: version, writeVersion: version },
    );
    const fam = out.families.get("@F1@")!.raw;
    expect(fam.children.some((c) => c.tag === "_MSTAT")).toBe(false);
    expect(fam.children.find((c) => c.tag === "EVEN")?.children[0]?.value).toBe("MYHERITAGE:REL_PARTNERS");
    expect(validateConformance(out).filter((i) => i.recordId === "@F1@")).toEqual([]);
  });

  it("still renames _MILI in a Brother's Keeper file — _MILT is BK's own spelling too", () => {
    const { dataset: out, report } = bulkNormalize(dataset(`0 HEAD
1 CHAR UTF-8
1 SOUR BROSKEEP
0 @I1@ INDI
1 NAME Janez /Novak/
1 _MILI Landsturm
0 TRLR`));
    const raw = out.individuals.get("@I1@")!.raw;
    expect(raw.children.some((c) => c.tag === "_MILT")).toBe(true);
    expect(report.vendorTagsRenamed).toBe(1);
  });

  it("keeps _SEPR in a Brother's Keeper file — SEPA is foreign to BK's dialect", () => {
    const { dataset: out, report } = bulkNormalize(dataset(`0 HEAD
1 CHAR UTF-8
1 SOUR BROSKEEP
0 @F1@ FAM
1 _SEPR
2 DATE 5 JAN 1930
0 TRLR`));
    const raw = out.families.get("@F1@")!.raw;
    expect(raw.children.some((c) => c.tag === "_SEPR")).toBe(true);
    expect(report.vendorTagsRenamed).toBe(0);
  });
});

describe("burial before death", () => {
  const person = (death: string, burial: string) => dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jan /Kos/
1 SEX M
1 BIRT
2 DATE 1900
1 DEAT
2 DATE ${death}
1 BURI
2 DATE ${burial}
0 TRLR`);
  const buried = (death: string, burial: string) =>
    validateDataset(person(death, burial), 2026).issues.filter((i) => i.messageKey.endsWith("buriedBeforeDeath"));

  it("flags a burial dated before the death, to the day", () => {
    const hits = buried("5 MAR 1950", "3 MAR 1950");
    expect(hits).toHaveLength(1);
    expect(hits[0].category).toBe("eventOrder");
    expect(hits[0].messageVars).toEqual({ tag: "BURI", date: "3 MAR 1950", death: "5 MAR 1950" });
  });

  it("flags it by year alone, which the lifespan bounds cannot see", () => {
    expect(buried("12 JAN 1951", "1950")).toHaveLength(1);
    // The lifespan check spares a burial in the death year, and stays quiet.
    const report = validateDataset(person("12 JAN 1951", "1950"), 2026);
    expect(report.issues.filter((i) => i.category === "eventOrder")).toHaveLength(1);
  });

  it("compares at the coarser precision and leaves open-ended dates alone", () => {
    expect(buried("1950", "3 MAR 1950")).toHaveLength(0); // same year, one is year-only
    expect(buried("MAR 1950", "3 MAR 1950")).toHaveLength(0); // same month, one is month-only
    expect(buried("BEF 1950", "1949")).toHaveLength(0);
    expect(buried("5 MAR 1950", "AFT 1949")).toHaveLength(0);
    expect(buried("3 MAR 1950", "5 MAR 1950")).toHaveLength(0); // the right way round
  });

  it("leaves an estimated date alone — it names a neighbourhood, not a day", () => {
    expect(buried("1950", "ABT 1949")).toHaveLength(0);
    expect(buried("EST 1950", "1949")).toHaveLength(0);
    expect(buried("CAL 5 MAR 1950", "3 MAR 1950")).toHaveLength(0);
    // Two exact dates still contradict each other.
    expect(buried("1950", "1949")).toHaveLength(1);
  });
});

describe("fixDuplicateFamilies", () => {
  // Luka and Ana as a couple twice: F1 holds the marriage and Maja, F2 holds
  // Tine, an empty MARR stub and a note of its own.
  const twice = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Luka /Renko/
1 SEX M
1 FAMS @F1@
1 FAMS @F2@
0 @I2@ INDI
1 NAME Ana /Štetulj/
1 SEX F
1 FAMS @F1@
1 FAMS @F2@
0 @I3@ INDI
1 NAME Maja /Renko/
1 SEX F
1 BIRT
2 DATE 1980
1 FAMC @F1@
0 @I4@ INDI
1 NAME Tine /Renko/
1 SEX M
1 BIRT
2 DATE 1978
1 FAMC @F2@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
1 MARR
2 DATE 1975
1 NOTE First record
1 CHAN
2 DATE 1 JAN 2020
0 @F2@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I4@
1 MARR
1 NOTE Second record
1 CHAN
2 DATE 2 JAN 2020
0 TRLR`;

  it("is reported once per couple, on the husband, naming the partner and the records", () => {
    const report = validateDataset(dataset(twice), 2026);
    const hits = report.issues.filter((i) => i.category === "duplicateFamily");
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe("@I1@");
    expect(hits[0].sexContext).toBe("M");
    expect(hits[0].messageVars).toEqual({ partner: "Ana Štetulj", families: "@F1@, @F2@" });
  });

  it("folds the records into the fullest one without losing a child, event or note", () => {
    const ds = dataset(twice);
    const patches = fixDuplicateFamilies(ds);

    expect(ds.families.size).toBe(1);
    const fam = ds.families.get("@F1@")!;
    expect(fam.husband).toBe("@I1@");
    expect(fam.wife).toBe("@I2@");
    expect(fam.children).toEqual(["@I4@", "@I3@"]); // birth order: Tine 1978, Maja 1980
    // One marriage (F2's empty stub adds nothing), both notes, only F1's own stamp.
    const tags = fam.raw.children.map((c) => c.tag);
    expect(tags.filter((t) => t === "MARR")).toHaveLength(1);
    expect(fam.raw.children.filter((c) => c.tag === "NOTE").map((c) => c.value)).toEqual(["First record", "Second record"]);
    expect(fam.raw.children.filter((c) => c.tag === "CHAN")).toHaveLength(1);
    // Every member points at the one family and nowhere else.
    expect(ds.individuals.get("@I1@")!.spouseOf).toEqual(["@F1@"]);
    expect(ds.individuals.get("@I2@")!.spouseOf).toEqual(["@F1@"]);
    expect(ds.individuals.get("@I4@")!.childOf).toEqual(["@F1@"]);
    expect(ds.records.some((r) => r.xref === "@F2@")).toBe(false);

    const after = validateDataset(ds, 2026);
    expect(after.counts.duplicateFamily).toBe(0);
    expect(after.counts.brokenLink).toBe(0);

    // Undo material: the dropped record (with its position — HEAD, four people,
    // F1, then F2), the kept one, and the members whose pointers moved — Maja's
    // did not, so she has no patch.
    const byId = new Map(patches.map((p) => [p.id, p]));
    expect(byId.get("@F2@")).toMatchObject({ type: "family", after: null, index: 6 });
    expect(byId.get("@F1@")?.after).not.toBeNull();
    expect([...byId.keys()].sort()).toEqual(["@F1@", "@F2@", "@I1@", "@I2@", "@I4@"]);
  });

  it("groups the same couple recorded with the spouse roles swapped", () => {
    const swapped = twice.replace("0 @F2@ FAM\n1 HUSB @I1@\n1 WIFE @I2@", "0 @F2@ FAM\n1 HUSB @I2@\n1 WIFE @I1@");
    const ds = dataset(swapped);
    expect(validateDataset(ds, 2026).counts.duplicateFamily).toBe(1);
    fixDuplicateFamilies(ds);
    expect(ds.families.size).toBe(1);
    expect(ds.families.get("@F1@")!.children).toEqual(["@I4@", "@I3@"]);
    expect(validateDataset(ds, 2026).counts.brokenLink).toBe(0);
  });

  it("repoints every other line naming the dropped family to the kept one", () => {
    // A third person names F2 in an association, an adoption and a vendor tag;
    // F1 names its twin, a line that would point at itself after the fold.
    const text = twice
      .replace("0 @F1@ FAM", "0 @I5@ INDI\n1 NAME Eva /Kos/\n1 ASSO @F2@\n2 RELA Witness\n1 ADOP\n2 FAMC @F2@\n1 _LINK @F2@\n0 @F1@ FAM")
      .replace("1 NOTE First record", "1 NOTE First record\n1 _SAME @F2@");
    const ds = dataset(text);
    const original = serializeGedcom(ds.records);
    const patches = fixDuplicateFamilies(ds);
    const eva = ds.individuals.get("@I5@")!.raw;
    expect(serializeGedcom([eva])).toBe("0 @I5@ INDI\n1 NAME Eva /Kos/\n1 ASSO @F1@\n2 RELA Witness\n1 ADOP\n2 FAMC @F1@\n1 _LINK @F1@\n");
    expect(ds.families.get("@F1@")!.raw.children.some((c) => c.tag === "_SAME")).toBe(false);
    expect(serializeGedcom(ds.records)).not.toContain("@F2@");
    // Undo puts Eva back too.
    applyRecordPatches(ds, patches, "undo");
    expect(serializeGedcom(ds.records)).toBe(original);
  });

  it("knows a line it already holds after this session stamped it, and never doubles a pointer", () => {
    // Both records hold the same marriage; F2 lists the one child twice.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Luka /Renko/
1 SEX M
1 FAMS @F1@
1 FAMS @F2@
0 @I2@ INDI
1 NAME Ana /Štetulj/
1 SEX F
1 FAMS @F1@
1 FAMS @F2@
0 @I3@ INDI
1 NAME Maja /Renko/
1 SEX F
1 FAMC @F1@
1 FAMC @F2@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
1 MARR
2 DATE 1975
1 NOTE First record
0 @F2@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
1 CHIL @I3@
1 MARR
2 DATE 1975
0 TRLR`);
    // The user edited the kept record's marriage earlier this session, which
    // leaves an edit stamp on the line. It is still the same marriage.
    ds.families.get("@F1@")!.raw.children.find((c) => c.tag === "MARR")!.auditStamp = "changed";

    fixDuplicateFamilies(ds);

    const fam = ds.families.get("@F1@")!;
    expect(fam.raw.children.filter((c) => c.tag === "MARR")).toHaveLength(1);
    expect(fam.raw.children.filter((c) => c.tag === "CHIL")).toHaveLength(1);
    expect(fam.children).toEqual(["@I3@"]);
    expect(ds.individuals.get("@I3@")!.childOf).toEqual(["@F1@"]);
  });

  it("folds only the families of the person a single row names", () => {
    const other = dataset(`0 HEAD
1 CHAR UTF-8
0 @I5@ INDI
1 NAME Bo /Horvat/
1 SEX M
1 FAMS @F3@
1 FAMS @F4@
0 @I6@ INDI
1 NAME Eva /Horvat/
1 SEX F
1 FAMS @F3@
1 FAMS @F4@
0 @F3@ FAM
1 HUSB @I5@
1 WIFE @I6@
0 @F4@ FAM
1 HUSB @I5@
1 WIFE @I6@
0 TRLR`);
    expect(validateDataset(other, 2026).counts.duplicateFamily).toBe(1);
    expect(fixDuplicateFamilies(other, "@I1@")).toHaveLength(0); // not their row
    expect(fixDuplicateFamilies(other, "@I6@").length).toBeGreaterThan(0); // either spouse's row
    expect(other.families.size).toBe(1);
  });

  it("leaves a lone parent's separate families alone — the other partner may differ", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Kos/
1 SEX F
1 FAMS @F1@
1 FAMS @F2@
0 @I2@ INDI
1 NAME Jan /Kos/
1 SEX M
1 FAMC @F1@
0 @I3@ INDI
1 NAME Tea /Kos/
1 SEX F
1 FAMC @F2@
0 @F1@ FAM
1 WIFE @I1@
1 CHIL @I2@
0 @F2@ FAM
1 WIFE @I1@
1 CHIL @I3@
0 TRLR`);
    expect(validateDataset(ds, 2026).counts.duplicateFamily).toBe(0);
    expect(fixDuplicateFamilies(ds)).toHaveLength(0);
  });
});

describe("fixMarriageGodparents", () => {
  const people = `0 @I1@ INDI
1 NAME Janez /Kos/
1 SEX M
1 FAMS @F1@
0 @I2@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMS @F1@
0 @I3@ INDI
1 NAME Miha /Zajc/
1 SEX M`;
  const godparentFindings = (ds: Dataset) =>
    validateDataset(ds, 2026).issues.filter((i) => i.marriageGodparent);
  // Checked against the file's own standard: 7.0 in one test, 5.5.1 in the other.
  const conformanceErrors = (ds: Dataset) => validateConformance(ds);

  it("restates a godparent on a 7.0 marriage as a witness, keeping the rest", () => {
    const ds = dataset(`0 HEAD
1 GEDC
2 VERS 7.0
${people}
1 BAPM
2 ASSO @I1@
3 ROLE GODP
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 MARR
2 DATE 12 MAY 1880
2 ASSO @I3@
3 ROLE GODP
4 PHRASE boter
3 NOTE brat ženina
2 ASSO @VOID@
3 PHRASE Jože Hribar
3 ROLE WITN
0 TRLR`);
    const found = godparentFindings(ds);
    expect(found.map((i) => [i.scope, i.id])).toEqual([["family", "@F1@"]]);
    expect(found[0].messageVars?.who).toContain("Miha");
    const before = conformanceErrors(ds).length;

    const patches = fixMarriageGodparents(ds);
    expect(patches.map((p) => [p.type, p.id])).toEqual([["family", "@F1@"]]);
    const [first, second] = ds.families.get("@F1@")!.events[0].associations!;
    expect(first).toMatchObject({ targetId: "@I3@", role: "WITN" });
    // "boter" said godparent too, so it goes; the note about him stays.
    expect(first.roleText).toBeUndefined();
    expect(first.noteRefs?.[0]?.text).toBe("brat ženina");
    expect(second).toMatchObject({ role: "WITN", name: "Jože Hribar" });
    // The godparent of a baptism is no business of this fix.
    expect(ds.individuals.get("@I3@")!.events[0].associations![0].role).toBe("GODP");
    expect(conformanceErrors(ds)).toHaveLength(before);
    expect(godparentFindings(ds)).toHaveLength(0);
    expect(fixMarriageGodparents(ds)).toHaveLength(0);
  });

  it("restates a 5.5.1 association pointing at a family, and only the row named", () => {
    const ds = dataset(`0 HEAD
1 GEDC
2 VERS 5.5.1
2 FORM LINEAGE-LINKED
1 CHAR UTF-8
${people}
1 ASSO @F1@
2 TYPE FAM
2 RELA botra
1 ASSO @I1@
2 RELA Godfather
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 MARR
2 DATE 12 MAY 1880
0 TRLR`);
    expect(godparentFindings(ds).map((i) => [i.scope, i.id])).toEqual([["individual", "@I3@"]]);
    const before = conformanceErrors(ds).length;
    expect(fixMarriageGodparents(ds, "@I1@")).toHaveLength(0);

    expect(fixMarriageGodparents(ds, "@I3@")).toHaveLength(1);
    const [atFamily, atPerson] = ds.individuals.get("@I3@")!.associations!;
    expect(atFamily).toMatchObject({ targetId: "@F1@", targetKind: "FAM", role: "WITN", roleText: "witness" });
    // His godfather is a person's, not a marriage's.
    expect(atPerson).toMatchObject({ role: "GODP", roleText: "Godfather" });
    expect(conformanceErrors(ds)).toHaveLength(before);
    expect(godparentFindings(ds)).toHaveLength(0);
  });
});
