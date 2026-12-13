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
});
