import { useCallback, useRef, useState } from "react";
import type { RecordPatch } from "../ui/historyTypes";
import type { CandidateDecision } from "../review/types";

export type UndoEntry =
  | {
      mode: "edit";
      patches: RecordPatch[];
      navigateTo?: string;
      redoNavigateTo?: string;
      /** Apply wherever the user is: a Tools-tab batch (geocode, renames,
       *  fixes) has no one person to show, so undoing it must not yank the
       *  session into Edit mode. */
      stay?: boolean;
    }
  | {
      mode: "merge";
      before: Map<string, CandidateDecision>;
      after: Map<string, CandidateDecision>;
      mainId: string;
      compareId: string;
      /** The people the change added to or took back from the main file (see
       *  `materializeAdds`), undone and redone with the decisions. */
      patches?: RecordPatch[];
    }
  | {
      // A compare-tree "bring in this branch" toggle. Holds the before/after of
      // the import-branch key set, like `merge` holds the decisions map.
      mode: "import";
      before: Set<string>;
      after: Set<string>;
    }
  | {
      // A Tools-tab "not a duplicate" toggle. Holds the before/after of the
      // rejected within-file duplicate-pair key set. References the main file
      // only, so it survives a compare reload like `edit` entries do.
      mode: "rejectDup";
      before: Set<string>;
      after: Set<string>;
    };

const MAX_STACK = 100;
/** Record patches (each a before and an after tree) the undo stack holds at
 *  most, over all its steps: about two whole-file passes on a file of 500,000
 *  people. A step count alone let a few such passes hold several full copies
 *  of the file and run the tab out of memory. */
const MAX_STACK_PATCHES = 1_000_000;

function patchCount(e: UndoEntry): number {
  return e.mode === "edit" || e.mode === "merge" ? (e.patches?.length ?? 0) : 0;
}

/** `stack` with its oldest steps dropped until it fits both limits; the
 *  newest step always stays, however large. */
export function trimUndoStack(stack: UndoEntry[], maxEntries = MAX_STACK, maxPatches = MAX_STACK_PATCHES): UndoEntry[] {
  let start = Math.max(0, stack.length - maxEntries);
  let total = 0;
  for (let i = start; i < stack.length; i++) total += patchCount(stack[i]);
  while (total > maxPatches && start < stack.length - 1) total -= patchCount(stack[start++]);
  return start === 0 ? stack : stack.slice(start);
}

/** A history stack without the entries that reference the incoming file
 *  (merge decisions, import branches). A merge entry that also changed the
 *  main file (`materializeAdds`' people) keeps that change as an edit entry:
 *  the added records stay in the main file, and the edit entries around it
 *  snapshot records it touched — dropped, undo would step over its change and
 *  restore a state that never existed. */
export function withoutMergeEntries(stack: UndoEntry[]): UndoEntry[] {
  const out: UndoEntry[] = [];
  for (const e of stack) {
    if (e.mode === "edit" || e.mode === "rejectDup") out.push(e);
    else if (e.mode === "merge" && e.patches?.length) out.push({ mode: "edit", patches: e.patches, stay: true });
  }
  return out;
}

export function useUndoRedo() {
  const undoStack = useRef<UndoEntry[]>([]);
  const redoStack = useRef<UndoEntry[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // Stable ref so useCallback closures with [] deps can call push without
  // re-registering. App.tsx replaces pushRef.current each render.
  const pushRef = useRef((_entry: UndoEntry) => {});

  const push = useCallback((entry: UndoEntry) => {
    undoStack.current.push(entry);
    undoStack.current = trimUndoStack(undoStack.current);
    redoStack.current = [];
    setCanUndo(true);
    setCanRedo(false);
  }, []);

  pushRef.current = push;

  const undo = useCallback((): UndoEntry | undefined => {
    const entry = undoStack.current.pop();
    if (!entry) return undefined;
    redoStack.current.push(entry);
    setCanUndo(undoStack.current.length > 0);
    setCanRedo(true);
    return entry;
  }, []);

  const redo = useCallback((): UndoEntry | undefined => {
    const entry = redoStack.current.pop();
    if (!entry) return undefined;
    undoStack.current.push(entry);
    setCanUndo(true);
    setCanRedo(redoStack.current.length > 0);
    return entry;
  }, []);

  /** The entry the next undo (or redo) would take, left in place. */
  const peek = useCallback(
    (direction: "undo" | "redo"): UndoEntry | undefined =>
      (direction === "undo" ? undoStack.current : redoStack.current).at(-1),
    [],
  );

  const clearAll = useCallback(() => {
    undoStack.current = [];
    redoStack.current = [];
    setCanUndo(false);
    setCanRedo(false);
  }, []);

  /** Restore both stacks from a previous session (IndexedDB hydrate). */
  const hydrate = useCallback((undo: UndoEntry[], redo: UndoEntry[]) => {
    undoStack.current = undo;
    redoStack.current = redo;
    setCanUndo(undo.length > 0);
    setCanRedo(redo.length > 0);
  }, []);

  /** Snapshot both stacks for persistence. `rejectDup` entries are excluded:
   *  an app version that predates them would hit its unknown-mode fallback on
   *  hydrate and corrupt the decisions map, and losing just their undo history
   *  on reload is harmless (the rejected pairs themselves persist separately). */
  const serialize = useCallback(() => ({
    undo: undoStack.current.filter((e) => e.mode !== "rejectDup"),
    redo: redoStack.current.filter((e) => e.mode !== "rejectDup"),
  }), []);

  /** Drop entries that reference the incoming file (merge decisions, import
   *  branches) — called when the compare is replaced or unloaded. Edit and
   *  duplicate-rejection entries only touch main data and stay valid. */
  const dropMergeEntries = useCallback(() => {
    undoStack.current = withoutMergeEntries(undoStack.current);
    redoStack.current = withoutMergeEntries(redoStack.current);
    setCanUndo(undoStack.current.length > 0);
    setCanRedo(redoStack.current.length > 0);
  }, []);

  return { canUndo, canRedo, push, pushRef, undo, redo, peek, clearAll, dropMergeEntries, hydrate, serialize };
}
