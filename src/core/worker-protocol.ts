/**
 * Web Worker 消息协议：主线程 <-> 拼接 Worker。
 * 所有重计算（特征、配准、融合）在 Worker 内完成，避免阻塞 UI。
 */
import type {
  CameraPose,
  PanoGeometry,
  RasterImage,
  StitchResidual,
  StitchProgress,
  Lesion,
  VesselStats,
  ViewMode,
} from './types.ts';

export interface StitchRequest {
  type: 'stitch';
  tiles: RasterImage[];
  ransacIterations: number;
  eccIterations: number;
  blendMode: 'feather' | 'twoband';
  /** 合成数据可传入真值相机；真实数据省略 */
  truthCameras?: CameraPose[];
}

export interface StitchResponse {
  type: 'stitch-result';
  pano: RasterImage;
  geometry: PanoGeometry;
  cameras: CameraPose[];
  residuals: StitchResidual[];
  seamRmsPx: number;
  alignments: Array<{ a: number; b: number; inliers: number; rms: number; ncc: number }>;
}

export interface AnalyzeRequest {
  type: 'analyze';
  pano: RasterImage;
  geometry: PanoGeometry;
  cameras: CameraPose[];
  lesionMergeAngle: number;
}

export interface AnalyzeResponse {
  type: 'analyze-result';
  lesions: Lesion[];
  vesselStats: VesselStats;
  landmarks: { opticDisc: import('./types.ts').Vec3; macula: import('./types.ts').Vec3; discDiameterRad: number };
}

export interface ViewRequest {
  type: 'render-view';
  pano: RasterImage;
  mode: ViewMode;
}

export interface ViewResponse {
  type: 'view-result';
  image: RasterImage;
}

export type WorkerRequest = StitchRequest | AnalyzeRequest | ViewRequest;
export type WorkerResponse =
  | StitchResponse
  | AnalyzeResponse
  | ViewResponse
  | ({ type: 'progress' } & StitchProgress)
  | { type: 'error'; message: string };
