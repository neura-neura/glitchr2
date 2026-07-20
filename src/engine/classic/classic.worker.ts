/*
 * Worker facade for code derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: latest-job-wins scheduling and transferable buffers.
 */

import { processImageData } from "./process";
import type {
  ClassicWorkerProcessRequest,
  ClassicWorkerRequest,
  ClassicWorkerResponse,
} from "./types";

export interface ClassicWorkerScopeLike {
  onmessage: ((event: MessageEvent<ClassicWorkerRequest>) => void) | null;
  postMessage(message: ClassicWorkerResponse, transfer?: Transferable[]): void;
}

interface PendingJob {
  readonly request: ClassicWorkerProcessRequest;
  readonly token: number;
}

const yieldToMessageLoop = (): Promise<void> =>
  new Promise((resolve) => globalThis.setTimeout(resolve, 0));

const flipRgbaRowsInPlace = (data: Uint8ClampedArray, width: number, height: number): void => {
  const rowBytes = width * 4;
  if (data.length !== rowBytes * height || height < 2) return;
  const temporary = new Uint8ClampedArray(rowBytes);
  for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
    const topOffset = top * rowBytes;
    const bottomOffset = bottom * rowBytes;
    temporary.set(data.subarray(topOffset, topOffset + rowBytes));
    data.copyWithin(topOffset, bottomOffset, bottomOffset + rowBytes);
    data.set(temporary, bottomOffset);
  }
};

/**
 * Installs a latest-job-wins processor on a Worker-like scope.
 *
 * Synchronous pixel loops cannot be pre-empted mid-loop. Instead, bursts are coalesced before
 * work starts and the event loop is yielded once after processing; if a newer message arrived,
 * the obsolete result is discarded rather than presented.
 */
export const installClassicWorkerScope = (scope: ClassicWorkerScopeLike): (() => void) => {
  let pending: PendingJob | null = null;
  let running = false;
  let latestToken = 0;
  let disposed = false;

  const drain = async (): Promise<void> => {
    if (running || disposed) return;
    running = true;
    await yieldToMessageLoop();
    while (pending && !disposed) {
      const job = pending;
      pending = null;
      const startedAt = globalThis.performance?.now() ?? Date.now();
      let response: ClassicWorkerResponse;
      let transfer: Transferable[] | undefined;
      try {
        const input = new Uint8ClampedArray(job.request.data);
        const bottomUp = job.request.sourceOrigin === "bottom-left";
        if (bottomUp) flipRgbaRowsInPlace(input, job.request.width, job.request.height);
        const result = processImageData(
          { data: input, width: job.request.width, height: job.request.height },
          job.request.options,
        );
        if (bottomUp) flipRgbaRowsInPlace(result.data, result.width, result.height);
        const data = result.data.buffer as ArrayBuffer;
        response = {
          type: "result",
          id: job.request.id,
          width: result.width,
          height: result.height,
          data,
          durationMs: (globalThis.performance?.now() ?? Date.now()) - startedAt,
        };
        transfer = [data];
      } catch (error) {
        response = {
          type: "error",
          id: job.request.id,
          message: error instanceof Error ? error.message : "Classic processing failed.",
        };
      }

      // Let queued message events update latestToken before deciding whether to publish.
      await yieldToMessageLoop();
      if (!disposed && job.token === latestToken) scope.postMessage(response, transfer);
    }
    running = false;
    if (pending && !disposed) void drain();
  };

  scope.onmessage = (event): void => {
    const request = event.data;
    latestToken++;
    if (request.type === "cancel") {
      if (!request.id || pending?.request.id === request.id) pending = null;
      return;
    }
    pending = { request, token: latestToken };
    void drain();
  };

  return () => {
    disposed = true;
    latestToken++;
    pending = null;
    scope.onmessage = null;
  };
};

const candidateScope = globalThis as typeof globalThis & {
  readonly document?: unknown;
  readonly importScripts?: unknown;
  onmessage?: ((event: MessageEvent<ClassicWorkerRequest>) => void) | null;
  postMessage?: (message: ClassicWorkerResponse, transfer?: Transferable[]) => void;
};

if (
  typeof candidateScope.document === "undefined"
  && typeof candidateScope.importScripts === "function"
  && typeof candidateScope.postMessage === "function"
) {
  installClassicWorkerScope(candidateScope as ClassicWorkerScopeLike);
}
