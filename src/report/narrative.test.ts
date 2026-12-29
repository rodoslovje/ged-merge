import { describe, expect, it } from "vitest";
import i18next from "i18next";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { parseDate } from "../gedcom/date";
import { displayName, primaryName } from "../match/relatives";
import type { Individual } from "../gedcom/types";
import { en } from "../locales/en";
import { sl } from "../locales/sl";
import type { Translate } from "../locales/i18n";
import { buildDescendants } from "./descendants";
import { buildAhnentafel } from "./ahnentafel";
import type { ReportData, ReportEntry } from "./model";
import { publicReport, sourceLabel } from "./model";
import { childGroups, isBefore, planEntry } from "./narrative";
import { narrativeEntry, narrativeLangFor, narrativeParagraph } from "./narrativeText";
import { narrativeEn } from "./lang/en";
import { narrativeSl } from "./lang/sl";
import { narrativeHr } from "./lang/hr";
import { factText, reportToText } from "./text";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}

const nameOf = (indi: Individual) => displayName(primaryName(indi));
const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;
const NOW = 2000;

/** A real i18next t over the app's locale maps, so the tests exercise the
 *  actual templates (context fallback, interpolation) end to end. */
function makeT(lng: "en" | "sl"): Translate {
  const inst = i18next.createInstance();
  void inst.init({
    lng,
    initAsync: false,
    resources: { en: { translation: en }, sl: { translation: sl } },
    interpolation: { escapeValue: false },
  });
  return inst.t.bind(inst) as Translate;
}
const tEn = makeT("en");
const tSl = makeT("sl");

// Franc (M): birth + baptism, one marriage with two children, an occupation,
// death + burial — the full statement lineup in one person.
const FAMILY = wrap(
  "0 @I1@ INDI\n1 NAME Franc /Novak/\n1 SEX M\n1 BIRT\n2 DATE 5 MAY 1848\n2 PLAC Škofja Loka\n" +
    "1 BAPM\n2 DATE 7 MAY 1848\n1 OCCU kmet\n2 DATE 1880\n1 DEAT\n2 DATE 3 JAN 1912\n2 PLAC Ljubljana\n" +
    "1 BURI\n2 DATE 5 JAN 1912\n1 FAMS @F1@\n" +
    "0 @I2@ INDI\n1 NAME Marija /Oblak/\n1 SEX F\n1 BIRT\n2 DATE 1846\n1 DEAT\n2 DATE 1900\n1 FAMS @F1@\n" +
    "0 @I3@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1867\n1 DEAT\n2 DATE 1940\n1 FAMC @F1@\n" +
    "0 @I4@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1870\n1 DEAT\n2 DATE 1941\n1 FAMC @F1@\n" +
    "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n1 CHIL @I4@\n1 MARR\n2 DATE 4 FEB 1866\n2 PLAC Škofja Loka\n",
);

function reportOf(text: string, root: string): ReportData {
  const data = buildDescendants(dataset(text), root, nameOf, NOW, { occupation: true });
  expect(data).toBeDefined();
  return data!;
}

function rootEntry(data: ReportData): ReportEntry {
  return data.generations[0].entries[0];
}

describe("en date phrases", () => {
  const phrase = (raw: string) => narrativeEn.datePhrase(parseDate(raw));
  it.each([
    ["5 MAY 1848", "on 5 May 1848"],
    ["MAY 1848", "in May 1848"],
    ["1848", "in 1848"],
    ["ABT 1848", "about 1848"],
    ["BEF 5 MAY 1848", "before 5 May 1848"],
    ["AFT MAY 1848", "after May 1848"],
    ["BET 1848 AND 1850", "between 1848 and 1850"],
    // A calendar the file names, and a year before the common era.
    ["@#DJULIAN@ 14 JAN 1700", "on 14 January 1700 (Julian calendar)"],
    ["44 BCE", "in 44 BCE"],
  ])("%s → %s", (raw, expected) => {
    expect(phrase(raw)).toBe(expected);
  });
});

describe("sl date phrases", () => {
  const phrase = (raw: string) => narrativeSl.datePhrase(parseDate(raw));
  it.each([
    // genitive months; year-only dates get "leta"
    ["5 MAY 1848", "5. maja 1848"],
    ["MAY 1848", "maja 1848"],
    ["1848", "leta 1848"],
    ["ABT 1848", "okoli leta 1848"],
    // pred + instrumental, po + locative
    ["BEF 5 MAY 1848", "pred 5. majem 1848"],
    ["AFT MAY 1848", "po maju 1848"],
    ["AFT 1848", "po letu 1848"],
    // two bare years take the dual
    ["BET 1848 AND 1850", "med letoma 1848 in 1850"],
    ["BET MAY 1848 AND JUN 1850", "med majem 1848 in junijem 1850"],
    ["FROM 1848 TO 1850", "od leta 1848 do leta 1850"],
    // A calendar the file names, and a year before the common era.
    ["@#DJULIAN@ 14 JAN 1700", "14. januarja 1700 (po julijanskem koledarju)"],
    ["44 BCE", "leta 44 pr. n. št."],
  ])("%s → %s", (raw, expected) => {
    expect(phrase(raw)).toBe(expected);
  });

  it("counts children in the accusative after 'imeti'", () => {
    expect([1, 2, 3, 4, 5, 101].map((n) => narrativeSl.childCount(n))).toEqual([
      "enega otroka", // one to four read as words
      "dva otroka",
      "tri otroke",
      "štiri otroke",
      "5 otrok",
      "101 otroka",
    ]);
  });
});

