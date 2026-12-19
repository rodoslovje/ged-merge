import type { Dataset } from "../gedcom/types";
import type { CitationPageStyle } from "../gedcom/source";
import type { DetectedFormats } from "../normalize/formatOverrides";
import type { FileDialect } from "../normalize/target";
import type { NameLayout, NormalizationReport, PlaceLayout, SourceLayout } from "../normalize/types";
import type { MatchResult } from "../match/types";
import type { CandidateDecision } from "../review/types";
import type { DatasetRole } from "../worker/messages";

/**
 * The shared "workspace" state — the loaded files, the match result, and the
 * merge decisions — as a single reducer-managed store. This is the state the
 * worker, the save flow, persistence, and all three mode views entangle over
 * when it lives as scattered `useState`s in App; centralising it here gives the
 * parse → match → decide pipeline one home with explicit, testable transitions.
 *
 * Purely-UI-local state (filter/sort, modals, selection, navigation) stays in
 * the components — this store is only the data pipeline.
 */

/** A parsed file plus the load-time normalization metadata shown in the summary. */
export interface LoadedFile {
  fileName: string;
  dataset: Dataset;
  report?: NormalizationReport;
  placeLayout?: PlaceLayout;
  dateFormat?: string;
  datePlaceholder?: string;
  sourceLayout?: SourceLayout;
  /** Every detected format dimension, for the Settings GEDCOM tab. */
  detectedFormats?: DetectedFormats;
  /** Another program's habits the file carries (see `normalize/target.ts`). */
  dialect?: FileDialect;
  /** Where the file keeps cited page images (when it has any). */
  pageMediaStyle?: "event" | "source";
  /** How the file's citations name their page (when they say). */
  citationPageStyle?: CitationPageStyle;
  nameLayout?: NameLayout;
  unknownNameStyle?: string;
  marriedNameTag?: boolean;
  /** How many of the file's places carry coordinates ("location used"). */
  coordUsage?: { withCoord: number; total: number };
}

/** One file slot's lifecycle: empty → loading → loaded | error. */
export type SlotState =
  | { status: "empty" }
  | { status: "loading"; fileName: string }
  | { status: "loaded"; file: LoadedFile }
  | { status: "error"; fileName: string; message: string };

export interface WorkspaceState {
  main: SlotState;
  compare: SlotState;
  /** The last successfully-loaded main, kept while a reload is in progress so
   *  the views don't flash back to the landing page. */
  lastMainFile: LoadedFile | null;
  /** Bumped every time a main file finishes loading (first load, reload, or
   *  replacement). Views with per-person local state (Edit, Tools) key on this
   *  so a different dataset remounts them: xref collisions between files (both
   *  roots being @I1@, say) would otherwise let React reuse input components
   *  whose local state still holds the previous file's values. The in-place
   *  dataset rebuild after save dispatches no slotLoaded, so saving keeps the
   *  current view state. */
  mainLoadGen: number;
  matches: MatchResult | null;
  /** True while the worker is (re)computing matches. */
  matching: boolean;
  /** Home/start person for kinship ranking, or undefined for none. */
  startId: string | undefined;
  /** Confirmed per-pair merge decisions, keyed by `decisionKey(...)`. */
  decisions: Map<string, CandidateDecision>;
  /** Import-branch requests, keyed by `importKey(...)`. */
  importBranches: Set<string>;
  /** What a merge brings across: the people the decisions and branches name
   *  (`"people"`), or the whole incoming file (`"file"`). Back to `"people"`
   *  whenever the branch requests are cleared — a new incoming file, a save —
   *  so a second save never brings the same file across again. */
  mergeScope: MergeScope;
  /** Within-file duplicate pairs the user has dismissed as not-a-duplicate,
   *  keyed by `duplicatePairKey(...)`, so re-running the Tools duplicate scan
   *  doesn't resurface them. */
  rejectedDuplicates: Set<string>;
}

export type MergeScope = "people" | "file";

export const initialWorkspace: WorkspaceState = {
  main: { status: "empty" },
  compare: { status: "empty" },
  lastMainFile: null,
  mainLoadGen: 0,
  matches: null,
  matching: false,
  startId: undefined,
  decisions: new Map(),
  importBranches: new Set(),
  mergeScope: "people",
  rejectedDuplicates: new Set(),
};

export type WorkspaceAction =
  | { type: "slotLoading"; role: DatasetRole; fileName: string }
  | { type: "slotLoaded"; role: DatasetRole; file: LoadedFile }
  | { type: "slotError"; role: DatasetRole; fileName: string; message: string }
  | { type: "slotCleared"; role: DatasetRole }
  | { type: "mainLoadFailed" }
  | { type: "mainRenamed"; fileName: string }
  | { type: "matchingStarted" }
  | { type: "matchingStopped" }
  | { type: "matched"; result: MatchResult }
  | { type: "matchesRecounted"; result: MatchResult }
  | { type: "matchesCleared" }
  | { type: "setStart"; id: string | undefined }
  | { type: "decisionsSet"; decisions: Map<string, CandidateDecision> }
  | { type: "decisionsCleared" }
  | { type: "confirmedDecisionsCleared" }
  | { type: "importBranchesSet"; branches: Set<string> }
  | { type: "importBranchesCleared" }
  | { type: "mergeScopeSet"; scope: MergeScope }
  | { type: "rejectedDuplicatesSet"; pairs: Set<string> }
  | { type: "rejectedDuplicatesCleared" }
  | { type: "reset" };

