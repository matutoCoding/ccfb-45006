/**
 * 图像平面矫正：按相机位姿把 tile 重采样到参考（锚点）相机平面。
 * 用于消除相邻 45° 视野的视角差，使后续块匹配只需补偿先验残差。
 */
import type { CameraPose, RasterImage } from './types.ts';
import { pixelToRay, rayToPixel } from './camera.ts';
import { createRaster, sampleBilinear } from './raster.ts';

/**
 * 把 source 图像按 sourceCam 反投影、再投影到 targetCam 平面。
 * 输出与 target 同尺寸的图，目标平面无对应区域为透明。
 */
export function rectifyToPlane(
  source: RasterImage,
  sourceCam: CameraPose,
  targetCam: CameraPose,
): RasterImage {
  const w = targetCam === sourceCam ? source.width : source.width;
  const out = createRaster(source.width, source.height);
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const ray = pixelToRay(targetCam, x, y, source.width, source.height).v;
      const sp = rayToPixel(sourceCam, ray, source.width, source.height);
      const i = (y * source.width + x) * 4;
      if (!sp) {
        out.data[i + 3] = 0;
        continue;
      }
      const [r, g, b] = sampleBilinear(source, sp.x, sp.y);
      out.data[i] = r;
      out.data[i + 1] = g;
      out.data[i + 2] = b;
      out.data[i + 3] = 255;
    }
  }
  void w;
  return out;
}
