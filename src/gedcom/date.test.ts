import { describe, expect, it } from "vitest";
import { parseDate, dateRefines, dateText, dateToSortKey } from "./date";

describe("dateText — a date's text for display", () => {
  it("writes a 5.5.1 calendar escape the way GEDCOM 7 spells it", () => {
    expect(dateText(parseDate("@#DJULIAN@ 14 JAN 1700"))).toBe("JULIAN 14 JAN 1700");
    expect(dateText(parseDate("ABT @#DJULIAN@ 1700"))).toBe("JULIAN ABT 1700");
  });
  it("drops the escape on both ends of a range", () => {
    expect(dateText(parseDate("BET @#DJULIAN@ 1700 AND @#DJULIAN@ 1710"))).toBe("JULIAN BET 1700 AND 1710");
    expect(dateText(parseDate("FROM @#DJULIAN@ 1 MAR 1700 TO @#DJULIAN@ 2 APR 1701"))).toBe("JULIAN FROM 1 MAR 1700 TO 2 APR 1701");
    expect(parseDate("BET @#DJULIAN@ 1700 AND @#DJULIAN@ 1710")).toMatchObject({ calendar: "JULIAN", year: 1700, year2: 1710 });
    // Two calendars: no one word can speak for both.
    const mixed = "BET @#DJULIAN@ 1700 AND @#DGREGORIAN@ 1710";
    expect(dateText(parseDate(mixed))).toBe(mixed);
  });
  it("leaves every other value as the file wrote it", () => {
    expect(dateText(parseDate("JULIAN 14 JAN 1700"))).toBe("JULIAN 14 JAN 1700");
    expect(dateText(parseDate("14 JAN 1700"))).toBe("14 JAN 1700");
    expect(dateText(parseDate("44 BCE"))).toBe("44 BCE");
  });
});

describe("parseDate — Slovenian/German month words", () => {
  it("parses Slovenian months (nominative, genitive, abbreviations)", () => {
    expect(parseDate("5 maj 1989")).toMatchObject({ day: 5, month: 5, year: 1989 });
    expect(parseDate("21. marca 2011")).toMatchObject({ day: 21, month: 3, year: 2011 });
    expect(parseDate("avgust 1900")).toMatchObject({ month: 8, year: 1900 });
    expect(parseDate("5 okt 1850")).toMatchObject({ day: 5, month: 10, year: 1850 });
  });

  it("parses German months", () => {
    expect(parseDate("3 Mai 1900")).toMatchObject({ day: 3, month: 5, year: 1900 });
    expect(parseDate("12 Dez 1899")).toMatchObject({ day: 12, month: 12, year: 1899 });
  });

  it("parses month-first and hyphenated forms", () => {
    expect(parseDate("AVG 31 1897")).toMatchObject({ day: 31, month: 8, year: 1897 });
    expect(parseDate("okt 7 2019")).toMatchObject({ day: 7, month: 10, year: 2019 });
    expect(parseDate("10-JUL-2016")).toMatchObject({ day: 10, month: 7, year: 2016 });
  });
});

describe("parseDate — before/after operators and Slovenian qualifiers", () => {
  it("maps < and > to before/after", () => {
    expect(parseDate("<1901")).toMatchObject({ qualifier: "before", year: 1901 });
    expect(parseDate(">13 DEC 1949")).toMatchObject({
      qualifier: "after", day: 13, month: 12, year: 1949,
    });
  });

  it("understands Slovenian qualifier words", () => {
    expect(parseDate("OKOLI 1850")).toMatchObject({ qualifier: "about", year: 1850 });
    expect(parseDate("Približno 1880")).toMatchObject({ qualifier: "about", year: 1880 });
    expect(parseDate("PRED 1900")).toMatchObject({ qualifier: "before", year: 1900 });
  });
});

