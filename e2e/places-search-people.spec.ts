import { test, expect } from "@playwright/test";
import { writeFileSync } from "fs";
import path from "path";
import { tmpdir } from "./tmpdir";

// A search that finds a hamlet keeps the village above it on screen; the
// village's count still opens the people written at the village itself.
const FILE = path.join(tmpdir(), "places-search-people.ged");

writeFileSync(FILE, [
  "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
  "0 @I1@ INDI", "1 NAME Ana /Kos/", "1 BIRT", "2 PLAC Vas, Slovenija",
  "0 @I2@ INDI", "1 NAME Ivan /Kos/", "1 BIRT", "2 PLAC Vas, Slovenija",
  "0 @I3@ INDI", "1 NAME Neža /Kos/", "1 BIRT", "2 PLAC Zaselek, Vas, Slovenija",
  "0 TRLR", "",
].join("\n"), "utf-8");

test("a place kept by a search still lists its own people behind its count", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FILE);
  await page.locator(".edit-person").first().waitFor();
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.getByText("Places", { exact: true }).click();

  await page.locator(".tools-search-input").first().fill("Zaselek");
  const vas = page.locator(".tools-tree-row").filter({ hasText: "Vas" }).filter({ hasNotText: "Zaselek" }).first();
  await expect(page.locator(".tools-tree-row").filter({ hasText: "Zaselek" })).toBeVisible();
  // Opened down to the match, the village lists no people until asked.
  await expect(page.locator(".tools-usage .person-ref")).toHaveCount(0);
  const count = vas.locator(".tools-count-toggle");
  await expect(count).toHaveText("2 / 3");
  await count.click();
  await expect(page.locator(".tools-usage .person-ref")).toHaveCount(2);
});
