import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { decisionKey, type CandidateDecision } from "../review/types";
import { individualFieldRows } from "../review/fields";
import type { GedNode } from "../gedcom/types";
import { inferMainProfile } from "../normalize/profile";
import { normalizeDataset } from "../normalize/normalize";
import { applyFormatOverrides } from "../normalize/formatOverrides";
import { targetFormatOverrides } from "../normalize/target";
import { formatReport, materializeEventSources, materializeRecordField, mergeDecisions, type ChangeReport, type FieldChange } from "./merge";
import { rowCanKeepBoth } from "./applyFields";
import { FAM_CHILD_ORDER, INDI_CHILD_ORDER } from "../gedcom/edit/shared";
import { readBookPages } from "../tools/sourceReshape";
import { validateConformance } from "../tools/conformance/conformance";

function dataset(text: string) {
  return buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
}
const tr = (key: string) => key;
const NO_MATCHES = { individuals: [], families: [] };
const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;

// Main lacks a birth place and has a differing given name from incoming.
const MAIN = wrap(
  "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
    "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n",
);
const COMPARE = wrap(
  "0 @P1@ INDI\n1 NAME Jan;ez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n",
);

function confirmed(fields: Record<string, "main" | "incoming" | "both"> = {}): Map<string, CandidateDecision> {
  const m = new Map<string, CandidateDecision>();
  m.set(decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields });
  return m;
}

describe("mergeDecisions", () => {
  const main = dataset(MAIN);
  const compare = dataset(COMPARE);

  it("fills in a field the main is missing (default = incoming)", () => {
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 BIRT\n2 DATE 1850\n2 PLAC Kranj");
    const change = report.changes.find((c) => c.to === "Kranj");
    expect(change).toBeDefined();
    // A plain, un-chosen copy of the incoming value — the preview should color
    // this like other incoming-sourced data, not like something the user edited.
    expect(change!.unedited).toBe(true);
  });

  it("leaves a conflicting field on main unless explicitly chosen", () => {
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 NAME Janez /Novak/"); // main name kept
    expect(out).not.toContain("Jan;ez");
  });

  it("takes a conflicting field when the user chose incoming", () => {
    const { records } = mergeDecisions(main, compare, confirmed({ given: "incoming" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 NAME Jan;ez /Novak/");
  });

  it("carries the incoming _UID onto a merged record (skipping ones already present)", () => {
    const mainUid = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _UID {AAAABBBBCCCCDDDD}\n1 BIRT\n2 DATE 1850\n",
    ));
    const compareUid = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _UID AAAABBBBCCCCDDDD\n1 _UID 1111222233334444\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n",
    ));
    const { records } = mergeDecisions(mainUid, compareUid, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // The new lineage id is carried; the brace-spelled duplicate is not re-added.
    expect(out).toContain("1 _UID 1111222233334444");
    expect(out).toContain("1 _UID {AAAABBBBCCCCDDDD}");
    expect(out).not.toContain("1 _UID AAAABBBBCCCCDDDD\n");
  });

  it("places a carried _UID beside the existing one, ahead of the CHAN audit stamp", () => {
    const mainUid = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _UID {AAAABBBBCCCCDDDD}\n1 BIRT\n2 DATE 1850\n1 CHAN\n2 DATE 1 JAN 2020\n",
    ));
    const compareUid = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _UID 1111222233334444\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n",
    ));
    const { records } = mergeDecisions(mainUid, compareUid, confirmed(), NO_MATCHES, tr);
    const lines = serializeGedcom(records).split("\n");

    const firstUid = lines.findIndex((l) => l.startsWith("1 _UID {AAAA"));
    const carried = lines.findIndex((l) => l === "1 _UID 1111222233334444");
    const chan = lines.findIndex((l) => l === "1 CHAN");
    // Grouped with its sibling, and never stranded after the record's audit tags.
    expect(carried).toBe(firstUid + 1);
    expect(carried).toBeLessThan(chan);
  });

  it("carries an incoming FamilySearch id in the main's tag dialect (default = incoming)", () => {
    const mainFs = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 CHAN\n2 DATE 1 JAN 2020\n",
    ));
    const compareFs = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _FSFTID gpzg-cxl\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n",
    ));
    const { records } = mergeDecisions(mainFs, compareFs, confirmed(), NO_MATCHES, tr);
    const lines = serializeGedcom(records).split("\n");
    const fsid = lines.findIndex((l) => l === "1 _FSFTID GPZG-CXL");
    const chan = lines.findIndex((l) => l === "1 CHAN");
    // Uppercased to the canonical form, and never stranded after the audit tags.
    expect(fsid).toBeGreaterThan(-1);
    expect(fsid).toBeLessThan(chan);
  });

  it("replaces a conflicting FamilySearch id in place when the user chose incoming", () => {
    const mainFs = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 _FID GW82-GKR\n1 SEX M\n1 BIRT\n2 DATE 1850\n",
    ));
    const compareFs = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _FSFTID GPZG-CXL\n1 BIRT\n2 DATE 1850\n",
    ));
    const kept = mergeDecisions(mainFs, compareFs, confirmed(), NO_MATCHES, tr);
    // Conflicting ids stay on main unless explicitly chosen.
    expect(serializeGedcom(kept.records)).toContain("1 _FID GW82-GKR");
    expect(serializeGedcom(kept.records)).not.toContain("_FSFTID");

    const mainFs2 = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 _FID GW82-GKR\n1 SEX M\n1 BIRT\n2 DATE 1850\n",
    ));
    const taken = mergeDecisions(mainFs2, compareFs, confirmed({ fsid: "incoming" }), NO_MATCHES, tr);
    const out = serializeGedcom(taken.records);
    // The main's own tag and position survive; only the value changes.
    expect(out).toContain("1 _FID GPZG-CXL");
    expect(out).not.toContain("GW82-GKR");
    expect(out).not.toContain("_FSFTID");
  });

  it("does not touch _UID on a confirmed match that took no fields (minimal diff)", () => {
    const mainUid = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n",
    ));
    const compareUid = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _UID 1111222233334444\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n",
    ));
    const { records } = mergeDecisions(mainUid, compareUid, confirmed(), NO_MATCHES, tr);
    expect(serializeGedcom(records)).not.toContain("_UID");
  });

  it("changes only the merged record (minimal diff)", () => {
    const before = serializeGedcom(main.records);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const after = serializeGedcom(records);

    const diff = lineDiff(before, after);
    // Only the added PLAC line should appear; nothing removed, @I2@ untouched.
    expect(diff.added).toEqual(["2 PLAC Kranj"]);
    expect(diff.removed).toEqual([]);
    expect(after).toContain("0 @I2@ INDI\n1 NAME Ana /Kos/");
  });

  it("ignores non-confirmed decisions", () => {
    const m = new Map<string, CandidateDecision>();
    m.set(decisionKey("individual", "@I1@", "@P1@"), { status: "deferred", fields: {} });
    const { records, report } = mergeDecisions(main, compare, m, NO_MATCHES, tr);
    expect(report.changes).toHaveLength(0);
    expect(serializeGedcom(records)).toBe(serializeGedcom(main.records));
  });
});

describe("mergeDecisions — event TYPE and CAUS sub-fields", () => {
  const main = dataset(wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT\n2 DATE 1900\n",
  ));
  const compare = dataset(wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT\n2 TYPE natural\n2 DATE 1900\n2 CAUS Pljučnica\n",
  ));

  it("fills in an incoming CAUS and TYPE the main lacks (default = incoming)", () => {
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 CAUS Pljučnica");
    expect(out).toContain("2 TYPE natural");
    expect(report.changes.some((c) => c.to.includes("Pljučnica"))).toBe(true);
  });

  it("leaves a conflicting main CAUS unless explicitly chosen", () => {
    const mainWithCaus = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT\n2 DATE 1900\n2 CAUS Starost\n",
    ));
    const { records } = mergeDecisions(mainWithCaus, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 CAUS Starost");
    expect(out).not.toContain("2 CAUS Pljučnica");
  });

  it("takes a conflicting CAUS when the user chose incoming", () => {
    const mainWithCaus = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT\n2 DATE 1900\n2 CAUS Starost\n",
    ));
    const { records } = mergeDecisions(mainWithCaus, compare, confirmed({ "DEAT.cause": "incoming" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 CAUS Pljučnica");
    expect(out).not.toContain("2 CAUS Starost");
  });
});

describe("mergeDecisions — an event's several notes", () => {
  const main = dataset(wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 NOTE Krščen doma\n2 NOTE Babica Ana\n" +
      "0 @N1@ NOTE Main's unrelated shared note\n",
  ));
  const compare = dataset(wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 NOTE Babica Ana\n2 NOTE Rojen ob polnoči\n2 NOTE @N1@\n" +
      "0 @N1@ NOTE Incoming shared note\n",
  ));
  const notesOf = (records: GedNode[]) =>
    records.find((r) => r.xref === "@I1@")!.children.find((c) => c.tag === "BIRT")!.children
      .filter((c) => c.tag === "NOTE").map((c) => c.value);

  it("both keeps the main's notes and adds every incoming one it lacks", () => {
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.note": "both" }), NO_MATCHES, tr);
    const notes = notesOf(records);
    expect(notes.slice(0, 3)).toEqual(["Krščen doma", "Babica Ana", "Rojen ob polnoči"]);
    expect(notes).toHaveLength(4);
    // The shared note is the incoming one, under an xref of its own.
    expect(notes[3]).not.toBe("@N1@");
    expect(serializeGedcom(records)).toContain(`0 ${notes[3]} NOTE Incoming shared note`);
  });

  it("incoming replaces all the main's notes with all the incoming ones", () => {
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.note": "incoming" }), NO_MATCHES, tr);
    const notes = notesOf(records);
    expect(notes.slice(0, 2)).toEqual(["Babica Ana", "Rojen ob polnoči"]);
    expect(notes).toHaveLength(3);
  });

  it("the review row shows every note on each side", () => {
    const row = individualFieldRows(tr, main.individuals.get("@I1@"), compare.individuals.get("@P1@"))
      .find((r) => r.key === "BIRT.note");
    expect(row?.main).toBe("Krščen doma\nBabica Ana");
    expect(row?.incoming).toBe("Babica Ana\nRojen ob polnoči\nIncoming shared note");
  });
});

describe("mergeDecisions — place reshaping to a structured-addr main", () => {
  // Place reshaping now happens when the incoming file is loaded (normalizeDataset),
  // not inside mergeDecisions — so these tests normalize the compare dataset first,
  // exactly as the app does after loading main + incoming.
  //
  // Main writes structured PLAC ("A,B,C") + separate ADDR, so its layout is
  // detected as structured-addr. @I1@'s birth has no place yet, so the incoming
  // (packed Brother's Keeper) place fills it — reshaped to the main's layout.
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
        "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n" +
        "2 PLAC Kuželj,Kostel,Slovenia\n2 ADDR Kuželj 22\n" +
        "1 DEAT\n2 PLAC Kranj,Gorenjska,Slovenia\n",
    ),
  );
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
        "2 PLAC Kranj (Slovenija), Kidričeva 38/a (porodnišnica)\n",
    ),
  );

  it("splits the packed place into PLAC and ADDR, keeping facility in parens in ADDR", () => {
    const { dataset: normalizedCompare } = normalizeDataset(compare, inferMainProfile(main));
    const { records } = mergeDecisions(main, normalizedCompare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // The main's own DEAT for @I2@ attests "Kranj,Gorenjska,Slovenia" — the
    // learned place hierarchy fills in that municipality level here too.
    expect(out).toContain(
      "1 BIRT\n2 DATE 1850\n2 PLAC Kranj,Gorenjska,Slovenia\n2 ADDR Kidričeva 38/a (porodnišnica)",
    );
    expect(out).not.toContain("2 NOTE porodnišnica");
  });

  it("does not rewrite existing PLAC when only ADDR is new (minimal diff)", () => {
    // @I2@ already has a BIRT PLAC that matches the incoming after reshape.
    // Only the new ADDR should be added — the existing PLAC must not change.
    const mainWithPlac = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
          "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n" +
          "2 PLAC Kranj,Slovenija\n" +
          "1 DEAT\n2 PLAC Kuželj,Kostel,Slovenia\n2 ADDR Kuželj 22\n",
      ),
    );
    // Incoming has the same place in packed form plus an ADDR component.
    const compareWithAddr = dataset(
      wrap(
        "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n" +
          "2 PLAC Kranj (Slovenija), Kidričeva 5\n",
      ),
    );
    const { dataset: normalizedCompareWithAddr } = normalizeDataset(compareWithAddr, inferMainProfile(mainWithPlac));
    const decisions = new Map<string, CandidateDecision>();
    decisions.set(
      decisionKey("individual", "@I2@", "@P2@"),
      { status: "confirmed", fields: {} },
    );
    const before = serializeGedcom(mainWithPlac.records);
    const { records } = mergeDecisions(mainWithPlac, normalizedCompareWithAddr, decisions, NO_MATCHES, tr);
    const after = serializeGedcom(records);
    const diff = lineDiff(before, after);
    // Only the new ADDR line should be added; the existing PLAC must stay unchanged.
    expect(diff.added).toEqual(["2 ADDR Kidričeva 5"]);
    expect(diff.removed).toEqual([]);
  });
});

describe("mergeDecisions — a sex-unknown spouse takes the slot the incoming family gave them", () => {
  // The main knows nothing of the family; the incoming file has the person as
  // WIFE. A family created by sex alone put a sex-unknown person as HUSB, and
  // the incoming WIFE slot then wrote the same person into WIFE too.
  const main = dataset(wrap("0 @I1@ INDI\n1 NAME Ana /Novak/\n1 SEX U\n"));
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Ana /Novak/\n1 SEX U\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Janez /Kos/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P2@\n1 WIFE @P1@\n",
    ),
  );
  const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
  const decisions = new Map<string, CandidateDecision>([
    [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
  ]);
  const { records } = mergeDecisions(main, compare, decisions, matches, tr);
  const out = serializeGedcom(records);

  it("never files one person as both spouses", () => {
    const fam = records.find((r) => r.tag === "FAM")!;
    const husb = fam.children.find((c) => c.tag === "HUSB")?.value;
    const wife = fam.children.find((c) => c.tag === "WIFE")?.value;
    expect(wife).toBe("@I1@");
    expect(husb).toBeDefined();
    expect(husb).not.toBe("@I1@");
    expect(out).toContain("1 NAME Janez /Kos/");
  });
});

describe("mergeDecisions — family structure (driven by the confirmed spouse)", () => {
  // Main has the people but the family @F1@ only links the husband.
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n" +
        "0 @I3@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 MARR\n2 DATE 1900\n",
    ),
  );
  // Incoming family adds the wife, the existing child, and a brand-new child.
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @P3@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 FAMC @G1@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1925\n1 FAMC @G1@\n2 PEDI adopted\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P3@\n1 CHIL @P4@\n",
    ),
  );
  const matches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
      { mainId: "@I3@", compareId: "@P3@" },
    ],
  } as never;

  // Confirming the husband stitches in the spouse/marriage; children are opt-in,
  // so the matched child and the brand-new one are taken explicitly by id.
  const decisions = new Map<string, CandidateDecision>([
    [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P3@", "@P4@"] }],
  ]);

  const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
  const out = serializeGedcom(records);

  it("links the missing spouse to the existing main person", () => {
    expect(out).toContain("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@");
    expect(out).toContain("0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@");
  });

  it("links an existing matched child without duplicating the person", () => {
    expect(out).toContain("1 CHIL @I3@");
    expect(out).toContain("0 @I3@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 FAMC @F1@");
    // @I3@ appears once as a record (not duplicated).
    expect(out.match(/0 @I3@ INDI/g)).toHaveLength(1);
  });

  it("adds a brand-new child as a fresh record with a back-pointer", () => {
    expect(out).toContain("0 @I4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1925\n1 FAMC @F1@");
    expect(out).toContain("1 CHIL @I4@");
    expect(report.changes.some((c) => c.newRecord && c.to === "Tone Novak")).toBe(true);
  });

  it("carries the incoming file's PEDI onto the re-stitched child link", () => {
    // Foreign FAMC pointers are stripped from an imported record and the link
    // rebuilt by the merge; without the PEDI an adopted child read as born here.
    expect(out).toContain("1 FAMC @F1@\n2 PEDI adopted");
  });

  it("keeps unrelated records and the trailer intact", () => {
    expect(out.trimEnd().endsWith("0 TRLR")).toBe(true);
  });

  it("takes only the children whose ids are listed, leaving the rest out", () => {
    // Only the brand-new child is opted in; the matched existing child isn't.
    const partial = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records: recs } = mergeDecisions(main, compare, partial, matches, tr);
    const text = serializeGedcom(recs);
    expect(text).toContain("1 CHIL @I4@"); // Tone (@P4@) taken
    expect(text).not.toContain("1 CHIL @I3@"); // Ana (@P3@) left out
  });

  it("stitches in no children by default (children are opt-in)", () => {
    const noKids = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    ]);
    const { records: recs } = mergeDecisions(main, compare, noKids, matches, tr);
    const text = serializeGedcom(recs);
    // The spouse is still linked, but neither child is added to the family.
    expect(text).toContain("1 WIFE @I2@");
    expect(text).not.toContain("1 CHIL");
  });
});

describe("mergeDecisions — an explicitly taken child outranks a suggested match", () => {
  // Main's family already has a son Matija born 1829; the incoming family has a
  // son of the same name born (and died) in 1826. The matcher suggested the two
  // are one person, but the review — which aligns children by name and birth
  // year — showed the incoming one as an addition, and the user took it.
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Ana /Cernetic/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @I3@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 BIRT\n2 DATE 1829\n1 FAMC @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n",
    ),
  );
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Ana /Cernetic/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @P4@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 BIRT\n2 DATE 1826\n1 DEAT\n2 DATE 1826\n1 FAMC @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P4@\n",
    ),
  );
  const matches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
      { mainId: "@I3@", compareId: "@P4@" }, // suggested, never confirmed
    ],
  } as never;
  const decisions = new Map<string, CandidateDecision>([
    [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
  ]);
  const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
  const out = serializeGedcom(records);

  it("imports the taken child as a person of its own instead of dropping the pick", () => {
    expect(report.newPersons).toBe(1);
    expect(out).toMatch(/0 @I\d+@ INDI\n1 NAME Matija \/Slobodnik\/\n1 SEX M\n1 BIRT\n2 DATE 1826\n1 DEAT\n2 DATE 1826\n1 FAMC @F1@/);
    expect(out).toContain("1 CHIL @I3@\n1 CHIL @I4@");
  });

  it("leaves the suggested main child untouched", () => {
    expect(out).toContain("0 @I3@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 BIRT\n2 DATE 1829\n1 FAMC @F1@");
  });

  it("keeps the incoming record so the preview can show the new person's facts", () => {
    const added = Object.entries(report.newIndividuals ?? {});
    expect(added).toHaveLength(1);
    expect(added[0][1].id).toBe("@P4@");
    expect(added[0][1].events.map((e) => e.tag)).toEqual(["BIRT", "DEAT"]);
  });

  it("says so when a taken child is a record the main file already had", () => {
    // Same suggestion, but this time the matched person isn't in the family:
    // reusing it is right (no duplicate), and the report labels it as a link.
    const mainElsewhere = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 FAMS @F1@\n" +
          "0 @I2@ INDI\n1 NAME Ana /Cernetic/\n1 SEX F\n1 FAMS @F1@\n" +
          "0 @I3@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 BIRT\n2 DATE 1826\n" +
          "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n",
      ),
    );
    const { records: recs, report: rep } = mergeDecisions(mainElsewhere, compare, decisions, matches, tr);
    expect(rep.newPersons).toBe(0);
    expect(serializeGedcom(recs)).toContain("1 CHIL @I3@");
    expect(rep.changes.some((c) => c.field === "merge.field.childLinked")).toBe(true);
  });
});

