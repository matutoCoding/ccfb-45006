// 视觉计算 Web Worker：演示数据生成、配准拼接、病灶检测、血管分析、随访对齐、端到端自测
// 所有重 CPU 计算都在这里，避免阻塞 UI。

/// <reference lib="webworker" />
import { registerTiles, transformsToPlain } from '../core/vision/register';
import { blendMosaic } from '../core/vision/blend';
import { detectAndClusterTiles } from '../core/vision/lesions';
import { analyzePanoramaVessels } from '../core/vision/analysis';
import { alignPanoramas } from '../core/vision/compare';
import { runSelfTest } from '../core/selftest';
import { buildDemoDataset } from '../core/generate/fundusGenerator';
import type { RgbaImage } from '../core/vision/image';
import type { Mat3 } from '../core/math';

const scope = self as unknown as Worker & {
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
};

interface RgbaBuffer {
  id: string;
  width: number;
  height: number;
  data: ArrayBuffer;
}

function toRgba(b: { width: number; height: number; data: ArrayBuffer }): RgbaImage {
  return { width: b.width, height: b.height, data: new Uint8ClampedArray(b.data) };
}

function progress(id: number, phase: string, percent: number, message?: string): void {
  scope.postMessage({ type: 'progress', id, phase, percent, message });
}

type Request =
  | { id: number; kind: 'generateDemo' }
  | { id: number; kind: 'registerBlend'; tiles: RgbaBuffer[]; featherPx?: number; hints?: Record<string, number[]>; hintAnchorId?: string }
  | { id: number; kind: 'detect'; tiles: RgbaBuffer[]; transforms: Record<string, number[]> }
  | { id: number; kind: 'vesselAnalysis'; image: { width: number; height: number; data: ArrayBuffer }; mmPerPx?: number }
  | { id: number; kind: 'align'; a: { width: number; height: number; data: ArrayBuffer }; b: { width: number; height: number; data: ArrayBuffer } }
  | { id: number; kind: 'selfTest' };

scope.onmessage = async (ev: MessageEvent<Request>) => {
  const req = ev.data;
  try {
    if (req.kind === 'generateDemo') {
      const ds = buildDemoDataset(20261208);
      const transfer: Transferable[] = [];
      const exams = ds.exams.map((exam) => ({
        id: exam.id,
        date: exam.date,
        eye: exam.eye,
        camera: exam.camera,
        tiles: exam.tiles.map((t) => {
          transfer.push(t.image.data.buffer);
          return {
            id: t.id,
            name: t.name,
            width: t.width,
            height: t.height,
            gt: t.gt,
            data: t.image.data.buffer,
          };
        }),
      }));
      scope.postMessage(
        {
          type: 'result',
          id: req.id,
          ok: true,
          result: { patientId: ds.patientId, patientName: ds.patientName, exams },
        },
        transfer,
      );
      return;
    }

    if (req.kind === 'registerBlend') {
      const regTiles = req.tiles.map((t) => ({ id: t.id, image: toRgba(t) }));
      const reg = registerTiles(regTiles, {
        progress: (phase, percent, message) => progress(req.id, phase, percent, message),
        hints: req.hints as Record<string, Mat3> | undefined,
        hintAnchorId: req.hintAnchorId,
      });
      progress(req.id, 'blend', 78, '多频段融合…');
      const pano = blendMosaic(
        regTiles.map((t) => ({ id: t.id, image: t.image, H: reg.transforms[t.id] })),
        reg.mosaicWidth,
        reg.mosaicHeight,
        { featherPx: req.featherPx ?? 70, progress: (phase, percent, message) => progress(req.id, phase, percent, message) },
      );
      const result = {
        transforms: transformsToPlain(reg.transforms),
        anchorTileId: reg.anchorTileId,
        mosaicWidth: reg.mosaicWidth,
        mosaicHeight: reg.mosaicHeight,
        qa: reg.qa,
        keypoints: reg.tiles.map((t) => ({
          id: t.id,
          keypoints: t.keypoints.map((k) => ({ x: k.x, y: k.y, score: k.score, angle: k.angle, kind: k.kind, arms: k.arms?.length ?? 0 })),
        })),
        edges: reg.edges.map((e) => ({
          a: e.a, b: e.b, matchCount: e.matchCount, inlierCount: e.inlierCount,
          meanErrorPx: e.meanErrorPx, refinedErrorPx: e.refinedErrorPx,
        })),
        panorama: { width: pano.width, height: pano.height, data: pano.data.buffer },
      };
      scope.postMessage({ type: 'result', id: req.id, ok: true, result }, [pano.data.buffer]);
      return;
    }

    if (req.kind === 'detect') {
      const tileList = req.tiles.map((t) => ({ id: t.id, image: toRgba(t) }));
      const transforms = req.transforms as Record<string, Mat3>;
      const { detections, clusters } = detectAndClusterTiles(tileList, transforms);
      scope.postMessage({ type: 'result', id: req.id, ok: true, result: { detections, clusters } });
      return;
    }

    if (req.kind === 'vesselAnalysis') {
      const img = toRgba(req.image);
      const { vessels, anatomy } = analyzePanoramaVessels(img, req.mmPerPx);
      scope.postMessage({ type: 'result', id: req.id, ok: true, result: { vessels, anatomy } });
      return;
    }

    if (req.kind === 'align') {
      const a = toRgba(req.a);
      const b = toRgba(req.b);
      const r = alignPanoramas(a, b);
      scope.postMessage({
        type: 'result',
        id: req.id,
        ok: true,
        result: {
          alignH_BtoA: Array.from(r.alignH_BtoA),
          H_AtoB: Array.from(r.H_AtoB),
          meanErrorPx: r.meanErrorPx,
          inliers: r.inliers,
          matches: r.matches,
        },
      });
      return;
    }

    if (req.kind === 'selfTest') {
      const report = await runSelfTest((line) => progress(req.id, 'log', 0, line));
      scope.postMessage({ type: 'result', id: req.id, ok: true, result: report });
      return;
    }
  } catch (err) {
    scope.postMessage({ type: 'result', id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
