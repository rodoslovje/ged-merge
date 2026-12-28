import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Dataset, Sex } from "../../gedcom/types";
import { firstChild } from "../../gedcom/node";
import { collectLocalMediaFiles } from "../../tools/mediaFiles";
import { applyPassSafely } from "../../tools/passSafety";
import { EDITABLE_FAM_EVENT_TAGS, FAM_EVENT_TAG_ORDER, INDI_EVENT_TAG_ORDER, carriesLineValue, isNonStandardTag, standardConversionTarget } from "../../gedcom/eventTags";
import { eventMenuLabel } from "../EventGlyph";
import { offeredEventGroups, offersEventTag } from "../edit/editConstants";
import { useFormatOverrides, useTargetFormat } from "../TargetFormatContext";
import { writeVersionOf } from "../../normalize/formatOverrides";
import { additionalNameTypes, nameTypeLabel } from "../../match/relatives";
import { NAME_TYPES_551, NAME_TYPES_70 } from "../../gedcom/name";
import { RESEARCH_KINDS, type ResearchKind } from "../../gedcom/research";
import { inLanguage, vendorTagInfo } from "../../gedcom/vendorTags";
import {
  ANY_EVENT,
  ANY_VENDOR_EVENT,
  applyBatchAction,
  startBatchRows,
  type BatchRow,
  computeKinship,
  computeLineSides,
  customTagValueLists,
  customTagValues,
  matchesBatch,
  previewBirthEstimateDates,
  previewMarriageEstimates,
  previewMarriedNames,
  readMarriedNames,
  BATCH_ACTION_KINDS,
  BATCH_CRITERION_KINDS,
  type BatchActionSpec,
  type BatchContext,
  type BatchCriterion,
  type EventMode,
  type FamilyEventMode,
  type SavedBatchFilter,
} from "../../tools/batch";
import { fullTextLookup } from "../globalSearch";
import type { RecordPatch } from "../historyTypes";
import { useNameOf, useSettings } from "../SettingsContext";
import { displayDateText } from "../../gedcom/dateDisplay";
import { createKinshipResolver, lineageClass } from "../../match/kinship";
import { useDatasetDerivations } from "../DatasetDerivations";
import { PersonLink } from "../PersonLink";
import { useVirtualList } from "../useVirtualList";
import { DropdownMenu, SelectMenu, type DropdownGroup } from "../DropdownMenu";
import { useConfirmDialog } from "../useConfirmDialog";
import { SearchSelect } from "../SearchSelect";
import { useMediaFolder } from "../MediaFolderContext";
import { basename, sameMediaFile } from "../mediaPath";
import { ToolsIntro, ToolsLoading } from "./shared";
import { useSlicedBuild } from "../useSlicedBuild";

/**
 * Tools → Normalize & batch → Batch actions: stackable filters over the whole
 * file, a reviewable match list with per-person checkboxes, and one action
 * applied to every selected match as a single undo step. Filters (with their
 * action) can be saved by name; the saved list shows how many people currently
 * match each one, so a recurring chore ("new people still missing the
 * placeholder image?") is answered at a glance.
 */

/** The "Add filter" menu's sections. Keyed by kind, so a new filter kind
 *  fails to compile until it is given a group. */
const CRITERION_GROUP: Record<BatchCriterion["kind"], "person" | "family" | "text" | "records"> = {
  name: "person", nameField: "person", nameType: "person", sex: "person", birthYear: "person", age: "person", living: "person",
  event: "person", deathCause: "person",
  familyEvent: "family", relation: "family", kinship: "family", line: "family",
  place: "text", note: "text", anyField: "text",
  media: "records", sources: "records", private: "records", privateNote: "records", tag: "records",
};
const CRITERION_GROUPS = (["person", "family", "text", "records"] as const).map((id) => ({
  id,
  kinds: BATCH_CRITERION_KINDS.filter((k) => CRITERION_GROUP[k] === id),
}));

interface Props {
  dataset: Dataset;
  /** Content version of the dataset (see ToolsView) — rows rebuild when it moves. */
  editVersionRef: { readonly current: number };
  /** True while this section is the visible one. */
  active: boolean;
  onNavigate: (id: string) => void;
  /** Apply the action's patches through the app's undo stack. */
  onApplyPatches: (patches: RecordPatch[]) => number;
  /** The app-wide start person — home base for the family-line filter. */
  startId?: string;
}

/** One pickable image: a distinct local file, with its shared record when one holds it. */
interface MediaOption {
  key: string;
  file: string;
  xref?: string;
  title?: string;
}

const NEW_KEY = "__new";

function mediaOptionKey(o: { xref?: string; file?: string }): string {
  return o.xref ? `x:${o.xref}` : `f:${o.file?.toLowerCase() ?? ""}`;
}

/** The select value showing a stored media reference: its option, "new", or unset. */
function mediaPickValue(ref: { xref?: string; file?: string }, options: MediaOption[]): string {
  const opt = options.find(
    (o) => (ref.xref && o.xref === ref.xref) || (!!ref.file && o.file.toLowerCase() === ref.file.toLowerCase()),
  );
  if (opt) return mediaOptionKey(opt);
  return ref.xref || ref.file ? NEW_KEY : "";
}

/** A name type as the menus show it: its translated name, followed by the
 *  file's own word when no GEDCOM version defines it — the way a non-standard
 *  event shows its tag. */
function nameTypeMenuLabel(type: string, t: (key: string) => string): string {
  const label = nameTypeLabel(type, t);
  const standard = NAME_TYPES_551.has(type) || NAME_TYPES_70.has(type.toUpperCase());
  return standard || label === type ? label : `${label} (${type})`;
}

/** Stable empty rows for the renders before the build has finished. */
const NO_ROWS: BatchRow[] = [];
const NO_MEDIA: MediaOption[] = [];

/** The most values a custom tag may have for them to be offered as a list;
 *  past that the value is typed. */
const TAG_VALUE_LIST_MAX = 60;

/**
 * The value a custom tag's lines are narrowed by: a pick from the tag's own
 * values where they make a short list (a label's titles), else free text (an
 * id). A tag whose lines carry no value (a bare flag) has nothing to pick.
 */
function TagValueField({
  values,
  text,
  value,
  onChange,
}: {
  /** The tag's distinct values; null when too many to list. */
  values: string[] | null | undefined;
  text?: string;
  value?: string;
  onChange: (next: { text?: string; value?: string }) => void;
}) {
  const { t } = useTranslation();
  if (values && values.every((v) => v === "")) return null;
  if (!values) {
    return (
      <input
        className="batch-input"
        value={text ?? ""}
        placeholder={t("tools.batch.tag.valuePlaceholder")}
        aria-label={t("tools.batch.tag.valuePlaceholder")}
        onChange={(e) => onChange({ text: e.target.value || undefined })}
      />
    );
  }
  const ANY = "\u0000any";
  const listed = value !== undefined && !values.includes(value) ? [value, ...values] : values;
  return (
    <SelectMenu
      className="batch-select"
      value={value ?? ANY}
      onChange={(v) => onChange({ value: v === ANY ? undefined : v })}
      options={[
        { value: ANY, label: t("tools.batch.tag.anyValue") },
        ...listed.filter((v) => v !== "").map((v) => ({ value: v, label: v })),
      ]}
    />
  );
}

/** A custom tag as a menu shows it: the tag, and what it means where the
 *  registry of programs' tags knows it. */
function tagMenuLabel(tag: string, lang: string): string {
  const info = vendorTagInfo(tag);
  return info ? `${tag} · ${inLanguage(info.meaning, lang)}` : tag;
}

