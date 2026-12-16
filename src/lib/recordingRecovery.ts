// Crash/refresh recovery for lesson recordings.
//
// MediaRecorder chunks normally live only in memory, so a page refresh
// during (or while paused in) a recording loses the whole lesson. We
// mirror every chunk into IndexedDB as it arrives. After a refresh the
// saved chunks can be downloaded as the recovered recording. The live
// recorder itself cannot be resumed after a refresh (the browser drops
// the screen/mic streams and a second MediaRecorder file cannot be
// appended to the first), so recovery = download what was saved, then
// start a fresh recording if the lesson continues.

export interface RecordingRecoveryMeta {
  code: string;
  sessionId: string;
  mimeType: string;
  seconds: number;
  status: 'recording' | 'paused';
  chunkCount: number;
  updatedAt: number;
}

const DB_NAME = 'teachboard-recording-recovery';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

function tx<T>(
  db: IDBDatabase,
  store: string,
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = run(t.objectStore(store));
    let result: T;
    req.onsuccess = () => { result = req.result; };
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error || new Error('IndexedDB transaction failed'));
    t.onabort = () => reject(t.error || new Error('IndexedDB transaction aborted'));
  });
}

const chunkKey = (sessionId: string, index: number) =>
  `${sessionId}:${String(index).padStart(8, '0')}`;

export async function saveRecoveryMeta(meta: RecordingRecoveryMeta): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'meta', 'readwrite', (s) => s.put(meta, meta.code));
  } finally {
    db.close();
  }
}

export async function saveRecoveryChunk(
  sessionId: string,
  index: number,
  blob: Blob
): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'chunks', 'readwrite', (s) => s.put(blob, chunkKey(sessionId, index)));
  } finally {
    db.close();
  }
}

export async function loadRecoveryMeta(
  code: string
): Promise<RecordingRecoveryMeta | null> {
  const db = await openDb();
  try {
    const meta = await tx<RecordingRecoveryMeta | undefined>(db, 'meta', 'readonly', (s) =>
      s.get(code)
    );
    if (!meta || meta.chunkCount <= 0) return null;
    if (Date.now() - meta.updatedAt > 7 * 24 * 60 * 60 * 1000) {
      await clearRecovery(code, meta.sessionId).catch(() => {});
      return null;
    }
    return meta;
  } finally {
    db.close();
  }
}

export async function loadRecoveryChunks(
  meta: RecordingRecoveryMeta
): Promise<Blob[]> {
  const db = await openDb();
  try {
    const chunks: Blob[] = [];
    for (let i = 0; i < meta.chunkCount; i++) {
      const blob = await tx<Blob | undefined>(db, 'chunks', 'readonly', (s) =>
        s.get(chunkKey(meta.sessionId, i))
      );
      if (!blob || blob.size <= 0) throw new Error(`Missing recovery chunk ${i}`);
      chunks.push(blob);
    }
    return chunks;
  } finally {
    db.close();
  }
}

export async function clearRecovery(code: string, sessionId?: string): Promise<void> {
  const db = await openDb();
  try {
    const meta = await tx<RecordingRecoveryMeta | undefined>(db, 'meta', 'readonly', (s) =>
      s.get(code)
    );
    const sid = sessionId || meta?.sessionId;
    // Never delete a newer session's meta (delayed cleanup race).
    if (meta && (!sessionId || meta.sessionId === sessionId)) {
      await tx(db, 'meta', 'readwrite', (s) => s.delete(code));
    }
    if (sid) {
      // Delete every chunk for this session by key prefix, including
      // orphans saved after the last meta write.
      await new Promise<void>((resolve, reject) => {
        const t = db.transaction('chunks', 'readwrite');
        const range = IDBKeyRange.bound(`${sid}:`, `${sid}:\uffff`);
        const req = t.objectStore('chunks').delete(range);
        req.onerror = () => reject(req.error || new Error('IndexedDB delete failed'));
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error || new Error('IndexedDB transaction failed'));
        t.onabort = () => reject(t.error || new Error('IndexedDB transaction aborted'));
      });
    }
  } finally {
    db.close();
  }
}
