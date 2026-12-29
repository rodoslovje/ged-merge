import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { decisionKey, type CandidateDecision, type FieldChoice } from "../review/types";
import { formatFieldLabel, individualFieldRows } from "../review/fields";
import { targetFormatOverrides } from "../normalize/target";
import { validateConformance } from "../tools/conformance/conformance";
import { mergeDecisions } from "./merge";

/**
 * A family that records an event twice — a civil and a church wedding, two
 * residences — is reviewed and merged event by event. The first of each tag
 * keeps its `fam.<id>.MARR.<sub>` keys; a later one is `fam.<id>.MARR#1.<sub>`.
 */

const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const wrap = (version: string, body: string) => `0 HEAD\n1 GEDC\n2 VERS ${version}\n1 CHAR UTF-8\n${body}0 TRLR\n`;
const tr = (key: string, opts?: Record<string, unknown>) => (opts?.event ? `${key}(${String(opts.event)})` : key);

const COUPLE_MAIN = "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
  "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n";
const COUPLE_INCOMING = "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
  "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n";
const coupleMatches = {
  individuals: [{ mainId: "@I1@", compareId: "@P1@" }, { mainId: "@I2@", compareId: "@P2@" }],
} as never;
const confirmed = (fields: Record<string, FieldChoice> = {}): Map<string, CandidateDecision> =>
  new Map([[decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields }]]);

const TWO_MARR = "1 MARR\n2 TYPE Civil\n2 DATE 3 MAR 1900\n2 PLAC Ljubljana\n" +
  "1 MARR\n2 TYPE Church\n2 DATE 10 MAR 1900\n2 PLAC Kranj\n";
const TWO_RESI = "1 RESI\n2 DATE 1900\n2 PLAC Ljubljana\n1 RESI\n2 DATE 1910\n2 PLAC Kranj\n";

/** The lines of `out`'s first family record. */
const famBlock = (out: string, xref: string) => {
  const at = out.indexOf(`0 ${xref} FAM`);
  const next = out.indexOf("\n0 ", at + 1);
  return out.slice(at, next);
};

