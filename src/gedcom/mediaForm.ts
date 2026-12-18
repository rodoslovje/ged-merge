/**
 * File extension ⇄ IANA media type for `OBJE FORM` payloads — the one
 * spelling of the mapping, shared by the 5.5.1⇄7.0 migration and the edit
 * layer's media-record creation so both dialects always translate the same
 * way. 5.5.1 speaks in extension tokens (`jpg`, `tif`), 7.0 in media types
 * (`image/jpeg`).
 */

import { childrenByTag, cloneNode, firstChild } from "./node";
import type { GedNode } from "./types";

export const EXT_TO_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
  tif: "image/tiff",
  tiff: "image/tiff",
  djvu: "image/vnd.djvu",
  pdf: "application/pdf",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  avi: "video/x-msvideo",
  mov: "video/quicktime",
  htm: "text/html",
  html: "text/html",
  txt: "text/plain",
  text: "text/plain",
};

export const MIME_TO_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(EXT_TO_MIME)
    .reverse() // first spelling of each extension wins (jpg over jpeg, tif over tiff)
    .map(([ext, mime]) => [mime, ext]),
);

/** The `FORM` value for a `FILE` — the extension's own token where the name
 *  carries one (`tif`, the 5.5.1 spelling, never `tiff`), `htm` for a web
 *  page (`https://…`, or a bare `www.…`); its IANA media type when `mime`
 *  (7.0). Undefined for an extensionless local file, whose format nothing
 *  states. */
