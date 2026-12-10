import { describe, expect, it } from "vitest";
import type { PersonName } from "./types";
import {
  DEFAULT_NAME_DISPLAY,
  formatPersonName,
  lastMarriedSurname,
  leadingSurname,
  parseMarriedSurnameMode,
  reducedName,
  type NameDisplayOptions,
} from "./nameDisplay";

const opts = (patch: Partial<NameDisplayOptions> = {}): NameDisplayOptions => ({
  ...DEFAULT_NAME_DISPLAY,
  ...patch,
});

const name = (patch: Partial<PersonName>): PersonName => ({ full: "", ...patch });

describe("formatPersonName", () => {
  it("reproduces the full name with default options", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak" });
    expect(formatPersonName(n, DEFAULT_NAME_DISPLAY)).toBe("Ana Novak");
  });

  it("returns (unnamed) for a missing name", () => {
    expect(formatPersonName(undefined, DEFAULT_NAME_DISPLAY)).toBe("(unnamed)");
  });

  it("orders surname-first as 'Surname, Given'", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak" });
    expect(formatPersonName(n, opts({ order: "surname-given" }))).toBe("Novak, Ana");
  });

  it("uppercases the surname in given-surname order", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak" });
    expect(formatPersonName(n, opts({ uppercaseSurname: true }))).toBe("Ana NOVAK");
  });

  it("uppercases the surname in surname-given order", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak" });
    expect(formatPersonName(n, opts({ order: "surname-given", uppercaseSurname: true }))).toBe("NOVAK, Ana");
  });

  it("appends the married surname in parentheses in 'after' mode", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak", married: "Kovač" });
    expect(formatPersonName(n, opts({ marriedSurname: "after" }))).toBe("Ana Novak (Kovač)");
  });

  it("uppercases the married surname when uppercaseSurname is on", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak", married: "Kovač" });
    expect(formatPersonName(n, opts({ marriedSurname: "after", uppercaseSurname: true }))).toBe("Ana NOVAK (KOVAČ)");
  });

  it("omits the married surname when it equals the maiden surname", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak", married: "novak" });
    expect(formatPersonName(n, opts({ marriedSurname: "after" }))).toBe("Ana Novak");
  });

  it("omits the married parenthetical when there is no married surname", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak" });
    expect(formatPersonName(n, opts({ marriedSurname: "after" }))).toBe("Ana Novak");
  });

  it("falls back to the full name when there is no surname to format", () => {
    const n = name({ full: "Ana", given: "Ana" });
    expect(formatPersonName(n, opts({ order: "surname-given", uppercaseSurname: true }))).toBe("Ana");
  });

  it("keeps the married surname next to the surname in surname-given order", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak", married: "Kovač" });
    expect(formatPersonName(n, opts({ order: "surname-given", marriedSurname: "after" }))).toBe("Novak (Kovač), Ana");
  });

  it("combines uppercase, surname-given order and married surname", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak", married: "Kovač" });
    expect(
      formatPersonName(n, opts({ order: "surname-given", uppercaseSurname: true, marriedSurname: "after" })),
    ).toBe("NOVAK (KOVAČ), Ana");
  });

  it("leads with the last married surname and puts the birth surname in parentheses with prefix", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak", married: "Kovač, Vidmar" });
    expect(formatPersonName(n, opts({ marriedSurname: "married-birth", bornPrefix: "roj." }))).toBe(
      "Ana Vidmar (roj. Novak)",
    );
    expect(
      formatPersonName(n, opts({ marriedSurname: "married-birth", bornPrefix: "née", uppercaseSurname: true })),
    ).toBe("Ana VIDMAR (née NOVAK)");
    expect(
      formatPersonName(n, opts({ order: "surname-given", marriedSurname: "married-birth", bornPrefix: "rođ." })),
    ).toBe("Vidmar (rođ. Novak), Ana");
  });

  it("omits the birth parenthetical in 'married-birth' when birth surname is missing or matches married", () => {
    const noBirth = name({ full: "Ana", given: "Ana", married: "Kovač" });
    expect(formatPersonName(noBirth, opts({ marriedSurname: "married-birth", bornPrefix: "roj." }))).toBe("Ana Kovač");
    const same = name({ full: "Ana Novak", given: "Ana", surname: "Novak", married: "novak" });
    expect(formatPersonName(same, opts({ marriedSurname: "married-birth", bornPrefix: "roj." }))).toBe("Ana Novak");
  });

  it("shows only the last married surname in 'married' mode, falling back to birth surname when absent", () => {
    const n = name({ full: "Ana Novak", given: "Ana", surname: "Novak", married: "Kovač, Vidmar" });
    expect(formatPersonName(n, opts({ marriedSurname: "married" }))).toBe("Ana Vidmar");
    expect(formatPersonName(n, opts({ order: "surname-given", marriedSurname: "married", uppercaseSurname: true }))).toBe(
      "VIDMAR, Ana",
    );
    const unmarried = name({ full: "Ana Novak", given: "Ana", surname: "Novak" });
    expect(formatPersonName(unmarried, opts({ marriedSurname: "married" }))).toBe("Ana Novak");
  });
});

