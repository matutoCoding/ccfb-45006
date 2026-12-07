// 页面：设置（主题/视图/参数/医生）+ 数据管理 + 端到端精度自测（Worker 同构流水线）
import type { AppCtx } from '../app';
import type { AppSettings, ThemeMode, ViewMode } from '../core/types';
import { el, clear, toast, badge, confirmDialog, modal } from '../ui/dom';
import { seedDemoData } from '../core/services';
import { formatBytes } from '../ui/dom';
import type { SelfTestReport } from '../core/selftest';

export function mountSettings(container: HTMLElement, ctx: AppCtx): () => void {
  const root = el('div', { class: 'page' });
  container.appendChild(root);
  const s = ctx.settings;

  function section(title: string, hint: string): HTMLElement {
    return el('div', { class: 'card card-pad', style: { marginBottom: '16px' } }, [
      el('h3', { class: 'card-title' }, [title, hint ? el('span', { class: 'hint' }, hint) : null]),
    ]);
  }

  function render(): void {
    clear(root);

    // ---- 偏好设置 ----
    const pref = section('偏好与显示', '保存在本地 IndexedDB / localStorage 配置');
    const themeSel = el('select', { class: 'input', style: { maxWidth: '220px' } }, [
      el('option', { value: 'light', selected: s.theme === 'light' }, '浅色'),
      el('option', { value: 'dark', selected: s.theme === 'dark' }, '深色'),
      el('option', { value: 'system', selected: s.theme === 'system' }, '跟随系统'),
    ]) as HTMLSelectElement;
    themeSel.addEventListener('change', () => ctx.setSettings({ theme: themeSel.value as ThemeMode }));

    const viewSel = el('select', { class: 'input', style: { maxWidth: '220px' } }, [
      el('option', { value: 'natural', selected: s.viewMode === 'natural' }, '原色'),
      el('option', { value: 'contrast', selected: s.viewMode === 'contrast' }, '对比度增强'),
      el('option', { value: 'green', selected: s.viewMode === 'green' }, '绿通道'),
      el('option', { value: 'pseudo', selected: s.viewMode === 'pseudo' }, '伪彩'),
    ]) as HTMLSelectElement;
    viewSel.addEventListener('change', () => ctx.setSettings({ viewMode: viewSel.value as ViewMode }));

    const feather = el('input', { type: 'range', min: '20', max: '140', value: String(s.featherPx), style: { width: '240px' } }) as HTMLInputElement;
    const featherVal = el('span', { class: 'mono text-sm', style: { minWidth: '48px', display: 'inline-block' } }, `${s.featherPx}px`);
    feather.addEventListener('input', () => { featherVal.textContent = `${feather.value}px`; });
    feather.addEventListener('change', () => ctx.setSettings({ featherPx: Number(feather.value) }));

    const clinician = el('input', { class: 'input', placeholder: '阅片医生姓名（用于报告落款）', value: s.clinicianName, style: { maxWidth: '320px' } }) as HTMLInputElement;
    clinician.addEventListener('change', () => ctx.setSettings({ clinicianName: clinician.value.trim() }));

    pref.appendChild(el('div', { class: 'grid grid-2' }, [
      el('label', { class: 'field' }, [el('span', {}, '主题'), themeSel]),
      el('label', { class: 'field' }, [el('span', {}, '默认看法'), viewSel]),
      el('label', { class: 'field' }, [el('span', {}, '接缝羽化宽度（融合）'), el('div', { class: 'flex items-center gap-2' }, [feather, featherVal])]),
      el('label', { class: 'field' }, [el('span', {}, '医生署名'), clinician]),
    ]));
    root.appendChild(pref);

    // ---- 演示数据 ----
    const demo = section('演示数据', '程序化生成：1 个病人 × 2 次检查 × 8 张 45° 瓦片，含血管树/视盘/黄斑/两期病灶真值');
    const demoBtns = el('div', { class: 'flex gap-2', style: { flexWrap: 'wrap' } }, [
      el('button', { class: 'btn btn-primary', onClick: () => runSeed() }, '🧪 生成 / 重置演示数据'),
      el('button', { class: 'btn', onClick: () => ctx.navigate('#/patients') }, '查看病人'),
      el('button', { class: 'btn', onClick: () => ctx.navigate('#/stitch') }, '去拼接'),
    ]);
    demo.appendChild(demoBtns);
    demo.appendChild(el('p', { class: 'text-sm text-mute mt-3' }, '生成器用球面 gnomonic 投影渲染带精确单应真值的瓦片；两次检查包含 4 个消退病灶与 5 个新增病灶，用于验证拼接精度、跨图去重与随访变化检出。'));
    root.appendChild(demo);

    // ---- 精度自测 ----
    const test = section('拼接与去重精度自测', '在 Worker 中运行与 Node 验收脚本同构的端到端流水线，并与生成器真值对比');
    const testBtn = el('button', { class: 'btn btn-primary', id: 'selftest-btn', onClick: () => runSelfTest() }, '▶ 运行端到端精度自测');
    const testHost = el('div', { id: 'selftest-host', class: 'mt-3' });
    test.appendChild(el('div', { class: 'flex gap-2 items-center' }, [testBtn, el('span', { class: 'text-sm text-mute', id: 'selftest-status' }, '未运行')]));
    test.appendChild(testHost);
    root.appendChild(test);

    // ---- 数据管理 ----
    const data = section('本地数据管理', '所有病人 / 检查 / 照片 / 拼接全景 / 标注 / 报告均存于浏览器 IndexedDB');
    const countsHost = el('div', { class: 'grid grid-4', id: 'counts-host' }, [
      countBox('病人', '…'), countBox('检查', '…'), countBox('照片', '…'), countBox('标注', '…'),
    ]);
    data.appendChild(countsHost);
    const storageLine = el('div', { class: 'text-sm text-mute mt-3', id: 'storage-line' }, '存储占用：…');
    data.appendChild(storageLine);
    data.appendChild(el('div', { class: 'flex gap-2 mt-3', style: { flexWrap: 'wrap' } }, [
      el('button', {
        class: 'btn btn-danger',
        onClick: async () => {
          if (await confirmDialog('将清空全部本地数据（病人、检查、照片、拼接、标注、报告），且不可恢复。建议先导出报告。', '清空全部数据')) {
            await ctx.db.clearAll();
            toast('已清空全部数据', 'success');
            render();
          }
        },
      }, '🗑 清空全部数据'),
    ]));
    root.appendChild(data);

    // ---- 关于 ----
    const about = section('系统架构', '');
    about.appendChild(el('div', { class: 'kv-list' }, [
      el('dt', {}, '前端'), el('dd', {}, 'TypeScript + Vite + 原生 DOM'),
      el('dt', {}, '渲染'), el('dd', {}, 'WebGL2 纹理着色器（原色 / 对比度 / 绿通道 / 伪彩）+ Canvas2D 标注叠加'),
      el('dt', {}, '计算'), el('dd', {}, 'Web Worker：血管增强、Zhang-Suen 骨架、分叉匹配、RANSAC、ECC 仿射、Laplacian 多频段融合、病灶检测聚类、血管度量'),
      el('dt', {}, '存储'), el('dd', {}, 'IndexedDB（病人/检查/瓦片 Blob/全景/标注/报告/设置）'),
      el('dt', {}, '验证'), el('dd', {}, 'scripts/verify.ts（tsx 运行）输出接缝像素误差、去重计数与随访变化召回'),
    ]));
    root.appendChild(about);

    void refreshCounts();
  }

  function countBox(label: string, value: string): HTMLElement {
    return el('div', { class: 'stat' }, [el('div', { class: 'stat-label' }, label), el('div', { class: 'stat-value', style: { fontSize: '22px' }, text: value })]);
  }

  async function refreshCounts(): Promise<void> {
    const [patients, exams, mosaics, reports] = await Promise.all([
      ctx.db.listPatients(), ctx.db.listExams(), ctx.db.listMosaics(),
      ctx.db.listReports(),
    ]);
    let tiles = 0;
    for (const e of exams) tiles += (await ctx.db.listTilesByExam(e.id)).length;
    const annLists = await Promise.all(patients.map((p) => ctx.db.listAnnotationsByPatient(p.id)));
    const annCount = annLists.flat().length;
    const host = document.getElementById('counts-host');
    if (host) {
      clear(host);
      host.appendChild(countBox('病人', String(patients.length)));
      host.appendChild(countBox('检查', String(exams.length)));
      host.appendChild(countBox('照片', String(tiles)));
      host.appendChild(countBox('标注', String(annCount)));
    }
    const est = await ctx.db.storageEstimate();
    const line = document.getElementById('storage-line');
    if (line) line.textContent = `存储占用约 ${formatBytes(est.bytes)}（含 ${mosaics.length} 份拼接全景、${reports.length} 份报告）`;
  }

  async function runSeed(): Promise<void> {
    const host = el('div', {});
    const fill = el('div', { class: 'progress-fill', style: { width: '2%' } });
    const msg = el('div', { class: 'text-sm text-soft mt-2' }, '准备中…');
    host.appendChild(el('div', { class: 'progress-block' }, [el('div', { class: 'progress' }, [fill]), msg]));
    const m = modal({ title: '生成演示数据', content: host, width: 520, actions: [{ label: '后台运行', kind: 'ghost', onClick: (h) => h.close() }] });
    try {
      const res = await seedDemoData((_p, pct, message) => {
        fill.style.width = `${Math.max(2, Math.min(100, pct))}%`;
        if (message) msg.textContent = message;
      });
      fill.style.width = '100%';
      msg.textContent = `完成：${res.patient.name}，${res.exams.length} 次检查，${res.tileCount} 张瓦片。`;
      toast('演示数据已就绪', 'success');
      await refreshCounts();
      setTimeout(() => m.close(), 1200);
    } catch (err) {
      msg.textContent = '失败：' + (err instanceof Error ? err.message : String(err));
    }
  }

  async function runSelfTest(): Promise<void> {
    const btn = document.getElementById('selftest-btn') as HTMLButtonElement | null;
    const status = document.getElementById('selftest-status');
    const host = document.getElementById('selftest-host');
    if (btn) btn.disabled = true;
    if (status) status.textContent = '运行中（首次约 1–3 分钟）…';
    clear(host!);
    const log = el('div', { class: 'log-box', id: 'selftest-log' });
    host!.appendChild(log);
    const reportHost = el('div', { id: 'selftest-report' });
    host!.appendChild(reportHost);
    const appendLog = (line: string): void => {
      log.textContent += line + '\n';
      log.scrollTop = log.scrollHeight;
    };
    try {
      const report: SelfTestReport = await ctx.vision.selfTest((phase, _pct, message) => {
        if (phase === 'log' && message) appendLog(message);
      });
      renderReport(report, reportHost);
      if (status) status.textContent = report.pass ? '✅ 全部达标' : '❌ 有未达标项（见下）';
      toast(report.pass ? '精度自测全部通过' : '自测存在未达标项', report.pass ? 'success' : 'warn', 6000);
    } catch (err) {
      appendLog('自测异常：' + (err instanceof Error ? err.stack ?? err.message : String(err)));
      if (status) status.textContent = '运行异常';
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function renderReport(r: SelfTestReport, host: HTMLElement): void {
    clear(host);
    const crit = r.criteria;
    const check = (ok: boolean, label: string, detail: string): HTMLElement =>
      el('div', { class: 'check-item' }, [
        el('span', { class: 'ci-icon' }, ok ? '✅' : '❌'),
        el('div', {}, [el('div', { class: 'fw-700' }, label), el('div', { class: 'text-sm text-soft' }, detail)]),
      ]);
    host.appendChild(el('div', { class: 'check-list mt-3' }, [
      check(crit.seamP95LessThan3, '接缝血管错位 p95 < 3 px', r.exams.map((e) => `${e.examId.slice(-2)}: p95=${e.seam.p95Px.toFixed(2)} / max=${e.seam.maxPx.toFixed(2)}`).join('；')),
      check(crit.dedupCorrect, '同一病灶跨图只算一个', r.exams.map((e) => `GT=${e.gtLesionCount} 簇=${e.clusterCount} 匹配GT=${e.matchedGt} 跨图簇=${e.multiTileClusters}`).join('；')),
      check(crit.followupRecallOk, '随访新增/消退检出', `新增 ${r.followup.newFound}(真值5)，消退 ${r.followup.resolvedFound}(真值4)，持续 ${r.followup.persistentFound}；对齐残差 ${r.followup.alignMeanErrorPx.toFixed(2)}px`),
    ]));
    const table = el('div', { class: 'table-wrap mt-3' }, [
      el('table', { class: 'data' }, [
        el('thead', {}, el('tr', {}, ['检查', '接缝均值', 'p95', '最大', 'GT绝对误差均值', '真值病灶', '检测簇', '匹配GT', '跨图簇'].map((h) => el('th', {}, h)))),
        el('tbody', {}, r.exams.map((e) => el('tr', {}, [
          el('td', { class: 'mono' }, e.examId),
          el('td', { class: e.seam.meanPx < 3 ? 'pass fw-700' : '' }, e.seam.meanPx.toFixed(2)),
          el('td', { class: e.seam.p95Px < 3 ? 'pass fw-700' : 'fail fw-700' }, e.seam.p95Px.toFixed(2)),
          el('td', {}, e.seam.maxPx.toFixed(2)),
          el('td', {}, e.seam.gtAbsMeanPx.toFixed(2)),
          el('td', {}, String(e.gtLesionCount)),
          el('td', {}, String(e.clusterCount)),
          el('td', {}, String(e.matchedGt)),
          el('td', {}, String(e.multiTileClusters)),
        ]))),
      ]),
    ]);
    host.appendChild(table);
    host.appendChild(el('div', { class: `mt-3 fw-700 ${r.pass ? 'pass' : 'fail'}`, style: { fontSize: '16px' } },
      r.pass ? '✅ 结论：拼接对齐、跨图去重与随访变化检测均满足验收标准。' : '❌ 结论：部分指标未达标，请查看上方日志与各检查数值。'));
    host.appendChild(el('div', { class: 'text-sm text-mute mt-2' }, `报告时间 ${r.generatedAt}。该自测在浏览器 Worker / Node(tsx) 共用同一套纯 TS 视觉核心。`));
  }

  render();
  return () => { /* 页面无长生命周期资源 */ };
}

void badge;
