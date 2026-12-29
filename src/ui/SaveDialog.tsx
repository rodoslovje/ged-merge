import { Fragment, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useModalKeyboard } from "../keyboard/useModalKeyboard";
import { isItemizedChange, reportTotals, type ChangeReport, type DeferredChange, type FieldChange, type GraftJoinPerson } from "../merge/merge";
import type { Dataset, GedNode, Individual } from "../gedcom/types";
import type { SerializeOptions } from "../gedcom/serialize";
import { diffRecord, recordsByXref, type RecordDiff } from "../save/recordDiff";
import { Segmented } from "./Segmented";
import { datesTooltipOf, lifespanApproxOf, lifespanOf } from "../gedcom/lifespan";
import { isPrivateNode } from "../gedcom/private";
import { customEventLabel, eventDisplayLabel } from "../gedcom/eventTags";
import { sexClass } from "./sex";
import { YearsText } from "./YearsText";
import { EVENT_ORDER } from "../review/fields";
import { MULTI, inLanguage, vendorTagInfo } from "../gedcom/vendorTags";
import { charsetNotices } from "./charsetNotice";
import { completeStructure, convertVersion, outputOptions, ownVersion, type OutputVersion } from "../save/outputFile";
import { cloneNode, recordLookup } from "../gedcom/node";
import { useVirtualList } from "./useVirtualList";
import { useTargetFormat } from "./TargetFormatContext";

/** At most this many of the conversion's rewrites are listed in the dialog;
 *  the change report carries them all. */
const MAX_CONVERSION_LINES = 200;
/** Above this many records the conversion's rewrites are worked out only when
 *  the reader opens their list: listing them converts a copy of the whole
 *  file, seconds and a second copy in memory on a file of half a million. */
const EAGER_CONVERSION_RECORDS = 20_000;
import { SourceRefs } from "./SourceRef";
import { LinkIcons } from "./FieldValue";
import type { Translate } from "../locales/i18n";
import { AUTHOR_KEYS, submitterOf, useNameOf, useSetSettings, useSettingsSlice, type AppSettings } from "./SettingsContext";
import { submitterName } from "../gedcom/newFile";
import { recordLabeller } from "./recordLabel";
import { LinkedTags } from "./TagLinks";
import { acquireSaveFolder, allowWrite, saveFolderName, supportsSaveToDisk, type SaveDestination, type SaveTarget } from "./saveTarget";

/** The preferences this dialog reads (and writes): whether the save also
 *  downloads the change report, and which reading of the changes it opens on. */
const SAVE_REPORT_KEYS = ["saveReport", "saveDestination", "saveDiffView", ...AUTHOR_KEYS] as const satisfies readonly (keyof AppSettings)[];

/** A change with no text value — it carries only source/link icons to render inline. */
function isIconChange(c: FieldChange): boolean {
  return !c.from && !c.to && !c.segments && !!(c.sources?.length || c.links?.length);
}

/** The 🔒 the editor puts on anything flagged private, repeated here so the last
 *  screen before the file is written says which of these values stay unpublished.
 *  A marker, not a toggle — nothing is editable in this dialog.
 *
 *  `off` is the opposite news: a value that *was* private and will now be
 *  published. That direction needs a mark of its own — silence would read as
 *  "nothing about privacy here", which is the one thing it must not say. */
function PrivateMark({ t, off }: { t: Translate; off?: boolean }) {
  return (
    <span
      className={`preview-private${off ? " is-off" : ""}`}
      title={t(off ? "preview.privateRemoved" : "preview.private")}
      aria-label={t(off ? "preview.privateRemoved" : "edit.privateLabel")}
    >
      {off ? "🔓" : "🔒"}
    </span>
  );
}


interface Props {
  report: ChangeReport;
  title: string;
  /** The record forest this save writes, and each changed record as it read
   *  before — the two sides of the line diff (see {@link SavePreview}). */
  records: GedNode[];
  beforeRecords: Map<string, GedNode>;
  /** The save's filenames: the GEDCOM first, then the change report — which is
   *  written only when the reader ticks it (see {@link AppSettings.saveReport}). */
  files: string[];
  downloadLabel: string;
  /** Confirm the download. Takes the vendor tags this dialog just stripped from
   *  the tree, so the change report can say the file lost them, and the GEDCOM
   *  version the reader chose to write it in, and where the save goes — with
   *  write access to a folder or file already granted. */
  onConfirm: (excludedTags: string[], version: OutputVersion, target: SaveTarget) => void;
  /** A live handle to the opened main file, where the browser gave one: the
   *  file a save may overwrite, and the folder its picker opens in. */
  openFile?: FileSystemFileHandle | null;
  /** The version the dialog opens on, when not the file's own. */
  initialVersion?: OutputVersion;
  onClose: () => void;
  /** IDs of records that came from edit mode (show navigate/remove buttons). */
  editRecordIds?: Set<string>;
  /** Called when the user clicks a person name to return to the editor. */
  onNavigate?: (id: string) => void;
  /** Called when the user removes a record from the pending save. */
  onRemove?: (id: string, kind: "individual" | "family") => void;
  /** Whether `onRemove` can take this record out without breaking a link —
   *  the button is offered only where it can. */
  canRemove?: (id: string, kind: "individual" | "family") => boolean;
  /** Called when the user clicks an unconfirmed-identity row — opens that match
   *  pair in the review, where rejecting it is one click. */
  onOpenPair?: (mainId: string, compareId: string) => void;
  /** When provided, individual records show sex colour and lifespan. */
  dataset?: Dataset;
  /** Consistency findings on the output (e.g. dangling pointers) — shown as a
   *  warning strip so the user sees them before confirming the download. */
  integrityWarnings?: string[];
}

