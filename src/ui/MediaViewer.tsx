import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useModalKeyboard } from "../keyboard/useModalKeyboard";
import type { Dataset, GedDate, GedNode, Individual } from "../gedcom/types";
import type { CropRegion } from "../gedcom/source";
import { collectMediaRefs, mediaRefOnEvent, type MediaAddress, type MediaRef } from "../gedcom/media";
import { mediaKindOf } from "./mediaPath";
import { familySpouses, mediaUsedBy, type PersonRef } from "../tools/sources";
import { lifespanLabel } from "../match/relatives";
import { parseDate } from "../gedcom/date";
import { ageAtDate, fullAgeBetween } from "../gedcom/age";
import { birthDateOf } from "../gedcom/lifespan";
import { PersonLink } from "./PersonLink";
import { EventGlyphs } from "./EventGlyph";
import { useMediaFolder } from "./MediaFolderContext";
import { useSettingsSlice } from "./SettingsContext";
import { usePhone } from "./usePhone";
import { basename } from "./mediaPath";
import { DateInput } from "./edit/DateInput";
import { eventDisplayLabel } from "../gedcom/eventTags";
import { detectHeads, overlap } from "./faceDetect";
import { nameCandidates } from "./faceNaming";
import { usePersonOptions } from "./edit/RelativePickerCard";

/**
 * One full-screen photo viewer shared by every part of the app (Edit, Merge,
 * Tools, trees). A single overlay is mounted by `MediaViewerProvider`; any
 * thumbnail opens it through `useMediaViewer()`, so the controls — enlarged
 * image, prev/next, thumbnail tray, info panel, keyboard nav — are identical
 * everywhere.
 */

/** A label/value line in the info panel. */
export interface MediaMetaRow {
  label: string;
  value: ReactNode;
}

/** Editable descriptive fields shown as inputs in the info panel (Edit only). */
export interface MediaEditFields {
  title: string;
  /** Absent where the panel does not offer it: the line is left as it is. */
  date?: string;
  place?: string;
  description: string;
  /** Private flag (PRIV / _PRIV / RESN privacy, in the file's dialect). */
  private: boolean;
}

/** Makes a photo's info panel editable (Edit/main context only): the current
 *  field values to seed the inputs, the file path shown read-only, and a commit
 *  callback that writes them back through the edit/undo flow. */
export interface MediaEdit {
  file: string;
  /** Where the media is attached when not on the record itself — the event's
   *  display label (e.g. "Birth"), shown read-only under the filename. */
  context?: string;
  initial: MediaEditFields;
  onSave: (fields: MediaEditFields) => void;
  /** This link's GEDCOM 7 crop region (the record's marked part of the photo)
   *  as it was when the viewer opened — seeds the crop editor. */
  crop?: CropRegion;
  /** When set (image media in Edit context), the info panel offers marking the
   *  record's region: save a drawn rectangle, or `null` to clear it. */
  onSaveCrop?: (crop: CropRegion | null) => void;
  /** Why the media item cannot be marked private (the target's version has
   *  no privacy line there), when it cannot: the lock then only clears a
   *  flag the item already has. */
  privateUnavailable?: string;
}

/** A crop region plus the label (person name) shown under it. */
export interface CropMark {
  crop: CropRegion;
  label: string;
  /** The person whose region this is, when it is one person's — lets the
   *  viewer resize it for them. Absent for a family's region. */
  personId?: string;
}

/** One photo plus the metadata shown beside it in the info panel. */
export interface MediaItem {
  url: string;
  /** How the stage renders it: `<img>` (default) or an embedded PDF frame. */
  kind?: "image" | "pdf";
  /** Caption headline (title, or a filename fallback). */
  title?: string;
  /** Key/value rows under the caption. */
  meta?: MediaMetaRow[];
  /** Extra info block (e.g. a "referenced by" list). Receives a `close`
   *  callback so navigation links can dismiss the viewer first, an
   *  `onHoverCrop` setter so a hovered entry can show that person's crop box,
   *  and a `refreshKey` that bumps when a crop was just edited (so a memoized
   *  block can re-read the live records). */
  details?: (close: () => void, onHoverCrop?: (mark: CropMark | null) => void, refreshKey?: number) => ReactNode;
  /** When set, the info panel shows editable inputs instead of static rows. */
  edit?: MediaEdit;
  /** Every tagged person's GEDCOM 7 crop region on this (group) photo, each with
   *  a name label. Nothing is drawn by default; hovering/touching the image
   *  reveals all of these boxes with their names. */
  allCrops?: CropMark[];
  /** Live variant of {@link allCrops}: re-reads the records so a region saved
   *  while the viewer is open shows up immediately. Takes precedence. */
  getAllCrops?: () => CropMark[];
  /** When set (a person's photo in Edit), faces found on the photo are offered
   *  on hover, and clicking one names it: the person whose photo it is, or —
   *  with `others` — anyone in the file, who then gets the photo with that
   *  region. */
  naming?: {
    dataset: Dataset;
    openerId: string;
    others: boolean;
    /** The people already marked on the photo — not offered again. */
    named: () => string[];
    /** Marks the person's region on the photo — or, with `null`, removes it. */
    onName: (personId: string, crop: CropRegion | null) => void;
  };
}

/**
 * Lets the info panel show a shared media object's "referenced by" list (and
 * navigate to a citing record) when a person's photo is opened in Edit. Omitted
 * where no Edit navigation target exists (e.g. trees).
 */
