import { targetFileKey } from "../normalize/target";
import type { StoredPhoto } from "./photoStore";

/**
 * The calendar's work for this visit, whether or not the workspace is kept in
 * the browser. The Calendar is one chart among several and unmounts when the
 * reader switches to another; without this a look at the fan chart came back
 * to an empty calendar with its photos gone. Like the open file, it lasts
 * until the page is closed or reloaded.
 */

const sessionWork = new Map<string, Record<string, unknown>>();

const workKey = (fileName: string, rootId: string, partnerId?: string) =>
  `${targetFileKey(fileName)} ${partnerId ? [rootId, partnerId].sort().join("+") : rootId}`;

/** The work kept this visit for a file and recipient (or couple). */
export function readSessionCalendar(fileName: string, rootId: string, partnerId?: string): Record<string, unknown> | undefined {
  return sessionWork.get(workKey(fileName, rootId, partnerId));
}

export function writeSessionCalendar(fileName: string, rootId: string, value: Record<string, unknown>, partnerId?: string): void {
  sessionWork.set(workKey(fileName, rootId, partnerId), value);
}

/** The bytes of every photo picked or loaded this visit, by photo id: the
 *  saved work names them by id, and IndexedDB keeps them only while the
 *  workspace is kept. */
export const sessionPhotos = new Map<string, StoredPhoto>();
