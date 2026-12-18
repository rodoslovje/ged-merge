import { beforeEach, describe, expect, it } from "vitest";
import { clearSavedCalendars, readCalendarProgress, readSavedCalendar, savedCalendarPhotoIds, writeCalendarProgress, writeSavedCalendar } from "./stored";

describe("saved calendars", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as Storage;
  });

  it("name the own photos they still show", () => {
    const photos = (...ids: string[]) => ({ kind: "photos", items: ids.map((id) => ({ kind: "file", id, name: `${id}.jpg` })) });
    writeSavedCalendar("Novak.ged", "@I1@", { cover: photos("p1"), monthPictures: [photos("p2"), { kind: "tree" }] });
    writeSavedCalendar("Kos.ged", "@I3@", { cover: { kind: "photos", items: [{ kind: "person", id: "@I3@" }] }, monthPictures: [photos("p4")] });
    expect([...savedCalendarPhotoIds()].sort()).toEqual(["p1", "p2", "p4"]);
    clearSavedCalendars();
    expect(savedCalendarPhotoIds().size).toBe(0);
  });

  it("are kept per file and recipient, and forgotten all at once", () => {
    writeSavedCalendar("Novak.ged", "@I1@", { scheme: "sea" });
    writeSavedCalendar("Novak.ged", "@I5@", { scheme: "autumn" });
    // The file's name is keyed as the other per-file choices are: case and save stem aside.
    expect(readSavedCalendar("novak.gedmerge.ged", "@I1@")).toEqual({ scheme: "sea" });
    expect(readSavedCalendar("Novak.ged", "@I5@")).toEqual({ scheme: "autumn" });
    expect(readSavedCalendar("Kos.ged", "@I1@")).toBeUndefined();
    clearSavedCalendars();
    expect(readSavedCalendar("Novak.ged", "@I1@")).toBeUndefined();
  });

  it("read nothing from a broken store", () => {
    store.set("gedmerge.calendar", "{not json");
    expect(readSavedCalendar("Novak.ged", "@I1@")).toBeUndefined();
  });

  it("keep the calendar being made per file, with its page", () => {
    expect(readCalendarProgress("Novak.ged", true)).toBeUndefined();
    writeCalendarProgress("Novak.ged", { rootId: "@I5@", step: 6 }, true);
    expect(readCalendarProgress("novak.gedmerge.ged", true)).toEqual({ rootId: "@I5@", step: 6 });
    expect(readCalendarProgress("Kos.ged", true)).toBeUndefined();
    expect(JSON.parse(store.get("gedmerge.calendar.progress")!)).toEqual({ novak: { rootId: "@I5@", step: 6 } });
  });

  it("keep it for the visit alone where the workspace is not kept", () => {
    writeCalendarProgress("Horvat.ged", { rootId: "@I2@", step: 1 }, false);
    expect(store.size).toBe(0);
    expect(readCalendarProgress("Horvat.ged", false)).toEqual({ rootId: "@I2@", step: 1 });
  });

  it("read a broken page as the first one", () => {
    store.set("gedmerge.calendar.progress", JSON.stringify({ zajc: { rootId: "@I3@", step: "x" }, kos: { step: 2 } }));
    expect(readCalendarProgress("Zajc.ged", true)).toEqual({ rootId: "@I3@", step: 0 });
    expect(readCalendarProgress("Kos.ged", true)).toBeUndefined();
  });

  it("keeps couple calendars separately from single-person ones, independent of partner order", () => {
    writeSavedCalendar("Novak.ged", "@I1@", { title: "Ana" });
    writeSavedCalendar("Novak.ged", "@I1@", { title: "Ana & Boris" }, "@I2@");
    expect(readSavedCalendar("Novak.ged", "@I1@")).toEqual({ title: "Ana" });
    expect(readSavedCalendar("Novak.ged", "@I1@", "@I2@")).toEqual({ title: "Ana & Boris" });
    expect(readSavedCalendar("Novak.ged", "@I2@", "@I1@")).toEqual({ title: "Ana & Boris" });
    writeCalendarProgress("Novak.ged", { rootId: "@I1@", partnerId: "@I2@", step: 3 }, true);
    expect(readCalendarProgress("Novak.ged", true)).toEqual({ rootId: "@I1@", partnerId: "@I2@", step: 3 });
  });
});
