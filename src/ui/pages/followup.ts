/** 随访对比页：两次检查对齐，高亮新增/消退/持续病灶 */
import { h, clear } from '../dom.ts';
import { store } from '../app-state.ts';
import { examRepo, annotationRepo } from '../../core/storage.ts';
import { loadExamPano } from '../../services/exam-service.ts';
import { compareFollowup } from '../../core/followup.ts';
import { vToPanorama } from '../../core/camera.ts';
import type { LesionStatus } from '../../core/types.ts';

const STATUS_LABEL: Record<LesionStatus, { text: string; color: string }> = {
  new: { text: '新增', color: '#e06666' },
  resolved: { text: '消退', color: '#7a8896' },
  persistent: { text: '持续', color: '#5fb878' },
};

export async function renderFollowup(root: HTMLElement) {
  const patientId = store.get().selectedPatientId ?? store.get().patients[0]?.id;
  clear(root);
  if (!patientId) {
    root.append(h('div', { class: 'card empty' }, '请先选择病人'));
    return;
  }
  const exams = await examRepo.listByPatient(patientId);
  if (exams.length < 2) {
    root.append(h('div', { class: 'card empty' }, '需要至少两次检查才能对比，请先在检查管理页追加随访'));
    return;
  }
  const prev = exams[0];
  const curr = exams[exams.length - 1];
  const prevLoaded = await loadExamPano(prev.id);
  const currLoaded = await loadExamPano(curr.id);
  if (!prevLoaded || !currLoaded) {
    root.append(h('div', { class: 'card empty' }, '全景数据缺失'));
    return;
  }
  const prevAnns = (await annotationRepo.listByExam(prev.id))[0];
  const currAnns = (await annotationRepo.listByExam(curr.id))[0];

  const result = compareFollowup(
    {
      prevPano: prevLoaded.raster,
      prevCameras: prevLoaded.pano.cameras,
      prevLesions: prevAnns?.lesions ?? [],
      currPano: currLoaded.raster,
      currCameras: currLoaded.pano.cameras,
      currLesions: currAnns?.lesions ?? [],
      tileWidth: prevLoaded.raster.width,
      tileHeight: prevLoaded.raster.height,
    },
    store.get().settings.lesionMergeAngle,
  );

  // 在当前全景上叠加状态颜色
  const canvas = document.createElement('canvas');
  canvas.width = currLoaded.raster.width;
  canvas.height = currLoaded.raster.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(currLoaded.raster.data), canvas.width, canvas.height), 0, 0);
  for (const l of result.lesions) {
    if (!l.status) continue;
    const p = vToPanorama(l.v, currLoaded.pano.geometry);
    const meta = STATUS_LABEL[l.status];
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(5, l.r + 1), 0, Math.PI * 2);
    ctx.strokeStyle = meta.color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  const counts: Record<LesionStatus, number> = {
    new: result.newCount, resolved: result.resolvedCount, persistent: result.persistentCount,
  };
  const rows = result.lesions.map((l) =>
    h('tr', {},
      h('td', {}, l.id.slice(0, 10)),
      h('td', {}, l.kind),
      h('td', {}, h('span', {
        class: 'pill',
        style: `color:${STATUS_LABEL[l.status ?? 'persistent'].color};border-color:${STATUS_LABEL[l.status ?? 'persistent'].color}`,
      }, STATUS_LABEL[l.status ?? 'persistent'].text)),
      h('td', {}, l.matchedId ? l.matchedId.slice(0, 10) : '—'),
    ),
  );

  clear(root);
  root.append(
    h('div', { class: 'card' },
      h('h1', {}, '随访对比'),
      h('p', { class: 'muted' }, `${prev.label} → ${curr.label}，球面对齐后按角距离匹配同类别病灶`),
      h('div', { class: 'grid cols-3' },
        stat('新增', counts.new, '#e06666'),
        stat('消退', counts.resolved, '#7a8896'),
        stat('持续', counts.persistent, '#5fb878'),
      ),
      h('div', { class: 'canvas-wrap' }, canvas),
      h('div', { class: 'legend' },
        h('span', { style: 'color:#e06666' }, '新增病灶'),
        h('span', { style: 'color:#7a8896' }, '消退病灶'),
        h('span', { style: 'color:#5fb878' }, '持续病灶'),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', {}, '病灶演变明细'),
      h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, '病灶'), h('th', {}, '类型'), h('th', {}, '状态'), h('th', {}, '匹配旧病灶'))),
        h('tbody', {}, ...rows),
      ),
    ),
  );
}

function stat(label: string, value: number, color: string) {
  return h('div', { class: 'card', style: 'margin:0;text-align:center' },
    h('div', { class: 'stat', style: `color:${color}` }, String(value)),
    h('div', { class: 'stat-label' }, label),
  );
}
