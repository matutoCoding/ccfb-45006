/**
 * IndexedDB 持久化层。
 * 存病人、检查、瓦片 Blob、全景 Blob、拼接记录、标注与设置。
 * 所有图像以 Blob 形式存储，结构化数据里只保留 blobKey 引用。
 */
import type {
  Patient,
  Exam,
  TileRecord,
  PanoRecord,
  AnnotationRecord,
  AppSettings,
} from './types.ts';
import { uid } from './rng.ts';

const DB_NAME = 'fundus-station';
const DB_VERSION = 1;
const STORE = {
  patients: 'patients',
  exams: 'exams',
  tiles: 'tiles',
  panos: 'panos',
  annotations: 'annotations',
  settings: 'settings',
  blobs: 'blobs',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE.patients)) db.createObjectStore(STORE.patients, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.exams)) {
        const s = db.createObjectStore(STORE.exams, { keyPath: 'id' });
        s.createIndex('patientId', 'patientId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.tiles)) {
        const s = db.createObjectStore(STORE.tiles, { keyPath: 'id' });
        s.createIndex('examId', 'examId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.panos)) {
        const s = db.createObjectStore(STORE.panos, { keyPath: 'id' });
        s.createIndex('examId', 'examId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.annotations)) {
        const s = db.createObjectStore(STORE.annotations, { keyPath: 'id' });
        s.createIndex('examId', 'examId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.settings)) db.createObjectStore(STORE.settings, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.blobs)) db.createObjectStore(STORE.blobs, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export const db = {
  async put<T>(store: string, value: T): Promise<IDBValidKey> {
    return tx(store, 'readwrite', (s) => s.put(value as unknown as object));
  },
  async get<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
    return tx<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
  },
  async getAll<T>(store: string): Promise<T[]> {
    return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
  },
  async remove(store: string, key: IDBValidKey): Promise<void> {
    await tx(store, 'readwrite', (s) => s.delete(key));
  },
  async getAllByIndex<T>(store: string, index: string, value: IDBValidKey): Promise<T[]> {
    return openDb().then(
      (d) =>
        new Promise<T[]>((resolve, reject) => {
          const t = d.transaction(store, 'readonly');
          const req = t.objectStore(store).index(index).getAll(value);
          req.onsuccess = () => resolve(req.result as T[]);
          req.onerror = () => reject(req.error);
        }),
    );
  },
};

/** 存取二进制图像 Blob */
export async function saveBlob(key: string, blob: Blob): Promise<string> {
  await db.put(STORE.blobs, { key, blob });
  return key;
}

export async function loadBlob(key: string): Promise<Blob | undefined> {
  const rec = await db.get<{ key: string; blob: Blob }>(STORE.blobs, key);
  return rec?.blob;
}

export async function deleteBlob(key: string): Promise<void> {
  await db.remove(STORE.blobs, key);
}

// ---- 领域对象的便捷 CRUD ----
export const patientRepo = {
  list: () => db.getAll<Patient>(STORE.patients),
  get: (id: string) => db.get<Patient>(STORE.patients, id),
  save: (p: Patient) => db.put(STORE.patients, p),
  remove: async (id: string) => {
    const exams = await examRepo.listByPatient(id);
    for (const e of exams) await examRepo.remove(e.id);
    await db.remove(STORE.patients, id);
  },
};

export const examRepo = {
  listByPatient: (patientId: string) => db.getAllByIndex<Exam>(STORE.exams, 'patientId', patientId),
  get: (id: string) => db.get<Exam>(STORE.exams, id),
  save: (e: Exam) => db.put(STORE.exams, e),
  remove: async (id: string) => {
    const tiles = await db.getAllByIndex<TileRecord>(STORE.tiles, 'examId', id);
    for (const t of tiles) {
      await deleteBlob(t.blobKey);
      await db.remove(STORE.tiles, t.id);
    }
    const panos = await db.getAllByIndex<PanoRecord>(STORE.panos, 'examId', id);
    for (const p of panos) {
      await deleteBlob(p.blobKey);
      await db.remove(STORE.panos, p.id);
    }
    const anns = await db.getAllByIndex<AnnotationRecord>(STORE.annotations, 'examId', id);
    for (const a of anns) await db.remove(STORE.annotations, a.id);
    await db.remove(STORE.exams, id);
  },
};

export const tileRepo = {
  listByExam: (examId: string) => db.getAllByIndex<TileRecord>(STORE.tiles, 'examId', examId),
  save: (t: TileRecord) => db.put(STORE.tiles, t),
};

export const panoRepo = {
  listByExam: (examId: string) => db.getAllByIndex<PanoRecord>(STORE.panos, 'examId', examId),
  save: (p: PanoRecord) => db.put(STORE.panos, p),
};

export const annotationRepo = {
  listByExam: (examId: string) => db.getAllByIndex<AnnotationRecord>(STORE.annotations, 'examId', examId),
  save: (a: AnnotationRecord) => db.put(STORE.annotations, a),
  remove: (id: string) => db.remove(STORE.annotations, id),
};

const SETTINGS_ID = 'singleton';
export const settingsRepo = {
  async load(): Promise<AppSettings> {
    const rec = await db.get<{ id: string; settings: AppSettings }>(STORE.settings, SETTINGS_ID);
    return (
      rec?.settings ?? {
        id: SETTINGS_ID,
        ransacIterations: 400,
        eccIterations: 15,
        lesionMergeAngle: 0.035,
        blendMode: 'feather',
        defaultViewMode: 'natural',
        reportFooter: '眼底全景拼接阅片系统',
      }
    );
  },
  save(settings: AppSettings): Promise<IDBValidKey> {
    return db.put(STORE.settings, { id: SETTINGS_ID, settings });
  },
};

export const newId = uid;
