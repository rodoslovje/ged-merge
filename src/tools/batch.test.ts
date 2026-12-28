import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import type { Dataset } from "../gedcom/types";
import { isDeceased } from "../gedcom/lifespan";
import { marriedSurnamesOf } from "../match/relatives";
import { fullTextLookup } from "../ui/globalSearch";
import { validateConformance } from "./conformance/conformance";
import {
  ANY_EVENT,
  ANY_VENDOR_EVENT,
  applyBatchAction,
  buildBatchRows,
  computeKinship,
  computeLineSides,
  matchesBatch,
  nameTypeKey,
  previewBirthEstimates,
  previewMarriageEstimates,
  previewMarriedNames,
  readMarriedNames,
  unionMarriage,
  unionMarriageByChildren,
  type BatchCriterion,
  type KinshipSets,
} from "./batch";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}

const nameOf = (indi: { names: { full: string }[] }) => indi.names[0]?.full ?? "?";

/** Home @I1@ with father @I2@, mother @I3@; paternal grandfather @I4@;
 *  maternal grandmother @I5@; full sibling @I6@; home's child @I7@ with
 *  the other parent (home's partner, no blood relation) @I8@. */
const FAMILY = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Home /Person/
1 FAMC @F1@
1 FAMS @F3@
0 @I2@ INDI
1 NAME Father //
1 SEX M
1 FAMS @F1@
1 FAMC @F2@
0 @I3@ INDI
1 NAME Mother //
1 SEX F
1 FAMS @F1@
1 FAMC @F4@
0 @I4@ INDI
1 NAME Grandpa /Paternal/
1 SEX M
1 FAMS @F2@
0 @I5@ INDI
1 NAME Grandma /Maternal/
1 SEX F
1 FAMS @F4@
0 @I6@ INDI
1 NAME Sibling //
1 FAMC @F1@
0 @I7@ INDI
1 NAME Child //
1 FAMC @F3@
0 @I8@ INDI
1 NAME Partner //
1 SEX F
1 FAMS @F3@
0 @F1@ FAM
1 HUSB @I2@
1 WIFE @I3@
1 CHIL @I1@
1 CHIL @I6@
0 @F2@ FAM
1 HUSB @I4@
1 CHIL @I2@
0 @F4@ FAM
1 WIFE @I5@
1 CHIL @I3@
0 @F3@ FAM
1 HUSB @I1@
1 WIFE @I8@
1 CHIL @I7@
0 TRLR`;

describe("batch criteria", () => {
  const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
1 BIRT
2 DATE 12 MAY 1900
1 DEAT
2 DATE 3 MAY 1919
2 CAUS Typhus fever
1 OBJE @O1@
0 @I2@ INDI
1 NAME Bo /Kovač/
1 SEX M
1 BIRT
2 DATE 1880
2 PLAC Škofja Loka
1 DEAT
2 DATE 1960
1 OCCU Farmer
1 SOUR @S1@
0 @I3@ INDI
1 NAME Cilka /Zupan/
1 SEX F
1 NOTE https://web.facebook.com/cilka.zupan
2 PRIV
0 @I4@ INDI
1 NAME Davorin /Praprotnik/
1 SEX M
1 PRIV
1 BIRT
2 DATE 2 FEB 2000
2 NOTE Baptised in Šenčur
1 _MILT army
0 @O1@ OBJE
1 FILE died-young.png
1 TITL Died young
0 @S1@ SOUR
1 TITL Parish book
0 TRLR`);
  const rows = buildBatchRows(ds, nameOf, new Date(2026, 0, 15));
  const ctx = { lineSides: null, kinship: null, fullText: () => "" };
  const match = (criteria: BatchCriterion[]) =>
    rows.filter((r) => matchesBatch(r, criteria, ctx)).map((r) => r.id).sort();

  it("matches everyone on an empty criteria list", () => {
    expect(match([])).toEqual(["@I1@", "@I2@", "@I3@", "@I4@"]);
  });

  it("computes month-aware age — at death for the deceased, to today for the living", () => {
    // Ana died 9 days before her 19th birthday → 18, so she counts as under 20;
    // Davorin has no death record → 25 at the pinned "today" (15 Jan 2026).
    expect(match([{ kind: "age", op: "lt", years: 20 }])).toEqual(["@I1@"]);
    expect(match([{ kind: "age", op: "gte", years: 20 }])).toEqual(["@I2@", "@I4@"]);
  });

  it("filters by living status (no death evidence)", () => {
    expect(match([{ kind: "living", value: true }])).toEqual(["@I3@", "@I4@"]);
    expect(match([{ kind: "living", value: false }])).toEqual(["@I1@", "@I2@"]);
    // Living with a known age: Cilka drops out — no birth date, no age.
    expect(match([
      { kind: "living", value: true },
      { kind: "age", op: "gte", years: 20 },
    ])).toEqual(["@I4@"]);
  });

  it("scopes the name filter to the given name or the surname", () => {
    // "an" is in Ana (given) and Zupan (surname) — the scope tells them apart.
    expect(match([{ kind: "name", text: "an" }])).toEqual(["@I1@", "@I3@"]);
    expect(match([{ kind: "name", text: "an", part: "given" }])).toEqual(["@I1@"]);
    expect(match([{ kind: "name", text: "an", part: "surname" }])).toEqual(["@I3@"]);
  });

  it("filters by name, sex, birth year and place (accent-blind)", () => {
    expect(match([{ kind: "name", text: "kovac" }])).toEqual(["@I2@"]);
    expect(match([{ kind: "sex", value: "F" }])).toEqual(["@I1@", "@I3@"]);
    expect(match([{ kind: "birthYear", from: 1890, to: 1910 }])).toEqual(["@I1@"]);
    expect(match([{ kind: "place", text: "skofja" }])).toEqual(["@I2@"]);
  });

  it("finds people by what their notes say, wherever the note hangs", () => {
    // The case this exists for: a note that is nothing but a URL. The display
    // copy of such a note has the URL stripped out and is empty, so the filter
    // reads the verbatim text — and a private note is still findable in one's
    // own file, which is the only place this search runs.
    expect(match([{ kind: "note", text: "facebook.com" }])).toEqual(["@I3@"]);
    expect(match([{ kind: "note", text: "cilka.zupan" }])).toEqual(["@I3@"]);
    // An event's note counts too, and the match is accent-blind like the rest.
    expect(match([{ kind: "note", text: "sencur" }])).toEqual(["@I4@"]);
    expect(match([{ kind: "note", text: "nobody wrote this" }])).toEqual([]);
  });

  it("tells a private person from a person carrying a private note", () => {
    // Two different questions: Cilka's *note* is private, her record is not.
    expect(match([{ kind: "privateNote", mode: "has" }])).toEqual(["@I3@"]);
    expect(match([{ kind: "privateNote", mode: "lacks" }])).toEqual(["@I1@", "@I2@", "@I4@"]);
    // …and Davorin is the other way round: a private record, no private note.
    expect(match([{ kind: "private", value: true }])).toEqual(["@I4@"]);
    expect(match([{ kind: "private", value: false }])).toEqual(["@I1@", "@I2@", "@I3@"]);
  });

  it("finds a private note behind a GEDCOM 7 SNOTE pointer", () => {
    const ds = dataset(
      "0 HEAD\n1 GEDC\n2 VERS 7.0\n" +
        "0 @I1@ INDI\n1 NAME Ana /Novak/\n1 SNOTE @N1@\n" +
        "0 @I2@ INDI\n1 NAME Bor /Novak/\n1 BIRT\n2 SNOTE @N1@\n" +
        "0 @I3@ INDI\n1 NAME Cene /Novak/\n1 SNOTE @N2@\n" +
        "0 @N1@ SNOTE Private remark\n1 RESN PRIVACY\n0 @N2@ SNOTE Public remark\n0 TRLR\n",
    );
    const rows = buildBatchRows(ds, nameOf);
    expect(rows.filter((r) => r.hasPrivateNote).map((r) => r.id)).toEqual(["@I1@", "@I2@"]);
  });

  it("filters by media presence and one specific image", () => {
    expect(match([{ kind: "media", mode: "none" }])).toEqual(["@I2@", "@I3@", "@I4@"]);
    expect(match([{ kind: "media", mode: "any" }])).toEqual(["@I1@"]);
    expect(match([{ kind: "media", mode: "has", xref: "@O1@" }])).toEqual(["@I1@"]);
    expect(match([{ kind: "media", mode: "has", file: "DIED-YOUNG.png" }])).toEqual(["@I1@"]);
    expect(match([{ kind: "media", mode: "lacks", xref: "@O1@" }])).toEqual(["@I2@", "@I3@", "@I4@"]);
  });

  it("filters by source presence", () => {
    expect(match([{ kind: "sources", mode: "any" }])).toEqual(["@I2@"]);
    expect(match([{ kind: "sources", mode: "none" }])).toEqual(["@I1@", "@I3@", "@I4@"]);
  });

  it("filters by event presence — the missing-record audit", () => {
    expect(match([{ kind: "event", tag: "BIRT", mode: "lacks" }])).toEqual(["@I3@"]);
    expect(match([{ kind: "event", tag: "DEAT", mode: "lacks" }])).toEqual(["@I3@", "@I4@"]);
    expect(match([{ kind: "event", tag: "OCCU", mode: "has" }])).toEqual(["@I2@"]);
    expect(match([{ kind: "event", tag: "OCCU", mode: "lacks" }])).toEqual(["@I1@", "@I3@", "@I4@"]);
  });

  it("narrows an event by its name or value", () => {
    expect(match([{ kind: "event", tag: "OCCU", mode: "has", text: "farm" }])).toEqual(["@I2@"]);
    expect(match([{ kind: "event", tag: "OCCU", mode: "has", text: "miller" }])).toEqual([]);
    expect(match([{ kind: "event", tag: ANY_VENDOR_EVENT, mode: "has", text: "ARMY" }])).toEqual(["@I4@"]);
    expect(match([{ kind: "event", tag: ANY_VENDOR_EVENT, mode: "lacks", text: "army" }])).toEqual(["@I1@", "@I2@", "@I3@"]);
  });

  it("filters by the cause of death", () => {
    expect(match([{ kind: "deathCause", mode: "has" }])).toEqual(["@I1@"]);
    expect(match([{ kind: "deathCause", mode: "has", text: "tyfus" }])).toEqual([]);
    expect(match([{ kind: "deathCause", mode: "has", text: "typhus" }])).toEqual(["@I1@"]);
    expect(match([{ kind: "deathCause", mode: "lacks", text: "typhus" }])).toEqual(["@I2@", "@I3@", "@I4@"]);
    expect(match([{ kind: "deathCause", mode: "lacks" }])).toEqual(["@I2@", "@I3@", "@I4@"]);
  });

  it("matches any non-standard event via the sentinel tag", () => {
    expect(match([{ kind: "event", tag: ANY_VENDOR_EVENT, mode: "has" }])).toEqual(["@I4@"]);
    expect(match([{ kind: "event", tag: ANY_VENDOR_EVENT, mode: "lacks" }])).toEqual(["@I1@", "@I2@", "@I3@"]);
  });

  it("combines criteria with AND — the died-young audit", () => {
    // Has the died-young image but reached 20: nobody in this fixture.
    expect(match([
      { kind: "media", mode: "has", xref: "@O1@" },
      { kind: "age", op: "gte", years: 20 },
    ])).toEqual([]);
  });
});

