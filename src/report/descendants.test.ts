import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { displayName, primaryName } from "../match/relatives";
import type { Individual } from "../gedcom/types";
import { buildDescendants } from "./descendants";
import { factText, reportToText } from "./text";
import { marriageFact, publicReport, type FactLine } from "./model";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}

/** Identity translator: tests assert on keys, not localized labels. */
const tr = (key: string) => key;
const nameOf = (indi: Individual) => displayName(primaryName(indi));

const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;

// Root Janez (1870–1940) with two unions: first Marija (⚭ 1895; children
// Peter 1896 and Ana 1899), then Neža (⚭ 1920; child Tone 1921). Peter ⚭ Eva
// (1925) has Ivan (1926, recorded before his older sister) and Mira (1924);
// Ana ⚭ Franc (1930) has Vida (1931). Tone is childless. Spouses are not
// descendants and must not be numbered.
const DESCENDANTS = wrap(
  "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1870\n1 DEAT\n2 DATE 1940\n1 FAMS @F1@\n1 FAMS @F2@\n" +
    "0 @I2@ INDI\n1 NAME Marija /Oblak/\n1 SEX F\n1 BIRT\n2 DATE 1872\n1 DEAT\n2 DATE 1918\n1 FAMS @F1@\n" +
    "0 @I3@ INDI\n1 NAME Peter /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1896\n1 DEAT\n2 DATE 1960\n1 FAMC @F1@\n1 FAMS @F3@\n" +
    "0 @I4@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1899\n1 DEAT\n2 DATE 1970\n1 FAMC @F1@\n1 FAMS @F4@\n" +
    "0 @I5@ INDI\n1 NAME Neza /Kovac/\n1 SEX F\n1 BIRT\n2 DATE 1890\n1 DEAT\n2 DATE 1950\n1 FAMS @F2@\n" +
    "0 @I6@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1921\n1 DEAT\n2 DATE 1980\n1 FAMC @F2@\n" +
    "0 @I7@ INDI\n1 NAME Eva /Zajc/\n1 SEX F\n1 BIRT\n2 DATE 1900\n1 DEAT\n2 DATE 1970\n1 FAMS @F3@\n" +
    "0 @I8@ INDI\n1 NAME Ivan /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1926\n1 DEAT\n2 DATE 1990\n1 FAMC @F3@\n" +
    "0 @I9@ INDI\n1 NAME Mira /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1924\n1 DEAT\n2 DATE 1995\n1 FAMC @F3@\n" +
    "0 @I10@ INDI\n1 NAME Franc /Kos/\n1 SEX M\n1 BIRT\n2 DATE 1898\n1 DEAT\n2 DATE 1975\n1 FAMS @F4@\n" +
    "0 @I11@ INDI\n1 NAME Vida /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1931\n1 DEAT\n2 DATE 2010\n1 FAMC @F4@\n" +
    "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n1 CHIL @I4@\n1 MARR\n2 DATE 1895\n2 PLAC Kranj\n" +
    "0 @F2@ FAM\n1 HUSB @I1@\n1 WIFE @I5@\n1 CHIL @I6@\n1 MARR\n2 DATE 1920\n" +
    "0 @F3@ FAM\n1 HUSB @I3@\n1 WIFE @I7@\n1 CHIL @I8@\n1 CHIL @I9@\n1 MARR\n2 DATE 1922\n" +
    "0 @F4@ FAM\n1 HUSB @I10@\n1 WIFE @I4@\n1 CHIL @I11@\n1 MARR\n2 DATE 1930\n",
);

const NOW = 2000;

