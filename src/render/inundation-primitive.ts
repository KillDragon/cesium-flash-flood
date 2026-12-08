// src/render/inundation-primitive.ts — batched inundation ground overlay
// (Task 11).
//
// Contract (plan Task 11 + binding global constraints):
//   - `buildRenderCells(grid, mask, maxCells = 20000)` turns a flood mask into
//     at most `maxCells` render cells:
//     * mask count <= maxCells: 1:1 — one cell per masked source cell
//       (members = [index], rectangle = the source cell's bounds).
//     * otherwise: source cells are grouped in 2^k x 2^k blocks aligned to the
//       grid origin, with the SMALLEST k >= 1 whose block count
//       ceil(width/2^k) * ceil(height/2^k) <= maxCells. Only blocks holding at
//       least one masked cell are emitted; a block's members are its masked
//       indices in scan order and its rectangle is the block's FULL extent
//       (clamped to the grid bbox at the south/east edges) — unmapped space
//       inside a partially-filled block is painted too.
//   - A merged cell's depth at time t is the MAX over its members of
//     depthAt(result, member, t) — the flood extent never shrinks inside a
//     merged cell just because it was batched.
//   - `InundationPrimitive` (browser-only; covered by typecheck + build
//     evidence and the Task 15 smoke pass) creates exactly ONE
//     GroundPrimitive holding one RectangleGeometry GeometryInstance per render
//     cell (instance id = cell index, per-instance color attribute). The
//     constructor sets `scene.globe.depthTestAgainstTerrain = true` so the
//     draped water depth-tests against terrain per the plan.
//   - `update(result, t)` never rebuilds geometry: it only assigns
//     `getGeometryInstanceAttributes(id).color`. Cesium 1.140 exposes readiness
//     as the boolean `GroundPrimitive#ready` (no readyPromise in this version —
//     verified against the installed typings and runtime), and
//     getGeometryInstanceAttributes throws until the scene has rendered the
//     primitive, so the per-cell attribute handles are fetched lazily on the
//     first update() after `ready` flips and cached thereafter. Cells whose
//     depth is unchanged since the previous update skip the color write — the
//     per-frame budget guard.
import * as Cesium from 'cesium';
import type { DemGrid } from '../engine/dem-grid';
import { depthAt, type FloodResult } from '../engine/flood-engine';
import { depthColor } from './ramp';

/** One render rectangle (degrees): a single source cell, or the full extent
 * of the 2^k x 2^k block it was merged into (clamped to the grid bbox). */
export interface RenderCell {
  west: number;
  south: number;
  east: number;
  north: number;
  /** Full-grid indices (row * width + col) of this cell's masked members. */
  members: Uint32Array;
}

/** Render-cell cap default (binding global constraint). */
const DEFAULT_MAX_CELLS = 20000;

/**
 * Batch a flood mask into at most `maxCells` RenderCells over `grid`.
 *
 * Pure (no Cesium), so playback can rebuild cells only when the analysis area
 * changes — never per frame. Throws RangeError for a mask length mismatch or a
 * non-positive grid cell size, mirroring the engine's argument checking.
 */
export function buildRenderCells(
  grid: DemGrid,
  mask: Uint8Array,
  maxCells = DEFAULT_MAX_CELLS,
): RenderCell[] {
  const { width, height, west, south, east, north } = grid;
  const n = width * height;
  if (mask.length !== n) {
    throw new RangeError(`buildRenderCells: mask length ${mask.length} != grid size ${n}`);
  }
  const dx = (east - west) / width;
  const dy = (north - south) / height;
  if (!(dx > 0) || !(dy > 0)) {
    throw new RangeError('buildRenderCells: grid cell size must be positive');
  }

  let maskCount = 0;
  for (let i = 0; i < n; i += 1) {
    if (mask[i] === 1) maskCount += 1;
  }
  if (maskCount === 0) return [];

  // 1:1 pass: every masked source cell becomes its own render cell.
  if (maskCount <= Math.max(1, Math.floor(maxCells))) {
    const cells: RenderCell[] = [];
    for (let r = 0; r < height; r += 1) {
      for (let c = 0; c < width; c += 1) {
        const index = r * width + c;
        if (mask[index] !== 1) continue;
        cells.push({
          west: west + c * dx,
          east: west + (c + 1) * dx,
          north: north - r * dy,
          south: north - (r + 1) * dy,
          members: new Uint32Array([index]),
        });
      }
    }
    return cells;
  }

  // Merge pass: smallest k >= 1 whose block count ceil(w/2^k) * ceil(h/2^k)
  // stays within the cap. The loop always terminates: once blockSize covers
  // the larger grid dimension the product is 1 <= cap.
  const cap = Math.max(1, Math.floor(maxCells));
  let blockSize = 2; // 2^k, starting at k = 1
  while (Math.ceil(width / blockSize) * Math.ceil(height / blockSize) > cap) {
    blockSize *= 2;
  }
  const blockCols = Math.ceil(width / blockSize);
  const blockRows = Math.ceil(height / blockSize);

  const cells: RenderCell[] = [];
  for (let br = 0; br < blockRows; br += 1) {
    const r0 = br * blockSize;
    const r1 = Math.min(r0 + blockSize, height); // clamp at the south edge
    for (let bc = 0; bc < blockCols; bc += 1) {
      const c0 = bc * blockSize;
      const c1 = Math.min(c0 + blockSize, width); // clamp at the east edge

      let count = 0;
      for (let r = r0; r < r1; r += 1) {
        for (let c = c0; c < c1; c += 1) {
          if (mask[r * width + c] === 1) count += 1;
        }
      }
      if (count === 0) continue; // only blocks holding masked cells are emitted

      const members = new Uint32Array(count);
      let t = 0;
      for (let r = r0; r < r1; r += 1) {
        for (let c = c0; c < c1; c += 1) {
          if (mask[r * width + c] === 1) {
            members[t] = r * width + c;
            t += 1;
          }
        }
      }
      cells.push({
        west: west + c0 * dx,
        east: west + c1 * dx,
        north: north - r0 * dy,
        south: north - r1 * dy,
        members,
      });
    }
  }
  return cells;
}

