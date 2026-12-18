// IndexedDB-backed workspace persistence.
//
// Caches the loaded main/compare GEDCOM files and the pending *merge* session
// (decisions, import-branch selections, home person) so a reload restores the
// workspace instead of dropping back to the landing page. Mirrors the
// handle-persistence pattern in MediaFolderContext: its own DB, best-effort,
// and every operation swallows errors (a storage failure must never break the
// app — it just means nothing was cached).
//
// Stored data needs NO browser permission — it is same-origin IndexedDB. The
// only data at rest here is GEDCOM text the user already loaded locally.
//
// Scope note: in-progress *edit-mode* mutations and the undo/redo stack are
// deliberately NOT persisted. Edits are applied in place and restoring them
// correctly would require replaying patches through EditView; the existing
// beforeunload warning already guards accidental edit loss. The merge session
// restores cleanly because decisions are keyed by stable GEDCOM xrefs and are
// not baked into the dataset until save, so a re-parse reproduces identical keys.

import type { CandidateDecision } from "../review/types";
import type { GedNode } from "../gedcom/types";
import type { UndoEntry } from "../edit-state/useUndoRedo";
import type { SharedRecordSnapshot } from "../edit-state/useDirtyTracking";

const DB_NAME = "gedmerge-session";
const DB_VERSION = 1;
const FILES_STORE = "files"; // keyed "main" | "compare"
const SESSION_STORE = "session"; // keyed "current"

/**
 * Version of the *shapes* persisted in the session store (`DB_VERSION` only
 * covers the store layout). `StoredSession` embeds `CandidateDecision`,
 * `UndoEntry` and dirty-tracking snapshots whose types evolve with the app;
 * hydrating a stale shape after a deploy could throw during startup. Bump
 * this whenever any of those persisted types changes incompatibly — an older
 * session is then discarded on load instead of hydrated (the cached files
 * themselves are plain blobs and always survive). Sessions written before
 * this field existed carry the version-1 shapes, so absence reads as 1.
 *
 * Schema 2: the "master" vocabulary became "main" — the files-store key and
 * the persisted `mainFileName` / field-choice values all renamed.
 * Schema 3: the edit state's large parts moved to keys of their own.
 */
const SESSION_SCHEMA = 3;
/** Schemas this version still reads. Schema 3 keeps the heavy parts of the
 *  edit state under keys of their own (see {@link EditStateWrite}); a schema-2
 *  session carries them inline and still restores. An older app reading a
 *  schema-3 session discards it, as it would any shape it does not know. */
const READABLE_SCHEMAS = new Set([2, 3]);

/** Files-store key used before the master→main rename; read as a fallback so
 *  cached files written by older app versions still restore. */
const LEGACY_MAIN_KEY = "master";

type FileRole = "main" | "compare";
const SESSION_KEY = "current";

/** A cached loaded file, kept as a Blob so the exact bytes (and charset) round-trip. */
export interface StoredFile {
  fileName: string;
  blob: Blob;
  /** Compare slot only: the file was a table — a CSV or a spreadsheet workbook
   *  — rather than a GEDCOM, so it reloads through the table importer. Named
   *  from the days when a CSV was the only one; the stored key stays as it is,
   *  since renaming it would strand every cached workspace. */
  isCsv?: boolean;
  savedAt: number;
  /** SHA-256 of the file's bytes *as originally loaded from disk* — fixed at
   *  first load and carried through unchanged by later cache writes (which may
   *  re-serialize an edited dataset into `blob`). Lets a restore detect that
   *  the on-disk file itself has since changed, as opposed to in-app edits. */
  originalHash?: string;
  /** Chrome/Edge only: a live handle to the source file, so a restore can
   *  silently re-read it and compare against `originalHash`. Structured-clone
   *  friendly, same technique as the media-folder directory handle. */
  handle?: FileSystemFileHandle;
}

/** Unsaved Edit-mode state, present only once the dataset has actually been
 *  edited. The cached main file then holds the *edited* serialization, so the
 *  re-parsed dataset is post-edit; diffing it against these pre-edit snapshots
 *  reproduces the change report and pending counts. `GedNode`/`UndoEntry` trees
 *  are structured-cloneable, so they round-trip through IndexedDB as-is. */
