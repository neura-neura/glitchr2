import {
  MIDI_VISUAL_PARAMETERS,
  type AppliedMidiControl,
  type DecodedMidiCc,
  type MidiCcBinding,
  type MidiCcMessage,
  type MidiControlTarget,
  type MidiCurve,
  type MidiTargetSpec,
} from "./types";

export const MIDI_MAPPING_STORAGE_KEY = "glitchr-live-midi-mappings-v1";
export const MIDI_MAPPING_VERSION = 1;

export const MIDI_TARGET_SPECS: Record<MidiControlTarget, MidiTargetSpec> = {
  crossfader: { label: "Crossfader", min: 0, max: 1 },
  "visual.threshold": { label: "Umbral", min: 0, max: 1 },
  "visual.pixelSize": { label: "Tamaño de celda", min: 1, max: 32, integer: true },
  "visual.zoom": { label: "Zoom", min: 1, max: 2.5 },
  "visual.audioZoom": { label: "Zoom por audio", min: 0, max: 1.2 },
  "visual.shake": { label: "Shake", min: 0, max: 1 },
  "visual.contrast": { label: "Contraste", min: 0.3, max: 2.5 },
  "visual.brightness": { label: "Brillo", min: -0.5, max: 0.5 },
  "visual.saturation": { label: "Saturación", min: 0, max: 2 },
  "visual.rgbSplit": { label: "RGB split", min: 0, max: 1 },
  "visual.glitch": { label: "Glitch", min: 0, max: 1 },
  "visual.scanlines": { label: "Líneas de barrido", min: 0, max: 1 },
  "visual.noise": { label: "Ruido", min: 0, max: 1 },
  "visual.vignette": { label: "Viñeta", min: 0, max: 1 },
  "visual.feedback": { label: "Feedback", min: 0, max: 1 },
};

export const DEFAULT_MIDI_MAPPINGS: readonly MidiCcBinding[] = [
  { id: "default:any:1:1:crossfader", target: "crossfader", inputId: null, channel: 1, cc: 1, curve: "linear", enabled: true },
  { id: "default:any:1:2:threshold", target: "visual.threshold", inputId: null, channel: 1, cc: 2, curve: "linear", enabled: true },
  { id: "default:any:1:3:pixel-size", target: "visual.pixelSize", inputId: null, channel: 1, cc: 3, min: 1, max: 16, curve: "linear", enabled: true },
  { id: "default:any:1:4:glitch", target: "visual.glitch", inputId: null, channel: 1, cc: 4, curve: "linear", enabled: true },
  { id: "default:any:1:5:rgb-split", target: "visual.rgbSplit", inputId: null, channel: 1, cc: 5, curve: "linear", enabled: true },
  { id: "default:any:1:6:feedback", target: "visual.feedback", inputId: null, channel: 1, cc: 6, curve: "linear", enabled: true },
  { id: "default:any:1:7:zoom", target: "visual.zoom", inputId: null, channel: 1, cc: 7, min: 1, max: 2, curve: "linear", enabled: true },
  { id: "default:any:1:8:shake", target: "visual.shake", inputId: null, channel: 1, cc: 8, curve: "linear", enabled: true },
];

export const createDefaultMidiMappings = (): MidiCcBinding[] => DEFAULT_MIDI_MAPPINGS.map((binding) => ({ ...binding }));

const TARGETS = new Set<MidiControlTarget>([
  "crossfader",
  ...MIDI_VISUAL_PARAMETERS.map((parameter) => `visual.${parameter}` as const),
]);

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

