/**
 * 视网膜模型 -> 位图：
 * 1) 球面等距柱状主图（master），含背景、视盘黄斑、血管树、病灶、噪声；
 * 2) 按 gnomonic 相机采样出单张 45° 眼底照片，带圆形视野、渐晕、曝光差。
 * 纯 TS 实现，浏览器 Worker 与 Node 测试走同一份代码。
 */
import type { CameraPose, RasterImage, Vec3 } from './types.ts';
import {
  DEG,
  cameraFromCenter,
  panoramaToV,
  phiOf,
  pixelToRay,
  sphericalToVec,
  thetaOf,
  vToPanorama,
} from './camera.ts';
import { mulberry32, type Rng, clamp, lerp } from './rng.ts';
import {
  type Retina,
  type SphereVessel,
} from './retina-model.ts';
import { createRaster, sampleBilinear } from './raster.ts';
import { v3 } from './vector.ts';

export interface MasterGeometry {
  width: number;
  height: number;
  thetaMin: number;
  thetaMax: number;
  phiMin: number;
  phiMax: number;
}

export const MASTER_GEOMETRY: MasterGeometry = {
  width: 1500,
  height: 1150,
  thetaMin: -50 * DEG,
  thetaMax: 50 * DEG,
  phiMin: -38 * DEG,
  phiMax: 38 * DEG,
};

function g(): MasterGeometry {
  return MASTER_GEOMETRY;
}

/** 软边圆盘（抗锯齿），v 为球面向量，角半径 radiusRad；featherRad 为羽化角宽度（弧度） */
function paintDisc(
  img: RasterImage,
  center: Vec3,
  radiusRad: number,
  color: [number, number, number],
  strength: number,
  featherRad = 0.15 * DEG,
): void {
  const geo = g();
  const p = vToPanorama(center, geo);
  const pxPerRad = geo.width / (geo.thetaMax - geo.thetaMin);
  const pxRadius = radiusRad * pxPerRad;
  const featherPx = Math.max(0.6, featherRad * pxPerRad);
  const r = pxRadius + featherPx + 1;
  const x0 = Math.max(0, Math.floor(p.x - r));
  const x1 = Math.min(img.width - 1, Math.ceil(p.x + r));
  const y0 = Math.max(0, Math.floor(p.y - r));
  const y1 = Math.min(img.height - 1, Math.ceil(p.y + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const v = panoramaToV(x + 0.5, y + 0.5, geo);
      const d = v3.angle(v, center);
      let alpha = 0;
      if (d <= radiusRad) alpha = 1;
      else if (d <= radiusRad + featherRad) {
        alpha = 1 - (d - radiusRad) / featherRad;
      }
      if (alpha <= 0) continue;
      const i = (y * img.width + x) * 4;
      const a = alpha * strength;
      img.data[i] = lerp(img.data[i], color[0], a);
      img.data[i + 1] = lerp(img.data[i + 1], color[1], a);
      img.data[i + 2] = lerp(img.data[i + 2], color[2], a);
      img.data[i + 3] = 255;
    }
  }
}

/** 沿球面折线画宽度变化的血管，按角距离做软边 */
function paintVessel(img: RasterImage, vessel: SphereVessel, color: [number, number, number]): void {
  const geo = g();
  for (let s = 0; s < vessel.points.length - 1; s++) {
    const a = vessel.points[s];
    const b = vessel.points[s + 1];
    const ra = vessel.radii[s];
    const rb = vessel.radii[s + 1];
    const pa = vToPanorama(a, geo);
    const pb = vToPanorama(b, geo);
    const segPx = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    const steps = Math.max(2, Math.ceil(segPx * 2));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const center = v3.slerp(a, b, t);
      const radiusRad = lerp(ra, rb, t);
      const p = vToPanorama(center, geo);
      const pxRadius = (radiusRad / (geo.thetaMax - geo.thetaMin)) * geo.width;
      const rr = pxRadius + 1.2;
      const x0 = Math.max(0, Math.floor(p.x - rr));
      const x1 = Math.min(img.width - 1, Math.ceil(p.x + rr));
      const y0 = Math.max(0, Math.floor(p.y - rr));
      const y1 = Math.min(img.height - 1, Math.ceil(p.y + rr));
      const featherAng = (1.0 / geo.width) * (geo.thetaMax - geo.thetaMin);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const v = panoramaToV(x + 0.5, y + 0.5, geo);
          const d = v3.angle(v, center);
          if (d > radiusRad + featherAng) continue;
          const alpha = clamp(1 - Math.max(0, d - radiusRad) / featherAng, 0, 1) * 0.92;
          const i = (y * img.width + x) * 4;
          img.data[i] = lerp(img.data[i], color[0], alpha);
          img.data[i + 1] = lerp(img.data[i + 1], color[1], alpha);
          img.data[i + 2] = lerp(img.data[i + 2], color[2], alpha);
          img.data[i + 3] = 255;
        }
      }
    }
  }
}

