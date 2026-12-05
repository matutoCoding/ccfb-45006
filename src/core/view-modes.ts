/**
 * 全景视图模式渲染（纯 CPU，Worker 与 Node 测试共用）。
 * - natural：原图
 * - green：绿通道灰度（血管对比度最高）
 * - enhanced：CLAHE 局部对比度增强
 * - pseudocolor：伪彩映射，强化不同组织层次
 */
import type { RasterImage, ViewMode } from './types.ts';
import { createRaster, greenChannel, grayToRaster, claheGray } from './raster.ts';

export function renderView(pano: RasterImage, mode: ViewMode): RasterImage {
  switch (mode) {
    case 'natural':
      return createRaster(pano.width, pano.height, new Uint8ClampedArray(pano.data));
    case 'green': {
      const g = greenChannel(pano);
      return grayToRaster(g);
    }
    case 'enhanced': {
      const g = greenChannel(pano);
      const eq = claheGray(g, 8, 2.0);
      return grayToRaster(eq);
    }
    case 'pseudocolor': {
      const g = greenChannel(pano);
      return pseudocolor(g);
    }
    default:
      return createRaster(pano.width, pano.height, new Uint8ClampedArray(pano.data));
  }
}

/** 灰度 -> 伪彩：用蓝-青-绿-黄-红的热度色带 */
function pseudocolor(g: { width: number; height: number; data: Float32Array }): RasterImage {
  const out = createRaster(g.width, g.height);
  for (let i = 0; i < g.width * g.height; i++) {
    const t = g.data[i];
    const [r, gg, b] = heatColor(t);
    out.data[i * 4] = r;
    out.data[i * 4 + 1] = gg;
    out.data[i * 4 + 2] = b;
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

/** 热度色带插值（t in [0,1]） */
function heatColor(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  // 四个控制点：深蓝(0) -> 青(0.33) -> 黄(0.66) -> 红(1)
  const stops: Array<[number, [number, number, number]]> = [
    [0, [12, 24, 96]],
    [0.33, [24, 160, 192]],
    [0.66, [232, 224, 96]],
    [1, [224, 64, 48]],
  ];
  for (let k = 0; k < stops.length - 1; k++) {
    const [t0, c0] = stops[k];
    const [t1, c1] = stops[k + 1];
    if (x <= t1) {
      const f = (x - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
}
