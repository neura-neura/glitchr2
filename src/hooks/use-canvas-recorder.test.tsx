import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCanvasRecorder, recordingVideoBitrate } from "@/hooks/use-canvas-recorder";
import { useAppStore } from "@/store/use-app-store";

const { createRecordingSink, listRecordingRecoveries, exportRecordingRecovery, startRecorderAudio, audioStop } = vi.hoisted(() => ({
  createRecordingSink: vi.fn(),
  listRecordingRecoveries: vi.fn(),
  exportRecordingRecovery: vi.fn(),
  startRecorderAudio: vi.fn(),
  audioStop: vi.fn(),
}));

vi.mock("@/lib/recording-sink", () => ({ createRecordingSink, listRecordingRecoveries, exportRecordingRecovery }));
vi.mock("@/lib/recorder-audio", () => ({ startRecorderAudio }));

class TestMediaRecorder {
  static instances: TestMediaRecorder[] = [];
  static isTypeSupported = vi.fn(() => true);
  static lastOptions: MediaRecorderOptions | null = null;
  state: RecordingState = "inactive";
  mimeType = "video/webm;codecs=vp8,opus";
  stream: MediaStream;
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onstop: (() => void) | null = null;
  timeslice: number | undefined;

  constructor(stream: MediaStream, options?: MediaRecorderOptions) {
    this.stream = stream;
    TestMediaRecorder.instances.push(this);
    TestMediaRecorder.lastOptions = options ?? null;
  }

  start(timeslice?: number) {
    this.state = "recording";
    this.timeslice = timeslice;
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])]) } as BlobEvent);
    this.onstop?.();
  }
}

