/*
 * Tests for code derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026.
 */

import { describe, expect, it } from "vitest";
import { installClassicWorkerScope, type ClassicWorkerScopeLike } from "./classic.worker";
import { CLASSIC_ALGORITHMS } from "./registry";
import { processImageData } from "./process";
import { ClassicWorkerClient, type ClassicWorkerLike } from "./worker-client";
import type { ClassicImageData, ClassicWorkerRequest, ClassicWorkerResponse } from "./types";

const makeFixture = (width = 9, height = 7): ClassicImageData => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      data[offset] = (x * 31 + y * 7) & 255;
      data[offset + 1] = (x * 13 + y * 43) & 255;
      data[offset + 2] = (x * 53 + y * 17) & 255;
      data[offset + 3] = (x * 29 + y * 37) & 255;
    }
  }
  return { data, width, height };
};

const flipRows = (image: ClassicImageData): ClassicImageData => {
  const data = new Uint8ClampedArray(image.data.length);
  const rowBytes = image.width * 4;
  for (let y = 0; y < image.height; y++) {
    const sourceOffset = y * rowBytes;
    const targetOffset = (image.height - 1 - y) * rowBytes;
    data.set(image.data.subarray(sourceOffset, sourceOffset + rowBytes), targetOffset);
  }
  return { data, width: image.width, height: image.height };
};

const sharedOptions = {
  threshold: 137,
  invert: false,
  serpentine: true,
  palette: [[0, 0, 0], [64, 92, 124], [210, 180, 120], [255, 255, 255]] as const,
  seed: 0xdecafbad,
  errorDiffusionStrength: 100,
  customKernel: [[0, 0, 7], [3, 5, 1]] as const,
  customKernelDivisor: 16,
  asciiCellSize: 5,
  halftoneCellSize: 4,
};

describe("classic algorithm registry", () => {
  it("contains all 30 algorithms with unique stable and legacy ids", () => {
    expect(CLASSIC_ALGORITHMS).toHaveLength(30);
    expect(new Set(CLASSIC_ALGORITHMS.map(({ id }) => id)).size).toBe(30);
    expect(new Set(CLASSIC_ALGORITHMS.map(({ legacyId }) => legacyId)).size).toBe(30);
  });

  it("resolves every legacy id through processImageData", () => {
    const image = makeFixture(3, 2);
    for (const definition of CLASSIC_ALGORITHMS) {
      const output = processImageData(image, { algorithm: definition.legacyId });
      expect(output.data).toHaveLength(image.data.length);
    }
  });
});

describe("processImageData invariants", () => {
  it("is deterministic and returns the correct RGBA size for every algorithm", () => {
    const image = makeFixture();
    for (const definition of CLASSIC_ALGORITHMS) {
      const first = processImageData(image, { ...sharedOptions, algorithm: definition.id });
      const second = processImageData(image, { ...sharedOptions, algorithm: definition.id });
      expect(first.width, definition.id).toBe(image.width);
      expect(first.height, definition.id).toBe(image.height);
      expect(first.data, definition.id).toHaveLength(image.data.length);
      expect(first.data, definition.id).toEqual(second.data);
    }
  });

  it("preserves input alpha and never mutates the source", () => {
    const image = makeFixture();
    const original = new Uint8ClampedArray(image.data);
    for (const definition of CLASSIC_ALGORITHMS) {
      const output = processImageData(image, { ...sharedOptions, algorithm: definition.id });
      for (let offset = 3; offset < output.data.length; offset += 4) {
        expect(output.data[offset], `${definition.id} alpha at ${offset}`).toBe(image.data[offset]);
      }
      expect(image.data).toEqual(original);
      expect(output.data).not.toBe(image.data);
    }
  });

  it("uses the seed to make random threshold reproducible but controllable", () => {
    const image = makeFixture(16, 16);
    const first = processImageData(image, { algorithm: "random-threshold", seed: 1 });
    const repeated = processImageData(image, { algorithm: "random-threshold", seed: 1 });
    const changed = processImageData(image, { algorithm: "random-threshold", seed: 2 });
    expect(first.data).toEqual(repeated.data);
    expect(first.data).not.toEqual(changed.data);
  });

  it("rejects malformed RGBA buffers", () => {
    expect(() => processImageData(
      { data: new Uint8ClampedArray(3), width: 1, height: 1 },
      { algorithm: "binary-threshold" },
    )).toThrow(/Expected 4 RGBA bytes/);
  });
});

