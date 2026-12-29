import { useFormatOverrides, useTargetFormat } from "./TargetFormatContext";
import { writeVersionOf } from "../normalize/formatOverrides";
import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { type RecordPatch, type PendingEditApply, applyRecordPatches, dropNoopPatches, noteChangePatches, snapshotRecords, patchesFromSnapshots } from "./historyTypes";
import { useTranslation } from "react-i18next";
import type { Dataset, Family, GedDate, GedNode, Individual } from "../gedcom/types";
import { lastChangedText } from "../gedcom/chanCrea";
import { familiesByMarriage } from "../gedcom/familySort";
import { coupleAgesDisplay, lifespanWithAge } from "../gedcom/age";
import { birthParentFamilies, isSameSexCouple } from "../gedcom/couple";
import { childrenByTag, cloneNode, firstChild, sameClone } from "../gedcom/node";
import { defaultStartId, primaryName } from "../match/relatives";
import { splitFullName } from "../gedcom/name";
import { AddPersonIcon } from "./icons/AddPersonIcon";
import { useNameOf, useSetSettings, useSettingsSlice } from "./SettingsContext";
import { useChartSettings, type ChartKind } from "./ChartSettingsContext";
import { BackButton } from "./BackButton";
import { MapIcon } from "./icons/MapIcon";
import { kinshipInfo, kinshipTooltip as kinshipTooltipText, lineageClass } from "../match/kinship";
import { decisionKey, decisionStatusByMainId, toggleDecisionStatus, type CandidateDecision, type FieldChoice, type MatchDecisionStatus } from "../review/types";
import type { MatchResult } from "../match/types";
import {
  addChild,
  addEventNode,
  addIndividual,
  addObjeToSource,
  addParent,
  addPartner,
  attachInlineMedia,
  attachSourceCitation,
  linkPageMedia,
  bumpSourceCacheVersion,
  connectExistingChild,
  connectExistingParent,
  connectExistingPartner,
  copyEventToFamily,
  copyEventToIndividual,
  removeMediaAt,
  reorderMedia,
  setCropRegion,
  setMediaInfo,
  mediaInfoOffered,
  detachChildFromFamily,
  detachSpouseRole,
  FAM_CHILD_ORDER,
  getMediaAndSourceCtx,
  getSourceLookup,
  EVENT_CHILD_ORDER,
  INDI_CHILD_ORDER,
  insertOrdered,
  noteCtx,
  preferredFsIdTag,
  rebuildFamily,
  rebuildIndividual,
  addAdditionalName,
  ensurePrimaryName,
  rebuildNoteReferrers,
  familyMembers,
  removeMediaLinkByUrl,
  removeSourceCitationAtIndex,
  sourceCitationNodes,
  sourceRecordEditFields,
  setMediaLinkUrl,
  setAdditionalName,
  setIndividualLinks,
  recordLinkTag,
  setMarriedName,
  setName,
  setSexFromGivenName,
  setNotes,
  setSex,
  updateSourceCitation,
  type EditSourceFields,
  type NewCitation,
  type SharedNoteChange,
  type SharedNoteCtx,
} from "../gedcom/edit";
import { childText, detectCitationPageStyle, findExistingSource, isPointer, resolveSourceCitation, sourceTitle, type CitationPageStyle, type CropRegion } from "../gedcom/source";
import { detectPageMediaStyle, smartCitationTarget } from "../tools/sourceReshape";
import { createStandaloneSource, pageObjeTitle } from "./edit/standaloneSource";
import { detectMediaMode } from "../gedcom/media";
import { useMediaFolder } from "./MediaFolderContext";
import { AddSourceDialog, type AddSourceResult } from "./AddSourceDialog";
import { AddMediaDialog } from "./AddMediaDialog";
import { nodeId } from "./edit/nodeId";
import { editFieldKeys } from "./edit/fieldKeys";
import { useStableHandler } from "./edit/useStableHandler";
import { useMergeOverlay } from "./edit/useMergeOverlay";
import { CardMergePreviewContext, useCardMergePreview } from "./edit/cardMergePreview";
import { buildFieldSuggestions } from "./edit/fieldSuggestions";
import { useDatasetDerivations } from "./DatasetDerivations";
import { CoordShareProvider, type CoordShare } from "./edit/CoordShareContext";
import { PlacePeopleProvider, usePlaceAddrUses, type PlacePeople } from "./edit/PlacePeopleContext";
import { PlaceLookupProvider, usePlaceLookupValue } from "./edit/PlaceLookupContext";
import { applyGeocodeByAddress, placeAddrKey } from "../tools/geocode";
import { nextSex, offeredEventGroups } from "./edit/editConstants";
import { KEY, KEY_STATUS, altShiftLabel, familyStepFor, isEditableTarget, isModalOpen, modLabel } from "../keyboard/shortcuts";
import { familyStepTarget } from "../gedcom/familyNav";
import type { Commit, FamilyCommit, MediaOwner, SourceDialogTarget, RemoveSourceOwner, CommitRemoveSource, OpenEditSource, OpenMediaLink } from "./edit/types";
import { FamilySection, NewUnionSection, ParentFamilyGroup, PendingFamilyGroup, type PickingSlot, type RelativeKind } from "./edit/FamilySections";
import type { PendingRelativeLink } from "../merge/materialize";
import { WiderFamilyPanel } from "./edit/WiderFamilyPanel";
import { RelativesIcon } from "./icons/RelativesIcon";
import { AssociatesPanel } from "./edit/AssociatesPanel";
import { AssocProvider, type AssocApi } from "./edit/AssocContext";
import { ResearchProvider } from "./edit/ResearchContext";
import { EventMediaProvider, type EventMediaApi } from "./edit/EventMediaContext";
import { ResearchSection } from "./edit/ResearchSection";
import { useResearchNotes } from "./edit/useResearchNotes";
import { addAssociation, moveAssociation, removeAssociation, setAssociationNotes, writeAssociation } from "../gedcom/edit";
import { deletePerson } from "./edit/deletePerson";
import { attachDroppedMedia } from "./edit/droppedMedia";
import { eventOrRecord, sharedMediaMutation, type EventAt } from "./edit/sharedMedia";
import { allowsChild } from "../tools/conformance/allows";
import { NameEditor } from "./edit/NameEditor";
import { StartPersonChip } from "./edit/StartPersonChip";
import { SexToggle } from "./edit/SexToggle";
import { PrivateToggle } from "./edit/PrivateToggle";
import { detectPrivacyStyle, isPrivateNode, privateFlagWritable, setPrivateFlag } from "../gedcom/private";
import { OtherNamesEditor } from "./edit/OtherNamesEditor";
import { EventAddRow } from "./edit/EventAddRow";
import { AddNoEventSelect, NoEventsRow } from "./edit/NoEventsRow";
import { addNegativeAssertion, NO_INDI_EVENT_TAGS, removeNegativeAssertion } from "../gedcom/negative";
import { ExternalIdChips, FsIdEditor } from "./edit/FsIdEditor";
import { TranslationChips } from "./edit/TranslationChips";
import { EventList } from "./edit/EventList";
import { CopyEventDialog, type CopyEventRequest } from "./edit/CopyEventDialog";
import { NotesEditor } from "./edit/NotesEditor";
import { setNotesCollapsed, useNotesCollapsed } from "./notesCollapse";
import { FoldNotesIcon } from "./icons/FoldNotesIcon";
import { personMapOf } from "./map/personMap";

/** The person's places map, in the shared Leaflet lazy chunk. */
const MiniPlaceMap = lazy(() => import("./map/MiniPlaceMap"));
import { harvestedLinksOf, LinksEditor } from "./edit/LinksEditor";
import { MediaLinkDialog } from "./MediaLinkDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { PersonMedia } from "./PersonMedia";
import { useMediaViewer, type MediaEditFields, type MediaRefContext } from "./MediaViewer";
import { collectMediaRefs, mediaNodeAt, mediaRefOnEvent, type MediaAddress, type MediaRef } from "../gedcom/media";
import { SINGLE_EVENT_TAGS } from "../gedcom/eventTags";
import { leftTarget, useDropHighlight } from "./useDropHighlight";
import { TrashIcon } from "./icons/TrashIcon";
import { SearchIcon } from "./icons/SearchIcon";
import { PersonSearch } from "./edit/PersonSearch";
import { copyHitRows, hitSourceFields } from "../online/copyFromHit";


interface Props {
  dataset: Dataset;
  fileName: string;
  /** Seeds the initial selection (the Merge-mode start person, if set). */
  startId?: string;
  /** Called to change (or clear) the start person. */
  changeStart: (id: string | undefined) => void;
  /** Called whenever the dataset is mutated so the parent can track which records changed. */
  onDirty: (type: "individual" | "family", id: string) => void;
  /** Settle the dirty state of every record an edit touched, from what each one
   *  holds now — for edits that can put a record back as they go (see
   *  `connectRelative`), where marking each touched record dirty would leave an
   *  unchanged one flagged as unsaved. */
  onRecordsSettled: (patches: RecordPatch[]) => void;
  /** Open the Charts hub on this person — at the last-used kind, or a specific
   *  one (the V/R shortcuts deep-link to a pedigree chart / the relationship). */
  onShowCharts: (id: string, kind?: ChartKind) => void;
  /** True when the main file records married surnames inline as `_MARNM`, so
   * the name editor offers a married-name field. */
  marriedNameTag?: boolean;
  /** Navigate to this person when it changes (used by the save dialog person links). */
  navigateToId?: string;
  /** Called once after `navigateToId` has been honoured, so the parent can reset
   *  it and re-request the same person again later (e.g. the "go start" icon). */
  onNavigated?: () => void;
  /** Open this person because the browser Back/Forward button landed on the
   *  history entry that stands for them — like `navigateToId`, but it rewinds
   *  Edit's own Back stack instead of stacking another step onto it. */
  historyToId?: string;
  /** Called once after `historyToId` has been honoured, so the parent can reset
   *  it and restore the same person again on a later Back press. */
  onHistoryNavigated?: () => void;
  /** Called whenever the currently-shown person changes, so the parent can
   * jump Merge to that same person's match candidate when switching modes
   * (tab click or the "m" shortcut), instead of leaving Merge on whatever it
   * had selected before. */
  onPersonChange?: (id: string, fromHistory?: boolean) => void;
  /** Whether anything of the app's own lies behind this view — an earlier
   *  person, the Tools tab they were opened from, the chart behind an overlay.
   *  False on the app's first step, where going back would leave the app. */
  canGoBack?: boolean;
  /** One step back through the pages, in the order they were visited: the
   *  browser's own Back, driven from Edit's Back button and ⌫ so both walk the
   *  one path rather than a person trail of Edit's own. */
  onGoBack?: () => void;
  /** Returns the compare id of the given person's best (highest-ranked) match
   * candidate, if any — lets the name row show Confirm/Reject/Defer buttons
   * for that pair without switching to Merge mode. */
  matchCompareIdFor?: (id: string) => string | undefined;
  /** Main ids in the same (filtered) order as Merge's own Left/Right/Prev/Next —
   * lets Edit's Left/Right step through that same match list. `undefined` when
   * there's no incoming file loaded, in which case Left/Right do nothing. */
  matchOrder?: string[];
  /** Merge decisions — used to preview incoming values for confirmed matches. */
  decisions?: Map<string, CandidateDecision>;
  /** The matcher's pairs — the save joins relatives by them, so the preview of
   *  links to existing people needs them too (see `previewRelativeLinks`). */
  matches?: MatchResult;
  /** Main ids with unsaved edits — relatives in that set show an "M" chip. */
  changedPersonIds: Set<string>;
  /** The incoming dataset — needed to resolve confirmed match incoming values. */
  compareDataset?: Dataset;
  /** Called when an extra merge event is dismissed — sets its fields to "main" in the decision.
   * Takes the decision's own map key (not necessarily the Merge tab's currently selected
   * candidate — Edit can be showing a different confirmed person, e.g. after navigating to a
   * spouse) so the caller updates the right entry instead of whichever candidate Merge last had selected. */
  onUpdateDecision?: (key: string, next: CandidateDecision) => void;
  /** Called with each edit's patches so the parent can push to the unified undo stack. */
  onPushEdit: (patches: RecordPatch[], navigateTo?: string, redoNavigateTo?: string) => void;
  /** Called after undo/redo patches are applied so the parent can update dirty tracking. */
  onPatchApplied?: (patches: RecordPatch[], direction: "undo" | "redo") => void;
  /** When non-null, apply these patches and then call onApplied. */
  pendingApply: PendingEditApply | null;
  /** Bumped when something outside Edit — a Tools pass — changed records in
   *  place: the rows re-read them, as they do after undo. */
  externalEditGen?: number;
  /** Called after pendingApply has been processed. */
  onApplied: () => void;
  /** A request to create a new, unattached person (the header button, the `N`
   * shortcut, the global search's create row). `nonce` increments per request —
   * each value is honoured exactly once — and `name` pre-fills the name from
   * whatever the user had already typed. */
  addPersonRequest?: { nonce: number; name?: string };
  /** False when Edit is mounted but hidden behind Merge mode — kept mounted
   * across mode switches so toggling modes with a large match list doesn't
   * re-render the whole tab from scratch. Gates the global keydown shortcut
   * so it doesn't fire while another mode is the one actually visible. */
  active: boolean;
}

/**
 * The no-confirmed-match merge preview — one frozen instance, so the merge
 * props handed to the memoized sections keep a stable identity across `tick`
 * re-renders while no merge is active (the common case). A fresh object per
 * render would bust their `React.memo` prop equality on every keystroke-commit.
 */

/** The preferences this view reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). Edit is the
 *  largest tree in the app and stays mounted behind Merge and every modal, so
 *  re-rendering it for a preference it never reads is pure waste. */
const SETTINGS_KEYS = ["order", "showAge", "showEditMap", "showKinship", "quickEventTags", "marriedNameFromPartner", "widerFamily"] as const;

/** Edit mode's person view: parents on top, the selected person in the
 * center, partners + children on the bottom. The center panel is editable;
 * relatives navigate on click. */
