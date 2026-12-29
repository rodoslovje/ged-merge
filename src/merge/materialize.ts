import type { Dataset, GedNode } from "../gedcom/types";
import { cloneNode } from "../gedcom/node";
import { relevel } from "../gedcom/mediaForm";
import { contentStamp, familiesNaming, memoOnContent, removeIndividual } from "../gedcom/edit";
import { recordsNaming, remapMergedAssociations } from "../gedcom/assoc";
import type { MatchResult } from "../match/types";
import type { Translate } from "../locales/i18n";
import type { FormatOverrides } from "../normalize/formatOverrides";
import { incomingParentIds, individualFieldRows } from "../review/fields";
import { confirmedPeople, parseDecisionKey, pinnedAdds, type CandidateDecision } from "../review/types";
import { applyRecordPatches, coalescePatches, patchesFromSnapshots, snapshotRecords, type RecordPatch } from "../ui/historyTypes";
import { buildSourXrefMap, foldMatchedSourcePages, mergeTargetVersion, importSourRecords, remapSealingFamilies } from "./applyFields";
import {
  applyImportBranches,
  applyIndividualFamilies,
  applyIndividualRelations,
  makeContext,
  type ImportBranchRequest,
} from "./applyRelations";
import { linkPlacementFor } from "./linkPlacement";
import {
  confirmedFamilyFields,
  decisionPairs,
  fillAddedPlaceCoords,
  mergePlaceFormat,
  type ChangeReport,
  type GraftJoin,
} from "./merge";

/**
 * Incoming people the confirmed decisions ask the save to add: every ticked
 * child, and each parent and partner whose row is not held at "main". A row
 * left untouched counts — an incoming-only parent is taken by default.
 * Whether the person is new to the main file is not asked here; this is only
 * the test for whether an addition already made is still wanted.
 */
export function wantedAdds(
  decisions: ReadonlyMap<string, CandidateDecision>,
  main: Dataset,
  compare: Dataset,
  /** Every confirmed pair, when `decisions` is only part of them — the review
   *  rows weigh all of them when deciding whether parents read crossed. */
  confirmed: ReadonlyMap<string, string> = confirmedPeople(decisions),
): Set<string> {
  const wanted = new Set<string>();
  for (const [key, d] of decisions) {
    if (d.status !== "confirmed") continue;
    const parsed = parseDecisionKey(key);
    if (parsed?.kind !== "individual" || !main.individuals.has(parsed.mainId)) continue;
    const incoming = compare.individuals.get(parsed.compareId);
    if (!incoming) continue;
    for (const id of d.takenChildren ?? []) wanted.add(id);
    // The parents the review rows offer — found in any of the incoming person's
    // child families, crossed when the rows read them crossed.
    const parents = incomingParentIds(main.individuals.get(parsed.mainId), incoming, main, compare, confirmed);
    if (parents.father && d.fields.father !== "main") wanted.add(parents.father);
    if (parents.mother && d.fields.mother !== "main") wanted.add(parents.mother);
    for (const famId of incoming.spouseOf) {
      const fam = compare.families.get(famId);
      const partner = fam?.husband === incoming.id ? fam?.wife : fam?.husband;
      if (partner && d.fields[`fam.${famId}.partner`] !== "main") wanted.add(partner);
    }
  }
  return wanted;
}

export interface MaterializeResult {
  /** The decisions, each carrying the people it has added (`added`). */
  decisions: Map<string, CandidateDecision>;
  /** Every record the step changed, already applied to the dataset — one
   *  undo entry's worth. */
  patches: RecordPatch[];
}

/**
 * Bring the main file in line with what the decisions ask to add, so a person
 * the merge brings in can be edited before the save.
 *
 * A decision that changed (`before` → `after`) and is confirmed adds the new
 * people it asks for — a ticked child, an incoming parent or partner the main
 * file has no record for — linked into their families the way the save would
 * link them. People the main file already has are not linked here: that stays
 * the save's work, so an addition taken back leaves nothing behind.
 *
 * Every addition made earlier that no decision wants any more (unticked,
 * unconfirmed, rejected) is removed again, with whatever was edited on it.
 *
 * Mutates `main`; the patches undo it.
 */
