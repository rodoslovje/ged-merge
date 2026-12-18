import { zipFiles, type ZipFile } from "../publish/zip";
import { zipEntries, zipEntryBytes } from "../geo/zip";
import type { StoredPhoto } from "./photoStore";

/**
 * Portable `.zip` package of a family calendar in progress: `calendar.json`
 * (settings, recipient ids, cover/month choices and file manifest) plus the
 * raw bytes of every user-added photo under `photos/`. Lets a user save their
 * work to disk and resume it later, even after renaming the GEDCOM file or
 * switching browsers.
 */

const MANIFEST_PATH = "calendar.json";
const ARCHIVE_VERSION = 1;

interface ManifestFile {
  id: string;
  name: string;
  path: string;
  type: string;
}

interface ArchiveManifest {
  version: number;
  rootId?: string;
  partnerId?: string;
  work: Record<string, unknown>;
  files: ManifestFile[];
}

export interface CalendarArchiveData {
  rootId?: string;
  partnerId?: string;
  work: Record<string, unknown>;
  photos: Map<string, StoredPhoto>;
}

/** Safe file extension from a photo's original name, e.g. `.jpg`. */
function safeExt(name: string): string {
  const m = /\.[a-z0-9]{1,8}$/i.exec(name.trim());
  return m ? m[0].toLowerCase() : "";
}

/** Pack a calendar's state and its user-added photos into a `.zip` archive. */
export async function packCalendarArchive(data: CalendarArchiveData): Promise<Uint8Array<ArrayBuffer>> {
  const files: ManifestFile[] = [];
  const entries: ZipFile[] = [];
  for (const [id, { blob, name }] of data.photos) {
    const path = `photos/${id}${safeExt(name)}`;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    files.push({ id, name, path, type: blob.type || "" });
    entries.push({ name: path, data: bytes });
  }
  const manifest: ArchiveManifest = {
    version: ARCHIVE_VERSION,
    ...(data.rootId ? { rootId: data.rootId } : null),
    ...(data.partnerId ? { partnerId: data.partnerId } : null),
    work: data.work,
    files,
  };
  const json = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  return zipFiles([{ name: MANIFEST_PATH, data: json }, ...entries]);
}

// What an archive may inflate to: a photo straight off a camera is a few
// megabytes, a scan some tens. A crafted entry that inflates to gigabytes
// would take the tab — and the unsaved work in it — down.
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_PHOTO_BYTES = 100 * 1024 * 1024;
const MAX_PHOTOS_BYTES = 1024 * 1024 * 1024;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Read a saved calendar `.zip` back into its state and photos, or undefined if invalid. */
export async function unpackCalendarArchive(buffer: ArrayBuffer): Promise<CalendarArchiveData | undefined> {
  const entries = zipEntries(buffer);
  const manifestEntry = entries.find((e) => e.name === MANIFEST_PATH);
  if (!manifestEntry) return undefined;
  let parsed: unknown;
  try {
    const raw = new TextDecoder().decode(await zipEntryBytes(buffer, manifestEntry, MAX_MANIFEST_BYTES));
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.version !== ARCHIVE_VERSION || !isRecord(parsed.work)) return undefined;

  const byPath = new Map(entries.map((e) => [e.name, e]));
  const photos = new Map<string, StoredPhoto>();
  const rawFiles = Array.isArray(parsed.files) ? parsed.files : [];
  let budget = MAX_PHOTOS_BYTES;
  for (const item of rawFiles) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.name !== "string" || typeof item.path !== "string") continue;
    const entry = byPath.get(item.path);
    if (!entry) continue;
    try {
      const buf = await zipEntryBytes(buffer, entry, Math.min(MAX_PHOTO_BYTES, budget));
      budget -= buf.byteLength;
      const type = typeof item.type === "string" ? item.type : "";
      photos.set(item.id, { blob: new Blob([buf], { type }), name: item.name });
    } catch {
      // Skip a corrupted photo entry while still restoring the rest of the calendar.
    }
  }

  return {
    rootId: typeof parsed.rootId === "string" ? parsed.rootId : undefined,
    partnerId: typeof parsed.partnerId === "string" ? parsed.partnerId : undefined,
    work: parsed.work,
    photos,
  };
}
