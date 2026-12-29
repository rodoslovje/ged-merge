import { dropResearchNotes } from "../gedcom/research";
import type { Dataset, GedNode, GedcomVersion, Individual } from "../gedcom/types";
import { cloneNode, hasChild } from "../gedcom/node";
import { isPrivateNode } from "../gedcom/private";
import { VENDOR_PRIVACY_TAGS } from "../gedcom/vendorTags";
import { birthYear, deathYear, estimateBirthYear, isDeceased, lifespanOf, type BirthEstimate } from "../gedcom/lifespan";
import { isPointerValue } from "./structure";

/**
 * Privacy / anonymization for living people.
 *
 * Genealogy files routinely contain detailed data about living relatives that
 * you don't want to publish. This tool flags likely-living individuals and
 * produces a redacted copy of the GEDCOM for sharing — the live main is never
 * touched (same download-only contract as Normalize and the source de-duper).
 *
 * "Living" is inferred, not declared: a person with no death/burial/cremation
 * event who is estimated to be young enough to still be alive. The estimate
 * comes from their own birth year, or — when that's missing — from dated
 * relatives, or finally a configurable assume-living fallback.
 *
 * Everything here is a pure function over the lossless `GedNode` forest so the
 * redaction round-trips cleanly and can be unit-tested without a DOM.
 */

export type PrivacyAction = "sanitize" | "remove" | "removeDescendants";
export type NameStrategy = "living" | "private" | "initials" | "initialSurname" | "surnameOnly";
export type ResnMode = "stripStamp" | "stripOnly" | "markOnly";

/** Which detail categories the sanitizer can strip from a flagged record. */
export type StripCategory = "events" | "notes" | "sources" | "media" | "contact";

/** Why an individual was flagged as living — surfaced in the preview breakdown. */
export type LivingReason = "birth" | "relative" | "event" | "unknown" | "recentDeath" | "declared";

export interface PrivacyOptions {
  /** Treat an undated, un-dead person as living if their (estimated) birth is
   *  fewer than this many years ago. */
  livingThresholdYears: number;
  /** Also privatize people who died within this many years (0 = off). */
  alsoRecentlyDeceasedYears: number;
  /** What to do with a living person whose birth can't be dated even via relatives. */
  unknownBirthPolicy: "living" | "skip";
  action: PrivacyAction;
  nameStrategy: NameStrategy;
  /** Replacement text for the "private" name strategy (any user-chosen label). */
  customName: string;
  strip: Record<StripCategory, boolean>;
  resn: ResnMode;
  file: {
    /** Drop the SUBM (submitter) record — your own name/address/email — plus
     *  vendor account traces: MyHeritage `_PUBLISH`/`_USERNAME` (site config
     *  with the account e-mail), Ancestry `_USER`/`_ENCR` tokens, webtrees
     *  `_WT_USER` editor names. */
    stripSubmitter: boolean;
    /** Drop external sync ids (_UID/_FID/AFN/RIN) that can re-link a tree. */
    stripExternalIds: boolean;
    /** Remove postal addresses (ADDR/RESI) from every record, not just living people. */
    scrubAddress: boolean;
    /** Remove email addresses (EMAIL/EMAI) from every record. */
    scrubEmail: boolean;
    /** Remove phone/fax numbers (PHON/FAX) from every record. */
    scrubPhone: boolean;
  };
}

export interface FlaggedPerson {
  id: string;
  /** Name + lifespan, for the preview list. */
  subject: string;
  reason: LivingReason;
  /** Present only for `reason === "relative"`: the kin the age was estimated from. */
  estimate?: BirthEstimate;
}

export interface PrivacyReport {
  /** Every individual the heuristic flagged as living (the preview list). */
  flagged: FlaggedPerson[];
  byReason: Record<LivingReason, number>;
  /** Individuals whose details were stripped in place. */
  sanitized: number;
  /** INDI records removed entirely (includes cascaded descendants). */
  removed: number;
  /** Family records whose event details were stripped / RESN-stamped. */
  familiesPrivatized: number;
  /** Family records dropped because removal left them empty. */
  familiesRemoved: number;
  /** Lines and shared records left out because they are marked private
   *  themselves, whoever they belong to. */
  privateEntriesRemoved: number;
  submitterRemoved: boolean;
  externalIdsStripped: number;
  contactScrubbed: number;
}

