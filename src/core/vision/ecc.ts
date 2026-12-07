// 粗到精 ECC（Lucas-Kanade / 高斯-牛顿）仿射精化
// 在血管响应图上对齐两张瓦片：以 RANSAC 仿射为初值，金字塔由粗到精，
// 用全重叠区图像梯度优化 6 个仿射参数，达到亚像素精度且不会退化为镜像/爆炸。
// 纯 CPU，Worker / Node 共用。

import { GrayImage, sampleGray, downsample2x } from './image';
import { Mat3, applyH, invert3, gaussSolve } from '../math';

interface Pyr {
  img: GrayImage;
  gx: Float32Array;
  gy: Float32Array;
}

function buildPyramid(g: GrayImage, levels: number): Pyr[] {
  const pyr: GrayImage[] = [g];
  for (let i = 1; i < levels; i++) pyr.push(downsample2x(pyr[i - 1]));
  return pyr.map((img) => {
    const { width: w, height: h, data } = img;
    const gx = new Float32Array(w * h);
    const gy = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        gx[i] = (data[i + 1] - data[i - 1]) * 0.5;
        gy[i] = (data[i + w] - data[i - w]) * 0.5;
      }
    }
    return { img, gx, gy };
  });
}

/** 仿射矩阵（A->B）求逆为 B->A 的 6 参数 [a,b,tx,c,d,ty] */
function affineInverseParams(H: Mat3): [number, number, number, number, number, number] {
  const inv = invert3(H);
  // inv 映射 B 坐标 -> A 坐标：A_x = inv0*Bx + inv1*By + inv2 ; A_y = inv3*Bx + inv4*By + inv5
  return [inv[0], inv[1], inv[2], inv[3], inv[4], inv[5]];
}

/**
 * ECC 精化。
 * @param vesselA A 瓦片血管响应（移动图）
 * @param vesselB B 瓦片血管响应（参考图）
 * @param initH A->B 初始仿射
 * @returns 精化后的 A->B 仿射；失败返回 null
 */
export function eccRefineAffine(
  vesselA: GrayImage,
  vesselB: GrayImage,
  initH: Mat3,
  opts: { levels?: number; iterations?: number; fineStep?: number } = {},
): Mat3 | null {
  const levels = opts.levels ?? 4;
  const maxIter = opts.iterations ?? 10;
  const fineStep = opts.fineStep ?? 2;
  const pyrA = buildPyramid(vesselA, levels);
  const pyrB = buildPyramid(vesselB, levels);

  // K 为 B->A 参数 [a,b,tx,c,d,ty]（当前层坐标）
  let k = affineInverseParams(initH);

  for (let li = levels - 1; li >= 0; li--) {
    const PA = pyrA[li];
    const PB = pyrB[li];
    const factor = Math.pow(2, li); // 相对全分辨率的缩小倍数
    if (li === levels - 1) {
      // 最粗层：平移按比例缩小
      k = [k[0], k[1], k[2] / factor, k[3], k[4], k[5] / factor];
    } else {
      // 从粗一层到本层（分辨率翻倍）：平移 ×2
      k = [k[0], k[1], k[2] * 2, k[3], k[4], k[5] * 2];
    }

    const step = li === 0 ? fineStep : 1;
    for (let it = 0; it < maxIter; it++) {
      const JtJ = new Float64Array(36);
      const Jtr = new Float64Array(6);
      let n = 0;
      for (let y = 0; y < PB.img.height; y += step) {
        for (let x = 0; x < PB.img.width; x += step) {
          const u = k[0] * x + k[1] * y + k[2];
          const v = k[3] * x + k[4] * y + k[5];
          if (u < 1 || v < 1 || u > PA.img.width - 2 || v > PA.img.height - 2) continue;
          const Iw = sampleGray(PA.img, u, v);
          const gu = sampleGray({ width: PA.img.width, height: PA.img.height, data: PA.gx }, u, v);
          const gv = sampleGray({ width: PA.img.width, height: PA.img.height, data: PA.gy }, u, v);
          const T = PB.img.data[y * PB.img.width + x];
          const r = Iw - T;
          // J 行 = [gu*x, gu*y, gu, gv*x, gv*y, gv]
          const J = [gu * x, gu * y, gu, gv * x, gv * y, gv];
          for (let i = 0; i < 6; i++) {
            Jtr[i] += J[i] * r;
            for (let j = 0; j < 6; j++) JtJ[i * 6 + j] += J[i] * J[j];
          }
          n++;
        }
      }
      if (n < 50) break;
      // LM 阻尼
      const lambda = 1e-3 * (JtJ[0] + JtJ[7] + JtJ[14] + JtJ[21] + JtJ[28] + JtJ[35]) / 6 + 1e-6;
      for (let i = 0; i < 6; i++) JtJ[i * 6 + i] += lambda;
      // 解 JtJ * Δk = -Jtr
      const rhs = new Float64Array(6);
      for (let i = 0; i < 6; i++) rhs[i] = -Jtr[i];
      const delta = gaussSolve(JtJ, rhs, 6);
      if (!delta) break;
      // 限制单步幅度，防止发散
      let maxD = 0;
      for (let i = 0; i < 6; i++) maxD = Math.max(maxD, Math.abs(delta[i]));
      const damp = maxD > 6 ? 6 / maxD : 1;
      for (let i = 0; i < 6; i++) k[i] += delta[i] * damp;
      // 收敛判断（平移/线性变化很小）
      if (maxD * damp < 1e-3 && it > 2) break;
    }
  }

  // 最终 k 是全分辨率 B->A；转回 A->B 仿射矩阵
  const K: Mat3 = [k[0], k[1], k[2], k[3], k[4], k[5], 0, 0, 1];
  const H = invert3(K);
  // 健康性：保向、尺度合理、有限
  const detLin = H[0] * H[4] - H[1] * H[3];
  if (!H.every((v) => isFinite(v)) || detLin < 0.2 || detLin > 6) return null;
  return H;
}

