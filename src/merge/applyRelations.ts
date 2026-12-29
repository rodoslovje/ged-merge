import {
  FAM_CHILD_ORDER,
  INDI_CHILD_ORDER,
  insertOrdered,
  insertRecord,
  insertRecords,
} from "../gedcom/edit";
import { childrenByTag, firstChild } from "../gedcom/node";
import { EDITABLE_FAM_EVENT_TAGS, familyEventLabel } from "../gedcom/eventTags";
import type { Dataset, GedNode, SourceCitation } from "../gedcom/types";
import { displayName } from "../match/relatives";
import { datesTooltipOf, lifespanOf } from "../gedcom/lifespan";
import type { MatchResult } from "../match/types";
import { defaultChoice, FAM_EVENT_TEXT_SUBS, type FieldChoice, type FieldRow, type ImportDirection } from "../review/types";
import { incomingParentIds, pairedMainFamilies, relativePersonSimilarity, RELATIVE_PAIR_THRESHOLD } from "../review/fields";
import { birthYearsApart, identityEvidence, noGivenNameInCommon } from "../match/similarity";
import { sexConflicts } from "../match/scoreIndividual";
import { newSourceCitations } from "../gedcom/source";
import type { ChangeReport, GraftJoinPerson } from "./merge";
import type { PlacedLink } from "./linkPlacement";
import type { Translate } from "../locales/i18n";
import { writeVersionOf } from "../normalize/formatOverrides";
import {
  applyBareEvent,
  applyEventAssociations,
  applyEventSources,
  applyEventSub,
  applyEventValue,
  applyLinks,
  applyNotes,
  applyPrivateFlag,
  applyNoEvents,
  applyRecordSources,
  cloneNodeRemapped,
  collectCustomTags,
  combineEventEdits,
  effectiveEventSubChoice,
  linkChanges,
  newNode,
  placeCopiedEvidence,
  reservedXrefs,
  stripForeignPointers,
  SUB_LABEL_KEY,
  SUB_TAG,
  type EventSubEdit,
  type EventSubField,
  type LinkPlacement,
  type SourXrefMap,
} from "./applyFields";

type Row = FieldRow;

export interface MergeContext {
  /** incoming individual id → its matched main individual id (if any). */
  incToMain: Map<string, string>;
  /** Look up a (cloned) main individual record node by xref. */
  indiNode: (id: string) => GedNode | undefined;
  /** Look up a (cloned) main family record node by xref. */
  famNode: (id: string) => GedNode | undefined;
  /** Create a fresh empty FAM record (inserted before TRLR, indexed). */
  createFamily: () => { id: string; node: GedNode };
  /** Resolve an incoming individual to a main id, adding it as a new record
   *  when it has no match — or when the match is one a graft may not join on
   *  (see `graftJoinHolds`). Returns undefined if it can't be resolved. */
  resolve: (incomingId: string) => string | undefined;
  /** The main id an incoming individual already resolves to — a match, or a
   *  new record an earlier decision created — without creating anything. */
  resolved: (incomingId: string) => string | undefined;
  /** Whether {@link resolve} would add this incoming individual to the file as
   *  a new record: nobody in the main matches them, none was made for them
   *  yet, and they are not held back. Asked before a link that may be refused. */
  wouldImport: (incomingId: string) => boolean;
  /** Import an incoming individual as a fresh main record, ignoring any match
   *  the engine suggested for it. Used where the user's explicit pick has to
   *  outrank a suggestion (see the taken-children path). */
  importNew: (incomingId: string) => string | undefined;
  /** Whether a main and an incoming record are the same relative *by the rule
   *  the review table aligns children with* — which is not the matcher's rule,
   *  and decides what the user was shown before picking. */
  pairedAsRelatives: (mainId: string, incomingId: string) => boolean;
  /** Whether the user confirmed this pair as the same person, rather than the
   *  matcher merely proposing it. Only a confirmation outranks hard genealogical
   *  evidence against the pairing. */
  confirmedPair: (mainId: string, incomingId: string) => boolean;
  /** The `PEDI` the incoming file records on this child's link to this
   *  incoming family (adopted, foster, …), if any. */
  childPedigree: (incomingId: string, incomingFamId: string) => string | undefined;
  /** The families the incoming file makes this person a child of. */
  incomingChildOf: (incomingId: string) => readonly string[] | undefined;
  /** Run `run` with the records it adds held back and placed in one go at
   *  its end — a step adding tens of thousands of records would otherwise
   *  move the whole record list for each. Nothing in the run may look a new
   *  record up in `records` (the node maps hold them). */
  batchInserts: <T>(run: () => T) => T;
  /** Display label for a main id, for the change report. */
  label: (id: string) => string;
  /** A main id (or a record this merge added) as the preview writes a person. */
  person: (id: string) => GraftJoinPerson;
  /** An incoming record as the preview writes a person — it has no main id. */
  incomingPerson: (incomingId: string) => GraftJoinPerson;
  report: ChangeReport;
  touched: Set<string>;
  /** Family pointers written back onto individuals, reported once the merge is
   *  done — see {@link reportFamilyLinks}. */
  familyLinks: { indiId: string; tag: "FAMS" | "FAMC"; famId: string }[];
  /** Incoming family ids already stitched in by applyIndividualFamilies, so a
   *  family shared by two confirmed spouses isn't merged in twice. */
  processedFamIds: Set<string>;
  /** Switch new-record changes from here on to "via graft" — called once the
   *  whole-branch import phase begins, so addNewIndividual/createFamily tag the
   *  records they add as imported subtrees (the preview shows them as "Incoming"). */
  beginGraftPhase: () => void;
  /** Incoming id → main id of every person this context added as a new
   *  record, so a caller can tell which records it created for whom. */
  added: ReadonlyMap<string, string>;
  /** Under `newOnly`: incoming id → the existing main record `resolve` would
   *  have joined them to, a link left to the save. Steps that find the save
   *  would not join after all take their entry out. */
  joins: Map<string, string>;
  /** Translator for human-readable change/deferred labels. */
  t: Translate;
  /** Compare SOUR/REPO xref → output xref. Used to remap nodes cloned from compare. */
  sourXrefMap: SourXrefMap;
  /** Full merged records array, needed for SOUR-link matching in applyEventSources. */
  records: GedNode[];
  /** How this file writes links and page images — see {@link LinkPlacement}. */
  linkPlacement: LinkPlacement;
}

