import { describe, expect, it } from "vitest";
import { parseGedcom } from "../../gedcom/parser";
import { buildDataset } from "../../gedcom/builder";
import { childText, firstChild } from "../../gedcom/node";
import { rebuildIndividual, repoRecordEditFields, setRepoRecordFields, setSourceRecordFields, sourceRecordEditFields } from "../../gedcom/edit";
import { validateConformance } from "../../tools/conformance/conformance";
import { createStandaloneSource, pageObjeTitle } from "./standaloneSource";

function buildFromText(text: string) {
  const buf = new TextEncoder().encode(text);
  const parsed = parseGedcom(buf.buffer);
  return buildDataset(parsed);
}

const BASE = [
  "0 HEAD",
  "1 GEDC",
  "2 VERS 5.5.1",
  "0 @I1@ INDI",
  "1 NAME Janez /Novak/",
  "1 SEX M",
  "0 TRLR",
  "",
].join("\n");

describe("createStandaloneSource", () => {
  it("creates a SOUR record cited by nothing, with an OBJE for the URL", () => {
    const ds = buildFromText(BASE);
    const { sourceXref, pageObjeXref, extraPatches } = createStandaloneSource(
      ds.records,
      { title: "Krstna knjiga", author: "Župnija Šenčur", url: "https://example.com/book/?pg=11", page: "11" },
      { sourceLayout: "auto" },
    );

    const source = ds.records.find((r) => r.tag === "SOUR" && r.xref === sourceXref)!;
    expect(childText(source, "TITL")).toBe("Krstna knjiga");
    expect(childText(source, "AUTH")).toBe("Župnija Šenčur");
    expect(firstChild(source, "OBJE")?.value).toBe(pageObjeXref);
    const obje = ds.records.find((r) => r.tag === "OBJE" && r.xref === pageObjeXref)!;
    // The link belongs to no recognized site, so the page image is named
    // after the source it is a page of.
    expect(childText(firstChild(obje, "FILE")!, "TITL")).toBe("#11 - Krstna knjiga");
    // Nothing cites the new source — it stands alone in the file.
    expect(ds.records.some((r) => r.children.some((c) => c.tag === "SOUR" && c.value === sourceXref))).toBe(false);

    // Every created record carries an undoable before:null patch.
    const created = extraPatches.filter((p) => p.type === "record" && p.before === null).map((p) => p.id);
    expect(created).toContain(sourceXref);
    expect(created).toContain(pageObjeXref);
  });

  it("creates a title-only source without any OBJE", () => {
    const ds = buildFromText(BASE);
    const { sourceXref, pageObjeXref, extraPatches } = createStandaloneSource(
      ds.records,
      { title: "Družinski arhiv Novak" },
      { sourceLayout: "auto" },
    );
    expect(pageObjeXref).toBeUndefined();
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
    expect(extraPatches).toHaveLength(1);
    expect(extraPatches[0].id).toBe(sourceXref);
  });

  it("writes PLAC and AGNC on the record in a main that writes flat source fields", () => {
    const ds = buildFromText(BASE.replace("0 TRLR", "0 @S9@ SOUR\n1 TITL Old\n1 PLAC Lj\n0 TRLR"));
    const { sourceXref } = createStandaloneSource(
      ds.records,
      { title: "Poročna knjiga", place: "Kranj", agency: "Župnija" },
      { sourceLayout: "auto" },
    );
    const source = ds.records.find((r) => r.tag === "SOUR" && r.xref === sourceXref)!;
    expect(childText(source, "PLAC")).toBe("Kranj");
    expect(childText(source, "AGNC")).toBe("Župnija");
  });

  for (const version of ["5.5.1", "7.0"] as const) {
    it(`states a place and agency in DATA where the ${version} main writes no flat fields`, () => {
      const ds = buildFromText(BASE.replace("2 VERS 5.5.1", `2 VERS ${version}`));
      const { sourceXref } = createStandaloneSource(
        ds.records,
        { title: "Matične knjige - Deaths 1850-1860", place: "Kranj", agency: "Župnija" },
        { sourceLayout: "auto", sourceCoverage: "auto" },
      );
      const source = ds.records.find((r) => r.tag === "SOUR" && r.xref === sourceXref)!;
      expect(firstChild(source, "PLAC")).toBeUndefined();
      expect(firstChild(source, "AGNC")).toBeUndefined();
      const data = firstChild(source, "DATA")!;
      expect(childText(data, "AGNC")).toBe("Župnija");
      expect(childText(firstChild(data, "EVEN")!, "PLAC")).toBe("Kranj");
      expect(validateConformance(ds).filter((i) => i.recordTag === "SOUR")).toEqual([]);
      // Strict target: the same standard form.
      const strict = buildFromText(BASE);
      const s = createStandaloneSource(strict.records, { title: "Plain", place: "Kranj", agency: "Župnija" }, { sourceLayout: "auto", standard: version });
      const rec = strict.records.find((r) => r.xref === s.sourceXref)!;
      // No register to state the place under: a strict target drops it.
      expect(rec.children.map((c) => c.tag)).toEqual(["TITL", "DATA"]);
    });
  }
});

