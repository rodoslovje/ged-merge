import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { findLiving, privatizeDataset, defaultPrivacyOptions, type PrivacyOptions } from "./privacy";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}

function opts(over: Partial<PrivacyOptions> = {}): PrivacyOptions {
  return { ...defaultPrivacyOptions(), ...over };
}

const NOW = 2026;

// A small tree: I1 deceased ancestor, I2 his living son (no death, dated birth),
// I3 living grandchild with NO birth date (estimable from parent), I4 an old
// person with no death and a birth long ago (presumed dead).
const SAMPLE = `0 HEAD
1 CHAR UTF-8
1 SUBM @U1@
0 @U1@ SUBM
1 NAME Researcher
1 EMAIL me@example.com
0 @I1@ INDI
1 NAME Jože /Novak/
1 SEX M
1 BIRT
2 DATE 1900
1 DEAT
2 DATE 1970
1 FAMS @F1@
0 @I2@ INDI
1 NAME Anton /Novak/
1 SEX M
1 BIRT
2 DATE 1960
1 OCCU Teacher
1 NOTE Likes hiking
1 _UID ABC-123
1 FAMC @F1@
1 FAMS @F2@
0 @I3@ INDI
1 NAME Maja /Novak/
1 SEX F
1 FAMC @F2@
0 @I4@ INDI
1 NAME Stari /Mož/
1 SEX M
1 BIRT
2 DATE 1850
0 @F1@ FAM
1 HUSB @I1@
1 CHIL @I2@
0 @F2@ FAM
1 HUSB @I2@
1 CHIL @I3@
1 MARR
2 DATE 1990
2 PLAC Ljubljana
0 TRLR`;

describe("findLiving", () => {
  it("flags living people by birth year, by relative estimate, and by assume-living", () => {
    const ds = dataset(SAMPLE);
    const flagged = findLiving(ds, opts(), NOW);
    const byId = new Map(flagged.map((f) => [f.id, f.reason]));

    expect(byId.get("@I2@")).toBe("birth"); // born 1960, no death
    expect(byId.get("@I3@")).toBe("relative"); // undated, but parent born 1960
    expect(byId.has("@I1@")).toBe(false); // has a death event
    expect(byId.has("@I4@")).toBe(false); // born 1850 → older than threshold
  });

  it("assume-living vs skip controls undated, relative-less people", () => {
    const ds = dataset(`0 HEAD
0 @I9@ INDI
1 NAME Ghost /Person/
1 SEX U
0 TRLR`);
    expect(findLiving(ds, opts({ unknownBirthPolicy: "living" }), NOW).map((f) => f.id)).toEqual(["@I9@"]);
    expect(findLiving(ds, opts({ unknownBirthPolicy: "skip" }), NOW)).toEqual([]);
  });

  it("a recent dated event of their own outranks an old estimate from kin", () => {
    const ds = dataset(`0 HEAD
0 @I1@ INDI
1 NAME Father /Old/
1 BIRT
2 DATE 1890
1 DEAT
1 FAMS @F1@
0 @I2@ INDI
1 NAME Bride /Old/
1 RESI
2 DATE 2020
1 FAMC @F1@
1 FAMS @F2@
0 @I3@ INDI
1 NAME Sister /Old/
1 FAMC @F1@
1 FAMS @F3@
0 @I4@ INDI
1 NAME Aunt /Old/
1 FAMC @F1@
1 RESI
2 DATE 1910
0 @F1@ FAM
1 HUSB @I1@
1 CHIL @I2@
1 CHIL @I3@
1 CHIL @I4@
0 @F2@ FAM
1 WIFE @I2@
1 MARR
2 DATE 2015
0 @F3@ FAM
1 WIFE @I3@
1 MARR
2 DATE 2015
0 TRLR`);
    const byId = new Map(findLiving(ds, opts(), NOW).map((f) => [f.id, f.reason]));
    expect(byId.get("@I2@")).toBe("event"); // RESI 2020, father b. 1890 → est. 1918
    expect(byId.get("@I3@")).toBe("event"); // only her marriage is dated
    expect(byId.has("@I4@")).toBe(false); // last seen 1910, est. 1918 — presumed dead
    const out = serializeGedcom(privatizeDataset(ds, opts(), NOW).records);
    expect(out).not.toContain("Bride /Old/");
  });

  it("optionally flags recently deceased people", () => {
    const ds = dataset(SAMPLE);
    const flagged = findLiving(ds, opts({ alsoRecentlyDeceasedYears: 100 }), NOW);
    expect(flagged.find((f) => f.id === "@I1@")?.reason).toBe("recentDeath"); // died 1970
  });
});

