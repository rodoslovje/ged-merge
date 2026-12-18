import { test, expect } from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAMILY = path.resolve(__dirname, "../src/__fixtures__/calendar-family.ged");

// The Charts hub's Calendar: a wizard from the settings through the cover and
// the twelve months to a review of every page, seen from the hub's root.
test("the family calendar walks from settings to a review of every page", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();

  // Settings, with a month previewed beside them. The list of the month's
  // people under the month is off until asked for.
  await expect(page.locator(".cal-step-label .select-menu-value")).toHaveText("Settings");
  await expect(page.locator(".cal-preview .cal-list")).toHaveCount(0);
  await page.getByLabel("List of the month's people under the month").check();
  await expect(page.locator(".cal-preview .cal-grid")).toHaveCount(1);
  // Name days are asked for: the relatives' own, and the saints of every day.
  await expect(page.locator(".cal-preview .cal-saint")).toHaveCount(0);
  await page.getByLabel("Relatives' name days").check();
  await page.getByLabel("Saints' names on every day").check();

  // The cover draws the recipient's fan by default.
  const next = page.getByRole("button", { name: "Next page", exact: true });
  await next.click();
  await expect(page.locator(".cal-preview .cal-chart svg")).toHaveCount(1);
  await page.getByRole("textbox", { name: "Dedication" }).fill("For Ana, with love");
  await expect(page.locator(".cal-preview .cal-dedication")).toHaveText("For Ana, with love");
  // The cover carries the calendar's own name until the givers type theirs.
  await expect(page.locator(".cal-preview .cal-cover-title")).toHaveText("Family calendar");
  await page.getByLabel("Title", { exact: true }).fill("The Novak year");
  await expect(page.locator(".cal-preview .cal-cover-title")).toHaveText("The Novak year");
  // Both are formatted as a note is: the whole title set in italics.
  await page.getByLabel("Title", { exact: true }).press("ControlOrMeta+a");
  await page.locator(".cal-panel .note-tool--i").first().click();
  await expect(page.locator(".cal-preview .cal-cover-title i, .cal-preview .cal-cover-title em")).toHaveText("The Novak year");
  // The subtitle defaults to the recipient's name, can be customized, or cleared to hide it.
  await expect(page.locator(".cal-preview .cal-cover-name")).toHaveText("Ana Novak");
  await page.getByLabel("Subtitle", { exact: true }).fill("The Novak family");
  await expect(page.locator(".cal-preview .cal-cover-name")).toHaveText("The Novak family");
  await page.getByLabel("Subtitle", { exact: true }).fill("");
  await expect(page.locator(".cal-preview .cal-cover-name")).toHaveCount(0);

  // March: the recipient's own birthday, and her mother's as a relative's line.
  for (let i = 0; i < 3; i++) await next.click();
  await expect(page.locator(".cal-step-label .select-menu-value")).toHaveText(/^March/);
  await expect(page.locator(".cal-preview .cal-list")).toContainText("Marija K., mother (65)"); // the living by the default "Given name and surname initial"
  // St Joseph's stands beside the 19th.
  await expect(page.locator('.cal-preview .cal-cell[data-day="19"] .cal-saint')).toHaveText("Jožef");
  // Every week is as tall as the others, however busy its days.
  const heights = await page.locator(".cal-preview .cal-grid tbody tr").evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);

  // June offers the grandfather's birth, wedding and death; the centenary of
  // his death is picked, and the wedding can be added beside it.
  for (let i = 0; i < 3; i++) await next.click();
  await expect(page.locator(".cal-fact-list input")).toHaveCount(3);
  // Uncle Peter keeps his name day on Sts Peter and Paul's.
  await expect(page.locator('.cal-preview .cal-cell[data-day="29"] .cal-nameday')).toContainText("Peter");
  await expect(page.locator(".cal-preview .cal-fact")).toHaveCount(1);
  await expect(page.locator(".cal-preview .cal-fact")).toContainText("100 years ago");
  await page.getByRole("checkbox", { name: /were married/ }).check();
  await expect(page.locator(".cal-preview .cal-fact")).toHaveCount(2);

  // Review: the cover, twelve months and the back page — the year at a glance
  // with its signature — one page each in the default format.
  await page.getByRole("button", { name: "Skip to review and print" }).click();
  await expect(page.locator(".cal-review .cal-page")).toHaveCount(14);
  // The paper is picked here, beside the pages — the format only fixed their
  // shape. A wall calendar hung by its top edge starts on A3; a smaller paper
  // can be picked instead.
  const paper = page.locator(".cal-print-panel");
  await expect(paper.locator(".sheet-dialog-count")).toContainText("297 × 420 mm");
  await paper.getByRole("button", { name: "A4", exact: true }).click();
  await expect(paper.locator(".sheet-dialog-count")).toContainText("210 × 297 mm · at 100% size");
  // Printing spins on the button while the document is built, and stops.
  const print = page.locator(".cal-print-btn");
  await print.click();
  await expect(print).toBeEnabled();
  await expect(print.locator(".spinner")).toHaveCount(0);
  await page.getByRole("button", { name: "Previous page", exact: true }).click();
  await expect(page.locator(".cal-step-label .select-menu-value")).toHaveText("Back page");
  await expect(page.locator(".cal-preview .cal-overview")).toContainText("Marija");
  await page.getByLabel("Signature").fill("From all of us");
  await expect(page.locator(".cal-preview .cal-signature")).toHaveText("From all of us");
  // A chart on the back page is titled by its name.
  const backKind = page.locator(".cal-field", { hasText: "What the back page shows" }).locator(".select-menu");
  await backKind.click();
  await page.locator('.dd-menu .dd-item[data-value="fanDesc"]').click();
  await expect(page.locator(".cal-preview .cal-back-title")).toHaveText("Fan of descendants");
  // The compact tree writes the same people as lines of text.
  await backKind.click();
  await page.locator('.dd-menu .dd-item[data-value="compactAnc"]').click();
  await expect(page.locator(".cal-preview .cal-back-title")).toHaveText("Compact tree of ancestors");
  await expect(page.locator(".cal-preview svg.compact-tree g.compact-node").first()).toBeVisible();
  // No back page: the review has the cover and the months alone.
  await backKind.click();
  await page.locator('.dd-menu .dd-item[data-value="none"]').click();
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.locator(".cal-review .cal-page")).toHaveCount(13);
  // The page name is a menu of every page: one step back to the settings.
  await page.locator(".cal-step-label .select-menu").click();
  await page.locator('.dd-menu .dd-item[data-value="0"]').click();
  await expect(page.locator(".cal-step-label .select-menu-value")).toHaveText("Settings");
});

