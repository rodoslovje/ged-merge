import { parseGedcom } from "../gedcom/parser";
import type { GedNode } from "../gedcom/types";

/**
 * What `normalizeDataset` changed, as edits a second parse of the same bytes
 * can replay — so the main thread need not normalize an incoming file the
 * worker has already normalized (seconds on an index-scale file).
 *
 * Diffed, not recorded: normalization is a dozen passes over a cloned record
 * forest, and comparing that forest with the one it was cloned from catches
 * every change any pass makes, including passes written later. The forest
 * keeps its order: a pass may drop whole records (an incoming file's research
 * notes), whose indices travel as `removed`, and the one that adds them (a 7.0
 * conversion moving inline media into records of their own) adds one block at
 * one place, which travels whole as `added`; so each edit names a record by
 * its index in the forest as parsed, and a node below it by a child-index path.
 *
 * Compact on purpose: against a main with another place style, nearly every
 * event of a large file changes, and a patch of a million small objects costs
 * as much to post and receive as the normalization it replaces. So the edits
 * are numbers in one `Int32Array` and the strings they write are one string
 * cut by a length table — both cheap to post — and only nodes the incoming
 * file did not have travel as objects.
 *
 * Ops, each `[op, record, depth, ...path, ...operands]` (paths in the
 * numbering the node's parent has once earlier ops ran):
 *  - `SCALARS mask` — the node's fields in `SCALAR_FIELDS` order whose bit is
 *    set take the next strings (length -1 = remove the field); bit 6 takes the
 *    next object as `conc`, bit 7 the next object as `upgradedFrom`.
 *  - `CHILDREN n e1…en` — the node's children become: `e ≥ 0` its old child at
 *    that index, `e < 0` the object `-e - 1`. Later ops then reach them.
 *  - `REPLACE obj keepXref` — the node (its level or xref changed) is
 *    replaced by the object; `keepXref` 1 keeps the node's own xref (see
 *    {@link applyNormPatch}).
 */
export interface NormPatch {
  /** Length of the record forest the edits address, as a guard. */
  count: number;
  ops: Int32Array;
  /** Length of each string the ops consume, in order; -1 for "remove". */
  lens: Int32Array;
  /** The strings, back to back. */
  text: string;
  /** Whole nodes (and CONC tables) that travel as objects. */
  objs: unknown[];
  /** Indices (ascending, in the forest as parsed) of the records the
   *  normalization dropped, removed once the edits ran. */
  removed?: Int32Array;
  /** Records the normalization added, inserted at `at` once the edits ran and
   *  the removed records are gone. */
  added?: { at: number; records: GedNode[] };
}

const OP_SCALARS = 1;
const OP_CHILDREN = 2;
const OP_REPLACE = 3;
const SCALAR_FIELDS = ["tag", "value", "spelling", "reshapedFrom", "verbatim", "atText"] as const;
const CONC_BIT = 1 << SCALAR_FIELDS.length;
const UPGRADED_BIT = CONC_BIT << 1;

class Writer {
  ops: number[] = [];
  lens: number[] = [];
  parts: string[] = [];
  objs: unknown[] = [];
  head(op: number, r: number, path: number[]): void {
    this.ops.push(op, r, path.length, ...path);
  }
  str(s: string | undefined): void {
    if (s === undefined) this.lens.push(-1);
    else {
      this.lens.push(s.length);
      this.parts.push(s);
    }
  }
  obj(o: unknown): number {
    this.objs.push(o);
    return this.objs.length - 1;
  }
}

/** The edits that turn `before` into `after` (see {@link NormPatch}).
 *  Undefined when `after` is not `before`, in order, less some records and
 *  plus at most one block of new ones — not expected of normalization; the
 *  caller then has no patch to offer. */
export function diffNormalized(before: GedNode[], after: GedNode[]): NormPatch | undefined {
  const differ = normDiffer(before, after);
  if (!differ) return undefined;
  before.forEach((record, r) => differ.next(record, r));
  return differ.finish();
}

/** A record's identity, all {@link normDiffer} needs to line the forests up. */
export type RecordHead = Pick<GedNode, "tag" | "xref">;

/**
 * {@link diffNormalized} fed one `before` record at a time, in order, so the
 * caller need not hold the whole `before` forest — it can stream it from a
 * second parse of the bytes (see `ParseOptions.onSettled`). `heads` is every
 * `before` record's tag and xref, known up front. Undefined when the forests
 * do not line up (see {@link diffNormalized}).
 */
export function normDiffer(
  heads: readonly RecordHead[],
  after: GedNode[],
): { next(record: GedNode, r: number): void; finish(): NormPatch } | undefined {
  const lined = alignForests(heads, after);
  if (!lined) return undefined;
  const { target, removed, added } = lined;
  const w = new Writer();
  const path: number[] = [];
  return {
    next: (record, r) => {
      const to = target[r];
      if (to) diffNode(record, to, r, path, w);
    },
    finish: () => ({
      count: heads.length,
      ops: Int32Array.from(w.ops),
      lens: Int32Array.from(w.lens),
      text: w.parts.join(""),
      objs: w.objs,
      ...(removed.length ? { removed: Int32Array.from(removed) } : {}),
      ...(added.records.length ? { added } : {}),
    }),
  };
}

