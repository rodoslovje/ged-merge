import { decodeGedcom, type DecodeResult } from "./decode";
import { runSteps, type Steps } from "./steps";
import { isPointer, isPointerNode } from "./uri";
import type { GedNode, GedcomVersion, ParseResult, ParseWarning } from "./types";

// Leading whitespace is tolerated: 5.5.1 asks readers to accept an indented
// line, and some exporters indent by level. Without it every line of such a
// file was kept verbatim and the file read as empty.
// `s`: a value may hold U+2028/U+2029 (MyHeritage pastes them from web
// pages), which `.` would not match — the line read as unparsable, and each
// save wrapped the text in one more `CONT`.
const LINE_RE = /^\s*(\d+)\s+(?:(@[^@]+@)\s+)?([A-Za-z0-9_.]+)(?:\s(.*))?$/s;

/** A broken GEDCOM line rather than text that wrapped — a level with its
 *  tag lost (`1 `) or its spacing lost (`1SEX M`): kept as it is, never read
 *  into a value. Free text starting with a number ("6th Bt") goes on with a
 *  lowercase letter. */
const MANGLED_LINE_RE = /^\s*\d+(?:\s|$|@?[A-Z_][A-Z0-9_]*(?:@|\s|$))/;

/** The message of the error `parseGedcom` throws for bytes that are not a
 *  GEDCOM file at all. Only the message crosses the worker boundary, so the
 *  main thread recognises the case by it (and shows a translated line). */
export const NOT_GEDCOM = "not-gedcom";

/** Deeper than any real file nests (the deepest standard structure is about
 *  level 6; vendor extensions add a few): a line numbered past it is text. */
const MAX_LEVEL = 99;

/**
 * Parse raw GEDCOM bytes into a lossless line tree (`ParseResult`).
 *
 * Steps: decode bytes → split into lines → match each line → assemble the tree
 * by tracking a stack indexed by level → fold CONT/CONC into parent values.
 */
export function parseGedcom(buffer: ArrayBuffer, options?: ParseOptions): ParseResult {
  return parseGedcomText(decodeGedcom(buffer), options);
}

export interface ParseOptions {
  /**
   * Called each time the records before `settled` are final — no later line
   * can reach them — with the record list being built. A caller that wants
   * each record once and no more (comparing a second parse against a tree it
   * already holds) may replace a settled entry with a stub that keeps its
   * `tag` and `xref`, so the whole tree never exists at once. The `HEAD`
   * record must stay: the version is read from it at the end.
   */
  onSettled?: (records: GedNode[], settled: number) => void;
  /**
   * The file's text when it comes in parts: called each time the text in hand
   * is used up, for the part that follows it (undefined after the last). A
   * part holds whole lines, and the first one the header — so a file this app
   * serialized can be read without ever being one string (see
   * `serializeGedcomParts`).
   */
  more?: () => string | undefined;
}

/**
 * Parse GEDCOM text already decoded — by {@link parseGedcom}, or text this app
 * serialized itself (a worker handed the main file as text), which `charset`
 * and `bom` then describe as the file it came from.
 */
export function parseGedcomText(decoded: DecodeResult, options?: ParseOptions): ParseResult {
  return runSteps(parseGedcomSteps(decoded, options));
}

/** Text split into lines at a time by {@link parseGedcomSteps}, which yields
 *  between pieces: about 1 MB, some 40 000 lines. */
const CHUNK_CHARS = 1 << 20;

const EOL_RE = /\r\n?|\n/;

/**
 * The lines of `text` from `pos` up to the first line break at least
 * {@link CHUNK_CHARS} on, the position after that break, and whether any text
 * follows. Joined, the pieces are the lines `text.split(EOL_RE)` gives: a cut
 * falls just after a "\n", so a "\r\n" is never parted, and the empty line
 * the split leaves after a piece's last break is dropped (the text goes on).
 */
function nextLines(text: string, pos: number): [string[], number, boolean] {
  const nl = pos + CHUNK_CHARS < text.length ? text.indexOf("\n", pos + CHUNK_CHARS) : -1;
  if (nl < 0) return [text.slice(pos).split(EOL_RE), text.length, false];
  const lines = text.slice(pos, nl + 1).split(EOL_RE);
  lines.pop();
  return [lines, nl + 1, true];
}

/** {@link parseGedcomText} as a stepped pass (see `steps.ts`), yielding after
 *  every {@link CHUNK_CHARS} of text — what the main thread runs in slices. */
