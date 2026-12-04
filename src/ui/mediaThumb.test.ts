import { describe, expect, it } from "vitest";
import { queueThumb, thumbSize, THUMB_PX } from "./mediaThumb";

describe("thumbSize", () => {
  it("brings the shorter side down to the preview size, keeping the shape", () => {
    expect(thumbSize(4000, 3000)).toEqual({ width: Math.round((4000 * THUMB_PX) / 3000), height: THUMB_PX });
    expect(thumbSize(3000, 6000)).toEqual({ width: THUMB_PX, height: 2 * THUMB_PX });
  });

  it("never enlarges a small image", () => {
    expect(thumbSize(120, 80)).toEqual({ width: 120, height: 80 });
  });
});

describe("queueThumb", () => {
  it("runs two tasks at a time and the rest as they finish", async () => {
    let running = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const task = (n: number) => async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => releases.push(resolve));
      running--;
      return n;
    };
    const jobs = [1, 2, 3, 4, 5].map((n) => queueThumb(task(n)));
    await Promise.resolve();
    expect(running).toBe(2);
    while (releases.length > 0) {
      releases.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(await Promise.all(jobs.map((j) => j.promise))).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
  });

  it("drops a waiting task on cancel, but not one already running", async () => {
    const releases: Array<() => void> = [];
    let ran = 0;
    const task = async () => {
      ran++;
      await new Promise<void>((resolve) => releases.push(resolve));
      return "done";
    };
    const first = queueThumb(task);
    const second = queueThumb(task);
    const third = queueThumb(task);
    expect(first.cancel()).toBe(false);
    expect(third.cancel()).toBe(true);
    expect(await third.promise).toBeNull();
    releases.forEach((release) => release());
    expect(await first.promise).toBe("done");
    expect(await second.promise).toBe("done");
    expect(ran).toBe(2);
  });

  it("resolves to null when the task throws, and keeps the queue moving", async () => {
    const failed = queueThumb(async () => { throw new Error("unreadable"); });
    expect(await failed.promise).toBeNull();
    expect(await queueThumb(async () => 7).promise).toBe(7);
  });
});
