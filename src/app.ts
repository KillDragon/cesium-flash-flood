// src/app.ts — full-pipeline demo application (Task 15).
//
// Contract (plan Task 15 + binding review rulings):
//   - App(container) builds the Ion-free Cesium Viewer, the UI stack
//     (toolbar / depth legend / timeline / stats panel / status pill / error
//     overlay — all Chinese copy), the draw + source-pick tools, ONE analysis
//     worker, and a single rAF loop that drives Playback.tick ->
//     InundationPrimitive.update -> FlowParticles.update -> StatsPanel.setCursor
//     -> Timeline.setTime every frame (the T14 ruling: polling playback.time /
//     playback.playing is the source of truth; no UI state is built on onEnd,
//     and seek(duration) never reads as "finished").
//   - State machine: idle -> drawing -> (commit) -> analyzing -> ready ->
//     playing <-> paused -> (reset) -> idle; 点水源 arms source-pick from idle,
//     the picked point is stored (with a marker) and the NEXT committed
//     polygon analyzes in manual mode. switchScene mid-anything fully tears
//     down (primitive / particles / playback / panel / markers / overlays)
//     and rebuilds terrain + imagery + camera.
//   - Re-arm ruling (T13): PolygonDrawer.onCommit and SourcePointPicker.onPick
//     auto-deactivate AFTER the callback returns, so these callbacks never
//     call activate() — tools are (re-)armed exclusively from app-level
//     toolbar button handlers.
//   - Mode mutual exclusion (T13): draw and source-pick are never armed
//     together, and the toolbar's mode-button active states are re-synced to
//     the real armed state by a poll-diff in the rAF loop (this also catches
//     self-deactivation paths the app is not notified about: commit, Esc,
//     sub-3-vertex cancel).
//   - Request identity (final-review race fix): every analyze() request
//     carries a strictly increasing `gen` that the worker echoes on the
//     response, and a PendingAnalysisQueue (src/app-queue.ts) gates each
//     reply against its FIFO head. A reply is applied only when it answers
//     the head request, so a superseded polygon's result can never render
//     under a newer request's camera frame.
//   - Imagery layering: hillshade BELOW Esri World Imagery, so an offline
//     demo degrades to the hillshade instead of a black globe; the Esri credit
//     string rides the provider and stays in Cesium's credit display.
//   - Debug easter egg (T17, kept after acceptance): a page URL whose query
//     string contains `fps` (e.g. `.../?fps`) pins a small fixed 「帧率 N」
//     readout updated from this loop's rAF timestamps; no `fps` parameter →
//     no overlay and zero behavioral change.
import * as Cesium from 'cesium';
import { PendingAnalysisQueue } from './app-queue';
import { SCENES, type SceneDef } from './scenes';
import { loadDemGrid, type DemGrid } from './engine/dem-grid';
import type { AnalyzeRequest, AnalyzeResponse } from './engine/analysis-service';
import type { LonLat } from './engine/rasterize';
import type { FloodResult } from './engine/flood-engine';
import {
  attachEsriImagery,
  createHillshadeLayer,
  createTerrainProvider,
} from './render/terrain';
import { buildRenderCells, InundationPrimitive } from './render/inundation-primitive';
import { FlowParticles } from './render/flow-particles';
import { createLegend } from './ui/legend';
import { Playback, type PlaybackSpeed } from './ui/playback';
import { Timeline } from './ui/timeline';
import { StatsPanel } from './ui/stats-panel';
import { createToolbar } from './ui/toolbar';
import { PolygonDrawer } from './draw/polygon-draw';
import { SourcePointPicker } from './draw/source-point';

/** Pinned UI strings (Global Constraints — verbatim, full-width characters). */
const GUIDE_DRAWING = '单击绘制多边形顶点，双击结束，Esc 取消';
const GUIDE_PICKING = '单击选择水源点';
const GUIDE_SOURCE_SET = '已选水源点，请绘制淹没范围';
const STATUS_ANALYZING = '分析中…';