describe("parseDate — partial dates with placeholders", () => {
  it("keeps the year when day/month are unknown", () => {
    expect(parseDate(".__.1945")).toMatchObject({ qualifier: "exact", year: 1945 });
    expect(parseDate("__.__.1945")).toMatchObject({ year: 1945 });
    expect(parseDate("__.<>.1780")).toMatchObject({ year: 1780 });
  });

  it("keeps a known month with an unknown day", () => {
    expect(parseDate("_.9.1911")).toMatchObject({ month: 9, year: 1911 });
    expect(parseDate("--.7.2011")).toMatchObject({ month: 7, year: 2011 });
  });

  it("leaves fully-unknown placeholder dates as unknown", () => {
    expect(parseDate(".__.____").qualifier).toBe("unknown");
    expect(parseDate("____").qualifier).toBe("unknown");
    expect(parseDate(".__.19__").qualifier).toBe("unknown");
  });

  it("flags a structured all-unknown date so reshape can re-render it", () => {
    expect(parseDate(".__.____")).toMatchObject({ qualifier: "unknown", placeholder: true });
    expect(parseDate("__.__.____")).toMatchObject({ qualifier: "unknown", placeholder: true });
    // A lone token or a partly-known year is not a structured placeholder date.
    expect(parseDate("____").placeholder).toBeUndefined();
    expect(parseDate(".__.19__").placeholder).toBeUndefined();
  });
});

describe("parseDate — ranges, dual dating, parentheses", () => {
  it("treats a year–year span as a period", () => {
    expect(parseDate("1790-1803")).toMatchObject({
      qualifier: "between", year: 1790, year2: 1803,
    });
    expect(parseDate("1770/1785")).toMatchObject({
      qualifier: "between", year: 1770, year2: 1785,
    });
  });

  it("takes the first year of an old/new-style dual date", () => {
    expect(parseDate("2 FEB 1746/47")).toMatchObject({ day: 2, month: 2, year: 1746 });
    expect(parseDate("1850/83")).toMatchObject({ year: 1850 });
  });

  it("unwraps a date in parentheses", () => {
    expect(parseDate("(ABT 1810)")).toMatchObject({ qualifier: "about", year: 1810 });
    expect(parseDate("(okt 7 2019)")).toMatchObject({ day: 7, month: 10, year: 2019 });
  });

  it("reads a parenthesised date as a phrase, never as an exact date", () => {
    // GEDCOM's date phrase: the text is what the file states, and the year in
    // it only how we read it.
    expect(parseDate("(1900)")).toMatchObject({ qualifier: "interpreted", year: 1900 });
    expect(parseDate("(okt 7 2019)").qualifier).toBe("interpreted");
  });

  it("still rejects genuine junk", () => {
    expect(parseDate("xxx-template").qualifier).toBe("unknown");
    expect(parseDate("Y").qualifier).toBe("unknown");
    expect(parseDate("BREZ IZOBRAZBE").qualifier).toBe("unknown");
  });
});

describe("parseDate — existing forms still work", () => {
  it("keeps English/numeric parsing intact", () => {
    expect(parseDate("12 FEB 1900")).toMatchObject({ day: 12, month: 2, year: 1900 });
    expect(parseDate("ABT 1900")).toMatchObject({ qualifier: "about", year: 1900 });
    expect(parseDate("20.02.1989", "DMY")).toMatchObject({ day: 20, month: 2, year: 1989 });
    expect(parseDate("BET 1900 AND 1905")).toMatchObject({
      qualifier: "between", year: 1900, year2: 1905,
    });
  });
});

describe("parseDate — house-style short years", () => {
  it("keeps the two-digit window for house-style dates", () => {
    expect(parseDate("21. marca 89").year).toBe(1989);
    expect(parseDate("AVG 31 97").year).toBe(1997);
    expect(parseDate("31.12.89").year).toBe(1989);
  });
});