describe("hr date phrases", () => {
  const phrase = (raw: string) => narrativeHr.datePhrase(parseDate(raw));
  it.each([
    // genitive months and a dotted year; a year alone gets "godine"
    ["5 MAY 1848", "5. svibnja 1848."],
    ["MAY 1848", "u svibnju 1848."],
    ["1848", "1848. godine"],
    ["ABT 1848", "oko 1848. godine"],
    ["BEF 5 MAY 1848", "prije 5. svibnja 1848."],
    ["AFT NOV 1848", "nakon studenoga 1848."],
    // two bare years share one "godine"
    ["BET 1848 AND 1850", "između 1848. i 1850. godine"],
    ["BET MAY 1848 AND JUN 1850", "između svibnja 1848. i lipnja 1850."],
    ["FROM 1848 TO 1850", "od 1848. godine do 1850. godine"],
    ["@#DJULIAN@ 14 JAN 1700", "14. siječnja 1700. (po julijanskom kalendaru)"],
    ["44 BCE", "44. pr. Kr."],
  ])("%s → %s", (raw, expected) => {
    expect(phrase(raw)).toBe(expected);
  });

  it("labels a date as a form would", () => {
    expect(narrativeHr.dateLabel(parseDate("5 MAY 1848"))).toBe("5. svibnja 1848.");
    expect(narrativeHr.dateLabel(parseDate("MAY 1848"))).toBe("svibanj 1848.");
    expect(narrativeHr.dateLabel(parseDate("1848"))).toBe("1848.");
    expect(narrativeHr.dateLabel(parseDate("EST 1848"))).toBe("oko 1848. godine (procijenjeno)");
  });

  it("reads typed Croatian month words", () => {
    expect(narrativeHr.dateLabel(parseDate("5. svibnja 1848"))).toBe("5. svibnja 1848.");
    expect(narrativeHr.dateLabel(parseDate("prije 3. ožujka 1900"))).toBe("prije 3. ožujka 1900.");
  });

  it("counts children with the collective numerals", () => {
    expect([1, 2, 3, 4, 5, 21].map((n) => narrativeHr.childCount(n))).toEqual([
      "jedno dijete",
      "dvoje djece",
      "troje djece",
      "četvero djece",
      "5 djece",
      "21 dijete",
    ]);
  });
});

describe("planEntry", () => {
  const data = reportOf(FAMILY, "@I1@");
  const groups = childGroups(data);
  const root = rootEntry(data);
  const plan = planEntry(root, groups.get(root.num));

  it("fuses vitals and pairs children with their union's marriage", () => {
    expect(plan.map((s) => s.kind)).toEqual(["bornBaptized", "married", "children", "occupation", "diedBuried"]);
  });

  it("names the person once, then switches to the short subject", () => {
    expect(plan.map((s) => s.subject)).toEqual(["name", "pronoun", "pronoun", "pronoun", "pronoun"]);
  });

  it("names a child through the given namer, so privacy reaches the parent's sentence", () => {
    const names = childGroups(data, (e) => `«${e.id}»`).get(root.num)!.flatMap((g) => g.names);
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((n) => /^«@I\d+@»$/.test(n))).toBe(true);
  });

  it("plans nothing for duplicate entries", () => {
    expect(planEntry({ ...root, dupOf: 1 })).toEqual([]);
  });

  it("keeps the couple children form for an undated union with a known partner", () => {
    // The partner alone now earns the ⚭ fact — the marriage exists, only its
    // date is unrecorded — so the children still follow the couple wording.
    const noMarr = FAMILY.replace("1 MARR\n2 DATE 4 FEB 1866\n2 PLAC Škofja Loka\n", "");
    const d = reportOf(noMarr, "@I1@");
    const r = rootEntry(d);
    const kinds = planEntry(r, childGroups(d).get(r.num));
    // The undated union sits at its first child's birth (1867), so it comes
    // before the dated occupation (1880), children in tow.
    expect(kinds.map((s) => `${s.kind}${s.kind === "children" ? `:${s.couple ? "couple" : "solo"}` : ""}`)).toEqual([
      "bornBaptized",
      "married",
      "children:couple",
      "occupation",
      "diedBuried",
    ]);
  });

  it("uses the single-parent children form when the union has no partner at all", () => {
    const soloParent = FAMILY
      .replace("1 MARR\n2 DATE 4 FEB 1866\n2 PLAC Škofja Loka\n", "")
      .replace("1 WIFE @I2@\n", "");
    const d = reportOf(soloParent, "@I1@");
    const r = rootEntry(d);
    const kinds = planEntry(r, childGroups(d).get(r.num));
    // The dateless children group follows the dated run (the 1880 occupation).
    expect(kinds.map((s) => `${s.kind}${s.kind === "children" ? `:${s.couple ? "couple" : "solo"}` : ""}`)).toEqual([
      "bornBaptized",
      "occupation",
      "children:solo",
      "diedBuried",
    ]);
  });
});