export interface StoredEditState {
  loadedPersonIds: string[];
  loadedFamilyIds: string[];
  changedPersonIds: string[];
  changedFamilyIds: string[];
  /** Standalone shared-record (SOUR/OBJE) edits; absent in pre-existing caches. */
  changedRecordIds?: string[];
  personSnapshots: [string, GedNode][];
  familySnapshots: [string, GedNode][];
  /** Shared-record (SOUR/OBJE) snapshots; absent in pre-existing caches. */
  recordSnapshots?: [string, SharedRecordSnapshot][];
  /** Per-record counts of applied substantive (non-mechanical) edit steps —
   *  which dirty records get a CHAN/`_UPD` refresh on save; absent in
   *  pre-existing caches (then every changed record counts as substantive). */
  substantiveIds?: [string, number][];
  sortEligiblePersonIds: string[];
  /** The unified undo/redo history (edit + merge + import entries). */
  undo: UndoEntry[];
  redo: UndoEntry[];
}

/** The pending merge session, co-persisted with the main it belongs to. */
export interface StoredSession {
  /** {@link SESSION_SCHEMA} at write time; stamped by `saveSession`. */
  schema?: number;
  mainFileName: string;
  compareFileName?: string;
  /** `Array.from(decisions)` — Maps don't survive JSON but the entry array does. */
  decisions: [string, CandidateDecision][];
  importBranches: string[];
  /** The merge's scope (see `WorkspaceState.mergeScope`); absent = people. */
  mergeScope?: "people" | "file";
  /** Rejected within-file duplicate pairs (Tools tab), keyed by
   *  `duplicatePairKey(...)`. Restored only if `mainFileName` still matches the
   *  freshly-parsed main — see the restore site in App.tsx. */
  rejectedDuplicates?: string[];
  startId?: string;
  /** Present only when the dataset has unsaved edits; see {@link StoredEditState}. */
  editState?: StoredEditState;
  savedAt: number;
}

type HeavyEditKeys = "loadedPersonIds" | "loadedFamilyIds" | "personSnapshots" | "familySnapshots" | "recordSnapshots" | "undo" | "redo";

/**
 * The edit state to write, its large parts each with a token that says
 * whether it changed since the last write. They used to be rewritten whole
 * after every edit: on a large file, the ids of every record loaded (which
 * change only on a load or a save), a pre-edit copy of every record edited,
 * and the whole undo history — all structured-cloned on the main thread each
 * time. Now each part, and each undo step, sits under a key of its own and is
 * written only when it is new; the session names the keys.
 */
export interface EditStateWrite {
  rest: Omit<StoredEditState, HeavyEditKeys>;
  /** `token` changes (by identity) whenever the loaded ids do. */
  baseline: { token: unknown; read: () => Pick<StoredEditState, "loadedPersonIds" | "loadedFamilyIds"> };
  /** `token` changes whenever any snapshot does. */
  snapshots: { token: unknown; read: () => Pick<StoredEditState, "personSnapshots" | "familySnapshots" | "recordSnapshots"> };
  /** Steps never change once pushed: each is written once. */
  undo: UndoEntry[];
  redo: UndoEntry[];
}

/** How a schema-3 session names the parts its edit state keeps apart. */
interface EditPartKeys {
  baseline: string;
  snapshots: string;
  undo: string[];
  redo: string[];
}

/** Keys of the parts, in the session store beside the session itself. */
const PART_PREFIX = "part:";
const partRange = () => IDBKeyRange.bound(PART_PREFIX, PART_PREFIX + "\uffff");

/** What the session store holds of the parts, as this tab last wrote them;
 *  null when that is not known (nothing written yet this page, or a write
 *  failed), and the next write then starts the parts over. */
let partsWritten: {
  baselineToken?: unknown;
  baselineKey?: string;
  snapshotsToken?: unknown;
  snapshotsKey?: string;
  entryKeys: WeakMap<UndoEntry, string>;
  /** Every part key in the store, with the step it holds (if one). */
  live: Map<string, UndoEntry | undefined>;
} | null = null;
let partSeq = 0;

// ── One tab owns the cache ──────────────────────────────────────────────────
//
// The cache has one main and one session. Two tabs writing to it mixed them: a
// decision clicked in one tab stored that tab's session beside the other tab's
// edited main, and a reload restored a file with change tracking that did not
// describe it. So the first tab to ask holds a Web Lock for as long as it
// lives, and any other tab neither restores from the cache nor writes to it.

