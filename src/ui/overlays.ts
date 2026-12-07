// 2D 叠加层绘制：病灶标注、ETDRS 分区、血管骨架（供 WebGL 查看器叠加与报告合成复用）
import type { Annotation, AnatomyResult, VesselAnalysisResult, LesionType } from '../core/types';
import { LESION_COLOR } from '../core/types';
import type { ViewTransform } from './viewer';

export function drawMarkerScreen(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  type: LesionType,
  rPx: number,
  selected: boolean,
): void {
  const color = LESION_COLOR[type];
  ctx.save();
  ctx.lineWidth = selected ? 3 : 2;
  if (type === 'hemorrhage') {
    ctx.beginPath();
    ctx.arc(sx, sy, Math.max(7, rPx), 0, Math.PI * 2);
    ctx.fillStyle = color + '33';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  } else if (type === 'exudate') {
    const r = Math.max(8, rPx);
    ctx.beginPath();
    ctx.moveTo(sx, sy - r);
    ctx.lineTo(sx + r, sy);
    ctx.lineTo(sx, sy + r);
    ctx.lineTo(sx - r, sy);
    ctx.closePath();
    ctx.fillStyle = color + '40';
    ctx.fill();
    ctx.strokeStyle = '#b8860b';
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(sx, sy, Math.max(5, rPx * 0.8), 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  if (selected) {
    ctx.beginPath();
    ctx.arc(sx, sy, Math.max(14, rPx + 7), 0, Math.PI * 2);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

export function drawAnnotationsOverlay(
  ctx: CanvasRenderingContext2D,
  view: ViewTransform,
  anns: Annotation[],
  selectedId: string | null,
): void {
  for (const a of anns) {
    if (a.type !== 'hemorrhage' && a.type !== 'exudate' && a.type !== 'ma') continue;
    const [sx, sy] = view.toScreen(a.x, a.y);
    if (sx < -40 || sy < -40 || sx > view.cssW + 40 || sy > view.cssH + 40) continue;
    const rScreen = Math.max(6, (a.r ?? 10) * view.scale);
    drawMarkerScreen(ctx, sx, sy, a.type as LesionType, rScreen, a.id === selectedId);
    if (a.source === 'auto' && a.observations && a.observations.length > 1) {
      ctx.save();
      ctx.font = '10px sans-serif';
      ctx.fillStyle = '#22c55e';
      ctx.fillText(`×${a.observations.length}`, sx + rScreen + 3, sy - rScreen);
      ctx.restore();
    }
  }
}

/** 在世界坐标变换已设置的 ctx 上直接绘制标注（报告合成用） */
export function drawAnnotationsWorld(ctx: CanvasRenderingContext2D, anns: Annotation[]): void {
  for (const a of anns) {
    if (a.type !== 'hemorrhage' && a.type !== 'exudate' && a.type !== 'ma') continue;
    ctx.save();
    ctx.translate(a.x, a.y);
    const r = a.r ?? 10;
    const color = LESION_COLOR[a.type as LesionType];
    ctx.lineWidth = 2.5;
    if (a.type === 'hemorrhage') {
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = color + '33'; ctx.fill();
      ctx.strokeStyle = color; ctx.stroke();
    } else if (a.type === 'exudate') {
      ctx.beginPath();
      ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0); ctx.closePath();
      ctx.fillStyle = color + '40'; ctx.fill();
      ctx.strokeStyle = '#b8860b'; ctx.stroke();
    } else {
      ctx.beginPath(); ctx.arc(0, 0, Math.max(4, r * 0.8), 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    ctx.restore();
  }
}

export function drawZonesOverlay(
  ctx: CanvasRenderingContext2D,
  view: ViewTransform,
  anat: AnatomyResult,
): void {
  const { disc, macula, mmPerPx, gridRadiiMm } = anat;
  const S = view.scale;
  ctx.save();
  // 视盘
  let [dx, dy] = view.toScreen(disc.x, disc.y);
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(dx, dy, disc.rx * S, disc.ry * S, -disc.angle, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#f59e0b';
  ctx.font = '600 12px sans-serif';
  ctx.fillText('视盘 OD', dx + disc.rx * S + 6, dy - disc.ry * S);
  // 黄斑 + ETDRS 九分区（以黄斑为中心，半径 mm->px）
  [dx, dy] = view.toScreen(macula.x, macula.y);
  const pxPerMm = 1 / mmPerPx;
  ctx.strokeStyle = 'rgba(56,189,248,.9)';
  ctx.lineWidth = 1.6;
  for (const rMm of gridRadiiMm) {
    const rPx = rMm * pxPerMm * S;
    ctx.beginPath();
    ctx.arc(dx, dy, rPx, 0, Math.PI * 2);
    ctx.stroke();
  }
  // 十字象限线（外环半径）
  const outer = gridRadiiMm[gridRadiiMm.length - 1] * pxPerMm * S;
  ctx.beginPath();
  ctx.moveTo(dx - outer, dy); ctx.lineTo(dx + outer, dy);
  ctx.moveTo(dx, dy - outer); ctx.lineTo(dx, dy + outer);
  ctx.stroke();
  ctx.fillStyle = '#38bdf8';
  ctx.font = '600 12px sans-serif';
  ctx.fillText('黄斑 / ETDRS 分区', dx + 6, dy - outer - 6);
  // 中心凹
  ctx.beginPath();
  ctx.arc(dx, dy, 3 * S + 2, 0, Math.PI * 2);
  ctx.fillStyle = '#38bdf8';
  ctx.fill();
  ctx.restore();
}

export function drawVesselsOverlay(
  ctx: CanvasRenderingContext2D,
  view: ViewTransform,
  vessels: VesselAnalysisResult,
): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(74,222,128,.55)';
  ctx.lineWidth = Math.max(0.8, view.scale * 1.2);
  ctx.beginPath();
  for (const seg of vessels.segments) {
    for (let i = 0; i < seg.points.length; i++) {
      const [sx, sy] = view.toScreen(seg.points[i][0], seg.points[i][1]);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
  }
  ctx.stroke();
  ctx.restore();
}