describe("narrativeParagraph", () => {
  const data = reportOf(FAMILY, "@I1@");
  const groups = childGroups(data);
  const paragraph = (t: Translate, lng: "en" | "sl", e: ReportEntry) =>
    narrativeParagraph(t, narrativeLangFor(lng), e, planEntry(e, groups.get(e.num)));

  it("tells Franc's story in English", () => {
    expect(paragraph(tEn, "en", rootEntry(data))).toBe(
      "Franc Novak was born on 5 May 1848 in Škofja Loka and baptized on 7 May 1848. " +
        "He married Marija Oblak (1846–1900) on 4 February 1866 in Škofja Loka. " +
        "They had two children: Ana Novak and Janez Novak. " +
        "He worked as kmet in 1880. " +
        "He died on 3 January 1912 in Ljubljana and was buried on 5 January 1912.",
    );
  });

  it("tells Franc's story in Slovenian (gendered verbs, declined months, nominative places/names)", () => {
    expect(paragraph(tSl, "sl", rootEntry(data))).toBe(
      "Franc Novak se je rodil 5. maja 1848 v kraju Škofja Loka, krščen je bil 7. maja 1848. " +
        "Njegova žena je bila Marija Oblak (1846–1900); poročila sta se 4. februarja 1866 v kraju Škofja Loka. " +
        "Imela sta dva otroka: Ana Novak in Janez Novak. " +
        "Bil je kmet leta 1880. " +
        "Umrl je 3. januarja 1912 v kraju Ljubljana, pokopan je bil 5. januarja 1912.",
    );
  });

  it("names an unmarried partner instead of a wedding, children right after", () => {
    // The file records the couple as partners: no MARR, `_MSTAT Partners`.
    const unmarried = FAMILY.replace(
      "1 MARR\n2 DATE 4 FEB 1866\n2 PLAC Škofja Loka\n",
      "1 _MSTAT Partners\n",
    );
    const d = reportOf(unmarried, "@I1@");
    const g = childGroups(d);
    const r = rootEntry(d);
    const en = narrativeParagraph(tEn, narrativeLangFor("en"), r, planEntry(r, g.get(r.num)));
    expect(en).toContain(
      "He lived in an unmarried union with Marija Oblak (1846–1900). They had two children: Ana Novak and Janez Novak.",
    );
    expect(en).not.toContain("married Marija");
    const sl = narrativeParagraph(tSl, narrativeLangFor("sl"), r, planEntry(r, g.get(r.num)));
    expect(sl).toContain(
      "Njegova partnerka je bila Marija Oblak (1846–1900). Imela sta dva otroka: Ana Novak in Janez Novak.",
    );
    expect(sl).not.toContain("poroč");
  });

  it("tells the partner's parents right after the marriage, keyed to the partner's sex", () => {
    const withParents = FAMILY
      .replace("1 DEAT\n2 DATE 1900\n1 FAMS @F1@\n", "1 DEAT\n2 DATE 1900\n1 FAMS @F1@\n1 FAMC @F2@\n")
      .replace(
        "0 TRLR\n",
        "0 @I5@ INDI\n1 NAME Alojz /Oblak/\n1 SEX M\n1 BIRT\n2 DATE 1820\n1 DEAT\n2 DATE 1890\n1 FAMS @F2@\n" +
          "0 @I6@ INDI\n1 NAME Roza /Kalan/\n1 SEX F\n1 BIRT\n2 DATE 1825\n1 DEAT\n2 DATE 1895\n1 FAMS @F2@\n" +
          "0 @F2@ FAM\n1 HUSB @I5@\n1 WIFE @I6@\n1 CHIL @I2@\n0 TRLR\n",
      );
    const d = reportOf(withParents, "@I1@");
    const g = childGroups(d);
    const r = rootEntry(d);
    const en = narrativeParagraph(tEn, narrativeLangFor("en"), r, planEntry(r, g.get(r.num)));
    expect(en).toContain(
      "He married Marija Oblak (1846–1900) on 4 February 1866 in Škofja Loka. " +
        "Her parents were Alojz Oblak and Roza Kalan. " +
        "They had two children:",
    );
    const slText = narrativeParagraph(tSl, narrativeLangFor("sl"), r, planEntry(r, g.get(r.num)));
    expect(slText).toContain(
      "Njegova žena je bila Marija Oblak (1846–1900); poročila sta se 4. februarja 1866 v kraju Škofja Loka. " +
        "Njena starša sta bila Alojz Oblak in Roza Kalan. " +
        "Imela sta dva otroka:",
    );
  });

  it("uses feminine forms for a female subject", () => {
    // Ana is generation 1, first child.
    const ana = data.generations[1].entries.find((e) => e.id === "@I3@")!;
    const text = paragraph(tSl, "sl", ana);
    expect(text).toBe("Ana Novak se je rodila leta 1867. Umrla je leta 1940.");
  });

  it("always names a person of unknown sex and falls back to the /-a forms", () => {
    const noSex = FAMILY.replace("1 NAME Franc /Novak/\n1 SEX M\n", "1 NAME Franc /Novak/\n");
    const d = reportOf(noSex, "@I1@");
    const text = paragraph(tSl, "sl", rootEntry(d));
    expect(text).toContain("Franc Novak se je rodil/-a 5. maja 1848");
    expect(text).toContain("Franc Novak je umrl/-a");
  });

  it("gives the ahnentafel root their own marriage (their spouse is no ancestor)", () => {
    const ds = dataset(LIVING);
    const anc = buildAhnentafel(ds, "@I1@", nameOf, 2026)!;
    const root = anc.generations[0].entries[0];
    expect(root.facts.some((f) => f.tag === "MARR")).toBe(true);
    const text = narrativeParagraph(tSl, narrativeLangFor("sl"), root, planEntry(root, childGroups(anc).get(root.num)));
    // Present tense (both living), no children sentence (ancestors direction).
    expect(text).toContain("Njegova žena je Silvija Sekušak (1976); poročila sta se 18. aprila 1998");
    expect(text).not.toContain("otrok");
  });

  it("feeds the ahnentafel too (marriage on the father's entry, no children sentences)", () => {
    const ds = dataset(FAMILY);
    const anc = buildAhnentafel(ds, "@I3@", nameOf, NOW)!;
    const father = anc.generations[1].entries.find((e) => e.id === "@I1@")!;
    const plan = planEntry(father, childGroups(anc).get(father.num));
    expect(plan.map((s) => s.kind)).toEqual(["bornBaptized", "married", "diedBuried"]);
    expect(narrativeParagraph(tEn, narrativeLangFor("en"), father, plan)).toContain(
      "He married Marija Oblak on 4 February 1866",
    );
  });
});

