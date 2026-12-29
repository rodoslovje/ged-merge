import { test, expect, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "fs";
import path from "path";
import { tmpdir } from "./tmpdir";

// A couple married twice — a civil and a church wedding — has two MARR rows in
// Edit, each its own event: editing the second changes the second, removing
// the first removes the first, and another marriage can still be added.

function fixture(): string {
  const file = path.join(tmpdir(), `repeated-family-events-${Date.now()}.ged`);
  writeFileSync(file, [
    "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8",
    "0 @I1@ INDI", "1 NAME Anton /Renka/", "1 SEX M", "1 FAMS @F1@",
    "0 @I2@ INDI", "1 NAME Marija /Kos/", "1 SEX F", "1 FAMS @F1@",
    "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@",
    "1 MARR", "2 DATE 4 MAY 1901", "2 PLAC Kranj",
    "1 MARR", "2 DATE 9 JUN 1901", "2 PLAC Ljubljana",
    "0 TRLR", "",
  ].join("\n"), "utf-8");
  return file;
}

async function saveContent(page: Page): Promise<string> {
  const saveBtn = page.locator(".app-head-actions .export-btn");
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();
  const downloadPromise = page.waitForEvent("download", (d) => d.suggestedFilename().endsWith(".ged"));
  await page.locator(".preview-actions .export-btn").click();
  return readFileSync((await (await downloadPromise).path())!, "utf-8");
}

test("a family's two marriages are each shown, edited and removed on their own", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(fixture());
  await expect(page.locator(".edit-person .edit-name-input").first()).toHaveValue("Anton");

  const marriages = page.locator(".edit-family .edit-event").filter({ hasText: "Marriage" });
  await expect(marriages).toHaveCount(2);
  await expect(marriages.nth(0).locator("input.edit-event-date")).toHaveValue("4 MAY 1901");
  await expect(marriages.nth(1).locator("input.edit-event-date")).toHaveValue("9 JUN 1901");

  // The second one's date.
  const secondDate = marriages.nth(1).locator("input.edit-event-date");
  await secondDate.fill("10 JUN 1901");
  await secondDate.press("Tab");
  await expect(marriages.nth(1).locator("input.edit-event-date")).toHaveValue("10 JUN 1901");
  await expect(marriages.nth(0).locator("input.edit-event-date")).toHaveValue("4 MAY 1901");

  // The first one goes, the second stays.
  await marriages.nth(0).locator(".edit-event-label--select").click();
  await page.locator(".dd-menu .dd-item", { hasText: "Remove this event" }).click();
  await expect(marriages).toHaveCount(1);
  await expect(marriages.first().locator("input.edit-event-date")).toHaveValue("10 JUN 1901");

  // Undo brings the first back in its place; redo takes it away again.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(marriages).toHaveCount(2);
  await expect(marriages.nth(0).locator("input.edit-event-date")).toHaveValue("4 MAY 1901");
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(marriages).toHaveCount(1);

  // A family that has a marriage can still be given another.
  await page.getByRole("button", { name: "+ Add Family Event" }).click();
  await page.getByRole("option", { name: "Marriage", exact: true }).click();
  await expect(marriages).toHaveCount(2);
  const addedDate = marriages.nth(1).locator("input.edit-event-date");
  await expect(addedDate).toBeFocused();
  await addedDate.fill("1950");
  await addedDate.press("Tab");
  await expect(marriages.nth(1).locator("input.edit-event-date")).toHaveValue("1950");
  await expect(marriages.nth(0).locator("input.edit-event-date")).toHaveValue("10 JUN 1901");

  const saved = await saveContent(page);
  const fam = saved.slice(saved.indexOf("0 @F1@ FAM"));
  expect(fam).not.toContain("4 MAY 1901");
  expect(fam).not.toContain("Kranj");
  expect(fam).toMatch(/1 MARR\r?\n2 DATE 10 JUN 1901\r?\n2 PLAC Ljubljana\r?\n(?:[2-9] .*\r?\n)*1 MARR\r?\n2 DATE 1950\r?\n/);
});

// A confirmed match whose family records a second marriage the main lacks: the
// review's `MARR#1` rows land on a row of their own, not on the main's one.
test("a confirmed match's second marriage previews as its own row in Edit", async ({ page }) => {
  const main = path.join(tmpdir(), `repeated-family-events-main-${Date.now()}.ged`);
  const compare = path.join(tmpdir(), `repeated-family-events-compare-${Date.now()}.ged`);
  const people = (marr: string[]) => [
    "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
    "0 @I1@ INDI", "1 NAME Anton /Renka/", "1 SEX M", "1 BIRT", "2 DATE 1875", "2 PLAC Kranj", "1 FAMS @F1@",
    "0 @I2@ INDI", "1 NAME Marija /Kos/", "1 SEX F", "1 BIRT", "2 DATE 1878", "2 PLAC Kranj", "1 FAMS @F1@",
    "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@", ...marr,
    "0 TRLR", "",
  ].join("\n");
  writeFileSync(main, people(["1 MARR", "2 DATE 4 MAY 1901", "2 PLAC Kranj"]), "utf-8");
  writeFileSync(compare, people(["1 MARR", "2 DATE 4 MAY 1901", "2 PLAC Kranj", "1 MARR", "2 DATE 9 JUN 1901", "2 PLAC Ljubljana"]), "utf-8");

  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(main);
  await page.locator(".edit-person").first().waitFor();
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  await page.locator("input.file-input").last().setInputFiles(compare);
  await page.locator(".candidate").first().click();
  const bar = page.locator(".compare-name-decisions");
  await bar.getByRole("button", { name: "Confirm" }).click();
  await expect(bar.locator(".decision.confirmed.active")).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();

  const marriages = page.locator(".edit-family .edit-event").filter({ hasText: "Marriage" });
  await expect(marriages).toHaveCount(2);
  await expect(marriages.nth(0).locator("input.edit-event-date")).toHaveValue("4 MAY 1901");
  await expect(marriages.nth(1).locator("input.edit-event-date")).toHaveValue("9 JUN 1901");
  await expect(marriages.nth(1).locator("input.edit-event-place")).toHaveValue("Ljubljana");
});
