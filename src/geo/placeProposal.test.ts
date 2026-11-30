import { parseNominatimResponse } from "./nominatim";
import { describe, expect, it } from "vitest";
import type { PlaceTargetFormat } from "../normalize/types";
import { buildGazetteerIndex, type GazEntry } from "./gazetteer";
import { inferPlaceParentLevels } from "./placeLevels";
import type { RnResult } from "./rn";
import {
  completesAddress,
  countryNameOf,
  placeDepthOf,
  placeDepthsOf,
  proposalFromGazEntry,
  proposalFromGov,
  proposalFromNominatim,
  proposalFromRn,
  proposalFromStreet,
  proposalKey,
  splitPlaceQuery,
  type PlaceStyle,
} from "./placeProposal";

const SLOVENIJA = new Map([["slovenia", "Slovenija"]]);

function style(over: Partial<PlaceStyle> = {}, fmt: Partial<PlaceTargetFormat> = {}): PlaceStyle {
  return {
    fmt: { layout: "structured-addr", separator: ",", countryPreferred: SLOVENIJA, ...fmt },
    depth: 3,
    language: "sl",
    ...over,
  };
}

const ZABUKOVJE: GazEntry = {
  name: "Zabukovje",
  ascii: "",
  alt: [],
  lat: 46.05,
  lon: 15.31,
  fclass: "P",
  country: "SI",
  admin1: "",
  admin: "Sevnica",
  population: 300,
  register: "SI-GURS",
};

describe("countryNameOf", () => {
  it("names a country in the UI language", () => {
    expect(countryNameOf("SI", "sl")).toBe("Slovenija");
    expect(countryNameOf("SI", "en")).toBe("Slovenia");
    expect(countryNameOf("", "en")).toBeUndefined();
  });
});

describe("placeDepthOf", () => {
  it("takes the file's modal number of jurisdiction levels", () => {
    expect(placeDepthOf(["Kranj,Kranj,Slovenija", "Bled,Bled,Slovenija", "Ljubljana,Slovenija"])).toBe(3);
    expect(placeDepthOf(["Kranj,Slovenija", "Bled,Slovenija", "Ljubljana,Ljubljana,Slovenija"])).toBe(2);
    // A file with no places yet: locality + country is the safe assumption.
    expect(placeDepthOf([])).toBe(2);
  });
});

describe("placeDepthsOf", () => {
  it("counts each country's own habit apart from the file-wide mode", () => {
    const depths = placeDepthsOf([
      "Kranj,Kranj,Slovenija",
      "Bled,Bled,Slovenija",
      "Ljubljana,Slovenija",
      "Chicago, Cook, Illinois, United States",
      "Highland, San Bernardino, California, United States",
    ]);
    expect(depths.depth).toBe(3);
    expect(depths.byCountry.get("slovenia")?.depth).toBe(3);
    expect(depths.byCountry.get("unitedstates")?.depth).toBe(4);
    // "Cook", "Illinois", "Kranj" — every parent bare of unit words.
    expect(depths.byCountry.get("unitedstates")?.bare).toBe(true);
    expect(depths.byCountry.get("slovenia")?.bare).toBe(true);
  });

  it("keys a country by its canonical token, whatever the file's spelling", () => {
    const depths = placeDepthsOf(["Cleveland, Ohio, ZDA", "Chicago, Cook, Illinois, USA"]);
    // Two spellings, one country: the mode is taken over both, ties to fewer.
    expect(depths.byCountry.get("unitedstates")?.depth).toBe(3);
  });

  it("reads a file that spells the unit out as not bare", () => {
    const depths = placeDepthsOf(["Anaheim, Orange County, California, United States"]);
    expect(depths.byCountry.get("unitedstates")?.bare).toBe(false);
  });

  it("lets the file's majority style outvote an import's stray spelling", () => {
    const depths = placeDepthsOf([
      "Chicago, Cook, Illinois, United States",
      "Highland, San Bernardino, California, United States",
      "Anaheim, Orange County, California, United States",
    ]);
    // Two bare values against one spelt out: the file's habit is bare.
    expect(depths.byCountry.get("unitedstates")?.bare).toBe(true);
    // The other way round the register's wording stays.
    const spelt = placeDepthsOf([
      "Anaheim, Orange County, California, United States",
      "Stone Lake, Washburn County, Wisconsin, United States",
      "Chicago, Cook, Illinois, United States",
    ]);
    expect(spelt.byCountry.get("unitedstates")?.bare).toBe(false);
  });

  it("claims no bareness without a parent level to learn from", () => {
    const depths = placeDepthsOf(["Ljubljana,Slovenija"]);
    expect(depths.byCountry.get("slovenia")?.bare).toBe(false);
  });

  it("leaves a place naming no country to the file-wide mode alone", () => {
    const depths = placeDepthsOf(["Zabukovje", "Zabukovje", "Kranj,Kranj,Slovenija"]);
    expect(depths.depth).toBe(1);
    expect(depths.byCountry.get("slovenia")?.depth).toBe(3);
    expect(depths.byCountry.size).toBe(1);
  });
});

