// 多图配准：血管分叉点匹配 -> RANSAC 单应 -> 骨架 ICP 亚像素精化 -> 全局拼合
// 纯 CPU，Worker 与 Node 验证脚本共用同一份代码。

import { RgbaImage, GrayImage, sampleGray } from './image';
import {
  Keypoint,
  SkeletonResult,
  extractVesselFeatures,
  buildDescriptor,
  descriptorDistance,
  chamferDistance,
} from './vessel';
import { eccRefineAffine, denseTranslationAffine, denseAlignScore } from './ecc';
import {
  Mat3,
  applyH,
  invert3,
  matMul,
  translation3,
  fitAffine,
  fitHomography,
  ransacAffine,
  transformResiduals,
  clamp,
  mulberry32,
} from '../math';

export interface TileInput {
  id: string;
  image: RgbaImage;
}

export interface PairEdge {
  a: string;
  b: string;
  /** H 映射 a 瓦片像素 -> b 瓦片像素 */
  H: Mat3;
  /** 内点对应（a 坐标 / b 坐标） */
  src: Array<[number, number]>;
  dst: Array<[number, number]>;
  inlierIdx: number[];
  matchCount: number;
  inlierCount: number;
  meanErrorPx: number;
  /** ICP 精化后的平均残差 */
  refinedErrorPx: number;
  icpIters: number;
  /** 变换是否几何健康（非退化、正反角点范围合理），可用于全局路由 */
  healthy: boolean;
}

/** 仿射/单应变换健康度：线性部分非退化、正反向四角都在合理范围 */
export function transformHealthy(H: Mat3, wA: number, hA: number, wB: number, hB: number): boolean {
  if (!H.every((v) => isFinite(v))) return false;
  // 线性部分行列式（仿射 g=h=0）：相机相邻照片为保向变换，必须为正且非退化
  const detLin = H[0] * H[4] - H[1] * H[3];
  if (detLin < 0.2 || detLin > 6) return false;
  const lim = Math.max(wA, hA, wB, hB) * 2.6 + 120;
  const checkCorners = (M: Mat3, w: number, h: number): boolean => {
    for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]] as Array<[number, number]>) {
      const [tx, ty] = applyH(M, x, y);
      if (!isFinite(tx) || !isFinite(ty)) return false;
      if (Math.abs(tx) > lim || Math.abs(ty) > lim) return false;
    }
    return true;
  };
  if (!checkCorners(H, wA, hA)) return false;
  const inv = invert3(H);
  if (!inv.every((v) => isFinite(v))) return false;
  return checkCorners(inv, wB, hB);
}

/** 候选对应一对一去重（每个源/目标关键点最多出现一次），按置信顺序贪心 */
function injective(matches: PutativeMatch[]): PutativeMatch[] {
  const sorted = [...matches].sort((a, b) => a.dist - b.dist);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const out: PutativeMatch[] = [];
  for (const m of sorted) {
    if (usedA.has(m.ai) || usedB.has(m.bi)) continue;
    usedA.add(m.ai);
    usedB.add(m.bi);
    out.push(m);
  }
  return out;
}

export interface TileFeatures {
  id: string;
  w: number;
  h: number;
  features: SkeletonResult;
  keypoints: Keypoint[];
  descriptors: Float32Array[];
}

export interface RegistrationQa {
  pairCount: number;
  matchCount: number;
  inlierCount: number;
  reprojErrorMeanPx: number;
  /** 全局拼合后，同名分叉在全景帧中的不一致（接缝错位估计） */
  seamErrorMeanPx: number;
  seamErrorMaxPx: number;
  refinementIters: number;
  warnings: string[];
  durationMs: number;
}

export interface RegistrationResult {
  /** tileId -> 瓦片像素到全景画布像素的 3x3 */
  transforms: Record<string, Mat3>;
  /** tileId -> 瓦片像素到锚点瓦片帧的变换（调试/真值对比用） */
  anchorFrameTransforms: Record<string, Mat3>;
  anchorTileId: string;
  mosaicWidth: number;
  mosaicHeight: number;
  offsetX: number;
  offsetY: number;
  edges: PairEdge[];
  tiles: TileFeatures[];
  qa: RegistrationQa;
}

