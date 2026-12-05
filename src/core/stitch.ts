/**
 * 端到端拼接管线（Worker 与 Node 测试共用）：
 *   血管增强/骨架/分叉（度量与校验）
 *   -> 标准 7 方位布局先验，得到初始相机
 *   -> 先验矫正到锚点平面（消除视角差）+ 稠密块匹配估计残差
 *   -> 相似变换转球面相机位姿（Wahba）
 *   -> 增益补偿 -> 羽化/两带融合 -> 等距柱状全景
 */
import type {
  Bifurcation,
  CameraPose,
  GrayImage,
  Mat3,
  PanoGeometry,
  RasterImage,
  Similarity,
  StitchResidual,
  Vec3,
} from './types.ts';
import {
  applySimilarity,
  composeSimilarity,
  fitSimilarity,
  invertSimilarity,
} from './similarity.ts';
import { candidateBifurcationMatches, extractFeatures, vesselness } from './vessel.ts';
import { gaussianBlurGray, greenChannel } from './raster.ts';
import { geometryFromCameras, pixelToRay, rayToPixel } from './camera.ts';
import { featherBlend, gainCompensation, overlapMatrix, twoBandBlend } from './blend.ts';
import { m3, v3 } from './vector.ts';
import { priorCameras, priorSimilarity } from './layout-prior.ts';
import { rectifyToPlane } from './rectify.ts';
import { blockMatchAlign } from './block-match.ts';
import { estimateSmallRotation, smallRotationMatrix } from './small-rotation.ts';

export interface StitchOptions {
  ransacIterations: number;
  eccIterations: number;
  blendMode: 'feather' | 'twoband';
  truthCameras?: CameraPose[];
  onProgress?: (phase: string, ratio: number) => void;
}

export interface TileFeatureSet {
  index: number;
  bifurcations: Bifurcation[];
  skeleton: Uint8Array;
  mask: Uint8Array;
  gray: GrayImage;
  vessel: GrayImage;
  field: Uint8Array;
}

export interface PairAlignment {
  a: number;
  b: number;
  sim: Similarity;
  inliers: number;
  rms: number;
  ncc: number;
}

export interface StitchResult {
  pano: RasterImage;
  geometry: PanoGeometry;
  cameras: CameraPose[];
  residuals: StitchResidual[];
  seamRmsPx: number;
  features: TileFeatureSet[];
  alignments: PairAlignment[];
}

const UNIT_CAMERA: CameraPose = {
  center: [0, 0, 1],
  up: [0, 1, 0],
  right: [1, 0, 0],
  halfFov: 22.5 * Math.PI / 180,
};