describe("privatizeDataset — sanitize", () => {
  it("replaces names, strips details, keeps structure and stamps RESN", () => {
    const ds = dataset(SAMPLE);
    const { records, report } = privatizeDataset(ds, opts({ nameStrategy: "private" }), NOW);
    const out = serializeGedcom(records);

    expect(report.sanitized).toBe(2); // I2 and I3
    // Living son: name redacted, occupation/note/_uid gone, family links kept.
    expect(out).toMatch(/0 @I2@ INDI\n1 RESN privacy\n1 NAME Private/);
    expect(out).not.toContain("Teacher");
    expect(out).not.toContain("Likes hiking");
    expect(out).not.toContain("ABC-123");
    expect(out).toContain("1 FAMC @F1@");
    expect(out).toContain("1 FAMS @F2@");
    // Deceased ancestor untouched.
    expect(out).toContain("1 NAME Jože /Novak/");
  });

  it("privatizes a family with a living spouse (marriage details removed)", () => {
    const ds = dataset(SAMPLE);
    const { records, report } = privatizeDataset(ds, opts(), NOW);
    const out = serializeGedcom(records);
    expect(report.familiesPrivatized).toBe(1); // F2 (I2 lives)
    expect(out).not.toContain("1 MARR");
    expect(out).not.toContain("Ljubljana");
    expect(out).toMatch(/0 @F2@ FAM\n1 RESN privacy/);
    expect(out).toContain("1 HUSB @I2@"); // structure kept
  });

  it("honors the name strategy", () => {
    const ds = dataset(SAMPLE);
    const render = (s: PrivacyOptions["nameStrategy"]) =>
      serializeGedcom(privatizeDataset(ds, opts({ nameStrategy: s }), NOW).records);
    expect(render("living")).toContain("1 NAME Living");
    expect(render("surnameOnly")).toContain("1 NAME /Novak/");
    expect(render("initials")).toContain("1 NAME A.N."); // Anton Novak
    expect(render("initialSurname")).toContain("1 NAME A. /Novak/");
  });

  it("uses custom replacement text for the private strategy", () => {
    const ds = dataset(SAMPLE);
    const out = serializeGedcom(privatizeDataset(ds, opts({ nameStrategy: "private", customName: "Zasebno" }), NOW).records);
    expect(out).toContain("1 NAME Zasebno");
    // Empty custom text falls back to "Private".
    const fallback = serializeGedcom(privatizeDataset(ds, opts({ nameStrategy: "private", customName: "  " }), NOW).records);
    expect(fallback).toContain("1 NAME Private");
  });

  it("retains a detail category when its strip flag is off", () => {
    const ds = dataset(SAMPLE);
    const keepNotes = opts({ strip: { events: true, notes: false, sources: true, media: true, contact: true } });
    const out = serializeGedcom(privatizeDataset(ds, keepNotes, NOW).records);
    expect(out).toContain("1 NOTE Likes hiking");
    expect(out).not.toContain("Teacher"); // events still stripped
  });

  it("strips the notes and sources under the family links it keeps", () => {
    const ds = dataset(
      SAMPLE.replace("1 FAMC @F1@\n1 FAMS @F2@", "1 FAMC @F1@\n2 PEDI adopted\n2 NOTE Adopted from the orphanage\n2 SOUR @S1@\n3 PAGE 12\n1 FAMS @F2@")
        .replace("0 @F1@ FAM", "0 @S1@ SOUR\n1 TITL Adoption register\n0 @F1@ FAM"),
    );
    const out = serializeGedcom(privatizeDataset(ds, opts(), NOW).records);
    expect(out).toContain("1 FAMC @F1@\n2 PEDI adopted\n1 FAMS @F2@");
    expect(out).not.toContain("orphanage");
    expect(out).not.toContain("2 SOUR @S1@");
    // With notes kept, the note stays where it was.
    const keepNotes = opts({ strip: { events: true, notes: false, sources: true, media: true, contact: true } });
    expect(serializeGedcom(privatizeDataset(ds, keepNotes, NOW).records)).toContain("2 NOTE Adopted from the orphanage");
  });

  it("uses upper-case RESN for GEDCOM 7.0", () => {
    const ds = dataset(SAMPLE.replace("1 CHAR UTF-8", "1 GEDC\n2 VERS 7.0"));
    const out = serializeGedcom(privatizeDataset(ds, opts(), NOW).records);
    expect(out).toContain("1 RESN PRIVACY");
  });
});