describe("dateRefines — incoming is a more exact same date", () => {
  it("treats a full date as refining a year-only one", () => {
    expect(dateRefines("1949", "12 MAR 1949")).toBe(true);
    expect(dateRefines("1949", "MAR 1949")).toBe(true);
    expect(dateRefines("MAR 1949", "12 MAR 1949")).toBe(true);
    expect(dateRefines("ABT 1949", "12 MAR 1949")).toBe(true);
  });

  it("treats an exact assertion as refining the same about date", () => {
    expect(dateRefines("ABT 12 MAR 1949", "12 MAR 1949")).toBe(true);
  });

  it("does not refine when components contradict", () => {
    expect(dateRefines("12 MAR 1949", "13 MAR 1949")).toBe(false);
    expect(dateRefines("JAN 1949", "12 MAR 1949")).toBe(false);
    expect(dateRefines("1949", "12 MAR 1950")).toBe(false);
  });

  it("does not refine when incoming is equal or less precise", () => {
    expect(dateRefines("12 MAR 1949", "12 MAR 1949")).toBe(false);
    expect(dateRefines("12 MAR 1949", "1949")).toBe(false);
  });

  it("prefers a calculated date to an estimated one, even in another year", () => {
    expect(dateRefines("ABT 1841", "CAL 1841")).toBe(true);
    expect(dateRefines("EST 1840", "CAL 1841")).toBe(true);
    expect(dateRefines("ABT 25 MAR 1841", "CAL 1841")).toBe(true);
    expect(dateRefines("CAL 1841", "ABT 1841")).toBe(false);
    expect(dateRefines("CAL 1841", "EST 1841")).toBe(false);
  });

  it("prefers an exact date to an estimated one, even in another year", () => {
    expect(dateRefines("ABT 1775", "5 DEC 1768")).toBe(true);
    expect(dateRefines("EST 1830", "1825")).toBe(true);
    expect(dateRefines("5 DEC 1768", "ABT 1775")).toBe(false);
    // A calculated date is reckoned, not guessed: only its own year refines it.
    expect(dateRefines("CAL 1841", "25 MAR 1838")).toBe(false);
  });

  it("still prefers an exact date to a calculated, estimated or bounded one", () => {
    expect(dateRefines("CAL 1841", "25 MAR 1841")).toBe(true);
    expect(dateRefines("BEF 1841", "25 MAR 1841")).toBe(true);
    expect(dateRefines("25 MAR 1841", "CAL 1841")).toBe(false);
    expect(dateRefines("1841", "CAL 1841")).toBe(false);
  });

  it("prefers an exact date to a BEF/AFT bound, even in another year", () => {
    expect(dateRefines("BEF 1727", "27 OCT 1726")).toBe(true);
    expect(dateRefines("AFT 1800", "3 MAY 1802")).toBe(true);
    expect(dateRefines("BEF 1727", "1726")).toBe(true);
    expect(dateRefines("27 OCT 1726", "BEF 1727")).toBe(false);
    expect(dateRefines("BEF 1727", "ABT 1726")).toBe(false);
    expect(dateRefines("AFT 1800", "3 MAY 1800")).toBe(true);
  });

  it("leaves an exact date that contradicts the bound, or says less than it, to the reader", () => {
    expect(dateRefines("BEF 1727", "15 MAR 1780")).toBe(false);
    expect(dateRefines("AFT 1800", "3 MAY 1750")).toBe(false);
    expect(dateRefines("BEF 12 MAR 1727", "1700")).toBe(false);
  });

  it("leaves ranges to the default", () => {
    expect(dateRefines("BET 1949 AND 1950", "12 MAR 1949")).toBe(false);
  });
});

