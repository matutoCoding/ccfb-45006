/**
 * 拼接/分析 Worker：所有重计算在此线程，主线程保持响应。
 */
import { stitchTiles } from './core/stitch.ts';
import { detectLesions } from './core/lesion.ts';
import { analyzeVessels } from './core/vessel-metrics.ts';
import { locateLandmarks } from './core/landmark.ts';
import { renderView } from './core/view-modes.ts';
import type {
  AnalyzeRequest,
  AnalyzeResponse,
  StitchRequest,
  StitchResponse,
  ViewRequest,
  ViewResponse,
  WorkerResponse,
} from './core/worker-protocol.ts';

function post(msg: WorkerResponse) {
  (self as unknown as Worker).postMessage(msg);
}

self.onmessage = async (ev: MessageEvent<StitchRequest | AnalyzeRequest | ViewRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'stitch') {
      const result = stitchTiles(msg.tiles, {
        ransacIterations: msg.ransacIterations,
        eccIterations: msg.eccIterations,
        blendMode: msg.blendMode,
        truthCameras: msg.truthCameras,
        onProgress: (phase, ratio) => post({ type: 'progress', phase, ratio }),
      });
      const response: StitchResponse = {
        type: 'stitch-result',
        pano: result.pano,
        geometry: result.geometry,
        cameras: result.cameras,
        residuals: result.residuals,
        seamRmsPx: result.seamRmsPx,
        alignments: result.alignments.map((a) => ({
          a: a.a,
          b: a.b,
          inliers: a.inliers,
          rms: a.rms,
          ncc: a.ncc,
        })),
      };
      post(response);
      return;
    }
    if (msg.type === 'analyze') {
      const lesions = detectLesions(msg.pano, msg.geometry, {
        mergeAngleRad: msg.lesionMergeAngle,
      });
      const vesselStats = analyzeVessels(msg.pano);
      const landmarks = locateLandmarks(msg.pano, msg.geometry);
      const response: AnalyzeResponse = {
        type: 'analyze-result',
        lesions,
        vesselStats,
        landmarks: {
          opticDisc: landmarks.opticDisc,
          macula: landmarks.macula,
          discDiameterRad: landmarks.discDiameterRad,
        },
      };
      post(response);
      return;
    }
    if (msg.type === 'render-view') {
      const image = renderView(msg.pano, msg.mode);
      const response: ViewResponse = { type: 'view-result', image };
      post(response);
      return;
    }
  } catch (e) {
    post({ type: 'error', message: (e as Error).message });
  }
};
