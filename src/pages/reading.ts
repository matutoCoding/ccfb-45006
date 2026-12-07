// 页面：阅片标注 —— 全景 WebGL 阅片 + 病灶标注/自动检测去重 + 分区/血管分析 + 报告
import type { AppCtx } from '../app';
import type {
  Exam, MosaicRecord, Annotation, LesionType, ViewMode,
  AnatomyResult, VesselAnalysisResult, ReportRecord, ReportStats,
} from '../core/types';
import { LESION_LABEL, LESION_COLOR, DEFAULT_SETTINGS } from '../core/types';
import { el, clear, toast, badge, modal, confirmDialog, downloadBlob } from '../ui/dom';
import { FundusViewer } from '../ui/viewer';
import { drawAnnotationsOverlay, drawZonesOverlay, drawVesselsOverlay, drawAnnotationsWorld } from '../ui/overlays';
import { runStitchForExam, getMosaicCanvas, loadExamTiles } from '../core/services';
import { db, blobToRgba } from '../core/db';
import { uid } from '../core/math';

type Tool = 'pan' | LesionType;

export function mountReading(container: HTMLElement, ctx: AppCtx, param?: string): () => void {
  const root = el('div', { class: 'page' });
  container.appendChild(root);
  const stageHost = el('div', { class: 'viewer-stage', id: 'reading-stage' });
  const panel = el('div', { class: 'side-panel' });
  root.appendChild(el('div', { class: 'viewer-layout' }, [stageHost, panel]));

  let viewer: FundusViewer | null = null;
  try {
    viewer = new FundusViewer(stageHost);
    viewer.setMode(ctx.settings.viewMode);
  } catch (err) {
    stageHost.appendChild(el('div', { class: 'empty' }, 'WebGL2 不可用：' + (err instanceof Error ? err.message : String(err))));
  }

  let exam: Exam | null = null;
  let mosaic: MosaicRecord | null = null;
  let annotations: Annotation[] = [];
  let anatomy: AnatomyResult | null = null;
  let vessels: VesselAnalysisResult | null = null;
  let tool: Tool = 'pan';
  let selectedId: string | null = null;
  let showZones = true;
  let showVessels = false;
  let busy: string | null = null;

  viewer?.callbacks && (viewer.callbacks.onWorldClick = (wx, wy) => {
    if (tool !== 'pan') {
      addAnnotation(wx, wy, tool);
      return;
    }
    // 选择最近标注
    let best: Annotation | null = null;
    let bestD = 16 / (viewer?.getView().scale ?? 1);
    for (const a of annotations) {
      if (a.type !== 'hemorrhage' && a.type !== 'exudate' && a.type !== 'ma') continue;
      const d = Math.hypot(a.x - wx, a.y - wy);
      if (d < bestD) { bestD = d; best = a; }
    }
    selectedId = best?.id ?? null;
    viewer?.redrawOverlay();
    renderPanel();
  });

  if (viewer) {
    viewer.overlayRenderer = (c, view) => {
      drawAnnotationsOverlay(c, view, annotations, selectedId);
      if (showZones && anatomy) drawZonesOverlay(c, view, anatomy);
      if (showVessels && vessels) drawVesselsOverlay(c, view, vessels);
    };
  }

  async function init(): Promise<void> {
    const exams = (await ctx.db.listExams()).sort((a, b) => b.createdAt - a.createdAt);
    if (param) exam = await ctx.db.getExam(param) ?? exams.find((e) => e.id === param) ?? null;
    if (!exam) {
      const withMosaic = [];
      for (const e of exams) {
        const m = await ctx.db.getMosaicByExam(e.id);
        if (m) withMosaic.push(e);
      }
      exam = withMosaic[0] ?? exams[0] ?? null;
    }
    if (!exam) { renderPanel(); return; }
    await reloadMosaicAndAnnotations();
    renderPanel();
  }

  async function reloadMosaicAndAnnotations(): Promise<void> {
    if (!exam) return;
    const existing = await getMosaicCanvas(exam.id);
    if (existing && viewer) {
      mosaic = existing.mosaic;
      anatomy = mosaic.anatomy ?? null;
      vessels = mosaic.vessels ?? null;
      viewer.setPanorama(existing.canvas, existing.canvas.width, existing.canvas.height);
    } else {
      mosaic = await ctx.db.getMosaicByExam(exam.id) ?? null;
    }
    annotations = await ctx.db.listAnnotationsByExam(exam.id);
    viewer?.redrawOverlay();
  }

  function counts(): Record<LesionType, number> {
    const out: Record<LesionType, number> = { hemorrhage: 0, exudate: 0, ma: 0 };
    for (const a of annotations) if (a.type in out) out[a.type as LesionType]++;
    return out;
  }

  async function addAnnotation(x: number, y: number, type: LesionType): Promise<void> {
    if (!exam) return;
    const defaultR: Record<LesionType, number> = { hemorrhage: 16, exudate: 14, ma: 7 };
    const ann: Annotation = {
      id: uid('ann'),
      examId: exam.id,
      patientId: exam.patientId,
      type,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      r: defaultR[type],
      source: 'manual',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await ctx.db.putAnnotation(ann);
    annotations.push(ann);
    selectedId = ann.id;
    viewer?.redrawOverlay();
    renderPanel();
  }

  async function deleteAnnotation(id: string): Promise<void> {
    await ctx.db.deleteAnnotation(id);
    annotations = annotations.filter((a) => a.id !== id);
    if (selectedId === id) selectedId = null;
    viewer?.redrawOverlay();
    renderPanel();
  }

  async function runAutoDetect(): Promise<void> {
    if (!exam || !mosaic) { toast('请先完成拼接', 'warn'); return; }
    busy = 'detect';
    renderPanel();
    try {
      const { tiles } = await loadExamTiles(exam.id);
      const res = await ctx.vision.detect(tiles, mosaic.transforms, (_p, pct, msg) => {
        const el2 = document.getElementById('reading-busy-msg');
        if (el2 && msg) el2.textContent = msg;
        void pct;
      });
      await ctx.db.clearAutoAnnotations(exam.id);
      for (const c of res.clusters) {
        const ann: Annotation = {
          id: uid('ann'),
          examId: exam.id,
          patientId: exam.patientId,
          type: c.type,
          x: c.x, y: c.y, r: c.r,
          source: 'auto',
          clusterId: c.id,
          observations: c.observations,
          confidence: c.confidence,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        await ctx.db.putAnnotation(ann);
      }
      annotations = await ctx.db.listAnnotationsByExam(exam.id);
      viewer?.redrawOverlay();
      const merged = res.clusters.filter((c) => new Set(c.observations.map((o) => o.tileId)).size > 1).length;
      toast(`自动检测：${res.detections.length} 个原始检测 → ${res.clusters.length} 个唯一病灶（跨图合并簇 ${merged} 个）`, 'success', 6000);
    } catch (err) {
      toast('自动检测失败：' + (err instanceof Error ? err.message : String(err)), 'error', 6000);
    } finally {
      busy = null;
      renderPanel();
    }
  }

  async function runAnatomyAndVessels(): Promise<void> {
    if (!exam || !mosaic?.panoramaBlob) { toast('请先完成拼接', 'warn'); return; }
    busy = 'vessels';
    renderPanel();
    try {
      const rgba = mosaic.panoramaBlob ? await blobToRgba(mosaic.panoramaBlob) : null;
      if (!rgba) throw new Error('全景图读取失败');
      const res = await ctx.vision.vesselAnalysis(
        { width: rgba.width, height: rgba.height, data: rgba.data },
        anatomy?.mmPerPx,
      );
      anatomy = res.anatomy;
      vessels = res.vessels;
      mosaic.anatomy = anatomy;
      mosaic.vessels = vessels;
      await ctx.db.putMosaic(mosaic);
      showZones = true;
      showVessels = true;
      viewer?.redrawOverlay();
      toast(`血管分析完成：${vessels.segmentCount} 段，平均直径 ${vessels.diameterMeanPx.toFixed(2)}px，平均弯曲度 ${vessels.tortuosityMean.toFixed(3)}`, 'success', 6000);
    } catch (err) {
      toast('血管分析失败：' + (err instanceof Error ? err.message : String(err)), 'error', 6000);
    } finally {
      busy = null;
      renderPanel();
    }
  }

  async function ensureMosaicAndRun(): Promise<void> {
    if (!exam) return;
    busy = 'stitch';
    renderPanel();
    try {
      const outcome = await runStitchForExam(exam.id, (_p, pct, msg) => {
        const el2 = document.getElementById('reading-busy-msg');
        if (el2) el2.textContent = `${msg ?? ''} ${pct.toFixed(0)}%`;
      }, ctx.settings.featherPx);
      mosaic = outcome.mosaic;
      viewer?.setPanorama(outcome.canvas, outcome.canvas.width, outcome.canvas.height);
      await reloadMosaicAndAnnotations();
      toast('拼接完成', 'success');
    } catch (err) {
      toast('拼接失败：' + (err instanceof Error ? err.message : String(err)), 'error', 6000);
    } finally {
      busy = null;
      renderPanel();
    }
  }

  function buildStats(): ReportStats {
    const c = counts();
    const auto = annotations.filter((a) => a.source === 'auto');
    const autoCounts: Record<LesionType, number> = { hemorrhage: 0, exudate: 0, ma: 0 };
    for (const a of auto) autoCounts[a.type as LesionType]++;
    const manualCounts: Record<LesionType, number> = {
      hemorrhage: c.hemorrhage - autoCounts.hemorrhage,
      exudate: c.exudate - autoCounts.exudate,
      ma: c.ma - autoCounts.ma,
    };
    const crossTileMerged = auto.filter((a) => (a.observations?.length ?? 0) > 1)
      .reduce((s, a) => s + ((a.observations?.length ?? 1) - 1), 0);
    return {
      counts: c,
      autoCounts,
      manualCounts,
      uniqueLesionCount: c.hemorrhage + c.exudate + c.ma,
      crossTileMerged,
      qa: mosaic?.qa,
      vessels: vessels ?? undefined,
      anatomy: anatomy ?? undefined,
    };
  }

  async function exportReportPng(): Promise<void> {
    if (!exam || !mosaic || !viewer) return;
    const patient = await ctx.db.getPatient(exam.patientId);
    const stats = buildStats();
    const W = 1400;
    const pad = 48;
    const panoW = mosaic.mosaicWidth;
    const panoH = mosaic.mosaicHeight;
    const drawW = W - pad * 2;
    const scale = drawW / panoW;
    const drawH = panoH * scale;
    // 预读全景图
    const panoCanvas = document.createElement('canvas');
    const panoRgba = mosaic.panoramaBlob ? await blobToRgba(mosaic.panoramaBlob) : null;
    if (panoRgba) {
      panoCanvas.width = panoW; panoCanvas.height = panoH;
      panoCanvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(panoRgba.data), panoW, panoH), 0, 0);
    }
    const headerH = 150;
    const statsH = 360;
    const H = headerH + drawH + statsH + 60;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const c = canvas.getContext('2d')!;
    // 背景
    c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, H);
    c.fillStyle = '#0f172a';
    c.font = 'bold 34px sans-serif';
    c.fillText('眼底彩色照相拼接阅片报告', pad, 60);
    c.font = '18px sans-serif'; c.fillStyle = '#475569';
    c.fillText(`患者：${patient?.name ?? ''}（${patient?.gender ?? ''} · ${patient?.age ?? ''}岁）  病历号：${patient?.patientNo ?? '—'}`, pad, 100);
    c.fillText(`检查日期：${exam.date}  眼别：${exam.eye === 'OD' ? '右眼 OD' : exam.eye === 'OS' ? '左眼 OS' : '双眼'}  相机：${exam.camera}`, pad, 128);
    c.fillStyle = '#94a3b8'; c.font = '15px sans-serif';
    c.fillText(`报告生成时间：${new Date().toLocaleString()}  ·  医生：${ctx.settings.clinicianName || '________'}`, pad, 150 - 10);
    // 全景 + 标注
    const imgY = headerH;
    c.drawImage(panoCanvas, pad, imgY, drawW, drawH);
    c.save();
    c.translate(pad, imgY);
    c.scale(scale, scale);
    drawAnnotationsWorld(c, annotations);
    if (anatomy) {
      // 分区简化绘制
      c.strokeStyle = 'rgba(56,189,248,.9)'; c.lineWidth = 2 / scale;
      const pxPerMm = 1 / anatomy.mmPerPx;
      for (const rMm of anatomy.gridRadiiMm) {
        c.beginPath(); c.arc(anatomy.macula.x, anatomy.macula.y, rMm * pxPerMm, 0, Math.PI * 2); c.stroke();
      }
      c.strokeStyle = '#f59e0b';
      c.beginPath(); c.ellipse(anatomy.disc.x, anatomy.disc.y, anatomy.disc.rx, anatomy.disc.ry, anatomy.disc.angle, 0, Math.PI * 2); c.stroke();
    }
    c.restore();
    c.strokeStyle = '#cbd5e1'; c.lineWidth = 1; c.strokeRect(pad, imgY, drawW, drawH);
    // 统计区
    let y = imgY + drawH + 40;
    c.fillStyle = '#0f172a'; c.font = 'bold 22px sans-serif';
    c.fillText('病灶统计（跨图去重后）', pad, y); y += 30;
    c.font = '17px sans-serif'; c.fillStyle = '#334155';
    const typeNames: Array<[LesionType, string]> = [['hemorrhage', '出血'], ['exudate', '渗出'], ['ma', '微血管瘤']];
    let x = pad;
    for (const [t, name] of typeNames) {
      c.fillStyle = LESION_COLOR[t];
      c.beginPath(); c.arc(x + 8, y - 6, 8, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#334155';
      c.fillText(`${name}：${stats.counts[t]}（自动 ${stats.autoCounts[t]} / 手动 ${stats.manualCounts[t]}）`, x + 24, y);
      x += 420;
    }
    y += 34;
    c.fillStyle = '#334155';
    c.fillText(`唯一病灶总数：${stats.uniqueLesionCount}    跨照片合并的重复观测：${stats.crossTileMerged} 处    拼接接缝错位均值：${mosaic.qa.seamErrorMeanPx.toFixed(2)} px / 最大 ${mosaic.qa.seamErrorMaxPx.toFixed(2)} px`, pad, y);
    y += 30;
    if (vessels) {
      c.fillText(`血管分割：${vessels.segmentCount} 段，总长度 ${vessels.totalLengthMm.toFixed(1)} mm；平均直径 ${(vessels.diameterMeanPx * vessels.mmPerPx).toFixed(2)} mm（中位 ${vessels.diameterMedianPx.toFixed(1)}px）；平均弯曲度 ${vessels.tortuosityMean.toFixed(3)}；分叉点 ${vessels.junctionCount} 个。`, pad, y);
      y += 30;
    }
    c.fillStyle = '#64748b'; c.font = '15px sans-serif';
    c.fillText('说明：本报告由眼底全景阅片系统基于程序化/导入图像自动分析生成，仅供临床辅助参考，最终诊断由执业医师作出。', pad, H - 24);

    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) throw new Error('报告 PNG 编码失败');
    const report: ReportRecord = {
      id: uid('rpt'),
      examId: exam.id,
      patientId: exam.patientId,
      createdAt: Date.now(),
      doctorNote: '',
      stats,
      pngBlob: blob,
    };
    await ctx.db.putReport(report);
    downloadBlob(blob, `阅片报告_${patient?.name ?? ''}_${exam.date}.png`);
    toast('报告 PNG 已导出并保存到报告记录', 'success', 5000);
  }

  function renderPanel(): void {
    void renderPanelAsync();
  }

  async function renderPanelAsync(): Promise<void> {
    clear(panel);
    if (!exam) {
      panel.appendChild(el('div', { class: 'side-section' }, [
        el('h4', {}, '阅片标注'),
        el('p', { class: 'text-sm text-soft' }, '暂无检查。请先在检查管理中创建检查并拼接全景。'),
        el('button', { class: 'btn btn-primary', style: { width: '100%' }, onClick: () => ctx.navigate('#/exams') }, '前往检查管理'),
      ]));
      return;
    }
    const patient = await ctx.db.getPatient(exam.patientId);
    const c = counts();

    // 检查切换
    const examSel = el('select', { class: 'input' });
    void (async () => {
      const exams = (await ctx.db.listExamsByPatient(exam!.patientId)).sort((a, b) => b.date.localeCompare(a.date));
      for (const e of exams) examSel.appendChild(el('option', { value: e.id, selected: e.id === exam!.id }, `${e.date} ${e.eye}`));
      examSel.addEventListener('change', () => ctx.navigate(`#/reading/${encodeURIComponent(examSel.value)}`));
    })();

    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '检查'),
      el('div', { class: 'text-sm fw-700 mb-2' }, `${patient?.name ?? ''} · ${exam.date} ${exam.eye === 'OD' ? '右眼' : '左眼'}`),
      examSel,
      mosaic ? badge(`全景 ${mosaic.mosaicWidth}×${mosaic.mosaicHeight}`, 'blue') : badge('未拼接', 'amber'),
    ]));

    // 工具
    const toolGrid = el('div', { class: 'tool-grid' });
    const tools: Array<[Tool, string, string]> = [
      ['pan', '🖱️', '浏览/选择'],
      ['hemorrhage', '●', '出血'],
      ['exudate', '◆', '渗出'],
      ['ma', '•', '微血管瘤'],
    ];
    for (const [t, ico, label] of tools) {
      const btn = el('button', {
        class: `tool-btn ${tool === t ? 'active' : ''}`,
        onClick: () => { tool = t; renderPanel(); viewer?.redrawOverlay(); },
      }, [
        el('span', { class: 'tool-ico', style: t === 'pan' ? {} : { background: (LESION_COLOR as Record<string, string>)[t] + '22', color: (LESION_COLOR as Record<string, string>)[t] } }, ico),
        label,
      ]);
      toolGrid.appendChild(btn);
    }
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '标注工具'),
      toolGrid,
      el('div', { class: 'text-sm text-mute mt-2' }, tool === 'pan' ? '拖拽平移、滚轮缩放；点击标注可选中' : `在全景图上点击以标记${LESION_LABEL[tool as LesionType]}`),
      el('div', { class: 'flex gap-2 mt-3', style: { flexWrap: 'wrap' } }, [
        el('button', { class: 'btn btn-sm btn-primary', disabled: busy !== null || !mosaic, onClick: () => runAutoDetect() }, busy === 'detect' ? '检测中…' : '🤖 自动检测病灶并去重'),
        el('button', { class: 'btn btn-sm', disabled: busy !== null || !mosaic, onClick: () => runAnatomyAndVessels() }, busy === 'vessels' ? '分析中…' : '🧬 分区 + 血管分析'),
        !mosaic ? el('button', { class: 'btn btn-sm', disabled: busy !== null, onClick: () => ensureMosaicAndRun() }, busy === 'stitch' ? '拼接中…' : '🔗 先拼接') : null,
      ]),
      busy ? el('div', { class: 'progress-block' }, [
        el('div', { class: 'progress' }, [el('div', { class: 'progress-fill', style: { width: '40%', animation: 'none' } })]),
        el('div', { class: 'text-sm text-soft mt-2', id: 'reading-busy-msg' }, '处理中…'),
      ]) : null,
    ]));

    // 视图
    const modes: Array<[ViewMode, string]> = [['natural', '原色'], ['contrast', '增强'], ['green', '绿通道'], ['pseudo', '伪彩']];
    const seg = el('div', { class: 'seg', style: { width: '100%', justifyContent: 'space-between' } });
    for (const [m, label] of modes) {
      seg.appendChild(el('button', {
        class: ctx.settings.viewMode === m ? 'active' : '',
        onClick: () => { ctx.setSettings({ viewMode: m }); viewer?.setMode(m); renderPanel(); },
      }, label));
    }
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '看法与叠加'),
      seg,
      el('div', { class: 'flex gap-2 mt-3' }, [
        el('button', { class: 'btn btn-sm', onClick: () => viewer?.zoomBy(1.3) }, '＋'),
        el('button', { class: 'btn btn-sm', onClick: () => viewer?.zoomBy(1 / 1.3) }, '－'),
        el('button', { class: 'btn btn-sm', style: { flex: '1' }, onClick: () => viewer?.fit() }, '适应'),
      ]),
      toggleRow('ETDRS 标准分区 / 视盘黄斑', showZones, (v) => { showZones = v; viewer?.redrawOverlay(); }),
      toggleRow('血管分割骨架', showVessels, (v) => { showVessels = v; viewer?.redrawOverlay(); }),
    ]));

    // 统计
    const autoN = annotations.filter((a) => a.source === 'auto').length;
    const mergedObs = annotations.filter((a) => a.source === 'auto').reduce((s, a) => s + Math.max(0, (a.observations?.length ?? 1) - 1), 0);
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '病灶统计（跨图去重）'),
      el('div', { class: 'grid grid-3', style: { gap: '8px' } }, [
        statBox('出血', c.hemorrhage, LESION_COLOR.hemorrhage),
        statBox('渗出', c.exudate, LESION_COLOR.exudate),
        statBox('微血管瘤', c.ma, LESION_COLOR.ma),
      ]),
      el('div', { class: 'metric-row mt-2' }, [el('span', { class: 'text-soft' }, '唯一病灶总数'), el('span', { class: 'v' }, String(c.hemorrhage + c.exudate + c.ma))]),
      el('div', { class: 'metric-row' }, [el('span', { class: 'text-soft' }, '自动标注 / 跨图合并观测'), el('span', { class: 'v' }, `${autoN} / ${mergedObs}`)]),
      vessels ? el('div', { class: 'mt-2' }, [
        el('div', { class: 'metric-row' }, [el('span', { class: 'text-soft' }, '血管段数 / 总长'), el('span', { class: 'v text-sm' }, `${vessels.segmentCount} / ${vessels.totalLengthMm.toFixed(1)}mm`)]),
        el('div', { class: 'metric-row' }, [el('span', { class: 'text-soft' }, '平均直径'), el('span', { class: 'v text-sm' }, `${vessels.diameterMeanPx.toFixed(2)} px`)]),
        el('div', { class: 'metric-row' }, [el('span', { class: 'text-soft' }, '平均弯曲度'), el('span', { class: 'v text-sm' }, vessels.tortuosityMean.toFixed(3))]),
      ]) : null,
    ]));

    // 标注列表
    const list = el('div', { class: 'ann-list' });
    const sorted = [...annotations].sort((a, b) => a.type.localeCompare(b.type) || b.createdAt - a.createdAt);
    if (!sorted.length) list.appendChild(el('div', { class: 'text-sm text-mute', style: { padding: '8px 2px' } }, '暂无标注。选择工具后在全景图上点击，或运行自动检测。'));
    for (const a of sorted) {
      const item = el('div', { class: `ann-item ${selectedId === a.id ? 'selected' : ''}` }, [
        el('span', { class: 'legend-dot', style: { background: LESION_COLOR[a.type as LesionType] } }),
        el('span', { class: 'ann-type' }, LESION_LABEL[a.type as LesionType]),
        a.source === 'auto' ? badge('自动', 'green') : badge('手动', 'blue'),
        a.observations && a.observations.length > 1 ? badge(`跨${new Set(a.observations.map((o) => o.tileId)).size}图`, 'purple') : null,
        el('span', { class: 'ann-meta' }, `(${a.x.toFixed(0)},${a.y.toFixed(0)})`),
        el('button', { class: 'ann-del', title: '删除', onClick: (e: Event) => { e.stopPropagation(); deleteAnnotation(a.id); } }, '×'),
      ]);
      item.addEventListener('click', () => {
        selectedId = a.id;
        viewer?.centerOn(a.x, a.y, (viewer.getView().scale) * 1.6);
        viewer?.redrawOverlay();
        renderPanel();
      });
      list.appendChild(item);
    }
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, `标注列表 (${annotations.length})`),
      list,
    ]));

    // 报告
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '阅片报告'),
      el('div', { class: 'flex gap-2', style: { flexWrap: 'wrap' } }, [
        el('button', { class: 'btn btn-primary btn-sm', disabled: !mosaic, onClick: () => exportReportPng() }, '📄 生成并导出报告 PNG'),
        el('button', { class: 'btn btn-sm btn-ghost', onClick: () => ctx.navigate('#/followup') }, '📈 随访对比'),
      ]),
      el('div', { class: 'text-sm text-mute mt-2' }, '报告含全景图、标注、分区、统计与血管度量，并保存到本地报告记录。'),
    ]));
  }

  function toggleRow(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
    const sw = el('label', { class: 'switch' }, [
      el('input', { type: 'checkbox', checked: checked ? 'checked' : undefined, onChange: (e: Event) => onChange((e.target as HTMLInputElement).checked) }),
      el('span', { class: 'switch-track' }),
    ]);
    return el('div', { class: 'flex items-center gap-2 mt-2', style: { cursor: 'pointer', fontSize: '13px' } }, [sw, label]);
  }

  function statBox(label: string, value: number, color: string): HTMLElement {
    return el('div', { style: { background: 'var(--panel-2)', border: '1px solid var(--border)', borderRadius: '8px', padding: '9px 6px', textAlign: 'center' } }, [
      el('div', { style: { fontSize: '22px', fontWeight: '800', color }, text: String(value) }),
      el('div', { class: 'text-sm text-mute' }, label),
    ]);
  }

  void init();
  return () => { viewer?.destroy(); };
}

void DEFAULT_SETTINGS;
