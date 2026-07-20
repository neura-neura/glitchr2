import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BYPASS_VISUAL } from "@/lib/constants";
import { useAppStore } from "./use-app-store";

describe("project persistence", () => {
  let setItem: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    setItem = vi.spyOn(Storage.prototype, "setItem");
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    setItem.mockRestore();
  });

  it("ignores transient meters and debounces durable control changes", () => {
    const originalVisual = useAppStore.getState().visual;
    useAppStore.getState().setAudioMeter({ level: 0.8, rms: 0.4, low: 0.8, mid: 0, high: 0, peak: true });
    useAppStore.getState().setStatus("Transient status");
    vi.advanceTimersByTime(1_000);
    expect(setItem).not.toHaveBeenCalled();

    useAppStore.getState().patchVisual({ glitch: 0.4 });
    useAppStore.getState().patchVisual({ glitch: 0.7 });
    vi.advanceTimersByTime(219);
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(setItem).toHaveBeenCalledTimes(1);

    useAppStore.setState({ visual: originalVisual });
  });

  it("panic produces a neutral visual pipeline and hides the overlay", () => {
    const originalVisual = useAppStore.getState().visual;
    const originalOverlay = useAppStore.getState().overlay;
    useAppStore.setState({
      visual: { ...originalVisual, classicAlgorithm: "floyd-steinberg", glitch: 1, audioZoom: 1 },
      overlay: { ...originalOverlay, enabled: true, mediaPath: "mask.png" },
    });

    useAppStore.getState().panicBypass();
    expect(useAppStore.getState().visual).toEqual(BYPASS_VISUAL);
    expect(useAppStore.getState().overlay.enabled).toBe(false);

    useAppStore.setState({ visual: originalVisual, overlay: originalOverlay });
  });
});
