import type { GedNode } from "../gedcom/types";
import { type RecordPatch } from "../ui/historyTypes";
import { nodesEqual } from "../gedcom/node";

export type RecordKind = "individual" | "family";

/** Snapshot maps also cover top-level shared records (SOUR/OBJE) edited via a
 * `type: "record"` patch — keyed the same way, under the "record" kind. */
export type SnapshotKind = RecordKind | "record";

export type DirtyOp =
  | { action: "add"; kind: SnapshotKind; id: string }
  | { action: "remove"; kind: SnapshotKind; id: string };

export type SnapshotOp =
  | { action: "set"; kind: SnapshotKind; id: string; value: GedNode; owner?: { kind: RecordKind; id: string } }
  | { action: "delete"; kind: SnapshotKind; id: string };

export interface PatchApplyOps {
  dirty: DirtyOp[];
  snapshots: SnapshotOp[];
}

/**
 * Compute the dirty-state changes implied by applying a set of undo/redo patches.
 * Returns which record ids to add/remove from the dirty set and which snapshots
 * to create/delete — pure, so the calling hook can apply the ops to React state.
 *
 * Cases per individual/family patch (in order):
 *  A  appliedState === null    → record disappears → a record the file had stays
 *                               dirty (with its snapshot) because its deletion is
 *                               the change; a session-created one clears both
 *  B  redo + before === null   → redo of creation  → add dirty (new record)
 *  C  current == snapshot      → fully reverted    → clear dirty + clear snapshot
 *  D  redo of modification     → add dirty; restore missing snapshot from before,
 *                               unless the record was created in this session
 *                               and so never had one
 *  E  undo, not fully reverted → add dirty
 *
 * A `type: "record"` patch with an `owner` (a shared SOUR/OBJE edited from a
 * person's/family's card — the owner's own raw is untouched) re-evaluates the
 * owner's dirty flag instead: back to the record's pre-edit snapshot → clear the
 * owner (unless the owner has direct edits of its own, is a session-created
 * record with no snapshot, or still has another modified shared record);
 * otherwise keep/mark the owner dirty. A record patch *without* an owner (a
 * Tools fix editing a SOUR/OBJE in its own right) carries its own dirty flag
 * under the "record" kind, following the same C/D/E cases.
 *
 * A snapshot is the patch's own `before` node, not a copy of it: patches are
 * never changed once pushed (undo and redo put back a clone of them), and a
 * copy per record would hold a third full tree of every record a whole-file
 * pass touched, beside the live one and the patch.
 */
