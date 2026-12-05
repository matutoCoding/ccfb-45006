/**
 * 眼底相机 gnomonic（切平面）投影 + 等距柱状全景映射。
 *
 * 视网膜球面坐标约定：
 *   z 轴 = 光轴（黄斑中心凹方向），x = 鼻/颞侧，y = 上/下方。
 * 相机看向 center，right/up 为图像右/上方向。
 */
import type { CameraPose, PanoGeometry, RasterImage, Vec3 } from './types.ts';
import { v3 } from './vector.ts';

export const DEG = Math.PI / 180;

/** 由视线方向与上方提示构造相机正交基（右手系：right = up × center） */
export function cameraFromCenter(center: Vec3, upHint: Vec3, halfFov: number): CameraPose {
  const c = v3.normalize(center);
  let right = v3.normalize(v3.cross(upHint, c));
  if (v3.norm(v3.cross(upHint, c)) < 1e-6) {
    const fallback: Vec3 = Math.abs(c[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    right = v3.normalize(v3.cross(fallback, c));
  }
  const up = v3.cross(c, right);
  return { center: c, up, right, halfFov };
}

/** 标准 45° 眼底相机（全画面对角线约 45°） */
export function makeCamera(center: Vec3, halfFovDeg = 22.5 * DEG, upHint: Vec3 = [0, 1, 0]): CameraPose {
  return cameraFromCenter(center, upHint, halfFovDeg);
}

export interface PixelRay {
  v: Vec3;
  /** 是否在相机前方画幅内 */
  inside: boolean;
}

/** 图像像素 -> 球面射线 */
export function pixelToRay(cam: CameraPose, px: number, py: number, width: number, height: number): PixelRay {
  const tanFov = Math.tan(cam.halfFov);
  const aspect = height / width;
  const nx = (px + 0.5 - width / 2) / (width / 2);
  const ny = (height / 2 - (py + 0.5)) / (height / 2);
  const d = v3.normalize([
    cam.center[0] + cam.right[0] * nx * tanFov + cam.up[0] * ny * aspect * tanFov,
    cam.center[1] + cam.right[1] * nx * tanFov + cam.up[1] * ny * aspect * tanFov,
    cam.center[2] + cam.right[2] * nx * tanFov + cam.up[2] * ny * aspect * tanFov,
  ]);
  return { v: d, inside: true };
}

/** 球面射线 -> 图像像素；相机背面返回 null */
export function rayToPixel(cam: CameraPose, v: Vec3, width: number, height: number): { x: number; y: number } | null {
  const z = v3.dot(v, cam.center);
  if (z <= 0.02) return null;
  const x = v3.dot(v, cam.right);
  const y = v3.dot(v, cam.up);
  const tanFov = Math.tan(cam.halfFov);
  const aspect = height / width;
  const nx = x / (z * tanFov);
  const ny = y / (z * aspect * tanFov);
  if (Math.abs(nx) > 1 || Math.abs(ny) > 1) return null;
  return {
    x: (nx * 0.5 + 0.5) * width - 0.5,
    y: (0.5 - ny * 0.5) * height - 0.5,
  };
}

export function thetaOf(v: Vec3): number {
  return Math.atan2(v[1], v[0]);
}

export function phiOf(v: Vec3): number {
  return Math.asin(Math.max(-1, Math.min(1, v[2])));
}

export function sphericalToVec(theta: number, phi: number): Vec3 {
  const cp = Math.cos(phi);
  return [cp * Math.cos(theta), cp * Math.sin(theta), Math.sin(phi)];
}

export function vToPanorama(v: Vec3, g: PanoGeometry): { x: number; y: number } {
  const theta = thetaOf(v);
  const phi = phiOf(v);
  const x = ((theta - g.thetaMin) / (g.thetaMax - g.thetaMin)) * g.width;
  const y = (1 - (phi - g.phiMin) / (g.phiMax - g.phiMin)) * g.height;
  return { x, y };
}

export function panoramaToV(x: number, y: number, g: PanoGeometry): Vec3 {
  const theta = g.thetaMin + (x / g.width) * (g.thetaMax - g.thetaMin);
  const phi = g.phiMin + (1 - y / g.height) * (g.phiMax - g.phiMin);
  return sphericalToVec(theta, phi);
}

/** 根据一组相机覆盖范围计算紧凑的等距柱状图几何，角分辨率与 tile 一致 */
export function geometryFromCameras(cams: CameraPose[], tileWidth: number, tileHeight: number, padDeg = 2): PanoGeometry {
  let tMin = Infinity;
  let tMax = -Infinity;
  let pMin = Infinity;
  let pMax = -Infinity;
  for (const cam of cams) {
    const corners: Vec3[] = [];
    for (const px of [0, tileWidth - 1]) {
      for (const py of [0, tileHeight - 1]) {
        corners.push(pixelToRay(cam, px, py, tileWidth, tileHeight).v);
      }
    }
    corners.push(cam.center);
    for (const v of corners) {
      tMin = Math.min(tMin, thetaOf(v));
      tMax = Math.max(tMax, thetaOf(v));
      pMin = Math.min(pMin, phiOf(v));
      pMax = Math.max(pMax, phiOf(v));
    }
  }
  const pad = padDeg * DEG;
  tMin -= pad; tMax += pad; pMin -= pad; pMax += pad;
  const ppr = tileWidth / (2 * cams[0].halfFov);
  const width = Math.max(256, Math.round((tMax - tMin) * ppr));
  const height = Math.max(256, Math.round((pMax - pMin) * ppr));
  return { width, thetaMin: tMin, thetaMax: tMax, height, phiMin: pMin, phiMax: pMax };
}

export function createRaster(width: number, height: number): RasterImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

export function pixelIndex(img: RasterImage, x: number, y: number): number {
  return (y * img.width + x) * 4;
}