// Luka (M, living): unspaced and duplicated place hierarchy, three dated
// residences with street addresses, a living wife and two living children —
// the fixture behind the place-cleanup, variation-ladder and tense rules.
const LIVING = wrap(
  "0 @I1@ INDI\n1 NAME Luka /Renko/\n1 SEX M\n1 BIRT\n2 DATE 16 MAR 1974\n2 PLAC Kranj,Kranj,Slovenia\n" +
    "1 RESI\n2 DATE 1974\n2 PLAC Stražišče,Kranj,Slovenia\n2 ADDR Hafnarjeva pot 21a\n" +
    "1 RESI\n2 DATE OCT 1997\n2 PLAC Ljubljana,Ljubljana,Slovenia\n2 ADDR Cesta v Pečale 50\n" +
    "1 RESI\n2 DATE JUN 2014\n2 PLAC Ljubljana,Ljubljana,Slovenia\n2 ADDR Ulica bratov Martinec 12\n" +
    "1 FAMS @F1@\n" +
    "0 @I2@ INDI\n1 NAME Silvija /Sekušak/\n1 SEX F\n1 BIRT\n2 DATE 1976\n1 FAMS @F1@\n" +
    "0 @I3@ INDI\n1 NAME Živa /Renko/\n1 SEX F\n1 BIRT\n2 DATE 1999\n1 FAMC @F1@\n" +
    "0 @I4@ INDI\n1 NAME Hana /Renko/\n1 SEX F\n1 BIRT\n2 DATE 2001\n1 FAMC @F1@\n" +
    "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n1 CHIL @I4@\n1 MARR\n2 DATE 18 APR 1998\n2 PLAC Stražišče,Kranj,Slovenia\n",
);

