// 视盘 / 黄斑自动定位与标准分区（ETDRS 风格九分区）
// 纯 CPU。

import { RgbaImage, connectedComponents, greenChannel, lumaChannel, gaussianBlurGray } from './image';
import { vesselnessEnhance } from './vessel';
import { clamp } from '../math';
import type { AnatomyResult } from '../types';

export interface Ellipse {
  x: number;
  y: number;
  rx: number;
  ry: number;
  angle: number;
}

interface Comp {
  area: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  angle: number;
  meanLuma: number;
  label: number;
}

function componentsOf(mask: Uint8Array, w: number, h: number, luma: Float32Array): Comp[] {
  const cc = connectedComponents(mask, w, h, 8);
  const comps: Comp[] = [];
  for (let lab = 1; lab <= cc.count; lab++) {
    let area = 0;
    let sx = 0;
    let sy = 0;
    let sl = 0;
    const pts: Array<[number, number]> = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (cc.labels[y * w + x] === lab) {
          area++;
          sx += x;
          sy += y;
          sl += luma[y * w + x];
          if (pts.length < 4000) pts.push([x, y]);
        }
      }
    }
    if (area < 200) continue;
    const cx = sx / area;
    const cy = sy / area;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (const [x, y] of pts) {
      sxx += (x - cx) * (x - cx);
      syy += (y - cy) * (y - cy);
      sxy += (x - cx) * (y - cy);
    }
    // 注意：只采样了部分点时协方差近似即可
    const n = pts.length;
    const vxx = sxx / n;
    const vyy = syy / n;
    const vxy = sxy / n;
    const disc = Math.sqrt(Math.max(0, (vxx - vyy) * (vxx - vyy) + 4 * vxy * vxy));
    const lMax = (vxx + vyy + disc) / 2;
    const lMin = Math.max(1, (vxx + vyy - disc) / 2);
    const angle = 0.5 * Math.atan2(2 * vxy, vxx - vyy);
    comps.push({
      area, cx, cy,
      rx: clamp(2 * Math.sqrt(lMax) * 0.9, 8, 400),
      ry: clamp(2 * Math.sqrt(lMin) * 0.9, 8, 400),
      angle,
      meanLuma: sl / area,
      label: lab,
    });
  }
  return comps;
}

/**
 * 检测视盘与黄斑。
 * @param mmPerPxOverride 若已知校准可传入；否则用视盘真实直径 1.8mm 估算
 */