export function makeContext(
  main: Dataset,
  compare: Dataset,
  matches: MatchResult,
  records: GedNode[],
  indiNodes: Map<string, GedNode>,
  famNodes: Map<string, GedNode>,
  report: ChangeReport,
  touched: Set<string>,
  t: Translate,
  sourXrefMap: SourXrefMap,
  /** `${mainId}|${compareId}` pairs the user rejected — never reused as a join
   *  point, so the incoming record is imported as a new person instead of being
   *  silently merged into the (wrongly) matched main record. */
  rejectedPairs: Set<string> = new Set(),
  /** `${mainId}|${compareId}` pairs the user confirmed — the only identities the
   *  merge trusts over the files' own evidence (see `confirmedPair`). */
  confirmedPairs: Set<string> = new Set(),
  linkPlacement: LinkPlacement = { linkFormat: "WWW", pageMedia: "source", citationPage: "number" },
  opts: {
    /** Incoming people a confirmed decision already added to the main file
     *  before the save (incoming id → their new main id — see
     *  `CandidateDecision.added`). Each is the same person as their incoming
     *  record by construction, so they join as a confirmed pair and are never
     *  added a second time; one whose record has since been deleted in Edit is
     *  not brought back either. */
    pinned?: ReadonlyMap<string, string>;
    /** Number fresh records past the file's highest id instead of filling the
     *  first gap — for records added to the live file, where a gap may be a
     *  record deleted this session that undo can still bring back. */
    afterHighest?: boolean;
    /** `resolve` adds people but never joins one the main file already had
     *  (pinned people excepted): links to existing records are left to the
     *  save, so taking an addition back removes all it did. */
    newOnly?: boolean;
    /** Every xref `records` holds, when the caller already has the set (the
     *  live file's, kept between merges) — read, never added to. */
    recordXrefs?: ReadonlySet<string>;
  } = {},
): MergeContext {
  const pinned = opts.pinned ?? new Map<string, string>();
  const incToMain = new Map<string, string>();
  for (const c of matches.individuals) {
    if (rejectedPairs.has(`${c.mainId}|${c.compareId}`)) continue;
    // A match can outlive its main person: the worker matched against the
    // main as loaded, and a person deleted in Edit mode since is still named
    // by the candidate. Joining on them would write their id as a spouse or
    // child pointer to a record the file no longer holds, so the incoming
    // person is imported as a record of their own instead.
    if (!indiNodes.has(c.mainId)) continue;
    incToMain.set(c.compareId, c.mainId);
  }
  // A pair the user confirmed outranks the matcher's other candidates for the
  // same incoming person, whichever the list happened to name last — or the
  // person would be stitched in a second time, onto the record not chosen.
  for (const pair of confirmedPairs) {
    const [mainId, compareId] = pair.split("|");
    if (indiNodes.has(mainId)) incToMain.set(compareId, mainId);
  }
  // Pinned people outrank whatever the matcher suggested for them.
  const suppressed = new Set<string>();
  const confirmed = pinned.size ? new Set(confirmedPairs) : confirmedPairs;
  for (const [incomingId, mainId] of pinned) {
    if (!indiNodes.has(mainId)) {
      incToMain.delete(incomingId);
      suppressed.add(incomingId);
      continue;
    }
    incToMain.set(incomingId, mainId);
    confirmed.add(`${mainId}|${incomingId}`);
  }

  // Over a large file the record ids are a set of hundreds of thousands: a
  // caller holding one already hands it over, and only this merge's own ids
  // are added on top.
  const fresh = new Set<string>();
  if (!opts.recordXrefs) for (const r of records) if (r.xref) fresh.add(r.xref);
  const base = opts.recordXrefs;
  const used = {
    has: (id: string) => fresh.has(id) || !!base?.has(id),
    add: (id: string) => void fresh.add(id),
  };
  // Output xrefs promised to compare shared records (imported at the end by
  // importSourRecords): a fresh INDI/FAM id must not squat on one, or the
  // promised import would be skipped and its pointers would resolve to the
  // squatter.
  for (const outXref of reservedXrefs(sourXrefMap)) used.add(outXref);
  const counters = new Map<string, number>();
  const allocXref = (prefix = "I"): string => {
    let n =
      counters.get(prefix) ??
      (opts.afterHighest ? Math.max(highestXref(fresh, prefix), base ? highestXrefOf(base, prefix) : 0) + 1 : 1);
    let id: string;
    do {
      id = `@${prefix}${n++}@`;
    } while (used.has(id));
    counters.set(prefix, n);
    used.add(id);
    return id;
  };
  // Records this context adds, held back while a batch runs (see
  // `batchInserts`) and placed in one rebuild of the list at its end.
  let pendingInserts: GedNode[] | null = null;
  const place = (node: GedNode): void => {
    if (pendingInserts) pendingInserts.push(node);
    else insertRecord(records, node);
  };

  const createFamily = (): { id: string; node: GedNode } => {
    const id = allocXref("F");
    const node = newNode("FAM");
    node.xref = id;
    place(node);
    famNodes.set(id, node);
    report.changes.push({ recordId: id, field: t("merge.field.newFamily"), from: "", to: "", action: "incoming", newRecord: true, viaGraft: graftPhase || undefined });
    report.newFamilies++;
    touched.add(id);
    return { id, node };
  };

  // Flipped on by beginGraftPhase() once whole-branch imports start, so records
  // added during that phase are reported as imported subtrees, not match stitching.
  let graftPhase = false;

  const addedLabels = new Map<string, string>();
  const addedFromIncoming = new Map<string, string>(); // incomingId → new main id
  const joins = new Map<string, string>(); // incomingId → existing main id, left to the save

  /**
   * Does a suggested pairing hold up well enough to fuse two records on?
   *
   * Every join the merge makes on its own fuses records nobody reviewed: the
   * user confirmed one person (or pointed a graft at one anchor) and their
   * relatives resolve through `incToMain`, which holds every candidate the
   * matcher produced — weak ones included. So before a match is reused as a
   * join point, ask the two hard same-person questions the duplicate finder
   * asks, in their cross-file form: a weighted average lets an agreeing
   * surname, place and sex drown out a given name or a birth year that settles
   * the question on its own, and a wrong join hangs the incoming person's
   * spouse and children off a main record that was never them. A recorded
   * sex that disagrees settles it too — the matcher gates on it, but a
   * suggestion can also come from an imported matches table or a shared _UID.
   *
   * Parents are deliberately *not* asked about here: a walk that meets a
   * disagreeing parent has its own answer for it — the ancestor walk stops and
   * reports whose parent was kept, and a contradicted child is imported as a
   * person of their own — and both are better than refusing the identity.
   *
   * Passing the vetoes is necessary but not sufficient: a pair the questions
   * cannot even be asked of — a bare-surname spouse stub with no given name
   * and no dates against some dated main person — must not be fused either,
   * or the matcher's weakest guess quietly files a household under a stranger
   * ({@link identityEvidence}). Such a person is imported as a record of their
   * own instead.
   *
   * A confirmed pair is exempt — a confirmation outranks the files' evidence.
   */
  const graftJoinHolds = (mainId: string, incomingId: string): boolean => {
    if (confirmed.has(`${mainId}|${incomingId}`)) return true;
    const m = main.individuals.get(mainId);
    const c = compare.individuals.get(incomingId);
    if (!m || !c) return true; // nothing to judge on — leave the match alone
    return identityEvidence(m, c) && !sexConflicts(m, c) && !noGivenNameInCommon(m, c) && !birthYearsApart(m, c);
  };

  /** The main record an incoming person is matched to, once the vetoes have
   *  had their say. A pairing that fails them is dropped *for good*, because
   *  later steps resolve this incoming id too and must reach the record made
   *  for them rather than the person they were mistaken for. */
  const matchedJoin = (incomingId: string): string | undefined => {
    const matched = incToMain.get(incomingId);
    if (matched === undefined) return undefined;
    if (graftJoinHolds(matched, incomingId)) return matched;
    incToMain.delete(incomingId);
    return undefined;
  };

  /** Incoming id → main id of every unconfirmed join the merge acted on so
   *  far, listed or not — the walk resolves the same person once per family
   *  they belong to, and later joins lean on earlier ones. */
  const notedJoins = new Map<string, string>();

  /** Is this pair one the merge already stands on — confirmed by the user, or
   *  a join it acted on earlier in the walk? */
  const established = (mainId: string, incomingId: string): boolean =>
    confirmed.has(`${mainId}|${incomingId}`) || notedJoins.get(incomingId) === mainId;

  /**
   * Does the main file itself back this join up? It does when a relative of
   * the incoming person is already established as the very person who is the
   * same kind of relative of the main person in the main file: Marina joined
   * as the wife of a Tomaž who already joined, and your file has Marina as
   * that Tomaž's wife. Both files then agree on a relationship, not only on a
   * name and a year, and listing the join would bury the ones nobody backs.
   *
   * Only earlier joins count, so the first person a walk reaches — the
   * anchor — is never backed by the relatives it vouches for in turn.
   */
  const corroborated = (mainId: string, incomingId: string): boolean => {
    const rm = relativesOf(main, mainId);
    const rc = relativesOf(compare, incomingId);
    return (["parents", "spouses", "children"] as const).some((kind) =>
      rc[kind].some((c) => rm[kind].some((m) => established(m, c))),
    );
  };

  /**
   * Name an identity the merge is acting on that the user never confirmed.
   * Recorded where the merge *uses* the join (`resolve`, which is called to
   * link something) rather than where it merely peeks at it, so the preview
   * lists the people relatives really were hung on. A join the main file
   * backs up ({@link corroborated}) is acted on just the same, only not listed.
   */
  const noteGraftJoin = (mainId: string, incomingId: string): void => {
    if (confirmed.has(`${mainId}|${incomingId}`) || notedJoins.has(incomingId)) return;
    const backed = corroborated(mainId, incomingId);
    notedJoins.set(incomingId, mainId);
    if (backed) return;
    const m = main.individuals.get(mainId);
    const c = compare.individuals.get(incomingId);
    if (!m || !c) return;
    report.graftJoins.push({ mainId, compareId: incomingId, main: personOf(m), incoming: personOf(c) });
  };

  const addNewIndividual = (incomingId: string): string | undefined => {
    if (suppressed.has(incomingId)) return undefined;
    const cached = addedFromIncoming.get(incomingId);
    if (cached) return cached;
    const incIndi = compare.individuals.get(incomingId);
    if (!incIndi) return undefined;
    const newId = allocXref();
    const node = cloneNodeRemapped(incIndi.raw, sourXrefMap);
    // Its citations and event links in the main's shape, as a matched
    // person's are written.
    placeCopiedEvidence(node, incIndi.raw, sourXrefMap, records, linkPlacement);
    collectCustomTags(node, report.customTags);
    node.xref = newId;
    // Drop pointers into the compare file's namespace: family links (re-linked
    // only into the family being merged) plus associations/submitter links,
    // which have no import path and would dangle — or hit an unrelated main
    // record — if kept. Dropped associations are surfaced as deferred.
    // Associations survive this (marked, then resolved once every record is
    // placed — see `remapMergedAssociations`); ALIA has no import path.
    const dropped = stripForeignPointers(node, (xref) => compare.individuals.has(xref) || compare.families.has(xref));
    if (dropped.includes("ALIA")) {
      report.deferred.push({
        recordId: newId,
        field: t("merge.field.associations"),
        reason: t("merge.reason.aliaNotImported"),
      });
    }
    place(node);
    indiNodes.set(newId, node);
    addedFromIncoming.set(incomingId, newId);
    const name = displayName(incIndi.names[0]);
    addedLabels.set(newId, name);
    report.recordLabels[newId] = name;
    // The incoming record this person is a copy of: the save preview needs its
    // sex, lifespan and facts to show the new person the way it shows everyone
    // else — it can't look the fresh xref up in the (pre-merge) main dataset.
    (report.newIndividuals ??= {})[newId] = incIndi;
    report.changes.push({ recordId: newId, field: t("merge.field.newPerson"), from: "", to: name, action: "incoming", newRecord: true, viaGraft: graftPhase || undefined });
    report.newPersons++;
    touched.add(newId);
    return newId;
  };

  return {
    incToMain,
    indiNode: (id) => indiNodes.get(id),
    famNode: (id) => famNodes.get(id),
    createFamily,
    resolve: (incomingId) => {
      if (suppressed.has(incomingId)) return undefined;
      const matched = matchedJoin(incomingId);
      if (matched === undefined) return addNewIndividual(incomingId);
      if (opts.newOnly && !pinned.has(incomingId)) {
        // Only the matcher's word needs flagging: a pair you confirmed is yours.
        if (!confirmed.has(`${matched}|${incomingId}`)) joins.set(incomingId, matched);
        return undefined;
      }
      noteGraftJoin(matched, incomingId);
      return matched;
    },
    resolved: (incomingId) => matchedJoin(incomingId) ?? addedFromIncoming.get(incomingId),
    wouldImport: (incomingId) =>
      !suppressed.has(incomingId) && matchedJoin(incomingId) === undefined && !addedFromIncoming.has(incomingId),
    importNew: addNewIndividual,
    pairedAsRelatives: (mainId, incomingId) => {
      const m = main.individuals.get(mainId);
      const c = compare.individuals.get(incomingId);
      // Asked only about children (see the call site), and the review aligns
      // children on their given names alone — ask it the same way.
      return !!m && !!c && relativePersonSimilarity(m, c, "child") >= RELATIVE_PAIR_THRESHOLD;
    },
    confirmedPair: (mainId, incomingId) => confirmed.has(`${mainId}|${incomingId}`),
    childPedigree: (incomingId, incomingFamId) => {
      const famc = compare.individuals.get(incomingId)?.raw.children.find((c) => c.tag === "FAMC" && c.value === incomingFamId);
      return famc?.children.find((c) => c.tag === "PEDI")?.value?.trim() || undefined;
    },
    incomingChildOf: (incomingId) => compare.individuals.get(incomingId)?.childOf,
    batchInserts: (run) => {
      if (pendingInserts) return run();
      pendingInserts = [];
      try {
        return run();
      } finally {
        const added = pendingInserts;
        pendingInserts = null;
        insertRecords(records, added);
      }
    },
    label: (id) =>
      addedLabels.get(id) ?? displayName(main.individuals.get(id)?.names[0]),
    person: (id) => {
      const indi = main.individuals.get(id);
      const added = report.newIndividuals?.[id];
      if (indi) return { ...personOf(indi), id };
      if (added) return { ...personOf(added), name: addedLabels.get(id) ?? displayName(added.names[0]) };
      return { name: id, years: "", dates: "", sex: "U" };
    },
    incomingPerson: (incomingId) => {
      const indi = compare.individuals.get(incomingId);
      return indi ? personOf(indi) : { name: incomingId, years: "", dates: "", sex: "U" };
    },
    beginGraftPhase: () => {
      graftPhase = true;
    },
    report,
    touched,
    familyLinks: [],
    processedFamIds: new Set<string>(),
    added: addedFromIncoming,
    joins,
    t,
    sourXrefMap,
    records,
    linkPlacement,
  };
}

