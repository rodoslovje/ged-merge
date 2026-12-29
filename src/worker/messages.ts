import type { FileDialect, TargetMode } from "../normalize/target";
import type { Dataset } from "../gedcom/types";
import type { CitationPageStyle } from "../gedcom/source";
import type { MainProfile, NameLayout, NormalizationReport, PlaceLayout, SourceLayout } from "../normalize/types";
import type { PlaceExportFormat } from "../normalize/profile";
import type { DetectedFormats, FormatOverrides } from "../normalize/formatOverrides";
import type { IncomingDuplicateCluster, MatchResult, ScoreComponent } from "../match/types";
import type { KinshipRanking } from "../match/distance";
import type { NormPatch } from "../normalize/normPatch";
import type { RecordsPatch } from "../state/mainSync";
import type { LinkPlacement } from "../merge/linkPlacement";

/** Which slot a loaded file occupies. */
export type DatasetRole = "main" | "compare";

export interface ParseRequest {
  type: "parse";
  role: DatasetRole;
  fileName: string;
  buffer: ArrayBuffer;
  /** User format overrides (Settings → Format) applied over the inferred main
   *  profile when this is the main file — the compare normalizer then reshapes
   *  to the overridden conventions. Snapshot at load time; changing the
   *  setting takes effect on the next load. */
  formatOverrides?: FormatOverrides;
  /** Main only: the file's target format, applied to `formatOverrides` before
   *  the profile is built (see `targetFormatOverrides`) — the remembered
   *  choice, or `"propose"` for a file seen for the first time, which the
   *  worker resolves from the file's own habits exactly as the app does.
   *  Absent: `formatOverrides` already carry the target. */
  target?: TargetMode | "propose";
  /** Rebuild the worker's internal dataset/profile without emitting `parsed`.
   *  Used to re-feed a kept slot into a freshly-recreated worker (after a
   *  hard-abort) so a match can run again, while leaving the main thread's
   *  loaded-file state — and any edit tracking bound to it — untouched. */
  silent?: boolean;
}

/** Load a matches CSV from indeks.rodoslovje.si into the compare slot. */
export interface ParseCsvRequest {
  type: "parseCsv";
  fileName: string;
  buffer: ArrayBuffer;
}

/** Choose the start person in the main; triggers a re-ranked match result. */
export interface SetStartRequest {
  type: "setStart";
  id: string;
}

/** Drop the compare slot so the worker holds only the main again. Emits no
 *  response — the app clears its own match/decision state when it unloads. */
export interface ClearCompareRequest {
  type: "clearCompare";
}

/** Let go of the main while no incoming file is loaded: nothing reads it
 *  until one is, and the app sends it again first. Ignored while a compare is
 *  held. Emits no response. */
export interface ReleaseMainRequest {
  type: "releaseMain";
}

/** Ask for one match pair's score breakdown (the score badge's tooltip). The
 *  worker re-derives it from the two records; `generation` is echoed so an
 *  answer about an earlier match list can be told apart. */
export interface ScoreDetailRequest {
  type: "scoreDetail";
  mainId: string;
  compareId: string;
  generation: number;
}


/**
 * Bring the worker's main up to the main thread's edited one by the records
 * edited since the version the worker holds, instead of the whole file (see
 * `syncWorkerMain`). Silent, like a re-feed: the worker re-profiles its main
 * and answers nothing — unless its copy does not take the patch, when it
 * answers `mainOutOfStep` and holds every later request until a whole main
 * arrives.
 */
export interface PatchMainRequest {
  type: "patchMain";
  patch: RecordsPatch;
  formatOverrides?: FormatOverrides;
}

/** Score the loaded files again — the main as the last `patchMain` left it,
 *  the incoming exactly as it is now, so its ids (and the decisions keyed by
 *  them) stay valid. Answers `matching`, then `matched`, `matchFailed` or
 *  `matchCancelled`. */
export interface RematchRequest {
  type: "rematch";
  /** Match as a first match does, merging incoming duplicates — for a first
   *  match that was cancelled, which has no decisions to keep ids for. */
  first?: boolean;
}

/** Stop the match pass in flight. The worker keeps the result it had before
 *  it and answers `matchCancelled`; with no pass in flight (it has just
 *  ended) nothing is cancelled and nothing is answered. */
export interface CancelMatchRequest {
  type: "cancelMatch";
}
export type WorkerRequest = ParseRequest | ParseCsvRequest | SetStartRequest | ClearCompareRequest | ReleaseMainRequest | PatchMainRequest | ScoreDetailRequest | RematchRequest | CancelMatchRequest;

