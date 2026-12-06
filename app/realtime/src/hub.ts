/**
 * One Firestore listener per document per instance, shared by every stream that wants it.
 *
 * A thousand browsers looking at the same chunk cost one listener here, not a thousand: the hub keeps
 * the last value of each watched document and gives it at once to a new subscriber, so opening a
 * stream again after a pan reads nothing more from Firestore.
 */

export type DocData = Record<string, unknown> | null;
export type DocListener = (data: DocData) => void;
export type DocErrorListener = (error: unknown) => void;

/** Where documents come from: Firestore in production, an in-memory fake in the tests. */
export interface DocSource {
  watch(path: string, onData: (data: DocData) => void, onError: (error: unknown) => void): () => void;
}

interface Entry {
  listeners: Map<symbol, { onData: DocListener; onError?: DocErrorListener | undefined }>;
  stop: () => void;
  latest?: { data: DocData };
}

export class DocHub {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly source: DocSource) {}

  /** Calls `onData` with each value of the document at `path` (null: no document). */
  public subscribe(path: string, onData: DocListener, onError?: DocErrorListener): () => void {
    let entry = this.entries.get(path);
    if (!entry) {
      const created: Entry = { listeners: new Map(), stop: () => {} };
      this.entries.set(path, created);
      created.stop = this.source.watch(
        path,
        (data) => {
          created.latest = { data };
          for (const l of [...created.listeners.values()]) l.onData(data);
        },
        (error) => {
          // A failed Firestore listener stops for good: forget it, so the next subscriber opens a new one.
          if (this.entries.get(path) === created) this.entries.delete(path);
          for (const l of [...created.listeners.values()]) l.onError?.(error);
        }
      );
      entry = created;
    }

    const key = Symbol(path);
    entry.listeners.set(key, { onData, onError });
    if (entry.latest) onData(entry.latest.data);

    const owner = entry;
    return () => {
      if (!owner.listeners.delete(key)) return;
      if (owner.listeners.size === 0) {
        owner.stop();
        if (this.entries.get(path) === owner) this.entries.delete(path);
      }
    };
  }

  /** Number of documents listened to on Firestore (for logs and tests). */
  public watchedCount(): number {
    return this.entries.size;
  }
}
