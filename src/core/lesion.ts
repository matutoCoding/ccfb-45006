/**
 * 病灶自动检测、跨图去重与统计。
 * 检测在融合后的球面全景上做一次，从根本上避免“同一病灶在不同照片重复计数”；
 * 手动标注同样按球面角距离合并。
 */
import type { Lesion, LesionKind, PanoGeometry, RasterImage, Vec3 } from './types.ts';
import { panoramaToV, vToPanorama } from './camera.ts';
import { uid } from './rng.ts';
import { v3 } from './vector.ts';

export interface DetectionOptions {
  mergeAngleRad: number;
}

interface RawCandidate {
  x: number;
  y: number;
  kind: LesionKind;
  strength: number;
}

/** 基于颜色规则的候选点检测（在全景有效像素上） */
function detectCandidates(pano: RasterImage): RawCandidate[] {
  const out: RawCandidate[] = [];
  const w = pano.width;
  const h = pano.height;
  for (let y = 4; y < h - 4; y += 2) {
    for (let x = 4; x < w - 4; x += 2) {
      const i = y * w + x;
      if (pano.data[i * 4 + 3] < 10) continue;
      const r = pano.data[i * 4];
      const g = pano.data[i * 4 + 1];
      const b = pano.data[i * 4 + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // 局部背景：较大环带（半径 8）均值，弱化渐晕与融合不均的影响
      let br = 0, bg = 0, bb = 0, cnt = 0;
      for (let dy = -8; dy <= 8; dy += 4) {
        for (let dx = -8; dx <= 8; dx += 4) {
          if (Math.abs(dx) < 5 && Math.abs(dy) < 5) continue;
          const j = ((y + dy) * w + (x + dx)) * 4;
          if (pano.data[j + 3] < 10) continue;
          br += pano.data[j]; bg += pano.data[j + 1]; bb += pano.data[j + 2]; cnt++;
        }
      }
      if (!cnt) continue;
      br /= cnt; bg /= cnt; bb /= cnt;
      const bgLum = 0.299 * br + 0.587 * bg + 0.114 * bb;

      // 渗出：显著偏亮偏黄，且相对大邻域背景有足够对比度
      if (lum > bgLum + 38 && r > 190 && g > 170 && b < g - 34) {
        out.push({ x, y, kind: 'exudate', strength: lum - bgLum });
        continue;
      }
      // 出血：明显暗且红
      if (lum < bgLum - 34 && r > b + 32 && g < 115) {
        out.push({ x, y, kind: 'hemorrhage', strength: bgLum - lum });
        continue;
      }
      // 微血管瘤：最严格——很暗、强偏红、低绿
      if (lum < bgLum - 34 && r > b + 36 && r < 150 && g < 105) {
        out.push({ x, y, kind: 'microaneurysm', strength: bgLum - lum });
      }
    }
  }
  return out;
}

/** 连通块聚合（4 邻域，按类别分别做），返回每块质心与半径 */
function clusterCandidates(
  candidates: RawCandidate[],
  geo: PanoGeometry,
): Array<{ kind: LesionKind; v: Vec3; x: number; y: number; rPx: number; strength: number }> {
  const index = new Map<LesionKind, RawCandidate[]>();
  for (const c of candidates) {
    const key = c.kind;
    if (!index.has(key)) index.set(key, []);
    index.get(key)!.push(c);
  }
  const clusters: Array<{ kind: LesionKind; v: Vec3; x: number; y: number; rPx: number; strength: number }> = [];
  for (const [kind, pts] of index) {
    const marked = new Uint8Array(pts.length);
    for (let s = 0; s < pts.length; s++) {
      if (marked[s]) continue;
      const stack = [s];
      marked[s] = 1;
      let sx = 0, sy = 0, sw = 0, maxR2 = 0, strength = 0;
      const members: RawCandidate[] = [];
      while (stack.length) {
        const k = stack.pop()!;
        const p = pts[k];
        members.push(p);
        const ww = p.strength;
        sx += p.x * ww; sy += p.y * ww; sw += ww; strength += ww;
        for (let t = 0; t < pts.length; t++) {
          if (marked[t]) continue;
          const q = pts[t];
          if (Math.abs(q.x - p.x) <= 3 && Math.abs(q.y - p.y) <= 3) {
            marked[t] = 1;
            stack.push(t);
          }
        }
      }
      const cx = sx / sw;
      const cy = sy / sw;
      for (const p of members) maxR2 = Math.max(maxR2, (p.x - cx) ** 2 + (p.y - cy) ** 2);
      const rPx = Math.max(2.5, Math.sqrt(maxR2) + 2);
      // 出血块面积通常远大于微血管瘤
      const area = members.length;
      // 最小面积过滤：孤立单像素响应多为噪声，丢弃
      if (area < 2) continue;
      let finalKind = kind;
      if (kind === 'microaneurysm' && area > 26) finalKind = 'hemorrhage';
      if (kind === 'hemorrhage' && area <= 3) finalKind = 'microaneurysm';
      clusters.push({
        kind: finalKind,
        v: panoramaToV(cx, cy, geo),
        x: cx,
        y: cy,
        rPx,
        strength: strength / members.length,
      });
    }
  }
  return clusters;
}

/**
 * 球面角距离去重：同一类别、角距离小于阈值的候选合并为一个病灶。
 * 这是“跨图不重复算”的核心保证——所有输入先归一化到球面向量。
 */
export function mergeLesionsOnSphere(
  items: Array<{ kind: LesionKind; v: Vec3; x: number; y: number; rPx: number; source: 'auto' | 'manual' }>,
  mergeAngleRad: number,
): Lesion[] {
  // 按类别分组，组内用并查集做传递性连通聚类（A~B、B~C 则 A、B、C 同组）
  const byKind = new Map<LesionKind, number[]>();
  items.forEach((it, idx) => {
    if (!byKind.has(it.kind)) byKind.set(it.kind, []);
    byKind.get(it.kind)!.push(idx);
  });
  const parent = items.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a: number, b: number) => {
    parent[find(a)] = find(b);
  };
  for (const idxs of byKind.values()) {
    for (let p = 0; p < idxs.length; p++) {
      for (let q = p + 1; q < idxs.length; q++) {
        if (v3.angle(items[idxs[p]].v, items[idxs[q]].v) <= mergeAngleRad) {
          union(idxs[p], idxs[q]);
        }
      }
    }
  }
  const groups = new Map<number, number[]>();
  items.forEach((_, idx) => {
    const root = find(idx);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(idx);
  });
  const kept: Lesion[] = [];
  for (const memberIdx of groups.values()) {
    const acc: Vec3 = [0, 0, 0];
    let rSum = 0;
    let hasManual = false;
    for (const idx of memberIdx) {
      const g = items[idx];
      acc[0] += g.v[0]; acc[1] += g.v[1]; acc[2] += g.v[2];
      rSum += g.rPx;
      hasManual ||= g.source === 'manual';
    }
    const first = items[memberIdx[0]];
    kept.push({
      id: uid('les'),
      kind: first.kind,
      v: v3.normalize(acc),
      x: first.x,
      y: first.y,
      r: rSum / memberIdx.length,
      source: hasManual ? 'manual' : 'auto',
    });
  }
  return kept;
}

