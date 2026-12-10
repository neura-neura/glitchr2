import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

const PCM_EVENT = "audio://pcm";
const RECORDING_ERROR_EVENT = "audio://recording-error";
const SAMPLE_RATE = 48_000;
const MAX_QUEUED_PACKET_BYTES = 1_024_000;

interface PcmPacket {
  sampleRate: number;
  channels: number;
  pcm16Base64: string;
  capturedAtMs: number;
}

interface VideoTrack {
  element: HTMLVideoElement;
  source?: MediaElementAudioSourceNode;
  gain?: GainNode;
  connectedDestination?: MediaStreamAudioDestinationNode;
  restoreMuted?: boolean;
}

const registeredVideos = new Map<string, VideoTrack>();
let trackGains: Record<string, number> | null = null;
let context: AudioContext | null = null;
let destination: MediaStreamAudioDestinationNode | null = null;
let pcmInput: AudioWorkletNode | null = null;
let workletLoaded = false;
let pcmDiagnostics = { queuedFrames: 0, droppedFrames: 0, underrunFrames: 0 };
let videoAudioActive = false;
let crossfader = 0;
let pcmUnlisten: (() => void) | null = null;
let recordingErrorUnlisten: (() => void) | null = null;
let captureGeneration = 0;
const sourceNodes = new WeakMap<HTMLVideoElement, { source: MediaElementAudioSourceNode; gain: GainNode }>();

function ensureAudioContext() {
  if (context) return { context };
  const AudioContextConstructor = window.AudioContext;
  if (!AudioContextConstructor) throw new Error("Web Audio no está disponible en este sistema");

  context = new AudioContextConstructor({ sampleRate: SAMPLE_RATE });
  return { context };
}

function videoTrack(deck: string, element: HTMLVideoElement) {
  const existing = registeredVideos.get(deck);
  if (existing?.element === element) return existing;
  return { element } satisfies VideoTrack;
}

function ensureVideoNodes(track: VideoTrack, audioContext: AudioContext) {
  if (track.source && track.gain) return;
  const previous = sourceNodes.get(track.element);
  if (previous) {
    track.source = previous.source;
    track.gain = previous.gain;
    return;
  }
  track.source = audioContext.createMediaElementSource(track.element);
  track.gain = audioContext.createGain();
  track.source.connect(track.gain);
  sourceNodes.set(track.element, { source: track.source, gain: track.gain });
}

function videoGain(deck: string) {
  return trackGains ? trackGains[deck] ?? 0 : deck === "a" ? 1 - crossfader : deck === "b" ? crossfader : 0;
}

function connectVideoTrack(deck: string, track: VideoTrack, audioContext: AudioContext, target: MediaStreamAudioDestinationNode) {
  ensureVideoNodes(track, audioContext);
  if (!track.gain) return;
  track.restoreMuted ??= track.element.muted;
  track.element.muted = true;
  track.gain.gain.value = videoGain(deck);
  if (track.connectedDestination !== target) {
    track.gain.disconnect();
    track.gain.connect(target);
    track.connectedDestination = target;
  }
}

function disconnectVideoTrack(track: VideoTrack) {
  if (track.connectedDestination && track.gain) track.gain.disconnect(track.connectedDestination);
  track.connectedDestination = undefined;
  if (track.restoreMuted !== undefined) {
    track.element.muted = true;
    track.restoreMuted = undefined;
  }
}

function applyVideoGains() {
  if (!context) return;
  for (const [deck, track] of registeredVideos) {
    if (videoAudioActive && destination) {
      try {
        connectVideoTrack(deck, track, context, destination);
      } catch (error) {
        console.warn("No se pudo conectar el audio del vídeo a la grabación", error);
      }
    } else {
      disconnectVideoTrack(track);
    }
  }
}

function decodedSamples(pcm16Base64: string) {
  const binary = atob(pcm16Base64);
  const samples = new Int16Array(binary.length / 2);
  for (let index = 0; index < samples.length; index += 1) {
    const byteIndex = index * 2;
    let sample = binary.charCodeAt(byteIndex) | (binary.charCodeAt(byteIndex + 1) << 8);
    if (sample > 0x7fff) sample -= 0x1_0000;
    samples[index] = sample;
  }
  return samples;
}

