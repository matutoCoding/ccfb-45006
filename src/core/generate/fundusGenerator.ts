// 程序化眼底数据生成器（纯 CPU，无 DOM 依赖）
//
// 设计：
//  - 全局视网膜场景定义在规范球面切平面 G 画布上（gnomonic 投影，原点=黄斑中心）
//  - 每个 45° 视场瓦片由独立相机姿态（yaw/pitch/roll + 焦距）对同一球面做
//    gnomonic 采样得到，因此瓦片间的精确映射是单应矩阵（H_gt），作为拼接精度真值
//  - 血管树从视盘递归分叉生长，所有分叉点 / 中心线采样点均有全局坐标真值
//  - 一个病人两次检查：同一血管树与解剖结构，病灶有持续 / 新增 / 消退三种演化

import {
  RgbaImage,
  createRgba,
  sampleRgba,
} from '../vision/image';
import { Mat3, fitHomography, mulberry32, clamp } from '../math';
import type { EyeSide, LesionType, SphericalPose, TileGroundTruth } from '../types';

export const TILE_SIZE = 900;
export const TILE_HALF = TILE_SIZE / 2;
/** 45° 视场（半角 22.5°）对应的针孔焦距（像素） */
export const FOCAL = TILE_HALF / Math.tan(Math.PI / 8);
export const G_SIZE = 2600;
export const G_CENTER = G_SIZE / 2;

export const DISC = { x: G_CENTER - 430, y: G_CENTER + 34, rx: 86, ry: 74 };
export const MACULA = { x: G_CENTER, y: G_CENTER, rx: 130, ry: 108 };
/** 黄斑无血管区半径（生长血管时避让） */
const MACULA_AVASCULAR = 168;

// ---------------------------------------------------------------- 投影数学

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function normalize3(v: Vec3): Vec3 {
  const n = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / n, y: v.y / n, z: v.z / n };
}

function rotateAroundAxis(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = v.x * axis.x + v.y * axis.y + v.z * axis.z;
  const cross: Vec3 = {
    x: axis.y * v.z - axis.z * v.y,
    y: axis.z * v.x - axis.x * v.z,
    z: axis.x * v.y - axis.y * v.x,
  };
  return {
    x: v.x * c + cross.x * s + axis.x * dot * (1 - c),
    y: v.y * c + cross.y * s + axis.y * dot * (1 - c),
    z: v.z * c + cross.z * s + axis.z * dot * (1 - c),
  };
}

/** 规范 G 画布坐标 -> 球面射线（规范相机：中心凝视黄斑，y 向下为图像坐标） */
export function rayFromG(gx: number, gy: number): Vec3 {
  return normalize3({
    x: (gx - G_CENTER) / FOCAL,
    y: -(gy - G_CENTER) / FOCAL,
    z: 1,
  });
}

/** 球面射线 -> 规范 G 画布坐标 */
export function gFromRay(d: Vec3): [number, number] {
  return [G_CENTER + (FOCAL * d.x) / d.z, G_CENTER - (FOCAL * d.y) / d.z];
}

/** 由凝视点（G 坐标）求相机 yaw/pitch（弧度） */
export function poseFromGaze(gazeG: [number, number], roll: number, rng: () => number): SphericalPose {
  const d = rayFromG(gazeG[0], gazeG[1]);
  const pitch = Math.asin(clamp(d.y, -1, 1));
  const yaw = Math.atan2(d.x, d.z);
  return { yaw, pitch, roll: roll ?? (rng() - 0.5) * 0.16, f: FOCAL };
}

export interface CameraBasis {
  r: Vec3;
  u: Vec3;
  c: Vec3;
}

/** 相机姿态 -> 世界基轴（r 右、u 上、c 前） */
export function cameraBasis(pose: SphericalPose): CameraBasis {
  const { yaw, pitch, roll } = pose;
  const cYaw: Vec3 = { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };
  const rYaw: Vec3 = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
  // pitch 正角表示向上看；Rodrigues 绕 r 正向会向下，故取 -pitch
  const c = normalize3(rotateAroundAxis(cYaw, rYaw, -pitch));
  const uPitch = normalize3(rotateAroundAxis({ x: 0, y: 1, z: 0 }, rYaw, -pitch));
  const r = normalize3(rotateAroundAxis(rYaw, c, roll));
  const u = normalize3(rotateAroundAxis(uPitch, c, roll));
  return { r, u, c };
}

