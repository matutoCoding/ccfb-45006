/**
 * 阅片报告生成：把全景统计、病灶计数、分区分布与血管指标
 * 组装成可打印的独立 HTML（含内联样式，可直接浏览器打印为 PDF）。
 */
import type {
  AnnotationRecord,
  Exam,
  Patient,
  PanoRecord,
  Lesion,
  LesionKind,
} from './types.ts';
import { countLesions } from './lesion.ts';
import { classifyZone } from './landmark.ts';

const KIND_CN: Record<LesionKind, string> = {
  hemorrhage: '出血点',
  exudate: '渗出',
  microaneurysm: '微血管瘤',
};

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}

export interface ReportInput {
  patient: Patient;
  exam: Exam;
  pano: PanoRecord;
  annotation: AnnotationRecord | undefined;
  /** 可选：随访对比摘要 */
  followup?: { newCount: number; resolvedCount: number; persistentCount: number };
  footer: string;
}

export function buildReportHtml(input: ReportInput): string {
  const { patient, exam, pano, annotation, followup, footer } = input;
  const lesions: Lesion[] = annotation?.lesions ?? [];
  const counts = countLesions(lesions);
  const hasLandmarks = !!(annotation?.opticDisc && annotation?.macula);
  const zoneMap = new Map<string, number>();
  if (hasLandmarks && annotation) {
    for (const l of lesions) {
      const z = classifyZone(l.v, {
        opticDisc: annotation.opticDisc!,
        macula: annotation.macula!,
        discDiameterRad: annotation.vesselStats ? 0.05 : 0.05,
      });
      zoneMap.set(z, (zoneMap.get(z) ?? 0) + 1);
    }
  }
  const vs = annotation?.vesselStats;
  const rows = (Object.keys(KIND_CN) as LesionKind[]).map((k) => `
    <tr><td>${KIND_CN[k]}</td><td>${counts[k]}</td></tr>`).join('');
  const zoneRows = [...zoneMap.entries()].map(([z, n]) => `<tr><td>${esc(z)}</td><td>${n}</td></tr>`).join('')
    || '<tr><td colspan="2" class="muted">需定位视盘/黄斑后生成</td></tr>';

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>阅片报告 - ${esc(patient.name)}</title>
<style>
  body { font-family: "Microsoft YaHei", system-ui, sans-serif; margin: 32px; color: #1a1a1a; }
  h1 { font-size: 22px; border-bottom: 2px solid #2a6; padding-bottom: 8px; }
  h2 { font-size: 16px; margin-top: 24px; }
  table { border-collapse: collapse; width: 100%; margin-top: 8px; }
  th, td { border: 1px solid #999; padding: 8px 10px; text-align: left; font-size: 13px; }
  th { background: #f0f4f0; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 24px; font-size: 13px; }
  .muted { color: #777; }
  .summary { background: #f6faf6; border: 1px solid #bcd; border-radius: 8px; padding: 14px; margin: 16px 0; }
  .footer { margin-top: 40px; padding-top: 10px; border-top: 1px solid #ccc; color: #666; font-size: 12px; }
  @media print { body { margin: 12mm; } .no-print { display: none; } }
</style></head><body>
<h1>糖尿病视网膜病变眼底阅片报告</h1>
<div class="meta">
  <div><b>姓名：</b>${esc(patient.name)}</div>
  <div><b>性别：</b>${esc(patient.gender)}</div>
  <div><b>年龄：</b>${patient.age}</div>
  <div><b>病历号：</b>${esc(patient.mrNumber)}</div>
  <div><b>检查：</b>${esc(exam.label)}</div>
  <div><b>时间：</b>${new Date(exam.takenAt).toLocaleString('zh-CN')}</div>
  <div><b>全景尺寸：</b>${pano.width} × ${pano.height}</div>
  <div><b>接缝 RMS：</b>${pano.seamRmsPx.toFixed(2)} px</div>
</div>

<div class="summary">
  <b>病灶计数（球面去重，跨图不重复）</b>
  <table><thead><tr><th>类型</th><th>数量</th></tr></thead><tbody>${rows}</tbody>
  <tfoot><tr><td><b>合计</b></td><td><b>${counts.total}</b></td></tr></tfoot></table>
</div>

<h2>标准分区（ETDRS 环）分布</h2>
<table><thead><tr><th>分区</th><th>病灶数</th></tr></thead><tbody>${zoneRows}</tbody></table>

<h2>血管形态学指标</h2>
<table><tbody>
  <tr><td>血管总长度 (px)</td><td>${vs ? vs.totalLengthPx.toFixed(1) : '—'}</td></tr>
  <tr><td>平均血管直径 (px)</td><td>${vs ? vs.meanDiameterPx.toFixed(2) : '—'}</td></tr>
  <tr><td>平均弯曲度</td><td>${vs ? vs.meanTortuosity.toFixed(3) : '—'}</td></tr>
  <tr><td>分叉点数</td><td>${vs ? vs.bifurcationCount : '—'}</td></tr>
  <tr><td>血管段数</td><td>${vs ? vs.segmentCount : '—'}</td></tr>
</tbody></table>

${followup ? `<h2>随访对比</h2><table><tbody>
  <tr><td>新增病灶</td><td>${followup.newCount}</td></tr>
  <tr><td>消退病灶</td><td>${followup.resolvedCount}</td></tr>
  <tr><td>持续病灶</td><td>${followup.persistentCount}</td></tr>
</tbody></table>` : ''}

<p class="muted" style="margin-top:24px">备注：${esc(exam.note ?? '无')}</p>
<div class="footer">${esc(footer)}<br>生成时间：${new Date().toLocaleString('zh-CN')}</div>
<button class="no-print" onclick="window.print()" style="margin-top:16px;padding:8px 18px;">打印 / 导出 PDF</button>
</body></html>`;
}

/** 在新窗口打开报告并触发打印 */
export function openReportWindow(html: string) {
  const w = window.open('', '_blank');
  if (!w) throw new Error('无法打开新窗口，请允许弹窗');
  w.document.write(html);
  w.document.close();
}
