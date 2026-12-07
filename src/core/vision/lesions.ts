// 病灶自动检测（出血 / 渗出 / 微血管瘤）与跨照片去重聚类
// 检测在单张瓦片上进行，聚类在全景坐标系中完成 —— 同一病灶跨图只产生一个簇。

import { RgbaImage, connectedComponents, GrayImage, greenChannel, lumaChannel } from './image';
import { vesselnessEnhance } from './vessel';
import { Mat3, applyH, clamp } from '../math';
import type { LesionType, LesionCluster, TileObservation } from '../types';

export interface DetectedLesion {
  type: LesionType;
  x: number; // 瓦片坐标
  y: number;
  r: number;
  confidence: number;
  tileId: string;
}

interface ComponentInfo {
  x0: number; y0: number; x1: number; y1: number;
  area: number; cx: number; cy: number;
  major: number; minor: number; elong: number;
  meanR: number; meanG: number; meanB: number;
}

function componentStats(
  mask: Uint8Array,
  labels: Int32Array,
  count: number,
  w: number,
  h: number,
  img: RgbaImage,
): ComponentInfo[] {
  const boxes: ComponentInfo[] = [];
  const acc = new Map<number, {
    x0: number; y0: number; x1: number; y1: number; area: number;
    sx: number; sy: number; sr: number; sg: number; sb: number;
    sxx: number; syy: number; sxy: number;
  }>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const lab = labels[y * w + x];
      if (!lab) continue;
      let a = acc.get(lab);
      const i = (y * w + x) * 4;
      if (!a) {
        a = { x0: x, y0: y, x1: x, y1: y, area: 0, sx: 0, sy: 0, sr: 0, sg: 0, sb: 0, sxx: 0, syy: 0, sxy: 0 };
        acc.set(lab, a);
      }
      a.area++;
      a.sx += x;
      a.sy += y;
      if (x < a.x0) a.x0 = x;
      if (y < a.y0) a.y0 = y;
      if (x > a.x1) a.x1 = x;
      if (y > a.y1) a.y1 = y;
      a.sr += img.data[i];
      a.sg += img.data[i + 1];
      a.sb += img.data[i + 2];
      const cx0 = a.sx / a.area;
      const cy0 = a.sy / a.area;
      a.sxx += (x - cx0) * (x - cx0);
      a.syy += (y - cy0) * (y - cy0);
      a.sxy += (x - cx0) * (y - cy0);
    }
  }
  for (const a of acc.values()) {
    const cx = a.sx / a.area;
    const cy = a.sy / a.area;
    // 协方差特征值 -> 长短轴
    const vxx = a.sxx / a.area;
    const vyy = a.syy / a.area;
    const vxy = a.sxy / a.area;
    const disc = Math.sqrt(Math.max(0, (vxx - vyy) * (vxx - vyy) + 4 * vxy * vxy));
    const lMax = (vxx + vyy + disc) / 2;
    const lMin = Math.max(0.01, (vxx + vyy - disc) / 2);
    const major = 2 * Math.sqrt(lMax) * 1.6; // 等效轴长估计
    const minor = 2 * Math.sqrt(lMin) * 1.6;
    boxes.push({
      x0: a.x0, y0: a.y0, x1: a.x1, y1: a.y1,
      area: a.area, cx, cy,
      major, minor,
      elong: minor > 0.5 ? major / minor : 4,
      meanR: a.sr / a.area / 255,
      meanG: a.sg / a.area / 255,
      meanB: a.sb / a.area / 255,
    });
  }
  void mask;
  void count;
  return boxes;
}

/** 简单膨胀（用于把血管掩码扩边，避免血管残片误判） */
function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  let cur = mask;
  for (let k = 0; k < r; k++) {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!cur[y * w + x]) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx >= 0 && xx < w) out[yy * w + xx] = 1;
          }
        }
      }
    }
    cur = out;
  }
  return cur;
}

