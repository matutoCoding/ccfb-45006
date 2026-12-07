// IndexedDB 持久化层：病人 / 检查 / 照片瓦片 / 拼接结果 / 标注 / 报告 / 设置
import type {
  Patient,
  Exam,
  TileRecord,
  MosaicRecord,
  Annotation,
  ReportRecord,
  AppSettings,
} from './types';
import { DEFAULT_SETTINGS } from './types';

const DB_NAME = 'fundus-mosaic-studio';
const DB_VERSION = 1;

export const STORES = {
  patients: 'patients',
  exams: 'exams',
  tiles: 'tiles',
  mosaics: 'mosaics',
  annotations: 'annotations',
  reports: 'reports',
  kv: 'kv',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.patients)) {
        db.createObjectStore(STORES.patients, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.exams)) {
        const s = db.createObjectStore(STORES.exams, { keyPath: 'id' });
        s.createIndex('patientId', 'patientId', { unique: false });
        s.createIndex('date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.tiles)) {
        const s = db.createObjectStore(STORES.tiles, { keyPath: 'id' });
        s.createIndex('examId', 'examId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.mosaics)) {
        const s = db.createObjectStore(STORES.mosaics, { keyPath: 'id' });
        s.createIndex('examId', 'examId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.annotations)) {
        const s = db.createObjectStore(STORES.annotations, { keyPath: 'id' });
        s.createIndex('examId', 'examId', { unique: false });
        s.createIndex('patientId', 'patientId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.reports)) {
        const s = db.createObjectStore(STORES.reports, { keyPath: 'id' });
        s.createIndex('examId', 'examId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.kv)) {
        db.createObjectStore(STORES.kv, { keyPath: 'key' });
      }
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

export async function putRecord<T extends { id: string }>(store: string, value: T): Promise<void> {
  await tx(store, 'readwrite', (s) => s.put(value));
}

export async function getRecord<T>(store: string, id: string): Promise<T | undefined> {
  return tx<T | undefined>(store, 'readonly', (s) => s.get(id) as IDBRequest<T | undefined>);
}

export async function getAllRecords<T>(store: string): Promise<T[]> {
  return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export async function deleteRecord(store: string, id: string): Promise<void> {
  await tx(store, 'readwrite', (s) => s.delete(id));
}

export async function clearStore(store: string): Promise<void> {
  await tx(store, 'readwrite', (s) => s.clear());
}

export async function getByIndex<T>(store: string, index: string, value: string): Promise<T[]> {
  const db = await openDb();
  return new Promise<T[]>((resolve, reject) => {
    const t = db.transaction(store, 'readonly');
    const req = t.objectStore(store).index(index).getAll(value);
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  });
}

// ---- 领域便捷 API ----

export const db = {
  // patients
  listPatients: () => getAllRecords<Patient>(STORES.patients),
  getPatient: (id: string) => getRecord<Patient>(STORES.patients, id),
  putPatient: (p: Patient) => putRecord(STORES.patients, p),
  deletePatient: async (id: string) => {
    const exams = await getByIndex<Exam>(STORES.exams, 'patientId', id);
    for (const e of exams) {
      await db.deleteExam(e.id);
    }
    await deleteRecord(STORES.patients, id);
  },
  // exams
  listExams: () => getAllRecords<Exam>(STORES.exams),
  listExamsByPatient: (pid: string) => getByIndex<Exam>(STORES.exams, 'patientId', pid),
  getExam: (id: string) => getRecord<Exam>(STORES.exams, id),
  putExam: (e: Exam) => putRecord(STORES.exams, e),
  deleteExam: async (id: string) => {
    const tiles = await getByIndex<TileRecord>(STORES.tiles, 'examId', id);
    for (const t of tiles) await deleteRecord(STORES.tiles, t.id);
    const mosaics = await getByIndex<MosaicRecord>(STORES.mosaics, 'examId', id);
    for (const m of mosaics) await deleteRecord(STORES.mosaics, m.id);
    const anns = await getByIndex<Annotation>(STORES.annotations, 'examId', id);
    for (const a of anns) await deleteRecord(STORES.annotations, a.id);
    const reps = await getByIndex<ReportRecord>(STORES.reports, 'examId', id);
    for (const r of reps) await deleteRecord(STORES.reports, r.id);
    await deleteRecord(STORES.exams, id);
  },
  // tiles
  listTilesByExam: (eid: string) => getByIndex<TileRecord>(STORES.tiles, 'examId', eid),
  getTile: (id: string) => getRecord<TileRecord>(STORES.tiles, id),
  putTile: (t: TileRecord) => putRecord(STORES.tiles, t),
  deleteTile: (id: string) => deleteRecord(STORES.tiles, id),
  // mosaics
  listMosaics: () => getAllRecords<MosaicRecord>(STORES.mosaics),
  getMosaic: (id: string) => getRecord<MosaicRecord>(STORES.mosaics, id),
  getMosaicByExam: async (eid: string): Promise<MosaicRecord | undefined> => {
    const list = await getByIndex<MosaicRecord>(STORES.mosaics, 'examId', eid);
    return list.sort((a, b) => b.createdAt - a.createdAt)[0];
  },
  putMosaic: (m: MosaicRecord) => putRecord(STORES.mosaics, m),
  // annotations
  listAnnotationsByExam: (eid: string) => getByIndex<Annotation>(STORES.annotations, 'examId', eid),
  listAnnotationsByPatient: (pid: string) => getByIndex<Annotation>(STORES.annotations, 'patientId', pid),
  putAnnotation: (a: Annotation) => putRecord(STORES.annotations, a),
  deleteAnnotation: (id: string) => deleteRecord(STORES.annotations, id),
  clearAutoAnnotations: async (eid: string) => {
    const anns = await db.listAnnotationsByExam(eid);
    for (const a of anns) if (a.source === 'auto') await deleteRecord(STORES.annotations, a.id);
  },
  // reports
  listReports: () => getAllRecords<ReportRecord>(STORES.reports),
  putReport: (r: ReportRecord) => putRecord(STORES.reports, r),
  // settings kv
  getSettings: async (): Promise<AppSettings> => {
    const row = await getRecord<{ key: string; value: AppSettings }>(STORES.kv, 'settings');
    return { ...DEFAULT_SETTINGS, ...(row?.value ?? {}) };
  },
  putSettings: async (s: AppSettings) => {
    await tx(STORES.kv, 'readwrite', (store) => store.put({ key: 'settings', value: s }));
  },
  // 维护
  async clearAll(): Promise<void> {
    for (const s of Object.values(STORES)) await clearStore(s);
  },
  async storageEstimate(): Promise<{ records: number; bytes: number }> {
    if (!navigator.storage?.estimate) return { records: 0, bytes: 0 };
    const est = await navigator.storage.estimate();
    return { records: 0, bytes: est.usage ?? 0 };
  },
};

/** 把 Blob 解码为 RGBA ImageData 缓冲（主线程） */
export async function blobToRgba(blob: Blob): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  bitmap.close();
  return { width: imageData.width, height: imageData.height, data: imageData.data };
}

/** RGBA 缓冲编码为 PNG Blob */
export function rgbaToPngBlob(width: number, height: number, data: Uint8ClampedArray): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png');
  });
}

export function blobToObjectUrl(blob: Blob): string {
  return URL.createObjectURL(blob);
}
