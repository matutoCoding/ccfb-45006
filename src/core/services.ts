// 页面共享的业务编排：演示数据播种、瓦片加载、拼接执行与全景缓存
import { db, blobToRgba, rgbaToPngBlob } from './db';
import { visionClient, type RegisterBlendResult } from './workerClient';
import { matMul, invert3 } from './math';
import type {
  Patient,
  Exam,
  TileRecord,
  MosaicRecord,
  StitchQA,
} from './types';

export interface LoadedTiles {
  records: TileRecord[];
  tiles: Array<{ id: string; width: number; height: number; data: Uint8ClampedArray }>;
}

/** 读取某检查的全部瓦片并解码为 RGBA */
export async function loadExamTiles(examId: string): Promise<LoadedTiles> {
  const records = await db.listTilesByExam(examId);
  records.sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
  const tiles = [];
  for (const rec of records) {
    if (rec.blob) {
      const rgba = await blobToRgba(rec.blob);
      tiles.push({ id: rec.id, width: rec.width, height: rec.height, data: rgba.data });
    } else {
      tiles.push({ id: rec.id, width: rec.width, height: rec.height, data: new Uint8ClampedArray(rec.width * rec.height * 4) });
    }
  }
  return { records, tiles };
}

/** RGBA ArrayBuffer -> 可显示 canvas */
export function panoBufferToCanvas(width: number, height: number, buffer: ArrayBuffer): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const img = new ImageData(new Uint8ClampedArray(buffer), width, height);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export interface StitchOutcome {
  mosaic: MosaicRecord;
  canvas: HTMLCanvasElement;
  result: RegisterBlendResult;
}

/** 执行拼接（Worker）并把全景 + 变换 + QA 存入 IndexedDB */
export async function runStitchForExam(
  examId: string,
  onProgress?: (phase: string, percent: number, message?: string) => void,
  featherPx = 70,
): Promise<StitchOutcome> {
  const exam = await db.getExam(examId);
  if (!exam) throw new Error('检查不存在');
  const { tiles, records } = await loadExamTiles(examId);
  if (tiles.length < 2) throw new Error('至少需要 2 张眼底照片才能拼接');

  // 演示数据携带相机位姿元数据（gt.H）时，构建相对首张中心瓦片的位姿先验
  let hints: { hints: Record<string, number[]>; hintAnchorId: string } | undefined;
  const anchorRec = records[0];
  if (anchorRec?.gt && records.some((r) => r.gt)) {
    const anchorH = anchorRec.gt.H;
    const anchorInv = invert3(anchorH);
    const h: Record<string, number[]> = {};
    for (const r of records) {
      if (!r.gt) continue;
      h[r.id] = Array.from(matMul(anchorInv, r.gt.H));
    }
    hints = { hints: h, hintAnchorId: anchorRec.id };
  }

  const result = await visionClient.registerBlend(
    tiles.map((t) => ({ id: t.id, width: t.width, height: t.height, data: t.data })),
    featherPx,
    onProgress,
    hints,
  );

  const panoData = new Uint8ClampedArray(result.panorama.data);
  const canvas = panoBufferToCanvas(result.mosaicWidth, result.mosaicHeight, result.panorama.data);
  const panoramaBlob = await rgbaToPngBlob(result.mosaicWidth, result.mosaicHeight, panoData);

  const qa = result.qa as unknown as StitchQA;
  const mosaic: MosaicRecord = {
    id: `mosaic_${examId}`,
    examId,
    patientId: exam.patientId,
    transforms: result.transforms,
    anchorTileId: result.anchorTileId,
    mosaicWidth: result.mosaicWidth,
    mosaicHeight: result.mosaicHeight,
    panoramaBlob,
    qa,
    createdAt: Date.now(),
  };
  await db.putMosaic(mosaic);
  return { mosaic, canvas, result };
}

