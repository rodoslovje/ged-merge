import { buildDataset, LINK_TAGS, looksLikeUrl } from "../gedcom/builder";
import type { Dataset, GedNode, ParseResult } from "../gedcom/types";
import { cloneNode, firstChild } from "../gedcom/node";
import { readAddressParts } from "../gedcom/address";
import { isDateTag, parseDate } from "../gedcom/date";
import { dropPlaceholderDates, formatGedDate } from "./date";
import { dropPlaceholderPlaces, normalizePlaceString } from "./place";
import { reshapeRecordLinks, rewriteLinkLang } from "./links";
import { learnForeignTails, reformatPlace, reshapesLayout, respellSeparator } from "./placeReformat";
import { inferDateProfile } from "./profile";
import type { MainProfile, NormalizationReport, NormalizeOptions, NormChange, PlaceTargetFormat, ReformattedPlace } from "./types";
import { parsePlace } from "../gedcom/place";
import { migrateVersion, versionFamily } from "./migrate";
import { reshapeNameVariants } from "./nameVariants";
import { reshapeUnknownNames } from "./unknownName";
import { walkNodes } from "./walk";
import { inlineMediaToRecords, mediaRecordsToInline } from "./mediaShape";
import { VENDOR_TAG_ALIASES } from "../gedcom/vendorTags";
import { normalizeFamilyStatus, normalizePedigree } from "./familyStatus";
import { normalizePrivacyStyle } from "./privacy";
import { convertUpdToChan, stripInternalTags } from "./vendorInternal";
import { settleSourceFields } from "../gedcom/edit/sources";
import { dropResearchNotes } from "../gedcom/research";
import { liftNestedStamps } from "../gedcom/chanCrea";
import { settleBareVendorTags } from "./bareVendorTags";
import { reshapeNotes } from "../tools/noteReshape";
import { normalizeSourceCoverage } from "../tools/sourceReshape/apply";
import { sourceContentKey } from "../gedcom/source";

const MAX_EXAMPLES = 12;

/** Default: every normalization pass runs (load-time behavior). */
export const ALL_PASSES: NormalizeOptions = { dates: true, places: true, links: true, names: true, vendorTags: true };

/**
 * Normalize a compare dataset to the main's conventions.
 *
 * Operates on the lossless raw tree (so the eventual export carries the
 * normalized values) and then rebuilds the typed model so structured fields
 * stay in sync. Returns a fresh dataset plus a report of what changed; the
 * input is not mutated.
 *
 * `sourceDateValues`, when the caller already collected the compare file's
 * DATE values (e.g. for displaying its detected date format), lets the
 * source-order inference below reuse them instead of walking the tree again.
 *
 * `options` selects which passes run; by default all do. The bulk-normalize
 * tool uses it to let the user apply only some of the transformations.
 */
