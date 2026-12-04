import type { GedNode } from "../../gedcom/types";
import { mediaContainerOf, type MediaAddress } from "../../gedcom/media";
import { attachMediaPointer, createMediaRecord, findSharedMediaByFile } from "../../gedcom/edit";
import { cloneNode } from "../../gedcom/node";
import { type RecordPatch } from "../historyTypes";

/** One of a record's events, as a media address names it. */
export type EventAt = Pick<MediaAddress, "eventTag" | "eventIndex">;

/** The line a photo added at `at` hangs on: the event it names, else the record. */
export function eventOrRecord(raw: GedNode, at: EventAt | undefined): GedNode | undefined {
  return at ? mediaContainerOf(raw, { ...at, objeIndex: 0 }) : raw;
}

/**
 * The mutation that links a photo to a record in a file of shared top-level
 * `OBJE` records: reuse `existingXref` (or a record with the same file), else
 * create one in `version` (the target's) — recorded in `extraPatches` for
 * undo. The record is created only when the mutation runs, inside the commit:
 * created any earlier, a commit that bails out (no person on screen) would
 * leave it orphaned, with no undo step and no unsaved mark.
 *
 * `at` names one of the record's events to hang the photo on instead of the
 * record itself; an event that is no longer there gets nothing, and no record
 * is created for it.
 */
export function sharedMediaMutation(
  records: GedNode[],
  file: string,
  version: "5.5.1" | "7.0",
  existingXref: string | undefined,
  extraPatches: RecordPatch[],
  at?: EventAt,
): (raw: GedNode) => void {
  return (raw) => {
    const container = eventOrRecord(raw, at);
    if (!container) return;
    let objeXref = existingXref ?? findSharedMediaByFile(records, file)?.xref;
    if (!objeXref) {
      const rec = createMediaRecord(records, file, version);
      objeXref = rec.xref!;
      extraPatches.push({ type: "record", id: objeXref, before: null, after: cloneNode(rec) });
    }
    attachMediaPointer(container, objeXref);
  };
}