const LESION_COLORS: Record<string, [number, number, number]> = {
  hemorrhage: [118, 34, 38],
  exudate: [232, 214, 132],
  microaneurysm: [150, 42, 46],
};

export function renderMaster(retina: Retina, rng: Rng = mulberry32(retina.seed ^ 0x9e3779b9)): RasterImage {
  const geo = g();
  const img = createRaster(geo.width, geo.height);

  // 背景：橘红视网膜，带径向渐变和低频不均匀照明
  for (let y = 0; y < geo.height; y++) {
    const phi = geo.phiMin + (1 - y / geo.height) * (geo.phiMax - geo.phiMin);
    for (let x = 0; x < geo.width; x++) {
      const theta = geo.thetaMin + (x / geo.width) * (geo.thetaMax - geo.thetaMin);
      const v: Vec3 = [
        Math.cos(phi) * Math.cos(theta),
        Math.cos(phi) * Math.sin(theta),
        Math.sin(phi),
      ];
      const centerAng = v3.angle(v, [0, 0, 1]);
      const shade = 1 - 0.35 * Math.pow(centerAng / (50 * DEG), 2);
      const cloud =
        0.05 * Math.sin(theta * 3.1 + 1.7) * Math.cos(phi * 4.3 - 0.6) +
        0.03 * Math.sin(theta * 7.7 + phi * 2.2);
      const baseR = (188 + 22 * shade) * (1 + cloud);
      const baseG = (96 + 16 * shade) * (1 + cloud * 0.7);
      const baseB = (78 + 12 * shade) * (1 + cloud * 0.5);
      const i = (y * geo.width + x) * 4;
      img.data[i] = clamp(baseR, 0, 255);
      img.data[i + 1] = clamp(baseG, 0, 255);
      img.data[i + 2] = clamp(baseB, 0, 255);
      img.data[i + 3] = 255;
    }
  }

  // 视盘：亮黄粉色盘 + 浅色边缘
  paintDisc(img, retina.opticDisc, 3.1 * DEG, [228, 196, 158], 0.95, 0.08);
  paintDisc(img, retina.opticDisc, 1.5 * DEG, [240, 216, 184], 0.7, 0.2);
  // 黄斑：中心凹暗区
  paintDisc(img, retina.fovea, 5.2 * DEG, [150, 78, 58], 0.45, 0.35);
  paintDisc(img, retina.fovea, 1.1 * DEG, [112, 56, 44], 0.5, 0.5);

  // 病灶先画（血管在其上层，更接近真实成像）
  for (const lesion of retina.lesions) {
    const color = LESION_COLORS[lesion.kind];
    paintDisc(img, lesion.v, lesion.radius, color, lesion.kind === 'exudate' ? 0.85 : 0.8, 0.3);
  }

  // 血管树：动脉略亮、静脉略暗（按 id 奇偶分）
  for (const vessel of retina.vessels) {
    const arterial = vessel.id % 2 === 0;
    paintVessel(img, vessel, arterial ? [132, 48, 52] : [96, 32, 38]);
  }

  // 传感器噪声 + 细微纹理
  for (let i = 0; i < geo.width * geo.height; i++) {
    const j = i * 4;
    const n = (rng() - 0.5) * 9;
    img.data[j] = clamp(img.data[j] + n, 0, 255);
    img.data[j + 1] = clamp(img.data[j + 1] + n * 0.9, 0, 255);
    img.data[j + 2] = clamp(img.data[j + 2] + n * 0.8, 0, 255);
  }
  return img;
}