describe("buildDescendants", () => {
  const ds = dataset(DESCENDANTS);
  const data = buildDescendants(ds, "@I1@", nameOf, NOW)!;
  const all = data.generations.flatMap((g) => g.entries);

  it("numbers descendants sequentially in order of appearance", () => {
    expect(all.map((e) => `${e.num}:${e.id}`)).toEqual([
      "1:@I1@",
      "2:@I3@", "3:@I4@", "4:@I6@", // children: union order, birth order within
      "5:@I9@", "6:@I8@", "7:@I11@", // grandchildren: Mira (1924) before Ivan (1926)
    ]);
    expect(data.total).toBe(7);
  });

  it("groups each generation's children per union, naming both parents", () => {
    const gen2 = data.generations[2].entries;
    expect(gen2.map((e) => `${e.num}<${e.parentNum}`)).toEqual(["5<2", "6<2", "7<3"]);
    // Parents carry name, sex and lifespan so the heading renders them like
    // any other name.
    expect(gen2[0].parent).toMatchObject({ name: "Peter Novak", sex: "M", years: "1896–1960" });
    expect(gen2[0].parentSpouse).toMatchObject({ name: "Eva Zajc", sex: "F", years: "1900–1970" });
    expect(gen2[0].parentFam).toBe("@F3@");
    expect(gen2[2].parent).toMatchObject({ name: "Ana Novak" });
    expect(gen2[2].parentSpouse).toMatchObject({ name: "Franc Kos" });
    // The root's two unions are two separate groups in generation 1.
    const gen1 = data.generations[1].entries;
    expect(gen1.map((e) => `${e.parentFam}:${e.parentSpouse?.name}`)).toEqual([
      "@F1@:Marija Oblak", "@F1@:Marija Oblak", "@F2@:Neza Kovac",
    ]);
  });

  it("indexes a union's children with roman numerals in birth order", () => {
    const all2 = data.generations.flatMap((g) => g.entries);
    expect(all2.map((e) => `${e.num}:${e.childIndex ?? "-"}`)).toEqual([
      "1:-", // the root has no child index
      "2:1", "3:2", "4:1", // Peter i, Ana ii (F1); Tone i (F2)
      "5:1", "6:2", "7:1", // Mira i, Ivan ii (F3); Vida i (F4)
    ]);
  });

  it("lists every union as its own ⚭ line, spouses named but not numbered", () => {
    const root = all.find((e) => e.num === 1)!;
    expect(root.facts.map((f) => `${f.tag}${f.spouse ? ":" + f.spouse : ""}`)).toEqual([
      "BIRT", "MARR:Marija Oblak", "MARR:Neza Kovac", "DEAT",
    ]);
    // No spouse ever appears as an entry.
    for (const spouseId of ["@I2@", "@I5@", "@I7@", "@I10@"]) {
      expect(all.some((e) => e.id === spouseId)).toBe(false);
    }
  });

  it("carries the partner's lifespan, sex and parents on the ⚭ line", () => {
    // Give Eva Zajc recorded parents so her origin clause has both names.
    const withParents = dataset(
      DESCENDANTS
        .replace("2 DATE 1970\n1 FAMS @F3@\n", "2 DATE 1970\n1 FAMS @F3@\n1 FAMC @F6@\n")
        .replace(
          "0 TRLR\n",
          "0 @I13@ INDI\n1 NAME Alojz /Zajc/\n1 SEX M\n1 BIRT\n2 DATE 1870\n1 DEAT\n2 DATE 1930\n1 FAMS @F6@\n" +
            "0 @I14@ INDI\n1 NAME Roza /Kalan/\n1 SEX F\n1 BIRT\n2 DATE 1875\n1 DEAT\n2 DATE 1940\n1 FAMS @F6@\n" +
            "0 @F6@ FAM\n1 HUSB @I13@\n1 WIFE @I14@\n1 CHIL @I7@\n0 TRLR\n",
        ),
    );
    const d = buildDescendants(withParents, "@I1@", nameOf, NOW)!;
    const peter = d.generations.flatMap((g) => g.entries).find((e) => e.id === "@I3@")!;
    const marr = peter.facts.find((f) => f.tag === "MARR")!;
    expect(marr).toMatchObject({
      spouse: "Eva Zajc",
      spouseYears: "1900–1970",
      spouseSex: "F",
      spouseFather: { name: "Alojz Zajc", living: false },
      spouseMother: { name: "Roza Kalan", living: false },
    });
  });

  it("marks a union the file records as unmarried with ⚯, a divorced one with ⚮", () => {
    const d = dataset(
      DESCENDANTS
        .replace("1 CHIL @I6@\n1 MARR\n2 DATE 1920\n", "1 CHIL @I6@\n1 _MSTAT Partners\n")
        .replace("1 CHIL @I11@\n1 MARR\n2 DATE 1930\n", "1 CHIL @I11@\n1 MARR\n2 DATE 1930\n1 DIV\n"),
    );
    const text = reportToText(tr, buildDescendants(d, "@I1@", nameOf, NOW)!, "descendants", "Register");
    expect(text).toContain("⚭ 1895, Kranj — Marija Oblak");
    expect(text).toContain("⚯ — Neza Kovac");
    expect(text).toContain("⚮ 1930 — Franc Kos");
  });

  it("emits a union line for an unrecorded union when the partner is known, marked ⚯", () => {
    // Strip the second union's MARR entirely: the partner alone earns the line,
    // and with no marriage on record it is a partnership, not a ⚭.
    const noMarr = dataset(DESCENDANTS.replace("1 MARR\n2 DATE 1920\n", ""));
    const d = buildDescendants(noMarr, "@I1@", nameOf, NOW)!;
    const root = d.generations[0].entries[0];
    const marrs = root.facts.filter((f) => f.tag === "MARR");
    expect(marrs.map((f) => `${f.glyph} ${f.spouse}:${f.date ?? "-"}`)).toEqual([
      "⚭ Marija Oblak:1895", "⚯ Neza Kovac:-",
    ]);
    // A marriage recorded without a date (MARR Y) keeps its ⚭.
    const bare = dataset(DESCENDANTS.replace("1 MARR\n2 DATE 1920\n", "1 MARR Y\n"));
    const bareRoot = buildDescendants(bare, "@I1@", nameOf, NOW)!.generations[0].entries[0];
    expect(bareRoot.facts.filter((f) => f.tag === "MARR").map((f) => f.glyph)).toEqual(["⚭", "⚭"]);
  });

  it("keeps the original number for a child reached through both parents", () => {
    // First cousins Ivan (6) and Vida (7) marry; their daughter appears under
    // both, keeping one register number.
    const cousins = dataset(
      DESCENDANTS
        .replace("2 DATE 1926\n1 DEAT\n2 DATE 1990\n1 FAMC @F3@\n", "2 DATE 1926\n1 DEAT\n2 DATE 1990\n1 FAMC @F3@\n1 FAMS @F5@\n")
        .replace("2 DATE 1931\n1 DEAT\n2 DATE 2010\n1 FAMC @F4@\n", "2 DATE 1931\n1 DEAT\n2 DATE 2010\n1 FAMC @F4@\n1 FAMS @F5@\n")
        .replace(
          "0 TRLR\n",
          "0 @I12@ INDI\n1 NAME Iva /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1955\n1 DEAT\n2 DATE 1999\n1 FAMC @F5@\n" +
            "0 @F5@ FAM\n1 HUSB @I8@\n1 WIFE @I11@\n1 CHIL @I12@\n1 MARR\n2 DATE 1954\n0 TRLR\n",
        ),
    );
    const data = buildDescendants(cousins, "@I1@", nameOf, NOW)!;
    const entries = data.generations.flatMap((g) => g.entries);
    const occurrences = entries.filter((e) => e.id === "@I12@");
    expect(occurrences).toHaveLength(2);
    expect(occurrences[0]).toMatchObject({ num: 8, dupOf: undefined });
    expect(occurrences[1]).toMatchObject({ num: 8, dupOf: 8, facts: [] });
    // …and the head-count stays a count of people: the cross-reference entry is
    // the same Iva, so 8 descendants and 9 entries.
    expect(entries).toHaveLength(9);
    expect(data.total).toBe(8);
  });

  it("returns undefined for an unknown root", () => {
    expect(buildDescendants(ds, "@NOPE@", nameOf, NOW)).toBeUndefined();
  });

  it("handles a childless root", () => {
    const solo = dataset(wrap("0 @I1@ INDI\n1 NAME Solo /One/\n1 BIRT\n2 DATE 1950\n"));
    const d = buildDescendants(solo, "@I1@", nameOf, NOW)!;
    expect(d.generations).toHaveLength(1);
    expect(d.total).toBe(1);
  });
});