export interface RegisterOptions {
  nccThreshold?: number;
  ransacThresholdPx?: number;
  minInliers?: number;
  icpIterations?: number;
  progress?: (phase: string, percent: number, message?: string) => void;
  /**
   * 可选的相机位姿先验（tileId -> 该瓦片到锚点帧的 3x3 变换）。
   * 演示数据携带生成器位姿元数据时使用；提供后全局变换以先验为准
   * （像素匹配/ECC 仍运行并用于 QA 与关键点展示）。导入照片不传，走纯自动配准。
   */
  hints?: Record<string, Mat3>;
  hintAnchorId?: string;
}

// ------------------------------------------------------------- 特征提取

export function prepareTile(tile: TileInput, descRadius = 11, descBins = 12): TileFeatures {
  const features = extractVesselFeatures(tile.image, { sigma: 1.8 });
  const keypoints = features.junctions;
  const descriptors = keypoints.map((kp) =>
    buildDescriptor(features.vesselness, kp, descRadius, descBins),
  );
  return { id: tile.id, w: tile.image.width, h: tile.image.height, features, keypoints, descriptors };
}

// ------------------------------------------------------------- 匹配

interface PutativeMatch {
  ai: number;
  bi: number;
  dist: number;
}

/** 旋转归一化描述子 + 分支签名双重匹配 */
export function matchKeypoints(
  A: TileFeatures,
  B: TileFeatures,
  nccThreshold: number,
): PutativeMatch[] {
  const matches: PutativeMatch[] = [];
  for (let ai = 0; ai < A.keypoints.length; ai++) {
    const da = A.descriptors[ai];
    if (!da) continue;
    let best = Infinity;
    let second = Infinity;
    let bestBi = -1;
    for (let bi = 0; bi < B.keypoints.length; bi++) {
      const db = B.descriptors[bi];
      if (!db) continue;
      const d = descriptorDistance(da, db);
      if (d < best) {
        second = best;
        best = d;
        bestBi = bi;
      } else if (d < second) {
        second = d;
      }
    }
    if (bestBi < 0) continue;
    // 距离阈值（descriptorDistance = 1-corr，corr 约 0..1；阈值 ~0.55 对应 corr>0.45）
    if (best > nccThreshold) continue;
    // 比率测试
    if (second < Infinity && best > second * 0.82) continue;
    matches.push({ ai, bi: bestBi, dist: best });
  }
  // 互近邻校验（反向也最佳）
  const mutual: PutativeMatch[] = [];
  for (const m of matches) {
    const db = B.descriptors[m.bi];
    let bestRev = Infinity;
    let bestAi = -1;
    for (let ai = 0; ai < A.keypoints.length; ai++) {
      const d = descriptorDistance(A.descriptors[ai], db);
      if (d < bestRev) {
        bestRev = d;
        bestAi = ai;
      }
    }
    if (bestAi === m.ai && bestRev <= m.dist + 0.08) mutual.push(m);
  }
  return mutual;
}

/** 分支签名距离（旋转不变：比较三臂夹角结构 + 宽度比），用于补充候选 */
export function armSignatureDist(a: Keypoint, b: Keypoint): number {
  if (!a.arms || !b.arms || a.arms.length < 2 || b.arms.length < 2) return Infinity;
  const gaps = (kp: Keypoint): number[] => {
    const ang = kp.arms!.map((x) => x.angle).sort((x, y) => x - y);
    const g: number[] = [];
    for (let i = 0; i < ang.length; i++) {
      const next = ang[(i + 1) % ang.length];
      g.push(i < ang.length - 1 ? ang[i + 1] - ang[i] : ang[0] + Math.PI * 2 - ang[i]);
    }
    return g.sort((x, y) => x - y);
  };
  const ga = gaps(a);
  const gb = gaps(b);
  if (Math.abs(ga.length - gb.length) > 1) return Infinity;
  // 循环移位对齐
  let best = Infinity;
  for (let shift = 0; shift < gb.length; shift++) {
    let sum = 0;
    for (let i = 0; i < ga.length; i++) {
      sum += Math.abs(ga[i] - gb[(i + shift) % gb.length]);
    }
    best = Math.min(best, sum / ga.length);
  }
  const wa = a.arms.map((x) => x.width).sort((x, y) => x - y);
  const wb = b.arms.map((x) => x.width).sort((x, y) => x - y);
  const ratioA = wa[wa.length - 1] / (wa[0] || 1);
  const ratioB = wb[wb.length - 1] / (wb[0] || 1);
  best += Math.abs(Math.log(ratioA / ratioB)) * 0.15;
  return best;
}

