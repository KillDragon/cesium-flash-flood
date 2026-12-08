import * as Cesium from 'cesium';

/**
 * Temporary scaffold entry — rewritten in a later task.
 * Builds an Ion-free Viewer (solid-color globe, all default widgets off).
 */
export function main(): void {
  new Cesium.Viewer(document.getElementById('cesiumContainer')!, {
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
}

main();
