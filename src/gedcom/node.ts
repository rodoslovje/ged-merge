import type { GedNode } from "./types";

/**
 * Canonical helpers for navigating and mutating the raw GedNode line tree.
 *
 * Before this module existed the codebase re-implemented `children.find(c =>
 * c.tag === "X")` (and its `.filter` / `.value` / find-or-create variants)
 * hundreds of times, so tag-matching and undefined-safety were re-decided ad
 * hoc. Route all direct-child access through here instead.
 *
 * Tags are matched **exactly** (case-sensitive). GEDCOM tags are uppercase by
 * spec and the parser preserves them verbatim, so this mirrors the existing
 * behaviour — it does not fold case. A `tag` argument may be a single tag or a
 * list, in which case any listed tag matches.
 */

function matches(node: GedNode, tag: string | readonly string[]): boolean {
  return typeof tag === "string" ? node.tag === tag : tag.includes(node.tag);
}

/** First direct child with the given tag (or any of the given tags), if any. */
export function firstChild(node: GedNode, tag: string | readonly string[]): GedNode | undefined {
  return node.children.find((c) => matches(c, tag));
}

/** All direct children with the given tag (or any of the given tags), in order. */
export function childrenByTag(node: GedNode, tag: string | readonly string[]): GedNode[] {
  return node.children.filter((c) => matches(c, tag));
}

/** Whether the node has a direct child with the given tag (or any of them). */
export function hasChild(node: GedNode, tag: string | readonly string[]): boolean {
  return node.children.some((c) => matches(c, tag));
}

/** Raw `value` of the first matching direct child (untrimmed), or undefined. */
export function childValue(node: GedNode, tag: string | readonly string[]): string | undefined {
  return firstChild(node, tag)?.value;
}

/**
 * Trimmed, non-empty `value` of the first matching direct child, or undefined.
 * (An all-whitespace or missing value collapses to undefined.)
 */
export function childText(node: GedNode, tag: string | readonly string[]): string | undefined {
  const v = firstChild(node, tag)?.value?.trim();
  return v || undefined;
}

/**
 * Walk a chain of tags from `node`, taking the first matching child at each
 * step, e.g. `findByPath(indi, ["BIRT", "DATE"])`. Returns undefined if any
 * step is missing.
 */
export function findByPath(node: GedNode, path: readonly string[]): GedNode | undefined {
  let cur: GedNode | undefined = node;
  for (const tag of path) {
    if (!cur) return undefined;
    cur = firstChild(cur, tag);
  }
  return cur;
}

/**
 * Find the first direct child with `tag`, or create and append one. When it
 * already exists it is returned untouched (its value is *not* overwritten);
 * pass `value` only to set it on a freshly-created node.
 */
export function upsertChild(parent: GedNode, tag: string, value?: string): GedNode {
  const existing = firstChild(parent, tag);
  if (existing) return existing;
  const child: GedNode = { level: parent.level + 1, tag, children: [] };
  if (value !== undefined) child.value = value;
  parent.children.push(child);
  return child;
}

/** Remove every direct child with the given tag (or any of them). Returns the count removed. */
export function removeChildren(node: GedNode, tag: string | readonly string[]): number {
  let removed = 0;
  node.children = node.children.filter((c) => {
    if (matches(c, tag)) {
      removed++;
      return false;
    }
    return true;
  });
  return removed;
}

/** Deep-clone a GedNode tree. All string fields are primitives so no reference aliasing occurs. */
export function cloneNode(n: GedNode): GedNode {
  // The parser's node shape (see `parseGedcomSteps`), so a clone stays as
  // compact as the tree it was taken from.
  const c: GedNode = { level: n.level, xref: n.xref, tag: n.tag, value: n.value, children: n.children.map(cloneNode) };
  if (n.verbatim !== undefined) c.verbatim = n.verbatim;
  if (n.spelling !== undefined) c.spelling = n.spelling;
  if (n.spaced) c.spaced = true;
  if (n.atBare !== undefined) c.atBare = n.atBare;
  if (n.atText !== undefined) c.atText = n.atText;
  // The audit marker must survive cloning: the merge applies decisions to a
  // clone of the (possibly edit-marked) main, and undo/redo snapshots must
  // restore the exact marker state their side of the patch had.
  if (n.auditStamp !== undefined) c.auditStamp = n.auditStamp;
  // A converted line still knows the vendor line it was, for the way back.
  if (n.upgradedFrom !== undefined) c.upgradedFrom = { ...n.upgradedFrom };
  // The source's own CONC positions travel with the value they describe, so a
  // record restored by undo still saves on the lines it arrived on.
  if (n.conc !== undefined) c.conc = { at: [...n.conc.at], of: n.conc.of };
  return c;
}