describe("a gazetteer entry as a place", () => {
  it("writes the register's chain in the file's layout and country spelling", () => {
    const p = proposalFromGazEntry(ZABUKOVJE, style())!;
    expect(p.plac).toBe("Zabukovje,Sevnica,Slovenija");
    expect(p.addr).toBeUndefined();
    expect(p.coord).toEqual({ lat: 46.05, lon: 15.31 });
    expect(p.source).toBe("SI-GURS");
    expect(p.official).toBe(true);
  });

  it("drops the municipality when the file writes only locality + country", () => {
    expect(proposalFromGazEntry(ZABUKOVJE, style({ depth: 2 }))!.plac).toBe("Zabukovje,Slovenija");
  });

  it("does not let the file's own chain for the place deepen the register's answer", () => {
    // The file writes Jelovec once, one level too deep — the value the register
    // check is about to correct. Learned as the locality's chain, that value
    // would refill the register's three-part answer to the four-part original.
    const jelovec: GazEntry = { ...ZABUKOVJE, name: "Jelovec", admin: "Sodražica" };
    const hierarchy = {
      parentOf: new Map([["jelovec", ["Sodražica", "Sodražica", "Slovenija"]]]),
      localityOfStreet: new Map<string, string>(),
      knownNames: new Set(["jelovec", "sodražica", "slovenija"]),
    };
    expect(proposalFromGazEntry(jelovec, style({}, { hierarchy }))!.plac).toBe("Jelovec,Sodražica,Slovenija");
    // A file that writes four levels still gets the level the register did not
    // name filled in from its own places.
    const deeper = { ...hierarchy, parentOf: new Map([["jelovec", ["Sodražica", "Ribnica", "Slovenija"]]]) };
    expect(proposalFromGazEntry(jelovec, style({ depth: 4 }, { hierarchy: deeper }))!.plac).toBe(
      "Jelovec,Sodražica,Ribnica,Slovenija",
    );
  });

  it("keeps a locality named with a facility word ('Bela Cerkev') in its own proposal", () => {
    // The reformatter's heuristics read a leading "… cerkev/grad/…" segment as
    // a church or castle detail — right for "Mestno pokopališče Kranj", wrong
    // for the real villages Bela Cerkev, Nova Cerkev or Grad. The register
    // knows the segment is a locality, so the proposal must never lose it:
    // this entry used to surface (and would have been written!) as its
    // municipality, "Šmarješke Toplice, Slovenija".
    const belaCerkev: GazEntry = { ...ZABUKOVJE, name: "Bela Cerkev", admin: "Šmarješke Toplice" };
    const p = proposalFromGazEntry(belaCerkev, style())!;
    expect(p.plac).toBe("Bela Cerkev,Šmarješke Toplice,Slovenija");
  });

  // The chain is composed here, so what each part is is known rather than
  // guessed — worth declaring, in the wording this file already uses.
  const forms = new Map([
    ["slovenia|3", "Place,Upravna Enota,Country"],
    ["slovenia|2", "Place,Country"],
    ["|3", "Place,Region,Country"],
  ]);

  it("declares the levels with the file's own FORM wording", () => {
    expect(proposalFromGazEntry(ZABUKOVJE, style({}, { forms }))!.form).toBe("Place,Upravna Enota,Country");
  });

  it("matches the FORM to the depth actually written", () => {
    expect(proposalFromGazEntry(ZABUKOVJE, style({ depth: 2 }, { forms }))!.form).toBe("Place,Country");
  });

  it("writes no FORM for a file that writes none", () => {
    expect(proposalFromGazEntry(ZABUKOVJE, style())!.form).toBeUndefined();
  });

  it("writes no FORM where the file has never labelled this shape", () => {
    const onlyFour = new Map([["slovenia|4", "Place,A,B,Country"]]);
    expect(proposalFromGazEntry(ZABUKOVJE, style({}, { forms: onlyFour }))!.form).toBeUndefined();
  });

  it("never labels a packed PLAC, whose parts are not all jurisdictions", () => {
    const p = proposalFromGazEntry(ZABUKOVJE, style({}, { layout: "packed-plac", forms }))!;
    expect(p.form).toBeUndefined();
  });

  it("keeps the file's separator and its English country spelling", () => {
    const p = proposalFromGazEntry(
      ZABUKOVJE,
      style({ language: "en" }, { separator: ", ", countryPreferred: new Map([["slovenia", "Slovenia"]]) }),
    )!;
    expect(p.plac).toBe("Zabukovje, Sevnica, Slovenia");
  });

  it("packs everything into one PLAC for a packed-plac file", () => {
    const p = proposalFromGazEntry(ZABUKOVJE, style({}, { layout: "packed-plac" }))!;
    expect(p.plac).toBe("Zabukovje (Slovenija)");
  });

  it("labels a crowd-sourced entry with its country, not as official", () => {
    const osm: GazEntry = { ...ZABUKOVJE, register: undefined, admin: undefined };
    const p = proposalFromGazEntry(osm, style())!;
    expect(p.plac).toBe("Zabukovje,Slovenija");
    expect(p.source).toBe("SI");
    expect(p.official).toBeFalsy();
  });

  it("keeps a municipality named after its own seat, the way such files write it", () => {
    const p = proposalFromGazEntry({ ...ZABUKOVJE, name: "Sevnica" }, style())!;
    expect(p.plac).toBe("Sevnica,Sevnica,Slovenija");
  });

  it("names the level this file writes above a settlement", () => {
    // A file writing counties gets the county; the municipality would be the
    // right place at the wrong level, and would not look like its neighbours.
    const sinac: GazEntry = { ...ZABUKOVJE, name: "Sinac", country: "HR", admin: "Otočac", admin1: "09" };
    const levels = inferPlaceParentLevels(
      ["Stipernica, Krapina-Zagorje, Hrvaška"],
      buildGazetteerIndex(
        [sinac, { ...sinac, name: "Stipernica", admin: "Pregrada", admin1: "02" }],
        new Map([
          ["HR:02", ["Krapinsko-zagorska županija", "Krapinsko-zagorska", "Krapina-Zagorje"]],
          ["HR:09", ["Ličko-senjska županija", "Ličko-senjska", "Lika-Senj"]],
        ]),
      ),
    );
    expect(proposalFromGazEntry(sinac, style({ parentLevels: levels }))!.plac).toBe("Sinac,Lika-Senj,Hrvaška");
    expect(proposalFromGazEntry(sinac, style())!.plac).toBe("Sinac,Otočac,Hrvaška");
  });
});

