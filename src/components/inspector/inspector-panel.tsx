import { Activity, AudioLines, CircleOff, Expand, ExternalLink, Image as ImageIcon, Layers3, Move, Plus, Radio, RotateCcw, Save, Sparkles, Trash2, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { ControlSlider } from "@/components/controls/control-slider";
import { PanelSection } from "@/components/controls/panel-section";
import { ToggleRow } from "@/components/controls/toggle-row";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DEFAULT_VISUAL, DITHER_MODES, FACTORY_PRESETS, PALETTES } from "@/lib/constants";
import { CLASSIC_ALGORITHMS } from "@/engine/classic";
import { chooseOverlay, cycleOutputMonitor, focusOutputWindow, toggleOutputFullscreen } from "@/lib/desktop";
import { basename, cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import type { AudioBand, DitherMode } from "@/types";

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
  const resetVisual = useAppStore((state) => state.resetVisual);
  const setStatus = useAppStore((state) => state.setStatus);
  const presets = [...FACTORY_PRESETS, ...customPresets];
  return (
    <div className="border-b border-white/[0.075] p-2.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="mono-label text-white/64">Escena / look</span>
        <div className="flex gap-0.5">
          <Button variant="ghost" size="icon-sm" title="Guardar look" onClick={() => {
            const name = window.prompt("Nombre del preset", `Look ${customPresets.length + 1}`);
            if (name !== null) savePreset(name);
          }}><Save /></Button>
          <Button variant="ghost" size="icon-sm" title="Restablecer" onClick={resetVisual}><RotateCcw /></Button>
        </div>
      </div>
      <Select onValueChange={(id) => {
        const preset = presets.find((item) => item.id === id);
        if (preset) { applyPreset(preset); setStatus(`LOOK · ${preset.name}`); }
      }}>
        <SelectTrigger><SelectValue placeholder="Seleccionar preset…" /></SelectTrigger>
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
  const overlay = useAppStore((state) => state.overlay);
  const patchOverlay = useAppStore((state) => state.patchOverlay);
  const setStatus = useAppStore((state) => state.setStatus);

  const loadOverlay = async () => {
    try {
      const path = await chooseOverlay();
      if (path) patchOverlay({ mediaPath: path, enabled: true });
    } catch (error) { setStatus(String(error)); }
  };

  return (
    <>
      <PanelSection title="Transform" description="Movimiento base y modulación de señal.">
        <ControlSlider label="Zoom base" value={visual.zoom} min={1} max={2.5} step={0.01} defaultValue={DEFAULT_VISUAL.zoom} onChange={(zoom) => patchVisual({ zoom })} format={(value) => `${value.toFixed(2)}×`} />
        <ControlSlider label="Zoom por audio" value={visual.audioZoom} min={0} max={1.2} defaultValue={DEFAULT_VISUAL.audioZoom} onChange={(audioZoom) => patchVisual({ audioZoom })} format={percent} />
        <ControlSlider label="Shake" value={visual.shake} min={0} max={1} defaultValue={DEFAULT_VISUAL.shake} onChange={(shake) => patchVisual({ shake })} format={percent} />
      </PanelSection>

      <PanelSection title="Tone" description="Preproceso antes del dithering.">
        <ControlSlider label="Contraste" value={visual.contrast} min={0.3} max={2.5} defaultValue={DEFAULT_VISUAL.contrast} onChange={(contrast) => patchVisual({ contrast })} format={(value) => `${value.toFixed(2)}×`} />
        <ControlSlider label="Brillo" value={visual.brightness} min={-0.5} max={0.5} defaultValue={DEFAULT_VISUAL.brightness} onChange={(brightness) => patchVisual({ brightness })} format={signedPercent} />
        <ControlSlider label="Saturación" value={visual.saturation} min={0} max={2} defaultValue={DEFAULT_VISUAL.saturation} onChange={(saturation) => patchVisual({ saturation })} format={percent} />
        <ToggleRow label="Monocromo" checked={visual.monochrome} onCheckedChange={(monochrome) => patchVisual({ monochrome })} />
      </PanelSection>

      <PanelSection title="Signal damage" description="Todos los parámetros operan en GPU.">
        <ControlSlider label="RGB split" value={visual.rgbSplit} min={0} max={1} defaultValue={DEFAULT_VISUAL.rgbSplit} onChange={(rgbSplit) => patchVisual({ rgbSplit })} format={percent} />
        <ControlSlider label="Glitch slices" value={visual.glitch} min={0} max={1} defaultValue={DEFAULT_VISUAL.glitch} onChange={(glitch) => patchVisual({ glitch })} format={percent} />
        <ControlSlider label="Smear / feedback" value={visual.feedback} min={0} max={1} defaultValue={DEFAULT_VISUAL.feedback} onChange={(feedback) => patchVisual({ feedback })} format={percent} />
        <ControlSlider label="Scanlines" value={visual.scanlines} min={0} max={1} defaultValue={DEFAULT_VISUAL.scanlines} onChange={(scanlines) => patchVisual({ scanlines })} format={percent} />
        <ControlSlider label="Noise" value={visual.noise} min={0} max={1} defaultValue={DEFAULT_VISUAL.noise} onChange={(noise) => patchVisual({ noise })} format={percent} />
        <ControlSlider label="Vignette" value={visual.vignette} min={0} max={1} defaultValue={DEFAULT_VISUAL.vignette} onChange={(vignette) => patchVisual({ vignette })} format={percent} />
      </PanelSection>

      <PanelSection
        className="-order-1"
        title="Logo / mascara negativa"
        description="PNG o WebP: logo negativo con movimiento reactivo."
        action={<Button variant="ghost" size="icon-sm" onClick={loadOverlay} title="Cargar máscara"><Plus /></Button>}
      >
        {overlay.mediaPath ? (
          <div className="mb-3 flex items-center gap-2 rounded border border-white/9 bg-white/[0.025] p-2">
            <div className="flex size-7 items-center justify-center rounded bg-white/6 text-white/42"><ImageIcon className="size-3.5" /></div>
            <span className="min-w-0 flex-1 truncate text-[9px] text-white/57">{basename(overlay.mediaPath)}</span>
            <Button variant="ghost" size="icon-sm" onClick={() => patchOverlay({ mediaPath: null, enabled: false })}><Trash2 /></Button>
          </div>
        ) : (
          <button type="button" onClick={loadOverlay} className="mb-3 flex h-16 w-full flex-col items-center justify-center rounded border border-dashed border-white/12 text-white/28 transition hover:border-white/25 hover:text-white/55">
            <ImageIcon className="mb-1 size-4" /><span className="text-[9px]">Cargar logo / máscara</span>
          </button>
        )}
        <ToggleRow label="Logo activo" checked={overlay.enabled} disabled={!overlay.mediaPath} onCheckedChange={(enabled) => patchOverlay({ enabled })} />
        <ToggleRow label="Negativo del video" description="Invierte el video dentro del logo." checked={overlay.negative} onCheckedChange={(negative) => patchOverlay({ negative })} />
        <ToggleRow label="Extraer silueta" description="Elimina un fondo solido del PNG." checked={overlay.singleColor} onCheckedChange={(singleColor) => patchOverlay({ singleColor })} />
        {overlay.singleColor && <ControlSlider label="Tolerancia de fondo" value={overlay.tolerance} min={0.01} max={0.5} defaultValue={0.11} onChange={(tolerance) => patchOverlay({ tolerance })} format={percent} />}
        <ControlSlider label="Intensidad" value={overlay.opacity} min={0} max={1} defaultValue={1} onChange={(opacity) => patchOverlay({ opacity })} format={percent} />
        <ControlSlider label="Tamaño" value={overlay.scale} min={0.02} max={1.5} defaultValue={0.28} onChange={(scale) => patchOverlay({ scale })} format={percent} />
        <div className="grid grid-cols-2 gap-3"><ControlSlider label="Posición X" value={overlay.x} min={0} max={1} defaultValue={0.5} onChange={(x) => patchOverlay({ x })} format={percent} /><ControlSlider label="Posición Y" value={overlay.y} min={0} max={1} defaultValue={0.5} onChange={(y) => patchOverlay({ y })} format={percent} /></div>
        <ToggleRow label="Reaccionar al audio" description="Movimiento y temblor en cada golpe." checked={overlay.audioMotion > 0} onCheckedChange={(enabled) => patchOverlay({ audioMotion: enabled ? 0.35 : 0 })} />
        <ControlSlider label="Movimiento / temblor" value={overlay.audioMotion} min={0} max={1} defaultValue={0.35} disabled={overlay.audioMotion === 0} onChange={(audioMotion) => patchOverlay({ audioMotion })} format={percent} />
      </PanelSection>
    </>
  );
}

function DitherPanel() {
  const visual = useAppStore((state) => state.visual);
  const patchVisual = useAppStore((state) => state.patchVisual);
  const current = DITHER_MODES.find((mode) => mode.id === visual.ditherMode);
  return (
    <>
      <PanelSection title="Algorithm" description="Ports GLSL optimizados para video en vivo." action={<span className="rounded-sm border border-white/12 px-1.5 py-1 font-mono text-[7px] tracking-wider text-white/40">GPU 60</span>}>
        <Select value={visual.ditherMode} onValueChange={(ditherMode) => patchVisual({ ditherMode: ditherMode as DitherMode, classicAlgorithm: null })}>
          <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
          <SelectContent>
            {["Base", "Clásico", "Ordenado", "Estocástico", "Experimental"].map((group) => (
              <SelectGroup key={group}><SelectLabel>{group}</SelectLabel>{DITHER_MODES.filter((mode) => mode.group === group).map((mode) => <SelectItem key={mode.id} value={mode.id}>{mode.label}</SelectItem>)}</SelectGroup>
            ))}
          </SelectContent>
        </Select>
        <div className="mt-2.5 flex items-center gap-2 rounded border border-white/[0.065] bg-black/30 p-2 text-[9px] text-white/36"><Zap className="size-3 text-white/55" /> {current?.label} · realtime shader</div>
        <ControlSlider label="Umbral" value={visual.threshold} min={0} max={1} defaultValue={0.5} onChange={(threshold) => patchVisual({ threshold })} format={percent} />
        <ControlSlider label="Tamaño de celda" value={visual.pixelSize} min={1} max={32} step={1} defaultValue={3} onChange={(pixelSize) => patchVisual({ pixelSize })} format={(value) => `${value}px`} />
        <ToggleRow label="Invertir salida" checked={visual.invert} onCheckedChange={(invert) => patchVisual({ invert })} />
      </PanelSection>
      <PanelSection title="Palette" description="Cuantización hasta 16 colores.">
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
      </PanelSection>
      <PanelSection title="Classic CPU" description="Los 30 algoritmos originales, aislados en Worker y con último frame válido.">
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
      </PanelSection>
    </>
  );
}

function Meter({ label, value }: { label: string; value: number }) {
  return <div><div className="mb-1 flex justify-between font-mono text-[8px] uppercase text-white/28"><span>{label}</span><span>{Math.round(value * 100)}</span></div><div className="h-1 overflow-hidden rounded bg-white/7"><div className="h-full bg-white transition-[width] duration-75" style={{ width: `${Math.min(100, value * 100)}%` }} /></div></div>;
}

function AudioPanel() {
  const audio = useAppStore((state) => state.audio);
  const meter = useAppStore((state) => state.audioMeter);
  const devices = useAppStore((state) => state.audioDevices);
  const patchAudio = useAppStore((state) => state.patchAudio);
  return (
    <>
      <PanelSection title="System loopback" description="WASAPI nativo · la música nunca sale del equipo." action={<span className={cn("signal-dot mt-1", audio.enabled && !meter.error ? "text-white/75" : "text-white/18")} />}>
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
      <PanelSection title="Live signal" action={meter.peak ? <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[7px] font-black text-black">PEAK</span> : undefined}>
        <div className="space-y-3"><Meter label="Input" value={meter.level} /><Meter label="Low" value={meter.low} /><Meter label="Mid" value={meter.mid} /><Meter label="High" value={meter.high} /></div>
        {meter.deviceName && <p className="mt-3 truncate font-mono text-[7px] text-white/24">{meter.deviceName}</p>}
        {meter.error && <p className="mt-3 rounded border border-red-400/20 bg-red-500/7 p-2 text-[8px] leading-relaxed text-red-200/65">{meter.error}</p>}
      </PanelSection>
      <PanelSection title="Edit logic" description="Hereda el montaje musical de Glitchr v1.">
        <ToggleRow label="Auto cut" description="Alterna A/B según energía y deadlines." checked={audio.autoCut} onCheckedChange={(autoCut) => patchAudio({ autoCut })} icon={<Activity className="size-3" />} />
        <ToggleRow label="Cortar en picos" checked={audio.cutOnPeak} onCheckedChange={(cutOnPeak) => patchAudio({ cutOnPeak })} icon={<AudioLines className="size-3" />} />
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
  const patchOutput = useAppStore((state) => state.patchOutput);
  const stats = useAppStore((state) => state.engineStats);
  const setStatus = useAppStore((state) => state.setStatus);
  const resolution = `${output.width}x${output.height}`;
  return (
    <>
      <PanelSection title="Resolucion de salida" description="Canvas, preview, Output y grabacion usan estas dimensiones.">
        <Button className="mb-1 w-full" onClick={() => void focusOutputWindow().catch((error) => setStatus(String(error)))}><ExternalLink /> Abrir / enfocar Output</Button>
        <div className="mb-3 grid grid-cols-2 gap-1">
          <Button variant="ghost" size="sm" onClick={() => void cycleOutputMonitor().catch((error) => setStatus(String(error)))} title="Mover Output al siguiente monitor"><Move /> Monitor</Button>
          <Button variant="ghost" size="sm" onClick={() => void toggleOutputFullscreen().catch((error) => setStatus(String(error)))} title="Pantalla completa de Output"><Expand /> Fullscreen</Button>
        </div>
        <Select value={resolution} onValueChange={(value) => { const [width, height] = value.split("x").map(Number); patchOutput({ width, height }); }}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="1280x720">HD · 1280×720</SelectItem>
            <SelectItem value="1920x1080">Full HD · 1920×1080</SelectItem>
            <SelectItem value="2560x1440">QHD · 2560×1440</SelectItem>
            <SelectItem value="3840x2160">4K · 3840×2160</SelectItem>
            <SelectItem value="1080x1920">Vertical · 1080×1920</SelectItem>
          </SelectContent>
        </Select>
        <OutputDimensions width={output.width} height={output.height} patchOutput={patchOutput} />
        <div className="mt-2 grid grid-cols-2 gap-1">
          {([30, 60] as const).map((fps) => <button key={fps} type="button" onClick={() => patchOutput({ fps })} className={cn("h-8 rounded border text-[9px] font-bold tracking-wider", output.fps === fps ? "border-white/25 bg-white text-black" : "border-white/8 text-white/38")}>{fps} FPS</button>)}
        </div>
      </PanelSection>
      <PanelSection title="Guides">
        <ToggleRow label="Monitor HUD" description="No forma parte del canvas grabado." checked={output.showHud} onCheckedChange={(showHud) => patchOutput({ showHud })} />
        <ToggleRow label="Safe area" checked={output.safeArea} onCheckedChange={(safeArea) => patchOutput({ safeArea })} />
      </PanelSection>
      <PanelSection title="GPU telemetry">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 font-mono text-[8px]">
          <dt className="text-white/25">RENDER</dt><dd className="truncate text-right text-white/55">{stats.renderer}</dd>
          <dt className="text-white/25">PREVIEW</dt><dd className="text-right text-white/55">{stats.width}×{stats.height}</dd>
          <dt className="text-white/25">FPS</dt><dd className="text-right text-white/55">{stats.fps.toFixed(1)}</dd>
          <dt className="text-white/25">DROPPED</dt><dd className="text-right text-white/55">{stats.droppedFrames}</dd>
        </dl>
      </PanelSection>
      <PanelSection title="Local first">
        <div className="flex gap-2 rounded border border-white/8 bg-white/[0.025] p-2.5"><CircleOff className="mt-0.5 size-3 shrink-0 text-white/38" /><p className="text-[8px] leading-relaxed text-white/30">Sin nube, cuenta ni subida. Toda la señal se procesa dentro de esta máquina.</p></div>
      </PanelSection>
    </>
  );
}

export function InspectorPanel() {
  return (
    <aside className="flex min-h-0 flex-col border-l border-white/[0.075] bg-[#0c0c0c]">
      <PresetHeader />
      <Tabs defaultValue="look" className="flex min-h-0 flex-1 flex-col">
        <div className="border-b border-white/[0.075] p-1.5">
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="look"><Sparkles className="mr-1 size-2.5" /> Look</TabsTrigger>
            <TabsTrigger value="dither"><Layers3 className="mr-1 size-2.5" /> Dither</TabsTrigger>
            <TabsTrigger value="audio"><AudioLines className="mr-1 size-2.5" /> Audio</TabsTrigger>
            <TabsTrigger value="output"><ExternalLink className="mr-1 size-2.5" /> Output</TabsTrigger>
          </TabsList>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <TabsContent value="look" className="flex flex-col"><LookPanel /></TabsContent>
          <TabsContent value="dither"><DitherPanel /></TabsContent>
          <TabsContent value="audio"><AudioPanel /></TabsContent>
          <TabsContent value="output"><OutputPanel /></TabsContent>
        </ScrollArea>
      </Tabs>
    </aside>
  );
}