describe("privatizeDataset — RESN modes", () => {
  it("mark-only keeps data and only adds the notice", () => {
    const ds = dataset(SAMPLE);
    const { records, report } = privatizeDataset(ds, opts({ resn: "markOnly" }), NOW);
    const out = serializeGedcom(records);
    expect(report.sanitized).toBe(0);
    expect(out).toContain("Teacher"); // data intact
    expect(out).toMatch(/0 @I2@ INDI\n1 RESN privacy/);
  });

  it("strip-only redacts without a notice", () => {
    const ds = dataset(SAMPLE);
    const out = serializeGedcom(privatizeDataset(ds, opts({ resn: "stripOnly" }), NOW).records);
    expect(out).not.toContain("1 RESN");
    expect(out).not.toContain("Teacher");
  });
});

describe("privatizeDataset — remove", () => {
  it("removes flagged records and scrubs family pointers", () => {
    const ds = dataset(SAMPLE);
    const { records, report } = privatizeDataset(ds, opts({ action: "remove" }), NOW);
    const out = serializeGedcom(records);
    expect(report.removed).toBe(2); // I2, I3
    expect(out).not.toContain("@I2@ INDI");
    expect(out).not.toContain("@I3@ INDI");
    expect(out).not.toContain("1 CHIL @I2@"); // pointer scrubbed from F1
    // F2 had only I2 (husband) + I3 (child) → empty → dropped.
    expect(out).not.toContain("@F2@ FAM");
    expect(report.familiesRemoved).toBe(1);
  });

  it("cascades to descendants when requested", () => {
    const ds = dataset(SAMPLE);
    const { report } = privatizeDataset(ds, opts({ action: "removeDescendants" }), NOW);
    // I2 flagged → its descendant I3 also removed (both already flagged here),
    // but the cascade path is exercised and both go.
    expect(report.removed).toBe(2);
  });
});

