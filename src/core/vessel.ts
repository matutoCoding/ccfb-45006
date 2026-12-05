/**
 * 血管增强 / 分割 / 骨架 / 分叉点 / 描述子匹配。
 * 全部基于绿通道（血管对比度最高），纯 TS 实现。
 */
import type { Bifurcation, GrayImage, Point2, RasterImage } from './types.ts';
import { claheGray, createRaster, gaussianBlurGray, greenChannel, grayToRaster } from './raster.ts';
import { clamp, wrapAngle } from './rng.ts';

/** Otsu 自动阈值，返回 0..1 */
export function otsuThreshold(g: GrayImage): number {
  const bins = 256;
  const hist = new Float32Array(bins);
  for (let i = 0; i < g.data.length; i++) {
    hist[clamp((g.data[i] * (bins - 1)) | 0, 0, bins - 1)]++;
  }
  const total = g.data.length;
  let sum = 0;
  for (let b = 0; b < bins; b++) sum += b * hist[b];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 128;
  for (let b = 0; b < bins; b++) {
    wB += hist[b];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += b * hist[b];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = b;
    }
  }
  return threshold / (bins - 1);
}

/** 多尺度 Hessian 血管增强（Frangi 简化版），输出 0..1 响应图 */
export function vesselness(img: RasterImage): GrayImage {
  const green = greenChannel(img);
  const enhanced = claheGray(green, 8, 8, 2.0);
  const out: GrayImage = { width: img.width, height: img.height, data: new Float32Array(img.width * img.height) };
  const sigmas = [1.2, 2.2, 3.6];
  for (const sigma of sigmas) {
    const blur = gaussianBlurGray(enhanced, sigma);
    const { width: w, height: h } = blur;
    const at = (x: number, y: number) => blur.data[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const ixx = at(x + 1, y) + at(x - 1, y) - 2 * at(x, y);
        const iyy = at(x, y + 1) + at(x, y - 1) - 2 * at(x, y);
        const ixy = 0.25 * (at(x + 1, y + 1) - at(x - 1, y + 1) - at(x + 1, y - 1) + at(x - 1, y - 1));
        const tr = ixx + iyy;
        const det = ixx * iyy - ixy * ixy;
        const disc = Math.max(0, tr * tr / 4 - det);
        const lambda2 = tr / 2 - Math.sqrt(disc);
        // 暗血管：期望一个强负特征值、另一个接近 0
        let response = 0;
        if (lambda2 < -1e-5) {
          const rb = Math.abs(det) / (lambda2 * lambda2 + 1e-9);
          const s = ixx * ixx + iyy * iyy + 2 * ixy * ixy;
          response = Math.exp(-rb / 0.5) * (1 - Math.exp(-s / (2 * 0.02 * 0.02)));
        }
        if (response > out.data[i]) out.data[i] = clamp(response, 0, 1);
      }
    }
  }
  return out;
}

/** 二值血管掩膜 */
export function segmentVessels(img: RasterImage): Uint8Array {
  const resp = vesselness(img);
  const thr = Math.max(0.12, otsuThreshold(resp) * 0.9);
  const mask = new Uint8Array(resp.data.length);
  for (let i = 0; i < mask.length; i++) mask[i] = resp.data[i] >= thr ? 1 : 0;
  return mask;
}

