// src/draw/polygon-draw.ts — interactive polygon drawing on the Cesium globe
// (Task 13).
//
// Contract (plan Task 13 + binding global constraints):
//   - `PolygonDrawer(viewer, onCommit)`:
//       activate()   arms a ScreenSpaceEventHandler on the viewer canvas:
//         LEFT_CLICK   adds a vertex at the picked ground position and drops
//                      a preview point entity. A click that lands within
//                      DOUBLE_CLICK_SCREEN_RADIUS_PX of the previous accepted
//                      click AND inside the DOUBLE_CLICK_WINDOW_MS window is
//                      swallowed — browsers deliver a double click as two
//                      LEFT_CLICKs before the LEFT_DOUBLE_CLICK, and without
//                      this guard the final vertex would be doubled.
//         MOUSE_MOVE   updates the rubber-band endpoint (picked only while at
//                      least one vertex exists; a miss freezes the band).
//         LEFT_DOUBLE_CLICK / RIGHT_CLICK
//                      finish the drawing: >= 3 vertices -> onCommit(ring as
//                      LonLat[]) exactly once, with a defensive copy; < 3
//                      vertices -> silent cancel. Either way the drawer
//                      deactivates itself and removes every preview entity.
//         Backspace   removes the last vertex (no-op when there is none).
//         Escape      cancels the whole drawing (no callback, full teardown).
//       deactivate() is idempotent and safe to call re-entrantly, including
//                      from inside onCommit; it removes entities, the handler
//                      and the key listener.
//       isActive()   reports armed state so the app can show/hide its guide
//                    overlay ("单击绘制多边形顶点，双击结束，Esc 取消" — that
//                    string belongs to the app layer, Task 15, not here).
//   - While armed, the viewer's default LEFT_DOUBLE_CLICK action (zoom to the
//     double-clicked feature) is detached and restored on deactivate. No other
//     default camera control is modified: LEFT_CLICK selection is inert with
//     infoBox/selectionIndicator off, and a right CLICK (no drag) does not
//     trigger the default right-drag zoom.
//   - Preview visuals are pure Cesium entity properties (this layer never
//     touches CSS): amber vertex points drawn without depth test so they stay
//     visible over terrain, and one dashed ground-clamped polyline running
//     through the accepted vertices plus the rubber-band segment to the
//     cursor.
//   - The committed ring is lon/lat degrees in click order; closure back to
//     the first vertex is implicit (rasterizePolygon's contract).

import * as Cesium from 'cesium';
import type { LonLat } from '../engine/rasterize';

/** Screen distance (px) under which two clicks count as one double click. */
const DOUBLE_CLICK_SCREEN_RADIUS_PX = 5;

/** Time window (ms) within which two nearby clicks count as one double click. */
const DOUBLE_CLICK_WINDOW_MS = 500;

/** Vertex marker fill: amber, readable over imagery and terrain. */
const VERTEX_COLOR = Cesium.Color.fromCssColorString('#ffd166');

/** Dashed preview line color: same amber family, slightly translucent. */
const LINE_COLOR = Cesium.Color.fromCssColorString('#ffd166').withAlpha(0.9);

/**
 * Picks a ground position for a window coordinate.
 *
 * Prefers `scene.pickPosition` (true terrain/scene depth); when the pick
 * misses (sky, not-yet-loaded terrain) or the browser lacks depth-picking
 * support, falls back to `camera.pickEllipsoid` (ellipsoid surface, height 0).
 * Returns undefined only when even the ellipsoid is not hit.
 */
export function pickGroundCartesian(
  viewer: Cesium.Viewer,
  windowPos: Cesium.Cartesian2,
): Cesium.Cartesian3 | undefined {
  if (viewer.scene.pickPositionSupported) {
    // Typed as Cartesian3, but undefined at runtime when nothing is picked.
    const picked = viewer.scene.pickPosition(windowPos);
    if (picked) {
      return picked;
    }
  }
  return viewer.camera.pickEllipsoid(windowPos, viewer.scene.globe.ellipsoid);
}

/** State for the double-click guard: where and when the last vertex landed. */
interface LastClick {
  pos: Cesium.Cartesian2;
  time: number;
}

/**
 * Interactive polygon drawer. See the module header for the full contract.
 */
export class PolygonDrawer {
  private readonly viewer: Cesium.Viewer;
  private readonly onCommit: (ring: LonLat[]) => void;

  private active = false;
  private handler: Cesium.ScreenSpaceEventHandler | undefined;
  private keyListener: ((event: KeyboardEvent) => void) | undefined;

  /** Accepted vertices in click order, for the preview entities. */
  private vertices: Cesium.Cartesian3[] = [];

  /** The same vertices as [lonDeg, latDeg] — the authoritative ring. */
  private ring: LonLat[] = [];

  /** One point entity per accepted vertex. */
  private pointEntities: Cesium.Entity[] = [];

  /** The dashed preview + rubber-band polyline entity (positions dynamic). */
  private previewLine: Cesium.Entity | undefined;

  /** Current rubber-band endpoint (last MOUSE_MOVE pick), null when unset. */
  private cursorPos: Cesium.Cartesian3 | null = null;

  /** Last accepted LEFT_CLICK, for the double-click guard. */
  private lastClick: LastClick | undefined;

  /** The viewer's default double-click action, restored on deactivate. */
  private savedDoubleClickAction:
    | Cesium.ScreenSpaceEventHandler.PositionedEventCallback
    | Cesium.ScreenSpaceEventHandler.MotionEventCallback
    | Cesium.ScreenSpaceEventHandler.WheelEventCallback
    | Cesium.ScreenSpaceEventHandler.TwoPointEventCallback
    | Cesium.ScreenSpaceEventHandler.TwoPointMotionEventCallback
    | undefined;