export function* parseGedcomSteps(decoded: DecodeResult, options?: ParseOptions): Steps<ParseResult> {
  const { charset, warnings: decodeWarnings, bom } = decoded;
  let text = decoded.text;
  const warnings: ParseWarning[] = [...decodeWarnings];

  // Remember the source's line-ending style and whether it ended with a newline
  // so the serializer can round-trip byte-faithfully (clean before/after diffs).
  // Classic-Mac CR-only endings (e.g. Reunion exports) must be recognised too,
  // otherwise their lines would be re-joined with LF on save.
  const eol = text.includes("\r\n") ? "\r\n" : text.includes("\r") && !text.includes("\n") ? "\r" : "\n";
  const finalNewline = /[\r\n]$/.test(text);
  // The at-sign escape depends on the version, and every line is decoded as
  // it is read — so the header's declaration is looked up first.
  const legacyAt = !/^7\./.test(declaredVersion(text) ?? "");

  // Split on any line ending (\r\n, lone \r, or \n) — directly, which avoids
  // allocating a full normalized copy of the text first, and a piece at a time
  // (nextLines): splitting a 95 MB file at once held the main thread ~0.5 s.
  let lines: string[] = [];
  let first = 0; // the line number of lines[0], from 0
  let pos = 0; // where the text not yet split starts
  let more = true;

  // The distinct line values read so far, each kept once (see `pooled`).
  const pool = new Map<string, string>();

  const roots: GedNode[] = [];
  // stack[level] holds the most recent node opened at that level.
  const stack: GedNode[] = [];

  // Some exporters (MyHeritage in particular) paste free text — census
  // transcriptions, newspaper excerpts — into a TEXT/NOTE value and forget to
  // re-encode the text's own embedded line breaks as CONT/CONC: the break
  // just becomes a bare physical line with no level/tag prefix, which isn't
  // valid GEDCOM syntax. `textBlob` tracks the node whose value is "in
  // progress" (its own line, or a CONT/CONC continuation of it), so a line
  // that fails to fit the tree for that reason gets folded back into the
  // value it clearly belongs to instead of being flagged and detached.
  // Cleared on any well-formed non-CONT/CONC line.
  let textBlob: GedNode | undefined;
  // The line just read when it carries text (not a pointer): where a stray
  // line goes when no NOTE/TEXT is in progress. MyHeritage leaves a raw line
  // break inside a DSCR value, Brother's Keeper inside a NAME; kept as a
  // verbatim line, it was written back out as a line no reader can parse.
  let lastText: GedNode | undefined;
  // Values with a line that doubles its at-signs: never written back bare.
  const atMixed = new WeakSet<GedNode>();
  /** Fold a line with no level or tag into the value it continues, decoding
   *  its at-signs the way a CONT line's are. */
  const fold = (target: GedNode, raw: string) => {
    const style = legacyAt ? atStyleOf(raw) : undefined;
    const text = legacyAt && raw.includes("@@") ? raw.replace(/@@/g, "@") : raw;
    target.value = (target.value ?? "") + "\n" + text;
    if (style === "doubled" || atMixed.has(target)) {
      atMixed.add(target);
      delete target.atBare;
    } else if (style === "bare" || target.atBare !== undefined) {
      target.atBare = target.value;
    }
  };

  for (let i = 0; ; i++) {
    if (i - first >= lines.length) {
      if (!more) {
        const next = options?.more?.();
        if (next === undefined) break;
        text = next;
        pos = 0;
      }
      if (i) yield;
      first = i;
      [lines, pos, more] = nextLines(text, pos);
      if (!lines.length) break;
    }
    const line = lines[i - first];
    if (line.trim() === "") continue;

    const m = LINE_RE.exec(line);
    if (!m) {
      if (textBlob) {
        fold(textBlob, line);
        continue;
      }
      if (lastText && !MANGLED_LINE_RE.test(line)) {
        fold(lastText, line);
        warnings.push({
          kind: "structure",
          message: `Line without a level or tag joined to the ${lastText.tag} line above it: ${truncate(line)}`,
          line: i + 1,
        });
        continue;
      }
      warnings.push({ kind: "syntax", message: `Unparsable line (kept verbatim): ${truncate(line)}`, line: i + 1 });
      // Keep the line losslessly: attach a verbatim node at the current point
      // in the stream (the deepest open node's children, or the root list), so
      // depth-first serialization re-emits it at exactly its original position.
      const raw: GedNode = { level: 0, tag: "", children: [], verbatim: line };
      // A bare level (`1 `: MyHeritage writes an event whose tag it lost) still
      // opens its level: the `2 _UID` / `2 RIN` below it are its own lines, and
      // hung on the event before it they gave that event two ids.
      const bare = /^\s*(\d+)\s*$/.exec(line);
      const bareLevel = bare ? Number(bare[1]) : -1;
      if (bareLevel > 0 && stack[bareLevel - 1]) {
        raw.level = bareLevel;
        stack[bareLevel - 1].children.push(raw);
        stack[bareLevel] = raw;
        stack.length = bareLevel + 1;
        textBlob = lastText = undefined;
        continue;
      }
      let parent: GedNode | undefined;
      for (let l = stack.length - 1; l >= 0 && !parent; l--) parent = stack[l];
      if (parent) parent.children.push(raw);
      else roots.push(raw);
      continue;
    }

    const level = Number(m[1]);
    const xref = m[2];
    const tag = internTag(m[3].toUpperCase());
    const spelling = m[3] !== tag ? m[3] : undefined;
    let value = m[4];
    // GEDCOM writes a literal at-sign as `@@` so text cannot read as a
    // pointer. 5.5.x doubles every one (`ana@@example.si`); 7.0 only a
    // leading one, and reads any later `@@` as two at-signs. Fold each back
    // by its version's rule; the serializer re-doubles by the same rule (see
    // `atEscapeFor`), so a valid file still round-trips byte-faithfully.
    // A 5.5.x file that writes its at-signs bare (`ana@example.si`, as many
    // exporters do) is remembered as such, so an untouched value saves the way
    // it was read (see `GedNode.atBare`).
    const atStyle = legacyAt && value !== undefined ? atStyleOf(value) : undefined;
    // Escaped text that decodes to a pointer's shape (`@@I1@`) is still text;
    // the node remembers it (see `GedNode.atText`).
    let atText = false;
    if (value !== undefined && value.includes("@@")) {
      const raw = value;
      value = legacyAt ? value.replace(/@@/g, "@") : value.startsWith("@@") ? value.slice(1) : value;
      atText = value !== raw && isPointer(value.trim());
    }

    // CONT (new line) and CONC (no separator) extend the parent's value.
    if (tag === "CONT" || tag === "CONC") {
      let parent: GedNode | undefined = stack[level - 1];
      // A continuation at the wrong level still continues the text above it.
      // Taken at its level, `1 NOTE first` / `1 CONT second` would append to
      // the INDI record's own (empty) value, and a `3 CONT` under a level-1
      // NOTE would find no parent at all; either way the text leaves the note.
      // It is misleveled when it misses the text being continued, or — with no
      // such text in progress — lands on a valueless line that is not the one
      // just above it. The serializer writes it back at its parent's level.
      const misleveled = !parent ||
        (textBlob ? parent !== textBlob : parent !== stack[stack.length - 1] && parent.value === undefined);
      if (misleveled) {
        let target = textBlob;
        for (let l = stack.length - 1; l >= 0 && !target; l--) {
          if (stack[l]?.value !== undefined) target = stack[l];
        }
        if (!target) {
          warnings.push({ kind: "structure", message: `${tag} with no parent`, line: i + 1 });
          continue;
        }
        warnings.push({
          kind: "structure",
          message: `${tag} at level ${level} does not fit the line above it; attached to the ${target.tag} line it continues.`,
          line: i + 1,
        });
        parent = target;
      }
      const sep = tag === "CONT" ? "\n" : "";
      const before = parent.value ?? "";
      parent.value = before + sep + (value ?? "");
      // Remember where a CONC broke the value, so saving an untouched record
      // reproduces the file's own wrapping instead of re-flowing it (see
      // `GedNode.conc`). CONT needs no note: it is the "\n" in the value, and
      // the serializer splits on that anyway. `of` is re-pointed at the value
      // as it grows, so it ends up being the finished string.
      if (tag === "CONC") {
        const at = parent.conc?.at ?? [];
        at.push(before.length);
        parent.conc = { at, of: parent.value };
      } else if (parent.conc) {
        // A CONT after a CONC grows the value the offsets were measured
        // against; re-point `of` or they would read as stale.
        parent.conc = { at: parent.conc.at, of: parent.value };
      }
      if (atStyle === "doubled" || atMixed.has(parent)) {
        atMixed.add(parent);
        delete parent.atBare;
      } else if (atStyle === "bare" || parent.atBare !== undefined) {
        parent.atBare = parent.value;
      }
      textBlob = parent;
      lastText = parent;
      continue;
    }

    // One string per distinct value (see `pooled`).
    if (value) value = pooled(pool, value);

    // Every node starts with the same five fields, absent ones undefined:
    // one hidden class for the whole tree keeps them in the object itself
    // rather than in a separately allocated property store (~100 MB on a
    // 6-million-line file). See `cloneNode`, which builds the same shape.
    const node: GedNode = { level, xref, tag, value, children: [] };
    if (spelling) node.spelling = spelling;
    if (value === "") node.spaced = true;
    if (atText) node.atText = value;
    if (atStyle === "bare") node.atBare = value;
    else if (atStyle === "doubled") atMixed.add(node);

    // Where the line opens in the level stack: its own level, unless it is
    // clamped to a shallower depth below.
    let depth = level;
    if (level === 0) {
      // A new record closes every one before it: the open-line stack and the
      // text being continued now point into this one.
      if (roots.length) {
        trimChildren(roots[roots.length - 1]);
        options?.onSettled?.(roots, roots.length);
      }
      roots.push(node);
    } else {
      // Past MAX_LEVEL there is no parent to have: the line is clamped like any
      // other level jump, so no file nests deeper than a tree walk can recurse.
      const parent = level > MAX_LEVEL ? undefined : stack[level - 1];
      // A raw line break inside a value leaves the next physical line looking
      // like a GEDCOM line when it starts with a number: `1945 Census of …`,
      // `3 sons and 2 daughters`, a phone number. A level no file reaches, or
      // a mixed-case word where the tag should be, says it is more of the text
      // above — fold it there rather than make a tag of it (or, with a huge
      // number, grow the level stack until the array length overflows).
      const textLike = level > MAX_LEVEL || (spelling !== undefined && /[a-z]/.test(spelling) && !tag.startsWith("_"));
      if (textLike && lastText && (!parent || parent === lastText)) {
        fold(lastText, line);
        warnings.push({
          kind: "structure",
          message: `Line that reads as text joined to the ${lastText.tag} line above it: ${truncate(line)}`,
          line: i + 1,
        });
        continue;
      }
      if (!parent) {
        // A line that happens to match the tag grammar (a digit, some words)
        // but doesn't fit the tree is almost always more of the same
        // unescaped free text, just coincidentally starting with a number —
        // fold it too, same as the no-match case above.
        if (textBlob) {
          fold(textBlob, line);
          continue;
        }
        // Clamp the level jump: attach to the deepest open node, so the line
        // stays inside the record it appeared in (serialization takes depth
        // from tree position, so it re-emits at the clamped level). Promoting
        // it to a root would silently move the data out of its record.
        let ancestor: GedNode | undefined;
        let at = Math.min(level, stack.length, MAX_LEVEL) - 1;
        for (; at >= 0 && !(ancestor = stack[at]); at--);
        warnings.push({
          kind: "structure",
          message: `Line at level ${level} has no parent at level ${level - 1}; ${
            ancestor ? `attached to the nearest containing ${ancestor.tag} line` : "kept as a top-level record"
          }.`,
          line: i + 1,
        });
        if (ancestor) ancestor.children.push(node);
        else roots.push(node); // nothing open at all — keep as a root rather than lose data
        // Open it at the depth it was given, not at its own level: a stack
        // indexed by a stray level of 38640123456789 cannot be allocated.
        depth = at + 1;
      } else {
        parent.children.push(node);
      }
    }

    stack[depth] = node;
    stack.length = depth + 1; // discard deeper, now-stale entries
    // A pointer (`1 NOTE @N1@`) holds no text to continue: folding the next
    // stray line into it would turn `3 DATE 1900` into note text.
    textBlob = (tag === "TEXT" || tag === "NOTE") && !isPointerNode(node) ? node : undefined;
    lastText = value && !isPointerNode(node) ? node : undefined;
  }

  // A photo, a zip, a .docx, an empty file: none of it is GEDCOM, yet every
  // line "parses" (kept verbatim) and the result is a tree with nobody in it —
  // which the app would load, show as an empty file and, with caching on,
  // restore at every boot. Refuse a file with neither a header nor a single
  // record, so the slot reports it instead.
  if (!roots.some((r) => r.tag === "HEAD" || r.tag === "TRLR" || r.tag === "INDI" || r.tag === "FAM" || r.xref)) {
    throw new Error(NOT_GEDCOM);
  }
  if (roots.length) {
    trimChildren(roots[roots.length - 1]);
    options?.onSettled?.(roots, roots.length);
  }
  const version = detectVersion(roots, warnings);
  return { version, charset, records: roots, warnings, eol, finalNewline, bom };
}