describe("createStandaloneSource repository choice", () => {
  const WITH_REPO = [
    "0 HEAD",
    "1 GEDC",
    "2 VERS 5.5.1",
    "0 @R1@ REPO",
    "1 NAME Nadškofijski arhiv Ljubljana",
    "0 TRLR",
    "",
  ].join("\n");

  it("links the chosen existing repository", () => {
    const ds = buildFromText(WITH_REPO);
    const { sourceXref } = createStandaloneSource(
      ds.records,
      { title: "Krstna knjiga", repoXref: "@R1@" },
      { sourceLayout: "auto" },
    );
    const source = ds.records.find((r) => r.xref === sourceXref)!;
    expect(firstChild(source, "REPO")?.value).toBe("@R1@");
    expect(ds.records.filter((r) => r.tag === "REPO")).toHaveLength(1);
  });

  it("creates the recognized site's repository on demand", () => {
    const ds = buildFromText(WITH_REPO);
    const { sourceXref, extraPatches } = createStandaloneSource(
      ds.records,
      { title: "Seznam ulic", url: "https://www.dlib.si/details/URN:NBN:SI:DOC-X", site: "dlib", repoCreateSite: true },
      { sourceLayout: "auto" },
    );
    const source = ds.records.find((r) => r.xref === sourceXref)!;
    const repo = ds.records.find((r) => r.tag === "REPO" && childText(r, "NAME")?.startsWith("dLib.si"))!;
    expect(firstChild(source, "REPO")?.value).toBe(repo.xref);
    expect(extraPatches.some((p) => p.id === repo.xref && p.before === null)).toBe(true);
  });

  it("an edited proposal name still creates the *site's* repository, WWW and all", () => {
    const ds = buildFromText(WITH_REPO);
    const { sourceXref } = createStandaloneSource(
      ds.records,
      {
        title: "Chicago, Cook, Illinois, United States records",
        url: "https://www.familysearch.org/ark:/61903/3:1:3QHJ-5QHW-FSYM-6",
        site: "familysearch",
        repoCreateSite: true,
        repoCreateName: "FamilySearch - Chicago (Cook) records",
        collection: "Chicago, Cook, Illinois, United States records",
      },
      { sourceLayout: "auto" },
    );
    const source = ds.records.find((r) => r.xref === sourceXref)!;
    const repo = ds.records.find((r) => r.tag === "REPO" && childText(r, "NAME") === "FamilySearch - Chicago (Cook) records")!;
    expect(firstChild(source, "REPO")?.value).toBe(repo.xref);
    // The dialog's name, the site's WWW — not a bare hand-named record.
    expect(childText(repo, "WWW")).toBe("https://www.familysearch.org/");
  });

  it("creates a hand-named repository and links the new source to it", () => {
    const ds = buildFromText(WITH_REPO);
    const { sourceXref, extraPatches } = createStandaloneSource(
      ds.records,
      { title: "Družinski arhiv", repoCreateName: "Župnijski arhiv Šenčur", repoCaln: "K 3" },
      { sourceLayout: "auto" },
    );
    const source = ds.records.find((r) => r.xref === sourceXref)!;
    const repo = ds.records.find((r) => r.tag === "REPO" && childText(r, "NAME") === "Župnijski arhiv Šenčur")!;
    expect(firstChild(source, "REPO")?.value).toBe(repo.xref);
    expect(firstChild(firstChild(source, "REPO")!, "CALN")?.value).toBe("K 3");
    expect(extraPatches.some((p) => p.id === repo.xref && p.before === null)).toBe(true);
  });

  it("an explicit no-repository choice suppresses the automatic site repo", () => {
    const ds = buildFromText(WITH_REPO);
    const { sourceXref } = createStandaloneSource(
      ds.records,
      { title: "Seznam ulic", url: "https://www.dlib.si/details/URN:NBN:SI:DOC-X", site: "dlib", repoXref: "" },
      { sourceLayout: "repository" },
    );
    const source = ds.records.find((r) => r.xref === sourceXref)!;
    expect(firstChild(source, "REPO")).toBeUndefined();
    expect(ds.records.filter((r) => r.tag === "REPO")).toHaveLength(1); // only the pre-existing one
  });
});