describe("name-part and relative presence criteria", () => {
  // @I1@ married name inline (_MARNM), partnered; @I2@ her husband, child in a
  // family that names no parent; @I3@ no surname, sole spouse of a family with
  // a child; @I4@ no surname but a separate `TYPE married` name; @I5@ has a
  // known mother; @I6@ surname only; @I7@ partnered woman with no married name.
  const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
2 _MARNM /Kovač/
1 SEX F
1 FAMS @F1@
0 @I2@ INDI
1 NAME Bo /Kovač/
1 SEX M
1 FAMS @F1@
1 FAMC @F3@
0 @I3@ INDI
1 NAME Marija //
1 SEX F
1 FAMS @F2@
0 @I4@ INDI
1 NAME Jera //
1 SEX F
1 NAME Jera /Zupančič/
2 TYPE married
0 @I5@ INDI
1 NAME Tone /Novak/
1 SEX M
1 FAMC @F2@
0 @I6@ INDI
1 NAME /Zupan/
1 SEX F
0 @I7@ INDI
1 NAME Neža /Hribar/
1 SEX F
1 FAMS @F4@
0 @I8@ INDI
1 NAME Rok /Hribar/
1 SEX M
1 FAMS @F4@
0 @F1@ FAM
1 HUSB @I2@
1 WIFE @I1@
0 @F2@ FAM
1 WIFE @I3@
1 CHIL @I5@
0 @F3@ FAM
1 CHIL @I2@
0 @F4@ FAM
1 HUSB @I8@
1 WIFE @I7@
0 TRLR`);
  const rows = buildBatchRows(ds, nameOf);
  const match = (criteria: BatchCriterion[]) =>
    rows.filter((r) => matchesBatch(r, criteria, { lineSides: null, kinship: null, fullText: () => "" })).map((r) => r.id).sort();

  it("reads the given name and surname off the primary name", () => {
    expect(match([{ kind: "nameField", field: "given", mode: "lacks" }])).toEqual(["@I6@"]);
    // @I4@ counts as surname-less: her only surname is on the married name.
    expect(match([{ kind: "nameField", field: "surname", mode: "lacks" }])).toEqual(["@I3@", "@I4@"]);
  });

  it("finds a married name in either notation", () => {
    expect(match([{ kind: "nameField", field: "married", mode: "has" }])).toEqual(["@I1@", "@I4@"]);
  });

  it("requires a second spouse for a partner, and a named parent for parents", () => {
    // @I3@ is a lone spouse — a family slot on its own is not a partner.
    expect(match([{ kind: "relation", rel: "spouse", mode: "has" }]))
      .toEqual(["@I1@", "@I2@", "@I7@", "@I8@"]);
    expect(match([{ kind: "relation", rel: "children", mode: "has" }])).toEqual(["@I3@"]);
    // @I2@ is a child of @F3@, which names neither parent.
    expect(match([{ kind: "relation", rel: "parents", mode: "has" }])).toEqual(["@I5@"]);
  });

  it("answers the two women-without-a-name audits", () => {
    expect(match([
      { kind: "sex", value: "F" },
      { kind: "nameField", field: "surname", mode: "lacks" },
      { kind: "nameField", field: "married", mode: "lacks" },
    ])).toEqual(["@I3@"]);
    expect(match([
      { kind: "sex", value: "F" },
      { kind: "relation", rel: "spouse", mode: "has" },
      { kind: "nameField", field: "married", mode: "lacks" },
    ])).toEqual(["@I7@"]);
  });
});

describe("computeLineSides", () => {
  const ds = dataset(FAMILY);
  const sides = computeLineSides(ds, "@I1@")!;

  it("assigns each parent's side to their own kin", () => {
    expect(sides.get("@I2@")).toBe("paternal");
    expect(sides.get("@I4@")).toBe("paternal");
    expect(sides.get("@I3@")).toBe("maternal");
    expect(sides.get("@I5@")).toBe("maternal");
  });

  it("leaves full siblings, self and own descendants on neither line", () => {
    expect(sides.has("@I6@")).toBe(false); // equal distance from both parents
    expect(sides.has("@I1@")).toBe(false);
    expect(sides.has("@I7@")).toBe(false); // only reachable through home
  });

  it("returns null without a home person or known parents", () => {
    expect(computeLineSides(ds, "@I99@")).toBeNull();
    expect(computeLineSides(ds, "@I4@")).toBeNull();
  });
});

describe("computeKinship", () => {
  const ds = dataset(FAMILY);
  const rows = buildBatchRows(ds, nameOf);
  const kinship = computeKinship(ds, "@I1@")!;
  const match = (criteria: BatchCriterion[], k: KinshipSets | null = kinship) =>
    rows.filter((r) => matchesBatch(r, criteria, { lineSides: null, kinship: k, fullText: () => "" })).map((r) => r.id).sort();

  it("classifies ancestors, descendants and blood relatives", () => {
    expect(match([{ kind: "kinship", rel: "ancestor" }])).toEqual(["@I2@", "@I3@", "@I4@", "@I5@"]);
    expect(match([{ kind: "kinship", rel: "descendant" }])).toEqual(["@I7@"]);
    // Blood = self + ancestors + all their descendants (sibling, own child)…
    expect(match([{ kind: "kinship", rel: "blood" }]))
      .toEqual(["@I1@", "@I2@", "@I3@", "@I4@", "@I5@", "@I6@", "@I7@"]);
    // …and the partner is related only by marriage.
    expect(match([{ kind: "kinship", rel: "notBlood" }])).toEqual(["@I8@"]);
  });

  it("matches nobody without a start person", () => {
    expect(match([{ kind: "kinship", rel: "blood" }], null)).toEqual([]);
    expect(computeKinship(ds, "@I99@")).toBeNull();
  });
});

describe("addMarriedName action", () => {
  /** @I1@ takes her husband's surname; @I2@ already has a married name; @I3@'s
   *  husband has no surname; @I4@ has no partner; @I5@ married a man with her
   *  own surname; @I6@ has two unions, the first husband surname-less. */
  const FILE = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMS @F1@
0 @H1@ INDI
1 NAME Bo /Kovač/
1 SEX M
1 FAMS @F1@
0 @I2@ INDI
1 NAME Cilka /Zupan/
1 SEX F
1 NAME /Rakar/
2 TYPE married
1 FAMS @F2@
0 @H2@ INDI
1 NAME Dare /Rakar/
1 SEX M
1 FAMS @F2@
0 @I3@ INDI
1 NAME Eva /Bizjak/
1 SEX F
1 FAMS @F3@
0 @H3@ INDI
1 NAME Franc //
1 SEX M
1 FAMS @F3@
0 @I4@ INDI
1 NAME Greta /Hribar/
1 SEX F
0 @I5@ INDI
1 NAME Ida /Jereb/
1 SEX F
1 FAMS @F5@
0 @H5@ INDI
1 NAME Jaka /Jereb/
1 SEX M
1 FAMS @F5@
0 @I6@ INDI
1 NAME Klara /Lah/
1 SEX F
1 FAMS @F6@
1 FAMS @F7@
0 @H6@ INDI
1 NAME Lojze //
1 SEX M
1 FAMS @F6@
0 @H7@ INDI
1 NAME Miha /Oblak/
1 SEX M
1 FAMS @F7@
0 @F1@ FAM
1 HUSB @H1@
1 WIFE @I1@
0 @F2@ FAM
1 HUSB @H2@
1 WIFE @I2@
0 @F3@ FAM
1 HUSB @H3@
1 WIFE @I3@
0 @F5@ FAM
1 HUSB @H5@
1 WIFE @I5@
0 @F6@ FAM
1 HUSB @H6@
1 WIFE @I6@
1 MARR
2 DATE 1900
0 @F7@ FAM
1 HUSB @H7@
1 WIFE @I6@
1 MARR
2 DATE 1910
0 TRLR`;
  const ids = ["@I1@", "@I2@", "@I3@", "@I4@", "@I5@", "@I6@"];

  it("previews only the people a partner surname is available for", () => {
    const preview = [...previewMarriedNames(dataset(FILE), ids)].map(([id, s]) => [id, s.map((x) => x.surname)]);
    expect(preview).toEqual([
      ["@I1@", ["Kovač"]],
      // @I6@'s surname-less first husband contributes nothing, the second does.
      ["@I6@", ["Oblak"]],
    ]);
  });

  it("writes the file's own record form and skips the rest", () => {
    const ds = dataset(FILE);
    const res = applyBatchAction(ds, ids, { kind: "addMarriedName" }, "5.5.1");
    expect(res.changed).toBe(2);
    expect(res.skipped).toBe(4);
    const ana = ds.individuals.get("@I1@")!;
    expect(ana.names.map((n) => [n.full, n.type])).toEqual([["Ana Novak", undefined], ["Kovač", "married"]]);
    expect(ana.raw.children.filter((c) => c.tag === "NAME").map((c) => c.value)).toEqual(["Ana /Novak/", "/Kovač/"]);
    expect(marriedSurnamesOf(ana)).toEqual(["Kovač"]);
    // Re-running is a no-op — everyone now has a married name or no source for one.
    expect(applyBatchAction(ds, ids, { kind: "addMarriedName" }, "5.5.1")).toMatchObject({ changed: 0, patches: [] });
  });

  it("follows a file that carries married names inline as _MARNM", () => {
    const ds = dataset(
      FILE.replace("1 NAME Cilka /Zupan/\n1 SEX F\n1 NAME /Rakar/\n2 TYPE married", "1 NAME Cilka /Zupan/\n2 _MARNM /Rakar/\n1 SEX F"),
    );
    applyBatchAction(ds, ids, { kind: "addMarriedName" }, "5.5.1");
    const ana = ds.individuals.get("@I1@")!;
    expect(ana.names).toHaveLength(1);
    expect(ana.names[0].married).toBe("Kovač");
  });

  it("writes a name record under a strict target, whatever the file's _MARNM habit", () => {
    const inline = FILE.replace("1 NAME Cilka /Zupan/\n1 SEX F\n1 NAME /Rakar/\n2 TYPE married", "1 NAME Cilka /Zupan/\n2 _MARNM /Rakar/\n1 SEX F");
    const ds = dataset(inline);
    applyBatchAction(ds, ids, { kind: "addMarriedName" }, "5.5.1", { standard: "5.5.1", names: "records" });
    const ana = ds.individuals.get("@I1@")!;
    expect(ana.raw.children.filter((c) => c.tag === "NAME").map((c) => c.value)).toEqual(["Ana /Novak/", "/Kovač/"]);
    expect(JSON.stringify(ana.raw)).not.toContain("_MARNM");
    expect(ana.names[1]).toMatchObject({ full: "Kovač", type: "married" });
  });

  it("falls back to the standard record form when the file has no married name at all", () => {
    const ds = dataset(FILE.replace("1 NAME /Rakar/\n2 TYPE married\n", ""));
    applyBatchAction(ds, ids, { kind: "addMarriedName" }, "5.5.1");
    expect(ds.individuals.get("@I1@")!.names[1]).toMatchObject({ full: "Kovač", type: "married" });
  });
});

