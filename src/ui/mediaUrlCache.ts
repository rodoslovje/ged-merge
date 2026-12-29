/**
 * The object URLs one media folder's files are shown through, keyed by the
 * path the GEDCOM gives — with negative entries (null) for paths known to be
 * absent, so an unresolvable file is not probed again on every lookup.
 *
 * Two asks for the same file while the first is still looking share its
 * answer, so only one URL is made. {@link clear} starts a new generation: a
 * lookup still running from before it (in the folder just closed or replaced)
 * is dropped when it lands, its URL revoked, rather than stored as the new
 * folder's picture.
 */
export class MediaUrlCache {
  private urls = new Map<string, string | null>();
  private pending = new Map<string, Promise<string | null>>();

  /** The URL for `path`, looking it up with `lookup` on a miss. `lookup`
   *  answers undefined when it could not ask (no permission yet): not a miss
   *  to remember. */
  resolve(path: string, lookup: (path: string) => Promise<Blob | null | undefined>): Promise<string | null> {
    const cached = this.urls.get(path);
    if (cached !== undefined) return Promise.resolve(cached); // hit, including a known miss
    const inflight = this.pending.get(path);
    if (inflight) return inflight;
    const urls = this.urls;
    const pending = this.pending;
    const promise = lookup(path)
      .then((file) => {
        if (this.urls !== urls) return null; // the folder changed meanwhile
        if (file === undefined) return null;
        const url = file ? URL.createObjectURL(file) : null;
        urls.set(path, url);
        return url;
      })
      .finally(() => {
        if (pending.get(path) === promise) pending.delete(path);
      });
    pending.set(path, promise);
    return promise;
  }

  /** Forget what is known of `path`, so the next ask looks again. */
  forget(path: string): void {
    this.urls.delete(path);
  }

  /** Revoke every URL and start afresh, for another folder or none. */
  clear(): void {
    for (const url of this.urls.values()) if (url) URL.revokeObjectURL(url);
    this.urls = new Map();
    this.pending = new Map();
  }
}