describe("living people, addresses and repeated residences", () => {
  const data = buildDescendants(dataset(LIVING), "@I1@", nameOf, 2026, { residence: true })!;
  const groups = childGroups(data);
  const root = rootEntry(data);
  const plan = planEntry(root, groups.get(root.num));
  const paragraph = (t: Translate, lng: "en" | "sl") =>
    narrativeParagraph(t, narrativeLangFor(lng), root, plan);

  it("climbs the residence variation ladder (plain → then → finally)", () => {
    expect(plan.filter((s) => s.kind === "residence").map((s) => s.variant)).toEqual([
      undefined,
      "then",
      "finally",
    ]);
  });

  it("keeps the present tense and tidies places in Slovenian", () => {
    expect(paragraph(tSl, "sl")).toBe(
      "Luka Renko se je rodil 16. marca 1974 v kraju Kranj, Slovenia. " +
        "Živel je leta 1974 na naslovu Hafnarjeva pot 21a, Stražišče, Kranj, Slovenia. " +
        "Pozneje je živel oktobra 1997 na naslovu Cesta v Pečale 50, Ljubljana, Slovenia. " +
        "Njegova žena je Silvija Sekušak (1976); poročila sta se 18. aprila 1998 v kraju Stražišče, Kranj, Slovenia. " +
        "Imata dva otroka: Živa Renko in Hana Renko. " +
        "Nazadnje je živel junija 2014 na naslovu Ulica bratov Martinec 12, Ljubljana, Slovenia.",
    );
  });

  it("keeps the present tense and tidies places in English", () => {
    expect(paragraph(tEn, "en")).toBe(
      "Luka Renko was born on 16 March 1974 in Kranj, Slovenia. " +
        "He lived in 1974 at Hafnarjeva pot 21a, Stražišče, Kranj, Slovenia. " +
        "He later lived in October 1997 at Cesta v Pečale 50, Ljubljana, Slovenia. " +
        "He married Silvija Sekušak (1976) on 18 April 1998 in Stražišče, Kranj, Slovenia. " +
        "They have two children: Živa Renko and Hana Renko. " +
        "He last lived in June 2014 at Ulica bratov Martinec 12, Ljubljana, Slovenia.",
    );
  });

  it("keeps living parents in the present tense, and privacy drops years and living parents", () => {
    const withParents = LIVING
      .replace("1 NAME Silvija /Sekušak/\n1 SEX F\n1 BIRT\n2 DATE 1976\n1 FAMS @F1@\n", "1 NAME Silvija /Sekušak/\n1 SEX F\n1 BIRT\n2 DATE 1976\n1 FAMS @F1@\n1 FAMC @F2@\n")
      .replace(
        "0 TRLR\n",
        "0 @I5@ INDI\n1 NAME Ivan /Sekušak/\n1 SEX M\n1 BIRT\n2 DATE 1950\n1 FAMS @F2@\n" +
          "0 @I6@ INDI\n1 NAME Vera /Horvat/\n1 SEX F\n1 BIRT\n2 DATE 1952\n1 FAMS @F2@\n" +
          "0 @F2@ FAM\n1 HUSB @I5@\n1 WIFE @I6@\n1 CHIL @I2@\n0 TRLR\n",
      );
    const d = buildDescendants(dataset(withParents), "@I1@", nameOf, 2026)!;
    const g = childGroups(d);
    const r = rootEntry(d);
    const open = narrativeParagraph(tSl, narrativeLangFor("sl"), r, planEntry(r, g.get(r.num)));
    // Both parents presumed living: the origin sentence stays in the present.
    expect(open).toContain("Njegova žena je Silvija Sekušak (1976); poročila sta se");
    expect(open).toContain("Njena starša sta Ivan Sekušak in Vera Horvat.");
    // Privacy: the living wife is redacted like an entry — her kinship /
    // "Living" label, no years — and the origin sentence disappears whole.
    const livingNameOf = () => "Živa oseba";
    const priv = narrativeParagraph(tSl, narrativeLangFor("sl"), r, planEntry(r, g.get(r.num), { privacyLiving: true, livingNameOf }));
    expect(priv).toContain("Njegova žena je Živa oseba; poročila sta se");
    expect(priv).not.toContain("Silvija");
    expect(priv).not.toContain("starša");
  });

  it("tells a living wife's wedding without its date or place under privacy", () => {
    const widower = LIVING.replace("2 DATE 16 MAR 1974\n2 PLAC Kranj,Kranj,Slovenia\n", "2 DATE 16 MAR 1974\n2 PLAC Kranj,Kranj,Slovenia\n1 DEAT\n2 DATE 2020\n");
    const d = publicReport(buildDescendants(dataset(widower), "@I1@", nameOf, 2026)!);
    const r = rootEntry(d);
    const priv = narrativeParagraph(tSl, narrativeLangFor("sl"), r, planEntry(r, childGroups(d).get(r.num), { privacyLiving: true, livingNameOf: () => "Živa oseba" }));
    expect(priv).toContain("Njegova žena je bila Živa oseba.");
    expect(priv).not.toMatch(/1998|aprila|Stražišče/);
  });

  it("returns to the past tense once the spouse is deceased", () => {
    const widowed = LIVING.replace(
      "1 NAME Silvija /Sekušak/\n1 SEX F\n1 BIRT\n2 DATE 1976\n",
      "1 NAME Silvija /Sekušak/\n1 SEX F\n1 BIRT\n2 DATE 1976\n1 DEAT\n2 DATE 2020\n",
    );
    const d = buildDescendants(dataset(widowed), "@I1@", nameOf, 2026)!;
    const r = rootEntry(d);
    const text = narrativeParagraph(tSl, narrativeLangFor("sl"), r, planEntry(r, childGroups(d).get(r.num)));
    expect(text).toContain("Njegova žena je bila Silvija Sekušak");
    expect(text).toContain("Imela sta dva otroka");
  });
});

// Sourced and noted events: a person source, a paged birth citation with a
// short note, a baptism with an AGNC, and a death with CAUS + a long note.
const SOURCED = wrap(
  "0 @I1@ INDI\n1 NAME Franc /Novak/\n1 SEX M\n1 SOUR @S1@\n1 NOTE Rodbina iz Poljanske doline.\n" +
    "1 BIRT\n2 DATE 5 MAY 1848\n2 SOUR @S1@\n3 PAGE 23\n2 NOTE Born at home.\n" +
    "1 BAPM\n2 DATE 7 MAY 1848\n2 AGNC Župnija Stražišče\n" +
    "1 DEAT\n2 DATE 1912\n2 CAUS pljučnica\n2 SOUR @S2@\n3 PAGE 114\n2 NOTE Selil se je večkrat.\n3 CONT Podrobnosti v arhivu.\n" +
    "0 @S1@ SOUR\n1 TITL Krstna knjiga\n" +
    "0 @S2@ SOUR\n1 TITL Mrliška knjiga\n",
);