export function fileFormOf(file: string, mime = false): string | undefined {
  const ext = /\.(jpe?g|png|gif|tiff?|bmp|pdf|wav|mp[34]|webp)(?:[?#]|$)/i.exec(file.trim())?.[1].toLowerCase();
  const form = ext ? (ext === "jpeg" ? "jpg" : ext === "tiff" ? "tif" : ext) : /^(?:https?:\/\/|www\.)/i.test(file.trim()) ? "htm" : undefined;
  return form && mime ? (EXT_TO_MIME[form] ?? form) : form;
}

/**
 * The `FORM` a new media file is written with, which both versions require
 * under `FILE`: {@link fileFormOf}'s, else the name's own extension (`heic`,
 * `docx` — 7.0's type for it, a private one where none is registered, see
 * {@link mimeFormOf}). A 7.0 file with no extension says only "some bytes"
 * (`application/octet-stream`); a 5.5.1 one has no token to say, so none.
 */
export function newFileFormOf(file: string, mime = false): string | undefined {
  const known = fileFormOf(file, mime);
  if (known) return known;
  const ext = /\.([a-z0-9]{1,8})$/i.exec(file.trim().replace(/[?#].*$/, ""))?.[1].toLowerCase();
  if (ext) return mime ? mimeFormOf(ext) : ext;
  return mime ? "application/octet-stream" : undefined;
}

/**
 * A 5.5.1 `FILE` path as the URI reference 7.0's `FILE` is: separators as
 * `/`, a Windows drive (`C:\scans\a.jpg`) or share (`\\pc\scans`) as a
 * `file:` URI, and the characters a URI cannot hold (a space, `"`, `<`, `|`
 * and the like, a `%` that starts no escape) percent-encoded. Letters beyond
 * ASCII (`č`) stay as written. A web link keeps its form, spaces aside.
 */
export function fileUriOf(path: string): string {
  const p = path.trim();
  const encode = (s: string) =>
    s.replace(/%(?![0-9A-Fa-f]{2})/g, "%25").replace(/[\x00-\x20"<>\\^`{|}\x7f]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  if (/^[a-z][a-z0-9+.-]+:/i.test(p)) return p.replace(/ /g, "%20");
  let s = p.replace(/\\/g, "/");
  if (/^[a-z]:\//i.test(s)) s = `file:///${s}`;
  else if (s.startsWith("//")) s = `file:${s}`;
  return encode(s);
}

/** The way back for {@link fileUriOf}: a `file:` URI or a local reference as
 *  the plain path 5.5.1 readers open (`file:///C:/a%20b.jpg` → `C:/a b.jpg`).
 *  A web link stays a link. */
export function filePathOf(uri: string): string {
  const u = uri.trim();
  if (/^[a-z][a-z0-9+.-]+:/i.test(u) && !/^file:/i.test(u)) return u;
  // file:///C:/a → C:/a; file:///home/a → /home/a; file://pc/a → //pc/a.
  const path = u.replace(/^file:(?:\/\/\/(?=[a-z]:\/)|\/\/(?=\/)|(?=\/\/))/i, "");
  return path.replace(/(?:%[0-9A-Fa-f]{2})+/g, (m) => {
    try {
      return decodeURIComponent(m);
    } catch {
      return m;
    }
  });
}

/** A 5.5.1 `FORM` token as 7.0's media type. A format with no registered
 *  type keeps its name in a private subtype (`application/x-xyz`), which a
 *  downgrade reads back; octet-stream would say only "some bytes". */
export function mimeFormOf(form: string): string {
  const ext = form.trim().toLowerCase();
  if (ext.includes("/")) return form;
  return EXT_TO_MIME[ext] ?? (/^[a-z0-9]+$/.test(ext) ? `application/x-${ext}` : "application/octet-stream");
}

/** Re-level a moved line and everything beneath it. */
export function relevel(node: GedNode, level: number): void {
  node.level = level;
  for (const c of node.children) relevel(c, level + 1);
}

/** Set every line's level from its depth, records at 0. Lines the merge and
 *  normalize build are made at `level: 0` wherever they land; the serializer
 *  writes depth anyway, but code reading `node.level` in memory (`takesResn`,
 *  the 5.5.1 → 7.0 conversion) needs it true. One pass, O(lines). */
export function relevelRecords(records: readonly GedNode[]): void {
  for (const r of records) relevel(r, 0);
}

/**
 * Hang a media record's record-level `FORM` and `TITL` (the 5.5 shape) under
 * its `FILE`, where 5.5.1 and 7.0 keep them: the `FORM` under every `FILE`
 * without one, the `TITL` under the first. A line whose place is already
 * taken by an equal one is dropped as a copy; one that differs stays for the
 * user to settle. `form` reshapes a moved `FORM` value (7.0's media type).
 * Returns the lines moved or dropped, for the caller's report.
 */
export function hangMediaLinesUnderFile(obje: GedNode, form?: (value: string) => string, leaveLinks = false): GedNode[] {
  const files = childrenByTag(obje, "FILE");
  if (!files.length) return [];
  const same = (a?: string, b?: string) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
  const done: GedNode[] = [];
  const settle = (stray: GedNode, homes: GedNode[]) => {
    let placed = false;
    homes.forEach((file) => {
      if (firstChild(file, stray.tag)) return;
      const line = placed ? cloneNode(stray) : stray;
      relevel(line, file.level + 1);
      if (form && line.tag === "FORM" && line.value) line.value = form(line.value);
      // FORM leads a FILE's lines, TITL follows it.
      if (line.tag === "FORM") file.children.unshift(line);
      else file.children.splice(firstChild(file, "FORM") ? 1 : 0, 0, line);
      placed = true;
    });
    const value = form && stray.tag === "FORM" && stray.value ? form(stray.value) : stray.value;
    if (placed || homes.every((f) => same(firstChild(f, stray.tag)?.value, value))) {
      obje.children = obje.children.filter((c) => c !== stray);
      done.push(stray);
    }
  };
  for (const stray of childrenByTag(obje, "FORM")) settle(stray, files);
  // A web link typed as the title is not one (see linkTitlesOf): the health
  // check's own fix makes it a FILE, so its repair leaves it where it is.
  const links = leaveLinks ? linkTitlesOf(obje) : [];
  const titl = childrenByTag(obje, "TITL").find((t) => !links.includes(t));
  if (titl) settle(titl, [files[0]]);
  return done;
}

const foldValue = (v?: string) => (v ?? "").trim().toLowerCase();

/**
 * A media record's record-level `TITL` lines that hold a web link none of its
 * `FILE` lines does: a link typed where the title goes. It is the record's
 * data, not a second name for it — dropped with the misplaced title, the link
 * would be gone from the file.
 */
export function linkTitlesOf(obje: GedNode): GedNode[] {
  const held = new Set(childrenByTag(obje, "FILE").map((f) => foldValue(f.value)));
  return childrenByTag(obje, "TITL").filter(
    (t) => /^(?:https?:\/\/|www\.)\S+$/i.test((t.value ?? "").trim()) && !held.has(foldValue(t.value)),
  );
}

/**
 * Make each such link (see {@link linkTitlesOf}) a `FILE` of the record, with
 * the `FORM` a web page takes — after the files it already has, or where the
 * title stood when it has none. `mime` writes 7.0's media type. Returns the
 * title lines it replaced.
 */
export function linkTitlesToFiles(obje: GedNode, mime: boolean): GedNode[] {
  const links = linkTitlesOf(obje);
  const made = new Set<string>();
  for (const titl of links) {
    const url = titl.value!.trim();
    const at = obje.children.indexOf(titl);
    obje.children.splice(at, 1);
    if (made.has(foldValue(url))) continue; // the same link typed twice
    made.add(foldValue(url));
    const file: GedNode = {
      level: obje.level + 1, tag: "FILE", value: url,
      children: [{ level: obje.level + 2, tag: "FORM", value: fileFormOf(url, mime) ?? (mime ? "text/html" : "htm"), children: [] }],
    };
    let after = -1;
    obje.children.forEach((c, i) => { if (c.tag === "FILE") after = i; });
    obje.children.splice(after >= 0 ? after + 1 : at, 0, file);
  }
  return links;
}

/** Drop a media record's record-level `TITL` lines when its first `FILE` has
 *  a title of its own — the one the app shows, and the one the standard
 *  reads. Returns the lines dropped. */
export function dropTitleBesideFileTitle(obje: GedNode): GedNode[] {
  const file = firstChild(obje, "FILE");
  if (!file || !firstChild(file, "TITL")) return [];
  // Not a link the record holds nowhere else: that one becomes a FILE.
  const links = linkTitlesOf(obje);
  const dropped = childrenByTag(obje, "TITL").filter((t) => !links.includes(t));
  if (dropped.length) obje.children = obje.children.filter((c) => !dropped.includes(c));
  return dropped;
}
