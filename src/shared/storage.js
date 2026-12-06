/* Shared local capture storage. No network access is used. */
export const DB_NAME = 'pagescroll-local-v1';
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('captures', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function dbRequest(mode, operation) {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('captures', mode);
      const req = operation(tx.objectStore('captures'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onabort = tx.onerror = () => reject(tx.error || req?.error || new Error('Storage failed'));
    });
  }
  finally {
    db.close();
  }
}
export const getCapture = id => dbRequest('readonly', s => s.get(id));
export const saveCapture = record => dbRequest('readwrite', s => s.put(record));
export const deleteCapture = id => dbRequest('readwrite', s => s.delete(id));
// Read only metadata and a reference to the first frame. No image decoding here.
export async function listCaptures() {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const items = [], tx = db.transaction('captures', 'readonly'), req = tx.objectStore('captures').openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c)
          return;
        const r = c.value, frames = r.frames || [];
        items.push({ id: r.id, title: r.title || 'Untitled capture', url: r.url || '', created: r.created, width: r.width, height: r.height, kind: r.kind, warning: r.warning, screenCount: frames.length, bytes: frames.reduce((n, f) => n + (f.blob?.size || 0), 0), preview: frames[0]?.blob || null });
        c.continue();
      };
      tx.oncomplete = () => resolve(items);
      tx.onabort = tx.onerror = () => reject(tx.error || req.error || new Error('Could not read library'));
    });
  }
  finally {
    db.close();
  }
}
export const clearCaptures = () => dbRequest('readwrite', s => s.clear());