export function materializeAdds(
  main: Dataset,
  compare: Dataset,
  matches: MatchResult,
  before: ReadonlyMap<string, CandidateDecision>,
  after: ReadonlyMap<string, CandidateDecision>,
  t: Translate,
  overrides?: FormatOverrides,
): MaterializeResult {
  // `added` is this function's bookkeeping, not the caller's: a decision
  // rebuilt from its parts (a field choice, a tick) would otherwise lose the
  // people it added, leaving them in the file unclaimed — and the save would
  // add them a second time.
  const decisions = new Map<string, CandidateDecision>();
  for (const [key, d] of after) {
    decisions.set(key, withAddedRecords(withAdded(d, before.get(key)?.added ?? {}), before.get(key)?.addedRecords ?? []));
  }
  const patches: RecordPatch[] = [];

  // Take back what is no longer wanted.
  const wanted = wantedAdds(decisions, main, compare);
  const gone: string[] = [];
  for (const [key, d] of decisions) {
    if (!d.added) continue;
    const entries = Object.entries(d.added);
    const keep = entries.filter(([incomingId]) => wanted.has(incomingId));
    if (keep.length === entries.length) continue;
    for (const [incomingId, mainId] of entries) if (!wanted.has(incomingId)) gone.push(mainId);
    // `set` on a present key keeps its place: this is bookkeeping, not a
    // fresher decision (see `withFreshDecision`).
    decisions.set(key, withAdded(d, Object.fromEntries(keep)));
  }
  if (gone.length) {
    patches.push(...removePeople(main, gone));
    // The sources, repositories, notes and media those people brought along
    // go with them once nothing in the file points at them any more.
    const pruned = pruneAddedRecords(main, decisions, patches);
    if (pruned.size) {
      for (const [key, d] of decisions) {
        if (d.addedRecords?.some((id) => pruned.has(id))) {
          decisions.set(key, withAddedRecords(d, d.addedRecords.filter((id) => !pruned.has(id))));
        }
      }
    }
  }

  // Add what a changed, confirmed decision asks for. A decision with joins
  // left to the save is asked again on every pass: rejecting the matched pair
  // turns its join into an addition, and confirming it settles the flag.
  const pinned = pinnedAdds(decisions);
  const confirmed = confirmedPeople(decisions);
  for (const [key, d] of decisions) {
    if (d.status !== "confirmed") {
      if (d.joins) decisions.set(key, withJoins(d, {}));
      continue;
    }
    if (before.get(key) === after.get(key) && !d.joins) continue;
    // Most changes (a field choice) ask for nobody new; skip the stitching then.
    const asks = [...wantedAdds(new Map([[key, d]]), main, compare, confirmed)].some((id) => !pinned.has(id));
    const added = asks ? addFor(main, compare, matches, decisions, key, d, pinned, t, overrides) : undefined;
    if (added) {
      patches.push(...added.patches);
      for (const [incomingId, mainId] of added.ids) pinned.set(incomingId, mainId);
    }
    const brought = (added?.patches ?? []).filter((p) => p.type === "record" && p.before === null).map((p) => p.id);
    let next = withJoins(
      added?.ids.size ? withAdded(d, { ...d.added, ...Object.fromEntries(added.ids) }) : d,
      Object.fromEntries(added?.joins ?? []),
    );
    if (brought.length) next = withAddedRecords(next, [...(d.addedRecords ?? []), ...brought]);
    if (added?.ids.size || brought.length || !sameJoins(next.joins, d.joins)) decisions.set(key, next);
  }

  return { decisions, patches: coalescePatches(patches) };
}

function withAdded(d: CandidateDecision, added: Record<string, string>): CandidateDecision {
  const next = { ...d };
  if (Object.keys(added).length) next.added = added;
  else delete next.added;
  return next;
}

function withAddedRecords(d: CandidateDecision, ids: string[]): CandidateDecision {
  const next = { ...d };
  if (ids.length) next.addedRecords = [...new Set(ids)];
  else delete next.addedRecords;
  return next;
}

/**
 * Delete every shared record an addition brought (`addedRecords`, across all
 * decisions — one addition may cite what another brought) that nothing in the
 * file references any more, to a fixpoint: a source going can leave its
 * repository unreferenced. Pushes the deletion patches; returns the xrefs.
 */
