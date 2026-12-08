// src/main.ts — application entry (Task 15; replaces the Task 1 scaffold).
//
// Creates and sizes the app container itself (DOM + inline styles — this
// entry owns no assumptions about index.html beyond hosting the module) and
// boots the App on the first configured scene. The UI stack hangs off the
// same container; Cesium static assets resolve via window.CESIUM_BASE_URL,
// which index.html sets before this module loads.
import 'cesium/Source/Widgets/widgets.css';
import { App } from './app';
import { SCENES } from './scenes';

/** Boot the demo: build the full-viewport container and start scene 1. */
export function main(): App {
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.inset = '0';
  document.body.appendChild(container);

  const app = new App(container);
  if (SCENES.length > 0) {
    void app.switchScene(SCENES[0].id);
  }
  return app;
}

main();
