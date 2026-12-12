import type { CaptureEdits, CaptureRecord, CaptureSummary, Redaction, RedactionChange } from '../types/capture.js';
/* Shared local capture storage. No network access is used. */
export const DB_NAME = 'pagescroll-local-v1';
const CAPTURES = 'captures';
const CHECKPOINTS = 'capture-checkpoints';
const CHECKPOINT_FRAMES = 'checkpoint-frames';
const SUMMARIES = 'capture-summaries';
const PREVIEWS = 'capture-previews';

type CheckpointMetadata = Omit<CaptureRecord, 'frames'>;
type StoredPreview = { blob: Blob; key: string; ready?: true };
const checkpointFrameKeys = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

function savePreview(store: IDBObjectStore, id: string, blob?: Blob | null): string | null {
  if (!blob) {
    store.delete(id);
    return null;
  }
  const key = crypto.randomUUID();
  store.put({ blob, key } satisfies StoredPreview, id);
  return key;
}

function summarizeCapture(record: CaptureRecord, previews: IDBObjectStore): CaptureSummary {
  const frames = record.frames || [];
  return {
    id: record.id,
    title: record.title || 'Untitled capture',
    url: record.url || '',
    created: record.created,
    width: record.width,
    height: record.height,
    kind: record.kind,
    warning: record.warning,
    screenCount: frames.length,
    bytes: frames.reduce((total, frame) => total + (frame.blob?.size || 0), 0),
    thumbnailKey: savePreview(previews, record.id, frames[0]?.blob),
  };
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 5);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CHECKPOINTS)) db.createObjectStore(CHECKPOINTS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(CHECKPOINT_FRAMES)) db.createObjectStore(CHECKPOINT_FRAMES);
      const previews = db.createObjectStore(PREVIEWS);
      if (db.objectStoreNames.contains(SUMMARIES)) {
        const summaries = req.transaction!.objectStore(SUMMARIES).openCursor();
        summaries.onsuccess = () => {
          const cursor = summaries.result;
          if (!cursor) return;
          const { preview, ...summary } = cursor.value as Omit<CaptureSummary, 'thumbnailKey'> & {
            preview: Blob | null;
          };
          cursor.update({ ...summary, thumbnailKey: savePreview(previews, summary.id, preview) });
          cursor.continue();
        };
        return;
      }
      const summaries = db.createObjectStore(SUMMARIES, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(CAPTURES)) {
        db.createObjectStore(CAPTURES, { keyPath: 'id' });
        return;
      }
      // Backfill once in the same upgrade transaction as the schema change.
      const captures = req.transaction!.objectStore(CAPTURES).openCursor();
      captures.onsuccess = () => {
        const cursor = captures.result;
        if (!cursor) return;
        summaries.add(summarizeCapture(cursor.value as CaptureRecord, previews));
        cursor.continue();
      };
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}
async function dbRequest<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore, tx: IDBTransaction) => IDBRequest<T>,
  stores = [CAPTURES],
): Promise<T> {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let req: IDBRequest<T>;
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error || new Error('Storage failed'));
      try {
        req = operation(tx.objectStore(stores[0]), tx);
      } catch (error) {
        reject(error);
        tx.abort();
      }
    });
  } finally {
    db.close();
  }
}
export const getCapture = (id: string | null) =>
  id === null ? Promise.resolve(undefined) : dbRequest<CaptureRecord | undefined>('readonly', s => s.get(id));
export const saveCapture = (record: CaptureRecord) =>
  dbRequest(
    'readwrite',
    (store, tx) => {
      tx.objectStore(CHECKPOINTS).delete(record.id);
      tx.objectStore(CHECKPOINT_FRAMES).delete(checkpointFrameKeys(record.id));
      tx.objectStore(SUMMARIES).put(summarizeCapture(record, tx.objectStore(PREVIEWS)));
      return store.put(record);
    },
    [CAPTURES, CHECKPOINTS, CHECKPOINT_FRAMES, SUMMARIES, PREVIEWS],
  );
export const saveCaptureCheckpoint = ({ frames, ...metadata }: CaptureRecord, start: number) =>
  dbRequest(
    'readwrite',
    (store, tx) => {
      const pending = tx.objectStore(CHECKPOINT_FRAMES);
      frames.forEach((frame, index) => pending.put(frame, [metadata.id, start + index]));
      return store.put(metadata);
    },
    [CHECKPOINTS, CHECKPOINT_FRAMES],
  );

