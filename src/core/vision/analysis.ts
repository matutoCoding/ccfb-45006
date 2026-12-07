// 全景图血管自动分割与度量（直径、弯曲度、长度）
import { RgbaImage } from './image';
import { extractVesselFeatures, measureVessels } from './vessel';
import { detectAnatomy } from './anatomy';
import type { VesselAnalysisResult, VesselSegmentMetric, AnatomyResult } from '../types';

/** 对全景图执行血管分割 + 度量；mmPerPx 可来自解剖定位 */
export function analyzePanoramaVessels(
  img: RgbaImage,
  mmPerPx?: number,
  now = Date.now(),
): { vessels: VesselAnalysisResult; anatomy: AnatomyResult } {
  const anatomy = detectAnatomy(img, now);
  const scale = mmPerPx ?? anatomy.mmPerPx;
  const feat = extractVesselFeatures(img, { sigma: 1.8, minJunctionScore: 0.1 });
  const metrics = measureVessels(
    feat.mask,
    feat.skeleton,
    img.width,
    img.height,
    feat.junctions,
    scale,
  );
  const segments: VesselSegmentMetric[] = metrics.segments.map((s, i) => ({
    id: i,
    points: s.points,
    lengthPx: s.lengthPx / scale,
    lengthMm: s.lengthPx, // measureVessels 已乘 mmPerPx
    diameterMeanPx: s.diameterMeanPx / scale,
    diameterMeanMm: s.diameterMeanPx,
    tortuosity: s.tortuosity,
  }));
  const vessels: VesselAnalysisResult = {
    width: img.width,
    height: img.height,
    mmPerPx: scale,
    segmentCount: segments.length,
    totalLengthPx: metrics.totalLengthPx,
    totalLengthMm: metrics.totalLengthPx * scale,
    diameterMeanPx: metrics.diameterMeanPx,
    diameterMedianPx: metrics.diameterMedianPx,
    diameterP95Px: metrics.diameterP95Px,
    tortuosityMean: metrics.tortuosityMean,
    segments,
    junctionCount: metrics.junctionCount,
    analyzedAt: now,
  };
  return { vessels, anatomy };
}