function pruneAddedRecords(main: Dataset, decisions: ReadonlyMap<string, CandidateDecision>, patches: RecordPatch[]): Set<string> {
  const candidates = new Set<string>();
  for (const d of decisions.values()) for (const id of d.addedRecords ?? []) candidates.add(id);
  const pruned = new Set<string>();
  for (;;) {
    const referenced = new Set<string>();
    const walk = (n: GedNode) => {
      const v = n.value?.trim();
      if (v && candidates.has(v)) referenced.add(v);
      for (const c of n.children) walk(c);
    };
    for (const r of main.records) walk(r);
    const drop = [...candidates].filter((id) => !referenced.has(id) && !pruned.has(id));
    if (!drop.length) return pruned;
    const dropSet = new Set(drop);
    // Each dropped record's position, read in one walk: the first shared
    // record carrying the xref, as a per-id search would find it.
    const indexOf = new Map<string, number>();
    main.records.forEach((r, i) => {
      if (r.xref && dropSet.has(r.xref) && r.tag !== "INDI" && r.tag !== "FAM" && !indexOf.has(r.xref)) indexOf.set(r.xref, i);
    });
    for (const id of drop) {
      candidates.delete(id);
      pruned.add(id);
      const index = indexOf.get(id);
      if (index === undefined) continue; // already gone (deleted in Edit)
      patches.push({ type: "record", id, before: cloneNode(main.records[index]), after: null, index });
    }
    applyRecordPatches(main, patches.filter((p) => p.type === "record" && p.after === null && dropSet.has(p.id)), "redo");
  }
}

/** Two decisions' joins say the same, key by key in the same order — what
 *  comparing their JSON said, without writing both out on every pass. */
