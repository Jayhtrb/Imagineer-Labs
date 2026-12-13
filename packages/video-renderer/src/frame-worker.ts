import { parentPort, workerData } from "node:worker_threads";
import type { Composition } from "@imagineer/video-core";
import { Resvg } from "@resvg/resvg-js";
import { renderFrameToSvg } from "@imagineer/video-react/server";

/**
 * Frame-render worker. The main thread sends `{ frame }` and receives the
 * rasterized RGBA pixels, letting frames render in parallel across cores.
 * The composition is transferred once via `workerData`.
 */

interface WorkerData {
  composition: Composition;
  fontFiles: string[];
}

const { composition, fontFiles } = workerData as WorkerData;

parentPort?.on("message", (message: { frame: number }) => {
  try {
    const svg = renderFrameToSvg(composition, message.frame);
    const pixels = new Resvg(svg, {
      fitTo: { mode: "width", value: composition.width },
      font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Inter" },
      imageRendering: 0,
      shapeRendering: 2,
      textRendering: 1,
    }).render().pixels;
    // Copy into a fresh ArrayBuffer: resvg's backing buffer may not be
    // transferable (e.g. backed by a pool or SharedArrayBuffer).
    const copy = new Uint8Array(pixels.byteLength);
    copy.set(pixels);
    parentPort?.postMessage({ frame: message.frame, pixels: copy }, [copy.buffer]);
  } catch (error) {
    parentPort?.postMessage({
      frame: message.frame,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
