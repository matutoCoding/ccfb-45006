// 页面：随访对比 —— 两次检查全景对齐 + 病灶新增/消退/持续高亮
import type { AppCtx } from '../app';
import type { Patient, Exam, Annotation, ChangeItem, ChangeStatus, LesionType } from '../core/types';
import { el, clear, toast, badge } from '../ui/dom';
import { FundusViewer } from '../ui/viewer';
import { drawAnnotationsOverlay } from '../ui/overlays';
import { getMosaicCanvas, loadExamTiles, runStitchForExam } from '../core/services';
import { blobToRgba } from '../core/db';
import { detectChanges, countByType } from '../core/vision/compare';
import type { AlignPanoramaResult } from '../core/vision/compare';
import { uid } from '../core/math';

const STATUS_META: Record<ChangeStatus, { label: string; color: string; bg: string }> = {
  new: { label: '新增', color: '#16a34a', bg: 'var(--success-soft)' },
  resolved: { label: '消退', color: '#dc2626', bg: 'var(--danger-soft)' },
  persistent: { label: '持续', color: '#2563eb', bg: 'var(--primary-soft)' },
};

export function mountFollowup(container: HTMLElement, ctx: AppCtx): () => void {
  const root = el('div', { class: 'page' });
  container.appendChild(root);
  const stageHost = el('div', { class: 'viewer-stage' });
  const panel = el('div', { class: 'side-panel' });
  root.appendChild(el('div', { class: 'viewer-layout' }, [stageHost, panel]));

  let viewer: FundusViewer | null = null;
  try {
    viewer = new FundusViewer(stageHost);
    viewer.setMode('natural');
  } catch (err) {
    stageHost.appendChild(el('div', { class: 'empty' }, 'WebGL2 不可用：' + (err instanceof Error ? err.message : String(err))));
  }

  let patients: Patient[] = [];
  let patientId: string | null = null;
  let examsOfPatient: Exam[] = [];
  let examA: Exam | null = null;
  let examB: Exam | null = null;
  let annA: Annotation[] = [];
  let annB: Annotation[] = [];
  let align: AlignPanoramaResult | null = null;
  let changes: ChangeItem[] = [];
  let running = false;
  let compareMode: 'wipe' | 'blend' = 'wipe';
  let selectedKey: string | null = null;
  let showChanges = true;

  if (viewer) {
    viewer.overlayRenderer = (c, view) => {
    // 基线 A 的标注（淡显）
    drawAnnotationsOverlay(c, view, annA, null);
    if (!showChanges) return;
    for (const ch of changes) {
      const [sx, sy] = view.toScreen(ch.x, ch.y);
      if (sx < -30 || sy < -30 || sx > view.cssW + 30 || sy > view.cssH + 30) continue;
      const meta = STATUS_META[ch.status];
      const r = Math.max(10, ch.r * view.scale + 6);
      c.save();
      c.beginPath();
      c.arc(sx, sy, r, 0, Math.PI * 2);
      c.strokeStyle = meta.color;
      c.lineWidth = selectedKey === ch.key ? 3.5 : 2.4;
      c.setLineDash(ch.status === 'persistent' ? [] : [6, 4]);
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = meta.color;
      c.font = '700 11px sans-serif';
      c.fillText(meta.label, sx + r + 3, sy - r);
      if (selectedKey === ch.key) {
        c.beginPath(); c.arc(sx, sy, r + 6, 0, Math.PI * 2);
        c.strokeStyle = '#0f172a'; c.lineWidth = 1.5; c.stroke();
      }
      c.restore();
    }
    };
  }

  if (viewer) {
    viewer.callbacks.onWipeChange = (w) => {
      const slider = document.getElementById('wipe-slider') as HTMLInputElement | null;
      if (slider) slider.value = String(Math.round(w * 100));
    };
  }

  async function init(): Promise<void> {
    patients = (await ctx.db.listPatients()).sort((a, b) => b.updatedAt - a.updatedAt);
    // 默认选有两次检查的演示病人
    for (const p of patients) {
      const ex = await ctx.db.listExamsByPatient(p.id);
      if (ex.length >= 2) { patientId = p.id; break; }
    }
    if (!patientId && patients.length) patientId = patients[0].id;
    await loadExamsAndDefault();
    // 预载基线 A 全景，避免对比前舞台为空
    if (examA && viewer) {
      try {
        const mA = await getMosaicCanvas(examA.id);
        if (mA) viewer.setPanorama(mA.canvas, mA.canvas.width, mA.canvas.height);
      } catch { /* 忽略，运行对比时会自动拼接 */ }
    }
    renderPanel();
  }

  async function loadExamsAndDefault(): Promise<void> {
    if (!patientId) return;
    const exams = (await ctx.db.listExamsByPatient(patientId)).sort((a, b) => a.date.localeCompare(b.date));
    examsOfPatient = exams;
    examA = exams[0] ?? null;
    examB = exams[exams.length - 1] ?? null;
    annA = examA ? await ctx.db.listAnnotationsByExam(examA.id) : [];
    annB = examB ? await ctx.db.listAnnotationsByExam(examB.id) : [];
  }

  /** 确保两期都有病灶标注（没有则跑自动检测并入库） */
  async function ensureAnnotations(exam: Exam): Promise<Annotation[]> {
    let anns = await ctx.db.listAnnotationsByExam(exam.id);
    if (anns.some((a) => a.type !== 'disc' && a.type !== 'macula' && a.type !== 'zone')) return anns;
    const mosaic = await ctx.db.getMosaicByExam(exam.id);
    if (!mosaic) return anns;
    const { tiles } = await loadExamTiles(exam.id);
    const res = await ctx.vision.detect(tiles, mosaic.transforms);
    await ctx.db.clearAutoAnnotations(exam.id);
    for (const cl of res.clusters) {
      const ann: Annotation = {
        id: uid('ann'), examId: exam.id, patientId: exam.patientId,
        type: cl.type, x: cl.x, y: cl.y, r: cl.r, source: 'auto',
        clusterId: cl.id, observations: cl.observations, confidence: cl.confidence,
        createdAt: Date.now(), updatedAt: Date.now(),
      };
      await ctx.db.putAnnotation(ann);
    }
    return ctx.db.listAnnotationsByExam(exam.id);
  }

  /** 确保某期已有全景（没有则自动执行拼接） */
  async function ensureMosaic(exam: Exam): Promise<{ mosaic: NonNullable<Awaited<ReturnType<typeof getMosaicCanvas>>>['mosaic']; canvas: HTMLCanvasElement }> {
    const existing = await getMosaicCanvas(exam.id);
    if (existing) return existing;
    const outcome = await runStitchForExam(exam.id, () => {}, ctx.settings.featherPx);
    return { mosaic: outcome.mosaic, canvas: outcome.canvas };
  }

  async function runCompare(): Promise<void> {
    if (!examA || !examB || !viewer || running) return;
    running = true;
    renderPanel();
    try {
      const [mA, mB] = await Promise.all([ensureMosaic(examA), ensureMosaic(examB)]);
      viewer.setPanorama(mA.canvas, mA.canvas.width, mA.canvas.height);
      // 确保标注
      annA = await ensureAnnotations(examA);
      annB = await ensureAnnotations(examB);
      const rgbaA = await blobToRgba(mA.mosaic.panoramaBlob!);
      const rgbaB = await blobToRgba(mB.mosaic.panoramaBlob!);
      const al = await ctx.vision.align(
        { width: rgbaA.width, height: rgbaA.height, data: rgbaA.data },
        { width: rgbaB.width, height: rgbaB.height, data: rgbaB.data },
      );
      align = {
        alignH_BtoA: al.alignH_BtoA, H_AtoB: al.H_AtoB,
        meanErrorPx: al.meanErrorPx, inliers: al.inliers, matches: al.matches,
      };
      viewer.setCompare(mB.canvas, al.H_AtoB, compareMode, 0.5);
      changes = detectChanges(annA, annB, al.alignH_BtoA, 36);
      toast(`对齐完成：内点 ${al.inliers}，残差 ${al.meanErrorPx.toFixed(2)}px；检出新增 ${changes.filter((c) => c.status === 'new').length}、消退 ${changes.filter((c) => c.status === 'resolved').length}`, 'success', 6000);
    } catch (err) {
      toast('对比失败：' + (err instanceof Error ? err.message : String(err)), 'error', 6000);
    } finally {
      running = false;
      renderPanel();
      viewer?.redrawOverlay();
    }
  }

  function renderPanel(): void {
    clear(panel);
    if (!patients.length) {
      panel.appendChild(el('div', { class: 'side-section' }, [
        el('h4', {}, '随访对比'),
        el('p', { class: 'text-sm text-soft' }, '暂无病人与检查。请先生成演示数据或创建两次检查。'),
        el('button', { class: 'btn btn-primary', style: { width: '100%' }, onClick: () => ctx.navigate('#/settings') }, '前往生成演示数据'),
      ]));
      return;
    }

    const pSel = el('select', { class: 'input' }, patients.map((p) => el('option', { value: p.id, selected: p.id === patientId }, `${p.name}${p.demo ? ' · 演示' : ''}`))) as HTMLSelectElement;
    pSel.addEventListener('change', async () => { patientId = pSel.value; align = null; changes = []; await loadExamsAndDefault(); renderPanel(); });
    panel.appendChild(el('div', { class: 'side-section' }, [el('h4', {}, '病人'), pSel]));

    const examSection = el('div', { class: 'side-section' }, [el('h4', {}, '两次检查')]);
    if (patientId && examsOfPatient.length) {
      const aSel = el('select', { class: 'input' },
        examsOfPatient.map((e) => el('option', { value: e.id, selected: examA?.id === e.id }, `基线 ${e.date} ${e.eye}`)),
      ) as HTMLSelectElement;
      const bSel = el('select', { class: 'input' },
        examsOfPatient.map((e) => el('option', { value: e.id, selected: examB?.id === e.id }, `随访 ${e.date} ${e.eye}`)),
      ) as HTMLSelectElement;
      aSel.addEventListener('change', async () => {
        examA = examsOfPatient.find((e) => e.id === aSel.value)!;
        annA = await ctx.db.listAnnotationsByExam(examA.id);
        align = null; changes = []; renderPanel();
      });
      bSel.addEventListener('change', async () => {
        examB = examsOfPatient.find((e) => e.id === bSel.value)!;
        annB = await ctx.db.listAnnotationsByExam(examB.id);
        align = null; changes = []; renderPanel();
      });
      examSection.appendChild(el('label', { class: 'field' }, [el('span', {}, '基线检查 A'), aSel]));
      examSection.appendChild(el('label', { class: 'field', style: { marginBottom: '0' } }, [el('span', {}, '随访检查 B'), bSel]));
    }
    panel.appendChild(examSection);

    const runBtn = el('button', {
      class: 'btn btn-primary', style: { width: '100%' },
      disabled: running,
      onClick: () => runCompare(),
    }, running ? '对齐分析中…' : '▶ 对齐并对比病灶变化') as HTMLButtonElement;
    panel.appendChild(el('div', { class: 'side-section' }, [
      runBtn,
      el('div', { class: 'text-sm text-mute mt-2' }, '在 Worker 中对齐两张全景（血管分叉 + ECC），将随访标注映射到基线坐标系，按类型与位置匹配出新增 / 消退 / 持续病灶。'),
    ]));

    // 对比方式
    const seg = el('div', { class: 'seg', style: { width: '100%', justifyContent: 'space-between' } }, [
      el('button', { class: compareMode === 'wipe' ? 'active' : '', onClick: () => { compareMode = 'wipe'; viewer?.setCompareMode('wipe'); renderPanel(); } }, '滑动对比'),
      el('button', { class: compareMode === 'blend' ? 'active' : '', onClick: () => { compareMode = 'blend'; viewer?.setCompareMode('blend'); renderPanel(); } }, '半透明叠加'),
    ]);
    const slider = el('input', { id: 'wipe-slider', type: 'range', min: '2', max: '98', value: '50', style: { width: '100%', marginTop: '10px' }, onInput: (e: Event) => {
      const w = Number((e.target as HTMLInputElement).value) / 100;
      viewer?.setWipe(w);
    } }) as HTMLInputElement;
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '对比显示'),
      seg,
      compareMode === 'wipe' ? slider : null,
      el('label', { class: 'flex items-center gap-2 mt-2', style: { cursor: 'pointer', fontSize: '13px' } }, [
        el('input', { type: 'checkbox', checked: showChanges ? 'checked' : undefined, onChange: (e: Event) => { showChanges = (e.target as HTMLInputElement).checked; viewer?.redrawOverlay(); } }),
        '高亮病灶变化',
      ]),
      el('div', { class: 'flex gap-2 mt-3' }, [
        el('button', { class: 'btn btn-sm', onClick: () => viewer?.zoomBy(1.3) }, '＋'),
        el('button', { class: 'btn btn-sm', onClick: () => viewer?.zoomBy(1 / 1.3) }, '－'),
        el('button', { class: 'btn btn-sm', style: { flex: '1' }, onClick: () => viewer?.fit() }, '适应'),
      ]),
    ]));

    // 对齐 QA
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '对齐质量'),
      align ? el('div', {}, [
        el('div', { class: 'metric-row' }, [el('span', { class: 'text-soft' }, '匹配点 / 内点'), el('span', { class: 'v' }, `${align.matches} / ${align.inliers}`)]),
        el('div', { class: 'metric-row' }, [el('span', { class: 'text-soft' }, '平均对齐残差'), el('span', { class: `v ${align.meanErrorPx < 3 ? 'pass' : 'warn'}` }, `${align.meanErrorPx.toFixed(2)} px`)]),
      ]) : el('div', { class: 'text-sm text-mute' }, '尚未对齐'),
    ]));

    // 变化统计
    const newC = countByType(changes, 'new');
    const resC = countByType(changes, 'resolved');
    const perC = countByType(changes, 'persistent');
    const sum = (r: Record<string, number>) => r.hemorrhage + r.exudate + r.ma;
    panel.appendChild(el('div', { class: 'side-section' }, [
      el('h4', {}, '变化汇总'),
      el('div', { class: 'grid grid-3', style: { gap: '8px' } }, [
        changeStat('新增', sum(newC), STATUS_META.new.color),
        changeStat('消退', sum(resC), STATUS_META.resolved.color),
        changeStat('持续', sum(perC), STATUS_META.persistent.color),
      ]),
      el('div', { class: 'text-sm text-mute mt-2' }, `新增：出血${newC.hemorrhage} 渗出${newC.exudate} 血管瘤${newC.ma}；消退：出血${resC.hemorrhage} 渗出${resC.exudate} 血管瘤${resC.ma}`),
    ]));

    // 变化列表
    const list = el('div', { class: 'ann-list' });
    if (!changes.length) list.appendChild(el('div', { class: 'text-sm text-mute', style: { padding: '8px 2px' } }, '运行对齐后，这里列出新增 / 消退 / 持续病灶，点击可在图上定位。'));
    for (const ch of changes) {
      const meta = STATUS_META[ch.status];
      const item = el('div', { class: `ann-item ${selectedKey === ch.key ? 'selected' : ''}` }, [
        el('span', { class: 'badge', style: { background: meta.bg, color: meta.color } }, meta.label),
        el('span', { class: 'ann-type' }, ({ hemorrhage: '出血', exudate: '渗出', ma: '微血管瘤' } as Record<LesionType, string>)[ch.type]),
        ch.distancePx !== undefined && ch.status === 'persistent' ? el('span', { class: 'ann-meta' }, `偏移 ${ch.distancePx.toFixed(1)}px`) : null,
      ]);
      item.addEventListener('click', () => {
        selectedKey = ch.key;
        viewer?.centerOn(ch.x, ch.y, (viewer.getView().scale) * 2.2);
        viewer?.redrawOverlay();
        renderPanel();
      });
      list.appendChild(item);
    }
    panel.appendChild(el('div', { class: 'side-section' }, [el('h4', {}, `变化明细 (${changes.length})`), list]));

    panel.appendChild(el('div', { class: 'side-section' }, [
      el('div', { class: 'flex gap-2', style: { flexWrap: 'wrap' } }, [
        examA ? el('button', { class: 'btn btn-sm', onClick: () => ctx.navigate(`#/reading/${encodeURIComponent(examA!.id)}`) }, '✏️ 基线阅片') : null,
        examB ? el('button', { class: 'btn btn-sm', onClick: () => ctx.navigate(`#/reading/${encodeURIComponent(examB!.id)}`) }, '✏️ 随访阅片') : null,
        el('button', { class: 'btn btn-sm btn-ghost', onClick: () => ctx.navigate('#/settings') }, '精度自测'),
      ]),
    ]));
  }

  function changeStat(label: string, value: number, color: string): HTMLElement {
    return el('div', { style: { background: 'var(--panel-2)', border: '1px solid var(--border)', borderRadius: '8px', padding: '9px 6px', textAlign: 'center' } }, [
      el('div', { style: { fontSize: '22px', fontWeight: '800', color }, text: String(value) }),
      el('div', { class: 'text-sm text-mute' }, label),
    ]);
  }

  void init();
  return () => { viewer?.destroy(); };
}
