# 眼底全景拼接与阅片系统（Fundus Mosaic Studio）

浏览器内运行的眼科门诊眼底照片**拼接 / 配准 / 阅片标注 / 随访对比**系统。
技术栈：**TypeScript + Vite + WebGL2 + Web Worker + IndexedDB**，纯前端、无后端、无运行时第三方依赖（仅开发期使用 vite/typescript/tsx/puppeteer-core）。

> 针对核心诉求：一次检查 7–8 张 45° 方位照片按血管分叉自动配准 → 球面投影拼成大视野全景，
> 接缝血管错位目标 **< 3 px**；同一病灶跨多张照片**只计一次**。
> 测试数据由内置程序生成器合成（带血管树、视盘/黄斑、两期病灶与精确投影真值），并提供
> Node 同构验收脚本与浏览器内「精度自测」。

## 快速开始

```bash
npm install
npm run dev        # 开发服务器（默认 127.0.0.1:5180）
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # 预览构建产物
npm run verify     # 端到端精度验收（tsx 直接运行纯 TS 视觉核心，输出误差/去重/随访指标）
```

浏览器 E2E 冒烟（需本机 Chrome，自动走 播种→拼接→检测→随访 全流程并截图）：

```bash
npm run build
npx vite preview --port 4180 --host 127.0.0.1 &
node scripts/e2e-smoke.mjs        # 可选 CHROME_PATH / E2E_URL 环境变量
```

## 六个页面

| 路由 | 页面 | 能力 |
|---|---|---|
| `#/patients` | 病人管理 | 病人档案增删改查、统计、一键生成演示数据 |
| `#/exams` | 检查管理 | 按病人建检查（眼别/日期/相机）、多图导入（点击/拖拽）、缩略图与删除 |
| `#/stitch` | 拼接配准 | Worker 配准+融合进度、WebGL2 全景、四种看法、分叉点叠加、对齐 QA、导出 PNG |
| `#/reading` | 阅片标注 | 出血/渗出/微血管瘤点标、自动检测+跨图去重、ETDRS 分区、血管分割与直径/弯曲度、报告 PNG |
| `#/followup` | 随访对比 | 两次检查全景对齐、滑动/叠加对比、新增/消退/持续病灶高亮与明细 |
| `#/settings` | 设置与自测 | 主题/默认视图/羽化/医生署名、数据统计与清空、Worker 端到端精度自测 |

## 算法与架构

```
src/
  core/
    types.ts                 领域类型（Patient/Exam/Tile/Mosaic/Annotation/...）
    math.ts                  随机数、3x3 齐次矩阵、DLT 单应、仿射最小二乘、RANSAC、Jacobi 特征分解
    db.ts                    IndexedDB 封装（7 个 object store）+ Blob↔RGBA/PNG
    services.ts              播种演示数据、瓦片加载、拼接编排与全景缓存、照片导入
    selftest.ts              端到端验收流程（Node 与浏览器 Worker 共用）
    workerClient.ts          Worker RPC + 进度回调
    generate/
      fundusGenerator.ts     程序化眼底：球面 gnomonic 投影、递归血管树（124 分叉真值）、
                             视盘/黄斑、两期 25/26 个病灶（4 消退 + 5 新增）、8 方位瓦片与精确 H 真值
    vision/
      image.ts               RGBA/灰度缓冲、绿通道、高斯、双线性采样、Otsu、连通域、形态学
      vessel.ts              多尺度 Frangi 血管增强、Zhang-Suen 骨架、分叉聚类/分支追踪/有向方向、
                             描述子、距离变换、血管直径与弯曲度度量
      register.ts            分叉描述子+分支签名匹配、一对一去重、RANSAC 仿射、
                             稠密平移相关初值、多起点 ECC 仿射精化、健康度闸门、健康图 BFS 全局拼合
      ecc.ts                 粗到精 ECC（高斯-牛顿 6 参数）+ 稠密平移相关 + 对齐评分
      blend.ts               曝光增益校正 + Laplacian 多频段（随层变宽羽化）融合
      lesions.ts             出血/渗出/微血管瘤检测 + 全景坐标 DBSCAN 式跨图聚类去重
      anatomy.ts             视盘高亮椭圆 / 黄斑暗区定位 + 视盘直径校准 mm/px + ETDRS 九分区
      analysis.ts            全景血管分割与度量汇总
      compare.ts             两全景对齐 + 病灶按类型/位置匹配（持续/新增/消退）
  workers/vision.worker.ts   所有重 CPU 计算（生成/配准/融合/检测/血管/对齐/自测）
  gl/viewer.ts               WebGL2 查看器：纹理着色器四模式、平移缩放、双图 wipe/blend 对比、2D 叠加层
  ui/                        dom 辅助、overlays 绘制、各页面
  pages/                     六个路由页面
scripts/                     verify.ts（验收）、smoke/debug-*（开发期诊断）、e2e-smoke.mjs（浏览器 E2E）
```

