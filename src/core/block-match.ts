/**
 * 块匹配稠密配准（NCC + 亚像素峰值 + 加权相似拟合）。
 *
 * 在已用先验矫正到同一平面的两幅图之间，对强纹理点取局部窗口，
 * 在小搜索邻域内做归一化互相关（Pearson NCC）找亚像素位移，
 * 收集稠密对应后用最小二乘拟合相似变换。
 */
import type { GrayImage, Similarity } from './types.ts';
import { fitSimilarity } from './similarity.ts';
import { gaussianBlurGray } from './raster.ts';

export interface BlockMatchOptions {
  gridStep: number;
  windowRadius: number;
  searchRadius: number;
  searchStep?: number;
  nccThreshold: number;
}

/** 局部窗口 Pearson NCC：模板 T 的 (tx0,ty0) 窗口与 M 的 (mx,my) 窗口 */
function windowNcc(
  t: GrayImage,
  m: GrayImage,
  tx0: number,
  ty0: number,
  mx: number,
  my: number,
  r: number,
): number {
  let st = 0;
  let sm = 0;
  const n = (2 * r + 1) * (2 * r + 1);
  const tVals = new Float64Array(n);
  const mVals = new Float64Array(n);
  let k = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const ax = tx0 + dx;
      const ay = ty0 + dy;
      const bx = mx + dx;
      const by = my + dy;
      if (ax < 0 || ay < 0 || ax >= t.width || ay >= t.height) return -2;
      if (bx < 0 || by < 0 || bx >= m.width || by >= m.height) return -2;
      const tv = t.data[ay * t.width + ax];
      const mv = m.data[by * m.width + bx];
      tVals[k] = tv;
      mVals[k] = mv;
      st += tv;
      sm += mv;
      k++;
    }
  }
  const mt = st / n;
  const mm = sm / n;
  let cov = 0;
  let vt = 0;
  let vm = 0;
  for (let i = 0; i < n; i++) {
    const dt = tVals[i] - mt;
    const dm = mVals[i] - mm;
    cov += dt * dm;
    vt += dt * dt;
    vm += dm * dm;
  }
  const den = Math.sqrt(vt * vm);
  return den < 1e-12 ? -2 : cov / den;
}

/** 强纹理掩膜：局部梯度能量高于均值的点（血管边缘） */
function textureMask(g: GrayImage): Float32Array {
  const blur = gaussianBlurGray(g, 1.2);
  const energy = new Float32Array(g.width * g.height);
  let sum = 0;
  let cnt = 0;
  for (let y = 2; y < g.height - 2; y++) {
    for (let x = 2; x < g.width - 2; x++) {
      const i = y * g.width + x;
      const gx = blur.data[i + 1] - blur.data[i - 1];
      const gy = blur.data[i + g.width] - blur.data[i - g.width];
      energy[i] = gx * gx + gy * gy;
      sum += energy[i];
      cnt++;
    }
  }
  const mean = sum / Math.max(1, cnt);
  return energy.map((e) => (e > mean * 1.4 ? 1 : 0));
}

export interface BlockMatchResult {
  warp: Similarity | null;
  matches: number;
  meanNcc: number;
  pairs: Array<{ p: { x: number; y: number }; q: { x: number; y: number }; w: number }>;
}

export function blockMatchAlign(
  template: GrayImage,
  moving: GrayImage,
  field: Uint8Array | undefined,
  opts: BlockMatchOptions,
): BlockMatchResult {
  const r = opts.windowRadius;
  const step = opts.searchStep ?? 1;
  const mask = textureMask(template);
  const pairs: BlockMatchResult['pairs'] = [];
  let nccSum = 0;

  const yMin = r + opts.searchRadius + 4;
  const yMax = template.height - r - opts.searchRadius - 4;
  const xMin = r + opts.searchRadius + 4;
  const xMax = template.width - r - opts.searchRadius - 4;

  for (let y = yMin; y < yMax; y += opts.gridStep) {
    for (let x = xMin; x < xMax; x += opts.gridStep) {
      const i = y * template.width + x;
      if (!mask[i]) continue;
      if (field && !field[i]) continue;
      let bestNcc = opts.nccThreshold;
      let bestDx = 0;
      let bestDy = 0;
      for (let dy = -opts.searchRadius; dy <= opts.searchRadius; dy += step) {
        for (let dx = -opts.searchRadius; dx <= opts.searchRadius; dx += step) {
          const ncc = windowNcc(template, moving, x, y, x + dx, y + dy, r);
          if (ncc > bestNcc) {
            bestNcc = ncc;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
      if (bestNcc >= opts.nccThreshold) {
        // 亚像素：沿 x、y 三点抛物线峰值插值（始终用步长 1 精确采样）
        const c0 = windowNcc(template, moving, x, y, x + bestDx, y + bestDy, r);
        const xL = windowNcc(template, moving, x, y, x + bestDx - 1, y + bestDy, r);
        const xR = windowNcc(template, moving, x, y, x + bestDx + 1, y + bestDy, r);
        const yU = windowNcc(template, moving, x, y, x + bestDx, y + bestDy - 1, r);
        const yD = windowNcc(template, moving, x, y, x + bestDx, y + bestDy + 1, r);
        const denomX = xL - 2 * c0 + xR;
        const denomY = yU - 2 * c0 + yD;
        const subDx = Math.abs(denomX) > 1e-9 ? (xL - xR) / (2 * denomX) : 0;
        const subDy = Math.abs(denomY) > 1e-9 ? (yU - yD) / (2 * denomY) : 0;
        pairs.push({
          p: { x, y },
          q: {
            x: x + bestDx + Math.max(-1, Math.min(1, subDx)),
            y: y + bestDy + Math.max(-1, Math.min(1, subDy)),
          },
          w: bestNcc,
        });
        nccSum += bestNcc;
      }
    }
  }
  if (pairs.length < 12) return { warp: null, matches: pairs.length, meanNcc: 0, pairs };
  const warp = fitSimilarity(pairs.map((pp) => ({ p: pp.p, q: pp.q })));
  return { warp, matches: pairs.length, meanNcc: nccSum / pairs.length, pairs };
}