interface StoredMidiMappings {
  version: number;
  mappings: MidiCcBinding[];
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function normalizeMidiValue(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return clamp(Math.trunc(value), 0, 127) / 127;
}

export function decodeMidiCc(data: ArrayLike<number>): DecodedMidiCc | null {
  if (data.length < 3) return null;
  const status = Number(data[0]) & 0xff;
  if ((status & 0xf0) !== 0xb0) return null;

  const cc = clamp(Math.trunc(Number(data[1])), 0, 127);
  const value = clamp(Math.trunc(Number(data[2])), 0, 127);
  return {
    channel: (status & 0x0f) + 1,
    cc,
    value,
    normalized: normalizeMidiValue(value),
  };
}

export function isMidiControlTarget(value: unknown): value is MidiControlTarget {
  return typeof value === "string" && TARGETS.has(value as MidiControlTarget);
}

function isMidiCurve(value: unknown): value is MidiCurve {
  return value === "linear" || value === "ease-in" || value === "ease-out";
}

function finiteOptional(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

export function isMidiCcBinding(value: unknown): value is MidiCcBinding {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<MidiCcBinding>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    isMidiControlTarget(candidate.target) &&
    (candidate.inputId === null || typeof candidate.inputId === "string") &&
    (candidate.inputName === undefined || typeof candidate.inputName === "string") &&
    Number.isInteger(candidate.channel) &&
    candidate.channel! >= 1 &&
    candidate.channel! <= 16 &&
    Number.isInteger(candidate.cc) &&
    candidate.cc! >= 0 &&
    candidate.cc! <= 127 &&
    finiteOptional(candidate.min) &&
    finiteOptional(candidate.max) &&
    (candidate.curve === undefined || isMidiCurve(candidate.curve)) &&
    (candidate.invert === undefined || typeof candidate.invert === "boolean") &&
    (candidate.enabled === undefined || typeof candidate.enabled === "boolean")
  );
}

export function createMidiBinding(
  source: Pick<MidiCcMessage, "inputId" | "inputName" | "channel" | "cc">,
  target: MidiControlTarget,
  options: Partial<Pick<MidiCcBinding, "min" | "max" | "curve" | "invert">> & { acceptAnyInput?: boolean } = {},
): MidiCcBinding {
  const inputId = options.acceptAnyInput ? null : source.inputId;
  const sourceKey = inputId ?? "any";
  return {
    id: `${sourceKey}:${source.channel}:${source.cc}:${target}`,
    target,
    inputId,
    inputName: source.inputName,
    channel: source.channel,
    cc: source.cc,
    min: options.min,
    max: options.max,
    curve: options.curve ?? "linear",
    invert: options.invert ?? false,
    enabled: true,
  };
}

export function upsertMidiBinding(
  mappings: readonly MidiCcBinding[],
  binding: MidiCcBinding,
  replaceTarget = true,
): MidiCcBinding[] {
  const filtered = mappings.filter((current) => {
    if (current.id === binding.id) return false;
    if (replaceTarget && current.target === binding.target) return false;
    return true;
  });
  return [...filtered, binding];
}

export function bindingMatchesMessage(binding: MidiCcBinding, message: MidiCcMessage): boolean {
  return (
    binding.enabled !== false &&
    (binding.inputId === null || binding.inputId === message.inputId) &&
    binding.channel === message.channel &&
    binding.cc === message.cc
  );
}

function applyCurve(value: number, curve: MidiCurve): number {
  switch (curve) {
    case "ease-in":
      return value * value;
    case "ease-out":
      return Math.sqrt(value);
    default:
      return value;
  }
}

export function mapNormalizedMidiValue(binding: MidiCcBinding, normalized: number): number {
  const spec = MIDI_TARGET_SPECS[binding.target];
  const min = binding.min ?? spec.min;
  const max = binding.max ?? spec.max;
  const directed = binding.invert ? 1 - clamp(normalized, 0, 1) : clamp(normalized, 0, 1);
  const curved = applyCurve(directed, binding.curve ?? "linear");
  const mapped = min + (max - min) * curved;
  return spec.integer ? Math.round(mapped) : mapped;
}

export function applyMidiMappings(
  mappings: readonly MidiCcBinding[],
  message: MidiCcMessage,
): AppliedMidiControl[] {
  return mappings
    .filter((binding) => bindingMatchesMessage(binding, message))
    .map((binding) => ({
      binding,
      message,
      target: binding.target,
      normalized: message.normalized,
      value: mapNormalizedMidiValue(binding, message.normalized),
    }));
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadMidiMappings(
  storageKey = MIDI_MAPPING_STORAGE_KEY,
  storage: StorageLike | null = browserStorage(),
): MidiCcBinding[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return [];
    const stored = JSON.parse(raw) as Partial<StoredMidiMappings>;
    if (stored.version !== MIDI_MAPPING_VERSION || !Array.isArray(stored.mappings)) return [];
    return stored.mappings.filter(isMidiCcBinding);
  } catch {
    return [];
  }
}

export function loadMidiMappingsOrDefaults(
  storageKey = MIDI_MAPPING_STORAGE_KEY,
  storage: StorageLike | null = browserStorage(),
): MidiCcBinding[] {
  if (!storage) return createDefaultMidiMappings();
  try {
    if (storage.getItem(storageKey) === null) return createDefaultMidiMappings();
  } catch {
    return createDefaultMidiMappings();
  }
  return loadMidiMappings(storageKey, storage);
}

export function saveMidiMappings(
  mappings: readonly MidiCcBinding[],
  storageKey = MIDI_MAPPING_STORAGE_KEY,
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    const payload: StoredMidiMappings = {
      version: MIDI_MAPPING_VERSION,
      mappings: mappings.filter(isMidiCcBinding),
    };
    storage.setItem(storageKey, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
