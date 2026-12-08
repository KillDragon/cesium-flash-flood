# cesium-flash-flood

[![CI](https://github.com/KillDragon/cesium-flash-flood/actions/workflows/ci.yml/badge.svg)](https://github.com/KillDragon/cesium-flash-flood/actions/workflows/ci.yml)

[English](README.md) | [中文](README.zh-CN.md)

Interactive flash-flood visualization built with CesiumJS on real 30 m terrain. Draw a polygon or drop a water source in a mountain scene and watch floodwater travel down the gullies — depth-colored animated inundation plus flow-direction particles, computed entirely in the browser.

> **Honest disclaimer:** this project is a simplified flow-routing visualization engine, not a 2D hydrodynamic model. It is built for visualization and demonstration: it does not solve shallow-water equations, and its output must not be used for engineering design or hazard assessment.

**Live demo:** <https://killdragon.github.io/cesium-flash-flood/>

<!-- Screenshot/GIF placeholder — Task 17 will add the asset (e.g. docs/assets/demo.gif) and replace this comment:
![Flash flood demo](docs/assets/demo.gif)
-->

## Features

- Two real-terrain scenes on Copernicus GLO-30 (~6×6 km each): loess gullies near Yan'an (relief ≈ 295 m) and the Dadu River gorge (relief ≈ 2398 m)
- Draw an analysis polygon or place a water-source point; an example polygon is one click away
- Animated inundation colored by water depth, with flow-direction particles
- Scrubbable timeline with playback controls and live inundation statistics
- Fully client-side: no Cesium Ion account, no API keys, nothing to sign up for
- Offline-friendly: the bundled DEM drives both terrain rendering and the engine; Esri satellite imagery is an enhancement with an automatic hillshade fallback

## Quick start

Requires Node.js ≥ 20.19.

```bash
npm install
npm run dev
```

Then open <http://localhost:5173/cesium-flash-flood/>. The dev server uses the same `/cesium-flash-flood/` base path as the GitHub Pages site, so the bare root (`/`) will not serve the app.

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Production build into `dist/` |
| `npm test` | Run unit tests (Vitest) |
| `npm run typecheck` | Type-check with `tsc --noEmit` |

## How it works

Everything runs client-side on a bundled 30 m int16 GeoTIFF DEM — one file per scene, shared by the terrain renderer and the flow-routing engine, so the water always moves over exactly the terrain you see. The engine fills depressions with a priority-flood algorithm, derives D8 flow directions and flow accumulation, then computes per-cell arrival times with a Dijkstra cost-distance search from the water source. Each cell then follows a traveling-wave hydrograph (rise — hold — fall) scheduled by its arrival time, which the renderer draws as depth-colored animated inundation plus flow-direction particles. To be explicit: the core of this project is a simplified flow-routing visualization engine, not a 2D hydrodynamic model — water follows the DEM's drainage structure with demonstrative timing parameters, and no shallow-water equations are solved.

## Data & attribution

- **Terrain** — Copernicus GLO-30 (30 m digital surface model), redistributed as small int16 GeoTIFFs under Copernicus Full, Free & Open terms. GLO-30 is a DSM (elevations include vegetation), so scenes are sited in bare, gully-incised terrain.
- **Imagery** — Esri World Imagery, loaded at runtime as an online enhancement; offline it falls back to a DEM-derived hillshade.

Attribution strings rendered in the app's credit line (see [DATA_SOURCES.md](DATA_SOURCES.md) for licenses and the full pipeline):

```text
Contains modified Copernicus data: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA
```

```text
Esri, Maxar, Earthstar Geographics, and the GIS User Community
```

## Roadmap

- Coupling a 2D hydrodynamic model (shallow-water solver) for physics-based results
- Replay export/import (JSON)
- More scenes (e.g. karst peak-cluster terrain)

## License

Code is released under the MIT License — Copyright (c) 2026 KillDragon, see [LICENSE](LICENSE). Bundled terrain data is redistributed under Copernicus Full, Free & Open terms with the attribution above; see [DATA_SOURCES.md](DATA_SOURCES.md).
