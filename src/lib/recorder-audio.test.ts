import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recorderAudioTestReset,
  registerRecorderVideo,
  setRecorderCrossfader,
  setRecorderTrackGains,
  startRecorderAudio,
} from "@/lib/recorder-audio";

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

class TestAudioNode {
  connections: TestAudioNode[] = [];
  disconnect = vi.fn(() => { this.connections = []; });
  connect = vi.fn((destination: TestAudioNode) => { this.connections.push(destination); return destination; });
}

class TestWorkletNode extends TestAudioNode {
  static instance: TestWorkletNode;
  port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null };
  constructor() { super(); TestWorkletNode.instance = this; }
}

class TestAudioContext {
  static instance: TestAudioContext;
  audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) };
  sampleRate = 48_000;
  currentTime = 1;
  state: AudioContextState = "suspended";
  destination = new TestAudioNode();
  destinationStream = { getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream;
  destinationNode = Object.assign(new TestAudioNode(), { stream: this.destinationStream });
  processor: TestAudioNode & { onaudioprocess: ((event: AudioProcessingEvent) => void) | null } | null = null;
  gains: Array<TestAudioNode & { gain: AudioParam }> = [];
  mediaSources = 0;

  constructor(options: AudioContextOptions) { this.sampleRate = options.sampleRate ?? 48_000; TestAudioContext.instance = this; }
  createMediaStreamDestination() { return this.destinationNode; }
  createScriptProcessor() {
    this.processor = Object.assign(new TestAudioNode(), { onaudioprocess: null });
    return this.processor as unknown as ScriptProcessorNode;
  }
  createGain() {
    const gain = Object.assign(new TestAudioNode(), { gain: { value: 1, setTargetAtTime: vi.fn() } as unknown as AudioParam });
    this.gains.push(gain);
    return gain as unknown as GainNode;
  }
  createMediaElementSource() { this.mediaSources += 1; return new TestAudioNode() as unknown as MediaElementAudioSourceNode; }
  resume = vi.fn(async () => { this.state = "running"; });
  suspend = vi.fn(async () => { this.state = "suspended"; });
  close = vi.fn(async () => { this.state = "closed"; });
}