describe("addMarriedName across unions", () => {
  /** @W1@ married twice — @FB@ (Kovač) in 1880 before @FA@ (Novak) in 1890,
   *  the reverse of the file order. @W2@'s union records no marriage and her
   *  child carries her own surname; @W3@'s is noted as a partnership. */
  const FILE = `0 HEAD
1 CHAR UTF-8
0 @W1@ INDI
1 NAME Marija /Kos/
1 SEX F
1 FAMS @FA@
1 FAMS @FB@
0 @M1@ INDI
1 NAME Anton /Novak/
1 SEX M
1 FAMS @FA@
0 @M2@ INDI
1 NAME Blaž /Kovač/
1 SEX M
1 FAMS @FB@
0 @W2@ INDI
1 NAME Neža /Potok/
1 SEX F
1 FAMS @FC@
0 @M3@ INDI
1 NAME Ciril /Rus/
1 SEX M
1 FAMS @FC@
0 @C1@ INDI
1 NAME Jera /Potok/
1 SEX F
1 FAMC @FC@
0 @W3@ INDI
1 NAME Ema /Sever/
1 SEX F
1 FAMS @FD@
0 @M4@ INDI
1 NAME Davorin /Turk/
1 SEX M
1 FAMS @FD@
0 @FA@ FAM
1 HUSB @M1@
1 WIFE @W1@
1 MARR
2 DATE 1890
0 @FB@ FAM
1 HUSB @M2@
1 WIFE @W1@
1 MARR
2 DATE 1880
0 @FC@ FAM
1 HUSB @M3@
1 WIFE @W2@
1 CHIL @C1@
0 @FD@ FAM
1 HUSB @M4@
1 WIFE @W3@
1 _MSTAT Partners
0 TRLR`;
  const ids = ["@W1@", "@W2@", "@W3@"];
  const surnamesOf = (ds: Dataset, id: string) =>
    (previewMarriedNames(ds, [id]).get(id) ?? []).map((s) => s.surname);

  it("takes a surname from every union, ordered by marriage date", () => {
    const ds = dataset(FILE);
    expect(surnamesOf(ds, "@W1@")).toEqual(["Kovač", "Novak"]);
    const res = applyBatchAction(ds, ids, { kind: "addMarriedName" }, "5.5.1");
    expect(res.changed).toBe(3);
    const w1 = ds.individuals.get("@W1@")!;
    expect(w1.names.map((n) => [n.full, n.type])).toEqual([
      ["Marija Kos", undefined], ["Kovač", "married"], ["Novak", "married"],
    ]);
    expect(marriedSurnamesOf(w1, ds)).toEqual(["Kovač", "Novak"]);
  });

  it("comma-joins several unions into the single _MARNM the tag convention has", () => {
    const ds = dataset(FILE.replace("0 @W3@ INDI\n1 NAME Ema /Sever/", "0 @W3@ INDI\n1 NAME Ema /Sever/\n2 _MARNM Turk"));
    applyBatchAction(ds, ["@W1@"], { kind: "addMarriedName" }, "5.5.1");
    const w1 = ds.individuals.get("@W1@")!;
    expect(w1.names).toHaveLength(1);
    expect(w1.names[0].married).toBe("Kovač, Novak");
  });

  it("adds the second marriage to a person already carrying the first name", () => {
    const ds = dataset(FILE.replace("1 NAME Marija /Kos/", "1 NAME Marija /Kos/\n1 NAME /Kovač/\n2 TYPE married"));
    expect(previewMarriedNames(ds, ["@W1@"]).get("@W1@")).toEqual([
      { surname: "Kovač", marriage: "married", byChildren: false, recorded: true },
      { surname: "Novak", marriage: "married", byChildren: false, recorded: false },
    ]);
    applyBatchAction(ds, ["@W1@"], { kind: "addMarriedName" }, "5.5.1");
    expect(marriedSurnamesOf(ds.individuals.get("@W1@")!, ds)).toEqual(["Kovač", "Novak"]);
  });

  it("reads the marriage evidence a union carries, or the one its children imply", () => {
    const ds = dataset(FILE);
    expect(unionMarriage(ds.families.get("@FA@")!)).toBe("married");
    expect(unionMarriage(ds.families.get("@FD@")!)).toBe("unmarried");
    // Nothing recorded on @FC@ — the child's surname is the only signal.
    expect(unionMarriage(ds.families.get("@FC@")!)).toBe("unknown");
    expect(unionMarriageByChildren(ds, ds.families.get("@FC@")!)).toBe("unmarried");
    // A child carrying the father's surname reads the other way.
    const married = dataset(FILE.replace("1 NAME Jera /Potok/", "1 NAME Jera /Rus/"));
    expect(unionMarriageByChildren(married, married.families.get("@FC@")!)).toBe("married");
  });

  it("leaves the doubtful people unchecked but keeps their preview", () => {
    const ds = dataset(FILE);
    const preview = previewMarriedNames(ds, ids);
    expect(readMarriedNames(preview.get("@W1@")!)).toMatchObject({ doubt: null, evidenced: true });
    expect(readMarriedNames(preview.get("@W2@")!)).toMatchObject({
      surnames: ["Rus"], doubt: "children", evidenced: false,
    });
    expect(readMarriedNames(preview.get("@W3@")!)).toMatchObject({
      surnames: ["Turk"], doubt: "partners", evidenced: false,
    });
    // An undocumented union is a doubt of its own, not a verdict.
    const bare = dataset(FILE.replace("1 _MSTAT Partners\n", ""));
    expect(readMarriedNames(previewMarriedNames(bare, ["@W3@"]).get("@W3@")!)).toMatchObject({
      doubt: "noMarriage", evidenced: false,
    });
  });

  it("filters on the events of the person's unions", () => {
    const ds = dataset(FILE);
    const rows = buildBatchRows(ds, nameOf);
    const match = (c: BatchCriterion[]) =>
      rows.filter((r) => matchesBatch(r, c, { lineSides: null, kinship: null, fullText: () => "" })).map((r) => r.id).sort();
    // The question the married-name action raises: partnered, but never married.
    expect(match([
      { kind: "relation", rel: "spouse", mode: "has" },
      { kind: "familyEvent", tag: "MARR", mode: "lacks" },
    ])).toEqual(["@M3@", "@M4@", "@W2@", "@W3@"]);
    // @FC@ records nothing at all; @FD@ at least carries a status.
    expect(match([{ kind: "familyEvent", tag: ANY_EVENT, mode: "lacks" }])).toEqual(["@C1@", "@M3@", "@W2@"]);
    expect(match([{ kind: "familyEvent", tag: "_MSTAT", mode: "has" }])).toEqual(["@M4@", "@W3@"]);
    // One union with a marriage is enough for "has".
    expect(match([{ kind: "familyEvent", tag: "MARR", mode: "has" }])).toEqual(["@M1@", "@M2@", "@W1@"]);
  });

  it("narrows a union's custom event by its name", () => {
    const ds = dataset(FILE.replace("1 _MSTAT Partners", "1 EVEN\n2 TYPE Separation"));
    const rows = buildBatchRows(ds, nameOf);
    const match = (c: BatchCriterion[]) =>
      rows.filter((r) => matchesBatch(r, c, { lineSides: null, kinship: null, fullText: () => "" })).map((r) => r.id).sort();
    expect(match([{ kind: "familyEvent", tag: "EVEN", mode: "has", text: "separ" }])).toEqual(["@M4@", "@W3@"]);
    expect(match([{ kind: "familyEvent", tag: "EVEN", mode: "has", text: "Partners" }])).toEqual([]);
    expect(match([
      { kind: "relation", rel: "spouse", mode: "has" },
      { kind: "familyEvent", tag: "EVEN", mode: "lacks", text: "Separation" },
    ])).not.toContain("@W3@");
    // Any event: the name also reads a vendor tag's value (`_MSTAT Partners`).
    const any = buildBatchRows(dataset(FILE), nameOf).filter((r) =>
      matchesBatch(r, [{ kind: "familyEvent", tag: ANY_EVENT, mode: "has", text: "partners" }], {
        lineSides: null, kinship: null, fullText: () => "",
      }),
    ).map((r) => r.id).sort();
    expect(any).toEqual(["@M4@", "@W3@"]);
  });

  it("counts a divorce and Brother's Keeper's flags as evidence either way", () => {
    const divorced = dataset(FILE.replace("1 _MSTAT Partners", "1 DIV\n2 DATE 1899"));
    expect(unionMarriage(divorced.families.get("@FD@")!)).toBe("married");
    const never = dataset(FILE.replace("1 _MSTAT Partners", "1 _NMR"));
    expect(unionMarriage(never.families.get("@FD@")!)).toBe("unmarried");
    const flagged = dataset(FILE.replace("1 _MSTAT Partners", "1 _MARRIED N"));
    expect(unionMarriage(flagged.families.get("@FD@")!)).toBe("unmarried");
  });
});