export function defaultPrivacyOptions(): PrivacyOptions {
  return {
    livingThresholdYears: 100,
    alsoRecentlyDeceasedYears: 0,
    unknownBirthPolicy: "living",
    action: "sanitize",
    nameStrategy: "living",
    customName: "Private",
    strip: { events: true, notes: true, sources: true, media: true, contact: true },
    resn: "stripStamp",
    file: { stripSubmitter: false, stripExternalIds: false, scrubAddress: false, scrubEmail: false, scrubPhone: false },
  };
}

// Individual children that carry the tree's shape — always kept on a sanitized
// record so navigation survives — plus audit stamps, which are harmless.
const INDI_STRUCTURE = new Set(["SEX", "FAMC", "FAMS", "CHAN", "CREA"]);
// Family children that carry the tree's shape.
const FAM_STRUCTURE = new Set(["HUSB", "WIFE", "CHIL", "CHAN", "CREA"]);
const FAM_POINTERS = new Set(["HUSB", "WIFE", "CHIL"]);
const CONTACT_TAGS = new Set(["ADDR", "EMAIL", "EMAI", "PHON", "FAX", "WWW", "RESI"]);
// File-level scrub buckets (a subset split of CONTACT_TAGS the user can target
// individually); WWW is intentionally left out of the global scrub.
const ADDRESS_TAGS = new Set(["ADDR", "RESI"]);
const EMAIL_TAGS = new Set(["EMAIL", "EMAI"]);
const PHONE_TAGS = new Set(["PHON", "FAX"]);
// GEDCOM 7.0 states the same ids as UID and EXID (and 5.5.1 as RFN), so an
// export stripped of ids must lose those too.
const EXTERNAL_ID_TAGS = new Set(["_UID", "UID", "EXID", "RFN", "_FID", "AFN", "RIN", "_FSFTID", "_APID", "_AMTID", "_FGRAVE"]);

/** The detail bucket a non-structural child falls into, for the strip toggles. */
function detailCategory(tag: string): StripCategory {
  if (CONTACT_TAGS.has(tag)) return "contact";
  if (tag === "NOTE" || tag === "SNOTE") return "notes";
  if (tag === "SOUR") return "sources";
  if (tag === "OBJE") return "media";
  return "events"; // BIRT/DEAT/OCCU/EVEN/REFN/_UID/ASSO/… — everything else
}

/**
 * A copy of a line kept for the tree's shape (`FAMC`, `FAMS`, `CHAN`, `CHIL`…)
 * without the notes, sources and media beneath it, at any depth, that `strip`
 * removes — `FAMC @F1@ / NOTE adopted…` is the person's note as surely as a
 * record-level one is. The line's own structure (`PEDI`, `STAT`, `DATE`) stays.
 */
export function withoutStrippedDetail(node: GedNode, strip: Partial<Record<StripCategory, boolean>>): GedNode {
  const children: GedNode[] = [];
  for (const child of node.children) {
    const category = detailCategory(child.tag);
    if (category !== "events" && category !== "contact" && strip[category]) continue;
    children.push(withoutStrippedDetail(child, strip));
  }
  return { ...node, children };
}

// ── Living detection ─────────────────────────────────────────────────────────

/** Why this individual counts as living (plus the estimate behind a "relative"
 *  flag), or undefined when presumed deceased. */
export function livingReason(
  indi: Individual,
  ds: Dataset,
  opts: PrivacyOptions,
  currentYear: number,
): { reason: LivingReason; estimate?: BirthEstimate } | undefined {
  // An explicit private flag (PRIV / _PRIV / RESN privacy) is the user's own
  // declaration — it wins over every date heuristic, deceased or not.
  if (indi.private) return { reason: "declared" };
  if (isDeceased(indi)) {
    const dy = deathYear(indi);
    if (opts.alsoRecentlyDeceasedYears > 0 && dy !== undefined && currentYear - dy <= opts.alsoRecentlyDeceasedYears) {
      return { reason: "recentDeath" };
    }
    return undefined;
  }
  const by = birthYear(indi);
  if (by !== undefined) return currentYear - by < opts.livingThresholdYears ? { reason: "birth" } : undefined;
  const est = estimateBirthYear(indi, ds);
  if (est !== undefined && currentYear - est.estimatedYear < opts.livingThresholdYears) {
    return { reason: "relative", estimate: est };
  }
  // Their own dated life outranks a guess from kin: a bride married in 2015
  // was alive then, whatever her father's 1890 birth suggests.
  const last = latestOwnEventYear(indi, ds);
  if (last !== undefined) return currentYear - last < opts.livingThresholdYears ? { reason: "event" } : undefined;
  if (est !== undefined) return undefined;
  return opts.unknownBirthPolicy === "living" ? { reason: "unknown" } : undefined;
}

