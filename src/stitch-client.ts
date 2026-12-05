/**
 * 拼接 Worker 的主线程客户端：Promise 化调用 + 进度回调。
 */
import type {
  AnalyzeResponse,
  StitchRequest,
  StitchResponse,
  ViewResponse,
  WorkerResponse,
} from './core/worker-protocol.ts';
import type { Lesion, VesselStats, ViewMode, RasterImage, PanoGeometry, CameraPose } from './core/types.ts';

export interface StitchClientResult {
  pano: RasterImage;
  geometry: PanoGeometry;
  cameras: CameraPose[];
  seamRmsPx: number;
  alignments: StitchResponse['alignments'];
  residuals: StitchResponse['residuals'];
}

export class StitchClient {
  private worker: Worker;

  constructor() {
    this.worker = new Worker(new URL('./stitch.worker.ts', import.meta.url), { type: 'module' });
  }

  private call<T extends WorkerResponse>(request: unknown, onProgress?: (phase: string, ratio: number) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      const handler = (ev: MessageEvent<WorkerResponse>) => {
        const msg = ev.data;
        if (msg.type === 'progress') {
          onProgress?.(msg.phase, msg.ratio);
          return;
        }
        if (msg.type === 'error') {
          this.worker.removeEventListener('message', handler);
          reject(new Error(msg.message));
          return;
        }
        this.worker.removeEventListener('message', handler);
        resolve(msg as T);
      };
      this.worker.addEventListener('message', handler);
      this.worker.postMessage(request);
    });
  }

  stitch(req: Omit<StitchRequest, 'type'>, onProgress?: (phase: string, ratio: number) => void): Promise<StitchClientResult> {
    return this.call<StitchResponse>({ type: 'stitch', ...req }, onProgress).then((r) => ({
      pano: r.pano,
      geometry: r.geometry,
      cameras: r.cameras,
      seamRmsPx: r.seamRmsPx,
      alignments: r.alignments,
      residuals: r.residuals,
    }));
  }

  analyze(pano: RasterImage, geometry: PanoGeometry, cameras: CameraPose[], lesionMergeAngle: number): Promise<{ lesions: Lesion[]; vesselStats: VesselStats; landmarks: AnalyzeResponse['landmarks'] }> {
    return this.call<AnalyzeResponse>({ type: 'analyze', pano, geometry, cameras, lesionMergeAngle }).then((r) => ({
      lesions: r.lesions,
      vesselStats: r.vesselStats,
      landmarks: r.landmarks,
    }));
  }

  renderView(pano: RasterImage, mode: ViewMode): Promise<RasterImage> {
    return this.call<ViewResponse>({ type: 'render-view', pano, mode }).then((r) => r.image);
  }

  dispose() {
    this.worker.terminate();
  }
}