export function computePatchApplyOps(
  patches: RecordPatch[],
  direction: "undo" | "redo",
  getSnapshot: (kind: SnapshotKind, id: string) => GedNode | undefined,
  getCurrentRaw: (kind: SnapshotKind, id: string) => GedNode | undefined,
  /** Whether another shared-record snapshot (excluding `excludeId`) is owned by
   * this owner — i.e. the owner may still carry a different shared-record edit. */
  hasOtherOwnedRecordSnapshot: (owner: { kind: RecordKind; id: string }, excludeId: string) => boolean = () => false,
  /** Whether the record was in the file when it loaded, as opposed to created
   *  during the session. Decides case A, and whether case D has a snapshot to
   *  restore at all — see below. Defaults to "no" so a caller that can't tell
   *  keeps the pre-existing behaviour. */
  wasLoaded: (kind: SnapshotKind, id: string) => boolean = () => false,
): PatchApplyOps {
  const dirty: DirtyOp[] = [];
  const snapshots: SnapshotOp[] = [];

  for (const patch of patches) {
    const { id, before, after } = patch;
    const appliedState = direction === "undo" ? before : after;

    if (patch.type === "record") {
      const owner = patch.owner;
      // Shared record removed (undo of creation / redo of deletion). One the
      // file arrived with keeps its flag and snapshot — losing a source is a
      // change the save report must carry (case A below spells out why).
      // Owner dirtiness is carried by the owner's own patch in the same batch
      // (the pointer add/remove), so nothing to decide about it here.
      if (appliedState === null) {
        if (!owner && wasLoaded("record", id)) {
          dirty.push({ action: "add", kind: "record", id });
          if (getSnapshot("record", id) === undefined && before !== null) {
            snapshots.push({ action: "set", kind: "record", id, value: before });
          }
        } else {
          snapshots.push({ action: "delete", kind: "record", id });
          dirty.push({ action: "remove", kind: "record", id });
        }
        continue;
      }

      const recSnapshot = getSnapshot("record", id);
      const recCurrent = getCurrentRaw("record", id);
      const reverted = recSnapshot !== undefined && recCurrent !== undefined && nodesEqual(recCurrent, recSnapshot);

      if (!owner) {
        // Standalone shared-record edit: the record is its own dirty subject.
        if (reverted) {
          snapshots.push({ action: "delete", kind: "record", id });
          dirty.push({ action: "remove", kind: "record", id });
        } else {
          dirty.push({ action: "add", kind: "record", id });
          // Mirror case D: restore a record snapshot a prior undo deleted.
          if (direction === "redo" && recSnapshot === undefined && before !== null && wasLoaded("record", id)) {
            snapshots.push({ action: "set", kind: "record", id, value: before });
          }
        }
        continue;
      }

      if (reverted) {
        snapshots.push({ action: "delete", kind: "record", id });
        // Clear the owner only when nothing else keeps it dirty: its own raw is
        // back at its snapshot (a missing owner snapshot means a session-created
        // owner, which must stay dirty) and no other edited shared record points
        // at it.
        const ownerSnap = getSnapshot(owner.kind, owner.id);
        const ownerCurrent = getCurrentRaw(owner.kind, owner.id);
        const ownerClean = ownerSnap !== undefined && ownerCurrent !== undefined && nodesEqual(ownerCurrent, ownerSnap);
        if (ownerClean && !hasOtherOwnedRecordSnapshot(owner, id)) {
          dirty.push({ action: "remove", kind: owner.kind, id: owner.id });
        }
      } else {
        dirty.push({ action: "add", kind: owner.kind, id: owner.id });
        // Mirror case D: restore a record snapshot a prior undo deleted.
        if (direction === "redo" && recSnapshot === undefined && before !== null && wasLoaded("record", id)) {
          snapshots.push({ action: "set", kind: "record", id, value: before, owner });
        }
      }
      continue;
    }

    const kind = patch.type;

    // A: record now gone — undo of a creation, or redo of a deletion. Which of
    // the two decides everything: a record the file never had leaves nothing
    // behind when it goes, but a loaded one going missing IS the change, and
    // clearing its flag here would delete it from the file with nothing in the
    // save report to say so. Its snapshot stays too — the report has no other
    // way left to name a record that no longer exists. (Same rule as
    // `reconcile`, which decides this for direct edits.)
    if (appliedState === null) {
      if (wasLoaded(kind, id)) {
        dirty.push({ action: "add", kind, id });
        if (getSnapshot(kind, id) === undefined && before !== null) {
          snapshots.push({ action: "set", kind, id, value: before });
        }
      } else {
        snapshots.push({ action: "delete", kind, id });
        dirty.push({ action: "remove", kind, id });
      }
      continue;
    }

    // B: redo of creation — record re-appears; it has no pre-edit snapshot.
    if (direction === "redo" && before === null) {
      dirty.push({ action: "add", kind, id });
      continue;
    }

    const snapshot = getSnapshot(kind, id);
    const current = getCurrentRaw(kind, id);

    // C: record matches its pre-edit snapshot — fully reverted.
    if (snapshot !== undefined && current !== undefined && nodesEqual(current, snapshot)) {
      snapshots.push({ action: "delete", kind, id });
      dirty.push({ action: "remove", kind, id });
      continue;
    }

    // D: redo of modification — still dirty; restore snapshot cleared by a prior undo.
    // A session-created record has none to restore: `before` here is its own
    // creation state, and adopting it as a baseline is what
    // `computePushCaptureOps` refuses in the first place.
    if (direction === "redo") {
      dirty.push({ action: "add", kind, id });
      if (snapshot === undefined && before !== null && wasLoaded(kind, id)) {
        snapshots.push({ action: "set", kind, id, value: before });
      }
      continue;
    }

    // E: undo, record still exists but not back to its original state.
    dirty.push({ action: "add", kind, id });
  }

  return { dirty, snapshots };
}

export interface PushCaptureOp {
  kind: SnapshotKind;
  id: string;
  value: GedNode;
  owner?: { kind: RecordKind; id: string };
}

/**
 * Compute which snapshots to capture when an edit is pushed onto the undo stack.
 * Only captures the first time each record becomes dirty (patch.before is the
 * true pre-edit baseline), so all subsequent edits stack on top without overwriting it.
 * Shared-record (`type: "record"`) patches with a pre-edit state are captured too,
 * so undo/redo can tell when the shared record is back to its original.
 *
 * A record created during the session stays snapshot-less, the same rule the
 * `onDirty` path follows (see {@link shouldCaptureFallbackSnapshot}). Its
 * creation patch carries no `before` to capture, but the *second* patch on it
 * does — the record as it stood the moment it was made — and taking that as a
 * baseline would make the save preview draw the new record against its own
 * first lines, showing the `0 @I…@ INDI` and `1 NAME` lines as unchanged
 * context on a record the file has never had.
 */