/** 瓦片像素坐标（左上原点）-> G 画布坐标 */
export function tileToG(pose: SphericalPose, px: number, py: number): [number, number] {
  const { r, u, c } = cameraBasis(pose);
  const xr = (px - TILE_HALF) / pose.f;
  const yu = -(py - TILE_HALF) / pose.f;
  const d = normalize3({
    x: r.x * xr + u.x * yu + c.x,
    y: r.y * xr + u.y * yu + c.y,
    z: r.z * xr + u.z * yu + c.z,
  });
  return gFromRay(d);
}

/** G 画布坐标 -> 瓦片像素坐标；射线在相机后方返回 null */
export function gToTile(pose: SphericalPose, gx: number, gy: number): [number, number] | null {
  const d = rayFromG(gx, gy);
  const { r, u, c } = cameraBasis(pose);
  const z = d.x * c.x + d.y * c.y + d.z * c.z;
  if (z <= 0.05) return null;
  const x = d.x * r.x + d.y * r.y + d.z * r.z;
  const y = d.x * u.x + d.y * u.y + d.z * u.z;
  return [TILE_HALF + (pose.f * x) / z, TILE_HALF - (pose.f * y) / z];
}

/** 由投影网格拟合瓦片 -> G 的精确单应真值 */
export function groundTruthHomography(pose: SphericalPose): Mat3 {
  const src: Array<[number, number]> = [];
  const dst: Array<[number, number]> = [];
  const N = 12;
  for (let iy = 0; iy <= N; iy++) {
    for (let ix = 0; ix <= N; ix++) {
      const px = (ix / N) * TILE_SIZE;
      const py = (iy / N) * TILE_SIZE;
      src.push([px, py]);
      dst.push(tileToG(pose, px, py));
    }
  }
  return fitHomography(src, dst)!;
}

// ---------------------------------------------------------------- 血管树

export interface VesselSeg {
  id: number;
  pts: Array<[number, number]>;
  r0: number;
  r1: number;
}

export interface Bifurcation {
  id: string;
  x: number;
  y: number;
  depth: number;
}

export interface VesselTreeData {
  segs: VesselSeg[];
  bifs: Bifurcation[];
}