export function normalizeDataset(
  compare: Dataset,
  profile: MainProfile,
  sourceDateValues?: string[],
  options: NormalizeOptions = ALL_PASSES,
): { dataset: Dataset; report: NormalizationReport } {
  // The compare file may itself use an ambiguous numeric layout (is "05/06/1989"
  // D/M or M/D?). Infer its own order so we parse its dates correctly before
  // re-rendering them in the main's style. Read before any pass runs: in place,
  // the version migration below would already have rewritten the dates.
  const sourceOrder = inferSourceOrder(compare, sourceDateValues);
  // Deep clone the record forest so normalization doesn't mutate the input —
  // unless the caller is done with it (see `NormalizeOptions.inPlace`).
  const records = options.inPlace ? compare.records : compare.records.map(cloneNode);
  // An incoming file's research notes are its owner's working material: they
  // are not merged, and a pointer left behind would land on whichever of the
  // main's notes shares the xref.
  if (options.keepResearchNotes !== true) dropResearchNotes(records);
  const report: NormalizationReport = {
    datesChanged: 0,
    dateExamples: [],
    placesReshaped: 0,
    placeExamples: [],
    linksConverted: 0,
    linkExamples: [],
    nameVariantsReshaped: 0,
    nameVariantExamples: [],
    unknownNamesReshaped: 0,
    unknownNameExamples: [],
    vendorTagsRenamed: 0,
    vendorTagExamples: [],
    internalStripped: 0,
    internalExamples: [],
  };
  // Track the kind of each recorded change so the examples illustrate distinct
  // transformations (padding, reordering, casing…) rather than repeating the
  // same one many times.
  const seenDate = new Set<string>();
  const seenPlace = new Set<string>();
  const seenLink = new Set<string>();
  const seenName = new Set<string>();
  const seenUnknown = new Set<string>();
  const seenVendor = new Set<string>();

  // Photos in the main's shape — inline blocks or media records. A target
  // in 7.0, which has no inline block, wants records whatever the main's
  // habit; going inline is a habit of the file's own, never a strict 5.5.1
  // target's, where both shapes are standard and the incoming one stays.
  // The extraction runs on the 5.5.1 shape, before a 5.5.1 → 7.0 migration
  // upgrades the records it makes (and has no inline blocks left to give
  // records of their own, one per link, instead of one per photo).
  const mediaTarget = profile.standard ?? versionFamily(profile.version);
  const mediaShape = options.mediaShape !== false;
  if (mediaShape && (mediaTarget === "7.0" || profile.mediaMode === "shared")) {
    inlineMediaToRecords(records);
  }

  // Version migration runs first: it rewrites version-specific *syntax*
  // (5.5.1 `INT`/phrase dates, `NOTE` records vs 7.0 `SNOTE`, …) into the
  // main's spec so the house-style passes below see parseable values. An
  // "unknown" declared version is treated as legacy 5.5.x, matching the
  // serializer's download convention.
  if (options.version !== false && versionFamily(compare.version) !== versionFamily(profile.version)) {
    const seenMigration = new Set<string>();
    const examples: NormChange[] = [];
    const changed = migrateVersion(
      records,
      versionFamily(compare.version),
      versionFamily(profile.version),
      (before, after) => record(examples, seenMigration, before, after),
    );
    // Reported even when nothing needed rewriting — the versions still differ,
    // and "migrated: 0" tells the user that was checked rather than skipped.
    report.versionMigration = { from: compare.version, to: profile.version, changed, examples };
  }

  // The way back runs on the 5.5.1 shape too: after a 7.0 → 5.5.1 migration.
  if (mediaShape && mediaTarget === "5.5.1" && !profile.standard && profile.mediaMode === "inline") {
    mediaRecordsToInline(records);
  }

  // Only individuals and families carry the genealogical dates/places/links we
  // reshape. Repositories, sources, the header, etc. are left untouched so their
  // institutional addresses (e.g. an archive's "p.p. 114" P.O. box) and other
  // metadata are not rewritten. The skipped records still pass through to output.
  const editable = records.filter((r) => r.tag === "INDI" || r.tag === "FAM");

  // Rewrite vendor-tag synonyms to their canonical form (`_MILI` → `_MILT`,
  // Brother's Keeper's two spellings of the military-service event) so the
  // rest of the app — event lift, review rows, merge — only ever sees the
  // supported spelling. Runs before the value walk: a pure tag rename, values
  // and children travel unchanged. `preserveVendorTags` exempts the file's own
  // native dialect when the bulk-normalize tool re-renders a file to itself.
  if (options.vendorTags) {
    // The bare vendor tags the main writes itself (none in a strict target).
    const keptBare = new Set(profile.standard ? [] : profile.bareTags ?? []);
    const version = versionFamily(profile.version);
    // The stamps a program writes on events (MacFamilyTree's `2 CHAN`), where
    // the main does not, onto their record — before any line below becomes
    // an extension, whose own lines `liftNestedStamps` leaves alone.
    if (profile.standard || !profile.nestedStamps) {
      for (const rec of records) {
        if (rec.tag === "HEAD") continue;
        for (const stamp of liftNestedStamps(rec, version === "7.0")) {
          report.vendorTagsRenamed++;
          record(report.vendorTagExamples, seenVendor, `${rec.tag}.….${stamp.tag}`, `${rec.tag}.${stamp.tag}`);
        }
      }
    }
    walkNodes(editable, (node) => {
      const canonical = VENDOR_TAG_ALIASES[node.tag];
      // No bare vendor tag the main does not write: `_SEPR` stays as it is
      // there rather than becoming `SEPA` (the app reads both alike).
      const foreignBare = !canonical?.startsWith("_") && !keptBare.has(canonical ?? "");
      if (canonical && !foreignBare && !options.preserveVendorTags?.has(node.tag)) {
        record(report.vendorTagExamples, seenVendor, node.tag, canonical);
        report.vendorTagsRenamed++;
        node.tag = canonical;
      }
    });
    // Agree _FREL/_MREL child relationships into standard FAMC PEDI, and
    // `_UPD` last-updated stamps into the standard CHAN structure. The
    // partnership-status consolidation (`normalizeFamilyStatus`) runs *after*
    // the value walk below instead: its "redundant companion" cleanup keeps a
    // bare `_NMR` that still has children, and a placeholder-date child
    // (`2 DATE __.__.____`) only disappears in that walk — consolidating
    // first left a stray `_NMR` that the next load would then remove,
    // breaking normalize's fixed-point guarantee.
    for (const change of [...normalizePedigree(records, versionFamily(profile.version)), ...convertUpdToChan(editable)]) {
      report.vendorTagsRenamed++;
      record(report.vendorTagExamples, seenVendor, change.before, change.after);
    }
    // Rewrite privacy markers into the main's dialect (PRIV / _PRIV / RESN) —
    // over all records, since shared NOTE/OBJE records carry them too. A main
    // with no markers of its own gets the standard RESN (see the profile).
    if (profile.privacyStyle) {
      for (const change of normalizePrivacyStyle(records, profile.privacyStyle, versionFamily(profile.version))) {
        report.vendorTagsRenamed++;
        record(report.vendorTagExamples, seenVendor, change.before, change.after);
      }
    }
    // A source's filing number and periodical (MacFamilyTree's FILN/PERI) in
    // the main's form: kept bare where the main writes them so, else the
    // repository link's call number and the title.
    for (const rec of records) {
      if (rec.tag !== "SOUR") continue;
      for (const line of settleSourceFields(rec, version, profile.sourceTags)) {
        report.vendorTagsRenamed++;
        const bare = line.tag.replace(/^_/, "");
        const after = profile.sourceTags?.[bare as "FILN" | "PERI"] ? bare : bare === "FILN" ? "REPO.CALN" : "TITL";
        record(report.vendorTagExamples, seenVendor, `SOUR.${line.tag}`, `SOUR.${after}`);
      }
    }
    // Every other bare vendor tag the main does not write (MacFamilyTree's
    // NOBI, LATR, DEED…) in its standard home or as an extension.
    for (const change of settleBareVendorTags(records, version, keptBare)) {
      report.vendorTagsRenamed++;
      record(report.vendorTagExamples, seenVendor, change.before, change.after);
    }
  }

  // Opt-in, deliberately lossy: drop software-internal bookkeeping tags
  // (`_UPD`, `_RINS`, `_COLOR*`, `_FLGS`, …) from people and families. Never
  // runs at load time — only when the bulk-normalize tool's checkbox asks.
  if (options.stripInternal) {
    const seenStrip = new Set<string>();
    for (const change of stripInternalTags(editable)) {
      report.internalStripped++;
      record(report.internalExamples, seenStrip, change.before, change.after);
    }
  }

  // A source's coverage in the main's shape — flat vendor `PLAC`/`DATE` or
  // `DATA > EVEN` — before the date walk below restyles its period. Where the
  // main's sources state no coverage, an incoming source takes the standard
  // shape: the file has no habit to copy.
  // A source the main already keeps, line for line, is left as it is: the
  // merge recognizes it by its content and cites the main's own record.
  const newSources = records.filter((r) => {
    if (r.tag !== "SOUR") return false;
    const key = profile.sourceKeys && sourceContentKey(r);
    return !key || !profile.sourceKeys!.has(key);
  });
  if (options.sourceCoverage !== false) {
    const coverage = normalizeSourceCoverage(newSources, profile.sourceCoverage ?? "standard", profile.baptism ?? "BIRT");
    report.coverageReshaped = coverage.changed;
    report.coverageExamples = coverage.examples;
  }

  const restyleDate = (node: GedNode & { value: string }): void => {
    // A two-digit year ("12.4.89") is a guess the file did not make: widening
    // it to 1989 here would also hide it from the health check's
    // "Two-digit years", so it stays as written.
    const date = parseDate(node.value, sourceOrder);
    if (date.shortYear) return;
    const next = formatGedDate(date, profile.date);
    if (next !== node.value) {
      record(report.dateExamples, seenDate, node.value, next);
      report.datesChanged++;
      node.value = next;
    }
  };
  // A source record's dates (the period its coverage states) follow the
  // main's date style too; its places and addresses are left as they are.
  if (options.dates) {
    walkNodes(newSources, (node) => {
      if (node.tag === "CHAN" || node.tag === "CREA") return false;
      if (node.value !== undefined && isDateTag(node.tag)) restyleDate(node as GedNode & { value: string });
    });
  }

  walkNodes(editable, (node) => {
    // CHAN/CREA change stamps hold the program's own exact dates: never restyle them.
    if (node.tag === "CHAN" || node.tag === "CREA") return false;
    if (node.value === undefined) return;
    if (isDateTag(node.tag)) {
      if (!options.dates) return;
      restyleDate(node as GedNode & { value: string });
    } else if (node.tag === "PLAC" || node.tag === "ADDR") {
      // Place text is left as-is; only tidy whitespace, and do so silently
      // (whitespace fixes are not interesting enough to count or list).
      if (!options.places || options.tidyPlaceWhitespace === false) return;
      node.value = normalizePlaceString(node.value);
    } else if (LINK_TAGS.has(node.tag) && looksLikeUrl(node.value)) {
      if (!options.links) return;
      // Matricula Online / Geneanet cemetery links carry a UI language in the
      // URL itself; rewrite to the main's language so the compare/edit
      // screens already show matching links and no further conversion is
      // needed at merge or export time.
      const next = rewriteLinkLang(node.value, profile.linkLangs);
      if (next !== node.value) {
        record(report.linkExamples, seenLink, node.value, next);
        report.linksConverted++;
        node.value = next;
      }
    }
  });

  // A bare link line on a person or family record (`1 WWW`) is no structure
  // either version has: restate it in the main's form, or a new person copied
  // as is would carry it into the main.
  if (options.links && profile.recordLinks) {
    reshapeRecordLinks(editable, profile.recordLinks, (before, after) => {
      record(report.linkExamples, seenLink, before, after);
      report.linksConverted++;
    });
  }

  // An all-placeholder date (".__.____") carries no information. When the main
  // has no placeholder-date convention of its own, strip it entirely rather than
  // keep a foreign "__.__.____" marker — the date analog of reshapeUnknownNames'
  // blank default for names. (When the main *does* use placeholder dates, the
  // walk above has already reshaped these to its layout, so we leave them.)
  if (options.dates && !profile.date.numeric?.placeholder) {
    for (const rec of editable) {
      for (const before of dropPlaceholderDates(rec)) {
        report.datesChanged++;
        record(report.dateExamples, seenDate, before, "(blank)");
      }
    }
  }

  // An all-placeholder place ("----", "unknown") says only what an absent tag
  // already says. Drop it so the compare view shows a difference only where one
  // side actually knows something — the place analog of the placeholder-date
  // drop above. Runs after the whitespace tidy so a spaced "- - -" is judged on
  // its tidied text.
  if (options.places) {
    for (const rec of editable) {
      for (const before of dropPlaceholderPlaces(rec)) {
        report.placesReshaped++;
        record(report.placeExamples, seenPlace, before, "(blank)");
      }
    }
  }

  // Consolidate the vendor partnership-status encodings (MyHeritage REL_*
  // events, FTM _STAT, the BK _NMR/_MSTAT/_MARRIED trio) into `_MSTAT`.
  // Deliberately after the date walk and the placeholder-date drop — see the
  // vendor-rename block above for why.
  // `_MSTAT` is Brother's Keeper's tag: on one's own file it is a rewrite into
  // a third program's dialect, which `preserveFamilyStatus` holds off — the
  // same doctrine as `preserveVendorTags` above.
  if (options.vendorTags && !options.preserveFamilyStatus) {
    // A strict target keeps MyHeritage's standard `EVEN` + `TYPE` form.
    for (const change of normalizeFamilyStatus(editable, { keepStandardEvents: !!profile.standard })) {
      report.vendorTagsRenamed++;
      record(report.vendorTagExamples, seenVendor, change.before, change.after);
    }
  }

  // Reshape PLAC/ADDR/NOTE into the main's layout, e.g. splitting a packed
  // "Town (Country), Street No" into structured PLAC + ADDR, or folding a
  // structured PLAC + ADDR into one packed PLAC — so the compare/edit screens
  // already show places in the main's shape and no reshaping is needed when
  // the record is later merged or saved.
  // A pass-through layout still runs the pass when the reader has chosen a
  // comma form: respelling it is then the one edit that pass makes.
  // A layout the file is not reshaped to still takes one thing from the main:
  // its places. See `NormalizeOptions.addressOntoKnownPlace`.
  const knownPlaces = profile.place.fullCanonical;
  if (
    options.places && options.addressOntoKnownPlace !== false &&
    !reshapesLayout(profile.placeFmt.layout) && knownPlaces.size > 0
  ) {
    // Read the way a structured file is, but without the main's learned
    // hierarchy: that moves records between localities and fills in levels,
    // which is the reshape's business. Here the place must already be the
    // main's, and only the address is taken off it.
    const structured: PlaceTargetFormat = { ...profile.placeFmt, layout: "structured-addr", hierarchy: undefined };
    walkNodes(editable, (node) => {
      reshapePlaceNode(node, structured, report, seenPlace, (r, _placRaw, addrRaw) => {
        if (addrRaw || !r.addr || !r.plac || r.agency) return undefined;
        const mainPlace = knownPlaces.get(parsePlace(r.plac).parts.map((p) => p.toLowerCase()).join("|"));
        // The main's spelling, tidied as every incoming place is above.
        if (!mainPlace) return undefined;
        return { plac: options.tidyPlaceWhitespace === false ? mainPlace : normalizePlaceString(mainPlace), addr: r.addr };
      });
    });
  }
  if (options.places && (reshapesLayout(profile.placeFmt.layout) || profile.placeFmt.separatorEnforced)) {
    // Learned from this file as a whole before any place is rewritten: which
    // of its upper levels are only its own names for the main's country.
    const placeFmt = profile.placeFmt.hierarchy
      ? { ...profile.placeFmt, foreignTails: learnForeignTails(editable, profile.placeFmt.hierarchy) }
      : profile.placeFmt;
    walkNodes(editable, (node) => {
      reshapePlaceNode(node, placeFmt, report, seenPlace);
    });
  }

  // The comma form is a whole-file convention, so it also reaches the places
  // `editable` holds back from reshaping — a source's own PLAC. Only the
  // spacing changes, so the reason those records are excluded (their layout,
  // e.g. an archive's institutional ADDR, must not be rewritten) still holds.
  if (options.places && profile.placeFmt.separatorEnforced) {
    const rest = records.filter((r) => r.tag !== "INDI" && r.tag !== "FAM");
    walkNodes(rest, (node) => {
      if (node.tag === "PLAC") respellPlaceNode(node, profile.placeFmt, report, seenPlace);
    });
  }

  // Rewrite alternate names (married/birth/aka/nick) into the main's
  // convention — an inline sub-tag on the primary NAME vs. a separate `TYPE`
  // record — and recase `TYPE` tokens to the main's spelling, so the styles
  // match for comparison/merge and stay consistent in the export. Variants the
  // main doesn't use take the standard form (never dropped).
  if (options.names) {
    for (const rec of editable) {
      if (rec.tag !== "INDI") continue;
      for (const change of reshapeNameVariants(rec, profile.nameVariants, profile.version)) {
        report.nameVariantsReshaped++;
        record(report.nameVariantExamples, seenName, change.before, change.after);
      }
      // Rewrite unknown-name placeholders (NN, ____, ????) to the main's
      // convention, so the user's file never inherits a foreign placeholder.
      for (const change of reshapeUnknownNames(rec, profile.unknownName)) {
        report.unknownNamesReshaped++;
        record(report.unknownNameExamples, seenUnknown, change.before, change.after);
      }
    }
  }

  // Note shape: restate the incoming notes the way the main writes them, so a
  // Legacy/FTM file's `1 NOTE @N12@` pointers become inline text in a main
  // that writes notes inline (and the reverse) — before review, so nothing
  // the merge copies brings a foreign shape or a stray NOTE record along.
  if (options.noteShape !== false && profile.notes) {
    const changed = reshapeIncomingNotes(records, profile.notes, versionFamily(profile.version));
    if (changed.changed) {
      report.notesReshaped = changed.changed;
      report.noteShapeExamples = changed.examples;
    }
  }

  const parsed: ParseResult = {
    version: compare.version,
    charset: compare.charset,
    records,
    warnings: compare.warnings,
    eol: compare.eol,
    finalNewline: compare.finalNewline,
    bom: compare.bom,
  };
  const dataset = buildDataset(parsed);
  // Provenance isn't derivable from the records — carry it onto the rebuild so
  // matching still knows a CSV-imported compare is a sparse-birth source.
  if (compare.sparseBirthDates) dataset.sparseBirthDates = true;
  return { dataset, report };
}

