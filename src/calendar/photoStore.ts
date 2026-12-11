/**
 * Local IndexedDB store for user-added calendar photos ("Add your own photo").
 * `localStorage` cannot hold image bytes and `blob:` URLs die on reload, so
 * each added file is stored here under a stable id when workspace persistence
 * is on and re-hydrated into an object URL on the next visit.
 */

const DB_NAME = "gedmerge-calendar-photos";
const STORE_NAME = "photos";

export interface StoredPhoto {
  blob: Blob;
  name: string;
}

export function newPhotoId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putCalendarPhoto(id: string, blob: Blob, name: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({ blob, name } satisfies StoredPhoto, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // Storage blocked or full: photo still lasts for this visit.
  }
}

export async function getCalendarPhoto(id: string): Promise<StoredPhoto | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    const db = await openDb();
    const res = await new Promise<StoredPhoto | undefined>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        const v = req.result as Partial<StoredPhoto> | undefined;
        resolve(v && v.blob instanceof Blob && typeof v.name === "string" ? { blob: v.blob, name: v.name } : undefined);
      };
      req.onerror = () => resolve(undefined);
    });
    db.close();
    return res;
  } catch {
    return undefined;
  }
}

export async function clearCalendarPhotos(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // Nothing to clear where storage is unavailable.
  }
}
