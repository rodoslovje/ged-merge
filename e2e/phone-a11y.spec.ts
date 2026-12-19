import { test, expect, type Page } from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";

/**
 * Accessibility on a phone: every control is at least --tap-min (44 px)
 * square to tap — by its own box or by the invisible ::after hit area that
 * dense rows use — and no button that shows only a symbol or an icon is
 * nameless to a screen reader.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.resolve(__dirname, "../src/__fixtures__/corpus/reunion-5.5.1-utf8.ged");
const TAP_MIN = 44;

/** The tap area of every visible match: the box, widened by an absolute ::after. */
function tapSizes(page: Page, selector: string) {
  return page.evaluate((selector) => {
    return [...document.querySelectorAll(selector)]
      .map((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return null;
        let { width, height } = r;
        const after = getComputedStyle(el, "::after");
        if (after.content !== "none" && after.position === "absolute") {
          width -= parseFloat(after.left) + parseFloat(after.right);
          height -= parseFloat(after.top) + parseFloat(after.bottom);
        }
        // Sub-pixel layout: 43.99 is 44.
        return { selector, width: Math.round(width), height: Math.round(height) };
      })
      .filter((s) => s !== null);
  }, selector);
}

async function expectTappable(page: Page, selectors: string[]) {
  for (const selector of selectors) {
    await expect(page.locator(selector).first()).toBeVisible();
    for (const size of await tapSizes(page, selector)) {
      expect(size.width, `${selector} width`).toBeGreaterThanOrEqual(TAP_MIN);
      expect(size.height, `${selector} height`).toBeGreaterThanOrEqual(TAP_MIN);
    }
  }
}

/** Visible buttons whose only content is a symbol or an icon and that carry no name. */
function namelessIconButtons(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("button")]
      .filter((b) => b.getBoundingClientRect().width > 0)
      .filter((b) => !b.hasAttribute("aria-label") && !b.hasAttribute("aria-labelledby") && !b.hasAttribute("aria-hidden"))
      .filter((b) => !/[\p{L}\p{N}]/u.test(b.textContent ?? ""))
      .filter((b) => ![...b.querySelectorAll("img")].some((img) => img.alt))
      .map((b) => b.outerHTML.slice(0, 120)),
  );
}

test("on a phone the main screens' controls are big enough to tap and icon buttons are named", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(SAMPLE);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").first().waitFor();

  await expectTappable(page, [
    ".seg-btn",
    ".app-menu-btn",
    ".edit-actions > .tree-open-btn",
    ".edit-name-chip",
    ".edit-delete-btn",
    ".person-card-detach",
    ".edit-wider-person",
  ]);
  expect(await namelessIconButtons(page)).toEqual([]);

  await page.getByRole("button", { name: "Merge", exact: true }).click();
  await page.locator("input.file-input").last().setInputFiles(SAMPLE);
  await page.locator(".candidate").first().waitFor();
  await expectTappable(page, [".matches-actions .nav-btn.icon-only", ".candidate-list-head .sortbtn", ".filter-check"]);
  expect(await namelessIconButtons(page)).toEqual([]);
});
