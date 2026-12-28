import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { inferMainProfile } from "../normalize/profile";
import { normalizeDataset } from "../normalize/normalize";
import { familyMergeKeyBases, fieldDiffCounts, individualFieldRows, isMajorDifference, pairedMainFamilies } from "./fields";
import { defaultChoice, type FieldRow } from "./types";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}

function byKey(rows: FieldRow[], key: string): FieldRow | undefined {
  return rows.find((r) => r.key === key);
}

/** Identity translator: tests assert on keys/states, not localized labels. */
const tr = (key: string) => key;

const MAIN = `0 HEAD
1 GEDC
2 VERS 5.5.1
0 @I1@ INDI
1 NAME Johann /Müller/
1 SEX M
1 BIRT
2 DATE 12 JAN 1850
2 PLAC Wien, Österreich
1 DEAT
2 DATE 1910
0 @F1@ FAM
1 HUSB @I1@
1 MARR
2 DATE 1875
0 TRLR
`;

const COMPARE = `0 HEAD
1 GEDC
2 VERS 5.5.1
0 @P1@ INDI
1 NAME Johann /Mueller/
1 SEX M
1 BIRT
2 DATE 12 JAN 1850
2 PLAC Wien
0 @G1@ FAM
1 HUSB @P1@
1 MARR
2 DATE 1875
2 PLAC Graz
0 TRLR
`;

describe("individualFieldRows", () => {
  const m = dataset(MAIN);
  const c = dataset(COMPARE);
  const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));

  it("marks agreeing fields", () => {
    expect(byKey(rows, "given")?.state).toBe("agree"); // Johann = Johann
    expect(byKey(rows, "sex")?.state).toBe("agree");
    expect(byKey(rows, "BIRT.date")?.state).toBe("agree");
  });

  it("marks conflicting fields", () => {
    // Surname Müller vs Mueller differs after diacritic fold.
    expect(byKey(rows, "surname")?.state).toBe("conflict");
    // Birth place Wien, Österreich vs Wien differs.
    expect(byKey(rows, "BIRT.place")?.state).toBe("conflict");
  });

  it("marks main-only fields and omits empties", () => {
    expect(byKey(rows, "DEAT.date")?.state).toBe("main-only");
    expect(byKey(rows, "DEAT.place")).toBeUndefined(); // neither has it
  });

  it("treats date qualifier spelling variants as agreement", () => {
    const a = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE Abt. 1900\n0 TRLR\n`);
    const b = dataset(`0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE ABT 1900\n0 TRLR\n`);
    const r = individualFieldRows(tr, a.individuals.get("@I1@"), b.individuals.get("@P1@"));
    expect(byKey(r, "BIRT.date")?.state).toBe("agree");
  });

  it("still distinguishes exact from approximate dates", () => {
    const a = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n0 TRLR\n`);
    const b = dataset(`0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE ABT 1900\n0 TRLR\n`);
    const r = individualFieldRows(tr, a.individuals.get("@I1@"), b.individuals.get("@P1@"));
    expect(byKey(r, "BIRT.date")?.state).toBe("conflict");
  });

  it("treats spacing-only differences as agreement", () => {
    const a = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 PLAC Wien, Österreich\n0 TRLR\n`,
    );
    const b = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 PLAC Wien,Österreich\n0 TRLR\n`,
    );
    const r = individualFieldRows(tr, a.individuals.get("@I1@"), b.individuals.get("@P1@"));
    expect(byKey(r, "BIRT.place")?.state).toBe("agree");
  });

  it("treats country-name variants as agreement for places", () => {
    const plac = (p: string, id: string) =>
      dataset(`0 HEAD\n0 ${id} INDI\n1 NAME A /B/\n1 BIRT\n2 PLAC ${p}\n0 TRLR\n`);
    const rows = (pm: string, pi: string) =>
      individualFieldRows(tr,
        plac(pm, "@I1@").individuals.get("@I1@"),
        plac(pi, "@P1@").individuals.get("@P1@"),
      );

    expect(byKey(rows("Ljubljana, Slovenija", "Ljubljana, Slovenia"), "BIRT.place")?.state).toBe(
      "agree",
    );
    expect(byKey(rows("Wien, Österreich", "Wien, Austria"), "BIRT.place")?.state).toBe("agree");
    // Different city must still be a conflict, not masked by country aliasing.
    expect(byKey(rows("Maribor, Slovenija", "Ljubljana, Slovenia"), "BIRT.place")?.state).toBe(
      "conflict",
    );
  });

  it("ignores repeated (excessive) place parts", () => {
    const plac = (p: string, id: string) =>
      dataset(`0 HEAD\n0 ${id} INDI\n1 NAME A /B/\n1 BIRT\n2 PLAC ${p}\n0 TRLR\n`);
    const rows = individualFieldRows(tr,
      plac("Kranj, Kranj, Slovenia", "@I1@").individuals.get("@I1@"),
      plac("Kranj, Slovenia", "@P1@").individuals.get("@P1@"),
    );
    expect(byKey(rows, "BIRT.place")?.state).toBe("agree");
  });
});

describe("attribute tags and vendor events (BK premium support)", () => {
  const person = (body: string, id = "@I1@") =>
    dataset(`0 HEAD\n0 ${id} INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1850\n1 DEAT\n2 DATE 1910\n${body}\n0 TRLR\n`)
      .individuals.get(id);

  it("surfaces REFN and attribute tags (TITL/RELI/DSCR/NOBI/LATR/DEED/ILL) as value rows", () => {
    const rows = individualFieldRows(tr,
      person("1 REFN 1234\n1 TITL Earl of Richmond\n1 RELI rimokatoliška\n1 DSCR tall\n1 NOBI Velika plaketa Občine Preddvor\n2 DATE 2025\n1 LATR Pogodba o vzdrževanju\n2 DATE 7 May 1928\n1 DEED Kmetijsko društvo\n2 DATE 23 JUN 1910\n1 ILL prometna nesreča\n2 DATE 22 JUN 1966"),
      undefined,
    );
    expect(byKey(rows, "REFN.value")?.main).toBe("1234");
    expect(byKey(rows, "TITL.value")?.main).toBe("Earl of Richmond");
    expect(byKey(rows, "RELI.value")?.main).toBe("rimokatoliška");
    expect(byKey(rows, "DSCR.value")?.main).toBe("tall");
    expect(byKey(rows, "NOBI.value")?.main).toBe("Velika plaketa Občine Preddvor");
    expect(byKey(rows, "NOBI.date")?.main).toBe("2025");
    expect(byKey(rows, "LATR.value")?.main).toBe("Pogodba o vzdrževanju");
    expect(byKey(rows, "LATR.date")?.main).toBe("7 May 1928");
    expect(byKey(rows, "DEED.value")?.main).toBe("Kmetijsko društvo");
    expect(byKey(rows, "DEED.date")?.main).toBe("23 JUN 1910");
    expect(byKey(rows, "ILL.value")?.main).toBe("prometna nesreča");
    expect(byKey(rows, "ILL.date")?.main).toBe("22 JUN 1966");
  });

  it("leaves the value row label-less when its group header already says it", () => {
    const rows = individualFieldRows(tr, person("1 REFN Mlinar"), undefined);
    const header = rows.find((r) => r.isEventHeader && r.key === "REFN.header");
    const value = byKey(rows, "REFN.value");
    // The label itself stays (reports and merge keys read it); only the
    // on-screen repeat under the header is dropped.
    expect(value?.label).toBe(header?.label);
    expect(value?.displayLabel).toBe("");
    // A sub-row that says something the header doesn't keeps its label.
    expect(byKey(rows, "DEAT.date")?.displayLabel).toBeUndefined();
  });

  it("surfaces the standard attributes CAST/NMR/PROP/IDNO/SSN as value rows", () => {
    const rows = individualFieldRows(tr,
      person("1 CAST kmet\n1 NMR 2\n1 PROP Nakup posestva na Razdrtem\n2 DATE 1887\n1 IDNO 5\n2 TYPE EMŠO\n1 SSN 058-38-8893"),
      undefined,
    );
    expect(byKey(rows, "CAST.value")?.main).toBe("kmet");
    expect(byKey(rows, "NMR.value")?.main).toBe("2");
    expect(byKey(rows, "PROP.value")?.main).toBe("Nakup posestva na Razdrtem");
    expect(byKey(rows, "PROP.date")?.main).toBe("1887");
    expect(byKey(rows, "IDNO.value")?.main).toBe("5");
    expect(byKey(rows, "IDNO.type")?.main).toBe("EMŠO");
    expect(byKey(rows, "SSN.value")?.main).toBe("058-38-8893");
  });

  it("labels a death's line value as a value, and hides the bare Y flag", () => {
    const described = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 DEAT exact date unknown\n2 DATE 20 APR 1918\n0 TRLR\n`);
    const rows = individualFieldRows(tr, described.individuals.get("@I1@"), undefined);
    expect(byKey(rows, "DEAT.value")?.main).toBe("exact date unknown");
    expect(byKey(rows, "DEAT.value")?.label).toBe("event.colValue");
    const flagged = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 DEAT Y\n2 DATE 1918\n0 TRLR\n`);
    expect(byKey(individualFieldRows(tr, flagged.individuals.get("@I1@"), undefined), "DEAT.value")).toBeUndefined();
  });

  it("labels a description on a birth's line as a value", () => {
    const rows = individualFieldRows(tr, dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT nezakonski otrok\n2 DATE 1814\n0 TRLR\n`).individuals.get("@I1@"), undefined);
    expect(byKey(rows, "BIRT.value")?.main).toBe("nezakonski otrok");
    expect(byKey(rows, "BIRT.value")?.label).toBe("event.colValue");
  });

  it("lifts Brother's Keeper _INTE/_FNRL/_MILT as events with date and place", () => {
    const rows = individualFieldRows(tr,
      dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1850\n1 DEAT\n2 DATE 20 APR 1910\n1 _MILT vojak\n2 DATE 1871\n1 _FNRL\n2 DATE 24 APR 1910\n2 PLAC Tunjice\n1 _INTE\n2 PLAC Tunjice\n0 TRLR\n`).individuals.get("@I1@"),
      undefined,
    );
    expect(byKey(rows, "_MILT.value")?.main).toBe("vojak");
    expect(byKey(rows, "_FNRL.date")?.main).toBe("24 APR 1910");
    expect(byKey(rows, "_FNRL.place")?.main).toBe("Tunjice");
    expect(byKey(rows, "_INTE.place")?.main).toBe("Tunjice");
    // Death-zone ordering: DEAT before funeral before interment, all after _MILT.
    const order = rows.filter((r) => r.isEventHeader).map((r) => r.key);
    expect(order.indexOf("_MILT.header")).toBeLessThan(order.indexOf("DEAT.header"));
    expect(order.indexOf("DEAT.header")).toBeLessThan(order.indexOf("_FNRL.header"));
    expect(order.indexOf("_FNRL.header")).toBeLessThan(order.indexOf("_INTE.header"));
  });

  it("treats FACT like EVEN: TYPE in the header and Title slot, value as Agency", () => {
    const rows = individualFieldRows(tr,
      person("1 FACT 1234567\n2 TYPE RIN"),
      undefined,
    );
    const factHeader = rows.find((r) => r.isEventHeader && r.key === "FACT.header");
    expect(factHeader?.label).toBe("RIN");
    expect(factHeader?.labelTitle).toBe("event.customTooltip");
    expect(byKey(rows, "FACT.type")?.label).toBe("event.colTitle");
    expect(byKey(rows, "FACT.value")?.main).toBe("1234567");
  });
});

describe("generic EVEN with a TYPE", () => {
  const even = (body: string, id: string) =>
    dataset(`0 HEAD\n0 ${id} INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1850\n${body}\n0 TRLR\n`)
      .individuals.get(id);

  it("names the event by its TYPE, the TYPE as Title and the line value as Value", () => {
    const rows = individualFieldRows(tr,
      even("1 EVEN LDHD-PNT\n2 TYPE FamilySearch ID", "@I1@"),
      undefined,
    );
    // The heading is the TYPE itself, so the custom event reads like any
    // built-in one; the tooltip is what marks it as custom.
    const header = rows.find((r) => r.isEventHeader && r.key === "EVEN.header");
    expect(header?.label).toBe("FamilySearch ID");
    expect(header?.labelTitle).toBe("event.customTooltip");
    // TYPE → "Title", line value → "Value" (GEDCOM 7's description).
    const title = byKey(rows, "EVEN.type");
    expect(title?.label).toBe("event.colTitle");
    expect(title?.main).toBe("FamilySearch ID");
    const value = byKey(rows, "EVEN.value");
    expect(value?.label).toBe("event.colValue");
    expect(value?.main).toBe("LDHD-PNT");
  });

  it("shows a real AGNC as the Agency row, apart from the line value", () => {
    const rows = individualFieldRows(tr,
      even("1 EVEN code\n2 TYPE Some Type\n2 AGNC Parish", "@I1@"),
      undefined,
    );
    const agencyRows = rows.filter((r) => r.label === "event.colAgency");
    expect(agencyRows.map((r) => [r.key, r.main])).toEqual([["EVEN.agency", "Parish"]]);
    expect(byKey(rows, "EVEN.value")?.main).toBe("code");
  });
});