// With the workspace kept in the browser, the calendar's work comes back after
// leaving the kind; without it, the wizard says how to keep it.
test("the calendar's work is kept while the workspace is", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("gedmerge.settings", JSON.stringify({ persistWorkspace: true })));
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  await expect(page.locator(".cal-panel")).not.toContainText("Remember my work");
  await page.getByRole("radio", { name: /Sea/ }).click();
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await page.getByRole("textbox", { name: "Dedication" }).fill("For Ana");

  await page.getByRole("tab", { name: "Tree" }).click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  // Back on the page it was left on.
  await expect(page.getByRole("textbox", { name: "Dedication" })).toHaveText("For Ana");
  await page.getByRole("button", { name: "Previous page", exact: true }).click();
  await expect(page.getByRole("radio", { name: /Sea/ })).toHaveAttribute("aria-checked", "true");
});

// A calendar once begun keeps its recipient: a look into Edit, at someone
// else, comes back to the same calendar on the same page.
test("a calendar begun keeps its recipient when the charts open from someone else", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  await expect(page.locator(".tree-title")).toContainText("Ana");
  await page.getByRole("button", { name: "Next page", exact: true }).click();

  await page.locator(".tree-toolbar .tree-back-btn").click();
  await page.getByRole("button", { name: /^Marija Kos .*Mother$/ }).click();
  await expect(page.getByRole("button", { name: /^Ana Novak .*Start Person$/ })).toBeVisible();
  await page.locator(".charts-open-btn").click();
  await expect(page.locator(".cal-step-label .select-menu-value")).toHaveText("Cover");
  await expect(page.locator(".tree-title")).toContainText("Ana");
  // The other kinds still follow the person the charts were opened from.
  await page.getByRole("tab", { name: "Tree" }).click();
  await expect(page.locator(".tree-title")).toContainText("Marija");

  // A recipient picked in the wizard moves the calendar on.
  await page.getByRole("tab", { name: "Calendar" }).click();
  await page.getByRole("button", { name: "Previous page", exact: true }).click();
  await page.locator(".cal-field", { hasText: "Who it is for" }).locator("input").fill("Peter");
  await page.locator(".cal-field", { hasText: "Who it is for" }).getByText("Peter").first().click();
  await expect(page.locator(".tree-title")).toContainText("Peter");
});