describe("parseMarriedSurnameMode & lastMarriedSurname", () => {
  it("migrates legacy booleans and preserves valid modes", () => {
    expect(parseMarriedSurnameMode(false)).toBe("off");
    expect(parseMarriedSurnameMode(true)).toBe("after");
    expect(parseMarriedSurnameMode("married-birth")).toBe("married-birth");
    expect(parseMarriedSurnameMode("married")).toBe("married");
    expect(parseMarriedSurnameMode("unknown", "after")).toBe("after");
  });

  it("extracts the last non-empty married surname", () => {
    expect(lastMarriedSurname("Kovač, Vidmar")).toBe("Vidmar");
    expect(lastMarriedSurname("Kovač, ")).toBe("Kovač");
    expect(lastMarriedSurname(undefined)).toBeUndefined();
  });

  it("picks the leading surname according to the married-surname mode", () => {
    expect(leadingSurname("Novak", "Kovač, Vidmar", "off")).toBe("Novak");
    expect(leadingSurname("Novak", "Kovač, Vidmar", "after")).toBe("Novak");
    expect(leadingSurname("Novak", "Kovač, Vidmar", "married-birth")).toBe("Vidmar");
    expect(leadingSurname("Novak", "Kovač, Vidmar", "married")).toBe("Vidmar");
    expect(leadingSurname("Novak", undefined, "married")).toBe("Novak");
    expect(leadingSurname(undefined, "Kovač", "married-birth")).toBe("Kovač");
    expect(leadingSurname(undefined, "Kovač", "after")).toBeUndefined();
  });
});

describe("reducedName — a living person's name, cut down", () => {
  const ana: PersonName = { full: "Ana Marija Novak", given: "Ana Marija", surname: "Novak", married: "Kovač" };

  it("keeps the initials, formatted like any name", () => {
    const r = reducedName(ana, "initials");
    expect(r).toEqual({ full: "A. N.", given: "A.", surname: "N." });
    expect(formatPersonName(r, opts({ order: "surname-given" }))).toBe("N., A.");
    // No married surname comes along, whatever the display setting.
    expect(formatPersonName(r, opts({ marriedSurname: "after" }))).toBe("A. N.");
    expect(formatPersonName(r, opts({ marriedSurname: "married-birth", bornPrefix: "roj." }))).toBe("A. N.");
  });

  it("keeps the given name alone; a name without slashes is all given name", () => {
    expect(reducedName(ana, "given")).toEqual({ full: "Ana Marija", given: "Ana Marija" });
    expect(reducedName({ full: "Ana" }, "given")).toEqual({ full: "Ana", given: "Ana" });
  });

  it("gives nothing when nothing is left to keep", () => {
    expect(reducedName({ full: "Novak", surname: "Novak" }, "given")).toBeUndefined();
    expect(reducedName({ full: "" }, "initials")).toBeUndefined();
    expect(reducedName(undefined, "initials")).toBeUndefined();
  });
});