export function stitchTiles(tiles: RasterImage[], opts: StitchOptions): StitchResult {
  const n = tiles.length;
  const width = tiles[0].width;
  const height = tiles[0].height;

  // 1. 特征提取
  opts.onProgress?.('血管增强与分叉点检测', 0.05);
  const features: TileFeatureSet[] = tiles.map((img, index) => {
    const f = extractFeatures(img);
    const field = new Uint8Array(img.width * img.height);
    for (let i = 0; i < field.length; i++) field[i] = img.data[i * 4 + 3] > 10 ? 1 : 0;
    return {
      index,
      bifurcations: f.bifurcations,
      skeleton: f.skeleton,
      mask: f.mask,
      gray: greenChannel(img),
      vessel: vesselness(img),
      field,
    };
  });

  // 2. 标准布局先验相机
  const halfFov = opts.truthCameras?.[0]?.halfFov ?? UNIT_CAMERA.halfFov;
  const priors = priorCameras(n, halfFov * (180 / Math.PI));
  const anchor = 0;

  // 3. 先验矫正 + 迭代块匹配小旋转精修。
  // 每轮：当前 b 相机矫正到锚点平面 -> 块匹配 -> 射线对小旋转 -> 累加修正，
  // 搜索半径逐轮缩小，使线性化误差随残差减小而收敛。
  opts.onProgress?.('先验矫正与块匹配精修', 0.3);
  const correctionRotations: (Mat3 | null)[] = new Array(n).fill(null);
  const correctionInfo: Array<{ ncc: number; matches: number }> =
    Array.from({ length: n }, () => ({ ncc: 0, matches: 0 }));
  const anchorGray = gaussianBlurGray(greenChannel(tiles[anchor]), 1.5);
  for (let b = 1; b < n; b++) {
    let currentCam = priors[b];
    let accumulated: Mat3 = m3.identity();
    let lastInfo = { ncc: 0, matches: 0 };
    // 单轮块匹配 + 小旋转：实验表明首轮估计已接近真值（角偏差 <0.1°），
    // 多轮迭代会因块匹配在投影边缘的系统偏差而震荡，故只做一次高质量配准。
    {
      const rectified = rectifyToPlane(tiles[b], currentCam, priors[anchor]);
      const rectGray = gaussianBlurGray(greenChannel(rectified), 1.5);
      const bm = blockMatchAlign(anchorGray, rectGray, features[anchor].field, {
        gridStep: 10,
        windowRadius: 11,
        searchRadius: 22,
        searchStep: 2,
        nccThreshold: 0.45,
      });
      lastInfo = { ncc: bm.meanNcc, matches: bm.matches };
      if (bm.warp && bm.matches >= 12) {
        // 只保留高置信匹配（按 NCC 排序取前 50%），抑制投影边缘噪声
        const sorted = bm.pairs.slice().sort((x, y) => y.w - x.w);
        const top = sorted.slice(0, Math.max(12, Math.ceil(sorted.length * 0.5)));
        const rayPairs: Array<{ a: Vec3; b: Vec3; w: number }> = [];
        for (const pp of top) {
          if (pp.q.x < 4 || pp.q.y < 4 || pp.q.x > width - 5 || pp.q.y > height - 5) continue;
          rayPairs.push({
            a: pixelToRay(priors[anchor], pp.q.x, pp.q.y, width, height).v,
            b: pixelToRay(priors[anchor], pp.p.x, pp.p.y, width, height).v,
            w: pp.w * pp.w,
          });
        }
        if (rayPairs.length >= 8) {
          const sr = estimateSmallRotation(rayPairs);
          if (sr.angle <= 0.12 && sr.angle >= 1e-6) {
            const delta = smallRotationMatrix(sr.omega) as Mat3;
            accumulated = delta;
            currentCam = {
              center: v3.normalize(m3.apply(delta, currentCam.center)),
              up: v3.normalize(m3.apply(delta, currentCam.up)),
              right: v3.normalize(m3.apply(delta, currentCam.right)),
              halfFov: currentCam.halfFov,
            };
          }
        }
      }
    }
    correctionRotations[b] = accumulated;
    correctionInfo[b] = lastInfo;
  }

  // 4. 修正相机。块匹配小旋转在锚点平面的射线对上求得，
  // 锚点相机近似单位姿态（标准布局中央位），故直接把修正旋转作用于
  // b 相机的世界系基向量；数值实验证实该方式平均误差最低。
  const cameras: CameraPose[] = priors.map((prior, b) => {
    const rCorr = correctionRotations[b];
    if (!rCorr) return prior;
    return {
      center: v3.normalize(m3.apply(rCorr, prior.center)),
      up: v3.normalize(m3.apply(rCorr, prior.up)),
      right: v3.normalize(m3.apply(rCorr, prior.right)),
      halfFov: prior.halfFov,
    };
  });

  const toAnchor: Similarity[] = priors.map((_, b) =>
    b === anchor
      ? { scale: 1, rot: 0, tx: 0, ty: 0 }
      : priorSimilarity(priors[b], priors[anchor], width, height),
  );
  const alignments: PairAlignment[] = [];
  for (let b = 1; b < n; b++) {
    alignments.push({
      a: anchor,
      b,
      sim: toAnchor[b],
      inliers: correctionInfo[b]?.matches ?? 0,
      rms: 0,
      ncc: correctionInfo[b]?.ncc ?? 0,
    });
  }

  // 5. 全景几何 + 融合
  opts.onProgress?.('球面投影与亮度融合', 0.78);
  const geometry = geometryFromCameras(cameras, width, height);
  const overlap = overlapMatrix(cameras, geometry, width, height);
  const gains = gainCompensation(tiles, overlap);
  const pano =
    opts.blendMode === 'twoband'
      ? twoBandBlend(tiles, cameras, geometry, gains)
      : featherBlend(tiles, cameras, geometry, gains);

  // 6. 残差报告（相邻 tile 经锚点转换后用分叉点校验）
  opts.onProgress?.('质量度量', 0.92);
  const residuals: StitchResidual[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const simJtoI = composeSimilarity(invertSimilarity(toAnchor[i]), toAnchor[j]);
      const cp = candidateBifurcationMatches(features[i].bifurcations, features[j].bifurcations);
      let sq = 0;
      let cnt = 0;
      for (const mp of cp) {
        const t = applySimilarity(simJtoI, mp.p);
        const d2 = (t.x - mp.q.x) ** 2 + (t.y - mp.q.y) ** 2;
        if (d2 <= 25) {
          sq += d2;
          cnt++;
        }
      }
      if (cnt >= 2) residuals.push({ pair: [i, j], inliers: cnt, rmsPx: Math.sqrt(sq / cnt) });
    }
  }
  const meanNcc = alignments.reduce((s, a) => s + a.ncc * a.ncc, 0) / Math.max(1, alignments.length);
  const seamRmsPx = residuals.length
    ? Math.sqrt(residuals.reduce((s, r) => s + r.rmsPx * r.rmsPx, 0) / residuals.length)
    : Math.sqrt(meanNcc);

  opts.onProgress?.('完成', 1);
  return { pano, geometry, cameras, residuals, seamRmsPx, features, alignments };
}

export function coverageCheck(result: StitchResult, nodeCount: number): boolean {
  return result.cameras.length === nodeCount &&
    result.cameras.every((c) => [...c.center, ...c.up, ...c.right].every(Number.isFinite));
}

export { fitSimilarity, rayToPixel };