describe("classic latest-job-wins Worker scope", () => {
  it("coalesces a burst and publishes only the most recent result", async () => {
    const responses: ClassicWorkerResponse[] = [];
    const scope: ClassicWorkerScopeLike = {
      onmessage: null,
      postMessage: (message) => responses.push(message),
    };
    const uninstall = installClassicWorkerScope(scope);
    const first = makeFixture(8, 8);
    const second = makeFixture(5, 4);
    const send = (request: ClassicWorkerRequest): void => {
      scope.onmessage?.({ data: request } as MessageEvent<ClassicWorkerRequest>);
    };
    send({
      type: "process",
      id: 1,
      width: first.width,
      height: first.height,
      data: new Uint8ClampedArray(first.data).buffer as ArrayBuffer,
      options: { algorithm: "floyd-steinberg" },
    });
    send({
      type: "process",
      id: 2,
      width: second.width,
      height: second.height,
      data: new Uint8ClampedArray(second.data).buffer as ArrayBuffer,
      options: { algorithm: "binary-threshold" },
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(responses).toHaveLength(1);
    expect(responses[0]?.id).toBe(2);
    expect(responses[0]?.type).toBe("result");
    if (responses[0]?.type === "result") {
      expect(new Uint8ClampedArray(responses[0].data)).toHaveLength(second.data.length);
    }
    uninstall();
  });

  it("normalizes bottom-left WebGL rows before running directional algorithms", async () => {
    const responses: ClassicWorkerResponse[] = [];
    const scope: ClassicWorkerScopeLike = {
      onmessage: null,
      postMessage: (message) => responses.push(message),
    };
    const uninstall = installClassicWorkerScope(scope);
    const topDown = makeFixture(10, 14);
    const bottomUp = flipRows(topDown);
    const options = { ...sharedOptions, algorithm: "ascii-mosaic" as const, asciiCellSize: 7 };
    scope.onmessage?.({
      data: {
        type: "process",
        id: 7,
        width: bottomUp.width,
        height: bottomUp.height,
        data: bottomUp.data.buffer as ArrayBuffer,
        options,
        sourceOrigin: "bottom-left",
      },
    } as unknown as MessageEvent<ClassicWorkerRequest>);

    await new Promise((resolve) => setTimeout(resolve, 25));
    const response = responses[0];
    expect(response?.type).toBe("result");
    if (response?.type === "result") {
      const presented = flipRows({
        data: new Uint8ClampedArray(response.data),
        width: response.width,
        height: response.height,
      });
      expect(presented.data).toEqual(processImageData(topDown, options).data);
    }
    uninstall();
  });
});

describe("ClassicWorkerClient lifecycle", () => {
  it("rejects active and future jobs after a Worker crash", async () => {
    class FailingWorker extends EventTarget implements ClassicWorkerLike {
      postMessage(_message: ClassicWorkerRequest, _transfer?: Transferable[]): void {}
    }
    const worker = new FailingWorker();
    const client = new ClassicWorkerClient(worker);
    const active = client.process(makeFixture(2, 2), { algorithm: "floyd-steinberg" });
    worker.dispatchEvent(new ErrorEvent("error", { message: "worker boom" }));
    await expect(active).rejects.toMatchObject({ name: "ClassicWorkerError", message: "worker boom" });
    await expect(client.process(makeFixture(2, 2), { algorithm: "floyd-steinberg" }))
      .rejects.toMatchObject({ name: "ClassicWorkerError" });
    client.dispose();
  });
});
