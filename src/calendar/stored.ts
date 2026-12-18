import { rememberTarget, targetFileKey } from "../normalize/target";
import { clearCalendarPhotos } from "./photoStore";

/**
 * The family calendar's work, remembered per main file and recipient while the
 * reader keeps their workspace in the browser (Settings → "local browser
 * data"), as the website tool remembers its choices: the settings, the pictures
 * and the picked moments — a present put together over several evenings. A
 * picture of one's own (a file picked from the computer) is kept here only as
 * its id and name; the bytes live in `photoStore`. With that setting off
 * nothing is kept.
 */

const KEY = "gedmerge.calendar";
const PROGRESS_KEY = "gedmerge.calendar.progress";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function readAll(key = KEY): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const entryKey = (fileName: string, rootId: string, partnerId?: string) =>
  partnerId ? `${targetFileKey(fileName)} ${[rootId, partnerId].sort().join("+")}` : `${targetFileKey(fileName)} ${rootId}`;

/** The calendar kept for this file and recipient (or couple), as stored — the
 *  caller checks each field — or undefined. */
export function readSavedCalendar(fileName: string, rootId: string, partnerId?: string): Record<string, unknown> | undefined {
  const entry = readAll()[entryKey(fileName, rootId, partnerId)];
  return isRecord(entry) ? entry : undefined;
}

export function writeSavedCalendar(fileName: string, rootId: string, value: Record<string, unknown>, partnerId?: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(rememberTarget<unknown>(readAll(), entryKey(fileName, rootId, partnerId), value)));
  } catch {
    // Storage full or blocked: the work lasts for this visit.
  }
}

/** The ids of the own photos (`{ kind: "file", id }` items of the cover and the
 *  month pictures) that some kept calendar still shows. */
export function savedCalendarPhotoIds(): Set<string> {
  const ids = new Set<string>();
  for (const entry of Object.values(readAll())) {
    if (!isRecord(entry)) continue;
    const pictures = [entry.cover, ...(Array.isArray(entry.monthPictures) ? entry.monthPictures : [])];
    for (const pic of pictures) {
      if (!isRecord(pic) || !Array.isArray(pic.items)) continue;
      for (const it of pic.items) if (isRecord(it) && it.kind === "file" && typeof it.id === "string") ids.add(it.id);
    }
  }
  return ids;
}

/** Forget every calendar — the workspace is no longer kept. */
export function clearSavedCalendars(): void {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(PROGRESS_KEY);
  } catch {
    // Nothing to forget where nothing could be kept.
  }
}

/** Forget the calendars and their own photos: part of the workspace that
 *  "Clear cached data" and turning caching off both wipe. */
export async function clearCalendarStorage(): Promise<void> {
  clearSavedCalendars();
  await clearCalendarPhotos();
}

/** The calendar being made for a file: who it is for and the wizard page it
 *  was left on. Once begun, the Calendar opens on it whoever the charts are
 *  opened from — a look into Edit for a date must not lose the recipient. */
export interface CalendarProgress {
  rootId: string;
  partnerId?: string;
  step: number;
}

// Where the workspace is not kept in the browser, it lasts for the visit.
const sessionProgress = new Map<string, CalendarProgress>();

export function readCalendarProgress(fileName: string, kept: boolean): CalendarProgress | undefined {
  const key = targetFileKey(fileName);
  const session = sessionProgress.get(key);
  if (session || !kept) return session;
  const entry = readAll(PROGRESS_KEY)[key];
  if (!isRecord(entry) || typeof entry.rootId !== "string") return undefined;
  const step = entry.step;
  const partnerId = typeof entry.partnerId === "string" ? entry.partnerId : undefined;
  return { rootId: entry.rootId, ...(partnerId ? { partnerId } : null), step: typeof step === "number" && Number.isInteger(step) && step >= 0 ? step : 0 };
}

export function writeCalendarProgress(fileName: string, value: CalendarProgress, kept: boolean): void {
  const key = targetFileKey(fileName);
  sessionProgress.set(key, value);
  if (!kept) return;
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(rememberTarget<unknown>(readAll(PROGRESS_KEY), key, value)));
  } catch {
    // Storage full or blocked: the recipient lasts for this visit.
  }
}