/** DEM fetch failure message (same wording the analysis service reports). */
const DEM_LOAD_FAILED = 'DEM 数据加载失败';
/** Fallback if the worker itself errors (crash / load failure). */
const WORKER_FAILED = '淹没分析失败';

/**
 * Resolve a repo-relative public path against the page URL. Both the main
 * thread and the worker must fetch the same absolute URL: a worker resolves
 * relative URLs against ITS OWN module location, so the raw 'assets/...'
 * string would miss inside the worker.
 */
function resolvePublicUrl(path: string): string {
  return new URL(path, document.baseURI).href;
}

/** Shared dark-slate chrome (kept in lockstep with src/ui/styles.css). */
const CHROME = 'rgba(15, 23, 42, 0.82)';
const HAIRLINE = '1px solid rgba(255, 255, 255, 0.18)';
const FONT_STACK = "12px/1.5 system-ui, 'Segoe UI', 'Microsoft YaHei', sans-serif";

/**
 * The demo application: viewer + UI + tools + worker + animation loop.
 * See the module header for the contract; the public surface matches the
 * plan (switchScene / startDraw / startSourcePick / loadExample / reset).
 */
export class App {
  private readonly viewer: Cesium.Viewer;
  private readonly worker: Worker;

  // --- UI handles -----------------------------------------------------------
  private readonly uiRoot: HTMLDivElement;
  private readonly timeline: Timeline;
  /** Rebuilt per analysis (StatsPanel has no clear API; the host is recycled). */
  private readonly statsHost: HTMLDivElement;
  private statsPanel: StatsPanel | undefined;
  private readonly statusPill: HTMLDivElement;
  private readonly errorCard: HTMLDivElement;
  private readonly errorText: HTMLDivElement;
  /** Toolbar mode buttons, in DOM order [画多边形, 点水源]. */
  private readonly modeButtons: HTMLButtonElement[];

  // --- tools ----------------------------------------------------------------
  private readonly drawer: PolygonDrawer;
  private readonly picker: SourcePointPicker;

  // --- scene + analysis state -------------------------------------------------
  private scene: SceneDef | undefined;
  /** Manual source picked via 点水源 (cleared by reset / scene switch / example). */
  private manualSource: LonLat | undefined;
  private sourceMarker: Cesium.Entity | undefined;
  /** Bumped whenever an in-flight analysis becomes irrelevant. */
  private analyzeGeneration = 0;
  /** In-flight analysis requests; the reply gate (see src/app-queue.ts). */
  private readonly pendingQueue = new PendingAnalysisQueue();
  private analyzing = false;

  // --- flood playback state ---------------------------------------------------
  private result: FloodResult | undefined;
  private primitive: InundationPrimitive | undefined;
  private particles: FlowParticles | undefined;
  private playback: Playback | undefined;
  /** Duration of the current playback (Playback keeps its copy private). */
  private playbackDuration = 0;
  private playbackSpeed: PlaybackSpeed = 4;

  /** Last observed armed states, for the toolbar/guide poll-diff. */
  private lastDrawActive = false;
  private lastPickActive = false;
  /** Last rendered pill text (null = hidden; skips identical DOM writes). */
  private lastPillText: string | null = '';

  constructor(container: HTMLElement) {
    this.viewer = new Cesium.Viewer(container, {
      baseLayer: false,
      baseLayerPicker: false,
      geocoder: false,
      animation: false,
      timeline: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      infoBox: false,
      selectionIndicator: false,
    });

    // --- UI overlay (inline styles: index.html/styles.css are not ours) -----
    this.uiRoot = document.createElement('div');
    this.uiRoot.style.position = 'absolute';
    this.uiRoot.style.inset = '0';
    this.uiRoot.style.pointerEvents = 'none';
    this.uiRoot.style.zIndex = '1';
    container.appendChild(this.uiRoot);

    const toolbar = createToolbar(
      this.uiRoot,
      {
        onDraw: () => this.startDraw(),
        onSourcePoint: () => this.startSourcePick(),
        onExample: () => this.loadExample(),
        onScene: (id) => void this.switchScene(id),
        onReset: () => this.reset(),
      },
      SCENES,
    );
    const modeButtons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>(
      'button.toolbar__btn--mode',
    ));
    if (modeButtons.length !== 2) {
      throw new Error('App: expected exactly two toolbar mode buttons');
    }
    this.modeButtons = modeButtons;

