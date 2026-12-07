// 检查全局变换矩阵健康度
import { buildDemoDataset } from '../src/core/generate/fundusGenerator';
import { registerTiles } from '../src/core/vision/register';
import { applyH, invert3 } from '../src/core/math';

const ds = buildDemoDataset(20261208);
const exam = ds.exams[0];
const reg = registerTiles(exam.tiles.map((t) => ({ id: t.id, image: t.image })), { progress: () => {} });
console.log('anchor=', reg.anchorTileId, 'mosaic=', reg.mosaicWidth, 'x', reg.mosaicHeight);

const det = (m: number[]) => {
  const [a,b,c,d,e,f,g,h,i] = m;
  return a*(e*i-f*h) - b*(d*i-f*g) + c*(d*h-e*g);
};

console.log('\n== anchorFrame transforms (tile -> anchor) ==');
for (const id of Object.keys(reg.anchorFrameTransforms)) {
  const G = reg.anchorFrameTransforms[id];
  const d = det(G);
  const corners = [[0,0],[900,0],[0,900],[900,900]].map(([x,y]) => applyH(G as any, x, y));
  const xs = corners.map((c)=>c[0]), ys = corners.map((c)=>c[1]);
  console.log(`${id}: det=${d.toExponential(3)} H=[${G.map((v)=>v.toFixed(3)).join(',')}]`);
  console.log(`   cornerX[${Math.min(...xs).toFixed(0)},${Math.max(...xs).toFixed(0)}] cornerY[${Math.min(...ys).toFixed(0)},${Math.max(...ys).toFixed(0)}]`);
}

console.log('\n== edges incident to anchor ==');
for (const e of reg.edges) {
  if (e.a === reg.anchorTileId || e.b === reg.anchorTileId) {
    const H = e.H;
    console.log(`${e.a}->${e.b} inliers=${e.inlierCount} mean=${e.meanErrorPx.toFixed(2)} finalRes=${e.refinedErrorPx.toFixed(2)} det=${det(H).toExponential(3)}`);
    console.log(`   H=[${H.map((v)=>v.toFixed(4)).join(',')}]`);
    const inv = invert3(H);
    const dc = [[0,0],[900,0],[0,900],[900,900]].map(([x,y]) => applyH(inv, x, y));
    const xs = dc.map((c)=>c[0]), ys = dc.map((c)=>c[1]);
    console.log(`   inv corners X[${Math.min(...xs).toFixed(0)},${Math.max(...xs).toFixed(0)}] Y[${Math.min(...ys).toFixed(0)},${Math.max(...ys).toFixed(0)}] detInv=${det(inv).toExponential(3)}`);
  }
}
