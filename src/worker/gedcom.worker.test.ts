import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDataset } from "../gedcom/builder";
import { parseGedcom } from "../gedcom/parser";
import { recordsPatch } from "../state/mainSync";
import type { WorkerRequest, WorkerResponse } from "./messages";

/**
 * Integration tests for the worker's parse → normalize → match pipeline —
 * the message protocol App.tsx builds its slot state machine on. The worker
 * module keeps its own state (mainDataset / compareRaw / lastResult), so each
 * test imports a fresh copy via vi.resetModules() and drives it through a
 * stubbed `self`, asserting on the exact message sequences: the app's
 * "any side can load in any order" behaviour lives or dies by them.
 */

const enc = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const wrap = (body: string) => `0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n${body}0 TRLR\n`;

// Day-exact same person on both sides, so the engine always pairs them.
const MAIN = wrap("0 @I1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n");
const MAIN2 = wrap("0 @I2@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n");
const COMPARE = wrap("0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n");

let posted: WorkerResponse[];

/** Import a fresh worker module wired to a stubbed DedicatedWorkerGlobalScope. */
async function freshWorker(): Promise<(req: WorkerRequest) => void> {
  posted = [];
  const scope = {
    onmessage: null as ((e: MessageEvent<WorkerRequest>) => void) | null,
    postMessage: (msg: WorkerResponse) => posted.push(msg),
  };
  vi.stubGlobal("self", scope);
  await import("./gedcom.worker");
  return (req) => scope.onmessage!({ data: req } as MessageEvent<WorkerRequest>);
}

