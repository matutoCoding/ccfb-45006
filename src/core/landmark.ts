/**
 * 视盘 / 黄斑自动定位与 ETDRS 风格标准分区。
 * 视盘：全景中最亮的近圆形大区域；黄斑：视盘颞侧固定间距处的暗区。
 */
import type { PanoGeometry, RasterImage, Vec3 } from './types.ts';
import { panoramaToV, vToPanorama } from './camera.ts';
import { gaussianBlurGray, toGray } from './raster.ts';
import { v3 } from './vector.ts';

export interface Landmarks {
  opticDisc: Vec3;
  macula: Vec3;
  /** 视盘直径（弧度），作为分区尺度 */
  discDiameterRad: number;
}

/** 亮区连通块打分找视盘 */
export function locateLandmarks(pano: RasterImage, geo: PanoGeometry): Landmarks {
  const gray = gaussianBlurGray(toGray(pano), 6);
  // 视盘：高亮度 + 局部最亮，用滑窗找最大平均亮度圆
  const pxPerRad = geo.width / (geo.thetaMax - geo.thetaMin);
  const discRadiusPx = Math.max(8, 3.1 * (Math.PI / 180) * pxPerRad);
  let bestX = pano.width / 2;
  let bestY = pano.height / 2;
  let bestScore = -Infinity;
  const step = 6;
  for (let cy = discRadiusPx; cy < pano.height - discRadiusPx; cy += step) {
    for (let cx = discRadiusPx; cx < pano.width - discRadiusPx; cx += step) {
      if (pano.data[(cy * pano.width + cx) * 4 + 3] < 10) continue;
      let sum = 0;
      let cnt = 0;
      for (let dy = -discRadiusPx; dy <= discRadiusPx; dy += 4) {
        for (let dx = -discRadiusPx; dx <= discRadiusPx; dx += 4) {
          if (dx * dx + dy * dy > discRadiusPx * discRadiusPx) continue;
          sum += gray.data[(cy + dy) * pano.width + (cx + dx)];
          cnt++;
        }
      }
      const score = cnt ? sum / cnt : -Infinity;
      if (score > bestScore) {
        bestScore = score;
        bestX = cx;
        bestY = cy;
      }
    }
  }
  const opticDisc = panoramaToV(bestX, bestY, geo);

  // 黄斑：沿视盘颞侧（theta 增大方向）约 2.5 个视盘直径，找局部最暗点
  const discDiameterRad = (2 * discRadiusPx) / pxPerRad;
  const targetDist = 2.5 * discDiameterRad;
  let macula: Vec3 = v3.normalize([
    opticDisc[0] + Math.cos(0) * targetDist,
    opticDisc[1],
    opticDisc[2],
  ]);
  const discP = vToPanorama(opticDisc, geo);
  let bestDark = Infinity;
  const searchRadiusPx = discRadiusPx * 3;
  for (let dy = -searchRadiusPx; dy <= searchRadiusPx; dy += 4) {
    for (let dx = -searchRadiusPx; dx <= searchRadiusPx; dx += 4) {
      const cx = discP.x + dx + targetDist * pxPerRad;
      const cy = discP.y + dy;
      if (cx < 2 || cy < 2 || cx >= pano.width - 2 || cy >= pano.height - 2) continue;
      if (pano.data[(cy | 0) * pano.width + (cx | 0) * 4 + 3] < 10) continue;
      const v = gray.data[(cy | 0) * pano.width + (cx | 0)];
      if (v < bestDark) {
        bestDark = v;
        macula = panoramaToV(cx, cy, geo);
      }
    }
  }
  return { opticDisc, macula, discDiameterRad };
}

export interface EtdrsZone {
  name: string;
  /** 内/外半径（倍视盘直径），0 表示圆心 */
  inner: number;
  outer: number;
  /** 象限角范围（弧度，基于视盘-黄斑轴），null 表示中心圆 */
  quadrant: [number, number] | null;
}

/** 以黄斑为中心的标准分区：中心圆 + 内外环各 4 象限 */
export function standardZones(): EtdrsZone[] {
  const zones: EtdrsZone[] = [{ name: '中心区', inner: 0, outer: 0.5, quadrant: null }];
  const rings: Array<[number, number, string]> = [
    [0.5, 1, '内环'],
    [1, 2, '外环'],
  ];
  const quads: Array<[number, number, string]> = [
    [0, Math.PI / 2, '颞上'],
    [Math.PI / 2, Math.PI, '鼻上'],
    [-Math.PI, -Math.PI / 2, '鼻下'],
    [-Math.PI / 2, 0, '颞下'],
  ];
  for (const [inner, outer, ringName] of rings) {
    for (const [q0, q1, qName] of quads) {
      zones.push({ name: `${ringName}·${qName}`, inner, outer, quadrant: [q0, q1] });
    }
  }
  return zones;
}

/** 判断球面点落在哪个分区（坐标以黄斑为中心、视盘方向为鼻侧基准） */
export function classifyZone(v: Vec3, landmarks: Landmarks): string {
  const { macula, opticDisc, discDiameterRad } = landmarks;
  const dist = v3.angle(v, macula) / discDiameterRad;
  if (dist <= 0.5) return '中心区';
  if (dist > 2) return '外围（不计分区）';
  // 鼻侧基准轴：opticDisc - macula 在 macula 切平面上的投影
  const nasal = v3.normalize(v3.sub(opticDisc, v3.scale(macula, v3.dot(opticDisc, macula))));
  const rel = v3.normalize(v3.sub(v, v3.scale(macula, v3.dot(v, macula))));
  let ang = Math.atan2(
    v3.dot(rel, v3.cross(macula, nasal)),
    v3.dot(rel, nasal),
  );
  const ring = dist <= 1 ? '内环' : '外环';
  const q = quadrantName(ang);
  return `${ring}·${q}`;
}

function quadrantName(ang: number): string {
  // ang=0 鼻侧，正向取上/颞方向（与 standardZones 约定一致）
  const a = ang;
  if (a >= 0 && a < Math.PI / 2) return '颞上';
  if (a >= Math.PI / 2) return '鼻上';
  if (a < -Math.PI / 2) return '鼻下';
  return '颞下';
}