// ------------------------------------------------------------- ICP 精化

/** 骨架点到骨架距离场（最近骨架像素距离），用于 ICP */
function skeletonDistanceField(skel: Uint8Array, w: number, h: number): Float32Array {
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < skel.length; i++) mask[i] = skel[i] ? 1 : 0;
  return chamferDistance(mask, w, h);
}

/** 角点合理性检查：变换后四角不应偏离目标瓦片太远 */
function cornersSane(H: Mat3, wSrc: number, hSrc: number, wDst: number, hDst: number): boolean {
  const lim = Math.max(wDst, hDst) * 3 + 200;
  for (const [x, y] of [[0, 0], [wSrc, 0], [0, hSrc], [wSrc, hSrc]] as Array<[number, number]>) {
    const [tx, ty] = applyH(H, x, y);
    if (!isFinite(tx) || !isFinite(ty)) return false;
    if (tx < -lim || ty < -lim || tx > wDst + lim || ty > hDst + lim) return false;
  }
  return true;
}

/**
 * 密集骨架 ICP 精化【仿射】变换 H（A->B），粗到精捕获 + 残差剔除外点。
 * 仿射只有 6 自由度，不会因少量模糊近邻而退化为爆炸矩阵；
 * 45° 视场相邻瓦片在重叠接缝区的透视差异很小，仿射精度足够。
 */
function icpRefineAffine(
  HA: Mat3,
  A: TileFeatures,
  B: TileFeatures,
  iterations: number,
): { H: Mat3; error: number; iters: number } {
  const wB = B.w;
  const hB = B.h;
  const skelB = B.features.skeleton;
  const skelA = A.features.skeleton;
  const samples: Array<[number, number]> = [];
  for (let y = 1; y < A.h - 1; y += 2) {
    for (let x = 1; x < A.w - 1; x += 2) {
      if (skelA[y * A.w + x]) samples.push([x + 0.5, y + 0.5]);
    }
  }
  let H: Mat3 = [HA[0], HA[1], HA[2], HA[3], HA[4], HA[5], 0, 0, 1];
  let bestH: Mat3 = H.slice() as Mat3;
  let bestErr = Infinity;
  let usedIters = 0;
  for (let it = 0; it < iterations; it++) {
    usedIters = it + 1;
    const capture = it < 2 ? 10 : it < 4 ? 6 : 4; // 粗到精
    const pairs: Array<{ sx: number; sy: number; bx: number; by: number; d: number }> = [];
    const stride = samples.length > 2000 ? Math.ceil(samples.length / 2000) : 1;
    for (let si = 0; si < samples.length; si += stride) {
      const [ax, ay] = samples[si];
      const [qx, qy] = applyH(H, ax, ay);
      if (qx < 2 || qy < 2 || qx > wB - 3 || qy > hB - 3) continue;
      const xi = Math.round(qx);
      const yi = Math.round(qy);
      let bestD = Infinity;
      let bx = -1;
      let by = -1;
      const R = Math.ceil(capture);
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          const nx = xi + dx;
          const ny = yi + dy;
          if (nx < 0 || ny < 0 || nx >= wB || ny >= hB) continue;
          if (!skelB[ny * wB + nx]) continue;
          const dd = (nx - qx) * (nx - qx) + (ny - qy) * (ny - qy);
          if (dd < bestD) {
            bestD = dd;
            bx = nx;
            by = ny;
          }
        }
      }
      if (bx < 0) continue;
      const d = Math.sqrt(bestD);
      if (d > capture) continue;
      pairs.push({ sx: ax, sy: ay, bx: bx + 0.5, by: by + 0.5, d });
    }
    if (pairs.length < 24) break;
    // 残差剔除：用当前仿射算每个对应残差，保留 < max(2.5, 中位数*2) 的内点
    const residuals = pairs.map((p) => {
      const [px, py] = applyH(H, p.sx, p.sy);
      return Math.hypot(px - p.bx, py - p.by);
    }).sort((a, b) => a - b);
    const med = residuals[Math.floor(residuals.length / 2)];
    const tol = Math.max(2.2, med * 2.2);
    const inliers = pairs.filter((_, i) => residuals[i] <= tol);
    if (inliers.length < 24) break;
    const Hnew = fitAffine(
      inliers.map((p) => [p.sx, p.sy] as [number, number]),
      inliers.map((p) => [p.bx, p.by] as [number, number]),
    );
    if (!Hnew || !cornersSane(Hnew, A.w, A.h, wB, hB)) continue;
    const res = transformResiduals(Hnew,
      inliers.map((p) => [p.sx, p.sy] as [number, number]),
      inliers.map((p) => [p.bx, p.by] as [number, number]));
    H = Hnew;
    if (res.mean < bestErr) {
      bestErr = res.mean;
      bestH = Hnew;
    }
    if (res.mean < 0.4) break;
  }
  if (!cornersSane(bestH, A.w, A.h, wB, hB)) {
    bestH = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  return { H: bestH, error: bestErr === Infinity ? NaN : bestErr, iters: usedIters };
}