describe("notes and sources in the narrative", () => {
  const data = buildDescendants(dataset(SOURCED), "@I1@", nameOf, NOW, { notes: true, sources: true })!;
  const root = rootEntry(data);
  const nt = (t: Translate, lng: "en" | "sl") =>
    narrativeEntry(t, narrativeLangFor(lng), root, planEntry(root, childGroups(data).get(root.num)));

  it("marks sentences with superscript footnotes, weaves short notes in, numbers long ones", () => {
    const en = nt(tEn, "en");
    expect(en.paragraph).toBe(
      "Franc Novak was born on 5 May 1848 and baptized on 7 May 1848 at Župnija Stražišče.¹ ² (Born at home.) " +
        "He died in 1912 (cause: pljučnica).³ ⁴",
    );
    // Record-level source first (¹), the paged birth citation (²), the death
    // citation (³), then the multi-line death note as a footnote (⁴).
    expect(en.footnotes).toEqual([
      { source: { text: "§ Krstna knjiga", page: undefined, url: undefined } },
      { source: { text: "§ Krstna knjiga", page: "23", url: undefined } },
      { source: { text: "§ Mrliška knjiga", page: "114", url: undefined } },
      { note: "Selil se je večkrat.\nPodrobnosti v arhivu." },
    ]);
  });

  it("phrases agency and cause in Slovenian frames", () => {
    expect(nt(tSl, "sl").paragraph).toBe(
      "Franc Novak se je rodil 5. maja 1848, krščen je bil 7. maja 1848 (Župnija Stražišče).¹ ² (Born at home.) " +
        "Umrl je leta 1912 (vzrok: pljučnica).³ ⁴",
    );
  });

  it("says what the record calls a birth (TYPE), in the sentence and on the list line", () => {
    const typed = SOURCED.replace("1 BIRT\n", "1 BIRT\n2 TYPE nezakonski otrok\n");
    const d = buildDescendants(dataset(typed), "@I1@", nameOf, NOW)!;
    const r = rootEntry(d);
    const e = narrativeEntry(tSl, narrativeLangFor("sl"), r, planEntry(r, childGroups(d).get(r.num)));
    expect(e.paragraph).toContain("se je rodil 5. maja 1848 (nezakonski otrok)");
    expect(factText(tSl, r.facts.find((f) => f.tag === "BIRT")!)).toBe("* 5 MAY 1848 (nezakonski otrok)");
  });

  it("names the land and country of the event's time after its place, when asked to", () => {
    const placed = SOURCED.replace("1 BIRT\n", "1 BIRT\n2 PLAC Kranj\n");
    const periodOf = (e: { tag: string }) => (e.tag === "BIRT" ? "Vojvodina Kranjska, Avstrijsko cesarstvo" : undefined);
    const d = buildDescendants(dataset(placed), "@I1@", nameOf, NOW, { periodOf })!;
    const r = rootEntry(d);
    const e = narrativeEntry(tSl, narrativeLangFor("sl"), r, planEntry(r, childGroups(d).get(r.num)));
    expect(e.paragraph).toContain("v kraju Kranj (Vojvodina Kranjska, Avstrijsko cesarstvo)");
    expect(factText(tSl, r.facts.find((f) => f.tag === "BIRT")!)).toBe(
      "* 5 MAY 1848, Kranj (Vojvodina Kranjska, Avstrijsko cesarstvo)",
    );
    // Not asked for, the line is what it always was.
    const plain = rootEntry(buildDescendants(dataset(placed), "@I1@", nameOf, NOW)!);
    expect(factText(tSl, plain.facts.find((f) => f.tag === "BIRT")!)).toBe("* 5 MAY 1848, Kranj");
  });

  it("writes a place by its first part alone when asked to, but whole where the country of the time is unknown", () => {
    const placed = SOURCED.replace("1 BIRT\n", "1 BIRT\n2 PLAC Kranj, Kranj, Slovenija\n2 ADDR Glavni trg 4\n");
    const birth = (opts: Parameters<typeof buildDescendants>[4]) => {
      const d = buildDescendants(dataset(placed), "@I1@", nameOf, NOW, opts)!;
      const r = rootEntry(d);
      return {
        line: factText(tSl, r.facts.find((f) => f.tag === "BIRT")!),
        prose: narrativeEntry(tSl, narrativeLangFor("sl"), r, planEntry(r, childGroups(d).get(r.num))).paragraph,
      };
    };
    // On its own: the first part, with the address kept.
    const short = birth({ shortPlace: true });
    expect(short.line).toBe("* 5 MAY 1848, Glavni trg 4, Kranj");
    expect(short.prose).toContain("na naslovu Glavni trg 4, Kranj");
    expect(short.prose).not.toContain("Slovenija");
    // With the country of the time: the short place carries it …
    const known = birth({ shortPlace: true, periodOf: () => "Vojvodina Kranjska, Avstrijsko cesarstvo" });
    expect(known.line).toBe("* 5 MAY 1848, Glavni trg 4, Kranj (Vojvodina Kranjska, Avstrijsko cesarstvo)");
    // … and a place it has no answer for stays whole.
    const unknown = birth({ shortPlace: true, periodOf: () => undefined });
    expect(unknown.line).toBe("* 5 MAY 1848, Glavni trg 4, Kranj, Kranj, Slovenija");
  });

  it("gives a repeat citation its first number", () => {
    const twice = SOURCED.replace("2 SOUR @S2@\n3 PAGE 114\n", "2 SOUR @S1@\n3 PAGE 23\n");
    const d = buildDescendants(dataset(twice), "@I1@", nameOf, NOW, { sources: true })!;
    const r = rootEntry(d);
    const e = narrativeEntry(tEn, narrativeLangFor("en"), r, planEntry(r, childGroups(d).get(r.num)));
    expect(e.footnotes).toHaveLength(2); // person source + the one paged citation
    expect(e.paragraph).toContain("at Župnija Stražišče.¹ ²");
    expect(e.paragraph).toContain("He died in 1912 (cause: pljučnica).²");
  });

  it("labels the cited page in the report language", () => {
    expect(sourceLabel(tEn, { text: "§ Krstna knjiga", page: "23" })).toBe("§ Krstna knjiga, page 23");
    expect(sourceLabel(tSl, { text: "§ Krstna knjiga", page: "23" })).toBe("§ Krstna knjiga, stran 23");
  });
});

