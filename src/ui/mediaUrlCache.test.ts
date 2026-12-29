import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaUrlCache } from "./mediaUrlCache";

let made = 0;
const revoked: string[] = [];

beforeEach(() => {
  made = 0;
  revoked.length = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:${++made}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => void revoked.push(u));
});
afterEach(() => vi.restoreAllMocks());

/** A lookup that answers only when told to. */
function deferred() {
  let answer!: (f: Blob | null | undefined) => void;
  const lookup = vi.fn(() => new Promise<Blob | null | undefined>((r) => (answer = r)));
  return { lookup, answer: (f: Blob | null | undefined) => answer(f) };
}

describe("MediaUrlCache", () => {
  it("caches a hit and a miss, but not an unasked lookup", async () => {
    const cache = new MediaUrlCache();
    const lookup = vi.fn(async (p: string) =>
      p === "a.jpg" ? new Blob(["x"]) : p === "gone.jpg" ? null : undefined,
    );
    expect(await cache.resolve("a.jpg", lookup)).toBe("blob:1");
    expect(await cache.resolve("a.jpg", lookup)).toBe("blob:1");
    expect(await cache.resolve("gone.jpg", lookup)).toBeNull();
    expect(await cache.resolve("gone.jpg", lookup)).toBeNull();
    expect(await cache.resolve("locked.jpg", lookup)).toBeNull();
    expect(await cache.resolve("locked.jpg", lookup)).toBeNull();
    expect(lookup.mock.calls.map((c) => c[0])).toEqual(["a.jpg", "gone.jpg", "locked.jpg", "locked.jpg"]);
  });

  it("two asks for one file while it is looked up share one URL", async () => {
    const cache = new MediaUrlCache();
    const { lookup, answer } = deferred();
    const first = cache.resolve("a.jpg", lookup);
    const second = cache.resolve("a.jpg", lookup);
    answer(new Blob(["x"]));
    expect(await first).toBe("blob:1");
    expect(await second).toBe("blob:1");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(made).toBe(1);
  });

  it("a lookup that lands after the folder changed is dropped, not stored", async () => {
    const cache = new MediaUrlCache();
    const { lookup, answer } = deferred();
    const stale = cache.resolve("a.jpg", lookup);
    cache.clear(); // another folder opened meanwhile
    answer(new Blob(["old folder"]));
    expect(await stale).toBeNull();
    expect(made).toBe(0);
    // The new folder looks the file up afresh.
    const fresh = vi.fn(async () => new Blob(["new folder"]));
    expect(await cache.resolve("a.jpg", fresh)).toBe("blob:1");
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it("clear revokes every URL; forget makes the next ask look again", async () => {
    const cache = new MediaUrlCache();
    const lookup = vi.fn(async (p: string) => (p === "gone.jpg" ? null : new Blob([p])));
    await cache.resolve("a.jpg", lookup);
    await cache.resolve("gone.jpg", lookup);
    cache.forget("gone.jpg");
    await cache.resolve("gone.jpg", lookup);
    expect(lookup).toHaveBeenCalledTimes(3);
    cache.clear();
    expect(revoked).toEqual(["blob:1"]);
  });
});
