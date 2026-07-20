import { useEffect, useRef, useState } from "react";
import { isEditableShortcutTarget, resolvePerformanceShortcut } from "./keyboard";
import type { KeyboardControlActions, PerformanceShortcut } from "./types";

export interface UsePerformanceKeyboardOptions {
  enabled?: boolean;
  crossfaderStep?: number;
  fastCrossfaderStep?: number;
  onShortcut?: (shortcut: PerformanceShortcut) => void;
}

export interface PerformanceKeyboardState {
  lastShortcut: PerformanceShortcut | null;
}

export function usePerformanceKeyboard(
  actions: KeyboardControlActions,
  options: UsePerformanceKeyboardOptions = {},
): PerformanceKeyboardState {
  const { enabled = true, crossfaderStep = 0.04, fastCrossfaderStep = 0.12, onShortcut } = options;
  const actionsRef = useRef(actions);
  const onShortcutRef = useRef(onShortcut);
  const [lastShortcut, setLastShortcut] = useState<PerformanceShortcut | null>(null);

  actionsRef.current = actions;
  onShortcutRef.current = onShortcut;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableShortcutTarget(event.target)) return;
      const shortcut = resolvePerformanceShortcut(event);
      if (!shortcut) return;

      const repeatable = shortcut.type === "nudge-crossfader";
      if (event.repeat && !repeatable) return;

      event.preventDefault();
      const current = actionsRef.current;
      switch (shortcut.type) {
        case "toggle-playback":
          current.togglePlayback();
          break;
        case "recall-preset":
          current.recallPreset(shortcut.slot);
          break;
        case "select-deck":
          current.selectDeck(shortcut.deck);
          break;
        case "nudge-crossfader":
          current.nudgeCrossfader(shortcut.direction * (event.shiftKey ? fastCrossfaderStep : crossfaderStep));
          break;
        case "toggle-output-fullscreen":
          current.toggleOutputFullscreen();
          break;
        case "toggle-monitor":
          current.toggleMonitor();
          break;
        case "panic-bypass":
          current.panicBypass();
          break;
        case "toggle-recording":
          current.toggleRecording();
          break;
      }
      setLastShortcut(shortcut);
      onShortcutRef.current?.(shortcut);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [crossfaderStep, enabled, fastCrossfaderStep]);

  return { lastShortcut };
}

