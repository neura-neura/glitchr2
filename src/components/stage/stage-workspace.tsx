import { Camera, Download, Pause, Play, Plus, Shuffle, SkipForward, Square, Trash2 } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { STUTTER_EVENT, VisualCanvas } from "@/components/stage/visual-canvas";
import { SongProcessing } from "@/components/stage/song-processing";
import { SubtitleOverlayEditor } from "@/components/subtitles/subtitle-overlay-editor";
import { SubtitleTimelineDock } from "@/components/subtitles/subtitle-timeline";
import "@/components/subtitles/subtitle-editor.css";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { useCanvasRecorder } from "@/hooks/use-canvas-recorder";
import { RANDOMIZE_TRACKS_EVENT } from "@/hooks/use-auto-cuts";
import type { RecordingRecovery } from "@/lib/recording-sink";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import type { MediaItem, TrackState } from "@/types";
import { useShallow } from "zustand/react/shallow";

function formatRecoverySize(sizeBytes: number) {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${Math.round(sizeBytes / 1024)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function RecordingRecoveryList({
  recoveries,
  exportingId,
  onExport,
}: {
  recoveries: RecordingRecovery[];
  exportingId: string | null;
  onExport: (id: string) => void;
}) {
  if (!recoveries.length) return null;
  return (
    <section className="recording-recovery-panel" aria-labelledby="recording-recovery-title">
      <div className="recording-recovery-heading">
        <h3 id="recording-recovery-title" aria-live="polite">
          {recoveries.length === 1 ? "Grabación recuperable" : `${recoveries.length} grabaciones recuperables`}
        </h3>
        <span>Guarda los clips que no llegaron a exportarse.</span>
      </div>
      <div className="recording-recovery-list" role="list" aria-label="Exportar grabaciones recuperables">
        {recoveries.map((recovery) => (
          <div className="recording-recovery-item" role="listitem" key={recovery.id}>
            <div className="recording-recovery-details">
              <strong title={recovery.suggestedName}>{recovery.suggestedName}</strong>
              <small>{formatRecoverySize(recovery.sizeBytes)} · {new Date(recovery.savedAt).toLocaleString()}</small>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={exportingId !== null}
              aria-label={`Exportar grabación recuperada ${recovery.suggestedName}`}
              onClick={() => onExport(recovery.id)}
            >
              <Download aria-hidden="true" /> {exportingId === recovery.id ? "Exportando" : "Exportar"}
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

interface TrackCardProps {
  track: TrackState;
  index: number;
  item: MediaItem | null;
  active: boolean;
  trackCount: number;
}

function TrackCard({ track, index, item, active, trackCount }: TrackCardProps) {
  const { setActiveDeck, patchDeck, nextMedia, removeTrack, patchTrack } = useAppStore(useShallow((state) => ({
    setActiveDeck: state.setActiveDeck,
    patchDeck: state.patchDeck,
    nextMedia: state.nextMedia,
    removeTrack: state.removeTrack,
    patchTrack: state.patchTrack,
  })));
  const badge = track.id === "a" || track.id === "b" ? track.id.toUpperCase() : String(index + 1).padStart(2, "0");

  return (
    <article className={cn("track-card", active && "active")} aria-label={`Pista ${track.name}`} data-track-id={track.id}>
      <div className="track-card-heading">
        <button type="button" className="track-select" aria-pressed={active} onClick={() => setActiveDeck(track.id)} title={`Seleccionar ${track.name}`}>
          <strong className="track-card-badge">{badge}</strong>
          <span className="min-w-0 flex-1">
            <b className="track-card-name" title={track.name}>{track.name}</b>
            <small className="track-card-media" title={item?.name ?? "Sin medio asignado"}>{item?.name ?? "Sin medio asignado"}</small>
          </span>
        </button>
        <div className="track-card-actions">
          <Button variant="ghost" size="icon" disabled={!item} aria-label={track.deck.playing ? `Pausar ${track.name}` : `Reproducir ${track.name}`} onClick={() => patchDeck(track.id, { playing: !track.deck.playing })}>
            {track.deck.playing ? <Pause /> : <Play />}
          </Button>
          <Button variant="ghost" size="icon" disabled={!track.mediaIds.length} aria-label={`Siguiente clip de ${track.name}`} onClick={() => nextMedia(track.id, false)}><SkipForward /></Button>
          <Button variant="ghost" size="icon" disabled={!track.mediaIds.length} aria-label={`Clip aleatorio de ${track.name}`} onClick={() => nextMedia(track.id, true)}><Shuffle /></Button>
          <Button variant="ghost" size="icon" disabled={trackCount <= 1} aria-label={`Eliminar ${track.name}`} title={`Eliminar ${track.name}`} onClick={() => removeTrack(track.id)}><Trash2 /></Button>
        </div>
      </div>

      <div className="track-opacity-row">
        <span className="track-opacity-title">Opacidad</span>
        <Slider aria-label={`Opacidad de ${track.name}`} value={[track.opacity]} min={0} max={1} step={0.01} onValueChange={([opacity]) => patchTrack(track.id, { opacity })} />
        <output aria-label={`Opacidad actual de ${track.name}`}>{Math.round(track.opacity * 100)}%</output>
      </div>

      <details className="track-playback-settings">
        <summary>Reproducción</summary>
        <label>Velocidad
          <input type="number" min="0.25" max="3" step="0.05" value={track.deck.speed} onChange={(event) => patchDeck(track.id, { speed: Math.max(0.25, Math.min(3, Number(event.target.value) || 1)) })} />
        </label>
        <label><input type="checkbox" checked={track.deck.playbackMode === "loop"} onChange={(event) => patchDeck(track.id, { playbackMode: event.target.checked ? "loop" : "one-shot" })} /> Repetir en bucle</label>
      </details>
    </article>
  );
}

export interface StageWorkspaceHandle {
  canvas: HTMLCanvasElement | null;
  toggleRecording: () => void;
  screenshot: () => void;
}

export const StageWorkspace = forwardRef<StageWorkspaceHandle>((_, ref) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const trackStripRef = useRef<HTMLDivElement>(null);
  const renderedTrack = useRef<CanvasCaptureMediaStreamTrack | null>(null);
  const captureFrame = useCallback(() => renderedTrack.current?.requestFrame(), []);
  const { start, stop, screenshot, recoveries, exportRecovery } = useCanvasRecorder(canvasRef, renderedTrack);
  const [processingSong, setProcessingSong] = useState(false);
  const [stutterRate, setStutterRate] = useState(4);
  const [stuttering, setStuttering] = useState(false);
  const stutterRateRef = useRef(4);
  const sendStutter = useCallback((active: boolean) => {
    setStuttering(active);
    window.dispatchEvent(new CustomEvent(STUTTER_EVENT, { detail: { active, rate: stutterRateRef.current } }));
  }, []);
  useEffect(() => {
    const release = () => sendStutter(false);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("blur", release);
      window.dispatchEvent(new CustomEvent(STUTTER_EVENT, { detail: { active: false, rate: stutterRateRef.current } }));
    };
  }, [sendStutter]);
  const [exportingRecovery, setExportingRecovery] = useState<string | null>(null);
  const [randomTrackIds, setRandomTrackIds] = useState<string[]>([]);
  const patchOutput = useAppStore((state) => state.patchOutput);
  const {
    media,
    tracks,
    activeDeck,
    crossfader,
    setCrossfader,
    addTrack,
    output,
    engineStats,
    recording,
    panicBypass,
  } = useAppStore(useShallow((state) => ({
    media: state.media,
    tracks: state.tracks,
    activeDeck: state.activeDeck,
    crossfader: state.crossfader,
    setCrossfader: state.setCrossfader,
    addTrack: state.addTrack,
    output: state.output,
    engineStats: state.engineStats,
    recording: state.recording,
    panicBypass: state.panicBypass,
  })));

  const toggleRecording = () => { if (recording) void stop(); else if (!processingSong) void start(); };
  const exportSavedRecovery = async (id: string) => {
    setExportingRecovery(id);
    try {
      await exportRecovery(id);
    } catch (error) {
      useAppStore.getState().setStatus(`No se pudo exportar la recuperación: ${String(error)}`);
    } finally {
      setExportingRecovery(null);
    }
  };
  const createTrack = () => {
    const id = addTrack();
    useAppStore.getState().setActiveDeck(id);
  };
  useImperativeHandle(ref, () => ({ canvas: canvasRef.current, toggleRecording, screenshot: () => { void screenshot(); } }));

  const outputAspect = `${output.width} / ${output.height}`;
  const mediaById = useMemo(() => new Map(media.map((item) => [item.id, item])), [media]);
  useEffect(() => {
    const cards = trackStripRef.current?.querySelectorAll<HTMLElement>("[data-track-id]");
    const activeCard = cards ? [...cards].find((card) => card.dataset.trackId === activeDeck) : undefined;
    if (activeCard && typeof activeCard.scrollIntoView === "function") {
      activeCard.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  }, [activeDeck, tracks.length]);

  return (
    <section id="stage-panel" className="stage-workspace">
      <section className="track-strip" aria-labelledby="track-strip-title">
        <div className="track-strip-heading">
          <div className="min-w-0">
            <h2 id="track-strip-title" className="mono-label">Pistas</h2>
            <p>{tracks.length} pistas en la mezcla</p>
          </div>
          <Button variant="secondary" size="sm" onClick={createTrack}><Plus /> Añadir pista</Button>
        </div>
        <div ref={trackStripRef} className="track-strip-scroll" role="group" aria-label="Seleccionar y controlar pistas">
          {tracks.map((track, index) => (
            <TrackCard
              key={track.id}
              track={track}
              index={index}
              item={track.deck.mediaId ? mediaById.get(track.deck.mediaId) ?? null : null}
              active={track.id === activeDeck}
              trackCount={tracks.length}
            />
          ))}
        </div>
      </section>

      <details className="track-randomizer">
        <summary>Combinar clips de varias pistas</summary>
        <p>Selecciona las pistas: cada una elegirá un clip y un fragmento aleatorios de su biblioteca. Se mantienen sus efectos y el orden de capas.</p>
        <div className="track-randomizer-options">
          {tracks.map((track) => <label key={track.id}>
            <input type="checkbox" disabled={!track.mediaIds.length} checked={randomTrackIds.includes(track.id)} onChange={(event) => setRandomTrackIds((ids) => event.target.checked ? [...ids, track.id] : ids.filter((id) => id !== track.id))} />
            {track.name}
          </label>)}
          <Button variant="secondary" size="sm" onClick={() => setRandomTrackIds(tracks.filter((track) => track.mediaIds.length).map((track) => track.id))}>Seleccionar todas</Button>
          <Button size="sm" disabled={!tracks.some((track) => randomTrackIds.includes(track.id) && track.mediaIds.length)} onClick={() => {
            window.dispatchEvent(new CustomEvent(RANDOMIZE_TRACKS_EVENT, { detail: { trackIds: randomTrackIds } }));
            useAppStore.getState().setStatus("Preparando combinación aleatoria de las pistas seleccionadas");
          }}><Shuffle /> Combinar aleatoriamente</Button>
        </div>
      </details>

      <div className="preview-viewport">
        <div className="preview-frame subtitle-preview-frame" style={{ aspectRatio: outputAspect, width: output.previewScale === 0 ? `min(100cqw, ${100 * output.width / output.height}cqh)` : output.width * output.previewScale, maxWidth: output.previewScale === 0 ? "100%" : "none", flexShrink: 0 }}>
          <div className="stage-shadow absolute inset-0 overflow-hidden rounded-sm bg-black">
            <VisualCanvas ref={canvasRef} onFrame={captureFrame} />
          </div>
          <SubtitleOverlayEditor />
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

      <SubtitleTimelineDock />

      <div className="stage-mix-toolbar border-t border-white/[0.075] bg-[#0b0b0b]/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-[1120px] flex-col gap-2">
          <RecordingRecoveryList recoveries={recoveries} exportingId={exportingRecovery} onExport={(id) => void exportSavedRecovery(id)} />
          <SongProcessing busy={processingSong} setBusy={setProcessingSong} />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant={stuttering ? "default" : "secondary"} size="sm"
              aria-pressed={stuttering} title="Mantén pulsado para repetir un fragmento de imagen"
              className="touch-none select-none"
              onPointerDown={(event) => {
                if (event.button !== 0 || !event.isPrimary) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                sendStutter(true);
              }}
              onPointerUp={() => sendStutter(false)}
              onPointerCancel={() => sendStutter(false)}
              onLostPointerCapture={() => sendStutter(false)}
              onBlur={() => sendStutter(false)}
              onKeyDown={(event) => {
                if (event.key !== " " && event.key !== "Enter") return;
                event.preventDefault();
                if (!event.repeat) sendStutter(true);
              }}
              onKeyUp={(event) => {
                if (event.key === " " || event.key === "Enter") { event.preventDefault(); sendStutter(false); }
              }}>Trabar</Button>
            <label className="flex items-center gap-2 text-xs">
              Repeticiones por segundo
              <input type="range" min="1" max="12" step="0.5" value={stutterRate} onChange={(event) => {
                stutterRateRef.current = Number(event.target.value);
                setStutterRate(stutterRateRef.current);
                if (stuttering) sendStutter(true);
              }} />
              <span>{stutterRate}</span>
            </label>
          </div>
          <div className="stage-mix-toolbar-controls flex items-center gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <select aria-label="Composición de pistas" value={output.trackMixMode ?? "layers"} onChange={(event) => patchOutput({ trackMixMode: event.target.value as "layers" | "crossfade" })} className="track-mix-mode">
                  <option value="layers">Capas en orden</option>
                  <option value="crossfade">Mezcla A/B</option>
                </select>
                {output.trackMixMode === "crossfade" ? <>
              <span className="font-mono text-[9px] font-bold text-white/78">A</span>
              <Slider aria-label="Mezcla entre A y B" value={[crossfader]} min={0} max={1} step={0.001} onValueChange={([value]) => setCrossfader(value)} className="h-5" />
              <span className="font-mono text-[9px] font-bold text-white/78">B</span>
                </> : <span className="track-order-hint">Cada pista cubre la anterior</span>}
              </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button variant="ghost" size="sm" onClick={panicBypass}><Square /> Limpiar efectos</Button>
              <Button variant="secondary" size="sm" onClick={() => void screenshot()}><Camera /> Foto PNG</Button>
              <Button variant={recording ? "destructive" : "default"} size="sm" disabled={processingSong} onClick={toggleRecording}>
                {recording ? <Square /> : <span className="size-2.5 rounded-full bg-current" />} {recording ? "Detener y guardar" : "Grabar clip"}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
StageWorkspace.displayName = "StageWorkspace";