describe("reportToText (descendants)", () => {
  const ds = dataset(DESCENDANTS);
  const data = buildDescendants(ds, "@I1@", nameOf, NOW)!;

  it("renders register generation headings and both-parent children groups", () => {
    const text = reportToText(tr, data, "descendants", "Janez Novak — Register");
    expect(text).toContain("register.gen.1");
    expect(text).toContain("register.gen.2");
    expect(text).toContain("register.childrenOfBoth"); // both parents known
    expect(text).toContain("2 I. Peter Novak (1896–1960)"); // register no. + roman child index
    expect(text).toContain("     ⚭ 1922 — Eva Zajc (1900–1970)");
  });
});

describe("factText (⚭ partner tail)", () => {
  const fact: FactLine = {
    tag: "MARR",
    glyph: "⚭",
    date: "1950",
    spouse: "Eva Zajc",
    spouseYears: "1928–",
    spouseLiving: true,
    spouseSex: "F",
    spouseFather: { name: "Alojz Zajc", living: false },
    spouseMother: { name: "Roza Kalan", living: true },
  };

  it("appends the partner's years and sexed origin clause", () => {
    expect(factText(tr, fact)).toBe("⚭ 1950 — Eva Zajc (1928–), register.spouseOriginBoth_F");
  });

  it("privacy redacts a living partner like an entry: label, no years, no origin", () => {
    const livingNameOf = (p: { id: string; sex: string }) => `Living ${p.id} ${p.sex}`;
    expect(factText(tr, { ...fact, spouseId: "@I9@" }, { privacyLiving: true, livingNameOf })).toBe(
      "⚭ 1950 — Living @I9@ F",
    );
  });

  it("privacy keeps a deceased partner but drops a living parent's name", () => {
    // Only the deceased father survives the privacy filter, so the clause
    // falls back to its father-only form; the living mother stays out.
    const dead = { ...fact, spouseYears: "1928–1990", spouseLiving: false };
    expect(factText(tr, dead, { privacyLiving: true, livingNameOf: () => "Living" })).toBe(
      "⚭ 1950 — Eva Zajc (1928–1990), register.spouseOriginFather_F",
    );
  });

  it("leads with the partner alone on a dateless line", () => {
    expect(factText(tr, { tag: "MARR", glyph: "⚭", spouse: "Neza Kovac" })).toBe("⚭ — Neza Kovac");
  });
});