describe("applyBatchAction", () => {
  it("marks people deceased with an undated DEAT Y, skipping death evidence", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
1 DEAT
2 DATE 1900
0 @I2@ INDI
1 NAME B //
1 BIRT
2 DATE 1850
0 @I3@ INDI
1 NAME C //
1 BURI
0 TRLR`);
    const res = applyBatchAction(ds, ["@I1@", "@I2@", "@I3@"], { kind: "markDeceased" }, "5.5.1");
    expect(res.changed).toBe(1);
    expect(res.skipped).toBe(2);
    expect(res.patches.map((p) => p.id)).toEqual(["@I2@"]);
    const raw = ds.individuals.get("@I2@")!.raw;
    const deat = raw.children.find((c) => c.tag === "DEAT")!;
    expect(deat.value).toBe("Y");
    expect(deat.children).toEqual([]); // undated
    // The typed record follows: the `living` filter must not find @I2@ any more.
    expect(isDeceased(ds.individuals.get("@I2@")!)).toBe(true);
    const tags = raw.children.map((c) => c.tag);
    expect(tags.indexOf("BIRT")).toBeLessThan(tags.indexOf("DEAT")); // canonical order
    // Re-running is a no-op: everyone now carries death evidence.
    const again = applyBatchAction(ds, ["@I1@", "@I2@", "@I3@"], { kind: "markDeceased" }, "5.5.1");
    expect(again.changed).toBe(0);
    expect(again.patches).toEqual([]);
  });

  it("writes ABT birth estimates without chaining, skipping anyone dated", () => {
    // Three generations: only grandfather @I2@ is dated. His child @I1@ is
    // estimable (parent + a generation); @I1@'s child @I3@ has no dated
    // relative before the run, so estimating them would require chaining
    // off @I1@'s own fresh estimate.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Middle //
1 FAMC @F1@
1 FAMS @F2@
0 @I2@ INDI
1 NAME Grandpa //
1 SEX M
1 FAMS @F1@
1 BIRT
2 DATE 1850
0 @I3@ INDI
1 NAME Youngest //
1 FAMC @F2@
0 @I4@ INDI
1 NAME Undated Birt //
1 BIRT
2 PLAC Kranj
1 FAMS @F3@
0 @I5@ INDI
1 NAME Dated Spouse //
1 SEX F
1 BIRT
2 DATE 12 MAY 1880
1 FAMS @F3@
0 @F1@ FAM
1 HUSB @I2@
1 CHIL @I1@
0 @F2@ FAM
1 HUSB @I1@
1 CHIL @I3@
0 @F3@ FAM
1 HUSB @I4@
1 WIFE @I5@
0 TRLR`);
    const ids = ["@I1@", "@I2@", "@I3@", "@I4@", "@I5@"];
    const res = applyBatchAction(ds, ids, { kind: "estimateBirth" }, "5.5.1");
    // @I1@ from father 1850, @I4@ from spouse 1880; @I2@/@I5@ dated, @I3@ unestimable.
    expect(res.changed).toBe(2);
    expect(res.skipped).toBe(3);
    expect(res.patches.map((p) => p.id).sort()).toEqual(["@I1@", "@I4@"]);
    const birtOf = (id: string) => ds.individuals.get(id)!.raw.children.find((c) => c.tag === "BIRT")!;
    // Father 1850 + a father's age (30) = 1880.
    expect(birtOf("@I1@").children.map((c) => [c.tag, c.value])).toEqual([["DATE", "ABT 1880"]]);
    // The undated BIRT node gained a DATE and kept its place: a husband five
    // years older than his 1880 wife.
    expect(birtOf("@I4@").children.map((c) => [c.tag, c.value])).toEqual([
      ["DATE", "ABT 1875"],
      ["PLAC", "Kranj"],
    ]);
    // @I5@'s recorded date is untouched.
    expect(birtOf("@I5@").children).toEqual([{ level: 2, tag: "DATE", value: "12 MAY 1880", children: [] }]);
    // Re-running reaches @I3@ through @I1@'s now-written estimate; the rest skip.
    const again = applyBatchAction(ds, ids, { kind: "estimateBirth" }, "5.5.1");
    expect(again.changed).toBe(1);
    expect(again.skipped).toBe(4);
    expect(birtOf("@I3@").children.map((c) => [c.tag, c.value])).toEqual([["DATE", "ABT 1910"]]);
  });

  it("rounds every ABT estimate, anchoring siblings on a dated sibling where one exists", () => {
    // Family A: dated mother, three undated children — all would share
    // 1850+25=1875; instead they spread a step apart in listed order.
    // Family B: parents undated, first child dated 1882 — the other two anchor
    // on that sibling, and the father estimates from his child as before.
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @M1@ INDI
1 NAME Mother //
1 SEX F
1 BIRT
2 DATE 1850
1 FAMS @FA@
0 @C1@ INDI
1 NAME First //
1 FAMC @FA@
0 @C2@ INDI
1 NAME Second //
1 FAMC @FA@
0 @C3@ INDI
1 NAME Third //
1 FAMC @FA@
0 @P1@ INDI
1 NAME Father //
1 SEX M
1 FAMS @FB@
0 @D1@ INDI
1 NAME Dated //
1 FAMC @FB@
1 BIRT
2 DATE 1882
0 @C4@ INDI
1 NAME Fourth //
1 FAMC @FB@
0 @C5@ INDI
1 NAME Fifth //
1 FAMC @FB@
0 @FA@ FAM
1 WIFE @M1@
1 CHIL @C1@
1 CHIL @C2@
1 CHIL @C3@
0 @FB@ FAM
1 HUSB @P1@
1 CHIL @D1@
1 CHIL @C4@
1 CHIL @C5@
0 TRLR`);
    const ids = ["@C1@", "@C2@", "@C3@", "@C4@", "@C5@", "@P1@"];
    // The preview is a pure dry-run: it reports the exact years the action
    // then writes, and dated @D1@ (queried too) gets no entry.
    const preview = previewBirthEstimates(ds, [...ids, "@D1@"]);
    expect(Object.fromEntries(preview)).toEqual({
      "@C1@": 1875, "@C2@": 1875, "@C3@": 1875, "@C4@": 1885, "@C5@": 1885, "@P1@": 1850,
    });
    expect(ds.individuals.get("@C1@")!.raw.children.some((c) => c.tag === "BIRT")).toBe(false);
    const res = applyBatchAction(ds, ids, { kind: "estimateBirth" }, "5.5.1");
    expect(res.changed).toBe(6);
    expect(res.skipped).toBe(0);
    const abtOf = (id: string) =>
      ds.individuals.get(id)!.raw.children.find((c) => c.tag === "BIRT")!.children[0].value;
    // Every ABT estimate lands on a year ending in 0 or 5, so siblings share the 1875 guess.
    expect([abtOf("@C1@"), abtOf("@C2@"), abtOf("@C3@")]).toEqual(["ABT 1875", "ABT 1875", "ABT 1875"]);
    // Anchored after the dated 1882 sibling (1883, 1884), then rounded —
    // even though no parent is dated and estimateBirthYear finds nothing.
    expect([abtOf("@C4@"), abtOf("@C5@")]).toEqual(["ABT 1885", "ABT 1885"]);
    // The father's estimate comes from his own child (1882 − 30) — no sibling adjustment.
    expect(abtOf("@P1@")).toBe("ABT 1850");
  });

  it("finds people by additional-name type and retypes those names to a standard one", () => {
    for (const vers of ["5.5.1", "7.0"] as const) {
      const head = vers === "7.0"
        ? "0 HEAD\n1 GEDC\n2 VERS 7.0\n"
        : "0 HEAD\n1 SOUR TEST\n1 SUBM @U1@\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n0 @U1@ SUBM\n1 NAME Test\n";
      // 7.0 keeps a word outside its enumeration as OTHER + PHRASE.
      const variation = vers === "7.0" ? "2 TYPE OTHER\n3 PHRASE variation" : "2 TYPE variation";
      const ds = dataset(`${head}0 @I1@ INDI
1 NAME Janez /Novak/
1 NAME Johann /Nowak/
${variation}
1 NAME Hans /Nowak/
${variation}
0 @I2@ INDI
1 NAME Ana /Kos/
1 NAME Ana /Kosova/
2 TYPE ${vers === "7.0" ? "MARRIED" : "married"}
0 TRLR`);
      const rows = buildBatchRows(ds, nameOf);
      const ctx = { lineSides: null, kinship: null, fullText: fullTextLookup(ds) };
      const pick = (c: BatchCriterion) => rows.filter((r) => matchesBatch(r, [c], ctx)).map((r) => r.id);
      expect(pick({ kind: "nameType", type: "variation", mode: "has" })).toEqual(["@I1@"]);
      expect(pick({ kind: "nameType", type: "variation", mode: "lacks" })).toEqual(["@I2@"]);
      expect(pick({ kind: "nameType", type: "married", mode: "has" })).toEqual(["@I2@"]);

      const res = applyBatchAction(ds, ["@I1@", "@I2@"], { kind: "convertNameType", fromType: "variation", toType: "aka" }, vers);
      expect(res.changed).toBe(1);
      expect(res.skipped).toBe(1);
      const types = ds.individuals.get("@I1@")!.raw.children
        .filter((c) => c.tag === "NAME").slice(1)
        .map((n) => n.children.find((c) => c.tag === "TYPE")!);
      expect(types.map((t) => [t.value, t.children.length])).toEqual(
        Array(2).fill([vers === "7.0" ? "AKA" : "aka", 0]),
      );
      expect(ds.individuals.get("@I1@")!.names.slice(1).map(nameTypeKey)).toEqual(["aka", "aka"]);
      expect(validateConformance(ds).filter((i) => i.recordId === "@I1@")).toEqual([]);
      expect(res.patches.some((p) => p.id === "@I1@")).toBe(true);
      // Nothing left to convert on a second run.
      expect(applyBatchAction(ds, ["@I1@"], { kind: "convertNameType", fromType: "variation", toType: "aka" }, vers).changed).toBe(0);
    }
  });

  it("converts a name type to 'other' under a word of the reader's own", () => {
    for (const vers of ["5.5.1", "7.0"] as const) {
      const ds = dataset(`0 HEAD
1 GEDC
2 VERS ${vers}
0 @I1@ INDI
1 NAME Janez /Novak/
1 NAME Janez /Mlinar/
2 TYPE family
0 TRLR`);
      const res = applyBatchAction(ds, ["@I1@"], { kind: "convertNameType", fromType: "family", toType: "other", phrase: " hišno ime " }, vers);
      expect(res.changed).toBe(1);
      const type = ds.individuals.get("@I1@")!.raw.children.filter((c) => c.tag === "NAME")[1].children.find((c) => c.tag === "TYPE")!;
      // 7.0 words its OTHER in a PHRASE; in 5.5.1 the type is the word.
      expect([type.value, type.children.map((c) => `${c.tag} ${c.value}`)]).toEqual(
        vers === "7.0" ? ["OTHER", ["PHRASE hišno ime"]] : ["hišno ime", []],
      );
      expect(ds.individuals.get("@I1@")!.names.slice(1).map(nameTypeKey)).toEqual(["hišno ime"]);
      expect(validateConformance(ds).filter((i) => i.recordId === "@I1@")).toEqual([]);
    }
  });

  it("converts vendor events to a named EVEN, keeping the substructure", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
1 _FNRL
2 DATE 1 JAN 1900
2 PLAC Kranj
0 @I2@ INDI
1 NAME B //
1 _INTE
2 DATE 1950
0 TRLR`);
    const res = applyBatchAction(ds, ["@I1@", "@I2@"], {
      kind: "convertEvent", fromTag: "_FNRL", toTag: "EVEN", type: "Funeral",
    }, "5.5.1");
    expect(res.changed).toBe(1);
    expect(res.skipped).toBe(1); // @I2@ has no _FNRL
    const even = ds.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "EVEN")!;
    expect(even.children.map((c) => [c.tag, c.value])).toEqual([
      ["TYPE", "Funeral"],
      ["DATE", "1 JAN 1900"],
      ["PLAC", "Kranj"],
    ]);
    // Re-running finds nothing left to convert.
    const again = applyBatchAction(ds, ["@I1@", "@I2@"], {
      kind: "convertEvent", fromTag: "_FNRL", toTag: "EVEN", type: "Funeral",
    }, "5.5.1");
    expect(again.changed).toBe(0);

    // Standard targets take no TYPE — the tag itself is the name.
    applyBatchAction(ds, ["@I2@"], { kind: "convertEvent", fromTag: "_INTE", toTag: "BURI", type: "x" }, "5.5.1");
    const buri = ds.individuals.get("@I2@")!.raw.children.find((c) => c.tag === "BURI")!;
    expect(buri.children.map((c) => c.tag)).toEqual(["DATE"]);
    // The typed records follow the raw tree, so the panel's own event filters see the new tags.
    expect(ds.individuals.get("@I1@")!.events.map((e) => e.tag)).toEqual(["EVEN"]);
    expect(ds.individuals.get("@I2@")!.events.map((e) => e.tag)).toEqual(["BURI"]);
  });

  it("converts a family event in every union of a picked partner, each union once", () => {
    for (const vers of ["5.5.1", "7.0"] as const) {
      const head = vers === "7.0"
        ? "0 HEAD\n1 GEDC\n2 VERS 7.0\n"
        : "0 HEAD\n1 SOUR TEST\n1 SUBM @U1@\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n0 @U1@ SUBM\n1 NAME Test\n";
      const ds = dataset(`${head}0 @I1@ INDI
1 NAME Erik //
1 FAMS @F1@
0 @I2@ INDI
1 NAME Dunja //
1 FAMS @F1@
0 @I3@ INDI
1 NAME Ana //
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 SEPA
2 DATE 2010
0 TRLR`);
      const res = applyBatchAction(ds, ["@I1@", "@I2@", "@I3@"], {
        kind: "convertEvent", fromTag: "SEPA", toTag: "EVEN", type: "Ločeno življenje",
      }, vers);
      expect(res.changed).toBe(2);
      expect(res.skipped).toBe(1);
      const fam = ds.families.get("@F1@")!;
      expect(fam.raw.children.filter((c) => c.tag === "EVEN").map((e) => e.children.map((c) => [c.tag, c.value])))
        .toEqual([[["TYPE", "Ločeno življenje"], ["DATE", "2010"]]]);
      expect(fam.events.map((e) => e.tag)).toEqual(["EVEN"]);
      expect(validateConformance(ds).filter((i) => i.sample === "SEPA" || i.sample === "EVEN")).toEqual([]);
      // Undo puts the family back.
      expect(res.patches.some((p) => p.type === "family" && p.id === "@F1@")).toBe(true);
    }
  });

  it("keeps the line value where the target holds one, and makes it a note where it does not", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
1 NOBI Velika plaketa Občine Preddvor
2 DATE 2025
1 _INTE Žale
2 DATE 1950
1 _FNRL Y
2 DATE 1950
0 TRLR`);
    applyBatchAction(ds, ["@I1@"], { kind: "convertEvent", fromTag: "NOBI", toTag: "EVEN", type: "Priznanje" }, "5.5.1");
    applyBatchAction(ds, ["@I1@"], { kind: "convertEvent", fromTag: "_INTE", toTag: "BURI" }, "5.5.1");
    applyBatchAction(ds, ["@I1@"], { kind: "convertEvent", fromTag: "_FNRL", toTag: "BURI" }, "5.5.1");
    const raw = ds.individuals.get("@I1@")!.raw.children;
    const even = raw.find((c) => c.tag === "EVEN")!;
    expect(even.value).toBe("Velika plaketa Občine Preddvor");
    const [buri, fnrl] = raw.filter((c) => c.tag === "BURI");
    expect(buri.value).toBeUndefined();
    expect(buri.children.map((c) => [c.tag, c.value])).toEqual([["DATE", "1950"], ["NOTE", "Žale"]]);
    // A bare Y only said the event happened, which the event still says.
    expect(fnrl.value).toBeUndefined();
    expect(fnrl.children.map((c) => c.tag)).toEqual(["DATE"]);
  });

  it("counts the program's own tags without an underscore as non-standard events", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
1 LATR Pogodba o vzdrževanju
0 @I2@ INDI
1 NAME B //
1 BIRT
2 DATE 1900
0 TRLR`);
    const rows = buildBatchRows(ds, nameOf);
    const has = rows.filter((r) => matchesBatch(r, [{ kind: "event", tag: ANY_VENDOR_EVENT, mode: "has" }], { lineSides: null, kinship: null, fullText: () => "" }));
    expect(has.map((r) => r.id)).toEqual(["@I1@"]);
  });

  it("attaches an existing shared image as a pointer and skips holders", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
1 OBJE @O1@
0 @I2@ INDI
1 NAME B //
0 @O1@ OBJE
1 FILE maternal.png
0 TRLR`);
    const res = applyBatchAction(ds, ["@I1@", "@I2@"], { kind: "addMedia", xref: "@O1@", file: "maternal.png" }, "5.5.1");
    expect(res.changed).toBe(1);
    expect(res.skipped).toBe(1);
    expect(res.patches).toHaveLength(1);
    expect(res.patches[0].id).toBe("@I2@");
    const objes = ds.individuals.get("@I2@")!.raw.children.filter((c) => c.tag === "OBJE");
    expect(objes.map((o) => o.value)).toEqual(["@O1@"]);
    // Re-running is a no-op: everyone already carries the image.
    const again = applyBatchAction(ds, ["@I1@", "@I2@"], { kind: "addMedia", xref: "@O1@", file: "maternal.png" }, "5.5.1");
    expect(again.changed).toBe(0);
    expect(again.patches).toEqual([]);
  });

  it("creates a shared record for a new image in a shared-style file", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
0 TRLR`);
    const res = applyBatchAction(ds, ["@I1@"], { kind: "addMedia", file: "paternal.png", title: "Paternal line" }, "5.5.1");
    expect(res.changed).toBe(1);
    const created = res.patches.find((p) => p.type === "record");
    expect(created).toBeDefined();
    expect(created!.before).toBeNull();
    const ptr = ds.individuals.get("@I1@")!.raw.children.find((c) => c.tag === "OBJE")!.value;
    expect(ptr).toBe(created!.id);
  });

  it("attaches inline in an inline-style file", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
1 OBJE
2 FILE existing.jpg
0 @I2@ INDI
1 NAME B //
0 TRLR`);
    const res = applyBatchAction(ds, ["@I2@"], { kind: "addMedia", file: "maternal.png" }, "5.5.1");
    expect(res.changed).toBe(1);
    const obje = ds.individuals.get("@I2@")!.raw.children.find((c) => c.tag === "OBJE")!;
    expect(obje.value).toBeUndefined();
    expect(obje.children.find((c) => c.tag === "FILE")?.value).toBe("maternal.png");
  });

  it.each(["5.5.1", "7.0"] as const)("leaves an inline-style file nothing strict %s can find", (version) => {
    // A file of inline media set to a strict target: 7.0 has no inline block,
    // so the new image is a media record there, and an inline one in 5.5.1.
    const ds = dataset(`0 HEAD
1 GEDC
2 VERS ${version}
0 @I1@ INDI
1 NAME A //
0 @I2@ INDI
1 NAME B //
0 TRLR`);
    const before = validateConformance(ds);
    // The inline habit, added after the baseline: 7.0 reports it on its own.
    const habit = { level: 1, tag: "OBJE", children: [{ level: 2, tag: "FILE", value: "existing.jpg", children: [{ level: 3, tag: "FORM", value: "jpg", children: [] }] }] };
    ds.individuals.get("@I1@")!.raw.children.push(habit);
    const res = applyBatchAction(ds, ["@I2@"], { kind: "addMedia", file: "maternal.png" }, version);
    expect(res.changed).toBe(1);
    const obje = ds.individuals.get("@I2@")!.raw.children.find((c) => c.tag === "OBJE")!;
    if (version === "7.0") expect(obje.value).toMatch(/^@O\d+@$/);
    else expect(obje.value).toBeUndefined();
    ds.individuals.get("@I1@")!.raw.children.pop();
    expect(validateConformance(ds)).toEqual(before);
  });

  it("adds a source citation with a page, skipping existing citers", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
1 SOUR @S1@
0 @I2@ INDI
1 NAME B //
0 @S1@ SOUR
1 TITL Book
0 TRLR`);
    const res = applyBatchAction(ds, ["@I1@", "@I2@"], { kind: "addSource", xref: "@S1@", page: "fol. 12" }, "5.5.1");
    expect(res.changed).toBe(1);
    expect(res.skipped).toBe(1);
    const cite = ds.individuals.get("@I2@")!.raw.children.find((c) => c.tag === "SOUR")!;
    expect(cite.value).toBe("@S1@");
    expect(cite.children.find((c) => c.tag === "PAGE")?.value).toBe("fol. 12");
  });

  it("creates a new source from a title once, for all targets", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
0 @I2@ INDI
1 NAME B //
0 TRLR`);
    const res = applyBatchAction(ds, ["@I1@", "@I2@"], { kind: "addSource", title: "Status animarum" }, "5.5.1");
    expect(res.changed).toBe(2);
    const sours = ds.records.filter((r) => r.tag === "SOUR" && r.xref);
    expect(sours).toHaveLength(1);
    expect(res.patches.filter((p) => p.type === "record")).toHaveLength(1);
  });

  it("removes an image by xref or resolved file, record- and event-level", () => {
    const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME A //
1 OBJE @O1@
1 BIRT
2 DATE 1900
2 OBJE @O1@
0 @I2@ INDI
1 NAME B //
1 OBJE
2 FILE died-young.png
0 @I3@ INDI
1 NAME C //
1 OBJE @O2@
0 @O1@ OBJE
1 FILE died-young.png
0 @O2@ OBJE
1 FILE other.png
0 TRLR`);
    const res = applyBatchAction(ds, ["@I1@", "@I2@", "@I3@"], { kind: "removeMedia", xref: "@O1@", file: "died-young.png" }, "5.5.1");
    expect(res.changed).toBe(2);
    expect(res.skipped).toBe(1);
    const hasObje = (id: string) =>
      JSON.stringify(ds.individuals.get(id)!.raw).includes("OBJE");
    expect(hasObje("@I1@")).toBe(false);
    expect(hasObje("@I2@")).toBe(false);
    expect(hasObje("@I3@")).toBe(true);
    // The shared record itself survives.
    expect(ds.records.some((r) => r.tag === "OBJE" && r.xref === "@O1@")).toBe(true);
  });
});

