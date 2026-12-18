import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";

/**
 * The IndexedDB workspace cache, run against fake-indexeddb. Losing unsaved
 * work to a persistence bug is the worst failure this app has, and none of
 * this had a test: the module caches its DB connection at module level, so
 * each test gets a fresh factory AND a fresh module import.
 */

type Idb = typeof import("./idb");

let idb: Idb;

beforeEach(async () => {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  idb = await import("./idb");
});

const mainFile = (name = "tree.ged") => ({
  fileName: name,
  blob: new Blob(["0 HEAD\n0 TRLR\n"]),
  savedAt: 1,
});

const session = (over: Partial<import("./idb").StoredSession> = {}): import("./idb").StoredSession => ({
  mainFileName: "tree.ged",
  decisions: [],
  importBranches: [],
  savedAt: 1,
  ...over,
});

/** Raw write bypassing the module, for planting legacy/foreign shapes. */
function rawPut(store: "files" | "session", key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("gedmerge-session", 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
      if (!db.objectStoreNames.contains("session")) db.createObjectStore("session");
    };
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  });
}

describe("workspace cache round-trips", () => {
  it("saveMainAndSession commits blob and session together and reports success", async () => {
    const ok = await idb.saveMainAndSession(mainFile(), session({ startId: "@I1@" }));
    expect(ok).toBe(true);
    const ws = await idb.loadWorkspace();
    expect(ws.main?.fileName).toBe("tree.ged");
    expect(await ws.main!.blob.text()).toBe("0 HEAD\n0 TRLR\n");
    expect(ws.session?.startId).toBe("@I1@");
  });

  it("a session-only tick keeps the previously cached main blob", async () => {
    await idb.saveMainAndSession(mainFile(), session());
    const ok = await idb.saveMainAndSession(undefined, session({ startId: "@I2@" }));
    expect(ok).toBe(true);
    const ws = await idb.loadWorkspace();
    expect(ws.main?.fileName).toBe("tree.ged");
    expect(ws.session?.startId).toBe("@I2@");
  });

  it("saveFile/loadWorkspace round-trips the compare slot beside the main", async () => {
    await idb.saveMainAndSession(mainFile(), session());
    await idb.saveFile("compare", { fileName: "other.ged", blob: new Blob(["x"]), savedAt: 2, isCsv: false });
    const ws = await idb.loadWorkspace();
    expect(ws.compare?.fileName).toBe("other.ged");
  });

  it("discards a session written with an incompatible schema, keeping the files", async () => {
    await idb.saveMainAndSession(mainFile(), session());
    // A deploy bumped the shapes since this session was written.
    await rawPut("session", "current", { ...session({ startId: "@OLD@" }), schema: 1 });
    const ws = await idb.loadWorkspace();
    expect(ws.session).toBeUndefined();
    expect(ws.main?.fileName).toBe("tree.ged");
  });

  it("reads a main cached under the pre-rename legacy key", async () => {
    await rawPut("files", "master", mainFile("legacy.ged"));
    const ws = await idb.loadWorkspace();
    expect(ws.main?.fileName).toBe("legacy.ged");
  });

  it("deleteFile('main') clears the legacy key too", async () => {
    await rawPut("files", "master", mainFile("legacy.ged"));
    await idb.saveFile("main", mainFile("new.ged"));
    await idb.deleteFile("main");
    const ws = await idb.loadWorkspace();
    expect(ws.main).toBeUndefined();
  });

  it("clearWorkspace wipes files (legacy key included) and the session", async () => {
    await rawPut("files", "master", mainFile("legacy.ged"));
    await idb.saveMainAndSession(mainFile(), session());
    await idb.saveFile("compare", { fileName: "other.ged", blob: new Blob(["x"]), savedAt: 2 });
    await idb.clearWorkspace();
    const ws = await idb.loadWorkspace();
    expect(ws).toEqual({ main: undefined, compare: undefined, session: undefined });
  });

  it("settles when the transaction aborts instead of completing", async () => {
    // A write refused at commit (quota) fires `abort`, not `error`.
    const { IDBDatabase } = await import("fake-indexeddb");
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase, ...args) {
      const tx = transaction.apply(this, args as Parameters<typeof transaction>);
      if (args[1] === "readwrite") queueMicrotask(() => tx.abort());
      return tx;
    });
    const settled = (p: Promise<unknown>) =>
      Promise.race([p.then(() => "settled"), new Promise((r) => setTimeout(() => r("hung"), 200))]);
    try {
      expect(await settled(idb.saveFile("main", mainFile()))).toBe("settled");
      expect(await settled(idb.clearWorkspace())).toBe("settled");
      expect(await idb.saveMainAndSession(mainFile(), session())).toBe(false);
    } finally {
      spy.mockRestore();
    }
    expect((await idb.loadWorkspace()).main).toBeUndefined();
  });

  it("operations resolve harmlessly when IndexedDB is unavailable", async () => {
    // The app must keep working with persistence silently off.
    // @ts-expect-error — simulating an environment without IndexedDB
    delete globalThis.indexedDB;
    vi.resetModules();
    idb = await import("./idb");
    expect(await idb.loadWorkspace()).toEqual({});
    expect(await idb.saveMainAndSession(mainFile(), session())).toBe(false);
    await expect(idb.saveFile("main", mainFile())).resolves.toBeUndefined();
  });

  it("opens a new connection after the browser closed the one it had", async () => {
    const open = vi.spyOn(globalThis.indexedDB, "open");
    const connection = (n: number) => (open.mock.results[n].value as IDBOpenDBRequest).result;
    await idb.saveFile("main", mainFile());
    expect(open).toHaveBeenCalledTimes(1);
    connection(0).onclose?.(new Event("close"));
    await idb.saveFile("main", mainFile("second.ged"));
    expect(open).toHaveBeenCalledTimes(2);
    // Another tab's upgrade: this connection gets out of its way.
    const close = vi.spyOn(connection(1), "close");
    connection(1).onversionchange?.(new Event("versionchange") as IDBVersionChangeEvent);
    expect(close).toHaveBeenCalled();
    await idb.saveFile("main", mainFile("again.ged"));
    expect(open).toHaveBeenCalledTimes(3);
    expect((await idb.loadWorkspace()).main?.fileName).toBe("again.ged");
  });
});

