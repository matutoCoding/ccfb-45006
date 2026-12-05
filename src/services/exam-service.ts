/**
 * 应用服务：串联合成数据、Worker 拼接、分析与持久化。
 * 页面只调用这里的高层函数，不直接接触核心算法。
 */
import { generateRetina, evolveRetina } from '../core/retina-model.ts';
import { generateExamTiles } from '../core/synthetic.ts';
import type { Exam, Patient, TileRecord, PanoRecord, Lesion, VesselStats } from '../core/types.ts';
import { newId, patientRepo, examRepo, tileRepo, panoRepo, annotationRepo, saveBlob, loadBlob } from '../core/storage.ts';
import { rasterToBlob, blobToRaster } from '../core/image-codec.ts';
import type { StitchClient } from '../stitch-client.ts';
import { uid } from '../core/rng.ts';
import { vToPanorama } from '../core/camera.ts';

export interface GeneratedExam {
  exam: Exam;
  truthCameras: import('../core/types.ts').CameraPose[];
}

/** 内部：带原始位图的生成结果，用于直接送 Worker 拼接 */
export async function generateAndStitch(
  client: StitchClient,
  seed: number,
  opts: { ransacIterations: number; eccIterations: number; blendMode: 'feather' | 'twoband' },
  onProgress?: (phase: string, ratio: number) => void,
) {
  const retina = generateRetina(seed);
  const examSet = generateExamTiles(retina, 384, seed * 17 + 3, 2);
  const tiles = examSet.tiles.map((t) => t.image);
  const result = await client.stitch(
    {
      tiles,
      ransacIterations: opts.ransacIterations,
      eccIterations: opts.eccIterations,
      blendMode: opts.blendMode,
      truthCameras: examSet.tiles.map((t) => t.camera),
    },
    onProgress,
  );
  const analysis = await client.analyze(
    result.pano,
    result.geometry,
    result.cameras,
    0.035,
  );
  return { retina, examSet, result, analysis, tileSize: 384 };
}

/** 完整流程：生成 -> 拼接 -> 分析 -> 入库 */
export async function createSyntheticPatientWithExam(
  client: StitchClient,
  name: string,
  seed: number,
  opts: { ransacIterations: number; eccIterations: number; blendMode: 'feather' | 'twoband' },
  onProgress?: (phase: string, ratio: number) => void,
): Promise<{ patient: Patient; exam: Exam }> {
  const patientId = newId('pat');
  const { examSet, result, analysis, tileSize } = await generateAndStitch(
    client,
    seed,
    opts,
    onProgress,
  );

  const patient: Patient = {
    id: patientId,
    name,
    gender: seed % 2 === 0 ? '女' : '男',
    age: 40 + (seed % 30),
    mrNumber: 'MR' + String(1000 + seed).slice(-6),
    createdAt: Date.now(),
    note: '合成病人，含两次随访检查',
  };
  await patientRepo.save(patient);

  const examId = newId('exam');
  // 存 tile
  const tileIds: string[] = [];
  for (let i = 0; i < examSet.tiles.length; i++) {
    const t = examSet.tiles[i];
    const blob = await rasterToBlob(t.image);
    const blobKey = `tile/${examId}/${i}`;
    await saveBlob(blobKey, blob);
    const tileId = newId('tile');
    const tileRec: TileRecord = {
      id: tileId,
      examId,
      index: i,
      label: t.label,
      width: tileSize,
      height: tileSize,
      blobKey,
    };
    await tileRepo.save(tileRec);
    tileIds.push(tileId);
  }
  // 存全景
  const panoBlob = await rasterToBlob(result.pano);
  const panoBlobKey = `pano/${examId}`;
  await saveBlob(panoBlobKey, panoBlob);
  const panoId = newId('pano');
  const panoRec: PanoRecord = {
    id: panoId,
    examId,
    blobKey: panoBlobKey,
    geometry: result.geometry,
    cameras: result.cameras,
    residuals: result.residuals,
    seamRmsPx: result.seamRmsPx,
    width: result.pano.width,
    height: result.pano.height,
    createdAt: Date.now(),
  };
  await panoRepo.save(panoRec);

  const exam: Exam = {
    id: examId,
    patientId,
    label: '首次检查',
    takenAt: Date.now(),
    tileIds,
    panoId,
    note: `种子 ${seed}，接缝 RMS ${result.seamRmsPx.toFixed(2)}px`,
  };
  await examRepo.save(exam);

  // 存标注（自动检测的病灶，投影成全景像素）
  await saveAnnotations(examId, panoId, analysis.lesions, result.geometry, 'auto', analysis.landmarks, analysis.vesselStats);

  return { patient, exam };
}

