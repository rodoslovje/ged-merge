import { buildDataset } from "../gedcom/builder";
import { parseGedcomText } from "../gedcom/parser";
import { downloadOptions, serializeGedcomParts } from "../gedcom/serialize";
import type { Dataset, GedNode } from "../gedcom/types";

/**
 * Keeping a worker's copy of the main file in step with the live one without
 * sending the whole file after every edit.
 *
 * A structured clone of the typed dataset cost ~11 s on a 500k-person file
 * (~7 s for the bare record forest), and re-serializing it ~1.5 s — per edit
 * pause. Every edit, though, already names the records it touched (its
 * `RecordPatch`es), so a copy that was in step at some edit version needs only
 * those records, plus the record order to place them by.
 */

/** Where a copy of the main stands: in step with the live one at `version`,
 *  within one run of the journal (see {@link ChangeJournal.reset}). */
export interface SyncMark {
  epoch: number;
  version: number;
}

/** Ids the journal holds at most before it forgets its oldest entries — a
 *  few whole-file passes on a large file. A mark older than what it still
 *  holds is answered `null`, which every caller already takes as "sync it
 *  all". */
const MAX_JOURNAL_IDS = 2_000_000;

/** Which main records changed since an edit version — fed by every edit
 *  version bump, reset when a main load restarts the edit version. */
export class ChangeJournal {
  /** In ascending version order: versions only grow within an epoch. */
  private entries: { version: number; ids: readonly string[] }[] = [];
  private ids = 0;
  /** A mark below this version can no longer be answered: a change no list
   *  names came at it, or the entries up to it were forgotten. */
  private floor = 0;
  private epoch = 0;

  constructor(private readonly maxIds = MAX_JOURNAL_IDS) {}

  /** Forget everything: a main load set the edit version back to 0. Marks
   *  taken before cannot be answered any more — the versions restart, and a
   *  load that fails leaves the old file open to be edited from version 1. */
  reset(): void {
    this.entries = [];
    this.ids = 0;
    this.floor = 0;
    this.epoch++;
  }

  /** The edit version moved to `version` by changing the records `ids` —
   *  or, with `null`, by changing what no list names (a save's rebuild). */
  record(version: number, ids: Iterable<string> | null): void {
    if (!ids) {
      // No mark before it can be answered any more, so nothing before it is
      // needed: a save empties the journal.
      this.entries = [];
      this.ids = 0;
      this.floor = version;
      return;
    }
    const list = [...ids];
    this.entries.push({ version, ids: list });
    this.ids += list.length;
    if (this.ids <= this.maxIds) return;
    let drop = 0;
    while (this.ids > this.maxIds && drop < this.entries.length - 1) {
      this.ids -= this.entries[drop].ids.length;
      this.floor = this.entries[drop].version;
      drop++;
    }
    this.entries = this.entries.slice(drop);
  }

  /** A mark for a copy that is in step with the live main at `version`. */
  mark(version: number): SyncMark {
    return { epoch: this.epoch, version };
  }

  /** The records changed after `mark`; null when that cannot be told — no
   *  mark, one from before a reset, or one older than what the journal still
   *  holds (a change no list names came after it). */
  since(mark: SyncMark | undefined): Set<string> | null {
    if (!mark || mark.epoch !== this.epoch || mark.version < this.floor) return null;
    // The first entry after the mark, found by halving: a copy a step behind
    // reads one entry, not the whole session's.
    let lo = 0;
    let hi = this.entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.entries[mid].version <= mark.version) lo = mid + 1;
      else hi = mid;
    }
    const out = new Set<string>();
    for (let i = lo; i < this.entries.length; i++) for (const id of this.entries[i].ids) out.add(id);
    return out;
  }
}

/** What the typed dataset holds besides its records — the part a worker
 *  cannot rebuild from them. */
export interface MainMeta {
  version: Dataset["version"];
  charset: Dataset["charset"];
  eol: string;
  finalNewline: boolean;
  bom?: boolean;
  warnings: Dataset["warnings"];
  chanCreaUsage: Dataset["chanCreaUsage"];
}

