import type { DeckId } from "@/types";

export type PresetSlot = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export const MIDI_VISUAL_PARAMETERS = [
  "threshold",
  "pixelSize",
  "zoom",
  "audioZoom",
  "shake",
  "contrast",
  "brightness",
  "saturation",
  "rgbSplit",
  "glitch",
  "scanlines",
  "noise",
  "vignette",
  "feedback",
] as const;

export type MidiVisualParameter = (typeof MIDI_VISUAL_PARAMETERS)[number];
export type MidiControlTarget = "crossfader" | `visual.${MidiVisualParameter}`;
export type MidiCurve = "linear" | "ease-in" | "ease-out";

export interface MidiTargetSpec {
  label: string;
  min: number;
  max: number;
  integer?: boolean;
}

export interface MidiCcBinding {
  id: string;
  target: MidiControlTarget;
  /** Exact Web MIDI input ID. `null` accepts this CC from any device. */
  inputId: string | null;
  inputName?: string;
  /** MIDI channels are exposed as the musician-facing range 1..16. */
  channel: number;
  cc: number;
  min?: number;
  max?: number;
  curve?: MidiCurve;
  invert?: boolean;
  enabled?: boolean;
}

export interface DecodedMidiCc {
  channel: number;
  cc: number;
  value: number;
  normalized: number;
}

export interface MidiCcMessage extends DecodedMidiCc {
  inputId: string;
  inputName?: string;
  receivedAt: number;
}

export interface AppliedMidiControl {
  binding: MidiCcBinding;
  message: MidiCcMessage;
  target: MidiControlTarget;
  normalized: number;
  value: number;
}

export interface MidiInputDescriptor {
  id: string;
  name: string;
  manufacturer?: string;
  state?: string;
  connection?: string;
}

export type MidiAvailability = "unsupported" | "idle" | "requesting" | "ready" | "error";

export interface MidiLearnOptions {
  min?: number;
  max?: number;
  curve?: MidiCurve;
  invert?: boolean;
  acceptAnyInput?: boolean;
}

export interface MidiLearnRequest extends MidiLearnOptions {
  target: MidiControlTarget;
}

export interface KeyboardControlActions {
  /** Toggle the currently selected deck, or both decks if the host uses linked transport. */
  togglePlayback: () => void;
  recallPreset: (slot: PresetSlot) => void;
  selectDeck: (deck: DeckId) => void;
  nudgeCrossfader: (delta: number) => void;
  toggleOutputFullscreen: () => void;
  toggleMonitor: () => void;
  panicBypass: () => void;
  toggleRecording: () => void;
}

export interface PerformanceControlActions extends KeyboardControlActions {
  setCrossfader?: (value: number) => void;
  setVisualParameter?: (parameter: MidiVisualParameter, value: number) => void;
}

export type PerformanceShortcut =
  | { type: "toggle-playback" }
  | { type: "recall-preset"; slot: PresetSlot }
  | { type: "select-deck"; deck: DeckId }
  | { type: "nudge-crossfader"; direction: -1 | 1 }
  | { type: "toggle-output-fullscreen" }
  | { type: "toggle-monitor" }
  | { type: "panic-bypass" }
  | { type: "toggle-recording" };