export function BatchSection({ dataset, editVersionRef, active, onNavigate, onApplyPatches, startId }: Props) {
  const { t } = useTranslation();
  const formatOverrides = useFormatOverrides();
  const derivations = useDatasetDerivations();
  const nameOf = useNameOf();
  const { settings } = useSettings();
  // The estimate previews quote dates as the screen shows them.
  const dateDisplay = settings.dateDisplay;

  // Rows rebuild when the file content moves: any render while visible (tab
  // return, an undo/redo elsewhere, this panel's own apply) re-reads the
  // version counter, adjusting state during render per the React pattern —
  // guarded so it only fires when the version actually moved.
  const [ver, setVer] = useState(() => editVersionRef.current);
  if (active && ver !== editVersionRef.current) setVer(editVersionRef.current);

  // Built in slices: seconds of work on a file of half a million people, with
  // the page painting in between. `ver` stands in for in-place dataset edits.
  const rowsBuild = useSlicedBuild(() => startBatchRows(dataset, nameOf), [dataset, nameOf, ver]);
  const rows = rowsBuild.result ?? NO_ROWS;
  const [criteria, setCriteria] = useState<BatchCriterion[]>([]);
  const [saved, setSaved] = useState<SavedBatchFilter[]>(loadSavedFilters);
  // The two walks over the whole file relative to the start person — 2.4 s
  // together on a file of half a million people — are made only once a
  // filter asks for them, in the builder or among the saved ones (whose
  // counts are shown): most visits use neither.
  const asks = (kind: BatchCriterion["kind"]) =>
    criteria.some((c) => c.kind === kind) || saved.some((f) => f.criteria.some((c) => c.kind === kind));
  const wantsLine = asks("line");
  const wantsKinship = asks("kinship");
  const lineSides = useMemo(
    () => (startId && wantsLine ? computeLineSides(dataset, startId) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
    [dataset, startId, ver, wantsLine],
  );
  const kinship = useMemo(
    () => (startId && wantsKinship ? computeKinship(dataset, startId) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
    [dataset, startId, ver, wantsKinship],
  );
  /** Kinship-to-start labels for the result rows ("Show kinship" setting),
   *  resolved lazily per rendered row and cached inside the resolver. */
  const kinshipResolver = useMemo(
    () =>
      settings.showKinship && startId
        ? (derivations?.kinship(startId) ?? createKinshipResolver(dataset, startId, t))
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
    [dataset, startId, settings.showKinship, t, ver],
  );
  const fullText = useMemo(
    () => fullTextLookup(dataset),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
    [dataset, ver],
  );
  const ctx: BatchContext = useMemo(() => ({ lineSides, kinship, fullText }), [lineSides, kinship, fullText]);

  /** Tags offered by the event filter: the life-cycle basics plus whatever
   *  the file actually uses, in canonical order. */
  const eventOptions = useMemo(() => {
    const present = new Set<string>(["BIRT", "BAPM", "DEAT", "BURI", "OCCU", "RESI"]);
    for (const r of rows) for (const tag of r.eventTags) present.add(tag);
    return INDI_EVENT_TAG_ORDER.filter((tag) => present.has(tag));
  }, [rows]);
  /** Non-standard family-event tags the unions use (`SEPA`). */
  const familyVendorOptions = useMemo(() => {
    const present = new Set<string>();
    for (const r of rows) for (const tag of r.familyEventTags) if (isNonStandardTag(tag)) present.add(tag);
    return [...present].filter((tag) => !eventOptions.includes(tag));
  }, [rows, eventOptions]);
  /** Non-standard tags the file actually uses, a person's and then a
   *  family's — the convert action's sources. */
  const vendorEventOptions = useMemo(
    () => [...eventOptions.filter(isNonStandardTag), ...familyVendorOptions],
    [eventOptions, familyVendorOptions],
  );
  /** Tags offered by the family-event filter: marriage always (the point of the
   *  filter is finding unions without it), the custom event (narrowed by its
   *  name in a text field) plus whatever the file's unions use. */
  const familyEventOptions = useMemo(() => {
    const present = new Set<string>(["MARR", "EVEN"]);
    for (const r of rows) for (const tag of r.familyEventTags) present.add(tag);
    return FAM_EVENT_TAG_ORDER.filter((tag) => present.has(tag));
  }, [rows]);

  /** Types of the additional names the file carries — the name-type
   *  filter's choices and the type conversion's sources. */
  const nameTypeOptions = useMemo(() => {
    const present = new Set<string>();
    for (const r of rows) for (const type of r.nameTypes) present.add(type);
    return [...present].sort();
  }, [rows]);

  /** Custom tags the file's people carry — the tag filter's choices and the
   *  task conversion's sources. */
  const tagOptions = useMemo(() => {
    const present = new Set<string>();
    for (const r of rows) for (const l of r.customTags) present.add(l.tag);
    return [...present].sort();
  }, [rows]);

  /** Per custom tag, its values as a pick list (null: too many to list). */
  const tagValueLists = useMemo(() => customTagValueLists(rows, TAG_VALUE_LIST_MAX), [rows]);

  const [action, setAction] = useState<BatchActionSpec | null>(null);
  /** Unchecked match ids — everyone matching is selected by default. */
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const { confirmDialog, confirmDialogElement } = useConfirmDialog();
  const [done, setDone] = useState<{ changed: number; skipped: number } | null>(null);
  const [saveName, setSaveName] = useState("");
  /** The saved filter currently loaded into the builder — its conditions and
   *  action show below. Cleared as soon as the builder is edited by hand. */
  const [selectedSavedId, setSelectedSavedId] = useState<string | null>(null);

  const results = useMemo(() => rows.filter((r) => matchesBatch(r, criteria, ctx)), [rows, criteria, ctx]);
  const targets = useMemo(() => results.filter((r) => !excluded.has(r.id)), [results, excluded]);
  /** The name types the people the action will run on actually carry: what a
   *  conversion can start from. Offering every type in the file let the reader
   *  pick one none of them has — and the action then changed nobody. */
  const targetNameTypes = useMemo(() => {
    const present = new Set<string>();
    for (const r of targets) for (const type of r.nameTypes) present.add(type);
    return present.size ? [...present].sort() : nameTypeOptions;
  }, [targets, nameTypeOptions]);
  const savedCounts = useMemo(
    () => saved.map((f) => rows.filter((r) => matchesBatch(r, f.criteria, ctx)).length),
    [saved, rows, ctx],
  );

  // Listing every local media file reads the whole file too (0.6 s on half a
  // million people), so it waits for a media filter or action — chosen here
  // or kept in a saved filter, whose references are checked against the list.
  const wantsMedia =
    asks("media") ||
    action?.kind === "addMedia" ||
    action?.kind === "removeMedia" ||
    saved.some((f) => f.action?.kind === "removeMedia");
  const mediaOptions = useMemo<MediaOption[]>(() => {
    if (!wantsMedia) return NO_MEDIA;
    const sharedByFile = new Map<string, string>();
    for (const rec of dataset.records) {
      if (rec.tag !== "OBJE" || !rec.xref) continue;
      const f = firstChild(rec, "FILE")?.value?.trim().toLowerCase();
      if (f && !sharedByFile.has(f)) sharedByFile.set(f, rec.xref);
    }
    return collectLocalMediaFiles(dataset).map((f) => ({
      key: "",
      file: f.file,
      xref: sharedByFile.get(f.file.toLowerCase()),
      title: f.title,
    })).map((o) => ({ ...o, key: mediaOptionKey(o) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
  }, [dataset, ver, wantsMedia]);

  /** Images in the connected media folder that the file does not use yet —
   *  offered by the attach action beside the file's own, so a picture already
   *  in the folder is picked rather than its path typed. Re-read when the
   *  panel shows, so files copied in meanwhile appear. */
  const { listMediaFiles } = useMediaFolder();
  const [folderPaths, setFolderPaths] = useState<string[]>([]);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    listMediaFiles().then((paths) => {
      if (!cancelled) setFolderPaths(paths);
    }, () => {});
    return () => {
      cancelled = true;
    };
  }, [active, listMediaFiles]);
  const folderMediaOptions = useMemo<MediaOption[]>(() => {
    const byName = new Map<string, MediaOption[]>();
    for (const o of mediaOptions) {
      const name = basename(o.file).toLowerCase();
      byName.set(name, [...(byName.get(name) ?? []), o]);
    }
    return folderPaths
      .filter((p) => !(byName.get(basename(p).toLowerCase()) ?? []).some((o) => sameMediaFile(o.file, p)))
      .map((file) => ({ key: mediaOptionKey({ file }), file }));
  }, [folderPaths, mediaOptions]);

  /** What the media filter offers: the file's own images and the media
   *  folder's — the same list the attach action picks from. */
  const pickableMedia = useMemo(() => [...mediaOptions, ...folderMediaOptions], [mediaOptions, folderMediaOptions]);

  const sourceOptions = useMemo(() => {
    const list: Array<{ xref: string; title: string }> = [];
    for (const rec of dataset.records) {
      if (rec.tag !== "SOUR" || !rec.xref) continue;
      list.push({ xref: rec.xref, title: firstChild(rec, "TITL")?.value?.trim() || rec.xref });
    }
    return list.sort((a, b) => a.title.localeCompare(b.title));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
  }, [dataset, ver]);

  /** Per-row preview of the birth-estimate action: what each checked person
   *  would get (no entry = would be skipped). Recomputed when the selection
   *  changes — unchecking a sibling re-spaces the others, as applying would. */
  const birthPreview = useMemo(() => {
    if (action?.kind !== "estimateBirth") return null;
    return new Map(
      [...previewBirthEstimateDates(dataset, targets.map((r) => r.id))].map(([id, date]) => [id, { text: `→ ${displayDateText(date)}` }]),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
  }, [action?.kind, dataset, targets, ver, dateDisplay]);

  /** Per-row preview of the married-name action: the surnames the person would
   *  end up carrying, plus the doubt that left the row unchecked. Computed over
   *  every match, not just the checked ones — an unchecked row has to show what
   *  re-checking it would write. */
  const marriedPreview = useMemo(() => {
    if (action?.kind !== "addMarriedName") return null;
    return new Map(
      [...previewMarriedNames(dataset, results.map((r) => r.id))].map(([id, sources]) => {
        const { surnames, doubt } = readMarriedNames(sources);
        return [id, { text: `→ ${surnames.join(", ")}`, note: doubt ? t(`tools.batch.doubt.${doubt}`) : undefined }];
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
  }, [action?.kind, dataset, results, t, ver]);

  /** Per-row preview of the marriage estimate: the date each of the person's
   *  unions would get — one per marriage, so a person married twice shows two,
   *  each named by the partner. A family shared by two checked partners shows
   *  on both. */
  const marriagePreview = useMemo(() => {
    if (action?.kind !== "estimateMarriage") return null;
    const byFamily = previewMarriageEstimates(dataset, targets.map((r) => r.id));
    const out = new Map<string, { text: string }>();
    for (const r of targets) {
      const fams = (dataset.individuals.get(r.id)?.spouseOf ?? []).filter((f) => byFamily.has(f));
      const dates = fams.map((f) => {
        const date = displayDateText(byFamily.get(f)!);
        if (fams.length === 1) return date;
        const fam = dataset.families.get(f)!;
        const partner = dataset.individuals.get((fam.husband === r.id ? fam.wife : fam.husband) ?? "");
        return partner ? `${date} (${nameOf(partner)})` : date;
      });
      if (dates.length) out.set(r.id, { text: `→ ${dates.join(", ")}` });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver stands in for in-place dataset edits
  }, [action?.kind, dataset, targets, nameOf, ver, dateDisplay]);

  const rowPreview: Map<string, { text: string; note?: string }> | null = birthPreview ?? marriedPreview ?? marriagePreview;
  /** The married-name preview speaks for unchecked rows too (see above). */
  const previewUnchecked = action?.kind === "addMarriedName";

  const virtual = useVirtualList({ count: results.length, estimate: 30, itemsKey: results });

  /**
   * The rows an action wants left unchecked when it arrives: the married-name
   * action starts with the doubtful people deselected — no marriage recorded,
   * the couple noted as partners, or children carrying the mother's surname.
   * The verdict only *seeds* the selection; from then on the set is the
   * researcher's, and re-checking a row means the surname does get written.
   */
  function seedExclusions(nextCriteria: BatchCriterion[], nextAction: BatchActionSpec | null): ReadonlySet<string> {
    if (nextAction?.kind !== "addMarriedName") return new Set();
    const ids = rows.filter((r) => matchesBatch(r, nextCriteria, ctx)).map((r) => r.id);
    const doubtful = new Set<string>();
    for (const [id, sources] of previewMarriedNames(dataset, ids)) {
      if (!readMarriedNames(sources).evidenced) doubtful.add(id);
    }
    return doubtful;
  }

  function resetReview(nextCriteria = criteria, nextAction = action) {
    setExcluded(seedExclusions(nextCriteria, nextAction));
    setDone(null);
  }
  function changeCriteria(next: BatchCriterion[]) {
    setCriteria(next);
    setSelectedSavedId(null);
    resetReview(next);
  }
  function changeAction(next: BatchActionSpec | null) {
    setAction(next);
    setSelectedSavedId(null);
    // A new action re-seeds the selection: the previous one's doubts are not
    // this one's, and a hand-picked selection belongs to the action it was made for.
    setExcluded(seedExclusions(criteria, next));
    setDone(null);
  }

  /** Start over: no filters, no action, no saved filter selected. */
  function clearAll() {
    setCriteria([]);
    setAction(null);
    setSelectedSavedId(null);
    resetReview([], null);
  }

  const filterGroups = useMemo<DropdownGroup[]>(
    () =>
      CRITERION_GROUPS.map((g) => ({
        label: t(`tools.batch.group.${g.id}`),
        items: g.kinds.map((k) => ({ value: k, label: t(`tools.batch.crit.${k}`) })),
      })),
    [t],
  );

  function addCriterion(kind: BatchCriterion["kind"]) {
    const fresh: Record<BatchCriterion["kind"], BatchCriterion> = {
      name: { kind: "name", text: "" },
      nameField: { kind: "nameField", field: "surname", mode: "lacks" },
      nameType: { kind: "nameType", type: nameTypeOptions[0] ?? "aka", mode: "has" },
      sex: { kind: "sex", value: "F" },
      birthYear: { kind: "birthYear" },
      age: { kind: "age", op: "lt", years: 20 },
      living: { kind: "living", value: true },
      event: { kind: "event", tag: "BIRT", mode: "lacks" },
      deathCause: { kind: "deathCause", mode: "has" },
      familyEvent: { kind: "familyEvent", tag: "MARR", mode: "lacks" },
      relation: { kind: "relation", rel: "spouse", mode: "has" },
      kinship: { kind: "kinship", rel: "blood" },
      place: { kind: "place", text: "" },
      note: { kind: "note", text: "" },
      anyField: { kind: "anyField", text: "" },
      private: { kind: "private", value: true },
      privateNote: { kind: "privateNote", mode: "has" },
      media: { kind: "media", mode: "none" },
      sources: { kind: "sources", mode: "none" },
      line: { kind: "line", side: "maternal" },
      tag: { kind: "tag", tag: tagOptions[0] ?? "", mode: "has" },
    };
    changeCriteria([...criteria, fresh[kind]]);
  }

  const actionReady =
    action !== null &&
    (action.kind === "addMedia"
      ? !!(action.xref || action.file.trim())
      : action.kind === "addSource"
        ? !!(action.xref || action.title?.trim())
        : action.kind === "markDeceased" || action.kind === "estimateBirth" || action.kind === "estimateMarriage" ||
            action.kind === "addMarriedName"
          ? true
          : action.kind === "convertEvent"
            ? !!(action.fromTag && action.toTag && action.fromTag !== action.toTag)
            : action.kind === "convertNameType"
              ? !!(action.fromType && action.toType && (action.fromType !== action.toType || action.phrase?.trim()))
              : action.kind === "tagToTask"
                ? !!action.tag
                : action.kind === "removeEventNote"
                  ? !!(action.tag && action.text.trim())
                  : !!(action.xref || action.file?.trim()));

  function apply() {
    if (!action || !actionReady || targets.length === 0) return;
    const ids = targets.map((r) => r.id);
    // A throw partway puts the targets back as they were (see applyPassSafely).
    const res = applyPassSafely(dataset, (journal) => {
      for (const id of ids) journal.touch(id);
      return applyBatchAction(dataset, ids, action, writeVersionOf(formatOverrides), formatOverrides);
    });
    if (res.patches.length > 0) onApplyPatches(res.patches);
    setDone({ changed: res.changed, skipped: res.skipped });
    // Re-seeded, not cleared: whoever the action still doubts stays unchecked.
    setExcluded(seedExclusions(criteria, action));
    setVer(editVersionRef.current);
  }

  function persist(next: SavedBatchFilter[]) {
    setSaved(next);
    storeSavedFilters(next);
  }
  function saveCurrent() {
    const name = saveName.trim();
    if (!name || criteria.length === 0) return;
    const entry: SavedBatchFilter = {
      id: crypto.randomUUID(),
      name,
      criteria,
      ...(action && actionReady ? { action } : {}),
    };
    // Saving under an existing name replaces that filter.
    persist([...saved.filter((f) => f.name !== name), entry]);
    setSaveName("");
    setSelectedSavedId(entry.id);
  }
  function loadFilter(f: SavedBatchFilter) {
    setCriteria(f.criteria);
    setAction(f.action ?? null);
    setSelectedSavedId(f.id);
    resetReview(f.criteria, f.action ?? null);
  }

  /** Whether a saved filter's media/source/line references resolve in this file. */
  function refsResolve(f: SavedBatchFilter): boolean {
    const mediaExists = (xref?: string, file?: string) =>
      mediaOptions.some((o) => (xref && o.xref === xref) || (!!file && o.file.toLowerCase() === file.toLowerCase()));
    for (const c of f.criteria) {
      if (c.kind === "media" && (c.mode === "has" || c.mode === "lacks") && !mediaExists(c.xref, c.file)) return false;
      if (c.kind === "line" && !lineSides) return false;
      if (c.kind === "kinship" && !kinship) return false;
    }
    const a = f.action;
    if (a?.kind === "removeMedia" && !mediaExists(a.xref, a.file)) return false;
    if (a?.kind === "convertEvent" && !vendorEventOptions.includes(a.fromTag)) return false;
    if (a?.kind === "convertNameType" && !nameTypeOptions.includes(a.fromType)) return false;
    if (a?.kind === "tagToTask" && !tagOptions.includes(a.tag)) return false;
    if (a?.kind === "addSource" && a.xref && !a.title && !sourceOptions.some((s) => s.xref === a.xref)) return false;
    return true;
  }

  const needsStart =
    (criteria.some((c) => c.kind === "line") && !lineSides) ||
    (criteria.some((c) => c.kind === "kinship") && !kinship);

  if (!rowsBuild.result) {
    return <ToolsLoading label={t("tools.running")} progress={{ done: Math.round(rowsBuild.progress * 100), total: 100 }} />;
  }

  return (
    <div className="batch-section">
      {confirmDialogElement}
      <ToolsIntro>{t("tools.batch.intro")}</ToolsIntro>

      {/* Saved filters, filters, action and save in the left column, the
          matches beside them on the right (below them on a narrow screen). */}
      <div className="batch-grid">
      <div className="batch-controls">
      {saved.length > 0 && (
        <div className="batch-saved">
          <div className="batch-block-title">{t("tools.batch.saved")}</div>
          <ul className="batch-saved-list">
            {saved.map((f, i) => (
              <li key={f.id} className={`batch-saved-row ${selectedSavedId === f.id ? "active" : ""}`}>
                <button className="batch-saved-load" onClick={() => loadFilter(f)} title={t("tools.batch.load")}>
                  <span className="batch-saved-name">{f.name}</span>
                  <span className={`batch-saved-count ${savedCounts[i] > 0 ? "batch-count-live" : ""}`}>
                    {savedCounts[i]}
                  </span>
                </button>
                {!refsResolve(f) && (
                  <span className="batch-saved-warn" title={t("tools.batch.missingRefs")}>⚠</span>
                )}
                <button
                  className="batch-remove"
                  onClick={() => {
                    persist(saved.filter((s) => s.id !== f.id));
                    if (selectedSavedId === f.id) setSelectedSavedId(null);
                  }}
                  title={t("tools.batch.deleteSaved")}
                  aria-label={t("tools.batch.deleteSaved")}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="batch-builder">
        <div className="batch-block-title batch-title-row">
          {t("tools.batch.filters")}
          {(criteria.length > 0 || action) && (
            <button className="batch-bar-btn" onClick={clearAll}>
              {t("tools.batch.clearAll")}
            </button>
          )}
        </div>
        {criteria.length === 0 && <p className="batch-hint">{t("tools.batch.noFilters")}</p>}
        <ul className="batch-crit-list">
          {criteria.map((c, i) => (
            <CriterionRow
              key={i}
              c={c}
              mediaOptions={pickableMedia}
              eventOptions={eventOptions}
              familyEventOptions={familyEventOptions}
              nameTypeOptions={nameTypeOptions}
              tagOptions={tagOptions}
              tagValueLists={tagValueLists}
              onChange={(next) => changeCriteria(criteria.map((x, j) => (j === i ? next : x)))}
              onRemove={() => changeCriteria(criteria.filter((_, j) => j !== i))}
            />
          ))}
        </ul>
        <DropdownMenu
          className="edit-name-chip batch-add-filter"
          groups={filterGroups}
          onSelect={(k) => addCriterion(k as BatchCriterion["kind"])}
          trigger={<>+ {t("tools.batch.addFilter")}</>}
        />
        {needsStart && <p className="batch-hint batch-warn">{t("tools.batch.needStart")}</p>}
      </div>

      <div className="batch-action">
        <div className="batch-block-title">{t("tools.batch.actionTitle")}</div>
        <ActionEditor
          action={action}
          mediaOptions={mediaOptions}
          folderMediaOptions={folderMediaOptions}
          sourceOptions={sourceOptions}
          vendorEventOptions={vendorEventOptions}
          familyVendorOptions={familyVendorOptions}
          nameTypeOptions={targetNameTypes}
          filteredNameType={criteria.flatMap((c) => (c.kind === "nameType" && c.mode === "has" ? [c.type] : []))[0]}
          tagOptions={tagOptions}
          filteredTag={criteria.flatMap((c) => (c.kind === "tag" && c.mode === "has" ? [c] : []))[0]}
          eventOptions={eventOptions}
          filteredEventNote={criteria.flatMap((c) =>
            c.kind === "event" && c.mode !== "lacks" && c.note?.trim() && c.tag !== ANY_VENDOR_EVENT ? [{ tag: c.tag, text: c.note }] : [],
          )[0]}
          tagValueLists={tagValueLists}
          tagValuesOf={(tag, match, value) => customTagValues(targets, tag, match, value)}
          onChange={changeAction}
        />
        {done && <p className="batch-done">{t("tools.batch.done", done)}</p>}
        <button
          className="nav-btn primary tools-run"
          disabled={!actionReady || targets.length === 0}
          onClick={async () => {
            if (await confirmDialog(t("tools.batch.confirm", { count: targets.length }), t("confirm.continue"))) apply();
          }}
        >
          {t("tools.batch.apply", { count: targets.length })}
        </button>
      </div>

      <div className="batch-save">
        <input
          className="batch-save-name"
          placeholder={t("tools.batch.savePlaceholder")}
          value={saveName}
          onChange={(e) => setSaveName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") saveCurrent();
          }}
        />
        <button className="nav-btn" disabled={!saveName.trim() || criteria.length === 0} onClick={saveCurrent}>
          {t("tools.batch.save")}
        </button>
      </div>
      </div>

      <div className="batch-results">
        <div className="batch-results-bar">
          <span className="batch-results-count">
            {t("tools.batch.matchCount", { count: results.length })}
            {excluded.size > 0 && <> · {t("tools.batch.selectedCount", { count: targets.length })}</>}
          </span>
          {previewUnchecked && excluded.size > 0 && (
            <span className="batch-results-note">{t("tools.batch.marriedUnchecked", { count: excluded.size })}</span>
          )}
          {excluded.size > 0 ? (
            <button className="batch-bar-btn" onClick={() => setExcluded(new Set())}>
              {t("tools.batch.selectAll")}
            </button>
          ) : (
            results.length > 0 && (
              <button className="batch-bar-btn" onClick={() => setExcluded(new Set(results.map((r) => r.id)))}>
                {t("tools.batch.selectNone")}
              </button>
            )
          )}
        </div>
        <ul className="batch-list">
          <li className="v-spacer" style={{ height: virtual.padTop }} ref={virtual.topRef} aria-hidden />
          {results.slice(virtual.start, virtual.end).map((r) => {
            const kin = kinshipResolver?.label(r.id);
            return (
              <li key={r.id} className="batch-row">
                <input
                  type="checkbox"
                  checked={!excluded.has(r.id)}
                  aria-label={r.name}
                  onChange={() => {
                    const next = new Set(excluded);
                    if (next.has(r.id)) next.delete(r.id);
                    else next.add(r.id);
                    setExcluded(next);
                  }}
                />
                <PersonLink dataset={dataset} id={r.id} fallback={r.name} onNavigate={onNavigate} />
                {rowPreview && (previewUnchecked || !excluded.has(r.id)) && (
                  <span
                    className={
                      "batch-preview"
                      + (rowPreview.has(r.id) ? "" : " batch-preview-skip")
                      + (excluded.has(r.id) ? " batch-preview-off" : "")
                    }
                    title={rowPreview.get(r.id)?.note}
                  >
                    {rowPreview.get(r.id)?.text ??
                      t(action?.kind === "addMarriedName" ? "tools.batch.previewSkip" : "tools.batch.previewSkipEstimate")}
                    {rowPreview.get(r.id)?.note && (
                      <span className="batch-preview-note">{rowPreview.get(r.id)!.note}</span>
                    )}
                  </span>
                )}
                {kin && (
                  <span className={`global-search-kin ${lineageClass(kinshipResolver!.lineage(r.id), kinshipResolver!.direct(r.id))}`}>{kin}</span>
                )}
              </li>
            );
          })}
          <li className="v-spacer" style={{ height: virtual.padBottom }} ref={virtual.bottomRef} aria-hidden />
        </ul>
      </div>
      </div>
    </div>
  );
}

// ── Criterion editor rows ───────────────────────────────────────────────────

function CriterionRow({
  c,
  mediaOptions,
  eventOptions,
  familyEventOptions,
  nameTypeOptions,
  tagOptions,
  tagValueLists,
  onChange,
  onRemove,
}: {
  c: BatchCriterion;
  mediaOptions: MediaOption[];
  eventOptions: string[];
  familyEventOptions: string[];
  nameTypeOptions: string[];
  tagOptions: string[];
  tagValueLists: Map<string, string[] | null>;
  onChange: (next: BatchCriterion) => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <li className="batch-crit">
      <span className="batch-crit-label" title={c.kind === "age" ? t("tools.batch.ageHint") : undefined}>
        {t(`tools.batch.crit.${c.kind}`)}
      </span>
      {c.kind === "name" && (
        <SelectMenu
          className="batch-select"
          value={c.part ?? "any"}
          onChange={(v) => onChange({ ...c, part: v === "any" ? undefined : (v as "given" | "surname") })}
          options={(["any", "given", "surname"] as const).map((p) => ({
            value: p,
            label: t(`tools.batch.name.${p}`),
          }))}
        />
      )}
      {(c.kind === "name" || c.kind === "place" || c.kind === "note" || c.kind === "anyField") && (
        <input
          className="batch-input"
          value={c.text}
          placeholder={t("tools.batch.textPlaceholder")}
          onChange={(e) => onChange({ ...c, text: e.target.value })}
        />
      )}
      {c.kind === "nameField" && (
        <PresenceSelect
          prefix="tools.batch.nameField"
          fields={["given", "surname", "married"] as const}
          field={c.field}
          mode={c.mode}
          onPick={(field, mode) => onChange({ ...c, field, mode })}
        />
      )}
      {c.kind === "nameType" && (
        <>
          <SelectMenu
            className="batch-select"
            value={c.mode}
            onChange={(v) => onChange({ ...c, mode: v as "has" | "lacks" })}
            options={[
              { value: "has", label: t("tools.batch.event.has") },
              { value: "lacks", label: t("tools.batch.event.lacks") },
            ]}
          />
          <SelectMenu
            className="batch-select"
            value={c.type}
            onChange={(v) => onChange({ ...c, type: v })}
            options={(nameTypeOptions.includes(c.type) ? nameTypeOptions : [c.type, ...nameTypeOptions]).map((type) => ({
              value: type,
              label: nameTypeMenuLabel(type, t),
            }))}
          />
        </>
      )}
      {c.kind === "tag" && (
        <>
          <SelectMenu
            className="batch-select"
            value={c.mode}
            onChange={(v) => onChange({ ...c, mode: v as "has" | "lacks" })}
            options={[
              { value: "has", label: t("tools.batch.event.has") },
              { value: "lacks", label: t("tools.batch.event.lacks") },
            ]}
          />
          <SelectMenu
            className="batch-select"
            value={c.tag}
            // Another tag's values are not this one's.
            onChange={(v) => onChange({ kind: "tag", mode: c.mode, tag: v })}
            options={(tagOptions.includes(c.tag) || !c.tag ? tagOptions : [c.tag, ...tagOptions]).map((tag) => ({
              value: tag,
              label: tagMenuLabel(tag, i18n.language),
            }))}
          />
          <TagValueField
            values={tagValueLists.get(c.tag)}
            text={c.text}
            value={c.value}
            onChange={(next) => onChange({ kind: "tag", mode: c.mode, tag: c.tag, ...next })}
          />
        </>
      )}
      {c.kind === "relation" && (
        <PresenceSelect
          prefix="tools.batch.relation"
          fields={["spouse", "children", "parents"] as const}
          field={c.rel}
          mode={c.mode}
          onPick={(rel, mode) => onChange({ ...c, rel, mode })}
        />
      )}
      {c.kind === "sex" && (
        <SelectMenu
          className="batch-select"
          value={c.value}
          onChange={(v) => onChange({ ...c, value: v as Sex })}
          options={(["M", "F", "U"] as const).map((s) => ({ value: s, label: t(`sex.${s}`) }))}
        />
      )}
      {c.kind === "birthYear" && (
        <>
          <input
            className="batch-input batch-year"
            type="number"
            placeholder={t("tools.batch.from")}
            value={c.from ?? ""}
            onChange={(e) => onChange({ ...c, from: e.target.value === "" ? undefined : Number(e.target.value) })}
          />
          <span className="batch-sep">–</span>
          <input
            className="batch-input batch-year"
            type="number"
            placeholder={t("tools.batch.to")}
            value={c.to ?? ""}
            onChange={(e) => onChange({ ...c, to: e.target.value === "" ? undefined : Number(e.target.value) })}
          />
        </>
      )}
      {c.kind === "event" && (
        <>
          <SelectMenu
            className="batch-select"
            value={c.mode}
            onChange={(v) => onChange({ ...c, mode: v as EventMode })}
            options={[
              { value: "lacks", label: t("tools.batch.event.lacks") },
              { value: "has", label: t("tools.batch.event.has") },
              { value: "undated", label: t("tools.batch.event.undated") },
              { value: "estimated", label: t("tools.batch.event.estimated") },
              { value: "notEstimated", label: t("tools.batch.event.notEstimated") },
            ]}
          />
          <SelectMenu
            className="batch-select"
            value={c.tag}
            onChange={(v) => onChange({ ...c, tag: v })}
            options={[
              ...(c.tag === ANY_VENDOR_EVENT || eventOptions.includes(c.tag)
                ? eventOptions
                : [c.tag, ...eventOptions]
              ).map((tag) => ({ value: tag, label: eventMenuLabel(tag, t) })),
              { value: ANY_VENDOR_EVENT, label: t("tools.batch.event.anyVendor") },
            ]}
          />
          {(carriesLineValue(c.tag) || c.tag === ANY_VENDOR_EVENT) && (
            <input
              className="batch-input"
              placeholder={t("tools.batch.eventTextPlaceholder")}
              value={c.text ?? ""}
              onChange={(e) => onChange({ ...c, text: e.target.value || undefined })}
            />
          )}
          <input
            className="batch-input"
            placeholder={t("tools.batch.eventNotePlaceholder")}
            aria-label={t("tools.batch.eventNotePlaceholder")}
            value={c.note ?? ""}
            onChange={(e) => onChange({ ...c, note: e.target.value || undefined })}
          />
        </>
      )}
      {c.kind === "deathCause" && (
        <>
          <SelectMenu
            className="batch-select"
            value={c.mode}
            onChange={(v) => onChange({ ...c, mode: v as "has" | "lacks" })}
            options={[
              { value: "has", label: t("tools.batch.event.has") },
              { value: "lacks", label: t("tools.batch.event.lacks") },
            ]}
          />
          <input
            className="batch-input"
            placeholder={t("tools.batch.causePlaceholder")}
            value={c.text ?? ""}
            onChange={(e) => onChange({ ...c, text: e.target.value || undefined })}
          />
        </>
      )}
      {c.kind === "familyEvent" && (
        <>
          <SelectMenu
            className="batch-select"
            value={c.mode}
            onChange={(v) => onChange({ ...c, mode: v as FamilyEventMode })}
            options={[
              { value: "lacks", label: t("tools.batch.event.lacks") },
              { value: "has", label: t("tools.batch.event.has") },
              { value: "undated", label: t("tools.batch.event.undated") },
              { value: "estimated", label: t("tools.batch.event.estimated") },
            ]}
          />
          <SelectMenu
            className="batch-select"
            value={c.tag}
            onChange={(v) => onChange({ ...c, tag: v })}
            options={[
              ...(c.tag === ANY_EVENT || familyEventOptions.includes(c.tag)
                ? familyEventOptions
                : [c.tag, ...familyEventOptions]
              ).map((tag) => ({ value: tag, label: eventMenuLabel(tag, t) })),
              { value: ANY_EVENT, label: t("tools.batch.event.any") },
            ]}
          />
          {(carriesLineValue(c.tag) || c.tag === ANY_EVENT) && (
            <input
              className="batch-input"
              placeholder={t("tools.batch.eventTextPlaceholder")}
              value={c.text ?? ""}
              onChange={(e) => onChange({ ...c, text: e.target.value || undefined })}
            />
          )}
        </>
      )}
      {c.kind === "kinship" && (
        <SelectMenu
          className="batch-select"
          value={c.rel}
          onChange={(v) => onChange({ ...c, rel: v as typeof c.rel })}
          options={(["ancestor", "descendant", "blood", "notBlood"] as const).map((r) => ({
            value: r,
            label: t(`tools.batch.kinship.${r}`),
          }))}
        />
      )}
      {c.kind === "living" && (
        <SelectMenu
          className="batch-select"
          value={c.value ? "yes" : "no"}
          onChange={(v) => onChange({ ...c, value: v === "yes" })}
          options={[
            { value: "yes", label: t("tools.batch.living.yes") },
            { value: "no", label: t("tools.batch.living.no") },
          ]}
        />
      )}
      {c.kind === "private" && (
        <SelectMenu
          className="batch-select"
          value={c.value ? "yes" : "no"}
          onChange={(v) => onChange({ ...c, value: v === "yes" })}
          options={[
            { value: "yes", label: t("tools.batch.private.yes") },
            { value: "no", label: t("tools.batch.private.no") },
          ]}
        />
      )}
      {c.kind === "privateNote" && (
        <SelectMenu
          className="batch-select"
          value={c.mode}
          onChange={(v) => onChange({ ...c, mode: v as "has" | "lacks" })}
          options={[
            { value: "has", label: t("tools.batch.privateNote.has") },
            { value: "lacks", label: t("tools.batch.privateNote.lacks") },
          ]}
        />
      )}
      {c.kind === "age" && (
        <>
          <SelectMenu
            className="batch-select"
            value={c.op}
            onChange={(v) => onChange({ ...c, op: v as "lt" | "gte" })}
            options={[
              { value: "lt", label: t("tools.batch.age.lt") },
              { value: "gte", label: t("tools.batch.age.gte") },
            ]}
          />
          <input
            className="batch-input batch-year"
            type="number"
            min={0}
            value={c.years}
            onChange={(e) => onChange({ ...c, years: Math.max(0, Number(e.target.value) || 0) })}
          />
          <span className="batch-sep">{t("tools.batch.age.years")}</span>
        </>
      )}
      {c.kind === "media" && (
        <>
          <SelectMenu
            className="batch-select"
            value={c.mode}
            onChange={(v) => onChange({ ...c, mode: v as typeof c.mode })}
            options={(["none", "any", "has", "lacks"] as const).map((m) => ({
              value: m,
              label: t(`tools.batch.media.${m}`),
            }))}
          />
          {(c.mode === "has" || c.mode === "lacks") && (
            <MediaSelect
              value={mediaPickValue(c, mediaOptions)}
              options={mediaOptions}
              onPick={(o) => onChange({ ...c, xref: o.xref, file: o.file })}
            />
          )}
        </>
      )}
      {c.kind === "sources" && (
        <>
          <SelectMenu
            className="batch-select"
            value={c.mode}
            onChange={(v) => {
              const mode = v as typeof c.mode;
              const onEvent = mode === "eventHas" || mode === "eventLacks";
              onChange({ ...c, mode, tag: onEvent ? (c.tag ?? "BIRT") : undefined });
            }}
            options={(["none", "any", "eventHas", "eventLacks"] as const).map((m) => ({
              value: m,
              label: t(`tools.batch.sourcesFilter.${m}`),
            }))}
          />
          {(c.mode === "eventHas" || c.mode === "eventLacks") && (
            <SelectMenu
              className="batch-select"
              value={c.tag ?? "BIRT"}
              onChange={(v) => onChange({ ...c, tag: v })}
              options={[...eventOptions, ...familyEventOptions.filter((tag) => !eventOptions.includes(tag))].map(
                (tag) => ({ value: tag, label: eventMenuLabel(tag, t) }),
              )}
            />
          )}
        </>
      )}
      {c.kind === "line" && (
        <SelectMenu
          className="batch-select"
          value={c.side}
          onChange={(v) => onChange({ ...c, side: v as "maternal" | "paternal" })}
          options={[
            { value: "maternal", label: t("tools.batch.line.maternal") },
            { value: "paternal", label: t("tools.batch.line.paternal") },
          ]}
        />
      )}
      <button className="batch-remove" onClick={onRemove} title={t("tools.batch.removeFilter")} aria-label={t("tools.batch.removeFilter")}>
        ✕
      </button>
    </li>
  );
}

/**
 * "Is this part of the record there?" select — one option per field × has/lacks
 * pair, so the choice reads as a sentence ("has no married name") instead of two
 * abstract dropdowns. The pair is encoded in the option value and split back out.
 */
function PresenceSelect<F extends string>({
  prefix,
  fields,
  field,
  mode,
  onPick,
}: {
  prefix: string;
  fields: readonly F[];
  field: F;
  mode: "has" | "lacks";
  onPick: (field: F, mode: "has" | "lacks") => void;
}) {
  const { t } = useTranslation();
  return (
    <SelectMenu
      className="batch-select"
      value={`${field}:${mode}`}
      onChange={(v) => {
        const [f, m] = v.split(":");
        onPick(f as F, m as "has" | "lacks");
      }}
      options={fields.flatMap((f) =>
        (["has", "lacks"] as const).map((m) => ({
          value: `${f}:${m}`,
          label: t(`${prefix}.${f}.${m}`),
        })),
      )}
    />
  );
}

/** Select over the file's distinct local images (title + file name). */
function MediaSelect({
  value,
  options,
  onPick,
  allowNew,
}: {
  value: string;
  options: MediaOption[];
  onPick: (o: { xref?: string; file: string }) => void;
  /** Adds a "New image…" entry, reported as `{ file: "" }`. */
  allowNew?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <SearchSelect
      className="batch-media-select"
      value={value}
      placeholder={t("tools.batch.pickMedia")}
      emptyLabel={t("start.noMatches")}
      onChange={(key) => {
        if (key === NEW_KEY) onPick({ file: "" });
        const opt = options.find((o) => o.key === key);
        if (opt) onPick({ xref: opt.xref, file: opt.file });
      }}
      options={options.map((o) => ({ value: o.key, label: o.title ? `${o.title} — ${o.file}` : o.file }))}
      pinned={allowNew ? [{ value: NEW_KEY, label: t("tools.batch.newMedia") }] : []}
    />
  );
}

// ── Action editor ───────────────────────────────────────────────────────────

function ActionEditor({
  action,
  mediaOptions,
  folderMediaOptions,
  sourceOptions,
  vendorEventOptions,
  familyVendorOptions,
  nameTypeOptions,
  filteredNameType,
  tagOptions,
  tagValueLists,
  filteredTag,
  tagValuesOf,
  eventOptions,
  filteredEventNote,
  onChange,
}: {
  action: BatchActionSpec | null;
  mediaOptions: MediaOption[];
  /** Folder images the file does not use yet — attachable, never removable. */
  folderMediaOptions: MediaOption[];
  sourceOptions: Array<{ xref: string; title: string }>;
  /** Non-standard event tags present in the file — the convert action's sources. */
  vendorEventOptions: string[];
  /** Those of them only families hold: converted into a family event. */
  familyVendorOptions: string[];
  /** Additional-name types present in the file — the type conversion's sources. */
  nameTypeOptions: string[];
  /** The type a "has" name-type filter selects people by — the one they are
   *  picked to have converted. */
  filteredNameType?: string;
  /** Custom tags the file's people carry — the task conversion's sources. */
  tagOptions: string[];
  /** The tag (and value) a "has" tag filter selects people by — the lines
   *  they are picked to have converted. */
  filteredTag?: { tag: string; text?: string; value?: string };
  tagValueLists: Map<string, string[] | null>;
  /** The values the picked people's `tag` lines read as, narrowed by `match`
   *  and `value`. */
  tagValuesOf: (tag: string, match?: string, value?: string) => string[];
  /** The person-event tags the event filter offers — the note removal's events. */
  eventOptions: string[];
  /** The event and note words an event filter selects people by — the notes
   *  they are picked to have removed. */
  filteredEventNote?: { tag: string; text: string };
  onChange: (next: BatchActionSpec | null) => void;
}) {
  const { t, i18n } = useTranslation();
  /** The description a task conversion opens on: the one value its lines
   *  share. Lines of several values each keep their own (an empty field). */
  const taskTextFor = (tag: string, match?: string, value?: string) => {
    const values = tagValuesOf(tag, match, value);
    return values.length === 1 ? values[0] || undefined : undefined;
  };
  /** What picking `tag` (narrowed by `match` and `value`) proposes. */
  const taskConversionFor = (tag: string, match?: string, value?: string) =>
    ({ tag, match, value, text: taskTextFor(tag, match, value) });
  /** The type conversion's targets: the types the written version defines. */
  const nameTypeTargets = additionalNameTypes(writeVersionOf(useFormatOverrides()));
  /** What picking `fromType` proposes: an alternate name, unless it is one already. */
  const nameConversionFor = (fromType: string) => ({
    fromType,
    toType: nameTypeTargets.find((type) => type !== fromType) ?? "aka",
  });
  // The convert action's targets: what the target format allows.
  const { eventOffer } = useTargetFormat();
  /** The natural TYPE for a converted vendor event: its localized name. */
  const typeFor = (tag: string) => t(`event.${tag}`, { defaultValue: "" });
  /** What picking `fromTag` proposes: its standard target, named by the
   *  vendor tag's own name when that target is a generic EVEN/FACT. */
  const conversionFor = (fromTag: string) => {
    const toTag = standardConversionTarget(fromTag);
    return { fromTag, toTag, type: toTag === "EVEN" || toTag === "FACT" ? typeFor(fromTag) : undefined };
  };
  const firstVendor = vendorEventOptions[0] ?? "";
  const fresh: Record<BatchActionSpec["kind"], BatchActionSpec> = {
    addMedia: { kind: "addMedia", file: "" },
    addSource: { kind: "addSource" },
    removeMedia: { kind: "removeMedia" },
    markDeceased: { kind: "markDeceased" },
    estimateBirth: { kind: "estimateBirth" },
    estimateMarriage: { kind: "estimateMarriage" },
    addMarriedName: { kind: "addMarriedName" },
    convertEvent: { kind: "convertEvent", ...conversionFor(firstVendor) },
    // The type the filter picked people by; else a type no version defines,
    // the one most likely to want converting.
    convertNameType: {
      kind: "convertNameType",
      ...nameConversionFor(
        (filteredNameType && nameTypeOptions.includes(filteredNameType) ? filteredNameType : undefined) ??
          nameTypeOptions.find((type) => !nameTypeTargets.includes(type)) ?? nameTypeOptions[0] ?? "",
      ),
    },
    // The lines the filter picked people by; else the file's first custom tag.
    tagToTask: {
      kind: "tagToTask",
      ...(filteredTag && tagOptions.includes(filteredTag.tag)
        ? taskConversionFor(filteredTag.tag, filteredTag.text, filteredTag.value)
        : taskConversionFor(tagOptions[0] ?? "")),
      noteKind: "TASK",
      remove: true,
    },
    // The notes the filter picked people by; else the birth, words to come.
    removeEventNote: { kind: "removeEventNote", ...(filteredEventNote ?? { tag: "BIRT", text: "" }) },
  };
  // For addMedia, an empty file with a (possibly empty) title marks the
  // "new image" choice — picking an existing option clears the title again.
  const attachable = [...mediaOptions, ...folderMediaOptions];
  const mediaPick =
    action && (action.kind === "addMedia" || action.kind === "removeMedia")
      ? action.xref || action.file
        ? mediaPickValue(action, action.kind === "addMedia" ? attachable : mediaOptions)
        : action.kind === "addMedia" && action.title !== undefined
          ? NEW_KEY
          : ""
      : "";
  const sourcePick =
    action?.kind === "addSource" ? (action.xref ?? (action.title !== undefined ? NEW_KEY : "")) : "";
  return (
    <div className="batch-action-editor">
      <SelectMenu
        className="batch-select"
        value={action?.kind ?? ""}
        onChange={(v) => {
          const k = v as BatchActionSpec["kind"] | "";
          onChange(k === "" ? null : fresh[k]);
        }}
        options={[
          { value: "", label: t("tools.batch.action.none") },
          ...BATCH_ACTION_KINDS.map((k) => ({ value: k, label: t(`tools.batch.action.${k}`) })),
        ]}
      />

      {action?.kind === "addMedia" && (
        <>
          <MediaSelect
            value={mediaPick}
            options={attachable}
            allowNew
            onPick={(o) =>
              o.file === "" && o.xref === undefined
                ? onChange({ kind: "addMedia", file: "", title: "" })
                : onChange({ ...action, xref: o.xref, file: o.file, title: undefined })
            }
          />
          {mediaPick === NEW_KEY && (
            <>
              <input
                className="batch-input"
                placeholder={t("tools.batch.filePlaceholder")}
                value={action.file}
                onChange={(e) => onChange({ ...action, xref: undefined, file: e.target.value })}
              />
              <input
                className="batch-input"
                placeholder={t("tools.batch.titlePlaceholder")}
                value={action.title ?? ""}
                onChange={(e) => onChange({ ...action, title: e.target.value })}
              />
            </>
          )}
        </>
      )}

      {action?.kind === "addSource" && (
        <>
          <SearchSelect
            className="batch-media-select"
            value={sourcePick}
            placeholder={t("tools.batch.pickSource")}
            emptyLabel={t("start.noMatches")}
            onChange={(v) => {
              if (v === NEW_KEY) onChange({ kind: "addSource", title: "", page: action.page });
              else onChange({ kind: "addSource", xref: v, page: action.page });
            }}
            options={sourceOptions.map((s) => ({ value: s.xref, label: s.title }))}
            pinned={[{ value: NEW_KEY, label: t("tools.batch.newSource") }]}
          />
          {sourcePick === NEW_KEY && (
            <input
              className="batch-input"
              placeholder={t("tools.batch.sourceTitlePlaceholder")}
              value={action.title ?? ""}
              onChange={(e) => onChange({ ...action, title: e.target.value })}
            />
          )}
          <input
            className="batch-input"
            placeholder={t("tools.batch.pagePlaceholder")}
            value={action.page ?? ""}
            onChange={(e) => onChange({ ...action, page: e.target.value })}
          />
        </>
      )}

      {action?.kind === "estimateBirth" && (
        <span className="batch-hint">{t("tools.batch.estimateBirthHint")}</span>
      )}

      {action?.kind === "estimateMarriage" && (
        <span className="batch-hint">{t("tools.batch.estimateMarriageHint")}</span>
      )}

      {action?.kind === "addMarriedName" && (
        <span className="batch-hint">{t("tools.batch.addMarriedNameHint")}</span>
      )}

      {action?.kind === "removeMedia" && (
        <MediaSelect
          value={mediaPick}
          options={mediaOptions}
          onPick={(o) => onChange({ ...action, xref: o.xref, file: o.file })}
        />
      )}

      {action?.kind === "convertEvent" && (
        <>
          <SelectMenu
            className="batch-select"
            value={action.fromTag}
            onChange={(v) => onChange({ ...action, ...conversionFor(v) })}
            options={vendorEventOptions.map((tag) => ({ value: tag, label: eventMenuLabel(tag, t) }))}
          />
          <span className="batch-sep">→</span>
          <SelectMenu
            className="batch-select"
            value={action.toTag}
            onChange={(v) => {
              const named = v === "EVEN" || v === "FACT";
              onChange({ ...action, toTag: v, type: named ? action.type?.trim() || typeFor(action.fromTag) : undefined });
            }}
            groups={(familyVendorOptions.includes(action.fromTag)
              ? [{ labelKey: "eventGroup.family", tags: EDITABLE_FAM_EVENT_TAGS.filter((tag) => tag !== action.fromTag && offersEventTag(tag, "FAM", eventOffer)) }]
              : offeredEventGroups(eventOffer)
            ).map((g) => ({
              label: t(g.labelKey),
              items: g.tags.map((tag) => ({ value: tag, label: eventMenuLabel(tag, t) })),
            }))}
          />
          {(action.toTag === "EVEN" || action.toTag === "FACT") && (
            <input
              className="batch-input"
              placeholder={t("tools.batch.typePlaceholder")}
              value={action.type ?? ""}
              onChange={(e) => onChange({ ...action, type: e.target.value })}
            />
          )}
        </>
      )}
      {action?.kind === "convertNameType" && (
        <>
          <SelectMenu
            className="batch-select"
            value={action.fromType}
            onChange={(v) => onChange({ ...action, ...nameConversionFor(v) })}
            options={nameTypeOptions.map((type) => ({ value: type, label: nameTypeMenuLabel(type, t) }))}
          />
          <span className="batch-sep">→</span>
          <SelectMenu
            className="batch-select"
            value={action.toType}
            // "Other" opens on the word the names carry now, when it is one no
            // version defines (`family`): kept unless the reader words it better.
            onChange={(v) => onChange({
              ...action,
              toType: v,
              phrase: v === "other" ? action.phrase ?? (nameTypeTargets.includes(action.fromType) ? "" : action.fromType) : undefined,
            })}
            options={nameTypeTargets.map((type) => ({ value: type, label: nameTypeMenuLabel(type, t) }))
              .filter((o) => o.value !== action.fromType || o.value === "other")}
          />
          {action.toType === "other" && (
            <input
              className="batch-input"
              placeholder={t("tools.batch.namePhrasePlaceholder")}
              aria-label={t("tools.batch.namePhrasePlaceholder")}
              value={action.phrase ?? ""}
              onChange={(e) => onChange({ ...action, phrase: e.target.value })}
            />
          )}
        </>
      )}
      {action?.kind === "removeEventNote" && (
        <>
          <SelectMenu
            className="batch-select"
            value={action.tag}
            onChange={(v) => onChange({ ...action, tag: v })}
            options={(eventOptions.includes(action.tag) ? eventOptions : [action.tag, ...eventOptions]).map((tag) => ({
              value: tag,
              label: eventMenuLabel(tag, t),
            }))}
          />
          <input
            className="batch-input"
            placeholder={t("tools.batch.eventNotePlaceholder")}
            aria-label={t("tools.batch.eventNotePlaceholder")}
            value={action.text}
            onChange={(e) => onChange({ ...action, text: e.target.value })}
          />
        </>
      )}
      {action?.kind === "tagToTask" && (
        <>
          <SelectMenu
            className="batch-select"
            value={action.tag}
            onChange={(v) => onChange({ ...action, ...taskConversionFor(v) })}
            options={(tagOptions.includes(action.tag) || !action.tag ? tagOptions : [action.tag, ...tagOptions]).map((tag) => ({
              value: tag,
              label: tagMenuLabel(tag, i18n.language),
            }))}
          />
          <TagValueField
            values={tagValueLists.get(action.tag)}
            text={action.match}
            value={action.value}
            onChange={(next) => {
              // The description follows the lines picked, until the reader words it.
              const untouched = (action.text ?? "") === (taskTextFor(action.tag, action.match, action.value) ?? "");
              onChange({
                ...action,
                match: next.text,
                value: next.value,
                text: untouched ? taskTextFor(action.tag, next.text, next.value) : action.text,
              });
            }}
          />
          <span className="batch-sep">→</span>
          <SelectMenu
            className="batch-select"
            value={action.noteKind}
            onChange={(v) => onChange({ ...action, noteKind: v as ResearchKind })}
            options={RESEARCH_KINDS.map((kind) => ({ value: kind, label: t(`research.kind.${kind}`) }))}
          />
          <input
            className="batch-input"
            placeholder={t("tools.batch.tagToTask.textPlaceholder")}
            aria-label={t("tools.batch.tagToTask.textPlaceholder")}
            value={action.text ?? ""}
            onChange={(e) => onChange({ ...action, text: e.target.value || undefined })}
          />
          <label className="tools-norm-check">
            <input
              type="checkbox"
              checked={action.remove}
              onChange={(e) => onChange({ ...action, remove: e.target.checked })}
            />
            {t("tools.batch.tagToTask.remove")}
          </label>
        </>
      )}
    </div>
  );
}

// ── Saved-filter persistence ────────────────────────────────────────────────

const STORAGE_KEY = "gedmerge.batchFilters";

function isCriterion(c: unknown): c is BatchCriterion {
  return (
    !!c &&
    typeof c === "object" &&
    BATCH_CRITERION_KINDS.includes((c as BatchCriterion).kind)
  );
}

function isSavedFilter(f: unknown): f is SavedBatchFilter {
  if (!f || typeof f !== "object") return false;
  const s = f as SavedBatchFilter;
  return (
    typeof s.id === "string" &&
    typeof s.name === "string" &&
    Array.isArray(s.criteria) &&
    s.criteria.every(isCriterion) &&
    (s.action === undefined ||
      (!!s.action && typeof s.action === "object" && BATCH_ACTION_KINDS.includes(s.action.kind)))
  );
}

/** Filters saved before the age/living split called today's "age" criterion "ageAtDeath". */
function migrateSavedFilter(f: unknown): unknown {
  if (!f || typeof f !== "object" || !Array.isArray((f as SavedBatchFilter).criteria)) return f;
  const s = f as SavedBatchFilter;
  return { ...s, criteria: s.criteria.map((c) => ((c.kind as string) === "ageAtDeath" ? { ...c, kind: "age" } : c)) };
}

function loadSavedFilters(): SavedBatchFilter[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(migrateSavedFilter).filter(isSavedFilter) : [];
  } catch {
    return [];
  }
}

function storeSavedFilters(filters: SavedBatchFilter[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
  } catch {
    // Storage full/unavailable — the in-memory list still works this session.
  }
}