function slotKey(role: DatasetRole): "main" | "compare" {
  return role;
}

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case "slotLoading":
      return { ...state, [slotKey(action.role)]: { status: "loading", fileName: action.fileName } };

    case "slotLoaded": {
      const next: WorkspaceState = { ...state, [slotKey(action.role)]: { status: "loaded", file: action.file } };
      // A freshly-loaded main becomes the preserved baseline.
      if (action.role === "main") {
        next.lastMainFile = action.file;
        next.mainLoadGen = state.mainLoadGen + 1;
      }
      return next;
    }

    case "slotError":
      return {
        ...state,
        [slotKey(action.role)]: { status: "error", fileName: action.fileName, message: action.message },
      };

    case "slotCleared":
      return { ...state, [slotKey(action.role)]: { status: "empty" } };

    case "mainLoadFailed":
      // A new main failed to load over one already open: the open file is
      // still on screen and still being edited, so its slot reads "loaded"
      // again. Same file, same generation — nothing keyed on `mainLoadGen`
      // (the dirty-tracking baseline, the views' keys) starts over.
      if (!state.lastMainFile) return state;
      return { ...state, main: { status: "loaded", file: state.lastMainFile } };

    case "mainRenamed": {
      // A save can give a file a better name than it was created with (see
      // `newFileBase`). Same file, same dataset, same generation: only the label
      // changes, so nothing keyed on `mainLoadGen` remounts.
      if (!state.lastMainFile || state.lastMainFile.fileName === action.fileName) return state;
      const lastMainFile = { ...state.lastMainFile, fileName: action.fileName };
      // Rebuilt from the one new object, so `main.file === lastMainFile` still
      // holds. A main mid-reload is a different file and keeps its own name.
      const main = state.main.status === "loaded" && state.main.file.fileName === state.lastMainFile.fileName
        ? { status: "loaded" as const, file: lastMainFile }
        : state.main;
      return { ...state, main, lastMainFile };
    }

    case "matchingStarted":
      return state.matching ? state : { ...state, matching: true };

    case "matchingStopped":
      // Matching ended without a result (the worker died, or the pass was
      // cancelled); drop the spinner.
      return state.matching ? { ...state, matching: false } : state;

    case "matched":
      return { ...state, matches: action.result, matching: false };

    case "matchesRecounted":
      // The list held, with fresher counts (see recountCandidates) — not a
      // result arriving, so a match in flight stays in flight.
      return state.matches ? { ...state, matches: action.result } : state;

    case "matchesCleared":
      // Drop stale results on a file (re)load; the worker emits fresh matches
      // once both sides are re-normalized. Leaves `matching` untouched.
      return state.matches === null ? state : { ...state, matches: null };

    case "setStart":
      return { ...state, startId: action.id };

    case "decisionsSet":
      // Replace the whole decision map (session restore, undo/redo, a decision
      // handler's freshly-built result). Defensively copied so the store can't
      // alias a caller's map (e.g. one also held in the undo stack).
      return { ...state, decisions: new Map(action.decisions) };

    case "decisionsCleared":
      return state.decisions.size === 0 ? state : { ...state, decisions: new Map() };

    case "confirmedDecisionsCleared": {
      // After a save bakes confirmed decisions into the dataset, drop them so the
      // pending-changes count and edit highlighting reset. ALWAYS returns a fresh
      // map (even if none were confirmed) — the caller relies on the identity
      // change to bump EditView's merge generation.
      // People a decision added ahead of the save are ordinary records once it
      // is written, so no surviving decision may still claim them: a claim
      // left behind would take them back out when it is next reconciled.
      const decisions = new Map(state.decisions);
      for (const [key, d] of decisions) {
        if (d.status === "confirmed") decisions.delete(key);
        else if (d.added) {
          const { added: _added, ...rest } = d;
          decisions.set(key, rest);
        }
      }
      return { ...state, decisions };
    }

    case "importBranchesSet":
      return { ...state, importBranches: new Set(action.branches) };

    case "importBranchesCleared":
      return state.importBranches.size === 0 && state.mergeScope === "people"
        ? state
        : { ...state, importBranches: new Set(), mergeScope: "people" };

    case "mergeScopeSet":
      return state.mergeScope === action.scope ? state : { ...state, mergeScope: action.scope };

    case "rejectedDuplicatesSet":
      return { ...state, rejectedDuplicates: new Set(action.pairs) };

    case "rejectedDuplicatesCleared":
      return state.rejectedDuplicates.size === 0 ? state : { ...state, rejectedDuplicates: new Set() };

    case "reset":
      return {
        ...initialWorkspace,
        // Keep counting across a reset so a later load never reuses a
        // generation key an earlier file already rendered under.
        mainLoadGen: state.mainLoadGen,
        decisions: new Map(),
        importBranches: new Set(),
        rejectedDuplicates: new Set(),
      };
  }
}
