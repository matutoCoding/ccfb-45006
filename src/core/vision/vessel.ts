// 血管增强、骨架提取、分叉点检测、血管直径/弯曲度度量
// 全部为纯 CPU 函数，可在 Worker / Node 中运行。

import {
  GrayImage,
  RgbaImage,
  greenChannel,
  percentileStretch,
  gaussianBlurGray,
  sampleGray,
  otsuThreshold,
  erode3,
  connectedComponents,
} from './image';
import { clamp } from '../math';

/** 计算有效眼底视场遮罩（有 alpha 用 alpha；否则用亮度阈值），并内缩 margin 像素 */
export function computeFovMask(img: RgbaImage, margin = 12): Uint8Array {
  const w = img.width;
  const h = img.height;
  const mask = new Uint8Array(w * h);
  let alphaUsed = false;
  for (let p = 0; p < w * h; p++) {
    if (img.data[p * 4 + 3] < 250) {
      alphaUsed = true;
      break;
    }
  }
  if (alphaUsed) {
    for (let p = 0; p < w * h; p++) mask[p] = img.data[p * 4 + 3] > 128 ? 1 : 0;
  } else {
    for (let p = 0; p < w * h; p++) {
      const r = img.data[p * 4] / 255;
      const g = img.data[p * 4 + 1] / 255;
      const b = img.data[p * 4 + 2] / 255;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      mask[p] = luma > 0.1 ? 1 : 0;
    }
    // 取最大连通域（去掉零散亮噪），再填洞由后续膨胀/骨架容忍
    const cc = connectedComponents(mask, w, h, 8);
    if (cc.count > 1) {
      let best = 1;
      let bestArea = cc.boxes[0]?.area ?? 0;
      cc.boxes.forEach((b, i) => {
        if (b.area > bestArea) {
          bestArea = b.area;
          best = i + 1;
        }
      });
      for (let p = 0; p < w * h; p++) mask[p] = cc.labels[p] === best ? 1 : 0;
    }
  }
  // 内缩 margin（每轮 3x3 腐蚀约 1px）
  let cur: Uint8Array = mask;
  const iters = Math.max(0, Math.round(margin));
  for (let i = 0; i < iters; i++) cur = erode3(cur, w, h);
  return cur;
}

export interface ArmInfo {
  /** 分支从分叉中心向外的方向角（图像坐标，弧度） */
  angle: number;
  /** 追踪长度（像素） */
  length: number;
  /** 平均直径（像素，由距离变换得到） */
  width: number;
  points: Array<[number, number]>;
}

export interface Keypoint {
  id: number;
  x: number;
  y: number;
  /** 局部响应强度 */
  score: number;
  /** 主方向（弧度，有向：最粗分支/父血管方向） */
  angle: number;
  kind: 'bifurcation' | 'crossing' | 'endpoint' | 'blob';
  /** 局部描述子（归一化 patch，行优先） */
  desc?: Float32Array;
  /** 分叉的各条分支（旋转不变匹配的强指纹） */
  arms?: ArmInfo[];
}

export interface SkeletonResult {
  /** 骨架像素掩码 0/1 */
  skeleton: Uint8Array;
  width: number;
  height: number;
  /** 分叉/交叉点聚类后的关键点 */
  junctions: Keypoint[];
  endpoints: Keypoint[];
  /** 血管分割二值掩码 */
  mask: Uint8Array;
  vesselness: GrayImage;
}

/**
 * 多尺度 Frangi 型血管增强。
 * 输入绿通道（血管为暗脊）：暗脊在垂直方向的 Hessian 强特征值为正，
 * 据此选择脊线响应；团块两个特征值相近，由 Rb 项抑制。返回 0..1 vesselness。
 */
