// 全景拼接融合：球面/单应变换重采样 + 曝光增益校正 + Laplacian 多频段融合
// 纯 CPU，Worker 中运行；输出的全景图同时用于 WebGL 显示、报告与随访对比。

import { RgbaImage, createRgba, sampleRgba, GrayImage, downsample2x } from './image';
import { Mat3, applyH, invert3, clamp, smoothstep } from '../math';

export interface BlendTile {
  id: string;
  image: RgbaImage;
  /** 瓦片像素 -> 全景画布像素 */
  H: Mat3;
}

export interface BlendOptions {
  /** 全分辨率接缝羽化宽度（像素） */
  featherPx?: number;
  levels?: number;
  /** 进度回调 */
  progress?: (phase: string, percent: number, message?: string) => void;
}

interface TileCoverage {
  /** 与瓦片同分辨率的覆盖权重 0..1（含黑边/alpha 处理） */
  cov: Float32Array;
  circular: boolean;
  radius: number;
  cx: number;
  cy: number;
  meanR: number;
  meanG: number;
  meanB: number;
}

/** 计算瓦片覆盖掩码与平均颜色（用于增益校正） */
function computeCoverage(img: RgbaImage): TileCoverage {
  const { width: w, height: h, data } = img;
  let hasAlpha = false;
  let alphaCount = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) {
      hasAlpha = true;
      alphaCount++;
    }
  }
  const cov = new Float32Array(w * h);
  const circular = hasAlpha && alphaCount > w * h * 0.02;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  if (circular) {
    for (let p = 0; p < w * h; p++) {
      cov[p] = data[p * 4 + 3] / 255;
      if (cov[p] > 0.9) {
        sr += data[p * 4];
        sg += data[p * 4 + 1];
        sb += data[p * 4 + 2];
        n++;
      }
    }
  } else {
    for (let p = 0; p < w * h; p++) {
      const r = data[p * 4] / 255;
      const g = data[p * 4 + 1] / 255;
      const b = data[p * 4 + 2] / 255;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      cov[p] = smoothstep(0.03, 0.16, luma);
      if (cov[p] > 0.9) {
        sr += data[p * 4];
        sg += data[p * 4 + 1];
        sb += data[p * 4 + 2];
        n++;
      }
    }
  }
  n = Math.max(1, n);
  return {
    cov,
    circular,
    radius: Math.min(w, h) / 2,
    cx: w / 2,
    cy: h / 2,
    meanR: sr / n / 255,
    meanG: sg / n / 255,
    meanB: sb / n / 255,
  };
}

/** 双线性放大灰度缓冲到目标尺寸 */
function resizeGrayBilinear(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy = dh === 1 ? 0 : (y / (dh - 1)) * (sh - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = dw === 1 ? 0 : (x / (dw - 1)) * (sw - 1);
      const x0 = Math.floor(sx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const fx = sx - x0;
      const v00 = src[y0 * sw + x0];
      const v10 = src[y0 * sw + x1];
      const v01 = src[y1 * sw + x0];
      const v11 = src[y1 * sw + x1];
      out[y * dw + x] =
        v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
    }
  }
  return out;
}

function grayFromFloat(data: Float32Array, w: number, h: number): GrayImage {
  return { width: w, height: h, data };
}

/**
 * 多频段融合主函数。
 * 流程：增益校正 -> 每层把瓦片重采样到该层画布 -> 构造 Laplacian 带
 * -> 用随层变宽的软权重累加归一 -> 从粗到细重建。
 */
