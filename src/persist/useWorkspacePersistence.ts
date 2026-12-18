import { useEffect, useRef, useState, type Dispatch, type MutableRefObject } from "react";
import { useTranslation } from "react-i18next";
import type { Dataset } from "../gedcom/types";
import type { WorkspaceAction, WorkspaceState } from "../state/workspace";
import type { DatasetRole, WorkerRequest } from "../worker/messages";
import { isTableFile } from "../csv/compareCsv";
import type { useDirtyTracking } from "../edit-state/useDirtyTracking";
import type { useUndoRedo } from "../edit-state/useUndoRedo";
import {
  claimCache, clearWorkspace, consumeFreshStart, deleteFile, loadWorkspace, requestPersistentStorage,
  saveFile, saveMainAndSession, type EditStateWrite, type StoredEditState, type StoredSession,
} from "./idb";

/** localStorage key set while a cached main is being restored (see the
 *  hydration effect). Browser storage may be blocked; every access is guarded. */
const RESTORE_MARK = "gedmerge.restoreInProgress";
function readRestoreMark(): boolean {
  try { return localStorage.getItem(RESTORE_MARK) === "1"; } catch { return false; }
}
function writeRestoreMark(): void {
  try { localStorage.setItem(RESTORE_MARK, "1"); } catch { /* storage blocked — no loop guard, no harm */ }
}
function clearRestoreMark(): void {
  try { localStorage.removeItem(RESTORE_MARK); } catch { /* as above */ }
}
import { clearDecisions } from "./geoDb";
import { clearOhmTiles } from "../geo/ohmTileCache";
import { hashFile, hasPermApi } from "./fingerprint";
import { SerializedMain } from "./serializedMain";
import type { ChangeJournal } from "../state/mainSync";
import { useSettingsSlice } from "../ui/SettingsContext";
import { clearStoredPublish } from "../publish/stored";
import { clearCalendarStorage } from "../calendar/stored";
import { targetFileKey } from "../normalize/target";

export interface WorkspacePersistenceOptions {
  /** The opt-in workspace-caching setting (`settings.persistWorkspace`). */
  persistEnabled: boolean;
  workspace: WorkspaceState;
  /** The live (possibly edited) main dataset — what the debounced writer serializes. */
  mainDataset: Dataset | undefined;
  /** Bumps on every dataset-mutating edit (a confirmed save's in-place rebuild
   *  included). "Edited" is measured against `cleanEditVersionRef`, not 0. */
  editVersion: number;
  /** The editVersion at which the dataset last matched the cached main blob —
   *  0 on load, advanced by App on save. */
  cleanEditVersionRef: { readonly current: number };
  /** Which records each edit version changed — the cached serialization
   *  re-serializes only those (see SerializedMain). */
  changeJournal: ChangeJournal;
  dirty: ReturnType<typeof useDirtyTracking>;
  undoRedo: ReturnType<typeof useUndoRedo>;
  sortEligiblePersonIdsRef: MutableRefObject<Set<string>>;
  post: (msg: WorkerRequest, transfer?: Transferable[]) => void;
  dispatch: Dispatch<WorkspaceAction>;
  /** App's one-time default-start-person guard — set when a cached session
   *  carries a start person, so the default doesn't fight the restore. */
  autoStartRef: MutableRefObject<boolean>;
  loadFile: (role: DatasetRole, file: File, handle?: FileSystemFileHandle) => Promise<void>;
  confirmDialog: (message: string, confirmLabel: string, onConfirmAction?: () => void) => Promise<boolean>;
  setSaveToast: (msg: string | null) => void;
  /** Drops the remembered media-folder handle (its own IndexedDB, owned by
   *  MediaFolderContext) — part of what "clear locally stored data" promises. */
  clearMediaFolder: () => void;
}

/** The preferences this file reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). */
const SETTINGS_KEYS = ["persistWorkspace", "formatOverrides", "targetFormats"] as const;