/** Zhang-Suen 细化，得到单像素骨架 */
export function skeletonize(mask: Uint8Array, width: number, height: number): Uint8Array {
  const sk = mask.slice();
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : sk[y * width + x];
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 200) {
    changed = false;
    for (const step of [0, 1] as const) {
      const remove: number[] = [];
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const i = y * width + x;
          if (!sk[i]) continue;
          const p2 = at(x, y - 1);
          const p3 = at(x + 1, y - 1);
          const p4 = at(x + 1, y);
          const p5 = at(x + 1, y + 1);
          const p6 = at(x, y + 1);
          const p7 = at(x - 1, y + 1);
          const p8 = at(x - 1, y);
          const p9 = at(x - 1, y - 1);
          const neighbors = [p2, p3, p4, p5, p6, p7, p8, p9];
          const b = neighbors.reduce((a, v) => a + v, 0);
          if (b < 2 || b > 6) continue;
          let transitions = 0;
          for (let k = 0; k < 8; k++) if (neighbors[k] === 0 && neighbors[(k + 1) % 8] === 1) transitions++;
          if (transitions !== 1) continue;
          if (step === 0) {
            if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue;
          }
          remove.push(i);
        }
      }
      if (remove.length) {
        changed = true;
        for (const i of remove) sk[i] = 0;
      }
    }
  }
  return sk;
}

const NEIGHBOR8: Array<[number, number]> = [
  [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1],
];

/**
 * 骨架毛刺修剪：反复删除长度 <= minLen 的端点分支，
 * 去除血管增强噪声产生的假分叉（真实分叉不会被整段删掉）。
 */
export function pruneSkeleton(skel: Uint8Array, width: number, height: number, minLen = 6): Uint8Array {
  const out = skel.slice();
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : out[y * width + x];
  const degree = (x: number, y: number) => {
    let d = 0;
    for (const [dx, dy] of NEIGHBOR8) d += at(x + dx, y + dy);
    return d;
  };
  for (let pass = 0; pass < 4; pass++) {
    let removedAny = false;
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        if (!at(x, y) || degree(x, y) !== 1) continue;
        // 沿分支走，遇到分叉或另一个端点停止
        const path: number[] = [y * width + x];
        let px = -1;
        let py = -1;
        let cx = x;
        let cy = y;
        for (let step = 0; step < minLen + 2; step++) {
          let nx = -1;
          let ny = -1;
          for (const [dx, dy] of NEIGHBOR8) {
            const ex = cx + dx;
            const ey = cy + dy;
            if (!at(ex, ey) || (ex === px && ey === py)) continue;
            nx = ex; ny = ey; break;
          }
          if (nx < 0) break;
          px = cx; py = cy; cx = nx; cy = ny;
          path.push(cy * width + cx);
          if (degree(cx, cy) >= 3) break;
        }
        // 终点是分叉且分支短 -> 整条删除；终点是端点（孤立短枝）-> 也删除
        const endDeg = degree(cx, cy);
        if (path.length <= minLen && (endDeg >= 3 || endDeg === 1)) {
          for (const idx of path) out[idx] = 0;
          removedAny = true;
        }
      }
    }
    if (!removedAny) break;
  }
  return out;
}

