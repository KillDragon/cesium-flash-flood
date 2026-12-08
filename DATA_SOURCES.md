# Data sources & attribution

Single source of truth for the provenance, licensing, and attribution of every dataset shipped in or loaded by this repository. The same attribution strings are rendered in the app's on-screen credit line.

## Terrain DEM — Copernicus GLO-30

Attribution (verbatim, required):

```text
Contains modified Copernicus data: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA
```

- License: Copernicus Full, Free & Open — redistribution is allowed with the attribution above.
- Upstream source: Copernicus GLO-30 tiles published on the [AWS Open Data registry](https://registry.opendata.aws/copernicus-dem/), bucket `copernicus-dem-30m`, downloaded anonymously over HTTPS from `https://copernicus-dem-30m.s3.amazonaws.com/`.
- Note: GLO-30 is a digital surface model (DSM) — elevations include vegetation and buildings. The bundled scenes are deliberately sited in bare, gully-incised terrain.

Bundled files (derived from the above, redistributed under the same terms):

| Scene | File | Size | Extent | Relief |
| --- | --- | --- | --- | --- |
| 陕北黄土梁峁沟壑 (loess gullies, Yan'an) | `public/assets/dem/loess-yanan.tif` | ~69 KB | ~6×6 km, 109.35–109.42 E / 36.55–36.61 N | ~295 m |
| 大渡河高山峡谷 (Dadu River gorge) | `public/assets/dem/gorge-daduhe.tif` | ~69 KB | ~6×6 km, 102.12–102.19 E / 29.85–29.91 N | ~2398 m |

Each file is an int16 GeoTIFF (EPSG:4326, nodata `-32768`, uncompressed), cropped from the parent 1° GLO-30 tile, void-filled, and resampled to ≤ 200×200 cells. The DEM is the single data source shared by the terrain renderer and the flow-routing engine.

Reproduce the pipeline:

```bash
node tools/prepare-dem.mjs
```

The script reads `tools/scenes.config.json`, downloads the required GLO-30 tiles from AWS Open Data into `tools/.cache/` (gitignored), and regenerates both GeoTIFFs — pure Node, no Docker or GDAL needed. Edit the config and rerun to prepare an additional scene.

## Satellite imagery — Esri World Imagery

Attribution (verbatim, required — matches `ESRI_CREDIT` in `src/render/terrain.ts`):

```text
Esri, Maxar, Earthstar Geographics, and the GIS User Community
```

- Loaded at runtime from `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer` via `UrlTemplateImageryProvider`. No tiles are bundled or redistributed in this repository.
- Online-only enhancement: when imagery is unreachable, the app falls back to a hillshade computed from the bundled DEM, so the globe is never black.

## Code

MIT — see [LICENSE](LICENSE). The datasets above keep their own license terms.
