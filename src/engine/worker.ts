// src/engine/worker.ts — dedicated Web Worker shell around runAnalysis.
//
// Thin by design (plan Task 8): no testable logic lives here (vitest cannot
// host a Worker in the node environment). The app side instantiates it as
//   new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
// and posts AnalyzeRequest messages; every response is posted back with all
// TypedArray buffers of FloodResult in the transfer list, so the result is
// moved to the main thread instead of copied.
import { runAnalysis, type AnalyzeRequest, type AnalyzeResponse } from './analysis-service';

/**
 * Every ArrayBuffer backing a TypedArray in a successful FloodResult
 * (maskedIndices, arrivalSeconds, attenuation, bedElevation, the four stats
 * arrays, and each flow path). runFloodAnalysis allocates each of them
 * exactly once, so no buffer appears twice.
 */
function collectTransferables(response: AnalyzeResponse): ArrayBuffer[] {
  if (response.type !== 'result') return [];
  const { result } = response;
  return [
    result.maskedIndices.buffer as ArrayBuffer,
    result.arrivalSeconds.buffer as ArrayBuffer,
    result.attenuation.buffer as ArrayBuffer,
    result.bedElevation.buffer as ArrayBuffer,
    result.stats.timeSeconds.buffer as ArrayBuffer,
    result.stats.areaM2.buffer as ArrayBuffer,
    result.stats.volumeM3.buffer as ArrayBuffer,
    result.stats.maxDepthM.buffer as ArrayBuffer,
    ...result.flowPaths.map((path) => path.buffer as ArrayBuffer),
  ];
}

self.onmessage = (event: MessageEvent<AnalyzeRequest>): void => {
  void runAnalysis(event.data).then((response) => {
    self.postMessage(response, { transfer: collectTransferables(response) });
  });
};
