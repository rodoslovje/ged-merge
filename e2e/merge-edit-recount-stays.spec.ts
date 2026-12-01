import { test, expect } from "@playwright/test";
import { writeFileSync } from "fs";
import path from "path";
import { tmpdir } from "./tmpdir";

// An edit made in Edit to a matched person changes that match's counts. The
// recounted list is the list held, not a new result: Edit stays on the person
// being edited instead of jumping to the first candidate.

const MAIN = path.join(tmpdir(), "recount-stays-main.ged");
const COMPARE = path.join(tmpdir(), "recount-stays-compare.ged");

writeFileSync(MAIN, [
  "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
  "0 @I1@ INDI", "1 NAME Janez /Novak/", "1 SEX M", "1 BIRT", "2 DATE 1850", "1 FAMS @F1@",
  "0 @I2@ INDI", "1 NAME Ana /Kos/", "1 SEX F", "1 BIRT", "2 DATE 1855", "1 FAMS @F1@",
  "0 @I3@ INDI", "1 NAME Peter /Novak/", "1 SEX M", "1 BIRT", "2 DATE 1880", "1 FAMC @F1@",
  "0 @F1@ FAM", "1 HUSB @I1@", "1 WIFE @I2@", "1 CHIL @I3@",
  "0 TRLR", "",
].join("\n"), "utf-8");

const person = (id: string, name: string, sex: string, birth: string, link: string) =>
  [`0 @${id}@ INDI`, `1 NAME ${name}`, `1 NAME ${name.split(" ")[0]} /Drugi/`, `1 SEX ${sex}`, "1 BIRT", `2 DATE ${birth}`, "1 DEAT Y", link];

writeFileSync(COMPARE, [
  "0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8",
  ...person("P1", "Janez /Novak/", "M", "1850", "1 FAMS @G1@"),
  ...person("P2", "Ana /Kos/", "F", "1855", "1 FAMS @G1@"),
  ...person("P3", "Peter /Novak/", "M", "1880", "1 FAMC @G1@"),
  "0 @G1@ FAM", "1 HUSB @P1@", "1 WIFE @P2@", "1 CHIL @P3@",
  "0 TRLR", "",
].join("\n"), "utf-8");

test("adding an empty Death in Edit keeps the person opened from Merge", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(MAIN);
  await page.locator(".edit-person").first().waitFor();
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  await page.locator("input.file-input").last().setInputFiles(COMPARE);
  await expect(page.locator(".candidate")).toHaveCount(3);

  const name = page.locator(".edit-name-input").first();
  // Whoever is opened from Merge, the added Death leaves Edit on them — the
  // first candidate included, so each of the three is tried.
  for (const who of ["Janez", "Ana", "Peter"]) {
    await page.getByRole("button", { name: "Merge", exact: true }).click();
    await page.locator(".candidate", { hasText: who }).first().locator(".candidate-main").click();
    await page.keyboard.press("e");
    await expect(name).toHaveValue(new RegExp(who));
    await page.keyboard.press("Alt+Shift+Digit4"); // Death, the fourth quick event
    await expect(page.locator(".edit-person input:focus")).toBeVisible();
    await expect(page.locator(".app-head-actions .export-btn")).toContainText("(");
    await expect(name).toHaveValue(new RegExp(who));
  }
});

test("adding a name in Edit keeps the person opened from Merge", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(MAIN);
  await page.locator(".edit-person").first().waitFor();
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  await page.locator("input.file-input").last().setInputFiles(COMPARE);
  await expect(page.locator(".candidate")).toHaveCount(3);

  const name = page.locator(".edit-name-input").first();
  for (const who of ["Janez", "Ana", "Peter"]) {
    await page.getByRole("button", { name: "Merge", exact: true }).click();
    await page.locator(".candidate", { hasText: who }).first().locator(".candidate-main").click();
    await page.keyboard.press("e");
    await expect(name).toHaveValue(new RegExp(who));
    await page.keyboard.press("Alt+Shift+KeyA");
    await expect(page.locator(".edit-name-chip-editing")).toBeVisible();
    await page.keyboard.type(`${who} /Drugi/`);
    await page.keyboard.press("Enter");
    await expect(page.locator(".edit-other-names .edit-name-chip", { hasText: "Drugi" }).first()).toBeVisible();
    await expect(name).toHaveValue(new RegExp(who));
  }
});