/** 在骨架上找分叉点：先聚合相邻高连接像素为连接块，再按真实臂数过滤 */
export function detectBifurcations(skel: Uint8Array, width: number, height: number): Bifurcation[] {
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : skel[y * width + x];
  const degree = (x: number, y: number) => {
    let d = 0;
    for (const [dx, dy] of NEIGHBOR8) d += at(x + dx, y + dy);
    return d;
  };
  const junction = new Uint8Array(skel.length);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (at(x, y) && degree(x, y) >= 3) junction[y * width + x] = 1;
    }
  }
  // 8 连通连接块标记
  const labels = new Int32Array(skel.length).fill(-1);
  const blobs: Array<{ pixels: number[]; cx: number; cy: number }> = [];
  for (let i = 0; i < junction.length; i++) {
    if (!junction[i] || labels[i] >= 0) continue;
    const label = blobs.length;
    const stack = [i];
    labels[i] = label;
    const pixels: number[] = [];
    let sx = 0;
    let sy = 0;
    while (stack.length) {
      const idx = stack.pop()!;
      pixels.push(idx);
      const x = idx % width;
      const y = (idx / width) | 0;
      sx += x;
      sy += y;
      for (const [dx, dy] of NEIGHBOR8) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = ny * width + nx;
        if (junction[ni] && labels[ni] < 0) {
          labels[ni] = label;
          stack.push(ni);
        }
      }
    }
    blobs.push({ pixels, cx: sx / pixels.length, cy: sy / pixels.length });
  }
  // 每个连接块沿非分叉骨架方向数真实臂，>=2 才保留
  const kept: Bifurcation[] = [];
  for (const blob of blobs) {
    const seedX = blob.cx | 0;
    const seedY = blob.cy | 0;
    const blobSet = new Set(blob.pixels);
    const rawArms: Array<{ dir: number; length: number }> = [];
    for (const [dx, dy] of NEIGHBOR8) {
      const nx = seedX + dx;
      const ny = seedY + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const ni = ny * width + nx;
      if (!at(nx, ny) || blobSet.has(ni)) continue;
      // 沿该臂追踪取远端方向与长度
      let px = seedX;
      let py = seedY;
      let cx = nx;
      let cy = ny;
      let ex = nx - seedX;
      let ey = ny - seedY;
      let length = 1;
      for (let step = 0; step < 14; step++) {
        let nextX = -1;
        let nextY = -1;
        for (const [ddx, ddy] of NEIGHBOR8) {
          const qx = cx + ddx;
          const qy = cy + ddy;
          if (qx < 0 || qy < 0 || qx >= width || qy >= height) continue;
          if ((qx === px && qy === py) || !at(qx, qy)) continue;
          nextX = qx; nextY = qy; break;
        }
        if (nextX < 0) break;
        px = cx; py = cy; cx = nextX; cy = nextY;
        ex = cx - seedX; ey = cy - seedY;
        length += Math.hypot(nextX - px, nextY - py);
        if (degree(cx, cy) >= 3) break;
      }
      rawArms.push({ dir: Math.atan2(ey, ex), length });
    }
    if (rawArms.length < 2) continue;
    // 合并方向过于接近的臂（同一出口被块内多像素重复计数），保留较长者
    const merged: Array<{ dir: number; length: number }> = [];
    for (const arm of rawArms) {
      const near = merged.find(
        (d) => Math.abs(((d.dir - arm.dir + Math.PI * 3) % (Math.PI * 2)) - Math.PI) <= 0.35,
      );
      if (!near) merged.push(arm);
      else if (arm.length > near.length) near.length = arm.length;
    }
    if (merged.length < 2) continue;
    merged.sort((a, b) => a.dir - b.dir);
    kept.push({
      x: blob.cx,
      y: blob.cy,
      arms: merged.map((a) => a.dir),
      armLengths: merged.map((a) => a.length),
      descriptor: makeDescriptor(merged),
    });
  }
  return kept;
}

/** 旋转/尺度归一化描述子：相对夹角序列 + 归一化臂长比（以最长臂为基准） */
function makeDescriptor(arms: Array<{ dir: number; length: number }>): number[] {
  const sorted = arms.slice().sort((a, b) => a.dir - b.dir);
  const base = sorted[0].dir;
  const maxLen = Math.max(1, ...sorted.map((a) => a.length));
  const angles = sorted.map((a) => wrapAngle(a.dir - base));
  const ratios = sorted.map((a) => a.length / maxLen);
  // 夹角在前、臂长比在后，循环移位时两者同步
  return [...angles, ...ratios];
}

/**
 * 两个分叉描述子的距离（允许循环移位匹配支顺序）。
 * 描述子布局：[相对夹角 ×n, 归一化臂长比 ×n]，两段同步循环移位。
 * 臂数不同直接判无穷远——这是最强的区分约束。
 */
export function descriptorDistance(a: Bifurcation, b: Bifurcation): number {
  const na = a.arms.length;
  const nb = b.arms.length;
  if (na !== nb) return Infinity;
  const n = na;
  let best = Infinity;
  for (let shift = 0; shift < n; shift++) {
    let angleSum = 0;
    let ratioSum = 0;
    for (let k = 0; k < n; k++) {
      const aa = a.descriptor[k];
      const ab = b.descriptor[(k + shift) % n];
      angleSum += Math.abs(wrapAngle(aa - ab));
      const ra = a.descriptor[n + k];
      const rb = b.descriptor[n + ((k + shift) % n)];
      ratioSum += Math.abs(ra - rb);
    }
    // 夹角（弧度）权重 1，臂长比差异权重 1.2
    best = Math.min(best, angleSum / n + 1.2 * (ratioSum / n));
  }
  return best;
}