describe("individual parents and partners rows", () => {
  const mainGed = `0 HEAD
0 @C@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMC @F1@
1 FAMS @F2@
0 @FA@ INDI
1 NAME Janez /Novak/
1 SEX M
0 @MO@ INDI
1 NAME Marija /Kos/
1 SEX F
0 @SP@ INDI
1 NAME Tone /Horvat/
1 SEX M
0 @F1@ FAM
1 HUSB @FA@
1 WIFE @MO@
1 CHIL @C@
0 @F2@ FAM
1 HUSB @SP@
1 WIFE @C@
0 TRLR
`;
  // Same person, but the compare file is missing the mother.
  const compareGed = `0 HEAD
0 @C@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMC @F1@
1 FAMS @F2@
0 @FA@ INDI
1 NAME Janez /Novak/
1 SEX M
0 @SP@ INDI
1 NAME Tone /Horvat/
1 SEX M
0 @F1@ FAM
1 HUSB @FA@
1 CHIL @C@
0 @F2@ FAM
1 HUSB @SP@
1 WIFE @C@
0 TRLR
`;

  it("shows father/mother/partner rows resolved through the family graph", () => {
    const m = dataset(mainGed);
    const c = dataset(compareGed);
    const rows = individualFieldRows(tr,
      m.individuals.get("@C@"),
      c.individuals.get("@C@"),
      m,
      c,
    );
    expect(byKey(rows, "father")).toMatchObject({ main: "Janez Novak", state: "agree" });
    expect(byKey(rows, "mother")).toMatchObject({ main: "Marija Kos", state: "main-only" });
    expect(byKey(rows, "fam.@F2@.partner")).toMatchObject({ main: "Tone Horvat", state: "agree" });
  });

  it("reads the incoming parents crossed when they sit in the wrong slots", () => {
    // A file that records no sex can put the parents either way round. Read
    // straight, both parents would show as one-sided on both files at once.
    const swapped = `0 HEAD
0 @C@ INDI
1 NAME Ana /Novak/
1 FAMC @F1@
0 @FA@ INDI
1 NAME Janez /Novak/
0 @MO@ INDI
1 NAME Marija /Kos/
0 @F1@ FAM
1 HUSB @MO@
1 WIFE @FA@
1 CHIL @C@
0 TRLR
`;
    const m = dataset(mainGed);
    const c = dataset(swapped);
    const rows = individualFieldRows(tr, m.individuals.get("@C@"), c.individuals.get("@C@"), m, c);
    expect(byKey(rows, "father")).toMatchObject({ main: "Janez Novak", incoming: "Janez Novak" });
    expect(byKey(rows, "mother")).toMatchObject({ main: "Marija Kos", incoming: "Marija Kos" });
  });

  it("leaves genuinely different parents in their own slots", () => {
    const other = `0 HEAD
0 @C@ INDI
1 NAME Ana /Novak/
1 FAMC @F1@
0 @FA@ INDI
1 NAME Peter /Zupan/
0 @MO@ INDI
1 NAME Jera /Hribar/
0 @F1@ FAM
1 HUSB @FA@
1 WIFE @MO@
1 CHIL @C@
0 TRLR
`;
    const m = dataset(mainGed);
    const c = dataset(other);
    const rows = individualFieldRows(tr, m.individuals.get("@C@"), c.individuals.get("@C@"), m, c);
    // Each parent stays one-sided on its own row — no cross-pairing.
    expect(byKey(rows, "father")?.incoming).toContain("Peter Zupan");
    expect(byKey(rows, "mother")?.incoming).toContain("Jera Hribar");
  });

  it("omits relative rows when datasets are not supplied", () => {
    const m = dataset(mainGed);
    const rows = individualFieldRows(tr, m.individuals.get("@C@"), m.individuals.get("@C@"));
    expect(byKey(rows, "father")).toBeUndefined();
    expect(byKey(rows, "fam.@F2@.partner")).toBeUndefined();
  });
});

describe("familyMergeKeyBases", () => {
  // Main and compare each assign their own ids to the same real-world family
  // (@F9@ vs @F2@), as happens when merging two independently-numbered GEDCOM
  // files — the row keys must key off the compare side's id so the edit view
  // can resolve the same merge highlight against its own (main-numbered) family.
  const mainGed = `0 HEAD
0 @C@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMS @F9@
0 @SP@ INDI
1 NAME Tone /Horvat/
1 SEX M
0 @F9@ FAM
1 HUSB @SP@
1 WIFE @C@
1 MARR
2 DATE 1 JAN 2000
0 TRLR
`;
  const compareGed = `0 HEAD
0 @C@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMS @F2@
0 @SP@ INDI
1 NAME Tone /Horvat/
1 SEX M
0 @F2@ FAM
1 HUSB @SP@
1 WIFE @C@
1 MARR
2 DATE 1 JAN 2000
2 PLAC Ljubljana
0 TRLR
`;

  it("maps the main family id to the fam.<id> key base used by its paired compare family", () => {
    const m = dataset(mainGed);
    const c = dataset(compareGed);
    const rows = individualFieldRows(tr, m.individuals.get("@C@"), c.individuals.get("@C@"), m, c);
    // Rows are keyed by the compare (incoming) family id, not the main's.
    expect(byKey(rows, "fam.@F2@.MARR.place")).toMatchObject({ incoming: "Ljubljana", state: "incoming-only" });
    expect(byKey(rows, "fam.@F9@.MARR.place")).toBeUndefined();

    const bases = familyMergeKeyBases(m.individuals.get("@C@"), c.individuals.get("@C@"), m, c);
    expect(bases.get("@F9@")).toBe("fam.@F2@");
  });

  it("keeps an unpaired main family's keys apart from an incoming family with the same id", () => {
    // The incoming file reuses the main's xref for a union with a different
    // partner, so the two stay unpaired — and must not share row keys, or the
    // panel's keyed rows leave one family behind on the next pair shown.
    const m = dataset(mainGed.replace(/@F9@/g, "@F2@"));
    const c = dataset(compareGed.replace("1 NAME Tone /Horvat/", "1 NAME Janez /Kos/"));
    const rows = individualFieldRows(tr, m.individuals.get("@C@"), c.individuals.get("@C@"), m, c);
    const keys = rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(byKey(rows, "fam.main:@F2@.MARR.date")).toMatchObject({ main: "1 JAN 2000", state: "main-only" });
    expect(byKey(rows, "fam.@F2@.MARR.place")).toMatchObject({ incoming: "Ljubljana", state: "incoming-only" });
    expect(familyMergeKeyBases(m.individuals.get("@C@"), c.individuals.get("@C@"), m, c).get("@F2@")).toBe("fam.main:@F2@");
  });

  it("surfaces a family _MSTAT status as a value row", () => {
    const statusGed = (famId: string, status: string) => `0 HEAD
0 @C@ INDI
1 NAME Ana /Novak/
1 SEX F
1 FAMS ${famId}
0 @SP@ INDI
1 NAME Tone /Horvat/
1 SEX M
0 ${famId} FAM
1 HUSB @SP@
1 WIFE @C@
1 _MSTAT ${status}
0 TRLR
`;
    const m = dataset(statusGed("@F1@", "Partners"));
    const c = dataset(statusGed("@F2@", "Partners"));
    const rows = individualFieldRows(tr, m.individuals.get("@C@"), c.individuals.get("@C@"), m, c);
    expect(byKey(rows, "fam.@F2@._MSTAT.value")).toMatchObject({ main: "Partners", incoming: "Partners", state: "agree" });
  });
});