function queuePcm(packet: PcmPacket) {
  if (!pcmInput || packet.sampleRate !== SAMPLE_RATE || !Number.isInteger(packet.channels) || packet.channels < 1) return;
  if (packet.pcm16Base64.length > MAX_QUEUED_PACKET_BYTES) return;
  const samples = decodedSamples(packet.pcm16Base64);
  pcmInput.port.postMessage({ samples, channels: packet.channels, sampleRate: packet.sampleRate }, [samples.buffer]);
}

async function createPcmInput(audioContext: AudioContext, target: MediaStreamAudioDestinationNode) {
  if (!audioContext.audioWorklet || typeof AudioWorkletNode === "undefined") {
    throw new Error("La grabación de audio requiere un WebView2 actualizado con AudioWorklet");
  }
  if (!workletLoaded) {
    await audioContext.audioWorklet.addModule(`${import.meta.env.BASE_URL}recording-pcm-worklet.js`);
    workletLoaded = true;
  }
  pcmInput?.disconnect();
  pcmInput?.port.close();
  pcmInput = new AudioWorkletNode(audioContext, "recording-pcm", {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  });
  pcmInput.port.onmessage = ({ data }) => { pcmDiagnostics = data; };
  pcmInput.connect(target);
}

function releasePcmInput() {
  pcmInput?.disconnect();
  pcmInput?.port.close();
  pcmInput = null;
}

export function registerRecorderVideo(deck: string, element: HTMLVideoElement | null) {
  if (element) element.muted = true;
  const previous = registeredVideos.get(deck);
  if (previous?.element === element) return;
  if (previous) disconnectVideoTrack(previous);
  if (!element) registeredVideos.delete(deck);
  else registeredVideos.set(deck, videoTrack(deck, element));
  applyVideoGains();
}

export function setRecorderCrossfader(value: number) {
  crossfader = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  applyVideoGains();
}

export function setRecorderTrackGains(gains: Record<string, number>) {
  const next = Object.fromEntries(Object.entries(gains).map(([id, gain]) => [id, Math.min(1, Math.max(0, Number.isFinite(gain) ? gain : 0))]));
  if (trackGains && Object.keys(trackGains).length === Object.keys(next).length
    && Object.entries(next).every(([id, gain]) => trackGains?.[id] === gain)) return;
  trackGains = next;
  applyVideoGains();
}

export interface RecorderAudioOptions {
  audioSource?: "song" | "system" | "silence";
  songPath?: string | null;
  songLoop?: boolean;
  systemAudio: boolean;
  videoAudio: boolean;
  deviceId: string | null;
}

export interface ActiveRecorderAudio {
  stream: MediaStream;
  stop: () => Promise<void>;
}

