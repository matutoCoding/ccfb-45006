/**
 * 标准拍摄布局先验。
 *
 * 临床 45° 眼底相机按固定 7 方位协议拍摄（中央/上/下/鼻上/鼻下/颞上/颞下），
 * 相邻方位的视线夹角是已知的。手持抖动只带来 ±3° 左右的小残差，
 * 因此用标准布局作为初始位姿，把配准问题从"无约束大位移搜索"降为
 * "先验邻域内的小幅精修"，显著提升鲁棒性。
 */
import type { CameraPose, Similarity } from './types.ts';
import { DEG, cameraFromCenter, pixelToRay, rayToPixel, sphericalToVec } from './camera.ts';

export interface LayoutSlot {
  center: [number, number, number];
  label: string;
}

/** 标准 7 方位视线方向（与合成器一致） */
export function standardLayout(): LayoutSlot[] {
  return [
    { center: sphericalToVec(0, 0), label: '中央' },
    { center: sphericalToVec(0, 24 * DEG), label: '上方' },
    { center: sphericalToVec(0, -24 * DEG), label: '下方' },
    { center: sphericalToVec(-24 * DEG, 18 * DEG), label: '鼻上' },
    { center: sphericalToVec(-24 * DEG, -18 * DEG), label: '鼻下' },
    { center: sphericalToVec(24 * DEG, 18 * DEG), label: '颞上' },
    { center: sphericalToVec(24 * DEG, -18 * DEG), label: '颞下' },
  ];
}

/** 由标准布局构造先验相机（右手系，统一 up 提示） */
export function priorCameras(count: number, halfFovDeg = 22.5): CameraPose[] {
  const layout = standardLayout();
  const cams: CameraPose[] = [];
  for (let i = 0; i < count; i++) {
    const slot = layout[i] ?? layout[0];
    cams.push(cameraFromCenter(slot.center, [0, 1, 0], halfFovDeg * DEG));
  }
  return cams;
}

/**
 * 由两个先验相机，推导 source 图像像素 -> target 图像像素的初始相似变换。
 * 在 source 图像网格上取点，投影到球面再投影到 target，最小二乘拟合相似变换。
 */
export function priorSimilarity(
  source: CameraPose,
  target: CameraPose,
  width: number,
  height: number,
): Similarity {
  const pairs: Array<{ p: { x: number; y: number }; q: { x: number; y: number } }> = [];
  const grid = 8;
  for (let iy = 1; iy < grid; iy++) {
    for (let ix = 1; ix < grid; ix++) {
      const ps = { x: (ix / grid) * width, y: (iy / grid) * height };
      const ray = pixelToRay(source, ps.x, ps.y, width, height).v;
      const pt = rayToPixel(target, ray, width, height);
      if (pt) pairs.push({ p: ps, q: pt });
    }
  }
  return lsSimilarity(pairs);
}

/** 最小二乘相似变换（局部复用，避免与 similarity 模块循环依赖） */
function lsSimilarity(pairs: Array<{ p: { x: number; y: number }; q: { x: number; y: number } }>): Similarity {
  let mzx = 0, mzy = 0, mwx = 0, mwy = 0;
  for (const { p, q } of pairs) {
    mzx += p.x; mzy += p.y; mwx += q.x; mwy += q.y;
  }
  const n = Math.max(1, pairs.length);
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
  if (d < 1e-9 || pairs.length < 4) return { scale: 1, rot: 0, tx: 0, ty: 0 };
  ar /= d;
  ai /= d;
  return {
    scale: Math.max(0.5, Math.min(2, Math.hypot(ar, ai))),
    rot: Math.atan2(ai, ar),
    tx: mwx - (ar * mzx - ai * mzy),
    ty: mwy - (ai * mzx + ar * mzy),
  };
}