/**
 * Opt-in IndexedDB workspace persistence: the startup hydration (re-feeding
 * cached files through the worker), the debounced session/main writer, the
 * enable/disable toggle reaction, and the on-disk external-change checks
 * (silent at startup, gesture-backed via `verifyNow`).
 *
 * Owns every piece of state those flows share — the restore-in-progress refs
 * the worker-message handlers coordinate on, the cached blobs/hashes/handles,
 * and the `mainCachedRef` "sole main writer" flag — and returns them for the
 * load/save/unload flows that remain in App.
 */
export function useWorkspacePersistence(opts: WorkspacePersistenceOptions) {
  const { t } = useTranslation();
  // Whether this tab owns the cache (see `claimCache`): another tab of the app
  // that has it leaves this one working uncached, whatever the setting says.
  const [cacheOwner, setCacheOwner] = useState(true);
  const persistEnabled = opts.persistEnabled && cacheOwner;
  // Mirrored into a ref so the mount-only hydration effect reads the current
  // value without needing to re-run, and (non-memoized) closures in App always
  // see it fresh.
  const persistEnabledRef = useRef(persistEnabled);
  persistEnabledRef.current = persistEnabled;
  // Current format overrides for the restore-time parse posts (mount-only
  // effect — read through a ref so it sees the loaded settings).
  const settings = useSettingsSlice(SETTINGS_KEYS);
  const formatOverridesRef = useRef(settings.formatOverrides);
  formatOverridesRef.current = settings.formatOverrides;
  const targetFormatsRef = useRef(settings.targetFormats);
  targetFormatsRef.current = settings.targetFormats;

  // A merge session read from IndexedDB on startup, applied once the first match
  // result arrives (the candidate list it keys into must exist first). Null when
  // there is nothing to restore or it has already been consumed.
  const pendingSessionRef = useRef<StoredSession | null>(null);
  // Gates session persistence: stays false until the startup restore has settled
  // (or there was nothing to restore), so the debounced writer can't overwrite a
  // cached session with the empty state that exists mid-restore.
  const hydratedRef = useRef(false);
  // Whether the startup restore is still waiting on a compare file to match —
  // decides whether persistence is enabled after the main parses or only once
  // matching completes.
  const expectCompareRef = useRef(false);
  // Edit-state cached from a previous session, applied (instead of resetOnLoad)
  // once the edited main re-parses. Null when there is nothing to restore.
  const pendingEditStateRef = useRef<StoredEditState | null>(null);
  // Set on the first user-initiated load. The startup restore checks it before
  // (and after) each async hop: a user who drops a file while the cached
  // workspace is still being read must win — feeding the cached file to the
  // worker afterwards would overwrite the user's freshly-loaded one.
  const userLoadedRef = useRef(false);
  // The raw compare Blob (File on load, cached Blob on hydrate) — kept so that
  // enabling persistence mid-session can cache the compare exactly, including a
  // CSV that can't be re-serialized from its dataset.
  const compareBlobRef = useRef<Blob | null>(null);
  // Whether the main blob has been cached this session. The debounced effect
  // is the *sole* writer of the main key (serializing the live dataset), so a
  // fire-and-forget original write from loadFile can't race and clobber a later
  // edited write. False after a fresh main load → the next debounce caches it.
  const mainCachedRef = useRef(false);
  // The text of a save just confirmed, which is the main's serialization from
  // then on: the next write stores it instead of serializing the dataset
  // again. Dropped once written, or once an edit has made it stale.
  const savedMainBlobRef = useRef<Blob | null>(null);
  // The editVersion whose serialization is in the cache. Re-serializing the
  // whole dataset is the expensive part of a persistence tick, so the blob is
  // rewritten only when the dataset actually changed since the last write —
  // not on every decision click that merely re-runs the debounced effect.
  const lastMainWriteVersionRef = useRef<number | null>(null);
  // The main's serialization kept in chunks between writes, so a write after
  // an edit re-serializes only the chunks the edit touched.
  const serializedMainRef = useRef(new SerializedMain());
  // A cache-write failure is reported once (per failure streak), not on every
  // 800 ms tick — and a later success re-arms the warning.
  const writeFailureToldRef = useRef(false);
  // Live FileSystemFileHandle for main/compare, when the browser supports the
  // File System Access API and the file was picked/dropped via one (Firefox/
  // Safari, or a plain drag of a file without a resolvable handle, leave this
  // null). State (not a ref) because it drives the "Verify" button's visibility.
  const [mainHandle, setMainHandle] = useState<FileSystemFileHandle | null>(null);
  const [compareHandle, setCompareHandle] = useState<FileSystemFileHandle | null>(null);
  // SHA-256 of the file's bytes *as loaded from disk*, fixed at load time and
  // carried unchanged through every later cache write (which may re-serialize
  // an edited main dataset) — see fingerprint.ts. Used to tell "the on-disk
  // file changed" apart from "I edited it in here".
  const mainOriginalHashRef = useRef<string | null>(null);
  const compareOriginalHashRef = useRef<string | null>(null);
  // Set (only from the startup-restore effect) when a silent disk check finds
  // the cached file no longer matches what's on disk. A separate effect below
  // reacts to it with a fresh `loadFile`/handle closure, since the effect that
  // detects the mismatch runs once at mount and can't safely call either.
  const [externalChangeAlert, setExternalChangeAlert] = useState<{ role: DatasetRole; fileName: string } | null>(null);

  // Restore a cached workspace on mount: re-feed the stored files through the
  // worker so the parse → normalize → match pipeline (and start-person ranking)
  // rebuilds exactly as a fresh load would. The merge session is stashed and
  // applied once the first match result arrives and the candidate list exists.
  const { post, dispatch, autoStartRef } = opts;
  useEffect(() => {
    let cancelled = false;
    // Logo-click fresh start: skip the restore and drop the cached workspace so
    // this (and every later) boot lands on the loader.
    if (consumeFreshStart()) {
      void clearWorkspace();
      hydratedRef.current = true;
      return;
    }
    // Only read the cache when the user has opted in; otherwise there is nothing
    // stored and we go straight to the landing page.
    const wanted = persistEnabledRef.current;
    const hydrate: ReturnType<typeof loadWorkspace> = !wanted
      ? Promise.resolve({})
      : claimCache().then((owner) => {
          if (owner) return loadWorkspace();
          if (!cancelled) {
            setCacheOwner(false);
            opts.setSaveToast(t("persist.otherTab"));
          }
          return {};
        });
    void hydrate.then((ws) => {
      if (cancelled || userLoadedRef.current) return;
      if (!ws.main) {
        hydratedRef.current = true; // nothing cached — persist freely from here
        return;
      }
      pendingSessionRef.current = ws.session ?? null;
      pendingEditStateRef.current = ws.session?.editState ?? null;
      expectCompareRef.current = !!ws.compare;
      mainCachedRef.current = true; // restored main is already in the cache
      setMainHandle(ws.main.handle ?? null);
      mainOriginalHashRef.current = ws.main.originalHash ?? null;
      if (ws.compare) {
        compareBlobRef.current = ws.compare.blob;
        setCompareHandle(ws.compare.handle ?? null);
        compareOriginalHashRef.current = ws.compare.originalHash ?? null;
      }
      // A cached start person will be restored explicitly; suppress the one-time
      // auto-default so it doesn't fight the restore.
      if (ws.session?.startId) autoStartRef.current = true;
      const feed = (role: DatasetRole, sf: NonNullable<typeof ws.main>) => {
        dispatch({ type: "slotLoading", role, fileName: sf.fileName });
        void sf.blob.arrayBuffer().then((buffer) => {
          if (cancelled || userLoadedRef.current) return;
          post(
            sf.isCsv
              ? { type: "parseCsv", fileName: sf.fileName, buffer }
              : {
                  type: "parse", role, fileName: sf.fileName, buffer, formatOverrides: formatOverridesRef.current,
                  ...(role === "main" ? { target: targetFormatsRef.current[targetFileKey(sf.fileName)] ?? "propose" } : {}),
                },
            [buffer],
          );
        }).catch(() => {
          // A Blob stored in IndexedDB can refuse to be read (the browser
          // evicted its bytes). Without this the slot stays "parsing…" at
          // every boot with nothing dispatched; fail it, drop the unreadable
          // cache entry, and let later loads persist again.
          if (cancelled || userLoadedRef.current) return;
          dispatch({ type: "slotError", role, fileName: sf.fileName, message: t("load.unreadable") });
          void deleteFile(role);
          hydratedRef.current = true;
        });
      };
      // A cached main that crashes the tab (a renderer killed for memory
      // sends no error event) would be restored again at every boot: the
      // mark below is set before the parse and cleared once the slot settles,
      // so a mark still present at boot means the last restore never
      // finished. That boot skips the restore — once — and says so.
      if (readRestoreMark()) {
        clearRestoreMark();
        hydratedRef.current = true;
        opts.setSaveToast(t("persist.restoreSkipped"));
        return;
      }
      writeRestoreMark();
      feed("main", ws.main); // main first so its profile is set before compare normalizes
      if (ws.compare) feed("compare", ws.compare);

      // Best-effort, silent check that the on-disk file still matches what we
      // cached (Chrome/Edge only, and only when the browser still reports read
      // permission without a prompt — a live gesture is needed otherwise, which
      // the "Verify" button provides). A mismatch surfaces via `externalChangeAlert`,
      // handled by a separate effect that always sees the current render's
      // `loadFile`/handle state (this mount effect's closure would otherwise call
      // a permanently-stale `loadFile`).
      const verifyOnHydrate = async (role: DatasetRole, sf: NonNullable<typeof ws.main>) => {
        if (!sf.handle || !sf.originalHash || !hasPermApi(sf.handle)) return;
        try {
          const perm = await sf.handle.queryPermission({ mode: "read" });
          if (perm !== "granted") return;
          const file = await sf.handle.getFile();
          const hash = await hashFile(file);
          if (cancelled) return;
          if (hash !== sf.originalHash) setExternalChangeAlert({ role, fileName: sf.fileName });
        } catch {
          /* handle stale/revoked, file moved, etc. — nothing to report */
        }
      };
      void verifyOnHydrate("main", ws.main);
      if (ws.compare) void verifyOnHydrate("compare", ws.compare);
    });
    return () => { cancelled = true; };
    // Mount-only by design: `t` and `opts.setSaveToast` are read once, on the
    // boot that skips a restore or finds the cache held by another tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post, dispatch, autoStartRef]);

  // The restore mark comes off as soon as the main slot settles either way —
  // parsed or failed — so only a restore that never finished leaves it behind.
  const mainStatus = opts.workspace.main.status;
  useEffect(() => {
    if (mainStatus === "loaded" || mainStatus === "error") clearRestoreMark();
  }, [mainStatus]);

  // Reacts to a mismatch found by the startup-restore's silent disk check
  // (`externalChangeAlert`). Kept as its own effect — rather than resolving the
  // reload inline where the mismatch is found — because that check runs once in
  // the mount-only hydration effect, whose closure over `loadFile`/handle state
  // is permanently stale; this effect re-fires fresh each time the alert is set,
  // so it always sees the current render's `loadFile` and handle state.
  useEffect(() => {
    if (!externalChangeAlert) return;
    const { role, fileName } = externalChangeAlert;
    void opts.confirmDialog(t("load.externalChange", { fileName }), t("load.externalChange.reload")).then((reload) => {
      setExternalChangeAlert(null);
      if (!reload) return;
      const handle = role === "main" ? mainHandle : compareHandle;
      if (!handle) return;
      void handle.getFile().then((file) => opts.loadFile(role, file, handle));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalChangeAlert]);

  /** Manual re-check for the loaded main/compare file against disk (the
   *  "Verify" button in GedcomLoader) — unlike the silent startup check, a real
   *  click gesture lets this request permission if it isn't already granted. */
  async function verifyNow(role: DatasetRole) {
    const handle = role === "main" ? mainHandle : compareHandle;
    const originalHash = role === "main" ? mainOriginalHashRef.current : compareOriginalHashRef.current;
    if (!handle || !originalHash) return;
    if (hasPermApi(handle)) {
      let perm = await handle.queryPermission({ mode: "read" });
      if (perm === "prompt") perm = await handle.requestPermission({ mode: "read" });
      if (perm !== "granted") {
        opts.setSaveToast(t("load.verify.denied"));
        return;
      }
    }
    // Both steps can fail the same way: the handle still exists, the bytes
    // behind it no longer do.
    let file: File;
    let hash: string;
    try {
      file = await handle.getFile();
      hash = await hashFile(file);
    } catch {
      opts.setSaveToast(t("load.unreadable"));
      return;
    }
    if (hash === originalHash) {
      opts.setSaveToast(t("load.verify.unchanged"));
      return;
    }
    if (await opts.confirmDialog(t("load.externalChange", { fileName: file.name }), t("load.externalChange.reload"))) {
      void opts.loadFile(role, file, handle);
    }
  }

  /** Settings → wipe the cached workspace (main/compare files + merge session)
   *  from IndexedDB. Doesn't touch the live, in-memory session — the current
   *  work stays loaded; only the persisted copy used to restore on reload goes. */
  // Everything this browser holds *about the user's own file*: the cached
  // workspace, the place lookups they accepted (keyed by their own PLAC
  // values), and the handle to their media folder. Imported gazetteers stay —
  // public data with its own per-country delete in the Geocode tool — as do the
  // preferences, which the Privacy page says are only cleared with site data.
  async function handleClearCache() {
    if (!(await opts.confirmDialog(t("settings.data.clearConfirm"), t("confirm.continue")))) return;
    // …and the border tiles kept from OpenHistoricalMap, which say which
    // regions were looked at.
    // The family calendars and their own photos are part of the workspace too.
    await Promise.all([clearWorkspace(), clearDecisions(), clearOhmTiles(), clearCalendarStorage()]);
    // The Family website's remembered choices are part of the workspace too.
    clearStoredPublish();
    opts.clearMediaFolder();
    opts.setSaveToast(t("settings.data.cleared"));
  }

  // Persist the workspace so a reload restores it: the pending merge session
  // (decisions, import branches, start person) plus, once the dataset has been
  // edited, the edited main text and the edit-state (dirty tracking + undo
  // history). Debounced because these change rapidly while working; keyed to the
  // loaded main/compare so a stale restore can be skipped.
  const { main, compare, lastMainFile, decisions, importBranches, mergeScope, rejectedDuplicates, startId } = opts.workspace;
  const { mainDataset, editVersion, cleanEditVersionRef, changeJournal, dirty, undoRedo, sortEligiblePersonIdsRef } = opts;
  const mainDatasetRef = useRef(mainDataset);
  mainDatasetRef.current = mainDataset;
  useEffect(() => {
    if (!persistEnabled) return; // caching is opt-in
    const mainFileName = lastMainFile?.fileName;
    if (!mainFileName) return; // nothing loaded yet → nothing to cache
    if (!hydratedRef.current) return; // a startup restore is still settling
    // While a main (re)load is parsing, lastMainFile/mainDataset still hold the
    // PREVIOUS file. Writing then would cache the old file's text and flip
    // mainCachedRef, so the new file would never be cached this session and a
    // reload would restore the old one. `main` is in the deps, so the
    // slotLoading dispatch also cancels any already-scheduled write below.
    if (main.status !== "loaded") return;
    const handle = window.setTimeout(async () => {
      const edited = editVersion !== cleanEditVersionRef.current; // dataset differs from the cached original
      // In parts, each written only when it changed (see `EditStateWrite`).
      const editState: EditStateWrite | undefined = edited
        ? (() => {
            const parts = dirty.serializeParts();
            return {
              ...parts,
              rest: { ...parts.rest, sortEligiblePersonIds: [...sortEligiblePersonIdsRef.current] },
              ...undoRedo.serialize(),
            };
          })()
        : undefined;
      // Cache the main's *current* serialization (edited or original) — this
      // effect is the sole main writer. Re-serialize only when the dataset has
      // actually changed since the last blob write (or was never cached this
      // session): serializing a large file is the expensive part of a tick,
      // and a decision click that changes only the session must not pay it.
      // Blob and session go in one transaction (saveMainAndSession) so a
      // failure between them can't leave an edited main beside a stale session.
      const needBlob =
        !!mainDataset && (!mainCachedRef.current || (edited && lastMainWriteVersionRef.current !== editVersion));
      if (edited) savedMainBlobRef.current = null; // edited since the save: its text is stale
      const savedBlob = savedMainBlobRef.current;
      const file = needBlob
        ? {
            fileName: mainFileName,
            // Written with the download's own wrapping, so the stored copy
            // keeps the file's CONC lines: the break positions are re-read when
            // the workspace is restored, and a save after a reload still lands
            // on the lines the file arrived on (see `GedNode.conc`).
            blob: savedBlob ?? serializedMainRef.current.blob(mainDataset, changeJournal, editVersion),
            savedAt: Date.now(),
            originalHash: mainOriginalHashRef.current ?? undefined,
            handle: mainHandle ?? undefined,
          }
        : undefined;
      const ok = await saveMainAndSession(file, {
        mainFileName,
        compareFileName: compare.status === "loaded" ? compare.file.fileName : undefined,
        decisions: Array.from(decisions),
        importBranches: Array.from(importBranches),
        mergeScope,
        rejectedDuplicates: Array.from(rejectedDuplicates),
        startId,
        savedAt: Date.now(),
      }, editState);
      // A write that lands after the main was replaced says nothing about the
      // new main: marking that one cached would keep it from ever being written.
      if (mainDatasetRef.current !== mainDataset) return;
      if (ok) {
        if (needBlob) {
          mainCachedRef.current = true;
          lastMainWriteVersionRef.current = editVersion;
          if (savedMainBlobRef.current === savedBlob) savedMainBlobRef.current = null;
        }
        writeFailureToldRef.current = false;
      } else if (!writeFailureToldRef.current) {
        // The user opted into restore-on-reload; if the cache can't be
        // written (quota, eviction), silence would let them find out the
        // hard way. Say it once per failure streak.
        writeFailureToldRef.current = true;
        opts.setSaveToast(t("persist.writeFailed"));
      }
    }, 800);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistEnabled, decisions, importBranches, mergeScope, rejectedDuplicates, startId, main, compare, lastMainFile, editVersion, dirty.changedPersonIds, dirty.changedFamilyIds, dirty.changedRecordIds, mainHandle]);

  // React to the opt-in toggle: on enable, request durable storage (the only
  // place that may prompt) and cache the current workspace right away; on
  // disable, wipe the cache. The debounced effect above writes the session.
  // Keyed on the setting itself, not on whether this tab owns the cache: a tab
  // that finds the cache held by another must not wipe it as if caching had
  // been turned off.
  const settingOn = opts.persistEnabled;
  const prevPersistRef = useRef(settingOn);
  useEffect(() => {
    if (settingOn === prevPersistRef.current) return; // includes the mount no-op
    prevPersistRef.current = settingOn;
    if (!settingOn) {
      void clearWorkspace();
      clearStoredPublish();
      void clearCalendarStorage();
      return;
    }
    // Turned on in this session: the cache has not been claimed yet.
    void claimCache().then((owner) => {
      if (!owner) {
        setCacheOwner(false);
        opts.setSaveToast(t("persist.otherTab"));
        return;
      }
      void requestPersistentStorage();
      const ds = lastMainFile?.dataset;
      if (ds && lastMainFile) {
        void saveFile("main", {
          fileName: lastMainFile.fileName,
          blob: serializedMainRef.current.blob(ds, changeJournal, editVersion),
          savedAt: Date.now(),
          originalHash: mainOriginalHashRef.current ?? undefined,
          handle: mainHandle ?? undefined,
        });
      }
      if (compareBlobRef.current && compare.status === "loaded") {
        void saveFile("compare", {
          fileName: compare.file.fileName,
          blob: compareBlobRef.current,
          isCsv: isTableFile(compare.file.fileName),
          savedAt: Date.now(),
          originalHash: compareOriginalHashRef.current ?? undefined,
          handle: compareHandle ?? undefined,
        });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingOn]);

  return {
    persistEnabled,
    pendingSessionRef,
    pendingEditStateRef,
    hydratedRef,
    expectCompareRef,
    userLoadedRef,
    compareBlobRef,
    mainCachedRef,
    savedMainBlobRef,
    mainOriginalHashRef,
    compareOriginalHashRef,
    mainHandle,
    setMainHandle,
    compareHandle,
    setCompareHandle,
    verifyNow,
    handleClearCache,
  };
}
