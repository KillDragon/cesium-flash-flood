// src/draw/source-point.ts — one-shot terrain point picker (Task 13).
//
// Contract (plan Task 13 + binding global constraints):
//   - `SourcePointPicker(viewer, onPick)`:
//       activate()   arms a single LEFT_CLICK on a ScreenSpaceEventHandler
//                    owned by this picker. A click that picks a ground
//                    position (pickGroundCartesian: scene.pickPosition with a
//                    camera.pickEllipsoid fallback) fires
//                    onPick([lonDeg, latDeg]) exactly once and disarms the
//                    picker. A click that misses everything (sky) is ignored
//                    and the picker stays armed for the next attempt.
//       deactivate() disarms and destroys the handler. Idempotent, and safe
//                    to call from inside onPick (the auto-disarm after a
//                    successful pick is then a no-op).
//       isActive()   reports armed state.
//   - The picker creates no entities and no strings: any marker/feedback for
//     the chosen source point belongs to the app layer (Task 15).

import * as Cesium from 'cesium';
import type { LonLat } from '../engine/rasterize';
import { pickGroundCartesian } from './polygon-draw';

/** One-shot terrain point picker. See the module header for the contract. */
export class SourcePointPicker {
  private readonly viewer: Cesium.Viewer;
  private readonly onPick: (p: LonLat) => void;

  private active = false;
  private handler: Cesium.ScreenSpaceEventHandler | undefined;

  constructor(viewer: Cesium.Viewer, onPick: (p: LonLat) => void) {
    this.viewer = viewer;
    this.onPick = onPick;
  }

  /** Arms the picker. Idempotent: arming an armed picker is a no-op. */
  activate(): void {
    if (this.active) {
      return;
    }
    this.active = true;
    this.handler = new Cesium.ScreenSpaceEventHandler(this.viewer.canvas);
    this.handler.setInputAction(
      (movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        const cartesian = pickGroundCartesian(this.viewer, movement.position);
        if (!cartesian) {
          return; // sky / nothing picked: stay armed for the next click
        }
        const carto = Cesium.Cartographic.fromCartesian(cartesian);
        const point: LonLat = [
          Cesium.Math.toDegrees(carto.longitude),
          Cesium.Math.toDegrees(carto.latitude),
        ];
        this.onPick(point);
        this.deactivate(); // single-shot: disarm even if onPick re-arms us
      },
      Cesium.ScreenSpaceEventType.LEFT_CLICK,
    );
  }

  /** Disarms the picker and destroys its handler. Idempotent. */
  deactivate(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    if (this.handler && !this.handler.isDestroyed()) {
      this.handler.destroy();
    }
    this.handler = undefined;
  }

  /** Whether the picker is armed. */
  isActive(): boolean {
    return this.active;
  }
}