const CACHE_LOCK = "gedmerge-workspace";
/** How long a tab waits for the lock. A reload asks for it while the page it
 *  replaces may still be letting go; another live tab never lets go. */
const CACHE_LOCK_WAIT_MS = 500;

/** False once another tab turned out to own the cache: every write below is
 *  then a no-op. Clearing stays possible — that is the user's own request. */
let writable = true;

/**
 * Claim the workspace cache for this tab. True when it is ours (or the browser
 * has no Web Locks, where nothing changes); false when another tab holds it.
 */
export function claimCache(): Promise<boolean> {
  // Asked once per tab: a second request would wait on this tab's own lock.
  claim ??= requestCacheLock();
  return claim;
}
let claim: Promise<boolean> | undefined;

function requestCacheLock(): Promise<boolean> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(), CACHE_LOCK_WAIT_MS);
    locks
      .request(CACHE_LOCK, { signal: waiting.signal }, () => {
        clearTimeout(timer);
        resolve(true);
        return new Promise<void>(() => {}); // held until the tab goes
      })
      .catch((err: unknown) => {
        clearTimeout(timer);
        // Only a wait that ran out means another tab; a browser refusing the
        // API outright (an opaque origin) leaves the cache as it always was.
        const taken = (err as { name?: string } | null)?.name === "AbortError";
        if (taken) writable = false;
        resolve(!taken);
      });
  });
}

let dbPromise: Promise<IDBDatabase | null> | undefined;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      // A *synchronous* throw (SecurityError in a sandboxed or opaque-origin
      // page, some privacy modes) would otherwise reject dbPromise for good:
      // every later operation would fail unhandled instead of falling back.
      dbPromise = undefined;
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILES_STORE)) db.createObjectStore(FILES_STORE);
      if (!db.objectStoreNames.contains(SESSION_STORE)) db.createObjectStore(SESSION_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      // A connection the browser closed (storage pressure, cleared site data)
      // or that another tab's upgrade needs out of the way is dead for good:
      // forget it, so the next operation opens a new one instead of failing
      // on this one until the page is reloaded.
      const forget = () => { dbPromise = undefined; };
      db.onclose = forget;
      db.onversionchange = () => { db.close(); forget(); };
      resolve(db);
    };
    req.onerror = () => {
      // Don't cache a transient open failure (a briefly locked profile at
      // boot) as "no persistence forever" — the next operation retries.
      dbPromise = undefined;
      resolve(null);
    };
  });
  return dbPromise;
}

/** Run `fn` against the shared connection; never throws (returns `fallback`). */
async function withDb<T>(fn: (db: IDBDatabase) => Promise<T>, fallback: T): Promise<T> {
  const db = await openDb();
  if (!db) return fallback;
  return fn(db);
}

function idbGet<T>(db: IDBDatabase, store: string, key: string): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const req = db.transaction(store, "readonly").objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

function idbPut(db: IDBDatabase, store: string, key: string, value: unknown): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      // A write refused at commit (quota) aborts with no error event of its
      // own; unhandled, the promise never settled and its caller hung.
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function idbDelete(db: IDBDatabase, store: string, key: string | IDBKeyRange): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      // A write refused at commit (quota) aborts with no error event of its
      // own; unhandled, the promise never settled and its caller hung.
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Read the whole cached workspace in one shot for startup hydration. */
export function loadWorkspace(): Promise<{
  main?: StoredFile;
  compare?: StoredFile;
  session?: StoredSession;
}> {
  return withDb<{ main?: StoredFile; compare?: StoredFile; session?: StoredSession }>(async (db) => {
    const [mainNew, mainLegacy, compare, session] = await Promise.all([
      idbGet<StoredFile>(db, FILES_STORE, "main"),
      idbGet<StoredFile>(db, FILES_STORE, LEGACY_MAIN_KEY),
      idbGet<StoredFile>(db, FILES_STORE, "compare"),
      idbGet<StoredSession>(db, SESSION_STORE, SESSION_KEY),
    ]);
    const main = mainNew ?? mainLegacy;
    // A session written by an incompatible app version is discarded rather
    // than hydrated into the wrong shapes; the cached files still restore.
    const compatible = session && READABLE_SCHEMAS.has(session.schema ?? 1) ? session : undefined;
    // What the store holds is read, not trusted: the next write starts over.
    partsWritten = null;
    if (compatible?.editState) {
      const parts = (compatible.editState as unknown as { parts?: EditPartKeys }).parts;
      if (parts) compatible.editState = await readEditParts(db, compatible.editState, parts);
    }
    return { main, compare, session: compatible };
  }, {});
}