export function EditView({ dataset, fileName, startId, changeStart, onDirty, onRecordsSettled, onShowCharts, marriedNameTag, navigateToId, onNavigated, historyToId, onHistoryNavigated, onPersonChange, canGoBack, onGoBack, matchCompareIdFor, matchOrder, decisions, matches, changedPersonIds, compareDataset, onUpdateDecision, onPushEdit, onPatchApplied, pendingApply, onApplied, externalEditGen, addPersonRequest, active }: Props) {
  const { t } = useTranslation();
  const formatName = useNameOf();
  const settings = useSettingsSlice(SETTINGS_KEYS);
  const formatOverrides = useFormatOverrides();
  // The event menus offer what the target format allows (see offersEventTag).
  const { eventOffer, target: formatTarget } = useTargetFormat();
  const setSettings = useSetSettings();
  // Last-used chart kind — the V shortcut reopens it (falling back to the tree
  // when the relationship diagram was last, since V means a pedigree chart).
  const { settings: chartSettings } = useChartSettings();
  const [selectedId, setSelectedId] = useState<string | undefined>(
    // Guard against a stale start person (id not in this dataset) so we land on a
    // real individual rather than a dead id that renders the empty state.
    () =>
      (startId && dataset.individuals.has(startId) ? startId : undefined) ??
      defaultStartId(dataset) ??
      dataset.individuals.keys().next().value,
  );
  const [history, setHistory] = useState<string[]>([]);
  /** The person a Back/Forward press is bringing back, until the change is
   *  reported (see navigateFromHistory). */
  const fromHistoryRef = useRef<string | undefined>(undefined);
  // Bumped after every edit to force a re-render — the dataset is mutated
  // in place, so React has no other signal that `person` changed.
  const [tick, setTick] = useState(0);
  /** Where the keyboard should land when the next person is opened: on their
   *  name, or — when the name was written in full from the text the user typed
   *  into the picker — straight on the birth date, the field that is filled
   *  next and a dozen buttons away in the tab order. */
  const focusNextField = useRef<"name" | "birth" | null>(null);
  // Per-person snapshot of notes at the last clean/saved state, so newly added
  // or edited notes can render bold. Refreshed whenever the person has no unsaved
  // edits (freshly opened or just saved); preserved once it's being edited.
  const noteBaselineRef = useRef(new Map<string, string[]>());
  // Whether the user has clicked "+ Add note" for the current person.
  const [notesAdded, setNotesAdded] = useState(false);
  /** The "search elsewhere" rail, in the Relatives rail's place; stays open from person to person. */
  const [searchOpen, setSearchOpen] = useState(false);
  const notesFold = useNotesCollapsed();
  const widerOpen = settings.widerFamily.open && !searchOpen;
  // Whether the user has clicked "+ FamilySearch ID" for the current person.
  const [fsIdAdded, setFsIdAdded] = useState(false);
  // Trigger counters to add a note to a specific family (keyed by family ID).
  const [famNoteAdd, setFamNoteAdd] = useState<Record<string, number>>({});
  const [pickingSlot, setPickingSlot] = useState<PickingSlot>(null);
  // Incremented on every undo/redo so components with local state re-mount and
  // pick up the restored GEDCOM data rather than showing stale values.
  const [undoVersion, setUndoVersion] = useState(0);
  // Tracks which family-event row should auto-focus its date field on mount.
  const [pendingFocusFamEventKey, setPendingFocusFamEventKey] = useState<string | null>(null);
  useEffect(() => { if (pendingFocusFamEventKey) setPendingFocusFamEventKey(null); }, [pendingFocusFamEventKey]);
  // Tracks which individual-event row should auto-focus its date field on mount.
  const [pendingFocusEventNodeId, setPendingFocusEventNodeId] = useState<number | null>(null);
  // Bumped by ⌥⇧D pressed outside any event row: the first event's + Detail
  // menu opens, as the row's own would have for the row the keyboard is in.
  const [detailMenuNonce, setDetailMenuNonce] = useState(0);
  useEffect(() => { if (pendingFocusEventNodeId !== null) setPendingFocusEventNodeId(null); }, [pendingFocusEventNodeId]);
  const [pendingConfirm, setPendingConfirm] = useState<{ message: string; confirmLabel: string; action: () => void; danger?: boolean } | null>(null);
  // The event whose "Copy event to…" picker is open (null = closed).
  const [copyEventRequest, setCopyEventRequest] = useState<CopyEventRequest | null>(null);

  // ── Undo / Redo (applied here; stack lives in App.tsx) ───────────────────

  function applyEditPatches(patches: RecordPatch[], direction: "undo" | "redo") {
    // Shared NOTE records restored: referrers' editors must re-read them.
    if (applyRecordPatches(dataset, patches, direction)) noteGenRef.current++;
  }

  // Apply patches queued by the parent (triggered by unified undo/redo).
  // Frame 1: navigate to the affected person so the user sees them first.
  // Frame 2 (RAF): apply the patches so the change is visible on the right person.
  useEffect(() => {
    if (!pendingApply) return;
    const navId = pendingApply.direction === "undo" ? pendingApply.navigateTo : pendingApply.redoNavigateTo;
    // Always reset local UI state on undo/redo so stale values don't linger.
    setNotesAdded(false);
    setFsIdAdded(false);
    setFamNoteAdd({});
    if (navId !== undefined) {
      setSelectedId(navId);
    }
    const patches = pendingApply.patches;
    const direction = pendingApply.direction;
    onApplied();
    // Apply exactly once: normally on the next frame (so the navigation above
    // paints first), but synchronously from the cleanup when the effect re-runs
    // before that frame fires — the entry is already popped off the undo stack,
    // so skipping the apply would silently desync the dataset from the history.
    // (applyEditPatches and onPatchApplied are idempotent, so StrictMode's
    // setup/cleanup/setup double-run applying twice is harmless.)
    let applied = false;
    const apply = () => {
      if (applied) return;
      applied = true;
      applyEditPatches(patches, direction);
      setTick((v) => v + 1);
      setUndoVersion((v) => v + 1);
      onPatchApplied?.(patches, direction);
    };
    const raf = requestAnimationFrame(apply);
    return () => {
      cancelAnimationFrame(raf);
      apply();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingApply]);

  // A Tools pass changed records under the mounted view (a health-check fix,
  // a batch action): the rows' local field state is stale, so they re-mount
  // and re-read the dataset exactly as they do after undo/redo.
  const externalGenRef = useRef(externalEditGen);
  useEffect(() => {
    if (externalGenRef.current === externalEditGen) return;
    externalGenRef.current = externalEditGen;
    noteGenRef.current++;
    setTick((v) => v + 1);
    setUndoVersion((v) => v + 1);
  }, [externalEditGen]);
  // ─────────────────────────────────────────────────────────────────────────

  const person = selectedId ? dataset.individuals.get(selectedId) : undefined;

  // The current person's own best match candidate (if any) — lets the name
  // row offer Confirm/Reject/Defer directly, without switching to Merge mode,
  // and lets the same C/R/D shortcuts Merge mode uses work here too.
  const matchCompareId = person ? matchCompareIdFor?.(person.id) : undefined;
  const matchDecKey = person && matchCompareId ? decisionKey("individual", person.id, matchCompareId) : undefined;
  const matchDecision = matchDecKey ? decisions?.get(matchDecKey) : undefined;
  const matchStatus = matchDecision?.status ?? "undecided";

  function toggleMatchStatus(next: MatchDecisionStatus) {
    if (!matchDecKey || !onUpdateDecision) return;
    onUpdateDecision(matchDecKey, toggleDecisionStatus(matchDecision, next));
  }

  // Identity-stable across renders (latest-ref wrappers), so the memoized
  // sections and event list they're passed to can skip re-rendering on ticks
  // that didn't change their data.
  const navigate = useStableHandler((id: string) => {
    if (!id || id === selectedId) return;
    if (selectedId) setHistory((h) => [...h, selectedId]);
    setNotesAdded(false);
    setFsIdAdded(false);
    setPickingSlot(null);
    setSelectedId(id);
  });

  /** Open a person the browser Back/Forward button landed on. Same as
   *  `navigate`, except the stack behind Edit's own Back button is rewound to
   *  that person when they are on it, so the two buttons keep walking one path
   *  rather than each undoing the other. */
  const navigateFromHistory = useStableHandler((id: string) => {
    if (!id || id === selectedId) return;
    // Told to the parent with the change itself: a person the app arrived at by
    // following history is not a step to be recorded as one. Set only once the
    // change is certain, and consumed by the effect that reports it, so it can
    // never be left standing over a later navigation of the reader's own.
    fromHistoryRef.current = id;
    setHistory((h) => {
      const i = h.lastIndexOf(id);
      if (i >= 0) return h.slice(0, i);
      return selectedId ? [...h, selectedId] : h;
    });
    setNotesAdded(false);
    setFsIdAdded(false);
    setPickingSlot(null);
    setSelectedId(id);
  });

  /**
   * Back out of this person — one step back through the pages, in the order
   * they were visited, which is the browser's own history (see `goBackPage`).
   *
   * Edit used to walk a trail of its own here, of people and nothing else: a
   * person opened from a Tools list stepped back to whoever Edit had been
   * showing before, while the list the reader had actually come from was one
   * browser step away and no button in the view could reach it. The people are
   * still walked — each is a history entry of its own — and the trail below
   * stays as the record of who was opened from whom, which is what the popstate
   * restore rewinds and what positions the family steps.
   *
   * A person since deleted is skipped by the restore itself, which knows what
   * the dataset still holds.
   */
  const goBack = useStableHandler(() => onGoBack?.());

  // V (tree) shortcut, Left/Right record navigation, Up/Down scrolling, and C/R/D
  // decision shortcuts (mirroring Merge mode's). Kept as a ref-fed closure
  // (rather than effect deps) so the listener doesn't need to be torn down
  // and re-added on every render/edit.
  const chartKind = chartSettings.kind;
  // `cameFrom` — the person this one was opened from — positions the partner
  // step (see familyStepTarget), so ⌥⇧→ tours the unions instead of bouncing
  // between the same two spouses.
  const cameFrom = history[history.length - 1];
  const shortcutRef = useRef({ selectedId, onShowCharts, chartKind, startId, matchOrder, navigate, goBack, matchDecKey, toggleMatchStatus, dataset, cameFrom });
  shortcutRef.current = { selectedId, onShowCharts, chartKind, startId, matchOrder, navigate, goBack, matchDecKey, toggleMatchStatus, dataset, cameFrom };
  // Quick-add events (⌥⇧1–9). Fed from below
  // (the handler is defined after `commit`), read through the ref at event
  // time like shortcutRef.
  const quickAddRef = useRef<{ tags: string[]; add: (tag: string) => void; openMenu: () => void }>({
    tags: [],
    add: () => {},
    openMenu: () => {},
  });
  /** The person-level actions ⌥⇧ letters reach, read at event time. */
  const editActionRef = useRef<Record<string, () => void>>({});
  // The scrollable person panel — Up/Down scroll this instead of navigating
  // when it actually has overflow to scroll.
  const editBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      // ⌥ + arrows walk the family, along the axes of the layout around the
      // person: ⌥↑ a parent, ⌥↓ a child, ⌥←/→ the siblings either side, and
      // Shift takes the other one on that axis (the mother, the youngest child,
      // a partner). Unlike the ⌥⇧ edit actions below these stay out of a field
      // being typed in, where ⌥←/→ is the system's own move-by-word.
      // preventDefault also keeps Alt+←/→ from being the browser's
      // Back/Forward on Windows and Linux.
      if (e.altKey && !e.metaKey && !e.ctrlKey && !isModalOpen() && !isEditableTarget(e.target) && !e.defaultPrevented) {
        const step = familyStepFor(e.key, e.shiftKey);
        if (step) {
          const { selectedId: id, dataset: ds, cameFrom: from, navigate: nav } = shortcutRef.current;
          e.preventDefault();
          const target = id && familyStepTarget(ds, id, step, from);
          if (target) nav(target);
          return;
        }
      }
      // ⌥⇧ — the one family of edit shortcuts that fires even while typing in a
      // field, so a record can be filled in without the keyboard leaving it.
      //
      // ⌥⇧ and not ⌥ alone: Windows and Linux browsers claim ⌥E (Chrome's menu,
      // Firefox's Edit) and ⌥S (Firefox's History) as menu accelerators, which a
      // page cannot take back. Not ⌃⌥ either — that is AltGr, which types € and
      // the diacritics on a Slovenian layout — nor ⌃⇧, where N, P, M and T are
      // the browser's own. Matched on e.code because with Option held e.key is
      // whatever the layout composes (å, π, ™); the ctrlKey guard keeps AltGr
      // typing its characters. The field being typed in commits itself when the
      // action moves focus.
      //
      // A key already answered by the event row the keyboard is in (its own note
      // and source) arrives here handled — see EventFieldsRow.
      if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && !isModalOpen() && !e.defaultPrevented) {
        const id = shortcutRef.current.selectedId;
        if (!id) return;
        if (/^Digit[1-9]$/.test(e.code)) {
          // 0 had opened the "+ Add event" menu; E does that, and says so.
          const { tags, add } = quickAddRef.current;
          const tag = tags[Number(e.code.slice(-1)) - 1];
          if (tag) { e.preventDefault(); add(tag); }
          return;
        }
        const action = editActionRef.current[e.code];
        if (action) { e.preventDefault(); action(); }
        return;
      }
      if (isEditableTarget(e.target) || isModalOpen()) return;
      // Already answered where it was pressed — a menu's arrows, a control's
      // own keys. The view behind must not act on it a second time.
      if (e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const { selectedId: id, onShowCharts: showCharts, chartKind: kind, startId: hId, matchOrder: order, navigate: nav, matchDecKey: decKey, toggleMatchStatus: toggle } = shortcutRef.current;
      const key = e.key.toLowerCase();
      if (key === KEY.tree) {
        // A pedigree chart (the last one used) — never the relationship diagram,
        // which has its own key below.
        if (id) { e.preventDefault(); showCharts(id, kind === "relationship" ? "tree" : kind); }
        return;
      }
      if (key === KEY.relationship) {
        if (id) { e.preventDefault(); showCharts(id, "relationship"); }
        return;
      }
      // P / L / G: the fan, the timeline, the map.
      const lettered = key === KEY.fan ? "fan" : key === KEY.timeline ? "timeline" : key === KEY.map ? "map" : undefined;
      if (lettered) {
        if (id) { e.preventDefault(); showCharts(id, lettered); }
        return;
      }
      if (key === KEY.home) {
        if (hId) { e.preventDefault(); nav(hId); }
        return;
      }
      const statusHit = KEY_STATUS[key];
      if (statusHit) {
        if (decKey) { e.preventDefault(); toggle(statusHit); }
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        // Previous/next person in the same (filtered) match list Merge's own
        // Left/Right use — does nothing without an incoming file loaded, or
        // when the current person isn't itself a match candidate.
        if (!order || !id) return;
        const idx = order.indexOf(id);
        if (idx === -1) return;
        const nextIdx = e.key === "ArrowLeft" ? idx - 1 : idx + 1;
        if (nextIdx < 0 || nextIdx >= order.length) return;
        e.preventDefault();
        nav(order[nextIdx]);
        return;
      }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const el = editBodyRef.current;
        if (!el || el.scrollHeight <= el.clientHeight) return;
        e.preventDefault();
        // A held key repeats faster than a smooth scroll runs, and each new one
        // restarts the animation from its slow start — so repeats jump.
        el.scrollBy({ top: e.key === "ArrowDown" ? 96 : -96, behavior: e.repeat ? "auto" : "smooth" });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  useEffect(() => {
    if (navigateToId) {
      navigate(navigateToId);
      onNavigated?.();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigateToId]);

  useEffect(() => {
    if (historyToId) {
      navigateFromHistory(historyToId);
      onHistoryNavigated?.();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyToId]);

  useEffect(() => {
    if (selectedId) onPersonChange?.(selectedId, fromHistoryRef.current === selectedId);
    fromHistoryRef.current = undefined;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // ── Merge overlay (confirmed match projected onto this person) ───────────
  const {
    mergeHighlight, mergeIncomingLinks, mergeIncomingSources, mergeIncomingPageImages,
    mainMergeKeyBases, mainMergeCompareKeys, mainMergeSortKeys,
    extraMergeEvents, familyMergeKeyBases: familyKeyBaseById,
    mergeGen, resolvedSessionFields, materializedEventIds, markMaterializedEvent,
    rejectIncomingEvent, materializeMergeEventSources, dismissExtraEvent, mergeAdditionalNames, takeMergeField, skipMergeField,
    mergePersonPreview: mergePreview, mergeFamilyPreviews, mergeFamilyEventInstances, pendingRelativeLinks,
    resolveMergeFields, markFamilyTagRetagged,
  } = useMergeOverlay({ person, selectedId, dataset, compareDataset, decisions, matches, onUpdateDecision, formatOverrides: formatOverrides, tick, t });
  /** Take a previewed incoming row (`key`) into the person's record now, in one
   *  step with `then`; `mergeActions` pairs that with leaving it out. */
  const takePersonField = (key: string, then?: (indi: Individual) => void) => {
    const patches: RecordPatch[] = [];
    commit((indi) => {
      patches.push(...takeMergeField(indi.raw, key));
      then?.(indi);
    }, patches);
  };
  const mergeActions = (key: string) => ({ onTake: () => takePersonField(key), onSkip: () => skipMergeField(key) });
  /** The save's links to existing people, by the family they land in: a main
   *  family's id, or the dry run's id of a family the save makes. Grouped once
   *  so the memoized family groups get stable arrays. */
  const pendingByFam = useMemo(() => {
    const byFam = new Map<string, PendingRelativeLink[]>();
    for (const link of pendingRelativeLinks) byFam.set(link.famId, [...(byFam.get(link.famId) ?? []), link]);
    return byFam;
  }, [pendingRelativeLinks]);
  const pendingNewParents = useMemo(
    () => pendingRelativeLinks.filter((l) => l.newFamily && (l.role === "father" || l.role === "mother")),
    [pendingRelativeLinks],
  );
  const pendingNewFamilies = useMemo(
    () => [...pendingByFam.values()].filter((links) => links[0].newFamily && links.some((l) => l.role === "partner" || l.role === "child")),
    [pendingByFam],
  );

  const { folderName, canReferenceFiles, resolveDroppedHandle, openFolder, importFile } = useMediaFolder();
  const { openPerson } = useMediaViewer();
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  // The version new lines are written in: the strict target's, else the file's.
  const writeVersion = writeVersionOf(formatOverrides);
  // Follow the main's photo house-style (inline OBJE/FILE vs. shared top-level
  // OBJE + pointer); ties / no photos fall back to shared, and 7.0 has only
  // shared records.
  const mediaMode = useMemo(() => detectMediaMode(dataset.records, writeVersion), [dataset.records, writeVersion]);
  // The file's privacy-marker dialect (PRIV / _PRIV / RESN) — the person and
  // family lock toggles write markers in the file's own style, unless the
  // Settings → GEDCOM override picks one explicitly.
  const privacyStyle = useMemo(
    () => formatOverrides.privacy ?? detectPrivacyStyle(dataset.records),
    [dataset.records, formatOverrides.privacy],
  );
  // Which FamilySearch-id tag a newly added id gets — the file's own dialect.
  const fsIdTag = useMemo(() => preferredFsIdTag(dataset, formatOverrides), [dataset, formatOverrides]);
  // A media file dragged over the person panel (see useDropHighlight).
  const [mediaDrop, setMediaDrop] = useDropHighlight<true>();
  const mediaDragOver = mediaDrop !== null;

  /** After a commit whose note ctx touched shared NOTE records: refresh every
   *  other referrer's stale projection and remount the note editors. */
  function afterNoteChanges(changes: SharedNoteChange[], skipId: string) {
    if (!changes.length) return;
    rebuildNoteReferrers(dataset, changes, skipId);
    noteGenRef.current++;
  }

  /** {@link commit} against a given person — the one on screen, or one an
   *  asynchronous action (a dropped photo's import) was started on. */
  const commitTo = useStableHandler((target: Individual, mutate: (indi: Individual, noteCtx: SharedNoteCtx) => void, extraPatches?: RecordPatch[]) => {
    const before = cloneNode(target.raw);
    const notes = noteCtx(dataset.records, writeVersion, privacyStyle);
    mutate(target, notes);
    const after = cloneNode(target.raw);
    const extra = [...(extraPatches ?? []), ...noteChangePatches(notes.changes, { kind: "individual", id: target.id })];
    if (JSON.stringify(before) === JSON.stringify(after) && !extra.length) return;
    rebuildIndividual(dataset, target);
    onPushEdit([{ type: "individual", id: target.id, before, after }, ...extra], target === person ? selectedId : target.id);
    onDirty("individual", target.id);
    afterNoteChanges(notes.changes, target.id);
    setTick((v) => v + 1);
  });
  /** The person {@link commit} writes to instead of the one on screen, while
   *  an Add source that waited for its page lookup lands where it was opened —
   *  its event targets carry `commit` closures, not the person. */
  const commitOwner = useRef<Individual | undefined>(undefined);
  const commit: Commit = useStableHandler((mutate: (indi: Individual, noteCtx: SharedNoteCtx) => void, extraPatches?: RecordPatch[]) => {
    const target = commitOwner.current ?? person;
    if (target) commitTo(target, mutate, extraPatches);
  });

  // Add an event to the selected person and focus its lead input — the "+ Add
  // event" menu, the quick-add buttons and the digit shortcuts all land here.
  // Single-instance events never duplicate: Birth's row always exists (possibly
  // empty) and is focused; an existing Death/Burial row is focused instead of
  // a second one being written.
  const [birtFocusNonce, setBirtFocusNonce] = useState(0);
  const [rowFocus, setRowFocus] = useState<{ nodeId: number; nonce: number } | null>(null);
  const [addEventMenuNonce, setAddEventMenuNonce] = useState(0);
  /** Bumped by ⌥⇧A: adds an alternative name and opens it for editing. */
  const [addNameNonce, setAddNameNonce] = useState(0);
  const addIndividualEvent = useStableHandler((tag: string) => {
    if (!person) return;
    if (tag === "BIRT") {
      setBirtFocusNonce((n) => n + 1);
      return;
    }
    if (SINGLE_EVENT_TAGS.has(tag)) {
      const existing = childrenByTag(person.raw, tag);
      if (existing.length) {
        setRowFocus((prev) => ({ nodeId: nodeId(existing[existing.length - 1]), nonce: (prev?.nonce ?? 0) + 1 }));
        return;
      }
    }
    commit((indi) => addEventNode(indi, tag));
    // addEventNode inserts as the last child with this tag, so find it now.
    const sameTag = childrenByTag(person.raw, tag);
    if (sameTag.length) setPendingFocusEventNodeId(nodeId(sameTag[sameTag.length - 1]));
  });
  quickAddRef.current = {
    tags: settings.quickEventTags,
    add: addIndividualEvent,
    openMenu: () => setAddEventMenuNonce((n) => n + 1),
  };
  /** The spouse family the keyboard is in, if it is in one. */
  function famAtCursor(): Family | undefined {
    const el = (document.activeElement as HTMLElement | null)?.closest?.("[data-fam-id]");
    const id = el?.getAttribute("data-fam-id");
    return id ? spouseFamilies.find((f) => f.id === id) : undefined;
  }

  /**
   * Open the picker for the first empty slot of this kind — what clicking the
   * "+ Add …" placeholder does. A parent goes in a parent family, one being
   * created when the person has none. A partner or a child goes in a spouse
   * family: the one the keyboard is in, else the only one there is. With
   * several families and the keyboard in none of them there is no answer to
   * "which family", so nothing happens — except for a partner when every
   * family already names one: then the picker opens in the new-union block
   * after the last family, starting another family.
   */
  function openRelativeSlot(kind: "father" | "mother" | "partner" | "child") {
    if (kind === "father" || kind === "mother") {
      const held = (f: Family) => (kind === "father" ? f.husband : f.wife);
      const fam = parentFamilies.find((f) => !held(f));
      if (!fam && parentFamilies.length) return; // every parent family names one
      setPickingSlot({ kind, fam });
      return;
    }
    if (!person) return;
    const personId = person.id;
    const cursorFam = famAtCursor();
    const partnerless = (f: Family) => !(f.husband === personId ? f.wife : f.husband);
    if (kind === "partner") {
      const fam = cursorFam && partnerless(cursorFam) ? cursorFam : spouseFamilies.find(partnerless);
      setPickingSlot({ kind, fam }); // no partnerless family → a new union
      return;
    }
    const fam = cursorFam ?? (spouseFamilies.length <= 1 ? spouseFamilies[0] : undefined);
    if (!fam && spouseFamilies.length) return; // several families, none chosen
    setPickingSlot({ kind, fam });
  }

  // ⌥⇧ letters, by physical key. Note and Source are the person's here; inside
  // an event row that row answers them first, for the event (EventFieldsRow).
  editActionRef.current = {
    KeyE: () => setAddEventMenuNonce((n) => n + 1),
    KeyN: () => setNotesAdded(true),
    KeyD: () => setDetailMenuNonce((n) => n + 1),
    KeyA: () => setAddNameNonce((n) => n + 1),
    KeyS: () => setSourceDialogTarget({ kind: "individual" }),
    // Media is I for image and privacy L for the lock it shows: M and P belong
    // to Mother and Partner, which are named far more often than either.
    KeyI: () => handleAddMedia({ kind: "individual" }),
    KeyL: () =>
      commit((indi) => setPrivateFlag(indi.raw, !indi.private, privacyStyle, writeVersion)),
    // X cycles ♂ → ♀ → ?, so the sex of a child just added is set without the
    // picker: three values put the one wanted at most two presses away, and no
    // letter has to stand for a sex name (M and F are Mother and Father here).
    KeyX: () => commit((indi) => setSex(indi, nextSex(indi.sex), writeVersion)),
    // Back through the person history where bare ⌫ cannot go: inside a field,
    // where Backspace deletes what you typed. An event added from a shortcut
    // and left empty (a death with no date) is left this way, without the trip
    // out of the field first.
    Backspace: goBack,
    KeyF: () => openRelativeSlot("father"),
    KeyM: () => openRelativeSlot("mother"),
    KeyP: () => openRelativeSlot("partner"),
    KeyC: () => openRelativeSlot("child"),
  };

  const commitFamily: FamilyCommit = useStableHandler((given: Family, mutate: (fam: Family, noteCtx: SharedNoteCtx) => void, extraPatches?: RecordPatch[]) => {
    // The family as the file holds it now: a caller that waited (an Add source
    // for its page lookup) may hold one an undo or a save has since replaced.
    const fam = dataset.families.get(given.id) ?? given;
    const before = cloneNode(fam.raw);
    const notes = noteCtx(dataset.records, writeVersion, privacyStyle);
    mutate(fam, notes);
    const after = cloneNode(fam.raw);
    const extra = [...(extraPatches ?? []), ...noteChangePatches(notes.changes, { kind: "family", id: fam.id })];
    if (JSON.stringify(before) === JSON.stringify(after) && !extra.length) return;
    rebuildFamily(dataset, fam);
    onPushEdit([{ type: "family", id: fam.id, before, after }, ...extra], selectedId);
    onDirty("family", fam.id);
    afterNoteChanges(notes.changes, fam.id);
    setTick((v) => v + 1);
  });

  /**
   * Bumped on structural edits (relative added/connected/detached, person
   * deleted) — the memoized parent/family sections fold it into their props so
   * their kinship badges recompute even when their own family object didn't
   * change (the kinship path to the start person can run anywhere in the
   * graph). Undo/redo is covered by `undoVersion`.
   */
  const relationsGenRef = useRef(0);
  /**
   * Bumped when a shared top-level `SOUR`/`OBJE` record is edited or pruned in
   * place — the media trays key on it (plus the owner's identity) so they
   * remount and re-read shared-record metadata that changed via *another*
   * owner's edit. Replaces keying every tray on the global `tick`, which
   * remounted (and re-resolved blobs for) every tray on every keystroke-commit.
   */
  const mediaGenRef = useRef(0);
  /**
   * Bumped when a shared top-level `NOTE` record is edited or removed — the
   * note editors key on it so a referrer's chips remount and re-read text
   * that changed via *another* owner's edit (the shared-note counterpart of
   * `mediaGenRef`).
   */
  const noteGenRef = useRef(0);

  // ── Media (OBJE) ──────────────────────────────────────────────────────────

  /** Pop a benign (non-destructive) acknowledgement dialog. */
  function infoDialog(message: string) {
    setPendingConfirm({ message, confirmLabel: t("confirm.ok"), danger: false, action: () => {} });
  }

  const ownerRaw = (owner: MediaOwner): GedNode | undefined =>
    owner.kind === "individual" ? person?.raw : owner.fam.raw;

  /** Route a raw-record mutation through the owner's commit helper. The note
   *  context comes along for mutations that touch notes (shared ones have to be
   *  resolved against the whole file); the rest ignore it. `indi` names the
   *  person for an individual owner when it is not the one on screen. */
  function ownerCommit(
    owner: MediaOwner,
    mutate: (raw: GedNode, notes: SharedNoteCtx) => void,
    extraPatches?: RecordPatch[],
    indi?: Individual,
  ) {
    if (owner.kind === "individual") {
      if (indi) commitTo(indi, (i, notes) => mutate(i.raw, notes), extraPatches);
      else commit((i, notes) => mutate(i.raw, notes), extraPatches);
    }
    else commitFamily(owner.fam, (f, notes) => mutate(f.raw, notes), extraPatches);
  }

  /** Commit an association edit against whichever record owns it — the person
   *  for an individual or their event, the family for a marriage. */
  const commitAssoc = useStableHandler((ownerId: string, mutate: (notes: SharedNoteCtx) => void) => {
    const fam = dataset.families.get(ownerId);
    ownerCommit(fam ? { kind: "family", fam } : { kind: "individual" }, (_raw, notes) => mutate(notes));
  });
  // One object for as long as the dataset stands. A fresh one on every render
  // re-rendered every event row and family section that reads this context —
  // on each tick, each worker message — however carefully their own props
  // were kept stable.
  const assocApi = useMemo<AssocApi>(() => ({
    dataset,
    version: writeVersion,
    navigate,
    add: (ownerId, container, spec) => commitAssoc(ownerId, () => addAssociation(container, spec, writeVersion)),
    update: (ownerId, node, spec) => commitAssoc(ownerId, () => writeAssociation(node, spec, writeVersion)),
    notes: (ownerId, node, refs) => commitAssoc(ownerId, (ctx) => setAssociationNotes(ctx, node, refs)),
    remove: (ownerId, container, node) => commitAssoc(ownerId, () => removeAssociation(container, node)),
    move: (ownerId, from, to, node) => commitAssoc(ownerId, () => moveAssociation(from, to, node)),
  }), [dataset, writeVersion, navigate, commitAssoc]);

  // The research notes filed under this person, and their dialog.
  const research = useResearchNotes({
    dataset,
    person,
    selectedId,
    gen: `${undoVersion}:${externalEditGen ?? 0}`,
    onPushEdit,
    onDirty,
    refresh: () => setTick((v) => v + 1),
    navigate,
    t,
  });

  /** Attach a photo by folder-relative path, following the main's media mode:
   *  an inline OBJE/FILE block, or a pointer to a shared top-level OBJE. In
   *  shared mode an `existingXref` (or a record with the same file) is reused,
   *  else a new top-level OBJE is created and captured as a record patch.
   *  `indi`: see {@link ownerCommit}. `at` hangs the photo on one of the
   *  owner's events instead of the record itself. */
  function addMediaTo(owner: MediaOwner, file: string, existingXref?: string, indi?: Individual, at?: EventAt) {
    if (mediaMode === "inline") {
      ownerCommit(owner, (raw) => {
        const container = eventOrRecord(raw, at);
        if (container) attachInlineMedia(container, file);
      }, undefined, indi);
      return;
    }
    const extraPatches: RecordPatch[] = [];
    ownerCommit(owner, sharedMediaMutation(dataset.records, file, writeVersion, existingXref, extraPatches, at), extraPatches, indi);
  }

  /** Edit a photo's metadata (title/date/place/description). An inline OBJE is
   *  edited on the owner record (normal commit); a shared top-level OBJE is
   *  edited in place and captured as a `record` patch for undo, with the owner
   *  marked dirty so the change surfaces in the save preview. */
  function editMediaOn(owner: MediaOwner, addr: MediaAddress, fields: MediaEditFields) {
    const raw = ownerRaw(owner);
    if (!raw) return;
    const objeChild = mediaNodeAt(raw, addr);
    if (!objeChild) return;
    const ptr = objeChild.value?.trim();
    const sharedXref = ptr && isPointer(ptr) ? ptr : undefined;
    if (sharedXref) {
      const rec = dataset.records.find((r) => r.tag === "OBJE" && r.xref === sharedXref);
      if (!rec) return;
      const before = cloneNode(rec);
      setMediaInfo(rec, fields, dataset.records, formatOverrides);
      if (isPrivateNode(rec) !== fields.private) setPrivateFlag(rec, fields.private, privacyStyle, writeVersion);
      const after = cloneNode(rec);
      if (JSON.stringify(before) === JSON.stringify(after)) return;
      bumpSourceCacheVersion(dataset.records);
      mediaGenRef.current += 1; // other owners' trays may show this shared record
      if (owner.kind === "individual") {
        if (person) rebuildIndividual(dataset, person);
      } else {
        rebuildFamily(dataset, owner.fam);
      }
      // The owner's own raw is untouched here — tag the patch with the owner so
      // undo/redo can re-evaluate the owner's dirty flag from the shared record.
      const patchOwner = owner.kind === "individual"
        ? (person ? { kind: "individual" as const, id: person.id } : undefined)
        : { kind: "family" as const, id: owner.fam.id };
      onPushEdit([{ type: "record", id: sharedXref, before, after, owner: patchOwner }], selectedId);
      if (owner.kind === "individual") { if (person) onDirty("individual", person.id); }
      else onDirty("family", owner.fam.id);
      setTick((v) => v + 1);
    } else {
      ownerCommit(owner, (r) => {
        const child = mediaNodeAt(r, addr);
        if (child) {
          setMediaInfo(child, fields, dataset.records, formatOverrides);
          if (isPrivateNode(child) !== fields.private) setPrivateFlag(child, fields.private, privacyStyle, writeVersion);
        }
      });
    }
  }

  /** Write (or clear) the person-region crop on the owner's media link. The
   *  CROP lives on the link node inside the owner record, so a plain owner
   *  commit covers undo/dirty/save-preview. */
  function editMediaCropOn(owner: MediaOwner, addr: MediaAddress, crop: CropRegion | null) {
    ownerCommit(owner, (raw) => {
      const child = mediaNodeAt(raw, addr);
      if (child) setCropRegion(child, crop, writeVersion);
    });
  }

  /** Name a face on a shared photo as a person, or resize their region: their
   *  link to the photo gets the region — added first, in the same commit, when
   *  they have no link to it yet. `null` removes the region; the link stays. */
  function tagPersonOnMedia(personId: string, file: string, mediaXref: string, crop: CropRegion | null) {
    const indi = dataset.individuals.get(personId);
    if (!indi) return;
    const own = { kind: "individual" } as const;
    // The link that already carries a region for this photo (it is the one
    // shown, even on an event), else the person's own link to it.
    const links = collectMediaRefs(indi.raw, dataset.records).filter((r) => r.xref === mediaXref);
    const existing = links.find((r) => r.crop) ?? links.find((r) => !r.eventTag);
    if (existing) {
      ownerCommit(own, (raw) => {
        const child = mediaNodeAt(raw, existing);
        if (child) setCropRegion(child, crop, writeVersion);
      }, undefined, indi);
    } else if (crop) {
      const extraPatches: RecordPatch[] = [];
      const attach = sharedMediaMutation(dataset.records, file, writeVersion, mediaXref, extraPatches);
      ownerCommit(own, (raw) => {
        attach(raw);
        const links = childrenByTag(raw, "OBJE");
        if (links.length) setCropRegion(links[links.length - 1], crop, writeVersion);
      }, extraPatches, indi);
    }
    mediaGenRef.current += 1; // the person's tray (if on screen) shows the new link
  }

  /** Referenced-by + edit context handed to the photo viewer/tray in Edit mode. */
  const mediaCtxFor = useStableHandler((owner: MediaOwner): MediaRefContext => ({
    dataset,
    onNavigate: navigate,
    onEditMedia: (addr, fields) => editMediaOn(owner, addr, fields),
    onEditMediaCrop: (addr, crop) => editMediaCropOn(owner, addr, crop),
    onTagPerson: tagPersonOnMedia,
    mediaFields: mediaInfoOffered(dataset.records, formatOverrides),
    privateUnavailable: (ref) => (privateFlagWritable(formatTarget, { level: ref.xref ? 0 : 1, tag: "OBJE" })
      ? undefined
      : t("edit.mediaPrivateUnavailable", { version: formatTarget.version })),
  }));
  const mediaRefCtx = mediaCtxFor({ kind: "individual" });

  /** After adding a single photo, open it in the viewer so its metadata can be
   *  filled in straight away. Adds append to the `OBJE` children of the record
   *  (or of the event at `at`), so target the last of those by address — a
   *  plain last-tray-index could land on another line's photo instead. */
  function openLastMedia(owner: MediaOwner, at?: EventAt) {
    const raw = ownerRaw(owner);
    const container = raw && eventOrRecord(raw, at);
    if (!raw || !container) return;
    const objeCount = childrenByTag(container, "OBJE").length;
    if (objeCount === 0) return;
    openPerson(raw, dataset.records, { ...at, objeIndex: objeCount - 1 }, mediaCtxFor(owner), true);
  }

  /** Which record — and which of its events, if any — the picker adds to; set
   *  by the "Add media" entry points. */
  const [mediaAddTarget, setMediaAddTarget] = useState<{ owner: MediaOwner; at?: EventAt }>({ owner: { kind: "individual" } });

  /** The "Add media" entry point: ensure a media folder is chosen, then open
   *  the picker (which lists the folder's images — works in every browser that
   *  can load a folder). Dragging files in from outside is the Chrome/Edge-only
   *  path handled separately. */
  const handleAddMedia = useStableHandler((owner: MediaOwner, at?: EventAt) => {
    if (!folderName) {
      setPendingConfirm({
        message: t("media.selectFolderPrompt"),
        confirmLabel: t("media.chooseFolder"),
        danger: false,
        action: () => { void openFolder(); },
      });
      return;
    }
    setMediaAddTarget({ owner, at });
    setMediaPickerOpen(true);
  });

  /** The record an event row's node belongs to — the person on screen or one
   *  of their families — and where among its lines the event stands. */
  function eventMediaTarget(node: GedNode): { owner: MediaOwner; raw: GedNode; at: EventAt } | undefined {
    if (!person) return undefined;
    const owners: Array<{ owner: MediaOwner; raw: GedNode }> = [{ owner: { kind: "individual" }, raw: person.raw }];
    for (const id of [...person.spouseOf, ...person.childOf]) {
      const fam = dataset.families.get(id);
      if (fam) owners.push({ owner: { kind: "family", fam }, raw: fam.raw });
    }
    for (const { owner, raw } of owners) {
      const eventIndex = childrenByTag(raw, node.tag).indexOf(node);
      if (eventIndex !== -1) return { owner, raw, at: { eventTag: node.tag, eventIndex } };
    }
    return undefined;
  }
  const addEventMedia = useStableHandler((node: GedNode) => {
    const target = eventMediaTarget(node);
    if (target) handleAddMedia(target.owner, target.at);
  });
  /** Show an event's photos alone. With no media folder there is nothing to
   *  show them from, so that is asked for first. */
  const openEventMedia = useStableHandler((node: GedNode, start?: MediaAddress) => {
    const target = eventMediaTarget(node);
    if (!target) return;
    if (!folderName) {
      setPendingConfirm({
        message: t("media.selectFolderPrompt"),
        confirmLabel: t("media.chooseFolder"),
        danger: false,
        action: () => { void openFolder(); },
      });
      return;
    }
    openPerson(target.raw, dataset.records, start ?? 0, mediaCtxFor(target.owner), false, target.at);
  });
  const eventMediaRefs = useStableHandler((node: GedNode) => {
    const target = eventMediaTarget(node);
    return target ? collectMediaRefs(target.raw, dataset.records).filter((r) => mediaRefOnEvent(r, target.at)) : [];
  });
  const addFamilyMedia = useStableHandler((fam: Family) => handleAddMedia({ kind: "family", fam }));
  const familyMediaStrip = useStableHandler((fam: Family) => {
    const owner: MediaOwner = { kind: "family", fam };
    return {
      refCtx: mediaCtxFor(owner),
      onDelete: (addr: MediaAddress & Pick<MediaRef, "alsoAt">) => handleDeleteMedia(owner, addr),
      onReorder: (from: number, to: number) => commitFamily(fam, (f) => reorderMedia(f.raw, from, to, dataset.records)),
    };
  });
  const canAddEventMedia = useStableHandler((node: GedNode) => {
    const target = eventMediaTarget(node);
    return !!target && allowsChild(writeVersion, [target.raw.tag, node.tag], "OBJE");
  });
  /** Take a photo off one event. A ref may stand for several links to the
   *  same photo (the person's own and the event's): only the event's goes. */
  const removeEventMedia = useStableHandler((node: GedNode, ref: MediaRef) => {
    const target = eventMediaTarget(node);
    if (!target) return;
    const here = [ref, ...(ref.alsoAt ?? [])].find((a) => mediaRefOnEvent({ ...ref, ...a, alsoAt: undefined }, target.at));
    if (here) handleDeleteMedia(target.owner, { eventTag: here.eventTag, eventIndex: here.eventIndex, objeIndex: here.objeIndex });
  });
  // One object for good: a fresh one on every render would re-render every
  // event row that reads it.
  const eventMediaApi = useMemo<EventMediaApi>(
    () => ({
      canAddTo: canAddEventMedia,
      addTo: addEventMedia,
      openOn: openEventMedia,
      refsOn: eventMediaRefs,
      removeFrom: removeEventMedia,
      addToFamily: addFamilyMedia,
      familyStrip: familyMediaStrip,
    }),
    [canAddEventMedia, addEventMedia, openEventMedia, eventMediaRefs, removeEventMedia, addFamilyMedia, familyMediaStrip],
  );

  /** Remove the owner's media at `addr`. Mirrors `commitRemoveSource`:
   *  snapshots the shared OBJE first so undo can restore it if the delete
   *  pruned it as now-unreferenced. */
  function deleteMediaOn(owner: MediaOwner, addr: MediaAddress & Pick<MediaRef, "alsoAt">) {
    const raw = ownerRaw(owner);
    if (!raw) return;
    const objeChild = mediaNodeAt(raw, addr);
    const ptr = objeChild?.value?.trim();
    const sharedXref = ptr && isPointer(ptr) ? ptr : undefined;
    const sharedNode = sharedXref ? dataset.records.find((r) => r.tag === "OBJE" && r.xref === sharedXref) : undefined;
    const sharedBefore = sharedNode ? cloneNode(sharedNode) : undefined;

    const before = cloneNode(raw);
    removeMediaAt(dataset, raw, addr);
    const after = cloneNode(raw);

    const extraPatches: RecordPatch[] = [];
    if (sharedXref && sharedBefore && !dataset.records.some((r) => r.xref === sharedXref)) {
      extraPatches.push({ type: "record", id: sharedXref, before: sharedBefore, after: null });
      mediaGenRef.current += 1; // a shared record was pruned
    }
    if (owner.kind === "individual") {
      if (!person) return;
      rebuildIndividual(dataset, person);
      onPushEdit([{ type: "individual", id: person.id, before, after }, ...extraPatches], selectedId);
      onDirty("individual", person.id);
    } else {
      rebuildFamily(dataset, owner.fam);
      onPushEdit([{ type: "family", id: owner.fam.id, before, after }, ...extraPatches], selectedId);
      onDirty("family", owner.fam.id);
    }
    setTick((v) => v + 1);
  }

  const handleDeleteMedia = useStableHandler((owner: MediaOwner, addr: MediaAddress & Pick<MediaRef, "alsoAt">) => {
    setPendingConfirm({
      message: t("media.deleteConfirm"),
      confirmLabel: t("confirm.delete"),
      action: () => deleteMediaOn(owner, addr),
    });
  });

  /** Reference dropped image files that live inside the chosen media folder.
   *  DataTransferItems are invalidated after the first `await`, so every
   *  handle is requested synchronously up front, then resolved. */
  function handleMediaDrop(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes("Files")) return; // internal reorder drag
    e.preventDefault();
    setMediaDrop(null);
    const handlePromises: Promise<FileSystemHandle | null>[] = [];
    let fileCount = 0;
    for (const item of Array.from(e.dataTransfer.items)) {
      if (item.kind !== "file") continue;
      fileCount++;
      const get = (item as unknown as { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }).getAsFileSystemHandle;
      if (get) handlePromises.push(get.call(item));
    }
    if (fileCount === 0) return;
    void resolveDroppedMedia(handlePromises, fileCount);
  }

  async function resolveDroppedMedia(handlePromises: Promise<FileSystemHandle | null>[], fileCount: number) {
    if (!folderName) { infoDialog(t("media.selectFolderPrompt")); return; }
    if (!canReferenceFiles || handlePromises.length < fileCount) { infoDialog(t("media.importUnsupported")); return; }
    const targetId = person?.id;
    if (!targetId) return;
    const { added, anyFailed } = await attachDroppedMedia(targetId, handlePromises, {
      resolveHandle: resolveDroppedHandle,
      importFile,
      exists: (id) => dataset.individuals.has(id),
      attach: (id, rel) => addMediaTo({ kind: "individual" }, rel, undefined, dataset.individuals.get(id)),
    });
    if (added === 1) openDroppedMedia(targetId);
    if (anyFailed) infoDialog(t("media.importFailed"));
  }
  /** Open a single dropped photo in the viewer — only while its person is
   *  still the one on screen. */
  const openDroppedMedia = useStableHandler((targetId: string) => {
    if (person?.id === targetId) openLastMedia({ kind: "individual" });
  });

  // ── Add Source dialog ────────────────────────────────────────────────────
  // `sourceDialogTarget` says where the confirmed citation should attach:
  // the selected person's own record, or a specific event's `commitField`
  // (already bound to that event's index/tag by the caller).
  const [sourceDialogTarget, setSourceDialogTarget] = useState<SourceDialogTarget | null>(null);

  /**
   * Resolve the dataset-level side of "Add Source": reuse an existing
   * `SOUR`/`OBJE` for the same (or same-book) URL when one exists, otherwise
   * create new ones. Returns the citation pointer to attach plus any extra
   * patches for the top-level records it touched, for the caller's `commit`.
   */
  function resolveSourceFields(
    fields: AddSourceResult,
  ): { sourceXref: string; page?: string; pageObjeXref?: string; extraPatches: RecordPatch[] } {
    // A source the reader picked by name is cited as it stands.
    if (fields.sourceXref && getSourceLookup(dataset.records).sourceNodes.has(fields.sourceXref)) {
      return { sourceXref: fields.sourceXref, page: fields.page, extraPatches: [] };
    }
    if (fields.url) {
      // The film, collection and page about to be written are what decide
      // which source this citation joins — a FamilySearch link says none of
      // the three, and each image of a film carries its own ark.
      const match = findExistingSource(dataset.records, fields.url, {
        film: fields.filingNumber,
        collection: fields.collection,
        image: fields.page,
      }, getSourceLookup(dataset.records));
      if (match) {
        const extraPatches: RecordPatch[] = [];
        // A file that cites a page by its link needs no image record of it:
        // the link itself is the citation's page.
        if (citationPageStyle() === "url") return { sourceXref: match.sourceXref, page: fields.url, extraPatches };
        let pageObjeXref = match.objeXref;
        if (!match.objeXref) {
          const sourceNode = dataset.records.find((r) => r.tag === "SOUR" && r.xref === match.sourceXref)!;
          const before = cloneNode(sourceNode);
          const page = fields.page ?? match.page;
          const obje = addObjeToSource(dataset.records, match.sourceXref, fields.url, writeVersionOf(formatOverrides), pageObjeTitle(fields.site, sourceTitle(sourceNode), page, fields.fsImage, fields.collection));
          extraPatches.push({ type: "record", id: match.sourceXref, before, after: cloneNode(sourceNode) });
          extraPatches.push({ type: "record", id: obje.xref!, before: null, after: cloneNode(obje) });
          pageObjeXref = obje.xref ?? undefined;
        }
        return { sourceXref: match.sourceXref, page: fields.page ?? match.page, pageObjeXref, extraPatches };
      }
    }
    return createStandaloneSource(dataset.records, fields, {
      sourceLayout: formatOverrides.sourceLayout ?? "auto",
      sourceCoverage: formatOverrides.sourceCoverage ?? "auto",
      baptism: formatOverrides.baptism ?? "auto",
      citationPage: citationPageStyle(),
      standard: formatOverrides.standard,
      writeVersion: formatOverrides.writeVersion,
    });
  }

  /** How this file names a cited page — Settings → Cited page, whose "auto"
   *  follows the file's own habit; by number where it has none. */
  function citationPageStyle(): CitationPageStyle {
    return formatOverrides.citationPage ?? detectCitationPageStyle(dataset.records) ?? "number";
  }

  /** The cited page's image to link beside the citation, or undefined when
   * this file keeps page media under the source alone — Settings → Page
   * links, whose "auto" follows the file's own habit. Every route that adds a
   * citation asks this, so the "+ Add source" dialog and the promote of a
   * plain link write the same shape. */
  function pageObjeToLink(pageObjeXref: string | undefined): string | undefined {
    const style = formatOverrides.pageMedia ?? detectPageMediaStyle(dataset.records);
    return style === "event" ? pageObjeXref : undefined;
  }

  /** Attach the citation to `host`'s `eventTag` event, creating the event
   * when missing — the same placement the Organize sources tool uses. */
  function attachToEvent(
    host: GedNode,
    eventTag: string,
    cite: NewCitation,
    order: string[],
    pageObjeXref?: string,
  ) {
    let event = firstChild(host, eventTag);
    if (!event) {
      event = { level: host.level + 1, tag: eventTag, children: [] };
      insertOrdered(host, event, order);
    }
    attachSourceCitation(event, cite.sourceXref, cite.page, EVENT_CHILD_ORDER, cite.quay);
    linkPageMedia(event, pageObjeXref, EVENT_CHILD_ORDER);
  }

  /** The search rail's "Copy selected": the ticked rows of an index hit into
   *  the person, citing the hit (its source record found or created first, in
   *  the same undo step) on what changed. */
  function copyFromIndex(hit: Individual, hitDs: Dataset, fields: Record<string, FieldChoice>, citeUrl: string | undefined) {
    if (!person || !Object.keys(fields).length) return;
    const source = citeUrl ? hitSourceFields(citeUrl) : undefined;
    const resolved = source ? resolveSourceFields(source) : undefined;
    const cite = resolved && { sourceXref: resolved.sourceXref, page: resolved.page, quay: source?.quay };
    commitTo(person, (indi) => copyHitRows(dataset, indi, hit, hitDs, fields, t, cite, formatOverrides), resolved?.extraPatches);
  }

  /** The confirmed Add source dialog. An Add confirmed while the page lookup
   *  was still running arrives as a promise: it lands, once the answer is in,
   *  on the person and target the dialog was opened for — even when another
   *  person is on screen by then. */
  function handleAddSource(fields: AddSourceResult | Promise<AddSourceResult | undefined>) {
    const target = sourceDialogTarget;
    if (!target || target.kind === "edit" || target.kind === "edit-link" || !person) return;
    setSourceDialogTarget(null);
    if (target.kind === "cite") {
      if (fields instanceof Promise) return;
      const { node, owner } = target;
      const ownerRaw = owner.kind === "individual" ? owner.indi.raw : owner.fam.raw;
      const order = node !== ownerRaw ? EVENT_CHILD_ORDER : owner.kind === "individual" ? INDI_CHILD_ORDER : FAM_CHILD_ORDER;
      commitWithSourceDiff(owner, () => attachSourceCitation(node, target.sourceXref, fields.page, order, fields.quay));
      return;
    }
    if (!(fields instanceof Promise)) {
      addSourceTo(target, person, fields);
      return;
    }
    const ownerId = person.id;
    void fields.then((answered) => {
      const owner = answered && dataset.individuals.get(ownerId);
      if (!owner || (target.kind === "family" && !dataset.families.has(target.fam.id))) return;
      commitOwner.current = owner;
      try {
        addSourceTo(target, owner, answered);
      } finally {
        commitOwner.current = undefined;
      }
    });
  }

  function addSourceTo(
    target: Exclude<SourceDialogTarget, { kind: "edit" } | { kind: "edit-link" } | { kind: "cite" }>,
    owner: Individual,
    fields: AddSourceResult,
  ) {
    const { sourceXref, page, pageObjeXref, extraPatches } = resolveSourceFields(fields);
    // How good the reader judged this reference's evidence: the dialog's own
    // field, not something the source record can say.
    const cite: NewCitation = { sourceXref, page, quay: fields.quay };
    const pageObje = pageObjeToLink(pageObjeXref);
    if (target.kind === "individual") {
      // A recognized register/grave source added on the person lands on its
      // matching event (created if missing) when the file keeps citations on
      // events — baptism → BIRT/BAPM, marriage → the sole family's MARR,
      // death → DEAT, grave → BURI.
      const smart = fields.site
        ? smartCitationTarget(dataset.records, fields.site, fields.title, {
            citations: formatOverrides.citations ?? "auto",
            baptism: formatOverrides.baptism ?? "auto",
          })
        : undefined;
      const soleFam = owner.spouseOf.length === 1 ? dataset.families.get(owner.spouseOf[0]) : undefined;
      if (smart && !smart.onFam) {
        commit((indi) => attachToEvent(indi.raw, smart.eventTag, cite, INDI_CHILD_ORDER, pageObje), extraPatches);
      } else if (smart && smart.onFam && soleFam) {
        commitFamily(soleFam, (f) => attachToEvent(f.raw, smart.eventTag, cite, FAM_CHILD_ORDER, pageObje), extraPatches);
      } else {
        commit((indi) => {
          attachSourceCitation(indi.raw, sourceXref, page, INDI_CHILD_ORDER, cite.quay);
          linkPageMedia(indi.raw, pageObje, INDI_CHILD_ORDER);
        }, extraPatches);
      }
    } else if (target.kind === "family") {
      commitFamily(target.fam, (f) => {
        attachSourceCitation(f.raw, sourceXref, page, FAM_CHILD_ORDER, cite.quay);
        linkPageMedia(f.raw, pageObje, FAM_CHILD_ORDER);
      }, extraPatches);
    } else {
      target.commitField({ addSource: { ...cite, pageObjeXref: pageObje } }, extraPatches);
    }
  }

/**
   * Snapshot every top-level `SOUR`/`OBJE`/`REPO` record (cloned) ahead of a
   * mutation that may edit, create or prune them, for
   * {@link diffSourceRecordPatches}. `REPO` is in the set because a source
   * save can create one (the dialog's "New repository"); left out of the
   * diff, undo would remove the source's link but strand the created record.
   */
  function snapshotSourceRecords(): Map<string, GedNode> {
    const isSharedSourceRecord = (r: GedNode) => r.tag === "SOUR" || r.tag === "OBJE" || r.tag === "REPO";
    return new Map(dataset.records.filter((r) => isSharedSourceRecord(r) && r.xref).map((r) => [r.xref!, cloneNode(r)]));
  }

  /** Diff the current top-level `SOUR`/`OBJE`/`REPO` records against a
   * {@link snapshotSourceRecords} snapshot into undo-safe `"record"` patches —
   * simpler than tracking exactly which ones a mutation touched or pruned. */
  function diffSourceRecordPatches(before: Map<string, GedNode>): RecordPatch[] {
    const isSharedSourceRecord = (r: GedNode) => r.tag === "SOUR" || r.tag === "OBJE" || r.tag === "REPO";
    const after = new Map(dataset.records.filter((r) => isSharedSourceRecord(r) && r.xref).map((r) => [r.xref!, r]));
    const patches: RecordPatch[] = [];
    for (const xref of new Set([...before.keys(), ...after.keys()])) {
      const b = before.get(xref) ?? null;
      const a = after.get(xref);
      if (b && a && sameClone(b, a)) continue; // untouched: no second copy, no serializing
      patches.push({ type: "record", id: xref, before: b, after: a ? cloneNode(a) : null });
    }
    return patches;
  }

  /**
   * Run `mutate` against the owner's record inside the `SOUR`/`OBJE`
   * snapshot/diff bracket, then rebuild, push undo patches and mark dirty —
   * the shared commit tail of every mutation that may edit or prune shared
   * `SOUR`/`OBJE` records as a side effect (edit/remove source, remove media
   * link). Snapshotting first means undo gets a `"record"` patch to restore
   * whatever was pruned; without it, undo would put the owner's pointer back
   * but leave it dangling. Bypasses the generic `commit`/`commitFamily`
   * helpers since their `extraPatches` argument must be known before the
   * mutation runs, but here it's only known *after* (whether pruning actually
   * happened). `mutate` may return additional patches of its own bookkeeping
   * (e.g. shared-note changes); they are appended after the record diff.
   */
  function commitWithSourceDiff(owner: RemoveSourceOwner, mutate: () => RecordPatch[] | void) {
    const before = snapshotSourceRecords();
    const ownerRaw = owner.kind === "individual" ? owner.indi.raw : owner.fam.raw;
    const ownerBefore = cloneNode(ownerRaw);
    const morePatches = mutate() ?? [];
    const ownerAfter = cloneNode(ownerRaw);

    const extraPatches = diffSourceRecordPatches(before);
    if (extraPatches.length) mediaGenRef.current += 1; // shared SOUR/OBJE records changed or were pruned
    extraPatches.push(...morePatches);
    if (owner.kind === "individual") {
      rebuildIndividual(dataset, owner.indi);
      onPushEdit([{ type: "individual", id: owner.indi.id, before: ownerBefore, after: ownerAfter }, ...extraPatches], selectedId);
      onDirty("individual", owner.indi.id);
    } else {
      rebuildFamily(dataset, owner.fam);
      onPushEdit([{ type: "family", id: owner.fam.id, before: ownerBefore, after: ownerAfter }, ...extraPatches], selectedId);
      onDirty("family", owner.fam.id);
    }
    setTick((v) => v + 1);
  }

  /**
   * Remove the `index`th `SOUR` citation from `node` (the individual/family's
   * own record, or one of its event sub-nodes) and commit it — the citation's
   * page-image link and any pruned `SOUR`/`OBJE` records ride the
   * {@link commitWithSourceDiff} bracket.
   */
  const commitRemoveSource: CommitRemoveSource = (node, index, owner) =>
    commitWithSourceDiff(owner, () => removeSourceCitationAtIndex(dataset, node, index));

  /** Remove the media link `url` from `container`'s own `OBJE` children (the
   * 🔗 chip's Remove) — record pruning and undo via {@link commitWithSourceDiff}. */
  const commitRemoveMediaLink: OpenMediaLink = (container, owner, url) =>
    commitWithSourceDiff(owner, () => removeMediaLinkByUrl(dataset, container, url));

  /** The media-link 🔗 chip's dialog target — see {@link MediaLinkDialog}. */
  const [mediaLinkTarget, setMediaLinkTarget] = useState<{ container: GedNode; owner: RemoveSourceOwner; url: string } | null>(null);

  const openMediaLink: OpenMediaLink = useStableHandler((container, owner, url) => {
    setMediaLinkTarget({ container, owner, url });
  });

  /**
   * Open the Edit Source dialog for the `index`th `SOUR` citation on `node`,
   * prefilled from the cited record's own fields (not the resolved
   * `SourceCitation`, whose `title` may already be an "AUTH, PUBL" fallback —
   * the raw `TITL`/`AUTH`/... are read separately so each stays in its own
   * field). `objeXref` (when resolvable) is carried through so saving
   * retargets only this citation's page image, not a sibling page's.
   */
  const openEditSource: OpenEditSource = useStableHandler((node: GedNode, index: number, owner: RemoveSourceOwner) => {
    // Indexed over the same filtered list the rendered chips come from —
    // a valueless `SOUR` child must not shift which citation "index" names.
    const citation = sourceCitationNodes(node)[index];
    if (!citation) return;
    const page = childText(citation, "PAGE");
    const quay = childText(citation, "QUAY");
    const value = citation.value?.trim();
    const sourceNode = value ? dataset.records.find((r) => r.tag === "SOUR" && r.xref === value) : undefined;
    if (!sourceNode) {
      // Inline (plain-text) citation: just its own value/page, no shared record.
      setSourceDialogTarget({ kind: "edit", node, index, owner, fields: { title: value, page, quay } });
      return;
    }
    const resolved = resolveSourceCitation(citation, getMediaAndSourceCtx(dataset.records).sourceCtx);
    setSourceDialogTarget({
      kind: "edit",
      node,
      index,
      owner,
      fields: {
        // The record's own fields via the shared prefill — the same
        // coverage-aware reads (DATA > AGNC, EVEN > PLAC) its save writes back
        // to, so opening and saving untouched is a no-op.
        ...sourceRecordEditFields(dataset.records, sourceNode),
        page,
        quay,
        // This citation's own resolved page image (its PAGE matched a page
        // OBJE, or the source has exactly one) beats the record-level rule, so
        // a url edit retargets only this page. A repository-fallback url
        // (`exact` false) is the repo's website, not a page — it must not
        // prefill the URL field, or a save would mint a bogus page OBJE for it.
        ...(resolved?.exact ? { url: resolved.url, objeXref: resolved.objeXref } : {}),
      },
    });
  });

  /** Commits an Edit Source dialog save: applies `updateSourceCitation`,
   * then diffs every top-level `SOUR`/`OBJE` record for undo-safe patches —
   * simpler than tracking exactly which ones a shared-record edit touched. */
  function commitEditSource(node: GedNode, index: number, owner: RemoveSourceOwner, fields: EditSourceFields) {
    commitWithSourceDiff(owner, () => {
      const ownerId = owner.kind === "individual" ? owner.indi.id : owner.fam.id;
      const notes = noteCtx(dataset.records, writeVersion, privacyStyle);
      updateSourceCitation(dataset.records, node, index, fields, notes, formatOverrides);
      const notePatches = noteChangePatches(notes.changes, { kind: owner.kind, id: ownerId });
      afterNoteChanges(notes.changes, ownerId);
      return notePatches;
    });
  }

  /** Builds the `editing` prop for the singleton `AddSourceDialog` from
   * whichever `SourceDialogTarget` is open — "edit" (an existing `SOUR`
   * citation) or "edit-link" (a legacy plain link, prefilled with just its
   * URL). A legacy link only gets promoted to a real citation if the user
   * actually filled in a bibliographic field; a bare URL edit/save just
   * renames it in place and leaves it a plain link.
   *
   * Memoized on the open target, the same invariant SourcesPanel documents:
   * the dialog reseeds its fields from a fresh `editing` object, so building
   * one per EditView render (a worker message, any App state tick) would
   * clobber whatever the user has typed but not yet saved. */
  const editingSourceDialog = useMemo(() => editingSourceDialogProps(), [sourceDialogTarget]); // eslint-disable-line react-hooks/exhaustive-deps

  function editingSourceDialogProps() {
    if (!sourceDialogTarget) return undefined;
    if (sourceDialogTarget.kind === "edit") {
      const { node, index, owner, fields } = sourceDialogTarget;
      // Only a citation of a source record can be cited again: an inline one
      // (plain text on the line) has no record to point a second citation at.
      const cited = sourceCitationNodes(node)[index]?.value?.trim();
      const sourceXref = cited && getSourceLookup(dataset.records).sourceNodes.has(cited) ? cited : undefined;
      return {
        fields,
        onCiteAgain: sourceXref ? () => setSourceDialogTarget({ kind: "cite", node, owner, sourceXref }) : undefined,
        onSave: (saved: EditSourceFields) => { commitEditSource(node, index, owner, saved); setSourceDialogTarget(null); },
        onRemove: () => { commitRemoveSource(node, index, owner); setSourceDialogTarget(null); },
      };
    }
    if (sourceDialogTarget.kind === "edit-link") {
      const { url, commitRename, commitRemove, commitPromote } = sourceDialogTarget;
      return {
        fields: { url },
        onSave: (saved: EditSourceFields) => {
          const hasBiblio = Boolean(
            saved.title || saved.author || saved.periodical || saved.publisher || saved.agency || saved.place || saved.filingNumber || saved.note,
          );
          if (hasBiblio) {
            const { sourceXref, page, pageObjeXref, extraPatches } = resolveSourceFields(saved);
            commitPromote({ sourceXref, page, quay: saved.quay }, extraPatches, pageObjeToLink(pageObjeXref));
          } else {
            commitRename(saved.url ?? "");
          }
          setSourceDialogTarget(null);
        },
        onRemove: () => { commitRemove(); setSourceDialogTarget(null); },
      };
    }
    return undefined;
  }

  const addRelative = useStableHandler((kind: RelativeKind, fam?: Family, typedName?: string) => {
    if (!person) return;
    const beforePerson = cloneNode(person.raw);
    const beforeFam = fam ? cloneNode(fam.raw) : null;
    const prevSpouseOf = new Set(person.spouseOf);
    const prevChildOf = new Set(person.childOf);

    const added =
      kind === "partner"
        ? addPartner(dataset, person, fam)
        : kind === "child" || kind === "sibling"
          ? addChild(dataset, person, fam)
          : addParent(dataset, person, fam, kind);

    // Pre-fill the name: the picker's typed text seeds it (the user already
    // wrote the name, so the card must not open empty); the family context
    // supplies a surname default otherwise. setName writes both parts at
    // once, so they are resolved together before the single call.
    let defaultSurname: string | undefined;
    if (kind === "child" || kind === "sibling") {
      // Inherit from the father of the family the child was added to
      const childFam = added.childOf.map((id) => dataset.families.get(id)).find((f) => f?.husband);
      const father = childFam?.husband ? dataset.individuals.get(childFam.husband) : undefined;
      defaultSurname = (father ? primaryName(father)?.surname : undefined) || undefined;
    } else if (kind === "father") {
      defaultSurname = primaryName(person)?.surname || undefined;
    }
    // Typed text is read per the display-order setting and given its capitals
    // (see splitFullName). A lone word is a given name, so a surname coming
    // from the family context above still stands.
    const typed = typedName?.trim() ? splitFullName(typedName, settings.order) : undefined;
    const given = typed?.given;
    if (typed?.surname) defaultSurname = typed.surname;
    if (given || defaultSurname) {
      setName(added, { given, surname: defaultSurname });
      // A child's or sibling's sex is read off the typed name; a parent or
      // partner already has the one their role states.
      setSexFromGivenName(added, given);
      rebuildIndividual(dataset, added);
    }

    // A newly added wife takes the husband's surname as her married name
    // (Settings › Editing, opt-in), written in the file's own convention:
    // inline _MARNM or a separate TYPE married NAME record. It needs a primary
    // NAME to hang on — a married-name-only record would masquerade as the
    // person's name — and she may well have none yet: the picker's "+ Add new
    // person" makes the record before her name is typed into the card. So an
    // empty primary name is opened for her, which the card then fills in.
    if (kind === "partner" && settings.marriedNameFromPartner && added.sex === "F" && person.sex === "M") {
      const husbandSurname = primaryName(person)?.surname?.trim();
      if (husbandSurname) {
        ensurePrimaryName(added);
        const nameCount = childrenByTag(added.raw, "NAME").length;
        if (marriedNameTag) {
          setMarriedName(added, husbandSurname);
        } else {
          addAdditionalName(added, "married", writeVersion);
          setAdditionalName(added, nameCount - 1, { surname: husbandSurname }, writeVersion);
        }
        rebuildIndividual(dataset, added);
      }
    }

    // The anchor person's raw is untouched when the relative joins an existing
    // family (the links live on the family and the new record) — dropNoopPatches
    // removes that empty patch so the person is neither marked dirty nor
    // CHAN-stamped for an addition that never changed their record.
    const patches: RecordPatch[] = dropNoopPatches([
      { type: "individual", id: person.id, before: beforePerson, after: cloneNode(person.raw) },
      { type: "individual", id: added.id, before: null, after: cloneNode(added.raw) },
    ]);
    if (fam) {
      patches.push({ type: "family", id: fam.id, before: beforeFam!, after: cloneNode(fam.raw) });
    } else {
      // Capture newly created families
      const seenFams = new Set<string>();
      const updatedPerson = dataset.individuals.get(person.id);
      for (const famId of [
        ...(updatedPerson?.spouseOf ?? []),
        ...(updatedPerson?.childOf ?? []),
        ...added.spouseOf,
        ...added.childOf,
      ]) {
        if (!prevSpouseOf.has(famId) && !prevChildOf.has(famId) && !seenFams.has(famId)) {
          seenFams.add(famId);
          const newFam = dataset.families.get(famId);
          if (newFam) patches.push({ type: "family", id: famId, before: null, after: cloneNode(newFam.raw) });
        }
      }
    }
    onPushEdit(patches, selectedId, added.id);

    // Mark everything the add touched — including the modified or newly created
    // family — so the save report lists it and CHAN stamping covers it.
    for (const p of patches) if (p.type !== "record") onDirty(p.type, p.id);
    relationsGenRef.current += 1;
    // A name the picker's text wrote in full needs no visit: the birth date is
    // what gets typed next.
    focusNextField.current = given?.trim() && defaultSurname?.trim() ? "birth" : "name";
    navigate(added.id);
  });

  /**
   * Create a new person attached to nobody — the start of a new branch, or the
   * very first person in an empty file. Unlike `addRelative` this touches no
   * family at all: one new INDI, and Edit lands on it with the name focused.
   * `name` pre-fills from text the user already typed (the search query).
   */
  const addStandalonePerson = useStableHandler((name?: string) => {
    const added = addIndividual(dataset, "U");
    const parts = name ? splitFullName(name, settings.order) : undefined;
    if (parts?.given || parts?.surname) {
      setName(added, parts);
      setSexFromGivenName(added, parts.given);
      rebuildIndividual(dataset, added);
    }
    // Undo removes the person and returns to whoever was shown before (nobody,
    // when this was the first person in an empty file).
    onPushEdit(
      [{ type: "individual", id: added.id, before: null, after: cloneNode(added.raw) }],
      selectedId,
      added.id,
    );
    onDirty("individual", added.id);
    relationsGenRef.current += 1;
    focusNextField.current = parts?.given?.trim() && parts?.surname?.trim() ? "birth" : "name";
    navigate(added.id);
  });

  // Honour each add-person request from the host (header button, `N` shortcut,
  // global search) exactly once — the nonce is the signal, and it only grows.
  const addPersonNonceRef = useRef(0);
  useEffect(() => {
    if (!addPersonRequest || addPersonRequest.nonce === addPersonNonceRef.current) return;
    addPersonNonceRef.current = addPersonRequest.nonce;
    addStandalonePerson(addPersonRequest.name);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addPersonRequest]);

  const connectRelative = useStableHandler((kind: RelativeKind, existingId: string, fam?: Family) => {
    if (!person) return;
    const existing = dataset.individuals.get(existingId);
    if (!existing) return;

    const runConnect = () => {
      // Snapshot both people, every family either already belongs to, and every
      // other member of those families, so the diff afterwards catches whatever
      // the connect did — including a family it dissolved (connecting the second
      // parent moves the child into the couple's existing family and drops the
      // stub, which unlinks the FAMS of the parent already sitting there). A
      // hand-listed set of patches misses those, and undo restores the record
      // without the pointers back into it.
      const knownFamIds = new Set<string>([
        ...person.spouseOf,
        ...person.childOf,
        ...existing.spouseOf,
        ...existing.childOf,
        ...(fam ? [fam.id] : []),
      ]);
      const knownIndiIds = new Set<string>([person.id, existingId]);
      for (const famId of knownFamIds) {
        const f = dataset.families.get(famId);
        if (!f) continue;
        for (const id of [f.husband, f.wife, ...f.children]) if (id) knownIndiIds.add(id);
      }
      const before = snapshotRecords(dataset, knownIndiIds, knownFamIds);
  
      if (kind === "father") connectExistingParent(dataset, person, existingId, fam, "father");
      else if (kind === "mother") connectExistingParent(dataset, person, existingId, fam, "mother");
      else if (kind === "partner") connectExistingPartner(dataset, person, existingId, fam);
      else connectExistingChild(dataset, person, existingId, fam);
  
      const patches: RecordPatch[] = patchesFromSnapshots(dataset, before);
      // Plus any family the connect created — no snapshot exists to diff it against.
      const updatedPerson = dataset.individuals.get(person.id);
      const updatedExisting = dataset.individuals.get(existingId);
      for (const famId of new Set([
        ...(updatedPerson?.spouseOf ?? []),
        ...(updatedPerson?.childOf ?? []),
        ...(updatedExisting?.spouseOf ?? []),
        ...(updatedExisting?.childOf ?? []),
      ])) {
        if (knownFamIds.has(famId)) continue;
        const newFam = dataset.families.get(famId);
        if (newFam) patches.push({ type: "family", id: famId, before: null, after: cloneNode(newFam.raw) });
      }
  
      onPushEdit(patches, selectedId);
      // Everything the connect touched — both people, the family it changed or
      // created, and any it dissolved on the way — settled one by one: joining
      // the couple's existing family drops the stub the first parent made, which
      // leaves that parent's record exactly as it was found.
      onRecordsSettled(patches);
      relationsGenRef.current += 1;
      setPickingSlot(null);
      setTick((v) => v + 1);
    };

    // A person is born into one family, so taking somebody as a child here
    // moves them out of the family they are in. Name those parents and ask
    // first — the alternative is a person with two sets of them, which is what
    // the health check's "Two sets of parents" finding is about.
    const leaving = kind === "child" || kind === "sibling"
      ? birthParentFamilies(existing, dataset).find((f) => f.id !== fam?.id)
      : undefined;
    if (!leaving) { runConnect(); return; }
    const parents = [leaving.husband, leaving.wife]
      .map((id) => (id ? dataset.individuals.get(id) : undefined))
      .filter((p): p is Individual => !!p)
      .map((p) => formatName(p))
      .join(" & ");
    const name = formatName(existing);
    setPendingConfirm({
      message: parents
        ? t("edit.childHasParentsConfirm", { name, parents })
        : t("edit.childHasFamilyConfirm", { name }),
      confirmLabel: t("confirm.move"),
      action: runConnect,
    });
  });

  // Identity-stable so the memoized `EventList`/`FamilySection` don't re-render
  // on every keystroke-commit (see `useStableHandler`).
  const onCopyIndividualEvent = useStableHandler((node: GedNode, label: string) => {
    if (person) setCopyEventRequest({ kind: "individual", node, sourceId: person.id, label });
  });
  const onCopyFamilyEvent = useStableHandler((fam: Family, node: GedNode, label: string) => {
    setCopyEventRequest({ kind: "family", node, sourceId: fam.id, label });
  });

  /**
   * Copy the picked event onto every chosen record, as one undoable step —
   * so handing a new residence to the whole household is a single Ctrl+Z away.
   * The source record is never a target (the picker excludes it), and a target
   * that already carries the event is skipped by the copy helpers.
   */
  const applyCopyEvent = useStableHandler((request: CopyEventRequest, targetIds: string[]) => {
    const isIndividual = request.kind === "individual";
    const before = snapshotRecords(
      dataset,
      isIndividual ? targetIds : [],
      isIndividual ? [] : targetIds,
    );
    for (const id of targetIds) {
      if (isIndividual) {
        const indi = dataset.individuals.get(id);
        if (indi && copyEventToIndividual(indi, request.node)) rebuildIndividual(dataset, indi);
      } else {
        const fam = dataset.families.get(id);
        if (fam && copyEventToFamily(fam, request.node)) rebuildFamily(dataset, fam);
      }
    }
    const patches = patchesFromSnapshots(dataset, before);
    if (patches.length === 0) return;
    onPushEdit(patches, selectedId);
    for (const p of patches) if (p.type !== "record") onDirty(p.type, p.id);
    setTick((v) => v + 1);
  });

  // Member ids of a family, for snapshotting before a detach/delete — pruning a
  // family that drops below two members also unlinks its sole surviving member,
  // including one whose own FAMC/FAMS is the only side naming the family.
  function familyMemberIds(fam: Family): string[] {
    return familyMembers(dataset, fam);
  }

  const handleDetachSpouseRole = useStableHandler((fam: Family, role: "HUSB" | "WIFE", confirmMsg: string) => {
    setPendingConfirm({
      message: confirmMsg,
      confirmLabel: t("confirm.remove"),
      action: () => {
        const before = snapshotRecords(dataset, familyMemberIds(fam), [fam.id]);
        detachSpouseRole(dataset, fam, role);
        const patches = patchesFromSnapshots(dataset, before);
        if (patches.length === 0) return;
        onPushEdit(patches);
        for (const p of patches) if (p.type !== "record") onDirty(p.type, p.id);
        relationsGenRef.current += 1;
        setTick((v) => v + 1);
      },
    });
  });

  const handleDetachChild = useStableHandler((fam: Family, childId: string, confirmMsg: string) => {
    setPendingConfirm({
      message: confirmMsg,
      confirmLabel: t("confirm.remove"),
      action: () => {
        const before = snapshotRecords(dataset, familyMemberIds(fam), [fam.id]);
        detachChildFromFamily(dataset, fam, childId);
        const patches = patchesFromSnapshots(dataset, before);
        if (patches.length === 0) return;
        onPushEdit(patches);
        for (const p of patches) if (p.type !== "record") onDirty(p.type, p.id);
        relationsGenRef.current += 1;
        setTick((v) => v + 1);
      },
    });
  });

  function handleDeletePerson() {
    if (!person) return;
    const name = formatName(person);
    setPendingConfirm({
      message: t("edit.deletePersonConfirm", { name, key: modLabel("Z") }),
      confirmLabel: t("confirm.delete"),
      action: () => {
        const personId = person.id;
        const patches = deletePerson(dataset, person);

        const nextId =
          history.filter((id) => id !== personId).pop() ??
          dataset.individuals.keys().next().value;

        onPushEdit(patches, personId, nextId);

        for (const p of patches) if (p.type !== "record") onDirty(p.type, p.id);
        relationsGenRef.current += 1;
        setHistory((prev) => prev.filter((id) => id !== personId));
        setNotesAdded(false);
        setSelectedId(nextId);
        if (personId === startId) changeStart(nextId);
        setTick((v) => v + 1);
      },
    });
  }

  // These two hooks must run unconditionally (Rules of Hooks) — they're
  // computed here, above the `!person` early return below, even though
  // both are only consumed once `person` is known to exist. The second one
  // builds decision status (confirmed/rejected/deferred) for relatives shown
  // on the father/mother/partner/child cards, mirroring the candidate list's
  // status chip; a "confirmed" decision wins over any other stale decision
  // recorded against the same main id.
  const derivations = useDatasetDerivations();
  // Deferred inputs for the suggestion bundle below: rebuilding it is a walk
  // over every event in the file, and keying it on the live tick made every
  // commit (each field blur, each quick-added event) pay that walk in the
  // same urgent render as the user's click. The deferred values let that
  // render reuse the previous bundle and paint immediately; React then
  // re-renders at low priority with the fresh values and the rebuild happens
  // there, off the interaction's critical path.
  const deferredDerivations = useDeferredValue(derivations);
  const deferredTick = useDeferredValue(tick);
  const deferredUndoVersion = useDeferredValue(undoVersion);
  const { placeSuggestions, placeToAddrs, placeCanonical, addrCanonical, agencySuggestions, agencyCanonical, causeSuggestions, causeCanonical, tagSuggestions, placeCoords, pairCoords, placeForms } = useMemo(
    // The shared per-edit derivation when the app provides it (computed once
    // for Edit and the geocode panel together); the direct build only for a
    // host without the provider.
    () => deferredDerivations?.fieldSuggestions() ?? buildFieldSuggestions(dataset),
    // tick/undoVersion (deferred): the dataset is mutated in place,
    // so a place, address or coordinate entered a moment ago on another record
    // would otherwise stay invisible to every other field until the file is
    // saved or reloaded — the one case where the suggestions are most wanted is
    // right after the value was first typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dataset, deferredDerivations, deferredTick, deferredUndoVersion],
  );
  // The registers behind the place fields: what completes a place this file has
  // never written, in the layout this file writes places in.
  const placeLookup = usePlaceLookupValue(dataset, placeSuggestions);
  const decisionStatusById = useMemo(() => decisionStatusByMainId(decisions), [decisions]);
  const cardMergePreview = useCardMergePreview(dataset, compareDataset, decisions, decisionStatusById, t);

  // What the file writes at each place+address pair: how many events carry it —
  // what the coordinate picker needs to offer "copy this pick to the file's
  // other events at this address" — and which records they are, for the people
  // the same panel lists. Walked on demand and cached per edit generation; the
  // live tick and undo counter are what mark it stale, since the dataset is
  // mutated in place.
  const placeUsesAt = usePlaceAddrUses(dataset, `${tick}:${undoVersion}`);

  const coordShare = useMemo<CoordShare>(
    () => ({
      // Every event at the pair except the one being edited. Deliberately blind
      // to what those events currently hold: the coordinate they already share
      // is exactly the one being corrected here, and counting that as "nothing
      // to copy" is what used to hide the offer whenever a pinned address was
      // re-pinned. A pick equal to what they hold simply produces no patch.
      countOthers: (place, address) => Math.max(0, placeUsesAt(place, address).events - 1),
      applyToAll: (place, address, coord) => {
        const key = placeAddrKey(place.trim(), address.trim());
        const patches = applyGeocodeByAddress(dataset, new Map([[key, { coord }]]), true);
        if (!patches.length) return;
        onPushEdit(patches);
        for (const p of patches) if (p.type !== "record") onDirty(p.type, p.id);
        setTick((v) => v + 1);
      },
    }),
    // placeUsesAt is identity-stable and reads the live tick itself, so the
    // share object never needs rebuilding for a count that is pulled lazily.
    [dataset, placeUsesAt, onPushEdit, onDirty],
  );

  /** The same lookup read for names rather than counts: who else the file puts
   *  at this house, listed in the coordinate panel. `navigate` opens one. */
  const placePeople = useMemo<PlacePeople>(
    () => ({ dataset, usesAt: placeUsesAt, onNavigate: navigate }),
    [dataset, placeUsesAt, navigate],
  );

  // Glyph-tagged parents' ages at this person's birth, for the BIRT row
  // ("Show ages" setting). First parent family with each role wins. Memoized
  // on the person's identity (replaced by rebuildIndividual on each of their
  // own edits) so the memoized EventList's prop stays stable across unrelated
  // ticks.
  // Hidden-map preference: an app setting (Settings → Display), so a user who
  // wants the full height for editing sets it once.
  const mapHidden = !settings.showEditMap;
  const toggleMapHidden = () => setSettings({ showEditMap: mapHidden });

  // The person's coordinate-carrying events (own + spouse-family), grouped
  // per location as coloured pins, plus their chronological life path — the
  // small map under the events list. Null when nothing is geocoded.
  const personMap = useMemo(() => {
    if (!person) return null;
    return personMapOf(dataset, person.id, t);
    // person is rebuilt (fresh identity) on each own edit; undoVersion covers
    // undo/redo; tick covers family-event edits, which replace the Family
    // object but not this person (same reason birthParentAges depends on it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset, person, undoVersion, tick, t]);

  // Parents' ages at the birth date the BIRT row shows (its own, or the one
  // a merge brings in).
  const birthParentAgesAt = useMemo(() => {
    if (!settings.showAge || !person) return undefined;
    const famsOf = person.childOf.map((famId) => dataset.families.get(famId));
    const fatherId = famsOf.find((f) => f?.husband)?.husband;
    const motherId = famsOf.find((f) => f?.wife)?.wife;
    // As the save will leave them: a confirmed parent's merged birth.
    const shown = (id: string | undefined) => {
      const indi = id ? dataset.individuals.get(id) : undefined;
      return indi && cardMergePreview ? cardMergePreview.person(indi) : indi;
    };
    const father = shown(fatherId);
    const mother = shown(motherId);
    const labels = isSameSexCouple(father, mother)
      ? { husband: t("event.age.parent"), wife: t("event.age.parent") }
      : { husband: t("event.age.father"), wife: t("event.age.mother") };
    return (birthDate: GedDate) => coupleAgesDisplay(father, mother, birthDate, labels, t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.showAge, person, dataset, cardMergePreview, t, tick]); // tick: parents' own dates can change without replacing `person`

  // Shared card context for relative PersonCards — one stable object, not a
  // per-card literal (which would defeat the memoized sections' prop equality).
  const cardRefCtx = useMemo(() => ({ dataset, onNavigate: navigate }), [dataset, navigate]);

  /** Trigger the "+ Add note" flow on a family's NotesEditor. */
  const onAddFamNote = useStableHandler((famId: string) => {
    setFamNoteAdd((prev) => ({ ...prev, [famId]: (prev[famId] ?? 0) + 1 }));
  });

  if (!person) {
    return (
      <div className="section open edit-view">
        <div className="section-body">
          <p className="gm-file main gm-data" title={`${t("tree.main")}: ${fileName}`}>{fileName}</p>
          <p className="muted">{t("edit.empty")}</p>
          {/* The only thing to do on a file with nobody in it, so it opens
              focused — Enter starts the first person. */}
          <button className="tree-open-btn edit-empty-add" autoFocus onClick={() => addStandalonePerson()}>
            <AddPersonIcon size={15} /> {t("edit.addNewPerson")}
          </button>
        </div>
      </div>
    );
  }

  const parentFamilies = person.childOf
    .map((famId) => dataset.families.get(famId))
    .filter((f): f is NonNullable<typeof f> => !!f);

  const spouseFamilies = familiesByMarriage(dataset, person.spouseOf);

  const lifespan = lifespanWithAge(person, settings.showAge);

  const startInfo = settings.showKinship && startId ? kinshipInfo(dataset, startId, selectedId!, t) : undefined;
  const startPersonName = startId
    ? formatName(dataset.individuals.get(startId)!)
    : undefined;
  const kinship = startInfo?.label;
  const kinshipLineage = lineageClass(startInfo?.lineage, startInfo?.direct);
  const kinshipTooltip = startInfo && startPersonName
    ? kinshipTooltipText(startInfo, startPersonName, t)
    : undefined;


  return (
    <CoordShareProvider value={coordShare}>
    <PlacePeopleProvider value={placePeople}>
    <PlaceLookupProvider value={placeLookup}>
    <AssocProvider value={assocApi}>
    <ResearchProvider value={research.api}>
    <EventMediaProvider value={eventMediaApi}>
    <CardMergePreviewContext.Provider value={cardMergePreview}>
    <div className="section open edit-view" onKeyDown={editFieldKeys}>
      <div className="section-body" ref={editBodyRef}>
        {/* The person's page beside the Wider family rail (under it when narrow).
            The page's own blocks keep their indentation below. */}
        <div className="edit-layout">
        <div className="edit-main">
        <div className="edit-parents">
          {/* One row per parent family, stacked and divided like the spouse
              families below — two families side by side read as one couple. */}
          <div className="edit-parent-groups">
            {(parentFamilies.length ? parentFamilies : [undefined]).map((fam, i) => (
              <ParentFamilyGroup
                key={fam?.id ?? `empty-${i}`}
                fam={fam}
                self={person}
                personId={person.id}
                dataset={dataset}
                t={t}
                navigate={navigate}
                pickingSlot={pickingSlot}
                setPickingSlot={setPickingSlot}
                connectRelative={connectRelative}
                addRelative={addRelative}
                handleDetachSpouseRole={handleDetachSpouseRole}
                handleDetachChild={handleDetachChild}
                cardRefCtx={cardRefCtx}
                decisionStatusById={decisionStatusById}
                changedPersonIds={changedPersonIds}
                startId={startId}
                startPersonName={startPersonName}
                relationsGen={relationsGenRef.current}
                undoVersion={undoVersion}
                pending={fam ? pendingByFam.get(fam.id) : pendingNewParents}
              />
            ))}
          </div>
          <div className="edit-actions">
            <BackButton
              label={t("edit.back")}
              shortcutHint="⌫"
              showLabel
              disabled={!canGoBack}
              onClick={goBack}
            />
            <button
              type="button"
              className="tree-open-btn edit-wider-toggle"
              aria-pressed={widerOpen}
              aria-controls="edit-wider"
              aria-label={t("edit.wider.title")}
              title={t(widerOpen ? "edit.wider.hide" : "edit.wider.show")}
              onClick={() => {
                setSearchOpen(false);
                setSettings({ widerFamily: { ...settings.widerFamily, open: !widerOpen } });
              }}
            >
              <RelativesIcon size={16} />
            </button>
            <button
              type="button"
              className="tree-open-btn edit-search-toggle"
              aria-pressed={searchOpen}
              aria-controls="edit-search"
              aria-label={t("indexSearch.title")}
              title={t(searchOpen ? "indexSearch.hide" : "indexSearch.tooltip")}
              onClick={() => {
                // The search takes the Relatives rail's place: one rail at a time.
                if (!searchOpen && settings.widerFamily.open) setSettings({ widerFamily: { ...settings.widerFamily, open: false } });
                setSearchOpen(!searchOpen);
              }}
            >
              <SearchIcon size={16} />
            </button>
          </div>
        </div>

        <div
          className={`edit-person ${mediaDragOver ? "media-drop-active" : ""}`}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setMediaDrop(true);
          }}
          onDragLeave={(e) => {
            if (leftTarget(e)) setMediaDrop(null);
          }}
          onDrop={handleMediaDrop}
        >
          {/* Under the card's top edge: the name, then the names, sex and ids
              below it, on the left; the person's own photos to their right,
              from the top — they take the room those short rows leave, not a
              row of their own; and at the far end the card's controls with
              the person's tasks under them. */}
          <div className="edit-person-top">
            <div className="edit-person-header">
              <NameEditor
                key={`name-${person.id}-${undoVersion}`}
                person={person}
                t={t}
                lifespan={lifespan}
                commit={commit}
                focusOnMount={focusNextField.current === "name"}
                onMounted={() => { focusNextField.current = null; }}
                onEnterPastName={() => setBirtFocusNonce((n) => n + 1)}
                mergeHighlight={mergeHighlight}
                hasMatch={!!matchCompareId}
                matchStatus={matchStatus}
                onToggleMatchStatus={toggleMatchStatus}
                kinship={
                  <StartPersonChip
                    t={t}
                    personId={person.id}
                    startId={startId}
                    startName={startPersonName}
                    kinship={kinship}
                    kinshipLineage={kinshipLineage}
                    kinshipTooltip={kinshipTooltip}
                    individuals={dataset.individuals}
                    onChange={changeStart}
                    onGoToStart={() => startId && navigate(startId)}
                  />
                }
                modified={changedPersonIds.has(person.id)}
              />
            </div>
            <div className="edit-person-facts-fields">
              <OtherNamesEditor
                key={`names-${person.id}-${undoVersion}`}
                person={person}
                t={t}
                commit={commit}
                showAddLink={!(person.links ?? []).length && !(person.sources ?? []).length && !mergeIncomingLinks.get("links")?.length && !mergeIncomingSources.get("links")?.length}
                onAddLink={() => setSourceDialogTarget({ kind: "individual" })}
                showAddNote={!notesAdded && !(person.noteRefs ?? []).some((r) => r.text.trim()) && !mergePreview.notes}
                onAddNote={() => setNotesAdded(true)}
                showAddMedia={!collectMediaRefs(person.raw, dataset.records).some((r) => mediaRefOnEvent(r, {}))}
                onAddMedia={() => handleAddMedia({ kind: "individual" })}
                addNameNonce={addNameNonce}
                showAddFsId={!fsIdAdded && !(person.fsids ?? []).length && !mergePreview.fsids}
                onAddFsId={() => setFsIdAdded(true)}
                marriedNameTag={marriedNameTag}
                version={writeVersion}
                mergeNames={mergeAdditionalNames}
                onTakeMergeNames={(then) => takePersonField("additionalNames", then)}
                mergeNickname={mergePreview.nickname ? { value: mergePreview.nickname, ...mergeActions("nickname") } : undefined}
                leadingControl={
                  <>
                    <SexToggle
                      key={`sex-${person.id}`}
                      person={person}
                      t={t}
                      commit={commit}
                      version={writeVersion}
                      merge={mergePreview.sex}
                      onDecide={() => skipMergeField("sex")}
                    />
                    <PrivateToggle
                      hint={altShiftLabel("L")}
                      on={!!person.private}
                      merge={mergePreview.private}
                      t={t}
                      target={t("edit.privateTarget.individual")}
                      onToggle={() => mergePreview.private
                        ? skipMergeField("private")
                        : commit((indi) => setPrivateFlag(indi.raw, !indi.private, privacyStyle, writeVersion))}
                    />
                  </>
                }
              />
              {((person.fsids ?? []).length > 0 || fsIdAdded || mergePreview.fsids) && (
                <FsIdEditor
                  key={`fsid-${person.id}-${undoVersion}`}
                  person={person}
                  preferredTag={fsIdTag}
                  addOnMount={fsIdAdded && !(person.fsids ?? []).length}
                  t={t}
                  commit={commit}
                  onEmptied={() => setFsIdAdded(false)}
                  merge={mergePreview.fsids && { ...mergePreview.fsids, ...mergeActions("fsid") }}
                />
              )}
              <ExternalIdChips
                exids={person.exids ?? []}
                t={t}
                commit={commit}
                merge={mergePreview.exids && { exids: mergePreview.exids, ...mergeActions("exid") }}
              />
              <TranslationChips
                items={(person.names[0]?.translations ?? []).map((tr) => ({ text: tr.full, lang: tr.lang }))}
                t={t}
                merge={mergePreview.translations && {
                  items: mergePreview.translations.map((tr) => ({ text: tr.full, lang: tr.lang })),
                  ...mergeActions("nameTranslations"),
                }}
              />
            </div>
            <PersonMedia
              // person.raw is mutated in place, so remount whenever this person
              // was rebuilt (fresh `Individual` identity → fresh nodeId) or a
              // shared OBJE record changed via another owner's edit (mediaGen),
              // to re-read the OBJE children (resolved files are blob-cached).
              key={`photos-${person.id}-${nodeId(person)}-${mediaGenRef.current}-${undoVersion}`}
              raw={person.raw}
              records={dataset.records}
              refCtx={mediaRefCtx}
              ownOnly
              editable={{
                onAdd: () => handleAddMedia({ kind: "individual" }),
                onDelete: (addr) => handleDeleteMedia({ kind: "individual" }, addr),
                onReorder: (from, to) => commit((indi) => reorderMedia(indi.raw, from, to, dataset.records)),
              }}
            />
            <div className="edit-person-side">
              <div className="edit-name-controls">
                {/* One switch for every long note on screen — the person's,
                    the families', the events' and their associates'. */}
                <button
                  type="button"
                  className="edit-notes-fold-toggle"
                  aria-pressed={notesFold.collapsed}
                  aria-label={t(notesFold.collapsed ? "edit.notesExpandAll" : "edit.notesCollapseAll")}
                  title={t(notesFold.collapsed ? "edit.notesExpandAllTooltip" : "edit.notesCollapseAllTooltip")}
                  onClick={() => setNotesCollapsed(!notesFold.collapsed)}
                >
                  <FoldNotesIcon size={16} folded={notesFold.collapsed} />
                </button>
                <button
                  type="button"
                  className="edit-delete-btn"
                  title={t("edit.deletePersonTooltip")}
                  aria-label={t("edit.deletePersonTooltip")}
                  onClick={handleDeletePerson}
                >
                  <TrashIcon />
                </button>
              </div>
              <ResearchSection
                filed={research.filed}
                t={t}
                onOpen={research.open}
                onToggleDone={research.toggleDone}
                onAdd={research.add}
              />
            </div>
          </div>
          {((person.links ?? []).length > 0 || (person.sources ?? []).length > 0 || (mergeIncomingLinks.get("links")?.length ?? 0) > 0 || (mergeIncomingSources.get("links")?.length ?? 0) > 0) && (
            <div className="edit-record-section">
              <LinksEditor
                key={`rlinks-${person.id}-${undoVersion}`}
                links={person.editableLinks ?? []}
                harvestedLinks={harvestedLinksOf(person.links, [...(person.editableLinks ?? []), ...(person.mediaLinks ?? [])])}
                mediaLinks={person.mediaLinks ?? []}
                sources={person.sources ?? []}
                incomingLinks={mergeIncomingLinks.get("links")}
                incomingSources={mergeIncomingSources.get("links")}
                incomingPageImages={mergeIncomingPageImages.get("links")}
                sectionLabel={t("field.sources")}
                t={t}
                onCommit={(links) => commit((indi) => setIndividualLinks(indi, links, recordLinkTag(dataset.records, indi.raw, formatOverrides)))}
                onAddSource={() => setSourceDialogTarget({ kind: "individual" })}
                onEditSource={(idx) => openEditSource(person.raw, idx, { kind: "individual", indi: person })}
                onOpenSourceDialog={setSourceDialogTarget}
                onAttachSource={({ sourceXref, page, quay }, extraPatches, links, pageObjeXref) =>
                  commit((indi) => {
                    attachSourceCitation(indi.raw, sourceXref, page, INDI_CHILD_ORDER, quay);
                    linkPageMedia(indi.raw, pageObjeXref, INDI_CHILD_ORDER);
                    setIndividualLinks(indi, links, recordLinkTag(dataset.records, indi.raw, formatOverrides));
                  }, extraPatches)
                }
                onOpenMediaLink={(url) => openMediaLink(person.raw, { kind: "individual", indi: person }, url)}
              />
            </div>
          )}
          {((person.noteRefs ?? []).some((r) => r.text.trim()) || notesAdded || mergePreview.notes) && (() => {
            // Refresh the baseline while the person is clean (its notes are the
            // saved state); keep it once edits begin so changed notes stay bold.
            const bl = noteBaselineRef.current;
            if (!changedPersonIds.has(person.id) || !bl.has(person.id)) {
              bl.set(person.id, (person.noteRefs ?? []).map((r) => r.text));
            }
            return (
              <div className="edit-record-section">
                <NotesEditor
                  // `mergeGen`: a taken-over incoming note is a new note to show.
                  key={`notes-${person.id}-${undoVersion}-${noteGenRef.current}-${mergeGen}`}
                  notes={person.noteRefs ?? []}
                  addOnMount={notesAdded && !(person.noteRefs ?? []).some((r) => r.text.trim())}
                  sectionLabel={t("field.notes")}
                  baselineNotes={bl.get(person.id)}
                  incoming={mergePreview.notes && { ...mergePreview.notes, ...mergeActions("notes") }}
                  t={t}
                  onCommit={(refs) => commit((indi, notes) => setNotes(notes, indi, refs))}
                />
              </div>
            );
          })()}
          {/* What the person never had leads their events. */}
          <NoEventsRow
            assertions={person.noEvents ?? []}
            t={t}
            onRemove={(tag) => commit((indi) => removeNegativeAssertion(indi.raw, tag))}
            merge={mergePreview.noEvents && { assertions: mergePreview.noEvents, ...mergeActions("noEvents") }}
          />
          <EventList
            key={person.id}
            person={person}
            t={t}
            commit={commit}
            openEditSource={openEditSource}
            openMediaLink={openMediaLink}
            onOpenSourceDialog={setSourceDialogTarget}
            placeSuggestions={placeSuggestions}
            placeToAddrs={placeToAddrs}
            placeCanonical={placeCanonical}
            addrCanonical={addrCanonical}
            agencySuggestions={agencySuggestions}
            agencyCanonical={agencyCanonical}
            causeSuggestions={causeSuggestions}
            causeCanonical={causeCanonical}
            tagSuggestions={tagSuggestions}
            placeCoords={placeCoords}
            placeForms={placeForms}
            pairCoords={pairCoords}
            mergeHighlight={mergeHighlight}
            mergeIncomingSources={mergeIncomingSources}
            mergeIncomingPageImages={mergeIncomingPageImages}
            mainMergeKeyBases={mainMergeKeyBases}
            mainMergeCompareKeys={mainMergeCompareKeys}
            mainMergeSortKeys={mainMergeSortKeys}
            extraMergeEvents={extraMergeEvents}
            onRejectIncomingEvent={rejectIncomingEvent}
            onMaterializeIncomingSources={materializeMergeEventSources}
            onResolveMergeField={resolveMergeFields}
            resolvedSessionFields={resolvedSessionFields}
            materializedEventIds={materializedEventIds}
            onMaterializeEventNode={markMaterializedEvent}
            pendingFocusNodeId={pendingFocusEventNodeId}
            birtFocusNonce={birtFocusNonce}
            birtDetailMenuNonce={detailMenuNonce}
            focusBirthOnMount={focusNextField.current === "birth"}
            rowFocus={rowFocus}
            undoVersion={undoVersion}
            mergeGen={mergeGen}
            birthParentAgesAt={birthParentAgesAt}
            onCopyEvent={onCopyIndividualEvent}
          />
          <EventAddRow
            groups={offeredEventGroups(eventOffer).map((g) => ({
              labelKey: g.labelKey,
              // Single-instance events the person already has leave the menu —
              // their quick button stays and leads to the existing row.
              tags: g.tags.filter((tg) => !(SINGLE_EVENT_TAGS.has(tg) && childrenByTag(person.raw, tg).length > 0)),
            })).filter((g) => g.tags.length > 0)}
            t={t}
            onAddEvent={addIndividualEvent}
            quickEventTags={settings.quickEventTags}
            addEventMenuNonce={addEventMenuNonce}
            recordedTags={
              new Set(
                (settings.quickEventTags ?? []).filter(
                  (tg) => SINGLE_EVENT_TAGS.has(tg) && childrenByTag(person.raw, tg).length > 0,
                ),
              )
            }
            trailing={
              <AddNoEventSelect
                assertions={person.noEvents ?? []}
                offer={NO_INDI_EVENT_TAGS}
                recordedTags={new Set(person.events.map((e) => e.tag))}
                t={t}
                tooltip={t("edit.noEvent.addTooltip")}
                onAdd={(tag) => commit((indi) => addNegativeAssertion(indi.raw, tag, writeVersion))}
              />
            }
          />
          {/* The association index is deferred like the suggestion bundle: it
              is a walk over every record, and no commit should pay for it in
              the same urgent render as the click that caused it. */}
          <AssociatesPanel
            person={person}
            dataset={dataset}
            namedBy={deferredDerivations?.associationIndex().get(person.id)}
            t={t}
            navigate={navigate}
          />
          {personMap && (
            <div className="edit-person-map">
              <div className="edit-person-map-head">
                {/* Icon + label. On a phone the label goes and the glyph stands
                    for it, so the legend can follow on the same line instead of
                    being pushed into a right-aligned block of its own. */}
                <button
                  className="edit-person-map-toggle"
                  onClick={toggleMapHidden}
                  aria-expanded={!mapHidden}
                  title={mapHidden ? t("edit.mapShow") : t("edit.mapHide")}
                  aria-label={mapHidden ? t("edit.mapShow") : t("edit.mapHide")}
                >
                  <MapIcon size={15} />
                  <span className="edit-person-map-toggle-label">
                    {mapHidden ? t("edit.mapShow") : t("edit.mapHide")}
                  </span>
                </button>
                {!mapHidden && (
                  <div className="edit-person-map-legend">
                    {personMap.kinds.map((k) => (
                      <span key={k} className="edit-map-legend-item">
                        <span className="map-kind-dot" style={{ background: `var(--map-${k})` }} />
                        {t(`map.kind.${k}`)}
                      </span>
                    ))}
                    {personMap.path && personMap.path.length > 1 && (
                      <span className="edit-map-legend-item">
                        <span className="edit-map-legend-line" />
                        {t("map.paths")}
                      </span>
                    )}
                  </div>
                )}
              </div>
              {!mapHidden && (
                <Suspense fallback={<div className="tools-geo-minimap" />}>
                  <MiniPlaceMap pins={personMap.pins} path={personMap.path} fitKey={person.id} />
                </Suspense>
              )}
            </div>
          )}
          {(() => {
            // The stamp the file itself records (CHAN or `_UPD`) — session
            // edits don't move it; it advances when a save writes new stamps.
            const lastChanged = lastChangedText(person.raw);
            return lastChanged ? (
              <div className="edit-person-changed" title={t("edit.lastChangedTip")}>
                {t("edit.lastChanged", { date: lastChanged })}
              </div>
            ) : null;
          })()}
        </div>

        <div className="edit-families">
          {(spouseFamilies.length ? spouseFamilies : [undefined]).map((fam, i) => (
            <FamilySection
              key={fam?.id ?? `empty-${i}`}
              fam={fam}
              personId={person.id}
              dataset={dataset}
              t={t}
              navigate={navigate}
              pickingSlot={pickingSlot}
              setPickingSlot={setPickingSlot}
              connectRelative={connectRelative}
              addRelative={addRelative}
              handleDetachSpouseRole={handleDetachSpouseRole}
              handleDetachChild={handleDetachChild}
              cardRefCtx={cardRefCtx}
              decisionStatusById={decisionStatusById}
              changedPersonIds={changedPersonIds}
              startId={startId}
              startPersonName={startPersonName}
              relationsGen={relationsGenRef.current}
              undoVersion={undoVersion}
              noteGen={noteGenRef.current}
              commitFamily={commitFamily}
              openEditSource={openEditSource}
              openMediaLink={openMediaLink}
              onOpenSourceDialog={setSourceDialogTarget}
              onAddFamNote={onAddFamNote}
              markFamilyTagRetagged={markFamilyTagRetagged}
              dismissExtraEvent={dismissExtraEvent}
              onCopyFamilyEvent={onCopyFamilyEvent}
              famMergeKeyBase={fam ? familyKeyBaseById.get(fam.id) : undefined}
              mergePreview={fam ? mergeFamilyPreviews.get(fam.id) : undefined}
              famEventInstances={fam ? mergeFamilyEventInstances.get(fam.id) : undefined}
              takeMergeField={takeMergeField}
              skipMergeField={skipMergeField}
              pending={fam ? pendingByFam.get(fam.id) : undefined}
              mergeHighlight={mergeHighlight}
              mergeIncomingSources={mergeIncomingSources}
              mergeIncomingLinks={mergeIncomingLinks}
              mergeIncomingPageImages={mergeIncomingPageImages}
              resolvedSessionFields={resolvedSessionFields}
              placeSuggestions={placeSuggestions}
              placeToAddrs={placeToAddrs}
              placeCanonical={placeCanonical}
              addrCanonical={addrCanonical}
              agencySuggestions={agencySuggestions}
              agencyCanonical={agencyCanonical}
              causeSuggestions={causeSuggestions}
              causeCanonical={causeCanonical}
              tagSuggestions={tagSuggestions}
            placeCoords={placeCoords}
            placeForms={placeForms}
            pairCoords={pairCoords}
              pendingFocusFamEventKey={pendingFocusFamEventKey}
              setPendingFocusFamEventKey={setPendingFocusFamEventKey}
              famNoteAddCount={fam ? famNoteAdd[fam.id] : undefined}
              mergeGen={mergeGen}
            />
          ))}
          {pendingNewFamilies.map((links) => (
            <PendingFamilyGroup key={links[0].famId} links={links} dataset={dataset} t={t} navigate={navigate} cardRefCtx={cardRefCtx} />
          ))}
          {spouseFamilies.length > 0 &&
            spouseFamilies.every((f) => (f.husband === person.id ? f.wife : f.husband)) && (
              <NewUnionSection
                personId={person.id}
                dataset={dataset}
                t={t}
                pickingSlot={pickingSlot}
                setPickingSlot={setPickingSlot}
                connectRelative={connectRelative}
                addRelative={addRelative}
              />
            )}
        </div>
        </div>
        {searchOpen ? (
          <PersonSearch
            key={`search-${person.id}`}
            person={person}
            dataset={dataset}
            onCite={(url) => setSourceDialogTarget({ kind: "individual", text: url })}
            onCopy={copyFromIndex}
          />
        ) : (
          <WiderFamilyPanel
            dataset={dataset}
            personId={person.id}
            navigate={navigate}
            relationsGen={relationsGenRef.current}
          />
        )}
        </div>
      </div>
      {research.dialog}
      <AddSourceDialog
        isOpen={sourceDialogTarget !== null}
        onClose={() => setSourceDialogTarget(null)}
        onAdd={handleAddSource}
        dataset={dataset}
        t={t}
        editing={editingSourceDialog}
        initialText={sourceDialogTarget?.kind === "individual" ? sourceDialogTarget.text : undefined}
        citeXref={sourceDialogTarget?.kind === "cite" ? sourceDialogTarget.sourceXref : undefined}
      />
      <AddMediaDialog
        isOpen={mediaPickerOpen}
        onClose={() => setMediaPickerOpen(false)}
        onAdd={(picked) => {
          const { owner, at } = mediaAddTarget;
          for (const p of picked) addMediaTo(owner, p.path, p.existingXref, undefined, at);
          if (picked.length === 1) openLastMedia(owner, at);
        }}
        dataset={dataset}
        t={t}
      />
      {copyEventRequest && (
        <CopyEventDialog
          request={copyEventRequest}
          dataset={dataset}
          t={t}
          onCancel={() => setCopyEventRequest(null)}
          onConfirm={(ids) => { applyCopyEvent(copyEventRequest, ids); setCopyEventRequest(null); }}
        />
      )}
      {mediaLinkTarget && (
        <MediaLinkDialog
          url={mediaLinkTarget.url}
          t={t}
          onClose={() => setMediaLinkTarget(null)}
          onSave={(newUrl) => {
            commitWithSourceDiff(mediaLinkTarget.owner, () => setMediaLinkUrl(dataset, mediaLinkTarget.container, mediaLinkTarget.url, newUrl));
            setMediaLinkTarget(null);
          }}
          onRemove={() => {
            commitRemoveMediaLink(mediaLinkTarget.container, mediaLinkTarget.owner, mediaLinkTarget.url);
            setMediaLinkTarget(null);
          }}
        />
      )}
      {pendingConfirm && (
        <ConfirmDialog
          message={pendingConfirm.message}
          confirmLabel={pendingConfirm.confirmLabel}
          danger={pendingConfirm.danger ?? true}
          onConfirm={() => { pendingConfirm.action(); setPendingConfirm(null); }}
          onCancel={() => setPendingConfirm(null)}
        />
      )}
    </div>
    </CardMergePreviewContext.Provider>
    </EventMediaProvider>
    </ResearchProvider>
    </AssocProvider>
    </PlaceLookupProvider>
    </PlacePeopleProvider>
    </CoordShareProvider>
  );
}