export function vesselnessEnhance(green: GrayImage, sigmas: number[] = [1.2, 2.0, 3.2, 5.0]): GrayImage {
  const { width: w, height: h } = green;
  const out = new Float32Array(w * h);
  const norm = percentileStretch(green, 2, 98);

  for (const sigma of sigmas) {
    const blurred = gaussianBlurGray(norm, sigma);
    const s2 = sigma * sigma; // 尺度归一化 Hessian
    const hxx = new Float32Array(w * h);
    const hyy = new Float32Array(w * h);
    const hxy = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        hxx[i] = (blurred.data[i - 1] - 2 * blurred.data[i] + blurred.data[i + 1]) * s2;
        hyy[i] = (blurred.data[i - w] - 2 * blurred.data[i] + blurred.data[i + w]) * s2;
        hxy[i] =
          ((blurred.data[i - w - 1] + blurred.data[i + w + 1]) -
            (blurred.data[i - w + 1] + blurred.data[i + w - 1])) *
          0.25 *
          s2;
      }
    }
    // 逐像素 Hessian 特征值
    for (let i = 0; i < w * h; i++) {
      const a = hxx[i];
      const b = hxy[i];
      const c = hyy[i];
      const disc = Math.sqrt(Math.max(0, (a - c) * (a - c) + 4 * b * b));
      const e1 = (a + c - disc) / 2; // 较小
      const e2 = (a + c + disc) / 2; // 较大
      // 暗脊（绿通道中血管暗于背景）：垂直脊方向为强正曲率
      let lamWeak: number;
      let lamStrong: number;
      if (Math.abs(e1) >= Math.abs(e2)) {
        lamWeak = e2;
        lamStrong = e1;
      } else {
        lamWeak = e1;
        lamStrong = e2;
      }
      // 暗脊要求强特征值为正且明显占优
      if (lamStrong <= 1e-4) continue;
      const ratio = Math.abs(lamWeak) / (lamStrong + 1e-6);
      // Rb：线状结构 ratio≈0；团块 ratio≈1 -> 抑制
      const Rb = Math.min(1, ratio);
      const S = Math.sqrt(e1 * e1 + e2 * e2);
      const beta = 0.5;
      const cParam = 0.35; // 尺度归一化后 Hessian 量级较小
      let v =
        Math.exp(-(Rb * Rb) / (2 * beta * beta)) *
        (1 - Math.exp(-(S * S) / (2 * cParam * cParam)));
      // 强脊方向必须是正曲率（暗血管），排除亮脊/边缘反向响应
      if (lamStrong < 0) v = 0;
      if (v > out[i]) out[i] = v;
    }
  }
  // 归一化到 0..1
  let mx = 0;
  for (const v of out) if (v > mx) mx = v;
  if (mx > 0) for (let i = 0; i < out.length; i++) out[i] /= mx;
  return { width: w, height: h, data: out };
}

/** Zhang-Suen 骨架细化 */
export function zhangSuen(mask: Uint8Array, w: number, h: number): Uint8Array {
  const img = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) img[i] = mask[i] ? 1 : 0;
  let changed = true;
  let iter = 0;
  while (changed && iter < 60) {
    changed = false;
    iter++;
    for (let step = 0; step < 2; step++) {
      const toRemove: number[] = [];
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!img[i]) continue;
          const p2 = img[(y - 1) * w + x];
          const p3 = img[(y - 1) * w + x + 1];
          const p4 = img[y * w + x + 1];
          const p5 = img[(y + 1) * w + x + 1];
          const p6 = img[(y + 1) * w + x];
          const p7 = img[(y + 1) * w + x - 1];
          const p8 = img[y * w + x - 1];
          const p9 = img[(y - 1) * w + x - 1];
          const neighbors = [p2, p3, p4, p5, p6, p7, p8, p9];
          const B = neighbors.reduce((a, b) => a + b, 0);
          if (B < 2 || B > 6) continue;
          // 0->1 跳变次数 A
          let A = 0;
          for (let k = 0; k < 8; k++) {
            if (!neighbors[k] && neighbors[(k + 1) % 8]) A++;
          }
          if (A !== 1) continue;
          if (step === 0) {
            if (p2 * p4 * p6 !== 0) continue;
            if (p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0) continue;
            if (p2 * p6 * p8 !== 0) continue;
          }
          toRemove.push(i);
        }
      }
      if (toRemove.length) {
        changed = true;
        for (const i of toRemove) img[i] = 0;
      }
    }
  }
  return img;
}