describe("mergeDecisions — second partner becomes its own family", () => {
  // Main: Janez (@I1@) is already married to Marija (@I2@) in @F1@. Ana (@I3@)
  // exists but is single. The incoming file marries the same Janez to Ana.
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @I3@ INDI\n1 NAME Ana /Hribar/\n1 SEX F\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n",
    ),
  );
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P5@ INDI\n1 NAME Ana /Hribar/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P5@\n",
    ),
  );

  it("creates a new family for a confirmed second partner instead of colliding", () => {
    // Ana is a confirmed match to the existing single @I3@, so the incoming
    // marriage is a genuine second union for Janez.
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I3@", compareId: "@P5@" },
      ],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);

    // Janez's first marriage is untouched...
    expect(out).toContain("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@");
    // ...and the second union pairs Janez with Ana in a brand-new family.
    expect(out).toMatch(/0 @F\d+@ FAM\n1 HUSB @I1@\n1 WIFE @I3@/);
    expect(report.newFamilies).toBe(1);
    // No "different spouse" conflict was raised.
    expect(report.deferred).toHaveLength(0);
  });

  it("joins the second marriage main already records, rather than adding another", () => {
    // Main knows both wives and both marriages. The incoming union names the
    // second wife, so it pairs with *her* family — the first marriage is never
    // a candidate, and nothing new is created.
    const bothUnions = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n1 FAMS @F2@\n" +
          "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
          "0 @I3@ INDI\n1 NAME Ana /Hribar/\n1 SEX F\n1 FAMS @F2@\n" +
          "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n" +
          "0 @F2@ FAM\n1 HUSB @I1@\n1 WIFE @I3@\n",
      ),
    );
    const withPlace = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @P5@ INDI\n1 NAME Ana /Hribar/\n1 SEX F\n1 FAMS @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P5@\n1 MARR\n2 PLAC Kranj\n",
      ),
    );
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I3@", compareId: "@P5@" },
      ],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@G1@.MARR.place": "incoming" } }],
    ]);
    const { records, report } = mergeDecisions(bothUnions, withPlace, decisions, matches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("0 @F2@ FAM\n1 HUSB @I1@\n1 WIFE @I3@\n1 MARR\n2 PLAC Kranj");
    expect(out).toContain("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n");
    expect(report.newFamilies).toBe(0);
    expect(report.newPersons).toBe(0);
  });

  it("reuses a second wife main already has as a person, without duplicating her", () => {
    // Ana is in main but married to nobody. The matcher pairs the two Anas
    // (it does so readily — same name is enough), so she is linked into the
    // new family rather than imported a second time.
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I3@", compareId: "@P5@" },
      ],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    expect(serializeGedcom(records)).toMatch(/0 @F\d+@ FAM\n1 HUSB @I1@\n1 WIFE @I3@/);
    expect(report.newPersons).toBe(0);
    expect(report.newFamilies).toBe(1);
  });

  it("gives an unmatched second partner their own family too", () => {
    // Ana is NOT matched to anyone in main. She is still plainly not Marija, so
    // the review put her union in a family of its own and the user ticked her
    // there: she joins as a new person in a new family. (Collapsing her into
    // Marija's marriage instead only ever produced a "different spouse"
    // deferral — the tick doing nothing at all.)
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@");
    expect(out).toMatch(/0 @F\d+@ FAM\n1 HUSB @I1@\n1 WIFE @I\d+@/);
    expect(report.newFamilies).toBe(1);
    expect(report.deferred).toHaveLength(0);
  });

  it("defers when a union paired by its children names a different partner", () => {
    // The two unions share their child, so they are the same marriage however
    // the mother is written — but here the incoming mother is matched to a main
    // person other than the one in the WIFE slot. That is a real conflict, and
    // it is still reported rather than overwritten.
    const withChild = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
          "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
          "0 @I3@ INDI\n1 NAME Ana /Hribar/\n1 SEX F\n" +
          "0 @I4@ INDI\n1 NAME Ota /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1880\n1 FAMC @F1@\n" +
          "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I4@\n",
      ),
    );
    const rival = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @P5@ INDI\n1 NAME Ana /Hribar/\n1 SEX F\n1 FAMS @G1@\n" +
          "0 @P6@ INDI\n1 NAME Ota /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1880\n1 FAMC @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P5@\n1 CHIL @P6@\n",
      ),
    );
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I3@", compareId: "@P5@" },
      ],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@G1@.partner": "incoming" } }],
    ]);
    const { report } = mergeDecisions(withChild, rival, decisions, matches, tr);
    expect(report.deferred.some((d) => d.reason === "merge.reason.mainHasSpouse")).toBe(true);
  });
});

describe("mergeDecisions — import whole subtrees from the compare tree", () => {
  const NO_DECISIONS = new Map<string, CandidateDecision>();

  it("grafts a person's descendants (spouse, child, and the child's own family) recursively", () => {
    // Main has only the anchor; everything below comes from the incoming file.
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
          "0 @P3@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 FAMC @G1@\n1 FAMS @G2@\n" +
          "0 @P4@ INDI\n1 NAME Ema /Hribar/\n1 SEX F\n1 FAMS @G2@\n" +
          "0 @P5@ INDI\n1 NAME Mojca /Novak/\n1 SEX F\n1 FAMC @G2@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P3@\n" +
          "0 @G2@ FAM\n1 HUSB @P3@\n1 WIFE @P4@\n1 CHIL @P5@\n",
      ),
    );
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;

    const { records, report } = mergeDecisions(main, compare, NO_DECISIONS, matches, tr, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    const out = serializeGedcom(records);

    // Spouse + child of the anchor's union, and the grandchild two hops down.
    expect(out).toContain("Marija /Kos/");
    expect(out).toContain("Tone /Novak/");
    expect(out).toContain("Ema /Hribar/");
    expect(out).toContain("Mojca /Novak/"); // proves the recursion went a second generation deep
    expect(report.newPersons).toBe(4);
    // The anchor is now wired into a family (spouse + child) without being duplicated.
    expect(out.match(/0 @I1@ INDI/g)).toHaveLength(1);
    expect(out).toMatch(/0 @I1@ INDI[\s\S]*1 FAMS/);
  });

  it("grafts a person's ancestors and reuses a matched ancestor as a join point", () => {
    // Main already has the anchor and a father that matches an incoming person.
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "0 @I2@ INDI\n1 NAME Oce /Novak/\n1 SEX M\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @G1@\n" +
          "0 @P2@ INDI\n1 NAME Oce /Novak/\n1 SEX M\n1 FAMS @G1@\n1 FAMC @G2@\n" +
          "0 @P3@ INDI\n1 NAME Mati /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
          "0 @P4@ INDI\n1 NAME Ded /Novak/\n1 SEX M\n1 FAMS @G2@\n" +
          "0 @G1@ FAM\n1 HUSB @P2@\n1 WIFE @P3@\n1 CHIL @P1@\n" +
          "0 @G2@ FAM\n1 HUSB @P4@\n1 CHIL @P2@\n",
      ),
    );
    // Both the anchor and the father are matched to existing main people.
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I2@", compareId: "@P2@" },
      ],
    } as never;

    const { records, report } = mergeDecisions(main, compare, NO_DECISIONS, matches, tr, [
      { incomingId: "@P1@", direction: "ancestors" },
    ]);
    const out = serializeGedcom(records);

    // The matched father is reused (not duplicated); mother and grandfather are new.
    expect(out.match(/0 @I2@ INDI/g)).toHaveLength(1);
    expect(out).not.toMatch(/Oce \/Novak\/[\s\S]*Oce \/Novak\//); // father appears once
    expect(out).toContain("Mati /Kos/");
    expect(out).toContain("Ded /Novak/"); // grandfather, one hop above the matched father
    expect(report.newPersons).toBe(2); // mother + grandfather only
    // The anchor sits in a child family with the matched father as husband.
    expect(out).toMatch(/0 @I1@ INDI[\s\S]*1 FAMC/);
    expect(out).toContain("1 HUSB @I2@");
    // Who fills a family's spouse slot is flagged, so the preview can leave it
    // off a new family's card — the header already names both spouses there.
    expect(report.changes.filter((c) => c.spouseSlot).map((c) => c.to)).toEqual([
      "Oce Novak",
      "Ded Novak", // the grandfather fills the father's own child family
      "Mati Kos",
    ]);
  });

  it("stops the ancestor walk where the main file already records a different parent", () => {
    // Main knows the anchor's father (Stari Novak) and mother. The incoming file
    // names a *different*, unmatched couple as his parents — and hangs three more
    // generations off them. Grafting those in would drop a whole rival lineage
    // into the file connected to nothing, so the walk stops at the disagreement.
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @F1@\n" +
          "0 @I2@ INDI\n1 NAME Stari /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
          "0 @I3@ INDI\n1 NAME Stara /Novak/\n1 SEX F\n1 FAMS @F1@\n" +
          "0 @F1@ FAM\n1 HUSB @I2@\n1 WIFE @I3@\n1 CHIL @I1@\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @G1@\n" +
          "0 @P2@ INDI\n1 NAME Tujec /Kovac/\n1 SEX M\n1 FAMS @G1@\n1 FAMC @G2@\n" +
          "0 @P3@ INDI\n1 NAME Tujka /Zupan/\n1 SEX F\n1 FAMS @G1@\n" +
          "0 @P4@ INDI\n1 NAME Praded /Kovac/\n1 SEX M\n1 FAMS @G2@\n" +
          "0 @G1@ FAM\n1 HUSB @P2@\n1 WIFE @P3@\n1 CHIL @P1@\n" +
          "0 @G2@ FAM\n1 HUSB @P4@\n1 CHIL @P2@\n",
      ),
    );
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;

    const { records, report } = mergeDecisions(main, compare, NO_DECISIONS, matches, tr, [
      { incomingId: "@P1@", direction: "ancestors" },
    ]);
    const out = serializeGedcom(records);

    // Neither the rival parents nor the generation above them come in.
    expect(report.newPersons).toBe(0);
    expect(out).not.toContain("Tujec /Kovac/");
    expect(out).not.toContain("Tujka /Zupan/");
    expect(out).not.toContain("Praded /Kovac/");
    // The main file's own parents are untouched.
    expect(serializeGedcom(records)).toBe(serializeGedcom(main.records));
    // Both slots are reported, and the father — who has a lineage above him —
    // says so, while the mother (a leaf on the incoming side) does not.
    expect(report.deferred.map((d) => [d.recordId, d.field, d.reason])).toEqual([
      ["@F1@", "merge.field.father", "merge.reason.parentKeptAncestors"],
      ["@F1@", "merge.field.mother", "merge.reason.parentKept"],
    ]);
    // The family is named in the preview rather than shown as a bare xref.
    expect(report.recordLabels["@F1@"]).toBe("Stari Novak + Stara Novak");
  });

  it("does nothing when there are no import requests", () => {
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const { records, report } = mergeDecisions(main, compare, NO_DECISIONS, matches, tr, []);
    expect(report.newPersons).toBe(0);
    expect(serializeGedcom(records)).toBe(serializeGedcom(main.records));
  });
});

describe("mergeDecisions — family touched via both confirmed spouses", () => {
  // Both spouses already exist in main and are independently confirmed as
  // matches to the incoming pair, so the shared family is visited twice (once
  // per spouse) while stitching in their marriage facts.
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1900\n",
    ),
  );
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 1900\n2 NOTE Civil ceremony\n",
    ),
  );
  const matches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
    ],
  } as never;

  // Confirm both spouses, each choosing "both" for the marriage note — an
  // append-style choice, so applying it twice would duplicate the NOTE line.
  const decisions = new Map<string, CandidateDecision>([
    [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@G1@.MARR.note": "both" } }],
    [decisionKey("individual", "@I2@", "@P2@"), { status: "confirmed", fields: { "fam.@G1@.MARR.note": "both" } }],
  ]);

  const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
  const out = serializeGedcom(records);

  it("applies the append-style marriage note only once, not per spouse", () => {
    expect(out.match(/2 NOTE Civil ceremony/g)).toHaveLength(1);
  });

  it("labels the family husband + wife, in that order", () => {
    expect(report.recordLabels["@F1@"]).toBe("Janez Novak + Marija Kos");
    expect(report.familySpouses["@F1@"]).toEqual([
      { id: "@I1@", name: "Janez Novak" },
      { id: "@I2@", name: "Marija Kos" },
    ]);
  });
});

describe("mergeDecisions — the freshest family-row choice wins across spouses", () => {
  // Both spouses' cards show the same fam.* rows; the merge collects them all
  // and, on disagreement, honours the decision that iterates LAST — which the
  // app keeps meaning "updated most recently" via withFreshDecision. This
  // pins the contract from the engine's side.
  const mainFor = () => dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1900\n",
    ),
  );
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 1901\n",
    ),
  );
  const matches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
    ],
  } as never;
  const husband = decisionKey("individual", "@I1@", "@P1@");
  const wife = decisionKey("individual", "@I2@", "@P2@");
  const confirmedWith = (date: "main" | "incoming"): CandidateDecision =>
    ({ status: "confirmed", fields: { "fam.@G1@.MARR.date": date } });

  it("the later-iterating decision's pick applies", () => {
    const wifeLast = new Map([[husband, confirmedWith("main")], [wife, confirmedWith("incoming")]]);
    expect(serializeGedcom(mergeDecisions(mainFor(), compare, wifeLast, matches, tr).records)).toContain("2 DATE 1901");
    const husbandLast = new Map([[wife, confirmedWith("incoming")], [husband, confirmedWith("main")]]);
    expect(serializeGedcom(mergeDecisions(mainFor(), compare, husbandLast, matches, tr).records)).toContain("2 DATE 1900");
  });
});

describe("mergeDecisions — a conflicting parent choice defers instead of applying", () => {
  // Both files name a father, and they disagree. The merge never replaces a
  // linked parent: an explicit "incoming" on the father row must change
  // nothing and surface in the report — which is why the review panel offers
  // only "main" on such rows.
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @F1@\n" +
        "0 @I5@ INDI\n1 NAME Stari /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I5@\n1 CHIL @I1@\n",
    ),
  );
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @PF@\n" +
        "0 @P5@ INDI\n1 NAME Drugi /Oce/\n1 SEX M\n1 FAMS @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P5@\n1 CHIL @P1@\n",
    ),
  );

  it("keeps the main's father, imports nothing, and reports the disagreement", () => {
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { father: "incoming" } }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("0 @F1@ FAM\n1 HUSB @I5@");
    // The refused link used to still import the incoming father — a
    // disconnected record nobody chose to add.
    expect(out).not.toContain("Drugi /Oce/");
    expect(report.deferred.some((d) => d.reason === "merge.reason.mainHasSpouse")).toBe(true);
  });
});

describe("mergeDecisions — family custom EVEN", () => {
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1900\n",
    ),
  );
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 1900\n" +
        "1 EVEN\n2 TYPE Civil Partnership\n2 DATE 18 APR 1998\n2 PLAC Preddvor\n",
    ),
  );
  const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;

  it("stitches the incoming EVEN onto the main family, even with no MARR/spouse choice", () => {
    const decisions = new Map<string, CandidateDecision>([
      [
        decisionKey("individual", "@I1@", "@P1@"),
        {
          status: "confirmed",
          fields: {
            "fam.@G1@.EVEN.type": "incoming",
            "fam.@G1@.EVEN.date": "incoming",
            "fam.@G1@.EVEN.place": "incoming",
          },
        },
      ],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 EVEN\n2 TYPE Civil Partnership\n2 DATE 18 APR 1998\n2 PLAC Preddvor");
    // The change report names the event by its TYPE, like the review does.
    expect(report.changes.some((c) => c.group === "Civil Partnership" || c.field.includes("Civil Partnership"))).toBe(true);
  });
});

describe("mergeDecisions — individual relations (parents & partners)", () => {
  // Main has the people but @I1@ has no parents and no spouse linked.
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
        "0 @I2@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n" +
        "0 @I3@ INDI\n1 NAME Neza /Kos/\n1 SEX F\n",
    ),
  );
  // Incoming has @I1@'s father, mother, and a (new) wife via families.
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @PF@\n1 FAMS @PM@\n" +
        "0 @P2@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n1 FAMS @PF@\n" +
        "0 @P3@ INDI\n1 NAME Neza /Kos/\n1 SEX F\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Ana /Horvat/\n1 SEX F\n1 FAMS @PM@\n" +
        "0 @PF@ FAM\n1 HUSB @P2@\n1 WIFE @P3@\n1 CHIL @P1@\n" +
        "0 @PM@ FAM\n1 HUSB @P1@\n1 WIFE @P4@\n",
    ),
  );
  const matches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
      { mainId: "@I3@", compareId: "@P3@" },
    ],
    families: [],
  } as never;

  const decisions = new Map<string, CandidateDecision>([
    [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
  ]);

  const { records } = mergeDecisions(main, compare, decisions, matches, tr);
  const out = serializeGedcom(records);

  it("creates a child-family linking the matched father and mother", () => {
    // A new FAM with the child and both parents (existing main people).
    expect(out).toMatch(/0 @F\d+@ FAM\n1 HUSB @I2@\n1 WIFE @I3@\n1 CHIL @I1@/);
    expect(out).toContain("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @");
    expect(out).toContain("0 @I2@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n1 FAMS @");
  });

  it("adds a new partner as a couple family with a new person record", () => {
    expect(out).toContain("0 @I4@ INDI\n1 NAME Ana /Horvat/"); // new spouse added
    // A couple family pairing @I1@ (husband) with the new wife @I4@.
    expect(out).toMatch(/0 @F\d+@ FAM\n1 HUSB @I1@\n1 WIFE @I4@/);
  });

  it("imports a rejected-match parent as a new record instead of reusing the wrong main person", () => {
    // The mother candidate @I3@/@P3@ is a false positive the user rejected; the
    // father @I2@/@P2@ stays a confirmed-as-plausible match.
    const rejectMother = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
      [decisionKey("individual", "@I3@", "@P3@"), { status: "rejected", fields: {} }],
    ]);
    const { records: recs } = mergeDecisions(main, compare, rejectMother, matches, tr);
    const rejected = serializeGedcom(recs);
    // Father is still the existing @I2@; mother is a freshly added record (@I4@),
    // not the rejected @I3@.
    expect(rejected).toMatch(/0 @F\d+@ FAM\n1 HUSB @I2@\n1 WIFE @I4@\n1 CHIL @I1@/);
    expect(rejected).toContain("0 @I4@ INDI\n1 NAME Neza /Kos/");
    expect(rejected).not.toMatch(/1 WIFE @I3@/);
  });
});

describe("mergeDecisions — a child's parents who are already a couple", () => {
  // The main already records Jakob & Neza's marriage (with another child);
  // Janez is in the file with no parents. The incoming file names Jakob & Neza
  // as his parents.
  const main = dataset(wrap(
    "0 @I1@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @I2@ INDI\n1 NAME Neza /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
      "0 @I3@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
      "0 @I4@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 FAMC @F1@\n" +
      "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I4@\n",
  ));
  const compare = dataset(wrap(
    "0 @P1@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n1 FAMS @PF@\n" +
      "0 @P2@ INDI\n1 NAME Neza /Kos/\n1 SEX F\n1 FAMS @PF@\n" +
      "0 @P3@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @PF@\n" +
      "0 @PF@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P3@\n",
  ));
  const matches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
      { mainId: "@I3@", compareId: "@P3@" },
    ],
  } as never;

  it("adds the confirmed child to the couple's family instead of making a second one", () => {
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I3@", "@P3@"), { status: "confirmed", fields: {} }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    expect(records.filter((r) => r.tag === "FAM")).toHaveLength(1);
    expect(out).toContain("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I4@\n1 CHIL @I3@\n");
    expect(out).toContain("0 @I3@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @F1@\n");
    expect(report.newFamilies).toBe(0);
  });

  it("an ancestor graft joins the couple's family too", () => {
    const { records } = mergeDecisions(main, compare, new Map(), matches, tr, [
      { incomingId: "@P3@", direction: "ancestors" },
    ]);
    expect(records.filter((r) => r.tag === "FAM")).toHaveLength(1);
    expect(serializeGedcom(records)).toContain("1 CHIL @I4@\n1 CHIL @I3@\n");
  });

  it("a father alone does not take a family whose wife the incoming file never named", () => {
    const fatherOnly = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n1 FAMS @PF@\n" +
        "0 @P3@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P3@\n",
    ));
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I3@", "@P3@"), { status: "confirmed", fields: {} }],
    ]);
    const { records } = mergeDecisions(main, fatherOnly, decisions, matches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I4@\n");
    expect(out).toMatch(/0 @F2@ FAM\n1 HUSB @I1@\n1 CHIL @I3@\n/);
  });

  it("an ancestor walk that links no parent leaves no parentless family behind", () => {
    // The father is pinned to a main record that no longer exists, so the
    // walk cannot link him — and nobody else.
    const fatherOnly = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Jakob /Novak/\n1 SEX M\n1 FAMS @PF@\n" +
        "0 @P3@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P3@\n",
    ));
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I3@", "@P3@"), { status: "rejected", fields: {}, added: { "@P1@": "@I99@" } }],
    ]);
    const { records, report } = mergeDecisions(main, fatherOnly, decisions, matches, tr, [
      { incomingId: "@P3@", direction: "ancestors" },
    ]);
    expect(records.filter((r) => r.tag === "FAM")).toHaveLength(1);
    expect(report.newFamilies).toBe(0);
  });
});

