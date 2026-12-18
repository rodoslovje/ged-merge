import { useFormatOverrides } from "./TargetFormatContext";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isEditableTarget } from "../keyboard/shortcuts";
import { handleListKey } from "../keyboard/useListKeyboard";
import { useTranslation } from "react-i18next";
import { ConsolidatedBadge } from "./ConsolidatedBadge";
import type { Translate } from "../locales/i18n";
import type { Dataset } from "../gedcom/types";
import type { MatchCandidate } from "../match/types";
import { individualFieldRows, isMajorDifference } from "../review/fields";
import { mergePlaceFormat } from "../merge/merge";
import { FieldValue, LinkIcons, RelativeGrid } from "./FieldValue";
import { SourceRefs } from "./SourceRef";
import {
  defaultChoice,
  pendingJoins,
  pinnedAdds,
  confirmedPeople,
  type CandidateDecision,
  type FieldChoice,
  type FieldRow,
  type RelativePair,
} from "../review/types";
import { currentFieldChoices, rowCanKeepBoth } from "../merge/applyFields";
import { PersonMedia } from "./PersonMedia";
import { useMediaFolder } from "./MediaFolderContext";
import { useNameOf, useSettingsSlice } from "./SettingsContext";
import { useNodeStatus } from "./useNodeStatus";
import { lifespanOf } from "../gedcom/lifespan";
import { collectMediaRefs } from "../gedcom/media";
import { LinkedTags } from "./TagLinks";

/** Which dataset a relative id belongs to. */
export type RelativeSide = "main" | "incoming";

interface Props {
  candidate: MatchCandidate;
  mainDs: Dataset;
  compareDs: Dataset;
  decision: CandidateDecision | undefined;
  /** Every decision taken so far, so a relative can show its own C/R/D chip. */
  decisions: Map<string, CandidateDecision>;
  /** Main individuals carrying unsaved edits, for a relative's "M" chip. */
  changedPersonIds: Set<string> | undefined;
  /** Incoming people a branch marked in the Compare Tree — or a whole-file
   *  merge — adds on save. */
  branchAddIds: Pick<ReadonlySet<string>, "has">;
  /** The save brings the whole incoming file: the relatives it adds say so. */
  wholeFile?: boolean;
  onChange: (next: CandidateDecision) => void;
  /** Escape inside the panel: hand the keyboard back to the match list. */
  onLeave?: () => void;
  /** True when the person on `side` with this id is reachable in the match list. */
  canNavigate: (side: RelativeSide, id: string) => boolean;
  /** Jump the compare view to the person on `side` with this id. */
  onNavigate: (side: RelativeSide, id: string) => void;
  /** Open one exact match pair — the warning on a join left to the save. */
  onOpenPair: (mainId: string, compareId: string) => void;
}

/** The preferences this file reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). */
const SETTINGS_KEYS = ["showAge"] as const;

const CHOICES: FieldChoice[] = ["main", "incoming", "both"];

