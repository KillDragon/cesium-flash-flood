#!/usr/bin/env node
/**
 * prepare-dem.mjs — scene DEM preparation from Copernicus GLO-30 (pure Node).
 *
 * Pipeline per scene (bbox from tools/scenes.config.json):
 *   1. Derive the required GLO-30 1-degree tiles from the bbox and download
 *      them (once) into tools/.cache/ (git-ignored).
 *   2. Mosaic + crop the tiles to the bbox.
 *   3. Fill voids (source nodata) by iterating a 3x3 neighborhood mean until
 *      none remain; voids with no valid neighbor fall back to the global mean.
 *   4. Bilinear-resample to <= 200x200 samples (longer side = 200).
 *   5. Write an int16 GeoTIFF (EPSG:4326, nodata=-32768, uncompressed) to
 *      public/assets/dem/<id>.tif, then read it back and verify.
 *
 * Relief gate: loess-yanan > 250 m, gorge-daduhe > 400 m. The script exits
 * non-zero if a scene fails; nudge that scene's bbox in scenes.config.json
 * (stay in the same mountain area) and re-run — the script is idempotent.
 *
 * Data: Copernicus GLO-30 via AWS Open Data (anonymous HTTPS).
 *   https://copernicus-dem-30m.s3.amazonaws.com/
 *   <key>/<key>.tif, key = Copernicus_DSM_COG_10_NNN_00_EEE_00_DEM
 * License: Copernicus Full, Free & Open — keep the attribution in the demo UI.
 *
 * Usage: node tools/prepare-dem.mjs
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromFile as openTiff, writeArrayBuffer } from 'geotiff';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONFIG_PATH = path.join(ROOT, 'tools', 'scenes.config.json');
const CACHE_DIR = path.join(ROOT, 'tools', '.cache');
const OUT_DIR = path.join(ROOT, 'public', 'assets', 'dem');

const BUCKET = 'https://copernicus-dem-30m.s3.amazonaws.com';
/** Repo-wide nodata sentinel (int16). */
const NODATA = -32768;
/** Max samples per axis for the committed scene DEMs. */
const MAX_SIZE = 200;
/** Relief gates per scene id (meters). */
const MIN_RELIEF = { 'loess-yanan': 250, 'gorge-daduhe': 400 };

/** Tile key from the SW-corner integer lat/lon, e.g. (36, 109) -> Copernicus_DSM_COG_10_N36_00_E109_00_DEM. */
function tileKey(latInt, lonInt) {
  const ns = latInt >= 0 ? 'N' : 'S';
  const ew = lonInt >= 0 ? 'E' : 'W';
  const lat = String(Math.abs(latInt)).padStart(2, '0');
  const lon = String(Math.abs(lonInt)).padStart(3, '0');
  return `Copernicus_DSM_COG_10_${ns}${lat}_00_${ew}${lon}_00_DEM`;
}