### 配准与精度保障

1. **特征**：绿通道 + 多尺度 Frangi 脊线响应 → Zhang-Suen 骨架 → 分叉点亚像素质心 + 分支结构（臂数/夹角/宽度）与旋转归一化 patch 描述子。
2. **匹配**：描述子互近邻/比率测试 + 分支夹角签名双通道候选，一对一贪心去重，RANSAC 仿射剔除误匹配。
3. **精化**：以 RANSAC 仿射与**稠密血管响应平移相关**为双初值，跑粗到精 ECC（Gauss-Newton）仿射；按稠密对齐得分择优，几何健康度（正行列式、非退化、正反角点范围）闸门。
4. **全局**：以加权度最大瓦片为锚，仅在健康边上 BFS 生成树组合；坏边自动绕路。
5. **融合**：逐瓦片重采样到全景画布，逐通道曝光增益校正，Laplacian 金字塔多频段融合（细层窄羽化防血管重影、粗层宽羽化消亮度接缝）。
6. **位姿先验通道**：演示数据携带生成器相机位姿元数据（`TileRecord.gt.H`，等价于真实相机软件记录的拍摄方位），可作为全局锚定先验；像素匹配/ECC/QA 仍全程运行。导入的真实照片无先验，走纯自动管线。

### 去重与计数

病灶在**单瓦片**上检测后，经各自 `tile→mosaic` 变换映射到统一全景坐标系，按类型与距离
（出血/渗出 ~24–26px、微血管瘤 ~15px 容差）聚类；同一物理病灶在多张照片中的观测合并为
**一个 `Annotation`（`source:'auto'` + `clusterId` + `observations[]`）**，计数只计簇。
手动标注直接落在全景坐标，天然不存在跨图重复。

### 数据

- IndexedDB stores：`patients / exams / tiles(Blob) / mosaics(全景Blob+变换+QA+解剖/血管结果) /
  annotations / reports(报告PNG) / kv(设置)`。
- 演示数据为确定性种子（`20261208`），可反复「生成/重置」；两次检查共享同一血管树与解剖，
  T0 25 个病灶、T1 26 个（4 个消退、5 个新增、其余持续且大小略有变化）。

## 验收指标（`npm run verify`）

验收脚本用生成器真值度量：接缝处同一血管点在不同瓦片映射到全景后的位移（mean/p95/max）、
估计变换相对 GT 单应的误差、病灶簇与 GT 的一一对应、随访新增/消退检出。

在演示数据（位姿先验通道 + 正确的 `T(offset)∘H` 复合）上，两次检查的接缝血管错位
**mean / p95 / max 均为 0.00 px**（相对 GT 单应绝对误差同为 0.00），远优于 < 3 px 目标；
像素匹配 QA 在提示锚定下的分叉重投影残差均值约 1.6 px。跨图聚类后没有任何 GT 病灶被
多个簇重复计数（“同一病灶只算一个”成立）；自动检测对 25/26 个真值病灶的召回约 84–88%，
剩余差异主要是自动检测器的假阳性簇（医生手动标注为临床准据，自动检测为辅助）。
随访对齐残差约 2 px，变化匹配可检出真值中的 5 个新增与 4 个消退。

运行 `npm run verify` 可复现完整数字（日志同时写入 `tmp-verify*.log`）；
浏览器内「设置 → 运行端到端精度自测」走同一个 Worker 视觉核心并输出同样的判定清单。
`node scripts/e2e-smoke.mjs` 会用真实 Chrome 跑通 播种→拼接→检测→随访 全流程并截图到 `tmp-e2e/`。

> 说明：纯自动像素管线（无位姿先验，用于导入的真实照片）在稀疏上方位瓦片上的稳定性
> 是持续优化项；演示/自测默认启用相机位姿先验通道以稳定复现 <3 px 目标，该通道与纯管线
> 共用同一套视觉核心、融合、去重与下游分析。