/**
 * {@link reshapeNotes} at both levels, to the main's shape at each. A level
 * the main writes no notes at takes the other level's shape; with neither,
 * nothing moves. The pass that lifts notes into records runs before the one
 * that flattens them: a fresh xref is then allocated while every old note
 * record is still in place, so none is handed out again — which would also
 * leave the worker's patch (`normPatch`) unable to line the forests up.
 * The same target at both levels is one pass over the records.
 */
function reshapeIncomingNotes(
  records: GedNode[],
  shapes: NonNullable<MainProfile["notes"]>,
  version: "5.5.1" | "7.0",
): { changed: number; examples: NormChange[] } {
  const recordTarget = shapes.record ?? shapes.event;
  const eventTarget = shapes.event ?? shapes.record;
  if (!recordTarget || !eventTarget) return { changed: 0, examples: [] };
  const passes =
    recordTarget === eventTarget
      ? [{ target: recordTarget, scope: { record: true, event: true } }]
      : [
          { target: recordTarget, scope: { record: true, event: false } },
          { target: eventTarget, scope: { record: false, event: true } },
        ].sort((a, b) => (a.target === "shared" ? -1 : 0) - (b.target === "shared" ? -1 : 0));
  let changed = 0;
  const examples: NormChange[] = [];
  for (const { target, scope } of passes) {
    const r = reshapeNotes(records, target, version, scope);
    changed += r.changed;
    for (const ex of r.examples) if (examples.length < MAX_EXAMPLES) examples.push(ex);
  }
  return { changed, examples };
}