/** Download a tile into tools/.cache/ (cached across runs) and return the local path. */
async function fetchTile(latInt, lonInt) {
  const key = tileKey(latInt, lonInt);
  const cachePath = path.join(CACHE_DIR, `${key}.tif`);
  if (!existsSync(cachePath)) {
    const url = `${BUCKET}/${key}/${key}.tif`;
    process.stdout.write(`  downloading ${url} ... `);
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`download failed: HTTP ${res.status} for ${url}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(cachePath, buf);
    process.stdout.write(`${(buf.length / 1e6).toFixed(1)} MB\n`);
  } else {
    process.stdout.write(`  cached ${path.relative(ROOT, cachePath)}\n`);
  }
  return cachePath;
}

/**
 * Build a Float32 mosaic (voids as NaN) of all 1-degree tiles covering `bbox`.
 * Returns { data, width, height, west, north, resX, resY } where resY > 0 is
 * the pixel step in degrees latitude (y decreases as row increases).
 */
async function loadMosaic(bbox) {
  const latFrom = Math.floor(bbox.south);
  const latTo = Math.floor(bbox.north - 1e-9);
  const lonFrom = Math.floor(bbox.west);
  const lonTo = Math.floor(bbox.east - 1e-9);

  const tiles = [];
  for (let lat = latFrom; lat <= latTo; lat += 1) {
    for (let lon = lonFrom; lon <= lonTo; lon += 1) {
      const tiff = await openTiff(await fetchTile(lat, lon));
      const image = await tiff.getImage();
      const [ox, oy] = image.getOrigin();
      const [rx, ry] = image.getResolution(); // ry < 0 (north-up)
      const width = image.getWidth();
      const height = image.getHeight();
      const data = (await image.readRasters())[0];
      await tiff.close();
      tiles.push({ ox, oy, rx, ry: -ry, width, height, data, key: tileKey(lat, lon) });
    }
  }

  const first = tiles[0];
  for (const t of tiles.slice(1)) {
    if (t.width !== first.width || t.height !== first.height
      || Math.abs(t.rx - first.rx) > 1e-12 || Math.abs(t.ry - first.ry) > 1e-12) {
      throw new Error(`tile grid mismatch: ${t.key} vs ${first.key}`);
    }
  }

  const west = Math.min(...tiles.map((t) => t.ox));
  const north = Math.max(...tiles.map((t) => t.oy));
  const resX = first.rx;
  const resY = first.ry;
  const mosaicW = Math.round((Math.max(...tiles.map((t) => t.ox + t.width * t.rx)) - west) / resX);
  const mosaicH = Math.round((north - Math.min(...tiles.map((t) => t.oy - t.height * t.ry))) / resY);

  const mosaic = new Float32Array(mosaicW * mosaicH).fill(NaN);
  for (const t of tiles) {
    const colOff = Math.round((t.ox - west) / resX);
    const rowOff = Math.round((north - t.oy) / resY);
    for (let r = 0; r < t.height; r += 1) {
      mosaic.set(
        t.data.subarray(r * t.width, (r + 1) * t.width),
        (rowOff + r) * mosaicW + colOff,
      );
    }
  }
  return { data: mosaic, width: mosaicW, height: mosaicH, west, north, resX, resY };
}

/** Crop the mosaic to (integer indices of) pixels covering `bbox`. */
function cropMosaic(mosaic, bbox) {
  const c0 = Math.max(0, Math.round((bbox.west - mosaic.west) / mosaic.resX));
  const c1 = Math.min(mosaic.width, Math.round((bbox.east - mosaic.west) / mosaic.resX));
  const r0 = Math.max(0, Math.round((mosaic.north - bbox.north) / mosaic.resY));
  const r1 = Math.min(mosaic.height, Math.round((mosaic.north - bbox.south) / mosaic.resY));
  if (c1 - c0 < 2 || r1 - r0 < 2) {
    throw new Error(`bbox crops to an empty grid (cols ${c0}..${c1}, rows ${r0}..${r1})`);
  }
  const width = c1 - c0;
  const height = r1 - r0;
  const out = new Float32Array(width * height);
  for (let r = 0; r < height; r += 1) {
    out.set(mosaic.data.subarray((r0 + r) * mosaic.width + c0, (r0 + r) * mosaic.width + c1), r * width);
  }
  return {
    data: out,
    width,
    height,
    west: mosaic.west + c0 * mosaic.resX,
    north: mosaic.north - r0 * mosaic.resY,
    resX: mosaic.resX,
    resY: mosaic.resY,
  };
}

/**
 * Fill voids (NaN) by iterating a 3x3 neighborhood mean until none remain.
 * Voids that never touch a valid neighbor are filled with the global mean.
 * Returns { data, voidsBefore, voidsAfter }.
 */
function fillVoids(grid, width, height) {
  let data = grid;
  let voidsBefore = 0;
  for (let i = 0; i < data.length; i += 1) voidsBefore += Number.isNaN(data[i]);

  let remaining = voidsBefore;
  while (remaining > 0) {
    const next = data.slice();
    let filled = 0;
    for (let r = 0; r < height; r += 1) {
      for (let c = 0; c < width; c += 1) {
        const i = r * width + c;
        if (!Number.isNaN(data[i])) continue;
        let sum = 0;
        let n = 0;
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr < 0 || rr >= height || cc < 0 || cc >= width || (dr === 0 && dc === 0)) continue;
            const v = data[rr * width + cc];
            if (!Number.isNaN(v)) { sum += v; n += 1; }
          }
        }
        if (n > 0) { next[i] = sum / n; filled += 1; }
      }
    }
    if (filled === 0) break; // remaining voids have no valid neighbor at all
    data = next;
    remaining -= filled;
  }

  if (remaining > 0) {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 1) {
      if (!Number.isNaN(data[i])) { sum += data[i]; n += 1; }
    }
    const mean = n > 0 ? sum / n : 0;
    for (let i = 0; i < data.length; i += 1) {
      if (Number.isNaN(data[i])) data[i] = mean;
    }
  }
  return { data, voidsBefore, voidsAfter: 0 };
}

/** Map source nodata (-32768) to NaN. */
function markVoids(data) {
  for (let i = 0; i < data.length; i += 1) {
    if (data[i] === NODATA) data[i] = NaN;
  }
}

/** Bilinear resample `crop` (area-registered over its extent) onto the output grid. */
function resampleBilinear(crop, bbox, outW, outH) {
  const out = new Float64Array(outW * outH);
  const dxOut = (bbox.east - bbox.west) / outW;
  const dyOut = (bbox.north - bbox.south) / outH;
  for (let r = 0; r < outH; r += 1) {
    const lat = bbox.north - (r + 0.5) * dyOut;
    const fr = Math.min(crop.height - 1, Math.max(0, (crop.north - lat) / crop.resY - 0.5));
    const r0 = Math.floor(fr);
    const r1 = Math.min(crop.height - 1, r0 + 1);
    const wr = fr - r0;
    for (let c = 0; c < outW; c += 1) {
      const lon = bbox.west + (c + 0.5) * dxOut;
      const fc = Math.min(crop.width - 1, Math.max(0, (lon - crop.west) / crop.resX - 0.5));
      const c0 = Math.floor(fc);
      const c1 = Math.min(crop.width - 1, c0 + 1);
      const wc = fc - c0;
      const v = (crop.data[r0 * crop.width + c0] * (1 - wc) * (1 - wr)
        + crop.data[r0 * crop.width + c1] * wc * (1 - wr)
        + crop.data[r1 * crop.width + c0] * (1 - wc) * wr
        + crop.data[r1 * crop.width + c1] * wc * wr);
      out[r * outW + c] = v;
    }
  }
  return out;
}

/** Basic grid stats (assumes fully valid data). */
function stats(data) {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    const v = data[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return { min, max, mean: sum / data.length, relief: max - min };
}

/** Round to int16 with defensive clamping. */
function toInt16(data) {
  const out = new Int16Array(data.length);
  for (let i = 0; i < data.length; i += 1) {
    out[i] = Math.max(-32767, Math.min(32767, Math.round(data[i])));
  }
  return out;
}

/**
 * Write the int16 EPSG:4326 GeoTIFF, read it back and assert what the test
 * suite asserts.
 *
 * geotiff 3.0.5 writeArrayBuffer cannot encode Int16Array samples (its
 * typeMap + per-type write chain only know Float64/32 and Uint32/16/8; an
 * Int16Array silently becomes 8-byte doubles tagged as int16). Workaround:
 * pass the same bits as a Uint16Array (supported branch, big-endian) and
 * force SampleFormat=2 (signed int). Two's-complement int16 bits are
 * bit-identical to their uint16 spelling, so the file is a byte-exact int16
 * GeoTIFF for every value including NODATA (-32768).
 */
async function writeAndVerify(outPath, values, width, height, bbox) {
  const metadata = {
    width,
    height,
    SampleFormat: [2], // signed integer
    ModelPixelScale: [(bbox.east - bbox.west) / width, (bbox.north - bbox.south) / height, 0],
    ModelTiepoint: [0, 0, 0, bbox.west, bbox.north, 0],
    GeographicTypeGeoKey: 4326,
    GTModelTypeGeoKey: 2, // ModelTypeGeographic
    GTRasterTypeGeoKey: 1, // RasterPixelIsArea
    GeogCitationGeoKey: 'WGS 84',
    GDAL_NODATA: String(NODATA),
  };
  const arrayBuffer = writeArrayBuffer(new Uint16Array(values.buffer), metadata);
  await writeFile(outPath, Buffer.from(arrayBuffer));

  // Read-back verification.
  const tiff = await openTiff(outPath);
  const image = await tiff.getImage();
  const problems = [];
  if (image.getWidth() !== width || image.getHeight() !== height) {
    problems.push(`dims ${image.getWidth()}x${image.getHeight()} != ${width}x${height}`);
  }
  const [minX, minY, maxX, maxY] = image.getBoundingBox();
  const bboxOk = Math.abs(minX - bbox.west) <= 1e-9 && Math.abs(minY - bbox.south) <= 1e-9
    && Math.abs(maxX - bbox.east) <= 1e-9 && Math.abs(maxY - bbox.north) <= 1e-9;
  if (!bboxOk) problems.push(`bbox [${minX},${minY},${maxX},${maxY}] != config`);
  if (image.getGDALNoData() !== NODATA) problems.push(`nodata tag ${image.getGDALNoData()} != ${NODATA}`);
  const reread = (await image.readRasters())[0];
  if (!(reread instanceof Int16Array)) problems.push(`reread type ${reread.constructor.name} != Int16Array`);
  let nodataCount = 0;
  let mismatched = 0;
  for (let i = 0; i < reread.length; i += 1) {
    if (reread[i] === NODATA) nodataCount += 1;
    if (reread[i] !== values[i]) mismatched += 1;
  }
  if (nodataCount !== 0) problems.push(`${nodataCount} NODATA pixels in reread`);
  if (mismatched !== 0) problems.push(`${mismatched} pixels differ on reread`);
  await tiff.close();
  if (problems.length > 0) {
    throw new Error(`read-back verification failed for ${outPath}: ${problems.join('; ')}`);
  }
}

async function main() {
  const scenes = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
  const failures = [];

  for (const scene of scenes) {
    const { id, name, bbox } = scene;
    console.log(`\n=== ${id} (${name}) bbox W${bbox.west} E${bbox.east} S${bbox.south} N${bbox.north}`);

    const mosaic = await loadMosaic(bbox);
    const crop = cropMosaic(mosaic, bbox);
    console.log(`  cropped to ${crop.width}x${crop.height} (~${(crop.width * crop.resX * 111.32).toFixed(1)} x ${(crop.height * crop.resY * 111.32).toFixed(1)} km)`);

    markVoids(crop.data);
    const beforeFill = stats(crop.data.filter((v) => !Number.isNaN(v)));
    const { data: filled, voidsBefore, voidsAfter } = fillVoids(crop.data, crop.width, crop.height);
    console.log(`  voids: ${voidsBefore} before fill -> ${voidsAfter} after (source valid range ${beforeFill.min.toFixed(0)}..${beforeFill.max.toFixed(0)} m)`);

    const longSide = Math.max(crop.width, crop.height);
    const outW = Math.round((crop.width / longSide) * MAX_SIZE);
    const outH = Math.round((crop.height / longSide) * MAX_SIZE);
    // Output grid is geolocated on the config bbox (matches the written geotransform);
    // the filled crop grid is only the value source.
    const resampled = resampleBilinear({ ...crop, data: filled }, bbox, outW, outH);
    const values = toInt16(resampled);
    const s = stats(values);
    console.log(`  output ${outW}x${outH} int16: min=${s.min} max=${s.max} mean=${s.mean.toFixed(1)} relief=${s.relief.toFixed(0)} m`);

    const gate = MIN_RELIEF[id];
    if (gate !== undefined) {
      if (s.relief > gate) {
        console.log(`  relief gate: ${s.relief.toFixed(0)} m > ${gate} m  OK`);
      } else {
        console.log(`  relief gate FAILED: ${s.relief.toFixed(0)} m <= ${gate} m — nudge the bbox`);
        failures.push(`${id}: relief ${s.relief.toFixed(0)} m <= ${gate} m`);
      }
    }

    await mkdir(OUT_DIR, { recursive: true });
    const outPath = path.join(OUT_DIR, `${id}.tif`);
    await writeAndVerify(outPath, values, outW, outH, bbox);
    const { size } = await stat(outPath);
    console.log(`  wrote ${path.relative(ROOT, outPath)} (${(size / 1024).toFixed(1)} KB), read-back verified`);
  }

  if (failures.length > 0) {
    console.error(`\nFAILED relief gates:\n  ${failures.join('\n  ')}`);
    process.exitCode = 1;
  } else {
    console.log('\nAll scenes prepared and verified.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