function dist2(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

function buildVesselTree(seed: number): VesselTreeData {
  const rng = mulberry32(seed);
  const segs: VesselSeg[] = [];
  const bifs: Bifurcation[] = [];
  let segId = 0;
  let bifId = 0;

  const steerAwayFromMacula = (x: number, y: number, dir: number): number => {
    const dm = dist2(x, y, MACULA.x, MACULA.y);
    if (dm < MACULA_AVASCULAR + 60) {
      const away = Math.atan2(y - MACULA.y, x - MACULA.x);
      // 将方向朝远离黄斑方向偏转
      let diff = away - dir;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      return dir + clamp(diff, -0.9, 0.9) * 0.8;
    }
    return dir;
  };

  const grow = (
    sx: number,
    sy: number,
    dir: number,
    width: number,
    depth: number,
  ): void => {
    const len = (150 + rng() * 90) * Math.pow(0.78, depth) + 40;
    let d = steerAwayFromMacula(sx, sy, dir);
    // 边界避让
    const ex0 = sx + Math.cos(d) * len;
    const ey0 = sy + Math.sin(d) * len;
    if (ex0 < 80 || ex0 > G_SIZE - 80 || ey0 < 80 || ey0 > G_SIZE - 80) {
      d = Math.atan2(G_CENTER - sy, G_CENTER - sx) + (rng() - 0.5) * 0.8;
    }
    const ex = sx + Math.cos(d) * len;
    const ey = sy + Math.sin(d) * len;
    const bend = (rng() - 0.5) * len * 0.4;
    const mx = (sx + ex) / 2 + Math.cos(d + Math.PI / 2) * bend;
    const my = (sy + ey) / 2 + Math.sin(d + Math.PI / 2) * bend;
    // 二次贝塞尔采样
    const steps = 10;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - t;
      pts.push([
        u * u * sx + 2 * u * t * mx + t * t * ex,
        u * u * sy + 2 * u * t * my + t * t * ey,
      ]);
    }
    const r1 = Math.max(1.1, width * (0.68 + rng() * 0.1));
    segs.push({ id: segId++, pts, r0: width, r1 });

    const endD = Math.atan2(ey - my, ex - mx);
    const canBranch = depth < 5 && r1 > 2.0;
    if (canBranch) {
      const bif: Bifurcation = { id: `B${String(bifId++).padStart(3, '0')}`, x: ex, y: ey, depth };
      bifs.push(bif);
      const childCount = rng() < 0.18 ? 3 : 2;
      for (let c = 0; c < childCount; c++) {
        const spread = 0.28 + rng() * 0.32;
        const side = c === 0 ? -1 : c === 1 ? 1 : (rng() < 0.5 ? -1 : 1);
        let cd = endD + side * spread * (childCount === 3 ? 1.15 : 1) + (rng() - 0.5) * 0.18;
        cd = steerAwayFromMacula(ex, ey, cd);
        grow(ex, ey, cd, r1 * (0.82 + rng() * 0.12), depth + 1);
      }
    }
  };

  // 8 条主干从视盘发出（角度覆盖全周，黄斑方向留白）
  const rootAngles = [-2.7, -2.15, -1.55, -0.95, 0.42, 0.95, 1.6, 2.35];
  rootAngles.forEach((a, i) => {
    const rr = DISC.rx * 0.35;
    const sx = DISC.x + Math.cos(a) * rr;
    const sy = DISC.y + Math.sin(a) * rr;
    grow(sx, sy, a + (rng() - 0.5) * 0.2, 9.5 + rng() * 3.5, 0);
    void i;
  });
  return { segs, bifs };
}

// ---------------------------------------------------------------- 场景绘制

function paintBackground(img: RgbaImage, rng: () => number): void {
  const { width: w, height: h, data } = img;
  const p1 = rng() * 6.28;
  const p2 = rng() * 6.28;
  const p3 = rng() * 6.28;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x - G_CENTER) / 1350;
      const dy = (y - G_CENTER) / 1350;
      const r = Math.hypot(dx, dy);
      const t = clamp(r / 1.15, 0, 1);
      // 橙红眼底底色，中心偏亮
      let rr = 224 + (166 - 224) * t;
      let gg = 122 + (68 - 122) * t;
      let bb = 62 + (36 - 62) * t;
      // 大块斑驳
      const mott =
        7 * Math.sin(x * 0.0061 + p1) * Math.sin(y * 0.0073 + p2) +
        5 * Math.sin((x + y) * 0.0032 + p3) +
        3 * Math.sin(x * 0.021 + p2) * Math.cos(y * 0.017 + p1);
      rr += mott;
      gg += mott * 0.7;
      bb += mott * 0.4;
      // 细颗粒
      const grain = (rng() - 0.5) * 7;
      const i = (y * w + x) * 4;
      data[i] = clamp(rr + grain, 0, 255);
      data[i + 1] = clamp(gg + grain * 0.8, 0, 255);
      data[i + 2] = clamp(bb + grain * 0.5, 0, 255);
      data[i + 3] = 255;
    }
  }
}

/** 在椭圆内做径向渐变填充（软边） */
function paintEllipse(
  img: RgbaImage,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angle: number,
  colorAt: (t: number) => [number, number, number],
  edgeSoft = 0.18,
): void {
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const x0 = Math.floor(cx - Math.max(rx, ry) * 1.2);
  const x1 = Math.ceil(cx + Math.max(rx, ry) * 1.2);
  const y0 = Math.floor(cy - Math.max(rx, ry) * 1.2);
  const y1 = Math.ceil(cy + Math.max(rx, ry) * 1.2);
  const d = img.data;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const lx = dx * cosA + dy * sinA;
      const ly = -dx * sinA + dy * cosA;
      const rn = Math.hypot(lx / rx, ly / ry);
      if (rn > 1 + edgeSoft) continue;
      const alpha = 1 - clamp((rn - (1 - edgeSoft)) / edgeSoft, 0, 1);
      const t = clamp(rn, 0, 1);
      const [cr, cg, cb] = colorAt(t);
      const i = (y * img.width + x) * 4;
      d[i] = d[i] * (1 - alpha) + cr * alpha;
      d[i + 1] = d[i + 1] * (1 - alpha) + cg * alpha;
      d[i + 2] = d[i + 2] * (1 - alpha) + cb * alpha;
    }
  }
}