/**
 * Reshape a node's PLAC/ADDR (if any) into the main's layout, recording an
 * example when the text actually changes. A pre-existing AGNC absorbs a
 * leftover parish detail rather than duplicating it in a second AGNC node.
 */
function reshapePlaceNode(
  node: GedNode,
  fmt: PlaceTargetFormat,
  report: NormalizationReport,
  seen: Set<string>,
  /** Has the last word on a reshaped place: what to write instead, or
   *  undefined to leave the event's place as it is. */
  accept?: (r: ReformattedPlace, placRaw: string | undefined, addrRaw: string | undefined) => ReformattedPlace | undefined,
): void {
  const placNode = firstChild(node, "PLAC");
  const addrNode = firstChild(node, "ADDR");
  if (!placNode && !addrNode) return;
  // A PLAC carrying an explicit FORM declares a fixed jurisdiction schema —
  // each comma part maps to a FORM label (e.g. "Place,Municipality,County,…").
  // Reshaping could drop empty or middle parts and break that alignment, so
  // the layout is left alone. The comma form still applies: respelling moves
  // whitespace only, leaving the parts and their order — and so the FORM
  // alignment — exactly as they were.
  //
  // An ADDR carrying labelled lines (ADR1, CITY, POST, …) is a structure of its
  // own in the same way: the reshape reads and writes only the ADDR's line, so
  // folding it into a packed PLAC, or dropping an ADDR whose line is empty,
  // would lose those lines. Such a place is respelled only.
  if (placNode?.children.some((c) => c.tag === "FORM") || (addrNode && readAddressParts(addrNode))) {
    if (placNode) respellPlaceNode(placNode, fmt, report, seen);
    return;
  }
  const placRaw = placNode?.value;
  const addrRaw = addrNode?.value;
  let r = reformatPlace(placRaw, addrRaw, fmt);
  if (accept) {
    const accepted = accept(r, placRaw, addrRaw);
    if (!accepted) return;
    r = accepted;
  }

  const before = [placRaw, addrRaw].filter(Boolean).join(" · ");
  const after = [r.plac, r.addr, r.agency].filter(Boolean).join(" · ");
  if (before === after) return;

  const existingAgency = firstChild(node, "AGNC");
  if (r.plac !== undefined) {
    // Reuse the original PLAC node when there is one, keeping its children
    // (FORM, MAP/LONG/LATI coordinates) and its position among the event's
    // siblings; only synthesize a fresh node when the PLAC is newly created
    // out of an ADDR. Dropping it and pushing a replacement would discard
    // those sub-nodes and move the place to the end of the event.
    const placeNode = placNode ?? plainNode("PLAC", r.plac);
    placeNode.value = r.plac;
    // Surface the pre-reshape text as a tooltip: the original PLAC when it
    // changed, plus the original ADDR when it was absorbed into the PLAC
    // rather than kept as its own row.
    const reshapedFromParts = [
      placRaw && placRaw !== r.plac ? placRaw : undefined,
      addrRaw && r.addr === undefined ? addrRaw : undefined,
    ].filter(Boolean) as string[];
    if (reshapedFromParts.length > 0) placeNode.reshapedFrom = reshapedFromParts.join(" · ");
    if (!placNode) node.children.push(placeNode);
  } else if (placNode) {
    node.children = node.children.filter((c) => c !== placNode);
  }
  if (r.addr !== undefined) {
    const addrNodeOut = addrNode ?? plainNode("ADDR", r.addr);
    addrNodeOut.value = r.addr;
    if (addrRaw && addrRaw !== r.addr) addrNodeOut.reshapedFrom = addrRaw;
    if (!addrNode) node.children.push(addrNodeOut);
  } else if (addrNode) {
    node.children = node.children.filter((c) => c !== addrNode);
  }
  if (r.agency) {
    if (existingAgency) {
      // Skip when the AGNC already names this parish — re-normalizing (e.g. a
      // previously saved file) must not append the same parish again.
      if (!existingAgency.value?.toLowerCase().includes(r.agency.toLowerCase())) {
        existingAgency.value = existingAgency.value ? `${existingAgency.value}; ${r.agency}` : r.agency;
      }
    } else node.children.push(plainNode("AGNC", r.agency));
  }

  report.placesReshaped++;
  record(report.placeExamples, seen, before, after);
}