  constructor(viewer: Cesium.Viewer, onCommit: (ring: LonLat[]) => void) {
    this.viewer = viewer;
    this.onCommit = onCommit;
  }

  /** Arms the drawer. Idempotent: activating an armed drawer is a no-op. */
  activate(): void {
    if (this.active) {
      return;
    }
    this.active = true;

    // The default handler zooms to the double-clicked feature; detach it so
    // finishing a polygon never moves the camera. Restored in deactivate().
    this.savedDoubleClickAction = this.viewer.screenSpaceEventHandler.getInputAction(
      Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
    );
    this.viewer.screenSpaceEventHandler.removeInputAction(
      Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
    );

    this.previewLine = this.viewer.entities.add({
      polyline: {
        positions: new Cesium.CallbackProperty(() => this.linePositions(), false),
        width: 2.5,
        material: new Cesium.PolylineDashMaterialProperty({
          color: LINE_COLOR,
          dashLength: 16,
        }),
        clampToGround: true,
      },
    });

    this.handler = new Cesium.ScreenSpaceEventHandler(this.viewer.canvas);
    this.handler.setInputAction(
      (movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        this.handleLeftClick(movement.position);
      },
      Cesium.ScreenSpaceEventType.LEFT_CLICK,
    );
    this.handler.setInputAction(
      (movement: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
        this.handleMouseMove(movement.endPosition);
      },
      Cesium.ScreenSpaceEventType.MOUSE_MOVE,
    );
    this.handler.setInputAction(
      () => {
        this.finish();
      },
      Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
    );
    this.handler.setInputAction(
      () => {
        this.finish();
      },
      Cesium.ScreenSpaceEventType.RIGHT_CLICK,
    );

    this.keyListener = (event: KeyboardEvent) => this.handleKey(event);
    document.addEventListener('keydown', this.keyListener);
  }

  /**
   * Disarms the drawer and removes everything it created (entities, handler,
   * key listener), restoring the default double-click action. Idempotent and
   * re-entrancy safe: calling it from inside onCommit is fine.
   */
  deactivate(): void {
    if (!this.active) {
      return;
    }
    this.active = false;

    if (this.keyListener) {
      document.removeEventListener('keydown', this.keyListener);
      this.keyListener = undefined;
    }

    if (this.handler && !this.handler.isDestroyed()) {
      this.handler.destroy();
    }
    this.handler = undefined;

    for (const entity of this.pointEntities) {
      this.viewer.entities.remove(entity);
    }
    this.pointEntities = [];
    if (this.previewLine) {
      this.viewer.entities.remove(this.previewLine);
      this.previewLine = undefined;
    }

    this.vertices = [];
    this.ring = [];
    this.cursorPos = null;
    this.lastClick = undefined;

    if (this.savedDoubleClickAction) {
      this.viewer.screenSpaceEventHandler.setInputAction(
        this.savedDoubleClickAction,
        Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
      );
    }
    this.savedDoubleClickAction = undefined;
  }

  /** Whether the drawer is armed. */
  isActive(): boolean {
    return this.active;
  }

  /** Positions for the preview polyline: accepted vertices + rubber band. */
  private linePositions(): Cesium.Cartesian3[] {
    const positions = [...this.vertices];
    if (this.cursorPos) {
      positions.push(this.cursorPos);
    }
    return positions;
  }

  private handleLeftClick(windowPos: Cesium.Cartesian2): void {
    const now = performance.now();
    if (
      this.lastClick &&
      now - this.lastClick.time <= DOUBLE_CLICK_WINDOW_MS &&
      Cesium.Cartesian2.distance(windowPos, this.lastClick.pos) < DOUBLE_CLICK_SCREEN_RADIUS_PX
    ) {
      return; // second LEFT_CLICK of a double click — the finish() path owns it
    }
    const cartesian = pickGroundCartesian(this.viewer, windowPos);
    if (!cartesian) {
      return; // clicked sky with no ellipsoid behind it: ignore
    }
    this.lastClick = { pos: windowPos.clone(), time: now };

    const carto = Cesium.Cartographic.fromCartesian(cartesian);
    const lonLat: LonLat = [
      Cesium.Math.toDegrees(carto.longitude),
      Cesium.Math.toDegrees(carto.latitude),
    ];
    this.vertices.push(cartesian);
    this.ring.push(lonLat);
    this.pointEntities.push(
      this.viewer.entities.add({
        position: cartesian,
        point: {
          pixelSize: 7,
          color: VERTEX_COLOR,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }),
    );
  }

  private handleMouseMove(endPosition: Cesium.Cartesian2): void {
    if (this.vertices.length === 0) {
      return;
    }
    const cartesian = pickGroundCartesian(this.viewer, endPosition);
    this.cursorPos = cartesian ?? null;
  }

  /** Backspace drops the last vertex; Escape cancels the whole drawing. */
  private handleKey(event: KeyboardEvent): void {
    // Never steal keys aimed at an app text field (rainfall input etc.).
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (event.key === 'Escape') {
      this.deactivate();
    } else if (event.key === 'Backspace') {
      event.preventDefault();
      this.vertices.pop();
      this.ring.pop();
      const pointEntity = this.pointEntities.pop();
      if (pointEntity) {
        this.viewer.entities.remove(pointEntity);
      }
      this.lastClick = undefined; // re-clicking the removed spot must work
    }
  }

  /**
   * DOUBLE_CLICK / RIGHT_CLICK: commit when the ring has 3+ vertices, cancel
   * silently otherwise; either way tear down. Exactly one onCommit (or none)
   * leaves this call, and the handler is gone before the app reacts.
   */
  private finish(): void {
    if (this.ring.length >= 3) {
      this.onCommit(this.ring.slice());
    }
    this.deactivate();
  }
}
