import { useCallback } from "react";
import type { AppliedMidiControl, MidiVisualParameter, PerformanceControlActions } from "./types";
import { useMidiControls, type MidiControlsState, type UseMidiControlsOptions } from "./use-midi-controls";
import {
  usePerformanceKeyboard,
  type PerformanceKeyboardState,
  type UsePerformanceKeyboardOptions,
} from "./use-performance-keyboard";

export interface UsePerformanceControlsOptions {
  actions: PerformanceControlActions;
  keyboard?: UsePerformanceKeyboardOptions & { enabled?: boolean };
  midi?: Omit<UseMidiControlsOptions, "onControl"> & {
    onControl?: (control: AppliedMidiControl) => void;
  };
}

export interface PerformanceControlsState {
  keyboard: PerformanceKeyboardState;
  midi: MidiControlsState;
}

export function usePerformanceControls({
  actions,
  keyboard: keyboardOptions,
  midi: midiOptions,
}: UsePerformanceControlsOptions): PerformanceControlsState {
  const keyboard = usePerformanceKeyboard(actions, keyboardOptions);
  const onExternalMidiControl = midiOptions?.onControl;

  const onMidiControl = useCallback(
    (control: AppliedMidiControl) => {
      if (control.target === "crossfader") {
        actions.setCrossfader?.(control.value);
      } else {
        const parameter = control.target.slice("visual.".length) as MidiVisualParameter;
        actions.setVisualParameter?.(parameter, control.value);
      }
      onExternalMidiControl?.(control);
    },
    [actions, onExternalMidiControl],
  );

  const midi = useMidiControls({ ...midiOptions, onControl: onMidiControl });
  return { keyboard, midi };
}