export function detectAnatomy(img: RgbaImage, now = Date.now()): AnatomyResult {
  const w = img.width;
  const h = img.height;
  const green = greenChannel(img);
  const luma = lumaChannel(img);
  const lumaS = gaussianBlurGray(luma, 2.5);

  // 血管密度图（用于视盘汇聚评分与黄斑无血管判定）
  const vn = vesselnessEnhance(green, [1.4, 2.6, 4.0]);
  const vesselMask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) vesselMask[i] = vn.data[i] > 0.22 ? 1 : 0;
  // 盒式模糊得到局部血管密度（用两次水平/垂直滑动近似 -> 简单积分图）
  const vesselDensity = boxBlurMask(vesselMask, w, h, 45);

  const total = w * h;
  const minDiscArea = total * 0.0006;
  const maxDiscArea = total * 0.02;

  // ---- 视盘：高亮大椭圆 ----
  const bright = new Uint8Array(w * h);
  for (let p = 0; p < total; p++) bright[p] = lumaS.data[p] > 0.62 ? 1 : 0;
  const brightComps = componentsOf(bright, w, h, lumaS.data).filter(
    (c) => c.area >= minDiscArea && c.area <= maxDiscArea,
  );

  let disc: Ellipse | null = null;
  let bestScore = -Infinity;
  for (const c of brightComps) {
    const rd = (c.rx + c.ry) / 2;
    // 视盘周围环带血管密度（血管从视盘发出）
    let vd = 0;
    let cnt = 0;
    const R0 = rd * 0.8;
    const R1 = rd * 2.6;
    for (let a = 0; a < 32; a++) {
      const ang = (a / 32) * Math.PI * 2;
      for (let rr = R0; rr <= R1; rr += 12) {
        const x = Math.round(c.cx + Math.cos(ang) * rr);
        const y = Math.round(c.cy + Math.sin(ang) * rr);
        if (x >= 0 && y >= 0 && x < w && y < h) {
          vd += vesselDensity[y * w + x];
          cnt++;
        }
      }
    }
    vd /= Math.max(1, cnt);
    // 圆度（rx/ry 接近 1）
    const roundness = 1 - clamp(Math.abs(c.rx - c.ry) / Math.max(c.rx, c.ry), 0, 1);
    const score = c.area * (0.4 + c.meanLuma) * (0.5 + roundness) * (0.3 + vd * 2.2);
    if (score > bestScore) {
      bestScore = score;
      disc = { x: c.cx, y: c.cy, rx: c.rx, ry: c.ry, angle: c.angle };
    }
  }

  // 兜底：取最亮最大组件
  if (!disc && brightComps.length) {
    brightComps.sort((a, b) => b.area - a.area);
    const c = brightComps[0];
    disc = { x: c.cx, y: c.cy, rx: c.rx, ry: c.ry, angle: c.angle };
  }
  if (!disc) {
    // 极端兜底：画面中心偏左
    disc = { x: w * 0.42, y: h * 0.52, rx: w * 0.045, ry: h * 0.04, angle: 0 };
  }

  const discRd = (disc.rx + disc.ry) / 2;
  // 视盘真实直径约 1.8mm
  const mmPerPx = 1.8 / (discRd * 2);

  // ---- 黄斑：视盘颞侧 ~2.7 个视盘直径处的暗区、低血管密度椭圆 ----
  // 暗色掩码
  const dark = new Uint8Array(w * h);
  for (let p = 0; p < total; p++) dark[p] = lumaS.data[p] < 0.42 ? 1 : 0;
  const darkComps = componentsOf(dark, w, h, lumaS.data).filter((c) => {
    const d = Math.hypot(c.cx - disc!.x, c.cy - disc!.y);
    return c.area >= total * 0.0015 && c.area <= total * 0.06 &&
      d > discRd * 3 && d < discRd * 8.5;
  });

  let macula: AnatomyResult['macula'] | null = null;
  let bestM = -Infinity;
  for (const c of darkComps) {
    // 组件内部平均血管密度越低越像黄斑
    let vdIn = 0;
    let cnt = 0;
    for (let y = Math.max(0, Math.floor(c.cy - c.ry)); y <= Math.min(h - 1, Math.ceil(c.cy + c.ry)); y += 4) {
      for (let x = Math.max(0, Math.floor(c.cx - c.rx)); x <= Math.min(w - 1, Math.ceil(c.cx + c.rx)); x += 4) {
        if (((x - c.cx) / c.rx) ** 2 + ((y - c.cy) / c.ry) ** 2 <= 1) {
          vdIn += vesselDensity[y * w + x];
          cnt++;
        }
      }
    }
    vdIn /= Math.max(1, cnt);
    const d = Math.hypot(c.cx - disc.x, c.cy - disc.y);
    const idealD = discRd * 5.4;
    const distScore = 1 - clamp(Math.abs(d - idealD) / (discRd * 2.5), 0, 1);
    const score = c.area * (1.2 - vdIn * 3) * (0.4 + distScore);
    if (score > bestM) {
      bestM = score;
      macula = { x: c.cx, y: c.cy, rx: clamp(c.rx * 1.15, discRd * 1.2, discRd * 2.6), ry: clamp(c.ry * 1.15, discRd * 1.2, discRd * 2.4) };
    }
  }

  // 兜底：在视盘周围搜索血管密度最低的方向
  if (!macula) {
    let bestDir = 0;
    let bestVd = Infinity;
    const R = discRd * 5.4;
    for (let a = 0; a < 24; a++) {
      const ang = (a / 24) * Math.PI * 2;
      const x = Math.round(disc.x + Math.cos(ang) * R);
      const y = Math.round(disc.y + Math.sin(ang) * R);
      if (x < 60 || y < 60 || x >= w - 60 || y >= h - 60) continue;
      let vd = 0;
      let cnt = 0;
      for (let dy = -60; dy <= 60; dy += 10) {
        for (let dx = -60; dx <= 60; dx += 10) {
          if (dx * dx + dy * dy > 60 * 60) continue;
          vd += vesselDensity[(y + dy) * w + (x + dx)];
          cnt++;
        }
      }
      vd /= Math.max(1, cnt);
      if (vd < bestVd) {
        bestVd = vd;
        bestDir = ang;
      }
    }
    macula = {
      x: clamp(disc.x + Math.cos(bestDir) * R, 80, w - 80),
      y: clamp(disc.y + Math.sin(bestDir) * R, 80, h - 80),
      rx: discRd * 1.7,
      ry: discRd * 1.5,
    };
  }

  return {
    disc,
    macula,
    mmPerPx,
    gridRadiiMm: [0.5, 1.5, 3.0],
    detectedAt: now,
  };
}

/** 掩码盒式模糊（积分图，半径 r），输出 0..1 密度 */
function boxBlurMask(mask: Uint8Array, w: number, h: number, r: number): Float32Array {
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += mask[y * w + x];
      integral[(y + 1) * (w + 1) + (x + 1)] = integral[y * (w + 1) + (x + 1)] + rowSum;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      const sum =
        integral[(y1 + 1) * (w + 1) + (x1 + 1)] -
        integral[y0 * (w + 1) + (x1 + 1)] -
        integral[(y1 + 1) * (w + 1) + x0] +
        integral[y0 * (w + 1) + x0];
      const area = (y1 - y0 + 1) * (x1 - x0 + 1);
      out[y * w + x] = sum / area;
    }
  }
  return out;
}
