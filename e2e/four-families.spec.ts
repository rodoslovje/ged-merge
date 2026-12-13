import { test, expect } from "@playwright/test";

const indi = (id: string, name: string, sex: string, links: string) => `0 @${id}@ INDI\n1 NAME ${name}\n1 SEX ${sex}\n${links}`;

// Rok, his four great-grandparent couples (P1+Q1 … P4+Q4), and his wife, whose
// father is on file too — a family Rok does not descend from.
const GEDCOM =
  "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n" +
  indi("R", "Rok /Rod1/", "M", "1 FAMC @C@\n1 FAMS @D@\n") +
  indi("S", "Sara /Golob/", "F", "1 FAMC @SF@\n1 FAMS @D@\n") +
  indi("ST", "Stane /Golob/", "M", "1 FAMS @SF@\n") +
  indi("F", "France /Rod1/", "M", "1 FAMC @B1@\n1 FAMS @C@\n") +
  indi("M", "Marija /Rod3/", "F", "1 FAMC @B2@\n1 FAMS @C@\n") +
  [1, 2, 3, 4]
    .map(
      (i) =>
        indi(`P${i}`, `Praded${i} /Rod${i}/`, "M", `1 FAMS @A${i}@\n`) +
        indi(`Q${i}`, `Prababica${i} /Tuja${i}/`, "F", `1 FAMS @A${i}@\n`) +
        indi(`G${i}`, `Stari${i} /Rod${i}/`, i % 2 ? "M" : "F", `1 FAMC @A${i}@\n1 FAMS @B${i < 3 ? 1 : 2}@\n`) +
        `0 @A${i}@ FAM\n1 HUSB @P${i}@\n1 WIFE @Q${i}@\n1 CHIL @G${i}@\n`,
    )
    .join("") +
  "0 @B1@ FAM\n1 HUSB @G1@\n1 WIFE @G2@\n1 CHIL @F@\n" +
  "0 @B2@ FAM\n1 HUSB @G3@\n1 WIFE @G4@\n1 CHIL @M@\n" +
  "0 @C@ FAM\n1 HUSB @F@\n1 WIFE @M@\n1 CHIL @R@\n" +
  "0 @D@ FAM\n1 HUSB @R@\n1 WIFE @S@\n" +
  "0 @SF@ FAM\n1 HUSB @ST@\n1 CHIL @S@\n" +
  "0 TRLR\n";

// "4 Families" joins the great-grandparent couples' trees into one chart with
// each person in it once, and leaves out the wife's family — which "Complete"
// draws, as a numbered tree of its own.
test("4 Families joins the great-grandparents' trees into one chart", async ({ page }) => {
  await page.goto("/");
  await page
    .locator("input.file-input")
    .first()
    .setInputFiles({ name: "four-families.ged", mimeType: "text/plain", buffer: Buffer.from(GEDCOM, "utf8") });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.locator("svg.tree-svg").waitFor();

  const directions = page.getByRole("tablist", { name: "Direction" });
  await directions.getByRole("tab", { name: "4 Families" }).click();
  const panels = page.locator("svg.tree-svg g.tree-panel");
  const names = page.locator("svg.tree-svg .tree-node-name");
  await expect(names.filter({ hasText: "Praded4" })).toHaveCount(1);
  // One chart: no frames, nobody drawn twice, nothing pointing elsewhere.
  await expect(panels).toHaveCount(0);
  await expect(names).toHaveCount(16);
  for (const name of ["Stari1", "Stari2", "Stari3", "Stari4", "France", "Marija", "Rok"]) {
    await expect(names.filter({ hasText: name })).toHaveCount(1);
  }
  await expect(page.locator("svg.tree-svg .tree-node-repeat")).toHaveCount(0);
  await expect(names.filter({ hasText: "Stane" })).toHaveCount(0);

  await directions.getByRole("tab", { name: /Complete/ }).click();
  await expect(panels).toHaveCount(5);
  await expect(names.filter({ hasText: "Stane" })).toHaveCount(1);

  // The compact layout writes the same chart as lines of text: the families
  // one below another, everyone once. It has no Complete tree.
  await directions.getByRole("tab", { name: "4 Families" }).click();
  await page.getByRole("tablist", { name: "Layout" }).getByRole("tab", { name: "Compact" }).click();
  const lines = page.locator("svg.compact-tree g.compact-node");
  await expect(lines).toHaveCount(16);
  await expect(directions.getByRole("tab", { name: "4 Families" })).toHaveAttribute("aria-selected", "true");
  await expect(directions.getByRole("tab", { name: /Complete/ })).toHaveCount(0);
  await expect(lines.filter({ hasText: "Stane" })).toHaveCount(0);
});

// Its trees being joined, the chart is not cut at its branches: too big for
// the paper, it prints over sheets laid side by side, everyone whole on one.
test("4 Families prints over sheets laid side by side", async ({ page }) => {
  // Capture the document handed to the hidden print iframe, as export-pdf does.
  await page.addInitScript(() => {
    (window as unknown as { __printDocs: string[] }).__printDocs = [];
    const proto = HTMLIFrameElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "srcdoc")!;
    Object.defineProperty(proto, "srcdoc", {
      configurable: true,
      get() {
        return desc.get!.call(this);
      },
      set(v: string) {
        (window as unknown as { __printDocs: string[] }).__printDocs.push(v);
        desc.set!.call(this, v);
      },
    });
  });
  await page.goto("/");
  await page
    .locator("input.file-input")
    .first()
    .setInputFiles({ name: "four-families.ged", mimeType: "text/plain", buffer: Buffer.from(GEDCOM, "utf8") });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".edit-person").waitFor();
  await page.locator(".charts-open-btn").click();
  await page.locator("svg.tree-svg").waitFor();
  await page.getByRole("tablist", { name: "Direction" }).getByRole("tab", { name: "4 Families" }).click();
  await expect(page.locator("svg.tree-svg .tree-node-name")).toHaveCount(16);

  await page.locator(".export-menu .tree-export-btn").click();
  await page.getByRole("menuitem", { name: "PDF (print)" }).click();
  const dialog = page.locator(".sheet-dialog");
  await expect(dialog.locator(".confirm-dialog-body")).toContainText("laid side by side");
  // On one sheet it prints whole; enlarged to twice its size it takes several.
  await dialog.getByRole("button", { name: "One sheet", exact: true }).click();
  await expect(dialog.locator(".sheet-dialog-count")).toContainText("1 sheet");
  await dialog.getByRole("button", { name: "Large", exact: true }).click();
  await dialog.getByRole("spinbutton").last().fill("200");
  await expect(dialog.locator(".sheet-dialog-count")).toContainText(/[2-9] sheets/);
  await dialog.locator(".confirm-dialog-confirm").click();

  await expect.poll(() => page.evaluate(() => (window as unknown as { __printDocs: string[] }).__printDocs.length)).toBe(1);
  const doc = await page.evaluate(() => (window as unknown as { __printDocs: string[] }).__printDocs[0]);
  expect(doc).toContain("Sheet 2 of ");
  // Everyone is on some sheet.
  for (const name of ["Praded1", "Prababica4", "Stari2", "France", "Marija", "Rok", "Sara"]) expect(doc).toContain(name);
});
