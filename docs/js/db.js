// IndexedDB storage for clip metadata and video blobs (works on iOS Safari and
// Android Chrome). Progress and settings live in localStorage (see app.js).

let DB_NAME = 'clip-scroller';
const DB_VERSION = 1;
let dbPromise = null;

/** Pick the database (one per module). Call before any other function here. */
export function useDatabase(name) {
  if (name !== DB_NAME) { DB_NAME = name; dbPromise = null; }
}

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('videos')) db.createObjectStore('videos');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Storage is busy in another tab; close other copies of the app'));
  });
  return dbPromise;
}

function run(stores, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(tx)).then((r) => { result = r; }, reject);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted (storage may be full)'));
  }));
}

const req2p = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export function getAllMeta() {
  return run(['meta'], 'readonly', (tx) => req2p(tx.objectStore('meta').getAll()));
}

export function videoKeys() {
  return run(['videos'], 'readonly', (tx) => req2p(tx.objectStore('videos').getAllKeys()));
}

export function getVideo(id) {
  return run(['videos'], 'readonly', (tx) => req2p(tx.objectStore('videos').get(id)));
}

/** Store a clip's metadata and (optionally) its video in one transaction. */
export function putClip(meta, blob) {
  return run(['meta', 'videos'], 'readwrite', (tx) => {
    tx.objectStore('meta').put(meta);
    if (blob) tx.objectStore('videos').put(blob, meta.id);
  });
}

/**
 * Move clips to new ids: moves = [{ from, to, meta }]. The videos are read first, then all
 * moves are written in one transaction, so swapped ids (A -> B, B -> A) work.
 */
export async function renameClips(moves) {
  if (!moves.length) return;
  const blobs = await run(['videos'], 'readonly', (tx) => Promise.all(moves.map((m) => req2p(tx.objectStore('videos').get(m.from)))));
  await run(['meta', 'videos'], 'readwrite', (tx) => {
    for (const m of moves) { tx.objectStore('meta').delete(m.from); tx.objectStore('videos').delete(m.from); }
    moves.forEach((m, i) => {
      tx.objectStore('meta').put(m.meta);
      if (blobs[i]) tx.objectStore('videos').put(blobs[i], m.to);
    });
  });
}

export function deleteClip(id) {
  return run(['meta', 'videos'], 'readwrite', (tx) => {
    tx.objectStore('meta').delete(id);
    tx.objectStore('videos').delete(id);
  });
}

export function clearAll() {
  return run(['meta', 'videos'], 'readwrite', (tx) => {
    tx.objectStore('meta').clear();
    tx.objectStore('videos').clear();
  });
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch { /* ignore */ }
  return false;
}

export async function storageInfo() {
  const info = { persisted: false, usage: null, quota: null };
  try {
    if (navigator.storage?.persisted) info.persisted = await navigator.storage.persisted();
    if (navigator.storage?.estimate) {
      const e = await navigator.storage.estimate();
      info.usage = e.usage ?? null;
      info.quota = e.quota ?? null;
    }
  } catch { /* ignore */ }
  return info;
}