describe("parseDate — calendar declarations", () => {
  it("reads a Julian date through either spelling of the declaration", () => {
    // 5.5.1 writes the escape, GEDCOM 7 the bare keyword; same date either way.
    expect(parseDate("@#DJULIAN@ 14 JAN 1700")).toMatchObject({
      qualifier: "exact", calendar: "JULIAN", day: 14, month: 1, year: 1700,
    });
    expect(parseDate("JULIAN 14 JAN 1700")).toMatchObject({
      qualifier: "exact", calendar: "JULIAN", day: 14, month: 1, year: 1700,
    });
  });

  it("accepts a declaration sitting after the qualifier", () => {
    expect(parseDate("ABT @#DJULIAN@ 1700")).toMatchObject({
      qualifier: "about", calendar: "JULIAN", year: 1700,
    });
  });

  it("keeps a Julian date's components as written, without shifting them", () => {
    // The file states a Julian date; the app shows that date, not the
    // Gregorian equivalent ten days later.
    const d = parseDate("@#DJULIAN@ 14 JAN 1700");
    expect({ day: d.day, month: d.month, year: d.year }).toEqual({ day: 14, month: 1, year: 1700 });
  });

  it("marks an explicitly Gregorian date without otherwise changing it", () => {
    expect(parseDate("@#DGREGORIAN@ 14 JAN 1700")).toMatchObject({
      qualifier: "exact", calendar: "GREGORIAN", day: 14, month: 1, year: 1700,
    });
  });

  it("records a foreign-epoch calendar but lifts no components from it", () => {
    // Tishrei 5760 and Vendemiaire an I count from another epoch: a year of
    // 5760 in the model would place the person three millennia in the future.
    const hebrew = parseDate("@#DHEBREW@ 5 TSH 5760");
    expect(hebrew).toMatchObject({ qualifier: "exact", calendar: "HEBREW" });
    expect(hebrew.year).toBeUndefined();
    expect(hebrew.month).toBeUndefined();
    expect(hebrew.day).toBeUndefined();

    const french = parseDate("@#DFRENCH R@ 1 VEND 1");
    expect(french).toMatchObject({ qualifier: "exact", calendar: "FRENCH_R" });
    expect(french.year).toBeUndefined();

    expect(parseDate("@#DUNKNOWN@ 1700")).toMatchObject({ calendar: "UNKNOWN" });
    expect(parseDate("@#DUNKNOWN@ 1700").year).toBeUndefined();
  });

  it("keeps the qualifier of a foreign-epoch date", () => {
    expect(parseDate("ABT @#DHEBREW@ 5760")).toMatchObject({
      qualifier: "about", calendar: "HEBREW",
    });
  });

  it("is not garbage: a declared date never reads as unparseable", () => {
    // The health check treats qualifier "unknown" with no year as broken data;
    // a valid Hebrew date must not land there.
    for (const raw of ["@#DHEBREW@ 5 TSH 5760", "@#DFRENCH R@ 1 VEND 1", "@#DJULIAN@ 14 JAN 1700"]) {
      expect(parseDate(raw).qualifier).not.toBe("unknown");
    }
  });

  it("leaves a value alone when the escape names no standard calendar", () => {
    expect(parseDate("@#DKLINGON@ 1700").calendar).toBeUndefined();
  });

  it("keeps the raw text on the parsed date", () => {
    expect(parseDate("@#DJULIAN@ 14 JAN 1700").raw).toBe("@#DJULIAN@ 14 JAN 1700");
  });
});

describe("parseDate — years before the common era", () => {
  it("negates the year so it orders against ordinary years", () => {
    expect(parseDate("44 BCE")).toMatchObject({ qualifier: "exact", year: -44 });
    expect(parseDate("44 BC")).toMatchObject({ qualifier: "exact", year: -44 });
    expect(parseDate("1500 B.C.E.")).toMatchObject({ qualifier: "exact", year: -1500 });
  });

  it("takes the year literally rather than expanding it to the 1900s", () => {
    expect(parseDate("1 JAN 44 B.C.")).toMatchObject({ day: 1, month: 1, year: -44 });
  });

  it("composes with a qualifier", () => {
    expect(parseDate("BEF 44 BCE")).toMatchObject({ qualifier: "before", year: -44 });
  });

  it("declines two-endpoint forms rather than taking the wrong year", () => {
    // Only the closing era is in hand here, so a range keeps its existing
    // behaviour: a between date with no components, never year -30.
    const d = parseDate("BET 44 BC AND 30 BC");
    expect(d.qualifier).toBe("between");
    expect(d.year).toBeUndefined();
    expect(d.year2).toBeUndefined();
  });

  it("does not read an era out of ordinary text", () => {
    expect(parseDate("DEC 1900")).toMatchObject({ month: 12, year: 1900 });
    expect(parseDate("Ljubljana BC").year).toBeUndefined();
    // Text with a year in it stays unparseable rather than becoming year -1900:
    // the era has to close something the grammar recognises.
    expect(parseDate("rojen v vasi 1900 BC")).toMatchObject({ qualifier: "unknown" });
    expect(parseDate("rojen v vasi 1900 BC").year).toBeUndefined();
  });

  it("sorts a BCE year before every common-era year", () => {
    expect(dateToSortKey(parseDate("44 BCE"))).toBeLessThan(dateToSortKey(parseDate("1 JAN 1")));
  });
});