describe("useCanvasRecorder", () => {
  let captureStream: ReturnType<typeof vi.fn>;
  let canvasRef: React.RefObject<HTMLCanvasElement | null>;
  let sink: {
    id: string;
    append: ReturnType<typeof vi.fn>;
    finish: ReturnType<typeof vi.fn>;
    preserve: ReturnType<typeof vi.fn>;
    discard: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    TestMediaRecorder.instances = [];
    TestMediaRecorder.lastOptions = null;
    vi.stubGlobal("MediaRecorder", TestMediaRecorder);
    vi.stubGlobal("MediaStream", TestMediaStream);
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    sink = {
      id: "recording-test",
      append: vi.fn().mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue({ saved: true, recovery: null }),
      preserve: vi.fn().mockResolvedValue({ id: "recording-recovery", suggestedName: "glitchr-recovered.webm", sizeBytes: 3, savedAt: 1234 }),
      discard: vi.fn().mockResolvedValue(undefined),
    };
    createRecordingSink.mockResolvedValue(sink);
    listRecordingRecoveries.mockResolvedValue([]);
    exportRecordingRecovery.mockResolvedValue(true);
    audioStop.mockResolvedValue(undefined);
    startRecorderAudio.mockResolvedValue({
      stream: new TestMediaStream([new MediaStreamTrackMock("audio") as unknown as MediaStreamTrack]),
      stop: audioStop,
    });
    useAppStore.setState({
      audio: { ...useAppStore.getState().audio, deviceId: "device-1" },
      output: { ...useAppStore.getState().output, recordAudioSource: undefined, recordSongPath: undefined, recordSongLoop: undefined, width: 1920, height: 1080, fps: 60, recordingQuality: "high", recordSystemAudio: true, recordVideoAudio: true },
      recording: false,
      statusMessage: "Ready",
    });
    captureStream = vi.fn(() => new TestMediaStream([new MediaStreamTrackMock("video") as unknown as MediaStreamTrack]));
    canvasRef = { current: Object.assign(document.createElement("canvas"), { width: 1920, height: 1080, captureStream }) };
  });

  it("captures with bounded disk-sink chunks at configured bitrate and keeps video audio disabled", async () => {
    const { result } = renderHook(() => useCanvasRecorder(canvasRef));

    let started = false;
    await act(async () => { started = await result.current.start({ videoAudio: true }); });

    expect(started).toBe(true);
    expect(captureStream).toHaveBeenCalledWith(60);
    expect(TestMediaRecorder.lastOptions?.videoBitsPerSecond).toBe(recordingVideoBitrate("high", 1920, 1080, 60));
    expect(TestMediaRecorder.lastOptions?.mimeType).toBe("video/webm;codecs=vp8,opus");
    expect(TestMediaRecorder.instances[0]?.timeslice).toBe(500);
    expect(TestMediaRecorder.instances[0]?.stream.getAudioTracks()).toHaveLength(1);
    expect(startRecorderAudio).toHaveBeenCalledWith(expect.objectContaining({ audioSource: "system", systemAudio: true, videoAudio: false, deviceId: "device-1" }), expect.any(Function));
    expect(useAppStore.getState().recording).toBe(true);

    let saved = false;
    await act(async () => { saved = await result.current.stop(); });
    expect(saved).toBe(true);
    expect(sink.append).toHaveBeenCalledOnce();
    expect(sink.finish).toHaveBeenCalledOnce();
    expect(sink.finish).toHaveBeenCalledWith(expect.stringMatching(/\.webm$/),expect.any(Number));
    expect(audioStop).toHaveBeenCalledOnce();
    expect(useAppStore.getState().recording).toBe(false);
  });

  it.each(["song", "silence"] as const)("records with the selected %s source without source-video audio", async (mode) => {
    useAppStore.setState({ output: { ...useAppStore.getState().output, recordAudioSource: mode, recordSongPath: "song.wav", recordSongLoop: false } });
    if (mode === "silence") startRecorderAudio.mockResolvedValue(null);
    const { result } = renderHook(() => useCanvasRecorder(canvasRef));
    await act(async () => { expect(await result.current.start()).toBe(true); });
    expect(startRecorderAudio).toHaveBeenCalledWith(expect.objectContaining({ audioSource: mode, systemAudio: false, videoAudio: false, songPath: "song.wav", songLoop: false }), expect.any(Function));
    expect(TestMediaRecorder.instances[0]?.stream.getAudioTracks()).toHaveLength(mode === "silence" ? 0 : 1);
    await act(async () => { await result.current.stop(); });
  });

  it("requests canvas frames on the configured cadence and stops the scheduler with the recording", async () => {
    vi.useFakeTimers();
    const requestFrame = vi.fn();
    const controlledTrack = Object.assign(new MediaStreamTrackMock("video"), { requestFrame }) as unknown as MediaStreamTrack;
    captureStream.mockImplementation(() => new TestMediaStream([controlledTrack]));
    const { result } = renderHook(() => useCanvasRecorder(canvasRef));

    try {
      await act(async () => { await result.current.start(); });
      expect(captureStream).toHaveBeenCalledWith(0);
      expect(requestFrame).toHaveBeenCalledOnce();

      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(requestFrame.mock.calls.length).toBeGreaterThanOrEqual(6);
      expect(requestFrame.mock.calls.length).toBeLessThanOrEqual(8);

      await act(async () => { await result.current.stop(); });
      const framesAfterStop = requestFrame.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(requestFrame).toHaveBeenCalledTimes(framesAfterStop);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains a recoverable clip and exposes its export action after an unexpected stop", async () => {
    const { result } = renderHook(() => useCanvasRecorder(canvasRef));
    await act(async () => { await result.current.start(); });
    const recorder = TestMediaRecorder.instances[0]!;

    await act(async () => {
      recorder.state = "inactive";
      recorder.ondataavailable?.({ data: new Blob([new Uint8Array([4, 5, 6])]) } as BlobEvent);
      recorder.onstop?.();
      await Promise.resolve();
    });

    expect(sink.preserve).toHaveBeenCalledWith(expect.stringMatching(/^glitchr-.+\.webm$/));
    expect(result.current.recoveries).toContainEqual({
      id: "recording-recovery",
      suggestedName: "glitchr-recovered.webm",
      sizeBytes: 3,
      savedAt: 1234,
    });
    expect(useAppStore.getState().statusMessage).toContain("Clip parcial retenido para recuperar");

    let exported = false;
    await act(async () => { exported = await result.current.exportRecovery("recording-recovery"); });
    expect(exported).toBe(true);
    expect(exportRecordingRecovery).toHaveBeenCalledWith("recording-recovery");
    expect(listRecordingRecoveries).toHaveBeenCalled();
  });

  it("preserves the clip when the recorder unmounts while recording", async () => {
    const { result, unmount } = renderHook(() => useCanvasRecorder(canvasRef));
    await act(async () => { await result.current.start(); });

    await act(async () => { unmount(); });

    expect(TestMediaRecorder.instances[0]?.state).toBe("inactive");
    expect(sink.preserve).toHaveBeenCalledOnce();
    expect(sink.discard).not.toHaveBeenCalled();
  });

  it("reports invalid audio setup and releases audio without creating a recorder", async () => {
    startRecorderAudio.mockRejectedValue(new Error("device unavailable"));
    const { result } = renderHook(() => useCanvasRecorder(canvasRef));

    let started = true;
    await act(async () => { started = await result.current.start(); });

    expect(started).toBe(false);
    expect(TestMediaRecorder.instances).toHaveLength(0);
    expect(canvasRef.current?.captureStream).not.toHaveBeenCalled();
    expect(sink.discard).toHaveBeenCalledOnce();
    expect(useAppStore.getState().statusMessage).toContain("device unavailable");
  });
});

class MediaStreamTrackMock {
  readonly kind: string;
  readonly id = crypto.randomUUID();
  readonly label = "mock";
  readonly enabled = true;
  readonly muted = false;
  readonly readyState = "live" as const;
  readonly onended = null;

  constructor(kind: string) { this.kind = kind; }
  stop() {}
  clone() { return new MediaStreamTrackMock(this.kind) as unknown as MediaStreamTrack; }
  getConstraints() { return {}; }
  getSettings() { return {}; }
  getCapabilities() { return {}; }
  applyConstraints() { return Promise.resolve(); }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return true; }
}

class TestMediaStream {
  readonly id = crypto.randomUUID();
  readonly active = true;
  onaddtrack = null;
  onremovetrack = null;
  onactive = null;
  oninactive = null;
  private readonly tracks: MediaStreamTrack[];

  constructor(tracks: MediaStreamTrack[] = []) { this.tracks = tracks; }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === "audio"); }
  getVideoTracks() { return this.tracks.filter((track) => track.kind === "video"); }
  addTrack(track: MediaStreamTrack) { this.tracks.push(track); }
  removeTrack(track: MediaStreamTrack) { this.tracks.splice(this.tracks.indexOf(track), 1); }
  clone() { return new TestMediaStream(this.tracks); }
  getTrackById(id: string) { return this.tracks.find((track) => track.id === id) ?? null; }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return true; }
}