export function blendMosaic(
  tiles: BlendTile[],
  mosaicWidth: number,
  mosaicHeight: number,
  opts: BlendOptions = {},
): RgbaImage {
  const feather = opts.featherPx ?? 70;
  const levels = opts.levels ?? 5;
  const progress = opts.progress ?? (() => {});
  const W = mosaicWidth;
  const H = mosaicHeight;

  const coverages = tiles.map((t) => computeCoverage(t.image));
  // 增益：以各瓦片平均亮度的中位数为目标，逐通道校正
  const med = (vals: number[]): number => {
    const s = [...vals].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const targetR = med(coverages.map((c) => c.meanR));
  const targetG = med(coverages.map((c) => c.meanG));
  const targetB = med(coverages.map((c) => c.meanB));
  const gains = coverages.map((c) => ({
    r: clamp(targetR / Math.max(0.05, c.meanR), 0.82, 1.22),
    g: clamp(targetG / Math.max(0.05, c.meanG), 0.82, 1.22),
    b: clamp(targetB / Math.max(0.05, c.meanB), 0.82, 1.22),
  }));

  // 各层 blended Laplacian 带
  const bands: Array<{ w: number; h: number; rgb: Float32Array }> = [];

  for (let l = 0; l < levels; l++) {
    const scale = Math.pow(2, l);
    const lw = Math.max(8, Math.round(W / scale));
    const lh = Math.max(8, Math.round(H / scale));
    const accR = new Float32Array(lw * lh);
    const accG = new Float32Array(lw * lh);
    const accB = new Float32Array(lw * lh);
    const accW = new Float32Array(lw * lh);

    // 该层全分辨率等效羽化宽度：细层窄（避免血管重影），粗层宽（融合亮度）
    const featherFull = Math.min(feather, 12 * scale);
    const featherLevel = featherFull / scale;

    for (let ti = 0; ti < tiles.length; ti++) {
      const tile = tiles[ti];
      const cov = coverages[ti];
      const gain = gains[ti];
      // M_l: 瓦片坐标 -> 该层画布坐标 = S(1/scale) * H
      const Ml: Mat3 = [
        tile.H[0] / scale, tile.H[1] / scale, tile.H[2] / scale,
        tile.H[3] / scale, tile.H[4] / scale, tile.H[5] / scale,
        tile.H[6], tile.H[7], tile.H[8],
      ];
      const Kl = invert3(Ml);
      // 瓦片四角在该层的包围盒
      let bx0 = Infinity;
      let by0 = Infinity;
      let bx1 = -Infinity;
      let by1 = -Infinity;
      for (const [cx, cy] of [[0, 0], [tile.image.width, 0], [0, tile.image.height], [tile.image.width, tile.image.height]] as Array<[number, number]>) {
        const [x, y] = applyH(Ml, cx, cy);
        bx0 = Math.min(bx0, x);
        by0 = Math.min(by0, y);
        bx1 = Math.max(bx1, x);
        by1 = Math.max(by1, y);
      }
      const x0 = Math.max(0, Math.floor(bx0) - 1);
      const y0 = Math.max(0, Math.floor(by0) - 1);
      const x1 = Math.min(lw - 1, Math.ceil(bx1) + 1);
      const y1 = Math.min(lh - 1, Math.ceil(by1) + 1);
      if (x1 < x0 || y1 < y0) continue;

      // 重采样到该层的颜色缓冲
      const color = new Float32Array(lw * lh * 3);
      const wmap = new Float32Array(lw * lh);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const [tx, ty] = applyH(Kl, x, y);
          const s = sampleRgba(tile.image, tx, ty);
          if (!s) continue;
          let w = 0;
          if (cov.circular) {
            const r = Math.hypot(tx - cov.cx, ty - cov.cy);
            w = 1 - smoothstep(cov.radius - featherFull, cov.radius - 1, r);
          } else {
            const ci = Math.round(clamp(tx, 0, tile.image.width - 1));
            const cj = Math.round(clamp(ty, 0, tile.image.height - 1));
            w = cov.cov[cj * tile.image.width + ci];
            // 边缘小羽化
            const edgeD = Math.min(tx, ty, tile.image.width - 1 - tx, tile.image.height - 1 - ty);
            w *= smoothstep(0, Math.max(4, featherLevel), edgeD);
          }
          if (w <= 0.01) continue;
          const p = y * lw + x;
          color[p * 3] = (s[0] / 255) * gain.r;
          color[p * 3 + 1] = (s[1] / 255) * gain.g;
          color[p * 3 + 2] = (s[2] / 255) * gain.b;
          wmap[p] = w;
        }
      }

      // 构造 Laplacian 带：color - 低通(2x2 降采样再双线性放大)
      const lap = new Float32Array(lw * lh * 3);
      if (l < levels - 1) {
        for (let c = 0; c < 3; c++) {
          const ch = new Float32Array(lw * lh);
          for (let p = 0; p < lw * lh; p++) ch[p] = color[p * 3 + c];
          const small = downsample2x(grayFromFloat(ch, lw, lh));
          const low = resizeGrayBilinear(small.data, small.width, small.height, lw, lh);
          for (let p = 0; p < lw * lh; p++) lap[p * 3 + c] = color[p * 3 + c] - low[p];
        }
      } else {
        lap.set(color);
      }

      // 加权累加
      for (let p = 0; p < lw * lh; p++) {
        const w = wmap[p];
        if (w <= 0.01) continue;
        accR[p] += lap[p * 3] * w;
        accG[p] += lap[p * 3 + 1] * w;
        accB[p] += lap[p * 3 + 2] * w;
        accW[p] += w;
      }
      progress('blend', 20 + Math.round(((l * tiles.length + ti) / (levels * tiles.length)) * 78), `多频段融合 L${l} · 瓦片 ${ti + 1}/${tiles.length}`);
    }

    const rgb = new Float32Array(lw * lh * 3);
    for (let p = 0; p < lw * lh; p++) {
      const w = accW[p];
      if (w > 1e-4) {
        rgb[p * 3] = accR[p] / w;
        rgb[p * 3 + 1] = accG[p] / w;
        rgb[p * 3 + 2] = accB[p] / w;
      }
    }
    bands.push({ w: lw, h: lh, rgb });
  }

  // 从粗到细重建
  progress('blend', 99, '重建全景图…');
  let recon = bands[bands.length - 1].rgb;
  let rw = bands[bands.length - 1].w;
  let rh = bands[bands.length - 1].h;
  for (let l = bands.length - 2; l >= 0; l--) {
    const target = bands[l];
    const upR = resizeGrayBilinear(
      recon.filter((_, i) => i % 3 === 0), rw, rh, target.w, target.h,
    );
    const upG = resizeGrayBilinear(
      recon.filter((_, i) => i % 3 === 1), rw, rh, target.w, target.h,
    );
    const upB = resizeGrayBilinear(
      recon.filter((_, i) => i % 3 === 2), rw, rh, target.w, target.h,
    );
    const merged = new Float32Array(target.w * target.h * 3);
    for (let p = 0; p < target.w * target.h; p++) {
      merged[p * 3] = upR[p] + target.rgb[p * 3];
      merged[p * 3 + 1] = upG[p] + target.rgb[p * 3 + 1];
      merged[p * 3 + 2] = upB[p] + target.rgb[p * 3 + 2];
    }
    recon = merged;
    rw = target.w;
    rh = target.h;
  }

  const out = createRgba(W, H);
  const od = out.data;
  // 用第 0 层权重判断覆盖（重建坐标即全分辨率）
  // 重建尺寸应等于 W,H（l=0 层）
  for (let p = 0; p < W * H; p++) {
    const i = p * 4;
    od[i] = clamp(Math.round(recon[p * 3] * 255), 0, 255);
    od[i + 1] = clamp(Math.round(recon[p * 3 + 1] * 255), 0, 255);
    od[i + 2] = clamp(Math.round(recon[p * 3 + 2] * 255), 0, 255);
    od[i + 3] = 255;
  }
  progress('blend', 100, '融合完成');
  return out;
}