/** The latest year among the person's own dated events and those of the
 *  families they are a spouse in — the last time they are known to be alive. */
function latestOwnEventYear(indi: Individual, ds: Dataset): number | undefined {
  let last: number | undefined;
  const consider = (year: number | undefined) => {
    if (year !== undefined && (last === undefined || year > last)) last = year;
  };
  for (const e of indi.events) consider(e.date?.year);
  for (const famId of indi.spouseOf) for (const e of ds.families.get(famId)?.events ?? []) consider(e.date?.year);
  return last;
}

/** A short label for the preview list: primary name + life years. */
function subjectOf(indi: Individual): string {
  const name = indi.names[0]?.full?.trim() || indi.id;
  const span = lifespanOf(indi);
  return span ? `${name} (${span})` : name;
}

/** All individuals the heuristic flags as living, with the reason for each. */
export function findLiving(
  ds: Dataset,
  opts: PrivacyOptions,
  currentYear: number = new Date().getFullYear(),
): FlaggedPerson[] {
  const out: FlaggedPerson[] = [];
  for (const indi of ds.individuals.values()) {
    const r = livingReason(indi, ds, opts, currentYear);
    if (r) out.push({ id: indi.id, subject: subjectOf(indi), reason: r.reason, estimate: r.estimate });
  }
  out.sort((a, b) => a.subject.localeCompare(b.subject));
  return out;
}

// ── Node builders ────────────────────────────────────────────────────────────

const initial = (s: string | undefined): string => {
  const c = s?.trim()[0];
  return c ? c.toUpperCase() : "";
};

/** The redacted NAME value for a person under the chosen strategy. */
function sanitizedNameValue(indi: Individual, strategy: NameStrategy, customName: string): string {
  const name = indi.names[0];
  const given = name?.given;
  const surname = name?.surname;
  switch (strategy) {
    case "living":
      return "Living";
    case "private":
      return customName.trim() || "Private";
    case "surnameOnly":
      return surname ? `/${surname}/` : "Private";
    case "initials": {
      const parts = [initial(given), initial(surname)].filter(Boolean);
      return parts.length ? parts.map((p) => `${p}.`).join("") : "Private";
    }
    case "initialSurname": {
      const gi = initial(given);
      if (surname) return gi ? `${gi}. /${surname}/` : `/${surname}/`;
      return gi ? `${gi}.` : "Private";
    }
  }
}

function nameNode(indi: Individual, strategy: NameStrategy, customName: string): GedNode {
  return { level: 1, tag: "NAME", value: sanitizedNameValue(indi, strategy, customName), children: [] };
}

function resnNode(version: GedcomVersion): GedNode {
  // 7.0 enumerations are upper-case; 5.5.1 uses lower-case restriction values.
  return { level: 1, tag: "RESN", value: version === "7.0" ? "PRIVACY" : "privacy", children: [] };
}

/** Add a RESN privacy notice unless the record already carries one. */
function stampResn(node: GedNode, version: GedcomVersion): GedNode {
  if (hasChild(node, "RESN")) return node;
  return { ...node, children: [resnNode(version), ...node.children] };
}

// ── Record transforms ────────────────────────────────────────────────────────

/** Strip a flagged individual down to a redacted name + structural links. A
 *  RESN notice, if wanted, is added by the caller via {@link stampResn}. */
function sanitizeIndi(rec: GedNode, indi: Individual, opts: PrivacyOptions): GedNode {
  const body: GedNode[] = [];
  for (const child of rec.children) {
    if (child.tag === "NAME" || child.tag === "RESN") continue; // replaced / re-added
    if (INDI_STRUCTURE.has(child.tag)) {
      body.push(withoutStrippedDetail(child, opts.strip));
      continue;
    }
    if (opts.strip[detailCategory(child.tag)]) continue;
    body.push(cloneNode(child));
  }
  return { level: 0, xref: rec.xref, tag: "INDI", children: [nameNode(indi, opts.nameStrategy, opts.customName), ...body] };
}