export function computePushCaptureOps(
  patches: RecordPatch[],
  hasSnapshot: (kind: SnapshotKind, id: string) => boolean,
  /** Whether the record was in the file when it loaded. Defaults to "yes" so a
   *  caller that can't tell keeps the pre-existing behaviour. */
  wasLoaded: (kind: SnapshotKind, id: string) => boolean = () => true,
): PushCaptureOp[] {
  const ops: PushCaptureOp[] = [];
  const captured = new Set<string>();
  for (const patch of patches) {
    if (patch.before === null) continue;
    const kind: SnapshotKind = patch.type;
    if (!wasLoaded(kind, patch.id)) continue;
    const key = `${kind} ${patch.id}`;
    if (hasSnapshot(kind, patch.id) || captured.has(key)) continue;
    captured.add(key);
    const op: PushCaptureOp = { kind, id: patch.id, value: patch.before };
    if (patch.type === "record" && patch.owner) op.owner = patch.owner;
    ops.push(op);
  }
  return ops;
}

/**
 * Dirty-flag changes a pushed edit batch implies for *standalone* shared
 * records — `type: "record"` patches with no owner. An owner-attributed patch
 * is carried by the owner's flag, and the owner is marked by its own path; but
 * a record with no owner is its own dirty subject, and leaving the flag unset
 * meant the save audit had to rediscover it — which works within a session,
 * and then loses the record entirely across a cached-session restore (the
 * audit re-baselines on the restored file; `changedRecordIds` is what
 * survives). Mirrors {@link computePatchApplyOps}'s cases:
 *
 *  - creation (`before === null`) → add dirty; snapshot-less, so it reads New
 *  - deletion (`after === null`) of a loaded record → add dirty (the removal
 *    is the change); of a session-created one → clear dirty and drop the
 *    snapshot the capture pass just took (it never reached the file)
 *  - modification → add dirty; its push-captured snapshot yields the diff
 */
export function computePushDirtyOps(
  patches: RecordPatch[],
  wasLoaded: (kind: SnapshotKind, id: string) => boolean,
): PatchApplyOps {
  const dirty: DirtyOp[] = [];
  const snapshots: SnapshotOp[] = [];
  for (const patch of patches) {
    if (patch.type !== "record" || patch.owner) continue;
    if (patch.after === null && !wasLoaded("record", patch.id)) {
      dirty.push({ action: "remove", kind: "record", id: patch.id });
      snapshots.push({ action: "delete", kind: "record", id: patch.id });
    } else {
      dirty.push({ action: "add", kind: "record", id: patch.id });
    }
  }
  return { dirty, snapshots };
}

/**
 * Adjust the per-record count of applied *substantive* edit steps — the counts
 * that decide which dirty records get a fresh CHAN/`_UPD` stamp at save time.
 * A patch flagged `mechanical` (a whole-file maintenance pass) never counts; a
 * record whose count is absent when the save is built keeps its stamps.
 * Called with +1 when an edit batch is pushed or redone and −1 when it is
 * undone, so the count always equals the number of substantive steps currently
 * applied to the record. Counts are only ever reset wholesale (load, save,
 * hydrate) — a decrement below zero clears the entry.
 */
export function bumpSubstantiveCounts(
  counts: Map<string, number>,
  patches: RecordPatch[],
  delta: 1 | -1,
): void {
  for (const p of patches) {
    if (p.mechanical) continue;
    const next = (counts.get(p.id) ?? 0) + delta;
    if (next > 0) counts.set(p.id, next);
    else counts.delete(p.id);
  }
}

/**
 * Whether `markDirty` should capture a first-dirty fallback snapshot for this
 * record: only when none exists yet AND the record pre-exists the session
 * baseline. A session-created record must stay snapshot-less — with a snapshot
 * of its creation state, undoing a later edit on it would look "fully reverted"
 * (case C above) and wrongly clear the still-unsaved new record from the dirty
 * set (dropping it from the save report and count).
 */
export function shouldCaptureFallbackSnapshot(hasSnapshot: boolean, isLoaded: boolean): boolean {
  return !hasSnapshot && isLoaded;
}
