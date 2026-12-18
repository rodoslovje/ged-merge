import { describe, expect, it } from "vitest";
import { readSessionCalendar, sessionPhotos, writeSessionCalendar } from "./session";

describe("calendar session work", () => {
  it("keeps the work per file and recipient for the visit", () => {
    writeSessionCalendar("Novak.ged", "@I1@", { title: "Ana" });
    writeSessionCalendar("Novak.ged", "@I1@", { title: "Ana & Boris" }, "@I2@");
    expect(readSessionCalendar("Novak.ged", "@I1@")).toEqual({ title: "Ana" });
    expect(readSessionCalendar("Novak.ged", "@I2@", "@I1@")).toEqual({ title: "Ana & Boris" });
    expect(readSessionCalendar("Kos.ged", "@I1@")).toBeUndefined();
  });

  it("keeps photo bytes outside any one mounted view", () => {
    sessionPhotos.set("p1", { blob: new Blob(["x"]), name: "a.jpg" });
    expect(sessionPhotos.get("p1")?.name).toBe("a.jpg");
  });
});