    createLegend(this.uiRoot);

    this.timeline = new Timeline(this.uiRoot, {
      onSeek: (t) => this.playback?.seek(t),
      onPlayPause: () => {
        const clock = this.playback;
        if (!clock) return;
        // play() at the very end is a no-op by design; the app owns that UX:
        // one click on 播放 after the run replays from the start.
        if (!clock.playing && this.playbackDuration > 0
          && clock.time >= this.playbackDuration - 1e-9) {
          clock.seek(0);
        }
        if (clock.playing) clock.pause();
        else clock.play();
      },
      onSpeed: (x) => {
        this.playbackSpeed = x;
        this.playback?.setSpeed(x);
      },
    });

    this.statsHost = document.createElement('div');
    this.uiRoot.appendChild(this.statsHost);

    this.statusPill = document.createElement('div');
    this.statusPill.style.position = 'absolute';
    this.statusPill.style.top = '64px';
    this.statusPill.style.left = '50%';
    this.statusPill.style.transform = 'translateX(-50%)';
    this.statusPill.style.padding = '8px 16px';
    this.statusPill.style.border = HAIRLINE;
    this.statusPill.style.borderRadius = '8px';
    this.statusPill.style.background = CHROME;
    this.statusPill.style.color = '#e2e8f0';
    this.statusPill.style.font = FONT_STACK;
    this.statusPill.style.whiteSpace = 'nowrap';
    this.statusPill.style.boxShadow = '0 4px 16px rgba(0, 0, 0, 0.35)';
    this.statusPill.style.display = 'none';
    this.uiRoot.appendChild(this.statusPill);

    this.errorCard = document.createElement('div');
    this.errorCard.style.position = 'absolute';
    this.errorCard.style.inset = '0';
    this.errorCard.style.display = 'none';
    this.errorCard.style.alignItems = 'center';
    this.errorCard.style.justifyContent = 'center';
    this.errorCard.style.pointerEvents = 'none';
    this.errorCard.style.zIndex = '10';

    const errorBox = document.createElement('div');
    errorBox.style.maxWidth = '380px';
    errorBox.style.margin = '0 24px';
    errorBox.style.padding = '18px 22px';
    errorBox.style.border = HAIRLINE;
    errorBox.style.borderRadius = '10px';
    errorBox.style.background = 'rgba(15, 23, 42, 0.94)';
    errorBox.style.boxShadow = '0 8px 28px rgba(0, 0, 0, 0.45)';
    errorBox.style.font = FONT_STACK;
    errorBox.style.color = '#e2e8f0';
    errorBox.style.pointerEvents = 'auto';

    this.errorText = document.createElement('div');
    this.errorText.style.marginBottom = '14px';
    errorBox.appendChild(this.errorText);

    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = '知道了';
    dismiss.style.font = 'inherit';
    dismiss.style.color = '#e2e8f0';
    dismiss.style.background = 'rgba(57, 135, 229, 0.3)';
    dismiss.style.border = '1px solid rgba(57, 135, 229, 0.9)';
    dismiss.style.borderRadius = '6px';
    dismiss.style.padding = '6px 18px';
    dismiss.style.cursor = 'pointer';
    dismiss.addEventListener('click', () => this.hideError());
    errorBox.appendChild(dismiss);

    this.errorCard.appendChild(errorBox);
    this.uiRoot.appendChild(this.errorCard);

    // --- draw tools (re-armed ONLY from toolbar handlers; see header) --------
    this.drawer = new PolygonDrawer(this.viewer, (ring) => {
      // Runs INSIDE finish(), before the drawer's trailing self-deactivate:
      // never (re-)activate a tool here. Start the analysis; the mode sync in
      // the rAF loop picks up the deactivation on the next frame.
      void this.analyze(ring, this.manualSource ? 'manual' : 'auto', this.manualSource);
    });
    this.picker = new SourcePointPicker(this.viewer, (p) => {
      // Same ruling: no activate() in here. Store the source, mark it, and
      // guide the user to draw the extent with the toolbar button.
      this.setManualSource(p);
    });