describe("reportToText narrative style", () => {
  it("replaces the glyph fact lines with the paragraph and numbers the citations", () => {
    const data = buildDescendants(dataset(SOURCED), "@I1@", nameOf, NOW, { notes: true, sources: true })!;
    const groups = childGroups(data);
    const lang = narrativeLangFor("en");
    const text = reportToText(tEn, data, "descendants", "Title", {
      narrativeOf: (e) => narrativeEntry(tEn, lang, e, planEntry(e, groups.get(e.num))),
    });
    expect(text).toContain("Franc Novak was born on 5 May 1848");
    // Person-level notes and sources: the note as its own block under the
    // paragraph, the source as footnote ¹ on the opening sentence.
    expect(text).toContain("Rodbina iz Poljanske doline.");
    expect(text).toContain("¹ § Krstna knjiga");
    expect(text).toContain("² § Krstna knjiga, page 23");
    expect(text).toContain("⁴ Selil se je večkrat.");
    expect(text).not.toContain("⚭");
  });
});

describe("union wording rules", () => {
  // Franc (M, 1848–1912) with two unions: Marija (1846–1890, daughter Ana
  // 1867) and Neža (1860–1930, son Tone 1895). Each case varies the two
  // family bodies.
  const twoUnions = (f1: string, f2: string) =>
    wrap(
      "0 @I1@ INDI\n1 NAME Franc /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1848\n1 DEAT\n2 DATE 1912\n1 FAMS @F1@\n1 FAMS @F2@\n" +
        "0 @I2@ INDI\n1 NAME Marija /Oblak/\n1 SEX F\n1 BIRT\n2 DATE 1846\n1 DEAT\n2 DATE 1890\n1 FAMS @F1@\n" +
        "0 @I3@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1867\n1 DEAT\n2 DATE 1940\n1 FAMC @F1@\n" +
        "0 @I4@ INDI\n1 NAME Neza /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1860\n1 DEAT\n2 DATE 1930\n1 FAMS @F2@\n" +
        "0 @I5@ INDI\n1 NAME Tone /Kos/\n1 SEX M\n1 BIRT\n2 DATE 1895\n1 DEAT\n2 DATE 1960\n1 FAMC @F2@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n" + f1 +
        "0 @F2@ FAM\n1 HUSB @I1@\n1 WIFE @I4@\n1 CHIL @I5@\n" + f2,
    );
  const story = (f1: string, f2: string, lng: "en" | "sl") => {
    const d = reportOf(twoUnions(f1, f2), "@I1@");
    const r = rootEntry(d);
    return narrativeParagraph(lng === "en" ? tEn : tSl, narrativeLangFor(lng), r, planEntry(r, childGroups(d).get(r.num)));
  };

  it("names the spouse of an undated marriage without an empty 'they married'", () => {
    const sl = story("1 MARR Y\n", "", "sl");
    expect(sl).toContain("Njegova žena je bila Marija Oblak (1846–1890). Imela sta enega otroka: Ana Novak.");
    expect(sl).not.toContain("poročila sta se.");
    expect(story("1 MARR Y\n", "", "en")).toContain("He was married to Marija Oblak (1846–1890).");
  });

  it("tells a widower's remarriage after the first wife's death", () => {
    const f1 = "1 MARR\n2 DATE 1866\n";
    const f2 = "1 MARR\n2 DATE 1894\n";
    expect(story(f1, f2, "sl")).toContain(
      "Ovdovel je leta 1890 in se znova poročil leta 1894; njegova žena je bila Neza Kos (1860–1930).",
    );
    expect(story(f1, f2, "en")).toContain("He was widowed in 1890 and married Neza Kos (1860–1930) in 1894.");
  });

  it("says when a couple married only after their first child", () => {
    const f1 = "1 MARR\n2 DATE 12 MAY 1868\n";
    expect(story(f1, "", "sl")).toContain(
      "Njegova partnerka in pozneje žena je bila Marija Oblak (1846–1890); poročila sta se šele 12. maja 1868.",
    );
    expect(story(f1, "", "en")).toContain(
      "He married Marija Oblak (1846–1890) on 12 May 1868; their first child was born before the wedding.",
    );
    // Same year, month unknown on one side: not certainly before.
    expect(story("1 MARR\n2 DATE 4 FEB 1867\n", "", "sl")).not.toContain("šele");
    // A bounded wedding counts by its edge; an approximate one never does.
    expect(story("1 MARR\n2 DATE AFT 1867\n", "", "sl")).toContain("poročila sta se šele po letu 1867.");
    expect(story("1 MARR\n2 DATE ABT 1870\n", "", "sl")).toContain(
      "Njegova žena je bila Marija Oblak (1846–1890); poročila sta se okoli leta 1870.",
    );
  });

  it("calls the partner of a union with no marriage record a partner, never a wife", () => {
    const sl = story("", "", "sl");
    expect(sl).toContain("Njegova partnerka je bila Marija Oblak (1846–1890). Imela sta enega otroka: Ana Novak.");
    // The second partner opens with "later", and neither union is a marriage.
    expect(sl).toContain("Pozneje je bila njegova partnerka Neza Kos (1860–1930).");
    expect(sl).not.toMatch(/žena|poroč|Znova/);
    expect(story("", "", "en")).toContain("He had a partner, Marija Oblak (1846–1890).");
    // A marriage recorded without a date (MARR Y) still has a wife.
    expect(story("1 MARR Y\n", "", "sl")).toContain("Njegova žena je bila Marija Oblak");
  });

  it("tells a remarriage after a bounded wedding date by its edge", () => {
    // Marija died in 1890: AFT 1891 is certainly later, BEF 1894 is not.
    const f1 = "1 MARR\n2 DATE 1866\n";
    expect(story(f1, "1 MARR\n2 DATE AFT 1891\n", "sl")).toContain("Ovdovel je leta 1890 in se znova poročil po letu 1891;");
    expect(story(f1, "1 MARR\n2 DATE BEF 1894\n", "sl")).toContain("Znova se je poročil pred letom 1894;");
  });

  it("does not call the first wedding after a partnership a remarriage", () => {
    const sl = story("1 _MSTAT Partners\n", "1 MARR\n2 DATE 1894\n", "sl");
    expect(sl).toContain("Njegova partnerka je bila Marija Oblak (1846–1890).");
    expect(sl).toContain("Njegova žena je bila Neza Kos (1860–1930); poročila sta se leta 1894.");
    expect(sl).not.toContain("Znova");
  });

  it("tells a separation after the union's children, the marriage standing until the death", () => {
    const f1 = "1 MARR\n2 DATE 1866\n1 SEPA\n2 DATE 1880\n";
    const sl = story(f1, "1 MARR\n2 DATE 1894\n", "sl");
    expect(sl).toContain(
      "Imela sta enega otroka: Ana Novak. Razšla sta se leta 1880. Ovdovel je leta 1890 in se znova poročil leta 1894;",
    );
    expect(story(f1, "", "en")).toContain("They had one child: Ana Novak. They separated in 1880.");
    // Partners with no marriage record separate too.
    expect(story("1 SEPA\n", "", "sl")).toContain(
      "Njegova partnerka je bila Marija Oblak (1846–1890). Imela sta enega otroka: Ana Novak. Razšla sta se.",
    );
  });

  it("tells a divorce after the union's children, and no widowhood after it", () => {
    const f1 = "1 MARR\n2 DATE 1866\n1 DIV\n2 DATE 1880\n";
    const f2 = "1 MARR\n2 DATE 1894\n";
    const sl = story(f1, f2, "sl");
    expect(sl).toContain("Imela sta enega otroka: Ana Novak. Ločila sta se leta 1880. Znova se je poročil leta 1894;");
    expect(sl).not.toContain("Ovdovel");
    expect(story(f1, f2, "en")).toContain("They divorced in 1880. He then married Neza Kos");
  });
});

