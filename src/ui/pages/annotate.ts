/** 阅片标注页：病灶计数/分类、视盘黄斑分区、血管统计、手动标注与去重 */
import { h, clear } from '../dom.ts';
import { store } from '../app-state.ts';
import { annotationRepo, examRepo, patientRepo } from '../../core/storage.ts';
import { loadExamPano } from '../../services/exam-service.ts';
import { countLesions, addManualLesion } from '../../core/lesion.ts';
import { classifyZone, standardZones } from '../../core/landmark.ts';
import { buildReportHtml, openReportWindow } from '../../core/report.ts';
import { vToPanorama, panoramaToV } from '../../core/camera.ts';
import { uid } from '../../core/rng.ts';
import type { LesionKind, AnnotationRecord } from '../../core/types.ts';

const KIND_LABEL: Record<LesionKind, string> = {
  hemorrhage: '出血',
  exudate: '渗出',
  microaneurysm: '微血管瘤',
};

export async function renderAnnotate(root: HTMLElement) {
  const examId = store.get().selectedExamId;
  clear(root);
  if (!examId) {
    root.append(h('div', { class: 'card empty' }, '请先选择一次检查'));
    return;
  }
  const loaded = await loadExamPano(examId);
  if (!loaded) {
    root.append(h('div', { class: 'card empty' }, '全景数据缺失'));
    return;
  }
  const anns = await annotationRepo.listByExam(examId);
  let ann: AnnotationRecord = anns[0] ?? {
    id: uid('ann'), examId, panoId: loaded.pano.id, lesions: [],
    opticDisc: null, macula: null, vesselStats: undefined, updatedAt: Date.now(),
  };
  const { raster, pano } = loaded;

  const canvas = document.createElement('canvas');
  canvas.width = raster.width;
  canvas.height = raster.height;
  const ctx = canvas.getContext('2d')!;
  const colors: Record<LesionKind, string> = {
    hemorrhage: '#e06666', exudate: '#e8d060', microaneurysm: '#d98ad0',
  };

  const draw = () => {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height), 0, 0);
    // 分区参考（若有视盘黄斑）
    if (ann.opticDisc && ann.macula) {
      const landmarks = { opticDisc: ann.opticDisc, macula: ann.macula, discDiameterRad: 0.05 };
      ctx.strokeStyle = 'rgba(90,200,255,0.5)';
      ctx.lineWidth = 1.5;
      for (const zone of standardZones()) {
        ctx.beginPath();
        // 简化：用分区中心画参考圈
        const c = vToPanorama(landmarks.macula, pano.geometry);
        ctx.arc(c.x, c.y, 40 + (zone.name.includes('外') ? 50 : zone.name.includes('中') ? 25 : 0), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // 病灶
    for (const l of ann.lesions) {
      const px = vToPanorama(l.v, pano.geometry);
      ctx.beginPath();
      ctx.arc(px.x, px.y, Math.max(4, l.r), 0, Math.PI * 2);
      ctx.strokeStyle = colors[l.kind];
      ctx.lineWidth = 2;
      ctx.stroke();
      if (l.source === 'manual') {
        ctx.fillStyle = colors[l.kind];
        ctx.fillText('手', px.x + l.r + 2, px.y);
      }
    }
  };
  draw();

  // 统计面板
  const statsDiv = h('div', {});
  const refreshStats = () => {
    const c = countLesions(ann.lesions);
    const zoneCount: Record<string, number> = {};
    if (ann.opticDisc && ann.macula) {
      for (const l of ann.lesions) {
        const z = classifyZone(l.v, {
          opticDisc: ann.opticDisc, macula: ann.macula, discDiameterRad: 0.05,
        });
        zoneCount[z] = (zoneCount[z] ?? 0) + 1;
      }
    }
    clear(statsDiv);
    statsDiv.append(
      h('div', { class: 'grid cols-3' },
        statCard('出血', c.hemorrhage, 'tag-hemorrhage'),
        statCard('渗出', c.exudate, 'tag-exudate'),
        statCard('微血管瘤', c.microaneurysm, 'tag-microaneurysm'),
      ),
      h('h2', {}, '血管形态学'),
      h('div', { class: 'muted' }, ann.vesselStats
        ? `总长度 ${ann.vesselStats.totalLengthPx.toFixed(0)}px · 平均直径 ${ann.vesselStats.meanDiameterPx.toFixed(2)}px · 弯曲度 ${ann.vesselStats.meanTortuosity.toFixed(3)} · 分叉 ${ann.vesselStats.bifurcationCount} · 血管段 ${ann.vesselStats.segmentCount}`
        : '暂无血管统计（重新分析后生成）'),
      h('h2', {}, '标准分区分布'),
      h('div', { class: 'muted' }, Object.keys(zoneCount).length
        ? Object.entries(zoneCount).map(([z, n]) => h('span', { class: 'pill', style: 'margin:3px' }, `${z}: ${n}`)) as unknown as HTMLElement
        : '需先定位视盘与黄斑'),
    );
  };
  refreshStats();

  // 手动标注：点击画布添加
  let selectedKind: LesionKind = 'hemorrhage';
  canvas.style.cursor = 'crosshair';
  canvas.addEventListener('click', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    const v = panoramaToV(x, y, pano.geometry);
    ann.lesions = addManualLesion(ann.lesions, selectedKind, v, pano.geometry, 6, store.get().settings.lesionMergeAngle);
    ann.updatedAt = Date.now();
    annotationRepo.save(ann);
    draw();
    refreshStats();
    store.toast('已添加标注（同类近邻自动去重）');
  });

  const kindSelect = document.createElement('select');
  (Object.keys(KIND_LABEL) as LesionKind[]).forEach((k) => {
    const o = document.createElement('option');
    o.value = k; o.textContent = KIND_LABEL[k];
    kindSelect.append(o);
  });
  kindSelect.addEventListener('change', () => (selectedKind = kindSelect.value as LesionKind));

  clear(root);
  const reportBtn = h('button', { class: 'secondary' }, '导出阅片报告');
  reportBtn.addEventListener('click', async () => {
    const exam = await examRepo.get(examId);
    const patient = exam ? await patientRepo.get(exam.patientId) : undefined;
    if (!exam || !patient) {
      store.toast('报告数据缺失');
      return;
    }
    const html = buildReportHtml({
      patient,
      exam,
      pano: pano,
      annotation: ann,
      footer: store.get().settings.reportFooter,
    });
    openReportWindow(html);
  });

  root.append(
    h('div', { class: 'card' },
      h('div', { class: 'flex-between' },
        h('h1', { style: 'margin:0' }, '阅片标注'),
        h('div', { class: 'form-row', style: 'margin:0' },
          h('label', {}, '标注类型'), kindSelect,
          reportBtn,
        ),
      ),
      h('p', { class: 'muted', style: 'margin:4px 0' }, '点击全景添加，球面去重保证不重复计数'),
      h('div', { class: 'canvas-wrap' }, canvas),
    ),
    h('div', { class: 'card' }, statsDiv),
  );
}

function statCard(label: string, value: number, cls: string) {
  return h('div', { class: 'card', style: 'margin:0;text-align:center' },
    h('div', { class: 'stat ' + cls }, String(value)),
    h('div', { class: 'stat-label' }, label),
  );
}