export function ComparePanel({
  candidate,
  mainDs,
  compareDs,
  decision,
  decisions,
  changedPersonIds,
  branchAddIds,
  wholeFile,
  onChange,
  canNavigate,
  onNavigate,
  onOpenPair,
  onLeave,
}: Props) {
  const { t } = useTranslation();
  const formatName = useNameOf();
  const settings = useSettingsSlice(SETTINGS_KEYS);
  const formatOverrides = useFormatOverrides();
  const mainPerson = {
    linkable: (id: string) => canNavigate("main", id),
    onNavigate: (id: string) => onNavigate("main", id),
  };
  const incomingPerson = {
    linkable: (id: string) => canNavigate("incoming", id),
    onNavigate: (id: string) => onNavigate("incoming", id),
  };
  // Edits rebuild the main Individual in place (new object stored back into
  // `mainDs.individuals`) without changing `mainDs`'s own identity, so the
  // memo must key off the looked-up records themselves — keying off `mainDs`
  // would miss edits made while this panel stays mounted in the background.
  const mainIndi = mainDs.individuals.get(candidate.mainId);
  const compareIndi = compareDs.individuals.get(candidate.compareId);
  // Only show the photos tray (and its divider line) when a media folder is
  // loaded and at least one side actually references a photo — otherwise the
  // empty tray leaves a stray separator under the header.
  const { folderName } = useMediaFolder();
  const hasMedia = useMemo(() => {
    if (!folderName) return false;
    const m = mainIndi ? collectMediaRefs(mainIndi.raw, mainDs.records).length : 0;
    const c = compareIndi ? collectMediaRefs(compareIndi.raw, compareDs.records).length : 0;
    return m + c > 0;
  }, [folderName, mainIndi, compareIndi, mainDs.records, compareDs.records]);
  // A relative's own working state: the C/R/D of their own match and the "M" of
  // an unsaved edit — the same chips the match list, the Edit cards and the tree
  // nodes show, so a parent/partner/child already dealt with reads as done here
  // instead of having to be looked up in the list.
  const nodeStatus = useNodeStatus(changedPersonIds, decisions);
  const mainBadges = useCallback((id: string) => {
    const dec = nodeStatus.decisionOf(id);
    const modified = nodeStatus.modifiedOf(id);
    if (!dec && !modified) return null;
    return (
      <>
        {dec && (
          <span className={`status-chip ${dec.status}`} title={t(`status.${dec.status}`)}>{dec.letter}</span>
        )}
        {modified && (
          <span className="status-chip modified" title={t("edit.tree.modified")}>{nodeStatus.modifiedLetter}</span>
        )}
      </>
    );
  }, [nodeStatus, t]);

  // The same place format the merge applies with — the main's habit *plus* the
  // Settings › GEDCOM overrides. Built without the overrides, the panel's
  // address rows could show a different split than the one the confirm-time
  // snapshot and the save actually use.
  const placeFmt = useMemo(
    () => mergePlaceFormat(mainDs, formatOverrides),
    [mainDs, formatOverrides],
  );
  // A child confirmed as one person shares its line in the children rows,
  // however differently the two files name it.
  const confirmed = useMemo(() => confirmedPeople(decisions), [decisions]);
  const rows = useMemo<FieldRow[]>(() => {
    const rejectedEvents = decision?.rejectedEvents?.length ? new Set(decision.rejectedEvents) : undefined;
    return individualFieldRows(t, mainIndi, compareIndi, mainDs, compareDs, placeFmt, rejectedEvents, settings.showAge, confirmed);
  }, [mainIndi, compareIndi, mainDs, compareDs, t, decision, settings.showAge, placeFmt, confirmed]);

  const status = decision?.status ?? "undecided";
  // The choices by the rows as they stand now, as the merge reads them: an
  // event added or removed in Edit since the decision re-keys the rows, and a
  // choice read under its old key showed on the wrong event's row — or on
  // none — while the save still applied it to the value it was made for.
  const fields = useMemo(
    () => currentFieldChoices(decision?.fields ?? {}, decision?.fieldAnchors, rows),
    [decision, rows],
  );
  const takenChildren = useMemo(() => new Set(decision?.takenChildren ?? []), [decision]);
  // People a confirmed decision has already added to the main file — by this
  // match or another one (see `CandidateDecision.added`): incoming id → main id,
  // and the main ids on their own.
  const pinned = useMemo(() => pinnedAdds(decisions), [decisions]);
  const addedMain = useMemo(() => new Set(pinned.values()), [pinned]);
  const ownAdds = useMemo(() => new Set(Object.values(decision?.added ?? {})), [decision]);
  /** The marker for a relative that is already in the main file because a
   *  decision added them, saying which decision did. */
  function addedTag(mainId: string | undefined) {
    const own = !!mainId && ownAdds.has(mainId);
    return (
      <span className="gm-added-tag" title={t(own ? "compare.added.title" : "compare.addedElsewhere.title")}>
        {t("compare.childTaken.label")}
      </span>
    );
  }
  /** The marker for a relative a branch marked in the Compare Tree adds on save. */
  function branchTag() {
    return (
      <span className="gm-added-tag" title={t(wholeFile ? "compare.addedByWholeFile.title" : "compare.addedByBranch.title")}>
        {t("compare.childTaken.label")}
      </span>
    );
  }
  /** Parents or partners, none in the main file, that a marked branch brings in. */
  function branchBrings(row: FieldRow) {
    return row.state === "incoming-only" && !!row.relatives?.length
      && row.relatives.every((p) => !!p.incoming?.id && branchAddIds.has(p.incoming.id));
  }
  // Relatives the save will join to a record the main file already has, on
  // the matcher's word alone: incoming id → that main id.
  const joins = useMemo(() => pendingJoins(decisions), [decisions]);
  /** The warning beside a relative the save joins to an existing record. The
   *  record is named in the tooltip only; a click opens the pair to judge it. */
  function joinFlag(incomingId: string | undefined) {
    const mainId = incomingId && joins.get(incomingId);
    if (!incomingId || !mainId) return null;
    const indi = mainDs.individuals.get(mainId);
    const years = lifespanOf(indi);
    const name = `${indi ? formatName(indi) : mainId}${years ? ` ${years}` : ""} (${mainId.replace(/@/g, "")})`;
    return (
      <button
        type="button"
        className="gm-join-flag"
        data-tip={t("compare.join.title", { name })}
        aria-label={t("compare.join.title", { name })}
        onClick={() => onOpenPair(mainId, incomingId)}
      >
        ⚠
      </button>
    );
  }
  // A rejected/deferred match never applies any incoming data on save (see
  // `mergeDecisions`, which skips non-"confirmed" decisions outright) — so the
  // preview shows every field as kept from main, regardless of any per-field
  // choice recorded earlier while the match was still confirmed.
  const forceMain = status === "rejected" || status === "deferred";
  // Save applies choices only for a confirmed match, so on an undecided pair
  // the buttons would promise a merge the save won't do. They stay visible —
  // still showing what confirming would take — but disabled until the match is
  // confirmed. The picks themselves survive every status flip (see
  // `toggleDecisionStatus`), so locking never discards a recorded choice.
  const locked = status === "undecided";

  // The keyboard's row, once Enter (or Tab) has brought it into the panel:
  // ↑/↓ and Home/End move it, 1/2/3 pick Main, Incoming or Both where the row
  // offers them, Escape goes back to the match list. Keyed by the row, not
  // its index, so a decision that re-sorts the rows keeps the place.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const bodyRows = useMemo(() => rows.filter((r) => !r.isGroupHeader), [rows]);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setActiveKey(null); }, [mainIndi, compareIndi]);
  useEffect(() => {
    if (!activeKey) return;
    panelRef.current
      ?.querySelector<HTMLElement>(`tr[data-row-key="${CSS.escape(activeKey)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeKey]);

  // Emit a full decision, carrying over the parts of it this panel doesn't touch
  // (event rejections, per-child picks) so a field edit never wipes them.
  function emit(patch: Partial<CandidateDecision>) {
    onChange({
      status,
      fields,
      ...(decision?.rejectedEvents?.length ? { rejectedEvents: decision.rejectedEvents } : {}),
      ...(takenChildren.size ? { takenChildren: [...takenChildren] } : {}),
      ...patch,
    });
  }

  function setField(key: string, choice: FieldChoice) {
    emit({ fields: { ...fields, [key]: choice } });
  }

  // Disabled controls swallow their own tooltip on some browsers (Safari), so
  // the "confirm first" hint rides on a wrapper span, which still gets hover.
  function lockable(buttons: ReactNode) {
    if (!locked) return buttons;
    return (
      <span className="choice-lock" title={t("compare.confirmFirst")}>
        {buttons}
      </span>
    );
  }

  function setTakenChild(childId: string, taken: boolean) {
    const next = new Set(takenChildren);
    if (taken) next.add(childId);
    else next.delete(childId);
    emit({ takenChildren: next.size ? [...next] : undefined });
  }

  /**
   * Per-pair emphasis and control for the children row. A child the main
   * family already lists agrees (kept, "="); a main-only child is kept; an
   * incoming-only child is opt-in — its own take/skip toggle drives whether it's
   * stitched in (recorded in `decision.takenChildren`).
   */
  function renderChildPair(pair: RelativePair) {
    const hasMain = !!pair.main?.text;
    const hasIncoming = !!pair.incoming?.text;
    const incId = pair.incoming?.id;
    const mainId = pair.main?.id;
    // A child this match added: the tick stays, and taking it back removes them.
    if (hasMain && mainId && incId && ownAdds.has(mainId) && takenChildren.has(incId)) {
      return {
        mainChosen: true,
        incomingChosen: true,
        choice: (
          <button className="choice take active" title={t("compare.childAdded.title")} onClick={() => setTakenChild(incId, false)}>
            {t("compare.childTaken.label")}
          </button>
        ),
      };
    }
    if (hasMain && mainId && addedMain.has(mainId)) {
      return { mainChosen: true, incomingChosen: true, choice: addedTag(mainId) };
    }
    // Added with another match (the other parent's), to a family of theirs.
    if (!hasMain && incId && !forceMain && pinned.has(incId)) {
      return { mainChosen: false, incomingChosen: true, choice: addedTag(pinned.get(incId)) };
    }
    if (!hasMain && incId && !forceMain && branchAddIds.has(incId)) {
      return { mainChosen: false, incomingChosen: true, choice: branchTag() };
    }
    if (hasMain) {
      const choiceNode = hasIncoming
        ? <span className="muted">=</span>
        : <span className="gm-main-tag">{t("compare.keepMain")}</span>;
      return { mainChosen: true, incomingChosen: false, choice: choiceNode };
    }
    // Incoming-only child.
    const taken = !forceMain && !!incId && takenChildren.has(incId);
    if (forceMain || !incId) {
      return { mainChosen: false, incomingChosen: false, choice: <span className="gm-main-tag">{t("compare.keepMain")}</span> };
    }
    const takeButton = (
      <button
        className={`choice take${taken ? " active" : ""}`}
        disabled={locked}
        title={locked ? undefined : taken ? t("compare.childTaken.title") : t("compare.takeChild.title")}
        onClick={() => setTakenChild(incId, !taken)}
      >
        {taken ? t("compare.childTaken.label") : t("compare.takeChild.label")}
      </button>
    );
    return {
      mainChosen: false,
      incomingChosen: taken,
      choice: <>{lockable(takeButton)}{taken && joinFlag(incId)}</>,
    };
  }

  /** The choices a row's buttons offer — the ones 1/2/3 may take. */
  function choicesOf(row: FieldRow): FieldChoice[] {
    if (forceMain || locked || row.taken || row.inPlace || row.relatives) return [];
    if (row.state === "conflict" && (row.key === "father" || row.key === "mother")) return [];
    if (row.state !== "conflict" && row.state !== "incoming-only") return [];
    return rowCanKeepBoth(row.key) ? CHOICES : CHOICES.filter((c) => c !== "both");
  }

  function onPanelKeyDown(e: React.KeyboardEvent) {
    if (isEditableTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    const idx = bodyRows.findIndex((r) => r.key === activeKey);
    if (handleListKey(e, {
      count: bodyRows.length,
      index: idx,
      setIndex: (i) => setActiveKey(bodyRows[i]?.key ?? null),
    })) { e.stopPropagation(); return; }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onLeave?.();
      return;
    }
    const row = bodyRows[idx];
    const n = ["1", "2", "3"].indexOf(e.key);
    if (!row || n < 0) return;
    const choice = CHOICES[n];
    if (!choicesOf(row).includes(choice)) return;
    e.preventDefault();
    e.stopPropagation();
    setField(row.key, choice);
  }

  function renderChoiceCell(row: FieldRow, choice: FieldChoice) {
    if (forceMain) return <span className="gm-main-tag">{t("compare.keepMain")}</span>;
    // The event this row belongs to was taken into the file by hand in Edit,
    // so the incoming value beside it is on screen for the record only.
    if (row.taken) {
      return <span className="gm-main-tag" title={t("compare.takenHint")}>{t("compare.taken")}</span>;
    }
    // The incoming address is part of the incoming place, with no line of its
    // own: it comes across with the place, and this row has nothing to take.
    if (row.inPlace) {
      return <span className="gm-main-tag" title={t("compare.inPlaceHint")}>{t("compare.inPlace")}</span>;
    }
    // Two files naming different fathers/mothers: the merge never replaces a
    // linked parent (the disagreement is kept and listed in the save report),
    // so offering Incoming/Both here would promise what apply refuses. An
    // incoming-only parent still gets the buttons — an empty slot is fillable.
    if (row.state === "conflict" && (row.key === "father" || row.key === "mother")) {
      return <span className="gm-main-tag" title={t("compare.parentConflict")}>{t("compare.keepMain")}</span>;
    }
    if (branchBrings(row)) return branchTag();
    if (row.state === "conflict" || row.state === "incoming-only") {
      // A single-cardinality field (sex, an event's date/place/…) can't hold
      // two values, so "Both" would just replace — don't offer a choice that
      // doesn't mean what it says.
      const offered = rowCanKeepBoth(row.key) ? CHOICES : CHOICES.filter((c) => c !== "both");
      const joined = choice !== "main" ? row.incomingRefs?.find((id) => id && joins.has(id)) : undefined;
      return <>{lockable(offered.map((c) => (
        <button
          key={c}
          className={`choice ${c}${choice === c ? " active" : ""}`}
          disabled={locked}
          title={locked ? undefined : choiceTitle(t, c)}
          onClick={() => setField(row.key, c)}
        >
          {choiceLabel(t, c)}
        </button>
      )))}{joinFlag(joined)}</>;
    }
    if (row.state === "agree") {
      const added = [...(row.mainRefs ?? []), ...(row.relatives ?? []).map((p) => p.main?.id)].find((id) => id && addedMain.has(id));
      // A parent or partner this match added: the tick stays, and taking it
      // back holds the row at main, which removes them.
      if (added && ownAdds.has(added) && row.relatives) {
        return (
          <button className="choice take active" title={t("compare.relativeAdded.title")} onClick={() => setField(row.key, "main")}>
            {t("compare.childTaken.label")}
          </button>
        );
      }
      return added ? addedTag(added) : <span className="muted">=</span>;
    }
    return <span className="gm-main-tag">{t("compare.keepMain")}</span>;
  }

  return (
    <div
      className="compare-panel"
      ref={panelRef}
      tabIndex={0}
      aria-label={t("compare.panelLabel")}
      onKeyDown={onPanelKeyDown}
      // Coming in with no row yet: start at the first.
      onFocus={(e) => { if (e.target === e.currentTarget && !activeKey) setActiveKey(bodyRows[0]?.key ?? null); }}
    >
      {hasMedia && (
        <div className="compare-media">
          <div className="compare-media-col">
            {mainIndi && (
              <PersonMedia
                raw={mainIndi.raw}
                records={mainDs.records}
                refCtx={{ dataset: mainDs, onNavigate: mainPerson.onNavigate }}
              />
            )}
          </div>
          <div className="compare-media-col">
            {compareIndi && (
              <PersonMedia
                raw={compareIndi.raw}
                records={compareDs.records}
                refCtx={{ dataset: compareDs, onNavigate: incomingPerson.onNavigate }}
              />
            )}
          </div>
        </div>
      )}
      <table className="compare">
        <thead>
          <tr className="compare-head">
            <th />
            <th className="compare-col compare-col-main">{t("tree.main")}</th>
            <th className="compare-col compare-col-incoming">
              {t("tree.incoming")}
              <ConsolidatedBadge compareDs={compareDs} id={candidate.compareId} />
            </th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (row.isGroupHeader) {
              const isEventHeader = !!row.isEventHeader;
              return (
                <tr key={row.key} className={isEventHeader ? "group-header-row event-header-row" : "group-header-row"}>
                  <td colSpan={4} className={isEventHeader ? "group-header-cell event-header-cell" : "group-header-cell"} title={row.labelTitle}>
                    <LinkedTags text={row.label} />
                  </td>
                </tr>
              );
            }

            const choice = forceMain ? "main" : fields[row.key] ?? defaultChoice(row);
            // A sources row can be link-icons-only (no actual SOUR citation on
            // either side yet) — still route it through the icon rendering below
            // rather than the plain-text branch, which would print the bare URL.
            const hasSources = !!(row.mainSources || row.incomingSources || row.mainLinkIcons || row.incomingLinkIcons);
            // Partners share one choice for the whole list, repeated on every
            // line inside the grid so a name beneath the first reads as covered.
            // Children instead get a per-child take/skip toggle (`renderPair`).
            return (
              <tr
                key={row.key}
                data-row-key={row.key}
                className={`field ${row.state}${isMajorDifference(row) ? " major" : ""}${row.key === activeKey ? " kbd-active" : ""}`}
              >
                {/* A relatives row compares the two lists as text, so a
                    relative's differing years colour it — but those years only
                    identify the person here; their own data merges from their
                    own match. Say so, or the colour reads as a difference this
                    row could resolve. */}
                <td className="f-label" title={row.relatives ? t("compare.relativesHint") : undefined}>
                  <LinkedTags text={row.displayLabel ?? row.label} />
                </td>
                {row.relatives ? (
                  <td className="f-rel" colSpan={3}>
                    <RelativeGrid
                      pairs={row.relatives}
                      mainChosen={choice !== "incoming"}
                      incomingChosen={choice !== "main" || branchBrings(row)}
                      mainPerson={mainPerson}
                      incomingPerson={incomingPerson}
                      mainBadges={mainBadges}
                      {...(row.perChildChoice
                        ? { renderPair: renderChildPair }
                        : { renderChoice: () => renderChoiceCell(row, choice) })}
                    />
                  </td>
                ) : hasSources ? (
                  <>
                    <td className={choice !== "incoming" ? "f-val gm-data chosen" : "f-val gm-data"}>
                      <SourceRefs t={t} mainSources={row.mainSources} />
                      {row.mainLinkIcons?.length ? <LinkIcons urls={row.mainLinkIcons} otherUrls={row.incomingLinkIcons} /> : null}
                    </td>
                    <td className={choice !== "main" ? "f-val gm-data chosen" : "f-val gm-data"}>
                      <SourceRefs t={t} mainSources={row.incomingSources} compareAgainst={row.mainSources} />
                      {row.incomingLinkIcons?.length ? <LinkIcons urls={row.incomingLinkIcons} otherUrls={row.mainLinkIcons} /> : null}
                    </td>
                  </>
                ) : (
                  <>
                    <td
                      className={choice !== "incoming" ? "f-val gm-data chosen" : "f-val gm-data"}
                      title={row.mainTitle}
                    >
                      <FieldValue
                        text={row.main}
                        links={row.mainLinks}
                        fsIds={row.key === "fsid"}
                        linkIcons={row.mainLinkIcons}
                        otherLinkIcons={row.incomingLinkIcons}
                        person={row.mainRefs ? { refs: row.mainRefs, ...mainPerson } : undefined}
                      />
                      <EventAges ages={row.mainAges} />
                    </td>
                    <td
                      className={choice !== "main" ? "f-val gm-data chosen" : "f-val gm-data"}
                      title={row.incomingTitle}
                    >
                      <FieldValue
                        text={row.incoming}
                        links={row.incomingLinks}
                        fsIds={row.key === "fsid"}
                        otherLinks={row.mainLinks}
                        linkIcons={row.incomingLinkIcons}
                        otherLinkIcons={row.mainLinkIcons}
                        person={row.incomingRefs ? { refs: row.incomingRefs, ...incomingPerson } : undefined}
                      />
                      <EventAges ages={row.incomingAges} />
                    </td>
                  </>
                )}
                {row.relatives ? null : <td className="f-choice">{renderChoiceCell(row, choice)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Age badges shown after an event's date value ("Show ages" setting) — the
 *  same muted "♂32 ♀28" / "62" chips the Edit view renders. */
function EventAges({ ages }: { ages?: { text: string; title: string }[] }) {
  if (!ages?.length) return null;
  return (
    <span className="edit-event-age compare-event-age gm-data">
      {ages.map((a, i) => (
        <span key={i} title={a.title}>{a.text}</span>
      ))}
    </span>
  );
}

function choiceLabel(t: Translate, c: FieldChoice): string {
  return t(`choice.${c}.label`);
}
function choiceTitle(t: Translate, c: FieldChoice): string {
  return t(`choice.${c}.title`);
}
