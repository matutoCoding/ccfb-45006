/**
 * 全景融合：
 * - 增益补偿（消除各张照片曝光差）
 * - 距离羽化加权 / 两带（Laplacian）融合
 * 在等距柱状画布上做逆映射光栅化。
 */
import type { CameraPose, PanoGeometry, RasterImage } from './types.ts';
import { rayToPixel } from './camera.ts';
import { createRaster, sampleBilinear } from './raster.ts';
import { clamp } from './rng.ts';

export interface WarpedTile {
  camera: CameraPose;
  image: RasterImage;
  /** 全景画布上的软权重（含圆形视野与距离羽化） */
  weight: Float32Array;
}

/** 距离场：tile 内每个像素到视野边界的归一化距离（0..1） */
export function fieldDistance(image: RasterImage): Float32Array {
  const w = image.width;
  const h = image.height;
  const inside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inside[i] = image.data[i * 4 + 3] > 10 ? 1 : 0;
  // 两遍 Chamfer 距离
  const dist = new Float32Array(w * h);
  const INF = 1e6;
  for (let i = 0; i < dist.length; i++) dist[i] = inside[i] ? INF : 0;
  const pass = (reverse: boolean) => {
    for (let y0 = 0; y0 < h; y0++) {
      for (let x0 = 0; x0 < w; x0++) {
        const y = reverse ? h - 1 - y0 : y0;
        const x = reverse ? w - 1 - x0 : x0;
        const i = y * w + x;
        const neighbors: number[] = [];
        if (x > 0) neighbors.push(i - 1);
        if (y > 0) neighbors.push(i - w);
        if (x > 0 && y > 0) neighbors.push(i - w - 1);
        if (x < w - 1 && y > 0) neighbors.push(i - w + 1);
        for (const n of neighbors) dist[i] = Math.min(dist[i], dist[n] + 1);
      }
    }
  };
  pass(false);
  pass(true);
  let maxD = 1;
  for (const d of dist) maxD = Math.max(maxD, d);
  for (let i = 0; i < dist.length; i++) dist[i] = clamp(dist[i] / maxD, 0, 1);
  return dist;
}

/** Brown 增益补偿：迭代求解各 tile 乘性增益，使重叠区亮度一致 */
export function gainCompensation(tiles: RasterImage[], overlap: number[][], iterations = 8): number[] {
  const n = tiles.length;
  const gains = new Array(n).fill(1);
  const means = tiles.map((t) => {
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < t.width * t.height; i++) {
      if (t.data[i * 4 + 3] < 10) continue;
      const j = i * 4;
      sum += (t.data[j] + t.data[j + 1] + t.data[j + 2]) / 3;
      cnt++;
    }
    return cnt ? sum / cnt : 128;
  });
  const sigma = 12;
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n; i++) {
      let num = 0;
      let den = 0;
      for (let j = 0; j < n; j++) {
        if (i === j || overlap[i][j] <= 0) continue;
        const wij = overlap[i][j];
        num += wij * 2 * sigma * sigma * gains[j] * means[j];
        den += wij * (sigma * sigma + means[i] * means[i] + means[j] * means[j]);
      }
      if (den > 0) gains[i] = clamp(num / den, 0.5, 2.0);
    }
  }
  // 归一化保持整体亮度
  const meanGain = gains.reduce((a, b) => a + b, 0) / n;
  return gains.map((g) => g / meanGain);
}

/** 计算每对 tile 在全景画布上的重叠像素数（用于增益补偿权重） */
export function overlapMatrix(
  cameras: CameraPose[],
  geo: PanoGeometry,
  tileW: number,
  tileH: number,
): number[][] {
  const n = cameras.length;
  const cover: Uint8Array[] = cameras.map((cam) => {
    const m = new Uint8Array(geo.width * geo.height);
    for (let py = 0; py < geo.height; py += 2) {
      for (let px = 0; px < geo.width; px += 2) {
        const theta = geo.thetaMin + ((px + 0.5) / geo.width) * (geo.thetaMax - geo.thetaMin);
        const phi = geo.phiMin + (1 - (py + 0.5) / geo.height) * (geo.phiMax - geo.phiMin);
        const cp = Math.cos(phi);
        const v = [cp * Math.cos(theta), cp * Math.sin(theta), Math.sin(phi)] as [number, number, number];
        const tp = rayToPixel(cam, v, tileW, tileH);
        if (tp) m[py * geo.width + px] = 1;
      }
    }
    return m;
  });
  const mat = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let count = 0;
      for (let k = 0; k < geo.width * geo.height; k++) {
        if (cover[i][k] && cover[j][k]) count++;
      }
      mat[i][j] = count;
      mat[j][i] = count;
    }
  }
  return mat;
}