export interface FeatureMatch {
  p: Point2;
  q: Point2;
  score: number;
}

/**
 * 宽松候选匹配：每个特征返回距离最近的若干候选，不做比率/互反过滤。
 * 最终对应关系交给 RANSAC 的几何一致性裁决——
 * 分叉夹角描述子旋转不变、区分度有限，几何校验比描述子阈值可靠得多。
 */
export function candidateBifurcationMatches(
  a: Bifurcation[],
  b: Bifurcation[],
  topK = 4,
  maxDist = 0.9,
): FeatureMatch[] {
  const out: FeatureMatch[] = [];
  for (const fa of a) {
    const ranked = b
      .map((fb, idx) => ({ idx, d: descriptorDistance(fa, fb) }))
      .filter((r) => r.d < maxDist)
      .sort((x, y) => x.d - y.d)
      .slice(0, topK);
    for (const r of ranked) {
      const fb = b[r.idx];
      out.push({ p: { x: fa.x, y: fa.y }, q: { x: fb.x, y: fb.y }, score: 1 - r.d });
    }
  }
  return out;
}

/** 最近邻 + 互为最佳 + 比率测试的分叉点匹配（严格模式，供随访用） */
export function matchBifurcations(a: Bifurcation[], b: Bifurcation[], ratioThr = 0.85): FeatureMatch[] {
  const matches: FeatureMatch[] = [];
  for (let ia = 0; ia < a.length; ia++) {
    const fa = a[ia];
    const dists = b
      .map((fb, idx) => ({ idx, d: descriptorDistance(fa, fb) }))
      .sort((x, y) => x.d - y.d);
    if (dists.length < 2 || dists[0].d > 0.6) continue;
    if (dists[0].d > ratioThr * dists[1].d) continue;
    const bestIdx = dists[0].idx;
    const fb = b[bestIdx];
    // 互反检查：fb 在 a 中的最近邻必须也是 fa
    let backBest = Infinity;
    let backIdx = -1;
    for (let ib = 0; ib < a.length; ib++) {
      const d = descriptorDistance(fb, a[ib]);
      if (d < backBest) {
        backBest = d;
        backIdx = ib;
      }
    }
    if (backIdx !== ia) continue;
    matches.push({ p: { x: fa.x, y: fa.y }, q: { x: fb.x, y: fb.y }, score: 1 - dists[0].d });
  }
  return matches;
}

/** 完整管线：图像 -> 血管骨架 + 分叉点 */
export function extractFeatures(img: RasterImage): { skeleton: Uint8Array; bifurcations: Bifurcation[]; mask: Uint8Array } {
  const mask = segmentVessels(img);
  const rawSkel = skeletonize(mask, img.width, img.height);
  const skeleton = pruneSkeleton(rawSkel, img.width, img.height);
  const bifurcations = detectBifurcations(skeleton, img.width, img.height);
  return { skeleton, bifurcations, mask };
}

export function skeletonToRaster(skel: Uint8Array, width: number, height: number): RasterImage {
  const g: GrayImage = { width, height, data: new Float32Array(skel.length) };
  for (let i = 0; i < skel.length; i++) g.data[i] = skel[i];
  return grayToRaster(g);
}

export function maskToRaster(mask: Uint8Array, width: number, height: number): RasterImage {
  const img = createRaster(width, height);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) {
      const j = i * 4;
      img.data[j] = 255; img.data[j + 1] = 255; img.data[j + 2] = 255; img.data[j + 3] = 255;
    }
  }
  return img;
}
