import { describe, expect, it } from "vitest";
import { buildDataset } from "./builder";
import { setEventField } from "./edit";
import { parseGedcom } from "./parser";
import { downloadOptions, ensureUtf8Charset, LINE_LIMIT_551, serializeGedcom, serializeGedcomBlob, stampHeadSource } from "./serialize";
import type { GedNode } from "./types";
import { cloneNode } from "./node";

/** Parse text (as bytes) then serialize back, using the detected conventions. */
function roundTrip(text: string): string {
  const parsed = parseGedcom(new TextEncoder().encode(text).buffer);
  return serializeGedcom(parsed.records, {
    eol: parsed.eol,
    finalNewline: parsed.finalNewline,
  });
}

const SAMPLE = [
  "0 HEAD",
  "1 GEDC",
  "2 VERS 5.5.1",
  "1 CHAR UTF-8",
  "0 @I1@ INDI",
  "1 NAME Janez /Novak/",
  "1 SEX M",
  "1 BIRT",
  "2 DATE 12 JAN 1850",
  "2 PLAC Kranj, Slovenija",
  "1 NOTE First line",
  "2 CONT second line",
  "2 CONT third line",
  "0 @F1@ FAM",
  "1 HUSB @I1@",
  "0 TRLR",
  "",
].join("\n");