describe("mergeDecisions — links", () => {
  it("adds a new incoming link the main lacks", () => {
    const main = dataset(MAIN);
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW https://example.com/new\n"),
    );
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 _URL https://example.com/new");
    expect(report.changes.some((c) => c.links?.includes("https://example.com/new"))).toBe(true);
  });

  const GRAVE = "https://en.geneanet.org/cemetery/view/10429838";

  it("mints the source a recognized link needs and cites it on the event it documents", () => {
    const main = dataset(
      wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BURI\n2 PLAC Kranj\n"),
    );
    const compare = dataset(
      wrap(`0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW ${GRAVE}\n`),
    );
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // Not a naked link on the person: a source, its page image, and a citation
    // on the burial the grave index documents.
    expect(out).not.toContain("1 WWW ");
    expect(out).toMatch(/0 @S\d+@ SOUR\n1 TITL .*Geneanet/);
    expect(out).toContain(`1 FILE ${GRAVE}`);
    expect(out).toMatch(/1 BURI\n2 PLAC Kranj\n2 SOUR @S\d+@/);
  });

  it("cites a recognized link on an event this same merge brought in", () => {
    // The burial arrives with the merge, so the link can only find it once every
    // other row has been applied — the case that made the link land on the person.
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(
      wrap(`0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BURI\n2 PLAC Kranj\n1 WWW ${GRAVE}\n`),
    );
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toMatch(/1 BURI\n2 PLAC Kranj\n2 SOUR @S\d+@/);
  });

  it("writes an event the incoming file records with no detail at all", () => {
    // The incoming file knows the person died and the main does not: the
    // review's heading carries that (it is the only row there is), and the
    // merge writes the bare event.
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT Y\n"));
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    expect(serializeGedcom(records)).toContain("1 SEX M\n1 DEAT Y\n");
    expect(report.changes).toHaveLength(1);
  });

  it("keeps a recognized link on the record when the event it documents isn't there", () => {
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(
      wrap(`0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW ${GRAVE}\n`),
    );
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // A citation still — but the merge invents no burial to hang it on, since an
    // event nobody decided on is a change the save preview cannot explain.
    expect(out).toMatch(/1 SEX M\n1 SOUR @S\d+@/);
    expect(out).not.toContain("1 BURI");
  });

  it("doesn't duplicate a link the main already has (even with a trailing slash)", () => {
    const main = dataset(
      wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW https://example.com/old/\n"),
    );
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW https://example.com/old\n"),
    );
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out.match(/WWW/g)).toHaveLength(1);
    expect(report.changes).toHaveLength(0);
  });

  it("writes a strict target's private flag as RESN, not the file's _PRIV", () => {
    const main = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
        "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 _PRIV Y\n",
    ));
    const compare = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESN privacy\n"));
    const strict = { standard: "5.5.1" as const, privacy: "RESN" as const };
    const out = serializeGedcom(mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr, [], strict).records);
    const janez = out.split("0 @I1@ INDI")[1]!.split("\n0 ")[0]!;
    expect(janez).toContain("1 RESN privacy");
    expect(janez).not.toContain("_PRIV");
  });

  it("writes a strict 7.0 target's FamilySearch id as EXID, not the record's _FID", () => {
    const wrap7 = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 7.0\n${body}0 TRLR\n`;
    const main = dataset(wrap7("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _FID AAAA-111\n"));
    const compare = dataset(wrap7("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _FID BBBB-222\n"));
    const { records } = mergeDecisions(main, compare, confirmed({ fsid: "both" }), NO_MATCHES, tr, [], { standard: "7.0" });
    const out = serializeGedcom(records);
    expect(out).toMatch(/1 EXID BBBB-222/);
    expect(out).not.toContain("_FID BBBB-222");
  });

  it("writes a strict 7.0 target's carried _UID as the standard UID", () => {
    const wrap7 = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 7.0\n${body}0 TRLR\n`;
    const main = dataset(wrap7("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(wrap7(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 _UID 0C4F6E2A-1B2C-4D5E-8F90-123456789ABC\n",
    ));
    const out = serializeGedcom(mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr, [], { standard: "7.0" }).records);
    expect(out).toContain("1 UID 0C4F6E2A-1B2C-4D5E-8F90-123456789ABC");
    expect(out).not.toContain("_UID");
  });

  it("writes a strict target's record link as _URL even when the main uses _WEBTAG", () => {
    const main = dataset(
      wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 _WEBTAG\n2 URL https://example.com/old\n"),
    );
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW https://example.com/new\n"),
    );
    const { records } = mergeDecisions(main, compare, confirmed({ links: "both" }), NO_MATCHES, tr, [], { standard: "5.5.1" });
    const out = serializeGedcom(records);
    expect(out).toContain("1 _URL https://example.com/new");
    expect(out).not.toContain("2 URL https://example.com/new");
  });

  it("brings a new person's record link into a strict main as _URL", () => {
    // A RootsMagic-style `1 WWW` on a person the main does not have: the new
    // person is copied as the normalized compare file holds it.
    const compareText =
      "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n" +
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
      "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 WWW https://example.com/ana\n1 FAMS @G1@\n" +
      "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n0 TRLR\n";
    for (const version of ["5.5.1", "7.0"] as const) {
      const form = version === "5.5.1" ? "2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n" : "";
      const main = dataset(`0 HEAD\n1 GEDC\n2 VERS ${version}\n${form}1 SOUR t\n0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n0 TRLR\n`);
      const profile = applyFormatOverrides(inferMainProfile(main), { standard: version });
      const { dataset: compare } = normalizeDataset(dataset(compareText), profile);
      const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr, [], { standard: version });
      expect(report.newPersons, version).toBeGreaterThan(0);
      const out = serializeGedcom(records);
      expect(out, version).toContain("1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @F1@\n1 _URL https://example.com/ana\n");
      expect(out, version).not.toContain("1 WWW");
      expect(validateConformance({ records }), version).toEqual([]);
    }
  });

  it("adds a new incoming link as a _WEBTAG block when the main uses that format", () => {
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "1 _WEBTAG\n2 NAME rojstvo\n2 URL https://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/01/\n",
      ),
    );
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW https://example.com/new\n"),
    );
    const { records, report } = mergeDecisions(main, compare, confirmed({ links: "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 _WEBTAG\n2 URL https://example.com/new");
    expect(out).not.toMatch(/^1 WWW/m);
    const change = report.changes.find((c) => c.links?.includes("https://example.com/new"));
    expect(change).toBeDefined();
    // Explicitly chosen "both" (kept alongside main's link) isn't a plain
    // incoming copy, so it should keep the normal "added" preview color.
    expect(change!.unedited).toBeFalsy();
  });

  it("adds a new incoming link as an OBJE/FILE record when the main uses that format", () => {
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 OBJE @O3@\n" +
          "0 @O3@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/01/\n1 FORM jpeg\n",
      ),
    );
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW https://example.com/new\n"),
    );
    const { records, report } = mergeDecisions(main, compare, confirmed({ links: "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 OBJE @O4@");
    expect(out).toContain("0 @O4@ OBJE\n1 FILE https://example.com/new");
    expect(out).not.toMatch(/^1 WWW/m);
    expect(report.changes.some((c) => c.links?.includes("https://example.com/new"))).toBe(true);
  });

  it("adds an incoming record-level SOUR citation the main lacks (and imports the source)", () => {
    const main = dataset(MAIN);
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 SOUR @CS9@\n2 PAGE 12\n" +
          "0 @CS9@ SOUR\n1 TITL Rodbinska kronika\n",
      ),
    );
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 SOUR @CS9@\n2 PAGE 12");
    expect(out).toContain("0 @CS9@ SOUR\n1 TITL Rodbinska kronika");
    expect(report.changes.some((c) => c.sources && c.sources.length > 0)).toBe(true);
  });

  it("attaches a same-book incoming link as a SOUR citation instead of a plain link", () => {
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE 56\n" +
          "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "1 WWW https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58\n",
      ),
    );
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).not.toMatch(/^1 WWW/m);
    // The main cites this baptism book on the birth it documents, so the new
    // page joins it there rather than hanging off the person.
    expect(out).toContain("2 SOUR @S1@\n3 PAGE 58");
    expect(out).toContain("1 FILE https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58");
    // The new page joins the existing book's SOUR rather than minting a new one.
    expect(out.match(/0 @S\d+@ SOUR/g)).toHaveLength(1);
    // Reported as the citation it became, under the birth's header.
    const cited = report.changes.find((c) => c.sources?.some((s) => s.url?.includes("pg=58")));
    expect(cited?.group).toBe("event.BIRT");
  });

  it("links the cited page's image beside the citation, where the file keeps them there", async () => {
    // This file's habit: the register page's image sits on the event next to
    // the citation of it (Add Source writes both), so a merged link must too.
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 OBJE @O1@\n2 SOUR @S1@\n3 PAGE 56\n" +
          "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "1 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58\n",
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // The page image the merge minted for page 58 is linked on the birth
    // itself — among the event's other images, as the field order wants —
    // and named the way the dialog names one.
    expect(out).toMatch(/1 BIRT\n2 DATE 1850\n2 OBJE @O1@\n2 OBJE @O2@\n2 SOUR @S1@/);
    expect(out).toContain("0 @O2@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58\n2 FORM htm\n2 TITL #58 - Krstna knjiga - Šenčur");
    // …and the site's own evidence quality, as the Add Source dialog proposes:
    // a photographed register page is primary evidence.
    expect(out).toContain("2 SOUR @S1@\n3 PAGE 58\n3 QUAY 3");
  });

  it("leaves the page image under the source alone in a file that keeps them there", () => {
    // Same merge, in a file whose citations carry no page image: nothing is
    // linked beside the citation, only the source gains the page.
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE 56\n" +
          "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "1 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58\n",
      ),
    );
    const out = serializeGedcom(mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr).records);
    expect(out).toContain("2 SOUR @S1@\n3 PAGE 58");
    expect(out).not.toMatch(/2 OBJE @O2@\n2 SOUR @S1@/);
    // The source itself still holds the new page.
    expect(out).toContain("0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n1 OBJE @O2@");
  });

  it("names a source it mints for an incoming link from the book's own page, once read", async () => {
    const bookUrl = "https://data.matricula-online.eu/sl/slovenia/ljubljana/vodice/04406/";
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1891\n"));
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 WWW " + bookUrl + "?pg=12\n"),
    );

    // Nothing read yet: the source is named from the address alone, and the
    // book is reported for the save to read.
    const offline = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    expect(serializeGedcom(offline.records)).toContain("1 TITL Matricula 04406 | Vodice");
    expect(offline.pendingSourceLookups).toEqual([bookUrl]);

    // Read the book's page, then merge again — the same link now mints the
    // source the Add Source dialog would have written for a pasted link.
    const read = await readBookPages(offline.pendingSourceLookups, async () =>
      "<html><head><title>Krstna knjiga / Taufbuch - 04406 | Vodice | Nadškofijski arhiv Ljubljana | Slovenia | Matricula Online</title></head><body></body></html>",
    );
    expect(read).toBe(1);
    const online = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(online.records);
    expect(out).toContain("1 TITL Krstna knjiga / Taufbuch - 04406 | Vodice");
    // A file with no vendor source fields of its own gets the standard's
    // place for the agency.
    expect(out).toContain("1 DATA\n2 AGNC Nadškofijski arhiv Ljubljana");
    // The book has been read; nothing is left for the save to ask about.
    expect(online.pendingSourceLookups).toEqual([]);
    // A baptism book's citation lands on the birth it documents.
    expect(out).toMatch(/1 BIRT\n2 DATE 1891\n2 SOUR @S1@/);
  });

  it("says on the source's own card which page it gained", () => {
    // The merge adds the cited page's image to a book the file already keeps.
    // Without a line of its own, the source card in the save preview could
    // only say the record is "saved differently than it was loaded".
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE 56\n" +
          "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "1 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58\n",
      ),
    );
    const { report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    expect(report.recordKinds["@S1@"]).toBe("record");
    expect(report.recordLabels["@S1@"]).toBe("Krstna knjiga - Šenčur");
    const page = report.changes.find((c) => c.recordId === "@S1@");
    expect(page?.links).toEqual(["https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58"]);
    expect(page?.to).toBe("#58 - Krstna knjiga - Šenčur");
  });

  it("two people bringing the same new page in one merge share the OBJE the first one minted", () => {
    // The cached source lookup must see the page OBJE created moments earlier
    // in the same merge — a stale lookup would mint a duplicate OBJE for the
    // second person's copy of the same link.
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n" +
          "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n",
      ),
    );
    // Twins on one register page: both compare records link the same new
    // page (in different UI languages), each merged onto its own main person.
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
          "1 WWW https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58\n" +
          "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n" +
          "1 WWW https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58\n",
      ),
    );
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { links: "both" } }],
      [decisionKey("individual", "@I2@", "@P2@"), { status: "confirmed", fields: { links: "both" } }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // Both people gained a citation of the one book…
    expect(out.match(/1 SOUR @S1@\n2 PAGE 58/g)).toHaveLength(2);
    // …and exactly one OBJE record holds the new page.
    expect(out.match(/0 @S\d+@ SOUR/g)).toHaveLength(1);
    expect(out.match(/1 FILE [^\n]*pg=58/g)).toHaveLength(1);
  });

  it("links the incoming file's own record of a new page instead of minting a second one", () => {
    // The incoming file keeps page 58 as a media record of its own, beside the
    // citation and under its copy of the book. Citing it on a matched person
    // must bring that record across once — not mint "#58 - …" for the citation
    // and import the incoming record for the event's image as well.
    const title = "Krstna knjiga - Šenčur";
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 OBJE @O1@\n2 SOUR @S1@\n3 PAGE 56\n" +
          `0 @S1@ SOUR\n1 TITL ${title}\n1 OBJE @O1@\n` +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 OBJE @O1@\n2 SOUR @S1@\n3 PAGE 56\n" +
          "1 CHR\n2 DATE 1850\n2 OBJE @O9@\n2 SOUR @S1@\n3 PAGE 58\n3 QUAY 3\n3 OBJE @O9@\n" +
          `0 @S1@ SOUR\n1 TITL ${title}\n1 OBJE @O1@\n1 OBJE @O9@\n` +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n" +
          "0 @O9@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58\n2 FORM url\n2 TITL #058 - Krstna knjiga - Šenčur | Matricula Online\n",
      ),
    );
    const out = serializeGedcom(mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr).records);
    // One media record holds page 58: the incoming file's, with its own title…
    expect(out.match(/1 FILE [^\n]*pg=58/g)).toHaveLength(1);
    const obje = out.match(/0 (@[^@]+@) OBJE\n1 FILE [^\n]*pg=58\n2 FORM url\n2 TITL #058 - Krstna knjiga - Šenčur \| Matricula Online/);
    expect(obje).not.toBeNull();
    const xref = obje![1];
    // …linked once beside the new citation and kept under the main's book.
    expect(out).toContain(`1 CHR\n2 DATE 1850\n2 OBJE ${xref}\n2 SOUR @S1@\n3 PAGE 58`);
    expect(out.match(new RegExp(`2 OBJE ${xref}`, "g"))).toHaveLength(1);
    expect(out).toContain(`0 @S1@ SOUR\n1 TITL ${title}\n1 OBJE @O1@\n1 OBJE ${xref}`);
    expect(out.match(/0 @S\d+@ SOUR/g)).toHaveLength(1);
  });

  it("does not link another page's image beside a citation of a page the book has no image of", () => {
    // The incoming copy of the book keeps only page 56; a citation of page 58
    // must not arrive with page 56's image beside it.
    const book = "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
      "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n";
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 OBJE @O1@\n2 SOUR @S1@\n3 PAGE 56\n" + book));
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 OBJE @O1@\n2 SOUR @S1@\n3 PAGE 56\n1 CHR\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE 58\n" + book),
    );
    const out = serializeGedcom(mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr).records);
    expect(out).toContain("1 CHR\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE 58");
    expect(out).not.toMatch(/1 CHR\n(?:[2-9] .*\n)*?2 OBJE @O1@/);
  });

});

