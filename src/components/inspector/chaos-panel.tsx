import { Lock, RotateCcw, Sparkles, Unlock } from "lucide-react";
import { ControlSlider } from "@/components/controls/control-slider";
import { PanelSection } from "@/components/controls/panel-section";
import { ToggleRow } from "@/components/controls/toggle-row";
import { Button } from "@/components/ui/button";
import { DEFAULT_CHAOS } from "@/lib/chaos";
import { useAppStore } from "@/store/use-app-store";
import type { ChaosEffect, ChaosScene } from "@/types";

const percent = (value: number) => `${Math.round(value * 100)}%`;

const scenes: { id: ChaosScene; label: string; description: string }[] = [
  { id: "psychedelic", label: "Psicodélica", description: "Color y geometría en movimiento" },
  { id: "broken-signal", label: "Señal rota", description: "Interferencia y cortes" },
  { id: "tunnel", label: "Túnel", description: "Profundidad y repetición" },
  { id: "melt", label: "Derretir", description: "Distorsión fluida" },
  { id: "explosion", label: "Explosión", description: "Impulsos desde el centro" },
];

const effects: { id: ChaosEffect; label: string }[] = [
  { id: "feedback", label: "Estela" },
  { id: "kaleidoscope", label: "Caleidoscopio" },
  { id: "distortion", label: "Distorsión" },
  { id: "color", label: "Color" },
  { id: "temporal", label: "Temporal" },
  { id: "collision", label: "Colisión" },
];