describe("a place typed with its house in it", () => {
  it("splits the house off what a directory can answer", () => {
    expect(splitPlaceQuery("Žirovnica 7")).toEqual({ place: "Žirovnica", address: "Žirovnica 7", locality: "Žirovnica" });
    expect(splitPlaceQuery("Vrba 1, Žirovnica, Slovenija")).toEqual({
      place: "Vrba, Žirovnica, Slovenija",
      address: "Vrba 1",
      locality: "Vrba",
    });
    expect(splitPlaceQuery("Grosova ulica 18, Kranj")).toEqual({ place: "Kranj", address: "Grosova ulica 18", locality: "Kranj" });
  });

  it("leaves a place without a house as typed", () => {
    expect(splitPlaceQuery("Kranj")).toEqual({ place: "Kranj" });
    expect(splitPlaceQuery("Vrba, Žirovnica")).toEqual({ place: "Vrba, Žirovnica" });
    expect(splitPlaceQuery("Sveti Jošt nad Kranjem")).toEqual({ place: "Sveti Jošt nad Kranjem" });
  });

  const ZIROVNICA: GazEntry = { ...ZABUKOVJE, name: "Žirovnica", admin: "Žirovnica", lat: 46.4, lon: 14.14 };

  it("moves the house to ADDR when the settlement comes from a directory", () => {
    const p = proposalFromGazEntry(ZIROVNICA, style(), "Žirovnica 7")!;
    expect(p.plac).toBe("Žirovnica,Žirovnica,Slovenija");
    expect(p.addr).toBe("Žirovnica 7");
    expect(p.coord).toEqual({ lat: 46.4, lon: 14.14 });
  });

  it("keeps it in PLAC for a file that packs addresses there", () => {
    const p = proposalFromGazEntry(ZIROVNICA, style({}, { layout: "packed-plac" }), "Žirovnica 7")!;
    expect(p.addr).toBeUndefined();
    expect(p.plac).toContain("Žirovnica 7");
  });
});

