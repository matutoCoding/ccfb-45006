// 可视化调试：导出瓦片原图 / 血管掩码 / 骨架 / 检测点 vs GT 分叉
import { buildDemoDataset, gToTile } from '../src/core/generate/fundusGenerator';
import { prepareTile } from '../src/core/vision/register';
import { Canvas, writePng } from './png';

const ds = buildDemoDataset(20261208);
const exam = ds.exams[0];

for (const ti of [0, 1]) {
  const tile = exam.tiles[ti];
  const tag = `tile${ti + 1}`;
  writePng(`tmp-debug/${tag}_orig.png`, tile.width, tile.height, tile.image.data);

  const pf = prepareTile({ id: tile.id, image: tile.image });
  // 掩码
  const mc = new Canvas(tile.width, tile.height);
  for (let p = 0; p < tile.width * tile.height; p++) {
    const v = pf.features.mask[p] ? 255 : 0;
    mc.data[p * 4] = v; mc.data[p * 4 + 1] = v; mc.data[p * 4 + 2] = v; mc.data[p * 4 + 3] = 255;
  }
  writePng(`tmp-debug/${tag}_mask.png`, tile.width, tile.height, mc.data);

  // 骨架 + 检测 junction（红）+ GT 分叉（绿圈）
  const sc = new Canvas(tile.width, tile.height);
  sc.fromRgba(tile.image.data);
  for (let p = 0; p < tile.width * tile.height; p++) {
    if (pf.features.skeleton[p]) {
      const i = p * 4;
      sc.data[i] = 255; sc.data[i + 1] = 255; sc.data[i + 2] = 0; sc.data[i + 3] = 255;
    }
  }
  for (const k of pf.keypoints) sc.dot(k.x, k.y, 3, [255, 0, 0]);
  for (const bid of tile.gt.visibleBifurcations) {
    const b = ds.tree.bifs.find((x) => x.id === bid)!;
    const t = gToTile(tile.gt.pose, b.x, b.y)!;
    // 绿色空心圈
    for (let a = 0; a < 32; a++) {
      const ang = (a / 32) * Math.PI * 2;
      sc.dot(t[0] + Math.cos(ang) * 9, t[1] + Math.sin(ang) * 9, 1, [0, 255, 0]);
    }
  }
  writePng(`tmp-debug/${tag}_junctions.png`, tile.width, tile.height, sc.data);

  // 高分关键点（score>0.3）画蓝圈 + 分支方向
  const hc = new Canvas(tile.width, tile.height);
  hc.fromRgba(tile.image.data);
  for (const k of pf.keypoints.filter((k) => k.score > 0.3)) {
    hc.dot(k.x, k.y, 5, [0, 120, 255]);
    hc.line(k.x, k.y, k.x + Math.cos(k.angle) * 22, k.y + Math.sin(k.angle) * 22, [0, 255, 255], 1);
  }
  writePng(`tmp-debug/${tag}_high.png`, tile.width, tile.height, hc.data);
  console.log(tag, 'junctions=', pf.keypoints.length, 'high(>0.3)=', pf.keypoints.filter((k) => k.score > 0.3).length);
}
console.log('written to tmp-debug/');
