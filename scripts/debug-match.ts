// 配准链路调试：特征 -> 描述子匹配 -> RANSAC
import { buildDemoDataset, gToTile, TILE_HALF } from '../src/core/generate/fundusGenerator';
import { prepareTile, matchKeypoints, armSignatureDist } from '../src/core/vision/register';
import { ransacAffine, fitHomography, applyH } from '../src/core/math';

const ds = buildDemoDataset(20261208);
const exam = ds.exams[0];
const tA = exam.tiles[0]; // center
const tB = exam.tiles[1]; // ring 1

const FA = prepareTile({ id: tA.id, image: tA.image });
const FB = prepareTile({ id: tB.id, image: tB.image });
console.log(`A junctions=${FA.keypoints.length} endpoints=${FA.features.endpoints.length} skeleton=${FA.features.skeleton.reduce((a,b)=>a+b,0)} mask=${FA.features.mask.reduce((a,b)=>a+b,0)}`);
console.log(`B junctions=${FB.keypoints.length}`);
console.log('A junction scores:', FA.keypoints.map((k) => k.score.toFixed(2)).join(','));
console.log('A arms count:', FA.keypoints.map((k) => k.arms?.length ?? 0).join(','));
console.log('A angles:', FA.keypoints.map((k) => k.angle.toFixed(2)).join(','));

// 与 GT 分叉对照
const gtA = tA.gt.visibleBifurcations;
console.log('GT visible bif A:', gtA.join(','));
let hit = 0;
for (const bid of gtA) {
  const b = ds.tree.bifs.find((x) => x.id === bid)!;
  const t = gToTile(tA.gt.pose, b.x, b.y)!;
  let best = Infinity;
  for (const k of FA.keypoints) best = Math.min(best, Math.hypot(k.x - t[0], k.y - t[1]));
  if (best < 8) hit++;
  console.log(`  ${bid} gt=(${t[0].toFixed(0)},${t[1].toFixed(0)}) nearestDet=${best.toFixed(1)}`);
}
console.log(`GT bif within 8px of detected junction: ${hit}/${gtA.length}`);

// 描述子距离分布
const dists: number[] = [];
for (let ai = 0; ai < FA.keypoints.length; ai++) {
  for (let bi = 0; bi < FB.keypoints.length; bi++) {
    let dot = 0;
    const da = FA.descriptors[ai];
    const db = FB.descriptors[bi];
    for (let i = 0; i < da.length; i++) dot += da[i] * db[i];
    dists.push(1 - Math.max(-1, Math.min(1, dot / da.length)));
  }
}
dists.sort((a, b) => a - b);
console.log('descriptor distances A×B sorted:', dists.slice(0, 20).map((d) => d.toFixed(3)).join(' '));

for (const thr of [0.9, 0.75, 0.62, 0.5, 0.4]) {
  const m = matchKeypoints(FA, FB, thr);
  console.log(`matchKeypoints thr=${thr}: ${m.length}`);
}

// 分支签名距离
const sig: number[] = [];
for (const ka of FA.keypoints) for (const kb of FB.keypoints) sig.push(armSignatureDist(ka, kb));
sig.sort((a, b) => a - b);
console.log('arm sig distances sorted:', sig.slice(0, 15).map((d) => d.toFixed(3)).join(' '));

// 用 GT 对应直接验证：取两片共同可见的 GT 分叉，构造对应，看 RANSAC/单应精度
const common = tA.gt.visibleBifurcations.filter((id) => tB.gt.visibleBifurcations.includes(id));
console.log('common GT bif A/B:', common.join(','));
const src: Array<[number, number]> = [];
const dst: Array<[number, number]> = [];
for (const bid of common) {
  const b = ds.tree.bifs.find((x) => x.id === bid)!;
  const pa = gToTile(tA.gt.pose, b.x, b.y)!;
  const pb = gToTile(tB.gt.pose, b.x, b.y)!;
  if (Math.hypot(pa[0] - TILE_HALF, pa[1] - TILE_HALF) < 430 && Math.hypot(pb[0] - TILE_HALF, pb[1] - TILE_HALF) < 430) {
    src.push(pa);
    dst.push(pb);
  }
}
console.log(`GT correspondences: ${src.length}`);
const Hgt = fitHomography(src, dst);
if (Hgt) {
  let err = 0;
  for (let i = 0; i < src.length; i++) {
    const [x, y] = applyH(Hgt, src[i][0], src[i][1]);
    err += Math.hypot(x - dst[i][0], y - dst[i][1]);
  }
  console.log(`GT-fit homography mean residual: ${(err / src.length).toFixed(3)}px`);
}
const r = ransacAffine(src, dst, { iterations: 100, thresholdPx: 4 });
console.log('ransac on GT:', r ? `inliers=${r.inliers.length}/${src.length} mean=${r.errorMean.toFixed(3)}` : 'null');