describe("serializeGedcom", () => {
  it("round-trips a LF file byte-for-byte", () => {
    expect(roundTrip(SAMPLE)).toBe(SAMPLE);
  });

  it("round-trips a CRLF file, preserving the line-ending", () => {
    const crlf = SAMPLE.replace(/\n/g, "\r\n");
    expect(roundTrip(crlf)).toBe(crlf);
  });

  it("round-trips a file with no trailing newline", () => {
    const noTrailer = SAMPLE.trimEnd();
    expect(roundTrip(noTrailer)).toBe(noTrailer);
  });

  it("preserves multi-line CONT values", () => {
    const out = roundTrip(SAMPLE);
    expect(out).toContain("1 NOTE First line\n2 CONT second line\n2 CONT third line");
  });

  it("round-trips unparsable lines verbatim, at their original positions", () => {
    const text = [
      "junk line",
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1SEX M",
      "0 TRLR",
      "",
    ].join("\n");
    expect(roundTrip(text)).toBe(text);
  });

  it("a 5.5.1 download of a bare-@ value that starts with @ doubles every @, so it saves the same again", () => {
    // Brother's Keeper wrote Ž as @: the leading @ must be doubled, and a line
    // with one @ doubled and one bare re-reads as doubled throughout.
    const text = "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n0 @I1@ INDI\n1 NOTE @andar, pozneje @elezničar\n2 CONT @N2@.com\n0 TRLR\n";
    const first = serializeGedcom(parseGedcom(new TextEncoder().encode(text).buffer).records, { atEscape: "all" });
    expect(first).toContain("1 NOTE @@andar, pozneje @@elezničar\n2 CONT @@N2@@.com\n");
    const second = serializeGedcom(parseGedcom(new TextEncoder().encode(first).buffer).records, { atEscape: "all" });
    expect(second).toBe(first);
  });

  it("does not add a trailing space when the value starts on a CONT line", () => {
    // A NOTE record with no inline value, text beginning on the next CONT line.
    const text = ["0 @N1@ NOTE", "1 CONT vzgojiteljica v vrtcu", "0 TRLR", ""].join("\n");
    expect(roundTrip(text)).toBe(text);
  });

  it("round-trips a file containing EVEN, AGNC and CAUS without data loss", () => {
    const text = [
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Test /Person/",
      "1 EVEN",
      "2 TYPE Graduation",
      "2 DATE 1985",
      "1 DEAT",
      "2 AGNC City Hospital",
      "2 CAUS Heart failure",
      "0 TRLR",
      "",
    ].join("\n");
    expect(roundTrip(text)).toBe(text);
  });

  it("round-trips a file with a family-level NOTE containing a URL", () => {
    const text = [
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @F1@ FAM",
      "1 NOTE https://example.com/record/123",
      "0 TRLR",
      "",
    ].join("\n");
    expect(roundTrip(text)).toBe(text);
  });

  it("round-trips after a field edit: only the edited sub-node changes", () => {
    const text = [
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Janez /Novak/",
      "1 BIRT",
      "2 DATE 12 JAN 1850",
      "2 PLAC Kranj, Slovenija",
      "0 TRLR",
      "",
    ].join("\n");
    const parsed = parseGedcom(new TextEncoder().encode(text).buffer);
    const ds = buildDataset(parsed);
    const indi = ds.individuals.get("@I1@")!;
    setEventField(indi, "BIRT", { date: "15 FEB 1850" });
    const out = serializeGedcom(parsed.records, { eol: parsed.eol, finalNewline: parsed.finalNewline });
    // Only the DATE sub-node should have changed; the rest is identical.
    expect(out).toContain("2 DATE 15 FEB 1850");
    expect(out).toContain("2 PLAC Kranj, Slovenija");
    expect(out).toContain("1 NAME Janez /Novak/");
  });

  describe("CONC wrapping (maxLineLength)", () => {
    const parse = (text: string) => parseGedcom(new TextEncoder().encode(text).buffer);
    /** A NOTE record holding `value`, serialized at the 5.5.1 line limit. */
    const noteFile = (value: string) =>
      serializeGedcom(
        [
          { level: 0, tag: "HEAD", children: [] },
          { level: 0, xref: "@N1@", tag: "NOTE", value, children: [] },
          { level: 0, tag: "TRLR", children: [] },
        ],
        { maxLineLength: LINE_LIMIT_551 },
      );
    const longText = Array.from({ length: 60 }, (_, i) => `beseda${i}`).join(" ");

    it("splits an overlong value across CONC lines, none exceeding the limit", () => {
      const out = noteFile(longText);
      expect(out).toContain("\n1 CONC ");
      for (const line of out.split("\n")) expect(line.length).toBeLessThanOrEqual(LINE_LIMIT_551);
    });

    it("re-parsing the wrapped output folds back to the identical value", () => {
      const parsed = parse(noteFile(longText));
      expect(parsed.records.find((r) => r.tag === "NOTE")?.value).toBe(longText);
    });

    it("is idempotent: parse → serialize at the same limit reproduces the text", () => {
      const once = noteFile(longText);
      const twice = serializeGedcom(parse(once).records, { maxLineLength: LINE_LIMIT_551 });
      expect(twice).toBe(once);
    });

    it("cuts mid-word so no CONC boundary touches a space", () => {
      const lines = noteFile(longText).split("\n").filter((l) => l && l !== "0 HEAD" && l !== "0 TRLR");
      for (const line of lines) {
        expect(line.endsWith(" ")).toBe(false);
        const value = line.replace(/^1 CONC |^0 @N1@ NOTE /, "");
        expect(value.startsWith(" ")).toBe(false);
      }
    });

    it("wraps an overlong CONT segment with CONC after the CONT line", () => {
      const value = `first line\n${"x".repeat(300)}`;
      const out = noteFile(value);
      expect(out).toContain("1 CONT x");
      expect(out).toContain("1 CONC x");
      expect(parse(out).records.find((r) => r.tag === "NOTE")?.value).toBe(value);
      for (const line of out.split("\n")) expect(line.length).toBeLessThanOrEqual(LINE_LIMIT_551);
    });

    it("counts the limit in bytes, not characters", () => {
      // Slovenian accented letters are two bytes each: a line of 253
      // characters here is 280 bytes, past what 5.5.1 allows.
      const out = noteFile("čšž ".repeat(200));
      const enc = new TextEncoder();
      for (const line of out.split("\n")) {
        expect(enc.encode(line).length).toBeLessThanOrEqual(LINE_LIMIT_551);
      }
    });

    it("re-emits an untouched value on the lines it arrived on", () => {
      // Wrapped narrowly, and mid-word — nothing our own wrapper would choose.
      const file = [
        "0 HEAD",
        "1 GEDC",
        "2 VERS 5.5.1",
        "0 @N1@ NOTE Prvi kos besed",
        "1 CONC ila, ki se nadalj",
        "1 CONC uje v tretji vrstici.",
        "0 TRLR",
        "",
      ].join("\n");
      const parsed = parse(file);
      expect(serializeGedcom(parsed.records, { maxLineLength: LINE_LIMIT_551 })).toBe(file);
    });

    it("keeps the source's breaks through CONT segments", () => {
      const file = [
        "0 HEAD",
        "0 @N1@ NOTE Prva vrsti",
        "1 CONC ca besedila",
        "1 CONT Druga vrsti",
        "1 CONC ca besedila",
        "0 TRLR",
        "",
      ].join("\n");
      const parsed = parse(file);
      expect(serializeGedcom(parsed.records, { maxLineLength: LINE_LIMIT_551 })).toBe(file);
    });

    it("wraps afresh once the value is edited", () => {
      const file = [
        "0 HEAD",
        "0 @N1@ NOTE Prvi kos besed",
        "1 CONC ila, ki se nadaljuje.",
        "0 TRLR",
        "",
      ].join("\n");
      const parsed = parse(file);
      const note = parsed.records.find((r) => r.tag === "NOTE")!;
      note.value = `${note.value} ${"x".repeat(400)}`;

      const out = serializeGedcom(parsed.records, { maxLineLength: LINE_LIMIT_551 });
      // The stale positions are ignored: the value is re-flowed at the limit.
      expect(out).not.toContain("1 CONC ila, ki se nadaljuje.");
      const enc = new TextEncoder();
      for (const line of out.split("\n")) {
        expect(enc.encode(line).length).toBeLessThanOrEqual(LINE_LIMIT_551);
      }
      expect(parse(out).records.find((r) => r.tag === "NOTE")?.value).toBe(note.value);
    });

    it("re-wraps a source whose own lines are over the limit", () => {
      // An exporter that wrapped wider than 5.5.1 allows (or not at all) must
      // not have its positions reproduced — faithfulness never outranks a
      // valid line.
      const chunk = "a".repeat(300);
      const file = ["0 HEAD", `0 @N1@ NOTE ${chunk}`, `1 CONC ${chunk}`, "0 TRLR", ""].join("\n");
      const parsed = parse(file);

      const out = serializeGedcom(parsed.records, { maxLineLength: LINE_LIMIT_551 });
      for (const line of out.split("\n")) expect(line.length).toBeLessThanOrEqual(LINE_LIMIT_551);
      expect(parse(out).records.find((r) => r.tag === "NOTE")?.value).toBe(chunk + chunk);
    });

    it("never splits a surrogate pair", () => {
      const value = "👪".repeat(200); // each U+1F46A is two UTF-16 code units
      const out = noteFile(value);
      for (const line of out.split("\n")) {
        const last = line.charCodeAt(line.length - 1);
        expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
      }
      expect(parse(out).records.find((r) => r.tag === "NOTE")?.value).toBe(value);
    });

    it("leaves long lines alone when maxLineLength is unset", () => {
      const out = serializeGedcom([
        { level: 0, xref: "@N1@", tag: "NOTE", value: longText, children: [] },
      ]);
      expect(out).toBe(`0 @N1@ NOTE ${longText}\n`);
    });
  });

  describe("downloadOptions", () => {
    const base = { eol: "\r\n", finalNewline: true } as const;
    it("enables CONC wrapping for 5.5.1 and unknown versions", () => {
      expect(downloadOptions({ ...base, version: "5.5.1" }).maxLineLength).toBe(LINE_LIMIT_551);
      expect(downloadOptions({ ...base, version: "unknown" }).maxLineLength).toBe(LINE_LIMIT_551);
    });
    it("disables CONC wrapping for GEDCOM 7 and keeps line conventions", () => {
      const opts = downloadOptions({ ...base, version: "7.0" });
      expect(opts.maxLineLength).toBeUndefined();
      expect(opts.eol).toBe("\r\n");
      expect(opts.finalNewline).toBe(true);
    });
  });

  describe("ensureUtf8Charset", () => {
    const parse = (text: string) => parseGedcom(new TextEncoder().encode(text).buffer);

    it("rewrites a stale CHAR declaration to UTF-8", () => {
      const parsed = parse("0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR ANSEL\n0 TRLR\n");
      ensureUtf8Charset(parsed.records, { version: parsed.version, charset: "ANSEL" });
      expect(serializeGedcom(parsed.records)).toContain("1 CHAR UTF-8");
      expect(serializeGedcom(parsed.records)).not.toContain("ANSEL");
    });

    it("leaves an already-correct CHAR UTF-8 untouched (byte-faithful)", () => {
      const text = "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 TRLR\n";
      const parsed = parse(text);
      ensureUtf8Charset(parsed.records, { version: parsed.version, charset: "UTF-8" });
      expect(serializeGedcom(parsed.records)).toBe(text);
    });

    it("adds CHAR UTF-8 after GEDC when a non-UTF-8 file declared none", () => {
      const parsed = parse("0 HEAD\n1 SOUR TEST\n1 GEDC\n2 VERS 5.5.1\n0 TRLR\n");
      ensureUtf8Charset(parsed.records, { version: parsed.version, charset: "WINDOWS-1250" });
      expect(serializeGedcom(parsed.records)).toBe(
        "0 HEAD\n1 SOUR TEST\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 TRLR\n",
      );
    });

    it("does not add a CHAR line when the source was already UTF-8", () => {
      const text = "0 HEAD\n1 GEDC\n2 VERS 5.5.1\n0 TRLR\n";
      const parsed = parse(text);
      ensureUtf8Charset(parsed.records, { version: parsed.version, charset: "UTF-8" });
      expect(serializeGedcom(parsed.records)).toBe(text);
    });

    it("does not add a CHAR line to a GEDCOM 7 file", () => {
      const text = "0 HEAD\n1 GEDC\n2 VERS 7.0\n0 TRLR\n";
      const parsed = parse(text);
      ensureUtf8Charset(parsed.records, { version: parsed.version, charset: "UNICODE" });
      expect(serializeGedcom(parsed.records)).toBe(text);
    });
  });

  describe("stampHeadSource", () => {
    const parse = (text: string) => parseGedcom(new TextEncoder().encode(text).buffer);
    const when = new Date(2026, 7, 1, 9, 5, 42); // 1 AUG 2026
    const stamp = `1 SOUR GEDMERGE\n2 NAME GED Merge\n2 VERS ${__APP_VERSION__}`;

    it("replaces the previous vendor's whole SOUR block in place", () => {
      const parsed = parse(
        "0 HEAD\n1 SOUR AHN\n2 NAME Ahnenblatt\n2 VERS 3.5\n2 CORP miraheze\n" +
          "1 DATE 3 MAY 2019\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 TRLR\n",
      );
      stampHeadSource(parsed.records, { version: parsed.version }, when);
      expect(serializeGedcom(parsed.records)).toBe(
        `0 HEAD\n${stamp}\n1 DATE 1 AUG 2026\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 TRLR\n`,
      );
    });

    it("inserts SOUR first and DATE after it when a 5.5.1 header has neither", () => {
      const parsed = parse("0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 TRLR\n");
      stampHeadSource(parsed.records, { version: parsed.version }, when);
      expect(serializeGedcom(parsed.records)).toBe(
        `0 HEAD\n${stamp}\n1 DATE 1 AUG 2026\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 TRLR\n`,
      );
    });

    it("keeps GEDC first in a GEDCOM 7 header", () => {
      const parsed = parse("0 HEAD\n1 GEDC\n2 VERS 7.0\n0 TRLR\n");
      stampHeadSource(parsed.records, { version: parsed.version }, when);
      expect(serializeGedcom(parsed.records)).toBe(
        `0 HEAD\n1 GEDC\n2 VERS 7.0\n${stamp}\n1 DATE 1 AUG 2026\n0 TRLR\n`,
      );
    });

    it("refreshes an existing TIME stamp but never adds one", () => {
      const parsed = parse(
        "0 HEAD\n1 SOUR X\n1 DEST ANY\n1 DATE 3 MAY 2019\n2 TIME 01:02:03\n1 GEDC\n2 VERS 5.5.1\n0 TRLR\n",
      );
      stampHeadSource(parsed.records, { version: parsed.version }, when);
      const out = serializeGedcom(parsed.records);
      expect(out).toContain("1 DATE 1 AUG 2026\n2 TIME 09:05:42");
      expect(out).not.toContain("2019");
    });

    it("is a no-op on records with no HEAD", () => {
      const parsed = parse("0 @I1@ INDI\n1 NAME A //\n0 TRLR\n");
      stampHeadSource(parsed.records, { version: parsed.version }, when);
      expect(serializeGedcom(parsed.records)).toBe("0 @I1@ INDI\n1 NAME A //\n0 TRLR\n");
    });
  });

  describe("leading at-sign escaping", () => {
    it("doubles a leading @ so the value can't re-read as a pointer", () => {
      const out = serializeGedcom([
        { level: 0, xref: "@N1@", tag: "NOTE", value: "@home with Mother", children: [] },
      ]);
      expect(out).toBe("0 @N1@ NOTE @@home with Mother\n");
    });

    it("escapes each CONT segment's leading @ separately", () => {
      const out = serializeGedcom([
        { level: 0, xref: "@N1@", tag: "NOTE", value: "first\n@second", children: [] },
      ]);
      expect(out).toBe("0 @N1@ NOTE first\n1 CONT @@second\n");
    });

    it("round-trips a file that already uses the @@ escape byte-for-byte", () => {
      const text = ["0 HEAD", "1 GEDC", "2 VERS 5.5.1", "0 @I1@ INDI", "1 NOTE @@home", "0 TRLR", ""].join("\n");
      expect(roundTrip(text)).toBe(text);
    });

    it("leaves pointer values and calendar escapes untouched", () => {
      const text = [
        "0 HEAD",
        "1 GEDC",
        "2 VERS 5.5.1",
        "0 @I1@ INDI",
        "1 BIRT",
        "2 DATE @#DJULIAN@ 14 JAN 1700",
        "1 FAMS @F1@",
        "0 @F1@ FAM",
        "1 HUSB @I1@",
        "0 TRLR",
        "",
      ].join("\n");
      expect(roundTrip(text)).toBe(text);
    });
  });

  describe("a bare tag written with a trailing space", () => {
    it("keeps the space while the line is unchanged", () => {
      const text = ["0 HEAD", "0 @I1@ INDI", "1 NOTE ", "2 CONT second", "1 EVEN ", "2 TYPE x", "0 @N1@ NOTE ", "0 TRLR", ""].join("\n");
      expect(roundTrip(text)).toBe(text);
    });

    it("drops it once the line carries text, and survives a clone", () => {
      const parsed = parseGedcom(new TextEncoder().encode("0 HEAD\n0 @I1@ INDI\n1 NOTE \n0 TRLR\n").buffer);
      const note = parsed.records[1].children[0];
      expect(serializeGedcom([cloneNode(parsed.records[1])])).toBe("0 @I1@ INDI\n1 NOTE \n");
      note.value = "now text";
      expect(serializeGedcom([parsed.records[1]])).toBe("0 @I1@ INDI\n1 NOTE now text\n");
    });

    it("drops it in 7.0, whose grammar puts a value after every such space", () => {
      const parsed = parseGedcom(new TextEncoder().encode("0 HEAD\n0 @I1@ INDI\n1 NOTE \n2 CONT second\n0 @N1@ SNOTE \n0 TRLR\n").buffer);
      expect(serializeGedcom(parsed.records.slice(1, 3), { upperTags: true })).toBe("0 @I1@ INDI\n1 NOTE\n2 CONT second\n0 @N1@ SNOTE\n");
    });
  });

  describe("at-sign escaping by output version", () => {
    const note = (value: string): GedNode[] => [{ level: 0, xref: "@N1@", tag: "NOTE", value, children: [] }];
    /** Load `text`, then write it as a download would. */
    const download = (text: string): string => {
      const parsed = parseGedcom(new TextEncoder().encode(text).buffer);
      return serializeGedcom(parsed.records, downloadOptions(parsed));
    };

    it("5.5.1 doubles every literal @, 7.0 only a leading one", () => {
      expect(serializeGedcom(note("@ana@example.si"), { atEscape: "all" })).toBe("0 @N1@ NOTE @@ana@@example.si\n");
      expect(serializeGedcom(note("@ana@example.si"), { atEscape: "leading" })).toBe("0 @N1@ NOTE @@ana@example.si\n");
      expect(serializeGedcom(note("a\nb@c"), { atEscape: "all" })).toBe("0 @N1@ NOTE a\n1 CONT b@@c\n");
    });

    it("5.5.1 keeps pointers and calendar escapes single", () => {
      expect(serializeGedcom([{ level: 1, tag: "FAMS", value: "@F1@", children: [] }], { atEscape: "all" })).toBe("0 FAMS @F1@\n");
      expect(serializeGedcom([{ level: 1, tag: "DATE", value: "@#DJULIAN@ 1 JAN 1700", children: [] }], { atEscape: "all" }))
        .toBe("0 DATE @#DJULIAN@ 1 JAN 1700\n");
    });

    it("an untouched 5.5.1 file that escaped correctly downloads byte-identical", () => {
      const text = ["0 HEAD", "1 GEDC", "2 VERS 5.5.1", "0 @I1@ INDI", "1 EMAIL ana@@example.si", "1 NOTE @@home, see @@x", "0 TRLR", ""].join("\n");
      expect(download(text)).toBe(text);
      const ds = parseGedcom(new TextEncoder().encode(text).buffer);
      expect(ds.records[1].children[0].value).toBe("ana@example.si");
    });

    it("an untouched 7.0 file downloads byte-identical, inner @@ meaning two at-signs", () => {
      const text = ["0 HEAD", "1 GEDC", "2 VERS 7.0", "0 @I1@ INDI", "1 EMAIL ana@example.si", "1 NOTE @@home a@@b", "0 TRLR", ""].join("\n");
      expect(download(text)).toBe(text);
      const ds = parseGedcom(new TextEncoder().encode(text).buffer);
      expect(ds.records[1].children[1].value).toBe("@home a@@b");
    });

    const BARE = ["0 HEAD", "1 GEDC", "2 VERS 5.5.1", "0 @I1@ INDI", "1 EMAIL ana@example.si", "1 NOTE see a@b", "2 CONC  and c@d", "2 CONT @home", "0 TRLR", ""].join("\n");

    it("an untouched 5.5.1 line written with bare at-signs saves as it was read", () => {
      expect(download(BARE)).toContain("1 EMAIL ana@example.si\n");
    });

    it("a bare-@ 5.5.1 value with a line starting with @ is doubled throughout, and saves the same again", () => {
      // The leading @ must be doubled (bare, it reads as a pointer); a value
      // with one @ doubled and others bare re-reads as doubled throughout.
      expect(download(BARE)).toContain("1 NOTE see a@@b\n2 CONC  and c@@d\n2 CONT @@home\n");
      const back = parseGedcom(new TextEncoder().encode(download(BARE)).buffer);
      expect(back.records[1].children[1].value).toBe("see a@b and c@d\n@home");
      expect(download(download(BARE))).toBe(download(BARE));
    });

    it("an edited 5.5.1 value is escaped by the version's rule, and a clone stays untouched", () => {
      const parsed = parseGedcom(new TextEncoder().encode(BARE).buffer);
      const copy = parsed.records.map(cloneNode);
      expect(serializeGedcom(copy, downloadOptions(parsed))).toBe(download(BARE));
      parsed.records[1].children[0].value = "bo@example.si";
      expect(serializeGedcom(parsed.records, downloadOptions(parsed))).toContain("1 EMAIL bo@@example.si\n");
    });

    it("a value mixing @@ and bare @ follows the version's rule", () => {
      const text = ["0 HEAD", "1 GEDC", "2 VERS 5.5.1", "0 @N1@ NOTE a@@b", "1 CONT c@d", "0 TRLR", ""].join("\n");
      expect(download(text)).toContain("0 @N1@ NOTE a@@b\n1 CONT c@@d\n");
    });

    it("a converted file follows its target version's rule", () => {
      const parsed = parseGedcom(new TextEncoder().encode(BARE).buffer);
      expect(serializeGedcom(parsed.records, { ...downloadOptions(parsed), atEscape: "leading" })).toContain("1 EMAIL ana@example.si\n");
    });

    it("never parts an @@ across a CONC line, and the value reads back whole", () => {
      const value = `${"x".repeat(LINE_LIMIT_551 - 10)}@@@@@@@@@@@@tail`;
      const out = serializeGedcom(note(value), { atEscape: "all", maxLineLength: LINE_LIMIT_551 });
      for (const line of out.trimEnd().split("\n")) {
        expect(/^[^@]*(@@)*[^@]*$/.test(line.replace(/^0 @N1@ NOTE |^1 CONC /, ""))).toBe(true);
      }
      const back = parseGedcom(new TextEncoder().encode(`0 HEAD\n${out}0 TRLR\n`).buffer);
      expect(back.records[1].value).toBe(value);
    });

    it("keeps a 5.5.1 file's own CONC breaks around an escaped @", () => {
      const text = ["0 HEAD", "1 GEDC", "2 VERS 5.5.1", "0 @N1@ NOTE mail ana@@exa", "1 CONC mple.si, or @@b", "0 TRLR", ""].join("\n");
      expect(download(text)).toBe(text);
    });

    describe("text that reads like a pointer or an escape", () => {
      const file = (version: string, ...lines: string[]): string =>
        ["0 HEAD", "1 GEDC", `2 VERS ${version}`, "0 @I1@ INDI", ...lines, "0 TRLR", ""].join("\n");
      const load = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));

      it.each([
        ["7.0", "1 NOTE @@I1@"],
        ["5.5.1", "1 NOTE @@I1@@"],
      ])("an escaped @I1@ note stays text in %s, saved and re-read", (version, line) => {
        const text = file(version, line);
        expect(download(text)).toBe(text);
        for (const ds of [load(text), load(download(text))]) {
          const indi = ds.individuals.get("@I1@")!;
          expect(indi.notes).toEqual(["@I1@"]);
          expect(indi.noteRefs?.[0]?.xref).toBeUndefined();
        }
      });

      it.each(["7.0", "5.5.1"])("escapes a pointer-shaped CONT line in %s", (version) => {
        const cont = version === "7.0" ? "2 CONT @@I2@" : "2 CONT @@I2@@";
        const text = file(version, "1 NOTE see", cont);
        expect(download(text)).toBe(text);
        expect(load(download(text)).individuals.get("@I1@")!.notes).toEqual(["see\n@I2@"]);
      });

      it("doubles a leading @# in 7.0 text, but not in a date", () => {
        const text = file("7.0", "1 NOTE @@#DJULIAN@ foo", "1 BIRT", "2 DATE @#DJULIAN@ 1 JAN 1700");
        expect(download(text)).toBe(text);
        expect(load(download(text)).individuals.get("@I1@")!.notes).toEqual(["@#DJULIAN@ foo"]);
      });

      it("an edited value is read afresh, and a real pointer stays single", () => {
        const parsed = parseGedcom(new TextEncoder().encode(file("7.0", "1 NOTE @@I1@", "1 FAMS @F1@")).buffer);
        const indi = parsed.records[1];
        const [note, fams] = indi.children;
        expect(cloneNode(note).atText).toBe("@I1@");
        note.value = "@N2@";
        const out = serializeGedcom(parsed.records, downloadOptions(parsed));
        expect(out).toContain("1 NOTE @N2@\n1 FAMS @F1@\n");
        expect(serializeGedcom([fams], { atEscape: "all" })).toBe("0 FAMS @F1@\n");
      });
    });
  });

  it("renders an inserted node tree at the right depth (ignores node.level)", () => {
    const text = serializeGedcom([
      {
        level: 99, // deliberately wrong: depth comes from tree position
        xref: "@I9@",
        tag: "INDI",
        children: [
          { level: 0, tag: "NAME", value: "Ana /Kos/", children: [] },
          {
            level: 0,
            tag: "BIRT",
            children: [{ level: 0, tag: "DATE", value: "1900", children: [] }],
          },
        ],
      },
    ]);
    expect(text).toBe("0 @I9@ INDI\n1 NAME Ana /Kos/\n1 BIRT\n2 DATE 1900\n");
  });
});