describe("pageObjeTitle", () => {
  it("titles a recognized site's page image as `#page - title`", () => {
    expect(pageObjeTitle("matricula", "Krstna knjiga", "11")).toBe("#11 - Krstna knjiga");
    expect(pageObjeTitle("matricula", "Krstna knjiga", undefined)).toBe("Krstna knjiga");
  });

  it("names an unrecognized link's page image after its source", () => {
    // No site knows the link, but the source's title is that page's own name.
    expect(pageObjeTitle(undefined, "Soška fronta | WW 1", undefined)).toBe("Soška fronta | WW 1");
    expect(pageObjeTitle(undefined, "Krstna knjiga", "11")).toBe("#11 - Krstna knjiga");
    // Nothing to build on: the media keeps no title of its own.
    expect(pageObjeTitle(undefined, undefined, "11")).toBeUndefined();
  });

  it("a FamilySearch page is `#film-image - title`, minus the collection tail", () => {
    // The number the link's `i=` or the lookup gave is the film's own; the
    // collection the title ends with stays on the source alone.
    expect(
      pageObjeTitle(
        "familysearch",
        "Ravna Gora - Births (Rođeni) 1759-1812 - Croatia, Church Books, 1516-1994",
        undefined,
        "16",
        "Croatia, Church Books, 1516-1994",
      ),
    ).toBe("#16 - Ravna Gora - Births (Rođeni) 1759-1812");
    // A title that does not end with the collection is kept whole.
    expect(pageObjeTitle("familysearch", "Births 1759-1812, Ravna Gora", undefined, "16")).toBe(
      "#16 - Births 1759-1812, Ravna Gora",
    );
    // The hand-editable page field could hold the book's printed page — the
    // film does not count those, so it never becomes the number.
    expect(pageObjeTitle("familysearch", "Births 1759-1812, Ravna Gora", "56")).toBe("Births 1759-1812, Ravna Gora");
    // A pasted citation's worded entry is not a number the film counts.
    expect(pageObjeTitle("familysearch", "Births 1759-1812, Ravna Gora", undefined, "Entry for Ana Renko")).toBe(
      "Births 1759-1812, Ravna Gora",
    );
  });
});

