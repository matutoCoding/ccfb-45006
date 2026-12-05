/**
 * 全局共享类型。
 * 纯数据，无 DOM 依赖，可被 Node 测试直接引用。
 */

/** 灰度图与位图结构定义在 raster.ts，这里统一转出便于各模块引用 */
export type { GrayImage, FloatBuffer } from './raster.ts';

/** 8 位 RGBA 位图（worker / Node / Canvas 通用） */
export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface Point2 {
  x: number;
  y: number;
}

/** 三维单位向量 / 一般向量，使用元组减少对象分配 */
export type Vec3 = [number, number, number];

/** 行主序 3x3 矩阵，长度 9 */
export type Mat3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

/** 四元数 [x, y, z, w] */
export type Quat = [number, number, number, number];

export type LesionKind = 'hemorrhage' | 'exudate' | 'microaneurysm';

export type LesionStatus = 'persistent' | 'new' | 'resolved';

/** 病灶标注：球面向量 v 为规范坐标，x/y 为某张全景图上的投影像素 */
export interface Lesion {
  id: string;
  kind: LesionKind;
  /** 球面单位向量（眼底球坐标，规范位置） */
  v: Vec3;
  /** 当前全景图投影像素（渲染时按 pano 几何重算并缓存） */
  x: number;
  y: number;
  /** 半径（像素） */
  r: number;
  source: 'auto' | 'manual';
  /** 随访状态 */
  status?: LesionStatus;
  /** 随访匹配到的另一检查病灶 id */
  matchedId?: string;
  note?: string;
}

/** 血管分叉点（配准特征） */
export interface Bifurcation {
  x: number;
  y: number;
  /** 骨架上分出的支方向（弧度，图像坐标系） */
  arms: number[];
  /** 各支从分叉点追踪到的长度（像素），与 arms 对应 */
  armLengths: number[];
  /** 旋转归一化描述子 */
  descriptor: number[];
}

/** 2D 相似变换: q = s R(rot) p + t */
export interface Similarity {
  scale: number;
  rot: number;
  tx: number;
  ty: number;
}

/** 针孔式眼底相机位姿（gnomonic 投影） */
export interface CameraPose {
  /** 中心视线单位向量 */
  center: Vec3;
  /** 图像上方对应的单位向量，与 center 正交 */
  up: Vec3;
  /** 右方向 = center × up（自动派生，保存以便复用） */
  right: Vec3;
  /** 水平方向半视场角（弧度），45° 相机全画面对角线约 45°，这里指半角 */
  halfFov: number;
}

/** 等距柱状全景图几何 */
export interface PanoGeometry {
  width: number;
  thetaMin: number;
  thetaMax: number;
  height: number;
  phiMin: number;
  phiMax: number;
}

export interface Patient {
  id: string;
  name: string;
  gender: '男' | '女' | '未知';
  age: number;
  mrNumber: string;
  note: string;
  createdAt: number;
}

export interface TileRecord {
  id: string;
  examId: string;
  index: number;
  label: string;
  width: number;
  height: number;
  /** IndexedDB 中的 blob key */
  blobKey: string;
  /** 合成数据的真值相机（仅测试数据存在） */
  truthCamera?: CameraPose;
}

export interface Exam {
  id: string;
  patientId: string;
  takenAt: number;
  label: string;
  tileIds: string[];
  panoId?: string;
  note?: string;
}

export interface StitchResidual {
  pair: [number, number];
  inliers: number;
  /** 匹配特征点重投影误差（像素，RMS） */
  rmsPx: number;
  /** 接缝处真值血管错位（像素，RMS），合成数据可算 */
  seamErrorPx?: number;
}

export interface PanoRecord {
  id: string;
  examId: string;
  geometry: PanoGeometry;
  blobKey: string;
  /** 恢复出的各 tile 相机位姿 */
  cameras: CameraPose[];
  residuals: StitchResidual[];
  /** 接缝综合误差（像素 RMS） */
  seamRmsPx: number;
  width: number;
  height: number;
  createdAt: number;
}

export interface AnnotationRecord {
  id: string;
  examId: string;
  panoId: string;
  lesions: Lesion[];
  /** 视盘位置（球面向量） */
  opticDisc: Vec3 | null;
  /** 黄斑位置（球面向量） */
  macula: Vec3 | null;
  /** 血管统计 */
  vesselStats?: VesselStats;
  updatedAt: number;
}

export interface VesselStats {
  totalLengthPx: number;
  meanDiameterPx: number;
  meanTortuosity: number;
  maxTortuosity: number;
  segmentCount: number;
  bifurcationCount: number;
}

export interface AppSettings {
  id: 'singleton';
  /** 接缝融合方式 */
  blendMode: 'feather' | 'twoband';
  /** ECC 精配准迭代上限 */
  eccIterations: number;
  /** RANSAC 迭代次数 */
  ransacIterations: number;
  /** 病灶去重角距离阈值（弧度） */
  lesionMergeAngle: number;
  /** 视图默认模式 */
  defaultViewMode: ViewMode;
  /** 报告页脚 */
  reportFooter: string;
}

export type ViewMode = 'natural' | 'green' | 'enhanced' | 'pseudocolor';

export interface StitchProgress {
  phase: string;
  ratio: number;
}