/**
 * {@link diffNormalized} against the parse of `bytes` that `after` was
 * normalized from in place (`NormalizeOptions.inPlace`), parsing the bytes
 * again rather than keeping a copy: each record is compared as the parser
 * settles it and then dropped, so the "before" forest never exists whole.
 * `heads` is every record's tag and xref as built — `buildDataset` re-ids a
 * duplicate xref, and the parse here has not been built — taken before
 * normalizing.
 */
export function diffNormalizedFromBytes(bytes: ArrayBuffer, heads: readonly RecordHead[], after: GedNode[]): NormPatch | undefined {
  const differ = normDiffer(heads, after);
  if (!differ) return undefined;
  let next = 0;
  let lined = true;
  const { records } = parseGedcom(bytes, {
    onSettled(parsed, settled) {
      for (; next < settled; next++) {
        const record = parsed[next];
        if (next >= heads.length || heads[next].tag !== record.tag) lined = false;
        if (!lined) continue;
        record.xref = heads[next].xref;
        differ.next(record, next);
        if (record.tag !== "HEAD") parsed[next] = { level: 0, xref: record.xref, tag: record.tag, value: undefined, children: [] };
      }
    },
  });
  return lined && records.length === heads.length ? differ.finish() : undefined;
}

/**
 * Line `after` up with `before`: each `before` record's counterpart (`target`,
 * undefined for one dropped), the indices of the dropped ones, and the one
 * block of records `before` has none of. A dropped record is one whose xref
 * `after` lacks; an added one has an xref `before` lacks. Undefined when the
 * forests do not line up that way (reordered, or more than one added block).
 */
function alignForests(
  before: readonly RecordHead[],
  after: GedNode[],
): { target: (GedNode | undefined)[]; removed: number[]; added: { at: number; records: GedNode[] } } | undefined {
  // A record is known by its xref — a 7.0 conversion retags `NOTE @N1@` as
  // `SNOTE @N1@` — and one without (the header, the trailer) by its tag.
  const same = (a: RecordHead, b: RecordHead) => a.xref === b.xref && (a.xref !== undefined || a.tag === b.tag);
  const target: (GedNode | undefined)[] = new Array(before.length);
  // The common case — nothing dropped or added — needs no xref sets.
  if (before.length === after.length && before.every((r, i) => same(r, after[i]))) {
    for (let i = 0; i < after.length; i++) target[i] = after[i];
    return { target, removed: [], added: { at: after.length, records: [] } };
  }
  const old = new Set<string>();
  for (const r of before) if (r.xref) old.add(r.xref);
  const kept = new Set<string>();
  for (const r of after) if (r.xref) kept.add(r.xref);
  const removed: number[] = [];
  let at = -1;
  let addedEnd = -1;
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && same(before[i], after[j])) {
      target[i++] = after[j++];
    } else if (j < after.length && after[j].xref && !old.has(after[j].xref!)) {
      // New: allowed as one contiguous run of `after`.
      if (at < 0) at = j;
      else if (addedEnd !== j) return undefined;
      addedEnd = ++j;
    } else if (i < before.length && before[i].xref && !kept.has(before[i].xref!)) {
      removed.push(i++);
    } else {
      return undefined;
    }
  }
  return {
    target,
    removed,
    added: at < 0 ? { at: after.length, records: [] } : { at, records: after.slice(at, addedEnd) },
  };
}

/** Whether `b` can be reached from `a` by field and child edits. */
const sameShape = (a: GedNode, b: GedNode) => a.level === b.level && a.xref === b.xref;