/** 计算骨架像素的 8 邻域骨架数 */
function neighborCount(skel: Uint8Array, w: number, h: number, x: number, y: number): number {
  let c = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      c += skel[yy * w + xx];
    }
  }
  return c;
}

/** Chamfer 距离变换：mask 前景到最近背景的近似欧氏距离 */
export function chamferDistance(mask: Uint8Array, w: number, h: number): Float32Array {
  const dist = new Float32Array(w * h);
  const INF = 1e9;
  for (let i = 0; i < w * h; i++) dist[i] = mask[i] ? INF : 0;
  const W1 = 1;
  const W2 = 1.4142;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let d = dist[i];
      if (x > 0) d = Math.min(d, dist[i - 1] + W1);
      if (y > 0) {
        d = Math.min(d, dist[i - w] + W1);
        if (x > 0) d = Math.min(d, dist[i - w - 1] + W2);
        if (x < w - 1) d = Math.min(d, dist[i - w + 1] + W2);
      }
      dist[i] = d;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let d = dist[i];
      if (x < w - 1) d = Math.min(d, dist[i + 1] + W1);
      if (y < h - 1) {
        d = Math.min(d, dist[i + w] + W1);
        if (x < w - 1) d = Math.min(d, dist[i + w + 1] + W2);
        if (x > 0) d = Math.min(d, dist[i + w - 1] + W2);
      }
      dist[i] = d;
    }
  }
  return dist;
}

/** 追踪分叉点的各条血管分支，返回分支信息（方向/长度/直径） */
export function traceJunctionArms(
  skel: Uint8Array,
  dist: Float32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  maxLen = 26,
): ArmInfo[] {
  const ci = Math.round(cx);
  const cj = Math.round(cy);
  // 核心区：中心 6px 内的骨架像素
  const core = new Set<number>();
  for (let dy = -6; dy <= 6; dy++) {
    for (let dx = -6; dx <= 6; dx++) {
      const x = ci + dx;
      const y = cj + dy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      if (dx * dx + dy * dy > 36) continue;
      const i = y * w + x;
      if (skel[i]) core.add(i);
    }
  }
  // 收集从核心伸出的第一个骨架像素（去重相近起点）
  const firsts: Array<{ core: number; first: number }> = [];
  const usedFirst = new Set<number>();
  for (const c of core) {
    const px = c % w;
    const py = (c / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = px + dx;
        const ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (skel[ni] && !core.has(ni) && !usedFirst.has(ni)) {
          usedFirst.add(ni);
          firsts.push({ core: c, first: ni });
        }
      }
    }
  }
  const arms: ArmInfo[] = [];
  for (const { first } of firsts) {
    const path: number[] = [first];
    let prev = -1;
    let cur = first;
    for (let step = 0; step < maxLen; step++) {
      const cxp = cur % w;
      const cyp = (cur / w) | 0;
      // 进入另一个分叉核心则停止
      if (step > 2 && neighborCount(skel, w, h, cxp, cyp) >= 3) break;
      let next = -1;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cxp + dx;
          const ny = cyp + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (skel[ni] && ni !== prev && !core.has(ni)) {
            next = ni;
            break;
          }
        }
        if (next >= 0) break;
      }
      if (next < 0) break;
      path.push(next);
      prev = cur;
      cur = next;
    }
    if (path.length < 3) continue;
    const pts: Array<[number, number]> = path.map((pi) => [pi % w, (pi / w) | 0]);
    const [ex, ey] = pts[pts.length - 1];
    // 用远端 60% 点做方向拟合（更稳）
    const tail = pts.slice(Math.floor(pts.length * 0.35));
    let tx = 0;
    let ty = 0;
    for (const [x, y] of tail) {
      tx += x;
      ty += y;
    }
    tx /= tail.length;
    ty /= tail.length;
    const angle = Math.atan2(ty - cy, tx - cx);
    let widthSum = 0;
    for (const pi of path) widthSum += 2 * dist[pi];
    arms.push({
      angle,
      length: path.length,
      width: widthSum / path.length,
      points: pts,
    });
  }
  // 合并角度相近的重复臂
  arms.sort((a, b) => b.length - a.length);
  const merged: ArmInfo[] = [];
  for (const arm of arms) {
    const dup = merged.find((m) => {
      let d = Math.abs(arm.angle - m.angle);
      if (d > Math.PI) d = Math.PI * 2 - d;
      return d < 0.4;
    });
    if (!dup) merged.push(arm);
  }
  return merged.slice(0, 5);
}