describe("anyField criterion", () => {
  const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Kos/
1 OCCU Župnik
1 BIRT
2 SOUR @S1@
3 PAGE Knjiga krstov, folio 12
0 @I2@ INDI
1 NAME Jože /Novak/
1 NOTE @N1@
0 @I3@ INDI
1 NAME Marko /Kos/
1 RESI
2 ADDR Glavni trg 3
1 FAMS @F1@
0 @I4@ INDI
1 NAME Mojca /Kos/
1 FAMS @F1@
0 @I5@ INDI
1 NAME Luka /Kos/
1 FAMC @F1@
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I4@
1 CHIL @I5@
1 MARR
2 DATE 1890
2 PLAC Šmarje pri Jelšah
2 NOTE Priči Janez in Polona
0 @N1@ NOTE Emigriral v Ameri
1 CONC ko leta 1905
0 @S1@ SOUR
1 TITL Matricula
0 TRLR`);
  const rows = buildBatchRows(ds, nameOf);
  const ctx = { lineSides: null, kinship: null, fullText: fullTextLookup(ds) };
  const match = (text: string) =>
    rows.filter((r) => matchesBatch(r, [{ kind: "anyField", text }], ctx)).map((r) => r.id).sort();

  it("finds text in any line of the record, accent-blind", () => {
    expect(match("zupnik")).toEqual(["@I1@"]);
    expect(match("folio 12")).toEqual(["@I1@"]);
    expect(match("glavni")).toEqual(["@I3@"]);
  });

  it("reads a shared note in place of its pointer, continuations joined", () => {
    expect(match("ameriko")).toEqual(["@I2@"]);
  });

  it("needs every term, in any order, and names count too", () => {
    expect(match("trg kos")).toEqual(["@I3@"]);
    expect(match("kos")).toEqual(["@I1@", "@I3@", "@I4@", "@I5@"]);
  });

  it("reads the events of the unions a person is a partner in, not their children's", () => {
    expect(match("smarje")).toEqual(["@I3@", "@I4@"]);
    expect(match("polona 1890")).toEqual(["@I3@", "@I4@"]);
    expect(match("mojca smarje")).toEqual(["@I4@"]);
  });

  it("does not match pointers or the cited source's own record", () => {
    expect(match("@S1@")).toEqual([]);
    expect(match("matricula")).toEqual([]);
  });
});

describe("marriage dates: undated/estimated filter and the marriage estimate", () => {
  /** @FA@ no marriage, children born 1885 and ABT 1880; @FB@ married BEF
   *  1900 though a child came in 1890; @FC@ married exactly; @FD@ MARR
   *  without a date and nothing dated; @FE@ married ABT 1870 with a child;
   *  @FG@ childless, wife born 1852; @FH@ one child born ABT 1883; @FS@ a
   *  mother alone with a child born 1890; @FN@ a couple with a child born
   *  1880 and no marriage recorded. @FA@, @FG@, @FH@ record an undated
   *  marriage. Each @Fx@ but @FS@ names a partner @x0@. */
  const file = (vers: string) => `0 HEAD
1 SOUR TEST
1 GEDC
2 VERS ${vers}
${vers === "5.5.1" ? "2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n" : ""}0 @A1@ INDI
1 NAME Ana /A/
1 SEX F
1 FAMS @FA@
0 @A2@ INDI
1 NAME Jože /A/
1 SEX M
1 FAMS @FA@
0 @A3@ INDI
1 NAME Mici /A/
1 BIRT
2 DATE 12 MAR 1885
1 FAMC @FA@
0 @A4@ INDI
1 NAME Tone /A/
1 BIRT
2 DATE ABT 1880
1 FAMC @FA@
0 @B1@ INDI
1 NAME Neža /B/
1 SEX F
1 FAMS @FB@
0 @B2@ INDI
1 NAME Jaka /B/
1 BIRT
2 DATE 1890
1 FAMC @FB@
0 @C1@ INDI
1 NAME Rozi /C/
1 SEX F
1 FAMS @FC@
0 @C2@ INDI
1 NAME Lojze /C/
1 BIRT
2 DATE 1881
1 FAMC @FC@
0 @D1@ INDI
1 NAME Pepca /D/
1 SEX F
1 FAMS @FD@
0 @E1@ INDI
1 NAME Mina /E/
1 SEX F
1 FAMS @FE@
0 @E2@ INDI
1 NAME Franc /E/
1 BIRT
2 DATE 1875
1 FAMC @FE@
0 @G1@ INDI
1 NAME Urša /G/
1 SEX F
1 BIRT
2 DATE 3 JUN 1852
1 FAMS @FG@
0 @H1@ INDI
1 NAME Matija /H/
1 SEX M
1 FAMS @FH@
0 @H2@ INDI
1 NAME Jera /H/
1 BIRT
2 DATE ABT 1883
1 FAMC @FH@
0 @B0@ INDI
1 NAME Partner /B/
1 SEX M
1 FAMS @FB@
0 @C0@ INDI
1 NAME Partner /C/
1 SEX M
1 FAMS @FC@
0 @D0@ INDI
1 NAME Partner /D/
1 SEX M
1 FAMS @FD@
0 @E0@ INDI
1 NAME Partner /E/
1 SEX M
1 FAMS @FE@
0 @G0@ INDI
1 NAME Partner /G/
1 SEX M
1 FAMS @FG@
0 @H0@ INDI
1 NAME Partner /H/
1 SEX F
1 FAMS @FH@
0 @S1@ INDI
1 NAME Samec /S/
0 @S2@ INDI
1 NAME Marjeta /S/
1 SEX F
1 FAMS @FS@
0 @S3@ INDI
1 NAME Janez /S/
1 BIRT
2 DATE 1 JAN 1890
1 FAMC @FS@
0 @N0@ INDI
1 NAME Nace /N/
1 SEX M
1 FAMS @FN@
0 @N1@ INDI
1 NAME Neža /N/
1 SEX F
1 FAMS @FN@
0 @N2@ INDI
1 NAME Nik /N/
1 BIRT
2 DATE 1880
1 FAMC @FN@
0 @FN@ FAM
1 HUSB @N0@
1 WIFE @N1@
1 CHIL @N2@
0 @FS@ FAM
1 WIFE @S2@
1 CHIL @S3@
0 @FG@ FAM
1 HUSB @G0@
1 WIFE @G1@
1 MARR
0 @FH@ FAM
1 HUSB @H1@
1 WIFE @H0@
1 CHIL @H2@
1 MARR Y
0 @FA@ FAM
1 HUSB @A2@
1 WIFE @A1@
1 CHIL @A4@
1 CHIL @A3@
1 MARR Y
0 @FB@ FAM
1 HUSB @B0@
1 WIFE @B1@
1 CHIL @B2@
1 MARR
2 DATE BEF 1900
0 @FC@ FAM
1 HUSB @C0@
1 WIFE @C1@
1 CHIL @C2@
1 MARR
2 DATE 4 FEB 1880
0 @FD@ FAM
1 HUSB @D0@
1 WIFE @D1@
1 MARR Y
0 @FE@ FAM
1 HUSB @E0@
1 WIFE @E1@
1 CHIL @E2@
1 MARR
2 DATE ABT 1870
0 TRLR
`;
  const ctx = { lineSides: null, kinship: null, fullText: () => "" };
  const match = (ds: Dataset, c: BatchCriterion[]) =>
    buildBatchRows(ds, nameOf).filter((r) => matchesBatch(r, c, ctx)).map((r) => r.id).sort();

  it("finds unions whose marriage is recorded undated, or only estimated", () => {
    const ds = dataset(file("5.5.1"));
    // A union with no marriage at all (@FN@, @FS@) is not "undated".
    expect(match(ds, [{ kind: "familyEvent", tag: "MARR", mode: "undated" }])).toEqual([
      "@A1@", "@A2@", "@D0@", "@D1@", "@G0@", "@G1@", "@H0@", "@H1@",
    ]);
    expect(match(ds, [{ kind: "familyEvent", tag: "MARR", mode: "estimated" }])).toEqual([
      "@B0@", "@B1@", "@E0@", "@E1@",
    ]);
  });

  it("previews the strongest estimate per family, once per family", () => {
    const ds = dataset(file("5.5.1"));
    const all = ["@A1@", "@A2@", "@B1@", "@C1@", "@D1@", "@E1@", "@G1@", "@H1@", "@S1@", "@S2@", "@N1@"];
    expect([...previewMarriageEstimates(ds, all)]).toEqual([
      // ABT 1880 is a guess, so the exact 12 MAR 1885 bounds the marriage; the late BEF is corrected.
      ["@FA@", "BEF 12 MAR 1885"],
      ["@FB@", "BEF 1890"],
      // Wife 1852 + 25 = 1877; child ABT 1883 − 2 = 1881 — both rounded to 0 or 5.
      ["@FG@", "ABT 1875"],
      ["@FH@", "ABT 1880"],
      // @FS@ names one parent; @FN@ records no marriage: neither gets one.
    ]);
  });

  it("corrects an estimate the eldest child was born before, counting born children only", () => {
    const ds = dataset(`0 HEAD\n1 SOUR TEST\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n` +
      "0 @H@ INDI\n1 NAME Mož /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @W@ INDI\n1 NAME Žena /Novak/\n1 SEX F\n1 FAMS @F1@\n" +
      "0 @K@ INDI\n1 NAME Otrok /Novak/\n1 SEX M\n1 BIRT\n2 DATE 3 MAY 1770\n1 FAMC @F1@\n" +
      "0 @A@ INDI\n1 NAME Posvojenec /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1760\n1 FAMC @F1@\n2 PEDI adopted\n" +
      "0 @F1@ FAM\n1 HUSB @H@\n1 WIFE @W@\n1 MARR\n2 DATE ABT 1775\n1 CHIL @A@\n1 CHIL @K@\n0 TRLR\n");
    expect([...previewMarriageEstimates(ds, ["@H@"])]).toEqual([["@F1@", "BEF 3 MAY 1770"]]);
    applyBatchAction(ds, ["@H@"], { kind: "estimateMarriage" }, "5.5.1");
    expect([...previewMarriageEstimates(ds, ["@H@"])]).toEqual([]);
    expect(validateConformance(ds)).toEqual([]);
  });

  it.each(["5.5.1", "7.0"])("writes the estimates as conformant %s", (vers) => {
    const ds = dataset(file(vers));
    const ids = ["@A1@", "@A2@", "@B1@", "@C1@", "@D1@", "@G1@", "@H1@", "@S1@", "@S2@", "@N1@"];
    const res = applyBatchAction(ds, ids, { kind: "estimateMarriage" }, "5.5.1");
    expect(res).toMatchObject({ changed: 5, skipped: 5 });
    expect(res.patches).toHaveLength(4);
    const marr = (id: string) => ds.families.get(id)!.events.find((e) => e.tag === "MARR")?.date?.raw;
    expect(marr("@FA@")).toBe("BEF 12 MAR 1885");
    expect(marr("@FB@")).toBe("BEF 1890");
    expect(marr("@FC@")).toBe("4 FEB 1880");
    expect(match(ds, [{ kind: "familyEvent", tag: "MARR", mode: "undated" }])).toEqual(["@D0@", "@D1@"]);
    expect(ds.families.get("@FN@")!.events.some((e) => e.tag === "MARR")).toBe(false);
    expect(validateConformance(ds)).toEqual([]);
    // Running again finds nothing left to do.
    expect(applyBatchAction(ds, ["@A1@", "@B1@"], { kind: "estimateMarriage" }, "5.5.1").changed).toBe(0);
  });
});

describe("sources on one event", () => {
  /** @I1@ birth with a source; @I2@ birth without; @I3@ no birth, married
   *  with a cited marriage to @I4@; @I5@ a source on the record only. */
  const ds = dataset(`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /A/
1 BIRT
2 DATE 1850
2 SOUR @S1@
0 @I2@ INDI
1 NAME Jože /B/
1 BIRT
2 DATE 1851
0 @I3@ INDI
1 NAME Mici /C/
1 FAMS @F1@
0 @I4@ INDI
1 NAME Tone /C/
1 FAMS @F1@
0 @I5@ INDI
1 NAME Lojze /D/
1 SOUR @S1@
0 @F1@ FAM
1 HUSB @I4@
1 WIFE @I3@
1 MARR
2 SOUR @S1@
0 @S1@ SOUR
1 TITL Krstna knjiga
0 TRLR`);
  const rows = buildBatchRows(ds, nameOf);
  const match = (c: BatchCriterion[]) =>
    rows.filter((r) => matchesBatch(r, c, { lineSides: null, kinship: null, fullText: () => "" })).map((r) => r.id).sort();

  it("finds the births with and without a cited source", () => {
    expect(match([{ kind: "sources", mode: "eventHas", tag: "BIRT" }])).toEqual(["@I1@"]);
    // Without a source on the birth — an undocumented birth or none recorded at all.
    expect(match([{ kind: "sources", mode: "eventLacks", tag: "BIRT" }])).toEqual(["@I2@", "@I3@", "@I4@", "@I5@"]);
  });

  it("reads a union's events for the partners", () => {
    expect(match([{ kind: "sources", mode: "eventHas", tag: "MARR" }])).toEqual(["@I3@", "@I4@"]);
  });
});

describe("convertEvent: a vendor tag on people and on families alike", () => {
  const FILE = `0 HEAD
1 GEDC
2 VERS 5.5.1
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 _WORK weaver
1 FAMS @F1@
0 @F1@ FAM
1 WIFE @I1@
1 _WORK farm
0 TRLR
`;

  it("becomes a person's standard tag on the person only", () => {
    const ds = dataset(FILE);
    applyBatchAction(ds, ["@I1@"], { kind: "convertEvent", fromTag: "_WORK", toTag: "OCCU" }, "5.5.1");
    expect(ds.individuals.get("@I1@")!.raw.children.map((c) => c.tag)).toContain("OCCU");
    // An occupation is no line of a family's: its `_WORK` stays as it was.
    expect(ds.families.get("@F1@")!.raw.children.map((c) => c.tag)).toEqual(["WIFE", "_WORK"]);
    expect(validateConformance(ds).filter((i) => i.category === "misplacedTag")).toEqual([]);
  });

  it("becomes a generic event on both, which both may carry", () => {
    const ds = dataset(FILE);
    applyBatchAction(ds, ["@I1@"], { kind: "convertEvent", fromTag: "_WORK", toTag: "EVEN", type: "Work" }, "5.5.1");
    expect(ds.individuals.get("@I1@")!.raw.children.map((c) => c.tag)).toContain("EVEN");
    expect(ds.families.get("@F1@")!.raw.children.map((c) => c.tag)).toEqual(["WIFE", "EVEN"]);
  });
});

describe("batch media and source actions keep the typed person current", () => {
  const load = () => buildDataset(parseGedcom(new TextEncoder().encode(
    "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 @S1@ SOUR\n1 TITL Book\n0 @O1@ OBJE\n1 FILE https://example.com/a.jpg\n2 FORM jpg\n" +
      "0 @O2@ OBJE\n1 FILE photo.jpg\n2 FORM jpg\n0 @I1@ INDI\n1 NAME A /B/\n1 OBJE @O1@\n0 TRLR\n",
  ).buffer));

  it("addSource shows the new citation on the person", () => {
    const ds = load();
    applyBatchAction(ds, ["@I1@"], { kind: "addSource", xref: "@S1@", page: "p1" }, "5.5.1");
    expect((ds.individuals.get("@I1@")!.sources ?? []).map((s) => s.sourceId)).toContain("@S1@");
  });

  it("removeMedia drops the removed link from the person", () => {
    const ds = load();
    expect(ds.individuals.get("@I1@")!.links).toContain("https://example.com/a.jpg");
    applyBatchAction(ds, ["@I1@"], { kind: "removeMedia", xref: "@O1@" }, "5.5.1");
    expect(ds.individuals.get("@I1@")!.links ?? []).not.toContain("https://example.com/a.jpg");
  });

  it("addMedia shows the new media on the person", () => {
    const ds = load();
    applyBatchAction(ds, ["@I1@"], { kind: "addMedia", file: "https://example.com/b.jpg" }, "5.5.1");
    expect(ds.individuals.get("@I1@")!.links ?? []).toContain("https://example.com/b.jpg");
  });
});

describe("births a note calls estimated", () => {
  // @E1@ exact date + inline note; @E2@ ABT + note; @E3@ exact date + shared
  // note (also named by @E4@'s death); @E4@ exact, no note; @E5@ undated + note;
  // @E6@ no birth; @E7@ CAL + note.
  const FILE = `0 HEAD
1 GEDC
2 VERS 5.5.1
2 FORM LINEAGE-LINKED
1 CHAR UTF-8
0 @E1@ INDI
1 NAME One /Ex/
1 BIRT
2 DATE 1850
2 NOTE Datum rojstva izračunano iz starosti ob smrti
2 NOTE Krščen doma
0 @E2@ INDI
1 NAME Two /Ex/
1 BIRT
2 DATE ABT 1850
2 NOTE Ocenjeno
0 @E3@ INDI
1 NAME Three /Ex/
1 BIRT
2 DATE 3 MAR 1860
2 NOTE @N1@
0 @E4@ INDI
1 NAME Four /Ex/
1 BIRT
2 DATE 1870
1 DEAT
2 NOTE @N1@
0 @E5@ INDI
1 NAME Five /Ex/
1 BIRT
2 NOTE ocenjeno
0 @E6@ INDI
1 NAME Six /Ex/
1 NOTE ocenjeno
0 @E7@ INDI
1 NAME Seven /Ex/
1 BIRT
2 DATE CAL 1880
2 NOTE izračunano
0 @N1@ NOTE Leto rojstva ocenjeno
0 TRLR
`;
  const ctx = { lineSides: null, kinship: null, fullText: () => "" };
  const match = (ds: Dataset, c: BatchCriterion[]) =>
    buildBatchRows(ds, nameOf).filter((r) => matchesBatch(r, c, ctx)).map((r) => r.id).sort();
  const notes = (ds: Dataset, id: string, tag: string) =>
    ds.individuals.get(id)!.raw.children.find((c) => c.tag === tag)!.children.filter((c) => c.tag === "NOTE").map((c) => c.value);

  it("tells births by how they are dated", () => {
    const ds = dataset(FILE);
    expect(match(ds, [{ kind: "event", tag: "BIRT", mode: "estimated" }])).toEqual(["@E2@", "@E7@"]);
    expect(match(ds, [{ kind: "event", tag: "BIRT", mode: "undated" }])).toEqual(["@E5@"]);
    // People with no birth at all have no birth dated any way.
    expect(match(ds, [{ kind: "event", tag: "BIRT", mode: "notEstimated" }])).toEqual(["@E1@", "@E3@", "@E4@", "@E5@"]);
  });

  it("narrows to the births whose own note holds the words, accents folded", () => {
    const ds = dataset(FILE);
    const find = (note: string) => match(ds, [{ kind: "event", tag: "BIRT", mode: "notEstimated", note }]);
    // A shared note reads as its record's text; a record-level note is not the birth's.
    expect(find("ocenjeno")).toEqual(["@E3@", "@E5@"]);
    expect(find("izracunano")).toEqual(["@E1@"]);
    // Case folded too: @E2@'s "Ocenjeno" is one of them.
    expect(match(ds, [{ kind: "event", tag: "BIRT", mode: "lacks", note: "ocenjeno" }])).toEqual([
      "@E1@", "@E4@", "@E6@", "@E7@",
    ]);
  });

  it("removes only the matching notes of the event, and a shared note once no one names it", () => {
    const ds = dataset(FILE);
    const res = applyBatchAction(ds, ["@E1@", "@E3@", "@E4@"], { kind: "removeEventNote", tag: "BIRT", text: "izračunano" }, "5.5.1");
    expect(res).toMatchObject({ changed: 1, skipped: 2 });
    expect(notes(ds, "@E1@", "BIRT")).toEqual(["Krščen doma"]);
    expect(ds.individuals.get("@E1@")!.events.find((e) => e.tag === "BIRT")!.noteRefs?.map((n) => n.text)).toEqual(["Krščen doma"]);

    const shared = applyBatchAction(ds, ["@E3@", "@E4@"], { kind: "removeEventNote", tag: "BIRT", text: "ocenjeno" }, "5.5.1");
    expect(shared).toMatchObject({ changed: 1, skipped: 1 });
    expect(notes(ds, "@E3@", "BIRT")).toEqual([]);
    // @E4@'s death still names the shared note: it stays.
    expect(ds.records.some((r) => r.xref === "@N1@")).toBe(true);
    applyBatchAction(ds, ["@E4@"], { kind: "removeEventNote", tag: "DEAT", text: "ocenjeno" }, "5.5.1");
    expect(ds.records.some((r) => r.xref === "@N1@")).toBe(false);
    expect(validateConformance(ds).filter((i) => i.recordId)).toEqual([]);
  });

  it("removes nothing without words to look for", () => {
    const ds = dataset(FILE);
    expect(applyBatchAction(ds, ["@E1@"], { kind: "removeEventNote", tag: "BIRT", text: "  " }, "5.5.1")).toMatchObject({
      changed: 0,
      patches: [],
    });
  });
});