function diffNode(a: GedNode, b: GedNode, r: number, path: number[], w: Writer): void {
  if (a === b) return;
  if (!sameShape(a, b)) {
    w.head(OP_REPLACE, r, path);
    w.ops.push(w.obj(b), a.xref === b.xref ? 1 : 0);
    return;
  }
  let mask = 0;
  SCALAR_FIELDS.forEach((k, i) => {
    if (a[k] !== b[k]) mask |= 1 << i;
  });
  if (!concEqual(a.conc, b.conc)) mask |= CONC_BIT;
  if (!upgradedEqual(a.upgradedFrom, b.upgradedFrom)) mask |= UPGRADED_BIT;
  if (mask) {
    w.head(OP_SCALARS, r, path);
    w.ops.push(mask);
    SCALAR_FIELDS.forEach((k, i) => {
      if (mask & (1 << i)) w.str(b[k]);
    });
    if (mask & CONC_BIT) w.ops.push(w.obj(b.conc ?? null));
    if (mask & UPGRADED_BIT) w.ops.push(w.obj(b.upgradedFrom ?? null));
  }
  // Align the children: each new child reuses the next old one of the same
  // tag and shape (normalization drops and appends lines, it never reorders
  // them), and is otherwise new. Ties are harmless — the recursion below makes
  // a reused child equal to its counterpart whatever it started as.
  const old = a.children;
  const next = b.children;
  const from: number[] = [];
  let k = 0;
  let aligned = old.length === next.length;
  for (const child of next) {
    let found = -1;
    for (let i = k; i < old.length; i++) {
      if (old[i].tag === child.tag && sameShape(old[i], child)) {
        found = i;
        break;
      }
    }
    if (found !== k) aligned = false;
    if (found >= 0) k = found + 1;
    from.push(found);
  }
  if (!aligned) {
    w.head(OP_CHILDREN, r, path);
    w.ops.push(next.length);
    next.forEach((child, j) => w.ops.push(from[j] >= 0 ? from[j] : -w.obj(child) - 1));
  }
  next.forEach((child, j) => {
    if (from[j] < 0) return;
    path.push(j);
    diffNode(old[from[j]], child, r, path, w);
    path.pop();
  });
}

function concEqual(a: GedNode["conc"], b: GedNode["conc"]): boolean {
  if (a === b) return true;
  if (!a || !b || a.of !== b.of || a.at.length !== b.at.length) return false;
  return a.at.every((v, i) => v === b.at[i]);
}

function upgradedEqual(a: GedNode["upgradedFrom"], b: GedNode["upgradedFrom"]): boolean {
  if (a === b) return true;
  return !!a && !!b && a.tag === b.tag && a.spelling === b.spelling && a.index === b.index && a.value === b.value;
}

/**
 * Replay a {@link NormPatch} onto a fresh parse of the same bytes, in place.
 * Returns false when the forest is not the one the patch was made against —
 * then the records may be half-patched and must be parsed again.
 *
 * A replaced record keeps the target's xref: the diff is taken after
 * `buildDataset` gave duplicate-xref records fresh ids, a parse not yet built
 * still holds the originals, and the build that follows renames them alike.
 */
export function applyNormPatch(records: GedNode[], patch: NormPatch): boolean {
  if (records.length !== patch.count) return false;
  const { ops, lens, text, objs } = patch;
  let at = 0; // next op
  let s = 0; // next length
  let pos = 0; // next string's start in `text`
  const nextStr = (): string | undefined => {
    const len = lens[s++];
    if (len < 0) return undefined;
    const out = text.slice(pos, pos + len);
    pos += len;
    return out;
  };
  while (at < ops.length) {
    const op = ops[at++];
    const r = ops[at++];
    const depth = ops[at++];
    let parent: GedNode | undefined;
    let node: GedNode | undefined = records[r];
    let last = -1;
    for (let d = 0; d < depth; d++) {
      parent = node;
      last = ops[at++];
      node = node?.children[last];
    }
    if (!node) return false;
    if (op === OP_SCALARS) {
      const mask = ops[at++];
      SCALAR_FIELDS.forEach((k, i) => {
        if (!(mask & (1 << i))) return;
        const v = nextStr();
        if (k === "tag") node.tag = v ?? "";
        else if (v === undefined) delete node[k];
        else node[k] = v;
      });
      if (mask & CONC_BIT) {
        const conc = objs[ops[at++]] as GedNode["conc"] | null;
        if (conc) node.conc = conc;
        else delete node.conc;
      }
      if (mask & UPGRADED_BIT) {
        const from = objs[ops[at++]] as GedNode["upgradedFrom"] | null;
        if (from) node.upgradedFrom = from;
        else delete node.upgradedFrom;
      }
    } else if (op === OP_CHILDREN) {
      const n = ops[at++];
      const old = node.children;
      const children: GedNode[] = [];
      for (let j = 0; j < n; j++) {
        const e = ops[at++];
        const child = e >= 0 ? old[e] : (objs[-e - 1] as GedNode);
        if (!child) return false;
        children.push(child);
      }
      node.children = children;
    } else if (op === OP_REPLACE) {
      const next = objs[ops[at++]] as GedNode;
      if (ops[at++]) {
        if (node.xref !== undefined) next.xref = node.xref;
        else delete next.xref;
      }
      if (parent) parent.children[last] = next;
      else records[r] = next;
    } else return false;
  }
  if (patch.removed?.length) {
    const drop = patch.removed;
    let d = 0;
    let out = 0;
    for (let r = 0; r < records.length; r++) {
      if (d < drop.length && drop[d] === r) {
        d++;
        continue;
      }
      records[out++] = records[r];
    }
    if (d !== drop.length) return false;
    records.length = out;
  }
  if (patch.added) {
    // Not a spread into `splice`: a file whose notes all became records adds
    // more of them than an engine takes as arguments.
    const tail = records.splice(patch.added.at);
    for (const rec of patch.added.records) records.push(rec);
    for (const rec of tail) records.push(rec);
  }
  return true;
}
