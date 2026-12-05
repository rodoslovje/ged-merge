import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { crc32, deflateSync } from "zlib";
import { tmpdir } from "./tmpdir";

// The Add-media picker over a folder of many large photos: a cell shows a small
// copy of its file, and only once it is in view — the files themselves, all
// loaded whole at once, ran the tab out of memory.
const DIR = path.join(tmpdir(), "add-media-thumbs");
const MEDIA = path.join(DIR, "media");
const FILE = path.join(DIR, "one.ged");
const COUNT = 300;

/** A plain grey PNG. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8); // 8-bit greyscale
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync(MEDIA, { recursive: true });
const scan = png(1600, 1200);
for (let i = 0; i < COUNT; i++) {
  writeFileSync(path.join(MEDIA, `scan-${String(i).padStart(3, "0")}.png`), scan);
}
writeFileSync(FILE, [
  "0 HEAD", "1 GEDC", "2 VERS 7.0",
  "0 @I1@ INDI", "1 NAME Franc /Zorman/", "1 SEX M",
  "0 TRLR", "",
].join("\n"), "utf-8");

test("the picker shows small copies, and only of the photos in view", async ({ page }) => {
  // The folder picker the test can drive: the <input webkitdirectory> one.
  await page.addInitScript(() => {
    delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  });
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FILE);
  await page.locator(".edit-person").first().waitFor();

  // With no folder yet, Add Media first asks for one.
  const addMedia = page.getByRole("button", { name: "+ Add Media" });
  await addMedia.click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose folder" }).click();
  await (await chooser).setFiles(MEDIA);

  await addMedia.click();
  const cells = page.locator(".add-media-dialog .add-media-cell");
  await expect(cells).toHaveCount(COUNT);

  // The first photo shows as a small copy, not as the 1600×1200 file.
  const first = cells.first().locator("img");
  await expect(first).toBeVisible();
  await expect.poll(() => first.evaluate((img: HTMLImageElement) => img.naturalHeight)).toBe(256);

  // The last one, far below, has not been read at all …
  const last = cells.last();
  await expect(last.locator("img")).toHaveCount(0);
  // … until it is scrolled to.
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator("img")).toBeVisible();

  // Picking still adds the file itself.
  await last.click();
  await page.getByRole("button", { name: "Add (1)" }).click();
  await expect(page.locator(".person-media-btn")).toHaveCount(1);
});