describe("aligning a relative who has no given name", () => {
  const family = (children: string, ids: string) => `0 HEAD
0 @H@ INDI
1 NAME Franc /Kalan/
1 SEX M
1 FAMS @F@
0 @W@ INDI
1 NAME Uršula /Ješe/
1 SEX F
1 FAMS @F@
${children}0 @F@ FAM
1 HUSB @H@
1 WIFE @W@
${ids}0 TRLR
`;
  const child = (id: string, name: string, birth: string, death = "") =>
    `0 ${id} INDI\n1 NAME ${name}\n1 BIRT\n2 DATE ${birth}\n${death ? `1 DEAT\n2 DATE ${death}\n` : ""}1 FAMC @F@\n`;
  const kids = (rows: FieldRow[]) =>
    (byKey(rows, "fam.@F@.children")?.relatives ?? []).map(
      (p) => `${p.main?.text ?? "—"} | ${p.incoming?.text ?? "—"}`,
    );

  it("does not let a shared surname pair an unnamed infant with a sibling", () => {
    // The incoming file holds an infant recorded with no given name, born the
    // year before Katarina. Scored on the parts both names have, the surname is
    // the only one — a perfect 1.0 against every child in the family.
    const m = dataset(family(child("@C1@", "Katarina /Kalan/", "3 MAR 1854", "1857"), "1 CHIL @C1@\n"));
    const c = dataset(
      family(
        child("@D0@", "/Kalan/", "1853", "1853") + child("@D1@", "Katarina /Kalan/", "3 MAR 1854", "1857"),
        "1 CHIL @D0@\n1 CHIL @D1@\n",
      ),
    );
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);
    expect(kids(rows)).toEqual([
      "Katarina Kalan 1854–1857 | Katarina Kalan 1854–1857",
      "— | Kalan 1853–1853",
    ]);
  });

  it("pairs an unnamed child when the dates say so", () => {
    // Same person, named in one file and not the other: birth and death agree,
    // so the dates stand in for the missing name.
    const m = dataset(family(child("@C1@", "Katarina /Kalan/", "3 MAR 1854", "1857"), "1 CHIL @C1@\n"));
    const c = dataset(family(child("@D1@", "/Kalan/", "3 MAR 1854", "1857"), "1 CHIL @D1@\n"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);
    expect(kids(rows)).toEqual(["Katarina Kalan 1854–1857 | Kalan 1854–1857"]);
  });

  it("keeps two same-year births apart when the day contradicts them", () => {
    const m = dataset(family(child("@C1@", "Katarina /Kalan/", "3 MAR 1854"), "1 CHIL @C1@\n"));
    const c = dataset(family(child("@D1@", "/Kalan/", "19 NOV 1854"), "1 CHIL @D1@\n"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);
    expect(kids(rows)).toEqual(["Katarina Kalan 1854 | —", "— | Kalan 1854"]);
  });

  it("refuses to pair on an estimated birth year", () => {
    const m = dataset(family(child("@C1@", "Katarina /Kalan/", "ABT 1854"), "1 CHIL @C1@\n"));
    const c = dataset(family(child("@D1@", "/Kalan/", "ABT 1854"), "1 CHIL @D1@\n"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);
    expect(kids(rows)).toEqual(["Katarina Kalan 1854 | —", "— | Kalan 1854"]);
  });

  it("treats a placeholder given name as no name at all", () => {
    // "NN" compares as a perfect match with "NN" while identifying nobody.
    const m = dataset(family(child("@C1@", "NN /Kalan/", "1854"), "1 CHIL @C1@\n"));
    const c = dataset(family(child("@D1@", "NN /Kalan/", "1858"), "1 CHIL @D1@\n"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);
    expect(kids(rows)).toEqual(["NN Kalan 1854 | —", "— | NN Kalan 1858"]);
  });
});

describe("parents under another of their names, or confirmed", () => {
  const parents = (father: string, mother: string) => `0 HEAD
0 @C@ INDI
1 NAME Anton /Kos/
1 FAMC @F@
0 @FA@ INDI
1 NAME ${father}
1 SEX M
0 @MO@ INDI
${mother}1 SEX F
0 @F@ FAM
1 HUSB @FA@
1 WIFE @MO@
1 CHIL @C@
0 TRLR
`;
  const rowsOf = (mainGed: string, incomingGed: string, confirmed?: Map<string, string>) => {
    const m = dataset(mainGed);
    const c = dataset(incomingGed);
    return individualFieldRows(tr, m.individuals.get("@C@"), c.individuals.get("@C@"), m, c, undefined, undefined, false, confirmed);
  };

  it("pairs a mother through her married name, given as a surname alone", () => {
    const rows = rowsOf(
      parents("Janez /Kos/", "1 NAME Ana /Novak/\n1 NAME /Kos/\n2 TYPE married\n"),
      parents("Janez /Kos/", "1 NAME Ana /Kos/\n"),
    );
    expect(byKey(rows, "mother")?.relatives).toHaveLength(1);
    // The bare "/Kos/" is her name, not the father's: the parents stay put.
    expect(byKey(rows, "father")).toMatchObject({ state: "agree" });
  });

  it("pairs a mother through a name she is also known by", () => {
    const rows = rowsOf(
      parents("Janez /Kos/", "1 NAME Ana /Novak/\n1 NAME Uršula /Zupan/\n2 TYPE aka\n"),
      parents("Janez /Kos/", "1 NAME Uršula /Zupan/\n"),
    );
    expect(byKey(rows, "mother")?.relatives).toHaveLength(1);
  });

  it("pairs a confirmed father whatever the two files call him", () => {
    const mainGed = parents("Peter /Kos/", "1 NAME Ana /Novak/\n");
    const incomingGed = parents("Jurij /Kos/", "1 NAME Ana /Novak/\n");
    expect(byKey(rowsOf(mainGed, incomingGed), "father")?.relatives).toHaveLength(2);
    expect(byKey(rowsOf(mainGed, incomingGed, new Map([["@FA@", "@FA@"]])), "father")?.relatives).toHaveLength(1);
  });

  it("agrees on a confirmed parent the two files name differently", () => {
    const mainGed = parents("Janez /Kos/", "1 NAME Mina /Novak/\n");
    const incomingGed = parents("Janez /Kos/", "1 NAME Marija /Novak/\n");
    expect(byKey(rowsOf(mainGed, incomingGed, new Map([["@MO@", "@MO@"]])), "mother")).toMatchObject({ state: "agree" });
  });
});

describe("pairing unions by their partners", () => {
  // One man, one union on each side — but two plainly different women. Nothing
  // may pull these into one family group.
  const union = (famId: string, wifeName: string, wifeId: string, extra = "") => `0 HEAD
0 @H@ INDI
1 NAME Nejc /Bratuša/
1 SEX M
1 FAMS ${famId}
0 ${wifeId} INDI
1 NAME ${wifeName}
1 SEX F
1 FAMS ${famId}
0 ${famId} FAM
1 HUSB @H@
1 WIFE ${wifeId}
${extra}0 TRLR
`;

  it("keeps unions with clearly different partners as two families", () => {
    const m = dataset(union("@F1@", "Neja /Bizjak/", "@W1@", "1 MARR\n2 DATE 5 NOV 2024\n"));
    const c = dataset(union("@F2@", "Katja /Špiler/", "@W2@", "1 MARR\n2 PLAC Križe\n"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);

    // Each union keeps its own group, so neither partner is offered as a
    // replacement for the other.
    expect(byKey(rows, "fam.main:@F1@.partner")).toMatchObject({ main: "Neja Bizjak", state: "main-only" });
    expect(byKey(rows, "fam.@F2@.partner")).toMatchObject({ incoming: "Katja Špiler", state: "incoming-only" });
    // ...and the incoming marriage place lands in the incoming union's group,
    // not on the main union's wedding.
    expect(byKey(rows, "fam.@F2@.MARR.place")).toMatchObject({ incoming: "Križe", state: "incoming-only" });
    expect(byKey(rows, "fam.@F1@.MARR.place")).toBeUndefined();
    expect(pairedMainFamilies(m.individuals.get("@H@"), c.individuals.get("@H@"), m, c).size).toBe(0);
  });

  it("does not pair two wives through the husband's surname they both married into", () => {
    // Both files carry each wife's married name as well: "Katarina /Bratuša/"
    // and "Ana /Bratuša/" share a surname only because they married one man.
    const m = dataset(union("@F1@", "Katarina /Gregorič/\n1 NAME Katarina /Bratuša/\n2 TYPE married", "@W1@",
      "1 MARR\n2 DATE 24 FEB 1868\n"));
    const c = dataset(union("@F2@", "Ana /Skala/\n1 NAME Ana /Bratuša/\n2 TYPE married", "@W2@",
      "1 MARR\n2 DATE 10 FEB 1858\n"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);

    expect(byKey(rows, "fam.main:@F1@.partner")).toMatchObject({ main: "Katarina Gregorič", state: "main-only" });
    expect(byKey(rows, "fam.@F2@.partner")).toMatchObject({ incoming: "Ana Skala", state: "incoming-only" });
    expect(pairedMainFamilies(m.individuals.get("@H@"), c.individuals.get("@H@"), m, c).size).toBe(0);
  });

  it("pairs a partner recorded under her maiden name in one file and her married name in the other", () => {
    const m = dataset(union("@F1@", "Ana /Novak/", "@W1@"));
    const c = dataset(union("@F2@", "Ana /Bratuša/", "@W2@", "1 MARR\n2 PLAC Križe\n"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);

    expect(byKey(rows, "fam.@F2@.MARR.place")).toMatchObject({ incoming: "Križe", state: "incoming-only" });
    expect(pairedMainFamilies(m.individuals.get("@H@"), c.individuals.get("@H@"), m, c).get("@F2@")).toBe("@F1@");
  });

  const pairedOf = (mainGed: string, incomingGed: string) => {
    const m = dataset(mainGed);
    const c = dataset(incomingGed);
    return pairedMainFamilies(m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);
  };

  it("does not take an estimated birth year nine years off as evidence two wives are one", () => {
    // "Marija Kambič"/"Marija Jaklič" score 0.82 on the name; the estimate's
    // wide tolerance spares them the year penalty but must not add a bonus.
    expect(pairedOf(
      union("@F1@", "Marija /Kambič/\n1 BIRT\n2 DATE 1848", "@W1@"),
      union("@F2@", "Marija /Jaklič/\n1 BIRT\n2 DATE ABT 1839", "@W2@"),
    ).size).toBe(0);
  });

  it("keeps a widower's second marriage apart from a first wife dead before it", () => {
    expect(pairedOf(
      union("@F1@", "Marija /Kambič/", "@W1@", "1 MARR\n2 DATE 7 FEB 1872\n"),
      union("@F2@", "Marija /Kambič/\n1 DEAT\n2 DATE 13 MAR 1871", "@W2@"),
    ).size).toBe(0);
  });

  it("keeps two exactly dated marriages years apart as two families", () => {
    expect(pairedOf(
      union("@F1@", "Marija /Kambič/", "@W1@", "1 MARR\n2 DATE 7 FEB 1872\n"),
      union("@F2@", "Marija /Kambič/", "@W2@", "1 MARR\n2 DATE 3 FEB 1864\n"),
    ).size).toBe(0);
    // An approximate marriage date contradicts nothing.
    expect(pairedOf(
      union("@F1@", "Marija /Kambič/", "@W1@", "1 MARR\n2 DATE 7 FEB 1872\n"),
      union("@F2@", "Marija /Kambič/", "@W2@", "1 MARR\n2 DATE ABT 1864\n"),
    ).get("@F2@")).toBe("@F1@");
  });

  it("pairs unions whose partners differ but whose children match", () => {
    const withChild = (famId: string, wifeName: string, wifeId: string, childId: string) =>
      union(famId, wifeName, wifeId, `1 CHIL ${childId}\n`) .replace(
        "0 TRLR",
        `0 ${childId} INDI\n1 NAME Ota /Bratuša/\n1 BIRT\n2 DATE 2025\n1 FAMC ${famId}\n0 TRLR`,
      );
    const m = dataset(withChild("@F1@", "Neja /Bizjak/", "@W1@", "@C1@"));
    const c = dataset(withChild("@F2@", "Katja /Špiler/", "@W2@", "@C2@"));

    expect(pairedMainFamilies(m.individuals.get("@H@"), c.individuals.get("@H@"), m, c).get("@F2@")).toBe("@F1@");
  });

  it("pairs the unions of a confirmed partner whatever the two files call her", () => {
    const m = dataset(union("@F1@", "Neja /Bizjak/", "@W1@"));
    const c = dataset(union("@F2@", "Katja /Špiler/", "@W2@", "1 MARR\n2 PLAC Križe\n"));
    const h = [m.individuals.get("@H@"), c.individuals.get("@H@")] as const;
    const confirmed = new Map([["@W2@", "@W1@"]]);
    expect(pairedMainFamilies(...h, m, c, (mi, ii) => confirmed.get(ii) === mi).get("@F2@")).toBe("@F1@");
    const rows = individualFieldRows(tr, ...h, m, c, undefined, undefined, false, confirmed);
    expect(byKey(rows, "fam.@F2@.partner")?.relatives).toMatchObject([{ main: { id: "@W1@" }, incoming: { id: "@W2@" } }]);
    expect(byKey(rows, "fam.main:@F1@.partner")).toBeUndefined();
  });

  it("still pairs the lone unions when one of them names no partner", () => {
    const m = dataset(`0 HEAD
0 @H@ INDI
1 NAME Nejc /Bratuša/
1 SEX M
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @H@
0 TRLR
`);
    const c = dataset(union("@F2@", "Katja /Špiler/", "@W2@"));
    expect(pairedMainFamilies(m.individuals.get("@H@"), c.individuals.get("@H@"), m, c).get("@F2@")).toBe("@F1@");
  });
});

describe("fieldDiffCounts", () => {
  it("counts incoming-only (N) and conflicting (D) fields", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n2 PLAC Kranj\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n2 PLAC Ljubljana\n1 DEAT\n2 DATE 1950\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    // BIRT.place differs (D); DEAT.date is only in compare (N).
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 1, diffCount: 1, linkCount: 0 });
  });

  it("reports zero for identical records", () => {
    const m = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n0 TRLR\n`);
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), m.individuals.get("@I1@"));
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 0, diffCount: 0, linkCount: 0 });
  });
});

describe("isMajorDifference", () => {
  const rowsOf = (mainGed: string, compareGed: string): FieldRow[] => {
    const m = dataset(`0 HEAD\n0 @I1@ INDI\n${mainGed}0 TRLR\n`);
    const c = dataset(`0 HEAD\n0 @P1@ INDI\n${compareGed}0 TRLR\n`);
    return individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
  };
  const major = (rows: FieldRow[]): string[] => rows.filter(isMajorDifference).map((r) => r.key);

  it("marks a conflicting given name, surname and birth year", () => {
    const rows = rowsOf(
      `1 NAME Ana /Novak/\n1 BIRT\n2 DATE 1900\n`,
      `1 NAME Marija /Kovač/\n1 BIRT\n2 DATE 12 MAR 1901\n`,
    );
    expect(major(rows)).toEqual(["given", "surname", "BIRT.date"]);
  });

  it("leaves a birth date that only grows more exact as an ordinary difference", () => {
    const rows = rowsOf(`1 NAME A /B/\n1 BIRT\n2 DATE 1900\n`, `1 NAME A /B/\n1 BIRT\n2 DATE 12 MAR 1900\n`);
    expect(rows.find((r) => r.key === "BIRT.date")?.state).toBe("conflict");
    expect(major(rows)).toEqual([]);
  });

  it("leaves other conflicting fields, and one-sided names, alone", () => {
    const rows = rowsOf(
      `1 NAME A /B/\n1 BIRT\n2 PLAC Kranj\n1 DEAT\n2 DATE 1950\n`,
      `1 NAME A /B/ Jr\n1 BIRT\n2 PLAC Ljubljana\n1 DEAT\n2 DATE 1970\n`,
    );
    expect(major(rows)).toEqual([]);
  });

  // Baptism stands in for the birth year when a file records no birth — the
  // same fallback the compare tree reads, so the two agree on such a record.
  it("reads a paired baptism's year", () => {
    const rows = rowsOf(
      `1 NAME A /B/\n1 BAPM\n2 DATE 28 DEC 1900\n`,
      `1 NAME A /B/\n1 BAPM\n2 DATE 3 JAN 1901\n`,
    );
    expect(major(rows)).toEqual(["BAPM.date"]);
  });
});

describe("date before value in event sub-rows", () => {
  it("shows date as the first sub-row for events that have both a value and a date", () => {
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 OCCU rač. teh.\n2 DATE 1998\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, undefined, c.individuals.get("@P1@"));
    const dateIdx = rows.findIndex((r) => r.key === "OCCU.date");
    const valueIdx = rows.findIndex((r) => r.key === "OCCU.value");
    expect(dateIdx).toBeGreaterThan(-1);
    expect(valueIdx).toBeGreaterThan(-1);
    expect(dateIdx).toBeLessThan(valueIdx);
  });
});

describe("event sort key — precision and qualifier", () => {
  // Helper: build a dataset with the given event tags and dates, then return
  // the ordered header keys so we can assert relative sort positions.
  function orderedHeaders(events: Array<{ tag: string; date: string }>) {
    const lines = events.map(({ tag, date }) => `1 ${tag}\n2 DATE ${date}\n`).join("");
    const ds = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n${lines}0 TRLR\n`);
    const rows = individualFieldRows(tr, ds.individuals.get("@I1@"), undefined);
    return rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
  }

  it("puts a specific date before a year-only date of the same year", () => {
    // Death "26 Mar 1944" should sort before Burial "1944".
    const keys = orderedHeaders([
      { tag: "BURI", date: "1944" },
      { tag: "DEAT", date: "26 MAR 1944" },
    ]);
    expect(keys.indexOf("DEAT.header")).toBeLessThan(keys.indexOf("BURI.header"));
  });

  it("puts BEF YYYY before an exact date in the same year", () => {
    // BEF 1944 must sort before 26 Mar 1944.
    const keys = orderedHeaders([
      { tag: "DEAT", date: "26 MAR 1944" },
      { tag: "BIRT", date: "BEF 1944" },
    ]);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("DEAT.header"));
  });

  it("puts BEF YYYY before a year-only date of the same year", () => {
    const keys = orderedHeaders([
      { tag: "DEAT", date: "1944" },
      { tag: "BIRT", date: "BEF 1944" },
    ]);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("DEAT.header"));
  });

  it("sorts a FROM..TO period by its end date, just before a same-year event", () => {
    // An occupation held 1963-1981 should land right before a 1981 residence,
    // not at its start year (1963).
    const keys = orderedHeaders([
      { tag: "RESI", date: "1963" },
      { tag: "OCCU", date: "FROM 1963 TO 1981" },
      { tag: "RESI", date: "1981" },
    ]);
    expect(keys.indexOf("RESI.0.header")).toBeLessThan(keys.indexOf("OCCU.header"));
    expect(keys.indexOf("OCCU.header")).toBeLessThan(keys.indexOf("RESI.1.header"));
  });
});

describe("event ordering", () => {
  it("sorts events chronologically across types", () => {
    // Main has RESI before BIRT in the file; sorted output must put BIRT first.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1 JAN 1974\n` +
      `1 BIRT\n2 DATE 1 JAN 1974\n` +
      `1 RESI\n2 DATE JUN 2014\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), undefined);
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("RESI.1.header")); // Jun 2014 sorts last
    // The RESI from Jan 1974 shares the date with BIRT; BIRT precedes RESI in EVENT_ORDER.
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("RESI.0.header"));
  });

  it("keeps the birth before a same-year death when the incoming birth is vaguer", () => {
    // Main `MAY 1899`, incoming year-only `1899` (sorts at year end), death 3 NOV 1899.
    const m = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE MAY 1899\n1 DEAT\n2 DATE 3 NOV 1899\n0 TRLR\n`);
    const c = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1899\n1 DEAT\n2 DATE 3 NOV 1899\n0 TRLR\n`);
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@I1@"));
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys).toEqual(["BIRT.header", "DEAT.header"]);
  });

  it("orders undated terminal events by when they happen", () => {
    // None of the five carries a date, so only the death-zone order decides:
    // death, then what becomes of the body, then the funeral service.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1 JAN 1900\n` +
      `1 _INTE\n2 PLAC E\n1 CREM\n2 PLAC C\n1 BURI\n2 PLAC D\n1 DEAT\n2 PLAC A\n1 _FNRL\n2 PLAC B\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), undefined);
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys).toEqual([
      "BIRT.header", "DEAT.header", "CREM.header", "BURI.header", "_INTE.header", "_FNRL.header",
    ]);
  });

  it("orders undated early-life events by when they happen", () => {
    // Baptism, then first communion, then confirmation; adoption is not tied to
    // a point in that sequence and sits last.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1 JAN 1900\n` +
      `1 ADOP\n2 PLAC E\n1 CONF\n2 PLAC D\n1 FCOM\n2 PLAC C\n1 CHR\n2 PLAC B\n1 BAPM\n2 PLAC A\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), undefined);
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys).toEqual([
      "BIRT.header", "BAPM.header", "CHR.header", "FCOM.header", "CONF.header", "ADOP.header",
    ]);
  });

  it("uses compare date when main event has no date", () => {
    // Main has an undated RESI; compare's 1974 date should be used for sort order.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 RESI\n1 BIRT\n2 DATE 1 JAN 1974\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 RESI\n2 DATE 1900\n1 BIRT\n2 DATE 1 JAN 1974\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    // Compare's RESI is from 1900, so it should sort before BIRT 1974.
    expect(keys.indexOf("RESI.header")).toBeLessThan(keys.indexOf("BIRT.header"));
  });

  it("keeps BIRT before a compare-side RESI dated after the earliest birth", () => {
    // Main birth `ABT 1820` (year-only → sorts to end of year); compare birth
    // `1 NOV 1818` plus a `1818` residence. The residence is after the compare's
    // own birth, so the birth row must stay first — it should anchor at the
    // earliest birth (1818), not the main's later `ABT 1820`.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME Janez /Stariha/\n1 BIRT\n2 DATE ABT 1820\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME Janez /Stariha/\n` +
      `1 RESI\n2 DATE 1818\n2 PLAC Sadinja Vas\n` +
      `1 BIRT\n2 DATE 1 NOV 1818\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("RESI.header"));
  });

  it("sorts undated RESI between dated BIRT and DEAT", () => {
    // An undated RESI (with a place so it renders) must appear after dated BIRT and before dated DEAT.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 PLAC Ravna Gora\n` +
      `1 BIRT\n2 DATE 1754\n` +
      `1 DEAT\n2 DATE 1806\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), undefined);
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("RESI.header"));
    expect(keys.indexOf("RESI.header")).toBeLessThan(keys.indexOf("DEAT.header"));
  });

  it("sorts a dated OCCU/RESI ending in the death year before BURI", () => {
    // OCCU/RESI recorded as "FROM ... TO 2024" (still ongoing at death) get a
    // year-only end-date key, which ranks after any specific same-year date
    // per dateToSortKey — they must still land before the dated burial.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 OCCU voznik\n2 DATE FROM 1995 TO 2024\n` +
      `1 RESI\n2 DATE FROM 1970 TO 2024\n2 PLAC Kranj\n` +
      `1 DEAT\n2 DATE 2024\n` +
      `1 BURI\n2 DATE 16 JUL 2024\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), undefined);
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("OCCU.header")).toBeLessThan(keys.indexOf("DEAT.header"));
    expect(keys.indexOf("OCCU.header")).toBeLessThan(keys.indexOf("BURI.header"));
    expect(keys.indexOf("RESI.header")).toBeLessThan(keys.indexOf("DEAT.header"));
    expect(keys.indexOf("RESI.header")).toBeLessThan(keys.indexOf("BURI.header"));
  });

  it("sorts undated CHR after dated BIRT and before dated DEAT", () => {
    // An undated christening (with a place so it renders) must still appear
    // after a dated birth, not before it, even though both are birth-zone tags.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 CHR\n2 PLAC Metlika\n` +
      `1 BIRT\n2 DATE 10 SEP 1913\n2 PLAC Krasinec\n` +
      `1 DEAT\n2 DATE 1999\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), undefined);
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("CHR.header"));
    expect(keys.indexOf("CHR.header")).toBeLessThan(keys.indexOf("DEAT.header"));
  });

  it("sorts undated BAPM after BIRT even when main/compare birth dates differ", () => {
    // Main BIRT is 29 Jul 1939, compare BIRT is 20 Jul 1939 (earlier). The BAPM
    // row only exists on the compare side and is undated. It must still sort
    // after BIRT, since BIRT's own row uses main's (later) date.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 29 JUL 1939\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 20 JUL 1939\n1 BAPM\n2 PLAC Metlika\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("BAPM.header"));
  });

  it("sorts a dated CHR after BIRT even when the christening date predates the birth", () => {
    // Reported case: main birth is ABT 1862, compare has a precise christening
    // 25 Aug 1859 and birth 25 Aug 1859. The CHR row uses the compare's 1859 date
    // while the BIRT row uses main's (later) 1862 date, so a naive date sort
    // ranks christening before birth. Birth-zone clamping must keep BIRT first.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME Marija /Fijaski/\n1 BIRT\n2 DATE ABT 1862\n2 PLAC Ravna Gora\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME Marija /Fijaski/\n` +
      `1 CHR\n2 DATE 25 AUG 1859\n2 PLAC Ravna Gora\n` +
      `1 BIRT\n2 DATE 25 AUG 1859\n2 PLAC Ravna Gora\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("CHR.header"));
  });

  it("sorts a precise CHR after a year-only BIRT in the same record", () => {
    // A precise christening date sorts to mid-year, while a year-only birth sorts
    // to the end of its year (dateToSortKey +9000). Without clamping, the
    // christening would precede the birth even on one person.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 CHR\n2 DATE 15 MAR 1862\n` +
      `1 BIRT\n2 DATE 1862\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), undefined);
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("CHR.header"));
  });

  it("sorts undated DEAT before undated BURI, both after dated BIRT", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 DEAT\n2 PLAC Ravna Gora\n` +
      `1 BURI\n2 PLAC Ravna Gora\n` +
      `1 BIRT\n2 DATE 1754\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), undefined);
    const keys = rows.filter((r) => r.isGroupHeader && r.isEventHeader).map((r) => r.key);
    expect(keys.indexOf("BIRT.header")).toBeLessThan(keys.indexOf("DEAT.header"));
    expect(keys.indexOf("DEAT.header")).toBeLessThan(keys.indexOf("BURI.header"));
  });
});

describe("multi-RESI pairing by date", () => {
  it("pairs residences by date proximity rather than positional index", () => {
    // Main: RESI 1997 (addr: Cesta 50), RESI 2004
    // Compare: RESI 1974, RESI 1998 (place includes Cesta 50)
    // By index: main[0] ↔ compare[0] (1997↔1974), main[1] ↔ compare[1] (2004↔1998)
    // By date: main[0] ↔ compare[1] (1997↔1998), main[1] has no close compare match
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1997\n2 PLAC Ljubljana\n2 ADDR Cesta 50\n` +
      `1 RESI\n2 DATE JUN 2004\n2 PLAC Ljubljana\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1974\n2 PLAC Strazisce\n` +
      `1 RESI\n2 DATE 1998\n2 PLAC Ljubljana, Cesta 50\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    // Find the RESI that has main date 1997 — it should be paired with compare date 1998, not 1974.
    const resiDateRows = rows.filter(r => r.key.match(/^RESI\.\d+\.date$/));
    const paired1997 = resiDateRows.find(r => r.main === "1997");
    expect(paired1997?.incoming).toBe("1998"); // paired by date proximity, not position
  });

  it("does not pair residences that are too far apart in date and place", () => {
    // Main: Jun 2004, Ljubljana; Incoming: BEF 1998, Kranj — should stay unpaired.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE JUN 2004\n2 PLAC Ljubljana\n2 ADDR Ulica talcev 7\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE BEF 1998\n2 PLAC Kranj, Hafnarjeva pot 53\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const dateRows = rows.filter(r => r.key.match(/^RESI(\.\d+)?\.date$/));
    // Must appear as two separate rows, not one paired row.
    expect(dateRows.length).toBe(2);
    const mainDate = dateRows.find(r => r.main && !r.incoming);
    const compareDate = dateRows.find(r => !r.main && r.incoming);
    expect(mainDate?.state).toBe("main-only");
    expect(compareDate?.state).toBe("incoming-only");
  });

  it("pairs identical undated events instead of splitting them", () => {
    // Undated events have no date signal, so scoring alone can never clear the
    // pairing threshold — the identical-content fast path must pair them, or
    // an identical incoming copy shows as "incoming-only" and a confirm with
    // default choices imports a duplicate.
    const body =
      `1 EVEN\n2 TYPE Departure\n2 PLAC Bremen\n` +
      `1 EVEN\n2 TYPE Departure\n2 PLAC Rotterdam\n` +
      `1 OCCU Farmer\n`;
    const m = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n${body}0 TRLR\n`);
    const c = dataset(`0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n${body}0 TRLR\n`);
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    // Every row pairs and agrees; nothing is main-only or incoming-only.
    expect(rows.filter((r) => r.state !== "agree")).toEqual([]);
    // The two Departures stay distinct paired instances (not collapsed).
    expect(rows.filter((r) => /^EVEN(\.\d+)?\.type$/.test(r.key))).toHaveLength(2);
  });

  it("does not pair residences 7 years apart even when they share a locality", () => {
    // 7-year gap now scores 0.2 (not 0.4), so shared locality alone cannot push
    // the total above the 0.35 pairing threshold.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1970\n2 PLAC Strazisce,Kranj,Slovenia\n2 ADDR Hafnarjeva pot 21a\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1963\n2 PLAC Kranj (Slovenija), Hafnarjeva pot 21 - župnija Šmartin\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const dateRows = rows.filter(r => r.key.match(/^RESI(\.\d+)?\.date$/));
    expect(dateRows.length).toBe(2); // shown as separate events, not paired
  });

  it("does not pair residences 20 years apart with different addresses in the same city", () => {
    // Same locality on both sides ("Kranj"), but a 20-year date gap and unrelated
    // street addresses (Smledniska 59 vs Trg Rivoli 4) — addr words must count
    // against the place-similarity score, not just toward a containment bonus.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1972\n2 PLAC Kranj,Kranj,Slovenia\n2 ADDR Smledniska 59\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1992\n2 PLAC Kranj,Kranj,Slovenia\n2 ADDR Trg Rivoli 4\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const dateRows = rows.filter(r => r.key.match(/^RESI(\.\d+)?\.date$/));
    expect(dateRows.length).toBe(2); // shown as separate events, not paired
  });

  it("splits a dated main RESI from a no-date compare RESI in a different place", () => {
    // Reproduces a real case: main has date+place, compare has only a different place (no date).
    // Without the fix the date requirement prevented the score check, so they were merged.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1982\n2 PLAC Metlika,Metlika,Slovenia\n2 ADDR Mestni trg 9\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 PLAC Radovljica,Radovljica,Slovenia\n2 ADDR Gorenjska Cesta 33/a\n2 AGNC župnija Radovljica\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    // Both events have place data, so count place rows to verify they were split.
    // (The compare event has no date, so there is only one date row total.)
    const placeRows = rows.filter(r => r.key.match(/^RESI(\.\d+)?\.place$/));
    expect(placeRows.length).toBe(2); // shown as separate events, not paired
    expect(placeRows.find(r => r.main?.includes("Metlika"))?.state).toBe("main-only");
    expect(placeRows.find(r => r.incoming?.includes("Radovljica"))?.state).toBe("incoming-only");
  });

  it("does not pair residences with different locality, address, and agency 2 years apart", () => {
    // Reproduces a real case: same municipality/country tokens ("Kranj", "Slovenia")
    // made these look similar enough to pair, even though locality, address, and
    // agency are all different — they're two distinct residences, not one.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1958\n2 PLAC Stražišče,Kranj,Slovenia\n2 ADDR Kocjanova 16\n2 AGNC župnija Šmartin\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE BEF 1956\n2 PLAC Kranj,Kranj,Slovenia\n2 ADDR Huje 84\n2 AGNC župnija Kranj\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const dateRows = rows.filter(r => r.key.match(/^RESI(\.\d+)?\.date$/));
    expect(dateRows.length).toBe(2); // shown as separate events, not paired
  });

  it("pairs an exact-year event with a FROM..TO range that contains it", () => {
    // Main has "1958", compare has "FROM 1958 TO 1982" — the exact year falls
    // inside the range so they should be paired as the same event, not split.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1958\n2 PLAC Stražišče,Kranj,Slovenia\n2 ADDR Kocjanova 16\n2 AGNC župnija Šmartin\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE FROM 1958 TO 1982\n2 PLAC Stražišče,Kranj,Slovenia\n2 ADDR Kocjanova 16\n2 AGNC župnija Šmartin\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const dateRows = rows.filter(r => r.key.match(/^RESI(\.\d+)?\.date$/));
    expect(dateRows.length).toBe(1); // paired as one event
    expect(dateRows[0].main).toBe("1958");
    expect(dateRows[0].incoming).toBe("FROM 1958 TO 1982");
    expect(dateRows[0].state).toBe("conflict"); // different assertions, but same event
  });

  it("pairs an OCCU exact-year with a FROM..TO range starting at that year", () => {
    // "1956" vs "FROM 1956 TO 1970" — same occupation, different date precision.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 OCCU strojni ključavničar\n2 DATE 1956\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 OCCU strojni ključavničar\n2 DATE FROM 1956 TO 1970\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const dateRows = rows.filter(r => r.key.match(/^OCCU(\.\d+)?\.date$/));
    expect(dateRows.length).toBe(1); // paired as one event
  });

  it("detects addr-in-place when paired correctly and marks addr as agree", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1997\n2 PLAC Ljubljana\n2 ADDR Cesta v Pecale 50\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1998\n2 PLAC Ljubljana, Cesta v Pecale 50 - župnija Črnuče\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    // Main has addr, incoming has none but embeds it in place — should agree.
    expect(byKey(rows, "RESI.addr")?.state).toBe("agree");
  });

  it("extracts addr from packed PLAC even when it does not exactly match main ADDR", () => {
    // Main addr: "Hafnarjeva pot 21a / 53" — incoming packed PLAC: "Hafnarjeva pot 21/a"
    // The strings differ so placeContainsAddr fails; structural extraction should still
    // surface the incoming address so the row shows "conflict" rather than "main-only".
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1974\n2 PLAC Strazisce,Kranj,Slovenia\n2 ADDR Hafnarjeva pot 21a / 53\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 RESI\n2 DATE 1974\n2 PLAC Kranj (Slovenija), Hafnarjeva pot 21/a - župnija Šmartin\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const addrRow = byKey(rows, "RESI.addr");
    // The incoming addr should be extracted and shown (conflict), not blank (main-only).
    expect(addrRow?.state).toBe("conflict");
    expect(addrRow?.incoming).toBe("Hafnarjeva pot 21/a");
  });

  it("includes facility in extracted addr when packed PLAC contains one", () => {
    // "Kidričeva 38/a (porodnišnica)" — decomposePlace splits the facility into dec.facility;
    // the extracted address should re-append it in parentheses.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 BIRT\n2 PLAC Kranj,Kranj,Slovenia\n2 ADDR Kidričeva 38/a\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 BIRT\n2 PLAC Kranj (Slovenija), Kidričeva 38/a (porodnišnica)\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const addrRow = byKey(rows, "BIRT.addr");
    expect(addrRow?.incoming).toBe("Kidričeva 38/a (porodnišnica)");
  });

  it("extracts addr from packed PLAC even when main has no ADDR field", () => {
    // Birth: main has only PLAC, no ADDR. Incoming has packed PLAC with embedded address.
    // An incoming-only ADDR row should appear showing the extracted address.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
      `1 BIRT\n2 PLAC Kranj,Kranj,Slovenia\n` +
      `0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
      `1 BIRT\n2 PLAC Kranj (Slovenija), Kidričeva 38/a (porodnišnica)\n` +
      `0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const addrRow = byKey(rows, "BIRT.addr");
    expect(addrRow?.state).toBe("incoming-only");
    expect(addrRow?.incoming).toBe("Kidričeva 38/a (porodnišnica)");
  });
});