export function saveFile(role: FileRole, file: StoredFile): Promise<void> {
  if (!writable) return Promise.resolve();
  return withDb((db) => idbPut(db, FILES_STORE, role, file), undefined);
}

export function deleteFile(role: FileRole): Promise<void> {
  if (!writable) return Promise.resolve();
  return withDb(async (db) => {
    await idbDelete(db, FILES_STORE, role);
    if (role === "main") await idbDelete(db, FILES_STORE, LEGACY_MAIN_KEY);
  }, undefined);
}

export function saveSession(session: StoredSession): Promise<void> {
  if (!writable) return Promise.resolve();
  return withDb(
    (db) => idbPut(db, SESSION_STORE, SESSION_KEY, { ...session, schema: SESSION_SCHEMA }),
    undefined,
  );
}

/** A schema-3 edit state put back together from its parts; undefined when one
 *  is missing — the edits are still in the cached main, only their tracking
 *  (the save's change report, the undo history) is lost. */
async function readEditParts(db: IDBDatabase, stored: StoredEditState, parts: EditPartKeys): Promise<StoredEditState | undefined> {
  const keys = [parts.baseline, parts.snapshots, ...parts.undo, ...parts.redo];
  const values = await new Promise<unknown[] | undefined>((resolve) => {
    try {
      const store = db.transaction(SESSION_STORE, "readonly").objectStore(SESSION_STORE);
      const out: unknown[] = new Array(keys.length);
      let left = keys.length;
      if (!left) return resolve(out);
      keys.forEach((key, i) => {
        const req = store.get(key);
        req.onsuccess = () => {
          out[i] = req.result;
          if (--left === 0) resolve(out);
        };
        req.onerror = () => resolve(undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
  if (!values || values.some((v) => v === undefined)) return undefined;
  const [baseline, snapshots, ...steps] = values as [
    Pick<StoredEditState, "loadedPersonIds" | "loadedFamilyIds">,
    Pick<StoredEditState, "personSnapshots" | "familySnapshots" | "recordSnapshots">,
    ...UndoEntry[],
  ];
  const { parts: _parts, ...rest } = stored as StoredEditState & { parts?: EditPartKeys };
  return {
    ...rest,
    ...baseline,
    ...snapshots,
    undo: steps.slice(0, parts.undo.length) as UndoEntry[],
    redo: steps.slice(parts.undo.length) as UndoEntry[],
  };
}

/**
 * Queue, on `store` within the caller's transaction, the writes that bring the
 * parts of `edit` into the store, and return the keys that name them — or,
 * with no `edit`, the deletes of any parts left. Updates {@link partsWritten}
 * as if the transaction will commit; one that does not resets it.
 */
function queueEditParts(store: IDBObjectStore, edit: EditStateWrite | undefined): EditPartKeys | undefined {
  let w = partsWritten;
  if (!w) {
    // The store's parts are not known: drop them all and write afresh.
    store.delete(partRange());
    w = partsWritten = { entryKeys: new WeakMap(), live: new Map() };
  }
  const newKey = (kind: string) => `${PART_PREFIX}${kind}${++partSeq}`;
  const drop = (key: string) => {
    const step = w.live.get(key);
    if (step) w.entryKeys.delete(step);
    w.live.delete(key);
    store.delete(key);
  };
  if (!edit) {
    for (const key of [...w.live.keys()]) drop(key);
    w.baselineKey = w.snapshotsKey = undefined;
    w.baselineToken = w.snapshotsToken = undefined;
    return undefined;
  }
  if (!w.baselineKey || w.baselineToken !== edit.baseline.token) {
    if (w.baselineKey) drop(w.baselineKey);
    w.baselineKey = newKey("b");
    store.put(edit.baseline.read(), w.baselineKey);
    w.live.set(w.baselineKey, undefined);
    w.baselineToken = edit.baseline.token;
  }
  if (!w.snapshotsKey || w.snapshotsToken !== edit.snapshots.token) {
    if (w.snapshotsKey) drop(w.snapshotsKey);
    w.snapshotsKey = newKey("s");
    store.put(edit.snapshots.read(), w.snapshotsKey);
    w.live.set(w.snapshotsKey, undefined);
    w.snapshotsToken = edit.snapshots.token;
  }
  const used = new Set<string>([w.baselineKey, w.snapshotsKey]);
  const keyOf = (step: UndoEntry): string => {
    let key = w.entryKeys.get(step);
    if (!key) {
      key = newKey("u");
      store.put(step, key);
      w.entryKeys.set(step, key);
      w.live.set(key, step);
    }
    used.add(key);
    return key;
  };
  const undo = edit.undo.map(keyOf);
  const redo = edit.redo.map(keyOf);
  for (const key of [...w.live.keys()]) if (!used.has(key)) drop(key);
  return { baseline: w.baselineKey, snapshots: w.snapshotsKey, undo, redo };
}

/**
 * Write the (possibly edited) main blob and the session in ONE transaction, so
 * a failure — or a tab closing — between the two can never persist an edited
 * main beside a stale edit-state: hydration would then diff pre-edit snapshots
 * against a dataset they don't describe. `file` is optional for the common
 * tick where only the session changed. Unlike the other operations this
 * reports failure (false: quota, eviction, no IndexedDB at all), so the
 * debounced writer can tell the user that restore-on-reload is broken instead
 * of failing silently forever.
 */
export function saveMainAndSession(
  file: StoredFile | undefined,
  session: StoredSession,
  /** The edit state, written in parts (see {@link EditStateWrite}); a
   *  `session.editState` given instead is written whole, inline. */
  edit?: EditStateWrite,
): Promise<boolean> {
  if (!writable) return Promise.resolve(false);
  return withDb<boolean>(
    (db) =>
      new Promise((resolve) => {
        const failed = () => {
          partsWritten = null; // what the store holds of the parts is unknown now
          resolve(false);
        };
        try {
          const tx = db.transaction(file ? [FILES_STORE, SESSION_STORE] : [SESSION_STORE], "readwrite");
          if (file) tx.objectStore(FILES_STORE).put(file, "main");
          const store = tx.objectStore(SESSION_STORE);
          const parts = queueEditParts(store, session.editState ? undefined : edit);
          const editState = edit && parts ? { ...edit.rest, parts } : session.editState;
          store.put({ ...session, editState, schema: SESSION_SCHEMA }, SESSION_KEY);
          tx.oncomplete = () => resolve(true);
          tx.onerror = failed;
          tx.onabort = failed;
        } catch {
          failed();
        }
      }),
    false,
  );
}

/** Wipe every cached file and the session — the Settings "clear cached data" path. */
export function clearWorkspace(): Promise<void> {
  return withDb(async (db) => {
    await Promise.all([
      idbDelete(db, FILES_STORE, "main"),
      idbDelete(db, FILES_STORE, LEGACY_MAIN_KEY),
      idbDelete(db, FILES_STORE, "compare"),
      idbDelete(db, SESSION_STORE, SESSION_KEY),
      idbDelete(db, SESSION_STORE, partRange()),
    ]);
    partsWritten = null;
  }, undefined);
}

// ── Fresh-start flag ────────────────────────────────────────────────────────
//
// The logo click reloads to the landing page instead of restoring the cached
// workspace. The intent is recorded in localStorage rather than by deleting
// from IndexedDB before the reload: the write is synchronous, so the reload
// stays inside the user's click activation (Firefox blocks a programmatic
// reload fired from an async continuation) and the mark can't be lost to an
// IndexedDB transaction racing page teardown.

const FRESH_START_KEY = "gedmerge.fresh-start";

/** Mark the next app boot to discard the cached workspace instead of restoring it. */
export function markFreshStart(): void {
  try {
    localStorage.setItem(FRESH_START_KEY, "1");
  } catch {
    /* best-effort */
  }
}

/** Consume the fresh-start mark: true when this boot should skip the restore. */
export function consumeFreshStart(): boolean {
  try {
    if (localStorage.getItem(FRESH_START_KEY) === null) return false;
    localStorage.removeItem(FRESH_START_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Ask the browser to make storage durable (survive eviction under pressure).
 *  Granted silently or via a one-time prompt depending on engagement; failure
 *  is harmless (storage stays best-effort). Call once after the first save. */
export async function requestPersistentStorage(): Promise<void> {
  try {
    await navigator.storage?.persist?.();
  } catch {
    /* best-effort */
  }
}
