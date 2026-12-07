import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearOhmTiles, fetchOhmTile } from "./ohmTileCache";

// The tile store against a minimal in-memory Cache Storage and a stubbed fetch.

const TILE = { z: 6, x: 34, y: 22 };
const bytes = (n: number) => new Uint8Array(Array.from({ length: 64 }, (_, i) => (i * n) % 251)).buffer;

/** Just enough of Cache Storage: one named cache, keyed by URL. */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  return {
    stores,
    open: async (name: string) => {
      let store = stores.get(name);
      if (!store) stores.set(name, (store = new Map()));
      const held = store;
      return {
        match: async (url: string) => held.get(url)?.clone(),
        put: async (url: string, res: Response) => void held.set(url, res),
        delete: async (url: string) => held.delete(url),
        keys: async () => [...held.keys()],
      };
    },
    delete: async (name: string) => stores.delete(name),
  };
}

let fetchMock: ReturnType<typeof vi.fn>;
let store: ReturnType<typeof fakeCaches>;
/** The write happens behind the caller's back; let it land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  store = fakeCaches();
  vi.stubGlobal("caches", store);
  fetchMock = vi.fn(async () => new Response(bytes(3), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("fetchOhmTile", () => {
  it("fetches a tile once and answers from the store afterwards, byte for byte", async () => {
    const first = await fetchOhmTile(TILE);
    await settle();
    const second = await fetchOhmTile(TILE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Uint8Array(second)).toEqual(new Uint8Array(first));
    expect(new Uint8Array(second)).toEqual(new Uint8Array(bytes(3)));
  });

  it("asks again once the stored tile is past its age", async () => {
    await fetchOhmTile(TILE);
    await settle();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 31 * 24 * 60 * 60 * 1000);
    await fetchOhmTile(TILE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves an aged tile when the service does not answer", async () => {
    await fetchOhmTile(TILE);
    await settle();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 31 * 24 * 60 * 60 * 1000);
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(new Uint8Array(await fetchOhmTile(TILE))).toEqual(new Uint8Array(bytes(3)));
  });

  it("rejects when there is neither a stored tile nor an answer", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(fetchOhmTile(TILE)).rejects.toThrow("offline");
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }));
    await expect(fetchOhmTile(TILE)).rejects.toThrow("503");
  });

  it("keeps a bounded number of tiles, dropping the oldest", async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock++);
    for (let x = 0; x < 125; x++) await fetchOhmTile({ z: 10, x, y: 0 });
    await settle();
    const urls = [...store.stores.values()][0];
    expect(urls.size).toBeLessThanOrEqual(120);
    expect([...urls.keys()].some((u) => u.endsWith("/10/0/0.pbf"))).toBe(false);
    expect([...urls.keys()].some((u) => u.endsWith("/10/124/0.pbf"))).toBe(true);
  });

  it("works with no Cache Storage at all", async () => {
    vi.stubGlobal("caches", undefined);
    await fetchOhmTile(TILE);
    await fetchOhmTile(TILE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("is emptied with the rest of the locally stored data", async () => {
    await fetchOhmTile(TILE);
    await settle();
    await clearOhmTiles();
    await fetchOhmTile(TILE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
