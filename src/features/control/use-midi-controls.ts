import { useCallback, useEffect, useRef, useState } from "react";
import {
  MIDI_MAPPING_STORAGE_KEY,
  applyMidiMappings,
  createMidiBinding,
  decodeMidiCc,
  isMidiCcBinding,
  loadMidiMappingsOrDefaults,
  saveMidiMappings,
  upsertMidiBinding,
} from "./midi";
import type {
  AppliedMidiControl,
  MidiAvailability,
  MidiCcBinding,
  MidiCcMessage,
  MidiControlTarget,
  MidiInputDescriptor,
  MidiLearnOptions,
  MidiLearnRequest,
} from "./types";

interface MidiMessageEventLike {
  data: ArrayLike<number>;
  receivedTime?: number;
}

interface MidiInputLike {
  id: string;
  name?: string | null;
  manufacturer?: string | null;
  state?: string;
  connection?: string;
  onmidimessage: ((event: MidiMessageEventLike) => void) | null;
}

interface MidiInputCollectionLike {
  forEach: (callback: (input: MidiInputLike) => void) => void;
}

interface MidiAccessLike {
  inputs: MidiInputCollectionLike;
  onstatechange: ((event: Event) => void) | null;
}

type RequestMidiAccess = (options?: { sysex?: boolean; software?: boolean }) => Promise<MidiAccessLike>;

interface NavigatorWithMidi {
  requestMIDIAccess?: RequestMidiAccess;
}

interface AttachedInput {
  input: MidiInputLike;
  handler: (event: MidiMessageEventLike) => void;
}

export interface UseMidiControlsOptions {
  enabled?: boolean;
  autoConnect?: boolean;
  storageKey?: string;
  initialMappings?: MidiCcBinding[];
  onControl?: (control: AppliedMidiControl) => void;
  onLearn?: (binding: MidiCcBinding) => void;
}

export interface MidiControlsState {
  supported: boolean;
  availability: MidiAvailability;
  inputs: MidiInputDescriptor[];
  mappings: MidiCcBinding[];
  learningTarget: MidiControlTarget | null;
  lastMessage: MidiCcMessage | null;
  error: string | null;
  connect: () => Promise<boolean>;
  disconnect: () => void;
  beginLearn: (target: MidiControlTarget, options?: MidiLearnOptions) => void;
  cancelLearn: () => void;
  replaceMappings: (mappings: MidiCcBinding[]) => void;
  removeMapping: (id: string) => void;
  clearMappings: () => void;
}

const getRequestMidiAccess = (): RequestMidiAccess | null => {
  if (typeof navigator === "undefined") return null;
  const request = (navigator as unknown as NavigatorWithMidi).requestMIDIAccess;
  return typeof request === "function" ? request.bind(navigator) : null;
};

const errorMessage = (error: unknown) => {
  if (error instanceof Error && error.message) return error.message;
  return "No fue posible acceder a los dispositivos MIDI.";
};

