/**
 * Small previews of media-folder images, for grids that show a whole folder
 * (the Add-media picker). An `<img>` pointed at the file itself keeps the full
 * original in memory — several hundred large scans at once run the tab out of
 * memory — so a grid cell shows a downscaled copy instead, made only when the
 * cell scrolls into view and a few at a time.
 */

/** Shorter side of a preview, in pixels: twice the widest picker cell. */
export const THUMB_PX = 256;

/** How many originals are decoded at once; each is briefly held at full size. */
const MAX_PARALLEL = 2;

interface Job {
  run: () => Promise<void>;
  cancelled: boolean;
}

let active = 0;
const waiting: Job[] = [];

function pump(): void {
  while (active < MAX_PARALLEL && waiting.length > 0) {
    const job = waiting.shift()!;
    if (job.cancelled) continue;
    active++;
    void job.run().finally(() => {
      active--;
      pump();
    });
  }
}

/**
 * Queue `task` behind the ones already waiting, at most `MAX_PARALLEL` running
 * at a time. `cancel` drops it if it has not started (the cell scrolled away),
 * and the promise then resolves to null; a task that throws resolves to null too.
 */
export function queueThumb<T>(task: () => Promise<T>): { promise: Promise<T | null>; cancel: () => boolean } {
  let settle!: (value: T | null) => void;
  const promise = new Promise<T | null>((resolve) => { settle = resolve; });
  let started = false;
  const job: Job = {
    cancelled: false,
    run: () => {
      started = true;
      return task().then(settle, () => settle(null));
    },
  };
  waiting.push(job);
  pump();
  return {
    promise,
    /** True when the task was dropped; false when it is already running or done. */
    cancel: () => {
      if (started) return false;
      job.cancelled = true;
      settle(null);
      return true;
    },
  };
}

/** The size an image of `width`×`height` is drawn at so that its shorter side
 *  is `THUMB_PX` — never enlarged, and never below one pixel. */
export function thumbSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, THUMB_PX / Math.max(1, Math.min(width, height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * An object URL of a downscaled JPEG copy of `file`, or null when the browser
 * cannot decode it (a TIFF, a damaged file). The caller revokes the URL.
 */
export async function makeThumbUrl(file: Blob): Promise<string | null> {
  if (typeof createImageBitmap !== "function") return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    const { width, height } = thumbSize(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    // JPEG has no transparency: a see-through PNG gets paper white behind it.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
    return blob ? URL.createObjectURL(blob) : null;
  } finally {
    bitmap.close();
  }
}
