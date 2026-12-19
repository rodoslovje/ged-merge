import { AddSourceDialog } from "../AddSourceDialog";
import { sourceRecordEditFields, type EditSourceFields } from "../../gedcom/edit";
import { LinkedTags } from "../TagLinks";
import { useTargetFormat } from "../TargetFormatContext";
import type { ToolView } from "../ToolsView";
import { tabIndexFor, tablistKeyDown } from "../../keyboard/tablist";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isEditableTarget, isModalOpen } from "../../keyboard/shortcuts";
import { handleListKey, useListFocusKeeper } from "../../keyboard/useListKeyboard";
import { useTranslation } from "react-i18next";
import type { Dataset, Sex } from "../../gedcom/types";
import { planBranchRemoval } from "../../tools/removeBranch";
import { branchOf, bySizeOfBranch, type ValidationReport, type ValidationIssue, type IssueCategory, type MarriageDateFix } from "../../tools/validate";
import { branchGedcomText, branchesZip, exportChartGedcom } from "../exportGedcom";
import { downloadBlob, downloadText } from "../download";
import { afterPendingAdds } from "../source/pendingAdds";
import { chartSlug } from "../exportSvg";
import { DownloadIcon } from "../icons/DownloadIcon";
import { TrashIcon } from "../icons/TrashIcon";
import { inferableSexes } from "../../tools/fixSex";
import { countSwappedRoles, swappedRoleTargets } from "../../tools/fixRoleSwap";
import { spouseSlotFor, type BrokenLinkRef } from "../../tools/fixLinks";
import { countFixableDates, type BadDateRef } from "../../tools/fixDates";
import { countDanglingRefs, type DanglingRef } from "../../tools/fixDanglingRefs";
import { countFixableConformance, countVendorToStandard, type ConformanceFixKind, type ConformanceRef } from "../../tools/fixConformance";
import { eventNameTag, standardHomeOf, standardTargetTag } from "../../tools/vendorToStandard";
import { recordsWithTag } from "../../tools/recordRewrite";
import { privacyPlaceTest } from "../../gedcom/private";
import { TEMPLATE_STANDARD_TAGS } from "../../tools/sourceReshape/apply";
import { CATEGORY_ORDER, type StructureReport, type StructCategory, type StructIssue } from "../../tools/structure";
import { collectLocalMediaFiles, type MediaFileUse } from "../../tools/mediaFiles";
import { recordCitedBy } from "../../tools/sources";
import { eventDisplayLabel } from "../../gedcom/eventTags";
import { MULTI } from "../../gedcom/vendorTags";
import { ConfirmDialog } from "../ConfirmDialog";
import { PersonLink } from "../PersonLink";
import { useMediaFolder } from "../MediaFolderContext";
import { charsetNotices } from "../charsetNotice";
import { completeStructure, ownVersion } from "../../save/outputFile";
import { submitterName } from "../../gedcom/newFile";
import { AUTHOR_KEYS as SUBMITTER_KEYS, submitterOf, useNameOf, useSettingsSlice } from "../SettingsContext";

/** The order record types are listed in, within one category of findings. */
const RECORD_TAG_ORDER = ["HEAD", "INDI", "FAM", "SOUR", "REPO", "OBJE", "NOTE", "SNOTE", "SUBM"];
import { displayDateText } from "../../gedcom/dateDisplay";
import { type ToolsScans } from "../useToolsScans";
import { useVirtualList } from "../useVirtualList";
import { recordByXref, recordTitle } from "../../gedcom/recordTitle";
import { ToolsError, ToolsLoading, TreeSearch, UsageList, useDebounced, ToolsIntro } from "./shared";
import { useTranslationLang } from "./TranslationLangSection";
import { MediaLinkDialog } from "../MediaLinkDialog";
import { nodeAtPath } from "../../tools/conformance/conformance";

/** Message vars that hold a date as GEDCOM text (years travel as numbers). */
const DATE_VARS = ["birth", "marriage", "date", "death"] as const;
const DATE_DISPLAY_KEYS = ["dateDisplay"] as const;

/** How long a fix's confirmation stays up. */
const FIX_DONE_MS = 8000;

/** One-button repair flows; the suffix is the i18n key segment (`fix<Suffix>`),
 *  shared with Normalize, which runs some of them. */
type FixKind = "links" | "sex" | "roles" | "godparents" | "deceased" | "births" | "marriageDates" | "dates" | "nonStandard" | "dups" | "families" | "dangling" | ConformanceFixKind;
export const FIX_SUFFIX: Record<FixKind, string> = { links: "Links", sex: "Sex", roles: "Roles", godparents: "Godparents", deceased: "Deceased", births: "BirthEstimates", marriageDates: "MarriageDates", dates: "Dates", nonStandard: "NonStandardDates", dups: "DupPointers", families: "DupFamilies", dangling: "Dangling", values: "ConformValues", repeats: "ConformRepeats", forms: "ConformForms", relocate: "ConformRelocate", fileTitles: "ConformFileTitles", titleLinks: "ConformTitleLinks", agency: "ConformAgency", sourceFields: "ConformSourceFields", extensions: "ConformExtensions", stamps: "ConformStamps", coverage: "ConformCoverage", publication: "ConformPublication", templateFields: "ConformTemplateFields", assoDates: "ConformAssoDates", smartMatch: "ConformSmartMatch", mediaInfo: "ConformMediaInfo", childPedi: "ConformChildPedi", citationPage: "ConformCitationPage", eventTypes: "ConformEventTypes", notes: "ConformNotes", customTags: "ConformCustomTags", xrefs: "ConformXrefs", toStandard: "ConformToStandard" };
/** Fixes that settle only the rows that ask: picking every row of the kind
 *  still runs them one by one, never as a whole-file pass. */
const ROW_ONLY_KINDS: ReadonlySet<FixKind> = new Set(["customTags", "xrefs", "toStandard"]);

const CATEGORIES: IssueCategory[] = [
  "brokenLink",
  "duplicatePointer",
  "duplicateFamily",
  "pedigreeLoop",
  "roleSexConflict",
  "multiSpouseSlot",
  "multipleParents",
  "parentlessFamily",
  "duplicateVital",
  "noEventConflict",
  "deathBeforeBirth",
  "eventOrder",
  "ageAtDeath",
  "livingTooOld",
  "ageAtMarriage",
  "parentAge",
  "bornAfterParentDeath",
  "bornBeforeMarriage",
  "undatedMarriage",
  "parallelFamilies",
  "spouseAgeGap",
  "futureDate",
  "statedAge",
  "association",
  "missingVitals",
  "missingName",
  "missingSex",
  "island",
  "orphan",
];

/**
 * The two halves of the health check. **Data issues** are about the family
 * data itself — impossible ages, broken or missing connections, dates that
 * cannot be read — whatever format the file is in. **GEDCOM issues** are about
 * how the file is written: lines, tags and values the standard has otherwise.
 * In a file kept in its own format, those are often the program's habits, not
 * errors, so they stand apart rather than swell one alarming list.
 */
export type HealthGroup = "data" | "gedcom";

/** The structural categories that are about the data rather than the format:
 *  a date nobody can read or that cannot be, a reference to nothing. */
const DATA_STRUCT_CATEGORIES: ReadonlySet<StructCategory> = new Set<StructCategory>([
  "danglingXref", "unusedRecord", "badDate", "impossibleDate", "reversedRange", "shortYear", "ambiguousDate",
]);

/** Findings that are no issue: listed under their own chip for a reader who
 *  wants them, and left out of the tab's count and the "All" list. A file
 *  exported with its whole source library has hundreds of unused records and
 *  nothing wrong with it. */
const NOTED_ONLY: ReadonlySet<StructCategory> = new Set<StructCategory>(["unusedRecord"]);

function structGroup(c: StructCategory): HealthGroup {
  return DATA_STRUCT_CATEGORIES.has(c) ? "data" : "gedcom";
}

/** The xref a `brokenLink` finding names — the family a person points at, or the
 *  person a family points at. Both arrive as message interpolation values. */
function brokenTarget(issue: ValidationIssue): string | undefined {
  const target = issue.messageVars?.fam ?? issue.messageVars?.indi;
  return typeof target === "string" ? target : undefined;
}

/** Identity of one row, for the set of rows already repaired from their own
 *  button — the record it names plus whatever narrows it to this finding (the
 *  broken pointer's target, the bad date's value). */
function rowKey(issue: ValidationIssue | StructIssue): string {
  return "id" in issue
    ? `${issue.category}\0${issue.id}\0${brokenTarget(issue) ?? ""}`
    : `${issue.category}\0${issue.recordId ?? ""}\0${issue.sample ?? ""}\0${issue.path ?? ""}\0${issue.tagPlace ?? ""}`;
}

/** One row's own repair: what its button says, and what clicking it does. A row
 *  carries the same fix as the button above, narrowed to that record — so a user
 *  can settle findings one at a time instead of all at once. */
interface RowFix {
  label: string;
  hint: string;
  /** A removal (danger-coloured), as opposed to a value being set or corrected. */
  removes?: boolean;
  /** The whole-file fix this row's repair is one case of — what a batch runs
   *  once when every row of the kind is picked. */
  kind: FixKind;
  run: () => void;
}

/** Sort weight per severity, so a unified list shows errors → warnings → info. */
/** The name a save would give a missing submitter record, for the notice. */
const AUTHOR_KEYS = ["authorName"] as const;

const SEV_RANK: Record<string, number> = { error: 0, warning: 1, info: 2 };

/** The findings list's filter: a category, All, the rows with a repair, or
 *  one of the two chips carved out of a category. */
type Filter = IssueCategory | StructCategory | "all" | "fixable" | "tranLang" | "eventText" | "nameType" | "titleLink";

/** A row in the unified Health Check list — a record-level finding or a structural
 *  ("spec") one. Both carry a severity so they interleave by it in the "All" view. */
type IssueRow =
  | { kind: "record"; severity: string; issue: ValidationIssue }
  | { kind: "struct"; severity: string; issue: StructIssue };