/** Strip event/detail children from a family that includes a living spouse. */
function sanitizeFamily(rec: GedNode, opts: PrivacyOptions): GedNode {
  const kept: GedNode[] = [];
  for (const child of rec.children) {
    if (child.tag === "RESN") continue;
    if (FAM_STRUCTURE.has(child.tag)) {
      kept.push(withoutStrippedDetail(child, opts.strip));
      continue;
    }
    if (opts.strip[detailCategory(child.tag)]) continue;
    kept.push(cloneNode(child));
  }
  return { ...cloneNode(rec), children: kept };
}

/** Drop HUSB/WIFE/CHIL pointers that reference a removed individual. */
function scrubFamilyPointers(rec: GedNode, removed: Set<string>): GedNode {
  const children = rec.children.filter(
    (c) => !(FAM_POINTERS.has(c.tag) && c.value && removed.has(c.value)),
  );
  return { ...rec, children };
}

/**
 * Drop associations naming someone the pass removed — at record level and on
 * the events that carry them. A shared file whose baptisms still point at the
 * living godparents they were scrubbed of would both dangle and leak the very
 * link the removal was meant to break.
 */
function scrubRemovedAssociations(rec: GedNode, removed: Set<string>): GedNode {
  const namesRemoved = (c: GedNode) =>
    (c.tag === "ASSO" || c.tag === "_ASSO") && !!c.value && removed.has(c.value.trim());
  return {
    ...rec,
    children: rec.children
      .filter((c) => !namesRemoved(c))
      .map((c) =>
        c.children.some(namesRemoved) ? { ...c, children: c.children.filter((g) => !namesRemoved(g)) } : c,
      ),
  };
}

/** A family with no spouses and no children is a husk — drop it. */
function familyIsEmpty(rec: GedNode): boolean {
  return !rec.children.some((c) => FAM_POINTERS.has(c.tag));
}

/** Recursively remove external-id / contact / account-trace children, counting removals. */
function scrubGeneric(
  node: GedNode,
  opts: PrivacyOptions,
  counts: { ids: number; contact: number },
  removedSubmitters: ReadonlySet<string>,
): GedNode {
  const children: GedNode[] = [];
  for (const child of node.children) {
    // A pointer to a dropped submitter — SUBM on a record, ANCI/DESI interest
    // flags, a vendor `_SUBM` — would dangle in the shared file.
    const v = child.value?.trim();
    if (v && removedSubmitters.has(v)) continue;
    if (opts.file.stripExternalIds && EXTERNAL_ID_TAGS.has(child.tag)) {
      counts.ids++;
      continue;
    }
    // Vendor account traces (Ancestry _USER/_ENCR tokens, webtrees _WT_USER,
    // MyHeritage _USERNAME) travel with the submitter toggle: they identify the
    // file's owner/editors, not the people in the tree.
    if (opts.file.stripSubmitter && VENDOR_PRIVACY_TAGS.has(child.tag)) {
      counts.contact++;
      continue;
    }
    if (
      (opts.file.scrubAddress && ADDRESS_TAGS.has(child.tag)) ||
      (opts.file.scrubEmail && EMAIL_TAGS.has(child.tag)) ||
      (opts.file.scrubPhone && PHONE_TAGS.has(child.tag))
    ) {
      counts.contact++;
      continue;
    }
    children.push(scrubGeneric(child, opts, counts, removedSubmitters));
  }
  return { ...node, children };
}

// Shared records that describe whoever points at them: a note's text or a
// photo is the living person's own detail once their pointer is stripped.
// SOUR records are deliberately not here — a source describes a register or an
// archive, not a person, and stays in the shared file like any other source.
const PERSONAL_SHARED_RECORDS = new Set(["NOTE", "SNOTE", "OBJE"]);

/** Every xref some record points at, a record's pointers to itself excluded. */
function referencedXrefs(records: GedNode[]): Set<string> {
  const out = new Set<string>();
  const visit = (node: GedNode, owner: string | undefined): void => {
    const v = node.value?.trim();
    if (isPointerValue(v) && v !== owner) out.add(v);
    for (const child of node.children) visit(child, owner);
  };
  for (const rec of records) for (const child of rec.children) visit(child, rec.xref);
  return out;
}

