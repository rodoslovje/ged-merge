import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";

// The lookup against fake-indexeddb and a stubbed fetch that serves the real
// OHM fixture tile for whatever tile is asked for. Each test gets a fresh
// database and a fresh module, so the session memory starts empty.

const TILE = gunzipSync(
  readFileSync(fileURLToPath(new URL("../__fixtures__/ohm/ohm-admin-z10-553-364.mvt.gz", import.meta.url))),
);
const tileBody = () => TILE.buffer.slice(TILE.byteOffset, TILE.byteOffset + TILE.byteLength) as ArrayBuffer;

type Lookup = typeof import("./territoryLookup");
type GeoDb = typeof import("../persist/geoDb");

let lookup: Lookup;
let geoDb: GeoDb;
let fetchMock: ReturnType<typeof vi.fn>;

const A = { lat: 46.05, lon: 14.51 };
const B = { lat: 46.0512, lon: 14.5063 };

async function freshModules() {
  vi.resetModules();
  lookup = await import("./territoryLookup");
  geoDb = await import("../persist/geoDb");
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  fetchMock = vi.fn(async () => new Response(tileBody(), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  await freshModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("loadTerritories", () => {
  it("asks for one tile for every coordinate inside it", async () => {
    expect(lookup.knownTerritories(A)).toBeUndefined();
    await lookup.loadTerritories([A, B, A], ["sl"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/ohm_admin\/6\/34\/22\.pbf$/);
    expect(lookup.knownTerritories(A)).toBeDefined();
    expect(lookup.knownTerritories(B)).toBeDefined();
  });

  it("answers from memory the second time", async () => {
    await lookup.loadTerritories([A], ["sl"]);
    await lookup.loadTerritories([A], ["sl"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers a new session from the browser's store, with no request", async () => {
    await lookup.loadTerritories([A], ["sl"]);
    const first = lookup.knownTerritories(A);
    await freshModules();
    expect(lookup.knownTerritories(A)).toBeUndefined();
    await lookup.loadTerritories([A], ["sl"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lookup.knownTerritories(A)).toEqual(first);
  });

  it("shares one request between two callers asking at once", async () => {
    await Promise.all([lookup.loadTerritories([A], ["sl"]), lookup.loadTerritories([A], ["sl"])]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("leaves a coordinate unknown when the service is unreachable, and tries again later", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await lookup.loadTerritories([A], ["sl"]);
    expect(lookup.knownTerritories(A)).toBeUndefined();
    await lookup.loadTerritories([A], ["sl"]);
    expect(lookup.knownTerritories(A)).toBeDefined();
  });

  it("refreshes an answer past its age, and keeps the old one when it cannot", async () => {
    const old = [{ id: 1, level: 2, names: { name: "Old" } }];
    const key = lookup.territoryKey(A);
    await geoDb.putTerritories([{ key, territories: old, ts: 0 }]);
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await lookup.loadTerritories([A], ["sl"]);
    expect(lookup.knownTerritories(A)).toEqual(old);

    await freshModules();
    await lookup.loadTerritories([A], ["sl"]);
    expect(lookup.knownTerritories(A)).not.toEqual(old);
    expect((await geoDb.getTerritories([key]))[0].ts).toBeGreaterThan(0);
  });

  it("is forgotten with the rest of the file's place data", async () => {
    await lookup.loadTerritories([A], ["sl"]);
    await geoDb.clearDecisions();
    expect(await geoDb.getTerritories([lookup.territoryKey(A)])).toEqual([]);
  });
});