// Without a kept workspace the work still lasts the visit: the Calendar is one
// chart among several, and a look at another one came back to an empty
// calendar with its photos gone.
test("the calendar's work and own photos survive a switch to another chart", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await page.getByRole("textbox", { name: "Dedication" }).fill("For Ana");
  await page.locator(".cal-field", { hasText: "What the picture shows" }).locator(".select-menu").click();
  await page.locator('.dd-menu .dd-item[data-value="photos"]').click();
  // A 1×1 PNG of one's own.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.locator('.cal-photo-picker input[type="file"]').setInputFiles({ name: "own.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".cal-photo-picker .cal-thumb.active img")).toHaveCount(1);

  await page.getByRole("tab", { name: "Tree" }).click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  await expect(page.getByRole("textbox", { name: "Dedication" })).toHaveText("For Ana");
  await expect(page.locator(".cal-photo-picker .cal-thumb.active img")).toHaveAttribute("src", /^blob:/);
});

// A damaged archive says so: its directory pointing past the end of the file
// used to throw out of sight, and the button seemed to do nothing.
test("a damaged calendar archive says it cannot be read", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  // One central-directory entry whose local header lies far past the file.
  const name = Buffer.from("calendar.json");
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(name.length, 28);
  cd.writeUInt32LE(0xfffffff0, 42);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + name.length, 12);
  eocd.writeUInt32LE(0, 16);
  await page.locator('.cal-archive-row input[type="file"]').setInputFiles({
    name: "calendar.zip", mimeType: "application/zip", buffer: Buffer.concat([cd, name, eocd]),
  });
  await expect(page.getByRole("alert")).toHaveText("This file is not a saved GED Merge calendar.");
});

test("without a kept workspace the wizard says how to keep the work", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  await expect(page.locator(".cal-panel")).toContainText("Remember my work in this browser");
});

// The map of where the family lives is one of the pictures. This family's file
// carries no coordinates, so the page says so — and asks the network for no map.
test("the map of residences is offered as a picture and says when no one is placed", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await page.locator(".cal-field", { hasText: "What the picture shows" }).locator(".select-menu").click();
  await page.locator('.dd-menu .dd-item[data-value="map"]').click();
  await expect(page.locator(".cal-preview .cal-map")).toHaveText("None of the people chosen for the map has a residence or a birth place with coordinates.");

  // The map's own choices stand under it: asked for the birth places, the
  // picture is named for them, and the ancestors bring their generations.
  await page.locator(".cal-field", { hasText: "What the map shows" }).locator(".select-menu").click();
  await page.locator('.dd-menu .dd-item[data-value="birth"]').click();
  await expect(page.locator(".cal-preview .cal-map")).toHaveText("None of the people chosen for the map has a birth place with coordinates.");
  await expect(page.locator(".cal-field", { hasText: "What the picture shows" }).locator(".select-menu-value")).toHaveText("Map of the family's birth places");
  await expect(page.locator(".cal-field", { hasText: "Generations of ancestors" })).toHaveCount(0);
  await page.locator(".cal-field", { hasText: "Who is on the map" }).locator(".select-menu").click();
  await page.locator('.dd-menu .dd-item[data-value="both"]').click();
  await expect(page.locator(".cal-field", { hasText: "Generations of ancestors" })).toHaveCount(1);
  await expect(page.getByLabel("Names beside the places")).toBeChecked();
  await expect(page.getByLabel("A map of its own for each far-off region")).toBeChecked();
});

// A day with more names than its cell holds says how many it leaves out, and
// the wizard says so beside the page: nothing is cut off unseen.
test("a day too busy for its cell marks what it leaves out", async ({ page }) => {
  const lines = ["0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8", "0 @I1@ INDI", "1 NAME Ana /Novak/", "1 SEX F", "1 BIRT", "2 DATE 14 MAR 1950", "1 FAMS @F1@"];
  const children = Array.from({ length: 30 }, (_, i) => `@I${i + 2}@`);
  children.forEach((id, i) => lines.push(`0 ${id} INDI`, `1 NAME Maksimilijan${i} /Novak/`, "1 SEX M", "1 BIRT", `2 DATE 14 MAR ${1975 + i}`, "1 FAMC @F1@"));
  lines.push("0 @F1@ FAM", "1 WIFE @I1@", ...children.map((id) => `1 CHIL ${id}`), "0 TRLR");
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles({ name: "busy.ged", mimeType: "text/plain", buffer: Buffer.from(lines.join("\n") + "\n") });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  await page.getByRole("button", { name: "Skip to review and print" }).click();

  const march = page.locator(".cal-review .cal-review-month").nth(2);
  await expect(march.locator(".cal-more")).toHaveCount(1);
  await expect(page.locator(".cal-tight")).toContainText("more names than fit");
  // Its birthdays run together as one list of names before any is left out
  // — a birthday carries no mark anywhere, a round one its star. What is
  // drawn fits its cell, the "+N" included.
  const day = march.locator(".cal-cell[data-day='14']");
  await expect(day.locator(".cal-compact")).toContainText(/Ana N\. \d+, Maksimilijan0 N\. \d+/);
  await expect(day).not.toContainText("*");
  await expect(day.locator(".cal-round-name").first()).toContainText("★");
  await expect(async () => {
    const over = await march.locator(".cal-cell").evaluateAll((cells) => cells.filter((c) => c.scrollHeight > c.clientHeight + 1).length);
    expect(over).toBe(0);
    const drawn = await day.locator(".cal-compact > span").count();
    expect(drawn).toBeGreaterThan(1);
    expect(await march.locator(".cal-more").textContent()).toBe(`+${31 - drawn}`);
  }).toPass();
});