/**
 * Drop the shared NOTE/SNOTE/OBJE records the pass left with no referrer, so a
 * scrubbed person's note text or passport scan isn't exported as a free-standing
 * record. Only records that had a referrer in the input go — an orphan the file
 * already carried is the user's own business. Repeats until stable, since a
 * dropped note can have been the last referrer of a media record.
 */
function dropOrphanedPersonalRecords(records: GedNode[], referencedBefore: Set<string>): GedNode[] {
  for (;;) {
    const referenced = referencedXrefs(records);
    const kept = records.filter(
      (r) => !(r.xref && PERSONAL_SHARED_RECORDS.has(r.tag) && referencedBefore.has(r.xref) && !referenced.has(r.xref)),
    );
    if (kept.length === records.length) return kept;
    records = kept;
  }
}

// Records that are never left out for a private mark of their own: a person
// and a family are redacted in place, and the file needs its frame.
const NEVER_DROPPED = new Set(["INDI", "FAM", "HEAD", "TRLR", "SUBM"]);

/**
 * `node` without the lines marked private — an event, a note, a media link, a
 * name, at any depth — and without the pointers to a shared record left out
 * for the same reason (`dropped`). The mark is the user's own word about that
 * one line, so it goes whoever the record belongs to, living or not, and
 * whatever the strip toggles say about flagged people.
 */
function withoutPrivateLines(node: GedNode, dropped: ReadonlySet<string>, count: { n: number }): GedNode {
  let children: GedNode[] | undefined;
  node.children.forEach((child, i) => {
    const v = child.value?.trim();
    if (isPrivateNode(child) || (!!v && dropped.has(v))) {
      children ??= node.children.slice(0, i);
      count.n++;
      return;
    }
    const kept = child.children.length ? withoutPrivateLines(child, dropped, count) : child;
    if (kept !== child) children ??= node.children.slice(0, i);
    children?.push(kept);
  });
  return children ? { ...node, children } : node;
}

/** Collect an individual and all their descendants (children, grandchildren…). */
function collectDescendants(id: string, ds: Dataset, into: Set<string>): void {
  const indi = ds.individuals.get(id);
  if (!indi) return;
  for (const famId of indi.spouseOf) {
    const fam = ds.families.get(famId);
    if (!fam) continue;
    for (const childId of fam.children) {
      if (into.has(childId)) continue;
      into.add(childId);
      collectDescendants(childId, ds, into);
    }
  }
}

/**
 * Produce a redacted copy of `ds.records` per `options`. The live dataset is not
 * mutated; the returned records are ready to serialize and download.
 */