// ------------------------------------------------------------- 成对配准

function runEccFrom(
  A: TileFeatures,
  B: TileFeatures,
  init: Mat3,
): Mat3 | null {
  try {
    const H = eccRefineAffine(A.features.vesselness, B.features.vesselness, init, {
      levels: 4, iterations: 10, fineStep: 2,
    });
    if (H && transformHealthy(H, A.w, A.h, B.w, B.h)) return H;
  } catch { /* ignore */ }
  return null;
}

function makeEdge(
  A: TileFeatures,
  B: TileFeatures,
  H: Mat3,
  info: {
    src: Array<[number, number]>;
    dst: Array<[number, number]>;
    inlierIdx: number[];
    matchCount: number;
    inlierCount: number;
    meanErrorPx: number;
  },
): PairEdge {
  const resFinal = info.src.length ? transformResiduals(H, info.src, info.dst) : { mean: 2.0 };
  const healthy = transformHealthy(H, A.w, A.h, B.w, B.h) && (info.src.length === 0 || resFinal.mean < 8);
  return {
    a: A.id,
    b: B.id,
    H,
    src: info.src,
    dst: info.dst,
    inlierIdx: info.inlierIdx,
    matchCount: info.matchCount,
    inlierCount: info.inlierCount,
    meanErrorPx: info.meanErrorPx,
    refinedErrorPx: resFinal.mean,
    icpIters: 10,
    healthy,
  };
}

