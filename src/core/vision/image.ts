// 纯 CPU 图像基础操作：RGBA / 灰度缓冲、滤波、采样、阈值
// 不依赖 DOM，可在 Node(tsx) 与 Web Worker 中运行。

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray; // RGBA, length w*h*4
}

export interface GrayImage {
  width: number;
  height: number;
  data: Float32Array; // 0..1
}

export function createRgba(width: number, height: number): RgbaImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

export function cloneRgba(img: RgbaImage): RgbaImage {
  return { width: img.width, height: img.height, data: Uint8ClampedArray.from(img.data) };
}

/** 绿通道灰度（眼底图中血管对比度最高的通道），输出 0..1 */
export function greenChannel(img: RgbaImage): GrayImage {
  const { width, height, data } = img;
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    out[p] = data[i + 1] / 255;
  }
  return { width, height, data: out };
}

/** Rec.601 亮度 */
export function lumaChannel(img: RgbaImage): GrayImage {
  const { width, height, data } = img;
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    out[p] = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
  }
  return { width, height, data: out };
}

export function grayToUint8(g: GrayImage): Uint8Array {
  const out = new Uint8Array(g.data.length);
  for (let i = 0; i < g.data.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(g.data[i] * 255)));
  return out;
}

/** 百分位拉伸到 0..1（对比度归一化） */
export function percentileStretch(g: GrayImage, lowPct = 1, highPct = 99): GrayImage {
  const hist = new Uint32Array(256);
  const u8 = grayToUint8(g);
  for (const v of u8) hist[v]++;
  const total = u8.length;
  const loCount = (lowPct / 100) * total;
  const hiCount = (highPct / 100) * total;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let i = 0; i < 256; i++) {
    if (acc + hist[i] >= loCount && lo === 0 && acc > 0) lo = i;
    acc += hist[i];
    if (acc >= hiCount) {
      hi = i;
      break;
    }
  }
  if (hi <= lo + 1) {
    lo = 0;
    hi = 255;
  }
  const scale = 1 / (hi - lo);
  const out = new Float32Array(g.data.length);
  for (let i = 0; i < g.data.length; i++) {
    out[i] = Math.max(0, Math.min(1, (u8[i] - lo) * scale));
  }
  return { width: g.width, height: g.height, data: out };
}

/** 可分离高斯模糊（灰度） */
export function gaussianBlurGray(g: GrayImage, sigma: number): GrayImage {
  if (sigma <= 0.01) return { width: g.width, height: g.height, data: Float32Array.from(g.data) };
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  const { width: w, height: h, data } = g;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  // 水平
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = Math.min(w - 1, Math.max(0, x + k));
        acc += data[row + xx] * kernel[k + radius];
      }
      tmp[row + x] = acc;
    }
  }
  // 垂直
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = Math.min(h - 1, Math.max(0, y + k));
        acc += tmp[yy * w + x] * kernel[k + radius];
      }
      out[y * w + x] = acc;
    }
  }
  return { width: w, height: h, data: out };
}

/** 双线性采样灰度，越界返回 fallback（默认边缘钳制） */
export function sampleGray(g: GrayImage, x: number, y: number, clampEdge = true): number {
  const { width: w, height: h, data } = g;
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) {
    if (!clampEdge) return 0;
    x = Math.min(w - 1, Math.max(0, x));
    y = Math.min(h - 1, Math.max(0, y));
  }
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const v00 = data[y0 * w + x0];
  const v10 = data[y0 * w + x1];
  const v01 = data[y1 * w + x0];
  const v11 = data[y1 * w + x1];
  return (
    v00 * (1 - fx) * (1 - fy) +
    v10 * fx * (1 - fy) +
    v01 * (1 - fx) * fy +
    v11 * fx * fy
  );
}