/** Modifiable per-instance attributes handle (Cesium types it `any`). */
type InstanceAttributes = { color?: Uint8Array };

/**
 * The inundation water overlay: masked DEM cells draped over terrain as one
 * batched Cesium GroundPrimitive whose per-instance colors are rewritten each
 * frame from the flood timeline.
 *
 * Browser-only (needs a live Cesium Viewer/scene with WebGL). The depth ramp
 * comes from render/ramp.ts so map and legend can never drift apart. Geometry
 * is built once in the constructor; update() only writes instance colors, so
 * the per-frame cost is O(changed cells), not O(cells).
 */
export class InundationPrimitive {
  private readonly viewer: Cesium.Viewer;
  private readonly cells: RenderCell[];
  /** The single GroundPrimitive; null when there is nothing to render. */
  private readonly primitive: Cesium.GroundPrimitive | null;
  /** Lazily fetched attribute handles (index = cell index), once ready. */
  private attributes: InstanceAttributes[] | null = null;
  /** Last depth written per cell; NaN until the first write always paints. */
  private readonly lastDepth: Float64Array;
  /** Scratch buffers reused by update() — no per-frame allocation. */
  private readonly scratchColor = new Cesium.Color();
  private readonly scratchValue = new Uint8Array(4);
  private destroyed = false;

  constructor(viewer: Cesium.Viewer, cells: RenderCell[]) {
    this.viewer = viewer;
    this.cells = cells;
    this.lastDepth = new Float64Array(cells.length).fill(NaN);

    if (cells.length === 0) {
      this.primitive = null;
      return;
    }

    // Drape the water over the terrain AND depth-test against it, per plan.
    viewer.scene.globe.depthTestAgainstTerrain = true;

    const instances = new Array<Cesium.GeometryInstance>(cells.length);
    for (let i = 0; i < cells.length; i += 1) {
      const cell = cells[i];
      instances[i] = new Cesium.GeometryInstance({
        geometry: new Cesium.RectangleGeometry({
          rectangle: Cesium.Rectangle.fromDegrees(cell.west, cell.south, cell.east, cell.north),
        }),
        id: i, // per-instance attribute key: the cell index
        attributes: {
          // Fully transparent until the first update paints real depths.
          color: new Cesium.ColorGeometryInstanceAttribute(0, 0, 0, 0),
        },
      });
    }
    // Translucent (the ramp's alpha is 120..230), flat shading — matches the
    // appearance GroundPrimitive itself would default to for colored
    // instances (verified against the cesium 1.140 runtime).
    this.primitive = viewer.scene.primitives.add(new Cesium.GroundPrimitive({
      geometryInstances: instances,
      appearance: new Cesium.PerInstanceColorAppearance({ translucent: true, flat: true }),
    }));
  }

  /**
   * Repaint every render cell for time `tSeconds`: cell depth = MAX over
   * members of depthAt(result, member, t), color = depthColor(depth). Cells
   * whose depth is unchanged since the previous call skip the write. No-ops
   * until Cesium flips `primitive.ready` (the attribute handles cannot be
   * fetched before the scene has rendered the primitive).
   */
  update(result: FloodResult, tSeconds: number): void {
    if (this.destroyed || this.primitive === null || !this.primitive.ready) return;

    if (this.attributes === null) {
      // One-time lazy fetch after readiness; Cesium caches the handle objects
      // too, so this is both correct and cheap.
      this.attributes = this.cells.map(
        (_, i) => this.primitive!.getGeometryInstanceAttributes(i) as InstanceAttributes,
      );
    }

    for (let i = 0; i < this.cells.length; i += 1) {
      const members = this.cells[i].members;
      let depth = 0;
      for (let j = 0; j < members.length; j += 1) {
        const d = depthAt(result, members[j], tSeconds);
        if (d > depth) depth = d;
      }
      if (depth === this.lastDepth[i]) continue; // memo: unchanged cells skip

      this.lastDepth[i] = depth;
      const [r, g, b, a] = depthColor(depth);
      this.scratchColor.red = r / 255;
      this.scratchColor.green = g / 255;
      this.scratchColor.blue = b / 255;
      this.scratchColor.alpha = a / 255;
      // toValue packs into scratchValue; assigning it to attributes.color
      // copies the bytes into Cesium's batch table (verified in the runtime:
      // the property setter forwards to BatchTable.setBatchedAttribute).
      this.attributes[i].color = Cesium.ColorGeometryInstanceAttribute.toValue(
        this.scratchColor,
        this.scratchValue,
      );
    }
  }

  /** Remove and destroy the primitive; safe to call twice. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.primitive !== null && !this.primitive.isDestroyed()) {
      this.viewer.scene.primitives.remove(this.primitive); // destroys it
    }
    this.attributes = null;
  }
}
