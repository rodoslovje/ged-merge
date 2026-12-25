import { test, expect } from "@playwright/test";
import { writeFileSync } from "fs";
import path from "path";
import { tmpdir } from "./tmpdir";

// The place suggestions scroll inside a short list: walking it with the arrow
// keys used to move the highlight past the bottom edge while the list stayed
// put, so a row out of view could not be reached from the keyboard.

const FILE = path.join(tmpdir(), "suggest-keyboard-scroll.ged");

const villages = Array.from({ length: 10 }, (_, i) => `Vas ${String.fromCharCode(65 + i)},Metlika,Slovenia`);
writeFileSync(
  FILE,
  [
    "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
    ...villages.flatMap((v, i) => [`0 @I${i + 1}@ INDI`, `1 NAME Oseba${i} /Kočevar/`, "1 BIRT", `2 PLAC ${v}`]),
    "0 TRLR", "",
  ].join("\n"),
  "utf-8",
);

test("arrow keys scroll the suggestion list to the highlighted row", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FILE);
  await page.locator(".edit-person").first().waitFor({ timeout: 15000 });

  const place = page.locator(".edit-person .edit-event-place").first();
  await place.fill("Vas");
  const items = page.locator(".suggest-list .suggest-item");
  await expect(items).toHaveCount(8);
  for (let i = 0; i < 8; i++) await place.press("ArrowDown");
  await expect(items.last()).toHaveClass(/suggest-item--hi/);
  await expect(items.last()).toBeInViewport({ ratio: 1 });
  // And back up to the top.
  for (let i = 0; i < 8; i++) await place.press("ArrowUp");
  await expect(items.first()).toBeInViewport({ ratio: 1 });
});
