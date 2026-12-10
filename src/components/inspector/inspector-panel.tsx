import { Activity, AudioLines, CircleOff, Expand, ExternalLink, Image as ImageIcon, Layers3, Move, Plus, Radio, Save, Sparkles, Trash2, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { ControlSlider } from "@/components/controls/control-slider";
import { ChaosPanel } from "@/components/inspector/chaos-panel";
import { SpectralMeter } from "@/components/inspector/spectral-meter";
import { PanelSection } from "@/components/controls/panel-section";
import { ToggleRow } from "@/components/controls/toggle-row";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DEFAULT_VISUAL, DITHER_MODES, FACTORY_PRESETS, PALETTES } from "@/lib/constants";
import { CLASSIC_ALGORITHMS } from "@/engine/classic";
import { chooseOverlay, chooseRecordingSong, cycleOutputMonitor, focusOutputWindow, toggleOutputFullscreen } from "@/lib/desktop";
import { recordingAudioSource } from "@/lib/recording-audio-source";
import { basename, cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import type { AudioBand, DitherMode, OverlaySettings, TrackBlendSettings, TrackState } from "@/types";

const percent = (value: number) => `${Math.round(value * 100)}%`;
const signedPercent = (value: number) => `${value >= 0 ? "+" : ""}${Math.round(value * 100)}%`;
const clampOutputDimension = (value: number, minimum: number, maximum: number) => {
  const rounded = Math.round(value / 2) * 2;
  return Math.min(maximum, Math.max(minimum, rounded));
};

function PresetHeader() {
  const customPresets = useAppStore((state) => state.customPresets);
  const applyPreset = useAppStore((state) => state.applyPreset);
  const savePreset = useAppStore((state) => state.savePreset);
  const setStatus = useAppStore((state) => state.setStatus);
  const presets = [...FACTORY_PRESETS, ...customPresets];
  return (
    <div className="border-b border-white/[0.075] p-2.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="mono-label text-white/64">Estilos guardados</span>
        <div className="flex gap-0.5">
          <Button variant="ghost" size="icon-sm" title="Guardar look" onClick={() => {
            const name = window.prompt("Nombre del preset", `Look ${customPresets.length + 1}`);
            if (name !== null) savePreset(name);
          }}><Save /></Button>
        </div>
      </div>
      <Select onValueChange={(id) => {
        const preset = presets.find((item) => item.id === id);
        if (preset) { applyPreset(preset); setStatus(`LOOK · ${preset.name}`); }
      }}>
        <SelectTrigger><SelectValue placeholder="Elegir un estilo…" /></SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>Factory</SelectLabel>
            {FACTORY_PRESETS.map((preset, index) => <SelectItem key={preset.id} value={preset.id}>{index + 1} · {preset.name}</SelectItem>)}
          </SelectGroup>
          {customPresets.length > 0 && <SelectGroup><SelectLabel>Personal</SelectLabel>{customPresets.map((preset) => <SelectItem key={preset.id} value={preset.id}>{preset.name}</SelectItem>)}</SelectGroup>}
        </SelectContent>
      </Select>
    </div>
  );
}

function LookPanel() {
  const visual = useAppStore((state) => state.visual);
  const patchVisual = useAppStore((state) => state.patchVisual);
  return (
    <>
      <PanelSection title="Movimiento" description="Movimiento base y modulación de señal.">
        <ControlSlider label="Zoom base" value={visual.zoom} min={1} max={2.5} step={0.01} defaultValue={DEFAULT_VISUAL.zoom} onChange={(zoom) => patchVisual({ zoom })} format={(value) => `${value.toFixed(2)}×`} />
        <ControlSlider label="Zoom por audio" value={visual.audioZoom} min={0} max={1.2} defaultValue={DEFAULT_VISUAL.audioZoom} onChange={(audioZoom) => patchVisual({ audioZoom })} format={percent} />
        <ControlSlider label="Temblor" value={visual.shake} min={0} max={1} defaultValue={DEFAULT_VISUAL.shake} onChange={(shake) => patchVisual({ shake })} format={percent} />
      </PanelSection>

      <PanelSection title="Color" description="Preproceso antes del dithering.">
        <ControlSlider label="Contraste" value={visual.contrast} min={0.3} max={2.5} defaultValue={DEFAULT_VISUAL.contrast} onChange={(contrast) => patchVisual({ contrast })} format={(value) => `${value.toFixed(2)}×`} />
        <ControlSlider label="Brillo" value={visual.brightness} min={-0.5} max={0.5} defaultValue={DEFAULT_VISUAL.brightness} onChange={(brightness) => patchVisual({ brightness })} format={signedPercent} />
        <ControlSlider label="Saturación" value={visual.saturation} min={0} max={2} defaultValue={DEFAULT_VISUAL.saturation} onChange={(saturation) => patchVisual({ saturation })} format={percent} />
        <ToggleRow label="Monocromo" checked={visual.monochrome} onCheckedChange={(monochrome) => patchVisual({ monochrome })} />
      </PanelSection>

      <PanelSection title="Textura y distorsión" description="Todos los parámetros operan en GPU.">
        <ControlSlider label="Separación RGB" value={visual.rgbSplit} min={0} max={1} defaultValue={DEFAULT_VISUAL.rgbSplit} onChange={(rgbSplit) => patchVisual({ rgbSplit })} format={percent} />
        <ControlSlider label="Cortes glitch" value={visual.glitch} min={0} max={1} defaultValue={DEFAULT_VISUAL.glitch} onChange={(glitch) => patchVisual({ glitch })} format={percent} />
        <ControlSlider label="Estela" value={visual.feedback} min={0} max={1} defaultValue={DEFAULT_VISUAL.feedback} onChange={(feedback) => patchVisual({ feedback })} format={percent} />
        <ControlSlider label="Líneas de barrido" value={visual.scanlines} min={0} max={1} defaultValue={DEFAULT_VISUAL.scanlines} onChange={(scanlines) => patchVisual({ scanlines })} format={percent} />
        <ControlSlider label="Ruido" value={visual.noise} min={0} max={1} defaultValue={DEFAULT_VISUAL.noise} onChange={(noise) => patchVisual({ noise })} format={percent} />
        <ControlSlider label="Viñeta" value={visual.vignette} min={0} max={1} defaultValue={DEFAULT_VISUAL.vignette} onChange={(vignette) => patchVisual({ vignette })} format={percent} />
      </PanelSection>

    </>
  );
}

function GlobalOverlayPanel() {
  const overlay = useAppStore((state) => state.overlay);
  const patchOverlay = useAppStore((state) => state.patchOverlay);
  const setStatus = useAppStore((state) => state.setStatus);
  const loadOverlay = async () => {
    try { const path = await chooseOverlay(); if (path) patchOverlay({ mediaPath: path, enabled: true, playing: true, negative: false, scale: 1 }); }
    catch (error) { setStatus(String(error)); }
  };
  return (<>
      <PanelSection
        title="Capa global de mezcla"
        description="Se compone sobre todas las pistas y conserva sus propios efectos."
        action={overlay.mediaPath ? <Button variant="ghost" size="icon-sm" onClick={loadOverlay} title="Elegir otra capa"><Plus /></Button> : undefined}
      >
        {overlay.mediaPath ? (
          <div className="mb-3 flex items-center gap-2 rounded border border-white/9 bg-white/[0.025] p-2">
            <div className="flex size-7 items-center justify-center rounded bg-white/6 text-white/42"><ImageIcon className="size-3.5" /></div>
            <span className="min-w-0 flex-1 truncate text-[9px] text-white/57">{basename(overlay.mediaPath.split("#").pop() ?? overlay.mediaPath)}</span>
            <Button variant="ghost" size="icon-sm" aria-label="Quitar capa" onClick={() => patchOverlay({ mediaPath: null, enabled: false })}><Trash2 /></Button>
          </div>
        ) : (
          <button type="button" onClick={loadOverlay} className="mb-3 flex h-16 w-full flex-col items-center justify-center rounded border border-dashed border-white/12 text-white/28 transition hover:border-white/25 hover:text-white/55">
            <ImageIcon className="mb-1 size-4" /><span className="text-[9px]">Elegir imagen o video</span>
          </button>
        )}
        <ToggleRow label="Capa visible" checked={overlay.enabled} disabled={!overlay.mediaPath} onCheckedChange={(enabled) => patchOverlay({ enabled })} />
        <Select value={overlay.blendMode} onValueChange={(blendMode) => patchOverlay({ blendMode: blendMode as OverlaySettings["blendMode"] })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{[["normal", "Normal"], ["screen", "Trama (aclarar)"], ["multiply", "Multiplicar (oscurecer)"], ["difference", "Diferencia"], ["add", "Sumar luz"]].map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select>
        <ToggleRow label="Reproducir video en bucle" checked={overlay.playing} onCheckedChange={(playing) => patchOverlay({ playing })} />
        <ToggleRow label="Negativo del video" description="Invierte el video dentro del logo." checked={overlay.negative} onCheckedChange={(negative) => patchOverlay({ negative })} />
        <ToggleRow label="Extraer silueta" description="Elimina el fondo de una imagen o video." checked={overlay.singleColor} onCheckedChange={(singleColor) => patchOverlay({ singleColor })} />
        {overlay.singleColor && <ControlSlider label="Tolerancia de fondo" value={overlay.tolerance} min={0.01} max={0.5} defaultValue={0.11} onChange={(tolerance) => patchOverlay({ tolerance })} format={percent} />}
        <ControlSlider label="Intensidad" value={overlay.opacity} min={0} max={1} defaultValue={1} onChange={(opacity) => patchOverlay({ opacity })} format={percent} />
        <ControlSlider label="Tamaño" value={overlay.scale} min={0.02} max={1.5} defaultValue={0.28} onChange={(scale) => patchOverlay({ scale })} format={percent} />
        <div className="grid grid-cols-2 gap-3"><ControlSlider label="Posición X" value={overlay.x} min={0} max={1} defaultValue={0.5} onChange={(x) => patchOverlay({ x })} format={percent} /><ControlSlider label="Posición Y" value={overlay.y} min={0} max={1} defaultValue={0.5} onChange={(y) => patchOverlay({ y })} format={percent} /></div>
        <ToggleRow label="Reaccionar al audio" description="Temblor aleatorio alrededor de su posición, con intensidad según el audio." checked={overlay.audioMotion > 0} onCheckedChange={(enabled) => patchOverlay({ audioMotion: enabled ? 0.35 : 0 })} />
        <ControlSlider label="Movimiento / temblor" value={overlay.audioMotion} min={0} max={1} defaultValue={0.35} disabled={overlay.audioMotion === 0} onChange={(audioMotion) => patchOverlay({ audioMotion })} format={percent} />
        <ControlSlider label="Frecuencia del temblor" value={overlay.tremorRate} min={0.5} max={30} step={0.1} defaultValue={4} onChange={(tremorRate) => patchOverlay({ tremorRate })} format={(value) => `${value.toFixed(1)} Hz`} />
        <ControlSlider label="Distancia del temblor" value={overlay.tremorDistance} min={0} max={0.5} step={0.01} defaultValue={0.16} onChange={(tremorDistance) => patchOverlay({ tremorDistance })} format={(value) => `${Math.round(value * 100)}% altura`} />
      </PanelSection>

      <PanelSection title="Efectos globales de la capa">
        <ControlSlider label="Velocidad del video" value={overlay.speed} min={0.25} max={3} defaultValue={1} onChange={(speed) => patchOverlay({ speed })} />
        <ControlSlider label="Brillo" value={overlay.brightness} min={-0.5} max={0.5} defaultValue={0} onChange={(brightness) => patchOverlay({ brightness })} />
        <ControlSlider label="Contraste" value={overlay.contrast} min={0.3} max={2.5} defaultValue={1} onChange={(contrast) => patchOverlay({ contrast })} />
        <ControlSlider label="Saturación" value={overlay.saturation} min={0} max={2} defaultValue={1} onChange={(saturation) => patchOverlay({ saturation })} />
        <ControlSlider label="Pixelado" value={overlay.pixelSize} min={1} max={48} step={1} defaultValue={1} onChange={(pixelSize) => patchOverlay({ pixelSize })} />
        <ControlSlider label="Separación RGB" value={overlay.rgbSplit} min={0} max={1} defaultValue={0} onChange={(rgbSplit) => patchOverlay({ rgbSplit })} />
        <ToggleRow label="Invertir colores de la capa" checked={overlay.invert} onCheckedChange={(invert) => patchOverlay({ invert })} />
      </PanelSection>
  </>);
}

function TrackBlendPanel({ track }: { track: TrackState }) {
  const patchTrack = useAppStore((state) => state.patchTrack);
  const patchBlend = (patch: Partial<TrackBlendSettings>) => patchTrack(track.id, { blend: { ...track.blend, ...patch } });
  return (
    <>
      <PanelSection title={`Mezcla · ${track.name}`} description="Estos ajustes afectan solo a esta pista dentro de la composición.">
        <ToggleRow label="Aplicar mezcla de pista" checked={track.blend.enabled} onCheckedChange={(enabled) => patchBlend({ enabled })} />
        <ToggleRow label="Permitir deformación" description="Permite cambiar la proporción de la imagen de esta pista." checked={track.blend.allowDeformation} onCheckedChange={(allowDeformation) => patchBlend({ allowDeformation })} />
        <label className="mb-1 block text-[10px] font-medium text-white/54">Modo de mezcla</label>
        <Select value={track.blend.blendMode} onValueChange={(blendMode) => patchBlend({ blendMode: blendMode as TrackBlendSettings["blendMode"] })}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="normal">Normal</SelectItem>
            <SelectItem value="screen">Trama (aclarar)</SelectItem>
            <SelectItem value="multiply">Multiplicar (oscurecer)</SelectItem>
            <SelectItem value="difference">Diferencia</SelectItem>
            <SelectItem value="add">Sumar luz</SelectItem>
          </SelectContent>
        </Select>
        <ControlSlider label="Opacidad de la pista" value={track.opacity} min={0} max={1} defaultValue={1} onChange={(opacity) => patchTrack(track.id, { opacity })} format={percent} />
        <ControlSlider label="Tamaño de mezcla" value={track.blend.scale} min={0.02} max={1.5} defaultValue={1} onChange={(scale) => patchBlend({ scale })} format={percent} />
        <div className="grid grid-cols-2 gap-3">
          <ControlSlider label="Posición X" value={track.blend.x} min={0} max={1} defaultValue={0.5} onChange={(x) => patchBlend({ x })} format={percent} />
          <ControlSlider label="Posición Y" value={track.blend.y} min={0} max={1} defaultValue={0.5} onChange={(y) => patchBlend({ y })} format={percent} />
        </div>
        <ToggleRow label="Negativo de esta pista" checked={track.blend.negative} onCheckedChange={(negative) => patchBlend({ negative })} />
        <ToggleRow label="Extraer silueta" description="Quita el fondo de una imagen o video." checked={track.blend.singleColor} onCheckedChange={(singleColor) => patchBlend({ singleColor })} />
        {track.blend.singleColor && <ControlSlider label="Tolerancia de fondo" value={track.blend.tolerance} min={0.01} max={0.5} defaultValue={0.11} onChange={(tolerance) => patchBlend({ tolerance })} format={percent} />}
        <ToggleRow label="Reaccionar al audio" description="Temblor aleatorio alrededor de su posición, con intensidad según el audio." checked={track.blend.audioMotion > 0} onCheckedChange={(enabled) => patchBlend({ audioMotion: enabled ? 0.35 : 0 })} />
        <ControlSlider label="Movimiento / temblor" value={track.blend.audioMotion} min={0} max={1} defaultValue={0.35} disabled={track.blend.audioMotion === 0} onChange={(audioMotion) => patchBlend({ audioMotion })} format={percent} />
        <ControlSlider label="Frecuencia del temblor" value={track.blend.tremorRate} min={0.5} max={30} step={0.1} defaultValue={4} onChange={(tremorRate) => patchBlend({ tremorRate })} format={(value) => `${value.toFixed(1)} Hz`} />
        <ControlSlider label="Distancia del temblor" value={track.blend.tremorDistance} min={0} max={0.5} step={0.01} defaultValue={0.16} onChange={(tremorDistance) => patchBlend({ tremorDistance })} format={(value) => `${Math.round(value * 100)}% altura`} />
      </PanelSection>
      <PanelSection title="Color y textura de la pista">
        <ControlSlider label="Brillo" value={track.blend.brightness} min={-0.5} max={0.5} defaultValue={0} onChange={(brightness) => patchBlend({ brightness })} />
        <ControlSlider label="Contraste" value={track.blend.contrast} min={0.3} max={2.5} defaultValue={1} onChange={(contrast) => patchBlend({ contrast })} />
        <ControlSlider label="Saturación" value={track.blend.saturation} min={0} max={2} defaultValue={1} onChange={(saturation) => patchBlend({ saturation })} format={percent} />
        <ControlSlider label="Pixelado" value={track.blend.pixelSize} min={1} max={48} step={1} defaultValue={1} onChange={(pixelSize) => patchBlend({ pixelSize })} />
        <ControlSlider label="Separación RGB" value={track.blend.rgbSplit} min={0} max={1} defaultValue={0} onChange={(rgbSplit) => patchBlend({ rgbSplit })} format={percent} />
        <ToggleRow label="Invertir colores de la pista" checked={track.blend.invert} onCheckedChange={(invert) => patchBlend({ invert })} />
      </PanelSection>
      <p className="layer-track-note">La reproducción y velocidad se ajustan en la tarjeta de esta pista.</p>
    </>
  );
}

function OverlayPanel() {
  const [target, setTarget] = useState<"track" | "global">("track");
  const activeTrack = useAppStore((state) => state.tracks.find((track) => track.id === state.activeDeck));
  return (
    <>
      <div className="layer-target-picker">
        <label htmlFor="layer-target">Editar ajustes de</label>
        <Select value={target} onValueChange={(value) => setTarget(value as "track" | "global")}>
          <SelectTrigger id="layer-target"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="track">Pista seleccionada</SelectItem>
            <SelectItem value="global">Capa global</SelectItem>
          </SelectContent>
        </Select>
        {target === "track" && activeTrack && <p>Solo cambia <strong>{activeTrack.name}</strong>; las demás pistas conservan sus ajustes.</p>}
      </div>
      {target === "track" && activeTrack
        ? <TrackBlendPanel track={activeTrack} />
        : target === "global" ? <GlobalOverlayPanel /> : <p className="layer-track-note">Selecciona una pista para editar su mezcla.</p>}
    </>
  );
}

function DitherPanel() {
  const visual = useAppStore((state) => state.visual);
  const patchVisual = useAppStore((state) => state.patchVisual);
  const current = DITHER_MODES.find((mode) => mode.id === visual.ditherMode);
  return (
    <>
      <PanelSection title="Filtro de imagen" description="Elige un estilo; sus ajustes aparecen debajo." action={<span className="rounded-sm border border-white/12 px-1.5 py-1 font-mono text-[7px] tracking-wider text-white/40">GPU 60</span>}>
        <Select value={visual.ditherMode} onValueChange={(ditherMode) => patchVisual({ ditherMode: ditherMode as DitherMode, classicAlgorithm: null })}>
          <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
          <SelectContent>
            {["Base", "Clásico", "Ordenado", "Estocástico", "Experimental"].map((group) => (
              <SelectGroup key={group}><SelectLabel>{group}</SelectLabel>{DITHER_MODES.filter((mode) => mode.group === group).map((mode) => <SelectItem key={mode.id} value={mode.id}>{mode.label}</SelectItem>)}</SelectGroup>
            ))}
          </SelectContent>
        </Select>
        {visual.ditherMode !== "none" && <p className="mt-2 text-sm">{current?.label}</p>}
        {visual.ditherMode !== "none" && <><ControlSlider label="Umbral" value={visual.threshold} min={0} max={1} defaultValue={0.5} onChange={(threshold) => patchVisual({ threshold })} format={percent} />
        <ControlSlider label="Tamaño de celda" value={visual.pixelSize} min={1} max={32} step={1} defaultValue={3} onChange={(pixelSize) => patchVisual({ pixelSize })} format={(value) => `${value}px`} /></>}
        <ToggleRow label="Invertir salida" checked={visual.invert} onCheckedChange={(invert) => patchVisual({ invert })} />
      </PanelSection>
      {(visual.ditherMode !== "none" || visual.classicAlgorithm) && <PanelSection title="Paleta de colores" description="Cuantización hasta 16 colores.">
        <div className="grid gap-1.5">
          {PALETTES.map((palette) => (
            <button
              type="button"
              key={palette.id}
              onClick={() => patchVisual({ paletteId: palette.id })}
              className={cn("flex h-8 items-center gap-2 rounded border px-2 text-left transition", visual.paletteId === palette.id ? "border-white/28 bg-white/7" : "border-white/[0.065] hover:border-white/16")}
            >
              <span className="flex h-3.5 w-16 overflow-hidden rounded-sm border border-white/8">{palette.colors.slice(0, 8).map((color, index) => <span key={`${color}-${index}`} className="h-full flex-1" style={{ background: color }} />)}</span>
              <span className="min-w-0 flex-1 truncate text-[9px] text-white/55">{palette.name}</span>
              <span className="font-mono text-[7px] text-white/24">{palette.colors.length}</span>
            </button>
          ))}
        </div>
      </PanelSection>}
      <details className="advanced-settings"><summary>Algoritmos clásicos · ajustes avanzados</summary><PanelSection title="Classic CPU" description="Los 30 algoritmos originales, aislados en Worker y con último frame válido.">
        <Select value={visual.classicAlgorithm ?? "off"} onValueChange={(value) => patchVisual({ classicAlgorithm: value === "off" ? null : value, ditherMode: value === "off" ? visual.ditherMode : "none" })}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="off">Desactivado · usar GPU</SelectItem>
            {(["error-diffusion", "ordered", "artistic"] as const).map((category) => (
              <SelectGroup key={category}>
                <SelectLabel>{category === "error-diffusion" ? "Difusión de error" : category === "ordered" ? "Ordenado" : "Artístico"}</SelectLabel>
                {CLASSIC_ALGORITHMS.filter((algorithm) => algorithm.category === category).map((algorithm) => (
                  <SelectItem key={algorithm.id} value={algorithm.id}>{algorithm.name}{algorithm.realtimeCpu ? " · live" : " · HQ"}</SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
        {visual.classicAlgorithm && (
          <div className="mt-2">
            <div className="mb-2 rounded border border-white/8 bg-white/[0.025] p-2 text-[8px] leading-relaxed text-white/34">Salida adaptativa con nearest-neighbor. Los frames nunca forman cola: si el algoritmo no llega, se conserva el último resultado.</div>
            <ControlSlider label="Resolución de trabajo" value={visual.classicResolution} min={160} max={960} step={32} defaultValue={512} onChange={(classicResolution) => patchVisual({ classicResolution })} format={(value) => `${value}px max`} />
            <ControlSlider label="FPS del Worker" value={visual.classicFps} min={2} max={30} step={1} defaultValue={12} onChange={(classicFps) => patchVisual({ classicFps })} format={(value) => `${value} fps`} />
            <ToggleRow label="Recorrido serpentine" checked={visual.classicSerpentine} onCheckedChange={(classicSerpentine) => patchVisual({ classicSerpentine })} />
          </div>
        )}
      </PanelSection></details>
    </>
  );
}

function Meter({ label, value, threshold }: { label: string; value: number; threshold?: number }) {
  const level = Math.max(0, Math.min(1, value));
  return (
    <div>
      <div className="mb-1 flex justify-between font-mono text-[8px] uppercase text-white/28"><span>{label}</span><span>{Math.round(level * 100)}</span></div>
      <div
        className="audio-meter-track"
        role="meter"
        aria-label={`Nivel ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}
        aria-valuetext={`${Math.round(level * 100)} por ciento`}
      >
        <div className="audio-meter-fill" style={{ width: `${level * 100}%` }} />
        {threshold !== undefined && <span className="audio-meter-threshold" style={{ left: `${threshold * 100}%` }} aria-hidden="true" />}
      </div>
    </div>
  );
}

function AudioPanel() {
  const audio = useAppStore((state) => state.audio);
  const meter = useAppStore((state) => state.audioMeter);
  const devices = useAppStore((state) => state.audioDevices);
  const patchAudio = useAppStore((state) => state.patchAudio);
  return (
    <>
      <PanelSection title="Audio de la computadora" description="WASAPI nativo · la música nunca sale del equipo." action={<span className={cn("signal-dot mt-1", audio.enabled && !meter.error ? "text-white/75" : "text-white/18")} />}>
        <ToggleRow label="Analizador activo" checked={audio.enabled} onCheckedChange={(enabled) => patchAudio({ enabled })} icon={<Radio className="size-3" />} />
        <div className="mt-2 grid gap-2">
          <Select value={audio.deviceId ?? "default"} onValueChange={(value) => patchAudio({ deviceId: value === "default" ? null : value })}>
            <SelectTrigger><SelectValue placeholder="Salida predeterminada" /></SelectTrigger>
            <SelectContent><SelectItem value="default">Auto · salida predeterminada</SelectItem>{devices.map((device) => <SelectItem key={device.id} value={device.id}>{device.name}{device.isDefault ? " · default" : ""}</SelectItem>)}</SelectContent>
          </Select>
          <div className="grid grid-cols-3 gap-1">
            {(["low", "mid", "high"] as AudioBand[]).map((band) => <button key={band} type="button" onClick={() => patchAudio({ band })} className={cn("h-7 rounded text-[8px] font-bold uppercase tracking-wider transition", audio.band === band ? "bg-white text-black" : "border border-white/8 text-white/35 hover:bg-white/5")}>{band === "low" ? "Bajos" : band === "mid" ? "Medios" : "Altos"}</button>)}
          </div>
        </div>
        <ControlSlider label="Sensibilidad" value={audio.sensitivity} min={0.1} max={3} step={0.05} defaultValue={1} onChange={(sensitivity) => patchAudio({ sensitivity })} format={(value) => `${Math.round(value * 100)}%`} />
      </PanelSection>
      <PanelSection title="Nivel de audio" action={meter.peak ? <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[7px] font-black text-black">PEAK</span> : undefined}>
        <div className="space-y-3">
          <Meter label="Input" value={meter.level} />
          {(["low", "mid", "high"] as AudioBand[]).map((band) => (
            <Meter
              key={band}
              label={band === "low" ? "Bajos" : band === "mid" ? "Medios" : "Altos"}
              value={meter[band]}
              threshold={audio.cutOnPeak && audio.band === band ? audio.peakThreshold : undefined}
            />
          ))}
        </div>
        <SpectralMeter />
        {audio.cutOnPeak && <p className="mt-2 text-[9px] text-white/38">La línea marca el umbral de corte de la banda seleccionada.</p>}
        {meter.deviceName && <p className="mt-3 truncate font-mono text-[7px] text-white/24">{meter.deviceName}</p>}
        {meter.error && <p className="mt-3 rounded border border-red-400/20 bg-red-500/7 p-2 text-[8px] leading-relaxed text-red-200/65">{meter.error}</p>}
      </PanelSection>
      <PanelSection title="Montaje automático" description="Cambios de clip temporizados; desactívalo para dejar solo los cortes por pico.">
        <ToggleRow label="Montaje automático" description="Todas las pistas en reproducción; cada una usa su biblioteca." checked={audio.autoCut} onCheckedChange={(autoCut) => patchAudio({ autoCut })} icon={<Activity className="size-3" />} />
        <ControlSlider label="Duración mínima del fragmento" value={audio.cutMinSeconds} min={0.05} max={30} step={0.05} defaultValue={1} onChange={(cutMinSeconds) => patchAudio({ cutMinSeconds, cutMaxSeconds: Math.max(cutMinSeconds, audio.cutMaxSeconds) })} format={(value) => `${Number(value.toFixed(2))} s`} />
        <ControlSlider label="Duración máxima del fragmento" value={audio.cutMaxSeconds} min={audio.cutMinSeconds} max={30} step={0.05} defaultValue={5} onChange={(cutMaxSeconds) => patchAudio({ cutMaxSeconds })} format={(value) => `${Number(value.toFixed(2))} s`} />
      </PanelSection>
      <PanelSection title="Cortes por pico" description="El nivel de la banda seleccionada adelanta el corte, aunque el montaje temporizado esté apagado.">
        <ToggleRow label="Cortar al detectar picos" description="Corta todas las pistas en reproducción con sus propias bibliotecas." checked={audio.cutOnPeak} onCheckedChange={(cutOnPeak) => patchAudio({ cutOnPeak })} icon={<AudioLines className="size-3" />} />
        <ControlSlider label={`Umbral de corte · ${audio.band === "low" ? "Bajos" : audio.band === "mid" ? "Medios" : "Altos"}`} value={audio.peakThreshold} min={0} max={1} step={0.01} defaultValue={0.55} disabled={!audio.enabled || !audio.cutOnPeak} onChange={(peakThreshold) => patchAudio({ peakThreshold })} format={percent} />
        <ControlSlider label="Enfriamiento entre cortes" value={audio.peakCooldownMs} min={10} max={2000} step={10} defaultValue={80} disabled={!audio.enabled || !audio.cutOnPeak} onChange={(peakCooldownMs) => patchAudio({ peakCooldownMs })} format={(value) => `${Math.round(value)} ms`} />
        <p className="text-[9px] leading-relaxed text-white/38">El enfriamiento evita repetir cortes por un mismo pico; no cambia la duración mínima de los fragmentos.</p>
      </PanelSection>
    </>
  );
}

function OutputDimensions({
  width,
  height,
  patchOutput,
}: {
  width: number;
  height: number;
  patchOutput: (patch: { width?: number; height?: number }) => void;
}) {
  const [widthText, setWidthText] = useState(String(width));
  const [heightText, setHeightText] = useState(String(height));

  useEffect(() => setWidthText(String(width)), [width]);
  useEffect(() => setHeightText(String(height)), [height]);

  const commitWidth = () => {
    const value = Number(widthText);
    if (!Number.isFinite(value) || value <= 0) {
      setWidthText(String(width));
      return;
    }
    const next = clampOutputDimension(value, 320, 7680);
    setWidthText(String(next));
    patchOutput({ width: next });
  };
  const commitHeight = () => {
    const value = Number(heightText);
    if (!Number.isFinite(value) || value <= 0) {
      setHeightText(String(height));
      return;
    }
    const next = clampOutputDimension(value, 180, 4320);
    setHeightText(String(next));
    patchOutput({ height: next });
  };

  return (
    <div className="mt-2 grid grid-cols-2 gap-2">
      <label className="grid gap-1 text-[8px] uppercase tracking-widest text-white/30">Ancho (px)
        <input type="number" min={320} max={7680} step={2} value={widthText} onChange={(event) => setWidthText(event.currentTarget.value)} onBlur={commitWidth} className="h-8 w-full rounded border border-white/10 bg-white/[0.035] px-2 font-mono text-[10px] text-white/75 outline-none focus:border-white/30" />
      </label>
      <label className="grid gap-1 text-[8px] uppercase tracking-widest text-white/30">Alto (px)
        <input type="number" min={180} max={4320} step={2} value={heightText} onChange={(event) => setHeightText(event.currentTarget.value)} onBlur={commitHeight} className="h-8 w-full rounded border border-white/10 bg-white/[0.035] px-2 font-mono text-[10px] text-white/75 outline-none focus:border-white/30" />
      </label>
    </div>
  );
}

function OutputPanel() {
  const output = useAppStore((state) => state.output);
  const recording = useAppStore((state) => state.recording);
  const patchOutput = useAppStore((state) => state.patchOutput);
  const stats = useAppStore((state) => state.engineStats);
  const setStatus = useAppStore((state) => state.setStatus);
  const resolution = `${output.width}x${output.height}`;
  return (
    <>
      <PanelSection title="Resolución de salida" description="Canvas, preview, Output y grabacion usan estas dimensiones.">
        <Button className="mb-1 w-full" onClick={() => void focusOutputWindow().catch((error) => setStatus(String(error)))}><ExternalLink /> Abrir ventana de salida</Button>
        <div className="mb-3 grid grid-cols-2 gap-1">
          <Button variant="ghost" size="sm" onClick={() => void cycleOutputMonitor().catch((error) => setStatus(String(error)))} title="Mover Output al siguiente monitor"><Move /> Monitor</Button>
          <Button variant="ghost" size="sm" onClick={() => void toggleOutputFullscreen().catch((error) => setStatus(String(error)))} title="Pantalla completa de Output"><Expand /> Pantalla completa</Button>
        </div>
        <Select value={resolution} onValueChange={(value) => { const [width, height] = value.split("x").map(Number); patchOutput({ width, height }); }}>
          <SelectTrigger><SelectValue placeholder={`${output.width} × ${output.height} · Personalizada`} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="1280x720">HD · 1280×720</SelectItem>
            <SelectItem value="1920x1080">Full HD · 1920×1080</SelectItem>
            <SelectItem value="2560x1440">QHD · 2560×1440</SelectItem>
            <SelectItem value="3840x2160">4K · 3840×2160</SelectItem>
            <SelectItem value="1080x1920">Vertical · 1080×1920</SelectItem>
            {!["1280x720", "1920x1080", "2560x1440", "3840x2160", "1080x1920"].includes(resolution) && <SelectItem value={resolution}>Personalizada · {output.width}×{output.height}</SelectItem>}
          </SelectContent>
        </Select>
        <OutputDimensions width={output.width} height={output.height} patchOutput={patchOutput} />
        <div className="mt-2 grid grid-cols-2 gap-1">
          {([30, 60] as const).map((fps) => <button key={fps} type="button" onClick={() => patchOutput({ fps })} className={cn("h-8 rounded border text-[9px] font-bold tracking-wider", output.fps === fps ? "border-white/25 bg-white text-black" : "border-white/8 text-white/38")}>{fps} FPS</button>)}
        </div>
      </PanelSection>
      <PanelSection title="Grabación" description="Graba exactamente la salida con esta resolución y FPS.">
        <Select value={output.recordingQuality} onValueChange={(recordingQuality) => patchOutput({ recordingQuality: recordingQuality as typeof output.recordingQuality })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="draft">Ligera · archivo pequeño</SelectItem><SelectItem value="standard">Estándar</SelectItem><SelectItem value="high">Alta calidad</SelectItem></SelectContent></Select>
        <label className="mt-3 block text-xs text-white/70" htmlFor="recording-audio-source">Audio del video exportado</label>
        <select id="recording-audio-source" disabled={recording} className="track-mix-mode mt-2 w-full !max-w-none" value={recordingAudioSource(output)} onChange={(event) => {
          const recordAudioSource = event.currentTarget.value as "song" | "system" | "silence";
          patchOutput({ recordAudioSource, recordSystemAudio: recordAudioSource === "system" });
        }}>
          <option value="song">Canción cargada</option>
          <option value="system">Audio de la computadora</option>
          <option value="silence">Silencio</option>
        </select>
        {recordingAudioSource(output) === "song" && <div className="mt-2 grid gap-2">
          <Button variant="outline" disabled={recording} onClick={async () => {
            try {
              const song = await chooseRecordingSong();
              if (song) {
                if (output.recordSongPath?.startsWith("blob:")) URL.revokeObjectURL(output.recordSongPath);
                patchOutput({ recordSongPath: song.path, recordSongName: song.name });
              }
            } catch (error) {
              useAppStore.getState().setStatus(`No se pudo cargar la canción: ${error instanceof Error ? error.message : String(error)}`);
            }
          }}>{output.recordSongPath ? "Cambiar canción" : "Cargar canción"}</Button>
          <p className="break-words text-xs text-white/60">{output.recordSongName ?? "Carga un archivo de audio antes de grabar."}</p>
          <ToggleRow label="Repetir canción" disabled={recording} checked={output.recordSongLoop ?? true} onCheckedChange={(recordSongLoop) => patchOutput({ recordSongLoop })} />
          <p className="text-xs text-white/60">Empieza desde el principio al grabar. Sin repetición, el resto del clip queda en silencio cuando termina.</p>
        </div>}
        <p className="mt-2 text-xs text-white/60">Los videos de las pistas y la capa superpuesta siempre están silenciados.</p>
      </PanelSection>
      <PanelSection title="Vista previa">
        <Select value={String(output.previewScale)} onValueChange={(value) => patchOutput({ previewScale: Number(value) })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="0">Ajustar a la ventana</SelectItem><SelectItem value="0.25">Tamaño real al 25%</SelectItem><SelectItem value="0.5">Tamaño real al 50%</SelectItem><SelectItem value="1">Tamaño real al 100%</SelectItem></SelectContent></Select>
        <ToggleRow label="Mostrar información" description="No forma parte del canvas grabado." checked={output.showHud} onCheckedChange={(showHud) => patchOutput({ showHud })} />
        <ToggleRow label="Guías de margen" checked={output.safeArea} onCheckedChange={(safeArea) => patchOutput({ safeArea })} />
      </PanelSection>
      <details className="advanced-settings"><summary>Diagnóstico y rendimiento</summary><PanelSection title="GPU telemetry">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 font-mono text-[8px]">
          <dt className="text-white/25">RENDER</dt><dd className="truncate text-right text-white/55">{stats.renderer}</dd>
          <dt className="text-white/25">PREVIEW</dt><dd className="text-right text-white/55">{stats.width}×{stats.height}</dd>
          <dt className="text-white/25">FPS</dt><dd className="text-right text-white/55">{stats.fps.toFixed(1)}</dd>
          <dt className="text-white/25">DROPPED</dt><dd className="text-right text-white/55">{stats.droppedFrames}</dd>
        </dl>
      </PanelSection>
      </details><PanelSection title="Procesamiento local">
        <div className="flex gap-2 rounded border border-white/8 bg-white/[0.025] p-2.5"><CircleOff className="mt-0.5 size-3 shrink-0 text-white/38" /><p className="text-[8px] leading-relaxed text-white/30">Sin nube, cuenta ni subida. Toda la señal se procesa dentro de esta máquina.</p></div>
      </PanelSection>
    </>
  );
}

export function InspectorPanel() {
  const activeTrackName = useAppStore((state) => state.tracks.find((track) => track.id === state.activeDeck)?.name ?? "Pista");
  return (
    <aside id="inspector-panel" className="flex min-h-0 min-w-0 flex-col overflow-hidden border-l border-white/[0.075] bg-[#0c0c0c]">
      <PresetHeader />
      <div className="inspector-effect-target" aria-live="polite">
        <span>Efectos · pista</span><strong title={activeTrackName}>{activeTrackName}</strong>
      </div>
      <Tabs defaultValue="effects" className="flex min-h-0 flex-1 flex-col">
        <div className="border-b border-white/[0.075] p-1.5">
          <TabsList className="inspector-tabs-list grid h-auto w-full grid-cols-5">
            <TabsTrigger value="effects"><Sparkles className="mr-1 size-2.5" /> Efectos</TabsTrigger>
            <TabsTrigger value="layer"><Layers3 className="mr-1 size-2.5" /> Capa</TabsTrigger>
            <TabsTrigger value="audio"><AudioLines className="mr-1 size-2.5" /> Audio</TabsTrigger>
            <TabsTrigger value="chaos"><Zap className="mr-1 size-2.5" /> CAOS</TabsTrigger>
            <TabsTrigger value="output"><ExternalLink className="mr-1 size-2.5" /> Salida</TabsTrigger>
          </TabsList>
        </div>
        <ScrollArea className="inspector-scroll min-h-0 min-w-0 flex-1">
          <TabsContent value="effects"><DitherPanel /><details className="advanced-settings" open><summary>Movimiento, color y textura</summary><LookPanel /></details></TabsContent>
          <TabsContent value="layer"><OverlayPanel /></TabsContent>
          <TabsContent value="audio"><AudioPanel /></TabsContent>
          <TabsContent value="chaos"><ChaosPanel /></TabsContent>
          <TabsContent value="output"><OutputPanel /></TabsContent>
        </ScrollArea>
      </Tabs>
    </aside>
  );
}