    // --- analysis worker (vite-native module worker) --------------------------
    this.worker = new Worker(new URL('./engine/worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (event: MessageEvent<AnalyzeResponse>) => {
      const replyGen = event.data.gen;
      if (replyGen === undefined || !this.pendingQueue.accept(replyGen)) {
        return; // reply answers a superseded/torn-down request: never apply
      }
      this.analyzing = false;
      this.applyAnalysisResponse(event.data); // the reply's OWN payload
    };
    this.worker.onerror = () => {
      if (this.pendingQueue.size === 0) return; // nothing was in flight
      this.pendingQueue.purge(); // every in-flight request died with the worker
      this.analyzing = false;
      this.showError(WORKER_FAILED);
    };

    // --- single animation loop -------------------------------------------------
    const fpsMeter = createFpsMeterIfRequested();
    let lastTime = performance.now();
    const loop = (now: number) => {
      fpsMeter?.frame(now);
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0), 0.1);
      lastTime = now;

      this.syncModes();
      this.renderStatusPill();

      const clock = this.playback;
      const result = this.result;
      if (clock && result) {
        clock.tick(dt);
        const t = clock.time;
        this.primitive?.update(result, t);
        // Particles advance with wall-clock dt scaled by the playback speed —
        // the flow pacing tracks the flood's, and pauses when the clock does.
        this.particles?.update(clock.playing ? dt * this.playbackSpeed : 0);
        this.statsPanel?.setCursor(t);
        this.timeline.setTime(t, clock.playing);
      }

      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /**
   * Switch the demo scene: full teardown of any simulation/tool state, then
   * rebuild terrain, imagery (hillshade below Esri) and the framing camera.
   * Safe to call mid-anything and back-to-back (a slow DEM load that has been
   * superseded is dropped on arrival).
   */
  async switchScene(id: string): Promise<void> {
    const scene = SCENES.find((s) => s.id === id);
    if (!scene) return;

    this.drawer.deactivate();
    this.picker.deactivate();
    this.clearSimulation();
    this.clearManualSource();
    this.hideError();
    this.scene = scene;

    let grid: DemGrid;
    try {
      grid = await loadDemGrid(resolvePublicUrl(scene.demUrl));
    } catch {
      if (this.scene === scene) this.showError(DEM_LOAD_FAILED);
      return;
    }
    if (this.scene !== scene) return; // superseded by a newer switchScene

    this.viewer.terrainProvider = createTerrainProvider(grid);
    this.viewer.imageryLayers.removeAll();
    createHillshadeLayer(this.viewer, grid); // bottom: offline fallback
    attachEsriImagery(this.viewer); // top: Esri World Imagery (+ credit)
    this.flyToRectangle(scene.camera, 2);
  }

  /** 画多边形: arm polygon drawing (clears any running simulation). */
  startDraw(): void {
    this.picker.deactivate();
    this.clearSimulation();
    this.hideError();
    this.drawer.activate();
    this.syncModes();
  }

  /** 点水源: arm the one-shot source picker (mutually exclusive with drawing). */
  startSourcePick(): void {
    this.drawer.deactivate();
    this.clearSimulation();
    this.hideError();
    this.picker.activate();
    this.syncModes();
  }

  /** 示例多边形: analyze the built-in ~2x2 km ring and frame it. */
  loadExample(): void {
    const scene = this.scene;
    if (!scene) return;
    this.drawer.deactivate();
    this.picker.deactivate();
    this.clearManualSource();
    this.hideError();
    this.flyToRectangle(paddedRectangle(scene.examplePolygon, scene.camera, 0.6), 1.5);
    void this.analyze(scene.examplePolygon, 'auto');
  }

  /** 重置: teardown to idle and re-frame the current scene. */
  reset(): void {
    this.drawer.deactivate();
    this.picker.deactivate();
    this.clearSimulation();
    this.clearManualSource();
    this.hideError();
    const scene = this.scene;
    if (scene) this.flyToRectangle(scene.camera, 2);
  }

