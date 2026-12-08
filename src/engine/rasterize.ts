// src/engine/rasterize.ts — rasterize a lon/lat polygon onto a DemGrid.
//
// Contract (plan Task 5):
//   - Returns a `Uint8Array` parallel to `grid.elevations` (row-major,
//     index = row * width + col, row 0 = north edge).
//   - mask[i] = 1 iff the CENTER of cell i — at
//     (west + (col + 0.5) * dx, north - (row + 0.5) * dy) — lies inside the
//     polygon (even-odd ray casting, boundary counts as inside) AND
//     elevations[i] !== NODATA.
//   - Rings with fewer than 3 vertices are degenerate: all-zero mask.
//
// Algorithm: per-row scanline. For each grid row, cast one horizontal ray at
// the row's center latitude, collect the polygon edge intersections with it,
// sort them, and derive inside-intervals in longitude. Each interval is then
// converted to an inclusive column range in one arithmetic step (no per-cell
// floating-point edge tests). Concave polygons fall out of even-odd pairing;
// interval ends are inclusive so cell centers on a vertical edge count as
// inside. A vertex exactly on a scanline follows the usual half-open rule
// (local minima produce a degenerate covered interval, local maxima none).
import { NODATA, type DemGrid } from './dem-grid';

/** Polygon vertex in EPSG:4326 degrees: [longitude, latitude]. */
export type LonLat = [number, number];

/**
 * Rasterize `ring` (a closed outer ring; the last vertex is implicitly joined
 * to the first) onto `grid`. See the module header for the exact contract.
 */
export function rasterizePolygon(grid: DemGrid, ring: LonLat[]): Uint8Array {
  const { width, height, west, south, east, north, elevations } = grid;
  const mask = new Uint8Array(width * height);
  if (ring.length < 3) return mask;

  const dx = (east - west) / width;
  const dy = (north - south) / height;
  if (!(dx > 0) || !(dy > 0)) return mask;

  for (let row = 0; row < height; row += 1) {
    const lat = north - (row + 0.5) * dy;

    // Longitudes where the polygon boundary crosses this scanline.
    const crossings: number[] = [];
    for (let i = 0; i < ring.length; i += 1) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[(i + 1) % ring.length];
      // An edge crosses iff the scanline is strictly below exactly one
      // endpoint; horizontal edges (y1 === y2) never cross. y1 !== y2 here,
      // so the division is safe.
      if ((y1 > lat) !== (y2 > lat)) {
        crossings.push(x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    crossings.sort((a, b) => a - b);

    const base = row * width;
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      // Inclusive column range whose centers satisfy
      // enter <= west + (col + 0.5) * dx <= exit.
      const enter = crossings[k];
      const exit = crossings[k + 1];
      const colStart = Math.max(0, Math.ceil((enter - west) / dx - 0.5));
      const colEnd = Math.min(width - 1, Math.floor((exit - west) / dx - 0.5));
      for (let col = colStart; col <= colEnd; col += 1) {
        const i = base + col;
        if (elevations[i] !== NODATA) mask[i] = 1;
      }
    }
  }
  return mask;
}