/** 在单张瓦片上检测三类病灶 */
export function detectLesionsInTile(img: RgbaImage, tileId: string): DetectedLesion[] {
  const w = img.width;
  const h = img.height;
  const green = greenChannel(img);
  const luma = lumaChannel(img);

  // 有效视场遮罩：生成瓦片有 alpha=0 圆外区；导入照片用亮度排除黑边
  const valid = new Uint8Array(w * h);
  let alphaAny = false;
  for (let p = 0; p < w * h; p++) if (img.data[p * 4 + 3] < 250) { alphaAny = true; break; }
  for (let p = 0; p < w * h; p++) {
    valid[p] = alphaAny ? (img.data[p * 4 + 3] > 128 ? 1 : 0) : (luma.data[p] > 0.12 ? 1 : 0);
  }

  // 血管掩码（用于从候选中剔除血管结构）
  const vn = vesselnessEnhance(green, [1.0, 1.8, 3.0]);
  let vMax = 0;
  for (let i = 0; i < vn.data.length; i++) vMax = Math.max(vMax, vn.data[i]);
  const vesselRaw = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) vesselRaw[i] = vn.data[i] > Math.max(0.18, vMax * 0.28) ? 1 : 0;
  const vesselMask = dilate(vesselRaw, w, h, 3);

  const dets: DetectedLesion[] = [];
  const centroidValid = (c: ComponentInfo): boolean => {
    const cx = Math.round(c.cx);
    const cy = Math.round(c.cy);
    return cx >= 0 && cy >= 0 && cx < w && cy < h && valid[cy * w + cx] === 1;
  };

  // ---------- 暗色病灶：出血 / 微血管瘤 ----------
  // 仅在有效视场像素上统计暗阈值（避免圆外黑区把百分位拉低）
  const validGreen: number[] = [];
  for (let p = 0; p < w * h; p++) if (valid[p]) validGreen.push(green.data[p]);
  validGreen.sort((a, b) => a - b);
  const darkThr = validGreen[Math.floor(validGreen.length * 0.16)] ?? 0.2; // 最暗 16%
  const darkMask = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    // 暗、在视场内、且不是血管核心区
    if (valid[p] && green.data[p] < darkThr && !vesselMask[p]) darkMask[p] = 1;
  }
  const darkCC = connectedComponents(darkMask, w, h, 8);
  const darkComps = componentStats(darkMask, darkCC.labels, darkCC.count, w, h, img);
  for (const c of darkComps) {
    if (!centroidValid(c)) continue;
    const rEq = Math.sqrt(c.area / Math.PI);
    if (c.area < 9) continue;
    const redDominant = c.meanR > c.meanG * 1.3 && c.meanR >= c.meanB * 0.85;
    if (rEq >= 4.6 && rEq <= 34 && c.elong < 3.4 && c.meanG < 0.28 && redDominant) {
      // 出血（团块或火焰状）；排除黄斑等超大暗区（rEq 远超 34）
      dets.push({
        type: 'hemorrhage',
        x: c.cx, y: c.cy,
        r: clamp(rEq * 1.2, 6, 26),
        confidence: clamp(0.55 + c.area / 500 + (c.elong < 2 ? 0.15 : 0), 0.4, 0.97),
        tileId,
      });
    } else if (rEq >= 1.8 && rEq <= 4.6 && c.elong < 2.2 && c.meanG < 0.24 && redDominant && c.area >= 10) {
      // 微血管瘤：极小暗红圆点
      dets.push({
        type: 'ma',
        x: c.cx, y: c.cy,
        r: clamp(rEq * 1.3, 2.2, 5.5),
        confidence: clamp(0.5 + c.area / 70 + (redDominant ? 0.2 : 0), 0.4, 0.95),
        tileId,
      });
    }
  }

  // ---------- 亮色病灶：渗出（黄白簇） ----------
  const brightMask = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    if (!valid[p]) continue;
    const r = img.data[p * 4] / 255;
    const g = img.data[p * 4 + 1] / 255;
    const b = img.data[p * 4 + 2] / 255;
    const yellowish = r - b > 0.18 && g - b > 0.08;
    if (luma.data[p] > 0.66 && yellowish && !vesselMask[p]) brightMask[p] = 1;
  }
  const brightCC = connectedComponents(brightMask, w, h, 8);
  const brightComps = componentStats(brightMask, brightCC.labels, brightCC.count, w, h, img);
  // 收集小亮点（渗出点），大组件视为视盘/其他高亮解剖
  const dots = brightComps.filter((c) => centroidValid(c) && c.area <= 1200 && c.x1 - c.x0 < 60 && c.y1 - c.y0 < 60);
  // 贪心聚类成渗出簇
  const used = new Array(dots.length).fill(false);
  for (let i = 0; i < dots.length; i++) {
    if (used[i]) continue;
    const seed = dots[i];
    const group: ComponentInfo[] = [seed];
    used[i] = true;
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < dots.length; j++) {
        if (used[j]) continue;
        const d = dots[j];
        // 与簇内任一点距离 < 20px 或与簇质心 < 22
        let near = false;
        for (const g of group) {
          if (Math.hypot(d.cx - g.cx, d.cy - g.cy) < 17) {
            near = true;
            break;
          }
        }
        const gcx = group.reduce((a, g) => a + g.cx, 0) / group.length;
        const gcy = group.reduce((a, g) => a + g.cy, 0) / group.length;
        if (!near && Math.hypot(d.cx - gcx, d.cy - gcy) < 22) near = true;
        if (near) {
          group.push(d);
          used[j] = true;
          changed = true;
        }
      }
    }
    const totalArea = group.reduce((a, g) => a + g.area, 0);
    const cx = group.reduce((a, g) => a + g.cx * g.area, 0) / totalArea;
    const cy = group.reduce((a, g) => a + g.cy * g.area, 0) / totalArea;
    const spread = Math.max(...group.map((g) => Math.hypot(g.cx - cx, g.cy - cy)));
    const maxR = Math.max(...group.map((g) => Math.sqrt(g.area / Math.PI)));
    // 单个较大亮斑或多个小点成簇才算渗出
    if (group.length >= 2 || totalArea >= 24 || maxR >= 3.2) {
      dets.push({
        type: 'exudate',
        x: cx, y: cy,
        r: clamp(Math.max(maxR * 1.4, spread + 4), 5, 26),
        confidence: clamp(0.5 + group.length * 0.08 + totalArea / 500, 0.45, 0.97),
        tileId,
      });
    }
  }

  return dets;
}