/** 羽化加权融合 */
export function featherBlend(
  tiles: RasterImage[],
  cameras: CameraPose[],
  geo: PanoGeometry,
  gains: number[],
): RasterImage {
  const out = createRaster(geo.width, geo.height);
  const weightSum = new Float32Array(geo.width * geo.height);
  const distances = tiles.map((t) => fieldDistance(t));
  for (let ti = 0; ti < tiles.length; ti++) {
    const tile = tiles[ti];
    const cam = cameras[ti];
    const dist = distances[ti];
    const gain = gains[ti];
    for (let py = 0; py < geo.height; py++) {
      for (let px = 0; px < geo.width; px++) {
        const theta = geo.thetaMin + ((px + 0.5) / geo.width) * (geo.thetaMax - geo.thetaMin);
        const phi = geo.phiMin + (1 - (py + 0.5) / geo.height) * (geo.phiMax - geo.phiMin);
        const cp = Math.cos(phi);
        const v = [cp * Math.cos(theta), cp * Math.sin(theta), Math.sin(phi)] as [number, number, number];
        const tp = rayToPixel(cam, v, tile.width, tile.height);
        if (!tp) continue;
        const sx = Math.round(tp.x);
        const sy = Math.round(tp.y);
        if (sx < 0 || sy < 0 || sx >= tile.width || sy >= tile.height) continue;
        const idx = sy * tile.width + sx;
        if (tile.data[idx * 4 + 3] < 10) continue;
        const w = Math.pow(dist[idx], 1.5);
        const [r, g, b] = sampleBilinear(tile, tp.x, tp.y);
        const oi = py * geo.width + px;
        const ww = weightSum[oi] + w;
        for (let c = 0; c < 3; c++) {
          const val = (c === 0 ? r : c === 1 ? g : b) * gain;
          const prev = out.data[oi * 4 + c] * weightSum[oi];
          out.data[oi * 4 + c] = (prev + val * w) / ww;
        }
        weightSum[oi] = ww;
        out.data[oi * 4 + 3] = ww > 1e-6 ? 255 : 0;
      }
    }
  }
  return out;
}

/** 两带融合：低频用羽化权重，高频取局部最锐 tile，兼顾亮度平滑与血管清晰 */
export function twoBandBlend(
  tiles: RasterImage[],
  cameras: CameraPose[],
  geo: PanoGeometry,
  gains: number[],
): RasterImage {
  const feathered = featherBlend(tiles, cameras, geo, gains);
  // 高频层：在每个像素选权重最大（最靠近视野中心）的 tile，保留其原始纹理
  const high = createRaster(geo.width, geo.height);
  const bestWeight = new Float32Array(geo.width * geo.height);
  const distances = tiles.map((t) => fieldDistance(t));
  for (let ti = 0; ti < tiles.length; ti++) {
    const tile = tiles[ti];
    const cam = cameras[ti];
    const dist = distances[ti];
    const gain = gains[ti];
    for (let py = 0; py < geo.height; py++) {
      for (let px = 0; px < geo.width; px++) {
        const theta = geo.thetaMin + ((px + 0.5) / geo.width) * (geo.thetaMax - geo.thetaMin);
        const phi = geo.phiMin + (1 - (py + 0.5) / geo.height) * (geo.phiMax - geo.phiMin);
        const cp = Math.cos(phi);
        const v = [cp * Math.cos(theta), cp * Math.sin(theta), Math.sin(phi)] as [number, number, number];
        const tp = rayToPixel(cam, v, tile.width, tile.height);
        if (!tp) continue;
        const sx = Math.round(tp.x);
        const sy = Math.round(tp.y);
        if (sx < 0 || sy < 0 || sx >= tile.width || sy >= tile.height) continue;
        const idx = sy * tile.width + sx;
        if (tile.data[idx * 4 + 3] < 10) continue;
        const w = dist[idx];
        const oi = py * geo.width + px;
        if (w <= bestWeight[oi]) continue;
        bestWeight[oi] = w;
        const [r, g, b] = sampleBilinear(tile, tp.x, tp.y);
        high.data[oi * 4] = r * gain;
        high.data[oi * 4 + 1] = g * gain;
        high.data[oi * 4 + 2] = b * gain;
        high.data[oi * 4 + 3] = 255;
      }
    }
  }
  // 输出 = 羽化低频 + 选中 tile 的高频（用 3x3 盒式近似低通）
  const out = createRaster(geo.width, geo.height);
  for (let y = 0; y < geo.height; y++) {
    for (let x = 0; x < geo.width; x++) {
      const i = y * geo.width + x;
      if (feathered.data[i * 4 + 3] < 10) continue;
      let lr = 0, lg = 0, lb = 0, hr = 0, hg = 0, hb = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = clamp(x + dx, 0, geo.width - 1);
          const yy = clamp(y + dy, 0, geo.height - 1);
          const j = yy * geo.width + xx;
          lr += feathered.data[j * 4];
          lg += feathered.data[j * 4 + 1];
          lb += feathered.data[j * 4 + 2];
          hr += high.data[j * 4];
          hg += high.data[j * 4 + 1];
          hb += high.data[j * 4 + 2];
          n++;
        }
      }
      lr /= n; lg /= n; lb /= n; hr /= n; hg /= n; hb /= n;
      out.data[i * 4] = clamp(lr + (feathered.data[i * 4] - lr) * 0.35 + (high.data[i * 4] - hr) * 0.9, 0, 255);
      out.data[i * 4 + 1] = clamp(lg + (feathered.data[i * 4 + 1] - lg) * 0.35 + (high.data[i * 4 + 1] - hg) * 0.9, 0, 255);
      out.data[i * 4 + 2] = clamp(lb + (feathered.data[i * 4 + 2] - lb) * 0.35 + (high.data[i * 4 + 2] - hb) * 0.9, 0, 255);
      out.data[i * 4 + 3] = 255;
    }
  }
  return out;
}
