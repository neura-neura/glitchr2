import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { isTauri } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import type { AudioBand, AudioDevice, SpectralAudio } from "@/types";

interface BackendAudioSnapshot {
  spectral?: SpectralAudio;
  motionLevel?: number;
  peakIntensity?: number;
  level: number;
  inputRms: number;
  bandRms: number;
  zscore: number;
  threshold: number;
  peak: boolean;
  deviceName: string;
  error?: string | null;
  capturedAtMs?: number;
}

interface BackendAudioDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

const silentMeter = { level: 0, rms: 0, low: 0, mid: 0, high: 0, peak: false } as const;

export function useAudioEngine(enabled = true) {
  const audio = useAppStore((state) => state.audio);
  const setAudioMeter = useAppStore((state) => state.setAudioMeter);
  const setAudioDevices = useAppStore((state) => state.setAudioDevices);
  const setStatus = useAppStore((state) => state.setStatus);
  const started = useRef(false);
  const activeDevice = useRef<string | null>(null);
  const mounted = useRef(false);
  const audioEnabled = useRef(audio.enabled);
  const selectedBand = useRef(audio.band);
  const configVersion = useRef(0);
  const commandQueue = useRef<Promise<void>>(Promise.resolve());

  audioEnabled.current = enabled && audio.enabled;
  selectedBand.current = audio.band;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      configVersion.current += 1;
      if (!isTauri()) return;
      commandQueue.current = commandQueue.current
        .catch(() => undefined)
        .then(async () => {
          if (!started.current) return;
          try {
            await invoke("stop_audio_monitor");
          } finally {
            started.current = false;
            activeDevice.current = null;
          }
        });
    };
  }, []);

  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void listen<BackendAudioSnapshot>("audio://snapshot", ({ payload }) => {
      if (disposed || !audioEnabled.current) return;
      const bands = { low: 0, mid: 0, high: 0 };
      bands[selectedBand.current] = payload.level;
      if (payload.spectral) {
        bands.low = payload.spectral.low.energy;
        bands.mid = payload.spectral.mid.energy;
        bands.high = payload.spectral.high.energy;
      }
      setAudioMeter({
        level: payload.level,
        rms: payload.inputRms,
        ...bands,
        spectral: payload.spectral,
        peak: payload.peak,
        motionLevel: payload.motionLevel ?? payload.level,
        peakIntensity: payload.peakIntensity ?? payload.level,
        deviceName: payload.deviceName,
        error: payload.error,
        timestamp: payload.capturedAtMs,
      });
      if (payload.error && mounted.current) setStatus(payload.error);
    }).then((cleanup) => {
      if (disposed) cleanup();
      else unlisten = cleanup;
    }).catch((error) => {
      if (!disposed && mounted.current) setStatus(`No se pudo escuchar el analizador de audio: ${String(error)}`);
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enabled, setAudioMeter, setStatus]);

  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let disposed = false;
    void invoke<BackendAudioDevice[]>("list_audio_devices")
      .then((devices) => {
        if (!disposed && mounted.current) setAudioDevices(devices satisfies AudioDevice[]);
      })
      .catch((error) => {
        if (!disposed && mounted.current) setStatus(`No se pudieron listar salidas de audio: ${String(error)}`);
      });
    return () => { disposed = true; };
  }, [enabled, setAudioDevices, setStatus]);

  useEffect(() => {
    const requestedVersion = ++configVersion.current;
    if (!isTauri()) return;

    const shouldRun = enabled && audio.enabled;
    const desired = {
      deviceId: audio.deviceId,
      band: audio.band as AudioBand,
      sensitivity: audio.sensitivity * 100,
    };
    if (!shouldRun) setAudioMeter({ ...silentMeter });

    commandQueue.current = commandQueue.current
      .catch(() => undefined)
      .then(async () => {
        if (requestedVersion !== configVersion.current) return;
        try {
          if (!shouldRun) {
            if (started.current) await invoke("stop_audio_monitor");
            started.current = false;
            activeDevice.current = null;
            return;
          }

          if (started.current && activeDevice.current !== desired.deviceId) {
            await invoke("stop_audio_monitor");
            started.current = false;
            activeDevice.current = null;
            if (requestedVersion !== configVersion.current) return;
          }

          if (started.current) {
            await invoke("update_audio_monitor", {
              band: desired.band,
              sensitivity: desired.sensitivity,
            });
          } else {
            await invoke("start_audio_monitor", desired);
            // The backend is now running even if a newer React effect superseded this request.
            started.current = true;
            activeDevice.current = desired.deviceId;
          }

          if (requestedVersion === configVersion.current && mounted.current) {
            setStatus("Loopback de sistema activo");
          }
        } catch (error) {
          if (requestedVersion === configVersion.current && mounted.current) {
            setStatus(`Audio loopback: ${String(error)}`);
          }
        }
      });
  }, [enabled, audio.enabled, audio.band, audio.sensitivity, audio.deviceId, setAudioMeter, setStatus]);
}