/** 对聚类后的 junction 像素做亚像素质心 */
function clusterJunctionPixels(
  skel: Uint8Array,
  resp: GrayImage,
  w: number,
  h: number,
): Keypoint[] {
  const marked = new Uint8Array(w * h);
  const points: Keypoint[] = [];
  let kid = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!skel[i] || marked[i]) continue;
      if (neighborCount(skel, w, h, x, y) < 3) continue;
      // 洪水填充聚类相邻 junction 像素
      const stack = [i];
      const members: number[] = [];
      marked[i] = 1;
      while (stack.length) {
        const pi = stack.pop()!;
        members.push(pi);
        const px = pi % w;
        const py = (pi / w) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = px + dx;
            const ny = py + dy;
            if (nx < 1 || ny < 1 || nx >= w - 1 || ny >= h - 1) continue;
            const ni = ny * w + nx;
            if (skel[ni] && !marked[ni] && neighborCount(skel, w, h, nx, ny) >= 3) {
              marked[ni] = 1;
              stack.push(ni);
            }
          }
        }
      }
      // 亚像素加权质心
      let sx = 0;
      let sy = 0;
      let sw = 0;
      let score = 0;
      for (const mi of members) {
        const mx = mi % w;
        const my = (mi / w) | 0;
        const wt = 0.3 + resp.data[mi];
        sx += mx * wt;
        sy += my * wt;
        sw += wt;
        score += resp.data[mi];
      }
      points.push({
        id: kid++,
        x: sx / sw,
        y: sy / sw,
        score: score / members.length,
        angle: 0,
        kind: 'bifurcation',
      });
    }
  }
  return points;
}