describe("mergeDecisions — SOUR/REPO import", () => {
  // Compare has a source record and an individual citing it.
  // @P1@ must carry 1 FAMS @PF@ so applyIndividualFamilies processes the family.
  const compareWithSour = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
      "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1925\n1 SOUR @CS1@\n2 PAGE Birth register p.42\n1 FAMC @PF@\n" +
      "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n" +
      "0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 AUTH Župnija Kranj\n",
  );
  const mainFamily = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @F1@ FAM\n1 HUSB @I1@\n",
  );

  it("imports the SOUR record when a new child referencing it is added", () => {
    const main = dataset(mainFamily);
    const compare = dataset(compareWithSour);
    const matches = {
      individuals: [{ mainId: "@I1@", compareId: "@P1@" }],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    // The new child carries a SOUR citation; the referenced SOUR record must
    // appear in the merged output.
    expect(out).toContain("1 SOUR @CS1@");
    expect(out).toContain("0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj");
  });

  it("does not import a media record that names no file, nor keep links to it", () => {
    const compare = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1925\n2 OBJE @M2@\n2 SOUR @CS1@\n3 PAGE 190\n3 OBJE @M1@\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n" +
        "0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n" +
        "0 @M1@ OBJE\n1 FILE\n2 TITL #190 - Births\n" +
        "0 @M2@ OBJE\n1 FILE https://www.familysearch.org/ark:/61903/3:1:939V-5RTW-6\n",
    ));
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const out = serializeGedcom(mergeDecisions(dataset(mainFamily), compare, decisions, matches, tr).records);
    expect(out).not.toContain("@M1@");
    expect(out).toContain("2 SOUR @CS1@\n3 PAGE 190\n");
    expect(out).toContain("0 @M2@ OBJE\n1 FILE https://www.familysearch.org/ark:/61903/3:1:939V-5RTW-6");
  });

  it("handles an xref collision: imports the compare SOUR under a fresh xref", () => {
    // Main already has @CS1@ pointing to a different source.
    const mainWithClash = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n" +
        "0 @CS1@ SOUR\n1 TITL Župnijska matica — Domžale\n",
    );
    const main = dataset(mainWithClash);
    const compare = dataset(compareWithSour);
    const matches = {
      individuals: [{ mainId: "@I1@", compareId: "@P1@" }],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    // Main's @CS1@ must be preserved unchanged.
    expect(out).toContain("0 @CS1@ SOUR\n1 TITL Župnijska matica — Domžale");
    // Compare's source ("Matična knjiga rojstev Kranj") must also appear, but
    // under a different xref since @CS1@ was already taken.
    expect(out).toContain("1 TITL Matična knjiga rojstev Kranj");
    // The new child's citation must point to the remapped xref (not @CS1@).
    const newChildMatch = out.match(/0 @I\d+@ INDI\n1 NAME Tone \/Novak\//);
    expect(newChildMatch).not.toBeNull();
    // Extract the citation xref from the new child's record.
    const childSection = out.slice(out.indexOf(newChildMatch![0]));
    const sourXref = childSection.match(/1 SOUR (@[^@]+@)/)?.[1];
    expect(sourXref).toBeDefined();
    expect(sourXref).not.toBe("@CS1@"); // must have been remapped
    // That remapped xref must correspond to the compare source.
    expect(out).toContain(`0 ${sourXref} SOUR\n1 TITL Matična knjiga rojstev Kranj`);
  });

  it("reuses an existing main SOUR for a compare source with the same content under a different xref", () => {
    // Main already cites this exact register, just under a different xref.
    const mainWithSameSource = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n" +
        "0 @S9@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 AUTH Župnija Kranj\n",
    );
    const main = dataset(mainWithSameSource);
    const compare = dataset(compareWithSour); // compare's @CS1@ has the same TITL/AUTH
    const matches = {
      individuals: [{ mainId: "@I1@", compareId: "@P1@" }],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    // No new SOUR record was minted — the import reused main's existing @S9@.
    expect(out.match(/0 @[^@]+@ SOUR/g)).toHaveLength(1);
    expect(out).toContain("1 SOUR @S9@");
  });

  it("reuses the main SOUR when the two copies differ only in their CHAN stamps", () => {
    // The app itself re-stamps a shared record's CHAN on save, so after one
    // merge+save the main's copy always disagrees with the compare's in
    // bookkeeping — a second merge of the same file must still reuse it,
    // not import the source again.
    const mainWithSameSource = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n" +
        "0 @S9@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 AUTH Župnija Kranj\n1 CHAN\n2 DATE 15 AUG 2026\n3 TIME 10:15:00\n",
    );
    const compareStamped = wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 SOUR @CS1@\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n" +
        "0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 AUTH Župnija Kranj\n1 CHAN\n2 DATE 1 JAN 2020\n",
    );
    const main = dataset(mainWithSameSource);
    const compare = dataset(compareStamped);
    const matches = {
      individuals: [{ mainId: "@I1@", compareId: "@P1@" }],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    expect(out.match(/0 @[^@]+@ SOUR/g)).toHaveLength(1);
    expect(out).toContain("1 SOUR @S9@");
  });

  it("imports a same-titled source as its own record when the call numbers differ", () => {
    // Same collection title on the same repository, different film: the
    // REPO > CALN is the identity that keeps the two registers apart.
    const mainWithFilm = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n" +
        "0 @S9@ SOUR\n1 TITL Slovenia Church Books - FamilySearch\n1 REPO @R1@\n2 CALN 007548250\n" +
        "0 @R1@ REPO\n1 NAME FamilySearch.org - Slovenia\n",
    );
    const compareOtherFilm = wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 SOUR @CS1@\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n" +
        "0 @CS1@ SOUR\n1 TITL Slovenia Church Books - FamilySearch\n1 REPO @CR1@\n2 CALN 004520\n" +
        "0 @CR1@ REPO\n1 NAME FamilySearch.org - Slovenia\n",
    );
    const main = dataset(mainWithFilm);
    const compare = dataset(compareOtherFilm);
    const matches = {
      individuals: [{ mainId: "@I1@", compareId: "@P1@" }],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    // Both films exist as their own SOUR records…
    expect(out.match(/0 @[^@]+@ SOUR/g)).toHaveLength(2);
    expect(out).toContain("2 CALN 007548250");
    expect(out).toContain("2 CALN 004520");
    // …while the repository itself (same name) is reused, not duplicated.
    expect(out.match(/0 @[^@]+@ REPO/g)).toHaveLength(1);
  });

  it("a content-matched compare source brings the page images its citations name", () => {
    // Main already describes this register (so the compare record is reused,
    // not imported) — but only the compare file holds the page image the new
    // child's citation names. The page OBJE must come across with it.
    const mainWithSameSource = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n" +
        "0 @S9@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 AUTH Župnija Kranj\n",
    );
    const compareWithPageObje = wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 SOUR @CS1@\n2 PAGE 42\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n" +
        "0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 AUTH Župnija Kranj\n1 OBJE @CO1@\n" +
        "0 @CO1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/x/04120/?pg=42\n",
    );
    const main = dataset(mainWithSameSource);
    const compare = dataset(compareWithPageObje);
    const matches = {
      individuals: [{ mainId: "@I1@", compareId: "@P1@" }],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    // The source was reused, not duplicated…
    expect(out.match(/0 @[^@]+@ SOUR/g)).toHaveLength(1);
    expect(out).toContain("1 SOUR @S9@\n2 PAGE 42");
    // …and the cited page's image rode along onto the reused record.
    expect(out).toContain("0 @S9@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 AUTH Župnija Kranj\n1 OBJE @CO1@");
    expect(out).toContain("0 @CO1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/x/04120/?pg=42");
  });

  it("transitively imports a REPO referenced by an imported SOUR", () => {
    const compareWithRepo = wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 SOUR @CS1@\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n" +
        "0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 REPO @CR1@\n" +
        "0 @CR1@ REPO\n1 NAME Nadškofijski arhiv Ljubljana\n",
    );
    const main = dataset(mainFamily);
    const compare = dataset(compareWithRepo);
    const matches = {
      individuals: [{ mainId: "@I1@", compareId: "@P1@" }],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 REPO @CR1@");
    expect(out).toContain("0 @CR1@ REPO\n1 NAME Nadškofijski arhiv Ljubljana");
  });

  it("imports a 7.0 shared note (SNOTE) under a fresh xref when the main uses that xref for another note", () => {
    const wrap7 = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 7.0\n${body}0 TRLR\n`;
    const main = dataset(wrap7(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n" +
        "0 @N1@ SNOTE Main's unrelated note\n",
    ));
    const compare = dataset(wrap7(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 SNOTE @N1@\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n" +
        "0 @N1@ SNOTE Tone emigrated to Argentina\n",
    ));
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("0 @N1@ SNOTE Main's unrelated note");
    const child = records.find((r) => r.tag === "INDI" && r.children.some((c) => c.tag === "NAME" && c.value === "Tone /Novak/"))!;
    const ptr = child.children.find((c) => c.tag === "SNOTE")?.value;
    expect(ptr).toBeDefined();
    expect(ptr).not.toBe("@N1@");
    expect(out).toContain(`0 ${ptr} SNOTE Tone emigrated to Argentina`);
  });
});

describe("mergeDecisions — custom tag detection", () => {
  it("records a non-standard tag copied in with an imported SOUR record, keyed by tag name", () => {
    const compareWithSour = wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 SOUR @CS1@\n1 FAMC @PF@\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n" +
        "0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 _ITALIC Y\n",
    );
    const mainFamily = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n0 @F1@ FAM\n1 HUSB @I1@\n",
    );
    const main = dataset(mainFamily);
    const compare = dataset(compareWithSour);
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    expect(Object.keys(report.customTags)).toEqual(["_ITALIC"]);
    expect(report.customTags["_ITALIC"]).toHaveLength(1);

    // Simulates the save preview: unchecking "_ITALIC" strips it before download.
    for (const { parent, node } of report.customTags["_ITALIC"]) {
      parent.children = parent.children.filter((c) => c !== node);
    }
    const out = serializeGedcom(records);
    expect(out).toContain("1 TITL Matična knjiga rojstev Kranj");
    expect(out).not.toContain("_ITALIC");
  });

  it("does not flag a custom tag that already existed in the main file", () => {
    // @CS1@ is already present in main (with _ITALIC); the merge only adds
    // a citation pointer to it, so its pre-existing _ITALIC isn't "copied in".
    const mainWithSour = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 SOUR @CS1@\n" +
        "0 @CS1@ SOUR\n1 TITL Matična knjiga rojstev Kranj\n1 _ITALIC Y\n",
    );
    const compareWithBirt = wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n",
    );
    const main = dataset(mainWithSour);
    const compare = dataset(compareWithBirt);
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "BIRT.place": "incoming" } }],
    ]);
    const { report } = mergeDecisions(main, compare, decisions, matches, tr);
    expect(report.customTags).toEqual({});
  });
});

describe("mergeDecisions — event source citations", () => {
  // Main's BIRT has no citation; incoming's does.
  const mainNoSour = wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n");
  const compareWithSour = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR Birth register p.42\n",
  );

  it("fills in a missing citation by default", () => {
    const main = dataset(mainNoSour);
    const compare = dataset(compareWithSour);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 BIRT\n2 DATE 1850\n2 SOUR Birth register p.42");
  });

  it("leaves a conflicting citation on main unless explicitly chosen", () => {
    const mainWithOwnSour = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR Krstna knjiga\n",
    );
    const main = dataset(mainWithOwnSour);
    const compare = dataset(compareWithSour);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 SOUR Krstna knjiga");
    expect(out).not.toContain("Birth register p.42");
  });

  it("replaces main's citation when incoming is chosen", () => {
    const mainWithOwnSour = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR Krstna knjiga\n",
    );
    const main = dataset(mainWithOwnSour);
    const compare = dataset(compareWithSour);
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "incoming" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 SOUR Birth register p.42");
    expect(out).not.toContain("Krstna knjiga");
  });

  it("keeps both citations when both is chosen", () => {
    const mainWithOwnSour = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR Krstna knjiga\n",
    );
    const main = dataset(mainWithOwnSour);
    const compare = dataset(compareWithSour);
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 SOUR Krstna knjiga");
    expect(out).toContain("2 SOUR Birth register p.42");
  });

  // An event's own plain link (not a SOUR citation) rides along on the same
  // ".sources" row/decision as the citations, shown as an icon next to them.
  const compareWithLink = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 WWW https://example.com/birth\n",
  );

  it("adds a missing event link by default", () => {
    const main = dataset(mainNoSour);
    const compare = dataset(compareWithLink);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 BIRT\n2 DATE 1850\n2 WWW https://example.com/birth");
  });

  it("leaves main's own event link alone unless explicitly chosen", () => {
    const mainWithOwnLink = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 WWW https://example.com/old\n",
    );
    const main = dataset(mainWithOwnLink);
    const compare = dataset(compareWithLink);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 WWW https://example.com/old");
    expect(out).not.toContain("https://example.com/birth");
  });

  it("keeps both event links when both is chosen", () => {
    const mainWithOwnLink = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 WWW https://example.com/old\n",
    );
    const main = dataset(mainWithOwnLink);
    const compare = dataset(compareWithLink);
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 WWW https://example.com/old");
    expect(out).toContain("2 WWW https://example.com/birth");
  });

  it("doesn't duplicate an incoming event link the main already has", () => {
    const mainWithSameLink = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 WWW https://example.com/birth\n",
    );
    const main = dataset(mainWithSameLink);
    const compare = dataset(compareWithLink);
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out.match(/2 WWW/g)).toHaveLength(1);
  });

  it("attaches a same-book event link as a SOUR citation instead of a plain link (e.g. a marriage record's Matricula link)", () => {
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
          "0 @F1@ FAM\n1 HUSB @I1@\n1 MARR\n2 DATE 1900\n2 SOUR @S1@\n3 PAGE 56\n" +
          "0 @S1@ SOUR\n1 TITL Poročna knjiga - Šenčur\n1 OBJE @O1@\n" +
          "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 MARR\n2 DATE 1900\n" +
          "2 WWW https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58\n",
      ),
    );
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@G1@.MARR.sources": "both" } }],
    ]);
    const { records } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    expect(out).not.toMatch(/^2 WWW/m);
    expect(out).toContain("2 SOUR @S1@\n3 PAGE 58");
    expect(out).toContain("1 FILE https://data.matricula-online.eu/de/slovenia/ljubljana/sencur/03173/?pg=58");
    expect(out.match(/0 @S\d+@ SOUR/g)).toHaveLength(1);
  });

  // The incoming family's own record-level links and citations used to be
  // dropped: the review had no row for them, so nothing was ever written.
  const MARR_BOOK = "https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03180";
  const mainWithMarriageBook = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @F1@ FAM\n1 HUSB @I1@\n1 MARR\n2 DATE 1900\n" +
      "0 @S5@ SOUR\n1 TITL Poročna knjiga - Šenčur\n1 OBJE @O5@\n" +
      "0 @O5@ OBJE\n1 FILE " + MARR_BOOK + "/?pg=3\n",
  );
  const compareFamLink = (line: string) =>
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 MARR\n2 DATE 1900\n" + line,
    );
  const famMatches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
  const confirmedFam = (fields: Record<string, "main" | "incoming" | "both"> = {}) =>
    new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields }],
    ]);

  it("cites a link the incoming family keeps on the record on the couple's marriage", () => {
    const main = dataset(mainWithMarriageBook);
    const compare = dataset(compareFamLink("1 WWW " + MARR_BOOK + "/?pg=11\n"));
    const { records } = mergeDecisions(main, compare, confirmedFam(), famMatches, tr);
    const out = serializeGedcom(records);
    // The marriage register documents the marriage, so its page is cited
    // there — not left hanging off the family record as a bare address.
    expect(out).toContain("1 MARR\n2 DATE 1900\n2 SOUR @S5@\n3 PAGE 11");
    expect(out).not.toMatch(/^1 WWW/m);
    expect(out.match(/0 @S\d+@ SOUR/g)).toHaveLength(1);
  });

  it("keeps a link the incoming family's register cannot place on the family record", () => {
    const main = dataset(mainWithMarriageBook);
    const compare = dataset(compareFamLink("1 WWW https://example.com/couple\n"));
    const { records } = mergeDecisions(main, compare, confirmedFam(), famMatches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 _URL https://example.com/couple");
  });

  it("takes the incoming family's own record-level citation", () => {
    const main = dataset(mainWithMarriageBook);
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 MARR\n2 DATE 1900\n1 SOUR @CS1@\n2 PAGE 11\n" +
          "0 @CS1@ SOUR\n1 TITL Poročna knjiga - Šenčur\n",
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmedFam(), famMatches, tr);
    const out = serializeGedcom(records);
    // The compare source names a book the main already keeps, so the citation
    // lands on the main's own SOUR rather than importing a second copy.
    expect(out).toMatch(/0 @F1@ FAM\n(.|\n)*1 SOUR @S5@\n2 PAGE 11/);
    expect(out.match(/0 @S\d+@ SOUR/g)).toHaveLength(1);
  });
});

describe("mergeDecisions — multi-instance events pair main/incoming by their own array position", () => {
  // Two RESI events each side, deliberately listed in reversed chronological
  // order on the incoming side so the best-scoring (date+place) pairing is
  // {mainIdx:0,compareIdx:1} and {mainIdx:1,compareIdx:0} — i.e. for at
  // least one pair, mainIdx and compareIdx differ. A row's incoming side
  // must be read from `compareIdx`, not from whatever sequential "keyIdx"
  // happens to label the row, or it ends up reading the *other* incoming event.
  const mainTwoResi = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
      "1 RESI\n2 DATE 1990\n2 PLAC Kranj\n2 AGNC Agency-Kranj\n" +
      "1 RESI\n2 DATE 2000\n2 PLAC Ljubljana\n2 AGNC Agency-Ljubljana\n",
  );
  const compareTwoResiReversed = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
      "1 RESI\n2 DATE 2000\n2 PLAC Ljubljana\n2 AGNC Agency-Ljubljana-incoming\n" +
      "1 RESI\n2 DATE 1990\n2 PLAC Kranj\n2 AGNC Agency-Kranj-incoming\n",
  );

  it("applies each pair's own incoming agency, not a value crossed over from the other pair", () => {
    const main = dataset(mainTwoResi);
    const compare = dataset(compareTwoResiReversed);
    const { records } = mergeDecisions(
      main,
      compare,
      confirmed({ "RESI.0.agency": "incoming", "RESI.1.agency": "incoming" }),
      NO_MATCHES,
      tr,
    );
    const out = serializeGedcom(records);
    expect(out).toContain("1 RESI\n2 DATE 1990\n2 PLAC Kranj\n2 AGNC Agency-Kranj-incoming");
    expect(out).toContain("1 RESI\n2 DATE 2000\n2 PLAC Ljubljana\n2 AGNC Agency-Ljubljana-incoming");
  });

  // An incoming-only third RESI (no main counterpart at all) must still get
  // every one of its fields combined onto one new node, not scattered across
  // several — exercising the mainIdx===-1 "create once, reuse" path.
  const compareThreeResi = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
      "1 RESI\n2 DATE 2000\n2 PLAC Ljubljana\n2 AGNC Agency-Ljubljana-incoming\n" +
      "1 RESI\n2 DATE 1990\n2 PLAC Kranj\n2 AGNC Agency-Kranj-incoming\n" +
      "1 RESI\n2 DATE 1985\n2 PLAC Maribor\n2 ADDR Glavni trg 1\n2 AGNC Agency-Maribor-incoming\n",
  );

  it("combines a brand-new incoming-only event's fields onto a single node", () => {
    const main = dataset(mainTwoResi);
    const compare = dataset(compareThreeResi);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 PLAC Maribor");
    expect(out).toContain("2 ADDR Glavni trg 1");
    expect(out).toContain("2 AGNC Agency-Maribor-incoming");
    // All three landed on one event, not split across separate ones.
    const maribor = out.split("1 RESI").find((block) => block.includes("Maribor"))!;
    expect(maribor).toContain("Glavni trg 1");
    expect(maribor).toContain("Agency-Maribor-incoming");
    expect(out.match(/1 RESI/g)).toHaveLength(3); // 2 main + 1 new, none duplicated
  });
});

describe("mergeDecisions — preview groups a new event's sub-field changes into one line", () => {
  // Main has no OCCU at all; incoming adds one with both a value and a date.
  // Before the fix, applyRows pushed one FieldChange per sub-field ("Date",
  // "Occupation") under the same group, so the preview showed two lines under
  // one header instead of a single "Occupation: + value · date" line.
  const mainNoOccu = wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n");
  const compareNewOccu = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 OCCU šivilja v pokoju\n2 DATE 1998\n",
  );

  it("combines the new event's date+value into a single FieldChange row", () => {
    const main = dataset(mainNoOccu);
    const compare = dataset(compareNewOccu);
    const { report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const occuChanges = report.changes.filter((c) => c.group === "event.OCCU");
    expect(occuChanges).toHaveLength(1);
    expect(occuChanges[0].to).toBe("šivilja v pokoju · 1998");
    // Default-filled from incoming (main had nothing to begin with), not
    // something the user typed or combined — preview should color it as such.
    expect(occuChanges[0].unedited).toBe(true);
  });
});

describe("mergeDecisions — both occupations kept", () => {
  // One undated occupation on each side pairs as one event, yet a kajžar who
  // later worked on the railway had both: "both" on the value keeps the
  // main's event untouched and adds the incoming one, all of it, beside it.
  const main = wrap("0 @I1@ INDI\n1 NAME Jožef /Bernard/\n1 SEX M\n1 OCCU delavec na železnici\n2 PLAC Kranj\n");
  const compare = wrap(
    "0 @P1@ INDI\n1 NAME Jožef /Bernard/\n1 SEX M\n1 OCCU kajžar\n2 PLAC Kranj\n2 NOTE Stražišče\n",
  );

  it("adds the incoming occupation as an event of its own", () => {
    const { records, report } = mergeDecisions(dataset(main), dataset(compare), confirmed({ "OCCU.value": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 OCCU delavec na železnici\n2 PLAC Kranj\n1 OCCU kajžar\n2 PLAC Kranj\n2 NOTE Stražišče\n");
    const occu = report.changes.filter((c) => c.group === "event.OCCU");
    expect(occu).toHaveLength(1);
    expect(occu[0].action).toBe("both");
  });

  it("still replaces the value on Incoming", () => {
    const { records } = mergeDecisions(dataset(main), dataset(compare), confirmed({ "OCCU.value": "incoming" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out.match(/1 OCCU/g)).toHaveLength(1);
    expect(out).toContain("1 OCCU kajžar");
  });

  it("writes a file valid in strict 5.5.1 and 7.0", () => {
    for (const vers of ["5.5.1", "7.0"]) {
      const text = (s: string) => s.replace("2 VERS 5.5.1", `2 VERS ${vers}`);
      const { records } = mergeDecisions(dataset(text(main)), dataset(text(compare)), confirmed({ "OCCU.value": "both" }), NO_MATCHES, tr);
      const before = validateConformance(dataset(text(main))).length;
      expect(validateConformance(dataset(serializeGedcom(records))).length, vers).toBe(before);
    }
  });
});

describe("mergeDecisions — rejectedEvents keeps a deleted main event from being re-added from incoming", () => {
  // Main and incoming both originally had this OCCU (an "agree" pair, so it
  // never showed as a merge suggestion) — then the user deleted main's copy.
  // Without an explicit rejection, the now-unmatched incoming copy looks like
  // ordinary new data and gets filled back in.
  const mainNoOccu = wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n");
  const compareWithOccu = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
      "1 OCCU VP Technology\n2 DATE FROM 2011 TO 2018\n",
  );

  it("re-adds the incoming event by default (no rejection recorded)", () => {
    const main = dataset(mainNoOccu);
    const compare = dataset(compareWithOccu);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 OCCU VP Technology");
  });

  it("never re-adds it once the incoming event is recorded as rejected", () => {
    const main = dataset(mainNoOccu);
    const compare = dataset(compareWithOccu);
    const decisions = confirmed();
    decisions.set(decisionKey("individual", "@I1@", "@P1@"), {
      status: "confirmed",
      fields: {},
      rejectedEvents: ["OCCU:0"],
    });
    const { records } = mergeDecisions(main, compare, decisions, NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).not.toContain("OCCU");
  });
});

describe("mergeDecisions — new sub-fields land before trailing CHAN/CREA", () => {
  // Main's RESI already has its own CHAN/CREA audit timestamps, typical of
  // exports from RootsMagic/Family Historian/etc. The incoming side adds an
  // ADDR that main is missing.
  const mainWithAudit = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
      "1 RESI\n2 DATE 1900\n2 PLAC Kranj\n2 CHAN\n3 DATE 17 NOV 2025\n2 CREA\n3 DATE 09 JUL 2025\n",
  );
  const compareWithAddr = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 DATE 1900\n2 PLAC Kranj\n2 ADDR Main St.\n",
  );

  it("inserts a new ADDR before CHAN/CREA, not after", () => {
    const main = dataset(mainWithAudit);
    const compare = dataset(compareWithAddr);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 PLAC Kranj\n2 ADDR Main St.\n2 CHAN");
    expect(out).not.toContain("2 CREA\n3 DATE 09 JUL 2025\n2 ADDR");
  });

  it("inserts a brand-new NOTE before CHAN/CREA on an event the main already has", () => {
    const main = dataset(mainWithAudit);
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 RESI\n2 DATE 1900\n2 PLAC Kranj\n2 NOTE Family home\n",
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 NOTE Family home\n2 CHAN");
    expect(out).not.toContain("2 CREA\n3 DATE 09 JUL 2025\n2 NOTE");
  });
});

describe("mergeDecisions — ASSO is not swept into event-date sorting", () => {
  // Main has an ASSO (association to another individual) sitting between
  // BIRT and DEAT, with its own DATE (a validity period, not an event date)
  // that falls outside the BIRT..DEAT range.
  const mainWithAsso = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
      "1 BIRT\n2 DATE 1850\n" +
      "1 ASSO @I2@\n2 ROLE OTHER\n2 DATE 1979\n" +
      "1 DEAT\n2 DATE 1900\n" +
      "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n",
  );
  const compareFillsBirthPlace = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n1 DEAT\n2 DATE 1900\n",
  );

  it("leaves the ASSO node in place when another field on the record changes", () => {
    const main = dataset(mainWithAsso);
    const compare = dataset(compareFillsBirthPlace);
    const before = serializeGedcom(main.records);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const after = serializeGedcom(records);

    const diff = lineDiff(before, after);
    expect(diff.added).toEqual(["2 PLAC Kranj"]);
    expect(diff.removed).toEqual([]);
    // ASSO stays between BIRT and DEAT, not pushed past DEAT by date sort.
    expect(after).toContain("1 ASSO @I2@\n2 ROLE OTHER\n2 DATE 1979\n1 DEAT");
  });
});

describe("mergeDecisions — CHAN/CREA are not swept into event-date sorting", () => {
  // Main has trailing top-level CHAN/CREA audit timestamps (last-change/
  // creation dates, typical of MyHeritage/Gramps exports) with CHAN's date
  // later than CREA's. Their DATE children must not make them look like
  // datable events: that would both reorder CHAN/CREA relative to each other
  // (sorted by date) and risk sandwiching a real new event between them.
  const mainWithAudit = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
      "1 CHAN\n2 DATE 17 NOV 2025\n1 CREA\n2 DATE 09 JUL 2025\n",
  );
  const compareAddsResi = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
      "1 RESI\n2 DATE 1900\n2 PLAC Kranj\n",
  );

  it("keeps CHAN before CREA and lands the new event before both", () => {
    const main = dataset(mainWithAudit);
    const compare = dataset(compareAddsResi);
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 RESI\n2 DATE 1900\n2 PLAC Kranj\n1 CHAN\n2 DATE 17 NOV 2025\n1 CREA\n2 DATE 09 JUL 2025\n");
  });
});

describe("materializeEventSources", () => {
  // Mirrors Edit mode: a direct field edit on an "extra" incoming-only BAPM
  // row materializes a bare main event node (date/place only, no SOUR yet)
  // — see EditView's `setEventField` call for an "extra" row.
  const compareWithSour = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
      "1 BAPM\n2 DATE 1850\n2 PLAC Kranj\n2 SOUR @CS1@\n2 PAGE 12\n" +
      "0 @CS1@ SOUR\n1 TITL Matična knjiga krstov Kranj\n",
  );
  const main = wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n");

  it("copies the incoming event's SOUR citation onto the new main event and imports the cited SOUR record", () => {
    const mainDs = dataset(main);
    const compareDs = dataset(compareWithSour);
    const eventNode: GedNode = { level: 1, tag: "BAPM", children: [{ level: 2, tag: "DATE", value: "1850", children: [] }] };
    // Mirrors `setEventField` inserting the new event into the live main record.
    mainDs.records.find((r) => r.xref === "@I1@")!.children.push(eventNode);
    const incomingEvent = compareDs.individuals.get("@P1@")!.raw.children.find((c) => c.tag === "BAPM")!;

    const imported = materializeEventSources(mainDs, compareDs, eventNode, incomingEvent);

    expect(eventNode.children.some((c) => c.tag === "SOUR" && c.value === "@CS1@")).toBe(true);
    expect(mainDs.records.some((r) => r.tag === "SOUR" && r.xref === "@CS1@")).toBe(true);
    expect(imported).toHaveLength(1);
    expect(imported[0].xref).toBe("@CS1@");
  });

  it("remaps the cited SOUR to a fresh xref when it collides with an unrelated main record", () => {
    const mainWithClash = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n0 @CS1@ SOUR\n1 TITL Unrelated source\n",
    );
    const mainDs = dataset(mainWithClash);
    const compareDs = dataset(compareWithSour);
    const eventNode: GedNode = { level: 1, tag: "BAPM", children: [] };
    mainDs.records.find((r) => r.xref === "@I1@")!.children.push(eventNode);
    const incomingEvent = compareDs.individuals.get("@P1@")!.raw.children.find((c) => c.tag === "BAPM")!;

    const imported = materializeEventSources(mainDs, compareDs, eventNode, incomingEvent);

    const citation = eventNode.children.find((c) => c.tag === "SOUR");
    expect(citation?.value).not.toBe("@CS1@");
    expect(imported).toHaveLength(1);
    expect(imported[0].xref).toBe(citation?.value);
    expect(imported[0].children.some((c) => c.tag === "TITL" && c.value === "Matična knjiga krstov Kranj")).toBe(true);
    // Main's own unrelated @CS1@ stays untouched.
    expect(mainDs.records.find((r) => r.xref === "@CS1@")?.children[0]?.value).toBe("Unrelated source");
  });

  it("returns an empty array and does nothing when the incoming event has nothing to cite", () => {
    const mainDs = dataset(main);
    const compareDs = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BAPM\n2 DATE 1850\n"));
    const eventNode: GedNode = { level: 1, tag: "BAPM", children: [] };
    const incomingEvent = compareDs.individuals.get("@P1@")!.raw.children.find((c) => c.tag === "BAPM")!;

    const imported = materializeEventSources(mainDs, compareDs, eventNode, incomingEvent);

    expect(imported).toEqual([]);
    expect(eventNode.children).toEqual([]);
  });

  it("brings the event's own link across as the source it would have become", () => {
    // Correcting the place of a burial the merge suggested materializes the
    // event and takes it out of the merge for good — so a cemetery link
    // attached to it has this one chance to arrive, or it is lost with it.
    const grave = "https://en.geneanet.org/cemetery/view/10429838";
    const mainDs = dataset(main);
    const compareDs = dataset(wrap(
      `0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BURI\n2 PLAC Kranj\n2 WWW ${grave}\n`,
    ));
    const eventNode: GedNode = { level: 1, tag: "BURI", children: [{ level: 2, tag: "PLAC", value: "Zgornje Bitnje", children: [] }] };
    mainDs.records.find((r) => r.xref === "@I1@")!.children.push(eventNode);
    const incomingEvent = compareDs.individuals.get("@P1@")!.raw.children.find((c) => c.tag === "BURI")!;

    const imported = materializeEventSources(mainDs, compareDs, eventNode, incomingEvent, {
      linkFormat: "WWW",
      pageMedia: "source",
      citationPage: "number",
    });

    // A citation of a minted source, not a bare link left on the event.
    const citation = eventNode.children.find((c) => c.tag === "SOUR");
    expect(citation?.value).toMatch(/^@S\d+@$/);
    expect(eventNode.children.some((c) => c.tag === "WWW")).toBe(false);
    const source = mainDs.records.find((r) => r.xref === citation!.value);
    expect(source?.children.some((c) => c.tag === "TITL" && /Geneanet/.test(c.value ?? ""))).toBe(true);
    // Every record it minted comes back, or undo would leave them behind.
    expect(imported.map((r) => r.xref)).toContain(citation!.value);
  });
});

describe("mergeDecisions — confirm without changes is a no-op", () => {
  it("does not reorder out-of-canonical-order events when nothing was applied", () => {
    // DEAT before BIRT in the source: a confirmed match that takes no fields
    // must leave the record byte-identical, not silently canonicalize it.
    const text = wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 DEAT\n2 DATE 1910\n1 BIRT\n2 DATE 1850\n",
    );
    const main = dataset(text);
    const compare = dataset(text.replace(/@I1@/g, "@P1@"));
    const { records, report } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    expect(report.changes).toHaveLength(0);
    expect(serializeGedcom(records)).toBe(text);
  });
});

describe("mergeDecisions — pointers on a newly added person", () => {
  // Main @I1@ matches compare @P1@; taking the partner brings in @P2@, who
  // carries pointer-valued tags into the compare file's xref namespace.
  const mainBase =
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
    "0 @I9@ INDI\n1 NAME Franc /Zupan/\n1 SEX M\n";
  const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
  const takePartner = () =>
    new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@PF@.partner": "incoming" } }],
    ]);
  const compareWith = (spouseExtras: string, records = "") =>
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF@\n" +
        `0 @P2@ INDI\n1 NAME Marija /Kovač/\n1 SEX F\n1 FAMS @PF@\n${spouseExtras}` +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n" +
        records,
    );

  it("remaps a colliding NOTE pointer and imports the compare note record", () => {
    // Main's @N1@ is an unrelated note; the new person must not point at it.
    const main = dataset(wrap(mainBase + "0 @N1@ NOTE Main note about someone else\n"));
    const compare = dataset(
      compareWith("1 NOTE @N1@\n", "0 @N1@ NOTE Compare note about Marija\n"),
    );
    const { records } = mergeDecisions(main, compare, takePartner(), matches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("0 @N1@ NOTE Main note about someone else"); // untouched
    const noteXref = out.match(/1 NAME Marija \/Kovač\/[\s\S]*?1 NOTE (@[^@]+@)/)?.[1];
    expect(noteXref).toBeDefined();
    expect(noteXref).not.toBe("@N1@");
    expect(out).toContain(`0 ${noteXref} NOTE Compare note about Marija`);
  });

  it("reuses an existing main NOTE record with identical text", () => {
    const main = dataset(wrap(mainBase + "0 @N7@ NOTE Shared family chronicle\n"));
    const compare = dataset(
      compareWith("1 NOTE @N1@\n", "0 @N1@ NOTE Shared family chronicle\n"),
    );
    const { records } = mergeDecisions(main, compare, takePartner(), matches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 NOTE @N7@");
    expect(out.match(/0 @[^@]+@ NOTE/g)).toHaveLength(1); // no duplicate minted
  });

  it("imports the OBJE record a new person's OBJE pointer references", () => {
    const main = dataset(wrap(mainBase));
    const compare = dataset(
      compareWith("1 OBJE @O7@\n", "0 @O7@ OBJE\n1 FILE https://example.com/marija.jpg\n"),
    );
    const { records } = mergeDecisions(main, compare, takePartner(), matches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 OBJE @O7@");
    expect(out).toContain("0 @O7@ OBJE\n1 FILE https://example.com/marija.jpg");
  });

  it("strips ASSO/ALIA and nested family pointers, reporting associations as deferred", () => {
    const main = dataset(wrap(mainBase));
    const compare = dataset(
      compareWith(
        // ASSO @I9@ means the compare's own @I9@ (a different person than the
        // main's @I9@ Franc Zupan); ADOP carries an event-level FAMC.
        "1 ASSO @I9@\n2 ROLE GODP\n1 ALIA @P1@\n1 ADOP\n2 FAMC @PF@\n" +
          "0 @I9@ INDI\n1 NAME Peter /Drugi/\n1 SEX M\n",
      ),
    );
    const { records, report } = mergeDecisions(main, compare, takePartner(), matches, tr);
    const out = serializeGedcom(records);
    expect(out).not.toContain("1 ASSO");
    expect(out).not.toContain("1 ALIA");
    expect(out).not.toContain("2 FAMC"); // ADOP's event-level family pointer
    expect(out).toContain("1 ADOP"); // the event itself survives
    expect(report.deferred.some((d) => d.field === "merge.field.associations")).toBe(true);
  });
});

describe("an edit made after the match was confirmed wins", () => {
  const compare = dataset(COMPARE);

  /** A confirmed decision carrying the main's values as of the confirmation. */
  function confirmedAt(
    fields: Record<string, "main" | "incoming" | "both">,
    mainFields: Record<string, string>,
  ): Map<string, CandidateDecision> {
    return new Map([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed" as const, fields, mainFields }],
    ]);
  }

  it("applies the incoming value when the field is untouched since confirming", () => {
    const { records, report } = mergeDecisions(
      dataset(MAIN), compare, confirmedAt({ given: "incoming" }, { given: "Janez" }), NO_MATCHES, tr,
    );
    expect(serializeGedcom(records)).toContain("1 NAME Jan;ez /Novak/");
    expect(report.deferred).toEqual([]);
  });

  it("keeps the edited value and skips the incoming one", () => {
    // At confirmation the main read "Marko"; it has since been edited to
    // "Janez", so the recorded "take incoming" choice stands down.
    const { records, report } = mergeDecisions(
      dataset(MAIN), compare, confirmedAt({ given: "incoming" }, { given: "Marko" }), NO_MATCHES, tr,
    );
    expect(serializeGedcom(records)).toContain("1 NAME Janez /Novak/");
    expect(serializeGedcom(records)).not.toContain("Jan;ez");
    expect(report.deferred.some((d) => d.reason === "merge.reason.editedAfterConfirm")).toBe(true);
  });

  it("stands down only for the edited field, not the whole record", () => {
    // The reason a per-field snapshot is needed rather than a record
    // fingerprint: a birth place typed in after confirming must not suppress
    // the unrelated given-name choice made at the same time.
    const mainWithPlace = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Ljubljana\n" +
        "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n",
    ));
    const { records, report } = mergeDecisions(
      mainWithPlace, compare,
      // Snapshot omits BIRT.place — the main had none when the match was
      // confirmed — but records the given name unchanged.
      confirmedAt({ given: "incoming", "BIRT.place": "incoming" }, { given: "Janez" }),
      NO_MATCHES, tr,
    );
    const out = serializeGedcom(records);
    expect(out).toContain("1 NAME Jan;ez /Novak/"); // unrelated choice still applied
    expect(out).toContain("2 PLAC Ljubljana"); // the later edit survives
    expect(out).not.toContain("Kranj");
    expect(report.deferred.map((d) => d.reason)).toEqual(["merge.reason.editedAfterConfirm"]);
  });

  it("keeps a value the user deleted after confirming", () => {
    // Main's birth place was removed post-confirmation; refilling it from the
    // incoming file would undo that deletion.
    const { records } = mergeDecisions(
      dataset(MAIN), compare, confirmedAt({ "BIRT.place": "incoming" }, { "BIRT.place": "Bled" }), NO_MATCHES, tr,
    );
    expect(serializeGedcom(records)).not.toContain("PLAC");
  });

  it("leaves decisions confirmed before snapshots existed unchanged", () => {
    // No `mainFields` (a session restored from an older save): the recorded
    // choice applies as it always did.
    const { records, report } = mergeDecisions(
      dataset(MAIN), compare, confirmed({ given: "incoming" }), NO_MATCHES, tr,
    );
    expect(serializeGedcom(records)).toContain("1 NAME Jan;ez /Novak/");
    expect(report.deferred).toEqual([]);
  });

  it("gates the record-level Sources row: a citation added after confirming is not stripped", () => {
    // "Incoming" on the Sources row replaces the main's SOUR citations — the
    // one destructive overwrite that used to bypass the mainFields gate. The
    // main's citation here was added after the confirmation snapshot (which
    // recorded a different Sources text), so the choice stands down.
    const mainSourced = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 SOUR @S1@\n1 BIRT\n2 DATE 1850\n" +
        "0 @S1@ SOUR\n1 TITL Krstna knjiga\n",
    ));
    const compareSourced = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 SOUR @S9@\n1 BIRT\n2 DATE 1850\n" +
        "0 @S9@ SOUR\n1 TITL Poročna knjiga\n",
    ));
    const { records, report } = mergeDecisions(
      mainSourced, compareSourced,
      confirmedAt({ links: "incoming" }, { links: "Stara knjiga" }),
      NO_MATCHES, tr,
    );
    const out = serializeGedcom(records);
    expect(out).toContain("1 SOUR @S1@");
    expect(report.deferred.some((d) => d.reason === "merge.reason.editedAfterConfirm")).toBe(true);
  });
});

describe("mergeDecisions — name parts are independent choices", () => {
  // Main-only NAME sub-structure (SOUR, NICK) and the inline suffix must
  // survive a per-part take; the incoming surname must not ride along with a
  // chosen given name.
  const mainNamed = () => dataset(wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/ st.\n2 NICK Jani\n2 SOUR @S1@\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
      "0 @S1@ SOUR\n1 TITL Krstna knjiga\n",
  ));
  const compareNamed = () => dataset(wrap(
    "0 @P1@ INDI\n1 NAME Johann /Neumann/\n1 SEX M\n1 BIRT\n2 DATE 1850\n",
  ));

  it("takes the given name without smuggling in the incoming surname", () => {
    const { records } = mergeDecisions(
      mainNamed(), compareNamed(), confirmed({ given: "incoming", surname: "main", nickname: "main" }), NO_MATCHES, tr,
    );
    const out = serializeGedcom(records);
    expect(out).toContain("1 NAME Johann /Novak/ st.");
    expect(out).not.toContain("Neumann");
    // The main's own NAME sub-structure is untouched by a part swap.
    expect(out).toContain("2 NICK Jani");
    expect(out).toContain("2 SOUR @S1@");
  });

  it("takes the surname alone, keeping the main's given name and suffix", () => {
    const { records } = mergeDecisions(
      mainNamed(), compareNamed(), confirmed({ given: "main", surname: "incoming", nickname: "main" }), NO_MATCHES, tr,
    );
    const out = serializeGedcom(records);
    expect(out).toContain("1 NAME Janez /Neumann/ st.");
    expect(out).not.toContain("Johann");
  });

  it("appends the incoming NAME once when both part rows choose \"both\"", () => {
    const { records } = mergeDecisions(
      mainNamed(), compareNamed(), confirmed({ given: "both", surname: "both", nickname: "main" }), NO_MATCHES, tr,
    );
    const out = serializeGedcom(records);
    expect(out.match(/1 NAME /g)).toHaveLength(2);
    expect(out).toContain("1 NAME Janez /Novak/ st.");
    expect(out).toContain("1 NAME Johann /Neumann/");
  });
});

describe("mergeDecisions — \"both\" on a single-cardinality field replaces", () => {
  it("never writes a second DATE or SEX under one event/record", () => {
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n"));
    const compare = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n"));
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.date": "both", sex: "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // One DATE, holding the incoming value — not an invalid duplicate pair.
    expect(out.match(/2 DATE /g)).toHaveLength(1);
    expect(out).toContain("2 DATE 2 FEB 1850");
    expect(out.match(/1 SEX /g)?.filter((_, i, a) => a.length && i < 2).length).toBeLessThanOrEqual(2);
    // @I1@'s record carries exactly one SEX line.
    const i1 = out.slice(out.indexOf("0 @I1@ INDI"), out.indexOf("0 @I2@"));
    expect(i1.match(/1 SEX /g)).toHaveLength(1);
  });

  it("holds a replacing \"both\" to the edited-after-confirm gate", () => {
    // The user chose "both" for the birth date, then edited that date in Edit
    // mode. "Both" replaces here, so the later edit must win exactly as it
    // does for "incoming".
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1849\n"));
    const compare = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n"));
    const decisions = new Map<string, CandidateDecision>();
    decisions.set(decisionKey("individual", "@I1@", "@P1@"), {
      status: "confirmed",
      fields: { "BIRT.date": "both" },
      // Snapshot taken at confirm time said the main's date was "1850" — the
      // live main now reads "1849", i.e. edited since.
      mainFields: { given: "Janez", surname: "Novak", sex: "sexM", "BIRT.date": "1850" },
    });
    const { records, report } = mergeDecisions(main, compare, decisions, NO_MATCHES, tr);
    expect(serializeGedcom(records)).toContain("2 DATE 1849");
    expect(report.deferred.some((d) => d.reason === "merge.reason.editedAfterConfirm")).toBe(true);
  });
});

describe("mergeDecisions — one family for a couple, however it is reached", () => {
  it("grafting descendants reuses the family a confirmed decision created", () => {
    // A confirmed match takes the partner and child, creating a new family;
    // the user also asks for the whole descendants branch. The graft must
    // fill gaps in that same family, not mint a parallel one.
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n"));
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
          "0 @P3@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 FAMC @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P3@\n",
      ),
    );
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const decisions = new Map<string, CandidateDecision>();
    decisions.set(decisionKey("individual", "@I1@", "@P1@"), {
      status: "confirmed",
      fields: { "fam.@G1@.partner": "incoming" },
      takenChildren: ["@P3@"],
    });
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    const out = serializeGedcom(records);
    expect(report.newFamilies).toBe(1);
    expect(out.match(/0 @F\d+@ FAM/g)).toHaveLength(1);
    // No double FAMS/FAMC anywhere in the stitched household.
    const anchorStart = out.indexOf("0 @I1@ INDI");
    const anchor = out.slice(anchorStart, out.indexOf("\n0 @", anchorStart + 1));
    expect(anchor.match(/1 FAMS /g)).toHaveLength(1);
    expect(out.match(/1 FAMC /g)).toHaveLength(1);
  });

  // A graft resolves every incoming person through the match map, which holds
  // every candidate the matcher produced — including weak ones the user never
  // saw. Here "Marija Novak" is one of those: the main file already records her
  // as Matija's daughter, so she cannot also be born into the family being
  // grafted. Whichever way that is settled, she must never end up with two
  // FAMC — two birth families on one person.
  const TWO_PARENTS_MAIN = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n" +
      "0 @I2@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1835\n1 FAMC @F1@\n" +
      "0 @I3@ INDI\n1 NAME Matija /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @F1@ FAM\n1 HUSB @I3@\n1 CHIL @I2@\n",
  );
  const TWO_PARENTS_COMPARE = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
      "0 @P2@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1835\n1 FAMC @G1@\n" +
      "0 @G1@ FAM\n1 HUSB @P1@\n1 CHIL @P2@\n",
  );
  const TWO_PARENTS_MATCHES = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
    ],
  } as never;
  /** The reason strings carry their variables, so the preview's wording can be checked. */
  const interp = (key: string, vars?: Record<string, unknown>) =>
    `${key}|${Object.entries(vars ?? {}).map(([k, v]) => `${k}=${v}`).join(",")}`;
  /** Marija's record as serialized. */
  const recordOf = (out: string, xref: string) => {
    const start = out.indexOf(`0 ${xref} INDI`);
    return out.slice(start, out.indexOf("\n0 @", start + 1));
  };

  it("a suggested child the parents contradict is imported as their own person", () => {
    const main = dataset(TWO_PARENTS_MAIN);
    const compare = dataset(TWO_PARENTS_COMPARE);
    const decisions = new Map<string, CandidateDecision>();
    decisions.set(decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} });
    const { records, report } = mergeDecisions(main, compare, decisions, TWO_PARENTS_MATCHES, interp, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    const out = serializeGedcom(records);
    // The main Marija is untouched: one FAMC, still her own family.
    const marija = recordOf(out, "@I2@");
    expect(marija.match(/1 FAMC /g)).toHaveLength(1);
    expect(marija).toContain("1 FAMC @F1@");
    // The incoming one came in as a person of her own, under Janez.
    expect(report.newPersons).toBe(1);
    expect(out.match(/1 FAMC /g)).toHaveLength(2);
    // Asking for a branch is asking for the people in it: she is reported as
    // the new person she is, with nothing filed under "kept as in your file".
    expect(report.deferred).toEqual([]);
  });

  it("a confirmed child whose parents disagree is left out and reported", () => {
    const main = dataset(TWO_PARENTS_MAIN);
    const compare = dataset(TWO_PARENTS_COMPARE);
    const decisions = new Map<string, CandidateDecision>();
    decisions.set(decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} });
    // You vouched for Marija being the same person — so she is not duplicated,
    // and the parentage disagreement is handed back to you.
    decisions.set(decisionKey("individual", "@I2@", "@P2@"), { status: "confirmed", fields: {} });
    const { records, report } = mergeDecisions(main, compare, decisions, TWO_PARENTS_MATCHES, interp, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    const out = serializeGedcom(records);
    const marija = recordOf(out, "@I2@");
    expect(marija.match(/1 FAMC /g)).toHaveLength(1);
    expect(marija).toContain("1 FAMC @F1@");
    expect(report.newPersons).toBe(0);
    expect(
      report.deferred.some(
        (d) =>
          d.reason.startsWith("merge.reason.childHasParents|") &&
          d.reason.includes("child=Marija Novak") &&
          d.reason.includes("kept=Matija Novak"),
      ),
    ).toBe(true);
    // The preview writes the named people out in full, so the note carries
    // them as records — Marija and the parents her file keeps.
    const note = report.deferred.find((d) => d.reasonKey === "merge.reason.childHasParents");
    expect(note?.people?.child.map((p) => p.id)).toEqual(["@I2@"]);
    expect(note?.people?.kept[0]).toMatchObject({ name: "Matija Novak", id: expect.stringMatching(/^@I/) });
  });

  // A graft walks far past the person the user was looking at, joining onto
  // whatever main record the matcher paired each person below with. Those
  // pairings include the weak ones nobody ever saw: "Milan Grča" born 1972
  // clears the name and era gates against "Marjan Gorza" born 1944 by a hair
  // (surname 0.805 against the 0.80 gate, 28 years against the 30-year one).
  // Joining on that pairing files Milan's wife and children as Marjan's — with
  // Marjan's own wife as their mother.
  const WEAK_PAIR_MAIN = wrap(
    "0 @I1@ INDI\n1 NAME Marjan /Gorza/\n1 SEX M\n1 BIRT\n2 DATE 2 APR 1944\n1 FAMS @F1@\n" +
      "0 @I2@ INDI\n1 NAME Anica /Celar/\n1 SEX F\n1 FAMS @F1@\n" +
      "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n",
  );
  const WEAK_PAIR_COMPARE = wrap(
    "0 @P1@ INDI\n1 NAME Jozef /Grca/\n1 SEX M\n1 FAMS @G1@\n" +
      "0 @P2@ INDI\n1 NAME Milan /Grca/\n1 SEX M\n1 BIRT\n2 DATE 28 JUL 1972\n1 FAMC @G1@\n1 FAMS @G2@\n" +
      "0 @P3@ INDI\n1 NAME Urska /Krnicar/\n1 SEX F\n1 FAMS @G2@\n" +
      "0 @P4@ INDI\n1 NAME Luka /Grca/\n1 SEX M\n1 FAMC @G2@\n" +
      "0 @G1@ FAM\n1 HUSB @P1@\n1 CHIL @P2@\n" +
      "0 @G2@ FAM\n1 HUSB @P2@\n1 WIFE @P3@\n1 CHIL @P4@\n",
  );
  const WEAK_PAIR_MATCHES = { individuals: [{ mainId: "@I1@", compareId: "@P2@" }] } as never;
  const NO_PICKS = new Map<string, CandidateDecision>();
  /** One record as serialized, from its header line to the next record. */
  const block = (out: string, header: string) => {
    const start = out.indexOf(header);
    return out.slice(start, out.indexOf("\n0 ", start + 1) + 1);
  };

  it("a graft does not join onto a suggested pair with a different given name and birth year", () => {
    const { records, report } = mergeDecisions(
      dataset(WEAK_PAIR_MAIN), dataset(WEAK_PAIR_COMPARE), NO_PICKS, WEAK_PAIR_MATCHES, tr,
      [{ incomingId: "@P1@", direction: "descendants" }],
    );
    const out = serializeGedcom(records);
    // Marjan's family stays the childless couple it was: no child of Milan's
    // was written into it, and nobody made Anica their mother.
    expect(block(out, "0 @F1@ FAM")).toBe("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n");
    // Milan came in as the person he is, with his own wife and child under him.
    expect(report.newPersons).toBe(4);
    expect(out).toContain("Milan /Grca/");
    // Asking for a branch is asking for the people in it — nothing to report,
    // and no identity to own up to: none was used.
    expect(report.deferred).toEqual([]);
    expect(report.graftJoins).toEqual([]);
  });

  it("a graft joins onto a confirmed pair however far apart the two records read", () => {
    // You vouched for these two being one person, and a confirmation outranks
    // the files' own evidence: the branch hangs off your Marjan after all.
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P2@"), { status: "confirmed", fields: {} }],
    ]);
    const { records, report } = mergeDecisions(
      dataset(WEAK_PAIR_MAIN), dataset(WEAK_PAIR_COMPARE), decisions, WEAK_PAIR_MATCHES, tr,
      [{ incomingId: "@P1@", direction: "descendants" }],
    );
    const out = serializeGedcom(records);
    expect(out).not.toContain("Milan /Grca/"); // joined, not duplicated
    // The branch hangs off your Marjan: a second family of his carries Milan's
    // wife and their child, while the family he already had is left alone.
    expect(out).toMatch(/0 @F\d+@ FAM\n1 HUSB @I1@\n1 WIFE @I\d+@\n1 CHIL @I\d+@\n/);
    expect(block(out, "0 @F1@ FAM")).toBe("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n");
    // You made this call yourself, so there is nothing to own up to.
    expect(report.graftJoins).toEqual([]);
  });

  it("a graft still joins across a spelling variant and a year or two of drift", () => {
    // The vetoes must not fire on what they exist to allow: Jože/Jožef is one
    // name spelt twice, and 1938/1940 is the drift between two sources.
    const main = dataset(
      wrap("0 @I1@ INDI\n1 NAME Joze /Grca/\n1 SEX M\n1 BIRT\n2 DATE 1938\n"),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Jozef /Grca/\n1 SEX M\n1 BIRT\n2 DATE 1940\n1 FAMS @G1@\n" +
          "0 @P2@ INDI\n1 NAME Marija /Seme/\n1 SEX F\n1 FAMS @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n",
      ),
    );
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const { records, report } = mergeDecisions(main, compare, NO_PICKS, matches, tr, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    expect(report.newPersons).toBe(1); // the wife only
    expect(serializeGedcom(records)).not.toContain("Jozef /Grca/");
    // The join was the app's call, not the user's, so the preview names it.
    expect(report.graftJoins).toEqual([
      {
        mainId: "@I1@",
        compareId: "@P1@",
        main: { name: "Joze Grca", years: "1938", dates: "1938", sex: "M" },
        incoming: { name: "Jozef Grca", years: "1940", dates: "1940", sex: "M" },
      },
    ]);
  });

  it("a graft lists only the joins your file does not back up with a relationship", () => {
    // Your file already has Tomaž + Marina with their daughter Lucija; a fourth
    // match, Jernej, is in your file but as nobody's child. Bringing Tomaž's
    // descendants joins all four. Tomaž is the walk's anchor — nothing vouches
    // for him — and Jernej sits elsewhere in your file; Marina and Lucija hold
    // the very places your file gives them, so they go unlisted.
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Tomaz /Tepina/\n1 SEX M\n1 BIRT\n2 DATE 1633\n1 FAMS @F1@\n" +
          "0 @I2@ INDI\n1 NAME Marina /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1633\n1 FAMS @F1@\n" +
          "0 @I3@ INDI\n1 NAME Lucija /Tepina/\n1 SEX F\n1 BIRT\n2 DATE 1655\n1 FAMC @F1@\n" +
          "0 @I4@ INDI\n1 NAME Jernej /Tepina/\n1 SEX M\n1 BIRT\n2 DATE 1658\n" +
          "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Tomaz /Tepina/\n1 SEX M\n1 BIRT\n2 DATE 1633\n1 FAMS @G1@\n" +
          "0 @P2@ INDI\n1 NAME Marina /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1633\n1 FAMS @G1@\n" +
          "0 @P3@ INDI\n1 NAME Lucija /Tepina/\n1 SEX F\n1 BIRT\n2 DATE 1655\n1 FAMC @G1@\n" +
          "0 @P4@ INDI\n1 NAME Jernej /Tepina/\n1 SEX M\n1 BIRT\n2 DATE 1658\n1 FAMC @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P3@\n1 CHIL @P4@\n",
      ),
    );
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I2@", compareId: "@P2@" },
        { mainId: "@I3@", compareId: "@P3@" },
        { mainId: "@I4@", compareId: "@P4@" },
      ],
    } as never;
    const { records, report } = mergeDecisions(main, compare, NO_PICKS, matches, tr, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    // Every join is still made — nobody comes in twice, Jernej joins the family.
    expect(report.newPersons).toBe(0);
    expect(block(serializeGedcom(records), "0 @F1@ FAM")).toBe(
      "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n1 CHIL @I4@\n",
    );
    expect(report.graftJoins.map((j) => j.compareId)).toEqual(["@P1@", "@P4@"]);
  });

  it("a person with several incoming marriages gets a family per marriage", () => {
    // The lone-family fallback needs a single marriage on each side — three
    // incoming unions must not collapse into the first one created.
    const main = dataset(wrap("0 @I1@ INDI\n1 NAME Lettice /Knollys/\n1 SEX F\n"));
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Lettice /Knollys/\n1 SEX F\n1 FAMS @G1@\n1 FAMS @G2@\n" +
          "0 @P2@ INDI\n1 NAME Walter /Devereux/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @P3@ INDI\n1 NAME Robert /Dudley/\n1 SEX M\n1 FAMS @G2@\n" +
          "0 @G1@ FAM\n1 HUSB @P2@\n1 WIFE @P1@\n" +
          "0 @G2@ FAM\n1 HUSB @P3@\n1 WIFE @P1@\n",
      ),
    );
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const { records, report } = mergeDecisions(main, compare, new Map(), matches, tr, [
      { incomingId: "@P1@", direction: "descendants" },
    ]);
    const out = serializeGedcom(records);
    expect(report.newFamilies).toBe(2);
    expect(out.match(/0 @F\d+@ FAM/g)).toHaveLength(2);
    expect(report.deferred).toEqual([]);
  });
});

describe("mergeDecisions — unconfirmed matches used while stitching a decision", () => {
  // A confirmed person's partner comes in, and the matcher happens to hold a
  // weak, never-reviewed candidate pairing that partner with some main person.
  // The review showed the partner as an addition — nothing told the user about
  // the pairing — so the merge may not silently use it as an identity.
  it("does not link a confirmed match's partner to a weakly-matched main person", () => {
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Franc /Sajovic/\n1 SEX M\n1 BIRT\n2 DATE 15 NOV 1943\n1 FAMS @F1@\n" +
          "0 @I2@ INDI\n1 NAME Tomaž /Sajovic/\n1 SEX M\n1 BIRT\n2 DATE 1971\n1 FAMC @F1@\n" +
          "0 @I3@ INDI\n1 NAME Ana /Starman/\n1 SEX F\n1 BIRT\n2 DATE 15 JUL 1919\n" +
          "0 @F1@ FAM\n1 HUSB @I1@\n1 CHIL @I2@\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Franc /Sajovic/\n1 SEX M\n1 BIRT\n2 DATE 15 NOV 1943\n1 FAMS @G1@\n" +
          "0 @P2@ INDI\n1 NAME Anica /Štern/\n1 SEX F\n1 BIRT\n2 DATE 1947\n1 FAMS @G1@\n" +
          "0 @P3@ INDI\n1 NAME Tomaž /Sajovic/\n1 SEX M\n1 BIRT\n2 DATE 1971\n1 FAMC @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P3@\n",
      ),
    );
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I2@", compareId: "@P3@" },
        { mainId: "@I3@", compareId: "@P2@" }, // the weak stray pairing
      ],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@G1@.partner": "incoming" } }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    // Anica arrives as the person she is; Ana Starman is left alone.
    expect(report.newPersons).toBe(1);
    expect(out).toContain("Anica /Štern/");
    expect(out).not.toMatch(/0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I3@/);
    expect(out).toMatch(/0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I\d+@\n1 CHIL @I2@/);
    // No identity was used, so there is none to own up to.
    expect(report.graftJoins).toEqual([]);
  });

  // The matcher paired a bare-surname spouse stub — no given name, no dates —
  // with some main person, and both vetoes pass *because there is nothing for
  // them to read*. Absence of evidence is not agreement: nobody confirmed the
  // pair, so the stub arrives as a record of its own and the main person is
  // left out of the family.
  it("does not fuse an evidence-free spouse stub onto a matched main person", () => {
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Zist /Mrak/\n1 SEX M\n1 BIRT\n2 DATE 1962\n" +
          "0 @I2@ INDI\n1 NAME Annamaria /Kovacs/\n1 SEX F\n1 BIRT\n2 DATE 1942\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Zist /Mrak/\n1 SEX M\n1 BIRT\n2 DATE 1962\n1 FAMS @G1@\n" +
          "0 @P2@ INDI\n1 NAME /Kopač/\n1 SEX F\n1 FAMS @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n",
      ),
    );
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I2@", compareId: "@P2@" }, // the matcher's evidence-free guess
      ],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@G1@.partner": "incoming" } }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    const out = serializeGedcom(records);
    // The stub arrives as herself; Annamaria is not written into the family.
    expect(report.newPersons).toBe(1);
    expect(out).toContain("/Kopač/");
    expect(out).not.toMatch(/1 WIFE @I2@/);
    expect(out).toMatch(/0 @F\d+@ FAM\n1 HUSB @I1@\n1 WIFE @I\d+@/);
    // No identity was used, so there is none to own up to.
    expect(report.graftJoins).toEqual([]);
  });

  it("names a plausible unconfirmed partner join in the preview", () => {
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1890\n" +
          "0 @I2@ INDI\n1 NAME Ana /Hribar/\n1 SEX F\n1 BIRT\n2 DATE 1893\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1890\n1 FAMS @G1@\n" +
          "0 @P2@ INDI\n1 NAME Ana /Hribar/\n1 SEX F\n1 BIRT\n2 DATE 1892\n1 FAMS @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n",
      ),
    );
    const matches = {
      individuals: [
        { mainId: "@I1@", compareId: "@P1@" },
        { mainId: "@I2@", compareId: "@P2@" },
      ],
    } as never;
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@G1@.partner": "incoming" } }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    // The join holds — one Ana, not two — but it was the app's call, so the
    // preview names it the way a graft join is named.
    expect(report.newPersons).toBe(0);
    expect(serializeGedcom(records)).toMatch(/0 @F\d+@ FAM\n1 HUSB @I1@\n1 WIFE @I2@/);
    expect(report.graftJoins).toEqual([
      {
        mainId: "@I2@",
        compareId: "@P2@",
        main: { name: "Ana Hribar", years: "1893", dates: "1893", sex: "F" },
        incoming: { name: "Ana Hribar", years: "1892", dates: "1892", sex: "F" },
      },
    ]);
  });
});

describe("mergeDecisions — family choices from both spouses' cards", () => {
  const mainCouple = () => dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1880\n",
    ),
  );
  const compareCouple = () => dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Marija /Novak/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 2 FEB 1880\n2 PLAC Kranj\n",
    ),
  );
  const coupleMatches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
    ],
  } as never;

  it("applies the second spouse's explicit choice though the first spouse's turn stitched the family", () => {
    // The husband confirms with defaults (the incoming-only marriage place
    // processes the family and marks it done); the wife's card carries the
    // explicit date choice. Confirmation order must not decide whether it
    // applies.
    const decisions = new Map<string, CandidateDecision>();
    decisions.set(decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} });
    decisions.set(decisionKey("individual", "@I2@", "@P2@"), {
      status: "confirmed",
      fields: { "fam.@G1@.MARR.date": "incoming" },
    });
    const { records } = mergeDecisions(mainCouple(), compareCouple(), decisions, coupleMatches, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 DATE 2 FEB 1880");
    expect(out).toContain("2 PLAC Kranj");
    expect(out.match(/0 @F\d*1?@ FAM|0 @F1@ FAM/g)).toBeTruthy();
    // Still stitched exactly once — no duplicate family, no doubled MARR.
    expect(out.match(/1 MARR/g)).toHaveLength(1);
  });
});

describe("mergeDecisions — marriage facts land in the family the review showed", () => {
  it("writes into the review-paired family, not the first spouseless one", () => {
    // Main: a spouseless family first in FAMS order, then the real one with
    // the namesake wife. The incoming wife is unmatched, so the merge's own
    // spouse lookup would fall through to the spouseless F1 — but the review
    // paired G1 with F2 (spouse similarity), and that is where the user read
    // the rows they judged.
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n1 FAMS @F2@\n" +
          "0 @I2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1858\n1 FAMS @F2@\n" +
          "0 @F1@ FAM\n1 HUSB @I1@\n" +
          "0 @F2@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @P2@ INDI\n1 NAME Marija /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1858\n1 FAMS @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 1880\n",
      ),
    );
    const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never;
    const { records } = mergeDecisions(main, compare, confirmedAtKey("@I1@", "@P1@"), matches, tr);
    const out = serializeGedcom(records);
    const f1 = out.slice(out.indexOf("0 @F1@ FAM"), out.indexOf("0 @F2@ FAM"));
    const f2 = out.slice(out.indexOf("0 @F2@ FAM"));
    expect(f2).toContain("1 MARR");
    expect(f2).toContain("2 DATE 1880");
    expect(f1).not.toContain("1 MARR");
  });
});

describe("merge xref allocation respects shared-record reservations", () => {
  it("a minted link record never squats on an xref promised to a compare import", () => {
    // Main stores links as OBJE records; @O1@ exists, so a new link would
    // naturally mint @O2@ — but the compare's photo record already holds
    // @O2@, promised to the import that runs after the decisions. The link
    // must skip to @O3@ and the photo must arrive intact.
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 OBJE @O1@\n" +
          "0 @O1@ OBJE\n1 FILE https://example.com/old\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @S9@\n1 WWW https://example.com/new\n" +
          "0 @S9@ SOUR\n1 TITL Krstna knjiga\n1 OBJE @O2@\n" +
          "0 @O2@ OBJE\n1 FILE photo.jpg\n",
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmed({ links: "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // The imported source still reaches its photo record…
    expect(out).toContain("0 @S9@ SOUR");
    expect(out).toContain("1 OBJE @O2@");
    expect(out).toContain("0 @O2@ OBJE\n1 FILE photo.jpg");
    // …and the new link took the next free id instead.
    expect(out).toContain("0 @O3@ OBJE\n1 FILE https://example.com/new");
  });
});

describe("rowCanKeepBoth", () => {
  it("matches the engine's replace-vs-append rule per row key", () => {
    // Single-cardinality → "both" would replace, so the UI must not offer it.
    for (const key of ["sex", "nickname", "BIRT.date", "BIRT.value", "RESI.1.place", "fam.@G1@.MARR.date", "fam.@G1@.EVEN.value"]) {
      expect(rowCanKeepBoth(key), key).toBe(false);
    }
    // Genuinely repeatable → "both" appends and stays offered; a repeatable
    // event's line value keeps both by adding the incoming event beside.
    for (const key of ["given", "surname", "notes", "fsid", "links", "BIRT.note", "BIRT.sources", "fam.@G1@.MARR.sources", "fam.@G1@.notes", "OCCU.value", "TITL.1.value"]) {
      expect(rowCanKeepBoth(key), key).toBe(true);
    }
  });
});

describe("mergeDecisions — a second union with a different partner", () => {
  // Nejc is married to Neja in main and to Katja in the incoming file: two
  // plainly different women, so the review shows two families and the merge
  // must leave the first marriage alone and build the second one beside it.
  const main = wrap(
    "0 @I1@ INDI\n1 NAME Nejc /Bratuša/\n1 SEX M\n1 FAMS @F1@\n" +
      "0 @I2@ INDI\n1 NAME Neja /Bizjak/\n1 SEX F\n1 FAMS @F1@\n" +
      "0 @I3@ INDI\n1 NAME Ota /Bratuša/\n1 SEX F\n1 FAMC @F1@\n" +
      "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n1 MARR\n2 DATE 5 NOV 2024\n",
  );
  const compare = wrap(
    "0 @P1@ INDI\n1 NAME Nejc /Bratuša/\n1 SEX M\n1 FAMS @PF@\n" +
      "0 @P2@ INDI\n1 NAME Katja /Špiler/\n1 SEX F\n1 FAMS @PF@\n" +
      "0 @P3@ INDI\n1 NAME Aljoša /Bratuša/\n1 SEX M\n1 FAMC @PF@\n" +
      "0 @PF@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 CHIL @P3@\n1 MARR\n2 PLAC Križe\n",
  );
  const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }], families: [] } as never;

  it("adds the new partner and their child as a second family, leaving the first intact", () => {
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), {
        status: "confirmed",
        fields: { "fam.@PF@.partner": "incoming", "fam.@PF@.MARR.place": "incoming" },
        takenChildren: ["@P3@"],
      }],
    ]);
    const out = serializeGedcom(mergeDecisions(dataset(main), dataset(compare), decisions, matches, tr).records);

    // The original marriage is untouched: same wife, same child, same date.
    expect(out).toContain("0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 CHIL @I3@\n1 MARR\n2 DATE 5 NOV 2024");
    // Katja and Aljoša arrive as new people in a family of their own.
    const newFam = out.match(/0 (@F\d+@) FAM\n1 HUSB @I1@\n1 WIFE (@[^@]+@)\n1 CHIL (@[^@]+@)\n1 MARR\n2 PLAC Križe/);
    expect(newFam).not.toBeNull();
    const [, newFamId, wifeId, childId] = newFam!;
    expect(newFamId).not.toBe("@F1@");
    expect(out).toContain(`0 ${wifeId} INDI\n1 NAME Katja /Špiler/`);
    expect(out).toContain(`0 ${childId} INDI\n1 NAME Aljoša /Bratuša/`);
    // Neja is not touched, and Nejc now belongs to both marriages.
    expect(out).toContain("0 @I2@ INDI\n1 NAME Neja /Bizjak/\n1 SEX F\n1 FAMS @F1@\n");
    expect(out).toMatch(/0 @I1@ INDI[\s\S]*?1 FAMS @F1@\n1 FAMS @F\d+@/);
  });
});

describe("formatReport — a privacy flag turned on or off", () => {
  const row = (over: Partial<FieldChange>): ChangeReport => ({
    changes: [{ recordId: "@I1@", field: "Notes", from: "", to: "", action: "both", ...over }],
    deferred: [], graftJoins: [], recordsChanged: 1, newPersons: 0, newFamilies: 0,
    recordLabels: { "@I1@": "Janez Novak" }, recordKinds: { "@I1@": "individual" },
    familySpouses: {}, customTags: {},
  });

  it("says the note was marked private instead of claiming it was added", () => {
    const text = formatReport(row({
      from: "a remark", to: "a remark",
      segments: [{ text: "a remark", state: "same" }],
      private: true, privacyChanged: true,
    }), { t: tr });
    expect(text).toContain('changeReport.verb.madePrivate "a remark"');
    expect(text).not.toContain("changeReport.verb.added");
  });

  it("says a note stopped being private", () => {
    const text = formatReport(row({
      from: "a remark", to: "a remark",
      segments: [{ text: "a remark", state: "same" }],
      privacyChanged: true,
    }), { t: tr });
    expect(text).toContain('changeReport.verb.madePublic "a remark"');
  });

  it("heads a record with the caller's label, where it has one", () => {
    // The app hands in a name built under the reader's Name display settings,
    // which this module — run from the worker — cannot read for itself.
    const change = row({ from: "", to: "a remark", segments: [{ text: "a remark", state: "changed" }] });
    const text = formatReport(change, { t: tr, labelOf: (id) => (id === "@I1@" ? "Novak (Kos), Janez" : undefined) });
    expect(text).toContain("Novak (Kos), Janez  @I1@");
    expect(text).not.toContain("Janez Novak  @I1@");
    // Nothing handed in: the report's own label still heads it.
    expect(formatReport(change, { t: tr })).toContain("Janez Novak  @I1@");
    expect(formatReport(change, { t: tr, labelOf: () => undefined })).toContain("Janez Novak  @I1@");
  });

  it("keeps the flag beside a change that also moved the text", () => {
    const text = formatReport(row({
      from: "1901", to: "1902",
      segments: [{ text: "1902", state: "changed", from: "1901" }],
      private: true, privacyChanged: true,
    }), { t: tr });
    expect(text).toContain("changeReport.verb.changed");
    expect(text).toContain("(changeReport.verb.madePrivate)");
  });
});

describe("mergeDecisions — a family pointer written onto a person is reported", () => {
  // The family card said "Wife: Ana Kos"; Ana's own record silently gained a
  // FAMS line. The save-time audit fingerprints every record, so she reached
  // the preview as "saved differently than it was loaded" with no detail.
  const MAIN_PAIR = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
    "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n",
  );
  const COMPARE_PAIR = wrap(
    "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n1 FAMS @PF1@\n" +
    "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n1 FAMS @PF1@\n" +
    "0 @PF1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 1875\n",
  );

  it("reports the link on the person, not only on the family", () => {
    const main = dataset(MAIN_PAIR);
    const compare = dataset(COMPARE_PAIR);
    const { records, report } = mergeDecisions(
      main, compare, confirmedAtKey("@I1@", "@P1@"), NO_MATCHES, tr,
    );

    // The pointer really is written — that is why it has to be reported.
    expect(serializeGedcom(records)).toMatch(/0 @I1@ INDI[\s\S]*?1 FAMS @F\d+@/);

    const row = report.changes.find((c) => c.recordId === "@I1@" && c.field === "field.spouseOf");
    expect(row).toBeDefined();
    expect(row!.to).toContain("Janez Novak");
    // Named, so the preview heads the card with a person rather than an xref.
    expect(report.recordLabels["@I1@"]).toBe("Janez Novak");
  });

  it("labels the link with the whole family, stitched or not", () => {
    // `setSpouseSlot` links back before the second spouse is in the family, so
    // a label taken at link time would name only whoever was there first.
    const main = dataset(MAIN_PAIR);
    const compare = dataset(COMPARE_PAIR);
    const { report } = mergeDecisions(
      main, compare, confirmedAtKey("@I1@", "@P1@"), NO_MATCHES, tr,
    );
    const row = report.changes.find((c) => c.recordId === "@I1@" && c.field === "field.spouseOf");
    expect(row!.to).toMatch(/ \+ /); // both spouses, husband first
  });
});

describe("coordinates for the places a merge writes", () => {
  // The main file has been geocoded: Kranj (the settlement) and one house in
  // Polica both carry a pin, and Bled carries none.
  const geocodedMain = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
      "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n2 PLAC Kranj\n3 MAP\n4 LATI N46.2396\n4 LONG E14.3563\n" +
      "0 @I3@ INDI\n1 NAME Jera /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1860\n2 PLAC Polica\n2 ADDR Polica 19\n" +
      "3 MAP\n4 LATI N46.2635\n4 LONG E14.3340\n" +
      "0 @I4@ INDI\n1 NAME Lojze /Kos/\n1 SEX M\n1 BIRT\n2 DATE 1862\n2 PLAC Bled\n",
  );

  it("gives an incoming place the coordinate the file already holds for it", () => {
    const main = dataset(geocodedMain);
    const compare = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n"));
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    expect(serializeGedcom(records)).toContain(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n3 MAP\n4 LATI N46.2396\n4 LONG E14.3563",
    );
  });

  it("keeps the coordinate the incoming file brought rather than the main's", () => {
    const main = dataset(geocodedMain);
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n3 MAP\n4 LATI N46.2400\n4 LONG E14.3600\n",
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    expect(serializeGedcom(records)).toContain("2 PLAC Kranj\n3 MAP\n4 LATI N46.2400\n4 LONG E14.3600");
  });

  it("matches the place *and* the address, so a settlement's pin never lands on a house", () => {
    const main = dataset(geocodedMain);
    // Same place value, a different house: the settlement pin from @I2@ (which
    // has no address at all) describes another spot and must not be copied.
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n2 ADDR Kranj 7\n"),
    );
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.addr": "incoming" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 DATE 1850\n2 PLAC Kranj\n2 ADDR Kranj 7\n0 @I2@");
  });

  describe("a file that pins its houses at the village's spot", () => {
    const pin = (lat: string, lon: string) => `3 MAP\n4 LATI ${lat}\n4 LONG ${lon}\n`;
    const villageMain = (h28: string, h29: string) =>
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
          `0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n2 PLAC Prilozje,Metlika,Slovenia\n${h28}2 ADDR Prilozje 28\n` +
          `0 @I3@ INDI\n1 NAME Jera /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1860\n2 PLAC Prilozje,Metlika,Slovenia\n${h29}2 ADDR Prilozje 29\n`,
      );
    const newHouse = () =>
      dataset(
        wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Prilozje,Metlika,Slovenia\n2 ADDR Prilozje 14\n"),
      );
    const merged = (main: string) =>
      serializeGedcom(mergeDecisions(dataset(main), newHouse(), confirmed({ "BIRT.addr": "incoming" }), NO_MATCHES, tr).records);

    it("gives a house it has not seen the village's pin", () => {
      const out = merged(villageMain(pin("N45.59268", "E15.26858"), pin("N45.59268", "E15.26858")));
      expect(out).toContain("2 PLAC Prilozje,Metlika,Slovenia\n3 MAP\n4 LATI N45.59268\n4 LONG E15.26858\n2 ADDR Prilozje 14\n0 @I2@");
    });

    it("gives nothing where the file pins its houses apart", () => {
      const out = merged(villageMain(pin("N45.59268", "E15.26858"), pin("N45.59400", "E15.27100")));
      expect(out).toContain("2 ADDR Prilozje 14\n0 @I2@");
    });

    it("gives nothing where only one house is pinned", () => {
      const out = merged(villageMain(pin("N45.59268", "E15.26858"), ""));
      expect(out).toContain("2 ADDR Prilozje 14\n0 @I2@");
    });
  });

  it("takes the house's own pin when the incoming event names that exact house", () => {
    const main = dataset(geocodedMain);
    const compare = dataset(
      wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Polica\n2 ADDR Polica 19\n"),
    );
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.addr": "incoming" }), NO_MATCHES, tr);
    expect(serializeGedcom(records)).toContain(
      "2 PLAC Polica\n2 ADDR Polica 19\n3 MAP\n4 LATI N46.2635\n4 LONG E14.3340",
    );
  });

  it("leaves a place the file disagrees with itself about alone", () => {
    const conflicted = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n" +
          "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n2 PLAC Kranj\n3 MAP\n4 LATI N46.2396\n4 LONG E14.3563\n" +
          "0 @I5@ INDI\n1 NAME Ivan /Kos/\n1 SEX M\n1 BIRT\n2 DATE 1857\n2 PLAC Kranj\n3 MAP\n4 LATI N45.1000\n4 LONG E15.1000\n",
      ),
    );
    const compare = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n"));
    const { records } = mergeDecisions(conflicted, compare, confirmed(), NO_MATCHES, tr);
    expect(serializeGedcom(records)).toContain(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Kranj\n0 @I2@",
    );
  });

  it("does not fill the main's own pre-existing gaps", () => {
    const main = dataset(geocodedMain);
    // Bled is coordinated by the incoming person the merge imports; @I4@'s own
    // Bled event, which this merge never touched, stays as the file wrote it.
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 PLAC Bled\n3 MAP\n4 LATI N46.3683\n4 LONG E14.1146\n",
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmed(), NO_MATCHES, tr);
    expect(serializeGedcom(records)).toContain("0 @I4@ INDI\n1 NAME Lojze /Kos/\n1 SEX M\n1 BIRT\n2 DATE 1862\n2 PLAC Bled\n0 TRLR");
  });

  it("gives an imported person the coordinates too", () => {
    const main = dataset(
      wrap(
        "0 @I1@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 FAMS @F1@\n" +
          "0 @I2@ INDI\n1 NAME Ana /Cernetic/\n1 SEX F\n1 FAMS @F1@\n1 BIRT\n2 DATE 1800\n2 PLAC Kranj\n3 MAP\n4 LATI N46.2396\n4 LONG E14.3563\n" +
          "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n",
      ),
    );
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Matija /Slobodnik/\n1 SEX M\n1 FAMS @G1@\n" +
          "0 @P4@ INDI\n1 NAME Jera /Slobodnik/\n1 SEX F\n1 BIRT\n2 DATE 1826\n2 PLAC Kranj\n1 FAMC @G1@\n" +
          "0 @G1@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n",
      ),
    );
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, { individuals: [] } as never, tr);
    expect(report.newPersons).toBe(1);
    expect(serializeGedcom(records)).toContain("2 PLAC Kranj\n3 MAP\n4 LATI N46.2396\n4 LONG E14.3563\n1 FAMC @F1@");
  });
});

describe("associations across a merge", () => {
  // The incoming file brings a person whose baptism names two godparents: one
  // the main file already has (as @I2@), one arriving with him.
  const INC = wrap(
    "0 @P1@ INDI\n1 NAME Jozef /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1880\n1 BAPM\n2 DATE 1880\n" +
      "2 ASSO @P2@\n3 TYPE INDI\n3 RELA botra\n2 ASSO @P3@\n3 TYPE INDI\n3 RELA boter\n" +
      "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 BIRT\n2 DATE 1855\n" +
      "0 @P3@ INDI\n1 NAME Franc /Presetnik/\n1 SEX M\n",
  );

  const matches = {
    individuals: [
      { mainId: "@I1@", compareId: "@P1@" },
      { mainId: "@I2@", compareId: "@P2@" },
    ],
  } as never;
  const decisions = () =>
    new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {} }],
      [decisionKey("individual", "@I2@", "@P2@"), { status: "confirmed", fields: {} }],
    ]);

  it("points an incoming association at the main record its person matched", () => {
    const { records } = mergeDecisions(dataset(MAIN), dataset(INC), decisions(), matches, tr);
    const text = serializeGedcom(records);

    // The godmother came across as @I2@'s match, so the baptism names @I2@ —
    // not the compare file's @P2@, and not an unrelated main record.
    expect(text).toContain("2 ASSO @I2@");
    expect(text).not.toContain("@P2@");
    // Every association points at a record the merged file actually holds.
    const defined = new Set(records.map((r) => r.xref).filter(Boolean));
    for (const line of text.split("\n")) {
      const m = /^\d+ ASSO (@[^@]+@)$/.exec(line.trim());
      if (m && m[1] !== "@VOID@") expect(defined.has(m[1])).toBe(true);
    }
  });

  it("drops an association whose person the merge never brought across, and says so", () => {
    // @P3@ is named as a godfather but nothing else references him, so no
    // record of him enters the merged file and the pointer has nowhere to go.
    const { records, report } = mergeDecisions(dataset(MAIN), dataset(INC), decisions(), matches, tr);

    expect(serializeGedcom(records)).not.toContain("@P3@");
    expect(report.deferred.some((d) => d.reason.includes("assocTargetMissing"))).toBe(true);
  });

  it("leaves no runtime marker in the saved file", () => {
    const { records } = mergeDecisions(dataset(MAIN), dataset(INC), decisions(), matches, tr);
    expect(JSON.stringify(records).includes("foreignPointer")).toBe(false);
  });

  it("brings an event association's own citation with it, to the incoming source", () => {
    // The main's @S1@ is an unrelated source; the godmother's citation must
    // not land on it, and the source it names must arrive.
    const main = dataset(MAIN.replace("0 TRLR", "0 @S1@ SOUR\n1 TITL Davčna knjiga\n0 TRLR"));
    const inc = dataset(
      INC.replace("3 RELA botra\n", "3 RELA botra\n3 SOUR @S1@\n4 PAGE fol. 12\n").replace(
        "0 TRLR",
        "0 @S1@ SOUR\n1 TITL Krstna knjiga Kranj\n0 TRLR",
      ),
    );
    const { records } = mergeDecisions(main, inc, decisions(), matches, tr);
    const out = serializeGedcom(records);
    const sour = /2 ASSO @I2@\n3 TYPE INDI\n3 RELA botra\n3 SOUR (@[^@]+@)\n4 PAGE fol\. 12\n/.exec(out)?.[1];
    expect(sour).toBeDefined();
    expect(sour).not.toBe("@S1@");
    expect(out).toContain("0 @S1@ SOUR\n1 TITL Davčna knjiga");
    expect(out).toContain(`0 ${sour} SOUR\n1 TITL Krstna knjiga Kranj`);
  });

  it("points a vendor tag naming a person at that person's merged record, or drops it and says so", () => {
    // The main's @I2@ is someone else; the incoming child's shared-event tags
    // name its father (matched to @I1@) and the incoming @I2@, who never
    // arrives — that pointer must not land on the main's @I2@.
    const main = dataset(wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n",
    ));
    const compare = dataset(wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @PF@\n" +
        "0 @P4@ INDI\n1 NAME Tone /Novak/\n1 SEX M\n1 CENS\n2 DATE 1900\n2 _SHAR @P1@\n3 ROLE Head\n2 _SHAR @I2@\n1 FAMC @PF@\n" +
        "0 @I2@ INDI\n1 NAME Micka /Zupan/\n1 SEX F\n" +
        "0 @PF@ FAM\n1 HUSB @P1@\n1 CHIL @P4@\n",
    ));
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: {}, takenChildren: ["@P4@"] }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, { individuals: [{ mainId: "@I1@", compareId: "@P1@" }] } as never, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("1 CENS\n2 DATE 1900\n2 _SHAR @I1@\n3 ROLE Head\n");
    expect(out).not.toContain("_SHAR @I2@");
    expect(out).not.toContain("@P1@");
    expect(report.deferred.some((d) => d.reason.includes("assocTargetMissing"))).toBe(true);
    expect(JSON.stringify(records).includes("foreignPointer")).toBe(false);
  });
});

/** A confirmed decision keyed to an explicit pair, with default fields. */
function confirmedAtKey(mainId: string, compareId: string): Map<string, CandidateDecision> {
  const m = new Map<string, CandidateDecision>();
  m.set(decisionKey("individual", mainId, compareId), { status: "confirmed", fields: {} });
  return m;
}

/** Naive line-level diff for asserting which lines were added/removed. */
function lineDiff(before: string, after: string): { added: string[]; removed: string[] } {
  const b = new Map<string, number>();
  for (const l of before.split("\n")) b.set(l, (b.get(l) ?? 0) + 1);
  const a = new Map<string, number>();
  for (const l of after.split("\n")) a.set(l, (a.get(l) ?? 0) + 1);
  const added: string[] = [];
  const removed: string[] = [];
  for (const [l, n] of a) if (l && n > (b.get(l) ?? 0)) added.push(l);
  for (const [l, n] of b) if (l && n > (a.get(l) ?? 0)) removed.push(l);
  return { added, removed };
}

describe("materializeRecordField", () => {
  // Mirrors Edit mode taking over a confirmed match's incoming name chips:
  // the names are written the way the save would write them, right now.
  const COMPARE_NAMES = wrap(
    "0 @P1@ INDI\n1 NAME Ana /Kos/\n1 NAME Ana /Novak/\n2 TYPE married\n2 SOUR @CS1@\n1 SEX F\n" +
      "0 @CS1@ SOUR\n1 TITL Poročna knjiga Kranj\n",
  );
  const namesOf = (rec: GedNode) => rec.children.filter((c) => c.tag === "NAME").map((n) => n.value);

  it("writes the incoming extra NAME records into the main record and imports the cited SOUR", () => {
    const mainDs = dataset(wrap("0 @I1@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n"));
    const compareDs = dataset(COMPARE_NAMES);
    const target = mainDs.records.find((r) => r.xref === "@I1@")!;

    const imported = materializeRecordField(mainDs, compareDs, target, compareDs.individuals.get("@P1@")!.raw, "additionalNames", "incoming", INDI_CHILD_ORDER);

    expect(namesOf(target)).toEqual(["Ana /Kos/", "Ana /Novak/"]);
    const married = target.children.filter((c) => c.tag === "NAME")[1];
    expect(married.children.some((c) => c.tag === "SOUR" && c.value === "@CS1@")).toBe(true);
    expect(mainDs.records.some((r) => r.tag === "SOUR" && r.xref === "@CS1@")).toBe(true);
    expect(imported.map((r) => r.xref)).toEqual(["@CS1@"]);
  });

  it("keeps the main's own extra names only under the \"both\" choice", () => {
    const MAIN_NAMES = wrap("0 @I1@ INDI\n1 NAME Ana /Kos/\n1 NAME Ana /Kralj/\n2 TYPE aka\n1 SEX F\n");
    const compareDs = dataset(COMPARE_NAMES);
    const incoming = compareDs.individuals.get("@P1@")!.raw;

    const replaced = dataset(MAIN_NAMES);
    materializeRecordField(replaced, compareDs, replaced.records.find((r) => r.xref === "@I1@")!, incoming, "additionalNames", "incoming", INDI_CHILD_ORDER);
    expect(namesOf(replaced.records.find((r) => r.xref === "@I1@")!)).toEqual(["Ana /Kos/", "Ana /Novak/"]);

    const kept = dataset(MAIN_NAMES);
    materializeRecordField(kept, compareDs, kept.records.find((r) => r.xref === "@I1@")!, incoming, "additionalNames", "both", INDI_CHILD_ORDER);
    expect(namesOf(kept.records.find((r) => r.xref === "@I1@")!)).toEqual(["Ana /Kos/", "Ana /Kralj/", "Ana /Novak/"]);
  });

  it("takes a note over the way the save writes it — replacing under \"incoming\", beside under \"both\"", () => {
    const MAIN = wrap("0 @I1@ INDI\n1 NAME Ana /Kos/\n1 NOTE Own note\n0 @F1@ FAM\n1 WIFE @I1@\n");
    const compareDs = dataset(wrap("0 @P1@ INDI\n1 NAME Ana /Kos/\n1 NOTE Register note\n0 @G1@ FAM\n1 WIFE @P1@\n1 NOTE Family note\n"));
    const notesOf = (rec: GedNode) => rec.children.filter((c) => c.tag === "NOTE").map((n) => n.value);

    const replaced = dataset(MAIN);
    const r = replaced.records.find((x) => x.xref === "@I1@")!;
    materializeRecordField(replaced, compareDs, r, compareDs.individuals.get("@P1@")!.raw, "notes", "incoming", INDI_CHILD_ORDER);
    expect(notesOf(r)).toEqual(["Register note"]);

    const kept = dataset(MAIN);
    const k = kept.records.find((x) => x.xref === "@I1@")!;
    materializeRecordField(kept, compareDs, k, compareDs.individuals.get("@P1@")!.raw, "notes", "both", INDI_CHILD_ORDER);
    expect(notesOf(k)).toEqual(["Own note", "Register note"]);

    const fam = kept.records.find((x) => x.xref === "@F1@")!;
    materializeRecordField(kept, compareDs, fam, compareDs.families.get("@G1@")!.raw, "notes", "incoming", FAM_CHILD_ORDER);
    expect(notesOf(fam)).toEqual(["Family note"]);
  });

  for (const version of ["5.5.1", "7.0"] as const) {
    it(`writes a taken-over privacy flag in the main's strict ${version} form`, () => {
      const head = version === "7.0" ? "0 HEAD\n1 GEDC\n2 VERS 7.0\n" : "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8\n1 SOUR test\n";
      const resn = version === "7.0" ? "PRIVACY" : "privacy";
      const mainDs = dataset(`${head}0 @I1@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n0 TRLR\n`);
      const compareDs = dataset(`${head}0 @P1@ INDI\n1 RESN ${resn}\n1 NAME Ana /Kos/\n1 SEX F\n0 TRLR\n`);
      const target = mainDs.records.find((r) => r.xref === "@I1@")!;
      materializeRecordField(mainDs, compareDs, target, compareDs.individuals.get("@P1@")!.raw, "private", "incoming", INDI_CHILD_ORDER,
        targetFormatOverrides({}, { strict: true, version }));
      expect(target.children.find((c) => c.tag === "RESN")?.value).toBe(resn);
      expect(validateConformance(mainDs)).toEqual([]);
    });
  }
});