describe("archive-source shapes round-trip", () => {
  // The corpus fixtures carry none of the structures the app itself *writes*
  // (REPO > CALN > MEDI, second CALN, DATA > EVEN coverage, NOTE > PRIV,
  // multi-FILE OBJE, CROP) — these two synthetic files guard exactly those,
  // so serializer/parser damage to the app's own output can't slip through.
  const ARCHIVE_551 = [
    "0 HEAD",
    "1 GEDC",
    "2 VERS 5.5.1",
    "1 CHAR UTF-8",
    "0 @I1@ INDI",
    "1 NAME Janez /Novak/",
    "1 BIRT",
    "2 DATE 12 MAR 1841",
    "2 SOUR @S1@",
    "3 PAGE 12",
    "3 QUAY 2",
    "2 OBJE @O1@",
    "0 @S1@ SOUR",
    "1 TITL Krstna knjiga 1830-1850",
    "1 AUTH Župnija Kranj",
    "1 DATA",
    "2 AGNC Nadškofijski arhiv Ljubljana",
    "2 EVEN BIRT, CHR",
    "3 DATE FROM 1830 TO 1850",
    "3 PLAC Kranj, Slovenija",
    "1 FILN 04120",
    "1 NOTE Vir prepisan iz izvirnika",
    "2 PRIV Y",
    "1 OBJE @O1@",
    "1 REPO @R1@",
    "2 CALN 007548250",
    "3 MEDI microfilm",
    "2 CALN 04120-b",
    "0 @O1@ OBJE",
    "1 FILE krst-1841.jpg",
    "2 FORM jpg",
    "3 TYPE photo",
    "2 TITL Krstni list",
    "1 FILE https://data.matricula-online.eu/sl/x/04120/?pg=12",
    "2 FORM htm",
    "1 _POSITION 10 20 300 200",
    "0 @R1@ REPO",
    "1 NAME Nadškofijski arhiv Ljubljana",
    "1 ADDR Krekov trg 1",
    "2 CONT 1000 Ljubljana",
    "1 WWW https://nadskofija-ljubljana.si/arhiv/",
    "0 TRLR",
    "",
  ].join("\n");

  const ARCHIVE_70 = [
    "0 HEAD",
    "1 GEDC",
    "2 VERS 7.0",
    "0 @I1@ INDI",
    "1 NAME Janez /Novak/",
    "1 OBJE @O1@",
    "2 CROP",
    "3 TOP 10",
    "3 LEFT 20",
    "3 WIDTH 300",
    "3 HEIGHT 200",
    "0 @O1@ OBJE",
    "1 FILE poroka.jpg",
    "2 FORM image/jpeg",
    "3 MEDI PHOTO",
    "2 TITL Poročna slika",
    "1 FILE https://example.com/scan.jpg",
    "2 FORM image/jpeg",
    "0 TRLR",
    "",
  ].join("\n");

  it("5.5.1: CALN/MEDI, second CALN, coverage EVEN, NOTE>PRIV and a two-FILE OBJE survive byte-identically", () => {
    expect(roundTrip(ARCHIVE_551)).toBe(ARCHIVE_551);
  });

  it("7.0: CROP region and per-FILE FORM/MEDI/TITL survive byte-identically", () => {
    expect(roundTrip(ARCHIVE_70)).toBe(ARCHIVE_70);
  });

  it("parses the shapes into the structures the app reads, not just lines", () => {
    const parsed = parseGedcom(new TextEncoder().encode(ARCHIVE_551).buffer);
    expect(parsed.warnings.filter((w) => w.kind === "syntax")).toEqual([]);
    const source = parsed.records.find((r) => r.xref === "@S1@")!;
    const repoLink = source.children.find((c) => c.tag === "REPO")!;
    const calns = repoLink.children.filter((c) => c.tag === "CALN");
    expect(calns.map((c) => c.value)).toEqual(["007548250", "04120-b"]);
    expect(calns[0].children[0]).toMatchObject({ tag: "MEDI", value: "microfilm" });
    const obje = parsed.records.find((r) => r.xref === "@O1@")!;
    expect(obje.children.filter((c) => c.tag === "FILE")).toHaveLength(2);
  });
});