/** The whole main, for a worker that holds no copy (or a copy it lost). */
export interface MainSnapshot {
  meta: MainMeta;
  /** The records serialized — a third of the cost of cloning them — as UTF-8
   *  bytes, a few thousand records to a part. Never one string: a large
   *  file's whole text is hundreds of megabytes of script heap on each side
   *  of the boundary (two bytes a character), where a part's text is gone
   *  before the next is made and its bytes are handed over, not copied. */
  parts: Uint8Array[];
}

/** Changed records and the order to place them in. */
export interface RecordsPatch {
  meta: MainMeta;
  /** Every record's xref in file order; "" for a record without one. */
  order: string[];
  /** The changed records' xrefs (whether still present or not). */
  changed: string[];
  /** In file order: each record whose xref is in `changed`, and every record
   *  without an xref (the header and trailer — few, and never journaled). */
  nodes: GedNode[];
}

/** Below this many changed records a patch is always the cheaper send. */
const PATCH_FLOOR = 2000;

function metaOf(ds: Dataset): MainMeta {
  return {
    version: ds.version,
    charset: ds.charset,
    eol: ds.eol,
    finalNewline: ds.finalNewline,
    bom: ds.bom,
    warnings: ds.warnings,
    chanCreaUsage: ds.chanCreaUsage,
  };
}

export function mainSnapshot(ds: Dataset): MainSnapshot {
  // With the download's wrapping, so the file's own CONC breaks are written
  // back where they were and the copy saves to the same text.
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const text of serializeGedcomParts(ds.records, { ...downloadOptions(ds), eol: "\n", finalNewline: true, bom: false })) {
    parts.push(encoder.encode(text));
  }
  return { meta: metaOf(ds), parts };
}

/** What to hand over with a {@link MainSnapshot} posted to a worker. */
export function snapshotTransfer(snap: MainSnapshot): Transferable[] {
  return snap.parts.map((p) => p.buffer);
}

/**
 * The patch that brings a copy taken before the records in `changed` changed
 * up to `ds`. Undefined when a snapshot is the better buy: more than a fifth
 * of the file changed (a whole-file tool pass), and cloning that many records
 * costs more than serializing them all.
 */
export function recordsPatch(ds: Dataset, changed: ReadonlySet<string>): RecordsPatch | undefined {
  if (changed.size > PATCH_FLOOR && changed.size > ds.records.length / 5) return undefined;
  const order: string[] = new Array(ds.records.length);
  const nodes: GedNode[] = [];
  ds.records.forEach((r, i) => {
    const xref = r.xref ?? "";
    order[i] = xref;
    if (!xref || changed.has(xref)) nodes.push(r);
  });
  return { meta: metaOf(ds), order, changed: [...changed], nodes };
}

function buildWithMeta(records: GedNode[], meta: MainMeta): Dataset {
  const ds = buildDataset({ ...meta, records, warnings: [...meta.warnings] });
  // Both as the main thread has them: the usage is detected once at load and
  // kept, and the warnings are the file's own — not this rebuild's.
  ds.chanCreaUsage = meta.chanCreaUsage;
  ds.warnings = meta.warnings;
  return ds;
}

/** A worker's copy of the main from a {@link MainSnapshot}. */
export function datasetFromSnapshot(snap: MainSnapshot): Dataset {
  const decoder = new TextDecoder();
  let i = 0;
  const next = () => (i < snap.parts.length ? decoder.decode(snap.parts[i++]) : undefined);
  const { records } = parseGedcomText({ text: next() ?? "", charset: snap.meta.charset, warnings: [] }, { more: next });
  return buildWithMeta(records, snap.meta);
}

/**
 * Apply a {@link RecordsPatch} to a worker's copy, rebuilding its typed model.
 * Undefined when the copy is not the one the patch was made against (a record
 * it should keep is missing) — the caller then asks for a snapshot.
 */
export function applyRecordsPatch(ds: Dataset, patch: RecordsPatch): Dataset | undefined {
  const changed = new Set(patch.changed);
  const kept = new Map<string, GedNode>();
  for (const r of ds.records) {
    if (r.xref && !changed.has(r.xref)) kept.set(r.xref, r);
  }
  const records: GedNode[] = [];
  let k = 0;
  for (const xref of patch.order) {
    const node = !xref || changed.has(xref) ? patch.nodes[k++] : kept.get(xref);
    if (!node || (node.xref ?? "") !== xref) return undefined;
    records.push(node);
  }
  if (k !== patch.nodes.length) return undefined;
  return buildWithMeta(records, patch.meta);
}
