/**
 * 拼接质量度量：利用合成数据的真值相机，
 * 在重叠区沿血管骨架采样，测量同一球面点在两张照片投影像素的错位。
 */
import type { CameraPose, Mat3, RasterImage, Vec3 } from './types.ts';
import { rayToPixel } from './camera.ts';
import { m3, v3, wahbaRotation } from './vector.ts';

export interface SeamMeasurement {
  pair: [number, number];
  samples: number;
  rmsPx: number;
  maxPx: number;
}

/**
 * 对每对有重叠的相机：在估计相机 a 的血管像素上取球面点，
 * 要求该点在估计/真值相机 b 中都可见；
 * 误差 = 估计位姿预测的 b 像素 与 真值位姿预测的 b 像素 之差。
 *
 * 估计相机存在任意全局旋转（锚点坐标系），因此先用 Wahba 求
 * 估计系 -> 真值系的全局对齐 R_g，所有估计射线/相机先经 R_g 变换。
 */
export function measureSeamErrors(
  estimated: CameraPose[],
  truth: CameraPose[],
  vesselMasks: Uint8Array[],
  tileWidth: number,
  tileHeight: number,
  stride = 6,
): SeamMeasurement[] {
  // 全局对齐：中心 + up + right 三对基向量做 Wahba，完整约束旋转（含绕视线滚转）
  const basisPairs: Array<{ a: Vec3; b: Vec3 }> = [];
  estimated.forEach((cam, i) => {
    basisPairs.push({ a: cam.center, b: truth[i].center });
    basisPairs.push({ a: cam.up, b: truth[i].up });
    basisPairs.push({ a: cam.right, b: truth[i].right });
  });
  const rg = wahbaRotation(basisPairs);
  const aligned = estimated.map((cam) => alignedCamera(cam, rg));
  const out: SeamMeasurement[] = [];
  for (let a = 0; a < estimated.length; a++) {
    for (let b = a + 1; b < estimated.length; b++) {
      let sum2 = 0;
      let maxPx = 0;
      let samples = 0;
      const mask = vesselMasks[a];
      for (let y = 4; y < tileHeight - 4; y += stride) {
        for (let x = 4; x < tileWidth - 4; x += stride) {
          if (!mask[y * tileWidth + x]) continue;
          const localRay = rayFromEstimated(estimated[a], x, y, tileWidth, tileHeight);
          const ray = v3.normalize(m3.apply(rg, localRay));
          const estB = rayToPixel(aligned[b], ray, tileWidth, tileHeight);
          const truthB = rayToPixel(truth[b], ray, tileWidth, tileHeight);
          if (!estB || !truthB) continue;
          const d = Math.hypot(estB.x - truthB.x, estB.y - truthB.y);
          sum2 += d * d;
          maxPx = Math.max(maxPx, d);
          samples++;
        }
      }
      if (samples >= 20) {
        out.push({ pair: [a, b], samples, rmsPx: Math.sqrt(sum2 / samples), maxPx });
      }
    }
  }
  return out;
}

/** 把相机位姿整体旋转到真值坐标系 */
function alignedCamera(cam: CameraPose, r: Mat3): CameraPose {
  return {
    center: v3.normalize(m3.apply(r, cam.center)),
    right: v3.normalize(m3.apply(r, cam.right)),
    up: v3.normalize(m3.apply(r, cam.up)),
    halfFov: cam.halfFov,
  };
}

function rayFromEstimated(cam: CameraPose, x: number, y: number, w: number, h: number): Vec3 {
  // 复用 camera 模块的正向投影逻辑
  const tanFov = Math.tan(cam.halfFov);
  const aspect = h / w;
  const nx = (x + 0.5 - w / 2) / (w / 2);
  const ny = (h / 2 - (y + 0.5)) / (h / 2);
  return v3.normalize([
    cam.center[0] + cam.right[0] * nx * tanFov + cam.up[0] * ny * aspect * tanFov,
    cam.center[1] + cam.right[1] * nx * tanFov + cam.up[1] * ny * aspect * tanFov,
    cam.center[2] + cam.right[2] * nx * tanFov + cam.up[2] * ny * aspect * tanFov,
  ]);
}

export function overallSeamRms(measurements: SeamMeasurement[]): { rms: number; max: number } {
  if (!measurements.length) return { rms: Infinity, max: Infinity };
  let sum2 = 0;
  let n = 0;
  let maxPx = 0;
  for (const m of measurements) {
    sum2 += m.rmsPx * m.rmsPx * m.samples;
    n += m.samples;
    maxPx = Math.max(maxPx, m.maxPx);
  }
  return { rms: Math.sqrt(sum2 / n), max: maxPx };
}

/** 把 RasterImage 中无效（透明）像素占比作为视野覆盖率指标 */
export function fieldCoverage(img: RasterImage): number {
  let valid = 0;
  for (let i = 0; i < img.width * img.height; i++) {
    if (img.data[i * 4 + 3] > 10) valid++;
  }
  return valid / (img.width * img.height);
}
