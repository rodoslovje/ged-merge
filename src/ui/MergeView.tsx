import { type Dispatch, type ReactNode, type RefObject, type SetStateAction, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { Dataset } from "../gedcom/types";
import type { MatchResult } from "../match/types";
import { buildPersonTree, buildMatchMaps, countImportable } from "../chart/personTree";
import { decisionKey, toggleDecisionStatus, type CandidateDecision, type MatchDecisionStatus } from "../review/types";
import { KEY, KEY_STATUS, STATUS_KEY, isEditableTarget, isModalOpen, keyHint } from "../keyboard/shortcuts";
import { handleListKey } from "../keyboard/useListKeyboard";
import { useFindShortcut } from "../keyboard/useFindShortcut";
import { kinshipInfo, kinshipTooltip as kinshipTooltipText, lineageClass } from "../match/kinship";
import { MatchResults } from "./MatchResults";
import { useNameOf, useSettingsSlice } from "./SettingsContext";
import type { ChartKind } from "./ChartSettingsContext";
import { ComparePanel } from "./ComparePanel";
import { Section } from "./Section";
import { sexClass } from "./sex";
import { YearsText } from "./YearsText";
import { ScoreBadge } from "./ScoreBadge";
import { Segmented } from "./Segmented";
import type { MergeScope } from "../state/workspace";
import {
  candidateLifespan,
  type Candidate,
  type Filters,
  type SortKey,
  type SortState,
} from "./matchView";

interface Props {

  // Matches section
  matches: MatchResult | null;
  sort: SortState[];
  onToggleSort: (key: SortKey) => void;
  filters: Filters;
  setFilters: (filters: Filters) => void;
  visible: Candidate[];
  /** Index of current in visible; -1 when current is filtered out. */
  visibleIndex: number;
  /** Position of current in the full sorted list (for prev/next nav). */
  /** Total in the filtered list — prev/next walk that, so the counter shows it. */
  visibleCount: number;
  onSelectPrev: () => void;
  onSelectNext: () => void;
  /** Select the visible candidate at this index — Home, End and the arrows. */
  onSelectIndex: (index: number) => void;
  onSelect: (index: number) => void;
  decisions: Map<string, CandidateDecision>;
  /** Main individuals with unsaved edits — the "M" chip on a relative's name. */
  changedPersonIds: Set<string> | undefined;
  /** Incoming people a branch marked in the Compare Tree adds on save. */
  branchAddIds: Pick<ReadonlySet<string>, "has">;
  showFilters: boolean;
  setShowFilters: Dispatch<SetStateAction<boolean>>;
  startId: string | undefined;
  mainDataset: Dataset | undefined;
  openMatches: boolean;
  setOpenMatches: Dispatch<SetStateAction<boolean>>;

  // Compare panel
  current: Candidate | undefined;
  compareDataset: Dataset | undefined;
  onUpdateDecision: (next: CandidateDecision) => void;
  onOpenTree: (mainId: string, compareId: string) => void;
  /** Match the files again after editing the main, keeping every decision.
   *  Omitted while a match is running. */
  onRecompute?: () => void;
  /** The running match's spinner and Cancel, shown beside the list's
   *  actions while a long recompute runs with the file panel closed. */
  matchingIndicator?: ReactNode;
  /** Opens the Charts hub on a main-file person — S, the relationship diagram. */
  onShowCharts: (id: string, kind?: ChartKind) => void;
  canNavigatePerson: (side: "main" | "incoming", id: string) => boolean;
  onNavigatePerson: (side: "main" | "incoming", id: string) => void;
  onOpenPair: (mainId: string, compareId: string) => void;
  compareRef: RefObject<HTMLDivElement | null>;
  /** False when Merge is mounted but hidden behind Edit mode — kept mounted
   * across mode switches so toggling modes with a large match list doesn't
   * re-render the whole tab from scratch. Gates the global keydown shortcut
   * so it doesn't fire while another mode is the one actually visible. */
  active: boolean;
  /** What the save brings across: the people decided on, or the whole file. */
  mergeScope: MergeScope;
  onMergeScope: (scope: MergeScope) => void;
  /** A whole-file merge's review progress. */
  wholeFileProgress?: { reviewed: number; candidates: number };
}

/** The preferences this file reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). */
const SETTINGS_KEYS = ["showAge", "showKinship"] as const;

/** The merge workflow: incoming loader, matches list, compare panel, and the
 * merge preview/export modal. Extracted from App.tsx as the "Merge" mode body
 * — the Main GEDCOM is loaded by the shared shell. */
export function MergeView({
  mergeScope,
  onMergeScope,
  wholeFileProgress,
  matches,
  sort,
  onToggleSort,
  filters,
  setFilters,
  visible,
  visibleIndex,
  visibleCount,
  onSelectPrev,
  onSelectNext,
  onSelectIndex,
  onSelect,
  decisions,
  changedPersonIds,
  branchAddIds,
  showFilters,
  setShowFilters,
  startId,
  mainDataset,
  openMatches,
  setOpenMatches,
  current,
  compareDataset,
  onUpdateDecision,
  onOpenTree,
  onRecompute,
  matchingIndicator,
  onShowCharts,
  canNavigatePerson,
  onNavigatePerson,
  onOpenPair,
  compareRef,
  active,
}: Props) {
  const { t } = useTranslation();
  const formatName = useNameOf();
  const settings = useSettingsSlice(SETTINGS_KEYS);
  const showKinship = settings.showKinship;

  const compareBodyRef = useRef<HTMLDivElement>(null);
  // Keyed by the pair, not the candidate object: a decision recounts the
  // candidate (a new object for the same pair), which must not scroll.
  useEffect(() => {
    compareBodyRef.current?.scrollTo({ top: 0 });
  }, [current?.mainId, current?.compareId]);

  // Incoming-only people the current candidate could graft via the Compare Tree,
  // shown on the tree button so the user knows whether opening it is worthwhile.
  // The same subtree the tree page would draw is built here and its incoming-only
  // nodes counted, in each direction. Memoized so it only runs on (re)selection.
  const importCounts = useMemo(() => {
    if (!current || !mainDataset || !compareDataset || !matches) return undefined;
    const maps = buildMatchMaps(matches);
    const rootMain = mainDataset.individuals.get(current.mainId);
    const rootIncoming = compareDataset.individuals.get(current.compareId);
    const isRejected = (mainId: string, compareId: string) =>
      decisions.get(decisionKey("individual", mainId, compareId))?.status === "rejected";
    // Head-counts only: nothing here reads a name, so this tree keeps the
    // default formatter and the memo stays free of the name settings.
    const ancestors = buildPersonTree(t, rootMain, rootIncoming, mainDataset, compareDataset, maps, "ancestors", isRejected);
    const descendants = buildPersonTree(t, rootMain, rootIncoming, mainDataset, compareDataset, maps, "descendants", isRejected);
    return {
      ancestors: ancestors ? countImportable(ancestors) : 0,
      descendants: descendants ? countImportable(descendants) : 0,
    };
  }, [current, mainDataset, compareDataset, matches, t, decisions]);

  const matchesSubtitle = matches ? (
    <div className="matches-actions" onClick={(e) => e.stopPropagation()}>
      <span className="muted gm-data">
        {t("list.count", { visible: visible.length, total: matches.individuals.length })}
      </span>
      <button
        className={`nav-btn icon-only ${showFilters ? "active" : ""}`}
        onClick={() => setShowFilters((s) => !s)}
        title={keyHint(t("filter.title"), KEY.filter.toUpperCase())}
        aria-label={t("filter.title")}
      >
        <svg style={{ display: "block" }} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon></svg>
      </button>
      {matchingIndicator}
      <button
        className="nav-btn icon-only"
        onClick={onRecompute}
        disabled={!onRecompute}
        title={t("matches.recompute.title")}
        aria-label={t("matches.recompute")}
      >
        <svg style={{ display: "block" }} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"></path><polyline points="21 3 21 9 15 9"></polyline></svg>
      </button>
    </div>
  ) : undefined;

  const startInfo = showKinship && current && startId && mainDataset
    ? kinshipInfo(mainDataset, startId, current.mainId, t)
    : undefined;
  const startPersonName = startId && mainDataset
    ? formatName(mainDataset.individuals.get(startId)!)
    : undefined;
  const kinship = startInfo?.label;
  const kinshipLineage = lineageClass(startInfo?.lineage, startInfo?.direct);
  const kinshipTooltip = startInfo && startPersonName
    ? kinshipTooltipText(startInfo, startPersonName, t)
    : undefined;

  // Kinship of each match (main side) to the start person, shown under the
  // name in the list to make relatives easy to spot. Keyed by mainId so a
  // main that matches several compare records is computed once; memoized on
  // the result set so filtering/sorting/selection don't rebuild it.
  const kinshipByMain = useMemo(() => {
    if (!showKinship || !startId || !mainDataset || !matches) return undefined;
    const map = new Map<string, { label: string; lineageClass: string; tooltip?: string }>();
    for (const c of matches.individuals) {
      if (map.has(c.mainId)) continue;
      const info = kinshipInfo(mainDataset, startId, c.mainId, t);
      if (info) {
        map.set(c.mainId, {
          label: info.label,
          lineageClass: lineageClass(info.lineage, info.direct),
          tooltip: startPersonName ? kinshipTooltipText(info, startPersonName, t) : undefined,
        });
      }
    }
    return map;
  }, [showKinship, matches, mainDataset, startId, startPersonName, t]);

  const STATUSES: Exclude<MatchDecisionStatus, "undecided">[] = ["confirmed", "rejected", "deferred"];
  const currentDecision = current
    ? decisions.get(decisionKey("individual", current.mainId, current.compareId))
    : undefined;
  const status = currentDecision?.status ?? "undecided";
  const fields = currentDecision?.fields ?? {};

  function toggleStatus(next: MatchDecisionStatus) {
    if (!current) return;
    onUpdateDecision(toggleDecisionStatus(currentDecision, next));
  }

  /** Reveal the match list and its filter row, then focus the name filter —
   *  the filter may be collapsed, so focusing alone would find nothing.
   *  Reached with ⌘/Ctrl+F, the same chord as every other view's search. */
  function focusNameFilter() {
    setOpenMatches(true);
    setShowFilters(true);
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLInputElement>(".name-search");
      el?.focus();
      el?.select();
    });
  }

  // ⌘/Ctrl+F is the conventional chord for the name filter; the bare `f`
  // below shows and hides the whole filter row. Merge mode is `active` only
  // while it's the visible mode with no chart over it, so an open chart keeps
  // the chord.
  useFindShortcut(() => active, focusNameFilter);

  useEffect(() => {
    if (!active || !current) return;
    function onKey(e: KeyboardEvent) {
      if (isEditableTarget(e.target) || isModalOpen()) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      // Already answered where it was pressed — the comparison's own rows.
      if (e.defaultPrevented) return;
      // ←/→ step the match list; ↑/↓ and PageUp/PageDown scroll the
      // comparison, as Edit's arrows scroll its person, so a long table can be
      // read without losing your place in the matches. Enter takes the
      // keyboard into the comparison, whose rows then answer ↑/↓.
      if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "PageUp" || e.key === "PageDown") {
        const el = compareBodyRef.current;
        if (!el || el.scrollHeight <= el.clientHeight) return;
        e.preventDefault();
        const step = e.key.startsWith("Page") ? el.clientHeight * 0.9 : 96;
        const down = e.key === "ArrowDown" || e.key === "PageDown";
        // A held key repeats faster than a smooth scroll runs, and each new one
        // restarts the animation from its slow start — so repeats jump.
        el.scrollBy({ top: down ? step : -step, behavior: e.repeat ? "auto" : "smooth" });
        return;
      }
      if (handleListKey(e, {
        count: visibleCount,
        index: visibleIndex,
        setIndex: onSelectIndex,
        horizontal: true,
        onEnter: () => compareBodyRef.current?.querySelector<HTMLElement>(".compare-panel")?.focus(),
      })) return;
      const key = e.key.toLowerCase();
      if (key === KEY.tree) { e.preventDefault(); onOpenTree(current!.mainId, current!.compareId); return; }
      if (key === KEY.relationship) {
        // The diagram draws the main file, so it relates the pair's main person
        // to the start person — there is nothing to draw for the start person.
        if (current!.mainId !== startId) { e.preventDefault(); onShowCharts(current!.mainId, "relationship"); }
        return;
      }
      // P / L / G: the main person's fan, timeline and map, as in Edit.
      const lettered = key === KEY.fan ? "fan" : key === KEY.timeline ? "timeline" : key === KEY.map ? "map" : undefined;
      if (lettered) { e.preventDefault(); onShowCharts(current!.mainId, lettered); return; }
      if (key === KEY.filter) {
        // The filter row lives in the match section, so showing it opens that too.
        e.preventDefault();
        setShowFilters((s) => { if (!s) setOpenMatches(true); return !s; });
        return;
      }
      const hit = KEY_STATUS[key];
      if (hit) { e.preventDefault(); toggleStatus(hit); }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, current, onUpdateDecision, status, fields, t, onSelectPrev, onSelectNext, onSelectIndex, visibleCount, visibleIndex, setOpenMatches, setShowFilters, startId]); // STATUSES/onOpenTree/onShowCharts/shortcutOf/toggleStatus intentionally omitted — module constants or stable-ref callbacks

  const currentLifespan = current ? candidateLifespan(current, mainDataset, settings.showAge, t) : undefined;
  const compareHeader = current ? (
    <>
      <div className={`person-label ${sexClass(current.sex)}`}>
        <span className="person-name-group">
          <span className="person-name">{current.name}</span>
          {currentLifespan?.span && (
            <span className="person-years gm-data" title={currentLifespan.title}>
              <YearsText text={currentLifespan.span} approx={currentLifespan.approx} />
            </span>
          )}
          <ScoreBadge candidate={current} className="score-inline" />
          {status !== "undecided" && (
            <span className={`status-chip ${status}`} title={t(`status.${status}`)}>
              {t(`status.${status}`).charAt(0)}
            </span>
          )}
        </span>
        {kinship && <span className={`person-kinship ${kinshipLineage}`} title={kinshipTooltip}>{kinship}</span>}
      </div>
      <div className="compare-nav-header">
        {/* Prev/next step through the FILTERED list, so the counter and the
            disabled bounds have to come from it too. Reading the unfiltered
            total here meant a filter that hid everything still showed
            "1 of 34" beside two live-looking buttons that did nothing. */}
        <button
          className="nav-btn icon-only"
          onClick={onSelectPrev}
          disabled={visibleIndex <= 0}
          title={keyHint(t("nav.prev"), "←")}
          aria-label={t("nav.prev")}
        >
          ‹
        </button>
        <span className="nav-pos gm-data">
          {t("nav.pos", { current: Math.max(0, visibleIndex + 1), total: visibleCount })}
        </span>
        <button
          className="nav-btn icon-only"
          onClick={onSelectNext}
          disabled={visibleIndex < 0 || visibleIndex >= visibleCount - 1}
          title={keyHint(t("nav.next"), "→")}
          aria-label={t("nav.next")}
        >
          ›
        </button>
      </div>
      <div className="compare-head-actions">
        <div className="decision-bar compare-name-decisions">
          {STATUSES.map((s) => (
            <button
              key={s}
              className={status === s ? `decision ${s} active` : "decision"}
              title={t("compare.decisionTooltip", { action: t(`status.action.${s}`), key: STATUS_KEY[s].toUpperCase() })}
              onClick={() => toggleStatus(s)}
            >
              {t(status === s ? `status.${s}` : `status.action.${s}`)}
            </button>
          ))}
        </div>
        <div className="compare-nav-actions">
          <button className="tree-open-btn" onClick={() => onOpenTree(current.mainId, current.compareId)} title={keyHint(t("tree.tooltip"), KEY.tree.toUpperCase())}>
            {t("tree.button")}
            {importCounts && (importCounts.ancestors > 0 || importCounts.descendants > 0) && (
              <span
                className="tree-import-counts"
                title={t("tree.importCounts.tooltip", { anc: importCounts.ancestors, desc: importCounts.descendants })}
              >
                {importCounts.ancestors > 0 && (
                  <span className="tree-import-count">▲{importCounts.ancestors}</span>
                )}
                {importCounts.descendants > 0 && (
                  <span className="tree-import-count">▼{importCounts.descendants}</span>
                )}
              </span>
            )}
          </button>
        </div>
      </div>
    </>
  ) : null;

  return (
    <>
      {/* Matches + Compare: shown once matching is done */}
      {matches && (
        <>
          <div className="main-split">
            <div className="split-pane split-matches">
              <Section
                title={t("section.matches")}
                subtitle={matchesSubtitle}
                open={openMatches}
                onToggle={() => setOpenMatches((o) => !o)}
              >
                {/* What the save brings across — above the list, since in a
                    whole-file merge the list is what is left to review. */}
                <div className="merge-scope-bar">
                  <Segmented<MergeScope>
                    label={t("merge.scope.label")}
                    value={mergeScope}
                    onChange={onMergeScope}
                    items={[
                      { key: "people", label: t("merge.scope.people"), title: t("merge.scope.peopleTip") },
                      { key: "file", label: t("merge.scope.file"), title: t("merge.scope.fileTip") },
                    ]}
                  />
                  {wholeFileProgress && wholeFileProgress.candidates > 0 && (
                    <span className="muted merge-scope-progress" title={t("merge.wholeFile.progressTip")}>
                      {t("merge.wholeFile.progress", { reviewed: wholeFileProgress.reviewed, count: wholeFileProgress.candidates })}
                    </span>
                  )}
                </div>
                <MatchResults
                  result={matches}
                  sort={sort}
                  onToggleSort={onToggleSort}
                  filters={filters}
                  onFilters={setFilters}
                  list={visible}
                  selectedIndex={visibleIndex}
                  onSelect={onSelect}
                  decisions={decisions}
                  showFilters={showFilters}
                  showRelation={!!startId}
                  kinshipByMain={kinshipByMain}
                  mainDataset={mainDataset}
                  compareDataset={compareDataset}
                  kinAvailable={!!startId}
                />
              </Section>
            </div>

            <div className="split-pane split-compare" ref={compareRef}>
              <div className="section open">
                {compareHeader && <div className="section-head compare-head">{compareHeader}</div>}
                <div className="section-body" ref={compareBodyRef}>
                  {current && mainDataset && compareDataset ? (
                    <ComparePanel
                      wholeFile={mergeScope === "file"}
                      candidate={current}
                      mainDs={mainDataset}
                      compareDs={compareDataset}
                      decision={decisions.get(decisionKey("individual", current.mainId, current.compareId))}
                      decisions={decisions}
                      changedPersonIds={changedPersonIds}
                      branchAddIds={branchAddIds}
                      onChange={onUpdateDecision}
                      canNavigate={canNavigatePerson}
                      onNavigate={onNavigatePerson}
                      onOpenPair={onOpenPair}
                      onLeave={() => document.querySelector<HTMLElement>(".candidate-list")?.focus()}
              />
                  ) : (
                    <p className="muted">{t("compare.empty")}</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      )}

    </>
  );
}