describe("place reshaping to packed-plac hides addr row", () => {
  // Main has packed-plac layout (parenthetical country in PLAC, no ADDR).
  // Incoming has structured-addr (comma PLAC + separate ADDR).
  // After reshaping to packed-plac, the incoming addr folds into PLAC and the
  // addr row must not appear in the compare dialog.
  const mainGed = `0 HEAD
0 @I1@ INDI
1 NAME Anton /Kovač/
1 BIRT
2 PLAC Kranj (Slovenija)
1 DEAT
2 PLAC Jesenice (Slovenija)
0 TRLR`;

  const compareGed = `0 HEAD
0 @P1@ INDI
1 NAME Anton /Kovač/
1 BIRT
2 PLAC Kranj,Slovenija
2 ADDR Kranj 15
0 TRLR`;

  it("hides addr row when reshaping structured-addr incoming into packed-plac main", () => {
    const m = dataset(mainGed);
    // Reshaping now happens on load, not in individualFieldRows itself.
    const { dataset: c } = normalizeDataset(dataset(compareGed), inferMainProfile(m));
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"), m, c);
    // Incoming ADDR ("Kranj 15") folds into packed PLAC; neither side has a
    // standalone addr value, so the addr row must be absent.
    expect(byKey(rows, "BIRT.addr")).toBeUndefined();
  });
});