const types = () => posted.map((m) => m.type);
/** Let the table importer finish: a CSV or spreadsheet is read asynchronously
 *  (a workbook has to be inflated), so `parseCsv` answers after a turn. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const lastMatched = () => {
  const m = [...posted].reverse().find((x) => x.type === "matched");
  return m?.type === "matched" ? m.result : undefined;
};

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("gedcom.worker pipeline", () => {
  it("main then compare: parsed twice, then one matching/matched cycle", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    expect(types()).toEqual(["parsed"]);
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    expect(types()).toEqual(["parsed", "parsed", "matching", "matched"]);
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I1@", compareId: "@P1@" }]);
  });

  it("posts the list without score breakdowns, and answers a row's request for one", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    const row = lastMatched()!.individuals[0];
    expect(row).not.toHaveProperty("components");
    expect(row).not.toHaveProperty("title");
    send({ type: "scoreDetail", mainId: "@I1@", compareId: "@P1@", generation: 7 });
    const answer = posted.at(-1)!;
    if (answer.type !== "scoreDetail") throw new Error("expected a scoreDetail");
    expect(answer.generation).toBe(7);
    expect(answer.components?.map((c) => c.key)).toContain("birthDate");
  });

  it("a start person re-ranks with positions into the posted list, not the list again", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    posted = [];
    send({ type: "setStart", id: "@I1@" });
    expect(types()).toEqual(["matching", "matched"]);
    const ranked = posted[1];
    if (ranked.type !== "matched") throw new Error("expected matched");
    expect(ranked.result).toBeUndefined();
    expect([...ranked.ranking!.order]).toEqual([0]);
    expect([...ranked.ranking!.distance]).toEqual([0]);
    // Clearing the start person: no ranking — the list's own (score) order.
    send({ type: "setStart", id: "" });
    expect(posted.at(-1)).toEqual({ type: "matched" });
  });

  it("compare before main: the kept compare re-emits normalized and matches", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    // No main yet: the compare parses raw, and nothing matches.
    expect(types()).toEqual(["parsed"]);
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    // The main's arrival re-emits the compare (now normalized to its profile)
    // and runs the match — load order must not change the outcome.
    expect(types()).toEqual(["parsed", "parsed", "parsed", "matching", "matched"]);
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I1@", compareId: "@P1@" }]);
  });

  it("a compare that fails to normalize against a new main fails the compare slot, not the main", async () => {
    // A table compare, because its announced dataset is the worker's own
    // object (a GEDCOM compare's never travels): breaking it breaks the kept
    // compare, so its re-normalization throws once the main lands.
    const index =
      "zp. št.;župnija;datum poroke;naslov;ime ženina;priimek ženina;ime neveste;priimek neveste;opombe\r\n" +
      "1;Trbovlje;1875-04-11;Dol 3;Janez;Novak;Marija;Kralj;\r\n";
    const send = await freshWorker();
    send({ type: "parseCsv", fileName: "b.csv", buffer: enc(index) });
    await flush();
    const parsedCompare = posted[0];
    if (parsedCompare.type !== "parsed" || !parsedCompare.dataset) throw new Error("expected a parsed table compare");
    Object.defineProperty(parsedCompare.dataset, "records", { get() { throw new Error("boom"); } });
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    expect(types()).toEqual(["parsed", "parsed", "error"]);
    expect(posted[1]).toMatchObject({ type: "parsed", role: "main", fileName: "a.ged" });
    expect(posted[2]).toMatchObject({ type: "error", role: "compare", fileName: "b.csv" });
  });

  it("a GEDCOM dataset never travels; the main's profile and the compare's consolidation do", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    const [main, compare] = posted;
    if (main.type !== "parsed" || compare.type !== "parsed") throw new Error("expected two parsed");
    expect(main.dataset).toBeUndefined();
    expect(main.profile).toBeDefined();
    expect(compare.dataset).toBeUndefined();
    expect(compare.report).toBeDefined();
  });

  it("a compare loaded after patchMain matches against the edited main", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    // The main thread renamed @I1@'s person and added @I7@, the compare's twin.
    const live = buildDataset(parseGedcom(enc(MAIN)));
    const twin = parseGedcom(enc(wrap("0 @I7@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n"))).records[1];
    live.records.find((r) => r.xref === "@I1@")!.children[0].value = "Marija /Kos/";
    live.records.splice(live.records.length - 1, 0, twin);
    send({ type: "patchMain", patch: recordsPatch(live, new Set(["@I1@", "@I7@"]))! });
    expect(types()).toEqual(["parsed"]); // silent
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I7@", compareId: "@P1@" }]);
  });

  it("rematch scores the patched main against the kept compare, re-announcing nothing", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I1@", compareId: "@P1@" }]);
    // Edited in the app: @I1@ became someone else, @I7@ is the compare's twin.
    const live = buildDataset(parseGedcom(enc(MAIN)));
    const twin = parseGedcom(enc(wrap("0 @I7@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n"))).records[1];
    live.records.find((r) => r.xref === "@I1@")!.children[0].value = "Marija /Kos/";
    live.records.splice(live.records.length - 1, 0, twin);
    send({ type: "patchMain", patch: recordsPatch(live, new Set(["@I1@", "@I7@"]))! });
    posted = [];
    send({ type: "rematch" });
    expect(types()).toEqual(["matching", "matched"]);
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I7@", compareId: "@P1@" }]);
  });

  it("a patch the main does not take asks for the whole main and holds what follows", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    posted = [];
    // Made against a file this worker never held.
    const other = buildDataset(parseGedcom(enc(MAIN2)));
    send({ type: "patchMain", patch: recordsPatch(other, new Set(["@I9@"]))! });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    // Made before the whole main below was sent: that main supersedes it.
    send({ type: "patchMain", patch: recordsPatch(buildDataset(parseGedcom(enc(MAIN))), new Set(["@I1@"]))! });
    expect(types()).toEqual(["mainOutOfStep"]); // the compare waits
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN2), silent: true });
    expect(types()).toEqual(["mainOutOfStep", "parsed", "matching", "matched"]);
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I2@", compareId: "@P1@" }]);
  });

  it("replacing the main re-matches the kept compare against the new file", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    posted = [];
    send({ type: "parse", role: "main", fileName: "a2.ged", buffer: enc(MAIN2) });
    expect(types()).toEqual(["parsed", "parsed", "matching", "matched"]);
    // The result references the new main's xrefs, not the replaced file's.
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I2@", compareId: "@P1@" }]);
  });

  it("a silent main re-feed rebuilds state without re-announcing the main", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    posted = [];
    // The hard-abort recovery path: a fresh worker is fed the kept main
    // silently so the main thread's slot (and edit tracking) stay untouched.
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN), silent: true });
    expect(types()).toEqual(["parsed", "matching", "matched"]); // compare re-emit only, no parsed(main)
    expect(posted[0]).toMatchObject({ type: "parsed", role: "compare" });
  });

  it("setStart re-ranks the last result as a fresh matching/matched cycle", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    posted = [];
    send({ type: "setStart", id: "@I1@" });
    expect(types()).toEqual(["matching", "matched"]);
    posted = [];
    // Clearing the start person re-ranks back too.
    send({ type: "setStart", id: "" });
    expect(types()).toEqual(["matching", "matched"]);
  });

  it("clearCompare forgets the incoming file so a main reload matches nothing", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    posted = [];
    send({ type: "clearCompare" });
    expect(types()).toEqual([]); // no response by contract
    send({ type: "parse", role: "main", fileName: "a2.ged", buffer: enc(MAIN2) });
    // Only the new main parses — the old compare must not resurrect.
    expect(types()).toEqual(["parsed"]);
  });

  it("consolidates incoming duplicates, re-emits the cleaned compare, then matches", async () => {
    // Two incoming records that are the same person (both pair with the one
    // main Janez) are merged into one before the result is announced. The
    // whole session then reads from the consolidated compare, so the exact
    // sequence — parsed(compare) again, with the consolidation counted in its
    // report, and only then matched — is the contract App.tsx builds on.
    const compareDup = wrap(
      "0 @P1@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n" +
        "0 @P2@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n1 DEAT\n2 DATE 1 MAR 1900\n",
    );
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(compareDup) });
    expect(types()).toEqual(["parsed", "parsed", "matching", "parsed", "matched"]);
    const reEmit = posted[3];
    if (reEmit.type !== "parsed") throw new Error("expected a parsed re-emit");
    expect(reEmit.report?.consolidatedDuplicates).toBe(1);
    // The re-announcement carries the clusters for the main thread to replay
    // on its own copy (see localLoad.test.ts), never the dataset itself.
    expect(reEmit.dataset).toBeUndefined();
    const pairs = lastMatched()!.individuals;
    expect(pairs).toHaveLength(1);
    const survivor = pairs[0].compareId;
    expect(reEmit.consolidated).toEqual([{ keepId: survivor, mergeIds: [survivor === "@P1@" ? "@P2@" : "@P1@"] }]);
  });

  it("a parish-register index CSV goes through the ordinary matching engine", async () => {
    // The matches CSV names its own main-side person and is resolved pair by
    // pair; a parish index is a whole register and says nothing about the
    // reader's tree, so it must reach `matchDatasets` exactly as a GEDCOM
    // compare file does — which is what makes its people, and the parents its
    // notes name, candidates at all.
    const index =
      "zp. št.;župnija;datum poroke;naslov;ime ženina;priimek ženina;ime neveste;priimek neveste;opombe\r\n" +
      '1;Trbovlje;1875-04-11;Dol 3;Janez;Novak;Marija;Kralj;"Ženin: 25 let; starša Jakob Novak in Ana Kos."\r\n';
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    posted = [];
    send({ type: "parseCsv", fileName: "Indeks P Trbovlje.csv", buffer: enc(index) });
    await flush();
    expect(types()).toEqual(["parsed", "matching", "matched"]);
    const compare = posted[0];
    if (compare.type !== "parsed") throw new Error("expected the compare slot to parse");
    // Groom, bride and the two parents his note names — and the dataset
    // itself travels, since only the worker can build one from a table.
    expect(compare.dataset!.individuals.size).toBe(4);
    expect(lastMatched()?.individuals[0]).toMatchObject({ mainId: "@I1@" });
  });

  it("the incoming file chosen last is the one that lands", async () => {
    // Reading a table is asynchronous, and the app only tears the worker down
    // when a match is in flight — so two files picked in quick succession are
    // both in flight here. Whichever finishes reading first, the slot must end
    // up holding the one the reader chose last.
    const index = (parish: string, groom: string) =>
      "zp. št.;župnija;datum poroke;naslov;ime ženina;priimek ženina;ime neveste;priimek neveste;opombe\r\n" +
      `1;${parish};1875-04-11;Dol 3;${groom};Novak;Marija;Kralj;\r\n`;
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    posted = [];
    send({ type: "parseCsv", fileName: "first.csv", buffer: enc(index("Trbovlje", "Janez")) });
    send({ type: "parseCsv", fileName: "second.csv", buffer: enc(index("Kranj", "Peter")) });
    await flush();
    const parsed = posted.filter((m) => m.type === "parsed");
    expect(parsed).toHaveLength(1);
    if (parsed[0].type !== "parsed") throw new Error("expected a parsed compare");
    expect(parsed[0].fileName).toBe("second.csv");
    const names = [...parsed[0].dataset!.individuals.values()].map((i) => i.names[0]?.given);
    expect(names).toContain("Peter");
    expect(names).not.toContain("Janez");
  });

  it("an unreadable matches CSV fails the compare slot, not the worker", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    posted = [];
    send({ type: "parseCsv", fileName: "junk.csv", buffer: enc("this;is;no;matches;csv\n1;2;3;4;5\n") });
    await flush();
    expect(types()).toEqual(["error"]);
    expect(posted[0]).toMatchObject({ type: "error", role: "compare", fileName: "junk.csv" });
    // The worker survives: the main is still loaded and a real compare works.
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    expect(types()).toEqual(["error", "parsed", "matching", "matched"]);
  });

  it("a match-pipeline throw is matchFailed, never a parse error", async () => {
    vi.doMock("../match/engine", () => ({
      matchDatasetsInSteps: function* () {
        throw new Error("boom");
      },
      pairExplainer: () => () => undefined,
    }));
    try {
      const send = await freshWorker();
      send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
      send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
      // Both slots parsed fine; only the match failed. An `error` here would
      // make the app fail a healthy slot and evict its cached file.
      expect(types()).toEqual(["parsed", "parsed", "matching", "matchFailed"]);
      expect(posted[3]).toMatchObject({ type: "matchFailed", message: "boom" });
    } finally {
      vi.doUnmock("../match/engine");
    }
  });
});

describe("gedcom.worker releaseMain", () => {
  it("lets the main go while no compare is held: a compare then waits for the main to be sent again", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "releaseMain" });
    expect(types()).toEqual(["parsed"]);

    // As the app does before an incoming file: the main first, silently.
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN), silent: true });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    expect(types()).toEqual(["parsed", "parsed", "matching", "matched"]);
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I1@", compareId: "@P1@" }]);
  });

  it("matches nothing against a main it has let go", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "releaseMain" });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    expect(types()).not.toContain("matched");
  });

  it("keeps the main while a compare is held", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    send({ type: "releaseMain" });
    posted.length = 0;
    send({ type: "rematch" });
    expect(types()).toEqual(["matching", "matched"]);
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I1@", compareId: "@P1@" }]);
  });
});

describe("gedcom.worker long match passes", () => {
  // Enough incoming people for the scoring pass to pause several times, and a
  // clock that jumps a second at every reading: every pause ends a slice.
  // Distinct people (no two the same, so none are consolidated as incoming
  // duplicates), plus the main's one person.
  const letters = (i: number) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));
  const MANY = wrap(
    "0 @P@ INDI\n1 NAME Janez /Novak/\n1 SEX M\n1 BIRT\n2 DATE 2 FEB 1850\n" +
      Array.from({ length: 300 }, (_, i) => `0 @P${i}@ INDI\n1 NAME Peter /Kr${letters(i)}/\n1 SEX M\n1 BIRT\n2 DATE ${1500 + i}\n`).join(""),
  );
  const slowClock = () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 1000));
  };
  /** Run the worker's paused slices until a message of this type is posted. */
  const until = async (type: WorkerResponse["type"]) => {
    for (let i = 0; i < 100 && !types().includes(type); i++) await flush();
    expect(types()).toContain(type);
  };
  afterEach(() => vi.restoreAllMocks());

  it("reports progress between slices and ends with the one-slice result", async () => {
    let send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(MANY) });
    const whole = lastMatched();
    expect(whole?.individuals.length).toBe(1);

    vi.resetModules();
    slowClock();
    send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(MANY) });
    expect(types()).not.toContain("matched"); // paused, not finished
    await until("matched");
    const progress = posted.filter((m) => m.type === "matchProgress");
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.every((m, i) => m.total === 301 && (i === 0 || m.done > progress[i - 1].done))).toBe(true);
    expect(types().slice(0, 3)).toEqual(["parsed", "parsed", "matching"]);
    expect(types().at(-1)).toBe("matched");
    expect(lastMatched()).toEqual(whole);
  });

  it("cancelMatch stops the pass without a result and keeps the one from before", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(MANY) });
    const before = lastMatched();
    slowClock();
    posted.length = 0;
    send({ type: "rematch" });
    send({ type: "cancelMatch" });
    await until("matchCancelled");
    await flush();
    expect(types()).not.toContain("matched");
    expect(types().at(-1)).toBe("matchCancelled");
    // The earlier list is still the worker's: a start person re-ranks it.
    posted.length = 0;
    send({ type: "setStart", id: "@I1@" });
    expect(types()).toEqual(["matching", "matched"]);
    expect(posted[1]).toMatchObject({ type: "matched", ranking: expect.anything() });
    expect(before?.individuals).toMatchObject([{ mainId: "@I1@" }]);
  });

  it("a request that arrives during a paused pass waits for it to end", async () => {
    slowClock();
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(MANY) });
    send({ type: "setStart", id: "@I1@" });
    await until("matched");
    for (let i = 0; i < 5; i++) await flush();
    const ends = types().filter((t) => t === "matching" || t === "matched");
    // The pass's own result first, then the start person's re-rank of it.
    expect(ends).toEqual(["matching", "matched", "matching", "matched"]);
    expect(posted.at(-1)).toMatchObject({ type: "matched", ranking: expect.anything() });
  });

  it("a cancelled first match starts again as a first match", async () => {
    slowClock();
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(MANY) });
    send({ type: "cancelMatch" });
    await until("matchCancelled");
    expect(types()).not.toContain("matched");
    posted.length = 0;
    send({ type: "rematch", first: true });
    await until("matched");
    expect(types()[0]).toBe("matching");
    expect(lastMatched()?.individuals).toMatchObject([{ mainId: "@I1@", compareId: "@P@" }]);
  });

  it("cancelMatch with no pass in flight answers nothing", async () => {
    const send = await freshWorker();
    send({ type: "parse", role: "main", fileName: "a.ged", buffer: enc(MAIN) });
    send({ type: "parse", role: "compare", fileName: "b.ged", buffer: enc(COMPARE) });
    posted.length = 0;
    send({ type: "cancelMatch" });
    await flush();
    expect(posted).toEqual([]);
  });
});