function paintAnatomy(img: RgbaImage, rng: () => number): void {
  // 黄斑区：偏暗的无血管椭圆
  paintEllipse(
    img,
    MACULA.x,
    MACULA.y,
    MACULA.rx,
    MACULA.ry,
    -0.12,
    (t) => {
      // 中心暗红 -> 边缘融入底色
      const k = Math.pow(1 - t, 1.6);
      return [196 - 62 * k, 96 - 40 * k, 58 - 22 * k];
    },
    0.22,
  );
  // 中心凹
  paintEllipse(img, MACULA.x, MACULA.y, 17, 15, 0, () => [118, 40, 36], 0.5);
  // 视盘：淡橙黄椭圆，中央生理杯更亮
  paintEllipse(
    img,
    DISC.x,
    DISC.y,
    DISC.rx,
    DISC.ry,
    0.08,
    (t) => {
      const k = 1 - t;
      return [226 + 18 * k, 182 + 34 * k, 138 + 44 * k];
    },
    0.14,
  );
  paintEllipse(
    img,
    DISC.x + 6,
    DISC.y - 4,
    DISC.rx * 0.42,
    DISC.ry * 0.4,
    0.08,
    () => [248, 232, 202],
    0.35,
  );
  // 视盘边缘轻微环晕
  void rng;
}

/** 绘制血管树（胶囊线段 + 抗锯齿覆盖） */
function paintVessels(img: RgbaImage, tree: VesselTreeData): void {
  const d = img.data;
  const w = img.width;
  const h = img.height;
  for (const seg of tree.segs) {
    for (let i = 0; i < seg.pts.length - 1; i++) {
      const [ax, ay] = seg.pts[i];
      const [bx, by] = seg.pts[i + 1];
      const t0 = i / (seg.pts.length - 1);
      const t1 = (i + 1) / (seg.pts.length - 1);
      const rA = seg.r0 + (seg.r1 - seg.r0) * t0;
      const rB = seg.r0 + (seg.r1 - seg.r0) * t1;
      const rMax = Math.max(rA, rB) + 1.2;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - rMax));
      const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + rMax));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - rMax));
      const y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + rMax));
      const vx = bx - ax;
      const vy = by - ay;
      const len2 = vx * vx + vy * vy || 1;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          let tt = ((px - ax) * vx + (py - ay) * vy) / len2;
          tt = clamp(tt, 0, 1);
          const qx = ax + vx * tt;
          const qy = ay + vy * tt;
          const dist = Math.hypot(px - qx, py - qy);
          const rr = rA + (rB - rA) * tt;
          // 抗锯齿覆盖
          const cov = clamp((rr + 0.75 - dist) / 1.5, 0, 1);
          if (cov <= 0.01) continue;
          // 血管颜色：深红，随半径略亮（中心线反光）
          const centerFactor = clamp(1 - dist / Math.max(rr, 0.1), 0, 1);
          const vr = 104 + 26 * centerFactor + (rr > 5 ? 8 : 0);
          const vg = 24 + 12 * centerFactor;
          const vb = 30 + 10 * centerFactor;
          const idx = (y * w + x) * 4;
          d[idx] = d[idx] * (1 - cov) + vr * cov;
          d[idx + 1] = d[idx + 1] * (1 - cov) + vg * cov;
          d[idx + 2] = d[idx + 2] * (1 - cov) + vb * cov;
        }
      }
    }
  }
}

// ---------------------------------------------------------------- 病灶真值

export interface GenLesion {
  id: string;
  type: LesionType;
  x: number;
  y: number;
  r: number;
  shape: 'blob' | 'flame' | 'dot' | 'cluster';
  angle: number;
  seed: number;
}