describe("an incoming citation that names its page by address", () => {
  // The incoming file cites the register page by its address —
  // `PAGE https://…/03173/?pg=58` — where this file cites it by number, with
  // the page's image beside the citation. The merge must write it the main's
  // way, as it does a bare link of the same page, not copy the shape across.
  const PAGE_58 = "https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=58";
  const MAIN_BOOK = wrap(
    "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 OBJE @O1@\n2 SOUR @S1@\n3 PAGE 56\n" +
      "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n1 OBJE @O1@\n" +
      "0 @O1@ OBJE\n1 FILE https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/?pg=56\n",
  );
  const citing = (page: string, extra = "") =>
    wrap(
      `0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @CS1@\n3 PAGE ${page}\n${extra}` +
        "0 @CS1@ SOUR\n1 TITL Šenčur, krstna knjiga 1850–1860\n",
    );

  it("is written as the main's own citation of that page, its words carried along", () => {
    const main = dataset(MAIN_BOOK);
    const compare = dataset(citing(PAGE_58, "3 DATA\n4 TEXT 4. zapis na levi\n"));
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    // The main's book, the page's number, the incoming citation's own text,
    // and the site's evidence grade — in the citation's field order.
    expect(out).toContain("2 SOUR @S1@\n3 PAGE 58\n3 DATA\n4 TEXT 4. zapis na levi\n3 QUAY 3");
    expect(out).not.toContain("PAGE https://");
    // The page's image joins the book and sits beside the citation, as the
    // file keeps them.
    expect(out).toMatch(/1 BIRT\n2 DATE 1850\n2 OBJE @O1@\n2 OBJE @O2@\n2 SOUR @S1@\n3 PAGE 56\n2 SOUR @S1@\n3 PAGE 58/);
    expect(out).toContain(`0 @O2@ OBJE\n1 FILE ${PAGE_58}\n2 FORM htm\n2 TITL #58 - Krstna knjiga - Šenčur`);
    // The incoming file's own record of the book is not imported: nothing
    // cites it any more.
    expect(out.match(/^0 @\w+@ SOUR/gm)).toHaveLength(1);
  });

  it("keeps the prose beside the address and the incoming file's own grade of the evidence", () => {
    const main = dataset(MAIN_BOOK);
    const compare = dataset(citing(`fol. 3, ${PAGE_58}`, "3 QUAY 2\n"));
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 SOUR @S1@\n3 PAGE fol. 3, 58\n3 QUAY 2");
  });

  it("does not cite a page the main already cites a second time", () => {
    const main = dataset(MAIN_BOOK.replace("3 PAGE 56", "3 PAGE 58"));
    const compare = dataset(citing(PAGE_58));
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out.match(/3 PAGE 58/g)).toHaveLength(1);
    expect(out.match(/^0 @\w+@ SOUR/gm)).toHaveLength(1);
  });

  it("mints the book's source for a recognized site the main has no source for, named by the incoming file's own record", () => {
    const main = dataset(MAIN);
    const compare = dataset(citing(PAGE_58));
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    const citation = /2 SOUR (@S\d+@)\n3 PAGE 58\n/.exec(out);
    expect(citation).not.toBeNull();
    // The incoming file's title for the book beats the address's offline
    // proposal; the shape is still the main's — a page image under the source.
    expect(out).toContain(`0 ${citation![1]} SOUR\n1 TITL Šenčur, krstna knjiga 1850–1860\n`);
    expect(out).toMatch(new RegExp(`0 ${citation![1]} SOUR\\n(?:[1-9] .*\\n)*?1 OBJE @O\\d+@`));
    expect(out).not.toContain("0 @CS1@ SOUR");
  });

  it("re-points a citation naming its page by the incoming source's page image at the main's own book", () => {
    // The incoming file cites by number with the page's image under its
    // source — the shape the main keeps too — so the book is the same and the
    // page is known: it joins the main's source instead of importing a twin.
    const main = dataset(MAIN_BOOK);
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @CS1@\n3 PAGE 58\n" +
          "0 @CS1@ SOUR\n1 TITL Šenčur krsti\n1 OBJE @CO1@\n" +
          `0 @CO1@ OBJE\n1 FILE ${PAGE_58}\n`,
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 SOUR @S1@\n3 PAGE 58\n3 QUAY 3");
    // The page's image is the incoming file's own record, brought across once
    // under the main's book — not a second one minted for the same address.
    expect(out).toContain(`0 @CO1@ OBJE\n1 FILE ${PAGE_58}`);
    expect(out.match(/^1 FILE .*pg=58$/gm)).toHaveLength(1);
    expect(out).toMatch(/0 @S1@ SOUR\n(?:1 .*\n)*?1 OBJE @CO1@/);
    expect(out.match(/^0 @\w+@ SOUR/gm)).toHaveLength(1);
  });

  it("copies a citation of an unknown site as it is, its source imported", () => {
    const main = dataset(MAIN);
    const compare = dataset(citing("https://example.com/records/17"));
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain("2 SOUR @CS1@\n3 PAGE https://example.com/records/17");
    expect(out).toContain("0 @CS1@ SOUR\n1 TITL Šenčur, krstna knjiga 1850–1860");
  });

  it("is written the same way when Edit materializes the event", () => {
    const mainDs = dataset(MAIN_BOOK);
    const compareDs = dataset(citing(PAGE_58).replace("1 BIRT", "1 BAPM"));
    const eventNode: GedNode = { level: 1, tag: "BAPM", children: [{ level: 2, tag: "DATE", value: "1850", children: [] }] };
    mainDs.records.find((r) => r.xref === "@I1@")!.children.push(eventNode);
    const incomingEvent = compareDs.individuals.get("@P1@")!.raw.children.find((c) => c.tag === "BAPM")!;
    const imported = materializeEventSources(mainDs, compareDs, eventNode, incomingEvent, { linkFormat: "WWW", pageMedia: "event", citationPage: "number" });
    const out = serializeGedcom(mainDs.records);
    expect(out).toContain("1 BAPM\n2 DATE 1850\n2 OBJE @O2@\n2 SOUR @S1@\n3 PAGE 58\n3 QUAY 3");
    expect(mainDs.records.some((r) => r.xref === "@CS1@")).toBe(false);
    // The page image it minted comes back for undo.
    expect(imported.map((r) => r.xref)).toEqual(["@O2@"]);
  });
});

