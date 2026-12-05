/**
 * 纯 TypeScript 位图运算（无 Canvas / DOM），worker 与 Node 测试共用同一份代码。
 */
import type { RasterImage } from './types.ts';
import { clamp } from './rng.ts';

export function createRaster(width: number, height: number, data?: Uint8ClampedArray): RasterImage {
  return { width, height, data: data ? new Uint8ClampedArray(data) : new Uint8ClampedArray(width * height * 4) };
}

export function cloneRaster(img: RasterImage): RasterImage {
  return { width: img.width, height: img.height, data: Uint8ClampedArray.from(img.data) };
}

export function setPx(img: RasterImage, x: number, y: number, r: number, g: number, b: number, a = 255): void {
  const ix = x | 0;
  const iy = y | 0;
  if (ix < 0 || iy < 0 || ix >= img.width || iy >= img.height) return;
  const i = (iy * img.width + ix) * 4;
  img.data[i] = clamp(r, 0, 255);
  img.data[i + 1] = clamp(g, 0, 255);
  img.data[i + 2] = clamp(b, 0, 255);
  img.data[i + 3] = a;
}

export function getPx(img: RasterImage, x: number, y: number): [number, number, number, number] {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

/** 双线性采样，越界返回黑色透明 */
export function sampleBilinear(img: RasterImage, x: number, y: number): [number, number, number, number] {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  if (x0 < 0 || y0 < 0 || x1 >= img.width || y1 >= img.height) return [0, 0, 0, 0];
  const fx = x - x0;
  const fy = y - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  const out = [0, 0, 0, 0] as [number, number, number, number];
  const idx = [
    (y0 * img.width + x0) * 4,
    (y0 * img.width + x1) * 4,
    (y1 * img.width + x0) * 4,
    (y1 * img.width + x1) * 4,
  ];
  const weights = [w00, w10, w01, w11];
  for (let c = 0; c < 4; c++) {
    out[c] =
      img.data[idx[0] + c] * weights[0] +
      img.data[idx[1] + c] * weights[1] +
      img.data[idx[2] + c] * weights[2] +
      img.data[idx[3] + c] * weights[3];
  }
  return out;
}

/** 浮点累加缓冲（HDR，用于融合） */
export interface FloatBuffer {
  width: number;
  height: number;
  rgb: Float32Array;
  w: Float32Array;
}

export function createFloatBuffer(width: number, height: number): FloatBuffer {
  return { width, height, rgb: new Float32Array(width * height * 3), w: new Float32Array(width * height) };
}

/** 灰度图（0..1） */
export interface GrayImage {
  width: number;
  height: number;
  data: Float32Array;
}

export function toGray(img: RasterImage): GrayImage {
  const out: GrayImage = { width: img.width, height: img.height, data: new Float32Array(img.width * img.height) };
  for (let i = 0; i < out.data.length; i++) {
    const j = i * 4;
    out.data[i] = (0.299 * img.data[j] + 0.587 * img.data[j + 1] + 0.114 * img.data[j + 2]) / 255;
  }
  return out;
}

/** 绿通道（血管/病灶对比度最高） */
export function greenChannel(img: RasterImage): GrayImage {
  const out: GrayImage = { width: img.width, height: img.height, data: new Float32Array(img.width * img.height) };
  for (let i = 0; i < out.data.length; i++) out.data[i] = img.data[i * 4 + 1] / 255;
  return out;
}

/** 可分离高斯卷积 */
export function gaussianBlurGray(src: GrayImage, sigma: number): GrayImage {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel: number[] = [];
  let sum = 0;
  for (let k = -radius; k <= radius; k++) {
    const v = Math.exp(-(k * k) / (2 * sigma * sigma));
    kernel.push(v);
    sum += v;
  }
  for (let k = 0; k < kernel.length; k++) kernel[k] /= sum;
  const tmp: GrayImage = { width: src.width, height: src.height, data: new Float32Array(src.data.length) };
  const out: GrayImage = { width: src.width, height: src.height, data: new Float32Array(src.data.length) };
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = clamp(x + k, 0, src.width - 1);
        acc += src.data[y * src.width + xx] * kernel[k + radius];
      }
      tmp.data[y * src.width + x] = acc;
    }
  }
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = clamp(y + k, 0, src.height - 1);
        acc += tmp.data[yy * src.width + x] * kernel[k + radius];
      }
      out.data[y * src.width + x] = acc;
    }
  }
  return out;
}