/** 提取血管关键点（分叉点为主）+ 骨架 + 分割掩码 */
export function extractVesselFeatures(
  img: RgbaImage,
  opts: { sigma?: number; threshold?: number; minJunctionScore?: number; fovMargin?: number; strictBranches?: boolean } = {},
): SkeletonResult {
  const w = img.width;
  const h = img.height;
  const green = greenChannel(img);
  const vesselness = vesselnessEnhance(green, [1.0, 1.7, 2.8, 4.2]);

  // FOV 遮罩：排除视野圆边界 / 黑边造成的假脊
  const fov = computeFovMask(img, opts.fovMargin ?? 10);
  for (let i = 0; i < w * h; i++) {
    if (!fov[i]) vesselness.data[i] = 0;
  }

  // 阈值：Otsu 后略保守，保证血管为实心
  const thr = opts.threshold ?? Math.max(0.12, otsuThreshold(vesselness) * 0.8);
  let mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = vesselness.data[i] > thr && fov[i] ? 1 : 0;

  // 连通域清理：去掉极小噪点组件（血管树是大连通网络）
  const cc = connectedComponents(mask, w, h, 8);
  const cleanMask = new Uint8Array(w * h);
  for (let lab = 1; lab <= cc.count; lab++) {
    const box = cc.boxes[lab - 1];
    if (!box) continue;
    // 保留面积较大的组件（血管主干网络 / 粗血管段）；细小血管靠与主干连通，
    // 若阈值导致断裂，小的细长组件也保留（长宽比大）
    const bw = box.x1 - box.x0 + 1;
    const bh = box.y1 - box.y0 + 1;
    const elong = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
    if (box.area >= 24 || elong >= 3.5) {
      for (let p = 0; p < w * h; p++) if (cc.labels[p] === lab) cleanMask[p] = 1;
    }
  }
  mask = cleanMask;

  const skel = zhangSuen(mask, w, h);
  const rawJunctions = clusterJunctionPixels(skel, vesselness, w, h);
  const endpoints: Keypoint[] = [];
  let eid = 100000;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!skel[i]) continue;
      if (neighborCount(skel, w, h, x, y) === 1) {
        endpoints.push({ id: eid++, x, y, score: vesselness.data[i], angle: 0, kind: 'endpoint' });
      }
    }
  }

  // 距离变换用于分支直径与有向主方向
  const dist = chamferDistance(mask, w, h);
  // 为每个候选分叉附加分支结构与有向主方向（最粗臂 = 父血管，消除 π 歧义）
  for (const j of rawJunctions) {
    const arms = traceJunctionArms(skel, dist, w, h, j.x, j.y);
    j.arms = arms;
    if (arms.length >= 2) {
      let parent = arms[0];
      for (const a of arms) if (a.width > parent.width) parent = a;
      j.angle = parent.angle;
    } else {
      j.angle = estimateJunctionAngle(skel, w, h, j.x, j.y);
    }
  }
  // 宽松保留候选（几何验证在配准 RANSAC 阶段完成），按响应 + 分支质量排序
  const minScore = opts.minJunctionScore ?? 0.08;
  let candidates = rawJunctions.filter((j) => j.score >= minScore);
  // 非极大值抑制：8px 内只保留响应最高的点
  candidates.sort((a, b) => b.score - a.score);
  const nms: Keypoint[] = [];
  for (const j of candidates) {
    if (nms.some((k) => Math.hypot(k.x - j.x, k.y - j.y) < 8)) continue;
    nms.push(j);
  }
  // 有 3+ 有效臂的真分叉优先，其次按分数；上限 90
  nms.sort((a, b) => {
    const qa = (a.arms?.filter((x) => x.length >= 5).length ?? 0) >= 3 ? 1 : 0;
    const qb = (b.arms?.filter((x) => x.length >= 5).length ?? 0) >= 3 ? 1 : 0;
    if (qa !== qb) return qb - qa;
    return b.score - a.score;
  });
  const junctions = nms.slice(0, 90).map((j, i) => ({ ...j, id: i }));
  return { skeleton: skel, width: w, height: h, junctions, endpoints, mask, vesselness };
}

function erodeMask(mask: Uint8Array, w: number, h: number): Uint8Array {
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

function dilateMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i]) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < w && ny < h) out[ny * w + nx] = 1;
          }
        }
      }
    }
  }
  return out;
}

/** 沿分叉周围骨架点做 PCA 估计主走向 */
function estimateJunctionAngle(skel: Uint8Array, w: number, h: number, cx: number, cy: number): number {
  const r = 14;
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = Math.round(cx) + dx;
      const y = Math.round(cy) + dy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      if (skel[y * w + x]) {
        sx += x;
        sy += y;
        n++;
      }
    }
  }
  if (n < 4) return 0;
  const mx = sx / n;
  const my = sy / n;
  let a = 0;
  let b = 0;
  let c = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = Math.round(cx) + dx;
      const y = Math.round(cy) + dy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      if (skel[y * w + x]) {
        const vx = x - mx;
        const vy = y - my;
        a += vx * vx;
        b += vx * vy;
        c += vy * vy;
      }
    }
  }
  // 主特征向量
  const disc = Math.sqrt((a - c) * (a - c) + 4 * b * b);
  const lambdaMax = (a + c + disc) / 2;
  if (Math.abs(b) < 1e-6) return a >= c ? 0 : Math.PI / 2;
  const angle = 0.5 * Math.atan2(2 * b, a - c);
  void lambdaMax;
  return angle;
}