/** 生成两期病灶集合（共享持久病灶） */
export function buildLesionSets(seed: number, ringAngles: number[]): {
  t0: GenLesion[];
  t1: GenLesion[];
  resolvedIds: string[];
  newIds: string[];
} {
  const rng = mulberry32(seed);
  const t0: GenLesion[] = [];
  let n = 0;
  const add = (type: LesionType, x: number, y: number, r: number, shape: GenLesion['shape'], angle = 0): GenLesion => {
    const l: GenLesion = {
      id: `L${String(++n).padStart(2, '0')}`,
      type,
      x,
      y,
      r,
      shape,
      angle,
      seed: Math.floor(rng() * 1e9),
    };
    t0.push(l);
    return l;
  };

  // 7 个位于中心瓦片与环瓦片重叠带的病灶（保证跨图可见、跨图去重可验证）
  const cycle: LesionType[] = ['hemorrhage', 'exudate', 'ma', 'hemorrhage', 'exudate', 'ma', 'hemorrhage'];
  ringAngles.forEach((theta, k) => {
    const rc = 330 + rng() * 115;
    const x = G_CENTER + Math.cos(theta) * rc;
    const y = G_CENTER + Math.sin(theta) * rc;
    const type = cycle[k % cycle.length];
    if (type === 'hemorrhage') {
      add('hemorrhage', x, y, 9 + rng() * 12, rng() < 0.4 ? 'flame' : 'blob', theta + Math.PI / 2 + (rng() - 0.5));
    } else if (type === 'exudate') {
      add('exudate', x, y, 12 + rng() * 8, 'cluster');
    } else {
      add('ma', x, y, 3.2 + rng() * 1.6, 'dot');
    }
  });

  // 散在病灶
  for (let i = 0; i < 15; i++) {
    const a = rng() * Math.PI * 2;
    const rc = 120 + rng() * 720;
    const x = clamp(G_CENTER + Math.cos(a) * rc, 120, G_SIZE - 120);
    const y = clamp(G_CENTER + Math.sin(a) * rc, 120, G_SIZE - 120);
    const roll = rng();
    if (roll < 0.4) {
      add('hemorrhage', x, y, 7 + rng() * 14, rng() < 0.35 ? 'flame' : 'blob', rng() * Math.PI);
    } else if (roll < 0.72) {
      add('exudate', x, y, 9 + rng() * 10, 'cluster');
    } else {
      add('ma', x, y, 2.8 + rng() * 2.2, 'dot');
    }
  }
  // 视盘周围几个病灶
  for (let i = 0; i < 3; i++) {
    const a = rng() * Math.PI * 2;
    const rr = DISC.rx + 30 + rng() * 90;
    const x = DISC.x + Math.cos(a) * rr;
    const y = DISC.y + Math.sin(a) * rr;
    if (i === 0) add('hemorrhage', x, y, 10 + rng() * 8, 'blob');
    else if (i === 1) add('exudate', x, y, 8 + rng() * 6, 'cluster');
    else add('ma', x, y, 3 + rng() * 1.5, 'dot');
  }

  // T1：4 个消退（优先重叠带病灶），其余持续（大小略有变化），新增 5 个
  const resolvedIds = ['L02', 'L05', 'L11', 'L19'].filter((id) => t0.some((l) => l.id === id));
  const rng1 = mulberry32(seed + 777);
  const t1: GenLesion[] = t0
    .filter((l) => !resolvedIds.includes(l.id))
    .map((l) => ({ ...l, r: l.r * (0.82 + rng1() * 0.42), seed: Math.floor(rng1() * 1e9) }));
  const newIds: string[] = [];
  for (let i = 0; i < 5; i++) {
    const a = rng1() * Math.PI * 2;
    const rc = 300 + rng1() * 520;
    const x = clamp(G_CENTER + Math.cos(a) * rc, 120, G_SIZE - 120);
    const y = clamp(G_CENTER + Math.sin(a) * rc, 120, G_SIZE - 120);
    const type: LesionType = i % 3 === 0 ? 'hemorrhage' : i % 3 === 1 ? 'exudate' : 'ma';
    const id = `N${String(i + 1).padStart(2, '0')}`;
    newIds.push(id);
    t1.push({
      id,
      type,
      x,
      y,
      r: type === 'ma' ? 3.2 + rng1() * 1.8 : type === 'exudate' ? 10 + rng1() * 8 : 8 + rng1() * 12,
      shape: type === 'exudate' ? 'cluster' : type === 'ma' ? 'dot' : rng1() < 0.4 ? 'flame' : 'blob',
      angle: rng1() * Math.PI,
      seed: Math.floor(rng1() * 1e9),
    });
  }
  return { t0, t1, resolvedIds, newIds };
}

