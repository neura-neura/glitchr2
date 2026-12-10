import { memo } from "react";
import { useAppStore } from "@/store/use-app-store";
import type { SpectralBand } from "@/types";

const BANDS = [
  { key: "low", label: "Graves", meaning: "profundidad" },
  { key: "mid", label: "Medios", meaning: "giro" },
  { key: "high", label: "Agudos", meaning: "detalle" },
] as const;

const NOTE_NAMES = ["Do", "Do#", "Re", "Re#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"];

function approximateNote(hz: number) {
  if (!Number.isFinite(hz) || hz <= 0) return null;
  const midi = Math.round(12 * Math.log2(hz / 440) + 69);
  return `≈ ${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function BandMeter({ label, meaning, band }: { label: string; meaning: string; band?: SpectralBand }) {
  const rawEnergy = band?.energy ?? 0;
  const energy = Number.isFinite(rawEnergy) ? Math.max(0, Math.min(1, rawEnergy)) : 0;
  const hasPitch = Boolean(band && band.confidence > 0.15 && band.energy > 0.005 && Number.isFinite(band.pitchHz) && band.pitchHz > 0);
  const pitch = hasPitch ? approximateNote(band!.pitchHz) : null;

  return (
    <div className="min-w-0 rounded border border-white/[0.07] bg-white/[0.02] p-1.5">
      <div className="mb-1 flex items-baseline justify-between gap-1">
        <span className="truncate font-mono text-[8px] uppercase tracking-wider text-white/52">{label}</span>
        <span className="truncate text-[7px] text-white/28">{meaning}</span>
      </div>
      <div
        className="audio-meter-track h-1.5"
        role="meter"
        aria-label={`Energía espectral: ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(energy * 100)}
        aria-valuetext={`${Math.round(energy * 100)} por ciento`}
      >
        <div className="audio-meter-fill" style={{ width: `${energy * 100}%` }} />
      </div>
      <div className="mt-1 min-h-3 truncate font-mono text-[7px] text-white/42" aria-live="off">
        {hasPitch ? `≈ ${band!.pitchHz.toFixed(0)} Hz · ${pitch}` : "— Hz"}
      </div>
    </div>
  );
}

/** Isolate the high-frequency spectrum subscription from the rest of the inspector. */
export const SpectralMeter = memo(function SpectralMeter() {
  const spectral = useAppStore((state) => state.audioMeter.spectral);

  return (
    <div className="mt-3 border-t border-white/[0.07] pt-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="font-mono text-[8px] uppercase tracking-wider text-white/42">Tonos por banda</span>
        <span className="text-[7px] text-white/25">análisis continuo</span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {BANDS.map(({ key, label, meaning }) => (
          <BandMeter key={key} label={label} meaning={meaning} band={spectral?.[key]} />
        ))}
      </div>
      <p className="mt-1.5 text-[8px] leading-relaxed text-white/32">
        Las tres bandas se analizan siempre; la selección solo elige cuál dispara los cortes.
      </p>
    </div>
  );
});
