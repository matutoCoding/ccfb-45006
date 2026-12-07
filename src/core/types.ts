// 全局领域类型定义

export type LesionType = 'hemorrhage' | 'exudate' | 'ma';
export type MarkType = LesionType | 'disc' | 'macula' | 'zone';
export type EyeSide = 'OD' | 'OS';
export type ViewMode = 'natural' | 'contrast' | 'green' | 'pseudo';
export type ThemeMode = 'light' | 'dark' | 'system';

export const LESION_LABEL: Record<LesionType, string> = {
  hemorrhage: '出血',
  exudate: '渗出',
  ma: '微血管瘤',
};

export const LESION_COLOR: Record<LesionType, string> = {
  hemorrhage: '#e23b3b',
  exudate: '#f5c542',
  ma: '#ff5ea8',
};

export interface Patient {
  id: string;
  name: string;
  gender: '男' | '女' | '未知';
  age: number;
  patientNo: string;
  phone: string;
  diagnosis?: string;
  note?: string;
  createdAt: number;
  updatedAt: number;
  demo?: boolean;
}

/** 一张原始眼底照片（检查内的一个方位视角） */
export interface TileRecord {
  id: string;
  examId: string;
  name: string;
  width: number;
  height: number;
  /** 原始图像 Blob（PNG/JPEG），IndexedDB 可直接存储 */
  blob?: Blob;
  source: 'generated' | 'imported';
  /** 演示数据的生成参数 / 真值（算法不依赖它，仅用于精度自测） */
  gt?: TileGroundTruth;
  createdAt: number;
}

export interface SphericalPose {
  /**  gaze 方位角（弧度） */
  yaw: number;
  /** gaze 俯仰角（弧度） */
  pitch: number;
  /** 绕光轴滚转角（弧度） */
  roll: number;
  /** 针孔焦距（像素），对应 45° 视场 */
  f: number;
}

export interface TileGroundTruth {
  /** 3x3 行优先齐次矩阵：瓦片像素坐标 -> 规范球面切平面（G 画布）坐标 */
  H: number[];
  pose: SphericalPose;
  /** 瓦片中心在 G 画布中的坐标 */
  centerG: [number, number];
  /** 该瓦片可见的血管分叉点 id */
  visibleBifurcations: string[];
  /** 该瓦片可见的病灶 id */
  visibleLesions: string[];
}

export interface Exam {
  id: string;
  patientId: string;
  date: string; // YYYY-MM-DD
  eye: EyeSide;
  camera: string;
  note?: string;
  demo?: boolean;
  createdAt: number;
  tileIds: string[];
}

export interface StitchQA {
  pairCount: number;
  matchCount: number;
  inlierCount: number;
  /** 内点平均重投影误差（锚点帧，像素） */
  reprojErrorMeanPx: number;
  /** 同名血管点在拼接帧中的最大不一致（接缝错位估计，像素） */
  seamErrorMaxPx: number;
  seamErrorMeanPx: number;
  refinementIters: number;
  warnings: string[];
  durationMs: number;
}

/** 一次检查的拼接结果 */
export interface MosaicRecord {
  id: string;
  examId: string;
  patientId: string;
  /** tileId -> 3x3（瓦片像素 -> 全景画布像素，左上原点） */
  transforms: Record<string, number[]>;
  anchorTileId: string;
  mosaicWidth: number;
  mosaicHeight: number;
  /** 融合后的全景图 PNG Blob */
  panoramaBlob?: Blob;
  /** 全景图的 ImageData 尺寸信息（blob 解码后用） */
  qa: StitchQA;
  createdAt: number;
  /** 自动解剖定位结果 */
  anatomy?: AnatomyResult;
  /** 血管分析结果（摘要 + 线段） */
  vessels?: VesselAnalysisResult;
}

export interface AnatomyResult {
  disc: { x: number; y: number; rx: number; ry: number; angle: number };
  macula: { x: number; y: number; rx: number; ry: number };
  mmPerPx: number;
  gridRadiiMm: number[];
  detectedAt: number;
}

export interface VesselSegmentMetric {
  id: number;
  points: [number, number][];
  lengthPx: number;
  lengthMm: number;
  diameterMeanPx: number;
  diameterMeanMm: number;
  tortuosity: number;
}

export interface VesselAnalysisResult {
  width: number;
  height: number;
  mmPerPx: number;
  segmentCount: number;
  totalLengthPx: number;
  totalLengthMm: number;
  diameterMeanPx: number;
  diameterMedianPx: number;
  diameterP95Px: number;
  tortuosityMean: number;
  segments: VesselSegmentMetric[];
  junctionCount: number;
  analyzedAt: number;
}

/** 阅片标注（坐标统一在全景画布坐标系） */
export interface Annotation {
  id: string;
  examId: string;
  patientId: string;
  type: MarkType;
  x: number;
  y: number;
  /** 标记半径（像素） */
  r?: number;
  label?: string;
  note?: string;
  source: 'manual' | 'auto';
  /** 自动聚类簇 id —— 同一病灶跨图只对应一个 annotation */
  clusterId?: string;
  /** 该标注在各原始照片中的观测（用于溯源 / 去重证据） */
  observations?: TileObservation[];
  confidence?: number;
  createdAt: number;
  updatedAt: number;
}

export interface TileObservation {
  tileId: string;
  tileName?: string;
  x: number;
  y: number;
}

export interface LesionCluster {
  id: string;
  examId: string;
  type: LesionType;
  x: number;
  y: number;
  r: number;
  observations: TileObservation[];
  confidence: number;
}

export interface ReportStats {
  counts: Record<LesionType, number>;
  autoCounts: Record<LesionType, number>;
  manualCounts: Record<LesionType, number>;
  uniqueLesionCount: number;
  crossTileMerged: number;
  qa?: StitchQA;
  vessels?: VesselAnalysisResult;
  anatomy?: AnatomyResult;
}

export interface ReportRecord {
  id: string;
  examId: string;
  patientId: string;
  createdAt: number;
  doctorNote: string;
  stats: ReportStats;
  pngBlob?: Blob;
}

export interface AppSettings {
  theme: ThemeMode;
  viewMode: ViewMode;
  featherPx: number;
  vesselSigma: number;
  matchNccThreshold: number;
  lesionMinArea: number;
  showDebug: boolean;
  clinicianName: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  viewMode: 'natural',
  featherPx: 70,
  vesselSigma: 1.8,
  matchNccThreshold: 0.5,
  lesionMinArea: 6,
  showDebug: false,
  clinicianName: '',
};

/** 随访对比中病灶的变化状态 */
export type ChangeStatus = 'persistent' | 'new' | 'resolved';

export interface ChangeItem {
  key: string;
  type: LesionType;
  status: ChangeStatus;
  /** 对齐到 examA（基线）全景坐标系后的位置 */
  x: number;
  y: number;
  r: number;
  examAAnnotationId?: string;
  examBAnnotationId?: string;
  distancePx?: number;
}

export interface FollowupResult {
  patientId: string;
  examAId: string;
  examBId: string;
  /** B 全景 -> A 全景 的 3x3 变换 */
  alignH: number[];
  /** 对齐质量 */
  qa: { meanErrorPx: number; maxErrorPx: number; matches: number; inliers: number };
  changes: ChangeItem[];
  countsA: Record<LesionType, number>;
  countsB: Record<LesionType, number>;
  createdAt: number;
}