describe("an address-register house as a place", () => {
  const house: RnResult = {
    coord: { lat: 46.24, lon: 14.35 },
    address: "Hafnarjeva pot 21",
    post: "4000 Kranj",
    label: "Hafnarjeva pot 21, Kranj · 4000 Kranj",
    settlement: "Kranj",
    municipality: "Kranj",
    number: 21,
  };

  it("splits the house into ADDR and the settlement into PLAC", () => {
    const p = proposalFromRn(house, style())!;
    expect(p.plac).toBe("Kranj,Kranj,Slovenija");
    expect(p.addr).toBe("Hafnarjeva pot 21");
    expect(p.coord).toEqual(house.coord);
    expect(p.source).toBe("SI-ADR");
    expect(p.detail).toBe(house.label);
  });

  it("folds the house into PLAC for a packed-plac file", () => {
    const p = proposalFromRn(house, style({}, { layout: "packed-plac" }))!;
    expect(p.plac).toBe("Kranj (Slovenija), Hafnarjeva pot 21");
    expect(p.addr).toBeUndefined();
  });

  it("keeps every number a renumbered house is written with, naming the house that answered", () => {
    const first = proposalFromRn(house, style(), "21 / 53")!;
    expect(first.addr).toBe("Hafnarjeva pot 21 / 53");
    expect(first.house).toBe("Hafnarjeva pot 21");
    expect(first.coord).toEqual(house.coord);
    // The other number's house writes the same text, and is still its own offer.
    const second = proposalFromRn({ ...house, address: "Hafnarjeva pot 53a", number: 53, suffix: "a" }, style(), "21 / 53")!;
    expect(second.addr).toBe("Hafnarjeva pot 21 / 53");
    expect(second.house).toBe("Hafnarjeva pot 53a");
    expect(proposalKey(second)).not.toBe(proposalKey(first));
    // A packed file keeps the list in PLAC, where it keeps its addresses.
    const packed = proposalFromRn(house, style({}, { layout: "packed-plac" }), "21 / 53")!;
    expect(packed.plac).toBe("Kranj (Slovenija), Hafnarjeva pot 21 / 53");
    expect(packed.house).toBe("Hafnarjeva pot 21");
    // One number written: the register's own line, as before.
    expect(proposalFromRn(house, style())!.house).toBeUndefined();
  });

  it("offers an address under a former street name under both names, the number on the one written", () => {
    const p = proposalFromRn(
      {
        ...house,
        address: "Cankarjeva cesta",
        street: "Cankarjeva cesta",
        number: 5,
        former: { name: "Aleksandrova cesta", from: 1919, to: 1941 },
      },
      style(),
    )!;
    expect(p.addr).toBe("Cankarjeva cesta / Aleksandrova cesta 5");
    expect(p.coord).toEqual(house.coord);
  });

  it("offers a house the file numbers on today's street name with both numbers", () => {
    const p = proposalFromRn(
      { ...house, address: "Cankarjeva cesta 7", street: "Cankarjeva cesta", number: 5, former: { name: "Aleksandrova cesta" } },
      style(),
    )!;
    expect(p.addr).toBe("Cankarjeva cesta 7 / Aleksandrova cesta 5");
  });

  it("proposes a street named without a house, a former one under both names", () => {
    const street = { coord: house.coord, street: "Cankarjeva cesta", settlement: "Ljubljana", municipality: "Ljubljana", houses: 12 };
    const today = proposalFromStreet(street, style())!;
    expect(today.plac).toBe("Ljubljana,Ljubljana,Slovenija");
    expect(today.addr).toBe("Cankarjeva cesta");
    expect(today.detail).toBe("Cankarjeva cesta, Ljubljana");
    const former = proposalFromStreet({ ...street, former: { name: "Aleksandrova cesta", from: 1919 } }, style())!;
    expect(former.addr).toBe("Cankarjeva cesta / Aleksandrova cesta");
    expect(former.detail).toBe("Cankarjeva cesta, Ljubljana ← Aleksandrova cesta (1919–)");
    expect(former.coord).toEqual(house.coord);
  });
});