export interface MediaRefContext {
  dataset: Dataset;
  onNavigate: (id: string) => void;
  /** When provided (Edit/main context), the info panel becomes editable; the
   *  callback writes a photo's fields back by its media address (record- or
   *  event-level `OBJE`). */
  onEditMedia?: (addr: MediaAddress, fields: MediaEditFields) => void;
  /** Writes (or clears, with `null`) the link's crop region — the part of a
   *  group photo depicting the record. Enables the viewer's crop editor. */
  onEditMediaCrop?: (addr: MediaAddress, crop: CropRegion | null) => void;
  /** Links a shared media record to another person with their region on it
   *  (or sets the region, when they already have the photo). Enables naming
   *  the other faces on a group photo. */
  onTagPerson?: (personId: string, file: string, mediaXref: string, crop: CropRegion | null) => void;
  /** Which of a photo's date and place the info panel offers: only where a
   *  file kept with its variations writes them (see `mediaInfoOffered`).
   *  Both are offered when omitted. */
  mediaFields?: { date: boolean; place: boolean };
  /** Why a media item cannot be marked private, when it cannot (see
   *  {@link MediaEdit.privateUnavailable}). */
  privateUnavailable?: (ref: MediaRef) => string | undefined;
  /** Leave the file's name out of the panel, and out of an untitled photo's
   *  title (the family website: its files are named by their ids). */
  hideFile?: boolean;
}

interface MediaViewerCtx {
  /** Open the viewer with already-resolved items. */
  openItems(items: MediaItem[], startIndex?: number): void;
  /** Resolve a person/record's local photos, then open the viewer. `start` is
   *  the tray index to open at, or a media address (the add flow targets the
   *  just-added `OBJE` that way — a plain "last index" could land on an
   *  event-level photo, which sorts after the record-level ones). `focusEdit`
   *  autofocuses the edit form's first field once — used by the add flow so a
   *  just-added photo is ready to caption; left off for plain viewing (tray
   *  navigation / opening from Edit) so the user decides whether to edit. */
  /** `onEvent` shows only the photos of one of the record's events. */
  openPerson(raw: GedNode, records: GedNode[], start?: number | MediaAddress, refCtx?: MediaRefContext, focusEdit?: boolean, onEvent?: Pick<MediaAddress, "eventTag" | "eventIndex">): void;
}

/** The preferences this file reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). */
const SETTINGS_KEYS = ["showAge"] as const;

const MediaViewerContext = createContext<MediaViewerCtx>({
  openItems: () => {},
  openPerson: () => {},
});

export function useMediaViewer() {
  return useContext(MediaViewerContext);
}

// ── Person/record photo collection ─────────────────────────────────────────

/** The descriptive caption rows (date depicted, place, description, file) for a
 *  media object — shared by the person-media and Sources-tree info panels so
 *  both render an identical block. Absent fields are omitted; order is fixed. */
export function mediaMetaRows(
  info: { file?: string; date?: string; place?: string; description?: string },
  t: (key: string) => string,
): MediaMetaRow[] {
  const rows: MediaMetaRow[] = [];
  if (info.date) rows.push({ label: t("tools.sources.mediaDate"), value: info.date });
  if (info.place) rows.push({ label: t("tools.sources.mediaPlace"), value: info.place });
  if (info.description) rows.push({ label: t("tools.sources.mediaDesc"), value: info.description });
  if (info.file) rows.push({ label: t("tools.sources.mediaFile"), value: info.file });
  return rows;
}

/** When `showAge` and the tagged person's age at the photo's date `at` is known,
 *  the age-in-years suffix appended to their crop-box label (e.g. " (34)"), else "". */
function ageSuffix(indi: Individual | undefined, at: GedDate | undefined, showAge: boolean): string {
  if (!showAge || !at) return "";
  const age = ageAtDate(indi, at);
  return age === undefined ? "" : ` (${age})`;
}

/** Every tagged person's crop region on a shared media object, with a name label
 *  — the boxes revealed when the lightbox image is hovered/touched. Skips
 *  references that carry no crop region. Each label gains the person's age at the
 *  photo's date `at` when `showAge` (see {@link ageSuffix}). */
function mediaCropMarks(
  dataset: Dataset,
  mediaXref: string,
  at: GedDate | undefined,
  showAge: boolean,
): CropMark[] {
  return mediaUsedBy(dataset, mediaXref)
    .filter((u) => u.crop)
    .map((u) => ({
      crop: u.crop!,
      label: personsLabel(dataset, u.persons, at, showAge),
      personId: u.record && dataset.individuals.has(u.record) ? u.record : undefined,
    }));
}

/** Combined "Name lifespan" label for a usage row's person(s) — name + lifespan
 *  ("Ana Novak 1900–1980") rather than the full birth date, plus the person's age
 *  at the photo's date `at` when `showAge`; "&"-joined for a family. Used for both
 *  the hover marker and the reveal-all boxes. */
function personsLabel(
  dataset: Dataset,
  persons: PersonRef[],
  at?: GedDate,
  showAge = false,
): string {
  return persons
    .map((p) => {
      const indi = dataset.individuals.get(p.id);
      return (indi ? lifespanLabel(indi) : p.label) + ageSuffix(indi, at, showAge);
    })
    .join(" & ");
}

/** Crop-box label for an *inline* media link's owning record — the person's
 *  name, or the spouses' names for a family, each with their age at the photo's
 *  date `at` when `showAge`. */
function recordCropLabel(
  dataset: Dataset,
  raw: GedNode,
  at: GedDate | undefined,
  showAge: boolean,
): string {
  if (!raw.xref) return "";
  const persons: PersonRef[] =
    raw.tag === "FAM" ? familySpouses(dataset, raw.xref) : [{ id: raw.xref, label: raw.xref }];
  return personsLabel(dataset, persons, at, showAge);
}

/** The "referenced by N records" block shown in the info panel for a shared
 *  media object — the `INDI`/`FAM` records that cite it, each a link into Edit.
 *  Mirrors the Tools › Sources panel so a photo's usage is visible there too. */
