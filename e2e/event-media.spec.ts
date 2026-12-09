import { test, expect, type Page } from "@playwright/test";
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
writeFileSync(path.join(MEDIA, "wedding.png"), png(300, 400));
writeFileSync(FILE, [
  "0 HEAD", "1 GEDC", "2 VERS 7.0",
  "0 @I1@ INDI", "1 NAME Franc /Zorman/", "1 SEX M", "1 FAMS @F1@",
  "1 BURI", "2 DATE 3 MAR 1950", "2 PLAC Kranj",
  "0 @I2@ INDI", "1 NAME Petra /Zorman/", "1 SEX F", "1 FAMS @F1@",
  "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@", "1 MARR", "2 DATE 1920",
  "0 TRLR", "",
].join("\n"), "utf-8");

/** Pick the one file named `name` in the open media picker. */
async function pick(page: Page, name: string) {
  await page.locator(".add-media-dialog .add-media-cell", { hasText: name }).click();
  await page.getByRole("button", { name: "Add (1)" }).click();
}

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
    await page.getByRole("option", { name: "Media", exact: true }).click();
  };

  // With no folder yet, it first asks for one.
  await addToBurial();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose folder" }).click();
  await (await chooser).setFiles(MEDIA);

  await addToBurial();
  await pick(page, "obituary.png");

  // The photo opens for its details, named as the burial's.
  await expect(page.locator(".media-lightbox-context")).toContainText("Burial");
  await page.keyboard.press("Escape");

  // The burial's row now carries the photo's thumbnail, which opens it again; the
  // strip under the name is for the person's own photos, so it stays away.
  const mark = burial.locator(".edit-event-media");
  await expect(mark.locator("img")).toBeVisible();
  await expect(page.locator(".edit-person .person-media-btn")).toHaveCount(0);
  await mark.click();
  await expect(page.locator(".media-lightbox-context")).toContainText("Burial");
  await page.keyboard.press("Escape");

  // A family's event takes a photo the same way …
  const marriage = page.locator(".edit-families .edit-event").filter({ has: page.locator(".edit-event-type-row", { hasText: "Marriage" }) }).first();
  await marriage.locator(".edit-event-addfield").click();
  await page.getByRole("option", { name: "Media", exact: true }).click();
  await pick(page, "wedding.png");
  await expect(page.locator(".media-lightbox-context")).toContainText("Marriage");
  await page.keyboard.press("Escape");
  await expect(marriage.locator(".edit-event-media")).toBeVisible();

  // … and so does the family itself, from its one "+ Add" menu; only that one shows
  // in the family's own strip, beside the partner.
  await page.locator(".edit-families .edit-name-chip-add", { hasText: /^\+ Add$/ }).click();
  await page.getByRole("option", { name: "Media", exact: true }).click();
  await pick(page, "obituary.png");
  await page.keyboard.press("Escape");
  await expect(page.locator(".edit-families .person-media-btn")).toHaveCount(1);

  // A photo leaves its event by the − on its thumbnail.
  await addToBurial();
  await pick(page, "wedding.png");
  await page.keyboard.press("Escape");
  await expect(burial.locator(".edit-event-media")).toHaveCount(2);
  await burial.locator(".edit-event-media").last().hover();
  await burial.locator(".person-media-delete").last().click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(burial.locator(".edit-event-media")).toHaveCount(1);

  const saveBtn = page.locator(".app-head-actions .export-btn");
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();
  const download = page.waitForEvent("download", (d) => d.suggestedFilename().endsWith(".ged"));
  await page.locator(".preview-actions .export-btn").click();
  const saved = readFileSync((await (await download).path())!, "utf-8").replace(/\r\n/g, "\n");
  expect(saved).toContain("1 BURI\n2 DATE 3 MAR 1950\n2 PLAC Kranj\n2 OBJE @O1@");
  expect(saved).toContain("0 @O1@ OBJE\n1 FILE obituary.png");
  expect(saved).toContain("1 MARR\n2 DATE 1920\n2 OBJE @O2@");
  expect(saved).toMatch(/0 @F1@ FAM\n(1 .*\n|2 .*\n)*1 OBJE @O1@/);
});
