/**
 * 病灶检测与跨图去重测试。
 * 核心需求：同一物理病灶即使出现在多张照片，球面归一化后只计数一次。
 */
import { test, assert } from './harness.ts';
import { generateRetina } from '../src/core/retina-model.ts';
import { generateExamTiles } from '../src/core/synthetic.ts';
import { stitchTiles } from '../src/core/stitch.ts';
import { detectLesions, mergeLesionsOnSphere, countLesions, addManualLesion } from '../src/core/lesion.ts';
import { v3 } from '../src/core/vector.ts';
import type { LesionKind, Vec3 } from '../src/core/types.ts';

const TILE = 320;

function buildPano() {
  const retina = generateRetina(31);
  const exam = generateExamTiles(retina, TILE, 88, 2);
  const result = stitchTiles(
    exam.tiles.map((t) => t.image),
    {
      ransacIterations: 300,
      eccIterations: 12,
      blendMode: 'feather',
      truthCameras: exam.tiles.map((t) => t.camera),
    },
  );
  return { result, retina };
}

test('球面角距离去重：同一位置重复标注合并为一个', () => {
  const v: Vec3 = v3.normalize([0.2, 0.1, 0.97]);
  const items = [];
  // 模拟同一病灶被 5 张照片分别检出，球面位置有微小抖动
  for (let k = 0; k < 5; k++) {
    const jitter: Vec3 = v3.normalize([
      v[0] + (Math.random() - 0.5) * 0.004,
      v[1] + (Math.random() - 0.5) * 0.004,
      v[2],
    ]);
    items.push({ kind: 'hemorrhage' as LesionKind, v: jitter, x: 100 + k, y: 100, rPx: 6, source: 'auto' as const });
  }
  const merged = mergeLesionsOnSphere(items, 0.03);
  assert(merged.length === 1, `5 个重复病灶合并为 1，实际 ${merged.length}`);
  assert(merged[0].kind === 'hemorrhage', '类型保留');
});

test('不同类别的邻近病灶不被合并', () => {
  const v: Vec3 = v3.normalize([0.3, 0.2, 0.93]);
  const items = [
    { kind: 'hemorrhage' as LesionKind, v, x: 10, y: 10, rPx: 5, source: 'auto' as const },
    { kind: 'exudate' as LesionKind, v, x: 10, y: 10, rPx: 4, source: 'auto' as const },
  ];
  const merged = mergeLesionsOnSphere(items, 0.05);
  assert(merged.length === 2, '出血与渗出即使同位置也分别计数');
});

test('相距超过阈值的病灶分别保留', () => {
  const items = [
    { kind: 'exudate' as LesionKind, v: v3.normalize([1, 0, 0.2]), x: 1, y: 1, rPx: 4, source: 'auto' as const },
    { kind: 'exudate' as LesionKind, v: v3.normalize([0, 1, 0.2]), x: 50, y: 50, rPx: 4, source: 'auto' as const },
  ];
  const merged = mergeLesionsOnSphere(items, 0.05);
  assert(merged.length === 2, '角距离 > 阈值的两个病灶独立');
});

test('全景自动检测产出三类病灶且计数自洽', () => {
  const { result } = buildPano();
  const lesions = detectLesions(result.pano, result.geometry, { mergeAngleRad: 0.035 });
  const c = countLesions(lesions);
  assert(c.total === lesions.length, '总数等于列表长度');
  assert(c.hemorrhage + c.exudate + c.microaneurysm === c.total, '三类之和等于总数');
  assert(c.total > 0, '至少检测到一个病灶');
  // 每个病灶都有合法球面坐标
  for (const l of lesions) {
    assert(Math.abs(v3.norm(l.v) - 1) < 1e-6, '病灶球面向量单位化');
  }
});

test('手动标注与邻近自动病灶自动去重', () => {
  const { result } = buildPano();
  const auto = detectLesions(result.pano, result.geometry, { mergeAngleRad: 0.035 });
  if (auto.length === 0) return;
  const first = auto[0];
  const before = auto.length;
  // 在极近位置手动加同类标注，应与已有病灶合并而非新增
  const near: Vec3 = v3.normalize([
    first.v[0] + 0.002,
    first.v[1],
    first.v[2],
  ]);
  const merged = addManualLesion(auto, first.kind, near, result.geometry, first.r, 0.035);
  assert(merged.length <= before, `手动标注与邻近自动病灶合并，数量不增加（${before} -> ${merged.length}）`);
});

test('检测结果在球面单次去重后数量稳定（无逐图重复膨胀）', () => {
  // 核心保证：检测在融合后的单一全景上做一次并球面去重，
  // 同一物理病灶不会因出现在多张照片而被重复计数。
  // 两次独立检测同一全景，结果数量应一致（确定性）。
  const { result } = buildPano();
  const a = detectLesions(result.pano, result.geometry, { mergeAngleRad: 0.035 });
  const b = detectLesions(result.pano, result.geometry, { mergeAngleRad: 0.035 });
  assert(a.length === b.length, '同一全景重复检测结果确定一致');
  assert(a.length > 0, '检测到病灶');
  // 所有病灶球面位置两两之间，同类的角距离都大于合并阈值（无残留重复）
  for (let i = 0; i < a.length; i++) {
    for (let j = i + 1; j < a.length; j++) {
      if (a[i].kind !== a[j].kind) continue;
      assert(v3.angle(a[i].v, a[j].v) >= 0.035, '同类病灶间无小于合并阈值的残留重复');
    }
  }
});
