import { describe, expect, it } from "vitest";
import {
  canonicalArolsenUrl,
  familySearchPageUrl,
  linkKey,
  parseArolsenUrl,
  parseFamilySearchUrl,
  parseIndeksUrl,
  rewriteLinkLang,
  withMatriculaLang,
} from "./links";

describe("linkKey — Croatian Genealogical Index", () => {
  it("reads its links like the Slovenian index's, as records of their own", () => {
    const hr = "https://indeks.rodoslovlje.hr/?t=person&n=Ivan&c=Emil&id=@I8665@";
    expect(parseIndeksUrl(hr)).toMatchObject({ index: "hr", contributor: "Emil", id: "I8665" });
    expect(linkKey(hr)).toBe("https://indeks.rodoslovlje.hr/?c=emil&id=i8665");
    expect(linkKey(hr.replace("rodoslovlje.hr", "rodoslovje.si"))).not.toBe(linkKey(hr));
  });
});

describe("linkKey — Slovenian Genealogical Index", () => {
  it("keys a person link by contributor and id, not by view or search hints", () => {
    const a = linkKey("https://indeks.rodoslovje.si/?t=descendants&n=Matija&sn=Slobodnik&dob=21%20SEP%201726&c=Renko&id=@@60899836@@");
    expect(linkKey("https://indeks.rodoslovje.si/?t=tree&c=Renko&id=%4060899836%40")).toBe(a);
    expect(linkKey("https://indeks.rodoslovje.si/?t=tree&c=Renko&id=@60899837@")).not.toBe(a);
    expect(linkKey("https://indeks.rodoslovje.si/?t=tree&c=Hawlina&id=@60899836@")).not.toBe(a);
  });
});

describe("withMatriculaLang", () => {
  it("rewrites the language even when the stored URL's host is uppercase", () => {
    // Detection lowercases first, but the rewrite runs on the URL as stored —
    // a case-sensitive regex made this pair a silent no-op.
    expect(withMatriculaLang("HTTPS://DATA.matricula-online.eu/de/slovenia/x/", "sl")).toBe(
      "HTTPS://DATA.matricula-online.eu/sl/slovenia/x/",
    );
    expect(
      rewriteLinkLang("https://DATA.matricula-online.eu/de/slovenia/x/", { matricula: "sl", geneanet: undefined }),
    ).toBe("https://DATA.matricula-online.eu/sl/slovenia/x/");
  });
});

describe("parseFamilySearchUrl", () => {
  it("parses a language-prefixed ark the same as the plain form", () => {
    // FamilySearch sometimes writes the UI language ahead of the ark; the
    // parser and linkKey must agree that this is the same image page.
    const plain = parseFamilySearchUrl(
      "https://www.familysearch.org/ark:/61903/3:1:3QSQ-G99F-FHWS?i=555&cat=123456",
    );
    const prefixed = parseFamilySearchUrl(
      "https://www.familysearch.org/de/ark:/61903/3:1:3QSQ-G99F-FHWS?i=555&cat=123456",
    );
    expect(plain).toEqual({ kind: "image", ark: "3:1:3QSQ-G99F-FHWS", cat: "123456", cc: undefined, image: "555" });
    expect(prefixed).toEqual(plain);
  });

  it("parses a language-prefixed record ark as a record, not the tree", () => {
    expect(parseFamilySearchUrl("https://familysearch.org/sl/ark:/61903/1:1:JFVN-KMV")).toEqual({
      kind: "record",
      ark: "1:1:JFVN-KMV",
    });
  });

  it("still answers tree for non-ark FamilySearch pages", () => {
    expect(parseFamilySearchUrl("https://www.familysearch.org/tree/person/details/KWC1-234")).toEqual({ kind: "tree" });
  });
});

describe("familySearchPageUrl", () => {
  it("folds a language-prefixed ark to the canonical stored form, keeping i/cat", () => {
    expect(familySearchPageUrl("http://www.familysearch.org/de/ark:/61903/3:1:3QSQ-G99F-FHWS?i=555&cat=123456&view=explore")).toBe(
      "https://www.familysearch.org/ark:/61903/3:1:3QSQ-G99F-FHWS?i=555&cat=123456",
    );
  });
});

describe("linkKey", () => {
  it("folds http and https copies of one page to the same key", () => {
    expect(linkKey("http://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/04120/?pg=56")).toBe(
      linkKey("https://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/04120/?pg=56"),
    );
  });

  it("folds scheme, host case, trailing slash and Matricula language together", () => {
    expect(linkKey("HTTP://DATA.matricula-online.eu/de/slovenia/ljubljana/kranj/04120/")).toBe(
      linkKey("https://data.matricula-online.eu/sl/slovenia/ljubljana/kranj/04120"),
    );
  });

  it("keys a language-prefixed FamilySearch ark the same as its www form", () => {
    expect(linkKey("https://www.familysearch.org/de/ark:/61903/3:1:3QSQ-G99F-FHWS?i=555&cat=123456")).toBe(
      linkKey("http://familysearch.org/ark:/61903/3:1:3qsq-g99f-fhws?cat=123456"),
    );
  });

  it("keeps different pages distinct", () => {
    expect(linkKey("https://data.matricula-online.eu/sl/x/?pg=56")).not.toBe(
      linkKey("https://data.matricula-online.eu/sl/x/?pg=57"),
    );
  });

  it("keeps case-sensitive resource ids distinct through the fold", () => {
    expect(linkKey("https://books.google.com/books/about/Poezije.html?id=0F9EAAAAIAAJ")).not.toBe(
      linkKey("https://books.google.com/books/about/Poezije.html?id=0f9eaaaaiaaj"),
    );
    expect(linkKey("https://www.youtube.com/watch?v=AbCdEf12345")).not.toBe(
      linkKey("https://www.youtube.com/watch?v=abcdef12345"),
    );
  });
});

describe("Arolsen Archives links", () => {
  const HIT = "https://collections.arolsen-archives.org/en/search/person/130430999?s=kazimir%20cegnar&t=532946&p=0";

  it("reads a person hit: the document, its archive unit and the search", () => {
    expect(parseArolsenUrl(HIT)).toEqual({ kind: "person", lang: "en", id: "130430999", unit: "532946", search: "kazimir cegnar" });
    expect(parseArolsenUrl("https://collections.arolsen-archives.org/de/document/10004563")).toEqual({
      kind: "document",
      lang: "de",
      id: "10004563",
    });
    expect(parseArolsenUrl("https://collections.arolsen-archives.org/en/archive/1-1-6-1_805460009")?.kind).toBe("archive");
    expect(parseArolsenUrl("https://arolsen-archives.org/en/search-explore/")).toBeUndefined();
  });

  it("drops the search and the page from the stored form, keeping the unit", () => {
    expect(canonicalArolsenUrl(HIT)).toBe("https://collections.arolsen-archives.org/en/search/person/130430999?t=532946");
  });

  it("keys one page the same whatever search or language led to it", () => {
    expect(linkKey(HIT)).toBe(
      linkKey("https://collections.arolsen-archives.org/de/search/person/130430999?t=532946&s=cegnar&p=2"),
    );
    expect(linkKey(HIT)).not.toBe(
      linkKey("https://collections.arolsen-archives.org/en/search/person/10004561?s=kazimir%20cegnar&t=2011314&p=0"),
    );
  });
});