export function privatizeDataset(
  ds: Dataset,
  options: PrivacyOptions,
  currentYear: number = new Date().getFullYear(),
): { records: GedNode[]; report: PrivacyReport } {
  const flaggedList = findLiving(ds, options, currentYear);
  const flagged = new Set(flaggedList.map((f) => f.id));

  const stripData = options.resn !== "markOnly";
  const addResn = options.resn === "stripStamp" || options.resn === "markOnly";
  const removing = stripData && (options.action === "remove" || options.action === "removeDescendants");

  // The set of INDI records to delete outright (plus cascaded descendants).
  const removeSet = new Set<string>();
  if (removing) {
    for (const id of flagged) removeSet.add(id);
    if (options.action === "removeDescendants") {
      for (const id of [...flagged]) collectDescendants(id, ds, removeSet);
    }
  }

  const byReason: Record<LivingReason, number> = { birth: 0, relative: 0, event: 0, unknown: 0, recentDeath: 0, declared: 0 };
  for (const f of flaggedList) byReason[f.reason]++;

  const report: PrivacyReport = {
    flagged: flaggedList,
    byReason,
    sanitized: 0,
    removed: 0,
    familiesPrivatized: 0,
    familiesRemoved: 0,
    privateEntriesRemoved: 0,
    submitterRemoved: false,
    externalIdsStripped: 0,
    contactScrubbed: 0,
  };

  // What is marked private on its own — a shared note, a media item, a source;
  // an event or a note inside a record — leaves a stripped copy as well.
  const privateRecords = new Set<string>();
  if (stripData) {
    for (const rec of ds.records) {
      if (rec.xref && !NEVER_DROPPED.has(rec.tag) && isPrivateNode(rec)) privateRecords.add(rec.xref);
    }
  }
  const privateCount = { n: privateRecords.size };
  const publishable = (node: GedNode) => (stripData ? withoutPrivateLines(node, privateRecords, privateCount) : node);

  // Phase 1 — flag / remove transform on top-level records.
  const interim: GedNode[] = [];
  for (const rec of ds.records) {
    if (rec.xref && privateRecords.has(rec.xref)) continue;
    if (rec.tag === "SUBM" && rec.xref && options.file.stripSubmitter) {
      report.submitterRemoved = true;
      continue;
    }
    // MyHeritage `0 _PUBLISH` records hold the publish configuration — site
    // name/address and the account e-mail (`_USERNAME`) — pure owner traces.
    if (rec.tag === "_PUBLISH" && options.file.stripSubmitter) {
      report.submitterRemoved = true;
      continue;
    }
    if (rec.tag === "HEAD" && options.file.stripSubmitter) {
      interim.push({ ...cloneNode(rec), children: cloneNode(rec).children.filter((c) => c.tag !== "SUBM") });
      continue;
    }

    if (rec.tag === "INDI" && rec.xref) {
      if (removeSet.has(rec.xref)) {
        report.removed++;
        continue;
      }
      const indi = ds.individuals.get(rec.xref);
      const isFlagged = indi && flagged.has(rec.xref);
      let node: GedNode;
      if (isFlagged && stripData) {
        const sanitized = sanitizeIndi(rec, indi, options);
        node = addResn ? stampResn(sanitized, ds.version) : sanitized;
        report.sanitized++;
      } else if (isFlagged && addResn) {
        node = stampResn(cloneNode(rec), ds.version); // markOnly: keep data, label it
      } else {
        node = cloneNode(rec);
      }
      node = publishable(node);
      // A person whose every name was private keeps the redacted one.
      if (indi && hasChild(rec, "NAME") && !hasChild(node, "NAME")) {
        node = { ...node, children: [nameNode(indi, options.nameStrategy, options.customName), ...node.children] };
      }
      interim.push(removeSet.size ? scrubRemovedAssociations(node, removeSet) : node);
      continue;
    }

    if (rec.tag === "FAM" && rec.xref) {
      const fam = ds.families.get(rec.xref);
      // A family marked private is treated as one with a flagged spouse.
      const spouseFlagged = !!fam && (fam.private || (!!fam.husband && flagged.has(fam.husband)) || (!!fam.wife && flagged.has(fam.wife)));
      let node = cloneNode(rec);
      if (removeSet.size) node = scrubRemovedAssociations(scrubFamilyPointers(node, removeSet), removeSet);
      if (familyIsEmpty(node)) {
        report.familiesRemoved++;
        continue;
      }
      if (spouseFlagged && stripData) {
        node = sanitizeFamily(node, options);
        if (addResn) node = stampResn(node, ds.version);
        report.familiesPrivatized++;
      } else if (spouseFlagged && addResn) {
        node = stampResn(node, ds.version);
        report.familiesPrivatized++;
      }
      interim.push(publishable(node));
      continue;
    }

    interim.push(publishable(cloneNode(rec)));
  }
  report.privateEntriesRemoved = privateCount.n;

  // Phase 2 — file-level scrubs across every surviving record.
  const counts = { ids: 0, contact: 0 };
  const needsScrub =
    options.file.stripExternalIds || options.file.stripSubmitter ||
    options.file.scrubAddress || options.file.scrubEmail || options.file.scrubPhone;
  const removedSubmitters = new Set(
    options.file.stripSubmitter ? ds.records.filter((r) => r.tag === "SUBM" && r.xref).map((r) => r.xref!) : [],
  );
  const scrubbed = needsScrub ? interim.map((rec) => scrubGeneric(rec, options, counts, removedSubmitters)) : interim;
  // The reader's research notes never leave with a shared file; taken out
  // before the orphan pass, so a note's own media goes with it.
  dropResearchNotes(scrubbed);
  const records = dropOrphanedPersonalRecords(scrubbed, referencedXrefs(ds.records));
  report.externalIdsStripped = counts.ids;
  report.contactScrubbed = counts.contact;

  return { records, report };
}
