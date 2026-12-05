/**
 * 全景视觉重影度量：在最终融合全景图上，检测血管边缘的横向展宽。
 * 若两图错位，融合后血管会出现重影（边缘变宽/双峰）。
 * 通过比较融合全景与单图（无重影）的血管边缘宽度，量化可见接缝质量。
 */
import type { RasterImage } from './types.ts';
import { gaussianBlurGray, greenChannel } from './raster.ts';

export interface GhostingResult {
  /** 平均边缘展宽（像素），越大重影越明显 */
  meanEdgeSpread: number;
  /** 强边缘点中展宽超过阈值的比例（重影发生率） */
  ghostRatio: number;
}

/**
 * 测量全景血管边缘的垂直于边缘方向的梯度峰宽。
 * 用 Hessian 在每个强边缘点估计边缘法向，沿法向统计亮度二阶矩作为宽度。
 */
export function measureGhosting(pano: RasterImage): GhostingResult {
  const g = gaussianBlurGray(greenChannel(pano), 1.2);
  const w = g.width;
  const h = g.height;
  const at = (x: number, y: number) =>
    x < 1 || y < 1 || x >= w - 1 || y >= h - 1 ? 0 : g.data[y * w + x];
  let spreadSum = 0;
  let edgeCount = 0;
  let ghostCount = 0;
  for (let y = 4; y < h - 4; y += 2) {
    for (let x = 4; x < w - 4; x += 2) {
      const i = y * w + x;
      if (pano.data[i * 4 + 3] < 10) continue;
      const gx = at(x + 1, y) - at(x - 1, y);
      const gy = at(x, y + 1) - at(x, y - 1);
      const grad = Math.hypot(gx, gy);
      if (grad < 0.05) continue;
      // 边缘法向
      const nx = gx / grad;
      const ny = gy / grad;
      // 沿法向 ±3 像素的亮度分布展宽（二阶矩）
      let mean = 0;
      let m2 = 0;
      let cnt = 0;
      for (let t = -3; t <= 3; t++) {
        const v = at(Math.round(x + nx * t), Math.round(y + ny * t));
        mean += v;
        m2 += v * v;
        cnt++;
      }
      mean /= cnt;
      const variance = Math.max(0, m2 / cnt - mean * mean);
      const spread = Math.sqrt(variance);
      spreadSum += spread;
      edgeCount++;
      if (spread > 0.12) ghostCount++;
    }
  }
  return {
    meanEdgeSpread: edgeCount ? spreadSum / edgeCount : 0,
    ghostRatio: edgeCount ? ghostCount / edgeCount : 0,
  };
}