function paintLesionBlob(img: RgbaImage, l: GenLesion, rng: () => number): void {
  const d = img.data;
  const paintDot = (cx: number, cy: number, r: number, color: [number, number, number], soft: number, alphaMax: number) => {
    const x0 = Math.max(0, Math.floor(cx - r - 2));
    const x1 = Math.min(img.width - 1, Math.ceil(cx + r + 2));
    const y0 = Math.max(0, Math.floor(cy - r - 2));
    const y1 = Math.min(img.height - 1, Math.ceil(cy + r + 2));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const cov = clamp((r + soft - dist) / (soft * 2 || 1), 0, 1) * alphaMax;
        if (cov <= 0.01) continue;
        const i = (y * img.width + x) * 4;
        d[i] = d[i] * (1 - cov) + color[0] * cov;
        d[i + 1] = d[i + 1] * (1 - cov) + color[1] * cov;
        d[i + 2] = d[i + 2] * (1 - cov) + color[2] * cov;
      }
    }
  };

  if (l.type === 'hemorrhage') {
    const base: [number, number, number] = [88 + rng() * 20, 18 + rng() * 10, 24 + rng() * 8];
    if (l.shape === 'flame') {
      // 沿血管方向的火焰状：胶囊
      const len = l.r * 2.4;
      const dx = Math.cos(l.angle);
      const dy = Math.sin(l.angle);
      paintDot(l.x - dx * len * 0.5, l.y - dy * len * 0.5, l.r * 0.75, base, 1.6, 0.95);
      paintDot(l.x + dx * len * 0.5, l.y + dy * len * 0.5, l.r * 0.75, base, 1.6, 0.95);
      paintDot(l.x, l.y, l.r, base, 1.8, 0.98);
    } else {
      // 不规则团块：3-5 个重叠圆
      const parts = 3 + Math.floor(rng() * 3);
      for (let p = 0; p < parts; p++) {
        const a = rng() * Math.PI * 2;
        const rr = rng() * l.r * 0.55;
        paintDot(l.x + Math.cos(a) * rr, l.y + Math.sin(a) * rr, l.r * (0.55 + rng() * 0.45), base, 1.8, 0.95);
      }
      paintDot(l.x, l.y, l.r * 0.8, [70, 14, 20], 1.5, 0.9);
    }
  } else if (l.type === 'exudate') {
    // 黄白色硬性渗出簇：多个亮小点
    const dots = 5 + Math.floor(rng() * 6);
    for (let p = 0; p < dots; p++) {
      const a = rng() * Math.PI * 2;
      const rr = rng() * l.r;
      const dr = 1.6 + rng() * 3.4;
      const col: [number, number, number] = rng() < 0.5 ? [246, 228, 168] : [238, 214, 140];
      paintDot(l.x + Math.cos(a) * rr, l.y + Math.sin(a) * rr, dr, col, 0.9, 0.95);
    }
    paintDot(l.x, l.y, l.r * 0.5, [250, 238, 196], 1.2, 0.5);
  } else {
    // 微血管瘤：极小暗红圆点
    paintDot(l.x, l.y, l.r, [118 + rng() * 20, 22, 30], 0.8, 0.98);
    paintDot(l.x - l.r * 0.25, l.y - l.r * 0.25, l.r * 0.35, [160, 52, 58], 0.5, 0.8);
  }
}

function renderSceneWithLesions(base: RgbaImage, lesions: GenLesion[], seed: number): RgbaImage {
  const scene = createRgba(G_SIZE, G_SIZE);
  scene.data.set(base.data);
  for (const l of lesions) {
    paintLesionBlob(scene, l, mulberry32(l.seed ^ seed));
  }
  return scene;
}