describe("privatizeDataset — file-level scrubs", () => {
  it("strips the submitter record and HEAD pointer", () => {
    const ds = dataset(SAMPLE);
    const { records, report } = privatizeDataset(ds, opts({ file: { stripSubmitter: true, stripExternalIds: false, scrubAddress: false, scrubEmail: false, scrubPhone: false } }), NOW);
    const out = serializeGedcom(records);
    expect(report.submitterRemoved).toBe(true);
    expect(out).not.toContain("@U1@ SUBM");
    expect(out).not.toContain("1 SUBM @U1@");
  });

  it("strips every pointer to a removed submitter, file-wide", () => {
    const ds = dataset(`0 HEAD
1 SUBM @U1@
0 @U1@ SUBM
1 NAME Researcher
0 @I1@ INDI
1 NAME Jože /Novak/
1 DEAT
1 SUBM @U1@
1 ANCI @U1@
1 DESI @U1@
0 @F1@ FAM
1 HUSB @I1@
1 SUBM @U1@
0 TRLR`);
    const o = opts({ file: { stripSubmitter: true, stripExternalIds: false, scrubAddress: false, scrubEmail: false, scrubPhone: false } });
    const out = serializeGedcom(privatizeDataset(ds, o, NOW).records);
    expect(out).not.toContain("@U1@");
    expect(out).toContain("1 HUSB @I1@");
  });

  it("strips external ids globally", () => {
    const ds = dataset(SAMPLE);
    // mark-only so the _UID survives phase 1 and must be removed by the scrub.
    const o = opts({ resn: "markOnly", file: { stripSubmitter: false, stripExternalIds: true, scrubAddress: false, scrubEmail: false, scrubPhone: false } });
    const { records, report } = privatizeDataset(ds, o, NOW);
    expect(serializeGedcom(records)).not.toContain("ABC-123");
    expect(report.externalIdsStripped).toBe(1);
  });

  it("submitter strip also drops _PUBLISH records and vendor account traces", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 _PUBLISH
1 _USERNAME owner@example.com
1 _SITENAME My Site
0 @I1@ INDI
1 NAME Jože /Novak/
1 BIRT
2 DATE 1900
1 DEAT
2 DATE 1970
1 CHAN
2 _WT_USER bojan
0 @M1@ OBJE
1 FILE photo.jpg
1 _USER 0yhhNDnxToken
2 _ENCR 1
0 TRLR`);
    const o = opts({ file: { stripSubmitter: true, stripExternalIds: false, scrubAddress: false, scrubEmail: false, scrubPhone: false } });
    const { records, report } = privatizeDataset(ds, o, NOW);
    const out = serializeGedcom(records);
    expect(out).not.toContain("_PUBLISH");
    expect(out).not.toContain("owner@example.com");
    expect(out).not.toContain("_WT_USER");
    expect(out).not.toContain("_USER 0yhhNDnxToken");
    expect(out).not.toContain("_ENCR");
    expect(report.submitterRemoved).toBe(true);
    expect(report.contactScrubbed).toBe(2); // _WT_USER + _USER (with its _ENCR child)
  });

  it("strips the newer external sync ids (_APID, _FSFTID) too", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jože /Novak/
1 BIRT
2 DATE 1900
1 DEAT
2 DATE 1970
1 _FSFTID GW82-GKR
1 SOUR @S1@
2 _APID 1,1732::245246796
0 @S1@ SOUR
1 TITL Matice
0 TRLR`);
    const o = opts({ file: { stripSubmitter: false, stripExternalIds: true, scrubAddress: false, scrubEmail: false, scrubPhone: false } });
    const { records, report } = privatizeDataset(ds, o, NOW);
    const out = serializeGedcom(records);
    expect(out).not.toContain("_FSFTID");
    expect(out).not.toContain("_APID");
    expect(report.externalIdsStripped).toBe(2);
  });

  it("strips GEDCOM 7.0's own identifiers (UID, EXID) too", () => {
    const ds = dataset(`0 HEAD
1 GEDC
2 VERS 7.0
0 @I1@ INDI
1 NAME Jože /Novak/
1 DEAT
2 DATE 1970
1 UID 0f9a2c1e-7c1b-4a6e-9f0d-5f6b1d2c3e4f
1 EXID GW82-GKR
2 TYPE https://www.familysearch.org/tree/person/
0 TRLR`);
    const o = opts({ file: { stripSubmitter: false, stripExternalIds: true, scrubAddress: false, scrubEmail: false, scrubPhone: false } });
    const { records, report } = privatizeDataset(ds, o, NOW);
    const out = serializeGedcom(records);
    expect(out).not.toContain("UID");
    expect(out).not.toContain("EXID");
    expect(report.externalIdsStripped).toBe(2);
  });

  it("global contact scrub removes emails everywhere", () => {
    const ds = dataset(SAMPLE);
    const o = opts({ file: { stripSubmitter: false, stripExternalIds: false, scrubAddress: false, scrubEmail: true, scrubPhone: false } });
    const { records, report } = privatizeDataset(ds, o, NOW);
    expect(serializeGedcom(records)).not.toContain("me@example.com");
    expect(report.contactScrubbed).toBe(1);
  });
});

