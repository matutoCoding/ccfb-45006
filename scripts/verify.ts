// 验收脚本：完整端到端精度自测，输出报告并按标准判定退出码
import { runSelfTest } from '../src/core/selftest';

const report = await runSelfTest((line) => console.log(line));

console.log('\n================ 验收汇总 ================');
for (const e of report.exams) {
  console.log(
    `${e.examId}: 接缝 mean=${e.seam.meanPx.toFixed(2)} p95=${e.seam.p95Px.toFixed(2)} max=${e.seam.maxPx.toFixed(2)}px | ` +
    `GT绝对误差 mean=${e.seam.gtAbsMeanPx.toFixed(2)} max=${e.seam.gtAbsMaxPx.toFixed(2)} | ` +
    `病灶 GT=${e.gtLesionCount} 原始检测=${e.rawDetectionCount} 簇=${e.clusterCount} 匹配GT=${e.matchedGt} 跨图簇=${e.multiTileClusters}`,
  );
}
console.log(
  `随访: 对齐残差=${report.followup.alignMeanErrorPx.toFixed(2)}px inliers=${report.followup.alignInliers} | ` +
  `新增检出=${report.followup.newFound}(真值5) 消退=${report.followup.resolvedFound}(真值4) 持续=${report.followup.persistentFound}`,
);
console.log('判定项:', JSON.stringify(report.criteria, null, 2));
console.log(report.pass ? '\n✅ 全部验收标准通过' : '\n❌ 存在未达标项，需要调参');
process.exitCode = report.pass ? 0 : 1;