describe("parseDate — CAL and EST stay distinct from ABT", () => {
  it("records which approximation keyword the value used", () => {
    expect(parseDate("CAL 1850")).toMatchObject({ qualifier: "about", approx: "CAL", year: 1850 });
    expect(parseDate("EST 5 MAR 1850")).toMatchObject({ qualifier: "about", approx: "EST", day: 5 });
    expect(parseDate("Calculated 1850").approx).toBe("CAL");
    expect(parseDate("est. 1850").approx).toBe("EST");
  });

  it("leaves ABT and its look-alikes unmarked", () => {
    for (const raw of ["ABT 1850", "ca. 1850", "okoli 1850", "~1850"]) {
      expect(parseDate(raw)).toMatchObject({ qualifier: "about", year: 1850 });
      expect(parseDate(raw).approx).toBeUndefined();
    }
  });
});

describe("parseDate — impossible days", () => {
  it("flags a day the month does not have, keeping the components", () => {
    expect(parseDate("31 FEB 1850")).toMatchObject({ impossible: true, year: 1850, month: 2, day: 31 });
    expect(parseDate("31.04.1850")).toMatchObject({ impossible: true, year: 1850 });
    expect(parseDate("ABT 30 FEB 1850").impossible).toBe(true);
    expect(parseDate("BET 1 JAN 1850 AND 31 JUN 1850").impossible).toBe(true);
    expect(parseDate("0 MAR 1850").impossible).toBe(true);
  });

  it("accepts real days, February 29 in every fourth year", () => {
    for (const raw of ["31 JAN 1850", "30.04.1850", "29 FEB 1848", "29 FEB 1700", "MAR 1850", "1850", "__.02.1850"]) {
      expect(parseDate(raw).impossible).toBeUndefined();
    }
    expect(parseDate("29 FEB 1849").impossible).toBe(true);
  });
});

describe("parseDate — Slovenian and German qualifier words", () => {
  it("reads the words a user types into a date field", () => {
    expect(parseDate("okrog 1850")).toMatchObject({ qualifier: "about", year: 1850 });
    expect(parseDate("um 1850")).toMatchObject({ qualifier: "about", year: 1850 });
    expect(parseDate("vor 1850")).toMatchObject({ qualifier: "before", year: 1850 });
    expect(parseDate("nach 1850")).toMatchObject({ qualifier: "after", year: 1850 });
    expect(parseDate("med 1850 in 1860")).toMatchObject({ qualifier: "between", year: 1850, year2: 1860 });
    expect(parseDate("zwischen 1850 und 1860")).toMatchObject({ qualifier: "between", year2: 1860 });
    expect(parseDate("od 1850 do 1860")).toMatchObject({ qualifier: "range", year: 1850, year2: 1860 });
    expect(parseDate("von 1850 bis 1860")).toMatchObject({ qualifier: "range", year2: 1860 });
    expect(parseDate("od 1850")).toMatchObject({ qualifier: "from", year: 1850 });
    expect(parseDate("do 1860")).toMatchObject({ qualifier: "to", year: 1860 });
  });
});

describe("parseDate — two-digit years", () => {
  it("marks a year widened from two digits", () => {
    expect(parseDate("5.3.45")).toMatchObject({ year: 1945, shortYear: true });
    expect(parseDate("5 MAR 88")).toMatchObject({ year: 1988, shortYear: true });
    expect(parseDate("BET 1850 AND 5.3.60").shortYear).toBe(true);
  });

  it("leaves written-out years and BCE years alone", () => {
    for (const raw of ["5.3.1905", "1905", "MAR 1905", "1 JAN 44 BC", "850"]) {
      expect(parseDate(raw).shortYear).toBeFalsy();
    }
  });
});

describe("parseDate — a file's order settles only what is ambiguous", () => {
  it("still reads a day over 12 as the day", () => {
    expect(parseDate("13.6.1850", "MDY")).toMatchObject({ day: 13, month: 6 });
    expect(parseDate("6/13/1850", "DMY")).toMatchObject({ day: 13, month: 6 });
  });

  it("follows the order when both numbers could be the month", () => {
    expect(parseDate("5.6.1850", "DMY")).toMatchObject({ day: 5, month: 6 });
    expect(parseDate("5.6.1850", "MDY")).toMatchObject({ day: 6, month: 5 });
  });
});