/** 为已有病人追加一次随访检查（视网膜演化后） */
export async function createFollowupExam(
  client: StitchClient,
  patient: Patient,
  baseSeed: number,
  opts: { ransacIterations: number; eccIterations: number; blendMode: 'feather' | 'twoband' },
  onProgress?: (phase: string, ratio: number) => void,
): Promise<Exam> {
  const followSeed = baseSeed + 1000;
  // 演化视网膜
  const baseRetina = generateRetina(baseSeed);
  const evolved = evolveRetina(baseRetina, followSeed);
  const examSet = generateExamTiles(evolved, 384, followSeed * 13 + 7, 2);
  const result = await client.stitch(
    {
      tiles: examSet.tiles.map((t) => t.image),
      ransacIterations: opts.ransacIterations,
      eccIterations: opts.eccIterations,
      blendMode: opts.blendMode,
      truthCameras: examSet.tiles.map((t) => t.camera),
    },
    onProgress,
  );
  const analysis = await client.analyze(result.pano, result.geometry, result.cameras, 0.035);

  const examId = newId('exam');
  const tileIds: string[] = [];
  for (let i = 0; i < examSet.tiles.length; i++) {
    const blob = await rasterToBlob(examSet.tiles[i].image);
    const blobKey = `tile/${examId}/${i}`;
    await saveBlob(blobKey, blob);
    const tileId = newId('tile');
    await tileRepo.save({ id: tileId, examId, index: i, label: examSet.tiles[i].label, width: 384, height: 384, blobKey });
    tileIds.push(tileId);
  }
  const panoBlob = await rasterToBlob(result.pano);
  const panoBlobKey = `pano/${examId}`;
  await saveBlob(panoBlobKey, panoBlob);
  const panoId = newId('pano');
  await panoRepo.save({
    id: panoId, examId, blobKey: panoBlobKey,
    geometry: result.geometry, cameras: result.cameras,
    residuals: result.residuals, seamRmsPx: result.seamRmsPx,
    width: result.pano.width, height: result.pano.height, createdAt: Date.now(),
  });
  const exam: Exam = {
    id: examId, patientId: patient.id, label: '随访检查',
    takenAt: Date.now(), tileIds, panoId,
    note: `随访（种子 ${followSeed}），接缝 RMS ${result.seamRmsPx.toFixed(2)}px`,
  };
  await examRepo.save(exam);
  await saveAnnotations(examId, panoId, analysis.lesions, result.geometry, 'auto', analysis.landmarks, analysis.vesselStats);
  return exam;
}

async function saveAnnotations(
  examId: string,
  panoId: string,
  lesions: Lesion[],
  geometry: import('../core/types.ts').PanoGeometry,
  source: 'auto' | 'manual',
  landmarks?: { opticDisc: import('../core/types.ts').Vec3; macula: import('../core/types.ts').Vec3; discDiameterRad: number },
  vesselStats?: VesselStats,
) {
  const projected = lesions.map((l) => {
    const p = vToPanorama(l.v, geometry);
    return { ...l, x: p.x, y: p.y, source };
  });
  await annotationRepo.save({
    id: uid('ann'),
    examId,
    panoId,
    lesions: projected,
    opticDisc: landmarks?.opticDisc ?? null,
    macula: landmarks?.macula ?? null,
    vesselStats,
    updatedAt: Date.now(),
  });
}

export async function loadExamPano(examId: string) {
  const panos = await panoRepo.listByExam(examId);
  if (!panos.length) return null;
  const pano = panos[0];
  const blob = await loadBlob(pano.blobKey);
  if (!blob) return null;
  const raster = await blobToRaster(blob);
  return { pano, raster };
}

export type { VesselStats };
