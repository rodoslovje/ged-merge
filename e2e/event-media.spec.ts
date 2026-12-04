import { test, expect } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { crc32, deflateSync } from "zlib";
import { tmpdir } from "./tmpdir";

// A photo that belongs to an event — the obituary beside a burial — is added
// from that event's "+ Detail" menu and is saved on the event's own line.
const DIR = path.join(tmpdir(), "event-media");
const MEDIA = path.join(DIR, "media");
const FILE = path.join(DIR, "burial.ged");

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
writeFileSync(path.join(MEDIA, "obituary.png"), png(400, 300));
writeFileSync(FILE, [
  "0 HEAD", "1 GEDC", "2 VERS 7.0",
  "0 @I1@ INDI", "1 NAME Franc /Zorman/", "1 SEX M",
  "1 BURI", "2 DATE 3 MAR 1950", "2 PLAC Kranj",
  "0 TRLR", "",
].join("\n"), "utf-8");

test("a photo added from an event's detail menu is saved on that event", async ({ page }) => {
  // The folder picker the test can drive: the <input webkitdirectory> one.
  await page.addInitScript(() => {
    delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  });
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FILE);
  await page.locator(".edit-person").first().waitFor();

  const burial = page.locator(".edit-person .edit-event").filter({ has: page.locator(".edit-event-type-row", { hasText: "Burial" }) }).first();
  const addToBurial = async () => {
    await burial.locator(".edit-event-addfield").click();
    await page.getByRole("option", { name: "Add Media" }).click();
  };

  // With no folder yet, it first asks for one.
  await addToBurial();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose folder" }).click();
  await (await chooser).setFiles(MEDIA);

  await addToBurial();
  await page.locator(".add-media-dialog .add-media-cell").click();
  await page.getByRole("button", { name: "Add (1)" }).click();

  // The photo opens for its details, named as the burial's.
  await expect(page.locator(".media-lightbox-context")).toContainText("Burial");
  await page.keyboard.press("Escape");
  await expect(page.locator(".person-media-btn")).toHaveCount(1);

  const saveBtn = page.locator(".app-head-actions .export-btn");
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();
  const download = page.waitForEvent("download", (d) => d.suggestedFilename().endsWith(".ged"));
  await page.locator(".preview-actions .export-btn").click();
  const saved = readFileSync((await (await download).path())!, "utf-8").replace(/\r\n/g, "\n");
  expect(saved).toContain("1 BURI\n2 DATE 3 MAR 1950\n2 PLAC Kranj\n2 OBJE @O1@");
  expect(saved).toContain("0 @O1@ OBJE\n1 FILE obituary.png");
});
