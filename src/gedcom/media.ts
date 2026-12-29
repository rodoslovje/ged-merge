/**
 * Media (`OBJE`) house-style detection.
 *
 * GEDCOM files attach a photo to a person in one of two styles:
 *  - **inline** — a `1 OBJE` block with a direct `2 FILE` child on the record;
 *  - **shared** — a top-level `0 @O@ OBJE` record referenced by a `1 OBJE @O@`
 *    pointer, so the same photo can be cited by several people.
 *
 * When the editor adds a photo it follows whichever style the main file
 * already uses (mirroring how normalization respects the main's date/place
 * conventions), so the saved file stays internally consistent.
 */

import { cropOf, isPointer, objeInfoOf, objeNodesFor, type CropRegion } from "./source";
import { childrenByTag, firstChild, hasChild } from "./node";
import { looksLikeUrl } from "./uri";
import { isPrivateNode } from "./private";
import type { GedNode } from "./types";

export type MediaMode = "inline" | "shared";

/**
 * Detect whether the main attaches photos inline or via shared top-level
 * `OBJE` records, by counting how each `OBJE` on an `INDI`/`FAM` record is
 * expressed. Ties — and a file with no photos at all — fall back to "shared",
 * since shared records allow one photo to be referenced by several people.
 * A 7.0 target (`version`) is always "shared": 7.0 has no inline media block.
 */
export function detectMediaMode(records: GedNode[], version: "5.5.1" | "7.0"): MediaMode {
  if (version === "7.0") return "shared";
  let inline = 0;
  let shared = 0;
  for (const rec of records) {
    if (rec.tag !== "INDI" && rec.tag !== "FAM") continue;
    for (const child of rec.children) {
      if (child.tag !== "OBJE") continue;
      const value = child.value?.trim();
      if (value && isPointer(value)) shared++;
      else if (hasChild(child, "FILE")) inline++;
    }
  }
  return inline > shared ? "inline" : "shared";
}

/**
 * Every photo link (`OBJE`) of a person or family record: on the record
 * itself, then under its direct-child events — the scope {@link collectMediaRefs}
 * shows. `SOUR` citations are skipped: their media is the source's page image.
 */
export function forEachMediaLink(rec: GedNode, visit: (link: GedNode, container: GedNode) => void): void {
  for (const child of rec.children) {
    if (child.tag === "OBJE") visit(child, rec);
  }
  for (const event of rec.children) {
    if (event.tag === "OBJE" || event.tag === "SOUR" || event.children.length === 0) continue;
    for (const child of event.children) if (child.tag === "OBJE") visit(child, event);
  }
}

/** Whether an `OBJE` structure (an inline link or a media record) names
 *  only local files — a photo, not a web link, which is the link format's. */
export function holdsLocalFiles(obje: GedNode): boolean {
  const files = childrenByTag(obje, "FILE");
  return files.length > 0 && files.every((f) => !!f.value?.trim() && !looksLikeUrl(f.value));
}

/**
 * The main's photo habit, for reshaping an incoming file to it: "inline" when
 * most of its people's and families' local photos are inline blocks, "shared"
 * when most (or as many) point at a media record, undefined when it has none
 * to tell by. Unlike {@link detectMediaMode} — the editor's choice, which
 * must pick one — a file with no photos states no habit. Web links held in
 * media records are the link format's business and are not counted.
 */
export function detectMediaHabit(records: GedNode[]): MediaMode | undefined {
  const objeNodes = objeNodesFor(records);
  let inline = 0;
  let shared = 0;
  for (const rec of records) {
    if (rec.tag !== "INDI" && rec.tag !== "FAM") continue;
    forEachMediaLink(rec, (link) => {
      const value = link.value?.trim();
      if (value && isPointer(value)) {
        const target = objeNodes.get(value);
        if (target && holdsLocalFiles(target)) shared++;
      } else if (holdsLocalFiles(link)) inline++;
    });
  }
  if (inline + shared === 0) return undefined;
  return inline > shared ? "inline" : "shared";
}

