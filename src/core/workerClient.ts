// Vision Worker 的主线程客户端：Promise RPC + 进度回调
import type { SelfTestReport } from './selftest';
import type { DetectedLesion } from './vision/lesions';
import type { VesselAnalysisResult, AnatomyResult, LesionCluster, TileGroundTruth, EyeSide } from './types';

export interface DemoTilePayload {
  id: string;
  name: string;
  width: number;
  height: number;
  gt: TileGroundTruth;
  data: ArrayBuffer;
}
export interface DemoExamPayload {
  id: string;
  date: string;
  eye: EyeSide;
  camera: string;
  tiles: DemoTilePayload[];
}
export interface DemoPayload {
  patientId: string;
  patientName: string;
  exams: DemoExamPayload[];
}

export interface WorkerTileBuffer {
  id: string;
  width: number;
  height: number;
  data: Uint8ClampedArray | ArrayBuffer;
}

export interface RegisterBlendResult {
  transforms: Record<string, number[]>;
  anchorTileId: string;
  mosaicWidth: number;
  mosaicHeight: number;
  qa: import('./types').StitchQA;
  keypoints: Array<{ id: string; keypoints: Array<{ x: number; y: number; score: number; angle: number; kind: string; arms: number }> }>;
  edges: Array<{ a: string; b: string; matchCount: number; inlierCount: number; meanErrorPx: number; refinedErrorPx: number }>;
  panorama: { width: number; height: number; data: ArrayBuffer };
}

export interface AlignResult {
  alignH_BtoA: number[];
  H_AtoB: number[];
  meanErrorPx: number;
  inliers: number;
  matches: number;
}

type ProgressCb = (phase: string, percent: number, message?: string) => void;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  onProgress?: ProgressCb;
}

class VisionClient {
  private worker: Worker | null = null;
  private seq = 1;
  private pending = new Map<number, Pending>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL('../workers/vision.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as {
        type: 'progress' | 'result';
        id: number;
        phase?: string;
        percent?: number;
        message?: string;
        ok?: boolean;
        result?: unknown;
        error?: string;
      };
      if (msg.type === 'progress') {
        this.pending.get(msg.id)?.onProgress?.(msg.phase ?? '', msg.percent ?? 0, msg.message);
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error ?? 'Worker 计算失败'));
    };
    this.worker.onerror = (e) => {
      const err = new Error(e.message || 'Worker 运行错误');
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
    };
    return this.worker;
  }

  private call<T>(kind: string, payload: Record<string, unknown>, onProgress?: ProgressCb, transfer: Transferable[] = []): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      worker.postMessage({ id, kind, ...payload }, transfer);
    });
  }

  /** 把瓦片 RGBA 放入可转移缓冲并调用配准+融合 */
  async registerBlend(
    tiles: WorkerTileBuffer[],
    featherPx: number,
    onProgress?: ProgressCb,
    hints?: { hints: Record<string, number[]>; hintAnchorId: string },
  ): Promise<RegisterBlendResult> {
    const buffers: ArrayBuffer[] = [];
    const wire = tiles.map((t) => {
      const buf = t.data instanceof ArrayBuffer ? t.data : (t.data.buffer as ArrayBuffer);
      buffers.push(buf);
      return { id: t.id, width: t.width, height: t.height, data: buf };
    });
    return this.call<RegisterBlendResult>(
      'registerBlend',
      { tiles: wire, featherPx, hints: hints?.hints, hintAnchorId: hints?.hintAnchorId },
      onProgress,
      buffers,
    );
  }

  async detect(
    tiles: WorkerTileBuffer[],
    transforms: Record<string, number[]>,
    onProgress?: ProgressCb,
  ): Promise<{ detections: DetectedLesion[]; clusters: LesionCluster[] }> {
    const buffers: ArrayBuffer[] = [];
    const wire = tiles.map((t) => {
      const buf = t.data instanceof ArrayBuffer ? t.data : (t.data.buffer as ArrayBuffer);
      buffers.push(buf);
      return { id: t.id, width: t.width, height: t.height, data: buf };
    });
    return this.call('detect', { tiles: wire, transforms }, onProgress, buffers);
  }

  async vesselAnalysis(image: { width: number; height: number; data: Uint8ClampedArray }, mmPerPx?: number, onProgress?: ProgressCb): Promise<{ vessels: VesselAnalysisResult; anatomy: AnatomyResult }> {
    const buf = image.data.buffer as ArrayBuffer;
    return this.call('vesselAnalysis', { image: { width: image.width, height: image.height, data: buf }, mmPerPx }, onProgress, [buf]);
  }

  async align(a: { width: number; height: number; data: Uint8ClampedArray }, b: { width: number; height: number; data: Uint8ClampedArray }, onProgress?: ProgressCb): Promise<AlignResult> {
    const bufs = [a.data.buffer as ArrayBuffer, b.data.buffer as ArrayBuffer];
    return this.call<AlignResult>('align', {
      a: { width: a.width, height: a.height, data: bufs[0] },
      b: { width: b.width, height: b.height, data: bufs[1] },
    }, onProgress, bufs);
  }

  async selfTest(onProgress?: ProgressCb): Promise<SelfTestReport> {
    return this.call<SelfTestReport>('selfTest', {}, onProgress);
  }

  async generateDemo(onProgress?: ProgressCb): Promise<DemoPayload> {
    return this.call<DemoPayload>('generateDemo', {}, onProgress);
  }

  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

export const visionClient = new VisionClient();
