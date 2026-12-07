// 按瓦片分解相对 GT 的配准误差，定位错误瓦片/路径
import { buildDemoDataset, gToTile, TILE_HALF } from '../src/core/generate/fundusGenerator';
import { registerTiles } from '../src/core/vision/register';
import { applyH, invert3, matMul } from '../src/core/math';

const ds = buildDemoDataset(20261208);
const exam = ds.exams[0];
const reg = registerTiles(exam.tiles.map((t) => ({ id: t.id, image: t.image })), { progress: () => {} });
const anchorId = reg.anchorTileId;
const gtH = new Map(exam.tiles.map((t) => [t.id, t.gt.H]));
const gtAnchorInv = invert3(gtH.get(anchorId)!);

// 每个瓦片收集 GT 血管采样点的估计误差
const perTile = new Map<string, number[]>();
for (const seg of ds.tree.segs) {
  const samples: Array<[number, number]> = [...seg.pts];
  for (let i = 0; i < seg.pts.length - 1; i++) {
    samples.push([(seg.pts[i][0] + seg.pts[i + 1][0]) / 2, (seg.pts[i][1] + seg.pts[i + 1][1]) / 2]);
  }
  for (const [gx, gy] of samples) {
    for (const tile of exam.tiles) {
      const t = gToTile(tile.gt.pose, gx, gy);
      if (!t) continue;
      if (Math.hypot(t[0] - TILE_HALF, t[1] - TILE_HALF) >= TILE_HALF - 18) continue;
      const GtoAnchor = matMul(gtAnchorInv, gtH.get(tile.id)!);
      const [gax, gay] = applyH(GtoAnchor, t[0], t[1]);
      const [eax, eay] = applyH(reg.anchorFrameTransforms[tile.id], t[0], t[1]);
      const e = Math.hypot(eax - gax, eay - gay);
      if (!perTile.has(tile.id)) perTile.set(tile.id, []);
      perTile.get(tile.id)!.push(e);
    }
  }
}
for (const tile of exam.tiles) {
  const arr = (perTile.get(tile.id) ?? []).sort((a, b) => a - b);
  const med = arr[Math.floor(arr.length / 2)] ?? 0;
  const p95 = arr[Math.floor(arr.length * 0.95)] ?? 0;
  const max = arr[arr.length - 1] ?? 0;
  const mean = arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const isAnchor = tile.id === anchorId;
  console.log(`${tile.id}${isAnchor ? ' [ANCHOR]' : ''}: n=${arr.length} mean=${mean.toFixed(2)} med=${med.toFixed(2)} p95=${p95.toFixed(2)} max=${max.toFixed(2)}`);
}
// 打印每个瓦片 anchorFrame 与 GT 链的矩阵差异（用角点）
console.log('\nmatrix check (estimated anchorFrame vs GT chain, at tile corners):');
for (const tile of exam.tiles) {
  const GtoAnchor = matMul(gtAnchorInv, gtH.get(tile.id)!);
  const Est = reg.anchorFrameTransforms[tile.id];
  const errs: number[] = [];
  for (const [x, y] of [[0, 0], [900, 0], [0, 900], [900, 900]]) {
    const [gax, gay] = applyH(GtoAnchor, x, y);
    const [eax, eay] = applyH(Est, x, y);
    errs.push(Math.hypot(eax - gax, eay - gay));
  }
  console.log(`${tile.id}: cornerErr=[${errs.map((e) => e.toFixed(1)).join(', ')}]`);
}
