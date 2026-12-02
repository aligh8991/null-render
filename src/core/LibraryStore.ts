export interface LibraryItem {
  id: string;
  name: string;
  size: number;
  type: string;
  savedAt: number;
  duration: number;
  sampleRate: number;
  exactness: string;
  summary: string;
  file: Blob;
}

/** On-device library: original files plus a one-line summary, kept in IndexedDB (survives reloads, works offline). */
export class LibraryStore {
  private db: Promise<IDBDatabase> | null = null;
  private static readonly STORE = "tracks";

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise((resolve, reject) => {
        const req = indexedDB.open("null-render", 1);
        req.onupgradeneeded = () => req.result.createObjectStore(LibraryStore.STORE, { keyPath: "id" });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("Library storage is unavailable"));
      });
    }
    return this.db;
  }

  private async tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(LibraryStore.STORE, mode);
      const r = run(t.objectStore(LibraryStore.STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error ?? new Error("Library write failed"));
      t.onabort = () => reject(t.error ?? new Error("Library storage is full or blocked"));
    });
  }

  async list(): Promise<LibraryItem[]> {
    const all = await this.tx<LibraryItem[]>("readonly", (s) => s.getAll());
    return all.sort((a, b) => b.savedAt - a.savedAt);
  }
  get(id: string): Promise<LibraryItem | undefined> { return this.tx("readonly", (s) => s.get(id)); }
  async put(item: LibraryItem): Promise<void> { await this.tx("readwrite", (s) => s.put(item)); }
  async remove(id: string): Promise<void> { await this.tx("readwrite", (s) => s.delete(id)); }

  /** Asks the browser not to evict the library under storage pressure. */
  async persist(): Promise<boolean> {
    try { return (await navigator.storage?.persist?.()) ?? false; } catch { return false; }
  }
  async usage(): Promise<{ used: number; quota: number } | null> {
    try { const e = await navigator.storage?.estimate?.(); return e ? { used: e.usage ?? 0, quota: e.quota ?? 0 } : null; } catch { return null; }
  }

  static newId(): string {
    return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}
