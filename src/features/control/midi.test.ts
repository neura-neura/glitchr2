import { describe, expect, it } from "vitest";
import {
  applyMidiMappings,
  createMidiBinding,
  createDefaultMidiMappings,
  decodeMidiCc,
  loadMidiMappings,
  loadMidiMappingsOrDefaults,
  mapNormalizedMidiValue,
  normalizeMidiValue,
  saveMidiMappings,
  upsertMidiBinding,
} from "./midi";
import type { MidiCcBinding, MidiCcMessage } from "./types";

const message: MidiCcMessage = {
  inputId: "controller-1",
  inputName: "Test controller",
  channel: 1,
  cc: 7,
  value: 64,
  normalized: 64 / 127,
  receivedAt: 10,
};

describe("MIDI normalization", () => {
  it("normalizes MIDI bytes and clamps invalid ranges", () => {
    expect(normalizeMidiValue(0)).toBe(0);
    expect(normalizeMidiValue(127)).toBe(1);
    expect(normalizeMidiValue(64)).toBeCloseTo(64 / 127);
    expect(normalizeMidiValue(-20)).toBe(0);
    expect(normalizeMidiValue(300)).toBe(1);
    expect(normalizeMidiValue(Number.NaN)).toBe(0);
  });

  it("decodes only Control Change messages and exposes channels as 1..16", () => {
    expect(decodeMidiCc(new Uint8Array([0xb0, 12, 127]))).toEqual({
      channel: 1,
      cc: 12,
      value: 127,
      normalized: 1,
    });
    expect(decodeMidiCc(new Uint8Array([0xbf, 2, 0]))?.channel).toBe(16);
    expect(decodeMidiCc(new Uint8Array([0x90, 60, 100]))).toBeNull();
    expect(decodeMidiCc(new Uint8Array([0xb0, 1]))).toBeNull();
  });
});

describe("MIDI mappings", () => {
  it("maps controller values into target ranges", () => {
    const crossfader = createMidiBinding(message, "crossfader");
    expect(mapNormalizedMidiValue(crossfader, 0)).toBe(0);
    expect(mapNormalizedMidiValue(crossfader, 1)).toBe(1);

    const pixelSize = createMidiBinding(message, "visual.pixelSize", { min: 2, max: 10 });
    expect(mapNormalizedMidiValue(pixelSize, 0.5)).toBe(6);

    const inverted = createMidiBinding(message, "visual.brightness", { invert: true });
    expect(mapNormalizedMidiValue(inverted, 0)).toBe(0.5);
    expect(mapNormalizedMidiValue(inverted, 1)).toBe(-0.5);
  });

  it("matches device, channel and CC while allowing device wildcards", () => {
    const exact = createMidiBinding(message, "crossfader");
    const wildcard = createMidiBinding(message, "visual.glitch", { acceptAnyInput: true });
    expect(applyMidiMappings([exact, wildcard], message).map((item) => item.target)).toEqual([
      "crossfader",
      "visual.glitch",
    ]);

    expect(applyMidiMappings([exact], { ...message, inputId: "other" })).toHaveLength(0);
    expect(applyMidiMappings([wildcard], { ...message, inputId: "other" })).toHaveLength(1);
  });

  it("replaces an existing mapping for the learned target", () => {
    const first = createMidiBinding(message, "crossfader");
    const second = createMidiBinding({ ...message, cc: 8 }, "crossfader");
    const result = upsertMidiBinding([first], second);
    expect(result).toEqual([second]);
  });
});

describe("MIDI mapping persistence", () => {
  it("provides a useful CC1-CC8 map only for a fresh profile", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    expect(loadMidiMappingsOrDefaults("test", storage)).toEqual(createDefaultMidiMappings());
    expect(loadMidiMappingsOrDefaults("test", storage).map((binding) => binding.cc)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    expect(saveMidiMappings([], "test", storage)).toBe(true);
    expect(loadMidiMappingsOrDefaults("test", storage)).toEqual([]);
  });

  it("round-trips valid mappings and discards malformed entries", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const binding = createMidiBinding(message, "visual.contrast");
    expect(saveMidiMappings([binding], "test", storage)).toBe(true);
    expect(loadMidiMappings("test", storage)).toEqual([binding]);

    const malformed = { ...binding, channel: 20 } as MidiCcBinding;
    values.set("test", JSON.stringify({ version: 1, mappings: [binding, malformed, null] }));
    expect(loadMidiMappings("test", storage)).toEqual([binding]);
  });

  it("fails closed when persisted JSON is unavailable or corrupt", () => {
    const storage = {
      getItem: () => "not-json",
      setItem: () => {
        throw new Error("storage disabled");
      },
    };
    expect(loadMidiMappings("test", storage)).toEqual([]);
    expect(saveMidiMappings([], "test", storage)).toBe(false);
  });
});