/** 构建归一化局部 patch 描述子（基于 vesselness，旋转对齐到主方向） */
export function buildDescriptor(
  vesselness: GrayImage,
  kp: Keypoint,
  patchRadius = 11,
  bins = 12,
): Float32Array {
  const size = bins * bins;
  const desc = new Float32Array(size);
  // 将特征有向方向 θ 对齐到 patch 的 +x 轴：
  // 图像偏移 = rx*(cosθ,sinθ) + ry*(-sinθ,cosθ)
  const cosA = Math.cos(kp.angle);
  const sinA = Math.sin(kp.angle);
  let mean = 0;
  const vals = new Float32Array(size);
  for (let iy = 0; iy < bins; iy++) {
    for (let ix = 0; ix < bins; ix++) {
      // patch 坐标映射到 [-1,1]，旋转后采样
      const lx = (ix / (bins - 1)) * 2 - 1;
      const ly = (iy / (bins - 1)) * 2 - 1;
      const rx = lx * patchRadius;
      const ry = ly * patchRadius;
      const sx = kp.x + rx * cosA - ry * sinA;
      const sy = kp.y + rx * sinA + ry * cosA;
      const v = sampleGray(vesselness, sx, sy);
      vals[iy * bins + ix] = v;
      mean += v;
    }
  }
  mean /= size;
  let std = 0;
  for (let i = 0; i < size; i++) {
    desc[i] = vals[i] - mean;
    std += desc[i] * desc[i];
  }
  std = Math.sqrt(std / size) || 1;
  for (let i = 0; i < size; i++) desc[i] /= std;
  return desc;
}

/** 描述子距离（归一化相关 -> 距离） */
export function descriptorDistance(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  // desc 已零均值单位方差（近似），相关系数 ≈ dot / n
  const n = a.length;
  const corr = clamp(dot / n, -1, 1);
  return 1 - corr; // 0 完全相似
}

// ---------------------------------------------------------------- 血管度量

export interface VesselMetrics {
  /** 每条骨架线段（分叉之间）的度量 */
  segments: Array<{
    points: Array<[number, number]>;
    lengthPx: number;
    diameterMeanPx: number;
    tortuosity: number;
  }>;
  totalLengthPx: number;
  diameterMeanPx: number;
  diameterMedianPx: number;
  diameterP95Px: number;
  tortuosityMean: number;
  junctionCount: number;
}

/**
 * 从分割掩码 + 骨架计算血管直径（距离变换）与弯曲度。
 * mmPerPx 用于换算（可选）。
 */
