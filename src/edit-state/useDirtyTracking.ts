import { useRef, useState } from "react";
import type { GedNode, Dataset } from "../gedcom/types";
import type { RecordPatch } from "../ui/historyTypes";
import { cloneNode, firstChild, nodesEqual, recordLookup } from "../gedcom/node";
import { VersionedMap } from "./versionedMap";
import { baselineSteps, recordFingerprint, type SaveBaseline } from "../gedcom/fingerprint";
import { displayNameFromRaw } from "../gedcom/editReport";
import { displayName } from "../match/relatives";
import {
  bumpSubstantiveCounts,
  computePatchApplyOps,
  computePushCaptureOps,
  computePushDirtyOps,
  shouldCaptureFallbackSnapshot,
  type DirtyOp,
  type RecordKind,
  type SnapshotKind,
  type SnapshotOp,
} from "./dirty";

/** First-dirty snapshot of a top-level shared record (SOUR/OBJE) edited via a
 * `type: "record"` patch, plus the owner whose dirty flag surfaced that edit. */
export interface SharedRecordSnapshot {
  value: GedNode;
  owner?: { kind: RecordKind; id: string };
}

/** How long the baseline pass may be kept waiting by a busy page: long at its
 *  start, which follows a load, shorter between its slices. */
const IDLE_START_TIMEOUT_MS = 20000;
const IDLE_SLICE_TIMEOUT_MS = 1000;
/** The least an idle slice does, when the browser says no time is left. */
const IDLE_MIN_MS = 2;
/** Slice budget and gap where there is no idle callback: small slices, well
 *  apart, so the page stays fluid. */
const FALLBACK_BUDGET_MS = 6;
const FALLBACK_GAP_MS = 30;

