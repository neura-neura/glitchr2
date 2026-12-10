import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubtitleOverlayEditor } from "@/components/subtitles/subtitle-overlay-editor";
import { SubtitleTimelineDock } from "@/components/subtitles/subtitle-timeline";
import { useAppStore } from "@/store/use-app-store";

const originalCaptureDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "setPointerCapture");

const firePointer = (target: Element, type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: 7 });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  fireEvent(target, event);
};

function seedCue() {
  const store = useAppStore.getState();
  store.patchSubtitleSettings({ enabled: true, duration: 30, cues: [] });
  return store.addSubtitleCue({ text: "Hola", start: 2, end: 5, x: 0.5, y: 0.5, fontSize: 5 });
}

describe("subtitle editing controls", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: vi.fn() });
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    useAppStore.getState().patchSubtitleSettings({ enabled: false, duration: 30, cues: [] });
    useAppStore.getState().selectSubtitleCue(null);
    useAppStore.getState().seekSubtitle(0);
    useAppStore.getState().setSubtitlePlaying(false);
  });

  afterEach(() => {
    cleanup();
    if (originalCaptureDescriptor) Object.defineProperty(HTMLElement.prototype, "setPointerCapture", originalCaptureDescriptor);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).setPointerCapture;
    vi.restoreAllMocks();
  });

  it("moves a timeline cue by dragging while preserving its duration", () => {
    const id = seedCue();
    render(<SubtitleTimelineDock />);
    const moveHandle = screen.getByRole("button", { name: /Mover subtítulo Hola/ });

    firePointer(moveHandle, "pointerdown", 100, 20);
    firePointer(moveHandle, "pointermove", 128, 20);
    firePointer(moveHandle, "pointerup", 128, 20);

    const cue = useAppStore.getState().subtitleSettings.cues.find((item) => item.id === id);
    expect(cue?.start).toBeCloseTo(4, 1);
    expect(cue?.end).toBeCloseTo(7, 1);

    const startHandle = screen.getByRole("button", { name: /Cambiar inicio/ });
    firePointer(startHandle, "pointerdown", 200, 20);
    firePointer(startHandle, "pointermove", 214, 20);
    firePointer(startHandle, "pointerup", 214, 20);
    const endHandle = screen.getByRole("button", { name: /Cambiar final/ });
    firePointer(endHandle, "pointerdown", 200, 20);
    firePointer(endHandle, "pointermove", 214, 20);
    firePointer(endHandle, "pointerup", 214, 20);

    const resizedCue = useAppStore.getState().subtitleSettings.cues.find((item) => item.id === id);
    expect(resizedCue?.start).toBeCloseTo(5, 1);
    expect(resizedCue?.end).toBeCloseTo(8, 1);
  });

  it("moves and resizes the selected cue directly over the preview frame", () => {
    const id = seedCue();
    const { container } = render(<SubtitleOverlayEditor />);
    const guide = screen.getByRole("group", { name: "Mover y redimensionar subtítulo: Hola" });
    const overlay = container.querySelector(".subtitle-overlay-root");
    expect(overlay).not.toBeNull();
    vi.spyOn(overlay as HTMLElement, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);

    firePointer(guide, "pointerdown", 400, 200);
    firePointer(guide, "pointermove", 500, 250);
    firePointer(guide, "pointerup", 500, 250);
    expect(useAppStore.getState().subtitleSettings.cues.find((cue) => cue.id === id)).toMatchObject({ x: 0.6, y: 0.6 });

    const resizeHandle = screen.getByRole("button", { name: /Cambiar tamaño del texto/ });
    firePointer(resizeHandle, "pointerdown", 500, 250);
    firePointer(guide, "pointermove", 500, 300);
    firePointer(guide, "pointerup", 500, 300);
    expect(useAppStore.getState().subtitleSettings.cues.find((cue) => cue.id === id)?.fontSize).toBeCloseTo(15, 1);
  });

  it("edits multiline text and exposes font and transition choices", async () => {
    const id = seedCue();
    render(<SubtitleTimelineDock />);
    fireEvent.change(screen.getByRole("textbox", { name: "Texto del subtítulo" }), { target: { value: "Primera línea\nSegunda línea" } });

    const font = screen.getByRole("combobox", { name: "Fuente del subtítulo" });
    fireEvent.keyDown(font, { key: "Enter" });
    const fontOption = await screen.findByRole("option", { name: "Georgia" });
    fireEvent.click(fontOption);

    const transition = screen.getByRole("combobox", { name: "Transición del subtítulo" });
    fireEvent.keyDown(transition, { key: "Enter" });
    const transitionOption = await screen.findByRole("option", { name: "Fundido" });
    fireEvent.click(transitionOption);

    await waitFor(() => {
      expect(useAppStore.getState().subtitleSettings.cues.find((cue) => cue.id === id)).toMatchObject({
        text: "Primera línea\nSegunda línea",
        fontFamily: "Georgia",
        transition: "fade",
      });
    });
  });
});
