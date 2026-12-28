import { test, expect } from "@playwright/test";

/**
 * Batch panel: births a note calls estimated while the date says nothing of
 * it, found by the event filter's dating mode and note text, and their notes
 * taken off by the remove-event-note action.
 */
const GED = `0 HEAD
1 GEDC
2 VERS 5.5.1
2 FORM LINEAGE-LINKED
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Ana /Novak/
1 BIRT
2 DATE 1850
2 NOTE Datum ocenjeno
0 @I2@ INDI
1 NAME Janez /Novak/
1 BIRT
2 DATE ABT 1850
2 NOTE ocenjeno
0 @I3@ INDI
1 NAME Marija /Novak/
1 BIRT
2 DATE 1860
0 TRLR
`;

test("batch panel: a birth note calling the date estimated, found and removed", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles({ name: "notes.ged", mimeType: "text/plain", buffer: Buffer.from(GED) });
  await expect(page.locator(".edit-person").first()).toBeVisible();
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.getByText("Normalize & batch", { exact: true }).first().click();
  await expect(page.locator(".batch-row")).toHaveCount(3);

  await page.locator(".batch-add-filter").click();
  await page.locator(".dd-menu [role=option]", { hasText: /^Event$/ }).click();
  // Opens on "does not have Birth": the two-mode menu gains the dating modes.
  await page.locator(".batch-crit .batch-select").first().click();
  await page.locator(".dd-menu [role=option]", { hasText: "has no estimated date for" }).click();
  await expect(page.locator(".batch-row")).toHaveCount(2);
  await page.getByPlaceholder("Event note contains…").first().fill("ocenjeno");
  await expect(page.locator(".batch-row")).toHaveCount(1);
  await expect(page.locator(".batch-row")).toContainText("Ana");

  // The action opens on the filter's event and words.
  await page.locator(".batch-action .batch-select").first().click();
  await page.locator(".dd-menu [role=option]", { hasText: "Remove event note" }).click();
  await expect(page.locator(".batch-action input.batch-input")).toHaveValue("ocenjeno");
  await page.locator(".batch-action .tools-run").click();
  await page.locator(".confirm-dialog").getByRole("button", { name: "Continue" }).click();
  await expect(page.locator(".batch-row")).toHaveCount(0);
});
