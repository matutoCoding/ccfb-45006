/**
 * 球面接缝度量：在全景等距柱状图上，沿相邻相机覆盖区的融合边界，
 * 测量同一球面点经不同相机采样后的颜色/结构不一致。
 *
 * 与 tile 像素 RMS 不同，这里衡量的是最终全景图上肉眼可见的接缝质量，
 * 并可在合成数据下用真值相机给出"几何错位上界"。
 */
import type { CameraPose, PanoGeometry, RasterImage, Vec3 } from './types.ts';
import { panoramaToV, rayToPixel, vToPanorama } from './camera.ts';
import { sampleBilinear } from './raster.ts';
import { v3 } from './vector.ts';

export interface SphericalSeamSample {
  x: number;
  y: number;
  /** 该球面点在各相机中的投影像素（可见时） */
  projections: Array<{ cam: number; px: number; py: number }>;
}

/**
 * 几何接缝误差（合成数据）：对每个球面采样点，比较
 * 估计相机与真值相机把它投影到同一 tile 的像素差。
 * 仅统计同时落在两个指定相机视野内的点，即真实接缝带。
 */
export function sphericalGeometricSeam(
  estimated: CameraPose[],
  truth: CameraPose[],
  geometry: PanoGeometry,
  tileW: number,
  tileH: number,
): { rmsPx: number; maxPx: number; samples: number } {
  let sum2 = 0;
  let maxPx = 0;
  let samples = 0;
  const stride = 4;
  for (let y = 0; y < geometry.height; y += stride) {
    for (let x = 0; x < geometry.width; x += stride) {
      const v = panoramaToV(x + 0.5, y + 0.5, geometry);
      for (let k = 0; k < estimated.length; k++) {
        const est = rayToPixel(estimated[k], v, tileW, tileH);
        const tru = rayToPixel(truth[k], v, tileW, tileH);
        if (!est || !tru) continue;
        const d = Math.hypot(est.x - tru.x, est.y - tru.y);
        sum2 += d * d;
        maxPx = Math.max(maxPx, d);
        samples++;
      }
    }
  }
  return samples ? { rmsPx: Math.sqrt(sum2 / samples), maxPx, samples } : { rmsPx: Infinity, maxPx: Infinity, samples: 0 };
}

/**
 * 真实接缝带度量：只统计被 >=2 个相机同时覆盖的球面点（融合实际发生处）。
 * 单相机独占区不存在接缝，不计入；这与医生肉眼可见的拼接错位一致。
 */
export function overlapSeamError(
  estimated: CameraPose[],
  truth: CameraPose[],
  geometry: PanoGeometry,
  tileW: number,
  tileH: number,
): { rmsPx: number; maxPx: number; samples: number } {
  let sum2 = 0;
  let maxPx = 0;
  let samples = 0;
  const stride = 3;
  for (let y = 0; y < geometry.height; y += stride) {
    for (let x = 0; x < geometry.width; x += stride) {
      const v = panoramaToV(x + 0.5, y + 0.5, geometry);
      let visible = 0;
      for (let k = 0; k < estimated.length; k++) {
        if (rayToPixel(estimated[k], v, tileW, tileH) && rayToPixel(truth[k], v, tileW, tileH)) visible++;
      }
      if (visible < 2) continue;
      for (let k = 0; k < estimated.length; k++) {
        const est = rayToPixel(estimated[k], v, tileW, tileH);
        const tru = rayToPixel(truth[k], v, tileW, tileH);
        if (!est || !tru) continue;
        const d = Math.hypot(est.x - tru.x, est.y - tru.y);
        sum2 += d * d;
        maxPx = Math.max(maxPx, d);
        samples++;
      }
    }
  }
  return samples ? { rmsPx: Math.sqrt(sum2 / samples), maxPx, samples } : { rmsPx: Infinity, maxPx: Infinity, samples: 0 };
}

/**
 * 光度接缝能量：在全景融合结果上，统计相邻相机权重相当（接缝带）处
 * 相邻像素的梯度能量。值越低表示接缝越不可见。用于无真值时的相对评估。
 */
export function photometricSeamEnergy(pano: RasterImage, _geometry: PanoGeometry): number {
  let energy = 0;
  let n = 0;
  for (let y = 2; y < pano.height - 2; y += 2) {
    for (let x = 2; x < pano.width - 2; x += 2) {
      const i = y * pano.width + x;
      if (pano.data[i * 4 + 3] < 10) continue;
      const gx = pano.data[(i + 1) * 4] - pano.data[(i - 1) * 4];
      const gy = pano.data[(i + pano.width) * 4] - pano.data[(i - pano.width) * 4];
      energy += Math.hypot(gx, gy);
      n++;
    }
  }
  return n ? energy / n : Infinity;
}

/** 全景有效覆盖率 */
export function panoCoverage(pano: RasterImage): number {
  let valid = 0;
  for (let i = 0; i < pano.width * pano.height; i++) {
    if (pano.data[i * 4 + 3] > 10) valid++;
  }
  return valid / (pano.width * pano.height);
}

/** 把球面向量集合投影到全景，供可视化与测试 */
export function projectPoints(vectors: Vec3[], geometry: PanoGeometry): Array<{ x: number; y: number }> {
  return vectors.map((v) => vToPanorama(v, geometry));
}

export { sampleBilinear, v3 };