describe("GOV and OpenStreetMap as places", () => {
  it("takes GOV's parent and carries its id — GOV names no country, so none is invented", () => {
    const p = proposalFromGov(
      { coord: { lat: 46.23, lon: 14.35 }, name: "Stražišče", label: "Stražišče · Strassdorf", govId: "object_310010", admin: "Kranj" },
      style(),
    )!;
    expect(p.plac).toBe("Stražišče,Kranj");
    expect(p.govId).toBe("object_310010");
    expect(p.source).toBe("GOV");
  });

  it("adds the division above the parent for a four-level habit", () => {
    const entry: GazEntry = {
      name: "Bektež", ascii: "", alt: [], lat: 45.4, lon: 17.9, fclass: "P",
      country: "HR", admin1: "11", admin: "Kutjevo", population: 0,
    };
    const index = buildGazetteerIndex([entry], new Map([["HR:11", ["Požeško-slavonska županija"]]]));
    const levels = inferPlaceParentLevels([], index);
    const hrStyle = (depth: number) =>
      style(
        { language: "en", parentLevels: levels, byCountry: new Map([["croatia", { depth, bare: false }]]) },
        { separator: ", ", countryPreferred: new Map([["croatia", "Croatia"]]) },
      );
    const four = proposalFromGazEntry(entry, hrStyle(4))!;
    expect(four.plac).toBe("Bektež, Kutjevo, Požeško-slavonska županija, Croatia");
    // A three-level habit keeps the one level parentOf chose — handing the
    // chain both would trim away the very level that file writes.
    const three = proposalFromGazEntry(entry, hrStyle(3))!;
    expect(three.plac).toBe("Bektež, Kutjevo, Croatia");
  });

  it("offers a street found under a former name as its town and both names", () => {
    // The real answer to "Šelenburgova 3, Ljubljana, Ljubljana, Slovenia".
    const [hit] = parseNominatimResponse(
      [
        {
          lat: "46.0516352",
          lon: "14.5031700",
          name: "Slovenska cesta",
          display_name: "Slovenska cesta, Grajski grič, Četrtna skupnost Center, Ljubljana, Upravna Enota Ljubljana, 1000, Slovenia",
          category: "highway",
          type: "service",
          address: {
            road: "Slovenska cesta",
            quarter: "Grajski grič",
            suburb: "Četrtna skupnost Center",
            city: "Ljubljana",
            municipality: "Ljubljana",
            country: "Slovenia",
          },
          namedetails: { name: "Slovenska cesta", "old_name:1876-1952": "Šelenburgova ulica;Šelenburgove ulice" },
        },
      ],
      "Šelenburgova 3, Ljubljana, Ljubljana, Slovenia",
    );
    const p = proposalFromNominatim(hit, style())!;
    expect(p.plac).toBe("Ljubljana,Ljubljana,Slovenija");
    expect(p.addr).toBe("Slovenska cesta / Šelenburgova ulica 3");
  });

  it("builds place and address from a Nominatim house, whose own name is the number", () => {
    const p = proposalFromNominatim(
      {
        coord: { lat: 46.2456, lon: 14.3312 },
        name: "21",
        label: "21, Hafnarjeva pot, Stražišče, Kranj, 4000 Kranj, Slovenija",
        admin: "Hafnarjeva pot",
        kind: "house",
        parts: { house: "21", road: "Hafnarjeva pot", locality: "Stražišče", admin: "Kranj", country: "Slovenija" },
      },
      style(),
    )!;
    expect(p.plac).toBe("Stražišče,Kranj,Slovenija");
    expect(p.addr).toBe("Hafnarjeva pot 21");
  });

  it("numbers a house off its village where no street is named", () => {
    const p = proposalFromNominatim(
      {
        coord: { lat: 46.05, lon: 15.31 },
        name: "12",
        label: "12, Zabukovje, Sevnica, Slovenija",
        kind: "house",
        parts: { house: "12", locality: "Zabukovje", admin: "Sevnica", country: "Slovenija" },
      },
      style(),
    )!;
    expect(p.plac).toBe("Zabukovje,Sevnica,Slovenija");
    expect(p.addr).toBe("Zabukovje 12");
  });

  it("prefers the structured parts over the display chain for a settlement too", () => {
    const p = proposalFromNominatim(
      {
        coord: { lat: 46.05, lon: 15.31 },
        name: "Zabukovje",
        label: "Zabukovje, Občina Sevnica, Spodnjeposavska, 8292, Slovenija",
        admin: "Občina Sevnica",
        kind: "village",
        parts: { locality: "Zabukovje", admin: "Sevnica", country: "Slovenija" },
      },
      style(),
    )!;
    expect(p.plac).toBe("Zabukovje,Sevnica,Slovenija");
    expect(p.addr).toBeUndefined();
  });

  // A house in a city neighbourhood: Nominatim names the suburb as the
  // locality and the city above it separately.
  const WALLACE = {
    coord: { lat: 41.6839, lon: -87.6339 },
    name: "11853",
    label: "11853, South Wallace Street, West Pullman, Chicago, Cook County, Illinois, United States",
    kind: "house",
    parts: {
      house: "11853",
      road: "South Wallace Street",
      locality: "West Pullman",
      town: "Chicago",
      admin: "Cook County",
      admins: ["Cook County", "Illinois"],
      country: "United States",
    },
  };

  it("a suburb's house yields the place to its city where the habit has no room for both", () => {
    const p = proposalFromNominatim(
      WALLACE,
      style(
        { byCountry: new Map([["unitedstates", { depth: 4, bare: true }]]) },
        { separator: ", ", countryPreferred: new Map([["unitedstates", "United States"]]) },
      ),
    )!;
    expect(p.plac).toBe("Chicago, Cook, Illinois, United States");
    expect(p.addr).toBe("11853 South Wallace Street");
  });

  it("keeps the suburb above its city where the file's habit has the room", () => {
    const p = proposalFromNominatim(
      WALLACE,
      style(
        { byCountry: new Map([["unitedstates", { depth: 5, bare: false }]]) },
        { separator: ", ", countryPreferred: new Map([["unitedstates", "United States"]]) },
      ),
    )!;
    expect(p.plac).toBe("West Pullman, Chicago, Cook County, Illinois, United States");
  });

  it("a town the admins already name adds no level", () => {
    const p = proposalFromNominatim(
      {
        coord: { lat: 46.2456, lon: 14.3312 },
        name: "21",
        label: "21, Hafnarjeva pot, Stražišče, Kranj, 4000 Kranj, Slovenija",
        kind: "house",
        parts: { house: "21", road: "Hafnarjeva pot", locality: "Stražišče", town: "Kranj", admin: "Kranj", country: "Slovenija" },
      },
      style(),
    )!;
    expect(p.plac).toBe("Stražišče,Kranj,Slovenija");
    expect(p.addr).toBe("Hafnarjeva pot 21");
  });

  // The Nominatim hit the multi-level chain exists for: county *and* state.
  const HIGHLAND = {
    coord: { lat: 34.1283, lon: -117.2086 },
    name: "Highland",
    label: "Highland, San Bernardino County, California, United States",
    admin: "San Bernardino County",
    kind: "city",
    parts: {
      locality: "Highland",
      admin: "San Bernardino County",
      admins: ["San Bernardino County", "California"],
      country: "United States",
    },
  };
  // Keyed like the file's real countryPreferred: by canonical token.
  const US = new Map([["unitedstates", "United States"]]);

  it("writes county and state for a file whose places carry four levels", () => {
    const p = proposalFromNominatim(HIGHLAND, style({ depth: 4 }, { separator: ", ", countryPreferred: US }))!;
    expect(p.plac).toBe("Highland, San Bernardino County, California, United States");
  });

  it("keeps the level nearest the country for a three-level file", () => {
    // A depth-3 American file writes "place, state, country" — the state is
    // what such files keep, not the county or the township.
    const p = proposalFromNominatim(HIGHLAND, style({ depth: 3 }, { separator: ", ", countryPreferred: US }))!;
    expect(p.plac).toBe("Highland, California, United States");
  });

  const NORTH_AURORA = {
    coord: { lat: 41.806, lon: -88.3273 },
    name: "North Aurora",
    label: "North Aurora, Aurora Township, Kane County, Illinois, 60542, United States",
    admin: "Aurora Township",
    kind: "village",
    parts: {
      locality: "North Aurora",
      admin: "Aurora Township",
      admins: ["Aurora Township", "Kane County", "Illinois"],
      country: "United States",
    },
  };

  it("writes each country at the file's own depth for that country", () => {
    // The file is mostly three-level Slovenian places, but writes its American
    // ones in four — a proposal follows the habit of the country it is in.
    const byCountry = new Map([["unitedstates", { depth: 4, bare: false }]]);
    const p = proposalFromNominatim(
      NORTH_AURORA,
      style(
        { depth: 3, byCountry },
        {
          separator: ", ",
          countryPreferred: US,
          // The file's own FORM wording for four-level American places: the
          // label is keyed by country and written depth, so it follows along.
          forms: new Map([["unitedstates|4", "Place,County,State,Country"]]),
        },
      ),
    )!;
    // Four levels despite the file-wide mode of three — and the township, the
    // level American files omit, is the one the trim drops.
    expect(p.plac).toBe("North Aurora, Kane County, Illinois, United States");
    expect(p.form).toBe("Place,County,State,Country");
  });

  it("writes a country answered in another language in the file's own spelling", () => {
    // A register asked in the wrong language (or a display line in the
    // reader's) says "Združene države Amerike"; the alias table maps it to the
    // file's "United States", and the country's depth habit applies with it.
    const byCountry = new Map([["unitedstates", { depth: 4, bare: true }]]);
    const p = proposalFromNominatim(
      {
        coord: { lat: 45.845, lon: -91.545 },
        name: "Town of Stone Lake",
        label: "Town of Stone Lake, Washburn County, Wisconsin, Združene države Amerike",
        admin: "Washburn County",
        kind: "village",
        parts: {
          locality: "Town of Stone Lake",
          admin: "Washburn County",
          admins: ["Washburn County", "Wisconsin"],
          country: "Združene države Amerike",
        },
      },
      style({ depth: 3, byCountry }, { separator: ", ", countryPreferred: US }),
    )!;
    expect(p.plac).toBe("Town of Stone Lake, Washburn, Wisconsin, United States");
  });

  it("writes an American house with the number first, as its file does", () => {
    // Composed the other way round it read "South Eggleston Avenue 12100" —
    // a Slovenian address wearing American words.
    const byCountry = new Map([["unitedstates", { depth: 5, bare: true }]]);
    const p = proposalFromNominatim(
      {
        coord: { lat: 41.6764, lon: -87.6355 },
        name: "12100",
        label: "12100, South Eggleston Avenue, West Pullman, Chicago, Cook County, Illinois, United States",
        admin: "South Eggleston Avenue",
        kind: "house",
        parts: {
          house: "12100",
          road: "South Eggleston Avenue",
          locality: "West Pullman",
          admin: "Chicago",
          admins: ["Chicago", "Cook County", "Illinois"],
          country: "United States",
        },
      },
      style({ depth: 3, byCountry }, { separator: ", ", countryPreferred: US }),
    )!;
    expect(p.addr).toBe("12100 South Eggleston Avenue");
    expect(p.plac).toBe("West Pullman, Chicago, Cook, Illinois, United States");
  });

  it("strips the unit word where the file writes its parents bare", () => {
    // The file says "Chicago, Cook, Illinois, United States" — its counties
    // carry no "County", so the register's "Kane County" is written "Kane".
    const byCountry = new Map([["unitedstates", { depth: 4, bare: true }]]);
    const p = proposalFromNominatim(
      NORTH_AURORA,
      style({ depth: 3, byCountry }, { separator: ", ", countryPreferred: US }),
    )!;
    expect(p.plac).toBe("North Aurora, Kane, Illinois, United States");
  });

  it("writes the levels it has when the file's places go deeper still", () => {
    const p = proposalFromNominatim(HIGHLAND, style({ depth: 5 }, { separator: ", ", countryPreferred: US }))!;
    expect(p.plac).toBe("Highland, San Bernardino County, California, United States");
  });

  it("reads a Nominatim line as feature, parent and country — postcodes dropped", () => {
    const p = proposalFromNominatim(
      {
        coord: { lat: 46.05, lon: 14.5 },
        name: "Šiška",
        label: "Šiška, Ljubljana, 1000, Slovenija",
        admin: "Ljubljana",
        kind: "suburb",
      },
      style(),
    )!;
    expect(p.plac).toBe("Šiška,Ljubljana,Slovenija");
    expect(p.source).toBe("OSM");
  });
});