// ---------------------------------------------------------------- 瓦片渲染

export interface GeneratedTile {
  id: string;
  name: string;
  width: number;
  height: number;
  image: RgbaImage;
  gt: TileGroundTruth;
}

export interface GeneratedExam {
  id: string;
  date: string;
  eye: EyeSide;
  camera: string;
  tiles: GeneratedTile[];
  lesions: GenLesion[];
  ringAngles: number[];
}

export interface DemoDataset {
  patientId: string;
  patientName: string;
  tree: VesselTreeData;
  baseScene: RgbaImage;
  exams: GeneratedExam[]; // [T0, T1]
  lesionsT0: GenLesion[];
  lesionsT1: GenLesion[];
  resolvedIds: string[];
  newIds: string[];
}

/** 对瓦片做后处理：色调增益、暗角、噪声、轻微模糊 */
function gradeTile(img: RgbaImage, seed: number): void {
  const rng = mulberry32(seed);
  const gR = 0.94 + rng() * 0.12;
  const gG = 0.95 + rng() * 0.1;
  const gB = 0.93 + rng() * 0.12;
  const off = (rng() - 0.5) * 10;
  const noiseStd = 2.5 + rng() * 2.5;
  const d = img.data;
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const i = (y * TILE_SIZE + x) * 4;
      if (d[i + 3] === 0) continue;
      const dx = x - TILE_HALF;
      const dy = y - TILE_HALF;
      const rn = Math.hypot(dx, dy) / TILE_HALF;
      const vig = 1 - 0.13 * rn * rn;
      // Box-Muller 近似高斯噪声
      const n1 = (rng() + rng() + rng() - 1.5) / 1.5;
      const noise = n1 * noiseStd;
      d[i] = clamp(d[i] * gR * vig + off + noise, 0, 255);
      d[i + 1] = clamp(d[i + 1] * gG * vig + off * 0.7 + noise, 0, 255);
      d[i + 2] = clamp(d[i + 2] * gB * vig + off * 0.5 + noise, 0, 255);
    }
  }
  // 轻微 3x3 模糊（模拟相机光学，同时让亚像素配准更稳定）
  const blurred = new Uint8ClampedArray(d);
  for (let y = 1; y < TILE_SIZE - 1; y++) {
    for (let x = 1; x < TILE_SIZE - 1; x++) {
      const i = (y * TILE_SIZE + x) * 4;
      if (d[i + 3] === 0) continue;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const j = ((y + dy) * TILE_SIZE + (x + dx)) * 4 + c;
            sum += blurred[j];
          }
        }
        d[i + c] = sum / 9;
      }
    }
  }
}

function renderTileFromScene(
  scene: RgbaImage,
  pose: SphericalPose,
  tileId: string,
  name: string,
  gradeSeed: number,
  tree: VesselTreeData,
  lesions: GenLesion[],
): GeneratedTile {
  const img = createRgba(TILE_SIZE, TILE_SIZE);
  const d = img.data;
  for (let py = 0; py < TILE_SIZE; py++) {
    for (let px = 0; px < TILE_SIZE; px++) {
      const rPix = Math.hypot(px - TILE_HALF + 0.5, py - TILE_HALF + 0.5);
      const i = (py * TILE_SIZE + px) * 4;
      if (rPix > TILE_HALF - 0.5) {
        d[i + 3] = 0;
        continue;
      }
      const [gx, gy] = tileToG(pose, px + 0.5, py + 0.5);
      const s = sampleRgba(scene, gx, gy);
      if (s) {
        d[i] = s[0];
        d[i + 1] = s[1];
        d[i + 2] = s[2];
        d[i + 3] = 255;
      } else {
        d[i] = 40;
        d[i + 1] = 20;
        d[i + 2] = 12;
        d[i + 3] = 255;
      }
    }
  }
  gradeTile(img, gradeSeed);

  const H = groundTruthHomography(pose);
  const [cgx, cgy] = tileToG(pose, TILE_HALF, TILE_HALF);
  const visibleBifs: string[] = [];
  for (const b of tree.bifs) {
    const t = gToTile(pose, b.x, b.y);
    if (t && Math.hypot(t[0] - TILE_HALF, t[1] - TILE_HALF) < TILE_HALF - 24) {
      visibleBifs.push(b.id);
    }
  }
  const visibleLesions: string[] = [];
  for (const l of lesions) {
    const t = gToTile(pose, l.x, l.y);
    if (t && Math.hypot(t[0] - TILE_HALF, t[1] - TILE_HALF) < TILE_HALF - 10) {
      visibleLesions.push(l.id);
    }
  }
  const gt: TileGroundTruth = {
    H,
    pose,
    centerG: [cgx, cgy],
    visibleBifurcations: visibleBifs,
    visibleLesions,
  };
  return { id: tileId, name, width: TILE_SIZE, height: TILE_SIZE, image: img, gt };
}

