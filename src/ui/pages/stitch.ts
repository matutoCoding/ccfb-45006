/** 拼接工作台：WebGL2 全景渲染、视图切换、平移缩放、质量指标 */
import { h, clear } from '../dom.ts';
import { store } from '../app-state.ts';
import { examRepo } from '../../core/storage.ts';
import { loadExamPano } from '../../services/exam-service.ts';
import { PanoRenderer } from '../../webgl/pano-renderer.ts';
import { renderView } from '../../core/view-modes.ts';
import type { RasterImage, ViewMode } from '../../core/types.ts';

const MODES: { key: ViewMode; label: string }[] = [
  { key: 'natural', label: '自然' },
  { key: 'green', label: '绿通道' },
  { key: 'enhanced', label: '增强' },
  { key: 'pseudocolor', label: '伪彩' },
];

export async function renderStitch(root: HTMLElement) {
  const s = store.get();
  const examId = s.selectedExamId;
  clear(root);
  if (!examId) {
    root.append(h('div', { class: 'card empty' }, '请先选择一次检查'));
    return;
  }
  const exam = await examRepo.get(examId);
  const loaded = await loadExamPano(examId);
  if (!loaded) {
    root.append(h('div', { class: 'card empty' }, '全景数据缺失'));
    return;
  }

  const card = h('div', { class: 'card' });
  const canvas = document.createElement('canvas');
  canvas.width = loaded.raster.width;
  canvas.height = loaded.raster.height;
  const canvasWrap = h('div', { class: 'canvas-wrap' }, canvas);

  let renderer: PanoRenderer;
  try {
    renderer = new PanoRenderer(canvas);
  } catch (e) {
    card.append(h('div', { class: 'empty' }, 'WebGL2 初始化失败: ' + (e as Error).message));
    root.append(card);
    return;
  }
  // 初始按设置的默认视图渲染
  let baseImage: RasterImage = loaded.raster;
  let currentMode: ViewMode = store.get().viewMode;
  renderer.setImage(baseImage);
  renderer.setMode(currentMode);

  // 视图切换（CPU 渲染后上传纹理）
  const modeButtons = MODES.map((m) => {
    const btn = h('button', { class: 'secondary' + (m.key === currentMode ? ' active' : '') }, m.label);
    btn.addEventListener('click', async () => {
      currentMode = m.key;
      store.set({ viewMode: m.key });
      modeButtons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const img = m.key === 'natural' ? baseImage : renderView(baseImage, m.key);
      renderer.setImage(img);
      renderer.setMode('natural');
    });
    return btn;
  });

  // 平移缩放交互
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('mousedown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
  window.addEventListener('mouseup', () => (dragging = false));
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    renderer.setPan((e.clientX - lastX) / canvas.clientWidth, (lastY - e.clientY) / canvas.clientHeight);
    lastX = e.clientX;
    lastY = e.clientY;
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    renderer.setScale(renderer.getScale() * (e.deltaY < 0 ? 1.12 : 0.89));
  }, { passive: false });

  // 质量指标
  const pano = loaded.pano;
  const metrics = h('div', { class: 'grid cols-3' },
    metric('全景尺寸', `${pano.width} × ${pano.height}`),
    metric('接缝 RMS', `${pano.seamRmsPx.toFixed(2)} px`, pano.seamRmsPx < 12),
    metric('融合方式', store.get().settings.blendMode === 'twoband' ? '两带融合' : '羽化融合'),
  );

  const alignList = h('div', {});
  const resRows: HTMLElement[] = [];
  for (const r of (pano.residuals ?? []).slice(0, 8)) {
    resRows.push(
      h('tr', {},
        h('td', {}, `tile ${r.pair[0]}–${r.pair[1]}`),
        h('td', {}, String(r.inliers)),
        h('td', {}, r.rmsPx.toFixed(2) + ' px'),
      ),
    );
  }
  const tableEl = h('table', {},
    h('thead', {},
      h('tr', {}, h('th', {}, '相邻照片'), h('th', {}, '内点'), h('th', {}, 'RMS')),
    ),
  );
  const tbodyEl = h('tbody');
  if (resRows.length) {
    tbodyEl.append(...resRows);
  } else {
    tbodyEl.append(h('tr', {}, h('td', { class: 'muted', colspan: '3' }, '稀疏分叉不足，以块匹配 NCC 为准')));
  }
  tableEl.append(tbodyEl);
  alignList.append(h('h2', {}, '配准残差（分叉点校验）'), tableEl);

  card.append(
    h('div', { class: 'flex-between' },
      h('h1', { style: 'margin:0' }, `拼接全景 · ${exam?.label ?? ''}`),
      h('span', { class: 'muted' }, '拖拽平移 · 滚轮缩放'),
    ),
    h('div', { class: 'toolbar' }, ...modeButtons,
      h('button', { class: 'secondary', onClick: () => renderer.resetView() }, '重置视图'),
    ),
    canvasWrap,
    h('div', { class: 'legend' },
      h('span', { style: 'color:#e06666' }, '出血'),
      h('span', { style: 'color:#e8d060' }, '渗出'),
      h('span', { style: 'color:#d98ad0' }, '微血管瘤'),
    ),
    metrics,
    alignList,
  );
  root.append(card);
}

function metric(label: string, value: string, good?: boolean) {
  return h('div', { class: 'card', style: 'margin:0' },
    h('div', { class: 'stat' + (good === false ? '' : '') }, value),
    h('div', { class: 'stat-label' }, label),
  );
}
