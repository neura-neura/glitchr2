/*
 * Worker client for code derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: latest-job-wins promise API.
 */

import type {
  ClassicImageData,
  ClassicProcessOptions,
  ClassicWorkerRequest,
  ClassicWorkerResponse,
} from "./types";

export interface ClassicWorkerLike {
  postMessage(message: ClassicWorkerRequest, transfer?: Transferable[]): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  terminate?(): void;
}

export interface ClassicWorkerProcessConfig {
  /** Transfer the caller-owned buffer directly. Its typed array becomes detached. */
  readonly transferOwnership?: boolean;
  /** WebGL readPixels buffers are bottom-up and are normalized inside the Worker. */
  readonly sourceOrigin?: "top-left" | "bottom-left";
}

interface ActiveRequest {
  readonly id: number;
  readonly resolve: (image: ClassicImageData) => void;
  readonly reject: (error: Error) => void;
}

const abortError = (): Error => {
  const error = new Error("Superseded by a newer classic processing job.");
  error.name = "AbortError";
  return error;
};

export class ClassicWorkerClient {
  private nextId = 1;
  private active: ActiveRequest | null = null;
  private disposed = false;
  private failure: Error | null = null;

  public constructor(private readonly worker: ClassicWorkerLike) {
    worker.addEventListener("message", this.handleMessage);
    worker.addEventListener("error", this.handleWorkerError);
    worker.addEventListener("messageerror", this.handleMessageError);
  }

  public process(
    image: ClassicImageData,
    options: ClassicProcessOptions,
    config: ClassicWorkerProcessConfig = {},
  ): Promise<ClassicImageData> {
    if (this.disposed) return Promise.reject(new Error("ClassicWorkerClient has been disposed."));
    if (this.failure) return Promise.reject(this.failure);
    if (this.active) {
      try {
        this.worker.postMessage({ type: "cancel", id: this.active.id });
      } catch {
        // Reject locally even if a failed Worker no longer accepts messages.
      }
      this.active.reject(abortError());
      this.active = null;
    }

    const id = this.nextId++;
    const sourceBuffer = image.data.buffer;
    const canTransferSource = config.transferOwnership === true
      && sourceBuffer instanceof ArrayBuffer
      && image.data.byteOffset === 0
      && image.data.byteLength === sourceBuffer.byteLength;
    // Safe-by-default API; the realtime engine opts into zero-copy ownership transfer.
    const transferableData = canTransferSource ? image.data : new Uint8ClampedArray(image.data);
    const buffer = transferableData.buffer as ArrayBuffer;
    return new Promise<ClassicImageData>((resolve, reject) => {
      this.active = { id, resolve, reject };
      try {
        this.worker.postMessage(
          {
            type: "process",
            id,
            width: image.width,
            height: image.height,
            data: buffer,
            options,
            sourceOrigin: config.sourceOrigin,
          },
          [buffer],
        );
      } catch (cause) {
        this.active = null;
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    });
  }

  public cancel(): void {
    if (!this.active) return;
    try {
      this.worker.postMessage({ type: "cancel", id: this.active.id });
    } catch {
      // A crashed Worker still needs its active promise released locally.
    }
    this.active.reject(abortError());
    this.active = null;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.cancel();
    this.disposed = true;
    this.worker.removeEventListener("message", this.handleMessage);
    this.worker.removeEventListener("error", this.handleWorkerError);
    this.worker.removeEventListener("messageerror", this.handleMessageError);
    this.worker.terminate?.();
  }

  private readonly handleMessage: EventListener = (event): void => {
    const response = (event as MessageEvent<ClassicWorkerResponse>).data;
    if (!this.active || response.id !== this.active.id) return;
    const active = this.active;
    this.active = null;
    if (response.type === "error") {
      active.reject(new Error(response.message));
      return;
    }
    active.resolve({
      data: new Uint8ClampedArray(response.data),
      width: response.width,
      height: response.height,
    });
  };

  private readonly failWorker = (message: string): void => {
    if (this.disposed || this.failure) return;
    this.failure = new Error(message);
    this.failure.name = "ClassicWorkerError";
    const active = this.active;
    this.active = null;
    active?.reject(this.failure);
  };

  private readonly handleWorkerError: EventListener = (event): void => {
    const error = event as ErrorEvent;
    this.failWorker(error.message || "Classic Worker stopped unexpectedly.");
  };

  private readonly handleMessageError: EventListener = (): void => {
    this.failWorker("Classic Worker returned an unreadable message.");
  };
}

export const createClassicWorkerClient = (): ClassicWorkerClient =>
  new ClassicWorkerClient(
    new Worker(new URL("./classic.worker.ts", import.meta.url), {
      type: "module",
      name: "glitchr-classic-engine",
    }),
  );