describe("claimCache: one tab owns the cache", () => {
  const withLocks = (request: (name: string, o: { signal: AbortSignal }, cb: () => Promise<void>) => Promise<unknown>) =>
    vi.stubGlobal("navigator", { locks: { request } });
  const held = (_name: string, o: { signal: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      o.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    });

  it("is ours where the browser has no Web Locks", async () => {
    vi.stubGlobal("navigator", {});
    expect(await idb.claimCache()).toBe(true);
    expect(await idb.saveMainAndSession(mainFile(), session())).toBe(true);
  });

  it("is ours once the lock is granted, and is asked for only once", async () => {
    const request = vi.fn(async (_name: string, _o: unknown, cb: () => Promise<void>) => { void cb(); });
    withLocks(request);
    expect(await idb.claimCache()).toBe(true);
    expect(await idb.claimCache()).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(await idb.saveMainAndSession(mainFile(), session())).toBe(true);
  });

  it("held by another tab: every write is a no-op, clearing still works", async () => {
    await idb.saveMainAndSession(mainFile(), session());
    await idb.saveFile("compare", mainFile("in.ged"));
    withLocks(held);
    expect(await idb.claimCache()).toBe(false);
    expect(await idb.saveMainAndSession(mainFile("mine.ged"), session())).toBe(false);
    await idb.saveFile("main", mainFile("mine.ged"));
    await idb.saveSession(session({ mainFileName: "mine.ged" }));
    await idb.deleteFile("compare");
    const ws = await idb.loadWorkspace();
    expect(ws.main?.fileName).toBe("tree.ged");
    expect(ws.session?.mainFileName).toBe("tree.ged");
    expect(ws.compare?.fileName).toBe("in.ged");
    await idb.clearWorkspace();
    expect(await idb.loadWorkspace()).toEqual({ main: undefined, compare: undefined, session: undefined });
  });

  it("a browser that refuses the lock outright leaves the cache as it was", async () => {
    withLocks(() => Promise.reject(Object.assign(new Error("no"), { name: "SecurityError" })));
    expect(await idb.claimCache()).toBe(true);
    expect(await idb.saveMainAndSession(mainFile(), session())).toBe(true);
  });
});