// ── Media reference collection ──────────────────────────────────────────────

/**
 * Whether a media link is marked as the person's primary photo:
 * MyHeritage/Legacy/RootsMagic write `_PRIM Y` on the link, webtrees `_THUM Y`
 * on the shared record — check both the link node and its resolved record.
 */
export function isPrimaryMedia(linkNode: GedNode, objeNode?: GedNode): boolean {
  const marked = (n: GedNode | undefined) =>
    !!n && ["_PRIM", "_THUM"].some((tag) => firstChild(n, tag)?.value?.trim().toUpperCase() === "Y");
  return marked(linkNode) || (objeNode !== linkNode && marked(objeNode));
}

/** Family Historian's `_SEQ` display order on a media link, or undefined. */
export function mediaSeqOf(linkNode: GedNode): number | undefined {
  const raw = firstChild(linkNode, "_SEQ")?.value?.trim();
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Where a media link (`OBJE`) sits inside a record — enough to re-find its node
 * after any in-place mutation or undo, without holding a node reference:
 * the record itself (`eventTag` unset) or one of its direct-child events
 * (e.g. the second `RESI`), then the position among that container's `OBJE`
 * children. Edit operations resolve it freshly via {@link mediaNodeAt}.
 */
export interface MediaAddress {
  /** Tag of the record's direct child holding the `OBJE` (e.g. `"BIRT"`);
   *  undefined when the `OBJE` sits on the record itself. */
  eventTag?: string;
  /** Index among the record's direct children with `eventTag`. */
  eventIndex?: number;
  /** Index among the container's direct `OBJE` children (counting URL-only
   *  ones too, so edit ops target the right child even when some `OBJE`s
   *  aren't displayable photos). */
  objeIndex: number;
}

/** One local media file linked from a record, with the descriptive fields
 *  shown in the viewer and the address edit operations need. */
export interface MediaRef extends MediaAddress {
  file: string;
  title?: string;
  /** A `DATE` on the media — the date it depicts (not an edit timestamp). */
  date?: string;
  place?: string;
  /** Free-text description, from `_DSCR` or `NOTE`. */
  description?: string;
  /** The media item is flagged private (PRIV / _PRIV / RESN privacy). */
  private?: boolean;
  /** Shared media record xref, present only for pointer-style OBJE links. */
  xref?: string;
  /** GEDCOM 7 crop region from the OBJE *link* — the part of this (group) photo
   *  that depicts the record. Lives on the link, not the shared media record. */
  crop?: CropRegion;
  /** Further links on the same record to this very media (same shared `OBJE`
   *  or same inline file, same crop) — e.g. a scan attached on the person and
   *  again on their birth event. One ref stands for all of them; a delete
   *  removes every one (see `removeMediaAt`). */
  alsoAt?: MediaAddress[];
}

/** Local file, title, and descriptive content for one OBJE node, or null when
 *  it's a URL/has no file. Reuses the shared OBJE parser; keeps only nodes whose
 *  `FILE` is a local filename (a displayable photo), dropping URL-only links. */
function objeMediaRef(objeNode: GedNode): Pick<MediaRef, "file" | "title" | "date" | "place" | "description" | "private"> | null {
  const info = objeInfoOf(objeNode);
  if (!info.file || info.url) return null;
  return {
    file: info.file,
    title: info.title,
    date: info.date,
    place: info.place,
    description: info.description,
    private: isPrivateNode(objeNode) || undefined,
  };
}

/**
 * Every local media file linked from a record's `OBJE` children — on the record
 * itself first, then under its direct-child events (a christening photo on
 * `CHR`, a wedding photo on a `FAM`'s `MARR`, …). `SOUR` citation subtrees are
 * skipped: their media belongs to the source and is shown by the sources UI.
 * The same media linked twice (the person and one of their events both
 * pointing at one `OBJE`, with the same crop) yields one ref, the later links
 * folded into its `alsoAt`.
 */
export function collectMediaRefs(raw: GedNode, records: GedNode[]): MediaRef[] {
  const objeNodes = objeNodesFor(records);
  // Refs carry vendor ordering hints alongside their file-order position: a
  // `_PRIM`/`_THUM` primary photo leads, then `_SEQ`-numbered links in
  // sequence order, then everything else in file order.
  const entries: Array<{ ref: MediaRef; primary: boolean; seq: number; pos: number }> = [];

  const collectFrom = (container: GedNode, at: Pick<MediaAddress, "eventTag" | "eventIndex">) => {
    let objeIndex = -1;
    for (const child of container.children) {
      if (child.tag !== "OBJE") continue;
      objeIndex++;
      const val = child.value?.trim();
      const xref = val && isPointer(val) ? val : undefined;
      const objeNode = xref ? objeNodes.get(xref) : child;
      if (!objeNode) continue;
      const ref = objeMediaRef(objeNode);
      // The crop region lives on the link node (`child`), not the shared OBJE
      // record — different people crop different parts of the same image.
      if (ref) {
        entries.push({
          ref: { ...ref, xref, crop: cropOf(child), ...at, objeIndex },
          primary: isPrimaryMedia(child, objeNode),
          seq: mediaSeqOf(child) ?? Number.POSITIVE_INFINITY,
          pos: entries.length,
        });
      }
    }
  };

  collectFrom(raw, {});
  const tagCounts = new Map<string, number>();
  for (const child of raw.children) {
    const eventIndex = tagCounts.get(child.tag) ?? 0;
    tagCounts.set(child.tag, eventIndex + 1);
    if (child.tag === "OBJE" || child.tag === "SOUR" || child.children.length === 0) continue;
    collectFrom(child, { eventTag: child.tag, eventIndex });
  }
  entries.sort((a, b) => Number(b.primary) - Number(a.primary) || a.seq - b.seq || a.pos - b.pos);
  const kept = new Map<string, MediaRef>();
  const refs: MediaRef[] = [];
  for (const { ref } of entries) {
    const key = `${ref.xref ?? `file:${ref.file}`}|${ref.crop ? JSON.stringify(ref.crop) : ""}`;
    const first = kept.get(key);
    if (!first) {
      kept.set(key, ref);
      refs.push(ref);
      continue;
    }
    (first.alsoAt ??= []).push({ eventTag: ref.eventTag, eventIndex: ref.eventIndex, objeIndex: ref.objeIndex });
  }
  return refs;
}

/** Whether `ref` hangs on the event at `at` — by its own address, or by one
 *  of the further links folded into it (the same photo on the person and on
 *  the event shows once, under the person's link). */
export function mediaRefOnEvent(ref: MediaRef, at: Pick<MediaAddress, "eventTag" | "eventIndex">): boolean {
  const here = (a: Pick<MediaAddress, "eventTag" | "eventIndex">) =>
    a.eventTag === at.eventTag && (a.eventIndex ?? 0) === (at.eventIndex ?? 0);
  return here(ref) || (ref.alsoAt ?? []).some(here);
}

/** Resolve a media address to its container node — the record itself or the
 *  addressed event — against the record's *current* children. */
export function mediaContainerOf(raw: GedNode, addr: MediaAddress): GedNode | undefined {
  if (!addr.eventTag) return raw;
  return childrenByTag(raw, addr.eventTag)[addr.eventIndex ?? 0];
}

/** Resolve a media address to its `OBJE` link node, or undefined when the
 *  record no longer has it (e.g. after an undo). */
export function mediaNodeAt(raw: GedNode, addr: MediaAddress): GedNode | undefined {
  const container = mediaContainerOf(raw, addr);
  return container ? childrenByTag(container, "OBJE")[addr.objeIndex] : undefined;
}