/** 双线性采样 RGBA，返回 [r,g,b,a] 0..255；越界返回 null */
export function sampleRgba(
  img: RgbaImage,
  x: number,
  y: number,
): [number, number, number, number] | null {
  const { width: w, height: h, data } = img;
  if (x < -0.5 || y < -0.5 || x > w - 0.5 || y > h - 0.5) return null;
  const cx = Math.min(w - 1, Math.max(0, x));
  const cy = Math.min(h - 1, Math.max(0, y));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  const out: [number, number, number, number] = [0, 0, 0, 255];
  for (let c = 0; c < 4; c++) {
    out[c] =
      data[i00 + c] * (1 - fx) * (1 - fy) +
      data[i10 + c] * fx * (1 - fy) +
      data[i01 + c] * (1 - fx) * fy +
      data[i11 + c] * fx * fy;
  }
  return out;
}

/** 2x 降采样（均值），用于金字塔 */
export function downsample2x(g: GrayImage): GrayImage {
  const w = Math.max(1, Math.floor(g.width / 2));
  const h = Math.max(1, Math.floor(g.height / 2));
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = x * 2;
      const sy = y * 2;
      let sum = 0;
      let cnt = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const xx = Math.min(g.width - 1, sx + dx);
          const yy = Math.min(g.height - 1, sy + dy);
          sum += g.data[yy * g.width + xx];
          cnt++;
        }
      }
      out[y * w + x] = sum / cnt;
    }
  }
  return { width: w, height: h, data: out };
}

/** Otsu 阈值（输入 0..1 灰度），返回 0..1 */
export function otsuThreshold(g: GrayImage): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < g.data.length; i++) {
    hist[Math.min(255, Math.max(0, Math.round(g.data[i] * 255)))]++;
  }
  const total = g.data.length;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = i;
    }
  }
  return threshold / 255;
}

/** 形态学：二值图（Uint8 0/1）3x3 腐蚀 */
export function erode3(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      let v = 1;
      for (let dy = -1; dy <= 1 && v; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!mask[(y + dy) * w + (x + dx)]) {
            v = 0;
            break;
          }
        }
      }
      out[i] = v;
    }
  }
  return out;
}

/** 形态学：3x3 膨胀 */
export function dilate3(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          if (mask[yy * w + xx]) {
            v = 1;
            break;
          }
        }
        if (v) break;
      }
      out[i] = v;
    }
  }
  return out;
}

/** 连通域标记（4 邻域，迭代栈），返回每个像素的 label（0 背景）与组件信息 */
export function connectedComponents(
  mask: Uint8Array,
  w: number,
  h: number,
  connectivity: 4 | 8 = 8,
): { labels: Int32Array; count: number; boxes: Array<{ x0: number; y0: number; x1: number; y1: number; area: number; cx: number; cy: number }> } {
  const labels = new Int32Array(w * h);
  const boxes: Array<{ x0: number; y0: number; x1: number; y1: number; area: number; cx: number; cy: number }> = [];
  const neigh = connectivity === 8
    ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
    : [[1, 0], [-1, 0], [0, 1], [0, -1]];
  let label = 0;
  const stack: number[] = [];
  for (let sy = 0; sy < h; sy++) {
    for (let sx = 0; sx < w; sx++) {
      const si = sy * w + sx;
      if (!mask[si] || labels[si]) continue;
      label++;
      let x0 = sx, y0 = sy, x1 = sx, y1 = sy, area = 0, sumX = 0, sumY = 0;
      labels[si] = label;
      stack.push(si);
      while (stack.length) {
        const pi = stack.pop()!;
        const px = pi % w;
        const py = (pi / w) | 0;
        area++;
        sumX += px;
        sumY += py;
        if (px < x0) x0 = px;
        if (px > x1) x1 = px;
        if (py < y0) y0 = py;
        if (py > y1) y1 = py;
        for (const [dx, dy] of neigh) {
          const nx = px + dx;
          const ny = py + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (mask[ni] && !labels[ni]) {
            labels[ni] = label;
            stack.push(ni);
          }
        }
      }
      boxes.push({ x0, y0, x1, y1, area, cx: sumX / area, cy: sumY / area });
    }
  }
  return { labels, count: label, boxes };
}

/** 把 RgbaImage 绘制到 canvas（DOM 环境） */
export function rgbaToCanvas(img: RgbaImage): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d')!;
  const imageData = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}
