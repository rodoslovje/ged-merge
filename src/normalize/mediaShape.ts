/**
 * Restate an incoming file's photos in the main's media shape.
 *
 * GEDCOM 5.5.1 attaches a photo either inline (`1 OBJE` / `2 FILE …`) or as a
 * link to a media record (`1 OBJE @O1@` → `0 @O1@ OBJE`); 7.0 knows only the
 * record. An incoming file in the other shape would otherwise carry its own
 * habit into the main with every person a merge copies. Both passes work on
 * the 5.5.1 shapes (the record's `FORM`/`TITL` under its `FILE`), so the
 * caller runs the extraction before a 5.5.1 → 7.0 migration (which then
 * upgrades the records it made) and the inlining after a 7.0 → 5.5.1 one.
 *
 * Only a person's or family's photos are reshaped (`forEachMediaLink`), and
 * only those naming local files: a media record holding a web address is the
 * link format's, and a citation's `OBJE` is its source's page image.
 */

import { clearObjeNodeCache, isPointer } from "../gedcom/source";
import { cloneNode } from "../gedcom/node";
import { forEachMediaLink, holdsLocalFiles } from "../gedcom/media";
import { hangMediaLinesUnderFile, relevel } from "../gedcom/mediaForm";
import { bumpSourceCacheVersion } from "../gedcom/edit/cache";
import type { GedNode } from "../gedcom/types";
import { walkNodes } from "./walk";

/** Lines of an inline `OBJE` that describe the *link* — this record's use of
 *  the photo (primary, order, the cut-out of a group photo) — rather than the
 *  photo itself. They stay on the link when the photo moves into a record. */
const LINK_LEVEL_TAGS = new Set([
  "_PRIM", "_PRIM_CUTOUT", "_CUTOUT", "_SEQ", "CROP", "_CROP", "_POSITION",
  "_PARENTRIN", "_PERSONALPHOTO", "_PHOTO_RIN",
]);

/** A media record's lines that an inline block can hold too: its files (with
 *  their `FORM`/`TITL`) and extension lines. Anything else (`NOTE`, `SOUR`,
 *  `REFN`, `RIN`) keeps the record shared. Its `CHAN` stamp is dropped: it
 *  dates the record, which the inline copies no longer are. */
const inlinable = (c: GedNode) => c.tag === "FILE" || c.tag === "CHAN" || c.tag.startsWith("_");

/** One string for a structure's content, levels aside — two media records
 *  with the same key say the same thing. */
function contentKey(nodes: readonly GedNode[]): string {
  const parts: string[] = [];
  const add = (n: GedNode) => {
    parts.push(`${n.tag}\u0001${(n.value ?? "").trim()}\u0002`);
    for (const c of n.children) add(c);
    parts.push("\u0003");
  };
  for (const n of nodes) add(n);
  return parts.join("");
}

/**
 * Move every inline photo of the people and families into a media record of
 * its own, pointed to from where it was. Inline blocks with the same content
 * (the same file, form and title) share one record, as does one equal to a
 * media record the file already has. The new records go in one block before
 * the trailer. Returns the number of links rewritten.
 */
export function inlineMediaToRecords(records: GedNode[], onChange?: (before: string, after: string) => void): number {
  const taken = new Set<string>();
  const byContent = new Map<string, string>();
  for (const r of records) {
    if (!r.xref) continue;
    taken.add(r.xref);
    if (r.tag === "OBJE" && holdsLocalFiles(r) && !byContent.has(contentKey(r.children))) byContent.set(contentKey(r.children), r.xref);
  }
  let n = 0;
  const nextXref = () => {
    let x: string;
    do x = `@O${++n}@`;
    while (taken.has(x));
    taken.add(x);
    return x;
  };
  const made: GedNode[] = [];
  let changed = 0;
  for (const rec of records) {
    if (rec.tag !== "INDI" && rec.tag !== "FAM") continue;
    forEachMediaLink(rec, (link) => {
      if (isPointer(link.value?.trim() ?? "") || !holdsLocalFiles(link)) return;
      const own = link.children.filter((c) => LINK_LEVEL_TAGS.has(c.tag));
      const media: GedNode = { level: 0, tag: "OBJE", children: link.children.filter((c) => !LINK_LEVEL_TAGS.has(c.tag)) };
      for (const c of media.children) relevel(c, 1);
      // 5.5.1's record keeps FORM and TITL under its FILE, not beside it.
      hangMediaLinesUnderFile(media);
      const key = contentKey(media.children);
      let xref = byContent.get(key);
      if (!xref) {
        xref = media.xref = nextXref();
        byContent.set(key, xref);
        made.push(media);
      }
      link.value = xref;
      link.children = own;
      for (const c of own) relevel(c, link.level + 1);
      changed++;
      onChange?.("OBJE (inline)", `OBJE ${xref}`);
    });
  }
  if (made.length) {
    // Pushed one by one: a spread of a large file's media records would
    // overflow the call's argument limit.
    const trlr = records.findIndex((r) => r.tag === "TRLR");
    const tail = records.splice(trlr >= 0 ? trlr : records.length);
    for (const rec of made) records.push(rec);
    for (const rec of tail) records.push(rec);
  }
  if (changed) {
    clearObjeNodeCache(records);
    bumpSourceCacheVersion(records);
  }
  return changed;
}

/**
 * The way back, for a main that writes its photos inline: each link to a
 * media record becomes an inline copy of it, and the record goes. A record
 * stays shared when it holds what an inline block cannot (a `NOTE`, a
 * citation), or when anything besides a person's or family's photo links
 * points at it (a source, a citation). Returns the number of links rewritten.
 */
export function mediaRecordsToInline(records: GedNode[], onChange?: (before: string, after: string) => void): number {
  const candidates = new Map<string, GedNode>();
  for (const r of records) {
    if (r.tag === "OBJE" && r.xref && holdsLocalFiles(r) && r.children.every(inlinable)) candidates.set(r.xref, r);
  }
  if (!candidates.size) return 0;
  // Every pointer at a candidate, wherever it is, against those in scope.
  const pointers = new Map<string, number>();
  walkNodes(records, (node) => {
    const v = node.level > 0 ? node.value?.trim() : undefined;
    if (v && candidates.has(v)) pointers.set(v, (pointers.get(v) ?? 0) + 1);
  });
  const links = new Map<string, GedNode[]>();
  for (const rec of records) {
    if (rec.tag !== "INDI" && rec.tag !== "FAM") continue;
    forEachMediaLink(rec, (link) => {
      const v = link.value?.trim();
      if (v && candidates.has(v)) {
        let list = links.get(v);
        if (!list) links.set(v, (list = []));
        list.push(link);
      }
    });
  }
  const gone = new Set<GedNode>();
  let changed = 0;
  for (const [xref, list] of links) {
    if (list.length !== pointers.get(xref)) continue;
    const media = candidates.get(xref)!;
    const body = media.children.filter((c) => c.tag !== "CHAN");
    for (const link of list) {
      const copy = body.map(cloneNode);
      for (const c of copy) relevel(c, link.level + 1);
      link.children = [...copy, ...link.children];
      delete link.value;
      changed++;
      onChange?.(`OBJE ${xref}`, "OBJE (inline)");
    }
    gone.add(media);
  }
  if (gone.size) {
    // One pass over the records, not a search and a splice per record.
    let kept = 0;
    for (const r of records) if (!gone.has(r)) records[kept++] = r;
    records.length = kept;
    clearObjeNodeCache(records);
    bumpSourceCacheVersion(records);
  }
  return changed;
}
