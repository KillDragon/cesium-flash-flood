# cesium-flash-flood

[![CI](https://github.com/KillDragon/cesium-flash-flood/actions/workflows/ci.yml/badge.svg)](https://github.com/KillDragon/cesium-flash-flood/actions/workflows/ci.yml)

[English](README.md) | [中文](README.zh-CN.md)

基于 CesiumJS 与真实 30 m 地形数据的山洪淹没交互演示：在山地场景里画一个多边形或点一个水源，洪水即沿沟道向下游推进——按水深着色的淹没动画加上流向粒子，全部计算在浏览器端完成。

> **诚实标注：** 本项目是「简化汇流可视化引擎，非二维水动力模型」。它面向可视化演示：不求解浅水方程，其结果不可用于工程设计或灾害评估。

**在线演示：** <https://killdragon.github.io/cesium-flash-flood/>

<!-- 截图/GIF 占位 —— Task 17 补充素材（如 docs/assets/demo.gif）后替换本注释：
![山洪淹没演示](docs/assets/demo.gif)
-->

## 特性

- 两个真实地形场景（Copernicus GLO-30，各约 6×6 km）：陕北黄土梁峁沟壑（高差约 295 m）、大渡河高山峡谷（高差约 2398 m）
- 画多边形圈定淹没分析区，或点选水源；一键加载示例多边形
- 按水深着色的淹没动画，叠加流向粒子
- 时间轴可拖动回看，带播放控制与实时淹没统计
- 纯前端运行：无需 Cesium Ion 账号、无需任何 API key
- 断网友好：DEM 随仓库分发，同时驱动地形渲染与淹没引擎；Esri 卫星影像仅作增强，离线时自动回退为 DEM 晕渲

## 快速开始

需要 Node.js ≥ 20.19。

```bash
npm install
npm run dev
```

然后打开 <http://localhost:5173/cesium-flash-flood/>。开发服务器与 GitHub Pages 使用相同的 `/cesium-flash-flood/` 基路径，直接访问根路径 `/` 是没有页面的。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动 Vite 开发服务器 |
| `npm run build` | 生产构建，输出到 `dist/` |
| `npm test` | 运行单元测试（Vitest） |
| `npm run typecheck` | `tsc --noEmit` 类型检查 |

## 工作原理

全部计算在浏览器端基于随仓库分发的 30 m int16 GeoTIFF DEM 完成——每个场景一份，地形渲染与淹没引擎共用同一格网，水面始终贴合所见地形。引擎先用 priority-flood 算法填洼，再求 D8 流向与汇流累积，然后从水源出发做 Dijkstra 代价距离搜索，得到每格的到达时刻；各格子按到达时刻依次经历「上涨—持峰—回落」的行波式水文过程线，渲染层据此绘制按水深着色的淹没动画与流向粒子。需要明确：其核心是「简化汇流可视化引擎，非二维水动力模型」——水沿 DEM 的排水结构运动、时序参数为演示性质，并未求解浅水方程。

## 数据与出处

- **地形** —— Copernicus GLO-30（30 m 数字表面模型），裁剪为小体积 int16 GeoTIFF 随仓再分发（Copernicus Full, Free & Open 允许带署名再分发）。GLO-30 是 DSM（高程含植被），因此场景选址在裸露、沟壑发育的地形。
- **影像** —— Esri World Imagery，运行时在线加载仅作增强；离线时自动回退为 DEM 晕渲。

应用内 credit 栏展示的 attribution 字符串（许可详情与完整制备流程见 [DATA_SOURCES.md](DATA_SOURCES.md)）：

```text
Contains modified Copernicus data: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA
```

```text
Esri, Maxar, Earthstar Geographics, and the GIS User Community
```

## 路线图

- 耦合二维水动力模型（浅水方程求解器），得到物理化结果
- 回放导出/导入（JSON）
- 更多场景（如黔西南喀斯特峰丛）

## 许可证

代码以 MIT 许可证发布——Copyright (c) 2026 KillDragon，见 [LICENSE](LICENSE)。随仓分发的地形数据按 Copernicus Full, Free & Open 条款带署名再分发，详见 [DATA_SOURCES.md](DATA_SOURCES.md)。
