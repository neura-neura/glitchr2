import type { PerformanceShortcut, PresetSlot } from "./types";

export interface KeyboardShortcutInput {
  code: string;
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

const PRESET_BY_CODE: Partial<Record<string, PresetSlot>> = {
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
  Digit6: 6,
  Digit7: 7,
  Digit8: 8,
  Numpad1: 1,
  Numpad2: 2,
  Numpad3: 3,
  Numpad4: 4,
  Numpad5: 5,
  Numpad6: 6,
  Numpad7: 7,
  Numpad8: 8,
};

export function resolvePerformanceShortcut(event: KeyboardShortcutInput): PerformanceShortcut | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;

  const preset = PRESET_BY_CODE[event.code];
  if (preset) return { type: "recall-preset", slot: preset };

  switch (event.code) {
    case "Space":
      return { type: "toggle-playback" };
    case "KeyA":
      return { type: "select-deck", deck: "a" };
    case "KeyB":
      return { type: "select-deck", deck: "b" };
    case "ArrowLeft":
      return { type: "nudge-crossfader", direction: -1 };
    case "ArrowRight":
      return { type: "nudge-crossfader", direction: 1 };
    case "KeyF":
      return { type: "toggle-output-fullscreen" };
    case "KeyM":
      return { type: "toggle-monitor" };
    case "KeyP":
      return { type: "panic-bypass" };
    case "KeyR":
      return { type: "toggle-recording" };
    default:
      return null;
  }
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === "undefined" || !(target instanceof Element)) return false;
  if (target instanceof HTMLElement && (target.isContentEditable || target.contentEditable === "true")) return true;
  if (target.closest('[data-performance-shortcuts="ignore"], textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="spinbutton"], [role="listbox"], [role="option"], [role="combobox"][aria-expanded="true"]')) {
    return true;
  }

  const input = target.closest("input");
  if (!input) return false;
  const nonTextTypes = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);
  return !nonTextTypes.has(input.type.toLowerCase());
}
