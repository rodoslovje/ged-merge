import { describe, expect, it } from "vitest";
import { packCalendarArchive, unpackCalendarArchive } from "./archive";

describe("calendar archive (.zip)", () => {
  it("packs and unpacks calendar work and user-added photos losslessly", async () => {
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5]);
    const photos = new Map([
      ["p1", { blob: new Blob([jpg], { type: "image/jpeg" }), name: "summer.jpg" }],
      ["p2", { blob: new Blob([png], { type: "image/png" }), name: "družina.png" }],
    ]);
    const work = {
      format: "wallTop",
      title: "Naš koledar",
      coverName: "Družina Novak",
      monthPictures: [
        { kind: "photos", collage: "tidy", items: [{ kind: "file", id: "p1", name: "summer.jpg" }] },
        null,
        { kind: "photos", collage: "scattered", items: [{ kind: "file", id: "p2", name: "družina.png" }] },
      ],
    };

    const bytes = await packCalendarArchive({ rootId: "@I1@", partnerId: "@I2@", work, photos });
    const out = await unpackCalendarArchive(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    expect(out).toBeDefined();
    expect(out!.rootId).toBe("@I1@");
    expect(out!.partnerId).toBe("@I2@");
    expect(out!.work).toEqual(work);
    expect(out!.photos.size).toBe(2);
    expect(out!.photos.get("p1")?.name).toBe("summer.jpg");
    expect(out!.photos.get("p1")?.blob.type).toBe("image/jpeg");
    expect(new Uint8Array(await out!.photos.get("p1")!.blob.arrayBuffer())).toEqual(jpg);
    expect(out!.photos.get("p2")?.name).toBe("družina.png");
    expect(new Uint8Array(await out!.photos.get("p2")!.blob.arrayBuffer())).toEqual(png);
  });

  it("returns undefined for non-zip or non-calendar buffers", async () => {
    const garbage = new TextEncoder().encode("not a zip").buffer;
    expect(await unpackCalendarArchive(garbage)).toBeUndefined();
  });
});
