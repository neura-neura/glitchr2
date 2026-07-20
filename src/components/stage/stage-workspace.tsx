import { Expand, ExternalLink, Pause, Play, RefreshCw, Shuffle, SkipForward, Square, Video } from "lucide-react";
import { forwardRef, useImperativeHandle, useMemo, useRef } from "react";
import { VisualCanvas } from "@/components/stage/visual-canvas";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { useCanvasRecorder } from "@/hooks/use-canvas-recorder";
import { focusOutputWindow, toggleOutputFullscreen } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import type { DeckId, DeckState, MediaItem } from "@/types";

interface DeckHeaderProps {
  id: DeckId;
  deck: DeckState;
  item: MediaItem | null;
}

function DeckHeader({ id, deck, item }: DeckHeaderProps) {
  const activeDeck = useAppStore((state) => state.activeDeck);
  const setActiveDeck = useAppStore((state) => state.setActiveDeck);
  const patchDeck = useAppStore((state) => state.patchDeck);
  const nextMedia = useAppStore((state) => state.nextMedia);
  const accent = id === "a";
  return (
    <button
      type="button"
      onClick={() => setActiveDeck(id)}
      className={cn("flex min-w-0 flex-1 items-center gap-2.5 rounded-md border px-2.5 py-2 text-left transition", activeDeck === id ? "border-white/23 bg-white/[0.065]" : "border-white/[0.065] bg-black/20 hover:border-white/13")}
    >
      <span className={cn("flex size-6 shrink-0 items-center justify-center rounded text-[10px] font-black", accent ? "bg-white text-black" : "border border-white/35 text-white")}>{id.toUpperCase()}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[10px] font-medium text-white/72">{item?.name ?? "Sin fuente"}</span>
        <span className="mt-0.5 block font-mono text-[8px] uppercase tracking-widest text-white/25">{item?.kind ?? "standby"} · {deck.speed.toFixed(2)}×</span>
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        <span
          role="button"
          tabIndex={0}
          title={deck.playing ? "Pausa" : "Play"}
          onClick={(event) => { event.stopPropagation(); patchDeck(id, { playing: !deck.playing }); }}
          className="flex size-6 items-center justify-center rounded text-white/38 hover:bg-white/8 hover:text-white"
        >
          {deck.playing ? <Pause className="size-3" /> : <Play className="size-3" />}
        </span>
        <span
          role="button"
          tabIndex={0}
          title="Siguiente fuente"
          onClick={(event) => { event.stopPropagation(); nextMedia(id, false); }}
          className="flex size-6 items-center justify-center rounded text-white/38 hover:bg-white/8 hover:text-white"
        >
          <SkipForward className="size-3" />
        </span>
        <span
          role="button"
          tabIndex={0}
          title="Fuente aleatoria"
          onClick={(event) => { event.stopPropagation(); nextMedia(id, true); }}
          className="flex size-6 items-center justify-center rounded text-white/38 hover:bg-white/8 hover:text-white"
        >
          <Shuffle className="size-3" />
        </span>
      </span>
    </button>
  );
}

export interface StageWorkspaceHandle {
  canvas: HTMLCanvasElement | null;
  toggleRecording: () => void;
  screenshot: () => void;
}

export const StageWorkspace = forwardRef<StageWorkspaceHandle>((_, ref) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { start, stop, screenshot } = useCanvasRecorder(canvasRef);
  const {
    media,
    deckA,
    deckB,
    crossfader,
    setCrossfader,
    output,
    engineStats,
    audioMeter,
    audio,
    recording,
    patchAudio,
    panicBypass,
    setStatus,
  } = useAppStore();
  const mediaA = useMemo(() => media.find((item) => item.id === deckA.mediaId) ?? null, [media, deckA.mediaId]);
  const mediaB = useMemo(() => media.find((item) => item.id === deckB.mediaId) ?? null, [media, deckB.mediaId]);

  const toggleRecording = () => { if (recording) void stop(); else start(); };
  useImperativeHandle(ref, () => ({ canvas: canvasRef.current, toggleRecording, screenshot: () => { void screenshot(); } }));

  const outputAspect = `${output.width} / ${output.height}`;
  return (
    <section className="panel-grid flex min-h-0 flex-col bg-[#090909]">
      <div className="grid grid-cols-2 gap-2 border-b border-white/[0.075] p-2.5">
        <DeckHeader id="a" deck={deckA} item={mediaA} />
        <DeckHeader id="b" deck={deckB} item={mediaB} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-5 py-4">
        <div className="relative w-full max-w-[1120px]" style={{ aspectRatio: outputAspect }}>
          <div className="stage-shadow absolute inset-0 overflow-hidden rounded-sm bg-black">
            <VisualCanvas ref={canvasRef} mode="preview" />
          </div>
          <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5 rounded-sm bg-black/68 px-1.5 py-1 font-mono text-[8px] uppercase tracking-widest text-white/48 backdrop-blur-sm">
            <span className="signal-dot text-white/58" /> PREVIEW / {engineStats.width}×{engineStats.height}
          </div>
          {recording && (
            <div className="pointer-events-none absolute right-2.5 top-2.5 flex items-center gap-1.5 rounded-sm bg-black/76 px-2 py-1 font-mono text-[8px] font-bold tracking-widest text-white backdrop-blur-sm">
              <span className="record-pulse size-1.5 rounded-full bg-red-500" /> REC
            </div>
          )}
          <div className="pointer-events-none absolute bottom-2.5 right-2.5 rounded-sm bg-black/62 px-1.5 py-1 font-mono text-[8px] text-white/38 backdrop-blur-sm">
            {engineStats.fps.toFixed(1)} FPS
          </div>
        </div>
      </div>

      <div className="border-t border-white/[0.075] bg-[#0b0b0b]/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-[1120px] items-center gap-3">
          <div className="hidden min-w-28 items-center gap-1.5 xl:flex">
            <span className={cn("signal-dot", audioMeter.error ? "text-red-400" : audio.enabled ? "text-white/70" : "text-white/18")} />
            <span className="font-mono text-[8px] uppercase tracking-wider text-white/35">{audio.enabled ? audio.band : "audio off"}</span>
          </div>
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="font-mono text-[9px] font-bold text-white/78">A</span>
            <Slider value={[crossfader]} min={0} max={1} step={0.001} onValueChange={([value]) => setCrossfader(value)} className="h-5" />
            <span className="font-mono text-[9px] font-bold text-white/78">B</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant={audio.autoCut ? "secondary" : "ghost"} size="sm" onClick={() => patchAudio({ autoCut: !audio.autoCut })} title="Montaje automático"><RefreshCw /> Auto</Button>
            <Button variant="ghost" size="icon-sm" onClick={panicBypass} title="Panic / bypass"><Square /></Button>
            <Button variant="ghost" size="icon-sm" onClick={() => void screenshot()} title="Capturar PNG"><Video /></Button>
            <Button variant={recording ? "destructive" : "ghost"} size="icon-sm" onClick={toggleRecording} title={recording ? "Detener grabación" : "Grabar salida"}>
              {recording ? <Square className="fill-current" /> : <span className="size-2.5 rounded-full border border-current" />}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void focusOutputWindow().catch((error) => setStatus(String(error)))}><ExternalLink /> Output</Button>
            <Button variant="ghost" size="icon-sm" onClick={() => void toggleOutputFullscreen().catch((error) => setStatus(String(error)))} title="Pantalla completa de Output"><Expand /></Button>
          </div>
        </div>
      </div>
    </section>
  );
});
StageWorkspace.displayName = "StageWorkspace";
