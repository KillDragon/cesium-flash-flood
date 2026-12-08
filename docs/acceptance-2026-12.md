# 阶段一验收记录（2026-12-08 · Task 17）

依据 spec §8（`docs/superpowers/specs/2026-12-08-flood-demo-design.md`）逐条核验。
证据分两类：

- **[证据]** 代码/测试/实测支撑，引用可核查；
- **[待人眼]** 需要浏览器里的真眼睛确认的视觉/手感项 —— 本记录只备好「看什么」，不代替目验。

状态：✅ 通过 ｜ 👁 待主人目验 ｜ ⚠️ 开放项（见文末）。
引擎侧实测均在 Node/vitest 中跑真实管线（`runAnalysis` + 真实 DEM 文件），与浏览器 worker 执行同一代码。

---

## 1. `git clone → npm install && npm run dev` → 完整演示；断网不黑球

| 子项 | 证据 | 状态 |
| --- | --- | --- |
| 工具链可跑 | 本机 `npm test` 139/139（12 文件）、`npm run typecheck`、`npm run build` 全绿（2026-12-08 实测）；CI 绿灯由控制器 push 后在 Actions 页核验 | ✅[证据] |
| 无 Ion/无注册 | `src/app.ts` Viewer 以 `baseLayer: false` 构造（不加载 Ion 默认影像）；地形由 `createTerrainProvider`（bundled DEM）提供；依赖仅 `cesium` + `geotiff`，无任何 token（`package.json`） | ✅[证据] |
| 断网降级不黑球 | `src/app.ts` `switchScene`：先 `createHillshadeLayer`（底层，DEM 晕渲）再 `attachEsriImagery`（顶层，在线增强）——Esri 失败时露出的是晕渲地形而非黑球；DEM 自托管于 `public/assets/dem/`（2×68 KB）。晕渲质量本身有测试（`tests/terrain.test.ts`：NODATA 均值回退、全 NODATA 均匀中灰不炸） | ✅[证据]（机制）＋ 👁[待人眼]：断网打开演示，确认影像区显示晕渲地形、画多边形全流程可跑 |
| 打开浏览器即可完整演示 | 前三项合成；页面装配与 UI 全中文 | 👁[待人眼] |

## 2. 画任意合理多边形 → <2 s 起播 + 演示要素齐全

| 子项 | 证据 | 状态 |
| --- | --- | --- |
| <2 s 起播（引擎侧） | 实测（Node/vitest，真实管线含 DEM 解码）：loess 示例多边形 100–117 ms、gorge 示例多边形 219–246 ms；冷 DEM 解码另计 ~5 ms。浏览器侧另有 worker 启动与 GroundPrimitive 首帧就绪（GPU 异步），不在本测量内 | ✅[证据]（引擎侧）＋ 👁[待人眼]：从双击结束到水开始动的端到端 <2 s |
| 水沿沟道从上游向下游推进 | 机制：Dijkstra 沿填洼后 D8 排水结构推进，`flood-engine.test.ts`「grows arrival monotonically along the channel」「uphill flank arrivals much later (uphillPenalty)」 | ✅[证据]（机制）＋ 👁[待人眼]：观感（关联开放项 1） |
| 翻不过山脊 | 机制：波沿 filled 表面下山方向走，上坡边代价 ×25（`runFloodAnalysis` 边权 + `uphillPenalty`）；掩膜外格子恒干（`flood-engine.test.ts`「excludes unmasked cells…keeps them dry」） | ✅[证据]（机制）＋ 👁[待人眼]：山脊两侧不见越脊水体（关联开放项 2 的粒子穿脊观察） |
| 流动粒子 | `src/render/flow-particles.ts`：≤600 粒子沿 D8 流径（`FloodResult.flowPaths`，实测两场景 16/14 条） | ✅[证据]（存在）＋ 👁[待人眼]：观感 |
| 水深色带与图例 | `src/render/ramp.ts`（地图与图例同一 `depthColor`，`tests/ramp.test.ts` 10 例）＋ `src/ui/legend.ts`（0–8 m 渐变条） | ✅[证据] |
| 时间轴播放/暂停/拖动/倍速 | `tests/playback.test.ts` 12 例（含 onEnd 一次性、seek 回放）；`src/ui/timeline.ts` 回显防抖（echo guard） | ✅[证据]＋ 👁[待人眼]：手感 |
| 统计面板三条曲线实时跟随 | `src/app.ts` rAF 循环每帧 `statsPanel.setCursor(t)`；`src/ui/stats-panel.ts` 面积/水量/最大水深三归一化曲线 | ✅[证据]＋ 👁[待人眼]：跟随观感 |

## 3. 高级模式点溃口 → 水从该点起涌

| 子项 | 证据 | 状态 |
| --- | --- | --- |
| 手动水源路径 | 工具栏「点水源」→ `SourcePointPicker` → `analyze(..., 'manual', manualSource)`；marker 落点（`src/app.ts`）。实测 manual 模式（多边形中心为溃口）引擎侧 109–270 ms | ✅[证据] |
| 溃口校验 | `tests/analysis-service.test.ts`：水源点不在有效格 → 「水源点不在有效地形内」；平坦高地无沟道 → 「该区域无明显沟道，试试示例多边形」 | ✅[证据] |
| 水从该点起涌 | 到达时刻以溃口为根（`arrivalSeconds[srcIdx]=0`） | ✅[证据]（机制）＋ 👁[待人眼]：涌出观感 |

