import { describe, expect, it } from "vitest";
import type { Translate } from "../locales/i18n";
import { calendarNaming, entryCell, entryLine, type PersonWords } from "./text";

const t: Translate = (key, o) => (key === "calendar.couple" ? `${o?.a} & ${o?.b}` : key);
const people: Record<string, { name: string; given: string; surname?: string; kinship?: string }> = {
  a: { name: "Ana Novak", given: "Ana", surname: "Novak", kinship: "Sister" },
  b: { name: "Marko Horvat", given: "Marko", surname: "Horvat" },
  c: { name: "Eva", given: "Eva" },
};
const words: PersonWords = {
  name: (id) => people[id].name,
  given: (id) => people[id].given,
  surname: (id) => people[id].surname,
  kinship: (id) => people[id].kinship,
  sex: () => undefined,
};

describe("entryCell", () => {
  const birthday = { kind: "birthday" as const, day: 3, ids: ["a"], years: 37 };
  it("names a day's person as chosen, the age after", () => {
    expect(entryCell(t, words, birthday, { names: "given", age: true })).toBe("Ana 37");
    expect(entryCell(t, words, birthday, { names: "initial", age: true })).toBe("Ana N. 37");
    expect(entryCell(t, words, birthday, { names: "full", age: false })).toBe("Ana Novak");
  });

  it("keeps the given name alone when there is no surname to abbreviate", () => {
    expect(entryCell(t, words, { kind: "birthday", day: 1, ids: ["c"] }, { names: "initial", age: true })).toBe("Eva");
  });

  it("names both partners of an anniversary", () => {
    const e = { kind: "anniversary" as const, day: 8, ids: ["b", "a"], years: 10 };
    expect(entryCell(t, words, e, { names: "initial", age: true })).toBe("Marko H. & Ana N. 10");
  });
});

describe("entryCell in large print", () => {
  it("gives the given name with the kinship, and no number", () => {
    const opts = { names: "full" as const, age: true, large: true };
    expect(entryCell(t, words, { kind: "birthday", day: 3, ids: ["a"], years: 37 }, opts)).toBe("Ana (sister)");
    expect(entryCell(t, words, { kind: "birthday", day: 3, ids: ["b"], years: 37 }, opts)).toBe("Marko");
    expect(entryCell(t, words, { kind: "anniversary", day: 8, ids: ["b", "a"], years: 10 }, opts)).toBe("Marko & Ana");
  });
});

describe("entryLine", () => {
  it("gives the full name and kinship, the years only when asked", () => {
    const e = { kind: "birthday" as const, day: 3, ids: ["a"], years: 37 };
    expect(entryLine(t, words, e, { names: "given", age: true })).toBe("Ana Novak, sister (37)");
    expect(entryLine(t, words, e, { names: "given", age: false })).toBe("Ana Novak, sister");
  });
});

describe("a memorial day", () => {
  const memorial = { kind: "memorial" as const, day: 5, ids: ["b"], deathYear: 1980 };
  it("names the dead in full with the year of the death, whatever the choices", () => {
    expect(entryCell(t, words, memorial, { names: "given", age: false })).toBe("Marko Horvat 1980");
    expect(entryCell(t, words, memorial, { names: "initials", age: true })).toBe("Marko Horvat 1980");
    expect(entryLine(t, words, memorial, { names: "given", age: false })).toBe("Marko Horvat (1980)");
  });

  it("names them alone when the year is not known", () => {
    expect(entryCell(t, words, { kind: "memorial", day: 5, ids: ["b"] }, { names: "given", age: true })).toBe("Marko Horvat");
  });
});

describe("calendarNaming", () => {
  const base = { hidden: false, private: false, full: "Ana Novak", firstGiven: "Ana", kept: "Ana N.", surname: "Novak", fallback: () => "Aunt" };

  it("names the dead in full", () => {
    expect(calendarNaming(base)).toEqual({ name: "Ana Novak", given: "Ana", surname: "Novak" });
  });

  it("names the living by the choice", () => {
    expect(calendarNaming({ ...base, hidden: true })).toEqual({ name: "Ana N.", given: "Ana", surname: "Novak" });
  });

  it("never falls back to the whole name of someone living with no given name", () => {
    const named = calendarNaming({ ...base, hidden: true, full: "Novak", firstGiven: undefined, kept: undefined });
    expect(named.name).toBe("Aunt");
    expect(named.given).toBe("Aunt");
  });

  it("gives a person flagged private no name under any choice", () => {
    expect(calendarNaming({ ...base, hidden: true, private: true, kept: "Ana Novak" })).toEqual({ name: "Aunt", given: "Aunt" });
  });
});
