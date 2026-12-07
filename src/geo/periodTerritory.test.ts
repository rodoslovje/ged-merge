import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dateToSortKey, parseDate } from "../gedcom/date";
import {
  dateKeySpan,
  territoriesInTile,
  territoryAt,
  territoryName,
  territoryTile,
  type Territory,
} from "./periodTerritory";

// The same real OpenHistoricalMap tile the borders tests read (zoom 10, over
// Ljubljana) — so these fail too if OHM's property names move.
const TILE = gunzipSync(
  readFileSync(fileURLToPath(new URL("../__fixtures__/ohm/ohm-admin-z10-553-364.mvt.gz", import.meta.url))),
);
const buffer = () => TILE.buffer.slice(TILE.byteOffset, TILE.byteOffset + TILE.byteLength) as ArrayBuffer;

const LJUBLJANA = { lat: 46.05, lon: 14.51 };

const span = (gedcomDate: string) => dateKeySpan(dateToSortKey(parseDate(gedcomDate)));

describe("territoryTile", () => {
  it("finds the tile a coordinate falls in, and where in it", () => {
    const { tile, u, v } = territoryTile(LJUBLJANA, 10);
    expect(tile).toEqual({ z: 10, x: 553, y: 364 });
    expect(u).toBeGreaterThan(0);
    expect(u).toBeLessThan(1);
    expect(v).toBeGreaterThan(0);
    expect(v).toBeLessThan(1);
  });

  it("stays on the tile grid at the poles and the date line", () => {
    expect(territoryTile({ lat: 90, lon: 180 }, 6).tile).toEqual({ z: 6, x: 63, y: 0 });
    expect(territoryTile({ lat: -90, lon: -180 }, 6).tile).toEqual({ z: 6, x: 0, y: 63 });
  });
});

describe("dateKeySpan", () => {
  it("spans a day, a month or a year by the date's precision", () => {
    const [dayFrom, dayTo] = span("3 DEC 1918");
    expect(dayFrom).toBe(dayTo);
    expect(dayFrom).toBeGreaterThan(1918.91);
    expect(dayFrom).toBeLessThan(1918.93);
    expect(span("DEC 1918")).toEqual([1918 + 11 / 12, 1919]);
    expect(span("1918")).toEqual([1918, 1919]);
  });
});

describe("territoriesInTile + territoryAt", () => {
  const { u, v } = territoryTile(LJUBLJANA, 10);
  const [history] = territoriesInTile(buffer(), [{ u, v }], ["sl", "hr"]);
  const at = (gedcomDate: string) => {
    const period = territoryAt(history, ...span(gedcomDate));
    return [period.country, period.region].map((t) => (t ? territoryName(t, "sl") : undefined));
  };

  it("reads a point's whole history from one tile", () => {
    expect(history.length).toBeGreaterThan(5);
    expect(history.every((t) => t.level <= 4)).toBe(true);
    // No territory is listed twice.
    expect(new Set(history.map((t) => t.id)).size).toBe(history.length);
  });

  it("names the state and the land of the event's own time", () => {
    expect(at("1900")).toEqual(["Avstro-Ogrska", "Vojvodina Kranjska"]);
    expect(at("1811")[0]).toBe("Francosko cesarstvo");
    expect(at("1811")[1]).toBe("Ilirske province");
    expect(at("1925")[0]).toBe("Kraljevina Srbov, Hrvatov in Slovencev");
    expect(at("1995")[0]).toBe("Slovenija");
  });

  it("answers a point outside every territory with nothing", () => {
    const [none] = territoriesInTile(buffer(), [{ u: -5, v: -5 }], ["sl"]);
    expect(none).toEqual([]);
  });
});

describe("territoryAt", () => {
  const monarchy: Territory = { id: 1, level: 2, names: { name: "Österreich-Ungarn" }, start: 1867.41, end: 1918.86 };
  const kingdom: Territory = { id: 2, level: 2, names: { name: "Kraljevina SHS" }, start: 1918.92, end: 1929.76 };
  const carniola: Territory = { id: 3, level: 4, names: { name: "Krain" }, start: 1849.9, end: 1918.83 };
  const cisleithania: Territory = { id: 4, level: 3, names: { name: "Cisleithanien" }, start: 1867.41, end: 1918.86 };
  const history = [monarchy, kingdom, carniola, cisleithania];

  it("gives a year that straddles a change to whoever held it longer", () => {
    expect(territoryAt(history, 1918, 1919).country).toBe(monarchy);
  });

  it("tells the two apart once the date is exact", () => {
    expect(territoryAt(history, ...span("3 DEC 1918")).country).toBe(kingdom);
    expect(territoryAt(history, ...span("3 MAR 1918")).country).toBe(monarchy);
  });

  it("prefers the crownland to the half of the empire it lay in", () => {
    expect(territoryAt(history, 1900, 1901).region).toBe(carniola);
    expect(territoryAt([monarchy, cisleithania], 1900, 1901).region).toBe(cisleithania);
  });

  it("leaves a gap in the source as a gap", () => {
    expect(territoryAt(history, ...span("20 NOV 1918"))).toEqual({});
    expect(territoryAt(history, 1700, 1701)).toEqual({});
  });

  it("treats an open end as still standing", () => {
    const slovenia: Territory = { id: 5, level: 2, names: { name: "Slovenija" }, start: 1991.48 };
    expect(territoryAt([slovenia], 2020, 2021).country).toBe(slovenia);
  });
});

describe("territoryName", () => {
  const t: Territory = { id: 1, level: 2, names: { name: "Österreich-Ungarn", name_en: "Austria-Hungary", name_sl: "Avstro-Ogrska" } };
  it("uses the reader's language, then English, then the territory's own", () => {
    expect(territoryName(t, "sl")).toBe("Avstro-Ogrska");
    expect(territoryName(t, "hr")).toBe("Austria-Hungary");
    expect(territoryName({ ...t, names: { name: "Krain" } }, "sl")).toBe("Krain");
  });
});