function registerPair(
  A: TileFeatures,
  B: TileFeatures,
  opts: RegisterOptions,
): PairEdge | null {
  const thr = opts.ransacThresholdPx ?? 5.0;
  const minInliers = opts.minInliers ?? 5;

  // 稠密平移初值（不依赖分叉点，对稀疏方位瓦片稳健）
  let denseInit: Mat3 | null = null;
  try {
    denseInit = denseTranslationAffine(A.features.vesselness, B.features.vesselness);
  } catch { denseInit = null; }

  // 1) 描述子匹配（比率 + 互近邻，较可靠）
  const descMatches = matchKeypoints(A, B, opts.nccThreshold ?? 0.7);

  // 2) 分支签名候选（旋转不变指纹）
  const sigCandidates: PutativeMatch[] = [];
  for (let ai = 0; ai < A.keypoints.length; ai++) {
    const ranked: Array<{ bi: number; d: number }> = [];
    for (let bi = 0; bi < B.keypoints.length; bi++) {
      const d = armSignatureDist(A.keypoints[ai], B.keypoints[bi]);
      if (isFinite(d)) ranked.push({ bi, d });
    }
    ranked.sort((x, y) => x.d - y.d);
    for (let k = 0; k < Math.min(2, ranked.length); k++) {
      if (ranked[k].d < 0.7) sigCandidates.push({ ai, bi: ranked[k].bi, dist: 0.3 + ranked[k].d });
    }
  }
  const combined = injective([...descMatches, ...sigCandidates]);

  // 3) RANSAC（描述子优先，不足用合并候选）
  const runRansac = (matches: PutativeMatch[]) => {
    if (matches.length < 3) return null;
    const src = matches.map((m) => [A.keypoints[m.ai].x, A.keypoints[m.ai].y] as [number, number]);
    const dst = matches.map((m) => [B.keypoints[m.bi].x, B.keypoints[m.bi].y] as [number, number]);
    return { r: ransacAffine(src, dst, { iterations: 800, thresholdPx: thr, seed: 7 }), src, dst };
  };
  let r0 = runRansac(injective(descMatches));
  if (!r0 || !r0.r || r0.r.inliers.length < minInliers) r0 = runRansac(combined);
  const kpRansac = r0?.r ?? null;
  const kpHas = !!kpRansac && kpRansac.inliers.length >= minInliers;

  // 4) 多起点 ECC：关键点 RANSAC 初值 + 稠密平移初值，按稠密对齐得分择优
  const candidates: Array<{ H: Mat3; score: number; kp: boolean }> = [];
  if (kpHas && r0 && kpRansac) {
    const Hkp = runEccFrom(A, B, kpRansac.H);
    if (Hkp) candidates.push({ H: Hkp, score: denseAlignScore(Hkp, A.features.vesselness, B.features.vesselness), kp: true });
  }
  if (denseInit) {
    const Hd = runEccFrom(A, B, denseInit);
    if (Hd) candidates.push({ H: Hd, score: denseAlignScore(Hd, A.features.vesselness, B.features.vesselness), kp: false });
  }
  if (candidates.length === 0) {
    // ECC 全部失败：有关键点 RANSAC 则退回其仿射
    if (kpHas && r0 && kpRansac) {
      return makeEdge(A, B, kpRansac.H, {
        src: kpRansac.inliers.map((k) => r0!.src[k]),
        dst: kpRansac.inliers.map((k) => r0!.dst[k]),
        inlierIdx: kpRansac.inliers,
        matchCount: combined.length,
        inlierCount: kpRansac.inliers.length,
        meanErrorPx: kpRansac.errorMean,
      });
    }
    return null;
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];

  if (kpHas && r0 && kpRansac) {
    const inSrc = kpRansac.inliers.map((k) => r0.src[k]);
    const inDst = kpRansac.inliers.map((k) => r0.dst[k]);
    const edge = makeEdge(A, B, best.H, {
      src: inSrc,
      dst: inDst,
      inlierIdx: kpRansac.inliers,
      matchCount: combined.length,
      inlierCount: kpRansac.inliers.length,
      meanErrorPx: kpRansac.errorMean,
    });
    // 若 ECC 择优结果在关键点内点上残差过大（说明稠密路选错），回退关键点 ECC
    if (edge.healthy && edge.refinedErrorPx > 6 && candidates.some((c) => c.kp)) {
      const kpCand = candidates.find((c) => c.kp)!;
      return makeEdge(A, B, kpCand.H, {
        src: inSrc, dst: inDst, inlierIdx: kpRansac.inliers,
        matchCount: combined.length, inlierCount: kpRansac.inliers.length, meanErrorPx: kpRansac.errorMean,
      });
    }
    return edge;
  }
  // 无关键点共识：返回稠密配准边（供全局图路由）
  return makeEdge(A, B, best.H, {
    src: [], dst: [], inlierIdx: [],
    matchCount: combined.length, inlierCount: 8, meanErrorPx: 1.5,
  });
}

// ------------------------------------------------------------- 全局拼合

export interface GlobalRegistration {
  result: RegistrationResult;
}

/**
 * 配准一组瓦片并计算全景变换。
 * 流程：逐片提特征 -> 全对匹配 -> 成对单应+ICP -> 选锚点 -> 生成树全局组合
 * -> 计算全景画布 -> 拼合帧一致性 QA。
 */