/** Whether a {@link cloneNode} of `a` would equal one of `b` in every field the
 *  clone keeps — the question an undo snapshot asks ("did this record change at
 *  all?"), answered without cloning or serializing either tree. */
export function sameClone(a: GedNode, b: GedNode): boolean {
  if (
    a.level !== b.level || a.xref !== b.xref || a.tag !== b.tag || a.value !== b.value ||
    a.verbatim !== b.verbatim || a.spelling !== b.spelling || !!a.spaced !== !!b.spaced ||
    a.atBare !== b.atBare || a.atText !== b.atText || a.auditStamp !== b.auditStamp ||
    a.children.length !== b.children.length
  ) return false;
  if ((a.upgradedFrom || b.upgradedFrom) && JSON.stringify(a.upgradedFrom) !== JSON.stringify(b.upgradedFrom)) return false;
  if ((a.conc || b.conc) && JSON.stringify(a.conc) !== JSON.stringify(b.conc)) return false;
  for (let i = 0; i < a.children.length; i++) if (!sameClone(a.children[i], b.children[i])) return false;
  return true;
}

/** Structural equality for node trees — more robust than comparing serialized
 * forms, and the way "is this record back to how it was?" is asked. */
export function nodesEqual(a: GedNode, b: GedNode): boolean {
  return (
    a.tag === b.tag &&
    a.value === b.value &&
    a.xref === b.xref &&
    a.children.length === b.children.length &&
    a.children.every((c, i) => nodesEqual(c, b.children[i]))
  );
}

/** Small stable fingerprint of a node tree (djb2 over its serialized form) —
 * cheap change detection (e.g. "was this record edited since?"), not
 * cryptographic. Two structurally equal trees always fingerprint the same. */
export function nodeFingerprint(n: GedNode): string {
  const s = JSON.stringify(n, ["level", "tag", "xref", "value", "children"]);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Qualifiers of a family-link line that hold one value: the pedigree
 *  (`PEDI`), the link's status (`STAT`), and the vendor father/mother
 *  relation (`_FREL`/`_MREL`). */
const LINK_QUALIFIERS: ReadonlySet<string> = new Set(["PEDI", "STAT", "_FREL", "_MREL"]);

/**
 * Copy `from`'s subordinate lines onto `into` — for two pointer lines of one
 * link becoming one line (`2 PEDI adopted`, `2 _FREL Natural` must not be lost
 * with the line that carried them). A line `into` already holds identically is
 * skipped, and so is a one-value qualifier `into` already carries: the kept
 * line's own word stands. Levels are re-based onto `into`.
 */
export function mergeSubLines(into: GedNode, from: GedNode): void {
  const relevel = (n: GedNode, level: number): GedNode => ({ ...n, level, children: n.children.map((c) => relevel(c, level + 1)) });
  const have = new Set(into.children.map(nodeFingerprint));
  for (const line of from.children) {
    const clone = relevel(cloneNode(line), into.level + 1);
    if (have.has(nodeFingerprint(clone))) continue;
    if (LINK_QUALIFIERS.has(line.tag) && into.children.some((c) => c.tag === line.tag)) continue;
    into.children.push(clone);
    have.add(nodeFingerprint(clone));
  }
}

/**
 * Look records up by xref, for a caller that may ask once or a hundred
 * thousand times: the first few lookups scan the list, as a single one always
 * did, and after that an index is built once. A scan per lookup in a loop over
 * a whole-file pass's patches is quadratic — minutes on a large file.
 */
export function recordLookup(records: readonly GedNode[]): (xref: string) => GedNode | undefined {
  let index: Map<string, GedNode> | undefined;
  let scans = 0;
  return (xref) => {
    if (!index) {
      if (scans++ < 4) return records.find((r) => r.xref === xref);
      index = new Map();
      for (const r of records) if (r.xref && !index.has(r.xref)) index.set(r.xref, r);
    }
    return index.get(xref);
  };
}
