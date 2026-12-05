/** 合成视网膜生成与成像测试 */
import { test, assert } from './harness.ts';
import { generateRetina, evolveRetina } from '../src/core/retina-model.ts';
import { generateExamTiles, standardTileCameras, MASTER_GEOMETRY } from '../src/core/synthetic.ts';
import { v3 } from '../src/core/vector.ts';
import { DEG } from '../src/core/camera.ts';

test('视网膜模型包含完整解剖结构', () => {
  const retina = generateRetina(7);
  assert(retina.vessels.length >= 40, `血管段 >=40，实际 ${retina.vessels.length}`);
  assert(retina.bifurcations.length >= 20, `分叉点 >=20，实际 ${retina.bifurcations.length}`);
  assert(retina.lesions.length >= 20, `病灶 >=20，实际 ${retina.lesions.length}`);
  const kinds = new Set(retina.lesions.map((l) => l.kind));
  assert(kinds.size === 3, '包含出血/渗出/微血管瘤三类');
  assert(v3.angle(retina.opticDisc, retina.fovea) > 10 * DEG, '视盘黄斑间距合理');
});

test('两次检查：病灶有消退、持续与新增', () => {
  const base = generateRetina(11);
  const follow = evolveRetina(base, 99);
  assert(follow.lesions.length < base.lesions.length + 12, '随访病灶数量合理');
  const baseIds = new Set(base.lesions.map((l) => l.id));
  const kept = follow.lesions.filter((l) => baseIds.has(l.id));
  const added = follow.lesions.filter((l) => !baseIds.has(l.id));
  assert(kept.length > 0 && kept.length < base.lesions.length, '存在持续与消退病灶');
  assert(added.length > 0, '存在新增病灶');
  // 血管树不变
  assert(follow.vessels.length === base.vessels.length, '同一病人血管树一致');
});

test('7 张 45° 眼底照片生成且视野为圆形', () => {
  const retina = generateRetina(5);
  const { tiles, master } = generateExamTiles(retina, 384, 123);
  assert(tiles.length === standardTileCameras().length, '7 个方位');
  assert(tiles[0].image.width === 384 && tiles[0].image.height === 384, 'tile 尺寸 384');
  // 四角透明、中心不透明
  const t0 = tiles[0].image;
  assert(t0.data[3] === 0, '左上角在圆形视野外');
  assert(t0.data[((192 * 384 + 192) * 4) + 3] === 255, '中心有效');
  assert(tiles[0].field[192 * 384 + 192] > 0.99, '视野 mask 中心为 1');
  // 各 tile 曝光不同
  const lum = tiles.map((t) => {
    const i = (192 * 384 + 192) * 4;
    return (t.image.data[i] + t.image.data[i + 1] + t.image.data[i + 2]) / 3;
  });
  assert(Math.max(...lum) - Math.min(...lum) > 1, '各照片存在曝光差');
  assert(master.width === MASTER_GEOMETRY.width, '主图尺寸正确');
});

test('不同种子生成不同视网膜', () => {
  const a = generateRetina(1);
  const b = generateRetina(2);
  assert(a.lesions[0].id !== b.lesions[0].id || a.lesions.length !== b.lesions.length, '种子隔离');
});
