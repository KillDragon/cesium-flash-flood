# Cesium 山洪淹没分析 Demo（cesium-flash-flood）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 开源 CesiumJS Demo：用户在自带 DEM 的山地上画多边形，浏览器内 Worker 计算行波式沟道洪水淹没，动态渲染推进过程、流向粒子与统计面板。

**Architecture:** 纯 TS 前端（无框架）。引擎在 Web Worker 内对 DEM 格网做栅格化 → priority-flood/D8 → Dijkstra 行波推演，输出每格 {到达时间, 衰减, 床面} + 统计时序 + 流线；主线程按播放头扫描渲染：GroundPrimitive 批量格网按水深着色（只改实例颜色属性）+ 点粒子沿 D8 流线漂移。地形由仓库内 int16 GeoTIFF 经 `CustomHeightmapTerrainProvider` 渲染，影像默认免 key Esri、断网用 DEM 晕渲兜底。

**Tech Stack:** Vite + TypeScript（strict）、CesiumJS（npm 锁版本）、geotiff.js、vitest。无后端、无 Docker、无 Cesium Ion。

**Spec:** `docs/superpowers/specs/2026-12-08-flood-demo-design.md`（本计划从该 spec 论证；执行者须同时读 spec）

## Global Constraints

- TS `strict: true`；包管理只用 npm；不引入 eslint/框架/图表库（YAGNI，spec §9）。
- **禁止 Cesium Ion**：任何地方不得出现 `Cesium.Ion.defaultAccessToken` / `createWorldTerrain`；clone 后无需任何账号即可运行（spec 反目标 A2）。
- **任何客户/公司内部数据、代码不得入仓**（spec 反目标 A1）。
- 仓库体积：每场景 DEM < 1 MB、全仓 < 50 MB（spec §6.7 放宽到 DEM 侧，因 quantized-mesh 路线已砍）。
- 引擎常量（spec §6.2 效果契约）：`NODATA = -32768`；水文参数默认值 `peakStageM=2.5, riseSeconds=45, holdSeconds=30, fallSeconds=90, frontSpeedMps=4, uphillPenalty=25, attenuationFloor=0.15`；`dtSeconds=0.5`；渲染格上限 `maxCells=20000`；色带 `DEPTH_RAMP_MAX_M=8`（0m→浅蓝 `(120,200,255,≈120)`，8m→深蓝 `(10,40,120,≈230)`，alpha 随深度线性增、两头值固定）。
- 中文 UI 文案（固定串）：工具条 `画多边形 / 点水源 / 示例多边形 / 场景 / 重置`；引导浮层 `单击绘制多边形顶点，双击结束，Esc 取消`；错误 `淹没区域过小或不在有效地形内`、`该区域无明显沟道，试试示例多边形`。
- 诚实标注句（README 必含，逐字）：中文「简化汇流可视化引擎，非二维水动力模型」，英文 "a simplified flow-routing visualization engine, not a 2D hydrodynamic model"。
- 数据 attribution（逐字，进 DATA_SOURCES.md 与 Esri 图层 credit）：
  - Copernicus：`Contains modified Copernicus data: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA`
  - Esri：`Esri, Maxar, Earthstar Geographics, and the GIS User Community`
- 许可：仓库 MIT（LICENSE 于 Task 1 建立，版权行用 Task 2 确认的 GitHub 用户名）；不得引入 GPL 代码（spec C4）。
- 提交纪律：conventional commits（feat/test/chore/docs）；每条 commit message 末尾加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；建仓与推送已获主人授权（开工即建公开仓，2026-12-08）。
- 环境：Windows + PowerShell；一切验证经 `npm run` 脚本（跨 shell）。
- Vite+Cesium 接法（固定）：`vite-plugin-static-copy` 把 `node_modules/cesium/Build/Cesium/{Workers,Assets,ThirdParty,Widgets}` 拷到 `dist/cesium/`；`index.html` 在模块加载前设 `window.CESIUM_BASE_URL='/cesium/'`。

## Review Focus

1. **多边形覆盖 DEM 无效区（NODATA/边缘）**：期望含 NODATA 格子的区域不产生 NaN 深度、NODATA 格不淹没 → 测试在 Task 5（rasterize 剔除 NODATA 格）。
2. **多边形画在 DEM 外/过小**：期望得到友好中文错误而非崩溃/空动画 → 测试在 Task 8（runAnalysis 对 masked<50 返回 error 分支）。
3. **超大多边形（整场景）**：期望自动降采样且渲染格 ≤20000 → 测试在 Task 11（buildRenderCells 用 60000 格 mask 输入断言 ≤maxCells 且覆盖不为 0）。
4. **时间轴倒拖（seek 回早先时刻）**：期望画面与统计游标回退正确、无残留状态 → 测试在 Task 7（depthAt 纯函数先调 t=100 再调 t=10 断言后者值正确）与 Task 14（Playback.seek 后 onTime 收到回退值）。
5. **场景 DEM 有残洞（void 未填净）**：期望制备产物零 NODATA → 测试在 Task 3（对生成的 tif 断言 NODATA 计数为 0）。

