import { test, expect } from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.resolve(__dirname, "../src/__fixtures__/corpus/reunion-5.5.1-utf8.ged");

// The compact tree draws a line of text per person instead of a box, and
// answers to the canvas as the boxed tree does: a click opens the person's
// panel, and the choice survives a change of direction.
test("the compact tree draws people as lines and selects them", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(SAMPLE);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.locator("svg.tree-svg").waitFor();

  await page.getByRole("tablist", { name: "Layout" }).getByRole("tab", { name: "Compact" }).click();
  const lines = page.locator("svg.compact-tree g.compact-node");
  await expect(lines.first()).toBeVisible();
  // One direction at a time: the bowtie is not offered.
  const directions = page.getByRole("tablist", { name: "Direction" });
  await expect(directions.getByRole("tab")).toHaveCount(2);

  await directions.getByRole("tab", { name: /Ancestors/ }).click();
  await expect(lines.first()).toBeVisible();
  await expect(page.locator("svg.tree-svg .tree-node-name")).toHaveCount(0);

  await lines.first().click();
  await expect(page.locator(".tree-compare-name").first()).toBeVisible();
  await expect(lines.first()).toHaveClass(/selected/);
});
