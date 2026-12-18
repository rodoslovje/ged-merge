import { describe, expect, it } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { serializeGedcom } from "../gedcom/serialize";
import { inferMainProfile } from "./profile";
import { normalizeDataset } from "./normalize";

const dataset = (text: string) => buildDataset(parseGedcom(new TextEncoder().encode(text).buffer));
const tagMain = dataset("0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Marija /Kovač/\n2 _MARNM Maček\n0 TRLR\n");
const recordMain = dataset("0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Marija /Težak/\n1 NAME /Simonič/\n2 TYPE married\n0 TRLR\n");

describe("name-variant reshaping keeps what the name says", () => {
  it("leaves a married-name record with a citation and note as a record", () => {
    const compare = dataset(
      "0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Mary /Brown/\n1 NAME Mary /Smith/\n2 TYPE married\n2 SOUR @S1@\n3 PAGE p.12\n2 NOTE from the banns\n" +
        "0 @S1@ SOUR\n1 TITL Banns\n0 TRLR\n",
    );
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(tagMain));
    const text = serializeGedcom(out.records);
    expect(text).toContain("1 NAME Mary /Smith/\n2 TYPE married\n2 SOUR @S1@\n3 PAGE p.12\n2 NOTE from the banns\n");
    expect(text).not.toContain("_MARNM");
  });

  it("leaves a married-name record with a given name of its own as a record", () => {
    const compare = dataset("0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Mary /Brown/\n1 NAME Maria /Smith/\n2 TYPE married\n0 TRLR\n");
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(tagMain));
    expect(serializeGedcom(out.records)).toContain("1 NAME Maria /Smith/\n2 TYPE married\n");
  });

  it("still folds a bare married-name record into the tag", () => {
    const compare = dataset("0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Mary /Brown/\n1 NAME Mary /Smith/\n2 TYPE married\n0 TRLR\n");
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(tagMain));
    expect(serializeGedcom(out.records)).toContain("1 NAME Mary /Brown/\n2 _MARNM Smith\n");
  });

  it("moves an inline tag's citation under the record it becomes", () => {
    const compare = dataset(
      "0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Ana /Novak/\n2 _MARNM Kovač\n3 SOUR @S1@\n4 PAGE 7\n0 @S1@ SOUR\n1 TITL Banns\n0 TRLR\n",
    );
    const { dataset: out } = normalizeDataset(compare, inferMainProfile(recordMain));
    expect(serializeGedcom(out.records)).toContain("1 NAME /Kovač/\n2 TYPE married\n2 SOUR @S1@\n3 PAGE 7\n");
  });
});