export function useMidiControls(options: UseMidiControlsOptions = {}): MidiControlsState {
  const {
    enabled = true,
    autoConnect = false,
    storageKey = MIDI_MAPPING_STORAGE_KEY,
    initialMappings,
    onControl,
    onLearn,
  } = options;
  const supported = Boolean(getRequestMidiAccess());
  const [availability, setAvailability] = useState<MidiAvailability>(supported ? "idle" : "unsupported");
  const [inputs, setInputs] = useState<MidiInputDescriptor[]>([]);
  const [mappings, setMappingsState] = useState<MidiCcBinding[]>(() => initialMappings ?? loadMidiMappingsOrDefaults(storageKey));
  const [learningTarget, setLearningTarget] = useState<MidiControlTarget | null>(null);
  const [lastMessage, setLastMessage] = useState<MidiCcMessage | null>(null);
  const [error, setError] = useState<string | null>(null);

  const accessRef = useRef<MidiAccessLike | null>(null);
  const attachedInputsRef = useRef<Map<string, AttachedInput>>(new Map());
  const mappingsRef = useRef(mappings);
  const learnRef = useRef<MidiLearnRequest | null>(null);
  const onControlRef = useRef(onControl);
  const onLearnRef = useRef(onLearn);
  const mountedRef = useRef(false);
  const connectAttemptRef = useRef(0);
  const messageHandlerRef = useRef<(event: MidiMessageEventLike, input: MidiInputLike) => void>(() => undefined);

  mappingsRef.current = mappings;
  onControlRef.current = onControl;
  onLearnRef.current = onLearn;

  const detachInputs = useCallback(() => {
    for (const { input, handler } of attachedInputsRef.current.values()) {
      if (input.onmidimessage === handler) input.onmidimessage = null;
    }
    attachedInputsRef.current.clear();
  }, []);

  const setMappings = useCallback((next: MidiCcBinding[]) => {
    mappingsRef.current = next;
    setMappingsState(next);
  }, []);

  messageHandlerRef.current = (event, input) => {
    const decoded = decodeMidiCc(event.data);
    if (!decoded) return;

    const message: MidiCcMessage = {
      ...decoded,
      inputId: input.id,
      inputName: input.name ?? undefined,
      receivedAt: event.receivedTime ?? (typeof performance === "undefined" ? Date.now() : performance.now()),
    };
    setLastMessage(message);

    let activeMappings = mappingsRef.current;
    const learning = learnRef.current;
    if (learning) {
      const binding = createMidiBinding(message, learning.target, learning);
      activeMappings = upsertMidiBinding(activeMappings, binding, true);
      learnRef.current = null;
      setLearningTarget(null);
      setMappings(activeMappings);
      onLearnRef.current?.(binding);
    }

    for (const control of applyMidiMappings(activeMappings, message)) {
      onControlRef.current?.(control);
    }
  };

  const refreshInputs = useCallback(
    (access: MidiAccessLike) => {
      detachInputs();
      const descriptors: MidiInputDescriptor[] = [];
      access.inputs.forEach((input) => {
        if (input.state === "disconnected") return;
        const handler = (event: MidiMessageEventLike) => messageHandlerRef.current(event, input);
        input.onmidimessage = handler;
        attachedInputsRef.current.set(input.id, { input, handler });
        descriptors.push({
          id: input.id,
          name: input.name?.trim() || "Dispositivo MIDI",
          manufacturer: input.manufacturer ?? undefined,
          state: input.state,
          connection: input.connection,
        });
      });
      descriptors.sort((a, b) => a.name.localeCompare(b.name));
      if (mountedRef.current) setInputs(descriptors);
    },
    [detachInputs],
  );

  const disconnect = useCallback(() => {
    connectAttemptRef.current += 1;
    detachInputs();
    if (accessRef.current) accessRef.current.onstatechange = null;
    accessRef.current = null;
    learnRef.current = null;
    if (mountedRef.current) {
      setInputs([]);
      setLearningTarget(null);
      setError(null);
      setAvailability(getRequestMidiAccess() ? "idle" : "unsupported");
    }
  }, [detachInputs]);

  const connect = useCallback(async () => {
    if (!enabled) {
      if (mountedRef.current) {
        setAvailability(supported ? "idle" : "unsupported");
        setError(null);
      }
      return false;
    }

    const request = getRequestMidiAccess();
    if (!request) {
      if (mountedRef.current) {
        setAvailability("unsupported");
        setError("Web MIDI no está disponible en este WebView.");
      }
      return false;
    }

    if (accessRef.current) {
      refreshInputs(accessRef.current);
      return true;
    }

    const attempt = ++connectAttemptRef.current;
    if (mountedRef.current) {
      setAvailability("requesting");
      setError(null);
    }
    try {
      const access = await request({ sysex: false, software: false });
      if (!mountedRef.current || attempt !== connectAttemptRef.current) return false;
      accessRef.current = access;
      access.onstatechange = () => refreshInputs(access);
      refreshInputs(access);
      setAvailability("ready");
      return true;
    } catch (cause) {
      if (mountedRef.current && attempt === connectAttemptRef.current) {
        setAvailability("error");
        setError(errorMessage(cause));
      }
      return false;
    }
  }, [enabled, refreshInputs, supported]);

  const beginLearn = useCallback((target: MidiControlTarget, learnOptions: MidiLearnOptions = {}) => {
    learnRef.current = { target, ...learnOptions };
    setLearningTarget(target);
  }, []);

  const cancelLearn = useCallback(() => {
    learnRef.current = null;
    setLearningTarget(null);
  }, []);

  const replaceMappings = useCallback(
    (next: MidiCcBinding[]) => setMappings(next.filter(isMidiCcBinding)),
    [setMappings],
  );

  const removeMapping = useCallback(
    (id: string) => setMappings(mappingsRef.current.filter((binding) => binding.id !== id)),
    [setMappings],
  );

  const clearMappings = useCallback(() => setMappings([]), [setMappings]);

  useEffect(() => {
    saveMidiMappings(mappings, storageKey);
  }, [mappings, storageKey]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      connectAttemptRef.current += 1;
      detachInputs();
      if (accessRef.current) accessRef.current.onstatechange = null;
      accessRef.current = null;
      learnRef.current = null;
    };
  }, [detachInputs]);

  useEffect(() => {
    if (!enabled) {
      disconnect();
      return;
    }
    if (autoConnect && supported) void connect();
  }, [autoConnect, connect, disconnect, enabled, supported]);

  return {
    supported,
    availability,
    inputs,
    mappings,
    learningTarget,
    lastMessage,
    error,
    connect,
    disconnect,
    beginLearn,
    cancelLearn,
    replaceMappings,
    removeMapping,
    clearMappings,
  };
}