describe("ADDR support", () => {
  const m = dataset(
    `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 19 SEP 1917\n2 PLAC Zgornje Bitnje, Kranj, Slovenia\n2 ADDR Zgornje Bitnje 52 (pd Urbanov Jaka)\n0 TRLR\n`,
  );

  it("parses ADDR with a house-number detail", () => {
    const ev = m.individuals.get("@I1@")!.events.find((e) => e.tag === "BIRT")!;
    expect(ev.address?.raw).toBe("Zgornje Bitnje 52 (pd Urbanov Jaka)");
    expect(ev.address?.detail).toBe("52");
  });

  it("shows a birth address row and detects differing addresses", () => {
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 ADDR Zgornje Bitnje 54\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(byKey(rows, "BIRT.addr")?.state).toBe("conflict");
  });

  it("treats spacing-only address differences as agreement", () => {
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 ADDR Zgornje Bitnje 52  (pd Urbanov Jaka)\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(byKey(rows, "BIRT.addr")?.state).toBe("agree");
  });
});

describe("attached links", () => {
  it("extracts record-level and event links from an individual", () => {
    const ds = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 WWW https://example.com/a\n1 BIRT\n2 DATE 1900\n2 _LINK https://example.com/birth\n0 TRLR\n`,
    );
    const indi = ds.individuals.get("@I1@")!;
    expect(indi.links).toEqual(["https://example.com/a"]);
    expect(indi.events.find((e) => e.tag === "BIRT")?.links).toEqual([
      "https://example.com/birth",
    ]);
  });

  it("tallies an incoming-only link into linkCount, not newCount", () => {
    const m = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n0 TRLR\n`);
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n2 WWW https://example.com/birth\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    // Event links appear as inline icons on the event's Source row.
    expect(byKey(rows, "links")).toBeUndefined(); // no record-level links
    expect(byKey(rows, "BIRT.links")).toBeUndefined(); // no separate links data row
    const birtSources = byKey(rows, "BIRT.sources");
    expect(birtSources?.incomingLinkIcons).toEqual(["https://example.com/birth"]);
    expect(birtSources?.mainLinkIcons).toBeUndefined();
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 0, diffCount: 0, linkCount: 1 });
  });

  it("tallies a new citation's page URL as a new link too", () => {
    const m = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1861\n0 TRLR\n`);
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1861\n2 SOUR @S1@\n3 PAGE 175\n` +
        `0 @S1@ SOUR\n1 TITL Krstna knjiga\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/x/?pg=175\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 1, diffCount: 0, linkCount: 1 });

    // The same page already cited on the main side brings no new link.
    const m2 = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1861\n2 WWW https://data.matricula-online.eu/sl/x/?pg=175\n0 TRLR\n`,
    );
    const rows2 = individualFieldRows(tr, m2.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(fieldDiffCounts(rows2).linkCount).toBe(0);
  });

  it("drops the link icon when a citation on the same side already links to it", () => {
    const ds = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n2 WWW https://example.com/birth\n` +
        `2 SOUR @S1@\n0 @S1@ SOUR\n1 TITL Birth register\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://example.com/birth\n0 TRLR\n`,
    );
    const indi = ds.individuals.get("@I1@")!;
    const rows = individualFieldRows(tr, indi, undefined);
    const birtSources = byKey(rows, "BIRT.sources");
    expect(birtSources?.mainSources).toHaveLength(1);
    expect(birtSources?.mainLinkIcons).toBeUndefined();
  });

  it("keeps the link icon when it points elsewhere than the citation", () => {
    const ds = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n2 WWW https://example.com/elsewhere\n` +
        `2 SOUR @S1@\n0 @S1@ SOUR\n1 TITL Birth register\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://example.com/birth\n0 TRLR\n`,
    );
    const indi = ds.individuals.get("@I1@")!;
    const rows = individualFieldRows(tr, indi, undefined);
    const birtSources = byKey(rows, "BIRT.sources");
    expect(birtSources?.mainSources).toHaveLength(1);
    expect(birtSources?.mainLinkIcons).toEqual(["https://example.com/elsewhere"]);
  });

  it("shows an incoming plain link as the main's own citation when it's the exact same archival page", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n2 SOUR @S1@\n3 PAGE 56\n` +
        `0 @S1@ SOUR\n1 TITL Krstna knjiga\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/01/?pg=56\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n` +
        `2 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/01/?pg=56\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const birtSources = byKey(rows, "BIRT.sources");
    expect(birtSources?.incomingLinkIcons).toBeUndefined();
    expect(birtSources?.incomingSources).toEqual(birtSources?.mainSources);
    expect(birtSources?.state).toBe("agree");
  });

  it("shows an incoming citation naming its page by address as the main's own citation of that page", () => {
    // The incoming file cites the page by its link, with no image record; the
    // main cites it by number with the page's image. One archival record.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n2 SOUR @S1@\n3 PAGE 56\n` +
        `0 @S1@ SOUR\n1 TITL Krstna knjiga\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/01/?pg=56\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1900\n2 SOUR @CS1@\n` +
        `3 PAGE https://data.matricula-online.eu/de/slovenia/ljubljana/kranj/01/?pg=56\n` +
        `0 @CS1@ SOUR\n1 TITL Taufbuch Kranj\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const birtSources = byKey(rows, "BIRT.sources");
    // No second link icon for the address the citation itself already carries.
    expect(birtSources?.incomingLinkIcons).toBeUndefined();
    expect(birtSources?.incomingSources).toEqual(birtSources?.mainSources);
    expect(birtSources?.state).toBe("agree");
  });

  it("matches an incoming record-level link against a citation the main keeps on an event", () => {
    // The same Matricula page, filed at different levels: the main cites it on
    // the death event, the incoming file hangs a bare link on the person.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 DEAT\n2 DATE 1834\n2 SOUR @S1@\n3 PAGE 134\n` +
        `0 @S1@ SOUR\n1 TITL Mrliska knjiga\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/metlika/01432/?pg=134\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 DEAT\n2 DATE 1834\n` +
        `1 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/metlika/01432/?pg=134\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const recordSources = byKey(rows, "links");
    expect(recordSources?.incomingLinkIcons).toBeUndefined();
    expect(recordSources?.incomingSources).toEqual(recordSources?.mainSources);
    expect(recordSources?.state).toBe("agree");
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 0, diffCount: 0, linkCount: 0 });
  });

  it("keeps an incoming record-level link that no citation anywhere on the main covers", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 DEAT\n2 DATE 1834\n2 SOUR @S1@\n3 PAGE 134\n` +
        `0 @S1@ SOUR\n1 TITL Mrliska knjiga\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/metlika/01432/?pg=134\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
        `1 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/metlika/01432/?pg=99\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    // A different page of the same book is a different record: still an import.
    expect(byKey(rows, "links")?.incomingLinkIcons).toEqual([
      "https://data.matricula-online.eu/sl/slovenia/ljubljana/metlika/01432/?pg=99",
    ]);
    expect(fieldDiffCounts(rows).linkCount).toBe(1);
  });

  it("does not let a repository-fallback citation url swallow an incoming link", () => {
    // @S1@ has no page image of its own, so its citation falls back to the
    // repository's website — a URL every citation from that archive shares.
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 DEAT\n2 DATE 1834\n2 SOUR @S1@\n` +
        `0 @S1@ SOUR\n1 TITL Mrliska knjiga\n1 REPO @R1@\n0 @R1@ REPO\n1 NAME Arhiv\n1 WWW https://arhiv.example.com\n0 TRLR\n`,
    );
    const c = dataset(`0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 WWW https://arhiv.example.com\n0 TRLR\n`);
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(byKey(rows, "links")?.incomingLinkIcons).toEqual(["https://arhiv.example.com"]);
  });

  it("matches an incoming link on one event against a citation the main keeps on another", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1777\n2 SOUR @S1@\n3 PAGE 56\n1 DEAT\n2 DATE 1834\n` +
        `0 @S1@ SOUR\n1 TITL Krstna knjiga\n1 OBJE @O1@\n0 @O1@ OBJE\n1 FILE https://example.com/p56\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 BIRT\n2 DATE 1777\n1 DEAT\n2 DATE 1834\n2 WWW https://example.com/p56\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const deatSources = byKey(rows, "DEAT.sources");
    expect(deatSources?.incomingLinkIcons).toBeUndefined();
    expect(deatSources?.state).toBe("agree");
  });

  it("tallies differing links into linkCount; matching links agree", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 WWW https://example.com/old\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 WWW https://example.com/new\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(byKey(rows, "links")?.state).toBe("conflict");
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 0, diffCount: 0, linkCount: 1 });

    const same = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 WWW https://example.com/old/\n0 TRLR\n`,
    );
    const rows2 = individualFieldRows(tr, m.individuals.get("@I1@"), same.individuals.get("@P1@"));
    expect(byKey(rows2, "links")?.state).toBe("agree"); // trailing-slash-insensitive
  });

  it("treats Matricula Online links as equal regardless of language code", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n` +
        `1 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/preddvor/04120/?pg=56\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n` +
        `1 WWW https://data.matricula-online.eu/de/slovenia/ljubljana/preddvor/04120/?pg=56\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(byKey(rows, "links")?.state).toBe("agree");
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 0, diffCount: 0, linkCount: 0 });
  });

  it("treats Geneanet cemetery links as equal regardless of language code", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 WWW https://en.geneanet.org/cemetery/view/9833663\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 WWW https://de.geneanet.org/friedhof/view/9833663\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(byKey(rows, "links")?.state).toBe("agree");
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 0, diffCount: 0, linkCount: 0 });
  });

  it("treats French Geneanet cemetery links (no subdomain, plural word) as equal to other languages", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 WWW https://en.geneanet.org/cemetery/view/9833663\n0 TRLR\n`,
    );
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 WWW https://www.geneanet.org/cimetieres/view/9833663\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    expect(byKey(rows, "links")?.state).toBe("agree");
  });

  it("treats accented/percent-encoded Geneanet cemetery words (Swedish, Portuguese) as equal to other languages", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 WWW https://en.geneanet.org/cemetery/view/9833663\n0 TRLR\n`,
    );
    const sv = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 WWW https://sv.geneanet.org/kyrkogård/view/9833663\n0 TRLR\n`,
    );
    expect(byKey(individualFieldRows(tr, m.individuals.get("@I1@"), sv.individuals.get("@P1@")), "links")?.state).toBe(
      "agree",
    );
    const pt = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 WWW https://pt.geneanet.org/cemit%C3%A9rio/view/9833663\n0 TRLR\n`,
    );
    expect(byKey(individualFieldRows(tr, m.individuals.get("@I1@"), pt.individuals.get("@P1@")), "links")?.state).toBe(
      "agree",
    );
  });

  it("resolves shared OBJE multimedia pointers to their FILE url", () => {
    // Renko.ged stores links as top-level OBJE records referenced by pointer.
    const ds = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 OBJE @M1@\n1 BURI\n2 OBJE @M2@\n` +
        `0 @M1@ OBJE\n1 FILE https://example.com/portrait\n2 TITL Portrait\n` +
        `0 @M2@ OBJE\n1 FILE https://en.geneanet.org/cemetery/view/123/persons/\n0 TRLR\n`,
    );
    const indi = ds.individuals.get("@I1@")!;
    expect(indi.links).toEqual(["https://example.com/portrait"]);
    expect(indi.events.find((e) => e.tag === "BURI")?.links).toEqual([
      "https://en.geneanet.org/cemetery/view/123/persons/",
    ]);
  });

  it("de-duplicates a link attached both to the record and to an event", () => {
    const ds = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 WWW https://example.com/x\n` +
        `1 BIRT\n2 DATE 1900\n2 WWW https://example.com/x\n0 TRLR\n`,
    );
    const empty = dataset(`0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n0 TRLR\n`);
    const rows = individualFieldRows(tr, ds.individuals.get("@I1@"), empty.individuals.get("@P1@"));
    // Record-level links render as icons on the combined "Sources" row.
    expect(byKey(rows, "links")?.mainLinkIcons).toEqual(["https://example.com/x"]);
  });

  it("surfaces a record-level SOUR citation on the combined Sources row", () => {
    const m = dataset(
      `0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 SOUR @S1@\n2 PAGE 5\n` +
        `0 @S1@ SOUR\n1 TITL Družinski arhiv\n0 TRLR\n`,
    );
    const c = dataset(`0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n0 TRLR\n`);
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const sources = byKey(rows, "links");
    expect(sources?.mainSources).toHaveLength(1);
    expect(sources?.mainSources?.[0].title).toBe("Družinski arhiv");
    expect(sources?.state).toBe("main-only");
  });

  it("flags an incoming-only record-level citation as new", () => {
    const m = dataset(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n0 TRLR\n`);
    const c = dataset(
      `0 HEAD\n0 @P1@ INDI\n1 NAME A /B/\n1 SOUR @S1@\n0 @S1@ SOUR\n1 TITL Matična knjiga\n0 TRLR\n`,
    );
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"));
    const sources = byKey(rows, "links");
    expect(sources?.incomingSources).toHaveLength(1);
    expect(sources?.state).toBe("incoming-only");
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 1, diffCount: 0, linkCount: 0 });
  });
});

describe("marriage rows on the spouse", () => {
  // A husband whose family carries the marriage; rows surface on the individual.
  const doc = (marr: string) =>
    `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @F@\n` +
    `0 @F@ FAM\n1 HUSB @H@\n1 MARR\n${marr}\n0 TRLR\n`;

  it("surfaces the marriage date/place as rows on the individual", () => {
    const m = dataset(doc("2 DATE 1875"));
    const c = dataset(doc("2 DATE 1875\n2 PLAC Graz"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);
    expect(byKey(rows, "fam.@F@.MARR.date")?.state).toBe("agree");
    expect(byKey(rows, "fam.@F@.MARR.place")?.state).toBe("incoming-only");
  });
});

describe("family custom EVEN rows on the spouse", () => {
  const doc = (body: string) =>
    `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @F@\n` +
    `0 @F@ FAM\n1 HUSB @H@\n${body}0 TRLR\n`;

  it("surfaces a family EVEN named by its TYPE, with Title and Value sub-rows", () => {
    const m = dataset(doc("1 EVEN reg-042\n2 TYPE Civil Partnership\n2 DATE 18 APR 1998\n"));
    const c = dataset(doc("1 EVEN reg-042\n2 TYPE Civil Partnership\n2 DATE 18 APR 1998\n2 PLAC Preddvor\n"));
    const rows = individualFieldRows(tr, m.individuals.get("@H@"), c.individuals.get("@H@"), m, c);
    const header = rows.find((r) => r.key === "fam.@F@.EVEN.header");
    expect(header?.label).toBe("Civil Partnership");
    expect(header?.labelTitle).toBe("event.customTooltip");
    expect(byKey(rows, "fam.@F@.EVEN.type")?.label).toBe("event.colTitle");
    const value = byKey(rows, "fam.@F@.EVEN.value");
    expect(value?.label).toBe("event.colValue");
    expect(value?.main).toBe("reg-042");
    expect(byKey(rows, "fam.@F@.EVEN.date")?.state).toBe("agree");
    expect(byKey(rows, "fam.@F@.EVEN.place")?.state).toBe("incoming-only");
    // No AGNC on either side, so no Agency row.
    expect(byKey(rows, "fam.@F@.EVEN.agency")).toBeUndefined();
  });
});

describe("aligned relative lists (children/partners)", () => {
  // Main children: Anna, Berta. Incoming: Anna (match), Doris (new). Berta has
  // no incoming counterpart, Doris no main counterpart. Children surface on the
  // parent's individual row.
  const fam = (kids: string[]) =>
    `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
    kids.map((k, i) => `0 @K${i}@ INDI\n1 NAME ${k}\n1 FAMC @F@\n`).join("") +
    `0 @F@ FAM\n1 HUSB @H@\n` +
    kids.map((_, i) => `1 CHIL @K${i}@\n`).join("") +
    `0 TRLR\n`;

  const md = dataset(fam(["Anna /Novak/", "Berta /Novak/"]));
  const cd = dataset(fam(["Anna /Novak/", "Doris /Novak/"]));
  const rows = individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd);
  const children = byKey(rows, "fam.@F@.children")!;

  it("aligns a matched child on the same line in both columns", () => {
    const m = children.main.split("\n");
    const i = children.incoming.split("\n");
    expect(m.length).toBe(i.length); // both columns have the same number of lines
    expect(m[0]).toContain("Anna");
    expect(i[0]).toContain("Anna"); // matched pair shares line 0
  });

  it("gives an unmatched child its own line with the other column blank", () => {
    const m = children.main.split("\n");
    const i = children.incoming.split("\n");
    // Berta is main-only; Doris is incoming-only — each on a line by itself.
    const bertaLine = m.findIndex((l) => l.includes("Berta"));
    const dorisLine = i.findIndex((l) => l.includes("Doris"));
    expect(i[bertaLine]).toBe(""); // nothing aligned opposite Berta
    expect(m[dorisLine]).toBe(""); // nothing aligned opposite Doris
    expect(children.state).toBe("conflict");
  });

  // Same-named siblings distinguished only by birth year: the incoming child
  // must align with the main sibling born the same year, not the first match.
  it("aligns same-named children by birth year", () => {
    const famB = (kids: { name: string; year: string }[]) =>
      `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
      kids
        .map((k, i) => `0 @K${i}@ INDI\n1 NAME ${k.name}\n1 BIRT\n2 DATE ${k.year}\n1 FAMC @F@\n`)
        .join("") +
      `0 @F@ FAM\n1 HUSB @H@\n` +
      kids.map((_, i) => `1 CHIL @K${i}@\n`).join("") +
      `0 TRLR\n`;

    const md = dataset(famB([{ name: "Janez /Novak/", year: "1850" }, { name: "Janez /Novak/", year: "1855" }]));
    const cd = dataset(famB([{ name: "Janez /Novak/", year: "1855" }]));
    const children = byKey(
      individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
      "fam.@F@.children",
    )!;
    const m = children.main.split("\n");
    const i = children.incoming.split("\n");
    const line1855 = m.findIndex((l) => l.includes("1855"));
    const line1850 = m.findIndex((l) => l.includes("1850"));
    expect(i[line1855]).toContain("1855"); // incoming child pairs with the 1855 sibling
    expect(i[line1850]).toBe(""); // the 1850 sibling stays unmatched
  });

  // Children of one couple all carry their parents' surname, so it cannot tell
  // them apart — only the given name can.
  it("keeps differently named siblings apart despite a shared surname and year", () => {
    const famD = (kids: string[]) =>
      `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
      kids
        .map((k, i) => `0 @K${i}@ INDI\n1 NAME ${k} /Novak/\n1 BIRT\n2 DATE 1810\n1 FAMC @F@\n`)
        .join("") +
      `0 @F@ FAM\n1 HUSB @H@\n` +
      kids.map((_, i) => `1 CHIL @K${i}@\n`).join("") +
      `0 TRLR\n`;

    const md = dataset(famD(["Anton"]));
    const cd = dataset(famD(["Alojz"]));
    const children = byKey(
      individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
      "fam.@F@.children",
    )!;
    const antonLine = children.main.split("\n").findIndex((l) => l.includes("Anton"));
    expect(children.incoming.split("\n")[antonLine]).toBe("");
  });

  // Two candidates both within tolerance: the closer birth year takes the child.
  it("gives an incoming child to the sibling born the same year, not the nearer one", () => {
    const famE = (kids: number[]) =>
      `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
      kids
        .map((y, i) => `0 @K${i}@ INDI\n1 NAME Janez /Novak/\n1 BIRT\n2 DATE ${y}\n1 FAMC @F@\n`)
        .join("") +
      `0 @F@ FAM\n1 HUSB @H@\n` +
      kids.map((_, i) => `1 CHIL @K${i}@\n`).join("") +
      `0 TRLR\n`;

    const md = dataset(famE([1850, 1852]));
    const cd = dataset(famE([1852]));
    const children = byKey(
      individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
      "fam.@F@.children",
    )!;
    const m = children.main.split("\n");
    const i = children.incoming.split("\n");
    expect(i[m.findIndex((l) => l.includes("1852"))]).toContain("1852");
    expect(i[m.findIndex((l) => l.includes("1850"))]).toBe("");
  });

  // A name reused after a child died young — four Marijas in one family. Each
  // must find her own record, and where the records cannot say which sibling an
  // incoming child is, none may be guessed.
  describe("a given name reused among siblings", () => {
    const famR = (name: string, years: number[]) =>
      `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
      years
        .map((y, i) => `0 @K${i}@ INDI\n1 NAME ${name} /Novak/\n1 BIRT\n2 DATE ${y}\n1 FAMC @F@\n`)
        .join("") +
      `0 @F@ FAM\n1 HUSB @H@\n` +
      years.map((_, i) => `1 CHIL @K${i}@\n`).join("") +
      `0 TRLR\n`;

    const childrenOf = (mainYears: number[], incomingYears: number[], incomingName = "Maria") => {
      const md = dataset(famR("Marija", mainYears));
      const cd = dataset(famR(incomingName, incomingYears));
      const row = byKey(
        individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
        "fam.@F@.children",
      )!;
      const m = row.main.split("\n");
      const i = row.incoming.split("\n");
      return (year: number) => i[m.findIndex((l) => l.includes(String(year)))];
    };

    it("pairs every sibling with her own birth year, two years apart or less", () => {
      // 1795 and 1797 are within tolerance of each other: exact agreement must
      // be taken first, or they cross over.
      const at = childrenOf([1793, 1795, 1797, 1799], [1793, 1795, 1797, 1799]);
      for (const y of [1793, 1795, 1797, 1799]) expect(at(y), String(y)).toContain(String(y));
    });

    it("takes the exact year even when a sibling's year sits within tolerance", () => {
      const at = childrenOf([1793, 1795, 1797], [1795]);
      expect(at(1795)).toContain("1795");
      expect(at(1793)).toBe("");
      expect(at(1797)).toBe("");
    });

    // Two records of one child — same name, same year — are interchangeable:
    // whichever way they pair, the same thing is said, so order settles it.
    it("still pairs siblings the records cannot tell apart", () => {
      const at = childrenOf([1828, 1828], [1828, 1828]);
      expect(at(1828)).toContain("1828");
      const md = dataset(famR("Marija", [1828, 1828]));
      const cd = dataset(famR("Maria", [1828, 1828]));
      const row = byKey(
        individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
        "fam.@F@.children",
      )!;
      expect(row.incoming.split("\n").filter((l) => l.trim()).length).toBe(2);
      expect(row.main.split("\n").length).toBe(2); // no extra unpaired lines
    });

    // The classic reuse: an infant dies and the next child takes her name, both
    // born in the same year. Only the day inside the year tells them apart.
    it("tells two same-year sisters apart by the day they were born", () => {
      const famDay = (dates: string[]) =>
        `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
        dates
          .map((d, i) => `0 @K${i}@ INDI\n1 NAME Marija /Novak/\n1 BIRT\n2 DATE ${d}\n1 FAMC @F@\n`)
          .join("") +
        `0 @F@ FAM\n1 HUSB @H@\n` +
        dates.map((_, i) => `1 CHIL @K${i}@\n`).join("") +
        `0 TRLR\n`;

      const md = dataset(famDay(["2 JAN 1828", "19 OCT 1828"]));
      const cd = dataset(famDay(["2 JAN 1828", "19 OCT 1828"]));
      const row = byKey(
        individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
        "fam.@F@.children",
      )!;
      // Both pair, and each with her own record — the tooltip carries the day.
      expect(row.relatives?.length).toBe(2);
      for (const p of row.relatives ?? []) {
        expect(p.main).toBeDefined();
        expect(p.incoming).toBeDefined();
        expect(p.incoming!.title).toBe(p.main!.title);
      }
    });

    // One side records only the second Marija: she must not take the first
    // one's line just because the year agrees.
    it("does not pair two same-year sisters born in different months", () => {
      const one = `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n`
        + `0 @K0@ INDI\n1 NAME Marija /Novak/\n1 BIRT\n2 DATE 2 JAN 1828\n1 FAMC @F@\n`
        + `0 @F@ FAM\n1 HUSB @H@\n1 CHIL @K0@\n0 TRLR\n`;
      const other = one.replace("2 JAN 1828", "19 OCT 1828");
      const md = dataset(one);
      const cd = dataset(other);
      const row = byKey(
        individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
        "fam.@F@.children",
      )!;
      expect(row.relatives?.length).toBe(2); // two lines, not one
      expect(row.relatives?.[0].incoming).toBeUndefined();
    });

    // …unless the two records die on the same day: then the month is a typo.
    it("pairs a child whose birth month differs but whose death date agrees", () => {
      const child = (birth: string) =>
        `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Benedik/\n1 SEX M\n1 FAMS @F@\n`
        + `0 @K0@ INDI\n1 NAME Jernej /Benedik/\n1 BIRT\n2 DATE ${birth}\n1 DEAT\n2 DATE 1 OCT 1938\n1 FAMC @F@\n`
        + `0 @F@ FAM\n1 HUSB @H@\n1 CHIL @K0@\n0 TRLR\n`;
      const md = dataset(child("19 SEP 1881"));
      const cd = dataset(child("19 AUG 1881"));
      const row = byKey(
        individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
        "fam.@F@.children",
      )!;
      expect(row.relatives?.length).toBe(1);
      expect(row.relatives?.[0].incoming).toBeDefined();
    });

    it("pairs nobody when two siblings are equally close to one incoming child", () => {
      // Maria 1795 sits a year from Marija 1794 and a year from Marija 1796 —
      // the records do not say which, so neither is claimed.
      const at = childrenOf([1794, 1796], [1795]);
      expect(at(1794)).toBe("");
      expect(at(1796)).toBe("");
    });
  });

  // A Slovenian tree against the Latin parish register it was read from: the
  // main children carry the Slovenian names, the incoming ones the Latin forms.
  describe("children named in Latin on one side", () => {
    const famC = (kids: { name: string; year: string }[]) =>
      `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Sajovic/\n1 SEX M\n1 FAMS @F@\n` +
      kids
        .map((k, i) => `0 @K${i}@ INDI\n1 NAME ${k.name}\n1 BIRT\n2 DATE ${k.year}\n1 FAMC @F@\n`)
        .join("") +
      `0 @F@ FAM\n1 HUSB @H@\n` +
      kids.map((_, i) => `1 CHIL @K${i}@\n`).join("") +
      `0 TRLR\n`;

    const md = dataset(famC([
      { name: "Neža /Sajovic/", year: "1803" },
      { name: "Katarina /Sajovic/", year: "1803" },
      { name: "Jurij /Sajovic/", year: "1808" },
    ]));
    const cd = dataset(famC([
      { name: "Agnes /Sajoviz/", year: "1803" },
      { name: "Catharina /Sajouz/", year: "1805" },
      { name: "Georgius /Sajoviz/", year: "1808" },
    ]));
    const children = byKey(
      individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd),
      "fam.@F@.children",
    )!;
    const lineOf = (name: string) => children.main.split("\n").findIndex((l) => l.includes(name));
    const incoming = children.incoming.split("\n");

    it("pairs a child with her name's Latin form", () => {
      expect(incoming[lineOf("Neža")]).toContain("Agnes");
      expect(incoming[lineOf("Jurij")]).toContain("Georgius");
    });

    // Katarina and Catharina are one child recorded a birth year apart on
    // either side of the tolerance; before, the 2-year gap outweighed the name.
    it("pairs one child across a birth year read two years apart", () => {
      expect(incoming[lineOf("Katarina")]).toContain("Catharina");
    });

    // Agnes shares Katarina's 1803 but not her name: the year alone must not
    // pair them, or it consumes the incoming child Neža needs.
    it("does not let a shared birth year pair two differently named children", () => {
      expect(incoming[lineOf("Katarina")]).not.toContain("Agnes");
      expect(children.incoming.split("\n").filter((l) => l.includes("Agnes")).length).toBe(1);
    });
  });

  // Milena, known also as Helena, against an incoming Helena born the same day.
  describe("a child's additional names and confirmed pairs", () => {
    const famN = (kids: string[]) =>
      `0 HEAD\n0 @H@ INDI\n1 NAME Anton /Tiringer/\n1 SEX M\n1 FAMS @F@\n` +
      kids.map((k, i) => `0 @K${i}@ INDI\n${k}1 FAMC @F@\n`).join("") +
      `0 @F@ FAM\n1 HUSB @H@\n` +
      kids.map((_, i) => `1 CHIL @K${i}@\n`).join("") +
      `0 TRLR\n`;
    const childrenOf = (md: ReturnType<typeof dataset>, cd: ReturnType<typeof dataset>, confirmed?: Map<string, string>) =>
      byKey(
        individualFieldRows(tr, md.individuals.get("@H@"), cd.individuals.get("@H@"), md, cd, undefined, undefined, false, confirmed),
        "fam.@F@.children",
      )!;
    const milena = "1 NAME Milena /Tiringer/\n1 NAME Helena /Tiringer/\n2 TYPE aka\n1 BIRT\n2 DATE 21 MAR 1949\n";
    const helena = "1 NAME Helena /Tiringer/\n1 BIRT\n2 DATE 21 MAR 1949\n";

    it("pairs a child through a name she is also known by", () => {
      const children = childrenOf(dataset(famN([milena])), dataset(famN([helena])));
      expect(children.relatives).toHaveLength(1);
      expect(children.relatives![0].incoming?.name).toContain("Helena");
    });

    it("pairs a confirmed child whatever the two files call her", () => {
      const md = dataset(famN(["1 NAME Milena /Tiringer/\n1 BIRT\n2 DATE 1949\n"]));
      const cd = dataset(famN([helena]));
      expect(childrenOf(md, cd).relatives).toHaveLength(2);
      const children = childrenOf(md, cd, new Map([["@K0@", "@K0@"]]));
      expect(children.relatives).toHaveLength(1);
      expect(children.relatives![0]).toMatchObject({ main: { id: "@K0@" }, incoming: { id: "@K0@" } });
    });

    it("never pairs by name an incoming child confirmed as someone else", () => {
      const children = childrenOf(dataset(famN([milena])), dataset(famN([helena])), new Map([["@K0@", "@X@"]]));
      expect(children.relatives).toHaveLength(2);
    });
  });

  // Children listed in non-chronological order in the file are shown sorted by birth.
  it("lists children sorted by birth date", () => {
    const text =
      `0 HEAD\n0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
      `0 @K0@ INDI\n1 NAME Cilka /Novak/\n1 BIRT\n2 DATE 1860\n1 FAMC @F@\n` +
      `0 @K1@ INDI\n1 NAME Ana /Novak/\n1 BIRT\n2 DATE 1850\n1 FAMC @F@\n` +
      `0 @K2@ INDI\n1 NAME Berta /Novak/\n1 BIRT\n2 DATE 5 MAR 1855\n1 FAMC @F@\n` +
      `0 @F@ FAM\n1 HUSB @H@\n1 CHIL @K0@\n1 CHIL @K1@\n1 CHIL @K2@\n0 TRLR\n`;
    const ds = dataset(text);
    const children = byKey(individualFieldRows(tr, ds.individuals.get("@H@"), undefined, ds, ds), "fam.main:@F@.children")!;
    const lines = children.main.split("\n");
    expect(lines.map((l) => l.match(/Ana|Berta|Cilka/)?.[0])).toEqual(["Ana", "Berta", "Cilka"]);
  });
});

describe("family order", () => {
  it("lists a person's unions by marriage date, else by the first child's birth, not file order", () => {
    const text = `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n` +
      `0 @H@ INDI\n1 NAME Janez /Gornik/\n1 SEX M\n1 FAMS @F2@\n1 FAMS @F3@\n1 FAMS @F1@\n` +
      `0 @W1@ INDI\n1 NAME Ana /Logar/\n1 SEX F\n1 FAMS @F1@\n` +
      `0 @W2@ INDI\n1 NAME Barbara /Nemanic/\n1 SEX F\n1 FAMS @F2@\n` +
      `0 @W3@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F3@\n` +
      `0 @C3@ INDI\n1 NAME Jurij /Gornik/\n1 BIRT\n2 DATE 1878\n1 FAMC @F3@\n` +
      `0 @F1@ FAM\n1 HUSB @H@\n1 WIFE @W1@\n1 MARR\n2 DATE 3 FEB 1875\n` +
      `0 @F2@ FAM\n1 HUSB @H@\n1 WIFE @W2@\n1 MARR\n2 DATE 16 FEB 1881\n` +
      `0 @F3@ FAM\n1 HUSB @H@\n1 WIFE @W3@\n1 CHIL @C3@\n0 TRLR\n`;
    const ds = dataset(text);
    const h = ds.individuals.get("@H@")!;
    const headers = individualFieldRows(tr, h, h, ds, ds)
      .filter((r) => /^fam\.@[^.]+@\.header$/.test(r.key))
      .map((r) => r.key);
    expect(headers).toEqual(["fam.@F1@.header", "fam.@F3@.header", "fam.@F2@.header"]);
  });
});

describe("family header naming", () => {
  const header = (body: string) => {
    const ds = dataset(`0 HEAD\n1 GEDC\n2 VERS 5.5.1\n${body}0 TRLR\n`);
    return byKey(individualFieldRows(tr, ds.individuals.get("@H@"), undefined, ds, ds), "fam.main:@F@.header")?.label;
  };

  it("names a family with no second parent for what it is", () => {
    // Nobody to name the family after — "Family with (unnamed)" would read as a
    // nameless partner who isn't there at all.
    expect(
      header(
        `0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
          `0 @K@ INDI\n1 NAME Ana /Novak/\n1 FAMC @F@\n` +
          `0 @F@ FAM\n1 HUSB @H@\n1 CHIL @K@\n`,
      ),
    ).toBe("field.familyNoPartner");
  });

  it("keeps the 'with' form for a partner the file leaves nameless", () => {
    // The partner exists as a record, so the family is still "with" someone —
    // under the translated stand-in, not the builders' English sentinel.
    expect(
      header(
        `0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
          `0 @W@ INDI\n1 SEX F\n1 FAMS @F@\n` +
          `0 @F@ FAM\n1 HUSB @H@\n1 WIFE @W@\n`,
      ),
    ).toBe("field.familyWith");
  });

  it("names the partner when the file does", () => {
    expect(
      header(
        `0 @H@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F@\n` +
          `0 @W@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @F@\n` +
          `0 @F@ FAM\n1 HUSB @H@\n1 WIFE @W@\n`,
      ),
    ).toBe("field.familyWith");
  });
});

describe("an incoming event the reader already took into the file", () => {
  const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n${body}0 TRLR\n`;
  // A residence can repeat, so Edit takes the incoming one out of the merge as
  // it materializes a main event from it: an edited copy may fail to pair with
  // its own original, and the save would then file the residence twice.
  const rowsFor = (mainBody: string, rejected: string[]) => {
    const m = dataset(wrap(mainBody));
    const c = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 PLAC Žabnica, Kranj, Slovenia\n2 ADDR Žabnica 12\n",
    ));
    return individualFieldRows(
      tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"), m, c, undefined, new Set(rejected),
    );
  };

  it("still shows what the incoming file recorded, with nothing left to decide", () => {
    const rows = rowsFor(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 PLAC Zgornje Bitnje, Kranj, Slovenia\n2 ADDR Žabnica 12\n",
      ["RESI:0"],
    );
    const place = byKey(rows, "RESI.place");
    expect(place?.main).toBe("Zgornje Bitnje, Kranj, Slovenia");
    expect(place?.incoming).toBe("Žabnica, Kranj, Slovenia");
    // Marked as settled: the panel offers no choice, and the merge cannot
    // reach the incoming event (its compare index is gone).
    expect(place?.taken).toBe(true);
    expect(place?.eventCompareIdx).toBe(-1);
    // And it is no news for the match list to count.
    expect(fieldDiffCounts(rows)).toEqual({ newCount: 0, diffCount: 0, linkCount: 0 });
  });

  it("stays blank when the reader deleted the main event instead", () => {
    // Nothing of that residence is in the file — the incoming one was thrown
    // away with it, and showing its values would invite taking it back.
    const rows = rowsFor("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n", ["RESI:0"]);
    expect(byKey(rows, "RESI.place")).toBeUndefined();
    expect(byKey(rows, "RESI.header")).toBeUndefined();
  });

  it("goes on comparing a burial, which can only be the same event", () => {
    // The once-in-a-life events are never taken out of the merge on being
    // materialized: main's corrected place stands against the incoming one,
    // with the ordinary choice between them.
    const m = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BURI\n2 PLAC Olševek, Šenčur, Slovenia\n2 ADDR Pokopališče Olševek\n",
    ));
    const c = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BURI\n2 PLAC Preddvor, Preddvor, Slovenia\n2 ADDR Pokopališče Olševek\n",
    ));
    const rows = individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"), m, c);
    expect(byKey(rows, "BURI.place")?.state).toBe("conflict");
    expect(byKey(rows, "BURI.place")?.taken).toBeUndefined();
    expect(defaultChoice(byKey(rows, "BURI.place")!)).toBe("main");
    expect(byKey(rows, "BURI.addr")?.state).toBe("agree");
  });
});

describe("an event with no details of its own", () => {
  const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n${body}0 TRLR\n`;
  const rowsFor = (mainBody: string, compareBody: string) => {
    const m = dataset(wrap(mainBody));
    const c = dataset(wrap(compareBody));
    return individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"), m, c);
  };

  /** The rows between an event's header and the next header. */
  const under = (rows: FieldRow[], headerKey: string) => {
    const at = rows.findIndex((r) => r.key === headerKey);
    if (at < 0) return undefined;
    const rest = rows.slice(at + 1);
    const end = rest.findIndex((r) => r.isGroupHeader);
    return end < 0 ? rest : rest.slice(0, end);
  };

  it("still shows its heading, so a death the file records without a date is visible", () => {
    const rows = rowsFor(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT\n",
    );
    // The heading alone: there is no field to compare, and inventing one to say
    // so would be a row about nothing.
    expect(byKey(rows, "DEAT.header")).toBeDefined();
    expect(under(rows, "DEAT.header")).toEqual([]);
  });

  it("reads the bare Y as that same fact, not as a value to compare", () => {
    // `1 DEAT Y` is GEDCOM's "it happened and no more is known" — the heading
    // says it, and no "Y" is shown as though it were data.
    const rows = rowsFor(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT Y\n",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT\n",
    );
    expect(byKey(rows, "DEAT.header")).toBeDefined();
    expect(under(rows, "DEAT.header")).toEqual([]);
  });

  it("compares its fields as usual once the event carries any", () => {
    const rows = rowsFor(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT\n2 DATE 1910\n",
    );
    expect(byKey(rows, "DEAT.date")?.state).toBe("incoming-only");
  });

  it("shows the heading of a marriage stated without a date or place", () => {
    const rows = rowsFor(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n",
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @PF1@\n" +
        "0 @PW@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @PF1@\n" +
        "0 @PF1@ FAM\n1 HUSB @P1@\n1 WIFE @PW@\n1 MARR Y\n",
    );
    expect(byKey(rows, "fam.@PF1@.MARR.header")).toBeDefined();
    expect(under(rows, "fam.@PF1@.MARR.header")).toEqual([]);
  });
});

describe("a record-level incoming link is reviewed on the event it will land on", () => {
  const BOOK =
    "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
    "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n";
  const wrap = (body: string) => `0 HEAD\n1 CHAR UTF-8\n${body}0 TRLR\n`;
  const incoming = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
      "1 WWW https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58\n",
  );

  function rowsFor(mainText: string, incomingText = incoming) {
    const m = dataset(mainText);
    const c = dataset(incomingText);
    return individualFieldRows(tr, m.individuals.get("@I1@"), c.individuals.get("@P1@"), m, c);
  }

  it("moves it off the person's own Sources row onto the birth it documents", () => {
    // The file cites this baptism book on the births it documents, so the
    // merge will write the link there — and that is where it is reviewed.
    const rows = rowsFor(
      wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE 56\n" + BOOK),
    );
    expect(byKey(rows, "links")).toBeUndefined();
    const birth = byKey(rows, "BIRT.sources");
    expect(birth?.incomingLinkIcons).toEqual([
      "https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58",
    ]);
    // Marked as the record-level link it is, so the merge writes it from here…
    expect(birth?.incomingRecordLinks).toEqual(birth?.incomingLinkIcons);
    // …and taken by default: a new page adds to the birth's sources, it
    // replaces nothing.
    expect(defaultChoice(birth!)).toBe("both");
  });

  it("reads as agreement when the main already cites that very page", () => {
    // The page the incoming file links is the one the main's birth already
    // cites: one row, both columns, nothing to decide — and no second copy of
    // the same book on the person's own row.
    const rows = rowsFor(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE 58\n" +
          "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58\n",
      ),
    );
    expect(byKey(rows, "links")).toBeUndefined();
    const birth = byKey(rows, "BIRT.sources");
    expect(birth?.state).toBe("agree");
    expect(birth?.incomingRecordLinks).toBeUndefined();
  });

  it("moves it onto an event only the incoming file brings", () => {
    // The main has no birth at all, but the incoming record brings one and the
    // merge writes a record's links after every other row — so the citation
    // lands on that new birth, and the reader decides it there, beside it.
    const rows = rowsFor(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" + BOOK));
    expect(byKey(rows, "links")).toBeUndefined();
    expect(byKey(rows, "BIRT.sources")?.incomingRecordLinks).toEqual([
      "https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58",
    ]);
  });

  it("keeps a link on the person when neither file has an event of its register", () => {
    const rows = rowsFor(
      wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" + BOOK),
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "1 WWW https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58\n",
      ),
    );
    expect(byKey(rows, "links")?.incomingLinkIcons).toEqual([
      "https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58",
    ]);
    expect(byKey(rows, "BIRT.sources")).toBeUndefined();
  });
});