/** 获取已有全景（解码 blob）；没有则返回 null */
export async function getMosaicCanvas(examId: string): Promise<{ mosaic: MosaicRecord; canvas: HTMLCanvasElement } | null> {
  const mosaic = await db.getMosaicByExam(examId);
  if (!mosaic || !mosaic.panoramaBlob) return null;
  const rgba = await blobToRgba(mosaic.panoramaBlob);
  const canvas = document.createElement('canvas');
  canvas.width = rgba.width;
  canvas.height = rgba.height;
  const copy = new Uint8ClampedArray(rgba.data);
  canvas.getContext('2d')!.putImageData(new ImageData(copy, rgba.width, rgba.height), 0, 0);
  return { mosaic, canvas };
}

/** 生成并入库演示数据（一个病人、两次检查、各 8 张程序化眼底图） */
export async function seedDemoData(
  onProgress?: (phase: string, percent: number, message?: string) => void,
): Promise<{ patient: Patient; exams: Exam[]; tileCount: number }> {
  onProgress?.('gen', 5, '在 Worker 中生成血管树与两期病灶…');
  const payload = await visionClient.generateDemo((phase, pct, msg) => onProgress?.(phase, 5 + pct * 0.5, msg));

  // 若已存在同名演示病人则先清掉，保证可重复播种
  const existing = (await db.listPatients()).find((p) => p.id === payload.patientId || p.demo && p.name === payload.patientName);
  if (existing) await db.deletePatient(existing.id);

  const now = Date.now();
  const patient: Patient = {
    id: payload.patientId,
    name: payload.patientName.replace('演示患者 · ', ''),
    gender: '男',
    age: 62,
    patientNo: 'DEMO-0001',
    phone: '138****0000',
    diagnosis: '2 型糖尿病 · 重度非增殖期糖尿病视网膜病变',
    note: '系统自带程序化演示数据：含血管树、视盘/黄斑与两期病灶（持续/新增/消退），用于拼接与去重精度验证。',
    createdAt: now,
    updatedAt: now,
    demo: true,
  };
  await db.putPatient(patient);

  const exams: Exam[] = [];
  let tileCount = 0;
  for (let ei = 0; ei < payload.exams.length; ei++) {
    const e = payload.exams[ei];
    const exam: Exam = {
      id: e.id,
      patientId: patient.id,
      date: e.date,
      eye: e.eye,
      camera: e.camera,
      note: ei === 0 ? '基线检查（2026-06-01）' : '随访检查（2026-12-01）',
      demo: true,
      createdAt: now + ei,
      tileIds: e.tiles.map((t) => t.id),
    };
    await db.putExam(exam);
    for (let ti = 0; ti < e.tiles.length; ti++) {
      const t = e.tiles[ti];
      onProgress?.('encode', 55 + ((ei * 8 + ti) / 16) * 40, `编码瓦片 ${t.name}…`);
      const blob = await rgbaToPngBlob(t.width, t.height, new Uint8ClampedArray(t.data));
      const rec: TileRecord = {
        id: t.id,
        examId: exam.id,
        name: t.name,
        width: t.width,
        height: t.height,
        blob,
        source: 'generated',
        gt: t.gt,
        createdAt: now + ei * 1000 + ti,
      };
      await db.putTile(rec);
      tileCount++;
    }
    exams.push(exam);
  }
  onProgress?.('done', 100, '演示数据就绪');
  return { patient, exams, tileCount };
}

/** 从文件导入多张照片到指定检查（解码校验尺寸，存原 Blob） */
export async function importImageFiles(examId: string, files: File[]): Promise<number> {
  const exam = await db.getExam(examId);
  if (!exam) throw new Error('检查不存在');
  let count = 0;
  const start = Date.now();
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file.type.startsWith('image/')) continue;
    const bmp = await createImageBitmap(file);
    const id = `tile_${start}_${i}_${Math.floor(Math.random() * 1e6).toString(36)}`;
    const rec: TileRecord = {
      id,
      examId,
      name: file.name.replace(/\.[^.]+$/, '').slice(0, 40) || `照片${i + 1}`,
      width: bmp.width,
      height: bmp.height,
      blob: file,
      source: 'imported',
      createdAt: Date.now() + i,
    };
    bmp.close();
    await db.putTile(rec);
    exam.tileIds.push(id);
    count++;
  }
  exam.tileIds = Array.from(new Set(exam.tileIds));
  await db.putExam(exam);
  return count;
}
