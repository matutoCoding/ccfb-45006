/**
 * 2D 相似变换估计（复数线性最小二乘 + RANSAC）。
 * q = s·R(rot)·p + t
 */
import type { Point2, Similarity } from './types.ts';

export function applySimilarity(sim: Similarity, p: Point2): Point2 {
  const c = Math.cos(sim.rot) * sim.scale;
  const s = Math.sin(sim.rot) * sim.scale;
  return {
    x: c * p.x - s * p.y + sim.tx,
    y: s * p.x + c * p.y + sim.ty,
  };
}

export function invertSimilarity(sim: Similarity): Similarity {
  const invScale = 1 / sim.scale;
  const c = Math.cos(-sim.rot) * invScale;
  const s = Math.sin(-sim.rot) * invScale;
  return {
    scale: invScale,
    rot: -sim.rot,
    tx: -(c * sim.tx - s * sim.ty),
    ty: -(s * sim.tx + c * sim.ty),
  };
}

export function composeSimilarity(a: Similarity, b: Similarity): Similarity {
  const scale = a.scale * b.scale;
  const rot = a.rot + b.rot;
  const p = applySimilarity(a, { x: b.tx, y: b.ty });
  return { scale, rot, tx: p.x, ty: p.y };
}

/** 由对应点对做最小二乘相似拟合（至少 2 对）；退化时返回 null */
export function fitSimilarity(pairs: Array<{ p: Point2; q: Point2 }>): Similarity | null {
  if (pairs.length < 2) return null;
  let mzx = 0, mzy = 0, mwx = 0, mwy = 0;
  for (const { p, q } of pairs) {
    mzx += p.x; mzy += p.y; mwx += q.x; mwy += q.y;
  }
  const n = pairs.length;
  mzx /= n; mzy /= n; mwx /= n; mwy /= n;
  let d = 0, ar = 0, ai = 0;
  for (const { p, q } of pairs) {
    const zx = p.x - mzx;
    const zy = p.y - mzy;
    const wx = q.x - mwx;
    const wy = q.y - mwy;
    d += zx * zx + zy * zy;
    ar += wx * zx + wy * zy;
    ai += wy * zx - wx * zy;
  }
  if (d < 1e-9) return null;
  ar /= d;
  ai /= d;
  const scale = Math.hypot(ar, ai);
  // 退化配置（重合点、共线异常）导致尺度塌陷，直接判失败
  if (scale < 0.2 || scale > 5 || !Number.isFinite(scale)) return null;
  const rot = Math.atan2(ai, ar);
  return {
    scale,
    rot,
    tx: mwx - (ar * mzx - ai * mzy),
    ty: mwy - (ai * mzx + ar * mzy),
  };
}

export interface RansacResult {
  model: Similarity;
  inliers: number[];
  rms: number;
}

/** RANSAC 相似变换；rng 可注入以便测试复现 */
export function ransacSimilarity(
  pairs: Array<{ p: Point2; q: Point2 }>,
  thresholdPx: number,
  iterations: number,
  rng: () => number = Math.random,
): RansacResult | null {
  if (pairs.length < 2) return null;
  let best: RansacResult | null = null;
  const n = pairs.length;
  for (let it = 0; it < iterations; it++) {
    const i = Math.floor(rng() * n);
    let j = Math.floor(rng() * n);
    if (n > 1) {
      let guard = 0;
      while (j === i && guard++ < 10) j = Math.floor(rng() * n);
    }
    if (i === j) continue;
    // 宽松候选可能多对一共用目标点，跳过退化样本
    const pi = pairs[i].p;
    const pj = pairs[j].p;
    const qi = pairs[i].q;
    const qj = pairs[j].q;
    if (Math.hypot(pi.x - pj.x, pi.y - pj.y) < 24) continue;
    if (Math.hypot(qi.x - qj.x, qi.y - qj.y) < 24) continue;
    const seed = fitSimilarity([pairs[i], pairs[j]]);
    if (!seed) continue;
    const inliers: number[] = [];
    let sqSum = 0;
    for (let k = 0; k < n; k++) {
      const t = applySimilarity(seed, pairs[k].p);
      const dx = t.x - pairs[k].q.x;
      const dy = t.y - pairs[k].q.y;
      const dist2 = dx * dx + dy * dy;
      if (dist2 <= thresholdPx * thresholdPx) {
        inliers.push(k);
        sqSum += dist2;
      }
    }
    if (!best || inliers.length > best.inliers.length) {
      best = { model: seed, inliers, rms: Math.sqrt(sqSum / Math.max(1, inliers.length)) };
    }
  }
  if (!best) return null;
  // 用全部内点重新精拟合
  const refined = fitSimilarity(best.inliers.map((k) => pairs[k]));
  if (refined) {
    let sqSum = 0;
    for (const k of best.inliers) {
      const t = applySimilarity(refined, pairs[k].p);
      const dx = t.x - pairs[k].q.x;
      const dy = t.y - pairs[k].q.y;
      sqSum += dx * dx + dy * dy;
    }
    best = { model: refined, inliers: best.inliers, rms: Math.sqrt(sqSum / best.inliers.length) };
  }
  return best;
}
