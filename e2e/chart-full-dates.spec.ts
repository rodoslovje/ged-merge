import { test, expect } from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.resolve(__dirname, "../src/__fixtures__/corpus/brotherskeeper-5.5.1-w1250.ged");

// The Dates choice in the chart options writes the lifespan and the marriage
// as whole dates instead of their years.
test("the chart options write whole dates on the tree", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("gedmerge.chartSettings", JSON.stringify({ showMarriageDate: true })),
  );
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(SAMPLE);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.locator("svg.tree-svg").waitFor();

  const years = page.locator("svg.tree-svg .tree-node-year").first();
  const marriage = page.locator("svg.tree-svg .tree-edge-label").first();
  await expect(years).toHaveText(/^\d{4}–\d{4}$/);
  await expect(marriage).toHaveText(/^⚭ \d{4}$/);

  await page.locator(".chart-settings-btn").first().click();
  await page.getByRole("radiogroup", { name: "Dates" }).getByRole("radio", { name: "Full", exact: true }).click();
  await expect(years).toHaveText(/^\d{2} [A-Z]{3} \d{4} – \d{2} [A-Z]{3} \d{4}$/);
  await expect(marriage).toHaveText(/^⚭ \d{2} [A-Z]{3} \d{4}$/);
});
