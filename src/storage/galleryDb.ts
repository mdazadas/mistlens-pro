import type { PhotoMetadata, PhotoRecord } from '../types';

const DB_NAME = 'mistlens-pro-db';
const DB_VERSION = 1;
const STORE_PHOTOS = 'photos';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PHOTOS)) {
        const store = db.createObjectStore(STORE_PHOTOS, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB.'));
    };
  });
  return dbPromise;
}

export async function savePhoto(record: PhotoRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PHOTOS, 'readwrite');
    tx.objectStore(STORE_PHOTOS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save photo locally.'));
    tx.onabort = () => reject(tx.error ?? new Error('Storage quota may be full.'));
  });
}

export async function getPhoto(id: string): Promise<PhotoRecord | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PHOTOS, 'readonly');
    const req = tx.objectStore(STORE_PHOTOS).get(id);
    req.onsuccess = () => resolve(req.result as PhotoRecord | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function listPhotos(): Promise<PhotoRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PHOTOS, 'readonly');
    const req = tx.objectStore(STORE_PHOTOS).getAll();
    req.onsuccess = () => {
      const rows = (req.result as PhotoRecord[]) || [];
      rows.sort((a, b) => b.createdAt - a.createdAt);
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function updatePhotoMeta(
  id: string,
  patch: Partial<PhotoMetadata> & { enhancedBlob?: Blob; thumbBlob?: Blob },
): Promise<PhotoRecord | null> {
  const existing = await getPhoto(id);
  if (!existing) return null;
  const updated: PhotoRecord = {
    ...existing,
    ...patch,
    enhancedSizeBytes: patch.enhancedBlob ? patch.enhancedBlob.size : existing.enhancedSizeBytes,
  };
  await savePhoto(updated);
  return updated;
}

export async function deletePhotoPermanent(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PHOTOS, 'readwrite');
    tx.objectStore(STORE_PHOTOS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function emptyTrash(): Promise<number> {
  const all = await listPhotos();
  const trashed = all.filter((p) => p.isDeleted);
  for (const p of trashed) {
    await deletePhotoPermanent(p.id);
  }
  return trashed.length;
}

export async function getStorageUsageBytes(): Promise<{
  appBytes: number;
  quotaBytes: number | null;
  usageBytes: number | null;
  photoCount: number;
}> {
  const all = await listPhotos();
  let appBytes = 0;
  for (const p of all) {
    appBytes += (p.originalBlob?.size || 0) + (p.enhancedBlob?.size || 0) + (p.thumbBlob?.size || 0);
  }
  let quotaBytes: number | null = null;
  let usageBytes: number | null = null;
  if (navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      quotaBytes = est.quota ?? null;
      usageBytes = est.usage ?? null;
    } catch {
      // ignore
    }
  }
  return { appBytes, quotaBytes, usageBytes, photoCount: all.length };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