export function measureVessels(
  mask: Uint8Array,
  skel: Uint8Array,
  w: number,
  h: number,
  junctionPoints: Array<{ x: number; y: number }>,
  mmPerPx = 1,
): VesselMetrics {
  // 距离变换（到背景的距离），两遍 chamfer（3-4 权重近似欧氏）
  const dist = new Float32Array(w * h);
  const INF = 1e9;
  for (let i = 0; i < w * h; i++) dist[i] = mask[i] ? INF : 0;
  const W1 = 1;
  const W2 = 1.4142;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let d = dist[i];
      if (x > 0) d = Math.min(d, dist[i - 1] + W1);
      if (y > 0) {
        d = Math.min(d, dist[i - w] + W1);
        if (x > 0) d = Math.min(d, dist[i - w - 1] + W2);
        if (x < w - 1) d = Math.min(d, dist[i - w + 1] + W2);
      }
      dist[i] = d;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let d = dist[i];
      if (x < w - 1) d = Math.min(d, dist[i + 1] + W1);
      if (y < h - 1) {
        d = Math.min(d, dist[i + w] + W1);
        if (x < w - 1) d = Math.min(d, dist[i + w + 1] + W2);
        if (x > 0) d = Math.min(d, dist[i + w - 1] + W2);
      }
      dist[i] = d;
    }
  }
  // 半径 ≈ dist（chamfer 近似），直径 = 2*dist
  const diameterAt = (x: number, y: number): number => {
    const xi = Math.round(clamp(x, 0, w - 1));
    const yi = Math.round(clamp(y, 0, h - 1));
    return 2 * dist[yi * w + xi];
  };

  // 把骨架拆成段：从端点/分叉出发沿骨架行走
  const junctionSet = new Set<number>();
  for (const jp of junctionPoints) {
    const xi = Math.round(jp.x);
    const yi = Math.round(jp.y);
    // 找附近骨架像素中的高邻域点
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const x = xi + dx;
        const y = yi + dy;
        if (x >= 0 && y >= 0 && x < w && y < h && skel[y * w + x]) {
          if (neighborCount(skel, w, h, x, y) >= 3) junctionSet.add(y * w + x);
        }
      }
    }
  }
  const endpointSet: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (skel[i] && neighborCount(skel, w, h, x, y) === 1) endpointSet.push(i);
    }
  }

  const visited = new Set<number>();
  const segments: VesselMetrics['segments'] = [];
  const walk = (start: number, firstNext: number): void => {
    const path: number[] = [start, firstNext];
    visited.add(firstNext);
    let prev = start;
    let cur = firstNext;
    let guard = 0;
    while (guard++ < w * h) {
      const cx = cur % w;
      const cy = (cur / w) | 0;
      if (junctionSet.has(cur) && cur !== start) break;
      // 找下一个骨架邻居
      let next = -1;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (skel[ni] && ni !== prev && !visited.has(ni)) {
            next = ni;
            break;
          }
        }
        if (next >= 0) break;
      }
      if (next < 0) break;
      path.push(next);
      visited.add(next);
      prev = cur;
      cur = next;
      if (junctionSet.has(cur)) break;
    }
    if (path.length < 4) return;
    const points: Array<[number, number]> = path.map((pi) => [pi % w, (pi / w) | 0]);
    // 长度（对角加权）
    let lengthPx = 0;
    let diamSum = 0;
    for (let i = 1; i < points.length; i++) {
      const [x0, y0] = points[i - 1];
      const [x1, y1] = points[i];
      const step = Math.hypot(x1 - x0, y1 - y0);
      lengthPx += step;
      diamSum += diameterAt((x0 + x1) / 2, (y0 + y1) / 2);
    }
    const diameterMeanPx = diamSum / (points.length - 1);
    // 弯曲度 = 弧长 / 首尾弦长
    const [sx, sy] = points[0];
    const [ex, ey] = points[points.length - 1];
    const chord = Math.hypot(ex - sx, ey - sy);
    const tortuosity = chord > 1e-6 ? lengthPx / chord : 1;
    segments.push({ points, lengthPx: lengthPx * mmPerPx, diameterMeanPx: diameterMeanPx * mmPerPx, tortuosity });
  };

  // 从所有端点出发
  for (const ep of endpointSet) {
    const ex = ep % w;
    const ey = (ep / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = ex + dx;
        const ny = ey + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (skel[ni]) walk(ep, ni);
      }
    }
  }
  // 处理分叉之间未被端点覆盖的段（环/闭环）
  for (const ji of junctionSet) {
    const jx = ji % w;
    const jy = (ji / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = jx + dx;
        const ny = jy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (skel[ni] && !visited.has(ni)) walk(ji, ni);
      }
    }
  }

  const diams = segments.map((s) => s.diameterMeanPx / mmPerPx).sort((a, b) => a - b);
  const totalLengthPx = segments.reduce((a, s) => a + s.lengthPx / mmPerPx, 0);
  const diameterMeanPx = diams.reduce((a, b) => a + b, 0) / Math.max(1, diams.length);
  const median = diams.length ? diams[Math.floor(diams.length / 2)] : 0;
  const p95 = diams.length ? diams[Math.min(diams.length - 1, Math.floor(diams.length * 0.95))] : 0;
  const tortuosityMean = segments.reduce((a, s) => a + s.tortuosity, 0) / Math.max(1, segments.length);
  return {
    segments,
    totalLengthPx,
    diameterMeanPx,
    diameterMedianPx: median,
    diameterP95Px: p95,
    tortuosityMean,
    junctionCount: junctionSet.size,
  };
}