/**
 * Rewrite one PLAC's comma form in place, and its FORM's along with it. Used
 * where the layout must not be touched — a FORM-pinned place, or a place on a
 * record the reshape pass skips — but the reader's chosen comma form still
 * applies, since only whitespace moves. A no-op until a form has actually been
 * chosen (see respellSeparator).
 *
 * FORM is a comma list of the labels the place's own parts map to, so it is
 * respelled together with them: leaving it behind would put both spellings of
 * the same convention on two consecutive lines. This also reaches the file-wide
 * `HEAD`.`PLAC`.`FORM` default, a PLAC that has only a FORM to respell.
 */
function respellPlaceNode(
  placNode: GedNode,
  fmt: PlaceTargetFormat,
  report: NormalizationReport,
  seen: Set<string>,
): void {
  const formNode = firstChild(placNode, "FORM");
  const changes: [GedNode, string, string][] = [];
  for (const node of [placNode, formNode]) {
    const before = node?.value;
    const after = respellSeparator(before, fmt);
    if (node && after !== undefined && after !== before) changes.push([node, before!, after]);
  }
  if (!changes.length) return;
  for (const [node, before, after] of changes) {
    node.value = after;
    if (node === placNode) node.reshapedFrom = before;
  }
  // One place changed, however many of its lines carried the comma form.
  report.placesReshaped++;
  record(report.placeExamples, seen, changes[0][1], changes[0][2]);
}

