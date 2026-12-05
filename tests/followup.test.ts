/**
 * 随访对比测试：同一病人两次检查，病灶新增/消退/持续判定。
 * 匹配逻辑用确定性构造的病灶列表验证，避免检测器不稳定性干扰。
 */
import { test, assert } from './harness.ts';
import { generateRetina, evolveRetina } from '../src/core/retina-model.ts';
import { generateExamTiles } from '../src/core/synthetic.ts';
import { stitchTiles } from '../src/core/stitch.ts';
import { detectLesions } from '../src/core/lesion.ts';
import { compareFollowup } from '../src/core/followup.ts';
import type { Lesion, RasterImage, CameraPose } from '../src/core/types.ts';

const TILE = 320;

function buildExam(retina: ReturnType<typeof generateRetina>, seed: number) {
  const exam = generateExamTiles(retina, TILE, seed, 2);
  const result = stitchTiles(
    exam.tiles.map((t) => t.image),
    {
      ransacIterations: 250,
      eccIterations: 10,
      blendMode: 'feather',
      truthCameras: exam.tiles.map((t) => t.camera),
    },
  );
  const lesions = detectLesions(result.pano, result.geometry, { mergeAngleRad: 0.04 });
  return { result, lesions };
}

// 用最小合法参数构造 compareFollowup 输入（只测病灶匹配逻辑，相机可为空）
function matchInput(prevLesions: Lesion[], currLesions: Lesion[]) {
  const dummy = { width: 1, height: 1, data: new Uint8ClampedArray(4) } as RasterImage;
  const cams: CameraPose[] = [];
  return {
    prevPano: dummy,
    prevCameras: cams,
    prevLesions,
    currPano: dummy,
    currCameras: cams,
    currLesions,
    tileWidth: TILE,
    tileHeight: TILE,
  };
}

function lesion(id: string, kind: Lesion['kind'], v: Lesion['v']): Lesion {
  return { id, kind, v, x: 0, y: 0, r: 5, source: 'auto' };
}

test('随访匹配只在同类别病灶间进行', () => {
  const prev = [lesion('a', 'hemorrhage', [1, 0, 0])];
  const curr = [lesion('b', 'exudate', [1, 0, 0])];
  const r = compareFollowup(matchInput(prev, curr), 0.1);
  // 出血 vs 渗出即使同位置也不匹配 -> 本次病灶算 new，旧病灶算 resolved
  assert(r.lesions.some((l) => l.kind === 'exudate' && l.status === 'new'), '异类不匹配 -> new');
  assert(r.lesions.some((l) => l.kind === 'hemorrhage' && l.status === 'resolved'), '旧出血 -> resolved');
});

test('同类别近邻病灶判定为持续并建立匹配', () => {
  const v: Lesion['v'] = [0.5, 0.5, Math.SQRT1_2];
  const jitter: Lesion['v'] = [0.502, 0.5, Math.SQRT1_2];
  const prev = [lesion('a', 'hemorrhage', v)];
  const curr = [lesion('b', 'hemorrhage', jitter)];
  const r = compareFollowup(matchInput(prev, curr), 0.05);
  const pers = r.lesions.filter((l) => l.status === 'persistent');
  assert(pers.length === 1, '近邻同类病灶判定为持续');
  assert(pers[0].matchedId === 'a', '记录匹配到的旧病灶 id');
});

test('远离所有旧病灶的本次病灶判定为新增', () => {
  const prev = [lesion('a', 'exudate', [1, 0, 0])];
  const curr = [
    lesion('b', 'exudate', [1, 0, 0]),
    lesion('c', 'exudate', [0, 1, 0]),
  ];
  const r = compareFollowup(matchInput(prev, curr), 0.05);
  assert(r.newCount >= 1, '存在新增病灶');
  assert(r.lesions.some((l) => l.id === 'c' && l.status === 'new'), '远处病灶标记 new');
});

test('计数自洽：new/resolved/persistent 之和正确', () => {
  const prev = [
    lesion('p1', 'hemorrhage', [1, 0, 0]),
    lesion('p2', 'hemorrhage', [0, 1, 0]),
  ];
  const curr = [
    lesion('c1', 'hemorrhage', [1, 0, 0]), // 持续
    lesion('c2', 'hemorrhage', [0, 0, 1]), // 新增
  ];
  const r = compareFollowup(matchInput(prev, curr), 0.05);
  const count = (s: string) => r.lesions.filter((l) => l.status === s).length;
  assert(r.newCount === count('new'), 'newCount 一致');
  assert(r.resolvedCount === count('resolved'), 'resolvedCount 一致');
  assert(r.persistentCount === count('persistent'), 'persistentCount 一致');
  assert(r.persistentCount === 1, '一个持续');
  assert(r.newCount === 1, '一个新增');
  assert(r.resolvedCount === 1, '一个消退');
});

test('端到端：两次真实拼接检查产出合法随访结果', () => {
  const baseRetina = generateRetina(55);
  const followRetina = evolveRetina(baseRetina, 66);
  const prev = buildExam(baseRetina, 101);
  const curr = buildExam(followRetina, 202);
  const r = compareFollowup(
    {
      prevPano: prev.result.pano,
      prevCameras: prev.result.cameras,
      prevLesions: prev.lesions,
      currPano: curr.result.pano,
      currCameras: curr.result.cameras,
      currLesions: curr.lesions,
      tileWidth: TILE,
      tileHeight: TILE,
    },
    0.05,
  );
  const statuses = new Set(r.lesions.map((l) => l.status));
  assert(statuses.has('new') && statuses.has('resolved'), '真实随访含新增与消退');
  assert(
    r.newCount + r.resolvedCount + r.persistentCount === r.lesions.length,
    '三类计数之和等于病灶总数',
  );
});