describe("isBefore", () => {
  const before = (a: string, b: string) => isBefore(parseDate(a), parseDate(b));
  it("compares only as precisely as both dates are known", () => {
    expect(before("1865", "1866")).toBe(true);
    expect(before("1866", "4 FEB 1866")).toBe(false);
    expect(before("JAN 1866", "4 FEB 1866")).toBe(true);
    expect(before("FEB 1866", "4 FEB 1866")).toBe(false);
    expect(before("3 FEB 1866", "4 FEB 1866")).toBe(true);
    expect(before("1866", "1866")).toBe(false);
  });
  it("reads a bound by its one known edge", () => {
    expect(before("BEF 1866", "1866")).toBe(true); // ends before 1866 starts
    expect(before("BEF 1866", "1865")).toBe(false);
    expect(before("1867", "AFT 1867")).toBe(true); // starts after 1867 ends
    expect(before("AFT 1860", "1866")).toBe(false); // open-ended
    expect(before("BET 1860 AND 1865", "1866")).toBe(true);
    expect(before("BET 1860 AND 1866", "1866")).toBe(false);
  });
  it("never counts an approximate date", () => {
    expect(before("ABT 1860", "1866")).toBe(false);
    expect(before("1850", "ABT 1866")).toBe(false);
    expect(before("EST 1860", "1866")).toBe(false);
  });
});