export function useDirtyTracking() {
  const [changedPersonIds, setChangedPersonIds] = useState<Set<string>>(new Set());
  const [changedFamilyIds, setChangedFamilyIds] = useState<Set<string>>(new Set());
  // Top-level shared records (SOUR/OBJE/NOTE) edited in their own right rather
  // than through a person's card — a Tools fix repairing dates on SOUR records,
  // say. Without this they'd change the file with nothing marked unsaved, so no
  // Save would be offered. Owner-attributed edits stay on the owner's flag.
  const [changedRecordIds, setChangedRecordIds] = useState<Set<string>>(new Set());

  // IDs present at load time — used to distinguish "modified existing" from
  // "newly added" when reverting via Remove from save.
  const loadedPersonIds = useRef<Set<string>>(new Set());
  const loadedFamilyIds = useRef<Set<string>>(new Set());

  // One fingerprint per record as the file arrived (or as it was last saved),
  // so the save can audit its own report against what it is about to write —
  // see `gedcom/fingerprint.ts`. Held alongside the dirty state because it is
  // reset by exactly the same events.
  const baseline = useRef<SaveBaseline>(new Map());
  /** Shared records created before a workspace reload (hydrated with no
   *  pre-edit snapshot): excluded from `baseline` so they are never mistaken
   *  for loaded records on undo/delete or reported as removed at save. */
  const baselineExcluded = useRef<Set<string>>(new Set());
  /** The dataset whose fingerprint pass is still owed (see takeBaseline). */
  const pendingBaseline = useRef<Dataset | null>(null);
  /** That pass, once begun: it runs in idle slices, and holds its place here. */
  const baselinePass = useRef<Generator<void, SaveBaseline, void> | null>(null);

  // Raw-node snapshots taken at first-dirty time, used to detect when a record
  // has returned to its pre-edit state and to revert Remove from save.
  const personSnapshots = useRef<Map<string, GedNode>>(new VersionedMap());
  const familySnapshots = useRef<Map<string, GedNode>>(new VersionedMap());
  // Same, for shared top-level records (SOUR/OBJE) edited through an owner card.
  const recordSnapshots = useRef<Map<string, SharedRecordSnapshot>>(new VersionedMap());

  // Per record: how many *substantive* edit steps (hand edits, merges — any
  // patch not flagged `mechanical`) are currently applied to it. A dirty record
  // with no entry here was changed only by maintenance passes and keeps its
  // CHAN/`_UPD` stamps at save time. Maintained symmetrically by push/undo/redo
  // (see {@link bumpSubstantiveCounts}), reset with the rest of the tracking.
  const substantiveCounts = useRef<Map<string, number>>(new Map());

  // ── kind-keyed helpers (collapse individual/family duplication) ───────────

  function snapshotsFor(kind: RecordKind) {
    return kind === "individual" ? personSnapshots : familySnapshots;
  }

  function loadedIdsFor(kind: RecordKind) {
    return kind === "individual" ? loadedPersonIds : loadedFamilyIds;
  }

  function setChangedFor(kind: SnapshotKind) {
    if (kind === "record") return setChangedRecordIds;
    return kind === "individual" ? setChangedPersonIds : setChangedFamilyIds;
  }

  function getSnapshot(kind: SnapshotKind, id: string): GedNode | undefined {
    if (kind === "record") return recordSnapshots.current.get(id)?.value;
    return snapshotsFor(kind).current.get(id);
  }

  function hasSnapshot(kind: SnapshotKind, id: string): boolean {
    if (kind === "record") return recordSnapshots.current.has(id);
    return snapshotsFor(kind).current.has(id);
  }

  function applyOps(dirtyOps: DirtyOp[], snapshotOps: SnapshotOp[]) {
    for (const op of snapshotOps) {
      if (op.kind === "record") {
        if (op.action === "set") recordSnapshots.current.set(op.id, { value: op.value, owner: op.owner });
        else recordSnapshots.current.delete(op.id);
      } else if (op.action === "set") {
        snapshotsFor(op.kind).current.set(op.id, op.value);
      } else {
        snapshotsFor(op.kind).current.delete(op.id);
      }
    }
    // One state update per kind, however many ops: an update per op copies the
    // whole set each time, which a bulk tool touching every record of a large
    // file pays for in seconds.
    const byKind = new Map<SnapshotKind, DirtyOp[]>();
    for (const op of dirtyOps) {
      const ops = byKind.get(op.kind);
      if (ops) ops.push(op);
      else byKind.set(op.kind, [op]);
    }
    for (const [kind, ops] of byKind) {
      setChangedFor(kind)((prev) => {
        let next: Set<string> | undefined;
        for (const op of ops) {
          if ((next ?? prev).has(op.id) === (op.action === "add")) continue;
          next ??= new Set(prev);
          if (op.action === "add") next.add(op.id);
          else next.delete(op.id);
        }
        return next ?? prev;
      });
    }
  }

  /** Run `cb` once the browser is idle, with the milliseconds it may use —
   *  or shortly after, where the browser has no idle callback (tests, Safari). */
  function whenIdle(cb: (budgetMs: number) => void, first: boolean) {
    if (typeof requestIdleCallback === "function") {
      // A long timeout for the start: with the edit paths guarding the
      // baseline themselves, the pass may wait out the whole first render of
      // a big file rather than land in the middle of it.
      requestIdleCallback(
        (deadline) => cb(Math.max(deadline?.timeRemaining() ?? 0, IDLE_MIN_MS)),
        { timeout: first ? IDLE_START_TIMEOUT_MS : IDLE_SLICE_TIMEOUT_MS },
      );
    } else setTimeout(() => cb(FALLBACK_BUDGET_MS), first ? 100 : FALLBACK_GAP_MS);
  }

  /** Re-fingerprint the whole file as the baseline every later save is audited
   *  against. One pass over the records, at the three moments the baseline
   *  really moves: a file loads, a save lands, a cached session is restored.
   *
   *  Taken lazily: the pass hashes every character of the file (2 s on a
   *  500k-person file, on the main thread), and nothing reads the baseline
   *  until the first edit or the save. So the load only notes which dataset to
   *  fingerprint; the pass then runs in idle moments, a slice at a time — in
   *  one piece it froze the page just as the first person appeared.
   *  {@link ensureBaseline} runs what is left of it at once, from the first
   *  entry point that needs the baseline — always before the records change,
   *  since every edit path snapshots through {@link captureSnapshotsForPush}. */
  function takeBaseline(dataset: Dataset) {
    pendingBaseline.current = dataset;
    baselinePass.current = null;
    baseline.current = new Map();
    const slice = (budgetMs: number) => {
      // A later load, or an edit that ran the pass to its end, owns it now.
      if (pendingBaseline.current !== dataset) return;
      if (!runBaselinePass(dataset, performance.now() + budgetMs)) whenIdle(slice, false);
    };
    whenIdle(slice, true);
  }

  /** Move the pending pass over `dataset` on until `deadline` (always by one
   *  step at least); true once the baseline is in place. */
  function runBaselinePass(dataset: Dataset, deadline: number): boolean {
    const nameOf = (id: string | undefined) => {
      const indi = id ? dataset.individuals.get(id) : undefined;
      return indi ? displayName(indi.names[0]) : undefined;
    };
    const pass = (baselinePass.current ??= baselineSteps(dataset, nameOf, (id) => {
      const fam = dataset.families.get(id);
      if (!fam) return undefined;
      return [nameOf(fam.husband), nameOf(fam.wife)].filter(Boolean).join(" + ") || undefined;
    }));
    do {
      const next = pass.next();
      if (next.done) {
        const result = next.value;
        for (const id of baselineExcluded.current) result.delete(id);
        baseline.current = result;
        pendingBaseline.current = null;
        baselinePass.current = null;
        return true;
      }
    } while (performance.now() < deadline);
    return false;
  }

  /** The baseline, with what is left of a pending pass run now. */
  function ensureBaseline(): SaveBaseline {
    const dataset = pendingBaseline.current;
    if (dataset) runBaselinePass(dataset, Infinity);
    return baseline.current;
  }

  // ── public API ────────────────────────────────────────────────────────────

  /** Whether the record was in the file when it loaded, as opposed to created
   *  during the session. A shared record has no loaded-id set of its own; the
   *  baseline knows every record the file arrived with, which is the same
   *  question. Only valid after {@link ensureBaseline}. */
  function wasLoaded(kind: SnapshotKind, id: string): boolean {
    return kind === "record" ? baseline.current.has(id) : loadedIdsFor(kind).current.has(id);
  }

  /** Mark a record dirty from a direct Edit-mode mutation (the `onDirty` path).
   *  Captures the pre-edit snapshot the first time a *pre-existing* record
   *  becomes dirty — fallback only; `captureSnapshotsForPush` covers the normal
   *  patch path. Session-created records stay snapshot-less (see
   *  {@link shouldCaptureFallbackSnapshot}). */
  function markDirty(kind: RecordKind, id: string, dataset: Dataset) {
    markDirtyMany([{ type: kind, id }], dataset);
  }

  /** {@link markDirty} for every person and family in `items` at once — a
   *  shared record (`type: "record"`) is skipped, its owner's entry carries
   *  the flag. */
  function markDirtyMany(items: readonly { type: SnapshotKind; id: string }[], dataset: Dataset) {
    const ops: DirtyOp[] = [];
    for (const { type: kind, id } of items) {
      if (kind === "record") continue;
      const snaps = snapshotsFor(kind);
      if (shouldCaptureFallbackSnapshot(snaps.current.has(id), wasLoaded(kind, id))) {
        const raw =
          kind === "individual"
            ? dataset.individuals.get(id)?.raw
            : dataset.families.get(id)?.raw;
        if (raw) snaps.current.set(id, cloneNode(raw));
      }
      ops.push({ kind, id, action: "add" });
    }
    applyOps(ops, []);
  }

  /** Capture first-dirty snapshots when an edit patch is pushed to the undo
   *  stack. Uses `patch.before` (the true pre-edit state), which is correct
   *  even if `onDirty` was never called or fires after the mutation. Also
   *  flags standalone shared records (a SOUR/OBJE/REPO an Add Source created,
   *  say) as their own dirty subject — the flag, not the audit, is what keeps
   *  them in the save report across a cached-session restore. */
  function captureSnapshotsForPush(patches: RecordPatch[]) {
    const pendingDs = pendingBaseline.current;
    ensureBaseline(); // finishes hashing untouched records
    if (pendingDs && patches.length > 0) {
      // Every edit path mutates `dataset` in place *before* pushing its
      // patches, so if the idle baseline pass was still pending it just hashed
      // the post-edit records. Repair each touched record's baseline entry
      // from its true pre-edit state (`patch.before`): newly created records
      // did not exist at load, and modified/deleted records carry their
      // pre-edit tree in `patch.before`.
      const beforeById = new Map<string, RecordPatch>();
      for (const patch of patches) {
        if (!beforeById.has(patch.id)) beforeById.set(patch.id, patch);
      }
      const preNameOf = (id: string | undefined): string | undefined => {
        if (!id) return undefined;
        const p = beforeById.get(id);
        if (p) return p.before ? displayNameFromRaw(p.before) || undefined : undefined;
        const indi = pendingDs.individuals.get(id);
        return indi ? displayName(indi.names[0]) : undefined;
      };
      for (const [id, patch] of beforeById) {
        if (patch.before === null || baselineExcluded.current.has(id)) {
          // Created now, or by an earlier session: never part of the load.
          baseline.current.delete(id);
        } else {
          const label =
            patch.type === "individual"
              ? displayNameFromRaw(patch.before) || undefined
              : patch.type === "family"
                ? [preNameOf(firstChild(patch.before, "HUSB")?.value), preNameOf(firstChild(patch.before, "WIFE")?.value)]
                    .filter(Boolean)
                    .join(" + ") || undefined
                : undefined;
          baseline.current.set(id, {
            hash: recordFingerprint(patch.before),
            kind: patch.type,
            ...(label ? { label } : {}),
          });
        }
      }
    }
    bumpSubstantiveCounts(substantiveCounts.current, patches, 1);
    const ops = computePushCaptureOps(patches, hasSnapshot, wasLoaded);
    for (const op of ops) {
      if (op.kind === "record") recordSnapshots.current.set(op.id, { value: op.value, owner: op.owner });
      else snapshotsFor(op.kind).current.set(op.id, op.value);
    }
    const { dirty, snapshots } = computePushDirtyOps(patches, wasLoaded);
    applyOps(dirty, snapshots);
  }

  /** Update dirty/snapshot state after EditView applies undo/redo patches.
   *  Must be called after the patches are applied to `dataset`. */
  function onPatchApplied(
    patches: RecordPatch[],
    direction: "undo" | "redo",
    dataset: Dataset,
  ) {
    ensureBaseline();
    bumpSubstantiveCounts(substantiveCounts.current, patches, direction === "undo" ? -1 : 1);
    const recordOf = recordLookup(dataset.records);
    const { dirty, snapshots } = computePatchApplyOps(
      patches,
      direction,
      getSnapshot,
      (kind, id) => {
        if (kind === "record") return recordOf(id);
        return kind === "individual"
          ? dataset.individuals.get(id)?.raw
          : dataset.families.get(id)?.raw;
      },
      (owner, excludeId) => {
        for (const [id, snap] of recordSnapshots.current) {
          if (id === excludeId) continue;
          if (snap.owner && snap.owner.kind === owner.kind && snap.owner.id === owner.id) return true;
        }
        return false;
      },
      wasLoaded,
    );
    applyOps(dirty, snapshots);
  }

  /**
   * Re-decide whether a record still counts as changed, and return whether it
   * does. For an edit that can undo an earlier one within the session — the
   * second parent of a child dissolves the stub family the first one made, and
   * takes back the pointer it put on that first parent — leaving the flag set
   * would mark a record as unsaved that the file will receive exactly as it
   * was.
   *
   * Only safe once the mutation is complete: `markDirty` deliberately does not
   * do this, because callers may mark a record before touching it, and a check
   * there would read the state as unchanged and drop a real edit.
   */
  function reconcile(kind: RecordKind, id: string, dataset: Dataset): boolean {
    const raw = kind === "individual" ? dataset.individuals.get(id)?.raw : dataset.families.get(id)?.raw;
    const snaps = snapshotsFor(kind);
    if (!raw) {
      // A record the file never had leaves nothing behind when it goes; a
      // loaded one going missing is itself the change.
      if (loadedIdsFor(kind).current.has(id)) {
        markDirty(kind, id, dataset);
        return true;
      }
      snaps.current.delete(id);
      removeDirty(kind, id);
      return false;
    }
    const snapshot = snaps.current.get(id);
    if (snapshot && nodesEqual(raw, snapshot)) {
      snaps.current.delete(id);
      removeDirty(kind, id);
      return false;
    }
    markDirty(kind, id, dataset);
    return true;
  }

  /** Whether the record carries at least one substantive (non-mechanical)
   *  change — i.e. whether a save should refresh its CHAN/`_UPD` stamps. A
   *  record dirtied only by maintenance passes answers false. */
  function isSubstantive(id: string): boolean {
    return substantiveCounts.current.has(id);
  }

  /** Remove a record from the dirty set while keeping its snapshot (e.g. after
   *  Remove from save reverts it, but undo still needs to know the original). */
  function removeDirty(kind: RecordKind, id: string) {
    setChangedFor(kind)((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  /** Clear dirty state immediately when a new main file starts loading (before
   *  the parsed dataset is available). The loaded IDs are populated later by
   *  `resetOnLoad` once parsing completes. */
  function prepareForLoad() {
    loadedPersonIds.current = new Set();
    loadedFamilyIds.current = new Set();
    baseline.current = new Map();
    baselineExcluded.current = new Set();
    pendingBaseline.current = null;
    baselinePass.current = null;
    personSnapshots.current = new VersionedMap();
    familySnapshots.current = new VersionedMap();
    recordSnapshots.current = new VersionedMap();
    substantiveCounts.current = new Map();
    setChangedPersonIds(new Set());
    setChangedFamilyIds(new Set());
    setChangedRecordIds(new Set());
  }

  /** Reset all tracking state on main file load. */
  function resetOnLoad(dataset: Dataset) {
    loadedPersonIds.current = new Set(dataset.individuals.keys());
    loadedFamilyIds.current = new Set(dataset.families.keys());
    baselineExcluded.current = new Set();
    takeBaseline(dataset);
    personSnapshots.current = new VersionedMap();
    familySnapshots.current = new VersionedMap();
    recordSnapshots.current = new VersionedMap();
    substantiveCounts.current = new Map();
    setChangedPersonIds(new Set());
    setChangedFamilyIds(new Set());
    setChangedRecordIds(new Set());
  }

  /** Restore tracking state cached from a previous session (IndexedDB hydrate).
   *  Used instead of {@link resetOnLoad} when the re-parsed main is the edited
   *  serialization, so the pre-edit snapshots and changed-id sets line up with it. */
  function hydrate(
    state: {
      loadedPersonIds: string[];
      loadedFamilyIds: string[];
      changedPersonIds: string[];
      changedFamilyIds: string[];
      /** Standalone shared-record edits; absent in pre-existing caches. */
      changedRecordIds?: string[];
      personSnapshots: [string, GedNode][];
      familySnapshots: [string, GedNode][];
      recordSnapshots?: [string, SharedRecordSnapshot][];
      /** Substantive-step counts; absent in pre-existing caches. */
      substantiveIds?: [string, number][];
    },
    /** The re-parsed main — already carrying the cached edits. Fingerprinting it
     *  makes the audit baseline "the workspace as restored": the edits made
     *  before the reload are described by the hydrated snapshots above, so the
     *  audit only has to catch what happens from here on. */
    dataset: Dataset,
  ) {
    recordSnapshots.current = new VersionedMap(state.recordSnapshots ?? []);
    // Shared records created before the reload are in `changedRecordIds` with
    // no pre-edit snapshot; keep them out of `baseline` so `wasLoaded` and the
    // save audit still know they were created during the session.
    baselineExcluded.current = new Set(
      (state.changedRecordIds ?? []).filter((id) => !recordSnapshots.current.has(id)),
    );
    takeBaseline(dataset);
    loadedPersonIds.current = new Set(state.loadedPersonIds);
    loadedFamilyIds.current = new Set(state.loadedFamilyIds);
    personSnapshots.current = new VersionedMap(state.personSnapshots);
    familySnapshots.current = new VersionedMap(state.familySnapshots);
    // A cache from before the mechanical/substantive split carries no counts;
    // treating every changed record as substantive keeps that session's saves
    // stamping exactly as they would have when the cache was written.
    substantiveCounts.current = state.substantiveIds
      ? new Map(state.substantiveIds)
      : new Map(
          [...state.changedPersonIds, ...state.changedFamilyIds, ...(state.changedRecordIds ?? [])]
            .map((id) => [id, 1]),
        );
    setChangedPersonIds(new Set(state.changedPersonIds));
    setChangedFamilyIds(new Set(state.changedFamilyIds));
    setChangedRecordIds(new Set(state.changedRecordIds ?? []));
  }

  /** Snapshot the current tracking state for persistence. */
  function serialize() {
    return {
      loadedPersonIds: [...loadedPersonIds.current],
      loadedFamilyIds: [...loadedFamilyIds.current],
      changedPersonIds: [...changedPersonIds],
      changedFamilyIds: [...changedFamilyIds],
      changedRecordIds: [...changedRecordIds],
      personSnapshots: [...personSnapshots.current] as [string, GedNode][],
      familySnapshots: [...familySnapshots.current] as [string, GedNode][],
      recordSnapshots: [...recordSnapshots.current] as [string, SharedRecordSnapshot][],
      substantiveIds: [...substantiveCounts.current] as [string, number][],
    };
  }

  /** {@link serialize} for the workspace cache, its large parts apart: each
   *  with a token that changes only when the part does, and read only when
   *  the cache needs to write it (see `EditStateWrite`). */
  function serializeParts() {
    return {
      rest: {
        changedPersonIds: [...changedPersonIds],
        changedFamilyIds: [...changedFamilyIds],
        changedRecordIds: [...changedRecordIds],
        substantiveIds: [...substantiveCounts.current] as [string, number][],
      },
      // The loaded ids are replaced, never changed in place: on a load, a
      // save or a restore, and the person and family sets together.
      baseline: {
        token: loadedPersonIds.current as unknown,
        read: () => ({ loadedPersonIds: [...loadedPersonIds.current], loadedFamilyIds: [...loadedFamilyIds.current] }),
      },
      snapshots: {
        token: [personSnapshots, familySnapshots, recordSnapshots]
          .map((ref) => (ref.current as VersionedMap<string, unknown>).token())
          .join(" "),
        read: () => ({
          personSnapshots: [...personSnapshots.current] as [string, GedNode][],
          familySnapshots: [...familySnapshots.current] as [string, GedNode][],
          recordSnapshots: [...recordSnapshots.current] as [string, SharedRecordSnapshot][],
        }),
      },
    };
  }

  /** Advance the baseline after a successful save — the saved file becomes the
   *  new original, so all dirty tracking and snapshots start fresh. */
  function resetOnSave(dataset: Dataset) {
    loadedPersonIds.current = new Set(dataset.individuals.keys());
    loadedFamilyIds.current = new Set(dataset.families.keys());
    baselineExcluded.current = new Set();
    takeBaseline(dataset);
    personSnapshots.current = new VersionedMap();
    familySnapshots.current = new VersionedMap();
    recordSnapshots.current = new VersionedMap();
    substantiveCounts.current = new Map();
    setChangedPersonIds(new Set());
    setChangedFamilyIds(new Set());
    setChangedRecordIds(new Set());
  }

  return {
    // state
    changedPersonIds,
    changedFamilyIds,
    changedRecordIds,
    // refs (exposed for handleRemoveFromSave which needs to read/check them)
    loadedPersonIds,
    loadedFamilyIds,
    baseline,
    ensureBaseline,
    personSnapshots,
    familySnapshots,
    recordSnapshots,
    // actions
    markDirty,
    markDirtyMany,
    captureSnapshotsForPush,
    onPatchApplied,
    isSubstantive,
    reconcile,
    removeDirty,
    prepareForLoad,
    resetOnLoad,
    resetOnSave,
    hydrate,
    serialize,
    serializeParts,
  };
}