describe("the mark of an ended union's line", () => {
  // Neither standard defines a separation: both spellings are drawn with the
  // hollow mark of a non-standard tag, as Edit and the Timeline draw them.
  it.each(["SEPA", "_SEPR"])("is the non-standard ◦ for %s, and ⚮ for a divorce", (tag) => {
    const ds = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 FAMS @F1@\n1 FAMS @F2@\n0 @I2@ INDI\n1 NAME Ana /Kos/\n1 FAMS @F1@\n" +
        "0 @I3@ INDI\n1 NAME Eva /Zajc/\n1 FAMS @F2@\n" +
        `0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1900\n1 ${tag}\n2 DATE 1910\n` +
        "0 @F2@ FAM\n1 HUSB @I1@\n1 WIFE @I3@\n1 MARR\n2 DATE 1912\n1 DIV\n2 DATE 1920\n",
    ));
    expect(marriageFact(ds.families.get("@F1@")!, "Ana")?.ended).toMatchObject({ tag, glyph: "◦" });
    expect(marriageFact(ds.families.get("@F2@")!, "Eva")?.ended).toMatchObject({ tag: "DIV", glyph: "⚮" });
  });
});

describe("what the file flags private", () => {
  // Janez's death and one of his notes are private, so is the note on his
  // birth (a shared record); his second family is private as a whole.
  const flagged = dataset(
    DESCENDANTS.replace(
      "1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1870\n1 DEAT\n2 DATE 1940\n",
      "1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1870\n2 NOTE @N1@\n1 DEAT\n2 DATE 1940\n2 PLAC Skrita vas\n2 RESN privacy\n" +
        "1 NOTE Secret diary\n2 RESN privacy\n1 NOTE Kept a mill\n",
    )
      .replace("1 CHIL @I6@\n1 MARR\n2 DATE 1920\n", "1 CHIL @I6@\n1 RESN privacy\n1 MARR\n2 DATE 1920\n2 PLAC Tajno\n")
      .replace("0 TRLR", "0 @N1@ NOTE Born out of wedlock\n1 RESN privacy\n0 TRLR"),
  );
  const text = reportToText(tr, buildDescendants(flagged, "@I1@", nameOf, NOW, { notes: true })!, "descendants", "Register");

  it("never prints a private event, note or family's events", () => {
    expect(text).not.toMatch(/1940|Skrita vas|Secret diary|out of wedlock|1920|Tajno/);
    expect(text).toContain("Kept a mill");
    // The private family's partner is still named.
    expect(text).toContain("Neza Kovac");
  });
});

describe("publicReport (a living partner's union)", () => {
  // Neža, Janez's second wife, is living: born 1950, no death.
  const living = dataset(DESCENDANTS.replace("2 DATE 1890\n1 DEAT\n2 DATE 1950\n1 FAMS @F2@", "2 DATE 1950\n1 FAMS @F2@").replace("1 MARR\n2 DATE 1920\n", "1 MARR\n2 DATE 1971\n2 PLAC Bled\n"));
  const data = buildDescendants(living, "@I1@", nameOf, 2026, { age: true })!;
  const opts = { privacyLiving: true, livingNameOf: () => "Living" };

  it("shows the couple's mark and the partner only — no date, place or ages", () => {
    const janez = publicReport(data).generations[0].entries[0];
    const union = janez.facts.find((f) => f.fam === "@F2@")!;
    expect(factText(tr, union, opts)).toBe("⚭ — Living");
    const text = reportToText(tr, publicReport(data), "descendants", "Register", opts);
    expect(text).not.toMatch(/1971|Bled/);
    // The first marriage, with a dead wife, keeps its details.
    expect(text).toContain("⚭ 1895");
  });
});