function sameJoins(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

function withJoins(d: CandidateDecision, joins: Record<string, string>): CandidateDecision {
  const next = { ...d };
  if (Object.keys(joins).length) next.joins = joins;
  else delete next.joins;
  return next;
}

/** Delete people this feature added, and the families that empties. */
function removePeople(main: Dataset, ids: string[]): RecordPatch[] {
  const indiIds = new Set<string>();
  const famIds = new Set<string>();
  const present = ids.filter((id) => main.individuals.has(id));
  for (const id of present) {
    const indi = main.individuals.get(id)!;
    indiIds.add(id);
    for (const famId of [...indi.spouseOf, ...indi.childOf, ...familiesNaming(main, id)]) famIds.add(famId);
  }
  for (const famId of famIds) {
    const fam = main.families.get(famId);
    for (const m of fam ? [fam.husband, fam.wife, ...fam.children] : []) if (m) indiIds.add(m);
  }
  for (const id of recordsNaming(main.records, new Set(present))) {
    if (main.individuals.has(id)) indiIds.add(id);
    else famIds.add(id);
  }
  const snapshots = snapshotRecords(main, indiIds, famIds);
  for (const id of present) {
    const indi = main.individuals.get(id);
    if (indi) removeIndividual(main, indi);
  }
  return patchesFromSnapshots(main, snapshots);
}

/**
 * A map of live records that hands out a private copy of each record the
 * first time it is asked for, so the merge's stitching code — which edits the
 * nodes it looks up — can run against the live file without touching it, and
 * the copies can be diffed into patches afterwards.
 */
class CopyOnRead extends Map<string, GedNode> {
  readonly copied = new Set<string>();
  private readonly live: ReadonlyMap<string, { raw: GedNode }>;
  constructor(live: ReadonlyMap<string, { raw: GedNode }>) {
    super();
    this.live = live;
  }
  override has(id: string): boolean {
    return super.has(id) || this.live.has(id);
  }
  override get(id: string): GedNode | undefined {
    const own = super.get(id);
    if (own) return own;
    const raw = this.live.get(id)?.raw;
    if (!raw) return undefined;
    const copy = cloneNode(raw);
    super.set(id, copy);
    this.copied.add(id);
    return copy;
  }
}

/**
 * The merge's stitching context over the live file: records are copied the
 * first time they are touched, so the walk can run without changing the file
 * and its copies can be diffed into patches afterwards.
 */
function liveContext(
  main: Dataset,
  compare: Dataset,
  matches: MatchResult,
  decisions: ReadonlyMap<string, CandidateDecision>,
  pinned: ReadonlyMap<string, string>,
  t: Translate,
  overrides: FormatOverrides | undefined,
  newOnly: boolean,
) {
  const individuals = new CopyOnRead(main.individuals);
  const families = new CopyOnRead(main.families);
  // Both are whole-file scans of the main as it stands, so they are kept until
  // the main changes (see `memoOnContent`) — one per confirmed decision, as a
  // restored session's `refreshJoins` asks, was seconds on a large file.
  const liveIds = memoOnContent(main.records, "liveIds", () => {
    const ids = new Set<string>();
    for (const r of main.records) if (r.xref) ids.add(r.xref);
    return ids as ReadonlySet<string>;
  });
  // Sources are the one kind of shared record the stitching edits in place
  // (a matched source gains the page images its new citations name), so
  // they are copied up front; every other record is only read or added to.
  const records = main.records.map((r) => (r.tag === "SOUR" ? cloneNode(r) : r));
  const sourXrefMap = memoOnContent(
    main.records,
    "sourXrefMap",
    // `records` reads as the main does: its sources are copies, not changes.
    () => buildSourXrefMap(compare.records, records, mergeTargetVersion(main, overrides)),
    `${recordsId(compare.records)}:${contentStamp(compare.records)}:${mergeTargetVersion(main, overrides)}`,
  );
  const report: ChangeReport = {
    changes: [], deferred: [], graftJoins: [], recordsChanged: 0, newPersons: 0, newFamilies: 0,
    recordLabels: {}, recordKinds: {}, familySpouses: {}, newIndividuals: {}, customTags: {},
  };
  const { rejectedPairs, confirmedPairs } = decisionPairs(decisions);
  const ctx = makeContext(
    main, compare, matches, records, individuals, families, report, new Set(), t, sourXrefMap,
    rejectedPairs, confirmedPairs, linkPlacementFor(main, overrides, compare),
    { pinned, afterHighest: true, newOnly, recordXrefs: liveIds },
  );
  return { ctx, individuals, families, records, liveIds, sourXrefMap, report };
}

const recordsIds = new WeakMap<GedNode[], number>();
let lastRecordsId = 0;
/** A stable number for a record list, naming the other file in a memo stamp. */
function recordsId(records: GedNode[]): number {
  let id = recordsIds.get(records);
  if (id === undefined) recordsIds.set(records, (id = ++lastRecordsId));
  return id;
}

/**
 * Every join the save would make while importing the marked branches: incoming
 * people it takes to be someone the main file already has, on the matcher's
 * suggestion alone. A dry run of the save's own walk — nothing is written.
 */
export function previewBranchJoins(
  main: Dataset,
  compare: Dataset,
  matches: MatchResult,
  decisions: ReadonlyMap<string, CandidateDecision>,
  requests: Iterable<ImportBranchRequest>,
  t: Translate,
): GraftJoin[] {
  const { ctx } = liveContext(main, compare, matches, decisions, pinnedAdds(decisions), t, undefined, false);
  ctx.beginGraftPhase();
  applyImportBranches(requests, main, compare, ctx);
  return ctx.report.graftJoins;
}

/** A relative the save will link a person to who is already a record of the
 *  main file. Only new people are added ahead of the save (see
 *  `materializeAdds`), so Edit previews these links instead. */
export interface PendingRelativeLink {
  role: "father" | "mother" | "partner" | "child";
  /** The main person the save links. */
  id: string;
  /** The family the link lands in — one of the main file's, or (`newFamily`)
   *  one the save makes, named by the dry run's own xref. */
  famId: string;
  newFamily: boolean;
  /** The save links them on the matcher's word alone (`CandidateDecision.joins`). */
  unconfirmed: boolean;
}

/**
 * The links to existing people one confirmed decision leaves to the save: a
 * dry run of the save's own stitching for it (not `newOnly`, so matched
 * relatives are joined, as the save joins them), read back as the parents,
 * partners and children the person gains. Changes nothing.
 */
export function previewRelativeLinks(
  main: Dataset,
  compare: Dataset,
  matches: MatchResult,
  decisions: ReadonlyMap<string, CandidateDecision>,
  key: string,
  t: Translate,
  overrides?: FormatOverrides,
): PendingRelativeLink[] {
  const d = decisions.get(key);
  const parsed = parseDecisionKey(key);
  if (d?.status !== "confirmed" || parsed?.kind !== "individual") return [];
  const mainIndi = main.individuals.get(parsed.mainId);
  const incoming = compare.individuals.get(parsed.compareId);
  if (!mainIndi || !incoming) return [];

  const pinned = pinnedAdds(decisions);
  const { ctx } = liveContext(main, compare, matches, decisions, pinned, t, overrides, false);
  const rejectedEvents = d.rejectedEvents?.length ? new Set(d.rejectedEvents) : undefined;
  const rows = individualFieldRows(t, mainIndi, incoming, main, compare, mergePlaceFormat(main, overrides), rejectedEvents, false, confirmedPeople(decisions));
  applyIndividualRelations(parsed.mainId, mainIndi, incoming, rows, d.fields, main, compare, ctx);
  applyIndividualFamilies(
    parsed.mainId, mainIndi, incoming, rows, { ...d.fields, ...confirmedFamilyFields(decisions) },
    main, compare, ctx, new Set((d.takenChildren ?? []).filter((id) => !pinned.has(id))), true,
  );

  const joined = new Set(Object.values(d.joins ?? {}));
  const refs = (node: GedNode | undefined, tag: string) =>
    (node?.children ?? []).filter((c) => c.tag === tag && c.value).map((c) => c.value!.trim());
  const links: PendingRelativeLink[] = [];
  const push = (role: PendingRelativeLink["role"], id: string | undefined, famId: string, had: Set<string>) => {
    if (!id || id === parsed.mainId || had.has(id) || !main.individuals.has(id)) return;
    links.push({ role, id, famId, newFamily: !main.families.has(famId), unconfirmed: joined.has(id) });
  };
  const person = ctx.indiNode(parsed.mainId);
  const parentsHad = new Set(mainIndi.childOf.flatMap((f) => {
    const fam = main.families.get(f);
    return [fam?.husband, fam?.wife].filter((id): id is string => !!id);
  }));
  for (const famId of refs(person, "FAMC")) {
    const fam = ctx.famNode(famId);
    push("father", refs(fam, "HUSB")[0], famId, parentsHad);
    push("mother", refs(fam, "WIFE")[0], famId, parentsHad);
  }
  const partnersHad = new Set(mainIndi.spouseOf.flatMap((f) => {
    const fam = main.families.get(f);
    return [fam?.husband, fam?.wife].filter((id): id is string => !!id);
  }));
  for (const famId of refs(person, "FAMS")) {
    const fam = ctx.famNode(famId);
    push("partner", [...refs(fam, "HUSB"), ...refs(fam, "WIFE")].find((id) => id !== parsed.mainId), famId, partnersHad);
    const childrenHad = new Set(main.families.get(famId)?.children ?? []);
    for (const child of refs(fam, "CHIL")) push("child", child, famId, childrenHad);
  }
  return links;
}

/**
 * Work out every confirmed decision's joins afresh, without changing the file
 * — for decisions that arrive without them, like a restored session's.
 */
export function refreshJoins(
  main: Dataset,
  compare: Dataset,
  matches: MatchResult,
  decisions: ReadonlyMap<string, CandidateDecision>,
  t: Translate,
  overrides?: FormatOverrides,
): Map<string, CandidateDecision> {
  const out = new Map(decisions);
  const pinned = pinnedAdds(decisions);
  const confirmed = confirmedPeople(decisions);
  for (const [key, d] of decisions) {
    if (d.status !== "confirmed") continue;
    const asks = [...wantedAdds(new Map([[key, d]]), main, compare, confirmed)].some((id) => !pinned.has(id));
    const run = asks ? addFor(main, compare, matches, decisions, key, d, pinned, t, overrides, true) : undefined;
    const next = withJoins(d, Object.fromEntries(run?.joins ?? []));
    if (!sameJoins(next.joins, d.joins)) out.set(key, next);
  }
  return out;
}

/** Add the new people one decision asks for, and name the ones the save will
 *  join to an existing record instead; undefined when it is no person's match.
 *  A dry run only names them, adding nobody. */
function addFor(
  main: Dataset,
  compare: Dataset,
  matches: MatchResult,
  decisions: ReadonlyMap<string, CandidateDecision>,
  key: string,
  d: CandidateDecision,
  pinned: ReadonlyMap<string, string>,
  t: Translate,
  overrides?: FormatOverrides,
  dry = false,
): { patches: RecordPatch[]; ids: Map<string, string>; joins: Map<string, string> } | undefined {
  const parsed = parseDecisionKey(key);
  if (parsed?.kind !== "individual") return undefined;
  const mainIndi = main.individuals.get(parsed.mainId);
  const incoming = compare.individuals.get(parsed.compareId);
  if (!mainIndi || !incoming) return undefined;

  const { ctx, individuals, families, records, liveIds, sourXrefMap, report } =
    liveContext(main, compare, matches, decisions, pinned, t, overrides, true);
  const rejectedEvents = d.rejectedEvents?.length ? new Set(d.rejectedEvents) : undefined;
  const rows = individualFieldRows(t, mainIndi, incoming, main, compare, mergePlaceFormat(main, overrides), rejectedEvents, false, confirmedPeople(decisions));
  applyIndividualRelations(parsed.mainId, mainIndi, incoming, rows, d.fields, main, compare, ctx);
  // A child somebody else's decision already added is that decision's.
  const taken = new Set((d.takenChildren ?? []).filter((id) => !pinned.has(id)));
  applyIndividualFamilies(
    parsed.mainId, mainIndi, incoming, rows, { ...d.fields, ...confirmedFamilyFields(decisions) },
    main, compare, ctx, taken, true,
  );
  if (dry || !ctx.added.size) return { patches: [], ids: new Map(), joins: ctx.joins };

  dropLoneFamilies(records, liveIds, individuals, families);
  const people = records.filter((r) => r.xref && !liveIds.has(r.xref));
  // The sources the new people cite, as the save brings them across.
  foldMatchedSourcePages(
    [...people, ...records.filter((r) => r.tag === "SOUR" || r.tag === "OBJE")],
    compare,
    sourXrefMap,
  );
  importSourRecords(records, compare, sourXrefMap, report.customTags);
  remapSealingFamilies(people, records, compare, (incomingId) => ctx.resolved(incomingId), mergeTargetVersion(main, overrides));
  remapMergedAssociations(people, (incomingId) => ctx.resolved(incomingId));
  fillAddedPlaceCoords(people, records);

  const patches: RecordPatch[] = [];
  // The lines the merge built carry `level: 0` wherever they sit; set them
  // from depth on what goes into the main (see `relevelRecords`).
  const changed = (type: "individual" | "family" | "record", id: string, live: GedNode, copy: GedNode) => {
    relevel(copy, 0);
    if (JSON.stringify(live) !== JSON.stringify(copy)) patches.push({ type, id, before: cloneNode(live), after: copy });
  };
  for (const id of individuals.copied) changed("individual", id, main.individuals.get(id)!.raw, individuals.get(id)!);
  for (const id of families.copied) changed("family", id, main.families.get(id)!.raw, families.get(id)!);
  const liveSources = new Map(main.records.filter((r) => r.tag === "SOUR" && r.xref).map((r) => [r.xref!, r]));
  for (const r of records) {
    if (!r.xref) continue;
    const live = liveSources.get(r.xref);
    if (live) changed("record", r.xref, live, r);
    else if (!liveIds.has(r.xref)) {
      const type = r.tag === "INDI" ? "individual" : r.tag === "FAM" ? "family" : "record";
      relevel(r, 0);
      patches.push({ type, id: r.xref, before: null, after: r });
    }
  }
  applyRecordPatches(main, patches, "redo");
  return { patches, ids: new Map(ctx.added), joins: ctx.joins };
}

/**
 * A family the stitching created that ended up holding one person — the main
 * person's union with a partner the save will link, say — is the save's to
 * make, not this step's: left in, it would sit in the file as a family of one.
 */
function dropLoneFamilies(records: GedNode[], liveIds: ReadonlySet<string>, individuals: CopyOnRead, families: CopyOnRead): void {
  const dropped = new Set<GedNode>();
  for (const fam of records.filter((r) => r.tag === "FAM" && r.xref && !liveIds.has(r.xref))) {
    const members = fam.children.filter((c) => (c.tag === "HUSB" || c.tag === "WIFE" || c.tag === "CHIL") && c.value);
    if (members.length >= 2) continue;
    for (const m of members) {
      const person = individuals.get(m.value!);
      if (person) person.children = person.children.filter((c) => !((c.tag === "FAMS" || c.tag === "FAMC") && c.value === fam.xref));
    }
    families.delete(fam.xref!);
    dropped.add(fam);
  }
  if (!dropped.size) return;
  // One compaction in place (the array's identity keys its caches), keeping order.
  let kept = 0;
  for (const r of records) if (!dropped.has(r)) records[kept++] = r;
  records.length = kept;
}