describe("proposalKey", () => {
  it("treats the same place from two registers as one offer", () => {
    const gurs = proposalFromGazEntry(ZABUKOVJE, style({ depth: 2 }))!;
    const osm = proposalFromGazEntry({ ...ZABUKOVJE, register: undefined, admin: undefined, lat: 46.06 }, style({ depth: 2 }))!;
    expect(proposalKey(gurs)).toBe(proposalKey(osm));
  });

  it("keeps a house apart from its bare settlement", () => {
    const settlement = proposalFromGazEntry(ZABUKOVJE, style())!;
    const house = proposalFromRn(
      {
        coord: { lat: 46.05, lon: 15.31 },
        address: "Zabukovje 12",
        label: "Zabukovje 12",
        settlement: "Zabukovje",
        municipality: "Sevnica",
        number: 12,
      },
      style(),
    )!;
    expect(proposalKey(house)).not.toBe(proposalKey(settlement));
  });
});

describe("completesAddress", () => {
  it("takes an offer that finishes what was typed, under either name of a renamed street", () => {
    expect(completesAddress("Zrinjskega", "Zrinjskega cesta")).toBe(true);
    expect(completesAddress("Zrinjskega", "Ulica Janeza Pavla II. / Zrinjskega cesta")).toBe(true);
    expect(completesAddress("Ulica Moše Pijade 3", "Zoisova ulica / Ulica Moše Pijade 3")).toBe(true);
  });

  it("takes it for a street typed without its kind word", () => {
    expect(completesAddress("Moše Pijade 3", "Zoisova ulica / Ulica Moše Pijade 3")).toBe(true);
    expect(completesAddress("Moše Pijade", "Zoisova ulica / Ulica Moše Pijade")).toBe(true);
  });

  it("leaves the user's own wording where the offer says something else", () => {
    expect(completesAddress("Moše Pijade 5", "Zoisova ulica / Ulica Moše Pijade 3")).toBe(false);
    expect(completesAddress("Olševek 1 / 2 (pd Pilar)", "Olševek 1")).toBe(false);
    expect(completesAddress("", "Olševek 1")).toBe(false);
  });
});