---

### Task 1: 项目脚手架（Vite + TS + Cesium 可跑）

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `src/main.ts`, `.gitignore`, `LICENSE`
- Test: 无单测；验证 = build 通过 + dev 冒烟

**Interfaces:**
- Produces: npm scripts `dev / build / typecheck（tsc --noEmit）/ test（vitest run --passWithNoTests）`；`index.html` 挂 `#cesiumContainer` 与 `#ui-root`；`src/main.ts` 导出可运行的入口（Task 15 重写）。

- [ ] **Step 1: 初始化工程**

在 `D:\orca_work\github\cesium-flash-flood`（已含 `docs/`）执行：`git init -b main`；手写 `package.json`（name `cesium-flash-flood`, type module, scripts 如上）；`npm i cesium geotiff`、`npm i -D vite typescript vitest vite-plugin-static-copy`（都装 latest stable，lockfile 锁死）。`tsconfig.json`：strict、target ES2022、module ESNext、moduleResolution bundler、`types: []`。`.gitignore`：node_modules/ dist/ .vite/。

- [ ] **Step 2: Vite 接 Cesium（Global Constraints 固定配方）**

`vite.config.ts`：react 无关，插件 `vitePluginStaticCopy` 按 Global Constraints 拷 Cesium 四目录；`index.html` 设 `window.CESIUM_BASE_URL`；`src/main.ts` 临时内容：`new Cesium.Viewer(document.getElementById('cesiumContainer')!, { baseLayer: false, baseLayerPicker: false, geocoder: false, animation: false, timeline: false, sceneModePicker: false, navigationHelpButton: false, infoBox: false, selectionIndicator: false })`（纯色球，不触 Ion）。`LICENSE`：MIT，版权行暂写 `(c) 2026 cesium-flash-flood contributors`（Task 2 定名后改）。

- [ ] **Step 3: 验证**

Run: `npm run typecheck`（期望 0 错）；`npm run build`（期望成功且 dist/cesium/Workers 存在）；`npm run dev` 打开浏览器见纯色地球。
Expected: 三项全过。

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore: scaffold vite+ts+cesium project"
```

### Task 2: GitHub 公开仓 + CI/Pages 流水线

**Files:**
- Create: `.github/workflows/ci.yml`
- Modify: `LICENSE`（版权行改为真实用户名）

**Interfaces:**
- Consumes: Task 1 的 npm scripts。
- Produces: 远程公开仓 `cesium-flash-flood`（origin/main）；CI 双 job（build-and-test → deploy Pages）。

- [ ] **Step 1: 建仓推送**

Run: `gh auth status`；若未登录，**停下问主人**。已登录则 `gh repo create cesium-flash-flood --public --source . --remote origin --push --description "CesiumJS 山洪淹没动态演示 — 画多边形即演沟道行波洪水 (simplified flow-routing flood demo)"`；`gh repo edit --add-topic cesium --add-topic cesiumjs --add-topic flood --add-topic hydrology --add-topic gis`。用 `gh api user --jq .login` 取用户名改 LICENSE 版权行。

- [ ] **Step 2: CI workflow**

`.github/workflows/ci.yml`：job `build-and-test`（ubuntu-latest, node 20, `npm ci` → `npm run typecheck` → `npm test` → `npm run build` → `actions/upload-pages-artifact@v3` 传 `dist/`）；job `deploy`（needs build-and-test，`if: github.ref == 'refs/heads/main'`，`actions/deploy-pages@v4`）。

- [ ] **Step 3: 验证**

Run: `git add .github LICENSE && git commit -m "ci: add build+test+pages pipeline"` 然后 `git push`；浏览器开 Actions 页。
Expected: workflow 全绿；Settings→Pages 显示 GitHub Actions 源。（Pages URL 在 Task 17 终验。）

### Task 3: tools/prepare-dem.mjs — 场景 DEM 制备（纯 Node）

**Files:**
- Create: `tools/prepare-dem.mjs`, `tools/scenes.config.json`
- Output(入库): `public/assets/dem/loess-yanan.tif`, `public/assets/dem/gorge-daduhe.tif`
- Test: `tests/dem-fixture.test.ts`

**Interfaces:**
- Consumes: `scenes.config.json` 结构 `[{ "id": string, "name": string, "bbox": { "west": number, "east": number, "south": number, "north": number } }]`。
- Produces: 每场景 int16 GeoTIFF（EPSG:4326，nodata=-32768，无压缩），约 200×200 格。

- [ ] **Step 1: 写场景配置（候选坐标，Step 3 校验）**

`loess-yanan`：陕北黄土梁峁沟壑，bbox west=109.35, east=109.42, south=36.55, north=36.61；`gorge-daduhe`：大渡河高山峡谷，bbox west=102.12, east=102.19, south=29.85, north=29.91。

- [ ] **Step 2: 写制备脚本并运行**

`tools/prepare-dem.mjs`：读配置 → 由 bbox 算所需 GLO-30 1° tile 名（形如 `Copernicus_DSM_COG_10_N36_00_E109_00_DEM/….tif`，桶 `https://copernicus-dem-30m.s3.amazonaws.com/`）→ `fetch` 下载到 `tools/.cache/`（gitignore）→ geotiff.js 读 → bbox 裁剪 → 3×3 邻域均值迭代填洞直至无 nodata（边界洞填全局均值）→ 重采样到 ≤200×200（双线性）→ geotiff.js `writeArrayBuffer` 写 int16（EPSG:4326 tiepoints、nodata=-32768）→ 打印 min/max/mean/高差。依赖装为 devDependency `geotiff`（Task 1 已装，运行时用）。运行 `node tools/prepare-dem.mjs`；**高差校验：loess >250m、gorge >400m，不达则微调 bbox 重跑**（脚本幂等）。