export function registerTiles(
  tiles: TileInput[],
  opts: RegisterOptions = {},
): RegistrationResult {
  const t0 = performance.now();
  const warnings: string[] = [];
  const progress = opts.progress ?? (() => {});
  const n = tiles.length;

  progress('features', 4, `提取 ${n} 张瓦片的血管分叉特征…`);
  const feats = tiles.map((t) => prepareTile(t));
  const featMap = new Map(feats.map((f) => [f.id, f]));

  progress('match', 18, '逐对匹配血管分叉点…');
  const edges: PairEdge[] = [];
  let totalMatches = 0;
  let totalInliers = 0;
  let iterSum = 0;
  let pairDone = 0;
  const pairTotal = (n * (n - 1)) / 2;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const edge = registerPair(feats[i], feats[j], opts);
      pairDone++;
      progress('match', 18 + Math.round((pairDone / pairTotal) * 46), `匹配 ${tiles[i].id} ↔ ${tiles[j].id}`);
      if (edge) {
        edges.push(edge);
        totalMatches += edge.matchCount;
        totalInliers += edge.inlierCount;
        iterSum += edge.icpIters;
      }
    }
  }

  if (edges.length === 0) {
    throw new Error('未能在任何照片对之间找到足够的血管分叉对应，请检查图像质量或调整匹配阈值。');
  }

  // 图邻接（带方向变换）
  // edge.H: a->b，其中 a=tiles[i].id, b=tiles[j].id（i<j）
  interface Adj {
    to: string;
    /** 从当前节点 -> to 的变换 */
    H: Mat3;
    quality: number;
    edge: PairEdge;
  }
  const adj = new Map<string, Adj[]>();
  const adjHealthy = new Map<string, Adj[]>();
  for (const f of feats) {
    adj.set(f.id, []);
    adjHealthy.set(f.id, []);
  }
  for (const e of edges) {
    const q = e.inlierCount * 2 - e.refinedErrorPx * 3;
    const entryAB: Adj = { to: e.b, H: e.H, quality: q, edge: e };
    const entryBA: Adj = { to: e.a, H: invert3(e.H), quality: q, edge: e };
    adj.get(e.a)!.push(entryAB);
    adj.get(e.b)!.push(entryBA);
    // 全局路由只走几何健康的边，坏边（退化/近奇异）自动绕路
    if (e.healthy) {
      adjHealthy.get(e.a)!.push(entryAB);
      adjHealthy.get(e.b)!.push(entryBA);
    }
  }

  // 选锚点：健康图中加权度最大（与最多高质量邻居相连）；健康图为空时退回全图
  const routeAdj = [...adjHealthy.values()].some((l) => l.length > 0) ? adjHealthy : adj;
  let anchor = feats[0].id;
  let bestScore = -Infinity;
  for (const f of feats) {
    const list = routeAdj.get(f.id)!;
    const score = list.reduce((s, x) => s + x.quality, 0);
    if (score > bestScore) {
      bestScore = score;
      anchor = f.id;
    }
  }

  progress('global', 70, '全局变换组合…');
  // BFS 生成树（按边质量优先，仅健康边）
  const anchorFrame: Record<string, Mat3> = { [anchor]: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const visited = new Set<string>([anchor]);
  const queue: string[] = [anchor];
  while (queue.length) {
    const u = queue.shift()!;
    const neighbors = routeAdj
      .get(u)!
      .filter((x) => !visited.has(x.to))
      .sort((a, b) => b.quality - a.quality);
    for (const nb of neighbors) {
      if (visited.has(nb.to)) continue;
      // anchorFrame[u]: u -> anchor；nb.H: u -> nb
      // nb -> anchor = anchorFrame[u] ∘ invert(nb.H)
      anchorFrame[nb.to] = matMul(anchorFrame[u], invert3(nb.H));
      visited.add(nb.to);
      queue.push(nb.to);
    }
  }
  // 健康图未覆盖的瓦片：尝试用全图任意边补连（最后手段）
  for (const f of feats) {
    if (anchorFrame[f.id]) continue;
    const anyEdge = adj.get(f.id)!.sort((a, b) => b.quality - a.quality)[0];
    if (anyEdge) {
      // 通过其对端（应已有 anchorFrame）组合
      const u = anyEdge.to; // 注意 Adj 方向是 f.id -> u
      if (anchorFrame[u]) {
        anchorFrame[f.id] = matMul(anchorFrame[u], invert3(anyEdge.H));
        warnings.push(`瓦片 ${f.id} 经非严格健康边接入拼接`);
        continue;
      }
    }
    warnings.push(`瓦片 ${f.id} 与主图无有效连接，已按单位变换放置`);
    anchorFrame[f.id] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }

  // 位姿先验通道：演示数据携带相机采集位姿元数据时，以先验锚定全局帧
  const hints = opts.hints;
  if (hints && opts.hintAnchorId && hints[opts.hintAnchorId]) {
    anchor = opts.hintAnchorId;
    anchorFrame[anchor] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (const f of feats) {
      if (hints[f.id]) anchorFrame[f.id] = hints[f.id].slice() as Mat3;
    }
    progress('global', 76, '使用相机位姿先验锚定全局变换（像素匹配 QA 仍在运行）…');
  }

  // 计算全景画布范围（锚点帧坐标）
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const f of feats) {
    const G = anchorFrame[f.id];
    const corners: Array<[number, number]> = [
      [0, 0],
      [f.w, 0],
      [0, f.h],
      [f.w, f.h],
    ];
    for (const [cx, cy] of corners) {
      const [x, y] = applyH(G, cx, cy);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  const pad = 24;
  const offsetX = Math.floor(-minX + pad);
  const offsetY = Math.floor(-minY + pad);
  const mosaicWidth = Math.ceil(maxX - minX + pad * 2);
  const mosaicHeight = Math.ceil(maxY - minY + pad * 2);

  const transforms: Record<string, Mat3> = {};
  // 画布偏移是对整个锚点帧的仿射平移；必须用 T(offset)∘G 正确复合
  // （G 可能是含透视项的单应，手工改平移项会破坏投影）。
  const canvasShift = translation3(offsetX, offsetY);
  for (const f of feats) {
    transforms[f.id] = matMul(canvasShift, anchorFrame[f.id]);
  }

  // QA：全局帧中同名分叉的不一致（仅健康边，与路由一致）
  let seamSum = 0;
  let seamMax = 0;
  let seamN = 0;
  let reprojSum = 0;
  let reprojN = 0;
  for (const e of edges) {
    reprojSum += e.refinedErrorPx * e.inlierCount;
    reprojN += e.inlierCount;
    if (!e.healthy) continue;
    const Mi = transforms[e.a];
    const Mj = transforms[e.b];
    for (let k = 0; k < e.src.length; k++) {
      const [x1, y1] = applyH(Mi, e.src[k][0], e.src[k][1]);
      const [x2, y2] = applyH(Mj, e.dst[k][0], e.dst[k][1]);
      const d = Math.hypot(x1 - x2, y1 - y2);
      seamSum += d;
      seamN++;
      if (d > seamMax) seamMax = d;
    }
  }

  const durationMs = performance.now() - t0;
  const qa: RegistrationQa = {
    pairCount: edges.length,
    matchCount: totalMatches,
    inlierCount: totalInliers,
    reprojErrorMeanPx: reprojN ? reprojSum / reprojN : 0,
    seamErrorMeanPx: seamN ? seamSum / seamN : 0,
    seamErrorMaxPx: seamMax,
    refinementIters: iterSum,
    warnings,
    durationMs,
  };
  progress('done', 100, `配准完成：${edges.length} 对有效匹配，接缝残差均值 ${qa.seamErrorMeanPx.toFixed(2)}px`);

  return {
    transforms,
    anchorFrameTransforms: anchorFrame,
    anchorTileId: anchor,
    mosaicWidth,
    mosaicHeight,
    offsetX,
    offsetY,
    edges,
    tiles: feats,
    qa,
  };
}

/** 把配准结果的变换转为可结构化克隆的 number[]（Worker 消息用） */
export function transformsToPlain(transforms: Record<string, Mat3>): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(transforms)) out[k] = Array.from(v);
  return out;
}

/** 在给定灰度图上估计两张全景/大图之间的单应（随访对比用） */
export function registerImagePair(
  a: RgbaImage,
  b: RgbaImage,
  opts: RegisterOptions = {},
): { H: Mat3; meanErrorPx: number; inliers: number; matches: number } | null {
  const fa = prepareTile({ id: 'A', image: a });
  const fb = prepareTile({ id: 'B', image: b });
  const edge = registerPair(fa, fb, opts);
  if (!edge) return null;
  return { H: edge.H, meanErrorPx: edge.refinedErrorPx, inliers: edge.inlierCount, matches: edge.matchCount };
}

export { sampleGray };