describe("repeated family events", () => {
  it("reviews the second incoming marriage under its own keys", () => {
    const main = dataset(wrap("7.0", COUPLE_MAIN + "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 3 MAR 1900\n"));
    const compare = dataset(wrap("7.0", COUPLE_INCOMING + "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n" + TWO_MARR));
    const rows = individualFieldRows(tr, main.individuals.get("@I1@"), compare.individuals.get("@P1@"), main, compare);
    const keys = rows.map((r) => r.key);
    expect(keys).toContain("fam.@G1@.MARR.header");
    expect(keys).toContain("fam.@G1@.MARR.place");
    expect(keys).toContain("fam.@G1@.MARR#1.header");
    expect(rows.find((r) => r.key === "fam.@G1@.MARR.date")?.state).toBe("agree");
    expect(rows.find((r) => r.key === "fam.@G1@.MARR#1.date")).toMatchObject({ state: "incoming-only", incoming: "10 MAR 1900" });
    expect(rows.find((r) => r.key === "fam.@G1@.MARR#1.place")?.incoming).toBe("Kranj");
  });

  it("labels a later instance and an underscore tag like the first", () => {
    expect(formatFieldLabel(tr, "fam.@G1@.MARR#1.date")).toBe("event.date(event.MARR)");
    expect(formatFieldLabel(tr, "fam.@G1@.MARR.date")).toBe("event.date(event.MARR)");
    expect(formatFieldLabel(tr, "fam.@G1@._SEPR.place")).toBe(formatFieldLabel(tr, "_SEPR.place"));
  });

  it.each(["5.5.1", "7.0"] as const)("merges a double marriage into an existing family (strict %s)", (version) => {
    const main = dataset(wrap(version, COUPLE_MAIN + "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 3 MAR 1900\n"));
    const compare = dataset(wrap(version, COUPLE_INCOMING + "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n" + TWO_MARR));
    const before = validateConformance(main);
    const overrides = targetFormatOverrides({}, { strict: true, version });
    const { records, report } = mergeDecisions(main, compare, confirmed(), coupleMatches, tr, [], overrides);
    const fam = famBlock(serializeGedcom(records), "@F1@");
    expect(fam.match(/1 MARR/g)).toHaveLength(2);
    expect(fam).toContain("1 MARR\n2 TYPE Civil\n2 DATE 3 MAR 1900\n2 PLAC Ljubljana");
    expect(fam).toContain("1 MARR\n2 TYPE Church\n2 DATE 10 MAR 1900\n2 PLAC Kranj");
    expect(report.deferred).toHaveLength(0);
    expect(validateConformance({ records })).toEqual(before);
  });

  it.each(["5.5.1", "7.0"] as const)("merges two residences into an existing family (strict %s)", (version) => {
    const main = dataset(wrap(version, COUPLE_MAIN + "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n"));
    const compare = dataset(wrap(version, COUPLE_INCOMING + "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n" + TWO_RESI));
    const before = validateConformance(main);
    const overrides = targetFormatOverrides({}, { strict: true, version });
    const { records } = mergeDecisions(main, compare, confirmed(), coupleMatches, tr, [], overrides);
    const fam = famBlock(serializeGedcom(records), "@F1@");
    expect(fam).toContain("1 RESI\n2 DATE 1900\n2 PLAC Ljubljana");
    expect(fam).toContain("1 RESI\n2 DATE 1910\n2 PLAC Kranj");
    expect(validateConformance({ records })).toEqual(before);
  });

  it.each(["5.5.1", "7.0"] as const)("brings both marriages and residences into a family the review creates (strict %s)", (version) => {
    // The main husband has no family; the incoming wife is new, so the merge
    // creates the family through the review path.
    const main = dataset(wrap(version, "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(wrap(version, COUPLE_INCOMING + "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n" + TWO_MARR + TWO_RESI));
    const before = validateConformance(main);
    const overrides = targetFormatOverrides({}, { strict: true, version });
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const { records, report } = mergeDecisions(main, compare, confirmed(), matches, tr, [], overrides);
    const out = serializeGedcom(records);
    const xref = /0 (@[^@]+@) FAM/.exec(out)![1];
    const fam = famBlock(out, xref);
    expect(fam.match(/1 MARR/g)).toHaveLength(2);
    expect(fam).toContain("2 TYPE Civil\n2 DATE 3 MAR 1900\n2 PLAC Ljubljana");
    expect(fam).toContain("2 TYPE Church\n2 DATE 10 MAR 1900\n2 PLAC Kranj");
    expect(fam.match(/1 RESI/g)).toHaveLength(2);
    expect(fam).toContain("1 RESI\n2 DATE 1910\n2 PLAC Kranj");
    expect(report.deferred).toHaveLength(0);
    expect(validateConformance({ records })).toEqual(before);
  });

  it("applies a decision saved on the old key to the first marriage only", () => {
    const main = dataset(wrap("7.0", COUPLE_MAIN + "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1899\n2 PLAC Ljubljana\n"));
    const compare = dataset(wrap("7.0", COUPLE_INCOMING + "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n" + TWO_MARR));
    // Kept the main's date: the first marriage keeps 1899, and the second
    // incoming marriage still arrives as its own event.
    const kept = famBlock(serializeGedcom(mergeDecisions(main, compare, confirmed({ "fam.@G1@.MARR.date": "main" }), coupleMatches, tr).records), "@F1@");
    expect(kept).toContain("1 MARR\n2 TYPE Civil\n2 DATE 1899\n2 PLAC Ljubljana");
    expect(kept).toContain("1 MARR\n2 TYPE Church\n2 DATE 10 MAR 1900\n2 PLAC Kranj");
    // Took the incoming date: it lands on the first marriage, not the second.
    const taken = famBlock(serializeGedcom(mergeDecisions(main, compare, confirmed({ "fam.@G1@.MARR.date": "incoming" }), coupleMatches, tr).records), "@F1@");
    expect(taken).toContain("1 MARR\n2 TYPE Civil\n2 DATE 3 MAR 1900\n2 PLAC Ljubljana");
    expect(taken.match(/1 MARR/g)).toHaveLength(2);
    // And the second one can be left out on its own key.
    const skipped = famBlock(serializeGedcom(mergeDecisions(main, compare, confirmed({
      "fam.@G1@.MARR#1.type": "main", "fam.@G1@.MARR#1.date": "main", "fam.@G1@.MARR#1.place": "main",
    }), coupleMatches, tr).records), "@F1@");
    expect(skipped.match(/1 MARR/g)).toHaveLength(1);
  });
});