- [ ] **Step 3: 写测试（对已入库的 tif）**

```ts
// tests/dem-fixture.test.ts — 对两个场景 tif 断言
// loadDemGrid 来自 Task 4？不——本任务先用 geotiff.js 原始读：
// 宽高 ∈ [150, 200]；bbox 与 scenes.config 一致(±0.001°)；数据类型 int16；
// NODATA 计数 === 0；高差 > 250 / > 400
```

- [ ] **Step 4: 验证**

Run: `npm test`（`--passWithNoTests` 仍在但此时有真测试）。
Expected: PASS；两 tif 总体积 < 2 MB（`Get-ChildItem public/assets/dem`）。

- [ ] **Step 5: Commit**

```bash
git add tools/ public/assets/dem/ tests/dem-fixture.test.ts
git commit -m "feat(tools): scene DEM preparation pipeline from Copernicus GLO-30"
```

### Task 4: engine/dem-grid.ts — DemGrid 与加载/采样

**Files:**
- Create: `src/engine/dem-grid.ts`
- Test: `tests/dem-grid.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `public/assets/dem/*.tif`。
- Produces:
```ts
export const NODATA = -32768;
export interface DemGrid { width: number; height: number; west: number; south: number; east: number; north: number; elevations: Float32Array }
export async function loadDemGrid(url: string): Promise<DemGrid>;   // geotiff.js，浏览器/Node 通用；row 0 = north
export function elevationAt(grid: DemGrid, lon: number, lat: number): number; // 双线性；出界返回 NODATA
```

- [ ] **Step 1: 写失败测试**

```ts
// 合成 4×4 grid（手造 DemGrid 字面量）：
// elevationAt 在格心 = 精确格值；在四格中心 = 四格均值；出界 = NODATA
// loadDemGrid('public/assets/dem/loess-yanan.tif')（node 环境 fetch/file）：
//   width/height ∈ [150,200]；elevations 无 NODATA；max-min > 250
```

- [ ] **Step 2: 跑测确认失败** — Run: `npm test`，Expected: FAIL（模块不存在）。
- [ ] **Step 3: 实现** — geotiff.js `fromUrl`/`parse`（Node 下用 `fileURLToPath`+`readFile` 走 `fromArrayBuffer`）；由 tiepoints+pixelScale 推 bbox；Float32 化并归一 nodata→NODATA。
- [ ] **Step 4: 跑测通过** — Run: `npm test`，Expected: PASS。
- [ ] **Step 5: Commit** — `git commit -m "feat(engine): DemGrid loader and bilinear sampling"`

### Task 5: engine/rasterize.ts — 多边形栅格化

**Files:**
- Create: `src/engine/rasterize.ts`
- Test: `tests/rasterize.test.ts`

**Interfaces:**
- Consumes: `DemGrid`、`NODATA`（Task 4）。
- Produces:
```ts
export type LonLat = [number, number];
export function rasterizePolygon(grid: DemGrid, ring: LonLat[]): Uint8Array; // 1 = 格心在多边形内(raycast，边界算内) 且 elevations[i] !== NODATA
```

- [ ] **Step 1: 写失败测试**

```ts
// 10×10 合成 grid（全 100m 高程）：单位正方形多边形 → 期望 mask 数量与 shoelace 面积/格面积 差 ≤10%
// 三角形多边形同上；凹多边形（L 形）面积同校验
// 含 NODATA 格的 grid + 覆盖该格的多边形 → 该格 mask=0
// 退化：ring 少于 3 点 → 全 0
```

- [ ] **Step 2: 失败** — `npm test` FAIL。
- [ ] **Step 3: 实现** — 射线法逐行扫描（先按行算 lon 交点区间，再标记，避免逐格浮点边）。
- [ ] **Step 4: 通过** — `npm test` PASS。
- [ ] **Step 5: Commit** — `feat(engine): polygon rasterization onto dem grid`

### Task 6: engine/hydro.ts — priority-flood 填洼 + D8 + 汇流累积 + 自动选源

**Files:**
- Create: `src/engine/hydro.ts`
- Test: `tests/hydro.test.ts`

**Interfaces:**
- Consumes: `DemGrid`、`Uint8Array` mask。
- Produces:
```ts
export interface HydroField { filled: Float32Array; d8: Int8Array; flowAcc: Float32Array }
// d8 编码：-1=出口/汇；0..7 = E,SE,S,SW,W,NW,N,NE（行列表偏移导出为 D8_OFFSETS: ReadonlyArray<[dr, dc, dist]>，dist=1 或 √2）
export function computeHydroField(grid: DemGrid, mask: Uint8Array): HydroField;
export function pickAutoSource(grid: DemGrid, mask: Uint8Array, hydro: HydroField): { row: number; col: number };
```

- [ ] **Step 1: 写失败测试**

```ts
// 玩具 grid 1：V 形谷（列高程中间低）→ 中列 flowAcc = 总行数；每行 d8 指向中列
// 玩具 grid 2：单洼地 → filled 中洼地格 = 其溢出高程（≥ 原值，≤ 周围最低岸）
// 玩具 grid 3：平底 → d8 无环（沿 d8 走 ≤ width*height 步内必到 -1）
// pickAutoSource（V 谷 + 大 mask）：返回格位于谷上游端（行号靠近源侧，非出口行）
// mask 外格：filled=原值、d8=-1、flowAcc=1，不参与
```

- [ ] **Step 2: 失败** — `npm test` FAIL。
- [ ] **Step 3: 实现** — Barnes priority-flood（二叉堆，边界格入堆；仅处理 mask=1 格）；D8 取 filled 上最陡下降（平地用堆序破平）；flowAcc 按 filled 降序累加；pickAutoSource：从 argmax(flowAcc) 逐级走上坡（选 flowAcc 最大的上游邻居），直到无 mask 内上游邻居即为主沟源头。
- [ ] **Step 4: 通过** — `npm test` PASS。
- [ ] **Step 5: Commit** — `feat(engine): priority-flood, d8, flow accumulation, auto source pick`

### Task 7: engine/flood-engine.ts — 行波淹没核心

**Files:**
- Create: `src/engine/flood-engine.ts`
- Test: `tests/flood-engine.test.ts`

**Interfaces:**
- Consumes: `DemGrid`, `HydroField`, `pickAutoSource`, Global Constraints 的参数默认值。
- Produces:
```ts
export interface HydrographParams { peakStageM: number; riseSeconds: number; holdSeconds: number; fallSeconds: number; frontSpeedMps: number; uphillPenalty: number; attenuationFloor: number }
export const DEFAULT_PARAMS: HydrographParams; // = Global Constraints 值
export interface FloodStats { timeSeconds: Float32Array; areaM2: Float32Array; volumeM3: Float32Array; maxDepthM: Float32Array }
export interface FloodResult {
  dtSeconds: number; durationSeconds: number;
  grid: { width: number; height: number; west: number; south: number; east: number; north: number };
  maskedIndices: Uint32Array;           // 全格索引（row*width+col）
  arrivalSeconds: Float32Array;         // 按全格索引；未达 = Infinity
  attenuation: Float32Array;            // 按全格索引；0..1
  bedElevation: Float32Array;           // grid.elevations 副本（主线程算水深用）
  sourceStage: { peakStageM: number; riseSeconds: number; holdSeconds: number; fallSeconds: number };
  sourceCell: { row: number; col: number; lon: number; lat: number };
  stats: FloodStats; flowPaths: Float32Array[]; // 每条 [lon,lat, lon,lat,...]
}
export function hydrographValue(p: {peakStageM;riseSeconds;holdSeconds;fallSeconds}, t: number): number; // 分段线性 涨-平-退；t<0 → 0
export function runFloodAnalysis(grid, mask, hydro, source: {row;col}, params): FloodResult;
export function depthAt(result: FloodResult, index: number, tSeconds: number): number; // max(0, attenuation[index] * hydrographValue(sourceStage, t - arrivalSeconds[index]))
```
运行时约定：`durationSeconds = max(rise+hold+fall, maxArrival + hold + 10)`；`attenuation[i] = max(floor, exp(-pathLen / (1.5 * maxPathLen)))`；Dijkstra 边耗 `(edgeDist / frontSpeedMps) * (目标格 filled 高于当前格 ? uphillPenalty : 1)`；stats 逐 `dtSeconds` 步预计算（area=湿格数×格面积，volume=Σdepth×格面积，maxDepth）；flowPaths：沟道格 = flowAcc ≥ max(20, 0.02×maskCount)，起点 = 无沟道上坡邻居的沟道格，沿 d8 下行至出 mask/汇，去重取最长 ≤16 条。

- [ ] **Step 1: 写失败测试**

```ts
// 玩具 grid：5×40 平底直渠道（bed=100，两侧 110）：
//   arrivalSeconds 沿渠单调增，增速 ≈ dist/frontSpeed（±20%）
//   渠外高地格 arrival 显著更大（uphillPenalty 生效）
//   depthAt(源格, rise 末) ≈ peakStageM（att≈1）；depthAt(任意格, t < arrival) === 0
//   depthAt 纯函数性：先调 t=100 再调 t=10，后者 == 直接算的值（seek 回退正确性）
//   stats：areaM2[0]===0；涨水段 volumeM3 单调不减；maxDepthM 峰值 ∈ (0, peakStage]
//   flowPaths ≥1 条，沿 path filled 高程非增
// 洼地格：arrival 有限（波到后填），depthAt(洼地, duration) > 0
```

- [ ] **Step 2: 失败** — `npm test` FAIL。
- [ ] **Step 3: 实现** — 二叉堆 Dijkstra（typed array 索引堆）；仅 mask=1 格参与；源格 arrival=0、att=1。
- [ ] **Step 4: 通过** — `npm test` PASS。
- [ ] **Step 5: Commit** — `feat(engine): routed-wave flood analysis core`

### Task 8: engine/analysis-service.ts + worker.ts — 分析服务与 Worker 壳

**Files:**
- Create: `src/engine/analysis-service.ts`, `src/engine/worker.ts`
- Test: `tests/analysis-service.test.ts`

**Interfaces:**
- Consumes: `loadDemGrid / rasterizePolygon / computeHydroField / pickAutoSource / runFloodAnalysis / DEFAULT_PARAMS`。
- Produces:
```ts
// analysis-service.ts
export type AnalyzeRequest = { type: 'analyze'; demUrl: string; ring: LonLat[]; mode: 'auto' | 'manual'; manualSource?: LonLat };
export type AnalyzeResponse = { type: 'result'; result: FloodResult } | { type: 'error'; message: string };
export async function runAnalysis(req: AnalyzeRequest): Promise<AnalyzeResponse>; // 纯函数（按 demUrl 缓存 DemGrid）
// worker.ts：薄壳，onmessage → runAnalysis → postMessage(result, transferables)；不导出可测逻辑
```

- [ ] **Step 1: 写失败测试**

```ts
// 合成 DemGrid 写临时 tif（geotiff.js writeArrayBuffer）+ 直角梯形 ring：
//   runAnalysis 返回 result；maskedIndices.length === mask 计数
//   masked < 50（用小 ring）→ { type:'error', message:'淹没区域过小或不在有效地形内' }
//   mode:'manual' + manualSource 落在平坦高台 → message:'该区域无明显沟道，试试示例多边形'（判定：源格 8 邻 mask 内无更低格且 flowAcc===1）
//   mode:'auto'：sourceCell 落在渠道行
```

- [ ] **Step 2: 失败** — `npm test` FAIL。
- [ ] **Step 3: 实现** — worker.ts 用 `self.onmessage` + `postMessage`（transfer List 收集 result 内所有 TypedArray 的 `.buffer`）；app 侧 `new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })` 由 Task 15 使用。
- [ ] **Step 4: 通过** — `npm test` PASS；`npm run typecheck` 0 错。
- [ ] **Step 5: Commit** — `feat(engine): analysis service and web worker shell`

### Task 9: render/terrain.ts — 地形 Provider + 晕渲兜底 + Esri 影像

**Files:**
- Create: `src/render/terrain.ts`
- Test: `tests/terrain.test.ts`

**Interfaces:**
- Consumes: `DemGrid`、`loadDemGrid`。
- Produces:
```ts
export function createTerrainProvider(grid: DemGrid): Cesium.CustomHeightmapTerrainProvider; // callback 按 CesiumJS 官方签名，对 tile 矩形双线性采样 grid（出界用最近值）
export function computeHillshade(grid: DemGrid): ImageData;   // 315° 方位/45° 高度光源；返回 width×height 灰度
export function createHillshadeLayer(viewer: Cesium.Viewer, grid: DemGrid): Cesium.ImageryLayer; // canvas → SingleTileImageryProvider，覆盖 grid bbox
export function attachEsriImagery(viewer: Cesium.Viewer): void; // UrlTemplateImageryProvider，credit 用 Global Constraints 的 Esri 串
```

- [ ] **Step 1: 写失败测试**

```ts
// computeHillshade：平底 grid → 灰度几乎均匀(max-min ≤ 2)；人为脊线 grid → 两侧亮度分化(min < max - 30)
// createTerrainProvider：provider.callback 按官方签名请求若干 tile 尺寸，返回 Float32Array 长度 = w*h 且值域在 [minElev-1, maxElev+1]
```
（Cesium 类型在 vitest 里只做构造，不渲染。）
- [ ] **Step 2: 失败** — `npm test` FAIL。
- [ ] **Step 3: 实现** — 晕渲用中心差分求坡向；Esri URL `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`，maximumLevel 18。
- [ ] **Step 4: 通过 + 冒烟** — `npm test` PASS；临时在 `src/main.ts` 挂 provider+Esri+晕渲，`npm run dev` 看到山地地形（临时代码下任务删除）。
- [ ] **Step 5: Commit** — `feat(render): custom heightmap terrain, hillshade fallback, esri imagery`

### Task 10: render/ramp.ts + ui/legend.ts — 水深色带与图例

**Files:**
- Create: `src/render/ramp.ts`, `src/ui/legend.ts`, `src/ui/styles.css`
- Test: `tests/ramp.test.ts`

**Interfaces:**
- Consumes: Global Constraints 色带两端值、`DEPTH_RAMP_MAX_M=8`。
- Produces:
```ts
export const DEPTH_RAMP_MAX_M = 8;
export function depthColor(depthM: number): [number, number, number, number]; // 分段线性 RGBA；<0 按 0；>MAX 按 MAX
export function createLegend(container: HTMLElement): void; // 0–8m 色条 + 刻度，样式进 styles.css
```

- [ ] **Step 1: 失败测试** — `depthColor(0)≈(120,200,255,120)`；`depthColor(8)≈(10,40,120,230)`；`depthColor(-5)===depthColor(0)`；`depthColor(99)===depthColor(8)`；中点单调（R 递减、B 的亮度递减、alpha 递增）。
- [ ] **Step 2: 失败** — FAIL。
- [ ] **Step 3: 实现**（纯函数 + DOM 小件）。
- [ ] **Step 4: 通过** — PASS。
- [ ] **Step 5: Commit** — `feat(ui): depth color ramp and legend`

### Task 11: render/inundation-primitive.ts — 淹没格网渲染

**Files:**
- Create: `src/render/inundation-primitive.ts`
- Test: `tests/inundation-primitive.test.ts`

**Interfaces:**
- Consumes: `DemGrid`, `FloodResult`, `depthColor`, `depthAt`, `maxCells=20000`。
- Produces:
```ts
export interface RenderCell { west: number; south: number; east: number; north: number; members: Uint32Array }
export function buildRenderCells(grid: DemGrid, mask: Uint8Array, maxCells = 20000): RenderCell[];
// mask 格数 ≤ maxCells：1:1；否则 2^k×2^k 合并（cell 深度取成员 max）
export class InundationPrimitive {
  constructor(viewer: Cesium.Viewer, cells: RenderCell[]);
  update(result: FloodResult, tSeconds: number): void; // 首次创建 GroundPrimitive(RectangleGeometry×N + PerInstanceColorAppearance translucent)，此后仅 getGeometryInstanceAttributes(id).color 写入
  destroy(): void;
}
```

- [ ] **Step 1: 失败测试** — `buildRenderCells`：10000 格 mask → 恰 10000 cell、members 全长 1；60000 格（合成大 mask）→ cell 数 ≤ 20000 且 members 总数 = mask 格数、每 cell 矩形不越 grid bbox；全 0 mask → 空。
- [ ] **Step 2: 失败** — FAIL。
- [ ] **Step 3: 实现** — GeometryInstance id 用 cell 序号；`scene.globe.depthTestAgainstTerrain = true` 由本模块设置；update 在 primitive ready（`primitive.readyPromise`/`ready` 按所锁 Cesium 版本 API）后缓存 attributes。
- [ ] **Step 4: 通过** — PASS + `npm run build`。
- [ ] **Step 5: Commit** — `feat(render): batched inundation ground primitive`

### Task 12: render/flow-particles.ts — 流向粒子

**Files:**
- Create: `src/render/flow-particles.ts`
- Test: `tests/flow-particles.test.ts`

**Interfaces:**
- Consumes: `FloodResult.flowPaths`。
- Produces:
```ts
export function resamplePath(pts: Float32Array, spacingMeters: number): Float32Array; // 等距重采样（球面近似按度×cos(lat) 换算）
export function stepProgress(progress: number, dtSeconds: number, speedMps: number, pathLengthMeters: number): number; // (progress*len + speed*dt)/len，≥1 回绕减 1
export class FlowParticles {
  constructor(viewer: Cesium.Viewer, maxParticles = 600);
  setPaths(paths: Float32Array[]): void;  // 粒子均匀撒到各 path（超发截断）
  update(dtSeconds: number): void;        // PointPrimitiveCollection 逐粒更新位置
  destroy(): void;
}
```

- [ ] **Step 1: 失败测试** — `stepProgress(0.5, 1, 4, 100) === 0.54`；`stepProgress(0.99, 1, 4, 100)` 回绕后 < 0.05；`resamplePath` 输出首尾点不变、相邻点距 ≈ spacing（±20%）、总长不变（±5%）。
- [ ] **Step 2: 失败** — FAIL。
- [ ] **Step 3: 实现** — 粒子视觉：白色半透明、`scaleByDistance`，速度用 `frontSpeedMps×3`。
- [ ] **Step 4: 通过** — PASS。
- [ ] **Step 5: Commit** — `feat(render): flow direction particles along d8 paths`

### Task 13: draw/polygon-draw.ts + draw/source-point.ts — 绘制交互

**Files:**
- Create: `src/draw/polygon-draw.ts`, `src/draw/source-point.ts`
- Test: 类型级（无单测；`npm run typecheck` + `npm run build`，行为在 Task 15 冒烟）

**Interfaces:**
- Consumes: `LonLat`。
- Produces:
```ts
export class PolygonDrawer {
  constructor(viewer: Cesium.Viewer, onCommit: (ring: LonLat[]) => void);
  activate(): void; deactivate(): void;   // LEFT_CLICK 加点(经纬度)；MOUSE_MOVE 预览折线；DOUBLE_CLICK/RIGHT_CLICK 提交(≥3点)；Backspace 删末点；Escape 取消
}
export class SourcePointPicker {
  constructor(viewer: Cesium.Viewer, onPick: (p: LonLat) => void);
  activate(): void; deactivate(): void;   // 单击拾取地形点
}
```

- [ ] **Step 1: 实现**（ScreenSpaceEventHandler + 临时 entity：点 + 虚线折线，样式进 styles.css）。
- [ ] **Step 2: 验证** — `npm run typecheck` 0 错、`npm run build` 成功。
- [ ] **Step 3: Commit** — `feat(draw): polygon drawing and source point picking`

### Task 14: ui/playback.ts + timeline.ts + stats-panel.ts + toolbar.ts — 播放与面板

**Files:**
- Create: `src/ui/playback.ts`, `src/ui/timeline.ts`, `src/ui/stats-panel.ts`, `src/ui/toolbar.ts`
- Test: `tests/playback.test.ts`

**Interfaces:**
- Consumes: `FloodStats`, `SceneDef`（Task 15 定义，本任务 `import type`）、Global Constraints 文案。
- Produces:
```ts
export class Playback {
  constructor(opts: { durationSeconds: number; onTime: (t: number) => void; onEnd?: () => void });
  play(): void; pause(): void; setSpeed(x: 1 | 2 | 4): void; seek(t: number): void;
  tick(dtSeconds: number): void; get time(): number; get playing(): boolean; // tick 由 app 的 rAF 驱动；seek 立即触发 onTime
}
export class Timeline { constructor(container: HTMLElement, opts: { onSeek(t: number): void; onPlayPause(): void; onSpeed(x: 1|2|4): void }); setTime(t: number, playing: boolean): void; setDuration(d: number): void; }
export class StatsPanel { constructor(container: HTMLElement); setSeries(stats: FloodStats, durationSeconds: number): void; setCursor(t: number): void; } // canvas 自绘三曲线+游标
export interface ToolbarActions { onDraw(): void; onSourcePoint(): void; onExample(): void; onScene(id: string): void; onReset(): void; }
export function createToolbar(container: HTMLElement, actions: ToolbarActions, scenes: SceneDef[]): HTMLElement;
```

- [ ] **Step 1: 失败测试（Playback）**

```ts
// tick 注入：play 后 tick(10)*6, speed=2 → time===120；pause 后 tick 不动
// seek(30) 立即 onTime(30)；time 越界 clamp 到 [0, duration]
// 到 duration 触发 onEnd 且 playing=false；seek 回 0 后 play 可重播
```

- [ ] **Step 2: 失败** — FAIL。
- [ ] **Step 3: 实现** — Timeline：range input + 播放钮 + 1x/2x/4x 按钮 + 时间读数；StatsPanel：三条归一化曲线（面积 km²、水量万 m³、最大水深 m）+ 图例行；样式进 styles.css。
- [ ] **Step 4: 通过** — PASS + typecheck。
- [ ] **Step 5: Commit** — `feat(ui): playback clock, timeline, stats panel, toolbar`

### Task 15: scenes.ts + app.ts + main.ts — 全流程集成

**Files:**
- Create: `src/scenes.ts`, `src/app.ts`；重写 `src/main.ts`
- Test: `tests/scenes.test.ts`（轻量）+ 手工验收清单

**Interfaces:**
- Consumes: 前面全部。
- Produces:
```ts
// scenes.ts
export interface SceneDef { id: string; name: string; demUrl: string; camera: { west: number; south: number; east: number; north: number }; examplePolygon: LonLat[] }
export const SCENES: SceneDef[]; // 两场景；examplePolygon 各手工取一块 ~2×2km 沟道区（开发时对地形目视选定并硬编码）
// app.ts
export class App {
  constructor(container: HTMLElement);
  switchScene(id: string): Promise<void>;   // 换 DEM/地形/影像/相机 flyTo(Rectangle)
  startDraw(): void; startSourcePick(): void; loadExample(): void; reset(): void;
  private analyze(ring: LonLat[], mode: 'auto'|'manual', manualSource?: LonLat): Promise<void>;
  // analyze：postMessage worker → 建 InundationPrimitive/FlowParticles → Playback(duration) → rAF 循环 tick→update(t)
}
```

- [ ] **Step 1: 轻量测试** — `tests/scenes.test.ts`：SCENES.length===2、demUrl 指向存在的 public 文件（`existsSync`）、examplePolygon ≥3 点且在 bbox 内。
- [ ] **Step 2: 实现集成** — 状态机 idle→drawing→ready→playing；错误消息以浮层显示（Global Constraints 文案）；引导浮层文案；`reset` 销毁 primitive/particles 并回 idle；rAF 单循环驱动 Playback.tick + Primitive.update + Particles.update + StatsPanel.setCursor + Timeline.setTime。
- [ ] **Step 3: 手工冒烟（对照 spec §8 阶段一 1–3 条）** — `npm run dev`：画多边形 <2s 起播、水沿沟道推进翻不过山脊、粒子顺流、时间轴拖动/倍速、统计曲线实时、点水源模式、示例多边形、场景切换、断网（DevTools offline）晕渲兜底不黑球。清单逐条打勾记录。
- [ ] **Step 4: 测试与构建** — `npm test` PASS、`npm run typecheck`、`npm run build`。
- [ ] **Step 5: Commit** — `feat(app): end-to-end draw→analyze→animate integration`

### Task 16: README / DATA_SOURCES / 仓库门面

**Files:**
- Create: `README.md`（英文为主）、`README.zh-CN.md`、`DATA_SOURCES.md`；Modify: `.github/workflows/ci.yml`（如需 badge 支路名）

**Interfaces:**
- Consumes: 全局约束的 attribution 与诚实标注句、Task 2 的仓库名。

- [ ] **Step 1: 写文档** — README 含：GIF/截图位（Task 17 补）、特性列表、快速开始（`npm i && npm run dev`）、"How it works"（行波引擎一段 + **诚实标注句逐字**）、数据与 attribution、Roadmap（二维水动力、回放导入导出、更多场景）、License(MIT)。中文版对等。DATA_SOURCES.md：GLO-30 逐字串 + 下载命令 + 制备复现步骤（`node tools/prepare-dem.mjs`）+ Esri 串。
- [ ] **Step 2: 验证** — `npm run build`；逐字核对两处 attribution 与标注句。
- [ ] **Step 3: Commit** — `docs: bilingual readme and data sources`

### Task 17: 性能打磨 + 阶段一验收 + Pages 终验

**Files:**
- Modify: 按打磨结论（可能触及 render/*、app.ts）；Create: `docs/acceptance-2026-12.md`（验收记录）

**Interfaces:**
- Consumes: spec §8 全部验收条目。

- [ ] **Step 1: 性能预算核验** — 集显条件目标 60fps：临时 `?fps` 查询参显示帧率浮层（验收后保留，作调试彩蛋）；示例多边形全流程计时（画完→起播 <2s）。不达标按 hot spot 优化（粒子数/格数/attributes 写节流至 30Hz）。
- [ ] **Step 2: 阶段一验收清单** — 按 spec §8 逐条执行并记录到 `docs/acceptance-2026-12.md`（含断网演示、超大/山脊多边形防呆）。
- [ ] **Step 3: 阶段二终验** — `git push`；Actions 绿；打开 Pages URL 在线可玩；README 补截图/GIF 与在线链接、加 CI badge；`gh repo edit` 检查描述/topics。
- [ ] **Step 4: Commit & 收尾** — `chore: acceptance pass and pages verification`；推送后向主人交付验收报告（Pages 链接 + 验收记录），等主人验收。

---

## Self-Review 记录

- **Spec 覆盖**：G1(Task6/7/15) G2(13/15) G3(12) G4(10) G5(14) G6(7/14) G7(1/3/9) G8(2/16/17) G9(4–8 单测)；R1–R6 对应 Task 11(观感分级)/3(选址避林)/9(免工具链)/1(锁版本)/9(晕渲)/8+15(防呆)；效果契约 → Task 7 测试。无缺口。
- **比例**：计划 ≈ spec 的 1.5 倍，接口与测试骨架为主，无实现体转写。
- **类型一致**：`FloodResult/depthAt/runAnalysis/RenderCell/buildRenderCells/Playback` 等签名在 Tasks 7/8/11/14/15 间已互检一致；`LonLat` 单一定义（Task 5）。