/**
 * 跨瓦片聚类去重：把所有瓦片检测映射到全景坐标，按类型+距离聚类。
 * 同一物理病灶在多张照片中的检测合并为一个 LesionCluster。
 */
export function clusterDetections(
  detections: DetectedLesion[],
  transforms: Record<string, Mat3>,
  tolPx?: Partial<Record<LesionType, number>>,
): LesionCluster[] {
  const tol: Record<LesionType, number> = {
    hemorrhage: tolPx?.hemorrhage ?? 26,
    exudate: tolPx?.exudate ?? 24,
    ma: tolPx?.ma ?? 15,
  };
  const mapped = detections.map((d) => {
    const H = transforms[d.tileId];
    const [x, y] = H ? applyH(H, d.x, d.y) : [d.x, d.y];
    return { ...d, mx: x, my: y };
  });
  const clusters: LesionCluster[] = [];
  const used = new Array(mapped.length).fill(false);
  // 按置信度排序，高置信优先成簇
  const order = mapped.map((_, i) => i).sort((a, b) => mapped[b].confidence - mapped[a].confidence);
  for (const idx of order) {
    if (used[idx]) continue;
    const seed = mapped[idx];
    if (!transforms[seed.tileId]) continue;
    const members = [seed];
    used[idx] = true;
    let changed = true;
    while (changed) {
      changed = false;
      const cx = members.reduce((a, m) => a + m.mx * m.confidence, 0) / members.reduce((a, m) => a + m.confidence, 0);
      const cy = members.reduce((a, m) => a + m.my * m.confidence, 0) / members.reduce((a, m) => a + m.confidence, 0);
      for (let j = 0; j < mapped.length; j++) {
        if (used[j]) continue;
        const d = mapped[j];
        if (d.type !== seed.type) continue;
        const t = tol[d.type];
        // 与簇质心或任一成员足够近
        const nearCentroid = Math.hypot(d.mx - cx, d.my - cy) < t;
        const nearMember = members.some((m) => Math.hypot(d.mx - m.mx, d.my - m.my) < t * 0.8);
        if (nearCentroid || nearMember) {
          members.push(d);
          used[j] = true;
          changed = true;
        }
      }
    }
    const wsum = members.reduce((a, m) => a + m.confidence, 0);
    const x = members.reduce((a, m) => a + m.mx * m.confidence, 0) / wsum;
    const y = members.reduce((a, m) => a + m.my * m.confidence, 0) / wsum;
    const r = Math.max(...members.map((m) => m.r));
    const observations: TileObservation[] = members.map((m) => ({
      tileId: m.tileId,
      x: m.x,
      y: m.y,
    }));
    clusters.push({
      id: `clus_${seed.type}_${clusters.length + 1}`,
      examId: '',
      type: seed.type,
      x, y, r,
      observations,
      confidence: wsum / members.length,
    });
  }
  // 二次合并：同一病灶可能被碎裂检测成多个簇（或相邻 tile 的边界检测偏移），
  // 将同类型、中心足够近的簇按置信度加权合并，保证“一个病灶 = 一个簇”。
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const a = clusters[i];
        const b = clusters[j];
        if (a.type !== b.type) continue;
        const thresh = Math.max(tol[a.type] * 2.2, a.type === 'ma' ? 30 : 52);
        if (Math.hypot(a.x - b.x, a.y - b.y) >= thresh) continue;
        const wa = a.confidence * Math.max(1, a.observations.length);
        const wb = b.confidence * Math.max(1, b.observations.length);
        const wsum = wa + wb;
        a.x = (a.x * wa + b.x * wb) / wsum;
        a.y = (a.y * wa + b.y * wb) / wsum;
        a.r = Math.max(a.r, b.r);
        a.confidence = (a.confidence * wa + b.confidence * wb) / wsum;
        a.observations.push(...b.observations);
        clusters.splice(j, 1);
        merged = true;
        break outer;
      }
    }
  }
  // 按类型、位置排序
  clusters.sort((a, b) => a.type.localeCompare(b.type) || a.y - b.y || a.x - b.x);
  return clusters;
}

/** 便捷：对一组瓦片执行检测+聚类 */
export function detectAndClusterTiles(
  tiles: Array<{ id: string; image: RgbaImage }>,
  transforms: Record<string, Mat3>,
): { detections: DetectedLesion[]; clusters: LesionCluster[] } {
  const detections: DetectedLesion[] = [];
  for (const t of tiles) {
    detections.push(...detectLesionsInTile(t.image, t.id));
  }
  const clusters = clusterDetections(detections, transforms);
  return { detections, clusters };
}

export type { GrayImage };