const highestXrefs = new WeakMap<ReadonlySet<string>, Map<string, number>>();
/** {@link highestXref} of a set that is never added to, worked out once. */
function highestXrefOf(ids: ReadonlySet<string>, prefix: string): number {
  let byPrefix = highestXrefs.get(ids);
  if (!byPrefix) highestXrefs.set(ids, (byPrefix = new Map()));
  let n = byPrefix.get(prefix);
  if (n === undefined) byPrefix.set(prefix, (n = highestXref(ids, prefix)));
  return n;
}

/** The highest number among `@<prefix><n>@` ids, 0 when there is none. */
function highestXref(ids: Iterable<string>, prefix: string): number {
  const re = new RegExp(`^@${prefix}(\\d+)@$`);
  let max = 0;
  for (const id of ids) {
    const m = re.exec(id);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max;
}

/**
 * Stitch an incoming family's spouses and/or children into a main family node.
 * Spouse slots are read from the (possibly already-edited) node so it works on
 * both existing and freshly-created families. Each missing spouse/child is
 * resolved to a main record (matched or newly added) and wired up.
 */
export function applyFamilyStructure(
  famNode: GedNode,
  incFam: import("../gedcom/types").Family,
  ctx: MergeContext,
  opts: {
    spouses: boolean;
    takenChildren: Set<string>;
    /** True when `takenChildren` are children the user ticked one by one (the
     *  review's "add this child"), rather than a whole family swept in by a
     *  branch graft. An explicit tick outranks a suggested match; a graft must
     *  not, or re-importing a branch would duplicate people. */
    explicitPicks?: boolean;
    /** Every incoming person already has the main record they stand for — a
     *  whole-file merge resolves everyone before it stitches families — so a
     *  child whose parents disagree is left out with a note, as a confirmed
     *  pair is, rather than split into a second record of the same person. */
    keepIdentity?: boolean;
  },
): { refusedChildren: Set<string> } {
  /** Incoming children this family refused to take because the main person they
   *  resolve to already has parents of their own. A graft must not walk on
   *  through them: the identity that produced the refusal is the same one that
   *  would hang their spouses and descendants off the wrong main person. */
  const refusedChildren = new Set<string>();
  const famId = famNode.xref;
  if (!famId) return { refusedChildren };
  const slotValue = (tag: string) => firstChild(famNode, tag)?.value;

  if (opts.spouses) {
    const mainHusb = slotValue("HUSB");
    const mainWife = slotValue("WIFE");
    const incHusbMain = incFam.husband ? ctx.resolved(incFam.husband) : undefined;
    const incWifeMain = incFam.wife ? ctx.resolved(incFam.wife) : undefined;
    // When one spouse already sits in the opposite slot on `famNode` (e.g. a
    // sex-unknown main record placed in HUSB that the incoming file lists as
    // WIFE), map each incoming spouse to the swapped slot so the partner lands
    // in the open slot instead of colliding with the matched person.
    const swapped =
      (!!incHusbMain && incHusbMain === mainWife && incWifeMain !== mainWife) ||
      (!!incWifeMain && incWifeMain === mainHusb && incHusbMain !== mainHusb);
    const spouses: Array<["HUSB" | "WIFE", string | undefined]> = swapped
      ? [["WIFE", incFam.husband], ["HUSB", incFam.wife]]
      : [["HUSB", incFam.husband], ["WIFE", incFam.wife]];
    for (const [role, incSlot] of spouses) {
      if (!incSlot) continue;
      // Peek at the slot before the incoming partner becomes a record: with
      // somebody else already in it the link is refused below — and resolving
      // first left the partner in the file as a new person tied to no family,
      // whom nobody had chosen to add (the parents' stitch peeks the same way).
      const occupant = slotValue(role);
      if (occupant && ctx.wouldImport(incSlot)) {
        deferNamingPeople(
          ctx,
          famId,
          ctx.t(role === "HUSB" ? "merge.field.husband" : "merge.field.wife"),
          "merge.reason.mainHasSpouse",
          { kept: [ctx.person(occupant)], incoming: [ctx.incomingPerson(incSlot)] },
        );
        continue;
      }
      const targetId = ctx.resolve(incSlot);
      if (!targetId) {
        // A join left to the save into a slot already taken is no join: the
        // save keeps the slot's occupant.
        if (slotValue(role)) ctx.joins.delete(incSlot);
        continue;
      }
      const mainSlot = slotValue(role);
      // One person cannot be both spouses: a sex-unknown record the main
      // placed as HUSB, whose incoming family lists them as WIFE, would
      // otherwise be written into the other slot too.
      if (slotValue(role === "HUSB" ? "WIFE" : "HUSB") === targetId) continue;
      if (mainSlot) {
        if (mainSlot !== targetId) {
          deferNamingPeople(
            ctx,
            famId,
            ctx.t(role === "HUSB" ? "merge.field.husband" : "merge.field.wife"),
            "merge.reason.mainHasSpouse",
            { kept: [ctx.person(mainSlot)], incoming: [ctx.person(targetId)] },
          );
        }
        continue;
      }
      if (addPointer(famNode, role, targetId, FAM_CHILD_ORDER)) {
        linkBack(ctx, targetId, "FAMS", famId);
        ctx.report.changes.push({
          recordId: famId,
          field: ctx.t(role === "HUSB" ? "merge.field.husband" : "merge.field.wife"),
          from: "",
          to: ctx.label(targetId),
          action: "incoming",
          unedited: true,
          spouseSlot: true,
        });
        ctx.touched.add(famId);
      }
    }
  }

  if (opts.takenChildren.size > 0) {
    const existing = new Set(
      childrenByTag(famNode, "CHIL").map((c) => c.value),
    );
    for (const incChild of incFam.children) {
      // Children are opt-in: only stitch in the ones the user explicitly took.
      if (!opts.takenChildren.has(incChild)) continue;
      const known = ctx.incToMain.get(incChild);
      // The matcher may pair this incoming child with a main person the family
      // already lists as a child — a pairing the review never shows, since it
      // aligns children by its own name/birth-year rule and so offered this one
      // as an addition. Ticking it is the user saying "that's somebody else",
      // and an explicit pick outranks a suggestion: import the incoming record
      // as a person of its own instead of silently dropping the tick.
      // Guarded by that same alignment rule, so this only fires for a child the
      // review really did put on a line of its own.
      // A confirmed pair is exempt: the user said these two are one person, and a
      // child added before the save may since have been renamed in Edit.
      const takeOver =
        opts.explicitPicks && !!known && existing.has(known) && !ctx.confirmedPair(known, incChild) &&
        !ctx.pairedAsRelatives(known, incChild);
      let targetId = takeOver ? ctx.importNew(incChild) : ctx.resolve(incChild);
      // A join left to the save (`newOnly`) is judged here as the save would
      // judge it: no join for a child the family already lists, and a match
      // already born into another family is a person of their own unless you
      // confirmed the pair — then the save leaves the child out.
      const pending = targetId ? undefined : ctx.joins.get(incChild);
      if (pending) {
        const elsewhere = childFamilyOf(pending, ctx);
        if (existing.has(pending)) ctx.joins.delete(incChild);
        else if (elsewhere && elsewhere !== famId) {
          ctx.joins.delete(incChild);
          if (!ctx.confirmedPair(pending, incChild)) {
            ctx.incToMain.delete(incChild);
            targetId = ctx.importNew(incChild);
          }
        }
      }
      if (!targetId || existing.has(targetId)) continue;
      // A person is born into exactly one family, so a record that is already
      // somebody else's child cannot also be born here: the pairing and the two
      // files' parentage cannot both be right. Linking anyway would write a
      // second FAMC — not a link, but two birth families on one person, which
      // the health check flags and no merge may mint.
      const otherFamId = childFamilyOf(targetId, ctx);
      // The incoming person's own new record, which their file places in more
      // than one family (born into one, adopted into another): a second family
      // link is what their file says, not a disagreement between two files.
      const ownCopy = ctx.added.get(incChild) === targetId && (ctx.incomingChildOf(incChild)?.length ?? 0) > 1;
      if (otherFamId && otherFamId !== famId && !ownCopy) {
        if (ctx.confirmedPair(targetId, incChild) || opts.keepIdentity) {
          // You confirmed these two are the same person, so the disagreement is
          // about the parents, not the identity — and that is yours to settle.
          // The child is left out and the preview names the parents your file
          // keeps, the way the ancestor walk reports a disagreeing parent.
          const parents = coupleOf(otherFamId, ctx);
          deferNamingPeople(
            ctx,
            famId,
            ctx.t("merge.field.child"),
            parents.length ? "merge.reason.childHasParents" : "merge.reason.childHasFamily",
            parents.length ? { child: [ctx.person(targetId)], kept: parents } : { child: [ctx.person(targetId)] },
          );
          refusedChildren.add(incChild);
          continue;
        }
        // Nobody vouched for this pairing — it is the matcher's suggestion, and
        // the parents contradict it. Take the contradiction at its word: these
        // are two people. Drop the suggestion for good, because later steps of
        // the same graft resolve this incoming id too and must reach the record
        // made here rather than the main person it was mistaken for. No note is
        // filed: asking for a branch is asking for the people in it, and the
        // person appears in the preview as the new record they are.
        ctx.incToMain.delete(incChild);
        const own = ctx.importNew(incChild);
        if (!own || existing.has(own)) continue;
        targetId = own;
      }
      if (addPointer(famNode, "CHIL", targetId, FAM_CHILD_ORDER)) {
        existing.add(targetId);
        linkBack(ctx, targetId, "FAMC", famId, ctx.childPedigree(incChild, incFam.id));
        ctx.report.changes.push({
          recordId: famId,
          // A child that resolved to a record the main file already had is
          // linked in, not imported — said apart so the preview doesn't read as
          // if the incoming person's data came along with them.
          field: ctx.t(targetId === known ? "merge.field.childLinked" : "merge.field.child"),
          from: "",
          to: ctx.label(targetId),
          action: "incoming",
          unedited: true,
        });
        ctx.touched.add(famId);
      }
    }
  }
  return { refusedChildren };
}

/**
 * The family the merged tree currently calls this person's birth family.
 *
 * Reads the *live* node first: a FAMC wired by an earlier decision in this same
 * merge exists only there, and the pre-merge dataset would miss it.
 */
function childFamilyOf(mainId: string, ctx: MergeContext, main?: Dataset, parents?: ParentCouple): string | undefined {
  const live = (ctx.indiNode(mainId)?.children ?? [])
    .filter((c) => c.tag === "FAMC" && c.value)
    .map((c) => c.value!);
  const famIds = live.length ? live : main?.individuals.get(mainId)?.childOf ?? [];
  // A person with more than one parent family — adoptive and birth — is being
  // given parents: the family that already holds one of them is the one meant.
  // Taking the first regardless wrote a birth mother in as the adoptive
  // father's wife, and reported the birth father the other family already
  // holds as a conflict with the adoptive one.
  if (parents && famIds.length > 1) {
    for (const id of famIds) {
      const node = ctx.famNode(id);
      if (!node) continue;
      if (
        (parents.HUSB && firstChild(node, "HUSB")?.value === parents.HUSB) ||
        (parents.WIFE && firstChild(node, "WIFE")?.value === parents.WIFE)
      ) return id;
    }
  }
  return famIds[0];
}

/** The main records of the parents about to be linked, as far as they have
 *  one yet — what {@link childFamilyOf} picks a parent family by. */
function knownParents(slots: Array<{ role: "HUSB" | "WIFE"; incParentId: string }>, ctx: MergeContext): ParentCouple {
  const known: ParentCouple = {};
  for (const { role, incParentId } of slots) {
    const id = ctx.resolved(incParentId);
    if (id) known[role] = id;
  }
  return known;
}

/** A family's parents, husband first — empty when it names none. */
function coupleOf(famId: string, ctx: MergeContext): GraftJoinPerson[] {
  const famNode = ctx.famNode(famId);
  if (!famNode) return [];
  return (["HUSB", "WIFE"] as const)
    .map((role) => firstChild(famNode, role)?.value)
    .filter((id): id is string => !!id)
    .map((id) => ctx.person(id));
}

/** A person as the preview writes one: name, years, sex colour. */
function personOf(indi: import("../gedcom/types").Individual): GraftJoinPerson {
  return { name: displayName(indi.names[0]), years: lifespanOf(indi), dates: datesTooltipOf(indi), sex: indi.sex };
}

/** A person's parents, spouses and children as one file records them. */
function relativesOf(ds: Dataset, id: string): { parents: string[]; spouses: string[]; children: string[] } {
  const out = { parents: [] as string[], spouses: [] as string[], children: [] as string[] };
  const indi = ds.individuals.get(id);
  if (!indi) return out;
  for (const famId of indi.childOf) {
    const fam = ds.families.get(famId);
    for (const p of [fam?.husband, fam?.wife]) if (p) out.parents.push(p);
  }
  for (const famId of indi.spouseOf) {
    const fam = ds.families.get(famId);
    if (!fam) continue;
    for (const p of [fam.husband, fam.wife]) if (p && p !== id) out.spouses.push(p);
    out.children.push(...fam.children);
  }
  return out;
}

/**
 * File a note on what the merge left as your file has it, naming people. The
 * text report reads `reason` — the names alone, a couple joined by " & " — and
 * the preview rebuilds the same sentence from `reasonKey` with each person
 * written out in full.
 */
function deferNamingPeople(
  ctx: Pick<MergeContext, "report" | "t">,
  recordId: string,
  field: string,
  reasonKey: string,
  people: Record<string, GraftJoinPerson[]>,
): void {
  const names = Object.fromEntries(
    Object.entries(people).map(([k, ps]) => [k, ps.map((p) => p.name).join(" & ")]),
  );
  ctx.report.deferred.push({ recordId, field, reason: ctx.t(reasonKey, names), reasonKey, people });
}

/** Effective non-"main" choice for a row, falling back to `defaultChoice(row)`
 *  (never blindly `"incoming"`, so rows that default to `"both"` — e.g.
 *  `incomingRecordLinks` / `incomingAddsOnly` — never wipe main citations). */
/** A family event's per-field rows other than its sources: the text
 *  sub-fields and the people it names (a wedding's witnesses). */
const FAM_EVENT_ROW_SUBS = [...FAM_EVENT_TEXT_SUBS, "assoc"] as const;

function rowChoice(rows: Row[], fields: Record<string, FieldChoice>, key: string): FieldChoice | undefined {
  const row = rows.find((r) => r.key === key);
  if (!row || row.state === "agree" || row.state === "main-only") return undefined;
  const choice = fields[key] ?? defaultChoice(row as never);
  return choice === "main" ? undefined : choice;
}

/** True when the user's choice for a row means "take from incoming". */
function wantsIncoming(rows: Row[], fields: Record<string, FieldChoice>, key: string): boolean {
  return rowChoice(rows, fields, key) !== undefined;
}

/**
 * Stitch a confirmed individual's parents taken from the incoming side into the
 * person's child-family (created if absent). The parent is linked to the matched
 * main person when known, else added as a new record.
 */
export function applyIndividualRelations(
  mainId: string,
  _mainIndi: import("../gedcom/types").Individual,
  incomingIndi: import("../gedcom/types").Individual,
  rows: Row[],
  fields: Record<string, FieldChoice>,
  main: Dataset,
  compare: Dataset,
  ctx: MergeContext,
): void {
  const parents: Array<["father" | "mother", "HUSB" | "WIFE", string]> = [
    ["father", "HUSB", "merge.field.father"],
    ["mother", "WIFE", "merge.field.mother"],
  ];
  // The parents this stitch links, for finding the family they already form.
  const slots = parents.flatMap(([key, role, labelKey]) => {
    const incParentId = wantsIncoming(rows, fields, key) ? rowIncomingRef(rows, key) : undefined;
    return incParentId ? [{ role, incParentId, labelKey }] : [];
  });
  // The incoming family of exactly the parents taken, whose facts (their
  // marriage) a family created for them carries.
  const father = slots.find((s) => s.role === "HUSB")?.incParentId;
  const mother = slots.find((s) => s.role === "WIFE")?.incParentId;
  const parentsFam = incomingIndi.childOf
    .map((id) => compare.families.get(id))
    .find((f) => !!f && f.husband === father && f.wife === mother);
  let childFam: { id: string; node: GedNode } | undefined;
  for (const { role, incParentId, labelKey } of slots) {
    // Peek at the slot before materializing the incoming parent: with a
    // different parent already linked, setSpouseSlot refuses the link — and
    // importing first used to leave the incoming parent in the file as a
    // disconnected record nobody chose to add. Deferred here with the same
    // wording, naming the incoming person from the compare file directly.
    const existingFamId = childFamilyOf(mainId, ctx, main, knownParents(slots, ctx));
    const existingFamNode = existingFamId ? ctx.famNode(existingFamId) : undefined;
    const occupant = existingFamNode ? firstChild(existingFamNode, role)?.value : undefined;
    if (occupant && occupant !== ctx.resolved(incParentId)) {
      const incName = compare.individuals.get(incParentId)?.names[0];
      deferNamingPeople(ctx, existingFamId!, ctx.t(labelKey), "merge.reason.mainHasSpouse", {
        kept: [ctx.person(occupant)],
        incoming: [{ ...ctx.incomingPerson(incParentId), name: incName ? displayName(incName) : incParentId }],
      });
      continue;
    }
    const targetId = ctx.resolve(incParentId);
    if (!targetId) continue;
    childFam ??= ensureChildFamily(mainId, main, ctx, coupleToLink(slots, ctx), parentsFam && ((node) => copyFamilyFacts(node, parentsFam, compare, ctx)), knownParents(slots, ctx));
    setSpouseSlot(childFam.node, role, targetId, ctx.t(labelKey), ctx);
  }
}

/**
 * Stitch a confirmed individual's marriages: spouse, marriage facts, and
 * children. Each incoming family the person belongs to is paired with the
 * main family for the same couple (created if absent), then its spouse
 * (if "partners" taken), marriage date/place/addr (per the MARR choices) and
 * children (if "children" taken) are merged in.
 */
export function applyIndividualFamilies(
  mainId: string,
  mainIndi: import("../gedcom/types").Individual,
  incomingIndi: import("../gedcom/types").Individual,
  rows: Row[],
  fields: Record<string, FieldChoice>,
  main: Dataset,
  compare: Dataset,
  ctx: MergeContext,
  /** Incoming child ids the user opted to stitch in (see `CandidateDecision.takenChildren`). */
  takenChildIds: Set<string>,
  /** Only link people — partners and children — and leave every family fact,
   *  note and source to the save (see `materializeAdds`). */
  structureOnly = false,
  /** Whether the main side of a family row (by key, with its live value) was
   *  edited after the choice was confirmed — an "incoming" choice on such a
   *  row stands down, as `applyRows` does for a person's own rows. */
  editedSinceConfirm?: (rowKey: string, liveMain: string) => boolean,
): void {
  // The main family each incoming family was paired with in the review — the
  // pair whose rows the user actually judged. The merge writes into exactly
  // that family: its own spouse-matching heuristics below are only a fallback
  // for families the review left unpaired, so a marriage date reviewed against
  // one family can never land in another.
  const reviewPairs = pairedMainFamilies(mainIndi, incomingIndi, main, compare, ctx.confirmedPair);
  for (const incFamId of incomingIndi.spouseOf) {
    // A family with both spouses confirmed as matches is visited once per
    // spouse; only stitch it in on the first visit, or append-style fields
    // (notes, sources, "both" choices) would be applied twice.
    if (ctx.processedFamIds.has(incFamId)) continue;
    const incFam = compare.families.get(incFamId);
    if (!incFam) continue;
    const famKey = `fam.${incFamId}`;

    const takeSpouses = wantsIncoming(rows, fields, `${famKey}.partner`);
    // Children this family contributes that the user opted to take.
    const famTakenChildren = new Set(incFam.children.filter((id) => takenChildIds.has(id)));
    const takeChildren = famTakenChildren.size > 0;
    const marriageChoice = (sub: EventSubField): FieldChoice | undefined => {
      const raw = rowChoice(rows, fields, `${famKey}.MARR.${sub}`);
      return raw ? effectiveEventSubChoice(sub, raw) : undefined;
    };
    const EVENT_SUBS = [...FAM_EVENT_ROW_SUBS, "sources", "header"] as const;
    const wantFamEvent = EDITABLE_FAM_EVENT_TAGS.some((etag) =>
      EVENT_SUBS.some((s) => wantsIncoming(rows, fields, `${famKey}.${etag}.${s}`)),
    );
    const wantFamLinks = wantsIncoming(rows, fields, `${famKey}.links`);
    // A family whose only incoming change is its note or its private flag is
    // still a family to write into: without these two the loop skipped it and
    // the choice the reader made on that row went nowhere.
    const wantFamNotes = wantsIncoming(rows, fields, `${famKey}.notes`);
    const wantFamPrivate = wantsIncoming(rows, fields, `${famKey}.private`);
    const wantFamNoEvents = wantsIncoming(rows, fields, `${famKey}.noEvents`);
    if (!takeSpouses && !takeChildren && (structureOnly || (!wantFamEvent && !wantFamLinks && !wantFamNotes && !wantFamPrivate && !wantFamNoEvents))) continue;
    ctx.processedFamIds.add(incFamId);

    const otherIncId = incFam.husband === incomingIndi.id ? incFam.wife : incFam.husband;
    // `resolved`, not `incToMain`: the spouse may be a new record another
    // decision already imported, and their family must be found, not re-made.
    const otherMainId = otherIncId ? ctx.resolved(otherIncId) : undefined;

    const reviewMainFamId = reviewPairs.get(incFamId);
    let famNode = reviewMainFamId ? ctx.famNode(reviewMainFamId) : undefined;
    famNode ??= findMainSpouseFamily(mainId, otherMainId, ctx, incomingIndi.spouseOf.length, mainIndi,
      // The review pairs a union with a main family whenever the two could be
      // the same marriage; leaving this one unpaired means it showed the user a
      // family of its own, with a partner it judged a different person. Honour
      // that: this union gets its own new family rather than collapsing into
      // the person's lone existing one, which would file a second wife and her
      // children under the first wife's marriage.
      !reviewPairs.has(incFamId));
    if (!famNode) famNode = createPersonFamily(mainId, mainIndi.sex, ctx, incFam.wife === incomingIndi.id ? "WIFE" : "HUSB");

    applyFamilyStructure(famNode, incFam, ctx, { spouses: takeSpouses, takenChildren: famTakenChildren, explicitPicks: true });
    if (structureOnly) continue;
    const famRecordId = famNode.xref!;
    // An Edit-mode change to this family made after the match was confirmed
    // wins over the incoming value (see `isOverwritableRow`).
    const standsDown = (key: string, choice: FieldChoice): boolean => {
      if (choice !== "incoming" || !editedSinceConfirm) return false;
      const row = rows.find((r) => r.key === key);
      if (!row || !editedSinceConfirm(key, row.main)) return false;
      ctx.report.deferred.push({ recordId: famRecordId, field: row.label, reason: ctx.t("merge.reason.editedAfterConfirm") });
      return true;
    };

    // An incoming event no field row brings (`1 MARR Y`, see
    // `buildFamilyRows`): the event itself. Not when the family has one by now
    // — the other spouse's pass may already have brought it.
    for (const etag of EDITABLE_FAM_EVENT_TAGS) {
      const headerKey = `${famKey}.${etag}.header`;
      if (!wantsIncoming(rows, fields, headerKey) || firstChild(famNode, etag)) continue;
      if (applyBareEvent(famNode, incFam.raw, etag, 0, writeVersionOf(ctx.linkPlacement.overrides), FAM_CHILD_ORDER, new Map())) {
        const label = rows.find((r) => r.key === headerKey)?.label ?? familyEventLabel(etag, ctx.t);
        ctx.report.changes.push({ recordId: famRecordId, field: label, from: "", to: "", action: "incoming", unedited: true });
        ctx.touched.add(famRecordId);
      }
    }

    const marrEntries: EventSubEdit[] = [];
    // The shared list: a sub-field with no tag of its own (the event's line
    // value) or no row on a marriage (an ordinance's temple) is skipped below.
    for (const sub of FAM_EVENT_ROW_SUBS) {
      const choice = marriageChoice(sub);
      if (!choice || standsDown(`${famKey}.MARR.${sub}`, choice)) continue;
      const subTag = SUB_TAG[sub];
      if (!subTag && sub !== "assoc") continue;
      const rowKey = `${famKey}.MARR.${sub}`;
      const row = rows.find((r) => r.key === rowKey);
      const applied = sub === "assoc"
        ? applyEventAssociations(famNode, incFam.raw, "MARR", choice, 0, 0, FAM_CHILD_ORDER, ctx.sourXrefMap, ctx.report.customTags, writeVersionOf(ctx.linkPlacement.overrides))
        : applyEventSub(famNode, incFam.raw, "MARR", subTag, choice, 0, 0, FAM_CHILD_ORDER, ctx.sourXrefMap, ctx.report.customTags);
      if (applied) {
        marrEntries.push({ sub, field: ctx.t(SUB_LABEL_KEY[sub]), from: row?.main ?? "", to: row?.incoming ?? "", action: choice });
        ctx.touched.add(famNode.xref!);
      }
    }
    ctx.report.changes.push(...combineEventEdits(famNode.xref!, ctx.t("event.MARR"), marrEntries));

    const marrSourcesChoice = marriageChoice("sources");
    if (marrSourcesChoice && !standsDown(`${famKey}.MARR.sources`, marrSourcesChoice)) {
      const marrRow = rows.find((r) => r.key === `${famKey}.MARR.sources`);
      // Links the incoming family kept on the record itself, which the review
      // has already moved onto this event (see `FieldRow.incomingRecordLinks`).
      const placedLinks: PlacedLink[] = [];
      if (applyEventSources(famNode, incFam.raw, "MARR", marrSourcesChoice, 0, 0, FAM_CHILD_ORDER, ctx.sourXrefMap, ctx.records, ctx.linkPlacement, ctx.report.customTags, undefined, marrRow?.incomingRecordLinks, placedLinks)) {
        const cited = placedLinks.map((p) => p.citation).filter((c): c is SourceCitation => !!c);
        const plain = placedLinks.filter((p) => !p.citation).map((p) => p.url);
        ctx.report.changes.push({ recordId: famNode.xref!, field: ctx.t("field.sources"), from: "", to: "", action: marrSourcesChoice, group: ctx.t("event.MARR"), unedited: marrSourcesChoice === "incoming", sources: [...newSourceCitations(marrRow?.mainSources, marrRow?.incomingSources), ...cited], links: plain.length ? plain : undefined });
        ctx.touched.add(famNode.xref!);
      }
    }

    // Engagement, Separation, Divorce, custom Event, Status — same pattern as
    // MARR; the value-bearing tags (`_MSTAT Partners`, `1 EVEN <v>`)
    // additionally carry a `.value` sub. A custom EVEN reports under its own
    // TYPE name ("Civil Partnership"), matching how the review labels it.
    for (const evTag of EDITABLE_FAM_EVENT_TAGS.filter((tg) => tg !== "MARR")) {
      const evName =
        (evTag === "EVEN" && incFam.events.find((e) => e.tag === "EVEN")?.type?.trim()) ||
        familyEventLabel(evTag, ctx.t);
      const evEntries: EventSubEdit[] = [];
      for (const sub of FAM_EVENT_ROW_SUBS) {
        const key = `${famKey}.${evTag}.${sub}`;
        const rawChoice = rowChoice(rows, fields, key);
        if (!rawChoice) continue;
        const choice = effectiveEventSubChoice(sub, rawChoice);
        if (standsDown(key, choice)) continue;
        const row = rows.find((r) => r.key === key);
        let applied: boolean;
        if (sub === "value") {
          applied = applyEventValue(famNode, incFam.raw, evTag, choice, 0, 0, writeVersionOf(ctx.linkPlacement.overrides), FAM_CHILD_ORDER);
        } else if (sub === "assoc") {
          applied = applyEventAssociations(famNode, incFam.raw, evTag, choice, 0, 0, FAM_CHILD_ORDER, ctx.sourXrefMap, ctx.report.customTags, writeVersionOf(ctx.linkPlacement.overrides));
        } else {
          const subTag = SUB_TAG[sub];
          if (!subTag) continue;
          applied = applyEventSub(famNode, incFam.raw, evTag, subTag, choice, 0, 0, FAM_CHILD_ORDER, ctx.sourXrefMap, ctx.report.customTags);
        }
        if (applied) {
          evEntries.push({ sub, field: ctx.t(SUB_LABEL_KEY[sub]), from: row?.main ?? "", to: row?.incoming ?? "", action: choice });
          ctx.touched.add(famNode.xref!);
        }
      }
      ctx.report.changes.push(...combineEventEdits(famNode.xref!, evName, evEntries));
      const evSourcesKey = `${famKey}.${evTag}.sources`;
      const evSourcesChoice = rowChoice(rows, fields, evSourcesKey);
      if (evSourcesChoice && !standsDown(evSourcesKey, evSourcesChoice)) {
        const choice = evSourcesChoice;
        const evRow = rows.find((r) => r.key === evSourcesKey);
        const evPlaced: PlacedLink[] = [];
        if (applyEventSources(famNode, incFam.raw, evTag, choice, 0, 0, FAM_CHILD_ORDER, ctx.sourXrefMap, ctx.records, ctx.linkPlacement, ctx.report.customTags, undefined, evRow?.incomingRecordLinks, evPlaced)) {
          const cited = evPlaced.map((p) => p.citation).filter((c): c is SourceCitation => !!c);
          const plain = evPlaced.filter((p) => !p.citation).map((p) => p.url);
          ctx.report.changes.push({ recordId: famNode.xref!, field: ctx.t("field.sources"), from: "", to: "", action: choice, group: evName, unedited: choice === "incoming", sources: [...newSourceCitations(evRow?.mainSources, evRow?.incomingSources), ...cited], links: plain.length ? plain : undefined });
          ctx.touched.add(famNode.xref!);
        }
      }
    }

    // The family's own record-level citations and links — the couple's
    // counterpart to a person's "Sources" row. Applied after every family
    // event, so a link whose register documents one (a marriage book's page)
    // lands on the event, which this very merge may have just brought in.
    const famLinksKey = `${famKey}.links`;
    const famLinksRow = rows.find((r) => r.key === famLinksKey);
    if (famLinksRow && wantsIncoming(rows, fields, famLinksKey)) {
      const choice = fields[famLinksKey] ?? defaultChoice(famLinksRow as never);
      if (applyRecordSources(famNode, incFam.raw, choice, FAM_CHILD_ORDER, ctx.sourXrefMap, ctx.records, ctx.linkPlacement, ctx.report.customTags)) {
        ctx.report.changes.push({ recordId: famNode.xref!, field: famLinksRow.label, from: "", to: "", action: choice, unedited: choice === "incoming", sources: newSourceCitations(famLinksRow.mainSources, famLinksRow.incomingSources) });
        ctx.touched.add(famNode.xref!);
      }
      const placed = applyLinks(famNode, famLinksRow.incomingLinkIcons ?? [], famLinksRow.mainLinkIcons ?? [], ctx.linkPlacement, ctx.records, reservedXrefs(ctx.sourXrefMap));
      for (const change of linkChanges(famNode.xref!, famLinksRow.label, choice, placed, new Map(), ctx.t)) {
        ctx.report.changes.push(change);
        ctx.touched.add(famNode.xref!);
      }
    }

    // Family notes.
    const famNotesKey = `${famKey}.notes`;
    const famNotesChoice = rowChoice(rows, fields, famNotesKey);
    if (famNotesChoice && !standsDown(famNotesKey, famNotesChoice)) {
      const choice = famNotesChoice;
      const famNotesRow = rows.find((r) => r.key === famNotesKey);
      if (applyNotes(famNode, incFam.raw, choice, ctx.sourXrefMap, FAM_CHILD_ORDER, ctx.report.customTags)) {
        ctx.report.changes.push({
          recordId: famNode.xref!,
          field: ctx.t("field.notes"),
          from: famNotesRow?.main ?? "",
          to: incFam.notes?.join("\n") ?? "",
          action: choice,
          unedited: choice === "incoming",
        });
        ctx.touched.add(famNode.xref!);
      }
    }

    // Family private flag (additive — see applyPrivateFlag).
    const famPrivateKey = `${famKey}.private`;
    if (wantsIncoming(rows, fields, famPrivateKey)) {
      const choice = fields[famPrivateKey] ?? "incoming";
      if (applyPrivateFlag(famNode, ctx.records, ctx.linkPlacement.overrides)) {
        ctx.report.changes.push({
          recordId: famNode.xref!,
          field: ctx.t("field.private"),
          from: "",
          to: "🔒",
          action: choice,
          unedited: choice === "incoming",
        });
        ctx.touched.add(famNode.xref!);
      }
    }

    // The couple's "did not happen" statements (additive — see applyNoEvents).
    const famNoKey = `${famKey}.noEvents`;
    if (wantFamNoEvents && applyNoEvents(famNode, incFam.raw, ctx.sourXrefMap)) {
      const choice = fields[famNoKey] ?? "incoming";
      const row = rows.find((r) => r.key === famNoKey);
      ctx.report.changes.push({
        recordId: famNode.xref!,
        field: ctx.t("field.noEvents"),
        from: row?.main ?? "",
        to: row?.incoming ?? "",
        action: choice,
        unedited: choice === "incoming",
      });
      ctx.touched.add(famNode.xref!);
    }
  }
}

/**
 * Find the main family pairing this person with the given (matched) spouse.
 *
 * Reads the *live* merged tree — the person's FAMS pointers on their cloned
 * node and each family's current HUSB/WIFE — not the pre-merge dataset: a
 * family created or stitched by an earlier decision in this same merge exists
 * only there, and re-reading the original `spouseOf` would miss it and mint a
 * duplicate family for the same couple (double FAMS/FAMC on everyone in it).
 */
export function findMainSpouseFamily(
  mainId: string,
  otherMainId: string | undefined,
  ctx: MergeContext,
  /** How many families the *incoming* person belongs to — the lone-family
   *  fallback below needs a single marriage on each side, or a person with
   *  several incoming marriages would collapse them all into their first
   *  main-side family. */
  incomingFamCount: number,
  /** Pre-merge fallback for the person's family list, when the live node is
   *  somehow absent. */
  fallbackIndi?: import("../gedcom/types").Individual,
  /** The review showed this union as a family of its own — skip the lone-family
   *  collapse below, which exists for unions the review never ruled on. */
  reviewedAsOwnFamily = false,
): GedNode | undefined {
  const node = ctx.indiNode(mainId);
  const famIds = node
    ? node.children.filter((c) => c.tag === "FAMS" && c.value).map((c) => c.value!)
    : fallbackIndi?.spouseOf ?? [];
  const otherSpouse = (famNode: GedNode): string | undefined => {
    const husb = firstChild(famNode, "HUSB")?.value;
    const wife = firstChild(famNode, "WIFE")?.value;
    return husb === mainId ? wife : husb;
  };
  for (const famId of famIds) {
    const famNode = ctx.famNode(famId);
    if (!famNode) continue;
    const other = otherSpouse(famNode);
    if (otherMainId ? other === otherMainId : !other) return famNode;
  }
  // Single marriage on each side: pair the lone families even without a match id
  // — but not when the incoming partner is a *different* confirmed individual
  // than the one already in the lone family. That's a genuine second union, so
  // it gets its own new family instead of colliding with this one. (An unmatched
  // partner keeps collapsing here, so a missed match still surfaces as a
  // "different spouse" conflict rather than silently spawning a duplicate.)
  if (!reviewedAsOwnFamily && famIds.length === 1 && incomingFamCount === 1) {
    const famNode = ctx.famNode(famIds[0]);
    const other = famNode && otherSpouse(famNode);
    if (famNode && !(otherMainId && other && other !== otherMainId)) return famNode;
  }
  return undefined;
}

/** Create a new family with the main person placed in their sex's slot — or,
 *  when their sex is unknown, in the slot the incoming family gave them. */
function createPersonFamily(
  mainId: string,
  sex: import("../gedcom/types").Sex,
  ctx: MergeContext,
  incomingRole: "HUSB" | "WIFE" = "HUSB",
): GedNode {
  const fam = ctx.createFamily();
  const role = sex === "F" ? "WIFE" : sex === "M" ? "HUSB" : incomingRole;
  addPointer(fam.node, role, mainId, FAM_CHILD_ORDER);
  linkBack(ctx, mainId, "FAMS", fam.id);
  return fam.node;
}

/** The main ids a person's incoming parents resolve to, by slot. */
type ParentCouple = { HUSB?: string; WIFE?: string };

/**
 * The parents a child family should hold, for reusing a couple the main file
 * already records — or undefined when it cannot be known: a parent about to
 * be linked who has no main record yet would join whatever family is picked,
 * and become the parent of its other children too.
 */
function coupleToLink(slots: Array<{ role: "HUSB" | "WIFE"; incParentId: string }>, ctx: MergeContext): ParentCouple | undefined {
  const couple: ParentCouple = {};
  for (const { role, incParentId } of slots) {
    const id = ctx.resolved(incParentId);
    if (!id) return undefined;
    couple[role] = id;
  }
  return couple;
}

/**
 * A family the main file (or this merge) already has for exactly this couple:
 * the same husband *and* the same wife, and an empty slot where the couple
 * has nobody. So two parents already married to each other get their child
 * added to that marriage instead of a second family of the same pair, while
 * a father alone never takes a family whose wife the incoming file did not
 * name as the mother.
 */
function familyOfCouple(couple: ParentCouple, ctx: MergeContext): { id: string; node: GedNode } | undefined {
  const anchor = couple.HUSB ?? couple.WIFE;
  const anchorNode = anchor ? ctx.indiNode(anchor) : undefined;
  if (!anchorNode) return undefined;
  for (const link of childrenByTag(anchorNode, "FAMS")) {
    const node = link.value ? ctx.famNode(link.value) : undefined;
    if (!node) continue;
    if (firstChild(node, "HUSB")?.value === couple.HUSB && firstChild(node, "WIFE")?.value === couple.WIFE) {
      return { id: link.value!, node };
    }
  }
  return undefined;
}

/**
 * The family node where the main person is a child, creating one if absent —
 * or, given the `couple` about to be linked as parents, joining the family
 * those two already form (see {@link familyOfCouple}).
 */
function ensureChildFamily(
  mainId: string,
  main: Dataset,
  ctx: MergeContext,
  couple?: ParentCouple,
  /** Called with the family when this call creates it, not when it finds one. */
  onCreate?: (node: GedNode) => void,
  /** The parents being linked who have a main record: which of several
   *  parent families is meant (see {@link childFamilyOf}). */
  known?: ParentCouple,
): { id: string; node: GedNode } {
  // Prefer the live merged tree's FAMC over the original dataset's: a child
  // family created earlier in this merge (e.g. by the confirmed-match parent
  // stitch) is wired onto the cloned indi node but absent from `main`, so
  // reading `main` here would miss it and create a duplicate family.
  const existing = childFamilyOf(mainId, ctx, main, known);
  if (existing) {
    const node = ctx.famNode(existing);
    if (node) return { id: existing, node };
  }
  const shared = couple ? familyOfCouple(couple, ctx) : undefined;
  if (shared) {
    addPointer(shared.node, "CHIL", mainId, FAM_CHILD_ORDER);
    linkBack(ctx, mainId, "FAMC", shared.id);
    ctx.report.changes.push({
      recordId: shared.id,
      field: ctx.t(main.individuals.has(mainId) ? "merge.field.childLinked" : "merge.field.child"),
      from: "",
      to: ctx.label(mainId),
      action: "incoming",
      unedited: true,
    });
    ctx.touched.add(shared.id);
    return shared;
  }
  const fam = ctx.createFamily();
  onCreate?.(fam.node);
  addPointer(fam.node, "CHIL", mainId, FAM_CHILD_ORDER);
  linkBack(ctx, mainId, "FAMC", fam.id);
  return fam;
}

const MEMBER_TAGS = new Set(["HUSB", "WIFE", "CHIL"]);

/**
 * Give a family this merge created for an incoming family everything that
 * family records besides its members — marriage, divorce and other events,
 * sources, notes, media, its own extensions — with pointers into the incoming
 * file's shared records remapped. Without it a grafted couple arrives with
 * no marriage.
 */
export function copyFamilyFacts(target: GedNode, incFam: import("../gedcom/types").Family, compare: Dataset, ctx: MergeContext): void {
  const original = { ...incFam.raw, children: incFam.raw.children.filter((c) => !MEMBER_TAGS.has(c.tag)) };
  const facts = cloneNodeRemapped(original, ctx.sourXrefMap);
  placeCopiedEvidence(facts, original, ctx.sourXrefMap, ctx.records, ctx.linkPlacement);
  stripForeignPointers(facts, (xref) => compare.individuals.has(xref) || compare.families.has(xref));
  collectCustomTags(facts, ctx.report.customTags);
  target.children.push(...facts.children);
}

/** Fill a HUSB/WIFE slot if empty; note a conflict if it already differs. */
function setSpouseSlot(
  famNode: GedNode,
  role: "HUSB" | "WIFE",
  personId: string,
  label: string,
  ctx: MergeContext,
): void {
  const famId = famNode.xref!;
  const existing = firstChild(famNode, role);
  if (existing) {
    if (existing.value !== personId) {
      // Both sides are named: "the family already has a different husband" says
      // nothing the user can act on, while "your file keeps Martin Drinovec, so
      // Martin Drinovc was not linked" tells them exactly which two records to
      // look at — and, usually, that the two are the same man spelled twice.
      deferNamingPeople(ctx, famId, label, "merge.reason.mainHasSpouse", {
        kept: [ctx.person(existing.value!)],
        incoming: [ctx.person(personId)],
      });
    }
    return;
  }
  addPointer(famNode, role, personId, FAM_CHILD_ORDER);
  linkBack(ctx, personId, "FAMS", famId);
  ctx.report.changes.push({ recordId: famId, field: label, from: "", to: ctx.label(personId), action: "incoming", unedited: true, spouseSlot: true });
  ctx.touched.add(famId);
}

/** The incoming person a relative row shows (its first incoming ref). The
 *  Parents rows already found the parent in whichever family holds them and
 *  read crossed parents crossed, so taking the id from the row links exactly
 *  the parent the review offered. */
function rowIncomingRef(rows: Row[], key: string): string | undefined {
  return rows.find((r) => r.key === key)?.incomingRefs?.find((id): id is string => !!id);
}

/**
 * Add a FAMC/FAMS pointer back on the individual record (if not already there),
 * and remember it for the report.
 *
 * The callers report the link on the *family* ("Child: + Ivan Maček"); this is
 * its other half, and the person's own record changes for it. Left unreported,
 * the record went out with a line nothing in the preview accounted for, and the
 * save-time audit — which fingerprints every record — could only say "saved
 * differently than it was loaded" about it.
 *
 * The row is not pushed here: at this point the family may be half-stitched
 * (`setSpouseSlot` links back before the second spouse exists), so it would be
 * labelled by whoever happened to be in it already. {@link reportFamilyLinks}
 * emits them once the merge is finished and every family is whole.
 */
function linkBack(ctx: MergeContext, indiId: string, tag: "FAMS" | "FAMC", famId: string, pedigree?: string): void {
  const node = ctx.indiNode(indiId);
  if (node && addPointer(node, tag, famId, INDI_CHILD_ORDER)) {
    // The incoming file's word on the parentage travels with the link: an
    // adopted child re-stitched as a bare FAMC reads as born to the family.
    if (pedigree) {
      const famc = node.children.find((c) => c.tag === tag && c.value === famId);
      famc?.children.push(newNode("PEDI", pedigree));
    }
    ctx.familyLinks.push({ indiId, tag, famId });
  }
}

/**
 * Report every family pointer {@link linkBack} wrote onto an individual, once
 * the families are complete. Runs after the graft phase, so a record the merge
 * itself added is skipped: its card already spells the person out, and "child
 * of" on a person the file did not have before is not news about a change.
 */
export function reportFamilyLinks(ctx: MergeContext): void {
  const newIds = new Set(ctx.report.changes.filter((c) => c.newRecord).map((c) => c.recordId));
  for (const { indiId, tag, famId } of ctx.familyLinks) {
    if (newIds.has(indiId)) continue;
    // A person nothing else in the report mentions has no label yet, and the
    // preview would head their card with a bare xref.
    if (!ctx.report.recordLabels[indiId]) {
      const name = ctx.label(indiId);
      if (name) ctx.report.recordLabels[indiId] = name;
    }
    ctx.report.changes.push({
      recordId: indiId,
      field: ctx.t(tag === "FAMC" ? "field.childOf" : "field.spouseOf"),
      from: "",
      to: familyLabel(ctx, famId),
      action: "incoming",
      unedited: true,
    });
    ctx.touched.add(indiId);
  }
}

/** A family as the preview's own cards write one: both spouses, husband first. */
function familyLabel(ctx: MergeContext, famId: string): string {
  const node = ctx.famNode(famId);
  if (!node) return famId;
  const names = (["HUSB", "WIFE"] as const)
    .map((role) => firstChild(node, role)?.value)
    .filter((id): id is string => !!id)
    .map((id) => ctx.label(id))
    .filter(Boolean);
  return names.join(" + ") || famId;
}

/**
 * Insert a pointer line (`<tag> <id>`) into a record using canonical ordering.
 * Skips if an identical pointer already exists.
 */
function addPointer(parent: GedNode, tag: string, id: string, order: string[]): boolean {
  if (parent.children.some((c) => c.tag === tag && c.value === id)) return false;
  insertOrdered(parent, newNode(tag, id), order);
  return true;
}

/** One "bring in this person's whole branch" request from the compare tree. */
export interface ImportBranchRequest {
  /** The incoming individual whose subtree should be grafted into the main. */
  incomingId: string;
  direction: ImportDirection;
}

/**
 * Graft entire incoming subtrees onto the main, beyond the single-person and
 * immediate-relative stitching the confirmed-match flow does. Each request walks
 * the incoming tree in one direction (ancestors or descendants) from its anchor
 * person, importing every person and family along the way. Persons that match a
 * main record (via `ctx.incToMain`) are reused as join points rather than
 * duplicated; genuinely new persons are added as fresh records. A visited guard
 * (keyed by direction + incoming id) stops cycles and pedigree collapse from
 * expanding forever.
 *
 * Run after the confirmed-decision loop so matched anchors, and any families
 * those decisions already stitched, exist to graft onto.
 */
export function applyImportBranches(
  requests: Iterable<ImportBranchRequest>,
  main: Dataset,
  compare: Dataset,
  ctx: MergeContext,
): void {
  const visited = new Set<string>();
  for (const req of requests) {
    if (req.direction === "ancestors") importAncestors(req.incomingId, main, compare, ctx, visited);
    else importDescendants(req.incomingId, main, compare, ctx, visited);
  }
}

/** Recursively import an incoming person's father/mother (and their ancestors). */
function importAncestors(
  incId: string,
  main: Dataset,
  compare: Dataset,
  ctx: MergeContext,
  visited: Set<string>,
): void {
  const vkey = `ancestors:${incId}`;
  if (visited.has(vkey)) return;
  visited.add(vkey);

  const incIndi = compare.individuals.get(incId);
  if (!incIndi) return;
  const mainId = ctx.resolve(incId);
  if (!mainId) return;
  // Each parent from whichever child family names them, read the way the
  // review's Parents rows read them (see `incomingParentIds`).
  const incParents = incomingParentIds(main.individuals.get(mainId), incIndi, main, compare, undefined);
  if (!incParents.father && !incParents.mother) return;
  // The incoming family of exactly these parents, whose facts a family the
  // walk creates for them carries — none when they are read from two.
  const parentsFam = incIndi.childOf
    .map((id) => compare.families.get(id))
    .find((f) => !!f && f.husband === incParents.father && f.wife === incParents.mother);

  // The family the person already has, if any; one is created (or the
  // couple's own joined) only once a parent is actually linked, so a walk
  // that links nobody leaves no parentless one-child family behind.
  const parents: Array<["HUSB" | "WIFE", string | undefined, string]> = [
    ["HUSB", incParents.father, "merge.field.father"],
    ["WIFE", incParents.mother, "merge.field.mother"],
  ];
  const slots = parents.flatMap(([role, incParentId]) => (incParentId ? [{ role, incParentId }] : []));
  const existingId = childFamilyOf(mainId, ctx, main, knownParents(slots, ctx));
  const existingNode = existingId ? ctx.famNode(existingId) : undefined;
  let childFam = existingNode ? { id: existingId!, node: existingNode } : undefined;
  for (const [role, incParentId, labelKey] of parents) {
    if (!incParentId) continue;
    // Who already holds this slot decides whether the branch can be walked at
    // all. If the main file records someone else as this person's father, the
    // two files disagree about the parentage, and grafting the incoming parent
    // anyway would drop them — and every ancestor above them — into the file
    // hanging off nothing: a detached duplicate lineage the user never asked
    // for. So the walk stops here, *before* `resolve` creates anybody, and the
    // preview reports whose parent was kept and what was left behind.
    const occupant = childFam ? firstChild(childFam.node, role)?.value : undefined;
    if (childFam && occupant && ctx.resolved(incParentId) !== occupant) {
      deferNamingPeople(
        ctx,
        childFam.id,
        ctx.t(labelKey),
        hasIncomingAncestors(incParentId, compare)
          ? "merge.reason.parentKeptAncestors"
          : "merge.reason.parentKept",
        {
          kept: [ctx.person(occupant)],
          incoming: [{ ...ctx.incomingPerson(incParentId), name: displayName(compare.individuals.get(incParentId)?.names[0]) }],
        },
      );
      continue;
    }
    const parentMainId = ctx.resolve(incParentId);
    if (!parentMainId) continue;
    // A family the graft creates for the parents carries their own facts.
    childFam ??= ensureChildFamily(mainId, main, ctx, coupleToLink(slots, ctx), parentsFam && ((node) => copyFamilyFacts(node, parentsFam, compare, ctx)), knownParents(slots, ctx));
    setSpouseSlot(childFam.node, role, parentMainId, ctx.t(labelKey), ctx);
    importAncestors(incParentId, main, compare, ctx, visited);
  }
}

/** Whether an incoming person has a parent of their own — i.e. whether stopping
 *  the walk at them leaves a further lineage behind, which the message says. */
function hasIncomingAncestors(incId: string, compare: Dataset): boolean {
  return (compare.individuals.get(incId)?.childOf ?? []).some((famId) => {
    const fam = compare.families.get(famId);
    return !!(fam?.husband || fam?.wife);
  });
}

/** Recursively import an incoming person's spouses, children, and their descendants. */
function importDescendants(
  incId: string,
  main: Dataset,
  compare: Dataset,
  ctx: MergeContext,
  visited: Set<string>,
): void {
  const vkey = `descendants:${incId}`;
  if (visited.has(vkey)) return;
  visited.add(vkey);

  const incIndi = compare.individuals.get(incId);
  if (!incIndi) return;
  const mainId = ctx.resolve(incId);
  if (!mainId) return;
  // The anchor may be an existing main person or one just added by `resolve`;
  // the latter has no main `Individual`, so fall back to the incoming sex.
  const mainIndi = main.individuals.get(mainId);
  const sex = mainIndi?.sex ?? incIndi.sex;

  for (const incFamId of incIndi.spouseOf) {
    const incFam = compare.families.get(incFamId);
    if (!incFam) continue;
    const otherIncId = incFam.husband === incId ? incFam.wife : incFam.husband;
    // `resolved`, not `incToMain`: a confirmed decision may already have
    // imported this spouse as a new record and stitched a family around them —
    // that family must be reused, or the graft would duplicate it (double
    // FAMS/FAMC on the whole household).
    const otherMainId = otherIncId ? ctx.resolved(otherIncId) : undefined;

    let famNode = findMainSpouseFamily(mainId, otherMainId, ctx, incIndi.spouseOf.length, mainIndi);
    if (!famNode) {
      famNode = createPersonFamily(mainId, sex, ctx, incFam.wife === incId ? "WIFE" : "HUSB");
      copyFamilyFacts(famNode, incFam, compare, ctx);
    }

    // Bring the spouse and every child of this union; `applyFamilyStructure`
    // skips slots/children already present, so re-running on a family a confirmed
    // decision touched only fills the gaps rather than duplicating.
    const { refusedChildren } = applyFamilyStructure(famNode, incFam, ctx, {
      spouses: true,
      takenChildren: new Set(incFam.children),
    });
    for (const childId of incFam.children) {
      // A child the family refused resolved to a main person who already has
      // parents — so that pairing is contradicted, and walking on would graft
      // this incoming child's own marriages and descendants onto them.
      if (refusedChildren.has(childId)) continue;
      importDescendants(childId, main, compare, ctx, visited);
    }
  }
}
