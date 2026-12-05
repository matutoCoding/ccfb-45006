/**
 * 随访对比：
 * 两次检查各自拼接后，用血管分叉点在球面上做 Wahba 对齐，
 * 再按角距离匹配病灶，标注 persistent / new / resolved 并高亮。
 */
import type { CameraPose, Lesion, LesionStatus, Mat3, RasterImage, Vec3 } from './types.ts';
import { extractFeatures } from './vessel.ts';
import { pixelToRay, rayToPixel, vToPanorama } from './camera.ts';
import { ransacSimilarity } from './similarity.ts';
import { m3, v3, wahbaRotation } from './vector.ts';

export interface FollowupInput {
  prevPano: RasterImage;
  prevCameras: CameraPose[];
  prevLesions: Lesion[];
  currPano: RasterImage;
  currCameras: CameraPose[];
  currLesions: Lesion[];
  /** 任一检查的 tile 尺寸（特征匹配在 tile 尺度上做） */
  tileWidth: number;
  tileHeight: number;
}

export interface FollowupResult {
  /** 把本次检查坐标旋转到上次检查坐标系的矩阵 */
  alignment: Mat3;
  lesions: Lesion[];
  newCount: number;
  resolvedCount: number;
  persistentCount: number;
  matchedPairs: number;
}

/**
 * 利用两次检查的中心 tile 血管分叉，求本次 -> 上次的旋转。
 * 中心 tile 覆盖黄斑与视盘，两次拍摄内容最稳定。
 */
export function alignFollowupCameras(input: FollowupInput, ransacIterations = 300): Mat3 {
  const prevCam = input.prevCameras[0];
  const currCam = input.currCameras[0];
  const prevFeat = extractFeatures(input.prevPano);
  // 中心 tile 没有单独保存时，用全景中心裁切近似
  const currCrop = centerCrop(input.currPano, input.tileWidth, input.tileHeight);
  const currFeat = extractFeatures(currCrop);
  const pairs = new Array<{ p: { x: number; y: number }; q: { x: number; y: number } }>();
  // 描述子最近邻匹配
  for (const a of currFeat.bifurcations) {
    let best = Infinity;
    let second = Infinity;
    let pick = -1;
    for (let bi = 0; bi < prevFeat.bifurcations.length; bi++) {
      const b = prevFeat.bifurcations[bi];
      let d = 0;
      const n = Math.min(a.descriptor.length, b.descriptor.length);
      for (let k = 0; k < n; k++) d += Math.abs(a.descriptor[k] - b.descriptor[k]);
      d /= Math.max(1, n);
      if (d < best) {
        second = best;
        best = d;
        pick = bi;
      } else if (d < second) {
        second = d;
      }
    }
    if (pick >= 0 && best < 0.4 && best <= 0.85 * second) {
      pairs.push({ p: { x: a.x, y: a.y }, q: { x: prevFeat.bifurcations[pick].x, y: prevFeat.bifurcations[pick].y } });
    }
  }
  if (pairs.length < 4) {
    // 特征不足时退化为单位对齐（同一病人两次拍摄姿态接近）
    return m3.identity();
  }
  const ransac = ransacSimilarity(pairs, 4.0, ransacIterations);
  if (!ransac) return m3.identity();
  // 2D 相似 -> 3D 旋转
  const rayPairs: Array<{ a: Vec3; b: Vec3 }> = [];
  for (const pair of pairs) {
    const rayCurr = pixelToRay(currCam, pair.p.x, pair.p.y, input.tileWidth, input.tileHeight).v;
    const rayPrev = pixelToRay(prevCam, pair.q.x, pair.q.y, input.tileWidth, input.tileHeight).v;
    rayPairs.push({ a: rayCurr, b: rayPrev });
  }
  return wahbaRotation(rayPairs);
}

function centerCrop(pano: RasterImage, w: number, h: number): RasterImage {
  const x0 = ((pano.width - w) / 2) | 0;
  const y0 = ((pano.height - h) / 2) | 0;
  const out: RasterImage = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const src = ((y0 + y) * pano.width + (x0 + x)) * 4;
      const dst = (y * w + x) * 4;
      out.data[dst] = pano.data[src];
      out.data[dst + 1] = pano.data[src + 1];
      out.data[dst + 2] = pano.data[src + 2];
      out.data[dst + 3] = pano.data[src + 3];
    }
  }
  return out;
}

/** 病灶随访匹配，返回带状态标注的合并列表 */
export function compareFollowup(input: FollowupInput, mergeAngleRad: number): FollowupResult {
  const alignment = alignFollowupCameras(input);
  const prevUsed = new Set<string>();
  const out: Lesion[] = [];
  let matchedPairs = 0;

  // 本次病灶旋转到上次坐标系后匹配
  for (const curr of input.currLesions) {
    const rotated = v3.normalize(m3.apply(alignment, curr.v));
    let bestId: string | null = null;
    let bestAng = Infinity;
    for (const prev of input.prevLesions) {
      if (prev.kind !== curr.kind || prevUsed.has(prev.id)) continue;
      const ang = v3.angle(rotated, prev.v);
      if (ang < bestAng) {
        bestAng = ang;
        bestId = prev.id;
      }
    }
    const status: LesionStatus = bestId && bestAng <= mergeAngleRad ? 'persistent' : 'new';
    if (bestId && bestAng <= mergeAngleRad) {
      prevUsed.add(bestId);
      matchedPairs++;
    }
    out.push({
      ...curr,
      status,
      matchedId: bestId ?? undefined,
    });
  }
  // 上次未被匹配的 = 消退
  for (const prev of input.prevLesions) {
    if (prevUsed.has(prev.id)) continue;
    out.push({
      ...prev,
      id: `${prev.id}_resolved`,
      status: 'resolved',
    });
  }
  const newCount = out.filter((l) => l.status === 'new').length;
  const resolvedCount = out.filter((l) => l.status === 'resolved').length;
  const persistentCount = out.filter((l) => l.status === 'persistent').length;
  return { alignment, lesions: out, newCount, resolvedCount, persistentCount, matchedPairs };
}

/** 把随访结果的病灶投影到指定全景几何，得到可渲染像素坐标 */
export function projectFollowupLesions(
  lesions: Lesion[],
  alignment: Mat3,
  geo: { width: number; thetaMin: number; thetaMax: number; height: number; phiMin: number; phiMax: number },
  fromPrevious: boolean,
): Lesion[] {
  return lesions.map((l) => {
    const v = fromPrevious ? l.v : v3.normalize(m3.apply(alignment, l.v));
    const p = vToPanorama(v, geo);
    return { ...l, v, x: p.x, y: p.y };
  });
}

export { rayToPixel };