// The preview zooms with the charts' buttons and keys: the page grows past
// the pane, which scrolls by itself while the panel stays put.
test("the calendar's preview zooms in and out", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();

  const sheet = page.locator(".cal-preview > .cal-sheet");
  const pct = page.locator(".cal-preview-wrap .tree-zoom-pct");
  await expect(pct).toHaveValue("100%");
  const width = () => sheet.evaluate((el) => el.getBoundingClientRect().width);
  const base = await width();

  await page.getByRole("button", { name: "Zoom in (+)" }).click();
  await expect(pct).toHaveValue("125%");
  await expect.poll(width).toBeCloseTo(base * 1.25, 0);
  await page.keyboard.press("-");
  await page.keyboard.press("-");
  await expect(pct).toHaveValue("80%");
  await expect.poll(width).toBeCloseTo(base * 0.8, 0);

  await pct.fill("200");
  await pct.press("Enter");
  await expect.poll(width).toBeCloseTo(base * 2, 0);
  await expect.poll(() => page.locator(".cal-preview").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.keyboard.press("0");
  await expect(pct).toHaveValue("100%");
});

// Charts on the calendar crop their viewBox tightly to what is actually drawn,
// so an ancestor fan or tree fills its slot instead of shrinking inside empty
// canvas padding or unused sectors.
test("charts on the calendar crop tightly to their drawn bounds", async ({ page }) => {
  await page.goto("/");
  await page.locator("input.file-input").first().setInputFiles(FAMILY);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.getByRole("tab", { name: "Calendar" }).click();

  // Jump to the back page and test ancestor fan, boxed tree, and compact tree.
  await page.locator(".cal-step-label .select-menu").click();
  await page.locator('.dd-menu .dd-item[data-value="14"]').click();
  const backKind = page.locator(".cal-field", { hasText: "What the back page shows" }).locator(".select-menu");

  for (const kind of ["fanAnc", "treeAnc", "compactAnc"]) {
    await backKind.click();
    await page.locator(`.dd-menu .dd-item[data-value="${kind}"]`).click();
    const svg = page.locator(".cal-preview .cal-chart svg");
    await expect(svg).toHaveCount(1);
    await expect(async () => {
      const m = await svg.evaluate((el) => {
        const s = el as SVGSVGElement;
        const vb = (s.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
        const b = s.getBBox();
        const fullW = Number(s.getAttribute("width"));
        const fullH = Number(s.getAttribute("height"));
        return { vb, b: { x: b.x, y: b.y, w: b.width, h: b.height }, fullW, fullH };
      });
      expect(m.vb).toHaveLength(4);
      expect(m.vb[2]).toBeLessThan(m.fullW);
      expect(m.vb[3]).toBeLessThan(m.fullH);
      expect(Math.abs(m.vb[2] - (m.b.w + 8))).toBeLessThanOrEqual(2);
      expect(Math.abs(m.vb[3] - (m.b.h + 8))).toBeLessThanOrEqual(2);
    }).toPass();
  }

  // On a landscape cover with a fan, the title sits to the left of the fan so
  // the chart gets the full height of the page.
  await page.locator(".cal-step-label .select-menu").click();
  await page.locator('.dd-menu .dd-item[data-value="0"]').click();
  await page.locator(".cal-field", { hasText: "Format" }).locator(".select-menu").click();
  await page.locator('.dd-menu .dd-item[data-value="wallMiddle"]').click();
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.locator(".cal-preview .cal-cover.cal-cover-side")).toHaveCount(1);
  const boxes = await page.locator(".cal-preview .cal-cover-side").evaluate((el) => {
    const head = el.querySelector(".cal-cover-head")!.getBoundingClientRect();
    const pic = el.querySelector(".cal-picture")!.getBoundingClientRect();
    return { headRight: head.right, picLeft: pic.left };
  });
  expect(boxes.headRight).toBeLessThanOrEqual(boxes.picLeft + 1);
});