export function grayToRaster(g: GrayImage): RasterImage {
  const img = createRaster(g.width, g.height);
  for (let i = 0; i < g.data.length; i++) {
    const v = clamp(g.data[i] * 255, 0, 255);
    const j = i * 4;
    img.data[j] = v;
    img.data[j + 1] = v;
    img.data[j + 2] = v;
    img.data[j + 3] = 255;
  }
  return img;
}

/** CLAHE 风格局部对比度增强（简化版：分块直方图均衡 + 双线性插值） */
export function claheGray(src: GrayImage, tilesX = 8, tilesY = 8, clipLimit = 2.5): GrayImage {
  const out: GrayImage = { width: src.width, height: src.height, data: new Float32Array(src.data.length) };
  const tw = Math.ceil(src.width / tilesX);
  const th = Math.ceil(src.height / tilesY);
  const bins = 256;
  const maps: Float32Array[] = [];
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const hist = new Float32Array(bins);
      const x0 = tx * tw;
      const y0 = ty * th;
      const x1 = Math.min(src.width, x0 + tw);
      const y1 = Math.min(src.height, y0 + th);
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          hist[Math.min(bins - 1, (src.data[y * src.width + x] * (bins - 1)) | 0)]++;
          count++;
        }
      }
      const clip = (clipLimit * count) / bins;
      let excess = 0;
      for (let b = 0; b < bins; b++) {
        if (hist[b] > clip) {
          excess += hist[b] - clip;
          hist[b] = clip;
        }
      }
      const add = excess / bins;
      for (let b = 0; b < bins; b++) hist[b] += add;
      const cdf = new Float32Array(bins);
      let run = 0;
      for (let b = 0; b < bins; b++) {
        run += hist[b];
        cdf[b] = run / count;
      }
      maps.push(cdf);
    }
  }
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const fx = x / tw - 0.5;
      const fy = y / th - 0.5;
      const tx0 = clamp(Math.floor(fx), 0, tilesX - 1);
      const ty0 = clamp(Math.floor(fy), 0, tilesY - 1);
      const tx1 = clamp(tx0 + 1, 0, tilesX - 1);
      const ty1 = clamp(ty0 + 1, 0, tilesY - 1);
      const wx = clamp(fx - tx0, 0, 1);
      const wy = clamp(fy - ty0, 0, 1);
      const bin = Math.min(bins - 1, (src.data[y * src.width + x] * (bins - 1)) | 0);
      const m00 = maps[ty0 * tilesX + tx0][bin];
      const m10 = maps[ty0 * tilesX + tx1][bin];
      const m01 = maps[ty1 * tilesX + tx0][bin];
      const m11 = maps[ty1 * tilesX + tx1][bin];
      out.data[y * src.width + x] =
        m00 * (1 - wx) * (1 - wy) + m10 * wx * (1 - wy) + m01 * (1 - wx) * wy + m11 * wx * wy;
    }
  }
  return out;
}

/** 计算每像素亮度均值（增益补偿用） */
export function meanRgb(img: RasterImage, mask?: GrayImage): [number, number, number] {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < img.width * img.height; i++) {
    if (mask && mask.data[i] < 0.5) continue;
    const j = i * 4;
    r += img.data[j]; g += img.data[j + 1]; b += img.data[j + 2]; n++;
  }
  return n ? [r / n / 255, g / n / 255, b / n / 255] : [0, 0, 0];
}
