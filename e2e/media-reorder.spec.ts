import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { crc32, deflateSync } from "zlib";
import { tmpdir } from "./tmpdir";

// Dragging a photo to the front of a person's strip puts it first, even where
// the file marks another photo as the main one (`_PRIM Y`): the mark moves.
const DIR = path.join(tmpdir(), "media-reorder");
const MEDIA = path.join(DIR, "media");
const FILE = path.join(DIR, "photos.ged");

/** A square greyscale PNG of one shade, told apart by that shade. */
function png(shade: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const size = 64;
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((size + 1) * size, shade);
  for (let y = 0; y < size; y++) rows[y * (size + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const SHADES = [40, 90, 140, 190];
mkdirSync(MEDIA, { recursive: true });
SHADES.forEach((shade, k) => writeFileSync(path.join(MEDIA, `p${k + 1}.png`), png(shade)));
writeFileSync(FILE, [
  "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
  "0 @I1@ INDI", "1 NAME Franc /Zorman/", "1 SEX M",
  "1 OBJE @O1@", "2 _PRIM Y", "1 OBJE @O2@", "1 OBJE @O3@", "1 OBJE @O4@",
  ...SHADES.flatMap((_, k) => [`0 @O${k + 1}@ OBJE`, `1 FILE p${k + 1}.png`, "2 FORM png"]),
  "0 TRLR", "",
].join("\n"), "utf-8");

test("a photo dragged to the front of the strip stays first", async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  });
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FILE);
  await page.locator(".edit-person").first().waitFor();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Select Folder" }).click();
  await (await chooser).setFiles(MEDIA);

  const items = page.locator(".edit-person .person-media-item");
  await expect(items).toHaveCount(4);
  await expect(items.first().locator(".person-media-btn")).toHaveAttribute("title", /Drag to change the order/);
  // Each thumbnail's shade says which photo it is.
  const shades = () =>
    items.locator("img").evaluateAll((imgs) =>
      (imgs as HTMLImageElement[]).map((img) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[0];
      }),
    );
  await expect.poll(shades).toEqual(SHADES);

  await items.nth(3).dragTo(items.nth(0));
  await expect.poll(shades).toEqual([190, 40, 90, 140]);
});