/** 便捷：用两张 RgbaImage 的绿通道血管响应做 ECC */
export function eccAlignImages(
  vesselA: GrayImage,
  vesselB: GrayImage,
  initH: Mat3,
): Mat3 | null {
  return eccRefineAffine(vesselA, vesselB, initH);
}

function downsampleN(g: GrayImage, times: number): GrayImage {
  let cur = g;
  for (let i = 0; i < times; i++) cur = downsample2x(cur);
  return cur;
}

function sampleNearest(g: GrayImage, x: number, y: number): number {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= g.width || yi >= g.height) return -1;
  return g.data[yi * g.width + xi];
}

/**
 * 粗到精稠密平移初值（基于血管响应互相关）。
 * 返回 A->B 的平移仿射 H=[1,0,tx;0,1,ty]（全分辨率坐标），失败返回 null。
 * 不依赖分叉点，对稀疏/弱纹理方位瓦片依然稳健。
 */
export function denseTranslationAffine(vesselA: GrayImage, vesselB: GrayImage): Mat3 | null {
  // /8 粗搜
  const Ac = downsampleN(vesselA, 3);
  const Bc = downsampleN(vesselB, 3);
  const s8 = 8;
  const range8 = Math.min(60, Math.floor(Math.min(Ac.width, Ac.height) * 0.6));
  let best = { tx: 0, ty: 0, score: -Infinity };
  const step = 2;
  for (let ty = -range8; ty <= range8; ty += step) {
    for (let tx = -range8; tx <= range8; tx += step) {
      // A->B 平移 t：B(x,y) 对应 A(x - t)
      let score = 0;
      let cnt = 0;
      for (let y = 0; y < Bc.height; y += 2) {
        for (let x = 0; x < Bc.width; x += 2) {
          const bv = Bc.data[y * Bc.width + x];
          if (bv < 0.05) continue; // 只在 B 的血管/强响应处计分
          const av = sampleNearest(Ac, x - tx, y - ty);
          if (av < 0) continue;
          score += bv * av;
          cnt++;
        }
      }
      score /= Math.max(1, cnt);
      if (score > best.score) best = { tx, ty, score };
    }
  }
  // /4 精修（在 /8 最优 ×2 附近）
  const A4 = downsampleN(vesselA, 2);
  const B4 = downsampleN(vesselB, 2);
  const t4x0 = best.tx * 2;
  const t4y0 = best.ty * 2;
  let best4 = { tx: t4x0, ty: t4y0, score: -Infinity };
  for (let ty = t4y0 - 6; ty <= t4y0 + 6; ty++) {
    for (let tx = t4x0 - 6; tx <= t4x0 + 6; tx++) {
      let score = 0;
      let cnt = 0;
      for (let y = 0; y < B4.height; y += 2) {
        for (let x = 0; x < B4.width; x += 2) {
          const bv = B4.data[y * B4.width + x];
          if (bv < 0.05) continue;
          const av = sampleNearest(A4, x - tx, y - ty);
          if (av < 0) continue;
          score += bv * av;
          cnt++;
        }
      }
      score /= Math.max(1, cnt);
      if (score > best4.score) best4 = { tx, ty, score };
    }
  }
  // 换算回全分辨率（/4 坐标 ×4）
  const txFull = best4.tx * 4;
  const tyFull = best4.ty * 4;
  if (!isFinite(txFull) || Math.abs(txFull) > vesselA.width * 1.5 || Math.abs(tyFull) > vesselA.height * 1.5) return null;
  return [1, 0, txFull, 0, 1, tyFull, 0, 0, 1];
}

/** 评估 A->B 仿射下的稠密血管对齐得分（越高越好），用于多初值择优 */
export function denseAlignScore(H: Mat3, vesselA: GrayImage, vesselB: GrayImage): number {
  const inv = invert3(H);
  let score = 0;
  let cnt = 0;
  const step = 3;
  for (let y = 0; y < vesselB.height; y += step) {
    for (let x = 0; x < vesselB.width; x += step) {
      const bv = vesselB.data[y * vesselB.width + x];
      if (bv < 0.06) continue;
      const [u, v] = applyH(inv, x, y);
      const av = sampleGray(vesselA, u, v);
      score += bv * av;
      cnt++;
    }
  }
  return score / Math.max(1, cnt);
}

export { applyH };