/** 构建完整演示数据集：一个病人、两次检查、每次 8 张瓦片 */
export function buildDemoDataset(baseSeed = 20261208): DemoDataset {
  const tree = buildVesselTree(baseSeed ^ 0x9e3779b9);
  const bgRng = mulberry32(baseSeed ^ 0x1234567);
  const baseScene = createRgba(G_SIZE, G_SIZE);
  paintBackground(baseScene, bgRng);
  paintAnatomy(baseScene, bgRng);
  paintVessels(baseScene, tree);

  // 检查 1 的环方位角（7 环 + 中心 = 8 张）
  const ringAngles0: number[] = [];
  for (let k = 0; k < 7; k++) ringAngles0.push((k / 7) * Math.PI * 2 + 0.35);
  const { t0, t1, resolvedIds, newIds } = buildLesionSets(baseSeed ^ 0xabcdef, ringAngles0);

  const scene0 = renderSceneWithLesions(baseScene, t0, baseSeed);
  const scene1 = renderSceneWithLesions(baseScene, t1, baseSeed + 11);

  const buildExam = (
    examId: string,
    date: string,
    seed: number,
    scene: RgbaImage,
    lesions: GenLesion[],
    phase: number,
    rhoBase: number,
    centerGaze: [number, number],
  ): GeneratedExam => {
    const rng = mulberry32(seed);
    const poses: SphericalPose[] = [];
    // 第 0 张：中心凝视
    poses.push(poseFromGaze(centerGaze, (rng() - 0.5) * 0.05, rng));
    for (let k = 0; k < 7; k++) {
      const theta = (k / 7) * Math.PI * 2 + phase + (rng() - 0.5) * 0.12;
      const rho = ((rhoBase + (rng() - 0.5) * 4) * Math.PI) / 180;
      const rg = FOCAL * Math.tan(rho);
      const gaze: [number, number] = [
        G_CENTER + Math.cos(theta) * rg,
        G_CENTER + Math.sin(theta) * rg,
      ];
      poses.push(poseFromGaze(gaze, (rng() - 0.5) * 0.18, rng));
    }
    const tiles: GeneratedTile[] = poses.map((pose, i) =>
      renderTileFromScene(
        scene,
        pose,
        `${examId}_tile_${String(i + 1).padStart(2, '0')}`,
        `方位${String(i + 1).padStart(2, '0')}`,
        seed + i * 101,
        tree,
        lesions,
      ),
    );
    return { id: examId, date, eye: 'OD', camera: 'DemoCam 45°', tiles, lesions, ringAngles: ringAngles0 };
  };

  const exam0 = buildExam(
    'exam_demo_t0',
    '2026-06-01',
    baseSeed + 1,
    scene0,
    t0,
    0.35,
    16,
    [G_CENTER, G_CENTER],
  );
  // 第二次检查：构图整体偏移、环相位旋转、滚转不同 —— 对跨期对齐是真实考验
  const exam1 = buildExam(
    'exam_demo_t1',
    '2026-12-01',
    baseSeed + 999,
    scene1,
    t1,
    1.15,
    17.5,
    [G_CENTER + 70, G_CENTER - 46],
  );

  return {
    patientId: 'patient_demo',
    patientName: '演示患者 · 王某',
    tree,
    baseScene,
    exams: [exam0, exam1],
    lesionsT0: t0,
    lesionsT1: t1,
    resolvedIds,
    newIds,
  };
}
