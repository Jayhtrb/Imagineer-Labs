import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { Composition } from "@imagineer/video-core";
import { RenderError } from "./errors";

/**
 * Parallel frame rasterizer. Frames are dispatched one at a time to a small
 * pool of worker threads (each holds the composition once) and yielded back in
 * order, so the ffmpeg encoder still receives a strictly sequential stream.
 */

interface Job {
  resolve: (pixels: Uint8Array) => void;
  reject: (error: Error) => void;
  promise: Promise<Uint8Array>;
}

interface FrameMessage {
  frame: number;
  pixels?: Uint8Array;
  error?: string;
}

export interface FramePool {
  /** Yields rasterized RGBA frames in order. */
  frames(totalFrames: number, signal?: AbortSignal): AsyncGenerator<Buffer, void, void>;
  close(): Promise<void>;
}

/** Heuristic pool size: leave one core for the encoder and main thread. */
export function defaultWorkerCount(): number {
  const cores = typeof availableParallelism === "function" ? availableParallelism() : 2;
  return Math.max(1, Math.min(3, cores - 1));
}

function deferred(): Job {
  let resolve!: (pixels: Uint8Array) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Uint8Array>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Frames ahead of the consumer may be rejected on failure; keep that from
  // surfacing as an unhandled rejection (the consumer still sees the error).
  void promise.catch(() => {});
  return { resolve, reject, promise };
}

export function createFramePool(
  composition: Composition,
  fontFiles: string[],
  requested: number,
): FramePool {
  const size = Math.max(1, requested);
  const workers: Worker[] = [];
  const idle: Worker[] = [];
  const pending = new Map<number, Job>();
  const waiting: number[] = [];
  let stopped = false;
  let failure: Error | null = null;
  let onAbort: (() => void) | null = null;

  const fail = (error: Error) => {
    if (!failure) failure = error;
    stopped = true;
    for (const job of pending.values()) job.reject(error);
    pending.clear();
    waiting.length = 0;
  };

  const dispatch = () => {
    while (!stopped && waiting.length > 0 && idle.length > 0) {
      const worker = idle.pop()!;
      const frame = waiting.shift()!;
      worker.postMessage({ frame });
    }
  };

  const onMessage = (worker: Worker, message: FrameMessage) => {
    idle.push(worker);
    const job = pending.get(message.frame);
    if (!job) {
      dispatch();
      return;
    }
    // The consumer deletes the job once it consumes the frame; keep it here so
    // a fast worker can't race the (ordered) consumer.
    if (message.error || !message.pixels) {
      const error = new RenderError(
        `Frame ${message.frame} failed: ${message.error ?? "no pixels returned"}`,
      );
      fail(error);
      job.reject(error);
      return;
    }
    job.resolve(message.pixels);
    dispatch();
  };

  for (let i = 0; i < size; i++) {
    const worker = new Worker(new URL("./frame-worker.ts", import.meta.url), {
      execArgv: ["--import", "tsx"],
      workerData: { composition, fontFiles },
    });
    worker.on("message", (message: FrameMessage) => onMessage(worker, message));
    worker.on("error", (error) => fail(new RenderError(`Frame worker crashed: ${error.message}`)));
    worker.on("exit", (code) => {
      if (code !== 0 && !stopped) fail(new RenderError(`Frame worker exited with code ${code}.`));
    });
    workers.push(worker);
    idle.push(worker);
  }

  const schedule = (frame: number) => {
    const job = deferred();
    pending.set(frame, job);
    waiting.push(frame);
  };

  async function* frames(totalFrames: number, signal?: AbortSignal) {
    if (signal?.aborted) throw new RenderError("Render canceled.");
    const window = Math.max(size, size * 2);
    let next = 0;
    for (let i = 0; i < Math.min(window, totalFrames); i++) schedule(next++);
    dispatch();

    onAbort = () => fail(new RenderError("Render canceled."));
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      for (let frame = 0; frame < totalFrames; frame++) {
        if (failure) throw failure;
        const job = pending.get(frame);
        if (!job) throw new RenderError("Frame scheduler lost a frame.");
        const pixels = await job.promise;
        pending.delete(frame);
        if (failure) throw failure;
        yield Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
        if (next < totalFrames) {
          schedule(next++);
          dispatch();
        }
      }
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  return {
    frames,
    close: async () => {
      stopped = true;
      for (const job of pending.values()) job.reject(new RenderError("Render canceled."));
      pending.clear();
      await Promise.all(workers.map((worker) => worker.terminate().catch(() => undefined)));
    },
  };
}