describe("serializeGedcomBlob", () => {
  // More records than one part holds, so the joins between parts are covered.
  const many = (n: number): GedNode[] => [
    { level: 0, tag: "HEAD", children: [{ level: 1, tag: "CHAR", value: "UTF-8", children: [] }] },
    ...Array.from({ length: n }, (_, i): GedNode => ({
      level: 0, xref: `@I${i}@`, tag: "INDI",
      children: [{ level: 1, tag: "NAME", value: `Črt${i} /Žagar/`, children: [] }],
    })),
    { level: 0, tag: "TRLR", children: [] },
  ];

  it("holds the bytes of the text serializeGedcom writes, whatever the options", async () => {
    const records = many(4500);
    for (const opts of [
      {},
      { eol: "\r\n", bom: true },
      { eol: "\r\n", finalNewline: false },
      { maxLineLength: LINE_LIMIT_551, atEscape: "all" as const },
    ]) {
      // As bytes: reading a Blob back as text would drop the byte-order mark.
      const bytes = new Uint8Array(await serializeGedcomBlob(records, opts).arrayBuffer());
      // Compared as buffers: `toEqual` walks a typed array element by element.
      const want = new TextEncoder().encode(serializeGedcom(records, opts));
      expect(Buffer.from(bytes).equals(Buffer.from(want)), JSON.stringify(opts)).toBe(true);
    }
  });

  it("writes the byte-order mark once, as bytes", async () => {
    const bytes = new Uint8Array(await serializeGedcomBlob(many(2), { bom: true }).arrayBuffer());
    expect([...bytes.slice(0, 4)]).toEqual([0xef, 0xbb, 0xbf, 0x30]);
  });

  it("writes a file with no records as serializeGedcom does", async () => {
    expect(await serializeGedcomBlob([]).text()).toBe(serializeGedcom([]));
  });
});