/** One string per distinct tag, shared by every node that carries it: a
 *  file repeats a few dozen tags millions of times, and each `toUpperCase()`
 *  would otherwise keep its own copy. */
const TAGS = new Map<string, string>();
function internTag(tag: string): string {
  const known = TAGS.get(tag);
  if (known !== undefined) return known;
  TAGS.set(tag, tag);
  return tag;
}

/**
 * The one string kept for `value` in this parse: the first line to carry it.
 *
 * A file says the same things over and over — a village's name on every
 * event there, a date on everyone christened that day, `M`, `Y`, a source's
 * pointer — and each line's value is otherwise a string of its own. Worse,
 * a value cut from the decoded text is a view into it, so a single one
 * surviving keeps the whole file's text alive behind the tree (two bytes a
 * character once it holds one letter outside Latin-1). Passing every value
 * through one map leaves a string per distinct value and, in V8, lets the
 * text go: on a 220 MB, 250k-person file the tree took ~300 MB less of a
 * 1.6 GB heap, at no cost in load time. The pool lives only as long as the
 * parse; the strings it handed out are immutable, so sharing them is unseen.
 */
function pooled(pool: Map<string, string>, value: string): string {
  const known = pool.get(value);
  if (known !== undefined) return known;
  pool.set(value, value);
  return value;
}