export function ChaosPanel() {
  const chaos = useAppStore((state) => state.chaos);
  const patchChaos = useAppStore((state) => state.patchChaos);
  const mutateChaos = useAppStore((state) => state.mutateChaos);
  const restoreChaos = useAppStore((state) => state.restoreChaos);

  const mutateNow = () => {
    if (!chaos.enabled) patchChaos({ enabled: true });
    mutateChaos();
  };

  const toggleEffectLock = (effect: ChaosEffect) => {
    const locks = chaos.locks.includes(effect)
      ? chaos.locks.filter((locked) => locked !== effect)
      : [...chaos.locks, effect];
    patchChaos({ locks });
  };

  return (
    <>
      <PanelSection
        title="Modo Caos VJ"
        description="Efectos sobre la imagen ya procesada; tu mezcla y sus pistas siguen intactas."
        action={<span className="font-mono text-[8px] font-bold tracking-widest text-white/40">{chaos.enabled ? "ACTIVO" : "OFF"}</span>}
      >
        <ToggleRow
          label="Caos activo"
          description="Activa la escena y sus efectos después del procesamiento visual."
          checked={chaos.enabled}
          onCheckedChange={(enabled) => patchChaos({ enabled })}
          icon={<Sparkles className="size-3" />}
        />
        <div className="mt-3 grid gap-2">
          <Button className="h-11 w-full" onClick={mutateNow}>
            <Sparkles /> Mutar ahora
          </Button>
          <Button variant="secondary" className="h-11 w-full" onClick={restoreChaos}>
            <RotateCcw /> Volver a mi mezcla
          </Button>
        </div>
        <p className="mt-2 text-right font-mono text-[8px] text-white/35" aria-live="polite">
          Variación {chaos.seed}
        </p>
      </PanelSection>

      <PanelSection title="Macros" description="Controles rápidos para dar forma a la mutación.">
        <ControlSlider label="Caos" value={chaos.amount} min={0} max={1} defaultValue={0.65} onChange={(amount) => patchChaos({ amount })} format={percent} />
        <ControlSlider label="Movimiento" value={chaos.motion} min={0} max={1} defaultValue={0.5} onChange={(motion) => patchChaos({ motion })} format={percent} />
        <ControlSlider label="Reacción audio" value={chaos.audioReaction} min={0} max={1} defaultValue={0.7} onChange={(audioReaction) => patchChaos({ audioReaction })} format={percent} />
        <ToggleRow label="Temblor global activo" description="Actúa solo sobre la mezcla final." checked={chaos.tremor > 0} onCheckedChange={(enabled) => patchChaos({ tremor: enabled ? DEFAULT_CHAOS.tremor : 0 })} />
        <ControlSlider label="Intensidad del temblor global" value={chaos.tremor} min={0} max={1} defaultValue={0.75} onChange={(tremor) => patchChaos({ tremor })} format={percent} />
        <p className="text-[9px] leading-relaxed text-white/38">Vibración de graves, medios y agudos alrededor del centro; cero para desactivar.</p>
      </PanelSection>

      <PanelSection title="Temblor de toda la salida" description="Ajustes globales que mueven la mezcla final.">
        <ControlSlider label="Frecuencia del temblor" value={chaos.tremorRate} min={0.5} max={30} step={0.1} defaultValue={4} onChange={(tremorRate) => patchChaos({ tremorRate })} format={(value) => `${value.toFixed(1)} Hz`} />
        <ControlSlider label="Distancia del temblor" value={chaos.tremorDistance} min={0} max={0.5} step={0.01} defaultValue={0.16} onChange={(tremorDistance) => patchChaos({ tremorDistance })} format={(value) => `${Math.round(value * 100)}% altura`} />
        <p className="text-[9px] leading-relaxed text-white/38">Mueve solo la mezcla final; no cambia los ajustes individuales de pistas ni de la capa frontal.</p>
      </PanelSection>

      <PanelSection title="Escena" description="Elige el carácter de los efectos de Caos.">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Escena de Caos">
          {scenes.map((scene) => {
            const selected = chaos.scene === scene.id;
            return (
              <button
                key={scene.id}
                type="button"
                aria-pressed={selected}
                aria-label={`${scene.label}: ${scene.description}`}
                onClick={() => patchChaos({ scene: scene.id })}
                className={`min-h-11 rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70 ${selected ? "border-white/30 bg-white/10 text-white" : "border-white/10 bg-white/[0.025] text-white/55 hover:bg-white/[0.06]"}`}
              >
                <span className="block text-[9px] font-semibold uppercase tracking-wider">{scene.label}</span>
                <span className="mt-1 block text-[8px] leading-tight text-white/38">{scene.description}</span>
              </button>
            );
          })}
        </div>
      </PanelSection>

      <PanelSection title="Mutación automática" description="Con análisis tonal y reacción audio, las notas dirigen el movimiento y estas mutaciones aleatorias se suspenden. Mutar ahora sigue disponible.">
        <ToggleRow
          label="Auto-mutación"
          description="Cambia la variación automáticamente."
          checked={chaos.autoMutate}
          onCheckedChange={(autoMutate) => patchChaos({ autoMutate })}
        />
        <ToggleRow
          label="Mutar en picos"
          description="Crea una variación al detectar un pico de audio."
          checked={chaos.mutateOnPeak}
          onCheckedChange={(mutateOnPeak) => patchChaos({ mutateOnPeak })}
        />
      </PanelSection>

      <PanelSection title="Estrobo" description="El estrobo inicia apagado y solo se activa con este control manual.">
        <ToggleRow
          label={chaos.strobe ? "Estrobo activado" : "Estrobo apagado"}
          description="Los destellos también requieren que Caos esté activo."
          checked={chaos.strobe}
          onCheckedChange={(strobe) => patchChaos({ strobe })}
          icon={chaos.strobe ? <Unlock className="size-3" /> : <Lock className="size-3" />}
        />
      </PanelSection>

      <PanelSection title="Bloquear efectos" description="Los efectos bloqueados se conservan cuando cambia la variación.">
        <div className="grid grid-cols-2 gap-2">
          {effects.map((effect) => {
            const locked = chaos.locks.includes(effect.id);
            return (
              <button
                key={effect.id}
                type="button"
                aria-pressed={locked}
                onClick={() => toggleEffectLock(effect.id)}
                className={`flex min-h-11 items-center gap-2 rounded-md border px-2.5 text-left text-[9px] font-semibold tracking-wide transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/70 ${locked ? "border-white/25 bg-white/10 text-white" : "border-white/8 bg-white/[0.02] text-white/48 hover:bg-white/[0.06]"}`}
              >
                {locked ? <Lock className="size-3 shrink-0" aria-hidden="true" /> : <Unlock className="size-3 shrink-0" aria-hidden="true" />}
                <span>{effect.label}</span>
                <span className="ml-auto font-mono text-[7px] text-white/38">{locked ? "FIJO" : "AUTO"}</span>
              </button>
            );
          })}
        </div>
      </PanelSection>
    </>
  );
}