export interface ParseSuccess {
  type: "parsed";
  role: DatasetRole;
  fileName: string;
  /**
   * The slot's dataset — only for a compare loaded from a table (CSV or
   * spreadsheet), which the worker alone knows how to build. A GEDCOM file's
   * dataset never crosses the worker boundary: the main thread builds its own
   * from the same bytes (`src/state/localLoad.ts`), because the structured
   * clone of a typed dataset — every record's `.raw` back-reference makes the
   * serializer track ten million shared objects — cost ~18 s on a 500k-person
   * file, more than parsing it twice. The two builds are deterministic, so
   * the ids and records agree on both sides.
   */
  dataset?: Dataset;
  /** The inferred main profile with the user's overrides applied — what the
   *  main thread normalizes an incoming GEDCOM against. Posted with the main,
   *  and with a compare the worker normalized: a silent main re-feed changes
   *  the profile without announcing the main. */
  profile?: MainProfile;
  /** Main only: how the file itself writes places (no overrides), as
   *  `inferPlaceExportFormat` would answer — computed here anyway for the
   *  profile, and posted so the main thread's place fields need not walk the
   *  file again for it. */
  placeFmt?: PlaceExportFormat;
  /**
   * Compare only, on the re-announcement after matching: incoming records the
   * engine found to be one person split across duplicates, which the worker
   * has merged into its own copy of the compare. The main thread replays the
   * same merges on its copy (`mergeDuplicate`, confirmed, default fields —
   * deterministic), so the two stay identical without the dataset travelling.
   */
  consolidated?: IncomingDuplicateCluster[];
  /** With `consolidated`: the main's link habits and target the worker merged
   *  them with, so the lines those merges write follow the main file, and the
   *  replay writes exactly the same ones. */
  consolidatedPlacement?: LinkPlacement;
  /**
   * Compare only, when the worker normalized a GEDCOM compare: what that
   * changed, for the main thread to replay on its own parse of the bytes
   * (`applyNormPatch`) rather than normalize them a second time — which cost
   * ~8 s of blocked main thread on a 500k-person file.
   */
  normalized?: NormPatch;
  /** Present for the compare slot once it has been normalized to the main. */
  report?: NormalizationReport;
  /** Detected place-formatting convention of this file. */
  placeLayout?: PlaceLayout;
  /** Detected date format pattern of this file, e.g. "DD.MM.YYYY". */
  dateFormat?: string;
  /** Marker this file uses for an unknown date component (e.g. "_"); absent when
   * it has no placeholder-date convention. */
  datePlaceholder?: string;
  /** Every detected format dimension (Settings GEDCOM tab examples). */
  detectedFormats?: DetectedFormats;
  /** Main only: another program's habits the file carries — what its first
   *  target format is proposed from (see `normalize/target.ts`). */
  dialect?: FileDialect;
  /** Detected source-citation convention of this file. */
  sourceLayout?: SourceLayout;
  /** Where the file keeps cited page images, when it has any: on the person/
   * event beside citations, or only under the source records. */
  pageMediaStyle?: "event" | "source";
  /** How the file's citations name their page, when they say: by number with
   * the page's image, or by the page's own link. */
  citationPageStyle?: CitationPageStyle;
  /** Detected name-storage style of this file. */
  nameLayout?: NameLayout;
  /** Placeholder token this file uses for unknown names (e.g. "NN"); absent when
   * it leaves unknown name parts blank. */
  unknownNameStyle?: string;
  /** Main only: true when married surnames are stored inline as `_MARNM`, so
   * the name editor folds an added "married" name into that tag. */
  marriedNameTag?: boolean;
  /** How many of the file's places carry coordinates, for the loader's
   *  "Coordinates" line. Absent for a file with no places at all. */
  coordUsage?: { withCoord: number; total: number };
}

export interface ParseFailure {
  type: "error";
  role: DatasetRole;
  fileName: string;
  message: string;
}

/** Emitted right before a (re-)match begins, so the UI can show progress. */
export interface MatchProgress {
  type: "matching";
}

/** How far a long match pass has got — incoming people scored, of all of
 *  them — sent a few times a second between `matching` and its end. */
export interface MatchStepProgress {
  type: "matchProgress";
  done: number;
  total: number;
}

/** The pass a `cancelMatch` stopped has ended without a result. */
export interface MatchCancelled {
  type: "matchCancelled";
}

/**
 * Emitted once both main and compare are loaded, and again whenever the start
 * person changes. A new match carries `result`, the list in score order
 * without the per-pair score breakdowns (see {@link ScoreDetailRequest}); a
 * start-person change carries only `ranking`, applied to the last `result`.
 * `ranking` is present whenever a start person is set.
 */
export interface MatchSuccess {
  type: "matched";
  result?: MatchResult;
  ranking?: KinshipRanking;
}

/** One pair's score breakdown, answering a {@link ScoreDetailRequest}. */
export interface ScoreDetailResponse {
  type: "scoreDetail";
  mainId: string;
  compareId: string;
  generation: number;
  /** Undefined when the worker no longer holds the pair. */
  components?: ScoreComponent[];
}

/** The match pipeline threw after the files themselves parsed fine. Distinct
 *  from `error`: the loaded slots are still valid — only the match result is
 *  missing — so the app must stop the matching spinner without failing a slot
 *  or evicting its cached file. */
export interface MatchFailure {
  type: "matchFailed";
  message: string;
}

/** A `patchMain` the worker's copy could not take: send the whole main. */
export interface MainOutOfStep {
  type: "mainOutOfStep";
}

export type WorkerResponse = ParseSuccess | ParseFailure | MatchProgress | MatchStepProgress | MatchCancelled | MatchSuccess | MatchFailure | MainOutOfStep | ScoreDetailResponse;
