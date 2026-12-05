/**
 * 位图与浏览器图像对象互转。
 * RasterImage（纯数据，Worker/Node 通用）<-> ImageBitmap / Blob / Canvas。
 */
import type { RasterImage } from './types.ts';
import { createRaster } from './raster.ts';

/** RasterImage -> ImageBitmap（用于 Canvas 绘制 / WebGL 纹理） */
export async function rasterToBitmap(img: RasterImage): Promise<ImageBitmap> {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d')!;
  const imageData = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  ctx.putImageData(imageData, 0, 0);
  return createImageBitmap(canvas);
}

/** RasterImage -> PNG Blob（用于 IndexedDB 持久化） */
export async function rasterToBlob(img: RasterImage): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob 失败'))), 'image/png');
  });
}

/** Blob -> RasterImage */
export async function blobToRaster(blob: Blob): Promise<RasterImage> {
  const bitmap = await createImageBitmap(blob);
  const w = bitmap.width;
  const h = bitmap.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  const imageData = ctx.getImageData(0, 0, w, h);
  bitmap.close();
  return {
    width: imageData.width,
    height: imageData.height,
    data: new Uint8ClampedArray(imageData.data),
  };
}

/** 多个 RasterImage 打包（Worker 传输用，拷贝为独立缓冲） */
export function cloneRaster(img: RasterImage): RasterImage {
  return createRaster(img.width, img.height, new Uint8ClampedArray(img.data));
}