describe("privatizeDataset — shared records of a scrubbed person", () => {
  const FILE = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jane /Doe/
1 BIRT
2 DATE 1990
1 NOTE @N1@
1 OBJE @O1@
1 SOUR @S1@
0 @I2@ INDI
1 NAME Old /Man/
1 BIRT
2 DATE 1850
1 NOTE @N3@
0 @N1@ NOTE Jane lives at 12 Main St
1 OBJE @O2@
0 @N2@ NOTE Already an orphan
0 @N3@ NOTE Shared by the dead
0 @O1@ OBJE
1 FILE jane_passport.jpg
0 @O2@ OBJE
1 FILE jane_house.jpg
0 @S1@ SOUR
1 TITL Parish register
0 TRLR`;

  it("drops notes and media the scrub left without a referrer, keeps sources and prior orphans", () => {
    const { records } = privatizeDataset(dataset(FILE), opts(), NOW);
    const out = serializeGedcom(records);
    expect(out).not.toContain("12 Main St");
    expect(out).not.toContain("jane_passport.jpg");
    expect(out).not.toContain("jane_house.jpg"); // its only referrer was the dropped note
    expect(out).toContain("0 @N2@ NOTE Already an orphan");
    expect(out).toContain("0 @N3@ NOTE Shared by the dead");
    expect(out).toContain("0 @S1@ SOUR");
  });

  it("keeps the records when the categories are not stripped", () => {
    const o = opts({ strip: { events: true, notes: false, sources: true, media: false, contact: true } });
    const out = serializeGedcom(privatizeDataset(dataset(FILE), o, NOW).records);
    expect(out).toContain("12 Main St");
    expect(out).toContain("jane_passport.jpg");
  });
});

describe("privatizeDataset — what is marked private on its own", () => {
  // Two people long dead: nothing here is flagged as living.
  const MARKED = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Jože /Novak/
1 NAME Pepi /Skrit/
2 RESN privacy
1 BIRT
2 DATE 1850
1 DEAT
2 DATE 1920
1 NOTE Public bio
1 NOTE Secret affair
2 _PRIV Y
1 EVEN Secret event
2 DATE 1890
2 RESN privacy
1 NOTE @N1@
1 NOTE @N2@
1 OBJE @M1@
0 @I2@ INDI
1 NAME Ana /Kovač/
2 RESN confidential
1 BIRT
2 DATE 1855
2 OBJE @M2@
1 DEAT
2 DATE 1925
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 RESN privacy
1 MARR
2 DATE 1880
2 PLAC Secret Chapel
1 NOTE Family note
0 @N1@ NOTE Private shared note
1 RESN privacy
0 @N2@ NOTE Open shared note
0 @M1@ OBJE
1 FILE secret_letter.jpg
1 _PRIV Y
0 @M2@ OBJE
1 FILE open_portrait.jpg
0 TRLR`;

  it("leaves out private lines and shared records, whoever they belong to", () => {
    const { records, report } = privatizeDataset(dataset(MARKED), opts(), NOW);
    const out = serializeGedcom(records);
    for (const secret of ["Pepi", "Secret affair", "Secret event", "Private shared note", "secret_letter.jpg", "@N1@", "@M1@"]) {
      expect(out, secret).not.toContain(secret);
    }
    for (const open of ["Jože /Novak/", "Public bio", "Open shared note", "1 NOTE @N2@", "open_portrait.jpg", "2 DATE 1850"]) {
      expect(out, open).toContain(open);
    }
    // The alias, the note, the event, the two pointers, Ana's name, and the two records.
    expect(report.privateEntriesRemoved).toBe(8);
    expect(report.flagged).toEqual([]);
  });

  it("redacts a family marked private as one with a living spouse", () => {
    const { records, report } = privatizeDataset(dataset(MARKED), opts(), NOW);
    const fam = records.find((r) => r.xref === "@F1@")!;
    expect(fam.children.map((c) => c.tag)).toEqual(["RESN", "HUSB", "WIFE"]);
    expect(report.familiesPrivatized).toBe(1);
    // Its strip toggles are the flagged people's.
    const kept = privatizeDataset(dataset(MARKED), opts({ strip: { events: false, notes: true, sources: true, media: true, contact: true } }), NOW);
    expect(serializeGedcom(kept.records)).toContain("Secret Chapel");
  });

  it("gives a person whose every name was private the redacted one", () => {
    const { records } = privatizeDataset(dataset(MARKED), opts(), NOW);
    const ana = records.find((r) => r.xref === "@I2@")!;
    expect(ana.children.filter((c) => c.tag === "NAME").map((c) => c.value)).toEqual(["Living"]);
    expect(serializeGedcom(records)).not.toContain("Kovač");
  });

  it("goes whatever the strip toggles say", () => {
    const none = { events: false, notes: false, sources: false, media: false, contact: false };
    const out = serializeGedcom(privatizeDataset(dataset(MARKED), opts({ strip: none }), NOW).records);
    expect(out).not.toContain("Secret affair");
    expect(out).not.toContain("Private shared note");
  });

  it("keeps everything when the copy is only marked", () => {
    const { records, report } = privatizeDataset(dataset(MARKED), opts({ resn: "markOnly" }), NOW);
    const out = serializeGedcom(records);
    for (const kept of ["Pepi", "Secret affair", "Secret event", "Private shared note", "secret_letter.jpg", "Secret Chapel"]) {
      expect(out, kept).toContain(kept);
    }
    expect(report.privateEntriesRemoved).toBe(0);
  });
});