describe("a main file that cites pages by their link", () => {
  // webtrees-style (Sajovic.ged): no page images anywhere; a citation's PAGE
  // is the register page's own address. Whatever an incoming file brings —
  // a bare link, a citation by number with the page's image, a citation by
  // address — is written that way, and no image record is minted.
  const BOOK = "https://data.matricula-online.eu/sl/slovenia/ljubljana/sencur/03173/";
  const MAIN_BY_LINK = wrap(
    `0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @S1@\n3 PAGE ${BOOK}?pg=56\n` +
      "0 @S1@ SOUR\n1 TITL Krstna knjiga - Šenčur\n",
  );

  it("writes an incoming citation by number and image as the main's citation by link", () => {
    const main = dataset(MAIN_BY_LINK);
    const compare = dataset(
      wrap(
        "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @CS1@\n3 PAGE 58\n3 DATA\n4 TEXT 4. zapis\n" +
          "0 @CS1@ SOUR\n1 TITL Šenčur krsti\n1 OBJE @CO1@\n" +
          `0 @CO1@ OBJE\n1 FILE ${BOOK}?pg=58\n`,
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain(`2 SOUR @S1@\n3 PAGE ${BOOK}?pg=58\n3 DATA\n4 TEXT 4. zapis\n3 QUAY 3`);
    expect(out).not.toMatch(/^0 @\w+@ OBJE/m);
    expect(out.match(/^0 @\w+@ SOUR/gm)).toHaveLength(1);
  });

  it("writes an incoming bare link of the book as a citation by link", () => {
    const main = dataset(MAIN_BY_LINK);
    const compare = dataset(wrap(`0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 WWW ${BOOK}?pg=58\n`));
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    expect(out).toContain(`2 SOUR @S1@\n3 PAGE ${BOOK}?pg=58`);
    expect(out).not.toMatch(/^2 WWW/m);
    expect(out).not.toMatch(/^0 @\w+@ OBJE/m);
  });

  it("mints a source without a page image for a book the main lacks, named by the incoming record", () => {
    const main = dataset(MAIN_BY_LINK);
    const other = "https://data.matricula-online.eu/sl/slovenia/koper/Biljana/MKK+6/?pg=107";
    const compare = dataset(
      wrap(
        `0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n2 SOUR @X162@\n3 PAGE ${other}\n` +
          "0 @X162@ SOUR\n1 TITL Matična knjiga krščenih Biljana 1834-1904\n",
      ),
    );
    const { records } = mergeDecisions(main, compare, confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    const citation = /2 SOUR (@S\d+@)\n3 PAGE (\S+)\n/.exec(out.split("0 @S1@")[0].split("2 SOUR @S1@")[1] ?? "");
    expect(citation?.[2]).toBe(other);
    const minted = citation![1];
    expect(minted).not.toBe("@S1@");
    expect(out).toContain(`0 ${minted} SOUR\n1 TITL Matična knjiga krščenih Biljana 1834-1904\n`);
    expect(out).not.toMatch(/^0 @\w+@ OBJE/m);
    expect(out).not.toContain("0 @X162@ SOUR");
  });
});

describe("mergeDecisions — a match whose main person no longer exists", () => {
  // The worker matched against the main as loaded; the user then deleted @I1@
  // in Edit mode. The stale candidate (@I1@ ↔ @C2@) is still in `matches`.
  const main = dataset(wrap("0 @I3@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1 JAN 1900\n"));
  const compare = dataset(
    wrap(
      "0 @C1@ INDI\n1 NAME Ana /Novak/\n1 SEX F\n1 BIRT\n2 DATE 1 JAN 1900\n1 FAMS @F1@\n" +
        "0 @C2@ INDI\n1 NAME Janez /Kovač/\n1 SEX M\n1 BIRT\n2 DATE 1898\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @C2@\n1 WIFE @C1@\n1 MARR\n2 DATE 1920\n",
    ),
  );
  const matches = {
    individuals: [
      { mainId: "@I3@", compareId: "@C1@" },
      { mainId: "@I1@", compareId: "@C2@" },
    ],
  } as never;

  it("imports the incoming spouse as a new person instead of pointing at the deleted id", () => {
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I3@", "@C1@"), { status: "confirmed", fields: { "fam.@F1@.partner": "incoming" } }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);

    const xrefs = new Set(records.map((r) => r.xref).filter(Boolean));
    const fams = records.filter((r) => r.tag === "FAM");
    expect(fams).toHaveLength(1);
    for (const c of fams[0].children) {
      if (c.tag === "HUSB" || c.tag === "WIFE") expect(xrefs.has(c.value!)).toBe(true);
    }
    // Janez arrived as a record of his own (which may well take the freed
    // @I1@ id), named in the report as new, and the family points at *him*.
    const janez = records.find((r) => r.tag === "INDI" && r.children.some((c) => c.tag === "NAME" && c.value === "Janez /Kovač/"));
    expect(janez).toBeDefined();
    expect(fams[0].children.find((c) => c.tag === "HUSB")?.value).toBe(janez!.xref);
    expect(report.changes.some((c) => c.recordId === janez!.xref && c.newRecord)).toBe(true);
  });
});

describe("mergeDecisions — record-level notes, privacy and nickname", () => {
  const person = (extra: string) =>
    `0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n${extra}`;
  const incoming = (extra: string) =>
    `0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 1850\n${extra}`;
  const indi = (records: GedNode[], xref = "@I1@") => records.find((r) => r.xref === xref)!;

  it("'incoming' replaces the main's record notes, 'both' keeps both, and the report names the field", () => {
    const main = dataset(wrap(person("1 NOTE old\n1 CHAN\n2 DATE 1 JAN 2020\n")));
    const compare = dataset(wrap(incoming("1 NOTE new\n")));

    const replaced = mergeDecisions(main, compare, confirmed({ notes: "incoming" }), NO_MATCHES, tr);
    const notes = indi(replaced.records).children.filter((c) => c.tag === "NOTE").map((c) => c.value);
    expect(notes).toEqual(["new"]);
    // Placed by canonical order: ahead of the trailing CHAN, not after it.
    const tags = indi(replaced.records).children.map((c) => c.tag);
    expect(tags.indexOf("NOTE")).toBeLessThan(tags.indexOf("CHAN"));
    expect(replaced.report.changes.some((c) => c.recordId === "@I1@" && c.field === "field.notes" && c.to === "new")).toBe(true);

    const both = mergeDecisions(main, compare, confirmed({ notes: "both" }), NO_MATCHES, tr);
    expect(indi(both.records).children.filter((c) => c.tag === "NOTE").map((c) => c.value)).toEqual(["old", "new"]);
  });

  it("a shared-note pointer is remapped to the imported NOTE record", () => {
    const main = dataset(wrap(person("")));
    const compare = dataset(wrap(incoming("1 NOTE @N1@\n") + "0 @N1@ NOTE Shared text\n"));

    const { records } = mergeDecisions(main, compare, confirmed({ notes: "incoming" }), NO_MATCHES, tr);
    const note = indi(records).children.find((c) => c.tag === "NOTE")!;
    expect(note.value).toMatch(/^@.+@$/);
    const shared = records.find((r) => r.tag === "NOTE" && r.xref === note.value);
    expect(shared?.value).toBe("Shared text");
  });

  it("the private flag is added in the main file's own dialect, and never removed", () => {
    // Main declares nothing about privacy → the standard RESN is written.
    const plain = dataset(wrap(person("")));
    const compare = dataset(wrap(incoming("1 RESN privacy\n")));
    const std = mergeDecisions(plain, compare, confirmed({ private: "incoming" }), NO_MATCHES, tr);
    expect(indi(std.records).children.some((c) => c.tag === "RESN" && c.value === "privacy")).toBe(true);
    expect(std.report.changes.some((c) => c.recordId === "@I1@" && c.field === "field.private" && c.to.startsWith("🔒"))).toBe(true);

    // Main already speaks MyHeritage's _PRIV on another person → that dialect.
    const myh = dataset(wrap(person("") + "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 _PRIV Y\n"));
    const mh = mergeDecisions(myh, compare, confirmed({ private: "incoming" }), NO_MATCHES, tr);
    const flags = indi(mh.records).children.filter((c) => c.tag === "_PRIV" || c.tag === "RESN" || c.tag === "PRIV");
    expect(flags.map((c) => `${c.tag} ${c.value}`)).toEqual(["_PRIV Y"]);

    // A main-side flag the incoming side lacks is never a merge row: it stays.
    const flagged = dataset(wrap(person("1 RESN privacy\n")));
    const open = dataset(wrap(incoming("")));
    const kept = mergeDecisions(flagged, open, confirmed(), NO_MATCHES, tr);
    expect(indi(kept.records).children.some((c) => c.tag === "RESN" && c.value === "privacy")).toBe(true);
  });

  it("a nickname lands under the primary NAME; 'incoming' replaces a differing one", () => {
    const main = dataset(wrap(person("")));
    const compare = dataset(wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n2 NICK Nace\n1 SEX M\n1 BIRT\n2 DATE 1850\n"));
    const added = mergeDecisions(main, compare, confirmed({ nickname: "incoming" }), NO_MATCHES, tr);
    const name = indi(added.records).children.find((c) => c.tag === "NAME")!;
    expect(name.children.find((c) => c.tag === "NICK")?.value).toBe("Nace");

    const nicked = dataset(wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n2 NICK Jani\n1 SEX M\n1 BIRT\n2 DATE 1850\n"));
    const swapped = mergeDecisions(nicked, compare, confirmed({ nickname: "incoming" }), NO_MATCHES, tr);
    const nicks = indi(swapped.records).children.find((c) => c.tag === "NAME")!.children.filter((c) => c.tag === "NICK").map((c) => c.value);
    expect(nicks).toEqual(["Nace"]);
  });
});

describe("mergeDecisions — a family's notes and private flag", () => {
  const main = dataset(
    wrap(
      "0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @F1@\n" +
        "0 @I2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @F1@\n" +
        "0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 MARR\n2 DATE 1875\n1 CHAN\n2 DATE 1 JAN 2020\n",
    ),
  );
  const compare = dataset(
    wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 FAMS @G1@\n" +
        "0 @P2@ INDI\n1 NAME Ana /Kos/\n1 SEX F\n1 FAMS @G1@\n" +
        "0 @G1@ FAM\n1 HUSB @P1@\n1 WIFE @P2@\n1 MARR\n2 DATE 1875\n1 NOTE Poročena v Kranju\n1 RESN privacy\n",
    ),
  );
  const matches = { individuals: [{ mainId: "@I1@", compareId: "@P1@" }, { mainId: "@I2@", compareId: "@P2@" }] } as never;

  it("copies the incoming family's note ahead of the CHAN stamp and flags the family private", () => {
    // Both spouses confirmed: a confirmation outranks the identity vetoes
    // an undated partner would otherwise fail, so @G1@ resolves to @F1@.
    const decisions = new Map<string, CandidateDecision>([
      [decisionKey("individual", "@I1@", "@P1@"), { status: "confirmed", fields: { "fam.@G1@.notes": "incoming", "fam.@G1@.private": "incoming" } }],
      [decisionKey("individual", "@I2@", "@P2@"), { status: "confirmed", fields: {} }],
    ]);
    const { records, report } = mergeDecisions(main, compare, decisions, matches, tr);
    const fam = records.find((r) => r.xref === "@F1@")!;
    const tags = fam.children.map((c) => c.tag);
    expect(fam.children.find((c) => c.tag === "NOTE")?.value).toBe("Poročena v Kranju");
    expect(tags.indexOf("NOTE")).toBeLessThan(tags.indexOf("CHAN"));
    expect(fam.children.some((c) => c.tag === "RESN" && c.value === "privacy")).toBe(true);
    expect(report.changes.some((c) => c.recordId === "@F1@" && c.field === "field.notes" && c.to === "Poročena v Kranju")).toBe(true);
    expect(report.changes.some((c) => c.recordId === "@F1@" && c.field === "field.private" && c.to.startsWith("🔒"))).toBe(true);
    // Only one FAM in the output: the incoming family was matched, not imported.
    expect(records.filter((r) => r.tag === "FAM")).toHaveLength(1);
  });
});

describe("formatReport — the verb shapes", () => {
  const report = (changes: FieldChange[]): ChangeReport => ({
    changes,
    deferred: [],
    graftJoins: [],
    recordsChanged: 1,
    newPersons: 0,
    newFamilies: 0,
    recordLabels: { "@I1@": "Janez Novak", "@I2@": "Ana Kos" },
    recordKinds: { "@I1@": "individual", "@I2@": "individual" },
    familySpouses: {},
    customTags: {},
  });

  it("an added citation reads as its title and page", () => {
    const text = formatReport(report([
      { recordId: "@I1@", field: "Birth", from: "", to: "", action: "incoming", sources: [{ title: "Krstna knjiga", page: "42" }] as never },
    ]), { t: tr });
    expect(text).toContain('Birth: changeReport.verb.added "Krstna knjiga, p. 42"');
  });

  it("a value that went away reads as removed, a replaced one as changed", () => {
    const text = formatReport(report([
      { recordId: "@I1@", field: "Occupation", from: "kmet", to: "", action: "incoming" },
      { recordId: "@I1@", field: "Birth", from: "1850", to: "1851", action: "incoming" },
    ]), { t: tr });
    expect(text).toContain('Occupation: changeReport.verb.removed "kmet"');
    expect(text).toContain('Birth: changeReport.verb.changed "1850" → "1851"');
  });

  it("records changed in ways the report cannot describe are listed once each, under their own heading", () => {
    const text = formatReport(report([
      { recordId: "@I2@", field: "", from: "", to: "", action: "incoming", undescribed: true },
      { recordId: "@I2@", field: "", from: "", to: "", action: "incoming", undescribed: true },
    ]), { t: tr });
    expect(text).toContain("changeReport.undescribed");
    expect(text).toContain("changeReport.undescribedHint");
    expect(text.split("Ana Kos").length - 1).toBeGreaterThanOrEqual(1);
    const section = text.slice(text.indexOf("changeReport.undescribed"));
    expect(section.match(/Ana Kos/g)?.length).toBe(1);
  });
});

// A file that hangs each cited page's image on the event as an `OBJE` pointer
// beside its citation — the main already cites the same pages without them.
describe("event media links beside the citations", () => {
  const BOOK = "1 TITL Births 1759-1812, Ravna Gora\n";
  const MAIN_CITED = wrap(
    "0 @I1@ INDI\n1 NAME Martin /Novak/\n1 SEX M\n1 BIRT\n2 DATE 25 NOV 1802\n" +
      "2 SOUR @S1@\n3 PAGE 52\n2 SOUR @S1@\n3 PAGE 38\n0 @S1@ SOUR\n" + BOOK +
      "0 @88120791@ OBJE\n1 FILE https://www.familysearch.org/ark:/61903/3:1:3QSQ-G99C-5CK1?i=37&cc=2040054\n",
  );
  const COMPARE_IMAGED = wrap(
    "0 @P1@ INDI\n1 NAME Martin /Novak/\n1 SEX M\n1 BIRT\n2 DATE 25 NOV 1802\n" +
      "2 SOUR @19524725@\n3 PAGE 52\n2 OBJE @O5@\n2 SOUR @19524725@\n3 PAGE 38\n2 OBJE @88120791@\n" +
      "0 @19524725@ SOUR\n" + BOOK +
      "0 @O5@ OBJE\n1 FILE https://www.familysearch.org/ark:/61903/3:1:3QS7-899C-5CGN\n" +
      "0 @88120791@ OBJE\n1 FILE https://www.familysearch.org/ark:/61903/3:1:3QSQ-G99C-5CK1\n",
  );
  const birthOf = (out: string) => out.slice(out.indexOf("1 BIRT"), out.indexOf("0 @", out.indexOf("1 BIRT")));

  it("takes the images on a plain confirm, citing each page once", () => {
    const { records } = mergeDecisions(dataset(MAIN_CITED), dataset(COMPARE_IMAGED), confirmed(), NO_MATCHES, tr);
    const out = serializeGedcom(records);
    const birth = birthOf(out);
    expect(birth.match(/2 SOUR @S1@/g)).toHaveLength(2);
    expect(birth).toContain("2 OBJE @O5@");
    // The second image is the main's own record of that page, not a copy of it.
    expect(birth).toContain("2 OBJE @88120791@");
    expect(out.match(/3QSQ-G99C-5CK1/g)).toHaveLength(1);
    expect(out).toContain("0 @O5@ OBJE");
  });

  it("writes nothing more once the main has them", () => {
    const first = serializeGedcom(mergeDecisions(dataset(MAIN_CITED), dataset(COMPARE_IMAGED), confirmed(), NO_MATCHES, tr).records);
    const again = mergeDecisions(dataset(first), dataset(COMPARE_IMAGED), confirmed({ "BIRT.sources": "both" }), NO_MATCHES, tr);
    expect(serializeGedcom(again.records)).toBe(first);
  });

  it("keeps the main's own pages when the incoming side differs", () => {
    const main = dataset(MAIN_CITED.replace("3 PAGE 38", "3 PAGE 40"));
    const { records } = mergeDecisions(main, dataset(COMPARE_IMAGED), confirmed(), NO_MATCHES, tr);
    expect(birthOf(serializeGedcom(records))).not.toContain("OBJE");
  });
});
