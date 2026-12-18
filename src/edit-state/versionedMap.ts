let nextId = 0;

/**
 * A Map that counts its own changes, so a writer can tell cheaply whether it
 * changed since it last looked — the workspace cache rewrites the pre-edit
 * snapshots only when one did, instead of after every edit.
 */
export class VersionedMap<K, V> extends Map<K, V> {
  private readonly id = ++nextId;
  private version = 0;

  override set(key: K, value: V): this {
    this.version++;
    return super.set(key, value);
  }

  override delete(key: K): boolean {
    this.version++;
    return super.delete(key);
  }

  override clear(): void {
    this.version++;
    super.clear();
  }

  /** Differs whenever the contents may differ: another map, or a change. */
  token(): string {
    return `${this.id}.${this.version}`;
  }
}