/** Only the background worker's startup path may promote abandoned checkpoints. */
export async function recoverCaptureCheckpoints() {
  let count = 0;
  await dbRequest(
    'readwrite',
    (store, tx) => {
      const request = store.openCursor();
      const captures = tx.objectStore(CAPTURES);
      const summaries = tx.objectStore(SUMMARIES);
      const pending = tx.objectStore(CHECKPOINT_FRAMES);
      const previews = tx.objectStore(PREVIEWS);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const metadata = cursor.value as CheckpointMetadata | CaptureRecord;
        const keys = checkpointFrameKeys(metadata.id);
        const promote = (frames: CaptureRecord['frames']) => {
          const record: CaptureRecord = {
            ...metadata,
            frames,
            warning: 'Recovered a partial capture after an interruption.',
          };
          captures.put(record);
          summaries.put(summarizeCapture(record, previews));
          pending.delete(keys);
          cursor.delete();
          cursor.continue();
          count++;
        };
        if ('frames' in metadata) {
          promote(metadata.frames);
        } else {
          const frames = pending.getAll(keys);
          frames.onsuccess = () => promote(frames.result as CaptureRecord['frames']);
        }
      };
      return request;
    },
    [CHECKPOINTS, CHECKPOINT_FRAMES, CAPTURES, SUMMARIES, PREVIEWS],
  );
  return count;
}
export async function saveCaptureEdits(
  id: string,
  edits: Omit<CaptureEdits, 'redactions'>,
  change?: RedactionChange,
): Promise<Redaction[] | undefined> {
  let redactions: Redaction[] | undefined;
  await dbRequest<CaptureRecord | undefined>('readwrite', store => {
    const request = store.get(id) as IDBRequest<CaptureRecord | undefined>;
    request.onsuccess = () => {
      const capture = request.result;
      if (!capture) return;
      redactions = capture.edits?.redactions ?? [];
      if (change && 'add' in change) redactions = [...redactions, change.add];
      if (change && 'update' in change)
        redactions = redactions.map(box => (box.id === change.update.id ? change.update : box));
      if (change && 'remove' in change) redactions = redactions.filter(box => box.id !== change.remove);
      store.put({ ...capture, edits: { ...edits, redactions } });
    };
    return request;
  });
  return redactions;
}
export const deleteCapture = (id: string) => deleteCaptures([id]);
export const snapshotCaptures = () => dbRequest<CaptureRecord[]>('readonly', store => store.getAll());

/** Add a validated backup in one transaction. A checkpoint can later be promoted to the library. */
export async function restoreCaptures(records: readonly CaptureRecord[]): Promise<number> {
  if (!records.length) return 0;
  let renamed = 0;
  await dbRequest(
    'readwrite',
    (store, tx) => {
      const savedKeys = store.getAllKeys();
      const summaries = tx.objectStore(SUMMARIES);
      const previews = tx.objectStore(PREVIEWS);
      // Requests in this transaction finish in order, so savedKeys is ready in this handler.
      const checkpointKeys = tx.objectStore(CHECKPOINTS).getAllKeys();
      checkpointKeys.onsuccess = () => {
        const used = new Set([...savedKeys.result, ...checkpointKeys.result]);
        const reserved = new Set(records.map(record => record.id));
        for (const record of records) {
          let id = record.id;
          if (used.has(id)) {
            do id = crypto.randomUUID();
            while (used.has(id) || reserved.has(id));
            renamed++;
          }
          const restored = { ...record, id };
          store.add(restored);
          summaries.add(summarizeCapture(restored, previews));
          used.add(id);
        }
      };
      return checkpointKeys;
    },
    [CAPTURES, CHECKPOINTS, SUMMARIES, PREVIEWS],
  );
  return renamed;
}

export const listCaptures = () => dbRequest<CaptureSummary[]>('readonly', store => store.getAll(), [SUMMARIES]);

export async function getCaptureThumbnail(id: string, key: string): Promise<Blob | undefined> {
  const preview = await dbRequest<StoredPreview | undefined>('readonly', store => store.get(id), [PREVIEWS]);
  if (preview?.key !== key) return;
  if (preview.ready) return preview.blob;
  const bitmap = await createImageBitmap(preview.blob);
  let blob: Blob;
  try {
    const w = Math.min(bitmap.width, bitmap.height * 1.6);
    const h = w / 1.6;
    const scale = Math.min(1, 480 / w);
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Thumbnail canvas context unavailable.');
    ctx.drawImage(bitmap, (bitmap.width - w) / 2, 0, w, h, 0, 0, canvas.width, canvas.height);
    blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
  } finally {
    bitmap.close();
  }
  await dbRequest<StoredPreview | undefined>(
    'readwrite',
    store => {
      const current = store.get(id) as IDBRequest<StoredPreview | undefined>;
      current.onsuccess = () => {
        // A deleted or replaced capture may have changed while the image was decoding.
        if (current.result?.key === key && !current.result.ready)
          store.put({ blob, key, ready: true } satisfies StoredPreview, id);
      };
      return current;
    },
    [PREVIEWS],
  ).catch(() => {}); // A thumbnail can still be shown if saving it fails.
  return blob;
}

/** Delete exactly these captures in one transaction. Callers pass the ids the
 * person confirmed, so a capture saved while a dialog was open is never removed. */
export async function deleteCaptures(ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const db = await openDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([CAPTURES, SUMMARIES, PREVIEWS], 'readwrite');
      const captures = tx.objectStore(CAPTURES);
      const summaries = tx.objectStore(SUMMARIES);
      const previews = tx.objectStore(PREVIEWS);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('Storage failed'));
      try {
        for (const id of ids) {
          captures.delete(id);
          summaries.delete(id);
          previews.delete(id);
        }
      } catch (error) {
        reject(error);
        tx.abort();
      }
    });
  } finally {
    db.close();
  }
}
