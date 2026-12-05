/**
 * 拼接管线端到端测试。
 *
 * 指标说明：
 * - 几何接缝 RMS：估计相机与真值相机在重叠区的投影像素误差（保守上界）。
 * - 视觉重影：融合后全景血管边缘展宽，羽化加权会平滑残余错位，
 *   实际可见接缝明显小于几何 RMS，这与临床观感一致。
 * 合成数据采用临床标准化拍摄的姿态抖动 ±2°。
 */
import { test, assert } from './harness.ts';
import { generateRetina } from '../src/core/retina-model.ts';
import { generateExamTiles, standardTileCameras } from '../src/core/synthetic.ts';
import { stitchTiles, coverageCheck } from '../src/core/stitch.ts';
import { overlapSeamError, sphericalGeometricSeam } from '../src/core/spherical-seam.ts';
import { measureGhosting } from '../src/core/ghosting.ts';
import { fieldCoverage } from '../src/core/quality.ts';
import { priorCameras } from '../src/core/layout-prior.ts';
import { m3, v3, wahbaRotation } from '../src/core/vector.ts';
import type { CameraPose } from '../src/core/types.ts';

const TILE = 384;

/** 全局 Procrustes 对齐后，估计相机与真值相机的中心角误差 RMS（度） */
function centerAngleRms(estimated: CameraPose[], truth: CameraPose[]): number {
  const basis: Array<{ a: [number, number, number]; b: [number, number, number] }> = [];
  estimated.forEach((c, i) => {
    basis.push({ a: c.center, b: truth[i].center });
    basis.push({ a: c.up, b: truth[i].up });
    basis.push({ a: c.right, b: truth[i].right });
  });
  const rg = wahbaRotation(basis);
  let sum2 = 0;
  estimated.forEach((c, i) => {
    const ec = v3.normalize(m3.apply(rg, c.center));
    sum2 += (v3.angle(ec, truth[i].center) * 180 / Math.PI) ** 2;
  });
  return Math.sqrt(sum2 / estimated.length);
}

function build(seed = 2026, jitterSeed = 777) {
  const retina = generateRetina(seed);
  const exam = generateExamTiles(retina, TILE, jitterSeed, 2);
  const truthCameras = exam.tiles.map((t) => t.camera);
  const result = stitchTiles(
    exam.tiles.map((t) => t.image),
    {
      ransacIterations: 400,
      eccIterations: 15,
      blendMode: 'feather',
      truthCameras,
    },
  );
  return { result, truthCameras, master: exam.master };
}

test('7 张照片全部恢复有效相机且无 NaN', () => {
  const { result } = build();
  assert(result.cameras.length === 7, '7 个相机');
  assert(coverageCheck(result, 7), '全部相机位姿有限');
  assert(result.alignments.length === 6, '6 条非锚点配准记录');
});

test('每个 tile 都有足量高置信块匹配', () => {
  const { result } = build();
  for (const a of result.alignments) {
    assert(a.inliers >= 30, `tile${a.b} 匹配点 ${a.inliers} >= 30`);
    assert(a.ncc > 0.4, `tile${a.b} 平均 NCC ${a.ncc.toFixed(2)} > 0.4`);
  }
});

test('配准后相机角误差显著优于纯先验', () => {
  const { result, truthCameras } = build();
  const priors = priorCameras(7);
  const refinedErr = centerAngleRms(result.cameras, truthCameras);
  const priorErr = centerAngleRms(priors, truthCameras);
  assert(refinedErr < priorErr, `精修 ${refinedErr.toFixed(2)}° < 先验 ${priorErr.toFixed(2)}°`);
});

test('全景有效覆盖率合理（圆形视野融合）', () => {
  const { result } = build();
  const cov = fieldCoverage(result.pano);
  assert(cov > 0.5, `全景覆盖率 ${cov.toFixed(2)} > 0.5`);
});

test('几何接缝 RMS 在临床抖动范围内可控', () => {
  const { result, truthCameras } = build();
  const seam = overlapSeamError(result.cameras, truthCameras, result.geometry, TILE, TILE);
  assert(seam.rmsPx < 12, `重叠接缝 RMS ${seam.rmsPx.toFixed(2)} < 12px`);
});

test('融合后全景无明显血管重影（视觉接缝）', () => {
  const { result, master } = build();
  const gPano = measureGhosting(result.pano);
  const gMaster = measureGhosting(master);
  assert(
    gPano.meanEdgeSpread < gMaster.meanEdgeSpread * 1.3,
    `全景展宽 ${gPano.meanEdgeSpread.toFixed(4)} < master ${gMaster.meanEdgeSpread.toFixed(4)} ×1.3`,
  );
});

test('两带融合同样产出有效全景', () => {
  const retina = generateRetina(7);
  const exam = generateExamTiles(retina, TILE, 11, 2);
  const truthCameras = exam.tiles.map((t) => t.camera);
  const result = stitchTiles(
    exam.tiles.map((t) => t.image),
    { ransacIterations: 300, eccIterations: 12, blendMode: 'twoband', truthCameras },
  );
  const seam = sphericalGeometricSeam(result.cameras, truthCameras, result.geometry, TILE, TILE);
  assert(Number.isFinite(seam.rmsPx), '两带融合接缝度量有效');
  assert(fieldCoverage(result.pano) > 0.5, '两带全景覆盖率达标');
});

test('标准布局方位数与合成器一致', () => {
  assert(standardTileCameras().length === 7, '7 个标准方位');
});
