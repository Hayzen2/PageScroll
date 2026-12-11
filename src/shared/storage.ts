import type { CaptureEdits, CaptureRecord, CaptureSummary, Redaction, RedactionChange } from '../types/capture.js';
/* Shared local capture storage. No network access is used. */
export const DB_NAME = 'pagescroll-local-v1';
const CAPTURES = 'captures';
const CHECKPOINTS = 'capture-checkpoints';
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(CAPTURES)) req.result.createObjectStore(CAPTURES, { keyPath: 'id' });
      req.result.createObjectStore(CHECKPOINTS, { keyPath: 'id' });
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
      const req = operation(tx.objectStore(stores[0]), tx);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = tx.onerror = () => reject(tx.error || req?.error || new Error('Storage failed'));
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
      return store.put(record);
    },
    [CAPTURES, CHECKPOINTS],
  );
export const saveCaptureCheckpoint = (record: CaptureRecord) =>
  dbRequest('readwrite', store => store.put(record), [CHECKPOINTS]);

/** Only the background worker's startup path may promote abandoned checkpoints. */
export async function recoverCaptureCheckpoints() {
  let count = 0;
  await dbRequest(
    'readwrite',
    (store, tx) => {
      const request = store.openCursor();
      const captures = tx.objectStore(CAPTURES);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const record = cursor.value as CaptureRecord;
        captures.put({ ...record, warning: 'Recovered a partial capture after an interruption.' });
        cursor.delete();
        cursor.continue();
        count++;
      };
      return request;
    },
    [CHECKPOINTS, CAPTURES],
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
export const deleteCapture = (id: string) => dbRequest('readwrite', s => s.delete(id));
export const snapshotCaptures = () => dbRequest<CaptureRecord[]>('readonly', store => store.getAll());

/** Add a validated backup in one transaction. A checkpoint can later be promoted to the library. */
export async function restoreCaptures(records: readonly CaptureRecord[]): Promise<number> {
  if (!records.length) return 0;
  let renamed = 0;
  await dbRequest(
    'readwrite',
    (store, tx) => {
      const savedKeys = store.getAllKeys();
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
          store.add({ ...record, id });
          used.add(id);
        }
      };
      return checkpointKeys;
    },
    [CAPTURES, CHECKPOINTS],
  );
  return renamed;
}

// Read only metadata and a reference to the first frame. No image decoding here.
export async function listCaptures(): Promise<CaptureSummary[]> {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const items: CaptureSummary[] = [],
        tx = db.transaction(CAPTURES, 'readonly'),
        req = tx.objectStore(CAPTURES).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        const r = c.value as CaptureRecord,
          frames = r.frames || [];
        items.push({
          id: r.id,
          title: r.title || 'Untitled capture',
          url: r.url || '',
          created: r.created,
          width: r.width,
          height: r.height,
          kind: r.kind,
          warning: r.warning,
          screenCount: frames.length,
          bytes: frames.reduce((n, f) => n + (f.blob?.size || 0), 0),
          preview: frames[0]?.blob || null,
        });
        c.continue();
      };
      tx.oncomplete = () => resolve(items);
      tx.onabort = tx.onerror = () => reject(tx.error || req.error || new Error('Could not read library'));
    });
  } finally {
    db.close();
  }
}
/** Delete exactly these captures in one transaction. Callers pass the ids the
 * person confirmed, so a capture saved while a dialog was open is never removed. */
export async function deleteCaptures(ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const db = await openDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CAPTURES, 'readwrite');
      const store = tx.objectStore(CAPTURES);
      for (const id of ids) store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('Storage failed'));
    });
  } finally {
    db.close();
  }
}