interface RecordGroup {
  id: string;
  label: string;
  isNew: boolean;
  /** A new record brought in by a whole-branch graft (import ancestors/descendants). */
  isImported: boolean;
  isRemoved: boolean;
  /** Found by the save-time audit rather than by change tracking: the record
   *  reaches the file different from how it arrived, with no field detail to
   *  show for it. */
  isUndescribed: boolean;
  changes: FieldChange[];
}

export function SaveDialog({
  report,
  title,
  records,
  beforeRecords,
  files,
  downloadLabel,
  onConfirm,
  onClose,
  editRecordIds,
  onNavigate,
  onRemove,
  canRemove: canRemoveRecord,
  onOpenPair,
  dataset,
  integrityWarnings,
  initialVersion,
  openFile,
}: Props) {
  const { t, i18n } = useTranslation();
  // Opens on Download: the preview above it can run to hundreds of rows, each
  // with its own buttons, and the answer to the dialog is the last of them.
  const downloadBtn = useRef<HTMLButtonElement>(null);
  const modalRef = useModalKeyboard(true, onClose, {
    onConfirm: () => { if (canDownload) void handleConfirm(); },
    initialFocus: downloadBtn,
  });
  const { saveReport, saveDestination, saveDiffView, authorName, authorEmail, authorWww } = useSettingsSlice(SAVE_REPORT_KEYS);
  const author = useMemo(() => submitterOf({ authorName, authorEmail, authorWww }), [authorName, authorEmail, authorWww]);
  const setSettings = useSetSettings();
  // The two readings of the same pending save: the field rows, which say what
  // the changes mean, and the GEDCOM lines, which say what the file receives.
  const view: PreviewView = saveDiffView ? "diff" : "fields";
  // Built only for the view that needs it: the forest is the whole file, and
  // most saves are read as field rows and never ask for this.
  const afterRecords = useMemo(
    () => (view === "diff" ? recordsByXref(records) : null),
    [view, records],
  );
  // The lines are diffed exactly as the download will write them — same
  // line-endings, same 5.5.1 CONC wrapping — so what the reader checks here is
  // what lands in the file.
  // The GEDCOM version the download is written in: the file's own unless the
  // reader picks the other, which converts it (see convertVersion).
  const fileVersion = dataset ? ownVersion(dataset) : undefined;
  const [version, setVersion] = useState<OutputVersion>(() => initialVersion ?? fileVersion ?? "5.5.1");
  const converting = !!fileVersion && version !== fileVersion;
  // The other version is offered only once the reader asks to change it.
  const [changingVersion, setChangingVersion] = useState(false);
  const { target } = useTargetFormat();
  const targetLabel = target.mode === "file"
    ? t("settings.target.file", { version: target.version })
    : t("settings.target.strict", { version: target.version });
  const diffOptions = useMemo(() => (dataset ? outputOptions(dataset, version) : {}), [dataset, version]);
  // The card heads name people the way the rest of the app does — display
  // order, married surname, capitals (see recordLabeller). The downloaded
  // change report is headed by the same function, so the two agree.
  const nameOf = useNameOf();
  const labelOf = useMemo(() => recordLabeller(report, dataset, nameOf), [report, dataset, nameOf]);
  // A person the merge names, written the way this dialog writes anyone: a
  // record the file has (or the merge adds) is read afresh, so the name
  // follows the display settings and the years and colour are its own. The id
  // stays only on a record the file already has — the one Edit can open.
  const showPerson = (p: GraftJoinPerson): GraftJoinPerson => {
    const known = p.id ? dataset?.individuals.get(p.id) : undefined;
    const indi = known ?? (p.id ? report.newIndividuals?.[p.id] : undefined);
    if (!indi) return { ...p, id: undefined };
    return { id: known ? p.id : undefined, name: nameOf(indi), years: lifespanOf(indi), yearsApprox: lifespanApproxOf(indi), dates: datesTooltipOf(indi), sex: indi.sex };
  };
  const openPerson = onNavigate
    ? (id: string) => { onNavigate(id); onClose(); }
    : undefined;

  // `files` is [GEDCOM, change report]; the report leaves with the file only
  // when the reader has asked for it.
  const reportFile = files[1];
  // Where the save goes. The remembered choice holds only where it can be
  // honoured: a browser without disk access downloads, and so does a file
  // that arrived without a handle to write back to.
  const destination: SaveDestination =
    !supportsSaveToDisk || (saveDestination === "file" && !openFile) ? "download" : saveDestination;
  const [folderName, setFolderName] = useState(saveFolderName);
  // Overwriting, the GEDCOM keeps the name of the file it replaces.
  const downloadedFiles = [
    destination === "file" && openFile ? openFile.name : files[0],
    ...(saveReport ? [reportFile] : []),
  ];

  async function pickFolder() {
    if (await acquireSaveFolder(openFile, true)) setFolderName(saveFolderName());
  }

  const groups = useMemo(() => groupByRecord(report), [report]);
  // A whole-file pass can leave tens of thousands of changed records: only the
  // cards near the viewport are mounted (short lists render whole).
  const cards = useVirtualList({ count: groups.length, estimate: 120, itemsKey: groups });
  // One index of the records, not a scan of them for every card on every render.
  const recordOf = useMemo(() => (dataset ? recordLookup(dataset.records) : undefined), [dataset]);

  // What the download does to the file's encoding, when it isn't a no-op —
  // the same wording the health check shows before the user ever gets here.
  const charsetNotes = dataset ? charsetNotices(dataset, t) : [];
  // What the download supplies for the file to be valid GEDCOM at all — a
  // header, a trailer, a declaration — listed, not yet made (see
  // completeStructure); the confirmed save makes the same repairs.
  const fixes = useMemo(
    () => (dataset ? completeStructure(records, version, false, author) : []),
    [records, dataset, version, author],
  );
  // What the conversion would rewrite, worked out on a copy — the download
  // converts the very records it writes, once the reader confirms. A large
  // file's copy is made only when the reader opens the list.
  const [conversionAsked, setConversionAsked] = useState(false);
  const conversionShown = conversionAsked || records.length <= EAGER_CONVERSION_RECORDS;
  const conversion = useMemo(() => {
    if (!converting || !fileVersion || !conversionShown) return null;
    const copy = records.map(cloneNode);
    completeStructure(copy, version, true, author);
    return convertVersion(copy, fileVersion, version);
  }, [converting, records, fileVersion, version, author, conversionShown]);
  const canDownload = groups.length > 0 || fixes.length > 0 || converting;

  // Maps each event's translated group label (e.g. "Baptism") to its
  // lifecycle position, so preview cards list events birth-to-death instead
  // of in whatever order the merge/edit steps happened to record them.
  const eventOrder = useMemo(() => {
    const map = new Map<string, number>();
    EVENT_ORDER.forEach((tag, i) => map.set(eventDisplayLabel(tag, t), i));
    return map;
  }, [t]);

  // Counted by `reportTotals`, the same arithmetic the downloaded report's
  // summary uses — the two used to count different things and disagree.
  const totals = useMemo(() => reportTotals(report), [report]);

  // Non-standard tags (e.g. _ITALIC) the merge would copy in from the
  // incoming file, grouped by tag name — unchecking one strips every instance
  // of it from the merged tree right before the file is downloaded.
  const customTagEntries = useMemo(() => Object.entries(report.customTags), [report.customTags]);
  // Software-internal bookkeeping tags (per the vendor registry: `_UPD`,
  // `_COLOR*`, `_FLGS`, …) start unchecked — they carry no genealogical
  // content, so the default merge output stays clean. Everything else stays in
  // unless the user opts out.
  const [excludedTags, setExcludedTags] = useState<Set<string>>(
    () => new Set(Object.keys(report.customTags).filter((tag) => vendorTagInfo(tag)?.category === "internal")),
  );

  function toggleCustomTag(tag: string) {
    setExcludedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  }

  async function handleConfirm() {
    // Access to the destination is asked for first, inside this click: a
    // reader who cancels the folder picker, or refuses the write, is back in
    // the dialog with nothing changed.
    let target: SaveTarget = { kind: "download" };
    if (destination === "folder") {
      const dir = await acquireSaveFolder(openFile);
      if (!dir) return;
      setFolderName(dir.name);
      target = { kind: "folder", dir };
    } else if (destination === "file" && openFile) {
      if (!(await allowWrite(openFile))) return;
      target = { kind: "file", handle: openFile };
    }
    const stripped: string[] = [];
    for (const [tag, nodes] of customTagEntries) {
      if (!excludedTags.has(tag)) continue;
      stripped.push(tag);
      for (const { parent, node } of nodes) {
        parent.children = parent.children.filter((c) => c !== node);
      }
    }
    onConfirm(stripped, version, target);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{title}</h2>
          <button className="modal-close" onClick={onClose} title={t("help.close")} aria-label={t("help.close")}>×</button>
        </div>

        <div className="modal-body preview-body">
          <div className="preview-summary">
            <Stat
              value={totals.recordsChanged}
              label={t("preview.stat.records")}
              delta={totals.newRecords || undefined}
              deltaTitle={t("preview.stat.newRecords", { count: totals.newRecords })}
            />
            {totals.fields > 0 && (
              <Stat
                value={totals.fields}
                label={t("preview.stat.fields")}
                delta={totals.newFields}
                deltaTitle={t("preview.stat.newFields", { count: totals.newFields })}
              />
            )}
            {/* Records the file has and the download won't. Nothing else in the
                dialog adds up to this number, and it is the one change no
                reader wants to find out about afterwards. */}
            {totals.removedRecords > 0 && (
              <Stat
                value={totals.removedRecords}
                label={t("preview.stat.removed")}
                warn
                deltaTitle={t("preview.stat.removedHint", { count: totals.removedRecords })}
              />
            )}
            {totals.deferred > 0 && (
              <Stat value={totals.deferred} label={t("preview.stat.deferred")} />
            )}
          </div>

          {/* The download is UTF-8 whatever the source was, and its header is
              rewritten to say so (see ensureUtf8Charset) — a silent change to
              a line other software trusts, so it's said out loud once, here,
              while the user can still decide not to download. */}
          {charsetNotes.map((note, i) => <p className="preview-note" key={i}>{note}</p>)}
          {fixes.map((fix) => (
            <p className="preview-note" key={fix}>{t(`preview.fix.${fix}`, { name: submitterName(author) })}</p>
          ))}

          {/* The decisions come first, under the summary: where the save goes,
              in which version, under which names. What to check follows. */}
          <section className="preview-files">
            {supportsSaveToDisk && (
              <>
                <div className="preview-destination">
                  <span>{t("preview.dest.label")}</span>
                  <Segmented
                    items={[
                      { key: "download" as const, label: t("preview.dest.download") },
                      { key: "folder" as const, label: t("preview.dest.folder") },
                      ...(openFile ? [{ key: "file" as const, label: t("preview.dest.file") }] : []),
                    ]}
                    value={destination}
                    onChange={(d) => setSettings({ saveDestination: d })}
                    label={t("preview.dest.label")}
                  />
                </div>
                {destination !== "file" && <p className="preview-note">{t("preview.untouched")}</p>}
                {destination === "folder" && (
                  <p className="preview-note">
                    {folderName ? t("preview.dest.folderChosen", { folder: folderName }) : t("preview.dest.folderHint")}
                    {folderName && <> <button className="link-button" onClick={() => void pickFolder()}>{t("preview.dest.folderChange")}</button></>}
                  </p>
                )}
                {destination === "file" && <p className="preview-note">{t("preview.dest.fileHint")}</p>}
              </>
            )}
            {/* The version written is the target format's: said in one line,
                and the other version offered only on asking. */}
            {fileVersion && (
              <div className="preview-version">
                <span>{t("preview.version.saved", { version, target: targetLabel })}</span>
                {changingVersion ? (
                  <Segmented
                    items={(["5.5.1", "7.0"] as const).map((v) => ({ key: v, label: `GEDCOM ${v}`, title: t("preview.version.hint") }))}
                    value={version}
                    onChange={setVersion}
                    label={t("preview.version.label")}
                  />
                ) : (
                  <>
                    <span aria-hidden="true">·</span>
                    <button type="button" className="link-button" onClick={() => setChangingVersion(true)}>{t("preview.version.change")}</button>
                  </>
                )}
              </div>
            )}
            <p>{t(destination === "download" ? "preview.files" : "preview.files.saved")}</p>
            <ul>
              {downloadedFiles.map((f) => (
                <li key={f}><code>{f}</code></li>
              ))}
            </ul>
            {converting && (
              <>
                <p className="preview-note">{t("preview.version.convert", { from: fileVersion, to: version })}</p>
                <details
                  className="preview-conversion"
                  onToggle={(e) => { if (e.currentTarget.open) setConversionAsked(true); }}
                >
                  <summary>
                    {conversion
                      ? t("preview.version.changes", { count: conversion.length })
                      : t("preview.version.changesUncounted")}
                  </summary>
                  {conversion && (
                    <>
                      <ul>
                        {conversion.slice(0, MAX_CONVERSION_LINES).map((c, i) => <li key={i}><code>{c}</code></li>)}
                      </ul>
                      {conversion.length > MAX_CONVERSION_LINES && (
                        <p className="preview-note">{t("preview.version.more", { count: conversion.length - MAX_CONVERSION_LINES })}</p>
                      )}
                    </>
                  )}
                </details>
              </>
            )}
            {reportFile && (
              // The report repeats, as a text file, what this dialog lists
              // below — so it is offered rather than written by default, the
              // more so as some browsers drop the second of two downloads.
              <label className="preview-report-toggle">
                <input
                  type="checkbox"
                  checked={saveReport}
                  onChange={(e) => setSettings({ saveReport: e.target.checked })}
                />
                <span>{t(destination === "folder" ? "preview.saveReport.folder" : "preview.saveReport")}</span>
              </label>
            )}
            {!supportsSaveToDisk && <p className="preview-note">{t("preview.untouched")}</p>}
          </section>

          {integrityWarnings && integrityWarnings.length > 0 && (
            <section className="preview-section">
              <h3 className="preview-warn">{t("preview.integrity")}</h3>
              <ul className="preview-deferred">
                {integrityWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </section>
          )}

          {/* Identities the merge acted on that nobody confirmed — a stitched
              spouse or a grafted branch links records onto them, so a wrong one
              hangs a whole household off the wrong person — said out loud here,
              while the download can still be called off. */}
          {report.graftJoins.length > 0 && (
            <section className="preview-section">
              <h3><span className="gm-join-mark" aria-hidden="true">⚠</span> {t("preview.grafted")}</h3>
              <p className="preview-note">{t("preview.graftedHint")}</p>
              <ul className="preview-deferred preview-joins">
                {report.graftJoins.map((j, i) => (
                  <li key={i}>
                    {/* The row is the way to act on the disclosure: it opens
                        the match pair in the review, where Reject is one click
                        — without it the user has to find the pair by hand. */}
                    {onOpenPair ? (
                      <button
                        type="button"
                        className="preview-join-open"
                        title={t("preview.graftedOpen")}
                        onClick={() => { onOpenPair(j.mainId, j.compareId); onClose(); }}
                      >
                        <PersonLabel person={j.incoming} />
                        <span className="preview-join-arrow" aria-hidden="true">→</span>
                        <PersonLabel person={j.main} />
                      </button>
                    ) : (
                      <>
                        <PersonLabel person={j.incoming} />
                        <span className="preview-join-arrow" aria-hidden="true">→</span>
                        <PersonLabel person={j.main} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {report.deferred.length > 0 && (
            <section className="preview-section">
              <h3>{t("preview.notMerged")}</h3>
              <p className="preview-note">{t("preview.notMergedHint")}</p>
              <ul className="preview-deferred">
                {report.deferred.map((d, i) => {
                  // A family is headed by its couple, each written as a person
                  // — the whole point of the list is telling apart people who
                  // share a name, and a bare "Jožef Simonič" cannot do that.
                  const spouses = report.familySpouses[d.recordId];
                  return (
                    <li key={i}>
                      {spouses?.length ? (
                        <PersonList
                          people={spouses.map((s) => showPerson({ id: s.id, name: s.name, years: "", dates: "", sex: "U" }))}
                          joiner=" + "
                          onOpen={openPerson}
                        />
                      ) : (
                        <span className="preview-rec">{labelOf(d.recordId)}</span>
                      )}
                      {" — "}
                      <span className="preview-field"><LinkedTags text={d.field} /></span>:{" "}
                      <DeferredReason d={d} t={t} show={showPerson} onOpen={openPerson} />
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {groups.length > 0 ? (
            <section className="preview-section">
              <div className="preview-section-head">
                <h3>{t("preview.changes")}</h3>
                <Segmented
                  items={[
                    { key: "fields", label: t("preview.view.fields"), title: t("preview.view.fieldsHint") },
                    { key: "diff", label: t("preview.view.diff"), title: t("preview.view.diffHint") },
                  ]}
                  value={view}
                  onChange={(next) => setSettings({ saveDiffView: next === "diff" })}
                  label={t("preview.view.label")}
                />
              </div>
              <div className="preview-cards">
              <div className="v-spacer" style={{ height: cards.padTop }} ref={cards.topRef} aria-hidden />
              {groups.slice(cards.start, cards.end).map((g) => {
                const isEditRecord = editRecordIds?.has(g.id);
                const kind = report.recordKinds[g.id];
                const canNavigate = isEditRecord && kind === "individual" && !!onNavigate;
                // Records (SOUR/OBJE) aren't offered for removal — `onRemove`
                // reverts a person/family snapshot, and they carry neither.
                const canRemove = isEditRecord && !!onRemove && kind !== "record"
                  && (canRemoveRecord?.(g.id, kind) ?? true);
                const spouses = kind === "family" ? report.familySpouses[g.id] : undefined;
                // A new person's name and sex are already in the card's header
                // (spelled out, and colouring the label) — repeating them as
                // "Given: + Jurij" rows says nothing. A new family's header
                // names both spouses the same way, so its "Father: + Borut
                // Bratuša" rows say nothing either. On an existing record the
                // same rows are a real before/after, so they stay.
                const fieldRows = g.changes.filter(
                  (c) =>
                    isItemizedChange(c) &&
                    !(c.identity && g.isNew && kind === "individual") &&
                    !(c.spouseSlot && g.isNew && spouses?.length),
                );
                // A record added by this merge isn't in the (pre-merge) dataset,
                // so its person styling and facts come from the incoming record
                // it was copied from.
                const newIndi = report.newIndividuals?.[g.id];
                const indi = kind === "individual" ? dataset?.individuals.get(g.id) ?? newIndi : undefined;
                // A whole-branch import can run to hundreds of people, and
                // spelling out every fact of every one of them buries the
                // handful of cards the user actually has to check. A grafted
                // person is a copy the user asked for wholesale, so the name
                // and years in the head say enough; people stitched in by a
                // confirmed match keep their facts, where the detail is the
                // point.
                const facts = newIndi && !g.isImported ? personFacts(newIndi, t, i18n.language) : [];
                const lifespan = indi ? lifespanOf(indi) : undefined;
                // The record that took this one over, when the save removes it.
                const successor = g.isRemoved ? mergedInto(report, g) : undefined;
                const labelClass = `preview-rec${indi ? ` ${sexClass(indi.sex)}` : ""}`;
                // Whether the record itself is flagged private, as it will stand
                // in the saved file. A removed record has nothing left to read it
                // from, and says so by simply not carrying the mark.
                const sharedNode = kind === "record" ? recordOf?.(g.id) : undefined;
                const recordPrivate =
                  kind === "individual" ? indi?.private
                  : kind === "family" ? dataset?.families.get(g.id)?.private
                  : !!sharedNode && isPrivateNode(sharedNode);
                // A family is named by its couple — and, where it has only one
                // spouse, by the side it does not have. A mother added on her
                // own makes both a person and the family that holds her child,
                // and the family's head, being her name and her years alone,
                // rendered as a second copy of her own card: the same person
                // apparently listed twice, one of the two saying nothing.
                const headContent = spouses?.length ? (
                  <>
                  {spouses.map((s, i) => {
                    const sIndi = s.id
                      ? dataset?.individuals.get(s.id) ?? report.newIndividuals?.[s.id]
                      : undefined;
                    const sLifespan = sIndi ? lifespanOf(sIndi) : undefined;
                    return (
                      <span key={s.id ?? i} className={sIndi ? sexClass(sIndi.sex) : undefined}>
                        {i > 0 && " + "}
                        {sIndi ? nameOf(sIndi) : s.name}
                        {sLifespan && (
                          <span className="person-years gm-data" title={datesTooltipOf(sIndi) || undefined}>
                            {" "}
                            <YearsText text={sLifespan} approx={lifespanApproxOf(sIndi)} />
                          </span>
                        )}
                      </span>
                    );
                  })}
                  {spouses.length < 2 && (
                    <span className="preview-rec-nospouse" title={t("field.familyNoPartner")}> + —</span>
                  )}
                  </>
                ) : (
                  <>
                    {labelOf(g.id)}
                    {lifespan && (
                      <span className="person-years gm-data" title={datesTooltipOf(indi) || undefined}>
                        {" "}
                        <YearsText text={lifespan} approx={lifespanApproxOf(indi)} />
                      </span>
                    )}
                  </>
                );
                return (
                  <div className="preview-card" key={g.id}>
                    <div className="preview-card-head">
                      {canNavigate ? (
                        <button
                          className={`person-link ${labelClass}`}
                          onClick={() => { onNavigate(g.id); onClose(); }}
                        >
                          {headContent}
                        </button>
                      ) : (
                        <span className={labelClass}>
                          {headContent}
                        </span>
                      )}
                      <span className="preview-card-head-right">
                        {recordPrivate && <PrivateMark t={t} />}
                        {/* "New" and "Incoming" both mark a record the file
                            didn't have; only the route differs, so each says
                            which one it took. */}
                        <span
                          className={`preview-badge ${g.isImported ? "is-incoming" : g.isNew ? "is-new" : g.isRemoved ? "is-removed" : "is-edit"}`}
                          title={g.isImported ? t("preview.badge.incomingHint") : g.isNew ? t("preview.badge.newHint") : undefined}
                        >
                          {g.isImported ? t("preview.badge.incoming") : g.isNew ? t("preview.badge.new") : g.isRemoved ? t("preview.badge.removed") : t("preview.badge.edited")}
                        </span>
                        {canRemove && (
                          <button
                            className="preview-item-remove"
                            title={t("save.preview.removeChange")}
                            onClick={() => onRemove(g.id, kind)}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    </div>
                    {view === "diff" ? (
                      <>
                        {/* Where the record went — the lines alone can only
                            show it leaving. */}
                        {successor && (
                          <p className="preview-note">
                            {t("preview.mergedInto", { target: successor })}
                          </p>
                        )}
                        <RecordLines
                          // A new record has no earlier copy, whatever
                          // `beforeRecords` holds for its id: a merge reads
                          // the live forest, where a record added in the
                          // editor already stands, and would diff it against
                          // itself.
                          before={g.isNew ? undefined : beforeRecords.get(g.id)}
                          after={afterRecords?.get(g.id)}
                          isNew={g.isNew}
                          options={diffOptions}
                          t={t}
                        />
                      </>
                    ) : (
                      <>
                    {facts.length > 0 && (
                      <ul className="preview-fields">
                        {facts.map((f, i) => (
                          <li key={i}>
                            <span className="preview-field"><LinkedTags text={f.label} /></span>:{" "}
                            <span className="preview-same">{f.text}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {fieldRows.length > 0 && (
                      <ul className="preview-fields">
                        {groupFieldRows(fieldRows, eventOrder).map((grp, gi) =>
                          grp.group ? (
                            <li key={gi} className="preview-field-group">
                              <span className="preview-field-group-label">{grp.group}</span>
                              {/* Every row of a group comes from the one event,
                                  so the flag belongs on the event's name rather
                                  than repeated down its date/place lines. */}
                              {grp.rows.some((c) => c.private) ? <> <PrivateMark t={t} /></>
                                : grp.rows.some((c) => c.privacyChanged) ? <> <PrivateMark t={t} off /></>
                                : null}
                              <ul className="preview-fields preview-fields-nested">
                                {renderGroupRows(grp.rows, grp.group, t)}
                              </ul>
                            </li>
                          ) : (
                            grp.rows.map((c, i) => (
                              <li key={`${gi}-${i}`}>
                                {!c.noLabel && <><span className="preview-field"><LinkedTags text={c.field} /></span>: </>}
                                {isIconChange(c) ? <ChangeIcons changes={[c]} t={t} /> : <FieldValue c={c} />}
                                {c.private ? <> <PrivateMark t={t} /></>
                                  : c.privacyChanged ? <> <PrivateMark t={t} off /></>
                                  : null}
                              </li>
                            ))
                          ),
                        )}
                      </ul>
                    )}
                    {/* A record the file loses says so on its badge, and the
                        sentence repeating it was noise on every card. What the
                        badge cannot say is where the record went: a repository
                        gathered into another is not a loss, and the rows the
                        same run wrote elsewhere name its successor. A record
                        the save can tell has changed but cannot itemize still
                        gets its sentence — there the card would say nothing. */}
                    {fieldRows.length === 0 && facts.length === 0 && (
                      <>
                        {successor && (
                          <p className="preview-note">
                            {t("preview.mergedInto", { target: successor })}
                          </p>
                        )}
                        {!g.isRemoved && g.isUndescribed && (
                          <p className="preview-note">{t("preview.undescribedHint")}</p>
                        )}
                      </>
                    )}
                      </>
                    )}
                  </div>
                );
              })}
              <div className="v-spacer" style={{ height: cards.padBottom }} ref={cards.bottomRef} aria-hidden />
              </div>
            </section>
          ) : (
            <p className="preview-empty">{t("preview.nothing")}</p>
          )}

          {customTagEntries.length > 0 && (
            <section className="preview-section">
              <h3>{t("preview.customTags")}</h3>
              <p className="preview-note">{t("preview.customTagsHint")}</p>
              <ul className="preview-custom-tags">
                {customTagEntries.map(([tag, nodes]) => {
                  const info = vendorTagInfo(tag);
                  const meaning = info && inLanguage(info.meaning, i18n.language);
                  return (
                    <li key={tag}>
                      <label>
                        <input
                          type="checkbox"
                          checked={!excludedTags.has(tag)}
                          onChange={() => toggleCustomTag(tag)}
                        />
                        <code>{tag}</code> ({nodes.length})
                        {info && <span className="preview-tag-meaning"> — {info.software === MULTI ? t("tools.validate.struct.severalPrograms") : info.software}: {meaning}</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>

        <div className="preview-actions">
          <button className="btn-secondary" onClick={onClose}>{t("preview.cancel")}</button>
          <button ref={downloadBtn} className="export-btn" onClick={() => void handleConfirm()} disabled={!canDownload}>
            {destination === "download" ? downloadLabel : t("preview.save")}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The facts a person brings with them, as one line per event. A record added by
 * the merge is copied into the tree wholesale rather than applied field by
 * field, so it produces no change rows — without this its card would show
 * nothing but a name, hiding the very data the user chose to bring in.
 */
function personFacts(indi: Individual, t: Translate, lang: string): { label: string; text: string }[] {
  const order = (tag: string) => {
    const i = EVENT_ORDER.indexOf(tag);
    return i === -1 ? EVENT_ORDER.length : i;
  };
  return [...indi.events]
    .sort((a, b) => order(a.tag) - order(b.tag))
    .map((e) => {
      const parts = [e.date?.raw, e.place?.raw, e.address?.raw, e.value].filter(Boolean) as string[];
      if (!parts.length) return undefined;
      // A custom EVEN/FACT reads under its own TYPE ("Civil Partnership"), the
      // way the review and the editor label it.
      const custom = (e.tag === "EVEN" || e.tag === "FACT") && customEventLabel(e.type, t, lang);
      return { label: custom || eventDisplayLabel(e.tag, t), text: parts.join(" · ") };
    })
    .filter((f): f is { label: string; text: string } => !!f);
}

/** Which reading of the pending changes the preview is showing. */
type PreviewView = "fields" | "diff";

/**
 * One record's contribution to the save, as the lines the file will carry.
 *
 * Three things it may have to say, and each is said in words rather than left
 * to an empty box: the record is going out exactly as it came in; the save
 * knows it changed but kept no earlier copy to hold it against (a change the
 * audit caught rather than the tracking); or here are the lines.
 */
function RecordLines({
  before,
  after,
  isNew,
  options,
  t,
}: {
  before?: GedNode;
  after?: GedNode;
  /** A record the file did not have: every line of it is an addition, and the
   *  missing "before" is the news rather than a gap in what we know. */
  isNew: boolean;
  options: SerializeOptions;
  t: Translate;
}) {
  const diff: RecordDiff | null = useMemo(
    () => (before || isNew ? diffRecord(before, after, options) : null),
    [before, after, isNew, options],
  );
  if (!diff) return <p className="preview-note">{t("preview.diff.noBefore")}</p>;
  if (diff.lines.length === 0) return <p className="preview-note">{t("preview.diff.same")}</p>;
  return (
    <>
      {diff.coarse && <p className="preview-note">{t("preview.diff.coarse")}</p>}
      <div className="preview-diff" role="group" aria-label={t("preview.diff.linesLabel")}>
        {diff.lines.map((line, i) =>
          line.kind === "gap" ? (
            <div key={i} className="diff-line is-gap" aria-hidden="true">⋯</div>
          ) : (
            <div key={i} className={`diff-line is-${line.kind}`}>
              {/* Kept as text, not as a background colour alone: the block is
                  meant to be copied out into a mail or a bug report, and a
                  pasted diff has to still read as one. */}
              <span className="diff-sign">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
              {line.text}
            </div>
          ),
        )}
      </div>
    </>
  );
}

/** Renders one event group's rows: text/segment rows as lines, with any
 *  source/link icons appended inline to the last data line (so they sit on the
 *  same row as the event's date/place data) — or on their own line when the
 *  event has no other change. */
function renderGroupRows(rows: FieldChange[], group: string, t: Translate) {
  const iconChanges = rows.filter(isIconChange);
  const dataRows = rows.filter((c) => !isIconChange(c));
  const icons = iconChanges.length ? <ChangeIcons changes={iconChanges} t={t} /> : null;

  if (dataRows.length === 0) {
    return icons ? <li>{icons}</li> : null;
  }
  return dataRows.map((c, i) => (
    <li key={i}>
      {c.field !== group && <><span className="preview-field"><LinkedTags text={c.field} /></span>: </>}
      <FieldValue c={c} />
      {i === dataRows.length - 1 && icons && <> {icons}</>}
    </li>
  ));
}

/** The 📖/🔗 icons (with tooltip) for the citations/links a change added. */
function ChangeIcons({ changes, t }: { changes: FieldChange[]; t: Translate }) {
  const sources = changes.flatMap((c) => c.sources ?? []);
  const links = changes.flatMap((c) => c.links ?? []);
  return (
    <>
      {sources.length > 0 && <SourceRefs t={t} incomingSources={sources} />}
      {links.length > 0 && <LinkIcons urls={links} otherUrls={[]} />}
    </>
  );
}

function FieldValue({ c }: { c: FieldChange }) {
  if (c.segments) {
    return (
      <>
        {c.segments.map((s, i) => (
          <span key={i}>
            {i > 0 && " · "}
            {/* What the piece said before it was rewritten, struck through and
                followed by an arrow — the same before/after the dialog's other
                rows read as, kept inside the piece so the " · " between pieces
                still separates fields rather than versions. */}
            {s.from && (
              <>
                <span className="preview-from">{s.from}</span>
                {" → "}
              </>
            )}
            <span className={s.state === "changed" ? "preview-add" : s.state === "removed" ? "preview-from" : "preview-unchanged"}>
              {s.text}
            </span>
          </span>
        ))}
      </>
    );
  }
  if (c.action === "both" || !c.from) return <span className={c.unedited ? "preview-same" : "preview-add"}>+ {c.to}</span>;
  if (!c.to) return <span className="preview-from">{c.from}</span>;
  return (
    <>
      <span className="preview-from">{c.from}</span>
      {" → "}
      <span className={c.unedited ? "preview-same" : "preview-to"}>{c.to}</span>
    </>
  );
}

/** Collapses fields sharing the same event group (e.g. "Birth") so the preview
 *  shows the event name once, with its date/place/note/source fields indented
 *  underneath instead of repeating the event name each time. Keyed by group
 *  label (not just adjacency) so rows appended later — e.g. from a manual edit
 *  made after the merge step — still land under their existing event header.
 *  Groups are then sorted: the person's own identity (name, sex) first, since
 *  it sits on the record itself rather than on any event, then the events
 *  birth-to-death via `eventOrder`; the remaining non-event rows (notes,
 *  sources, …) have no entry in that map and sort last, each keeping its
 *  original relative order (stable sort). */
function groupFieldRows(
  rows: FieldChange[],
  eventOrder: Map<string, number>,
): { group?: string; rows: FieldChange[] }[] {
  const groups: { group?: string; rows: FieldChange[] }[] = [];
  const byGroup = new Map<string, { group?: string; rows: FieldChange[] }>();
  for (const c of rows) {
    if (!c.group) {
      groups.push({ group: undefined, rows: [c] });
      continue;
    }
    let g = byGroup.get(c.group);
    if (!g) {
      g = { group: c.group, rows: [] };
      byGroup.set(c.group, g);
      groups.push(g);
    }
    g.rows.push(c);
  }
  // Finite, so the stable sort keeps equal-ranked rows in their original order
  // (Infinity - Infinity would hand it a NaN).
  const LAST = Number.MAX_SAFE_INTEGER;
  const rank = (g: { group?: string; rows: FieldChange[] }) => {
    if (g.group) return eventOrder.get(g.group) ?? LAST;
    return g.rows[0]?.identity ? -1 : LAST;
  };
  groups.sort((a, b) => rank(a) - rank(b));
  return groups;
}

/** A person the way the preview's cards write one: name in their sex's colour,
 *  lifespan trailing in the data face. */
function PersonLabel({ person }: { person: GraftJoinPerson }) {
  return (
    <span className={`preview-rec ${sexClass(person.sex)}`}>
      {person.name}
      {person.years && (
        <span className="person-years gm-data" title={person.dates || undefined}>
          {" "}
          <YearsText text={person.years} approx={person.yearsApprox} />
        </span>
      )}
    </span>
  );
}

/** People named in a sentence, each in their colour and years, and each one
 *  the file has a way into Edit. */
function PersonList({
  people,
  joiner,
  onOpen,
}: {
  people: GraftJoinPerson[];
  joiner: string;
  onOpen?: (id: string) => void;
}) {
  return (
    <>
      {people.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && joiner}
          {p.id && onOpen ? (
            <button type="button" className="person-link" onClick={() => onOpen(p.id!)}>
              <PersonLabel person={p} />
            </button>
          ) : (
            <PersonLabel person={p} />
          )}
        </Fragment>
      ))}
    </>
  );
}

/**
 * Why the merge kept your file's version, with the people it names written out
 * as people rather than as the bare names the text report carries. The
 * sentence is rebuilt from its message with a marker in each name's place, so
 * the translation's word order decides where each person lands.
 */
function DeferredReason({
  d,
  t,
  show,
  onOpen,
}: {
  d: DeferredChange;
  t: Translate;
  show: (p: GraftJoinPerson) => GraftJoinPerson;
  onOpen?: (id: string) => void;
}) {
  const people = d.people;
  if (!d.reasonKey || !people) return <>{d.reason}</>;
  const marks = Object.fromEntries(Object.keys(people).map((k) => [k, `\u0001${k}\u0001`]));
  // split() with a capture group alternates text and placeholder names.
  const parts = t(d.reasonKey, marks).split(/\u0001(\w+)\u0001/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 0 ? (
          <Fragment key={i}>{part}</Fragment>
        ) : (
          <PersonList key={i} people={(people[part] ?? []).map(show)} joiner=" & " onOpen={onOpen} />
        ),
      )}
    </>
  );
}

function Stat({
  value,
  label,
  accent,
  warn,
  delta,
  deltaTitle,
}: {
  value: number;
  label: string;
  accent?: boolean;
  warn?: boolean;
  /** Newly added count shown as a small "+N" badge next to the main number; hidden when 0. */
  delta?: number;
  /** Tooltip for the delta badge. */
  deltaTitle?: string;
}) {
  const cls = warn ? "is-warn" : accent ? "is-accent" : "";
  return (
    <div className="preview-stat">
      <span className="preview-stat-num-row">
        <span className={`preview-stat-num ${cls}`}>{value}</span>
        {!!delta && <span className="preview-stat-delta" title={deltaTitle}>+{delta}</span>}
      </span>
      <span className="preview-stat-label">{label}</span>
    </div>
  );
}

/**
 * The record that took over from one the save removes, when the same run says
 * so elsewhere: a row reading "old → new" on some third record names both, and
 * the removed record's own card is where that matters. This is how a repository
 * gathered into its country's — or a duplicate folded into its survivor — reads
 * as a move rather than a loss.
 */
function mergedInto(report: ChangeReport, group: RecordGroup): string | undefined {
  const label = report.recordLabels[group.id];
  if (!label) return undefined;
  for (const c of report.changes) {
    if (c.recordId !== group.id && c.from === label && c.to && c.to !== label) return c.to;
  }
  return undefined;
}

function groupByRecord(report: ChangeReport): RecordGroup[] {
  const map = new Map<string, RecordGroup>();
  for (const c of report.changes) {
    let g = map.get(c.recordId);
    if (!g) {
      g = { id: c.recordId, label: report.recordLabels[c.recordId] ?? c.recordId, isNew: false, isImported: false, isRemoved: false, isUndescribed: false, changes: [] };
      map.set(c.recordId, g);
    }
    if (c.newRecord) g.isNew = true;
    if (c.viaGraft) g.isImported = true;
    if (c.removedRecord) g.isRemoved = true;
    if (c.undescribed) g.isUndescribed = true;
    g.changes.push(c);
  }
  const groups = [...map.values()];
  // What the reader most needs to look at, first: records the file gains, then
  // the ones it loses, then ordinary edits, and last the ones the save can only
  // say *that* it changed.
  const rank = (g: RecordGroup) =>
    g.isNew ? 0 : g.isRemoved ? 1 : g.isUndescribed && !g.changes.some(isItemizedChange) ? 3 : 2;
  groups.sort((a, b) => rank(a) - rank(b));
  return groups;
}