/** 自动检测全套病灶并去重 */
export function detectLesions(
  pano: RasterImage,
  geo: PanoGeometry,
  opts: DetectionOptions,
): Lesion[] {
  const raw = detectCandidates(pano);
  const clusters = clusterCandidates(raw, geo);
  // 过滤过弱响应（强度为局部亮度差，高门槛保留强对比度病灶、抑制噪声）
  const strong = clusters.filter((c) => c.strength > 24);
  return mergeLesionsOnSphere(
    strong.map((c) => ({ ...c, source: 'auto' as const })),
    opts.mergeAngleRad,
  );
}

/** 手动添加标注，与已有病灶自动去重，返回新列表 */
export function addManualLesion(
  existing: Lesion[],
  kind: LesionKind,
  v: Vec3,
  geo: PanoGeometry,
  rPx: number,
  mergeAngleRad: number,
): Lesion[] {
  const p = vToPanorama(v, geo);
  const merged = mergeLesionsOnSphere(
    [
      ...existing.map((l) => ({ kind: l.kind, v: l.v, x: l.x, y: l.y, rPx: l.r, source: l.source })),
      { kind, v, x: p.x, y: p.y, rPx, source: 'manual' as const },
    ],
    mergeAngleRad,
  );
  return merged;
}

export interface LesionCounters {
  hemorrhage: number;
  exudate: number;
  microaneurysm: number;
  total: number;
}

export function countLesions(lesions: Lesion[]): LesionCounters {
  const c: LesionCounters = { hemorrhage: 0, exudate: 0, microaneurysm: 0, total: lesions.length };
  for (const l of lesions) c[l.kind]++;
  return c;
}

/** 把病灶缓存的球面坐标刷新为当前全景投影像素 */
export function refreshLesionPixels(lesions: Lesion[], geo: PanoGeometry): Lesion[] {
  return lesions.map((l) => ({ ...l, ...vToPanorama(l.v, geo) }));
}