export function MediaReferencedBy({
  dataset,
  mediaXref,
  onNavigate,
  onHoverCrop,
  refreshKey = 0,
  at,
  showAge = false,
}: {
  dataset: Dataset;
  mediaXref: string;
  onNavigate: (id: string) => void;
  /** When given, hovering a usage row that carries a crop region reports it (with
   *  the person's name) so the image shows that one person's box; leaving reports null. */
  onHoverCrop?: (mark: CropMark | null) => void;
  /** Bumped when a crop was edited while the viewer is open — `dataset` is
   *  mutated in place (stable reference), so the memo needs another trigger
   *  to re-read the live records. */
  refreshKey?: number;
  /** The photo's parsed date; each cited person's age at it is shown when `showAge`. */
  at?: GedDate;
  /** Append each cited person's age at the photo's date (behind the app setting). */
  showAge?: boolean;
}) {
  const { t } = useTranslation();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshKey is the in-place-mutation trigger
  const uses = useMemo(() => mediaUsedBy(dataset, mediaXref), [dataset, mediaXref, refreshKey]);
  if (uses.length === 0) return null;
  return (
    <>
      <div className="media-lightbox-uses-head">
        {t("tools.sources.referencedBy", { count: uses.length })}
      </div>
      <ul className="tools-usage">
        {uses.map((u, i) => {
          const hoverable = onHoverCrop && u.crop;
          return (
            <li
              key={`${u.persons.map((p) => p.id).join("-")}-${i}`}
              className={hoverable ? "has-crop" : undefined}
              onMouseEnter={hoverable ? () => onHoverCrop!({ crop: u.crop!, label: personsLabel(dataset, u.persons, at, showAge) }) : undefined}
              onMouseLeave={hoverable ? () => onHoverCrop!(null) : undefined}
            >
              {u.persons.map((p, j) => {
                const indi = dataset.individuals.get(p.id);
                const age = showAge && at ? ageAtDate(indi, at) : undefined;
                const full = age !== undefined ? fullAgeBetween(birthDateOf(indi), at, t) : undefined;
                return (
                  <span key={p.id}>
                    {j > 0 && <span className="tools-usage-amp">&amp;</span>}
                    <PersonLink dataset={dataset} id={p.id} fallback={p.label} onNavigate={onNavigate} />
                    {age !== undefined && (
                      <span className="tools-usage-age gm-data" title={full || undefined}>{" "}({age})</span>
                    )}
                  </span>
                );
              })}
              {/* Why this person is on the page: the events whose citation
                  carries this image (the baptism it records, the burial). A
                  link on the record itself wears no mark. */}
              {u.eventTags && <EventGlyphs tags={u.eventTags} t={t} />}
            </li>
          );
        })}
      </ul>
    </>
  );
}

// ── Provider + overlay ──────────────────────────────────────────────────────

export function MediaViewerProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { resolveFile } = useMediaFolder();
  const settings = useSettingsSlice(SETTINGS_KEYS);
  const showAge = settings.showAge;
  const [request, setRequest] = useState<{ items: MediaItem[]; index: number; focusEdit: boolean } | null>(null);

  const openItems = useCallback((items: MediaItem[], startIndex = 0, focusEdit = false) => {
    if (items.length === 0) return;
    setRequest({ items, index: Math.max(0, Math.min(startIndex, items.length - 1)), focusEdit });
  }, []);

  const openPerson = useCallback(
    async (raw: GedNode, records: GedNode[], start: number | MediaAddress = 0, refCtx?: MediaRefContext, focusEdit = false, onEvent?: Pick<MediaAddress, "eventTag" | "eventIndex">) => {
      const all = collectMediaRefs(raw, records);
      const refs = onEvent ? all.filter((r) => mediaRefOnEvent(r, onEvent)) : all;
      if (refs.length === 0) return;
      const resolved = await Promise.all(refs.map((r) => resolveFile(r.file)));
      const items: MediaItem[] = [];
      let startIndex = typeof start === "number" ? start : 0;
      const atStart = (r: MediaAddress) =>
        typeof start === "object" &&
        r.eventTag === start.eventTag &&
        (r.eventIndex ?? 0) === (start.eventIndex ?? 0) &&
        r.objeIndex === start.objeIndex;
      for (let i = 0; i < refs.length; i++) {
        const url = resolved[i];
        if (!url) continue;
        const ref = refs[i];
        const { xref } = ref;
        const onEditMedia = refCtx?.onEditMedia;
        if (atStart(ref)) startIndex = items.length;
        // Media attached to an event (rather than the record itself) shows the
        // event's label so it's clear what the photo documents.
        const eventLabel = ref.eventTag
          ? eventDisplayLabel(ref.eventTag, t)
          : undefined;
        const metaRows = mediaMetaRows(refCtx?.hideFile ? { ...ref, file: undefined } : ref, t);
        if (eventLabel) metaRows.unshift({ label: t("media.field.event"), value: eventLabel });
        // The date the photo depicts, parsed — drives every age display for this
        // photo (the opener's date-row age below, and each tagged person's age on
        // the crop-box labels + the referenced-by list).
        const photoDate = ref.date ? parseDate(ref.date) : undefined;
        // Fold the opener's age (in years, parenthesized) at the photo date into
        // the "date depicted" row — unambiguous for a person's photo, skipped for
        // a FAM (no single subject).
        if (showAge && photoDate && raw.tag === "INDI") {
          const opener = refCtx?.dataset.individuals.get(raw.xref ?? "");
          const openerAge = ageAtDate(opener, photoDate);
          const di = metaRows.findIndex((r) => r.label === t("tools.sources.mediaDate"));
          if (openerAge !== undefined && di >= 0) {
            const full = fullAgeBetween(birthDateOf(opener), photoDate, t);
            metaRows[di] = {
              ...metaRows[di],
              value: (
                <>
                  {ref.date}{" "}
                  <span className="gm-data" title={full || undefined}>({openerAge})</span>
                </>
              ),
            };
          }
        }
        items.push({
          url,
          kind: mediaKindOf(ref.file) === "pdf" ? "pdf" : "image",
          // Live so a region saved while the viewer is open shows immediately.
          // Shared media: every referencing record's crop. Inline media: only
          // this record's own link can crop it — re-read it by address.
          getAllCrops: refCtx
            ? xref
              ? () => mediaCropMarks(refCtx.dataset, xref, photoDate, showAge)
              : () => {
                  const fresh = collectMediaRefs(raw, records).find(
                    (r) =>
                      r.eventTag === ref.eventTag &&
                      (r.eventIndex ?? 0) === (ref.eventIndex ?? 0) &&
                      r.objeIndex === ref.objeIndex,
                  );
                  return fresh?.crop
                    ? [{
                        crop: fresh.crop,
                        label: recordCropLabel(refCtx.dataset, raw, photoDate, showAge),
                        personId: raw.tag === "INDI" ? raw.xref : undefined,
                      }]
                    : [];
                }
            : undefined,
          title: ref.title || (refCtx?.hideFile ? "" : basename(ref.file)),
          // When editable, the form replaces the static rows; otherwise show them.
          meta: onEditMedia ? undefined : metaRows,
          edit: onEditMedia
            ? {
                file: ref.file,
                context: eventLabel,
                initial: {
                  title: ref.title ?? "",
                  ...(refCtx?.mediaFields?.date !== false ? { date: ref.date ?? "" } : {}),
                  ...(refCtx?.mediaFields?.place !== false ? { place: ref.place ?? "" } : {}),
                  description: ref.description ?? "",
                  private: !!ref.private,
                },
                onSave: (fields) => onEditMedia(ref, fields),
                privateUnavailable: refCtx?.privateUnavailable?.(ref),
                crop: ref.crop,
                onSaveCrop:
                  refCtx?.onEditMediaCrop && mediaKindOf(ref.file) === "image"
                    ? (crop) => refCtx.onEditMediaCrop!(ref, crop)
                    : undefined,
              }
            : undefined,
          naming:
            refCtx?.onEditMediaCrop && raw.tag === "INDI" && raw.xref && mediaKindOf(ref.file) === "image"
              ? {
                  dataset: refCtx.dataset,
                  openerId: raw.xref,
                  others: !!(xref && refCtx.onTagPerson),
                  named: () =>
                    xref
                      ? mediaUsedBy(refCtx.dataset, xref).filter((u) => u.crop).flatMap((u) => u.persons.map((p) => p.id))
                      : [],
                  onName: (personId, crop) =>
                    personId === raw.xref
                      ? refCtx.onEditMediaCrop!(ref, crop)
                      : refCtx.onTagPerson!(personId, ref.file, xref!, crop),
                }
              : undefined,
          details:
            refCtx && xref
              ? (close, onHoverCrop, refreshKey) => (
                  <MediaReferencedBy
                    dataset={refCtx.dataset}
                    mediaXref={xref}
                    onNavigate={(id) => { close(); refCtx.onNavigate(id); }}
                    onHoverCrop={onHoverCrop}
                    refreshKey={refreshKey}
                    at={photoDate}
                    showAge={showAge}
                  />
                )
              : undefined,
        });
      }
      openItems(items, startIndex, focusEdit);
    },
    [resolveFile, t, openItems, showAge],
  );

  return (
    <MediaViewerContext.Provider value={{ openItems, openPerson }}>
      {children}
      {request && (
        <MediaViewerOverlay
          items={request.items}
          startIndex={request.index}
          focusEdit={request.focusEdit}
          onClose={() => setRequest(null)}
        />
      )}
    </MediaViewerContext.Provider>
  );
}