function float32Packet(left: number, right: number, frames: number) {
  const bytes = new Uint8Array(frames * 4);
  const view = new DataView(bytes.buffer);
  for (let frame = 0; frame < frames; frame += 1) {
    view.setInt16(frame * 4, left, true);
    view.setInt16(frame * 4 + 2, right, true);
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

describe("recorder audio bridge", () => {
  let pcmListener: ((event: { payload: { sampleRate: number; channels: number; pcm16Base64: string; capturedAtMs: number } }) => void) | null;
  let recordingErrorListener: ((event: { payload: { message: string } }) => void) | null;

  beforeEach(() => {
    vi.stubGlobal("AudioContext", TestAudioContext);
    vi.stubGlobal("AudioWorkletNode", TestWorkletNode);
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    pcmListener = null;
    recordingErrorListener = null;
    listen.mockImplementation(async (event: string, callback: unknown) => {
      if (event === "audio://pcm") pcmListener = callback as typeof pcmListener;
      if (event === "audio://recording-error") recordingErrorListener = callback as typeof recordingErrorListener;
      return vi.fn();
    });
    invoke.mockResolvedValue(undefined);
  });

  afterEach(() => {
    recorderAudioTestReset();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("converts native PCM packets into stereo audio for the recording track", async () => {
    const audio = await startRecorderAudio({ systemAudio: true, videoAudio: false, deviceId: "device-1" });
    expect(audio?.stream).toBe(TestAudioContext.instance.destinationStream);
    expect(listen).toHaveBeenCalledWith("audio://pcm", expect.any(Function));
    expect(invoke).toHaveBeenCalledWith("start_audio_recording", { deviceId: "device-1" });

    pcmListener?.({ payload: { sampleRate: 48_000, channels: 2, pcm16Base64: float32Packet(16_384, -16_384, 1_024), capturedAtMs: 100 } });
    const [message, transfer] = TestWorkletNode.instance.port.postMessage.mock.calls[0];
    expect(message.samples[0] / 32768).toBeCloseTo(0.5, 2);
    expect(message.samples[1] / 32768).toBeCloseTo(-0.5, 2);
    expect(message.samples).toHaveLength(2048);
    expect(transfer).toEqual([message.samples.buffer]);
    expect(TestAudioContext.instance.audioWorklet.addModule).toHaveBeenCalledWith("/recording-pcm-worklet.js");
    await audio?.stop();
    expect(invoke).toHaveBeenLastCalledWith("stop_audio_recording");
  });

  it("surfaces a WASAPI capture failure while the recorder is active", async () => {
    const onError = vi.fn();
    const audio = await startRecorderAudio({ systemAudio: true, videoAudio: false, deviceId: null }, onError);

    recordingErrorListener?.({ payload: { message: "WASAPI recording was interrupted: device removed" } });
    expect(onError).toHaveBeenCalledWith("WASAPI recording was interrupted: device removed");

    await audio?.stop();
  });

  it("creates an independent audio-thread queue for each recording", async () => {
    const first = await startRecorderAudio({ systemAudio: true, videoAudio: false, deviceId: null });
    const oldNode = TestWorkletNode.instance;
    await first?.stop();
    expect(oldNode.port.close).toHaveBeenCalledOnce();
    const second = await startRecorderAudio({ systemAudio: true, videoAudio: false, deviceId: null });
    expect(TestWorkletNode.instance).not.toBe(oldNode);
    expect(TestAudioContext.instance.audioWorklet.addModule).toHaveBeenCalledOnce();
    await second?.stop();
  });

  it("fails clearly instead of falling back to main-thread audio processing", async () => {
    vi.stubGlobal("AudioWorkletNode", undefined);
    await expect(startRecorderAudio({ systemAudio: true, videoAudio: false, deviceId: null })).rejects.toThrow("AudioWorklet");
    expect(invoke).not.toHaveBeenCalledWith("start_audio_recording", expect.anything());
  });

  it("keeps arbitrary tracks silent even when legacy video audio is requested", async () => {
    const video = Object.assign(document.createElement("video"), { muted: false });
    registerRecorderVideo("track-c", video);
    setRecorderTrackGains({ "track-c": 0.4 });
    const audio = await startRecorderAudio({ systemAudio: false, videoAudio: true, deviceId: null });
    expect(audio).toBeNull();
    expect(video.muted).toBe(true);
    setRecorderTrackGains({ "track-c": 0.1 });
    expect(video.muted).toBe(true);
    registerRecorderVideo("track-c", null);
    expect(video.muted).toBe(true);
    await audio?.stop();
  });

  it("selects silence even when the legacy system-audio flag is true", async () => {
    const audio = await startRecorderAudio({ audioSource: "silence", systemAudio: true, videoAudio: true, deviceId: null });
    expect(audio).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("requires a song instead of silently substituting system audio", async () => {
    await expect(startRecorderAudio({ audioSource: "song", systemAudio: true, videoAudio: false, deviceId: null })).rejects.toThrow("Carga una canción");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("routes only the loaded song to the recorder and releases it on stop", async () => {
    const song = document.createElement("audio");
    song.play = vi.fn().mockResolvedValue(undefined);
    song.pause = vi.fn();
    song.load = vi.fn();
    vi.stubGlobal("Audio", class { constructor() { return song; } });
    const video = document.createElement("video");
    registerRecorderVideo("a", video);
    const audio = await startRecorderAudio({ audioSource: "song", songPath: "blob:test-song", songLoop: false, systemAudio: true, videoAudio: true, deviceId: null });
    expect(audio?.stream).toBe(TestAudioContext.instance.destinationStream);
    expect(TestAudioContext.instance.mediaSources).toBe(1);
    expect(song.loop).toBe(false);
    expect(song.src).toBe("blob:test-song");
    expect(song.play).toHaveBeenCalledOnce();
    expect(video.muted).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    await audio?.stop();
    await audio?.stop();
    expect(song.pause).toHaveBeenCalledOnce();
    expect(TestAudioContext.instance.close).toHaveBeenCalledOnce();
  });

  it("records system audio without connecting or unmuting source clips", async () => {
    const videoA = Object.assign(document.createElement("video"), { muted: true });
    const videoB = Object.assign(document.createElement("video"), { muted: true });
    registerRecorderVideo("a", videoA);
    registerRecorderVideo("b", videoB);
    setRecorderCrossfader(0.75);

    const audio = await startRecorderAudio({ systemAudio: true, videoAudio: true, deviceId: null });
    expect(TestAudioContext.instance.mediaSources).toBe(0);
    expect(videoA.muted).toBe(true);
    expect(videoB.muted).toBe(true);

    await audio?.stop();
    expect(videoA.muted).toBe(true);
    expect(videoB.muted).toBe(true);
  });
});