describe("repoXref on setSourceRecordFields / setRepoRecordFields", () => {
  it("sets, prefills and clears the source's REPO link", () => {
    const ds = buildFromText(BASE);
    const { sourceXref } = createStandaloneSource(ds.records, { title: "X" }, { sourceLayout: "auto" });
    const source = ds.records.find((r) => r.xref === sourceXref)!;
    ds.records.push({ level: 0, xref: "@R9@", tag: "REPO", children: [{ level: 1, tag: "NAME", value: "Arhiv", children: [] }] });

    setSourceRecordFields(ds.records, source, { repoXref: "@R9@" });
    expect(firstChild(source, "REPO")?.value).toBe("@R9@");
    expect(sourceRecordEditFields(ds.records, source).repoXref).toBe("@R9@");

    setSourceRecordFields(ds.records, source, { repoXref: "" });
    expect(firstChild(source, "REPO")).toBeUndefined();
    expect(sourceRecordEditFields(ds.records, source).repoXref).toBe("");
  });

  it("repoCreateName creates the repository and re-points the source's link", () => {
    const ds = buildFromText(BASE);
    const { sourceXref } = createStandaloneSource(ds.records, { title: "X", repoXref: "@R9@" }, { sourceLayout: "auto" });
    const source = ds.records.find((r) => r.xref === sourceXref)!;
    ds.records.push({ level: 0, xref: "@R9@", tag: "REPO", children: [{ level: 1, tag: "NAME", value: "Arhiv", children: [] }] });

    setSourceRecordFields(ds.records, source, { repoCreateName: "Občinski arhiv Kranj" });
    const repo = ds.records.find((r) => r.tag === "REPO" && childText(r, "NAME") === "Občinski arhiv Kranj")!;
    expect(repo).toBeDefined();
    expect(firstChild(source, "REPO")?.value).toBe(repo.xref);
  });

  it("edits a repository's fields — NAME first, multi-line address, clear removes lines", () => {
    const ds = buildFromText(BASE);
    const repo = { level: 0, xref: "@R1@", tag: "REPO", children: [{ level: 1, tag: "NAME", value: "Staro ime", children: [] }] };
    ds.records.push(repo);

    setRepoRecordFields(ds.records, repo, {
      name: "Nadškofijski arhiv",
      addr: "Krekov trg 1\n1000 Ljubljana",
      phone: "01 234 56 78",
      email: "arhiv@rkc.si",
      url: "https://nadskofija-ljubljana.si/arhiv/",
      note: "Odprt ob sredah.",
    });
    expect(repo.children[0]).toMatchObject({ tag: "NAME", value: "Nadškofijski arhiv" });
    const addr = repo.children.find((c) => c.tag === "ADDR")!;
    expect(addr.value).toBe("Krekov trg 1");
    expect(addr.children[0]).toMatchObject({ tag: "CONT", value: "1000 Ljubljana" });
    expect(repo.children.map((c) => c.tag)).toEqual(["NAME", "ADDR", "PHON", "EMAIL", "WWW", "NOTE"]);

    const fields = repoRecordEditFields(ds.records, repo);
    expect(fields.addr).toBe("Krekov trg 1\n1000 Ljubljana");
    expect(fields.email).toBe("arhiv@rkc.si");

    // "" clears a line; undefined leaves it untouched.
    setRepoRecordFields(ds.records, repo, { url: "", addr: "" });
    expect(repo.children.some((c) => c.tag === "WWW" || c.tag === "ADDR")).toBe(false);
    expect(repo.children.some((c) => c.tag === "PHON")).toBe(true);
  });

  it("a repo edit reaches citations resolved after it (cache bumped)", () => {
    // The repo index is a snapshot of each REPO's NAME/WWW; without the bump,
    // a rebuilt person kept resolving its citation's repo-fallback URL against
    // the pre-edit snapshot for the rest of the session.
    const ds = buildFromText([
      "0 HEAD",
      "1 GEDC",
      "2 VERS 5.5.1",
      "0 @I1@ INDI",
      "1 NAME Test /Person/",
      "1 BIRT",
      "2 SOUR @S1@",
      "0 @S1@ SOUR",
      "1 TITL Census",
      "1 REPO @R1@",
      "0 @R1@ REPO",
      "1 NAME Archive",
      "1 WWW https://old.example.com/",
      "0 TRLR",
      "",
    ].join("\n"));
    const indi = ds.individuals.get("@I1@")!;
    // Warm the cache the way any prior edit commit would.
    expect(rebuildIndividual(ds, indi).events[0].sources?.[0].url).toBe("https://old.example.com/");
    const repo = ds.records.find((r) => r.tag === "REPO" && r.xref === "@R1@")!;
    setRepoRecordFields(ds.records, repo, { url: "https://new.example.com/" });
    expect(rebuildIndividual(ds, indi).events[0].sources?.[0].url).toBe("https://new.example.com/");
  });

  it("writes and clears the CALN call number on the source's REPO link", () => {
    const ds = buildFromText(BASE);
    const { sourceXref } = createStandaloneSource(
      ds.records,
      { title: "Krstna knjiga", repoXref: "@R1@", repoCaln: "ŽA Šenčur, K 3" },
      { sourceLayout: "auto" },
    );
    const source = ds.records.find((r) => r.xref === sourceXref)!;
    const repoLink = firstChild(source, "REPO")!;
    expect(firstChild(repoLink, "CALN")?.value).toBe("ŽA Šenčur, K 3");
    expect(sourceRecordEditFields(ds.records, source).repoCaln).toBe("ŽA Šenčur, K 3");

    setSourceRecordFields(ds.records, source, { repoXref: "@R1@", repoCaln: "" });
    expect(firstChild(repoLink, "CALN")).toBeUndefined();
  });
});

describe("createStandaloneSource in a file that cites pages by their link", () => {
  it("writes no page image and hands the link back as the citation's page", () => {
    const ds = buildFromText(BASE);
    const { sourceXref, page, pageObjeXref } = createStandaloneSource(
      ds.records,
      { title: "Krstna knjiga", url: "https://example.com/book/?pg=11", page: "11" },
      { sourceLayout: "auto", citationPage: "url" },
    );
    const source = ds.records.find((r) => r.tag === "SOUR" && r.xref === sourceXref)!;
    expect(childText(source, "TITL")).toBe("Krstna knjiga");
    expect(firstChild(source, "OBJE")).toBeUndefined();
    expect(pageObjeXref).toBeUndefined();
    expect(page).toBe("https://example.com/book/?pg=11");
    expect(ds.records.some((r) => r.tag === "OBJE")).toBe(false);
  });
});