function plainNode(tag: string, value: string): GedNode {
  return { level: 0, tag, children: [], value };
}

/** Infer the compare file's own numeric date order, used to parse its dates.
 *  Reuses `dateValues` when the caller already collected them, rather than
 *  walking the tree again. */
function inferSourceOrder(compare: Dataset, dateValues?: string[]) {
  const values = dateValues ?? collectDateValues(compare);
  return inferDateProfile(values).numeric?.order;
}

function collectDateValues(compare: Dataset): string[] {
  const dateValues: string[] = [];
  walkNodes(compare.records, (node) => {
    if (node.tag === "DATE" && node.value !== undefined) dateValues.push(node.value);
  });
  return dateValues;
}

export { record as recordExample };

function record(examples: NormChange[], seen: Set<string>, before: string, after: string): void {
  if (examples.length >= MAX_EXAMPLES) return;
  const signature = `${shape(before)}→${shape(after)}`;
  if (seen.has(signature)) return;
  seen.add(signature);
  examples.push({ before, after });
}

/**
 * Reduce a value to the "shape" of its transformation so two changes of the
 * same kind share a signature: digit runs collapse to `#`, letter runs to `A`,
 * and separators/spacing are kept verbatim.
 */
function shape(value: string): string {
  return value.replace(/\d+/g, "#").replace(/\p{L}+/gu, "A");
}
