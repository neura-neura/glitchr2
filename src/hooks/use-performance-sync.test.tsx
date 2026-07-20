import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "@/store/use-app-store";
import { usePerformanceSync } from "./use-performance-sync";

const messages: unknown[] = [];

class FakeBroadcastChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(readonly name: string) {}

  postMessage(message: unknown) {
    messages.push(message);
  }

  close() {}
}

describe("performance window sync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    messages.length = 0;
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("broadcasts an audio frame without cloning the media library", () => {
    const { unmount } = renderHook(() => usePerformanceSync(false));
    messages.length = 0;

    act(() => {
      useAppStore.getState().setAudioMeter({ level: 0.5, rms: 0.2, low: 0.5, mid: 0, high: 0, peak: false });
      vi.advanceTimersByTime(17);
    });

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: "realtime-state", payload: { audioMeter: { level: 0.5 } } });
    expect((messages[0] as { payload: Record<string, unknown> }).payload).not.toHaveProperty("media");
    expect(Object.keys((messages[0] as { payload: Record<string, unknown> }).payload)).toEqual(["audioMeter"]);
    unmount();
  });
});
