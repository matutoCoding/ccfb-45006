/**
 * 拼接诊断脚本：生成合成检查 -> 完整 stitch 管线 -> 输出球面接缝误差。
 * 用法: node --experimental-strip-types tests/diag-stitch.ts [eccIterations]
 */
import { generateRetina } from '../src/core/retina-model.ts';
import { generateExamTiles } from '../src/core/synthetic.ts';
import { stitchTiles } from '../src/core/stitch.ts';
import { sphericalGeometricSeam, overlapSeamError, panoCoverage } from '../src/core/spherical-seam.ts';

const TILE = 384;
console.time('总耗时');
const retina = generateRetina(2026);
const exam = generateExamTiles(retina, TILE, 777);
console.log(`生成 ${exam.tiles.length} 张 tile，master ${exam.master.width}x${exam.master.height}`);

const truthCameras = exam.tiles.map((t) => t.camera);
let result;
try {
  result = stitchTiles(
    exam.tiles.map((t) => t.image),
    {
      ransacIterations: 400,
      eccIterations: Number(process.argv[2] ?? 15),
      blendMode: 'feather',
      truthCameras,
      onProgress: (phase, ratio) => console.log(`  [${(ratio * 100).toFixed(0)}%] ${phase}`),
    },
  );
} catch (e) {
  console.error('拼接失败:', (e as Error).message);
  process.exit(1);
}

console.log(`\n全景尺寸: ${result.pano.width}x${result.pano.height}, 覆盖率=${(panoCoverage(result.pano) * 100).toFixed(1)}%`);
console.log('块匹配精修:');
for (const a of result.alignments) {
  console.log(`  tile${a.b}: 匹配点=${a.inliers}, 平均NCC=${a.ncc.toFixed(3)}`);
}
const seam = sphericalGeometricSeam(result.cameras, truthCameras, result.geometry, TILE, TILE);
console.log(`\n全局几何接缝 RMS=${seam.rmsPx.toFixed(2)}px, 最大=${seam.maxPx.toFixed(2)}px, 样本=${seam.samples}`);
const oseam = overlapSeamError(result.cameras, truthCameras, result.geometry, TILE, TILE);
console.log(`重叠接缝带 RMS=${oseam.rmsPx.toFixed(2)}px, 最大=${oseam.maxPx.toFixed(2)}px, 样本=${oseam.samples}`);
console.timeEnd('总耗时');