export interface SyntheticTile {
  camera: CameraPose;
  image: RasterImage;
  /** 圆形成像视野 mask（1=有效） */
  field: Float32Array;
  label: string;
}

/** 标准 7 方位 45° 眼底拍摄布局（中心 + 上/下/鼻上/鼻下/颞上/颞下） */
export function standardTileCameras(): Array<{ center: Vec3; label: string }> {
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

/**
 * 从 master 按相机采样一张眼底照片。
 * exposureGain 模拟各张照片亮度差异，是接缝融合必须处理的问题。
 */
export function sampleTile(
  master: RasterImage,
  camera: CameraPose,
  label: string,
  tileSize: number,
  rng: Rng,
  exposureGain: number,
): SyntheticTile {
  const img = createRaster(tileSize, tileSize);
  const field = new Float32Array(tileSize * tileSize);
  const vignetteStrength = 0.18 + rng() * 0.1;
  for (let y = 0; y < tileSize; y++) {
    for (let x = 0; x < tileSize; x++) {
      const nx = (x + 0.5 - tileSize / 2) / (tileSize / 2);
      const ny = (tileSize / 2 - (y + 0.5)) / (tileSize / 2);
      const rNorm = Math.hypot(nx, ny);
      const i = (y * tileSize + x) * 4;
      // 圆形视野，边缘 4% 羽化
      const edge = 1 - rNorm;
      const f = clamp(edge / 0.04, 0, 1);
      field[y * tileSize + x] = f;
      if (f <= 0) {
        img.data[i + 3] = 0;
        continue;
      }
      const ray = pixelToRay(camera, x, y, tileSize, tileSize).v;
      const mp = vToPanorama(ray, MASTER_GEOMETRY);
      if (
        mp.x < 1 || mp.y < 1 ||
        mp.x > MASTER_GEOMETRY.width - 2 ||
        mp.y > MASTER_GEOMETRY.height - 2
      ) {
        img.data[i + 3] = 0;
        field[y * tileSize + x] = 0;
        continue;
      }
      const [rr, gg, bb] = sampleBilinear(master, mp.x, mp.y);
      const vignette = 1 - vignetteStrength * rNorm * rNorm;
      const gain = exposureGain * vignette;
      const noise = (rng() - 0.5) * 6;
      img.data[i] = clamp(rr * gain + noise, 0, 255);
      img.data[i + 1] = clamp(gg * gain + noise, 0, 255);
      img.data[i + 2] = clamp(bb * gain + noise, 0, 255);
      img.data[i + 3] = 255 * f;
    }
  }
  return { camera, image: img, field, label };
}

export interface SyntheticExamSet {
  master: RasterImage;
  tiles: SyntheticTile[];
  retina: Retina;
}

/** 生成一次检查的全套 7 张照片。jitterDeg 为手持姿态抖动幅度（半幅，度） */
export function generateExamTiles(
  retina: Retina,
  tileSize = 384,
  jitterSeed = 1,
  jitterDeg = 3,
): SyntheticExamSet {
  const master = renderMaster(retina);
  const rng = mulberry32(jitterSeed ^ 0x51ed270b);
  const cams = standardTileCameras();
  const tiles: SyntheticTile[] = [];
  for (const spec of cams) {
    // 模拟手持相机偏航：±jitterDeg，配准算法需要把它纠正回来
    const jitterTheta = (rng() - 0.5) * 2 * jitterDeg * DEG;
    const jitterPhi = (rng() - 0.5) * 2 * jitterDeg * DEG;
    const shifted = shiftCenter(spec.center, jitterTheta, jitterPhi);
    const cam = cameraFromCenter(shifted, [0, 1, 0], 22.5 * DEG);
    const exposure = 0.92 + rng() * 0.18;
    tiles.push(sampleTile(master, cam, spec.label, tileSize, rng, exposure));
  }
  return { master, tiles, retina };
}

/** 在球面上平移视线方向（theta/phi 小角度扰动） */
export function shiftCenter(c: Vec3, dTheta: number, dPhi: number): Vec3 {
  const theta = thetaOf(c) + dTheta;
  const phi = clamp(phiOf(c) + dPhi, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
  const cp = Math.cos(phi);
  return [cp * Math.cos(theta), cp * Math.sin(theta), Math.sin(phi)];
}