  /**
   * Analyze `ring` on the current scene in the worker and wire the response
   * into primitive + particles + playback + panels. Errors surface verbatim
   * in the dismissible overlay. Superseded requests resolve silently.
   */
  private analyze(
    ring: LonLat[],
    mode: 'auto' | 'manual',
    manualSource?: LonLat,
  ): Promise<void> {
    const scene = this.scene;
    if (!scene) return Promise.resolve();

    this.clearSimulation();
    this.analyzing = true;

    const gen = ++this.analyzeGeneration;
    const request: AnalyzeRequest = {
      type: 'analyze',
      demUrl: resolvePublicUrl(scene.demUrl),
      ring,
      mode,
      gen, // identity echoed by the worker; gates the reply (app-queue)
      ...(mode === 'manual' && manualSource ? { manualSource } : {}),
    };
    return new Promise<void>((resolve) => {
      this.pendingQueue.push({ gen, settle: resolve });
      this.worker.postMessage(request);
    });
  }

  /** Build (or report) one analysis response; never throws. */
  private applyAnalysisResponse(response: AnalyzeResponse): void {
    if (response.type === 'error') {
      this.showError(response.message); // pinned strings, verbatim
      return;
    }
    const result = response.result;
    const { width, height } = result.grid;
    const grid: DemGrid = { ...result.grid, elevations: result.bedElevation };

    const mask = new Uint8Array(width * height);
    for (let i = 0; i < result.maskedIndices.length; i += 1) {
      mask[result.maskedIndices[i]] = 1;
    }

    this.result = result;
    this.primitive = new InundationPrimitive(this.viewer, buildRenderCells(grid, mask));
    this.particles = new FlowParticles(this.viewer);
    this.particles.setPaths(result.flowPaths);

    this.statsHost.replaceChildren();
    this.statsPanel = new StatsPanel(this.statsHost);
    this.statsPanel.setSeries(result.stats, result.durationSeconds);

    this.timeline.setDuration(result.durationSeconds);
    this.playbackDuration = result.durationSeconds;
    this.playback = new Playback({
      durationSeconds: result.durationSeconds,
      onTime: () => {}, // the rAF loop polls playback.time (T14 ruling)
    });
    this.playback.setSpeed(this.playbackSpeed);
    this.playback.play(); // 起播: ready -> playing immediately
  }

  /** Tear the current simulation down: visuals, clock, panels, pending work. */
  private clearSimulation(): void {
    // Drop any in-flight analysis and settle its promise: purging the queue
    // means late replies for these generations are rejected on arrival.
    this.analyzeGeneration += 1;
    this.analyzing = false;
    this.pendingQueue.purge();

    this.primitive?.destroy();
    this.primitive = undefined;
    this.particles?.destroy();
    this.particles = undefined;
    this.result = undefined;
    this.playback = undefined;
    this.playbackDuration = 0;
    this.statsHost.replaceChildren();
    this.statsPanel = undefined;
    this.timeline.setDuration(0);
    this.timeline.setTime(0, false);
  }