describe("edit state in parts", () => {
  type Write = import("./idb").EditStateWrite;
  type Entry = import("../edit-state/useUndoRedo").UndoEntry;
  const node = (v: string) => ({ level: 0, tag: "INDI", xref: "@I1@", value: v, children: [] });
  const step = (tag: string): Entry => ({ mode: "edit", navigateTo: tag, patches: [] });

  /** An edit state whose parts count how often they are read. */
  function edit(over: Partial<{ baselineToken: unknown; snapToken: unknown; undo: Entry[]; redo: Entry[] }> = {}) {
    const reads = { baseline: 0, snapshots: 0 };
    const w: Write = {
      rest: { changedPersonIds: ["@I1@"], changedFamilyIds: [], sortEligiblePersonIds: [] },
      baseline: {
        token: over.baselineToken ?? "b1",
        read: () => (reads.baseline++, { loadedPersonIds: ["@I1@", "@I2@"], loadedFamilyIds: ["@F1@"] }),
      },
      snapshots: {
        token: over.snapToken ?? "s1",
        read: () => (reads.snapshots++, { personSnapshots: [["@I1@", node("before")]], familySnapshots: [], recordSnapshots: [] }),
      },
      undo: over.undo ?? [],
      redo: over.redo ?? [],
    };
    return { w, reads };
  }

  /** The part keys in the session store. */
  function partKeys(): Promise<string[]> {
    return new Promise((resolve) => {
      const open = indexedDB.open("gedmerge-session", 1);
      open.onsuccess = () => {
        const req = open.result.transaction("session").objectStore("session").getAllKeys();
        req.onsuccess = () => {
          open.result.close();
          resolve((req.result as string[]).filter((k) => k.startsWith("part:")));
        };
      };
    });
  }

  it("round-trips, put back together on load", async () => {
    const a = step("a");
    const b = step("b");
    const { w } = edit({ undo: [a], redo: [b] });
    expect(await idb.saveMainAndSession(mainFile(), session(), w)).toBe(true);
    const es = (await idb.loadWorkspace()).session!.editState!;
    expect(es.loadedPersonIds).toEqual(["@I1@", "@I2@"]);
    expect(es.loadedFamilyIds).toEqual(["@F1@"]);
    expect(es.personSnapshots).toEqual([["@I1@", node("before")]]);
    expect(es.changedPersonIds).toEqual(["@I1@"]);
    expect(es.undo).toEqual([a]);
    expect(es.redo).toEqual([b]);
    expect(es).not.toHaveProperty("parts");
  });

  it("writes a part again only when it changed, and each step once", async () => {
    const a = step("a");
    const first = edit({ undo: [a] });
    await idb.saveMainAndSession(mainFile(), session(), first.w);
    expect(first.reads).toEqual({ baseline: 1, snapshots: 1 });
    const keysAfterFirst = await partKeys();

    // An edit that changed neither part, with a new step on the stack.
    const second = edit({ undo: [a, step("b")] });
    await idb.saveMainAndSession(undefined, session(), second.w);
    expect(second.reads).toEqual({ baseline: 0, snapshots: 0 });
    const keys = await partKeys();
    expect(keys).toEqual(expect.arrayContaining(keysAfterFirst)); // step a kept its key
    expect(keys).toHaveLength(keysAfterFirst.length + 1);

    // A new snapshot: that part alone is written again.
    const third = edit({ undo: [a], snapToken: "s2" });
    await idb.saveMainAndSession(undefined, session(), third.w);
    expect(third.reads).toEqual({ baseline: 0, snapshots: 1 });
    // The step that left the stack and the old snapshots are gone.
    expect(await partKeys()).toHaveLength(3);
    expect((await idb.loadWorkspace()).session!.editState!.undo).toEqual([a]);
  });

  it("a session with no edits, or clearing the cache, leaves no parts behind", async () => {
    await idb.saveMainAndSession(mainFile(), session(), edit({ undo: [step("a")] }).w);
    expect(await partKeys()).toHaveLength(3);
    await idb.saveMainAndSession(undefined, session());
    expect(await partKeys()).toHaveLength(0);
    await idb.saveMainAndSession(undefined, session(), edit({ undo: [step("a")] }).w);
    await idb.clearWorkspace();
    expect(await partKeys()).toHaveLength(0);
  });

  it("after a reload, the first write starts the parts over", async () => {
    await idb.saveMainAndSession(mainFile(), session(), edit({ undo: [step("a")] }).w);
    await idb.loadWorkspace(); // as a reload does
    const again = edit({ undo: [step("b")] });
    await idb.saveMainAndSession(undefined, session(), again.w);
    expect(again.reads).toEqual({ baseline: 1, snapshots: 1 });
    expect(await partKeys()).toHaveLength(3);
  });

  it("a missing part drops the edit state, never the cached main", async () => {
    await idb.saveMainAndSession(mainFile(), session(), edit().w);
    const [key] = await partKeys();
    await new Promise<void>((resolve) => {
      const open = indexedDB.open("gedmerge-session", 1);
      open.onsuccess = () => {
        const tx = open.result.transaction("session", "readwrite");
        tx.objectStore("session").delete(key);
        tx.oncomplete = () => (open.result.close(), resolve());
      };
    });
    const ws = await idb.loadWorkspace();
    expect(ws.main?.fileName).toBe("tree.ged");
    expect(ws.session?.mainFileName).toBe("tree.ged");
    expect(ws.session?.editState).toBeUndefined();
  });

  it("still restores a session written before the parts, with its edit state inline", async () => {
    await idb.saveMainAndSession(mainFile(), session());
    const inline = {
      loadedPersonIds: ["@I1@"], loadedFamilyIds: [], changedPersonIds: ["@I1@"], changedFamilyIds: [],
      personSnapshots: [], familySnapshots: [], sortEligiblePersonIds: [], undo: [step("old")], redo: [],
    };
    await rawPut("session", "current", { ...session(), editState: inline, schema: 2 });
    expect((await idb.loadWorkspace()).session?.editState).toEqual(inline);
  });
});