## 4. `npm test` 引擎单测通过

**✅[证据] 139/139（12 文件，2026-12-08 实测）。** spec 点名的四个领域：

| 领域 | 测试 |
| --- | --- |
| 栅格化 | `tests/rasterize.test.ts`（单元格精确、三角形/L 形 ±10% 面积保真、NODATA 剔除、退化环） |
| priority-flood | `tests/hydro.test.ts`（单坑填至溢口高程、平地终止无环、质量守恒） |
| D8 | `tests/hydro.test.ts`（V 谷逐格 flowAcc、出流口、NODATA 惰性绕行）＋ `tests/flood-engine.test.ts`（flowPaths 沿下游非增） |
| 面积/水量积分 | `tests/flood-engine.test.ts`（`areaM2`/`volumeM3` 逐 0.5 s 步进、涨水段体积单调、`maxDepthM` 峰值区间） |

## 5. 防呆项（spec 验收补充，必含）

| 防呆 | 证据 | 状态 |
| --- | --- | --- |
| 超大多边形 | 实测：整幅场景多边形（34200 格，两场景）→ `runAnalysis` 正常返回（2266/3546 ms）；`buildRenderCells` 6/1 ms → **8600 渲染格 ≤ 20000 上限**（2×2 块合并）。单测：`tests/inundation-primitive.test.ts`「~60000-cell mask merges: cells <= 20000…」 | ✅[证据]（防呆生效）。注：整幅场景分析 2.3–3.5 s 超出 <2 s 预算，属极端用法而非「合理多边形」，如实记录不豁免 |
| 山脊/过小多边形 | <50 格 → 「淹没区域过小或不在有效地形内」；manual 水源在无沟道高地 → 「该区域无明显沟道，试试示例多边形」（`tests/analysis-service.test.ts` pinned strings）。auto 模式对任何 ≥50 格多边形都能在掩膜内 argmax(flowAcc) 选源，不报错 | ✅[证据]＋ 👁[待人眼]：山脊上画一框，确认要么起播要么出友好提示，无卡死/黑球 |

## 6. 性能核验（spec §6.7 集显 60 fps 目标）

- **仪表化**：`?fps` 查询参显示固定角标「帧率 N」（2 次/秒刷新，`src/app.ts` FpsMeter；验收后保留作调试彩蛋）。无参 → 零行为变化。fps 本身只能真浏览器里看 → 👁 主人目验时加 `?fps` 读数。
- **每帧 JS 成本论证**（代码 + 实测）：渲染格上限 20000（示例多边形 3328 格 1:1；整幅场景 8600 合并格 / 34200 成员）；`depthAt` O(1)（两次数组读 + 分段线性）；`InundationPrimitive.update` 对未变格跳写（memo），属性写按帧仅 O(变化格)；`FlowParticles.update` ≤600 粒子零分配。最坏（整幅场景）每帧 ≈3.4 万次 O(1) 求值，远低于 1 ms。
- **决策**：计划的 30 Hz 属性写节流**不施加**——memo 已覆盖该杠杆的收益场景，节流只添视觉延迟；粒子数/格数不动。推测性优化全部留给终审。

---

## 开放项（主人目验时定夺）

1. **⚠️ 模拟时长 66–102 分钟**（实测 loess 66m36s / gorge 102m0s；manual 溃口 61m41s / 112m55s）。这是 pinned `frontSpeedMps=4` + 「波走完全区」时长契约的必然结果；时间轴拖动与 1x/2x/4x 倍速可用。中后段波锋爬坡（uphillPenalty=25）有效速度 ~0.5 m/s，在演示缩放下可能读作「近似凝滞」——若客户面前「水沿沟道推进」的印象因此失败，选项是重调 `frontSpeedMps` 或默认 4x 起播；**pinned 参数变更 = 主人的决定**。
   **✅ 已裁定关闭（2026-12-08，R16）**：播放倍速重调为 4x/10x/20x，默认 4x 起播（含重新分析后的新播放）；pinned 引擎参数（`frontSpeedMps=4` 等）不变。上方实测数字保留作历史记录。
2. **⚠️ 粒子穿脊可见性 + 干格淡膜**（T12/T11 评审遗留）：粒子为 ellipsoid 高程点、禁用深度测试，个别视角可能看似穿过山脊；干格（depth=0）在色带最浅端 alpha>0 可能有极淡膜。目验时留意，判定是否需要修。

## 阶段二预核（push 后由控制器终验）

- README 双语齐全、在线链接（`https://killdragon.github.io/cesium-flash-flood/`，两语言均在位）、诚实标注与数据 attribution：✅ 本任务核验（截图/GIF 占位符保留待补）。
- 体积预算：DEM 2×68 KB、`public/` 共 136 KB —— 远低于「每场景 <10 MB、全仓 <50 MB」。
- CI 绿、Pages 在线可玩、`gh repo edit` 描述/topics：控制器 push 后执行（R10：本任务不推送）。
