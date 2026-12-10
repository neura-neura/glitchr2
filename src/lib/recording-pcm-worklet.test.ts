import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

interface Processor {
  count: number;
  debt: number;
  dropped: number;
  port: { onmessage: (event: { data: unknown }) => void };
  process: (inputs: unknown[], outputs: Float32Array[][]) => boolean;
}

function processor() {
  let Constructor: new () => Processor;
  runInNewContext(readFileSync("public/recording-pcm-worklet.js", "utf8"), {
    sampleRate: 48_000, Int16Array, Float32Array,
    AudioWorkletProcessor: class { port = { postMessage() {} }; },
    registerProcessor: (_name: string, constructor: typeof Constructor) => { Constructor = constructor; },
  });
  return new Constructor!();
}

function queue(p: Processor, frames: number, value = 16_384) {
  const samples = new Int16Array(frames * 2);
  for (let f = 0; f < frames; f++) { samples[f * 2] = value; samples[f * 2 + 1] = -value; }
  p.port.onmessage({ data: { samples, channels: 2, sampleRate: 48_000 } });
}

function render(p: Processor, frames: number) {
  const output = [new Float32Array(frames), new Float32Array(frames)];
  p.process([], [output]);
  return output;
}

describe("recording audio thread", () => {
  it("buffers startup delivery jitter and preserves stereo samples at original speed", () => {
    const p = processor();
    queue(p, 960);
    expect(render(p, 128)[0].every((v) => v === 0)).toBe(true);
    expect(p.count).toBe(960);
    queue(p, 8640);
    const [left, right] = render(p, 128);
    expect([...left]).toEqual(Array(128).fill(0.5));
    expect([...right]).toEqual(Array(128).fill(-0.5));
    expect(p.count).toBe(9600 - 128);
  });

  it("continues uninterrupted through 150 ms without packet delivery", () => {
    const p = processor();
    queue(p, 9600);
    for (let i = 0; i < 56; i++) expect(render(p, 128)[0].every((v) => v === 0.5)).toBe(true);
    queue(p, 7200);
    expect(render(p, 128)[0].every((v) => v === 0.5)).toBe(true);
    expect(p.debt).toBe(0);
  });

  it("discards late samples after a true underrun instead of slowing playback", () => {
    const p = processor();
    queue(p, 9600);
    render(p, 9600);
    expect(render(p, 480)[0].every((v) => v === 0)).toBe(true);
    queue(p, 480, 8192);
    queue(p, 128, 24576);
    expect(render(p, 128)[0].every((v) => v === 0.75)).toBe(true);
    expect(p.dropped).toBe(480);
    expect(p.debt).toBe(0);
  });

  it("bounds queued audio and gives each recording its own clean buffer", () => {
    const p = processor();
    queue(p, 144000);
    expect(p.count).toBe(96000);
    expect(p.dropped).toBe(48000);
    const next = processor();
    expect(next.count).toBe(0);
    expect(next.debt).toBe(0);
  });
});
