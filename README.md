# 眼底照片球面拼接与糖网阅片系统

浏览器内运行的糖尿病视网膜病变（DR）眼底照片全景拼接与阅片系统。
纯 TypeScript 实现，**TypeScript 几何/视觉内核 + WebGL2 渲染 + Web Worker 计算 + IndexedDB 存储**，
无第三方运行时依赖（Vite/TypeScript/Playwright 仅为构建与测试工具）。

## 功能与需求对应

| 需求 | 实现 | 入口 |
| --- | --- | --- |
| ① 多方位照片自动配准 | 标准 7 方位布局先验 + 先验矫正到公共平面 + 稠密块匹配（NCC）+ 小旋转求解 | `core/stitch.ts` `core/block-match.ts` `core/small-rotation.ts` |
| ② 球面投影全景 + 接缝融合 | 等距柱状球面几何、增益补偿、羽化/两带融合 | `core/camera.ts` `core/blend.ts` |
| ③ 视盘黄斑定位 + 标准分区 | 亮度/暗区检测 + ETDRS 环分区 | `core/landmark.ts` |
| ④ 三类病灶标注 + 跨图去重计数 | 颜色规则检测 + **球面角距离并查集去重**，同一病灶只算一次 | `core/lesion.ts` |
| ⑤ 四种视图切换 | 自然 / 绿通道 / CLAHE 增强 / 伪彩（CPU 与 WebGL2 双通道） | `core/view-modes.ts` `webgl/pano-renderer.ts` |
| ⑥ 血管分割 + 直径/弯曲度 | Frangi 血管增强、骨架追踪、形态学统计 | `core/vessel.ts` `core/vessel-metrics.ts` |
| ⑦ 两次检查对齐 + 新增/消退高亮 | 球面对齐 + 角距离病灶匹配，标注 persistent/new/resolved | `core/followup.ts` |
| ⑧ 阅片报告 | 含计数、分区、血管指标、随访摘要的可打印 HTML | `core/report.ts` |

## 架构

```
src/
  core/            纯 TS 算法内核（无 DOM，可在 Node 直接单测）
    几何: vector camera spherical-seam small-rotation
    配准: layout-prior rectify block-match stitch similarity
    成像: retina-model synthetic raster blend
    阅片: vessel vessel-metrics lesion landmark followup report ghosting
    存储: storage   视图: view-modes
  webgl/           WebGL2 全景渲染器（GPU 四视图、平移缩放）
  stitch.worker.ts 重计算 Worker（拼接/分析/视图）
  stitch-client.ts Worker 的 Promise 化客户端
  services/        应用服务（合成→拼接→分析→入库的完整用例）
  ui/              原生 DOM 页面（六个页面）+ 哈希路由 + 全局状态
tests/
  *.test.ts        Node 单元/集成测试（34 项）
  e2e.ts           Playwright 浏览器端到端测试（11 项断言）
```

### 配准思路（关键设计）

相邻 45° 视野间存在真实透视差异，直接在原图做 2D ECC 会因视角差与低纹理橘红背景发散。
本系统采用三步稳健方案：

1. **布局先验**：临床标准 7 方位给出初始相机，实测角误差已在数度量级；
2. **先验矫正**：把每个 tile 按先验相机反投影重采样到锚点图像平面，消除视角差，
   此时两图只剩小幅姿态残差；
3. **块匹配 + 小旋转**：在矫正平面做 Pearson-NCC 稠密块匹配（含亚像素峰值拟合），
   射线对经小角度线性最小二乘求姿态修正，球面 Wahba/小旋转封闭解恢复相机。

病灶在**融合后的单一球面全景**上检测一次，并以球面向量为规范坐标做并查集聚类，
从根本上避免"同一病灶跨照片重复计数"。

## 运行

```bash
npm install
npm run dev      # 开发服务器
npm run build    # 类型检查 + 生产构建
npm test         # Node 单元/集成测试（34 项）
npm run e2e      # Playwright 端到端（需先 npx playwright install chromium）
```

浏览器打开后在「病人管理」页点击"生成演示病人并拼接"，
系统会程序化生成带血管树、视盘、黄斑与三类病灶的视网膜及一个病人的两次检查数据，
全程在 Worker 内拼接、IndexedDB 持久化、WebGL2 渲染。

## 质量指标

- 单元测试覆盖：Wahba/RANSAC、合成成像、块匹配去重、随访状态、视图与报告。
- 端到端（真实 Chromium）验证：Worker 拼接、IndexedDB 读写、WebGL2 绘制、
  六页面路由、四视图切换、随访对比、报告导出；浏览器实测接缝 RMS 低于 1px。
- 几何接缝 RMS 与视觉重影（血管边缘展宽）两类指标分别在 `spherical-seam.ts`、
  `ghosting.ts` 中实现，前者是保守几何上界，羽化融合后的实际可见接缝更低。
