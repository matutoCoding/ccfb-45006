// 快速冒烟：生成数据 + 单次配准，用于开发期排错
import { buildDemoDataset } from '../src/core/generate/fundusGenerator';
import { registerTiles } from '../src/core/vision/register';
import { measureSeam } from '../src/core/selftest';

const t0 = Date.now();
const ds = buildDemoDataset(20261208);
console.log(`dataset built in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`tree: ${ds.tree.segs.length} segments, ${ds.tree.bifs.length} bifurcations`);
console.log(`lesions T0=${ds.lesionsT0.length} T1=${ds.lesionsT1.length} resolved=${ds.resolvedIds} new=${ds.newIds}`);
const exam = ds.exams[0];
for (const t of exam.tiles) {
  let alphaZero = 0;
  for (let i = 3; i < t.image.data.length; i += 4) if (t.image.data[i] === 0) alphaZero++;
  const visB = t.gt.visibleBifurcations.length;
  const visL = t.gt.visibleLesions.length;
  console.log(`${t.id} ${t.width}x${t.height} alpha0=${alphaZero} visBif=${visB} visLes=${visL} roll=${t.gt.pose.roll.toFixed(3)}`);
}

const t1 = Date.now();
const reg = registerTiles(
  exam.tiles.map((t) => ({ id: t.id, image: t.image })),
  { progress: (phase, pct, msg) => { if (phase === 'match' || phase === 'global' || phase === 'done') console.log(`  [${phase} ${pct}%] ${msg ?? ''}`); } },
);
console.log(`registered in ${((Date.now() - t1) / 1000).toFixed(1)}s`);
console.log('QA:', JSON.stringify(reg.qa, null, 1));
console.log('anchor:', reg.anchorTileId, 'mosaic:', reg.mosaicWidth, 'x', reg.mosaicHeight);
for (const e of reg.edges) {
  console.log(`edge ${e.a}->${e.b} matches=${e.matchCount} inliers=${e.inlierCount} mean=${e.meanErrorPx.toFixed(2)} icp=${e.refinedErrorPx.toFixed(2)} iters=${e.icpIters}`);
}
const seam = measureSeam(ds, exam, reg);
console.log('SEAM:', JSON.stringify(seam, null, 1));