/** Editable info-panel form for a photo's descriptive fields. Seeded from
 *  `seed` (the latest saved values, falling back to the photo's initial ones);
 *  remounted per photo by the overlay so each starts from its own values.
 *  Like the Edit-mode fields, each field auto-commits on blur (a no-op commit
 *  when nothing changed is filtered out by the edit/undo layer). */
function MediaInfoEditor({
  edit,
  seed,
  onSaved,
  autoFocus,
  t,
}: {
  edit: MediaEdit;
  seed: MediaEditFields;
  onSaved: (fields: MediaEditFields) => void;
  autoFocus: boolean;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const [fields, setFields] = useState<MediaEditFields>(seed);
  const set = (key: keyof MediaEditFields) => (value: string) => setFields((f) => ({ ...f, [key]: value }));
  const commit = (patch?: Partial<MediaEditFields>) => {
    const next = { ...fields, ...patch };
    onSaved(next);
    edit.onSave(next);
  };
  const blurOnEnter = (e: ReactKeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") e.currentTarget.blur(); };
  return (
    <div className="media-lightbox-edit">
      <div className="media-lightbox-file" title={edit.file}>
        {basename(edit.file)}
        {edit.context && <span className="media-lightbox-context"> · {edit.context}</span>}
      </div>
      <label className="media-edit-field">
        <span>{t("media.field.title")}</span>
        <input className="edit-input" autoFocus={autoFocus} value={fields.title} onChange={(e) => set("title")(e.target.value)} onBlur={() => commit()} onKeyDown={blurOnEnter} />
      </label>
      {fields.date !== undefined && (
      <label className="media-edit-field">
        <span>{t("media.field.date")}</span>
        {/* A typed date is written in the file's style as the field is left. */}
        <DateInput
          className="edit-input"
          value={fields.date}
          onChange={set("date")}
          onBlur={(date) => commit({ date })}
          onKeyDown={blurOnEnter}
          label={t("media.field.date")}
        />
      </label>
      )}
      {fields.place !== undefined && (
      <label className="media-edit-field">
        <span>{t("media.field.place")}</span>
        <input className="edit-input" value={fields.place} onChange={(e) => set("place")(e.target.value)} onBlur={() => commit()} onKeyDown={blurOnEnter} />
      </label>
      )}
      <label className="media-edit-field">
        <span>{t("media.field.description")}</span>
        <textarea className="edit-input" rows={3} value={fields.description} onChange={(e) => set("description")(e.target.value)} onBlur={() => commit()} />
      </label>
      <div className="media-edit-field">
        <span>{t("edit.privateLabel")}</span>
        <button
          type="button"
          className={`edit-name-chip private-toggle${fields.private ? " is-on" : ""}`}
          title={fields.private ? t("edit.privateOn") : (edit.privateUnavailable ?? t("edit.privateOff", { target: t("edit.privateTarget.media") }))}
          aria-label={fields.private ? t("edit.privateOn") : (edit.privateUnavailable ?? t("edit.privateOff", { target: t("edit.privateTarget.media") }))}
          aria-pressed={fields.private}
          // Where the version has no privacy line for the item, the lock only
          // clears a flag the item already carries; it never sets one.
          aria-disabled={!fields.private && !!edit.privateUnavailable}
          onClick={() => {
            if (!fields.private && edit.privateUnavailable) return;
            const next = { ...fields, private: !fields.private };
            setFields(next);
            onSaved(next);
            edit.onSave(next);
          }}
        >
          🔒{fields.private ? ` ${t("edit.privateLabel")}` : ""}
        </button>
      </div>
    </div>
  );
}

/** The corner handles of a marked region, by compass point. */
const CORNERS = ["nw", "ne", "sw", "se"] as const;
const roundCrop = (c: CropRegion): CropRegion => ({
  left: Math.round(c.left),
  top: Math.round(c.top),
  width: Math.round(c.width),
  height: Math.round(c.height),
});

/** Head regions per photo URL, found once per page session. */
const headCache = new Map<string, Promise<CropRegion[]>>();
function headsOf(url: string, img: HTMLImageElement): Promise<CropRegion[]> {
  let heads = headCache.get(url);
  if (!heads) {
    heads = detectHeads(img);
    headCache.set(url, heads);
  }
  return heads;
}

/** The name panel under a face being named: a search box over the people the
 *  face may be (close family first) — or, when only the photo's own person may
 *  be named, just that one. */
function FaceNamer({
  naming,
  onPick,
  onCancel,
}: {
  naming: NonNullable<MediaItem["naming"]>;
  onPick: (personId: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  // Escape puts the panel away, not the viewer: the viewer listens natively on
  // its overlay, which a React handler here would reach too late to stop.
  const ref = useRef<HTMLDivElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    const node = ref.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      cancel.current();
    };
    node?.addEventListener("keydown", onKey);
    return () => node?.removeEventListener("keydown", onKey);
  }, []);
  // The file's people as every person box searches them, prepared on the first
  // letter typed: close family needs no search.
  const options = usePersonOptions(naming.dataset.individuals, "", naming.others && query.trim() !== "");
  const people = naming.others
    ? nameCandidates(naming.dataset, naming.openerId, query, 8, naming.named(), options)
    : [naming.dataset.individuals.get(naming.openerId)].filter((i) => i !== undefined);
  return (
    <div className="photo-face-namer" ref={ref} onClick={(e) => e.stopPropagation()}>
      <div className="photo-face-title">{t("media.face.who")}</div>
      {naming.others && (
        // The app's search box, as in the Add-media picker.
        <div className="name-search-wrap photo-face-search">
          <input
            type="text"
            className="name-search"
            autoFocus
            placeholder={t("media.face.search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && people[0]) onPick(people[0].id);
            }}
          />
          {query && (
            <button className="name-search-clear" onClick={() => setQuery("")} tabIndex={-1} aria-label={t("filter.clearSearch")}>
              ✕
            </button>
          )}
        </div>
      )}
      <ul className="photo-face-list">
        {people.map((p) => (
          <li key={p.id}>
            {/* Named the way people are named everywhere: sex colour, lifespan, age. */}
            <PersonLink dataset={naming.dataset} id={p.id} fallback={lifespanLabel(p)} onNavigate={onPick} />
          </li>
        ))}
        {people.length === 0 && <li className="photo-face-none">{t("media.face.none")}</li>}
      </ul>
      <button type="button" className="tree-open-btn" onClick={onCancel}>{t("media.crop.cancel")}</button>
    </div>
  );
}

/** The lightbox image plus, when the photo carries GEDCOM 7 crop regions, dashed
 *  boxes (each with a name label) marking the people in it. Nothing shows by
 *  default: hovering a "referenced by" name shows that one person's box, and
 *  hovering/touching the image reveals everyone. The wrapper shrink-wraps the
 *  `object-fit: contain` image (which auto-sizes to its natural aspect ratio, so
 *  no letterboxing inside the element), letting boxes be positioned as plain
 *  percentages of the natural pixel dimensions. */
function MediaStage({
  url,
  kind,
  title,
  hoverMark,
  allCrops,
  cropEdit,
  faces,
}: {
  url: string;
  kind?: "image" | "pdf";
  title?: string;
  /** A single person's box to show — set while a name in the "referenced by"
   *  list is hovered. Takes precedence over the reveal-all overlay. */
  hoverMark: CropMark | null;
  /** Every tagged person on this photo; revealed (with names) on image hover/touch. */
  allCrops: CropMark[];
  /** Crop-marking mode: dragging on the image draws the record's region (in
   *  natural pixels) into `draft`; the overlay's controls save or discard it. */
  cropEdit?: {
    draft: CropRegion | null;
    onDraft: (crop: CropRegion | null) => void;
    /** A finished rectangle is handed here at once (to be named) instead of
     *  staying as a draft to save. */
    onDrawn?: (crop: CropRegion) => void;
  };
  /** Face finding: the faces nobody is marked on are revealed on hover with a
   *  »?«, and clicking one hands its region to `onFace`. While one is being
   *  named, `naming` keeps its box drawn with the name panel under it. */
  faces?: {
    onFace: (crop: CropRegion) => void;
    onFound: (count: number) => void;
    naming: { crop: CropRegion; panel: ReactNode } | null;
    /** A marked person's region resized by its corner handles. */
    onAdjust: (mark: CropMark, crop: CropRegion) => void;
    /** A marked person's region removed by its − button. */
    onRemove: (mark: CropMark) => void;
  };
}) {
  const { t } = useTranslation();
  // Natural pixel size, captured on load; cleared while a new image loads so a
  // stale size from the previous photo can't briefly misposition a box.
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  // Hovering/touching the image reveals every tagged person's box with its name.
  const [revealing, setRevealing] = useState(false);
  useEffect(() => { setNatural(null); setRevealing(false); }, [url]);
  // Head regions found on this photo (natural pixels), once it has loaded.
  const [found, setFound] = useState<{ url: string; heads: CropRegion[] } | null>(null);
  const examine = (img: HTMLImageElement) => {
    if (!faces) return;
    const onFound = faces.onFound;
    void headsOf(url, img).then((heads) => {
      setFound({ url, heads });
      onFound(heads.length);
    });
  };
  // Faces nobody is marked on yet: a marked person's region covers theirs.
  const unnamed = (found?.url === url ? found.heads : []).filter(
    (f) => !allCrops.some((m) => overlap(m.crop, f) > 0.4) && !(faces?.naming && overlap(faces.naming.crop, f) > 0.4),
  );

  // Region → percentage box of the image (which fills the wrapper exactly).
  const box = (c: CropRegion): CSSProperties => ({
    left: `${(c.left / natural!.w) * 100}%`,
    top: `${(c.top / natural!.h) * 100}%`,
    width: `${(c.width / natural!.w) * 100}%`,
    height: `${(c.height / natural!.h) * 100}%`,
  });

  // Anchor of an in-progress crop drag, in natural image pixels.
  const dragAnchor = useRef<{ x: number; y: number } | null>(null);

  const canReveal = !cropEdit && (allCrops.length > 0 || (!!faces && unnamed.length > 0));
  // A hovered name shows just that person; otherwise an image hover reveals all.
  // A marked region being resized by a corner handle: which one, the corner
  // held still (natural pixels), and the region as dragged so far.
  const [resizing, setResizing] = useState<{ i: number; crop: CropRegion } | null>(null);
  const resizeAnchor = useRef<{ x: number; y: number } | null>(null);
  const marks = cropEdit ? [] : hoverMark ? [hoverMark] : revealing || resizing ? allCrops : [];
  // Whose regions get corner handles: one person's, on an editable photo.
  const resizable = (m: CropMark) => !!faces && !!m.personId && !hoverMark;

  // A PDF renders in the browser's built-in viewer; crop regions don't apply.
  if (kind === "pdf") {
    return <iframe className="media-lightbox-doc" src={url} title={title ?? ""} />;
  }

  // The wrapper shrink-wraps the image, so its client rect maps 1:1 onto the
  // natural pixel space the CROP tags use.
  const naturalAt = (clientX: number, clientY: number, rect: DOMRect) => {
    const x = ((clientX - rect.left) / rect.width) * natural!.w;
    const y = ((clientY - rect.top) / rect.height) * natural!.h;
    return { x: Math.max(0, Math.min(natural!.w, x)), y: Math.max(0, Math.min(natural!.h, y)) };
  };
  const toNatural = (e: React.PointerEvent<HTMLDivElement>) =>
    naturalAt(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  const draftFrom = (anchor: { x: number; y: number }, p: { x: number; y: number }): CropRegion => ({
    left: Math.min(anchor.x, p.x),
    top: Math.min(anchor.y, p.y),
    width: Math.abs(p.x - anchor.x),
    height: Math.abs(p.y - anchor.y),
  });

  return (
    <div
      className={`person-media-cropwrap ${cropEdit ? "crop-editing" : ""}`}
      // Tracked even before there is anything to reveal: faces found while the
      // mouse already rests on the photo must show without leaving and coming back.
      // Tracked while a region is drawn too: drawing ends with the mouse still
      // on the photo, and the marked people must show without it leaving first.
      onMouseEnter={() => setRevealing(true)}
      onMouseLeave={() => setRevealing(false)}
      onTouchStart={canReveal ? () => setRevealing((v) => !v) : undefined}
      onPointerDown={cropEdit && natural ? (e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragAnchor.current = toNatural(e);
        cropEdit.onDraft(null);
      } : undefined}
      onPointerMove={cropEdit && natural ? (e) => {
        if (!dragAnchor.current) return;
        cropEdit.onDraft(draftFrom(dragAnchor.current, toNatural(e)));
      } : undefined}
      onPointerUp={cropEdit && natural ? (e) => {
        if (!dragAnchor.current) return;
        const draft = draftFrom(dragAnchor.current, toNatural(e));
        dragAnchor.current = null;
        // A click without a real drag clears instead of leaving a sliver.
        const drawn = draft.width >= 4 && draft.height >= 4 ? draft : null;
        if (drawn && cropEdit.onDrawn) cropEdit.onDrawn(roundCrop(drawn));
        else cropEdit.onDraft(drawn);
      } : undefined}
    >
      <img
        src={url}
        className="person-media-full"
        alt={title ?? ""}
        draggable={false}
        onLoad={(e) => {
          setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
          examine(e.currentTarget);
        }}
      />
      {natural && marks.map((m, i) => (
        <div key={i} className={`photo-crop-box${resizing?.i === i ? " photo-crop-resizing" : ""}`} style={box(resizing?.i === i ? resizing.crop : m.crop)}>
          <span className="photo-crop-name" title={m.label}>{m.label}</span>
          {resizable(m) && CORNERS.map((corner) => (
            <span
              key={corner}
              className={`photo-crop-handle photo-crop-handle-${corner}`}
              title={t("media.crop.resize")}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                // Hold the opposite corner still; the dragged one follows the pointer.
                const c = m.crop;
                resizeAnchor.current = {
                  x: corner.endsWith("w") ? c.left + c.width : c.left,
                  y: corner.startsWith("n") ? c.top + c.height : c.top,
                };
                setResizing({ i, crop: c });
              }}
              onPointerMove={(e) => {
                if (!resizeAnchor.current) return;
                const wrap = e.currentTarget.closest(".person-media-cropwrap")!.getBoundingClientRect();
                setResizing({ i, crop: draftFrom(resizeAnchor.current, naturalAt(e.clientX, e.clientY, wrap)) });
              }}
              onPointerUp={(e) => {
                if (!resizeAnchor.current) return;
                const wrap = e.currentTarget.closest(".person-media-cropwrap")!.getBoundingClientRect();
                const crop = draftFrom(resizeAnchor.current, naturalAt(e.clientX, e.clientY, wrap));
                resizeAnchor.current = null;
                setResizing(null);
                if (crop.width >= 8 && crop.height >= 8) faces!.onAdjust(m, roundCrop(crop));
              }}
            />
          ))}
          {resizable(m) && !resizing && (
            <button
              type="button"
              className="person-card-detach photo-crop-remove"
              title={t("media.crop.remove")}
              aria-label={t("media.crop.remove")}
              // A touch must not also toggle the boxes away before the click lands.
              onTouchStart={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); faces!.onRemove(m); }}
            >
              &minus;
            </button>
          )}
        </div>
      ))}
      {natural && faces && !cropEdit && !hoverMark && revealing && unnamed.map((f, i) => (
        <button
          key={`face-${i}`}
          type="button"
          className="photo-crop-box photo-face-box"
          style={box(f)}
          title={t("media.face.name")}
          aria-label={t("media.face.name")}
          onClick={() => faces.onFace(f)}
        >
          <span className="photo-crop-name">?</span>
        </button>
      ))}
      {natural && faces?.naming && (
        <>
          <div className="photo-crop-box photo-crop-draft" style={box(faces.naming.crop)} />
          <div
            className="photo-face-panel"
            style={{
              left: `${(faces.naming.crop.left / natural.w) * 100}%`,
              top: `${((faces.naming.crop.top + faces.naming.crop.height) / natural.h) * 100}%`,
            }}
          >
            {faces.naming.panel}
          </div>
        </>
      )}
      {natural && cropEdit?.draft && (
        <div className="photo-crop-box photo-crop-draft" style={box(cropEdit.draft)} />
      )}
    </div>
  );
}

