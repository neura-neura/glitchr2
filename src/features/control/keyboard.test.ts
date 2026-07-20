import { describe, expect, it } from "vitest";
import { isEditableShortcutTarget, resolvePerformanceShortcut, type KeyboardShortcutInput } from "./keyboard";

const key = (code: string, overrides: Partial<KeyboardShortcutInput> = {}): KeyboardShortcutInput => ({
  code,
  key: code,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...overrides,
});

describe("performance keyboard shortcuts", () => {
  it("maps transport and deck shortcuts", () => {
    expect(resolvePerformanceShortcut(key("Space"))).toEqual({ type: "toggle-playback" });
    expect(resolvePerformanceShortcut(key("KeyA"))).toEqual({ type: "select-deck", deck: "a" });
    expect(resolvePerformanceShortcut(key("KeyB"))).toEqual({ type: "select-deck", deck: "b" });
  });

  it("keeps live shortcuts active after focusing buttons and sliders", () => {
    const button = document.createElement("button");
    const slider = document.createElement("span");
    slider.setAttribute("role", "slider");
    expect(isEditableShortcutTarget(button)).toBe(false);
    expect(isEditableShortcutTarget(slider)).toBe(false);
  });

  it("ignores text editing and an open select", () => {
    const input = document.createElement("input");
    input.type = "text";
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    const openSelect = document.createElement("button");
    openSelect.setAttribute("role", "combobox");
    openSelect.setAttribute("aria-expanded", "true");
    expect(isEditableShortcutTarget(input)).toBe(true);
    expect(isEditableShortcutTarget(editable)).toBe(true);
    expect(isEditableShortcutTarget(openSelect)).toBe(true);
  });

  it("maps all eight preset slots from the number row and numpad", () => {
    for (let slot = 1; slot <= 8; slot += 1) {
      expect(resolvePerformanceShortcut(key(`Digit${slot}`))).toEqual({ type: "recall-preset", slot });
      expect(resolvePerformanceShortcut(key(`Numpad${slot}`))).toEqual({ type: "recall-preset", slot });
    }
  });

  it("maps performance toggles and crossfader arrows", () => {
    expect(resolvePerformanceShortcut(key("ArrowLeft"))).toEqual({ type: "nudge-crossfader", direction: -1 });
    expect(resolvePerformanceShortcut(key("ArrowRight"))).toEqual({ type: "nudge-crossfader", direction: 1 });
    expect(resolvePerformanceShortcut(key("KeyF"))?.type).toBe("toggle-output-fullscreen");
    expect(resolvePerformanceShortcut(key("KeyM"))?.type).toBe("toggle-monitor");
    expect(resolvePerformanceShortcut(key("KeyP"))?.type).toBe("panic-bypass");
    expect(resolvePerformanceShortcut(key("KeyR"))?.type).toBe("toggle-recording");
  });

  it("does not capture shortcuts modified by the OS or application", () => {
    expect(resolvePerformanceShortcut(key("KeyR", { ctrlKey: true }))).toBeNull();
    expect(resolvePerformanceShortcut(key("KeyF", { metaKey: true }))).toBeNull();
    expect(resolvePerformanceShortcut(key("Digit1", { altKey: true }))).toBeNull();
  });
});