/**
 * Re-allocate a finished record's `children` arrays at their exact length.
 * An array grown by `push` keeps spare capacity (16 slots after the first
 * push), which across a 6-million-line file came to ~300 MB of empty slots.
 */
function trimChildren(node: GedNode): void {
  // Iterative: a malformed file can nest lines thousands deep, past the call
  // stack a recursive walk has.
  const todo = [node];
  for (let n = todo.pop(); n; n = todo.pop()) {
    if (!n.children.length) continue;
    n.children = n.children.slice();
    for (const child of n.children) todo.push(child);
  }
}

/**
 * How a 5.5.x line value spells its literal at-signs: `"doubled"` when any is
 * written `@@` (the spec's way), `"bare"` when some are single and none are
 * doubled, undefined when it has none — a pointer and an `@#D…@` calendar
 * escape are at-sign constructs, not literal at-signs.
 */
function atStyleOf(raw: string): "bare" | "doubled" | undefined {
  if (!raw.includes("@") || isPointer(raw)) return undefined;
  let bare = false;
  for (const run of raw.replace(/@#D[A-Z ]*@/g, "").match(/@+/g) ?? []) {
    if (run.length > 1) return "doubled";
    bare = true;
  }
  return bare ? "bare" : undefined;
}

/**
 * The `HEAD.GEDC.VERS` a file declares, read straight off the text before it
 * is parsed: the header opens the file, so its first stretch is enough. Any
 * level-2 line of the GEDC block may come first (`2 FORM` before `2 VERS`).
 */
export function declaredVersion(text: string): string | undefined {
  const head = text.slice(0, 1 << 16);
  const gedc = /(?:^|[\r\n])[^\S\r\n]*1[^\S\r\n]+GEDC[^\r\n]*((?:[\r\n]+[^\S\r\n]*[2-9][^\S\r\n][^\r\n]*)*)/i.exec(head);
  return gedc ? /[\r\n][^\S\r\n]*2[^\S\r\n]+VERS[^\S\r\n]+([^\r\n]*)/i.exec(gedc[1])?.[1]?.trim() : undefined;
}

function detectVersion(roots: GedNode[], warnings: ParseWarning[]): GedcomVersion {
  const head = roots.find((r) => r.tag === "HEAD");
  const gedc = head?.children.find((c) => c.tag === "GEDC");
  const vers = gedc?.children.find((c) => c.tag === "VERS")?.value?.trim();
  // 5.5.5 is a stricter revision of 5.5.1, so it reads as the same family.
  if (vers === "5.5.1" || vers === "5.5" || vers === "5.5.5") return "5.5.1";
  if (vers === "7.0" || vers?.startsWith("7.")) return "7.0";
  warnings.push({
    kind: "version",
    message: `Unrecognized GEDCOM version ${vers ?? "(missing)"}; treating as unknown.`,
  });
  return "unknown";
}

function truncate(s: string, n = 60): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}
