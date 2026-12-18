import { test, expect } from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.resolve(__dirname, "../src/__fixtures__/corpus/reunion-5.5.1-utf8.ged");

// A chart that throws while drawing shows the error in its place: the app
// beneath, and the unsaved edit in it, stay — before, the error reached the
// root boundary, which unmounted the whole app and lost the work.
test("a chart that throws keeps the app and its unsaved edit", async ({ page }) => {
  // Text measuring throws once the test asks it to, so the compact tree fails
  // while drawing.
  await page.addInitScript(() => {
    const measure = CanvasRenderingContext2D.prototype.measureText;
    CanvasRenderingContext2D.prototype.measureText = function (text: string) {
      if ((window as unknown as { __throwOnMeasure?: boolean }).__throwOnMeasure) throw new Error("chart test failure");
      return measure.call(this, text);
    };
  });
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(SAMPLE);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();

  const saveBtn = page.locator(".app-head-actions .export-btn");
  const given = page.locator(".edit-name-input").first();
  const original = await given.inputValue();
  await given.fill(`${original} KEPT`);
  await page.locator(".edit-name-input").nth(1).click(); // blur to commit
  await expect(saveBtn).toBeEnabled();

  await page.locator(".charts-open-btn").click();
  await page.locator("svg.tree-svg").waitFor();
  await page.evaluate(() => { (window as unknown as { __throwOnMeasure?: boolean }).__throwOnMeasure = true; });
  await page.getByRole("tablist", { name: "Layout" }).getByRole("tab", { name: "Compact" }).click();

  const fallback = page.locator(".error-fallback");
  await expect(fallback).toBeVisible();
  await expect(fallback).toContainText("chart test failure");

  await page.evaluate(() => { (window as unknown as { __throwOnMeasure?: boolean }).__throwOnMeasure = false; });
  await fallback.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".edit-person")).toBeVisible();
  await expect(page.locator(".edit-name-input").first()).toHaveValue(`${original} KEPT`);
  await expect(saveBtn).toBeEnabled();
});
