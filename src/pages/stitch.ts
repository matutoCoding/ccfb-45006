// 页面：拼接配准（触发 Worker 配准+融合，WebGL2 查看全景，展示对齐 QA）
import type { AppCtx } from '../app';
import type { Exam, MosaicRecord, ViewMode } from '../core/types';
import { el, clear, toast, badge, downloadBlob } from '../ui/dom';
import { FundusViewer, type ViewTransform } from '../ui/viewer';
import { runStitchForExam, getMosaicCanvas } from '../core/services';
import { applyH } from '../core/math';
import type { RegisterBlendResult } from '../core/workerClient';

export function mountStitch(container: HTMLElement, ctx: AppCtx, param?: string): () => void {
  const root = el('div', { class: 'page' });
  container.appendChild(root);
  let viewer: FundusViewer | null = null;
  let exam: Exam | null = null;
  let mosaic: MosaicRecord | null = null;
  let lastResult: RegisterBlendResult | null = null;
  let showKeypoints = true;
  let running = false;

  const stageHost = el('div', { class: 'viewer-stage', id: 'stitch-stage' });
  const panel = el('div', { class: 'side-panel' });
  const layout = el('div', { class: 'viewer-layout' }, [stageHost, panel]);
  root.appendChild(layout);

  // 初始化查看器（先放一个 1x1 占位，等全景）
  try {
    viewer = new FundusViewer(stageHost);
    viewer.setMode(ctx.settings.viewMode);
    viewer.overlayRenderer = (c, view) => drawOverlay(c, view);
  } catch (err) {
    stageHost.appendChild(el('div', { class: 'empty' }, `WebGL2 初始化失败：${err instanceof Error ? err.message : String(err)}`));
  }

  function drawOverlay(c: CanvasRenderingContext2D, view: ViewTransform): void {
    if (!showKeypoints || !lastResult || !viewer) return;
    c.save();
    for (const t of lastResult.keypoints) {
      const H = lastResult!.transforms[t.id];
      if (!H) continue;
      for (const kp of t.keypoints) {
        const [mx, my] = applyH(H as unknown as number[], kp.x, kp.y);
        const [sx, sy] = view.toScreen(mx, my);
        if (sx < -20 || sy < -20 || sx > view.cssW + 20 || sy > view.cssH + 20) continue;
        c.beginPath();
        c.arc(sx, sy, kp.arms >= 3 ? 4.5 : 3, 0, Math.PI * 2);
        c.strokeStyle = kp.arms >= 3 ? '#22d3ee' : 'rgba(34,211,238,.55)';
        c.lineWidth = kp.arms >= 3 ? 1.8 : 1.2;
        c.stroke();
      }
    }
    c.restore();
  }

  async function resolveExam(examId?: string): Promise<Exam | null> {
    if (examId) {
      const e = await ctx.db.getExam(examId);
      if (e) return e;
    }
    // 否则取最近一个有照片的检查
    const exams = (await ctx.db.listExams()).sort((a, b) => b.createdAt - a.createdAt);
    for (const e of exams) {
      const tiles = await ctx.db.listTilesByExam(e.id);
      if (tiles.length >= 2) return e;
    }
    return exams[0] ?? null;
  }

  async function init(): Promise<void> {
    exam = await resolveExam(param);
    if (!exam) {
      renderPanel();
      return;
    }
    const existing = await getMosaicCanvas(exam.id);
    if (existing && viewer) {
      mosaic = existing.mosaic;
      viewer.setPanorama(existing.canvas, existing.canvas.width, existing.canvas.height);
    }
    renderPanel();
  }

  function qaRows(m: MosaicRecord | null, r: RegisterBlendResult | null): HTMLElement {
    const qa = m?.qa ?? r?.qa ?? null;
    if (!qa) return el('div', { class: 'text-sm text-mute' }, '尚未拼接');
    const rows: Array<[string, string, string?]> = [
      ['有效配准对', String(qa.pairCount)],
      ['匹配点总数', String(qa.matchCount)],
      ['内点数', String(qa.inlierCount)],
      ['内点重投影均值', `${qa.reprojErrorMeanPx.toFixed(2)} px`],
      ['接缝错位均值（分叉）', `${qa.seamErrorMeanPx.toFixed(2)} px`, qa.seamErrorMeanPx < 3 ? 'pass' : 'warn'],
      ['接缝错位最大', `${qa.seamErrorMaxPx.toFixed(2)} px`, qa.seamErrorMaxPx < 6 ? 'pass' : 'warn'],
      ['配准耗时', `${(qa.durationMs / 1000).toFixed(1)} s`],
    ];
    return el('div', {}, rows.map(([k, v, cls]) =>
      el('div', { class: 'metric-row' }, [
        el('span', { class: 'text-soft' }, k),
        el('span', { class: `v ${cls ?? ''}` }, v),
      ]),
    ));
  }

  async function renderPanel(): Promise<void> {
    clear(panel);
    if (!exam) {
      panel.appendChild(el('div', { class: 'side-section' }, [
        el('h4', {}, '拼接配准'),
        el('p', { class: 'text-sm text-soft' }, '还没有可用的检查。请先在「检查管理」创建检查并导入至少 2 张有重叠的眼底照片。'),
        el('button', { class: 'btn btn-primary', style: { width: '100%' }, onClick: () => ctx.navigate('#/exams') }, '前往检查管理'),
      ]));
      return;
    }

    const patient = exam ? await ctx.db.getPatient(exam.patientId) : null;
    const examSelect = el('select', { class: 'input' }, []);
    void (async () => {
      const exams = (await ctx.db.listExamsByPatient(exam!.patientId)).sort((a, b) => b.date.localeCompare(a.date));
      examSelect.innerHTML = '';
      for (const e of exams) examSelect.appendChild(el('option', { value: e.id, selected: e.id === exam!.id }, `${e.date} ${e.eye}`));
      examSelect.addEventListener('change', () => {
        ctx.navigate(`#/stitch/${encodeURIComponent(examSelect.value)}`);
      });
    })();

    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '检查'),
      el('div', { class: 'text-sm fw-700 mb-2' }, `${patient?.name ?? ''} · ${exam.date} ${exam.eye === 'OD' ? '右眼' : '左眼'}`),
      examSelect,
      el('div', { class: 'text-sm text-mute mt-2' }, exam.camera || '眼底照相机'),
    ]));

    // 操作
    const runBtn = el('button', {
      class: 'btn btn-primary', style: { width: '100%', marginBottom: '8px' },
      disabled: running ? true : false,
      onClick: () => doStitch(),
    }, running ? '配准中…' : (mosaic ? '🔄 重新配准拼接' : '▶ 开始配准拼接')) as HTMLButtonElement;
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '配准与融合'),
      runBtn,
      el('div', { id: 'stitch-progress-host' }, running ? progressBlock(0, '初始化…') : null),
      el('div', { class: 'log-box mt-2', id: 'stitch-log', style: { display: running || lastResult ? 'block' : 'none' } }, ''),
      el('div', { class: 'text-sm text-mute mt-2' }, '配准在 Web Worker 中运行：血管分叉匹配 → RANSAC 仿射 → ECC 亚像素精化 → Laplacian 多频段融合。'),
    ]));

    // 视图模式
    const modes: Array<[ViewMode, string]> = [['natural', '原色'], ['contrast', '增强'], ['green', '绿通道'], ['pseudo', '伪彩']];
    const seg = el('div', { class: 'seg', style: { width: '100%', justifyContent: 'space-between' } });
    for (const [m, label] of modes) {
      const b = el('button', { class: ctx.settings.viewMode === m ? 'active' : '', onClick: () => {
        ctx.setSettings({ viewMode: m });
        viewer?.setMode(m);
        renderPanel();
      } }, label);
      seg.appendChild(b);
    }
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '看法切换'),
      seg,
      el('div', { class: 'flex gap-2 mt-3' }, [
        el('button', { class: 'btn btn-sm', onClick: () => viewer?.zoomBy(1.3) }, '＋'),
        el('button', { class: 'btn btn-sm', onClick: () => viewer?.zoomBy(1 / 1.3) }, '－'),
        el('button', { class: 'btn btn-sm', style: { flex: '1' }, onClick: () => viewer?.fit() }, '适应窗口'),
      ]),
      el('label', { class: 'flex items-center gap-2 mt-3', style: { cursor: 'pointer', fontSize: '13px' } }, [
        el('input', { type: 'checkbox', checked: showKeypoints ? 'checked' : undefined, onChange: (e: Event) => {
          showKeypoints = (e.target as HTMLInputElement).checked;
          viewer?.redrawOverlay();
        } }),
        '显示血管分叉配准点',
      ]),
    ]));

    // QA
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '对齐质量'),
      qaRows(mosaic, lastResult),
      mosaic?.qa.warnings?.length ? el('div', { class: 'mt-2' }, mosaic.qa.warnings.map((w) => el('div', { class: 'text-sm', style: { color: 'var(--warn)' } }, '⚠ ' + w))) : null,
    ]));

    // 后续操作
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '下一步'),
      el('div', { class: 'flex gap-2', style: { flexWrap: 'wrap' } }, [
        el('button', { class: 'btn btn-sm btn-primary', onClick: () => exam && ctx.navigate(`#/reading/${encodeURIComponent(exam.id)}`) }, '✏️ 进入阅片标注'),
        el('button', {
          class: 'btn btn-sm',
          disabled: !mosaic?.panoramaBlob ? true : false,
          onClick: () => { if (mosaic?.panoramaBlob) downloadBlob(mosaic.panoramaBlob, `panorama_${exam!.date}_${exam!.eye}.png`); },
        }, '⬇ 导出全景 PNG'),
        el('button', { class: 'btn btn-sm btn-ghost', onClick: () => ctx.navigate('#/followup') }, '📈 随访对比'),
      ]),
    ]));
  }

  function progressBlock(pct: number, msg: string): HTMLElement {
    return el('div', { class: 'progress-block' }, [
      el('div', { class: 'progress' }, [el('div', { class: 'progress-fill', style: { width: `${pct}%` } })]),
      el('div', { class: 'progress-label', style: { position: 'static', marginTop: '6px' } }, msg),
    ]);
  }

  function appendLog(msg: string): void {
    const log = document.getElementById('stitch-log');
    if (log) {
      log.textContent += `[${new Date().toLocaleTimeString()}] ${msg}\n`;
      log.scrollTop = log.scrollHeight;
    }
  }

  async function doStitch(): Promise<void> {
    if (!exam || running || !viewer) return;
    running = true;
    lastResult = null;
    renderPanel();
    const host = document.getElementById('stitch-progress-host');
    const log = document.getElementById('stitch-log');
    if (log) log.textContent = '';
    let lastPct = 0;
    try {
      const outcome = await runStitchForExam(exam.id, (phase, pct, message) => {
        lastPct = pct;
        if (host) {
          clear(host);
          host.appendChild(progressBlock(pct, message ?? phase));
        }
        if (message && (phase === 'match' || phase === 'global' || phase === 'blend' || phase === 'done' || pct >= 100)) appendLog(message);
      }, ctx.settings.featherPx);
      mosaic = outcome.mosaic;
      lastResult = outcome.result;
      viewer.setPanorama(outcome.canvas, outcome.canvas.width, outcome.canvas.height);
      viewer.setMode(ctx.settings.viewMode);
      toast(`拼接完成：接缝错位均值 ${mosaic.qa.seamErrorMeanPx.toFixed(2)}px`, mosaic.qa.seamErrorMeanPx < 3 ? 'success' : 'warn', 5200);
      appendLog(`完成。有效对 ${mosaic.qa.pairCount}，接缝均值 ${mosaic.qa.seamErrorMeanPx.toFixed(2)}px / 最大 ${mosaic.qa.seamErrorMaxPx.toFixed(2)}px`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast('拼接失败：' + msg, 'error', 6000);
      appendLog('错误：' + msg);
    } finally {
      running = false;
      renderPanel();
      void lastPct;
    }
  }

  void init();
  return () => { viewer?.destroy(); };
}