  private setManualSource(p: LonLat): void {
    this.manualSource = p;
    if (this.sourceMarker) this.viewer.entities.remove(this.sourceMarker);
    this.sourceMarker = this.viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(p[0], p[1]),
      point: {
        pixelSize: 9,
        color: Cesium.Color.fromCssColorString('#38bdf8'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
  }

  private clearManualSource(): void {
    this.manualSource = undefined;
    if (this.sourceMarker) {
      this.viewer.entities.remove(this.sourceMarker);
      this.sourceMarker = undefined;
    }
  }

  private showError(message: string): void {
    this.errorText.textContent = message;
    this.errorCard.style.display = 'flex';
  }

  private hideError(): void {
    this.errorCard.style.display = 'none';
  }

  /**
   * Poll-diff the real tool armed states onto the toolbar mode buttons. This
   * catches every self-deactivation path (commit, Esc, sub-3-vertex cancel,
   * completed pick) without the tools needing an app-facing event API.
   */
  private syncModes(): void {
    const drawActive = this.drawer.isActive();
    const pickActive = this.picker.isActive();
    if (drawActive === this.lastDrawActive && pickActive === this.lastPickActive) return;
    this.lastDrawActive = drawActive;
    this.lastPickActive = pickActive;
    this.modeButtons[0].classList.toggle('is-active', drawActive);
    this.modeButtons[1].classList.toggle('is-active', pickActive);
  }

  /** One text source for the status pill; identical texts skip the DOM write. */
  private renderStatusPill(): void {
    let text: string | null = null;
    if (this.analyzing) text = STATUS_ANALYZING;
    else if (this.drawer.isActive()) text = GUIDE_DRAWING;
    else if (this.picker.isActive()) text = GUIDE_PICKING;
    else if (this.manualSource && !this.result && !this.playback) text = GUIDE_SOURCE_SET;

    if (text === this.lastPillText) return;
    this.lastPillText = text;
    if (text === null) {
      this.statusPill.style.display = 'none';
    } else {
      this.statusPill.textContent = text;
      this.statusPill.style.display = 'block';
    }
  }

  /** Fly the camera to a degree rectangle (sync fields of camera.flyTo). */
  private flyToRectangle(
    rect: { west: number; south: number; east: number; north: number },
    durationSeconds: number,
  ): void {
    this.viewer.camera.flyTo({
      destination: Cesium.Rectangle.fromDegrees(rect.west, rect.south, rect.east, rect.north),
      duration: durationSeconds,
    });
  }
}

/**
 * Debug fps readout (Task 17): a small fixed 「帧率 N」 badge, created only
 * when the page URL's query string contains an `fps` parameter (e.g.
 * `.../?fps`) and kept after acceptance as a debugging easter egg. Counts
 * rAF frames and refreshes the number roughly twice per second; with no such
 * parameter nothing is created and the animation loop is untouched.
 */
class FpsMeter {
  private readonly el = document.createElement('div');
  /** Start of the current counting window (rAF time base). */
  private windowStartMs = performance.now();
  private frames = 0;

  constructor() {
    const s = this.el.style;
    s.position = 'fixed';
    s.top = '64px'; // just below the toolbar, mirroring the stats-panel row
    s.right = '16px';
    s.padding = '4px 10px';
    s.border = HAIRLINE;
    s.borderRadius = '6px';
    s.background = CHROME;
    s.color = '#e2e8f0';
    s.font = FONT_STACK;
    s.pointerEvents = 'none';
    s.zIndex = '5'; // above the map chrome, below the error overlay (10)
    this.el.textContent = '帧率 --';
    document.body.appendChild(this.el);
  }

  /** Count one rAF frame; refresh the readout about twice per second. */
  frame(nowMs: number): void {
    this.frames += 1;
    const elapsedMs = nowMs - this.windowStartMs;
    if (elapsedMs < 500) return;
    this.el.textContent = `帧率 ${Math.round((this.frames * 1000) / elapsedMs)}`;
    this.frames = 0;
    this.windowStartMs = nowMs;
  }
}

/** The fps overlay exists only for URLs whose query string has an `fps` param. */
function createFpsMeterIfRequested(): FpsMeter | undefined {
  return new URLSearchParams(document.location.search).has('fps')
    ? new FpsMeter()
    : undefined;
}

/** Expand a ring's bbox by `pad` (relative), clamped into the scene camera box. */
function paddedRectangle(
  ring: LonLat[],
  clamp: { west: number; south: number; east: number; north: number },
  pad: number,
): { west: number; south: number; east: number; north: number } {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const [lon, lat] of ring) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  const lonSpan = Math.max(east - west, 1e-6) * pad;
  const latSpan = Math.max(north - south, 1e-6) * pad;
  return {
    west: Math.max(west - lonSpan, clamp.west),
    east: Math.min(east + lonSpan, clamp.east),
    south: Math.max(south - latSpan, clamp.south),
    north: Math.min(north + latSpan, clamp.north),
  };
}