function MediaViewerOverlay({
  items,
  startIndex,
  focusEdit,
  onClose,
}: {
  items: MediaItem[];
  startIndex: number;
  focusEdit: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(startIndex);
  // Saved field values per photo, so navigating away and back shows the latest
  // edits rather than the values captured when the viewer opened.
  const [edits, setEdits] = useState<Record<number, MediaEditFields>>({});
  const multiple = items.length > 1;
  const current = items[Math.min(index, items.length - 1)];
  // Person hovered in the "referenced by" list — shows that one person's box on
  // the image. Reset whenever the active photo changes so it can't bleed across
  // photos. (By default no boxes are drawn; see MediaStage.)
  const [hoverMark, setHoverMark] = useState<CropMark | null>(null);
  // Crop-marking mode: the in-progress rectangle, plus per-photo values already
  // saved this viewing so the button label/remove option stay current (the
  // items themselves are built once, when the viewer opens).
  const [cropEditing, setCropEditing] = useState(false);
  const [cropDraft, setCropDraft] = useState<CropRegion | null>(null);
  const [cropSaved, setCropSaved] = useState<Record<number, CropRegion | null>>({});
  // Bumped on every crop save/remove: re-runs the live `getAllCrops` read and
  // MediaReferencedBy's memo, so the new box shows without reopening the viewer.
  const [cropRefresh, setCropRefresh] = useState(0);
  // The found face being named, if any (see FaceNamer).
  const [namingFace, setNamingFace] = useState<CropRegion | null>(null);
  // How many faces were found on each photo (by index), for the panel's hint.
  const [facesFound, setFacesFound] = useState<Record<number, number>>({});
  useEffect(() => { setHoverMark(null); setCropEditing(false); setCropDraft(null); setNamingFace(null); }, [index]);
  // Where faces can be named, a drawn rectangle goes to the name panel as a
  // found face does (for the faces the detector missed) — nothing to save.
  const cropOther = !!current.naming;
  const effectiveCrop = current.edit ? (index in cropSaved ? cropSaved[index] : current.edit.crop) : undefined;
  // Memoized so hover-driven re-renders don't rescan the records; the deps are
  // the photo itself and the crop-edit counter.
  const allCrops = useMemo(
    () => (current.getAllCrops ? current.getAllCrops() : current.allCrops ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cropRefresh is the in-place-mutation trigger
    [current, cropRefresh],
  );
  // Autofocus the edit form's first field only on the add-flow open — never on
  // tray navigation or plain "expand from Edit". Consumed after the first render
  // so even returning to the start photo won't refocus.
  const [allowFocus, setAllowFocus] = useState(focusEdit);
  useEffect(() => { if (allowFocus) setAllowFocus(false); }, [allowFocus]);

  // Esc closes and Tab stays inside, like every dialog; arrows step (with
  // wraparound) when there's more than one photo.
  const overlayRef = useModalKeyboard<HTMLDivElement>(true, onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Don't hijack arrow keys while typing in the edit form — let them move
      // the text cursor instead of stepping photos.
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (e.key === "ArrowLeft") setIndex((i) => (i - 1 + items.length) % items.length);
      else if (e.key === "ArrowRight") setIndex((i) => (i + 1) % items.length);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items.length]);

  // A title with nothing else to show (no meta rows, details or edit form)
  // reads as a photo caption — shown under the image instead of opening the
  // side info panel for a single line (e.g. the landing-page screenshots).
  const isCaptionOnly = (it: MediaItem) =>
    !!it.title && !it.edit && !(it.meta && it.meta.length > 0) && !it.details;
  const captionOnly = isCaptionOnly(current);
  // A pure caption slideshow on a phone: the tray would eat scarce height for
  // thumbnails the arrows already replace — give the image the whole screen.
  const phone = usePhone();
  const hideTray = phone && items.every(isCaptionOnly);
  const hasInfo =
    !captionOnly && (current.edit || current.title || (current.meta && current.meta.length > 0) || current.details);

  return (
    <div
      className={`person-media-overlay ${multiple && !hideTray ? "has-tray" : ""}${captionOnly ? " caption-only" : ""}`}
      ref={overlayRef}
      tabIndex={-1}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t("media.enlarged")}
    >
      <button className="person-media-close" onClick={onClose} aria-label={t("help.close")}>
        ✕
      </button>
      {multiple && (
        <button
          className="person-media-nav person-media-prev"
          onClick={(e) => { e.stopPropagation(); setIndex((index - 1 + items.length) % items.length); }}
          aria-label={t("media.prev")}
        >
          ‹
        </button>
      )}
      <div className="media-lightbox" onClick={(e) => e.stopPropagation()}>
        <div className="person-media-stage">
          <MediaStage
            url={current.url}
            kind={current.kind}
            title={current.title}
            hoverMark={hoverMark}
            allCrops={allCrops}
            cropEdit={
              cropEditing
                ? {
                    draft: cropDraft,
                    onDraft: setCropDraft,
                    onDrawn: cropOther
                      ? (crop) => { setNamingFace(crop); setCropEditing(false); setCropDraft(null); }
                      : undefined,
                  }
                : undefined
            }
            faces={
              current.naming
                ? {
                    onFace: setNamingFace,
                    onFound: (count) => setFacesFound((p) => ({ ...p, [index]: count })),
                    onAdjust: (mark, crop) => {
                      if (!mark.personId) return;
                      current.naming!.onName(mark.personId, crop);
                      if (mark.personId === current.naming!.openerId) setCropSaved((p) => ({ ...p, [index]: crop }));
                      setCropRefresh((v) => v + 1);
                    },
                    onRemove: (mark) => {
                      if (!mark.personId) return;
                      current.naming!.onName(mark.personId, null);
                      if (mark.personId === current.naming!.openerId) setCropSaved((p) => ({ ...p, [index]: null }));
                      setCropRefresh((v) => v + 1);
                    },
                    naming: namingFace
                      ? {
                          crop: namingFace,
                          panel: (
                            <FaceNamer
                              naming={current.naming}
                              onCancel={() => setNamingFace(null)}
                              onPick={(personId) => {
                                current.naming!.onName(personId, namingFace);
                                if (personId === current.naming!.openerId) setCropSaved((p) => ({ ...p, [index]: namingFace }));
                                setCropRefresh((v) => v + 1);
                                setNamingFace(null);
                              }}
                            />
                          ),
                        }
                      : null,
                  }
                : undefined
            }
          />
          {captionOnly && <div className="media-lightbox-under">{current.title}</div>}
        </div>
        {hasInfo && (
          <div className="media-lightbox-info">
            {current.edit ? (
              <>
                <MediaInfoEditor
                  key={index}
                  edit={current.edit}
                  seed={edits[index] ?? current.edit.initial}
                  onSaved={(f) => setEdits((p) => ({ ...p, [index]: f }))}
                  autoFocus={allowFocus}
                  t={t}
                />
                {current.edit.onSaveCrop && current.kind !== "pdf" && (
                  <div className="media-crop-controls">
                    {!cropEditing && current.naming && (facesFound[index] ?? 0) > 0 && (
                      <div className="media-crop-hint">{t("media.face.hint")}</div>
                    )}
                    {!cropEditing ? (
                      <div className="media-crop-buttons">
                        <button
                          type="button"
                          className="tree-open-btn"
                          onClick={() => { setNamingFace(null); setCropDraft(cropOther ? null : effectiveCrop ?? null); setCropEditing(true); }}
                        >
                          ⛶ {t(cropOther ? "media.crop.mark" : effectiveCrop ? "media.crop.change" : "media.crop.add")}
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="media-crop-hint">{t(cropOther ? "media.crop.hintMark" : "media.crop.hint")}</div>
                        <div className="media-crop-buttons">
                          {!cropOther && (
                            <button
                              type="button"
                              className="tree-open-btn"
                              disabled={!cropDraft}
                              onClick={() => {
                                current.edit!.onSaveCrop!(cropDraft);
                                setCropSaved((p) => ({ ...p, [index]: cropDraft }));
                                setCropRefresh((v) => v + 1);
                                setCropEditing(false);
                              }}
                            >
                              {t("media.crop.save")}
                            </button>
                          )}
                          {!cropOther && effectiveCrop && (
                            <button
                              type="button"
                              className="tree-open-btn"
                              onClick={() => {
                                current.edit!.onSaveCrop!(null);
                                setCropSaved((p) => ({ ...p, [index]: null }));
                                setCropDraft(null);
                                setCropRefresh((v) => v + 1);
                                setCropEditing(false);
                              }}
                            >
                              {t("media.crop.remove")}
                            </button>
                          )}
                          <button
                            type="button"
                            className="tree-open-btn"
                            onClick={() => { setCropEditing(false); setCropDraft(null); }}
                          >
                            {t("media.crop.cancel")}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                {current.title && <div className="media-lightbox-caption">{current.title}</div>}
                {current.meta && current.meta.length > 0 && (
                  <dl className="media-lightbox-meta">
                    {current.meta.map((row, i) => (
                      <div key={i}>
                        <dt>{row.label}</dt>
                        <dd>{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </>
            )}
            {current.details?.(onClose, setHoverMark, cropRefresh)}
          </div>
        )}
      </div>
      {multiple && (
        <button
          className="person-media-nav person-media-next"
          onClick={(e) => { e.stopPropagation(); setIndex((index + 1) % items.length); }}
          aria-label={t("media.next")}
        >
          ›
        </button>
      )}
      {multiple && !hideTray && (
        <div className="person-media-tray" onClick={(e) => e.stopPropagation()}>
          {items.map((it, i) => (
            <button
              key={i}
              className={`person-media-tray-thumb ${i === index ? "active" : ""}`}
              onClick={() => setIndex(i)}
              aria-current={i === index}
              aria-label={it.title || `${i + 1} / ${items.length}`}
            >
              {it.kind === "pdf" ? (
                <span className="person-media-tray-doc" aria-hidden="true">📄</span>
              ) : (
                <img src={it.url} alt="" />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
