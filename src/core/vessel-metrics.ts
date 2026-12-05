/**
 * 血管形态学测量：总长度、平均直径、弯曲度、分叉数。
 * 输入为血管概率掩膜与骨架（拼接管线已提取，可在全景上重算）。
 */
import type { RasterImage, VesselStats } from './types.ts';
import { gaussianBlurGray, greenChannel } from './raster.ts';
import { skeletonize } from './vessel.ts';

const NB8: Array<[number, number]> = [
  [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1],
];

export interface SkeletonSegments {
  /** 每条线段的像素链 */
  chains: Array<Array<[number, number]>>;
  bifurcationCount: number;
}

/** 从骨架拆出端点到端点/分叉的线段 */
export function traceSegments(skel: Uint8Array, width: number, height: number): SkeletonSegments {
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : skel[y * width + x];
  const degree = (x: number, y: number) => {
    let d = 0;
    for (const [dx, dy] of NB8) d += at(x + dx, y + dy);
    return d;
  };
  let bifurcationCount = 0;
  const junctions = new Set<number>();
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (!at(x, y)) continue;
      const d = degree(x, y);
      if (d >= 3) {
        junctions.add(y * width + x);
        bifurcationCount++;
      }
    }
  }
  const visited = new Set<number>();
  const chains: Array<Array<[number, number]>> = [];
  const walk = (sx: number, sy: number) => {
    const chain: Array<[number, number]> = [[sx, sy]];
    let px = -1;
    let py = -1;
    let cx = sx;
    let cy = sy;
    visited.add(cy * width + cx);
    for (let guard = 0; guard < width * height; guard++) {
      let next: [number, number] | null = null;
      for (const [dx, dy] of NB8) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (!at(nx, ny) || (nx === px && ny === py)) continue;
        next = [nx, ny];
        break;
      }
      if (!next) break;
      [px, py] = [cx, cy];
      [cx, cy] = next;
      chain.push([cx, cy]);
      visited.add(cy * width + cx);
      if (junctions.has(cy * width + cx)) break;
    }
    if (chain.length >= 3) chains.push(chain);
  };
  // 从端点出发
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (!at(x, y) || visited.has(y * width + x)) continue;
      const d = degree(x, y);
      if (d === 1) walk(x, y);
    }
  }
  // 剩余的闭环
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (at(x, y) && !visited.has(y * width + x)) walk(x, y);
    }
  }
  return { chains, bifurcationCount };
}

/** 弯曲度 = 路径长度 / 端点直线距离 */
export function tortuosity(chain: Array<[number, number]>): number {
  if (chain.length < 2) return 1;
  let path = 0;
  for (let i = 1; i < chain.length; i++) {
    path += Math.hypot(chain[i][0] - chain[i - 1][0], chain[i][1] - chain[i - 1][1]);
  }
  const chord = Math.hypot(
    chain[chain.length - 1][0] - chain[0][0],
    chain[chain.length - 1][1] - chain[0][1],
  );
  return chord < 1e-6 ? path : path / chord;
}

/** 在骨架点处沿垂直方向估计血管直径（掩膜内全宽） */
function diameterAt(
  mask: Uint8Array,
  skel: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  // 用邻域骨架方向估计切线
  let tx = 0;
  let ty = 0;
  for (const [dx, dy] of NB8) {
    if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height) continue;
    if (skel[(y + dy) * width + (x + dx)]) {
      tx += dx;
      ty += dy;
    }
  }
  const tNorm = Math.hypot(tx, ty) || 1;
  tx /= tNorm;
  ty /= tNorm;
  const nx = -ty;
  const ny = tx;
  let half = 0;
  for (const sign of [-1, 1]) {
    let d = 1;
    while (d < 30) {
      const xx = Math.round(x + nx * d * sign);
      const yy = Math.round(y + ny * d * sign);
      if (xx < 0 || yy < 0 || xx >= width || yy >= height || !mask[yy * width + xx]) break;
      d++;
    }
    half += d - 1;
  }
  return half + 1;
}

export function analyzeVessels(pano: RasterImage): VesselStats & { skeleton: Uint8Array; mask: Uint8Array } {
  // 全景尺度上重新分割（绿通道 + 阈值）
  const green = gaussianBlurGray(greenChannel(pano), 1.4);
  // 大津法
  let histSum = 0;
  const bins = 256;
  const hist = new Float32Array(bins);
  for (let i = 0; i < green.data.length; i++) {
    if (pano.data[i * 4 + 3] < 10) continue;
    const b = Math.min(bins - 1, (green.data[i] * (bins - 1)) | 0);
    hist[b]++;
    histSum++;
  }
  let total = 0;
  for (let b = 0; b < bins; b++) total += b * hist[b];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let thr = 128;
  for (let b = 0; b < bins; b++) {
    wB += hist[b];
    if (!wB) continue;
    const wF = histSum - wB;
    if (!wF) break;
    sumB += b * hist[b];
    const varB = wB * wF * (sumB / wB - (total - sumB) / wF) ** 2;
    if (varB > maxVar) {
      maxVar = varB;
      thr = b;
    }
  }
  // 血管是暗结构：取低于阈值的像素
  const mask = new Uint8Array(green.data.length);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = pano.data[i * 4 + 3] >= 10 && green.data[i] * (bins - 1) < thr ? 1 : 0;
  }
  const skeleton = skeletonize(mask, pano.width, pano.height);
  const { chains, bifurcationCount } = traceSegments(skeleton, pano.width, pano.height);

  let totalLength = 0;
  let tortSum = 0;
  let tortMax = 1;
  let diamSum = 0;
  let diamCount = 0;
  for (const chain of chains) {
    let len = 0;
    for (let i = 1; i < chain.length; i++) {
      len += Math.hypot(chain[i][0] - chain[i - 1][0], chain[i][1] - chain[i - 1][1]);
    }
    totalLength += len;
    const t = tortuosity(chain);
    tortSum += t;
    tortMax = Math.max(tortMax, t);
    for (let k = 2; k < chain.length; k += 4) {
      const [x, y] = chain[k];
      diamSum += diameterAt(mask, skeleton, pano.width, pano.height, x, y);
      diamCount++;
    }
  }
  return {
    totalLengthPx: totalLength,
    meanDiameterPx: diamCount ? diamSum / diamCount : 0,
    meanTortuosity: chains.length ? tortSum / chains.length : 1,
    maxTortuosity: tortMax,
    segmentCount: chains.length,
    bifurcationCount,
    skeleton,
    mask,
  };
}