async function startSongAudio(options: RecorderAudioOptions, onError?: (message: string) => void): Promise<ActiveRecorderAudio> {
  if (!options.songPath) throw new Error("Carga una canción en Exportar antes de grabar");
  const songContext = new window.AudioContext({ sampleRate: SAMPLE_RATE });
  const song = new Audio();
  song.crossOrigin = "anonymous";
  song.loop = options.songLoop ?? true;
  song.preload = "auto";
  const target = songContext.createMediaStreamDestination();
  const source = songContext.createMediaElementSource(song);
  // Only the recording destination receives the song; source videos never enter it.
  source.connect(target);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    song.onerror = null;
    song.pause();
    song.removeAttribute("src");
    song.load();
    source.disconnect();
    target.stream.getTracks().forEach((track) => track.stop());
    await songContext.close().catch(() => undefined);
  };
  try {
    await songContext.resume();
    song.src = /^(blob:|data:|https?:|asset:|tauri:)/i.test(options.songPath)
      ? options.songPath
      : window.__TAURI_INTERNALS__ ? convertFileSrc(options.songPath) : options.songPath;
    await song.play();
    song.onerror = () => onError?.("No se pudo seguir reproduciendo la canción; la grabación continúa");
    return { stream: target.stream, stop };
  } catch (error) {
    await stop();
    throw new Error(`No se pudo cargar la canción: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function startRecorderAudio(
  options: RecorderAudioOptions,
  onSystemAudioError?: (message: string) => void,
): Promise<ActiveRecorderAudio | null> {
  const mode = options.audioSource ?? (options.systemAudio ? "system" : "silence");
  if (mode === "silence") return null;
  if (mode === "song") return startSongAudio(options, onSystemAudioError);
  // Source clips are always silent, including projects saved with the old
  // video-audio setting. Only native system loopback can enter the recording.
  options = { ...options, systemAudio: true };

  const { context: audioContext } = ensureAudioContext();
  if (audioContext.sampleRate !== SAMPLE_RATE) {
    throw new Error("El dispositivo no admite el reloj de grabación de 48 kHz");
  }
  const generation = ++captureGeneration;
  const audioDestination = audioContext.createMediaStreamDestination();
  destination = audioDestination;
  pcmDiagnostics = { queuedFrames: 0, droppedFrames: 0, underrunFrames: 0 };

  try {
    // Invoke resume while still in the user-gesture turn. Tauri setup below crosses awaits.
    await audioContext.resume();
    if (options.systemAudio) {
      if (!window.__TAURI_INTERNALS__) throw new Error("El audio del sistema requiere la aplicación de escritorio");
      if (typeof AudioContext === "undefined" || typeof atob === "undefined") throw new Error("El audio PCM no está disponible en este navegador");
      pcmUnlisten = await listen<PcmPacket>(PCM_EVENT, ({ payload }) => queuePcm(payload));
      recordingErrorUnlisten = await listen<{ message: string }>(RECORDING_ERROR_EVENT, ({ payload }) => {
        if (generation === captureGeneration) onSystemAudioError?.(payload.message);
      });
      await createPcmInput(audioContext, audioDestination);
      await invoke("start_audio_recording", { deviceId: options.deviceId });
    }

    videoAudioActive = false;
    applyVideoGains();

    let stopped = false;
    return {
      stream: audioDestination.stream,
      stop: async () => {
        if (stopped) return;
        stopped = true;
        if (generation === captureGeneration) {
          videoAudioActive = false;
          applyVideoGains();
          releasePcmInput();
          pcmUnlisten?.();
          pcmUnlisten = null;
          recordingErrorUnlisten?.();
          recordingErrorUnlisten = null;
          if (options.systemAudio) {
            try {
              await invoke("stop_audio_recording");
            } catch (error) {
              console.warn("No se pudo detener la captura de audio del sistema", error);
            }
          }
          await audioContext.suspend().catch(() => undefined);
          destination = null;
        }
      },
    };
  } catch (error) {
    videoAudioActive = false;
    applyVideoGains();
    releasePcmInput();
    pcmUnlisten?.();
    pcmUnlisten = null;
    recordingErrorUnlisten?.();
    recordingErrorUnlisten = null;
    if (options.systemAudio) {
      try {
        await invoke("stop_audio_recording");
      } catch {
        // The native capture command may not have started.
      }
    }
    destination = null;
    await audioContext.suspend().catch(() => undefined);
    throw error;
  }
}

export const pcmQueueDiagnostics = () => ({ ...pcmDiagnostics });

export function recorderAudioTestReset() {
  trackGains = null;
  for (const track of registeredVideos.values()) disconnectVideoTrack(track);
  registeredVideos.clear();
  videoAudioActive = false;
  captureGeneration += 1;
  pcmUnlisten?.();
  pcmUnlisten = null;
  recordingErrorUnlisten?.();
  recordingErrorUnlisten = null;
  releasePcmInput();
  void context?.close();
  context = null;
  destination = null;
  workletLoaded = false;
  pcmDiagnostics = { queuedFrames: 0, droppedFrames: 0, underrunFrames: 0 };
}
