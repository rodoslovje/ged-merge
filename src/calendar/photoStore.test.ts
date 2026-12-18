import { beforeEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { clearCalendarPhotos, getCalendarPhoto, pruneCalendarPhotos, putCalendarPhoto } from "./photoStore";

describe("calendar photo store", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  it("keeps a photo under its id until it is pruned or cleared", async () => {
    await putCalendarPhoto("p1", new Blob(["one"]), "summer.jpg");
    await putCalendarPhoto("p2", new Blob(["two"]), "winter.jpg");
    await putCalendarPhoto("p3", new Blob(["three"]), "spring.jpg");
    expect((await getCalendarPhoto("p1"))?.name).toBe("summer.jpg");

    // Only the photos some calendar still shows stay.
    await pruneCalendarPhotos(new Set(["p2", "p3"]));
    expect(await getCalendarPhoto("p1")).toBeUndefined();
    expect((await getCalendarPhoto("p2"))?.name).toBe("winter.jpg");

    await clearCalendarPhotos();
    expect(await getCalendarPhoto("p2")).toBeUndefined();
    expect(await getCalendarPhoto("p3")).toBeUndefined();
  });
});
