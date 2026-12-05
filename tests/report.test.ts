/** 报告生成与视图模式测试 */
import { test, assert } from './harness.ts';
import { buildReportHtml } from '../src/core/report.ts';
import { renderView } from '../src/core/view-modes.ts';
import { generateRetina } from '../src/core/retina-model.ts';
import { generateExamTiles } from '../src/core/synthetic.ts';
import { stitchTiles } from '../src/core/stitch.ts';
import { detectLesions } from '../src/core/lesion.ts';
import type { Patient, Exam, PanoRecord, AnnotationRecord } from '../src/core/types.ts';

test('四种视图模式都产出合法位图', () => {
  const retina = generateRetina(99);
  const exam = generateExamTiles(retina, 256, 5, 2);
  const result = stitchTiles(
    exam.tiles.map((t) => t.image),
    { ransacIterations: 200, eccIterations: 8, blendMode: 'feather', truthCameras: exam.tiles.map((t) => t.camera) },
  );
  for (const mode of ['natural', 'green', 'enhanced', 'pseudocolor'] as const) {
    const out = renderView(result.pano, mode);
    assert(out.width === result.pano.width && out.height === result.pano.height, `${mode} 尺寸一致`);
    let valid = 0;
    for (let i = 3; i < out.data.length; i += 4) if (out.data[i] > 0) valid++;
    assert(valid > 0, `${mode} 含有效像素`);
  }
});

test('报告 HTML 含病人信息、病灶计数与页脚', () => {
  const retina = generateRetina(99);
  const examSet = generateExamTiles(retina, 256, 5, 2);
  const result = stitchTiles(
    examSet.tiles.map((t) => t.image),
    { ransacIterations: 200, eccIterations: 8, blendMode: 'feather', truthCameras: examSet.tiles.map((t) => t.camera) },
  );
  const lesions = detectLesions(result.pano, result.geometry, { mergeAngleRad: 0.04 });
  const patient: Patient = {
    id: 'p1', name: '张三', gender: '男', age: 58, mrNumber: 'MR000123', createdAt: 0, note: '测试',
  };
  const exam: Exam = {
    id: 'e1', patientId: 'p1', label: '首次检查', takenAt: Date.now(), tileIds: [], panoId: 'pan1', note: '备注X',
  };
  const pano: PanoRecord = {
    id: 'pan1', examId: 'e1', blobKey: 'k', geometry: result.geometry,
    cameras: result.cameras, residuals: result.residuals, seamRmsPx: result.seamRmsPx,
    width: result.pano.width, height: result.pano.height, createdAt: 0,
  };
  const ann: AnnotationRecord = {
    id: 'a1', examId: 'e1', panoId: 'pan1', lesions,
    opticDisc: null, macula: null, vesselStats: undefined, updatedAt: 0,
  };
  const html = buildReportHtml({
    patient, exam, pano, annotation: ann,
    followup: { newCount: 2, resolvedCount: 1, persistentCount: 5 },
    footer: '测试医院眼科',
  });
  assert(html.includes('张三'), '含病人姓名');
  assert(html.includes('MR000123'), '含病历号');
  assert(html.includes('测试医院眼科'), '含页脚');
  assert(html.includes('新增病灶') && html.includes('2'), '含随访新增数');
  assert(html.includes('备注X'), '含检查备注');
});