export function ValidatePanel({
  dataset,
  scans,
  onNavigate,
  active,
  onFixBrokenLinks,
  onFixSexFromRole,
  onFixSwappedRoles,
  onFixMarriageGodparents,
  onMarkDeceased,
  onEstimateBirths,
  onFixMarriageDates,
  onFixDates,
  onFixNonStandardDates,
  onFixDuplicatePointers,
  onFixDuplicateFamilies,
  onFixDanglingRefs,
  onFixConformance,
  onFixBatch,
  onRemoveBranch,
  onTagTranslations,
  onEditSource,
  onRemoveSource,
  onEditMediaFile,
  view,
  onViewChange,
}: {
  dataset: Dataset;
  scans: ToolsScans;
  onNavigate: (id: string) => void;
  active: boolean;
  onFixBrokenLinks: (only?: BrokenLinkRef) => number;
  onFixSexFromRole: (only?: string) => number;
  onFixSwappedRoles: (only?: string) => number;
  onFixMarriageGodparents: (only?: string) => number;
  /** Add an undated death (`1 DEAT Y`) to these people — the "living over 99"
   *  findings, which are almost always a missing death record. */
  onMarkDeceased: (ids: string[]) => number;
  /** Write the estimated birth (Batch's "Estimate birth") for these people —
   *  the "no vital dates" findings that carry one. */
  onEstimateBirths: (ids: string[]) => number;
  onFixMarriageDates: (fixes: MarriageDateFix[]) => number;
  onFixDates: (only?: BadDateRef) => number;
  onFixNonStandardDates: (only?: BadDateRef) => number;
  onFixDuplicatePointers: (only?: string) => number;
  onFixDuplicateFamilies: (only?: string) => number;
  onFixDanglingRefs: (only?: DanglingRef) => number;
  onFixConformance: (kind?: ConformanceFixKind, only?: ConformanceRef) => number;
  /** Run the picked fixes as one undo step. */
  onFixBatch: (run: () => void) => void;
  /** Delete these people — a detached branch — with all they take along. */
  onRemoveBranch: (personIds: string[]) => number;
  onTagTranslations: (choices: Map<string, string[]>) => number;
  /** Save an edited source record — a finding on a source opens its editor. */
  onEditSource: (sourceXref: string, fields: EditSourceFields) => void;
  /** Delete a source record nothing cites — an "unused record" finding. */
  onRemoveSource: (sourceXref: string) => void;
  /** Rewrite a media record's FILE — a file whose name says no form opens the
   *  link editor, so the address can be corrected where it is reported. */
  onEditMediaFile: (objeXref: string, path: string | undefined, url: string) => void;
  /** The open half: the tool page `gedcom`, else the data issues. A page of
   *  its own, so Back returns to the half left. */
  view: ToolView;
  onViewChange: (view: ToolView) => void;
}) {
  const { t } = useTranslation();
  const nameOf = useNameOf();
  const group: HealthGroup = view === "gedcom" ? "gedcom" : "data";
  const setGroup = (g: HealthGroup) => onViewChange(g === "gedcom" ? "gedcom" : "tree");
  // A file kept in its own format reads the GEDCOM half as information.
  const { target, formatOverrides } = useTargetFormat();
  // The habits of a file kept with its variations — flat source fields
  // (PLAC/DATE/AGNC on the source itself), stamps on its events — are ones
  // Normalize leaves alone, but their fixes are on offer all the same: a
  // reader may want to settle one variation and keep the rest. Once the
  // sources are restated, the file's own majority is the standard shape, and
  // Normalize follows it. The one exception is a reader who chose the flat
  // source fields in Settings: there Normalize would write them straight
  // back, so the row offers no fix.
  const keptCoverage = !formatOverrides?.standard && formatOverrides?.sourceCoverage === "vendor";
  /** Message vars with a GEDCOM event tag turned into its display name —
   *  validate.ts is pure and can't localize, so tags travel raw — plus the sex
   *  the wording agrees with as the i18next context, so Slovenian says "Umrla"
   *  where the record is a woman. A message with no `_M`/`_F` form of its own
   *  is unaffected: i18next falls back to the base key. */
  const issueVars = (issue: ValidationIssue) => ({
    ...issue.messageVars,
    // Dates a finding quotes as text, shown the way Settings → Display shows dates.
    ...Object.fromEntries(DATE_VARS.flatMap((k) => {
      const v = issue.messageVars?.[k];
      return typeof v === "string" ? [[k, displayDateText(v)]] : [];
    })),
    ...(typeof issue.messageVars?.tag === "string"
      ? { tag: eventDisplayLabel(issue.messageVars.tag, t) }
      : {}),
    context: issue.sexContext,
  });
  // Both validation passes come from the worker scan cache. While a re-run is
  // in flight (a fix triggers one), the previous lists stay up via `lastRef`
  // so the panel doesn't flash back to a spinner.
  const scan = scans.validate;
  const lastRef = useRef<{ report: ValidationReport; structure: StructureReport } | null>(null);
  if (scan.status === "done") lastRef.current = scan.result;
  const report = scan.status === "done" ? scan.result.report : (lastRef.current?.report ?? null);
  const structure = scan.status === "done" ? scan.result.structure : (lastRef.current?.structure ?? null);
  // Besides the categories, two chips of their own carved out of them: the
  // translations without a language and the text on event lines.
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  // Transient confirmation after a one-button fix: which fix, and how many
  // records it repaired.
  const [fixDone, setFixDone] = useState<{ kind: FixKind; count: number } | null>(null);
  // The rows picked for a batch, by row key, and whether its confirmation is
  // up; after a batch of several kinds, how many fixes it made.
  const [picked, setPicked] = useState<Map<string, IssueRow>>(() => new Map());
  const [batchPending, setBatchPending] = useState(false);
  /** The grouped finding whose records the list is showing (see drillRows). */
  const [drill, setDrill] = useState<StructIssue | null>(null);
  // A detached branch's (or a disconnected person's) removal, asked about: who
  // goes and the message counting everything that goes with them.
  const [removeAsk, setRemoveAsk] = useState<{ issues: ValidationIssue[]; branch: boolean; ids: string[]; message: string } | null>(null);
  function askRemoveBranch(issue: ValidationIssue) {
    askRemove([issue], issue.category === "island");
  }
  /** Ask about removing these findings' people — each one's whole branch, or
   *  the lone people themselves — as one deletion. */
  function askRemove(issues: ValidationIssue[], branch: boolean) {
    const ids = branch ? issues.flatMap((i) => branchOf(dataset, i.id)) : issues.map((i) => i.id);
    const plan = planBranchRemoval(dataset, ids);
    const shared = (tags: string[]) => plan.leftBehind.filter((r) => tags.includes(r.tag)).length;
    const lines: [string, number][] = [
      ["people", branch ? plan.people.length : 0],
      ["families", plan.families.length],
      ["sources", shared(["SOUR"])],
      ["notes", shared(["NOTE", "SNOTE"])],
      ["media", shared(["OBJE"])],
      ["naming", plan.naming.length],
    ];
    const body = lines
      .filter(([, count]) => count > 0)
      .map(([key, count]) => `• ${t(`tools.validate.branchGone.${key}`, { count })}`)
      .join("\n");
    const title = issues.length > 1
      ? t("tools.validate.branchesRemoveConfirm", { count: issues.length })
      : t(branch ? "tools.validate.branchRemoveConfirm" : "tools.validate.personRemoveConfirm", { name: issues[0].subject });
    setRemoveAsk({
      issues,
      branch,
      ids: plan.people,
      // A lone person with nothing of their own to take along needs no list.
      message: body ? `${title}\n\n${t(branch ? "tools.validate.branchRemoveDeleted" : "tools.validate.personRemoveDeleted")}\n${body}` : title,
    });
  }
  const [batchDone, setBatchDone] = useState<number | null>(null);
  // Findings already repaired from their own row. The re-validate they trigger
  // runs in the worker, so the old list stays up for a moment — these rows go
  // quiet meanwhile instead of inviting a second, no-op click.
  const [fixedRows, setFixedRows] = useState<Set<string>>(() => new Set());

  // A finding on a source record (a date range that ends before it starts, …)
  // opens the same source editor Tools → Sources does, so it can be settled
  // where it is reported; saving re-runs the check.
  const [editSrc, setEditSrc] = useState<string | null>(null);
  const editingSource = useMemo(() => {
    if (!editSrc) return undefined;
    const node = dataset.records.find((r) => r.tag === "SOUR" && r.xref === editSrc);
    if (!node) return undefined;
    return {
      fields: sourceRecordEditFields(dataset.records, node),
      onSave: (fields: EditSourceFields) => {
        onEditSource(editSrc, fields);
        setEditSrc(null);
        scans.refresh("validate");
      },
      // Remove only for a source nothing cites, as in Tools → Sources:
      // deleting a cited record would leave its citations dangling.
      ...(recordCitedBy(dataset, [editSrc]).length === 0
        ? {
            onRemove: () => {
              onRemoveSource(editSrc);
              setEditSrc(null);
              scans.refresh("validate");
            },
          }
        : {}),
    };
  }, [editSrc, dataset, onEditSource, onRemoveSource, scans]);

  // A media file whose name says no form (a label in front of the address, …)
  // opens the link editor the 🔗 chip does; saving re-runs the check.
  const [editMedia, setEditMedia] = useState<{ xref: string; path?: string; url: string } | null>(null);
  function mediaLinkOf(issue: StructIssue): { xref: string; path?: string; url: string } | undefined {
    if (issue.category !== "missingLine" || issue.sample !== "FORM" || issue.fix || issue.recordTag !== "OBJE" || !issue.recordId) return undefined;
    const rec = recordByXref(dataset.records, issue.recordId);
    const file = rec && (issue.path ? nodeAtPath(rec, issue.path) : rec.children.find((c) => c.tag === "FILE"));
    return file?.tag === "FILE" && file.value ? { xref: issue.recordId, path: issue.path, url: file.value } : undefined;
  }

  // Photo-folder check: the local media files referenced by the dataset, and —
  // once checked — the subset not found in the loaded folder. The check is
  // user-triggered (a button click) because resolving a restored folder handle
  // can need permission, which the browser only grants under a user gesture.
  const { folderName, resolveFile } = useMediaFolder();
  const mediaFiles = useMemo(() => collectLocalMediaFiles(dataset), [dataset]);
  const [mediaMissing, setMediaMissing] = useState<MediaFileUse[] | null>(null);
  const [mediaChecking, setMediaChecking] = useState(false);

  async function runMediaCheck() {
    setMediaChecking(true);
    const results = await Promise.all(mediaFiles.map((f) => resolveFile(f.file)));
    setMediaMissing(mediaFiles.filter((_, i) => results[i] === null));
    setMediaChecking(false);
  }

  // One finding's own repair. Every batch button above is also offered here, on
  // the row that raised the question, narrowed to that record — so a user who
  // agrees with three of eight findings can settle those three and leave the
  // rest. It also reaches what Edit cannot: a broken link is invisible there (a
  // family that isn't there draws nothing), so the finding has to carry the fix.
  function runRowFix(issue: ValidationIssue | StructIssue, fix: () => void) {
    fix();
    setFixedRows((prev) => new Set(prev).add(rowKey(issue)));
    scans.refresh("validate");
  }

  /** A source's FILN/PERI restated, asked for on a row: in a Master file, which
   *  keeps those lines otherwise, the row's own ask is what moves them. */
  const fixSourceFields = () => onFixConformance("sourceFields", formatOverrides.standard ? undefined : {});

  /** One whole-file fix, as a batch runs it when every row of its kind is
   *  picked; returns how many records it changed. */
  function runKind(kind: FixKind): number {
    if (kind === "sourceFields") return fixSourceFields();
    return kind === "links" ? onFixBrokenLinks()
      : kind === "sex" ? onFixSexFromRole()
      : kind === "roles" ? onFixSwappedRoles()
      : kind === "godparents" ? onFixMarriageGodparents()
      : kind === "deceased" ? onMarkDeceased(livingTooOldIds())
      : kind === "births" ? onEstimateBirths(birthEstimateIds())
      : kind === "marriageDates" ? onFixMarriageDates(marriageFixes())
      : kind === "dates" ? onFixDates()
      : kind === "nonStandard" ? onFixNonStandardDates()
      : kind === "dangling" ? onFixDanglingRefs()
      : kind === "families" ? onFixDuplicateFamilies()
      : kind === "values" || kind === "repeats" || kind === "forms" || kind === "notes" || kind === "relocate" || kind === "fileTitles" || kind === "titleLinks" || kind === "agency" || kind === "extensions" || kind === "stamps" || kind === "coverage" || kind === "publication" || kind === "templateFields" || kind === "assoDates" || kind === "smartMatch" || kind === "mediaInfo" || kind === "childPedi" || kind === "citationPage" || kind === "eventTypes" ? onFixConformance(kind)
      : onFixDuplicatePointers();
  }

  /** Everyone an undated finding carries a birth estimate for. */
  const birthEstimateIds = () =>
    (report?.issues ?? []).filter((i) => i.birthEstimate).map((i) => i.id);

  /** Every marriage date the marriage findings carry ("born before the
   *  marriage", "undated marriage"). */
  const marriageFixes = () =>
    (report?.issues ?? []).flatMap((i) => (i.marriageFix ? [i.marriageFix] : []));

  /** Everyone the "living over 99" findings name — what the whole-file fix marks deceased. */
  const livingTooOldIds = () =>
    (report?.issues ?? []).filter((i) => i.category === "livingTooOld").map((i) => i.id);

  // The other half starts afresh: its own list, and no word of fixes made in this one.
  useEffect(() => {
    setFilter("all");
    setFixDone(null);
    setBatchDone(null);
  }, [group]);
  // A fix's confirmation says its piece and goes.
  useEffect(() => {
    if (fixDone === null && batchDone === null) return;
    const id = window.setTimeout(() => {
      setFixDone(null);
      setBatchDone(null);
    }, FIX_DONE_MS);
    return () => window.clearTimeout(id);
  }, [fixDone, batchDone]);
  // The last translation given its language takes its chip away: back to All.
  useEffect(() => {
    if (filter === "tranLang" && !structure?.issues.some(isUntaggedTran)) setFilter("all");
    if (filter === "eventText" && !structure?.issues.some(isEventText)) setFilter("all");
    if (filter === "nameType" && !structure?.issues.some(isNameType)) setFilter("all");
    // Its last record settled: back to the findings.
    if (drill && drillRecords(dataset, drill).length === 0) setDrill(null);
    if (filter === "titleLink" && !structure?.issues.some((i) => i.titleLink)) setFilter("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, structure, drill]);
  // Another list is another question: the opened finding closes.
  useEffect(() => { setDrill(null); }, [filter, group]);

  useEffect(() => {
    lastRef.current = null;
    setFilter("all");
    setQuery("");
    setFixDone(null);
    setBatchDone(null);
    setPicked(new Map());
    setBatchPending(false);
  }, [dataset]);

  // A fresh health check has landed: its rows are the repaired truth, so the
  // "already fixed" marks from the previous list have nothing left to suppress.
  useEffect(() => {
    setFixedRows((prev) => (prev.size === 0 ? prev : new Set()));
    // Picks point at rows of the list they were made in.
    setPicked((prev) => (prev.size === 0 ? prev : new Map()));
  }, [report]);
  useEffect(() => { setPicked(new Map()); }, [group]);

  // A new dataset or a changed folder invalidates a prior photo check.
  useEffect(() => {
    setMediaMissing(null);
    setMediaChecking(false);
  }, [dataset, folderName]);
  // "All found" says its piece and goes, bringing the check button back; a
  // list of missing files stays, as it is work still to do.
  useEffect(() => {
    if (mediaMissing === null || mediaMissing.length > 0) return;
    const id = window.setTimeout(() => setMediaMissing(null), FIX_DONE_MS);
    return () => window.clearTimeout(id);
  }, [mediaMissing]);

  useEffect(() => {
    if (active) scans.ensure("validate");
  }, [active, scans]);

  // The encoding the file arrived in, and what the download will make of it.
  const charsetNotes = useMemo(() => charsetNotices(dataset, t), [dataset, t]);
  // The file as GEDCOM: its version, the other one it can be saved in, and
  // what a save supplies for it to be valid at all (a header, a trailer, …).
  const version = ownVersion(dataset);
  const records = dataset.records;
  const { authorName } = useSettingsSlice(AUTHOR_KEYS);
  // Re-render on a change of the date display: findings and fixes quote dates.
  useSettingsSlice(DATE_DISPLAY_KEYS);
  const fileFixes = useMemo(() => completeStructure(records, version, false), [records, version]);

  const q = useDebounced(query).trim().toLowerCase();

  // The unified Health Check list: record-level findings and structural ("spec")
  // findings merged into one stream, filtered by the active category chip and the
  // search box, then sorted errors → warnings → info so both kinds interleave.
  // The "No sex" records a family role settles, and what it settles them to (a
  // subset of the missingSex findings). Recomputed when the report changes (e.g.
  // after a fix). The same map drives the button's count and the rows' marks, so
  // the list points at exactly the records the button will change.
  const inferableSex = useMemo<Map<string, Sex>>(
    () => (report && report.counts.missingSex > 0 ? inferableSexes(dataset) : new Map()),
    [report, dataset],
  );

  // The spouses a swap would move, and the role each lands in — plus how many
  // families that is, which is what the button counts (one swap per family, two
  // findings). Both from the roleSexConflict findings a swap settles on its own.
  const swappedRoleFams = useMemo(
    () => (report && report.counts.roleSexConflict > 0 ? countSwappedRoles(dataset) : 0),
    [report, dataset],
  );
  const swappedRoles = useMemo<Map<string, "husband" | "wife">>(
    () => (report && report.counts.roleSexConflict > 0 ? swappedRoleTargets(dataset) : new Map()),
    [report, dataset],
  );
  // Media records whose title/format the relocate fix would move under FILE,
  // and those holding a second title beside the FILE's own.
  const [fixableRelocate, fixableFileTitles] = useMemo(
    () => (structure?.issues.some((i) => i.relocate)
      ? [countFixableConformance(dataset, "relocate"), countFixableConformance(dataset, "fileTitles")]
      : [0, 0]),
    [structure, dataset],
  );
  // Sources whose flat PLAC/DATE the coverage fix would restate. Up here, with
  // the other counts a row's own button reads (see structRowFix).
  const fixableCoverage = useMemo(
    () => (structure?.issues.some((i) => i.coverage) ? countFixableConformance(dataset, "coverage") : 0),
    [structure, dataset],
  );
  // Sources that are no register, whose flat PLAC/DATE say where and when
  // they were published.
  const fixablePublication = useMemo(
    () => (structure?.issues.some((i) => i.coverage) ? countFixableConformance(dataset, "publication") : 0),
    [structure, dataset],
  );
  // Sources whose MacFamilyTree template fields a standard field says as well.
  const fixableTemplateFields = useMemo(
    () => (structure?.issues.some(isTemplateField) ? countFixableConformance(dataset, "templateFields") : 0),
    [structure, dataset],
  );
  /** The word a program's tag is named by once it is a standard structure: an
   *  event's own name for its `TYPE`, "Edition" in a source's `PUBL`. */
  const standardLabelOf = useCallback((tag: string): string | undefined => {
    const home = standardHomeOf(tag);
    if (home === "event") return t(`event.${eventNameTag(tag)}`, { defaultValue: "" }) || undefined;
    return home === "publication" ? t("tools.validate.editionLabel") : undefined;
  }, [t]);
  // Per program's tag with a standard home, the lines the fix would restate.
  const standardCounts = useMemo(() => {
    const tags = new Map<string, string | undefined>();
    for (const i of structure?.issues ?? []) {
      if (i.category === "customTag" && i.sample && standardHomeOf(i.sample)) tags.set(i.sample, standardLabelOf(i.sample));
    }
    return countVendorToStandard(dataset, tags);
  }, [structure, dataset, standardLabelOf]);
  // Media records whose title is a link the record's FILE lines do not hold.
  const fixableTitleLinks = useMemo(
    () => (structure?.issues.some((i) => i.titleLink) ? countFixableConformance(dataset, "titleLinks") : 0),
    [structure, dataset],
  );
  const titleLinkCount = structure?.issues.filter((i) => i.titleLink).length ?? 0;

  // The rows for one filter and search; the "fixable" chip is the whole list
  // narrowed to the rows that carry a repair.
  const buildRows = (f: Exclude<Filter, "fixable">, query: string): IssueRow[] => {
    const rows: IssueRow[] = [];
    let tranFirst: StructIssue | undefined;
    let tranCount = 0;
    // The same value fix on the same line (TYPE aka → AKA on every name) is
    // one row, its button fixing them all.
    const valueGroups = new Map<string, StructIssue[]>();
    for (const issue of group === "data" ? (report?.issues ?? []) : []) {
      if (f !== "all" && issue.category !== f) continue;
      if (query && !issue.subject.toLowerCase().includes(query)) continue;
      rows.push({ kind: "record", severity: issue.severity, issue });
    }
    for (const issue of structure?.issues ?? []) {
      if (structGroup(issue.category) !== group) continue;
      if (f === "all" && NOTED_ONLY.has(issue.category)) continue;
      // Translations without a language are a chip of their own, carved out
      // of the missing lines they technically are; so are a name's types,
      // which would otherwise bury the other non-standard values.
      if (f === "tranLang" ? !isUntaggedTran(issue)
        : f === "eventText" ? !isEventText(issue)
        : f === "nameType" ? !isNameType(issue)
        : f === "titleLink" ? !issue.titleLink
        : f !== "all" && (issue.category !== f || isUntaggedTran(issue) || isEventText(issue) || isNameType(issue) || issue.titleLink)) continue;
      // Structural rows have no person subject; match the search on the tag/record.
      if (query && !`${issue.sample ?? ""} ${issue.recordId ?? ""}`.toLowerCase().includes(query)) continue;
      // A translation without a language is one row however often it occurs:
      // the per-name list under its chip is where they are settled.
      if (isUntaggedTran(issue)) {
        tranCount++;
        tranFirst ??= issue;
        continue;
      }
      if (isValueFix(issue)) {
        const k = `${issue.messageKey}\0${issue.messageVars?.parent}\0${issue.sample}\0${issue.fix}`;
        const list = valueGroups.get(k);
        if (list) list.push(issue);
        else valueGroups.set(k, [issue]);
        continue;
      }
      rows.push({ kind: "struct", severity: issue.severity, issue });
    }
    for (const list of valueGroups.values()) {
      const issue = list.length > 1 ? { ...list[0], groupCount: list.length } : list[0];
      rows.push({ kind: "struct", severity: issue.severity, issue });
    }
    if (tranFirst) {
      rows.push({
        kind: "struct",
        severity: tranFirst.severity,
        issue: { ...tranFirst, messageKey: TRAN_LANG_KEY, messageVars: { ...tranFirst.messageVars, count: tranCount } },
      });
    }
    // Within a severity and a category, the records by type (people, then
    // families, sources…), and each type by what the row calls its record.
    const titles = new Map<string, string>();
    const titleOf = (issue: StructIssue): string => {
      const id = issue.recordId;
      if (!id) return issue.sample ?? "";
      let title = titles.get(id);
      if (title === undefined) {
        const indi = dataset.individuals.get(id);
        const fam = dataset.families.get(id);
        const rec = indi || fam ? undefined : recordByXref(dataset.records, id);
        title = indi ? nameOf(indi)
          : fam ? [fam.husband, fam.wife].map((s) => (s ? nameOf(dataset.individuals.get(s)) : "")).join(" ")
          : (rec && recordTitle(rec)) ?? id;
        titles.set(id, title);
      }
      return title;
    };
    const tagRank = (tag: string | undefined) => {
      const i = tag ? RECORD_TAG_ORDER.indexOf(tag) : -1;
      return i < 0 ? RECORD_TAG_ORDER.length : i;
    };
    rows.sort((a, b) => {
      if (a.severity !== b.severity) return SEV_RANK[a.severity] - SEV_RANK[b.severity];
      if (a.kind !== b.kind) return a.kind === "record" ? -1 : 1;
      if (a.kind === "record" || b.kind === "record") return 0;
      const x = a.issue;
      const y = b.issue;
      return CATEGORY_ORDER.indexOf(x.category) - CATEGORY_ORDER.indexOf(y.category)
        || tagRank(x.recordTag) - tagRank(y.recordTag)
        || bySizeOfBranch(x, y)
        || titleOf(x).localeCompare(titleOf(y))
        || (x.line ?? 0) - (y.line ?? 0);
    });
    return rows;
  };
  const rowFixOf = (row: IssueRow): RowFix | null =>
    row.kind === "record" ? recordRowFix(row.issue) : structRowFix(row.issue);
  /** A row's fix when it repairs something: removing a custom tag is not a
   *  repair — never counted as fixable, never swept up by "select all fixable"
   *  on the other lists. */
  const repairOf = (row: IssueRow): RowFix | null => {
    const fix = rowFixOf(row);
    return fix && fix.kind !== "customTags" ? fix : null;
  };
  /** What a row's checkbox stands for. On the custom-tags list the removals
   *  themselves are what is picked: the reader came there to clear tags out,
   *  and thirty of them one button at a time is thirty confirmations. */
  const pickFixOf = (row: IssueRow): RowFix | null =>
    drill ? null : filter === "customTag" ? rowFixOf(row) : repairOf(row);
  const allRows = useMemo(
    () => buildRows("all", ""),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [report, structure, group],
  );
  const listed = useMemo(
    () => (filter === "fixable" ? buildRows("all", q).filter((r) => repairOf(r)) : buildRows(filter, q)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [report, structure, filter, q, group, inferableSex, swappedRoles, keptCoverage, fixableRelocate, fixableFileTitles, fixableCoverage, fixablePublication, fixableTemplateFields]);
  // One finding opened into its records: a row per record, each opening the
  // record itself. A row that counts 116 sources names none of them, and the
  // ones a fix cannot settle have to be found to be settled by hand.
  const drillRows = useMemo((): IssueRow[] | null => {
    if (!drill) return null;
    const records = drillRecords(dataset, drill);
    return records.map(({ id, count }) => {
      const issue: StructIssue = { ...drill, recordId: id, groupCount: undefined, messageVars: { ...drill.messageVars, count } };
      PER_RECORD.add(issue);
      return { kind: "struct", severity: issue.severity, issue };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drill, dataset, structure]);
  const shown = drillRows ?? listed;

  const pickable = (row: IssueRow) => !!pickFixOf(row) && !fixedRows.has(rowKey(row.issue));
  const shownPickable = useMemo(
    () => shown.filter(pickable),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown, fixedRows],
  );
  // The checkbox column, on every row of a list where any row has a repair.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pickColumn = useMemo(() => shown.some((r) => pickFixOf(r)), [shown]);
  const fixableTotal = useMemo(
    () => allRows.filter((r) => repairOf(r)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allRows, inferableSex, swappedRoles, keptCoverage, fixableRelocate, fixableFileTitles, fixableCoverage, fixablePublication, fixableTemplateFields],
  );
  function togglePick(row: IssueRow) {
    setPicked((prev) => {
      const next = new Map(prev);
      const k = rowKey(row.issue);
      if (next.has(k)) next.delete(k);
      else next.set(k, row);
      return next;
    });
  }
  const allShownPicked = shownPickable.length > 0 && shownPickable.every((r) => picked.has(rowKey(r.issue)));
  function pickAllShown() {
    setPicked((prev) => {
      const next = new Map(prev);
      for (const r of shownPickable) next.set(rowKey(r.issue), r);
      return next;
    });
  }
  // The detached branches picked for a bulk download or removal, by row key —
  // a selection of its own, offered while the list shows only the branches.
  const [branchPicks, setBranchPicks] = useState<Map<string, ValidationIssue>>(() => new Map());
  const author = submitterOf(useSettingsSlice(SUBMITTER_KEYS));
  const shownBranches = useMemo(
    () => (filter === "island" ? shown : [])
      .filter((r) => r.kind === "record" && r.issue.category === "island" && !fixedRows.has(rowKey(r.issue)))
      .map((r) => r.issue as ValidationIssue),
    [shown, filter, fixedRows],
  );
  function toggleBranch(issue: ValidationIssue) {
    setBranchPicks((prev) => {
      const next = new Map(prev);
      const k = rowKey(issue);
      if (next.has(k)) next.delete(k);
      else next.set(k, issue);
      return next;
    });
  }
  const pickedBranches = [...branchPicks.values()];
  const branchSlug = (issue: ValidationIssue) => branchFileSlug(dataset, issue, t("tools.validate.branchFile"));
  /** The picked branches together, in one GEDCOM file. */
  function exportBranchesOne() {
    const ids = pickedBranches.flatMap((i) => branchOf(dataset, i.id));
    afterPendingAdds(() => {
      downloadText(`${chartSlug(t("tools.validate.branchesFile"))}.ged`, branchGedcomText(dataset, ids, target, author));
    });
  }
  /** Each picked branch in a file of its own, all of them in one ZIP. */
  function exportBranchesZip() {
    const branches = pickedBranches.map((i) => ({ ids: branchOf(dataset, i.id), slug: branchSlug(i) }));
    afterPendingAdds(() => {
      const zip = branchesZip(dataset, branches, target, author);
      downloadBlob(`${chartSlug(t("tools.validate.branchesFile"))}.zip`, new Blob([zip], { type: "application/zip" }));
    });
  }
  /** The picked rows by the fix kind that settles them. */
  function pickedByKind(): Map<FixKind, IssueRow[]> {
    const byKind = new Map<FixKind, IssueRow[]>();
    for (const row of picked.values()) {
      const fix = rowFixOf(row);
      if (!fix) continue;
      const list = byKind.get(fix.kind);
      if (list) list.push(row);
      else byKind.set(fix.kind, [row]);
    }
    return byKind;
  }
  /** Every row of a kind picked: the batch runs the kind's whole-file fix once. */
  const wholeKind = (kind: FixKind, rows: IssueRow[]) =>
    !ROW_ONLY_KINDS.has(kind) && rows.length >= allRows.filter((r) => rowFixOf(r)?.kind === kind).length;
  // The confirmed batch: every picked fix, in one undo step.
  function applyPicked() {
    setBatchPending(false);
    const plan = pickedByKind();
    let changed = 0;
    onFixBatch(() => {
      for (const [kind, rows] of plan) {
        if (wholeKind(kind, rows)) changed += runKind(kind);
        else for (const row of rows) rowFixOf(row)?.run();
      }
    });
    setFixedRows((prev) => new Set([...prev, ...picked.keys()]));
    const [only] = plan.keys();
    if (plan.size === 1 && wholeKind(only, plan.get(only)!)) {
      setFixDone({ kind: only, count: changed });
      setBatchDone(null);
    } else {
      setFixDone(null);
      setBatchDone(picked.size);
    }
    setPicked(new Map());
    // App mutated the live dataset in place — re-validate (in the worker) to
    // refresh both lists; the current ones stay up until the fresh ones arrive.
    scans.refresh("validate");
    setFilter("all");
  }

  // A big file's health check can produce six-figure finding counts — only the
  // rows near the viewport are mounted. The scroll container is the ancestor
  // `.tools-view`, which the hook discovers on its own.
  const virtual = useVirtualList({ count: shown.length, estimate: 34, itemsKey: shown });

  // The highlighted finding: ↑/↓ and Home/End step it, Enter opens its
  // record. Scrolled into view only when a key moved it — the list sits
  // under the summary, and a mount-time scroll would jump past that.
  const [selected, setSelected] = useState(0);
  const listRef = useListFocusKeeper<HTMLUListElement>();
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const keyMoved = useRef(false);
  useEffect(() => { setSelected((s) => Math.min(s, Math.max(0, shown.length - 1))); }, [shown.length]);
  const { scrollToIndex } = virtual;
  useEffect(() => {
    if (!keyMoved.current) return;
    keyMoved.current = false;
    scrollToIndex(selected);
  }, [selected, scrollToIndex]);
  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      if (isEditableTarget(e.target) || isModalOpen() || e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const rows = shownRef.current;
      handleListKey(e, {
        count: rows.length,
        index: selectedRef.current,
        setIndex: (i) => { keyMoved.current = true; setSelected(i); },
        onEnter: (i) => {
          const row = rows[i];
          const id = row?.kind === "record" ? row.issue.id : row && !isGrouped(row.issue) ? row.issue.recordId : undefined;
          if (id) onNavigate(id);
        },
      });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onNavigate]);


  /** This record-level finding's own repair, if a batch button covers it. The
   *  label doubles as the mark that says which rows of a category the button
   *  above would touch — "→ Female" on the three no-sex spouses among eight. */
  function recordRowFix(issue: ValidationIssue): RowFix | null {
    switch (issue.category) {
      case "brokenLink": {
        const target = brokenTarget(issue);
        // A one-way link gets its back-pointer; one to a missing record goes.
        const oneWay = issue.messageKey.endsWith("NotReciprocal");
        if (issue.messageKey === "tools.validate.issue.famsNotReciprocal") {
          // A spouse slot that is taken, or a role the sex can't tell, is the
          // user's to settle: the fix leaves that link alone.
          const indi = dataset.individuals.get(issue.id);
          const fam = target ? dataset.families.get(target) : undefined;
          if (!indi || !fam || !spouseSlotFor(indi, fam)) return null;
        }
        return {
          label: t(oneWay ? "tools.validate.fixOneLinkBack" : "tools.validate.fixOneLink"),
          hint: t(oneWay ? "tools.validate.fixOneLinkBackHint" : "tools.validate.fixOneLinkHint"),
          removes: !oneWay,
          kind: "links",
        run: () => onFixBrokenLinks({ id: issue.id, target }),
        };
      }
      case "duplicatePointer":
        return {
          label: t("tools.validate.fixOneDup"),
          hint: t("tools.validate.fixOneDupHint"),
          removes: true,
          kind: "dups",
        run: () => onFixDuplicatePointers(issue.id),
        };
      case "duplicateFamily":
        return {
          label: t("tools.validate.fixOneDupFamily"),
          hint: t("tools.validate.fixOneDupFamilyHint"),
          kind: "families",
        run: () => onFixDuplicateFamilies(issue.id),
        };
      case "missingSex": {
        const sex = inferableSex.get(issue.id);
        if (!sex) return null;
        return {
          label: t("tools.validate.fixOneValue", { value: t(`sex.${sex}`) }),
          hint: t("tools.validate.fixOneSexHint"),
          kind: "sex",
        run: () => onFixSexFromRole(issue.id),
        };
      }
      case "roleSexConflict": {
        const role = swappedRoles.get(issue.id);
        if (!role) return null;
        return {
          label: t("tools.validate.fixOneValue", { value: t(`field.${role}`) }),
          hint: t("tools.validate.fixOneRoleHint"),
          kind: "roles",
        run: () => onFixSwappedRoles(issue.id),
        };
      }
      case "association":
        if (!issue.marriageGodparent) return null;
        return {
          label: t("tools.validate.fixOneValue", { value: t("assoc.role.WITN") }),
          hint: t("tools.validate.fixOneGodparentHint"),
          kind: "godparents",
          run: () => onFixMarriageGodparents(issue.id),
        };
      case "missingVitals": {
        const value = issue.birthEstimate;
        if (!value) return null;
        return {
          label: t("tools.validate.fixOneValue", { value: displayDateText(value) }),
          hint: `${t("tools.validate.fixOneBirthEstimateHint")} (${value})`,
          kind: "births",
          run: () => onEstimateBirths([issue.id]),
        };
      }
      case "undatedMarriage":
      case "bornBeforeMarriage": {
        const fix = issue.marriageFix;
        if (!fix) return null;
        return {
          label: t("tools.validate.fixOneValue", { value: displayDateText(fix.value) }),
          hint: `${t("tools.validate.fixOneMarriageDateHint")} (${fix.value})`,
          kind: "marriageDates",
          run: () => onFixMarriageDates([fix]),
        };
      }
      case "livingTooOld":
        return {
          label: t("tools.validate.fixOneDeceased"),
          hint: t("tools.validate.fixOneDeceasedHint"),
          kind: "deceased",
        run: () => onMarkDeceased([issue.id]),
        };
      default:
        return null;
    }
  }

  /** The same, for a structural finding. */

  function structRowFix(issue: StructIssue): RowFix | null {
    if (issue.category === "badDate" && issue.fix && issue.recordId) {
      return {
        label: t("tools.validate.fixOneValue", { value: issue.fix }),
        hint: t("tools.validate.struct.fixableTitle", { value: issue.fix }),
        kind: "dates",
        run: () => onFixDates({ id: issue.recordId!, sample: issue.sample }),
      };
    }
    if (issue.category === "nonStandardDate" && issue.fix && issue.recordId) {
      return {
        label: t("tools.validate.fixOneValue", { value: issue.fix }),
        hint: t("tools.validate.struct.fixableTitle", { value: issue.fix }),
        kind: "nonStandard",
        run: () => onFixNonStandardDates({ id: issue.recordId!, sample: issue.sample }),
      };
    }
    if (issue.category === "danglingXref" && issue.recordId) {
      return {
        label: t("tools.validate.fixOneDangling"),
        hint: t("tools.validate.fixOneDanglingHint"),
        removes: true,
        kind: "dangling",
        run: () => onFixDanglingRefs({ id: issue.recordId!, xref: issue.sample }),
      };
    }
    // Standard conformance: a value in the wrong case, or a line repeated as
    // an exact copy — both carry what the fix needs (the line's path).
    if (issue.toNote && issue.recordId) {
      return {
        label: t("tools.validate.fixOneNote"),
        hint: t(isEventText(issue) ? "tools.validate.fixOneNoteHint" : "tools.validate.fixOneNoteLineHint"),
        kind: "notes",
        run: () => onFixConformance("notes", { id: issue.recordId!, path: issue.path }),
      };
    }
    if (isValueFix(issue)) {
      const fix = issue.fix!;
      return {
        label: t("tools.validate.fixOneValue", { value: fix }),
        hint: t("tools.validate.struct.fixableTitle", { value: fix }),
        kind: "values",
        run: () => onFixConformance(undefined, (issue.groupCount ?? 0) > 1
          ? { match: { tag: String(issue.messageVars?.tag), parent: String(issue.messageVars?.parent), sample: issue.sample ?? "", fix } }
          : { id: issue.recordId!, path: issue.path }),
      };
    }
    if (issue.category === "cardinality" && issue.repeat && issue.recordId) {
      return {
        label: t("tools.validate.fixOneRepeat"),
        hint: t("tools.validate.fixOneRepeatHint"),
        removes: true,
        kind: "repeats",
        run: () => onFixConformance("repeats", { id: issue.recordId!, path: issue.path }),
      };
    }
    // A 7.0 event's or fact's missing TYPE: every line that would get this one.
    if (issue.eventType && issue.fix !== undefined && issue.recordId) {
      return {
        label: t("tools.validate.fixOneAdd", { tag: issue.sample, value: issue.fix }),
        hint: t("tools.validate.fixOneAddTypeHint"),
        kind: "eventTypes",
        run: () => onFixConformance("eventTypes", { value: issue.fix }),
      };
    }
    // A media file's missing FORM, read off its name.
    if (issue.category === "missingLine" && issue.fix !== undefined && issue.recordId) {
      return {
        label: t("tools.validate.fixOneAdd", { tag: issue.sample, value: issue.fix }),
        hint: t("tools.validate.fixOneAddHint"),
        // A row may stand for many files: every file lacking this form gets it.
        kind: "forms",
        run: () => onFixConformance("forms", { value: issue.fix }),
      };
    }
    // A link typed as a media title: made a FILE of the record, in every one.
    if (issue.category === "misplacedTag" && issue.titleLink && issue.recordId) {
      return {
        label: t("tools.validate.fixOneTitleLinks"),
        hint: t("tools.validate.fixConformTitleLinksHint"),
        kind: "titleLinks",
        run: () => onFixConformance("titleLinks"),
      };
    }
    // Media lines beside their FILE: one row for the whole habit, so its
    // button moves them in every media record.
    if (issue.category === "misplacedTag" && issue.relocate && issue.recordId) {
      // Once nothing is left to move, a title that differs from the FILE's own
      // is settled by keeping the FILE's — the removal, on the user's word.
      if (issue.sample === "TITL" && fixableRelocate === 0 && fixableFileTitles > 0) {
        return {
          label: t("tools.validate.fixOneFileTitles"),
          hint: t("tools.validate.fixConformFileTitlesHint"),
          removes: true,
          kind: "fileTitles",
          run: () => onFixConformance("fileTitles"),
        };
      }
      return {
        label: t("tools.validate.fixOneRelocate"),
        hint: t("tools.validate.fixOneRelocateHint"),
        kind: "relocate",
        run: () => onFixConformance("relocate"),
      };
    }
    // A source's own agency: one row for the habit, moved in every source —
    // unless the file keeps its program's source fields, the agency among them.
    if (issue.category === "misplacedTag" && issue.agency && issue.recordId && !keptCoverage) {
      return {
        label: t("tools.validate.fixOneAgency"),
        hint: t("tools.validate.fixOneAgencyHint"),
        kind: "agency",
        run: () => onFixConformance("agency"),
      };
    }
    // A source's filing number or periodical: the standard's call number and
    // title, in every source — unless the file keeps its own bare lines.
    // A file that keeps them (a Master file) still offers it on the row.
    if (issue.sourceField && issue.recordId) {
      return {
        label: t("tools.validate.fixOneSourceFields"),
        hint: t("tools.validate.fixOneSourceFieldsHint"),
        kind: "sourceFields",
        run: fixSourceFields,
      };
    }
    // An extension standing in for a 7.0 structure: that structure, in every
    // record. The finding is a 7.0 file's, so the row offers it in a Master
    // file too; only "fix all" waits for a strict 7.0 target.
    if (issue.standardForm && issue.recordId && formatOverrides.standard !== "5.5.1") {
      return {
        label: t("tools.validate.fixOneSourceFields"),
        hint: t("tools.validate.fixOneExtensionsHint"),
        kind: "extensions",
        run: () => onFixConformance("extensions"),
      };
    }
    // A media record's date or place: kept as the extension, in every record.
    if (issue.mediaInfo && issue.recordId) {
      return {
        label: t("tools.validate.fixOneMediaInfo", { tag: issue.sample === "PLAC" ? "_PLACE" : "_DATE" }),
        hint: t("tools.validate.fixOneMediaInfoHint"),
        kind: "mediaInfo",
        run: () => onFixConformance("mediaInfo"),
      };
    }
    // A page typed as SOUR inside a citation: the citation's PAGE.
    if (issue.citationPage && issue.recordId) {
      return {
        label: t("tools.validate.fixOneCitationPage"),
        hint: t("tools.validate.fixOneCitationPageHint"),
        kind: "citationPage",
        run: () => onFixConformance("citationPage"),
      };
    }
    // A child's pedigree on the family's CHIL: into the child's FAMC.
    if (issue.childPedi && issue.recordId) {
      return {
        label: t("tools.validate.fixOneChildPedi"),
        hint: t("tools.validate.fixOneChildPediHint"),
        kind: "childPedi",
        run: () => onFixConformance("childPedi"),
      };
    }
    // MyHeritage's Smart Match citations: the id into PAGE, in every record.
    if (issue.smartMatch && issue.recordId) {
      return {
        label: t("tools.validate.fixOneSmartMatch"),
        hint: t("tools.validate.fixOneSmartMatchHint"),
        kind: "smartMatch",
        run: () => onFixConformance("smartMatch"),
      };
    }
    // A date on an association: kept as its note, in every record.
    if (issue.category === "misplacedTag" && issue.assoDate && issue.recordId) {
      return {
        label: t("tools.validate.fixOneAssoDates"),
        hint: t("tools.validate.fixOneAssoDatesHint"),
        kind: "assoDates",
        run: () => onFixConformance("assoDates"),
      };
    }
    // A source's flat place or date: restated as DATA > EVEN in every source.
    // Only while a source is left that it can restate: the row counts every
    // flat line in the file, and a source whose title names no register type
    // has no coverage to state — a button there would do nothing.
    if (issue.category === "misplacedTag" && issue.coverage && issue.recordId && !keptCoverage && fixableCoverage > 0) {
      return {
        label: t("tools.validate.fixOneCoverage"),
        hint: t("tools.validate.fixOneCoverageHint"),
        kind: "coverage",
        run: () => onFixConformance("coverage"),
      };
    }
    // What is left once the registers are restated: books, newspapers and
    // collections, whose place and date are their publication's.
    if (issue.category === "misplacedTag" && issue.coverage && issue.recordId && !keptCoverage && fixablePublication > 0) {
      return {
        label: t("tools.validate.fixOnePublication"),
        hint: t("tools.validate.fixConformPublicationHint"),
        kind: "publication",
        run: () => onFixConformance("publication"),
      };
    }
    // Change and creation stamps below the records: one row, every record.
    if (issue.category === "misplacedTag" && issue.stamps && issue.recordId) {
      return {
        label: t("tools.validate.fixOneStamps"),
        hint: t("tools.validate.fixOneStampsHint"),
        kind: "stamps",
        run: () => onFixConformance("stamps"),
      };
    }
    // A record id the version refuses: one it accepts, unique in the file.
    // Not a person's or a family's — the open session (start person, merge
    // decisions, Edit) is keyed by those; a download renames them instead.
    if (issue.category === "xrefShape" && issue.recordId && issue.recordTag !== "INDI" && issue.recordTag !== "FAM") {
      return {
        label: t("tools.validate.fixOneXref"),
        hint: t("tools.validate.fixOneXrefHint", { version: issue.messageVars?.version }),
        kind: "xrefs",
        run: () => onFixConformance("xrefs", { id: issue.recordId, value: String(issue.messageVars?.version ?? "") }),
      };
    }
    // A source-template field with a standard field of its own: moved there.
    if (isTemplateField(issue) && fixableTemplateFields > 0) {
      return {
        label: t("tools.validate.fixOneTemplateFields"),
        hint: t("tools.validate.fixConformTemplateFieldsHint"),
        kind: "templateFields",
        run: () => onFixConformance("templateFields"),
      };
    }
    // A program's tag the standard has a structure for: restated as that.
    if (issue.category === "customTag" && issue.sample && (standardCounts.get(issue.sample) ?? 0) > 0) {
      const tag = issue.sample;
      const label = standardLabelOf(tag);
      const target = standardTargetTag(tag, String(issue.messageVars?.version).startsWith("7") ? "7.0" : "5.5.1") ?? "";
      return {
        label: t("tools.validate.fixOneToStandard", { tag: target }),
        hint: t(
          standardHomeOf(tag) === "event" && label ? "tools.validate.fixOneToStandardEventHint" : "tools.validate.fixOneToStandardHint",
          { tag, target, type: label, count: standardCounts.get(tag) },
        ),
        kind: "toStandard",
        run: () => onFixConformance("toStandard", { value: tag, label }),
      };
    }
    // An extension tag: every line of it can go, wherever it stands.
    if (issue.category === "customTag" && issue.sample) {
      return {
        label: t("tools.validate.fixOneRemoveTag"),
        // A finding that counts the tag in one kind of place removes it there only.
        hint: t(issue.tagPlace ? "tools.validate.fixOneRemoveTagPlacedHint" : "tools.validate.fixOneRemoveTagHint", { tag: issue.sample, count: Number(issue.messageVars?.count) || 1 }),
        removes: true,
        kind: "customTags",
        run: () => onFixConformance("customTags", { value: issue.sample, place: issue.tagPlace }),
      };
    }
    // A standard tag where the version has no place for it, and no repair
    // above that knows where it belongs: the lines can go — there only.
    const ownRepair = issue.relocate || issue.titleLink || issue.agency || issue.stamps || issue.coverage || issue.assoDate || issue.mediaInfo || issue.childPedi || issue.citationPage;
    if (issue.category === "misplacedTag" && !ownRepair && issue.recordId && issue.sample && issue.messageVars?.parent) {
      const parent = String(issue.messageVars.parent);
      return {
        label: t("tools.validate.fixOneRemoveTag"),
        hint: t("tools.validate.fixOneRemoveMisplacedHint", { tag: issue.sample, parent, count: Number(issue.messageVars?.count) || 1 }),
        removes: true,
        kind: "customTags",
        run: () => onFixConformance("customTags", { value: issue.sample, parent }),
      };
    }
    return null;
  }

  // How many unparseable dates can be safely repaired (a subset of the badDate
  // structural findings). Recomputed when the structure report changes.
  const fixableDates = useMemo(
    () => (structure && structure.counts.badDate > 0 ? countFixableDates(dataset) : 0),
    [structure, dataset],
  );

  // Missing xrefs whose pointer lines the dangling-reference fix can drop — all
  // of the reported ones except any on a record with no xref of its own (HEAD),
  // which can't carry an undo patch.
  const fixableDangling = useMemo(
    () => (structure && structure.counts.danglingXref > 0 ? countDanglingRefs(dataset) : 0),
    [structure, dataset],
  );

  // Media dates/places and children's PEDIs the fixes would settle.
  const [fixableMediaInfo, fixableChildPedi, fixableCitationPage] = useMemo(
    () => [
      structure?.issues.some((i) => i.citationPage) ? countFixableConformance(dataset, "citationPage") : 0,
      structure?.issues.some((i) => i.mediaInfo) ? countFixableConformance(dataset, "mediaInfo") : 0,
      structure?.issues.some((i) => i.childPedi) ? countFixableConformance(dataset, "childPedi") : 0,
    ],
    [structure, dataset],
  );
  // Smart Match citations the fix would restate.
  const fixableSmartMatch = useMemo(
    () => (structure?.issues.some((i) => i.smartMatch) ? countFixableConformance(dataset, "smartMatch") : 0),
    [structure, dataset],
  );
  // Dates on associations the fix would keep as notes.
  const fixableAssoDates = useMemo(
    () => (structure?.issues.some((i) => i.assoDate) ? countFixableConformance(dataset, "assoDates") : 0),
    [structure, dataset],
  );
  // Records whose nested CHAN/CREA the stamps fix would lift.
  const fixableStamps = useMemo(
    () => (structure?.issues.some((i) => i.stamps) ? countFixableConformance(dataset, "stamps") : 0),
    [structure, dataset],
  );
  // Sources whose own AGNC the agency fix would move under DATA.
  const fixableAgency = useMemo(
    () => (structure?.issues.some((i) => i.agency) ? countFixableConformance(dataset, "agency") : 0),
    [structure, dataset],
  );
  // Records whose extensions the 7.0 fix would restate.
  const fixableExtensions = useMemo(
    () => (formatOverrides.standard === "7.0" && structure?.issues.some((i) => i.standardForm) ? countFixableConformance(dataset, "extensions") : 0),
    [structure, dataset, formatOverrides.standard],
  );
  // What a tag's page is called on this site: the program that wrote the
  // file decides whose page it is (see `termsUri`).
  const headSour = useMemo(() => {
    const head = dataset.records.find((r) => r.tag === "HEAD");
    return head?.children.find((c) => c.tag === "SOUR")?.value?.trim();
  }, [dataset]);
  // Sources whose FILN/PERI the fix would restate.
  const fixableSourceFields = useMemo(
    () => (structure?.issues.some((i) => i.sourceField) ? countFixableConformance(dataset, "sourceFields", formatOverrides) : 0),
    [structure, dataset, formatOverrides],
  );

  // A translation the standard wants a language on, written without one — the
  // worklist below re-reads those lines on the main thread, so only then.
  const untaggedTranCount = structure?.issues.filter(isUntaggedTran).length ?? 0;
  const eventTextCount = structure?.issues.filter(isEventText).length ?? 0;
  const nameTypeCount = structure?.issues.filter(isNameType).length ?? 0;
  const hasUntaggedTran = untaggedTranCount > 0;
  const tranLang = useTranslationLang({
    dataset,
    freshness: structure,
    needed: group === "gedcom" && hasUntaggedTran,
    onApply: onTagTranslations,
    onApplied: () => scans.refresh("validate"),
  });

  if (!report) {
    return scan.status === "error" ? <ToolsError message={scan.message} /> : <ToolsLoading label={t("tools.running")} />;
  }

  // Each half's own count: the tab says it, and "All" within the half.
  const structIn = (g: HealthGroup) =>
    structure?.issues.filter((i) => structGroup(i.category) === g && !NOTED_ONLY.has(i.category)).length ?? 0;
  // What the half lists without counting: its chips stay up even when the
  // half is otherwise clean.
  const notedOnly = structure?.issues.some((i) => structGroup(i.category) === group && NOTED_ONLY.has(i.category)) ?? false;
  const groupTotal: Record<HealthGroup, number> = {
    data: report.issues.length + structIn("data"),
    gedcom: structIn("gedcom"),
  };
  const total = groupTotal[group];

  // The available fix actions, with their counts, gathered into one list. The
  // media-folder check is a read-only probe and so carries no count to repair.
  const fixActions: { kind: FixKind; count: number }[] = [];
  if (report.counts.brokenLink > 0) fixActions.push({ kind: "links", count: report.counts.brokenLink });
  if (report.counts.duplicatePointer > 0) fixActions.push({ kind: "dups", count: report.counts.duplicatePointer });
  if (report.counts.duplicateFamily > 0) fixActions.push({ kind: "families", count: report.counts.duplicateFamily });
  if (fixableDangling > 0) fixActions.push({ kind: "dangling", count: fixableDangling });
  if (swappedRoleFams > 0) fixActions.push({ kind: "roles", count: swappedRoleFams });
  const marriageGodparents = report.issues.filter((i) => i.marriageGodparent).length;
  if (marriageGodparents > 0) fixActions.push({ kind: "godparents", count: marriageGodparents });
  if (inferableSex.size > 0) fixActions.push({ kind: "sex", count: inferableSex.size });
  if (report.counts.livingTooOld > 0) fixActions.push({ kind: "deceased", count: report.counts.livingTooOld });
  if (fixableDates > 0) fixActions.push({ kind: "dates", count: fixableDates });
  // Every non-standard date the check reports with a fix is one the fix restyles.
  const fixableNonStandard = structure?.issues.filter((i) => i.category === "nonStandardDate" && i.fix).length ?? 0;
  if (fixableNonStandard > 0) fixActions.push({ kind: "nonStandard", count: fixableNonStandard });
  // The conformance fixes, counted off the report the way the non-standard
  // dates are: each finding that carries its repair is one the batch makes.
  const conformValues = structure?.issues.filter((i) => isValueFix(i)).length ?? 0;
  if (conformValues > 0) fixActions.push({ kind: "values", count: conformValues });
  const conformNotes = structure?.issues.filter((i) => i.toNote && i.recordId).length ?? 0;
  if (conformNotes > 0) fixActions.push({ kind: "notes", count: conformNotes });
  const conformRepeats = structure?.issues.filter((i) => i.category === "cardinality" && i.repeat && i.recordId).length ?? 0;
  if (conformRepeats > 0) fixActions.push({ kind: "repeats", count: conformRepeats });
  const conformForms = structure?.issues
    .filter((i) => i.category === "missingLine" && i.fix !== undefined && !i.eventType && i.recordId)
    .reduce((n, i) => n + (Number(i.messageVars?.count) || 1), 0) ?? 0;
  if (conformForms > 0) fixActions.push({ kind: "forms", count: conformForms });
  const conformEventTypes = structure?.issues
    .filter((i) => i.eventType && i.recordId)
    .reduce((n, i) => n + (Number(i.messageVars?.count) || 1), 0) ?? 0;
  if (conformEventTypes > 0) fixActions.push({ kind: "eventTypes", count: conformEventTypes });
  if (fixableRelocate > 0) fixActions.push({ kind: "relocate", count: fixableRelocate });
  if (fixableTitleLinks > 0) fixActions.push({ kind: "titleLinks", count: fixableTitleLinks });
  if (fixableFileTitles > 0) fixActions.push({ kind: "fileTitles", count: fixableFileTitles });
  if (fixableAgency > 0 && !keptCoverage) fixActions.push({ kind: "agency", count: fixableAgency });
  if (fixableSourceFields > 0) fixActions.push({ kind: "sourceFields", count: fixableSourceFields });
  if (fixableExtensions > 0) fixActions.push({ kind: "extensions", count: fixableExtensions });
  if (fixableCitationPage > 0) fixActions.push({ kind: "citationPage", count: fixableCitationPage });
  if (fixableMediaInfo > 0) fixActions.push({ kind: "mediaInfo", count: fixableMediaInfo });
  if (fixableChildPedi > 0) fixActions.push({ kind: "childPedi", count: fixableChildPedi });
  if (fixableSmartMatch > 0) fixActions.push({ kind: "smartMatch", count: fixableSmartMatch });
  if (fixableAssoDates > 0) fixActions.push({ kind: "assoDates", count: fixableAssoDates });
  if (fixableCoverage > 0 && !keptCoverage) fixActions.push({ kind: "coverage", count: fixableCoverage });
  if (fixablePublication > 0 && !keptCoverage) fixActions.push({ kind: "publication", count: fixablePublication });
  if (fixableTemplateFields > 0) fixActions.push({ kind: "templateFields", count: fixableTemplateFields });
  if (fixableStamps > 0) fixActions.push({ kind: "stamps", count: fixableStamps });
  const showMediaCheck = !!folderName && mediaFiles.length > 0 && mediaMissing === null;
  // The check runs once per file, not on every visit: fixing a record in Edit
  // and coming back would otherwise still show the old findings. Say so, and
  // let the user re-run on demand.
  //
  // Only then, though. Freshness is keyed on the dataset and the edit version,
  // so a list that isn't stale is the file as it stands and re-running it cannot
  // say anything new — offering the button anyway reads as a warning about a
  // list that is in fact current. It stays up while a re-run is in flight, which
  // is where its progress hint belongs.
  const stale = scans.isStale("validate");
  const rerunning = scan.status === "running";
  const showRerun = stale || rerunning;
  // The batch's confirmation: each picked fix with its count and what it does.
  const batchMessage = batchPending
    ? [t("tools.validate.fixPickedIntro"), ...[...pickedByKind()].map(([kind, rows]) => {
        const count = wholeKind(kind, rows) ? (fixActions.find((a) => a.kind === kind)?.count ?? rows.length) : rows.length;
        // A removal names what goes: the hint alone says "these tags".
        const tags = kind === "customTags" ? `\n${rows.flatMap((r) => (r.kind === "struct" && r.issue.sample ? [r.issue.sample] : [])).join(", ")}` : "";
        return `• ${t(`tools.validate.fix${FIX_SUFFIX[kind]}`, { count })}\n${t(`tools.validate.fix${FIX_SUFFIX[kind]}Hint`)}${tags}`;
      })].join("\n\n")
    : "";
  return (
    <>
      <div className="batch-section-toggle" role="tablist" onKeyDown={tablistKeyDown}>
        {(["data", "gedcom"] as const).map((g) => (
          <button
            key={g}
            role="tab"
            aria-selected={group === g}
            tabIndex={tabIndexFor(group === g)}
            className={`batch-section-tab ${group === g ? "active" : ""}`}
            onClick={() => setGroup(g)}
          >
            {t(`tools.validate.group.${g}`, { version })} <span className="tools-chip-count">{groupTotal[g]}</span>
          </button>
        ))}
      </div>
      <ToolsIntro>
        {group === "data"
          ? t("tools.validate.group.data.hint")
          : t(target.strict ? "tools.validate.group.gedcom.hint.strict" : "tools.validate.group.gedcom.hint.own", { version })}
      </ToolsIntro>
      {showRerun && (
        <ul className="tools-fix-list">
          <li className="tools-fix-item">
            <button
              className={`nav-btn tools-run${stale ? " primary" : ""}`}
              onClick={() => scans.refresh("validate")}
              disabled={rerunning}
            >
              {t("tools.scan.rerun")}
            </button>
            <span className="tools-fix-hint">
              {rerunning ? t("tools.running") : t("tools.validate.stale")}
            </span>
          </li>
        </ul>
      )}
      {batchDone !== null && (
        <p className="tools-clean tools-clean--ok">{t("tools.validate.fixPickedDone", { count: batchDone })}</p>
      )}
      {fixDone !== null && (
        <p className="tools-clean tools-clean--ok">
          {t(
            `tools.validate.fix${FIX_SUFFIX[fixDone.kind]}${fixDone.count > 0 ? "Done" : "None"}`,
            { count: fixDone.count },
          )}
        </p>
      )}
      {group === "data" && mediaMissing !== null && (
        mediaMissing.length === 0 ? (
          <p className="tools-clean tools-clean--ok">{t("tools.validate.media.allFound", { count: mediaFiles.length })}</p>
        ) : (
          <div className="tools-struct">
            <div className="tools-examples-title">{t("tools.validate.media.title")}</div>
            <p className="tools-fix-hint">
              {t("tools.validate.media.missing", { count: mediaMissing.length, total: mediaFiles.length })}
            </p>
            <ul className="tools-issues">
              {mediaMissing.map((m, i) => (
                <li key={`${m.file}-${i}`} className={`tools-issue sev-warning${i % 2 ? " zebra" : ""}`}>
                  <span className="tools-issue-msg" title={m.title ?? m.file}>{m.file}</span>
                  {m.usedBy.length > 0 && <UsageList dataset={dataset} uses={m.usedBy} onNavigate={onNavigate} />}
                </li>
              ))}
            </ul>
          </div>
        )
      )}
      {group === "data" && showMediaCheck && (
        <ul className="tools-fix-list">
          <li className="tools-fix-item">
            <button className="nav-btn tools-run" onClick={runMediaCheck} disabled={mediaChecking}>
              {t("tools.validate.media.check", { count: mediaFiles.length })}
            </button>
            <span className="tools-fix-hint">{t("tools.validate.media.checkHint", { name: folderName })}</span>
          </li>
        </ul>
      )}
      {tranLang.doneNote}
      {editMedia && (
        <MediaLinkDialog
          url={editMedia.url}
          t={t}
          onClose={() => setEditMedia(null)}
          onSave={(url) => {
            onEditMediaFile(editMedia.xref, editMedia.path, url);
            setEditMedia(null);
            scans.refresh("validate");
          }}
        />
      )}
      <AddSourceDialog
        isOpen={editingSource !== undefined}
        onClose={() => setEditSrc(null)}
        onAdd={() => setEditSrc(null)}
        dataset={dataset}
        t={t}
        editing={editingSource}
        standalone
      />
      {removeAsk && (
        <ConfirmDialog
          message={removeAsk.message}
          confirmLabel={removeAsk.issues.length > 1
            ? t("tools.validate.branchesRemove", { count: removeAsk.issues.length })
            : t(removeAsk.branch ? "tools.validate.branchRemove" : "confirm.delete")}
          danger
          busy
          onConfirm={() => {
            const { issues, ids } = removeAsk;
            setRemoveAsk(null);
            onRemoveBranch(ids);
            setFixedRows((prev) => new Set([...prev, ...issues.map(rowKey)]));
            setBranchPicks(new Map());
            scans.refresh("validate");
          }}
          onCancel={() => setRemoveAsk(null)}
        />
      )}
      {batchPending && (
        <ConfirmDialog
          message={batchMessage}
          confirmLabel={t("tools.validate.applyFix")}
          busy
          onConfirm={applyPicked}
          onCancel={() => setBatchPending(false)}
        />
      )}
      {total === 0 && !notedOnly ? (
        group === "gedcom"
          ? <p className="tools-clean">{t("tools.validate.clean.gedcom", { version })}</p>
          : !(mediaMissing && mediaMissing.length > 0) && <p className="tools-clean">{t("tools.validate.clean.data")}</p>
      ) : (
        <>
          <div className="tools-filter-row">
            <TreeSearch value={query} onChange={setQuery} />
            <div className="tools-chips">
              {/* "All" leads the row, as it does on the geocoding and naming
                  pages: the whole list first, then the categories that cut it. */}
              <button
                className={`tools-chip ${filter === "all" ? "active" : ""}`}
                onClick={() => setFilter("all")}
              >
                {t("tools.validate.all")} <span className="tools-chip-count">{total}</span>
              </button>
              {fixableTotal > 0 && (
                <button
                  className={`tools-chip ${filter === "fixable" ? "active" : ""}`}
                  onClick={() => setFilter("fixable")}
                >
                  {t("tools.validate.fixable")} <span className="tools-chip-count">{fixableTotal}</span>
                </button>
              )}
              {CATEGORIES.filter((c) => group === "data" && report.counts[c] > 0).map((c) => (
                <button
                  key={c}
                  className={`tools-chip ${filter === c ? "active" : ""}`}
                  onClick={() => setFilter(c)}
                >
                  {t(`tools.validate.cat.${c}`)} <span className="tools-chip-count">{report.counts[c]}</span>
                </button>
              ))}
              {STRUCT_CATEGORIES.filter((c) => structGroup(c) === group && (structure?.counts[c] ?? 0) > 0).map((c) => {
                const count = structure!.counts[c]
                  - (c === "missingLine" ? untaggedTranCount : 0)
                  - (c === "enumValue" ? eventTextCount + nameTypeCount : 0)
                  - (c === "misplacedTag" ? titleLinkCount : 0);
                return count > 0 && (
                  <button
                    key={c}
                    className={`tools-chip ${filter === c ? "active" : ""}`}
                    onClick={() => setFilter(c)}
                  >
                    {t(`tools.validate.struct.cat.${c}`)} <span className="tools-chip-count">{count}</span>
                  </button>
                );
              })}
              {group === "gedcom" && titleLinkCount > 0 && (
                <button
                  className={`tools-chip ${filter === "titleLink" ? "active" : ""}`}
                  onClick={() => setFilter("titleLink")}
                >
                  {t("tools.validate.titleLink.title")} <span className="tools-chip-count">{titleLinkCount}</span>
                </button>
              )}
              {group === "gedcom" && nameTypeCount > 0 && (
                <button
                  className={`tools-chip ${filter === "nameType" ? "active" : ""}`}
                  onClick={() => setFilter("nameType")}
                >
                  {t("tools.validate.nameType.title")} <span className="tools-chip-count">{nameTypeCount}</span>
                </button>
              )}
              {group === "gedcom" && hasUntaggedTran && (
                <button
                  className={`tools-chip ${filter === "tranLang" ? "active" : ""}`}
                  onClick={() => setFilter("tranLang")}
                >
                  {t("tools.validate.tranLang.title")} <span className="tools-chip-count">{untaggedTranCount}</span>
                </button>
              )}
              {group === "gedcom" && eventTextCount > 0 && (
                <button
                  className={`tools-chip ${filter === "eventText" ? "active" : ""}`}
                  onClick={() => setFilter("eventText")}
                >
                  {t("tools.validate.eventText.title")} <span className="tools-chip-count">{eventTextCount}</span>
                </button>
              )}
            </div>
          </div>
          {/* What saving will do to a file that didn't arrive as UTF-8. It sits
              directly above the findings — so filtering to Encoding puts it
              beside the decoder's own line, which says what was read but not
              what leaves. Outside the virtual list: its rows must stay a
              uniform height. */}
          {group === "gedcom" && charsetNotes.map((note, i) => <p className="tools-note" key={i}>{note}</p>)}
          {group === "gedcom" && fileFixes.map((fix) => (
            <p className="tools-file-note" key={fix}>{t(`preview.fix.${fix}`, { name: submitterName({ name: authorName }) })}</p>
          ))}
          {/* The per-name language worklist, with its two buttons, above the
              findings it answers. */}
          {filter === "tranLang" && <>{tranLang.actions}{tranLang.list}</>}
          {/* The detached branches, picked for one download or one removal. */}
          {shownBranches.length > 0 && (
            <div className="tools-pick-bar">
              <button type="button" className="nav-btn primary tools-run" data-busy-cursor onClick={exportBranchesOne} disabled={!pickedBranches.length}>
                <DownloadIcon size={13} />
                {t("tools.validate.branchesExportOne", { count: pickedBranches.length })}
              </button>
              <button type="button" className="nav-btn tools-run" data-busy-cursor onClick={exportBranchesZip} disabled={!pickedBranches.length}>
                <DownloadIcon size={13} />
                {t("tools.validate.branchesExportZip", { count: pickedBranches.length })}
              </button>
              <button type="button" className="nav-btn danger tools-run" onClick={() => askRemove(pickedBranches, true)} disabled={!pickedBranches.length}>
                <TrashIcon size={13} />
                {t("tools.validate.branchesRemove", { count: pickedBranches.length })}
              </button>
              <button
                type="button"
                className="tools-issue-link"
                onClick={() => setBranchPicks(new Map(shownBranches.map((i) => [rowKey(i), i])))}
                disabled={pickedBranches.length === shownBranches.length}
              >
                {t("tools.validate.branchesPickAll", { count: shownBranches.length })}
              </button>
              <button type="button" className="tools-issue-link" onClick={() => setBranchPicks(new Map())} disabled={!pickedBranches.length}>
                {t("tools.sources.dupSelectNone")}
              </button>
            </div>
          )}
          {/* Picking rows for one batch: all fixable rows of the view, or some. */}
          {shownPickable.length > 0 && (
            <div className="tools-pick-bar">
              <button className="nav-btn primary tools-run" onClick={() => setBatchPending(true)} disabled={picked.size === 0}>
                {t("tools.validate.fixPicked", { count: picked.size })}
              </button>
              <button className="tools-issue-link" onClick={pickAllShown} disabled={allShownPicked}>
                {t("tools.validate.pickAll", { count: shownPickable.length })}
              </button>
              <button className="tools-issue-link" onClick={() => setPicked(new Map())} disabled={picked.size === 0}>
                {t("tools.sources.dupSelectNone")}
              </button>
            </div>
          )}
          {drill && (
            <div className="tools-pick-bar">
              <button className="tools-issue-link" onClick={() => setDrill(null)}>{t("tools.validate.drillBack")}</button>
              <span className="tools-issue-msg">
                {t(drill.messageKey, drill.messageVars)}
              </span>
            </div>
          )}
          {shown.length === 0 ? (
            <p className="tools-clean">{t("tools.search.noMatch")}</p>
          ) : (
            <ul className="tools-issues" ref={listRef} tabIndex={-1}>
              <li className="v-spacer" style={{ height: virtual.padTop }} ref={virtual.topRef} aria-hidden />
              {shown.slice(virtual.start, virtual.end).map((row, j) => {
                const i = virtual.start + j;
                const zebra = (i % 2 ? " zebra" : "") + (i === selected ? " selected" : "");
                const current = i === selected ? "true" : undefined;
                return row.kind === "record" ? (
                  <li key={`r-${row.issue.id}-${row.issue.category}-${i}`} className={`tools-issue sev-${row.issue.severity}${zebra}`} aria-current={current}>
                    <PickBox row={row} pickable={pickable(row)} column={pickColumn} picked={picked.has(rowKey(row.issue))} onToggle={togglePick} />
                    {filter === "island" && row.issue.category === "island" && (
                      fixedRows.has(rowKey(row.issue))
                        ? <input type="checkbox" className="tools-pick tools-pick--blank" checked={false} readOnly disabled tabIndex={-1} aria-hidden />
                        : (
                          <input
                            type="checkbox"
                            className="tools-pick"
                            checked={branchPicks.has(rowKey(row.issue))}
                            onChange={() => toggleBranch(row.issue)}
                            aria-label={t("tools.validate.branchPick")}
                          />
                        )
                    )}
                    <PersonLink dataset={dataset} id={row.issue.id} fallback={row.issue.subject} onNavigate={onNavigate} />
                    <span className="tools-issue-msg"><LinkedTags text={t(row.issue.messageKey, issueVars(row.issue))} headSour={headSour} /></span>
                    <RowFixButton
                      fix={recordRowFix(row.issue)}
                      done={fixedRows.has(rowKey(row.issue))}
                      onRun={(run) => runRowFix(row.issue, run)}
                    />
                    {row.issue.category === "island" && (
                      <BranchActions
                        dataset={dataset}
                        personId={row.issue.id}
                        slug={branchSlug(row.issue)}
                        done={fixedRows.has(rowKey(row.issue))}
                        onRemove={() => askRemoveBranch(row.issue)}
                      />
                    )}
                    {row.issue.category === "orphan" && (
                      fixedRows.has(rowKey(row.issue))
                        ? <span className="tools-issue-fixed">{t("tools.validate.fixOneDone")}</span>
                        : (
                          <button
                            type="button"
                            className="tools-issue-fix tools-issue-iconfix tools-issue-end"
                            title={t("tools.validate.personRemoveTip")}
                            onClick={() => askRemoveBranch(row.issue)}
                          >
                            <TrashIcon size={13} />
                            {t("tools.validate.personRemove")}
                          </button>
                        )
                    )}
                  </li>
                ) : (
                  <StructRow
                    key={`s-${row.issue.category}-${i}`}
                    pick={<PickBox row={row} pickable={pickable(row)} column={pickColumn} picked={picked.has(rowKey(row.issue))} onToggle={togglePick} />}
                    onEditSource={setEditSrc}
                    issue={row.issue}
                    zebra={zebra}
                    current={current}
                    dataset={dataset}
                    onNavigate={onNavigate}
                    // A record of an opened finding is there to be edited: the
                    // finding's own fix is file-wide, and stays on its row.
                    fix={drill ? null : structRowFix(row.issue)}
                    done={fixedRows.has(rowKey(row.issue))}
                    onRun={(run) => runRowFix(row.issue, run)}
                    headSour={headSour}
                    open={row.issue.messageKey === TRAN_LANG_KEY && filter !== "tranLang"
                      ? { label: t("tools.validate.tranLang.open"), run: () => setFilter("tranLang") }
                      : mediaLinkOf(row.issue)
                        ? { label: t("mediaLink.title"), run: () => setEditMedia(mediaLinkOf(row.issue)!) }
                        // A source's own finding with no fix (a reversed range, …) is
                        // settled in its editor: say so on the row, not only on the title.
                        : row.issue.recordTag === "SOUR" && row.issue.recordId && !isGrouped(row.issue) && (drill || !structRowFix(row.issue))
                          ? { label: t("tools.validate.editSourceOpen"), run: () => setEditSrc(row.issue.recordId!) }
                          // A row standing for several records: which ones.
                          : !drill && isGrouped(row.issue) && canDrill(row.issue)
                            ? { label: t("tools.validate.drillOpen"), run: () => setDrill(row.issue), lead: true }
                            : undefined}
                  />
                );
              })}
              <li className="v-spacer" style={{ height: virtual.padBottom }} ref={virtual.bottomRef} aria-hidden />
            </ul>
          )}
        </>
      )}
    </>
  );
}

/** A fixable row's checkbox, picking it for a batch; nothing on a row with no
 *  fix (or one already fixed). */
function PickBox({
  row,
  pickable,
  column,
  picked,
  onToggle,
}: {
  row: IssueRow;
  pickable: boolean;
  /** Whether the list shows a checkbox column at all. */
  column: boolean;
  picked: boolean;
  onToggle: (row: IssueRow) => void;
}) {
  const { t } = useTranslation();
  // A list with a checkbox column keeps it on every row: a row with nothing
  // to pick holds the place, so the names stay in one line.
  if (!pickable) {
    return column
      ? <input type="checkbox" className="tools-pick tools-pick--blank" disabled tabIndex={-1} aria-hidden />
      : null;
  }
  return (
    <input
      type="checkbox"
      className="tools-pick"
      checked={picked}
      onChange={() => onToggle(row)}
      aria-label={t("tools.validate.pickOne")}
    />
  );
}

/** A branch file's name: its youngest member, surname first, the years the
 *  branch spans and the word for a branch — `Kos-Pavel-1900-1930-branch` — so
 *  the files of many branches sort by family and tell apart by name. */
function branchFileSlug(dataset: Dataset, issue: ValidationIssue, word: string): string {
  const years = issue.messageVars?.years;
  const name = dataset.individuals.get(issue.id)?.names[0];
  return chartSlug(
    ...(name?.surname || name?.given ? [name.surname, name.given] : [name?.full]),
    typeof years === "string" ? years.replace("–", "-") : undefined,
    word,
  );
}

/** A detached branch's own actions, at the end of its row: download the whole
 *  branch as a GEDCOM file, or remove it from the file. The branch's members
 *  are looked up only on click — the scan carries just the youngest member and
 *  the count. */
function BranchActions({ dataset, personId, slug, done, onRemove }: {
  dataset: Dataset;
  personId: string;
  /** The downloaded file's name, without `.ged`. */
  slug: string;
  /** Removed: the row waits for the re-run health check to drop it. */
  done: boolean;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const { target } = useTargetFormat();
  // The author a branch file without a submitter is given, as in the charts.
  const author = submitterOf(useSettingsSlice(SUBMITTER_KEYS));
  const exportBranch = () => exportChartGedcom(dataset, branchOf(dataset, personId), slug, target, author);
  if (done) return <span className="tools-issue-fixed">{t("tools.validate.fixOneDone")}</span>;
  return (
    <span className="tools-issue-actions">
      <button
        type="button"
        className="tools-issue-icon"
        title={t("tools.validate.branchExport")}
        aria-label={t("tools.validate.branchExport")}
        onClick={exportBranch}
      >
        <DownloadIcon size={13} />
        GEDCOM
      </button>
      <button type="button" className="tools-issue-fix tools-issue-iconfix" title={t("tools.validate.branchRemoveTip")} onClick={onRemove}>
        <TrashIcon size={13} />
        {t("tools.validate.branchRemove")}
      </button>
    </span>
  );
}

/** A row's own fix button — or, once clicked, the note that it ran. Rendered at
 *  the end of the row, in place of nothing when the row has no repair of its
 *  own. Removals wear the danger colour, corrections the "changed" one. */
function RowFixButton({
  fix,
  done,
  onRun,
}: {
  fix: RowFix | null;
  done: boolean;
  onRun: (run: () => void) => void;
}) {
  const { t } = useTranslation();
  if (!fix) return null;
  if (done) return <span className="tools-issue-fixed">{t("tools.validate.fixOneDone")}</span>;
  return (
    <button
      className={`tools-issue-fix${fix.removes ? "" : " sets"}`}
      title={fix.hint}
      onClick={() => onRun(fix.run)}
    >
      {fix.label}
    </button>
  );
}

/** The tags a structure finding is about (its `tag` and `parent` vars), set
 *  as code in its message. A data finding's `tag` is an event's label. */
function codedTags(issue: { messageKey: string; messageVars?: Record<string, unknown> }): string[] | undefined {
  if (!issue.messageKey.startsWith("tools.validate.struct.")) return undefined;
  const v = issue.messageVars;
  return [v?.tag, v?.parent].filter((x): x is string => typeof x === "string");
}

/** The one row standing for every translation without a language. */
const TRAN_LANG_KEY = "tools.validate.struct.issue.missingTranLang";

/** Findings tallied across the file under one row ("(78×)"): their record is
 *  only the first of many, so the row names none. */
const GROUPED_KEYS = new Set([
  "tools.validate.struct.issue.misplaced",
  "tools.validate.struct.issue.misplacedRoot",
  "tools.validate.struct.issue.misplacedStamp",
  "tools.validate.struct.issue.missingMany",
  "tools.validate.struct.issue.smartMatch",
  "tools.validate.struct.issue.inexactDate",
  TRAN_LANG_KEY,
  "tools.validate.struct.issue.misplacedStamps",
  "tools.validate.struct.issue.unknownTag",
  "tools.validate.struct.issue.customTag",
  "tools.validate.struct.issue.customTagKnown",
  "tools.validate.struct.issue.customTagBare",
  "tools.validate.struct.issue.customTagStandard",
  "tools.validate.struct.issue.danglingXref",
]);
function isGrouped(i: StructIssue): boolean {
  if (PER_RECORD.has(i)) return false;
  return (GROUPED_KEYS.has(i.messageKey) && Number(i.messageVars?.count) > 1) || (i.groupCount ?? 0) > 1;
}

/** The rows of an opened finding: each stands for one record, whatever it counts. */
const PER_RECORD = new WeakSet<StructIssue>();

/** Whether a grouped finding can be opened into its records: one that names
 *  the tag it is about — misplaced under a path, or an extension anywhere.
 *  Not the change stamps, which are one row for every record in the file. */
function canDrill(i: StructIssue): boolean {
  if (!i.sample || i.stamps) return false;
  return i.category === "customTag" || (i.category === "misplacedTag" && !!i.messageVars?.parent);
}

function drillRecords(dataset: Dataset, i: StructIssue): { id: string; count: number }[] {
  if (!canDrill(i)) return [];
  const under = i.tagPlace ? privacyPlaceTest(i.tagPlace, dataset.version === "7.0" ? "7.0" : "5.5.1") : undefined;
  return recordsWithTag(dataset.records, i.sample!, i.category === "misplacedTag" ? String(i.messageVars!.parent) : undefined, under);
}

/** A value the fix rewrites in place: a mis-spelt enumeration value, or a
 *  coordinate in the standard's form. */
function isValueFix(i: StructIssue): boolean {
  return (i.category === "enumValue" || i.category === "valueFormat") && i.fix !== undefined && !i.toNote && !!i.recordId;
}

/** Text on an event line (`DEAT 1.5y old`), which the fix moves into a note. */
function isEventText(i: StructIssue): boolean {
  return i.messageKey === "tools.validate.struct.issue.badY" && !!i.toNote;
}

/** A name's type (`NAME > TYPE`) outside the version's list, or in another
 *  case than it writes. */
function isNameType(i: StructIssue): boolean {
  return i.category === "enumValue" && String(i.messageVars?.parent).endsWith(".NAME.TYPE");
}

/** A MacFamilyTree source-template field on a source, which a standard field
 *  says as well — reported as the program's tag, or as an unknown one once
 *  the file no longer carries the template that declared it. */
function isTemplateField(i: StructIssue): boolean {
  return (i.category === "customTag" || i.category === "unknownTag") && i.recordTag === "SOUR"
    && !!i.sample && TEMPLATE_STANDARD_TAGS.has(i.sample);
}

/** A translation the standard wants a language on, written without one. */
function isUntaggedTran(i: StructIssue): boolean {
  return i.messageKey === "tools.validate.struct.issue.missing" && i.sample === "LANG" && String(i.messageVars?.parent).endsWith(".TRAN");
}

// ── Structural ("spec") validation ───────────────────────────────────────────

const STRUCT_CATEGORIES: StructCategory[] = [
  "syntax",
  "level",
  "strayCont",
  "danglingXref",
  "unusedRecord",
  "duplicateXref",
  "pointerType",
  "encoding",
  "version",
  "unknownTag",
  "misplacedTag",
  "cardinality",
  "missingLine",
  "enumValue",
  "valueFormat",
  "xrefShape",
  "badDate",
  "impossibleDate",
  "reversedRange",
  "shortYear",
  "nonStandardDate",
  "ambiguousDate",
  "customTag",
];

/** A record reference for a structural issue: an individual renders as a clickable
 *  person link; a family expands to its husband & wife links (so the row reads as
 *  the couple, not a bare @F..@ xref). Any other top-level record (SOUR, REPO,
 *  OBJE, NOTE, HEAD, …) is shown as plain `TAG @id@` to identify its type —
 *  *not* a link, since GED Merge can't open those records. */
function RecordRef({
  dataset,
  id,
  tag,
  onNavigate,
  onEditSource,
}: {
  dataset: Dataset;
  id?: string;
  tag?: string;
  onNavigate: (id: string) => void;
  /** A source opens its editor, as a person opens in Edit. */
  onEditSource?: (xref: string) => void;
}) {
  const { t } = useTranslation();
  // A person or a couple starts with its type too, as every other row does.
  const typeTag = tag && <span className="tools-struct-rec tools-struct-rec-tag">{tag}</span>;
  if (id && dataset.individuals.has(id)) {
    return (
      <span className="tools-couple-ref">
        {typeTag}
        <PersonLink dataset={dataset} id={id} fallback={id} onNavigate={onNavigate} />
      </span>
    );
  }
  const fam = id ? dataset.families.get(id) : undefined;
  const spouses = fam ? [fam.husband, fam.wife].filter((s): s is string => !!s) : [];
  if (spouses.length > 0) {
    return (
      <span className="tools-couple-ref">
        {typeTag}
        {spouses.map((sid, i) => (
          <span key={sid}>
            {i > 0 && <span className="tools-usage-amp">&amp;</span>}
            <PersonLink dataset={dataset} id={sid} fallback={sid} onNavigate={onNavigate} />
          </span>
        ))}
      </span>
    );
  }
  // A source, a media object, a repository: named by its title, so the row can
  // be found again in the file — the bare id stays on the hover.
  const record = id ? recordByXref(dataset.records, id) : undefined;
  const title = record && recordTitle(record);
  const ref = [tag, id].filter(Boolean).join(" ");
  if (title && id && record?.tag === "SOUR" && onEditSource) {
    return (
      <button
        type="button"
        className="tools-struct-rec tools-struct-rec--edit"
        title={t("tools.validate.editSource", { ref })}
        onClick={() => onEditSource(id)}
      >
        {tag && <span className="tools-struct-rec-tag">{tag}</span>} {title}
      </button>
    );
  }
  if (title) {
    return (
      <span className="tools-struct-rec" title={ref}>
        {tag && <span className="tools-struct-rec-tag">{tag}</span>} {title}
      </span>
    );
  }
  // No title (HEAD, a bare id): the tag in the same small type as everywhere.
  return (
    <span className="tools-struct-rec">
      {tag && <span className="tools-struct-rec-tag">{tag}</span>}
      {id && ` ${id}`}
    </span>
  );
}

function StructRow({
  issue,
  zebra,
  current,
  dataset,
  onNavigate,
  fix,
  done,
  onRun,
  onEditSource,
  open,
  headSour,
  pick,
}: {
  issue: StructIssue;
  /** Class suffix from the list — " zebra", " selected", or both. */
  zebra?: string;
  /** The list's highlighted row. */
  current?: "true";
  dataset: Dataset;
  onNavigate: (id: string) => void;
  fix: RowFix | null;
  done: boolean;
  onRun: (run: () => void) => void;
  onEditSource: (xref: string) => void;
  /** Takes the reader to where the finding is settled (no fix of its own). */
  open?: { label: string; run: () => void; /** Ahead of the row's fix, not after it. */ lead?: boolean };
  /** The file's producer (`HEAD.SOUR`): whose page a tag in the message links. */
  headSour?: string;
  /** The row's checkbox for a batch (empty when it has no fix). */
  pick?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <li className={`tools-issue sev-${issue.severity}${zebra ?? ""}`} title={issue.tooltip} aria-current={current}>
      {pick}
      {issue.recordTag && isGrouped(issue) ? (
        <span className="tools-struct-rec"><span className="tools-struct-rec-tag">{issue.recordTag}</span></span>
      ) : issue.recordTag ? (
        <RecordRef dataset={dataset} id={issue.recordId} tag={issue.recordTag} onNavigate={onNavigate} onEditSource={onEditSource} />
      ) : issue.line != null ? (
        <span className="tools-struct-loc">{t("tools.validate.struct.atLine", { line: issue.line })}</span>
      ) : null}
      <span className="tools-issue-msg">
        <LinkedTags
          text={t(issue.messageKey, issue.messageVars?.software === MULTI
            ? { ...issue.messageVars, software: t("tools.validate.struct.severalPrograms") }
            : issue.messageVars)}
          headSour={headSour}
          // A tag no table knows still gets the page that says so.
          unknown={issue.category === "unknownTag" ? issue.sample : undefined}
          code={codedTags(issue)}
        />
        {(issue.groupCount ?? 0) > 1 && ` (${issue.groupCount}×)`}
      </span>
      {open?.lead && <button className="tools-issue-fix sets" onClick={open.run}>{open.label}</button>}
      <RowFixButton fix={fix} done={done} onRun={onRun} />
      {open && !open.lead && <button className="tools-issue-fix sets" onClick={open.run}>{open.label}</button>}
      {/* A repairable date whose record can't carry an undo patch (no xref of its
          own) keeps the plain preview mark — the batch fix skips it too. */}
      {issue.fix && !fix && (
        <span className="tools-struct-fixable" title={t("tools.validate.struct.fixableTitle", { value: issue.fix })}>
          {t("tools.validate.struct.fixable", { value: issue.fix })}
        </span>
      )}
    </li>
  );
}
