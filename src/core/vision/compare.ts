// 同一病人两次检查的全景对齐与病灶变化检测（新增 / 消退 / 持续）
import { RgbaImage } from './image';
import { registerImagePair } from './register';
import { applyH, invert3, Mat3 } from '../math';
import type { Annotation, ChangeItem, ChangeStatus, LesionType } from '../types';

export interface AlignPanoramaResult {
  /** B(随访) 全景 -> A(基线) 全景 */
  alignH_BtoA: Mat3;
  /** A -> B（配准原始方向） */
  H_AtoB: Mat3;
  meanErrorPx: number;
  maxErrorPx?: number;
  inliers: number;
  matches: number;
}

/** 对齐两张全景图：registerImagePair(a=A基线, b=B随访) 返回 A->B */
export function alignPanoramas(panoA: RgbaImage, panoB: RgbaImage): AlignPanoramaResult {
  const pair = registerImagePair(panoA, panoB, { nccThreshold: 0.6, ransacThresholdPx: 5 });
  if (!pair) throw new Error('两次检查的全景图之间未能找到足够的血管对应，无法对齐。');
  const H_AtoB = pair.H;
  const alignH_BtoA = invert3(H_AtoB);
  return {
    alignH_BtoA,
    H_AtoB,
    meanErrorPx: pair.meanErrorPx,
    inliers: pair.inliers,
    matches: pair.matches,
  };
}

interface PointMark {
  id: string;
  type: LesionType;
  x: number;
  y: number;
  r: number;
}

function toMarks(anns: Annotation[]): PointMark[] {
  return anns
    .filter((a) => a.type === 'hemorrhage' || a.type === 'exudate' || a.type === 'ma')
    .map((a) => ({ id: a.id, type: a.type as LesionType, x: a.x, y: a.y, r: a.r ?? 10 }));
}

/**
 * 在基线 A 坐标系中比较两套标注。
 * @param annA 基线检查标注（已在 A 全景坐标）
 * @param annB 随访检查标注（在 B 全景坐标）
 * @param alignH_BtoA B->A 变换
 */
export function detectChanges(
  annA: Annotation[],
  annB: Annotation[],
  alignH_BtoA: Mat3,
  matchTolPx = 34,
): ChangeItem[] {
  const marksA = toMarks(annA);
  const marksB = toMarks(annB).map((m) => {
    const [x, y] = applyH(alignH_BtoA, m.x, m.y);
    return { ...m, x, y };
  });

  const items: ChangeItem[] = [];
  const matchedB = new Set<string>();
  const matchedA = new Set<string>();

  // 按类型贪心最近匹配
  const types: LesionType[] = ['hemorrhage', 'exudate', 'ma'];
  for (const type of types) {
    const aList = marksA.filter((m) => m.type === type);
    const bList = marksB.filter((m) => m.type === type);
    const pairs: Array<{ a: PointMark; b: PointMark; d: number }> = [];
    for (const a of aList) {
      for (const b of bList) {
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        // 容差随病灶尺寸放宽
        const tol = matchTolPx + Math.max(a.r, b.r) * 0.4;
        if (d < tol) pairs.push({ a, b, d });
      }
    }
    pairs.sort((p, q) => p.d - q.d);
    for (const p of pairs) {
      if (matchedA.has(p.a.id) || matchedB.has(p.b.id)) continue;
      matchedA.add(p.a.id);
      matchedB.add(p.b.id);
      items.push({
        key: `chg_${p.a.id}_${p.b.id}`,
        type,
        status: 'persistent' as ChangeStatus,
        x: p.a.x,
        y: p.a.y,
        r: Math.max(p.a.r, p.b.r),
        examAAnnotationId: p.a.id,
        examBAnnotationId: p.b.id,
        distancePx: p.d,
      });
    }
    // 未匹配的 A = 消退
    for (const a of aList) {
      if (!matchedA.has(a.id)) {
        items.push({
          key: `chg_res_${a.id}`,
          type,
          status: 'resolved',
          x: a.x,
          y: a.y,
          r: a.r,
          examAAnnotationId: a.id,
        });
      }
    }
    // 未匹配的 B = 新增
    for (const b of bList) {
      if (!matchedB.has(b.id)) {
        items.push({
          key: `chg_new_${b.id}`,
          type,
          status: 'new',
          x: b.x,
          y: b.y,
          r: b.r,
          examBAnnotationId: b.id,
        });
      }
    }
  }
  items.sort((a, b) => a.status.localeCompare(b.status) || a.type.localeCompare(b.type));
  return items;
}

export function countByType(items: ChangeItem[], status?: ChangeStatus): Record<LesionType, number> {
  const out: Record<LesionType, number> = { hemorrhage: 0, exudate: 0, ma: 0 };
  for (const it of items) {
    if (status && it.status !== status) continue;
    out[it.type]++;
  }
  return out;
}
