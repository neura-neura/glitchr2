import { Captions, ChevronDown, ChevronUp, Download, Pause, Play, Plus, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { exportSrt, parseSrt, subtitleTimeAt } from "@/lib/subtitle-timeline";
import { useAppStore } from "@/store/use-app-store";
import type { SubtitleCue, SubtitleTransition } from "@/types";
import { useShallow } from "zustand/react/shallow";

const MIN_CUE_LENGTH = 0.2;
const FONT_OPTIONS = ["Arial", "Georgia", "Courier New", "Segoe UI"];
const TRANSITIONS: { value: SubtitleTransition; label: string }[] = [
  { value: "none", label: "Ninguna" },
  { value: "fade", label: "Fundido" },
  { value: "slide", label: "Deslizar" },
  { value: "typewriter", label: "Máquina de escribir" },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const timeLabel = (time: number) => `${time.toFixed(1)}s`;

type CueDragMode = "move" | "start" | "end";
interface CueDrag {
  pointerId: number;
  mode: CueDragMode;
  cueId: string;
  startX: number;
  initialStart: number;
  initialEnd: number;
  trackWidth: number;
}

function CueBlock({
  cue,
  selected,
  duration,
  trackWidth,
  lane,
  onSelect,
  onUpdate,
}: {
  cue: SubtitleCue;
  selected: boolean;
  duration: number;
  trackWidth: number;
  lane: number;
  onSelect: (id: string) => void;
  onUpdate: (id: string, patch: Partial<SubtitleCue>) => void;
}) {
  const dragRef = useRef<CueDrag | null>(null);
  const startOffset = clamp((cue.start / duration) * trackWidth, 0, trackWidth);
  const endOffset = clamp((cue.end / duration) * trackWidth, 0, trackWidth);
  const width = Math.max(9, endOffset - startOffset);

  const beginDrag = (event: PointerEvent<HTMLButtonElement>, mode: CueDragMode) => {
    event.preventDefault();
    event.stopPropagation();
    onSelect(cue.id);
    dragRef.current = {
      pointerId: event.pointerId,
      mode,
      cueId: cue.id,
      startX: event.clientX,
      initialStart: cue.start,
      initialEnd: cue.end,
      trackWidth: Math.max(1, trackWidth),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = ((event.clientX - drag.startX) / drag.trackWidth) * duration;
    const length = drag.initialEnd - drag.initialStart;
    if (drag.mode === "move") {
      const start = clamp(drag.initialStart + delta, 0, Math.max(0, duration - length));
      onUpdate(drag.cueId, { start, end: start + length });
    } else if (drag.mode === "start") {
      onUpdate(drag.cueId, { start: clamp(drag.initialStart + delta, 0, drag.initialEnd - MIN_CUE_LENGTH) });
    } else {
      onUpdate(drag.cueId, { end: clamp(drag.initialEnd + delta, drag.initialStart + MIN_CUE_LENGTH, duration) });
    }
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  };

  const nudge = (event: KeyboardEvent<HTMLButtonElement>, mode: CueDragMode) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const delta = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 0.5 : 0.1);
    const length = cue.end - cue.start;
    if (mode === "move") {
      const start = clamp(cue.start + delta, 0, Math.max(0, duration - length));
      onUpdate(cue.id, { start, end: start + length });
    } else if (mode === "start") {
      onUpdate(cue.id, { start: clamp(cue.start + delta, 0, cue.end - MIN_CUE_LENGTH) });
    } else {
      onUpdate(cue.id, { end: clamp(cue.end + delta, cue.start + MIN_CUE_LENGTH, duration) });
    }
  };

  return (
    <div
      data-cue-interactive
      className="subtitle-cue-block"
      style={{ left: startOffset, width, top: 6 + lane * 32 }}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      aria-label={`${cue.text || "Subtítulo"}, ${timeLabel(cue.start)} a ${timeLabel(cue.end)}`}
    >
      <button
        type="button"
        className={`subtitle-cue-body${selected ? " selected" : ""}`}
        aria-label={`Mover subtítulo ${cue.text || "sin texto"}; ${timeLabel(cue.start)} a ${timeLabel(cue.end)}`}
        aria-pressed={selected}
        onPointerDown={(event) => beginDrag(event, "move")}
        onKeyDown={(event) => nudge(event, "move")}
        onClick={(event) => { event.stopPropagation(); onSelect(cue.id); }}
      >
        <span className="subtitle-cue-color" style={{ backgroundColor: cue.color }} />
        <span className="truncate">{cue.text || "Subtítulo"}</span>
      </button>
      <button
        type="button"
        className="subtitle-cue-edge left"
        aria-label={`Cambiar inicio; ${timeLabel(cue.start)}`}
        onPointerDown={(event) => beginDrag(event, "start")}
        onKeyDown={(event) => nudge(event, "start")}
        onClick={(event) => event.stopPropagation()}
      />
      <button
        type="button"
        className="subtitle-cue-edge right"
        aria-label={`Cambiar final; ${timeLabel(cue.end)}`}
        onPointerDown={(event) => beginDrag(event, "end")}
        onKeyDown={(event) => nudge(event, "end")}
        onClick={(event) => event.stopPropagation()}
      />
    </div>
  );
}

function CueProperties({ cue, duration }: { cue: SubtitleCue | null; duration: number }) {
  const updateSubtitleCue = useAppStore((state) => state.updateSubtitleCue);
  const removeSubtitleCue = useAppStore((state) => state.removeSubtitleCue);
  const [startText, setStartText] = useState("");
  const [endText, setEndText] = useState("");

  useEffect(() => {
    setStartText(cue ? cue.start.toFixed(1) : "");
    setEndText(cue ? cue.end.toFixed(1) : "");
  }, [cue?.id, cue?.start, cue?.end]);

  if (!cue) {
    return <p className="subtitle-empty-properties">Selecciona un bloque para editar texto, estilo y tiempo.</p>;
  }

  const commitStart = () => {
    const parsed = Number(startText);
    if (!Number.isFinite(parsed)) { setStartText(cue.start.toFixed(1)); return; }
    const start = clamp(parsed, 0, Math.max(0, cue.end - MIN_CUE_LENGTH));
    updateSubtitleCue(cue.id, { start });
    setStartText(start.toFixed(1));
  };
  const commitEnd = () => {
    const parsed = Number(endText);
    if (!Number.isFinite(parsed)) { setEndText(cue.end.toFixed(1)); return; }
    const end = clamp(parsed, cue.start + MIN_CUE_LENGTH, duration);
    updateSubtitleCue(cue.id, { end });
    setEndText(end.toFixed(1));
  };

  return (
    <div className="subtitle-properties">
      <label className="subtitle-text-field">
        <span>Texto</span>
        <textarea aria-label="Texto del subtítulo" value={cue.text} maxLength={4000} rows={1} onChange={(event) => updateSubtitleCue(cue.id, { text: event.currentTarget.value })} />
      </label>
      <label className="subtitle-number-field">
        <span>Inicio · s</span>
        <input aria-label="Inicio en segundos" type="number" min="0" max={duration} step="0.1" value={startText} onChange={(event) => setStartText(event.currentTarget.value)} onBlur={commitStart} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      </label>
      <label className="subtitle-number-field">
        <span>Final · s</span>
        <input aria-label="Final en segundos" type="number" min="0" max={duration} step="0.1" value={endText} onChange={(event) => setEndText(event.currentTarget.value)} onBlur={commitEnd} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      </label>
      <label className="subtitle-font-field">
        <span>Fuente</span>
        <Select value={cue.fontFamily} onValueChange={(fontFamily) => updateSubtitleCue(cue.id, { fontFamily })}>
          <SelectTrigger aria-label="Fuente del subtítulo"><SelectValue /></SelectTrigger>
          <SelectContent>{FONT_OPTIONS.map((font) => <SelectItem key={font} value={font} style={{ fontFamily: font }}>{font}</SelectItem>)}</SelectContent>
        </Select>
      </label>
      <label className="subtitle-number-field subtitle-size-field">
        <span>Tamaño · %</span>
        <input aria-label="Tamaño de fuente como porcentaje de la altura de salida" type="number" min="1" max="30" step="0.5" value={cue.fontSize} onChange={(event) => {
          const size = Number(event.currentTarget.value);
          if (Number.isFinite(size)) updateSubtitleCue(cue.id, { fontSize: clamp(size, 1, 30) });
        }} />
      </label>
      <label className="subtitle-color-field">
        <span>Color</span>
        <input aria-label="Color del subtítulo" type="color" value={cue.color} onChange={(event) => updateSubtitleCue(cue.id, { color: event.currentTarget.value })} />
      </label>
      <label className="subtitle-transition-field">
        <span>Transición</span>
        <Select value={cue.transition} onValueChange={(transition) => updateSubtitleCue(cue.id, { transition: transition as SubtitleTransition })}>
          <SelectTrigger aria-label="Transición del subtítulo"><SelectValue /></SelectTrigger>
          <SelectContent>{TRANSITIONS.map((transition) => <SelectItem key={transition.value} value={transition.value}>{transition.label}</SelectItem>)}</SelectContent>
        </Select>
      </label>
      <Button type="button" variant="ghost" size="icon" className="subtitle-delete" aria-label="Eliminar subtítulo" title="Eliminar subtítulo" onClick={() => removeSubtitleCue(cue.id)}><Trash2 /></Button>
    </div>
  );
}

export function SubtitleTimelineDock() {
  const settings = useAppStore((state) => state.subtitleSettings);
  const clock = useAppStore((state) => state.subtitleClock);
  const selectedId = useAppStore((state) => state.selectedSubtitleId);
  const actions = useAppStore(useShallow((state) => ({
    patchSubtitleSettings: state.patchSubtitleSettings,
    addSubtitleCue: state.addSubtitleCue,
    updateSubtitleCue: state.updateSubtitleCue,
    selectSubtitleCue: state.selectSubtitleCue,
    seekSubtitle: state.seekSubtitle,
    setSubtitlePlaying: state.setSubtitlePlaying,
  })));
  const [expanded, setExpanded] = useState(true);
  const [durationDraft, setDurationDraft] = useState(String(settings.duration));
  const [now, setNow] = useState(() => subtitleTimeAt(clock, Date.now(), settings.duration));
  const [zoom, setZoom] = useState(1);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [trackViewportWidth, setTrackViewportWidth] = useState(420);
  const trackRef = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const selectedCue = settings.cues.find((cue) => cue.id === selectedId) ?? null;
  const lanes = useMemo(() => {
    const laneEnds: number[] = [];
    const cueLanes = new Map<string, number>();
    for (const cue of [...settings.cues].sort((left, right) => left.start - right.start || left.end - right.end)) {
      let lane = laneEnds.findIndex((end) => end <= cue.start);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = cue.end;
      cueLanes.set(cue.id, lane);
    }
    return { cueLanes, count: Math.max(1, laneEnds.length) };
  }, [settings.cues]);
  const maxZoom = Math.min(3600, Math.max(1, settings.duration / 2));
  const effectiveZoom = Math.min(zoom, maxZoom);
  const zoomValue = effectiveZoom <= 1 ? 0 : Math.round((Math.log(effectiveZoom) / Math.log(maxZoom)) * 100);
  const trackWidth = trackViewportWidth * effectiveZoom;
  const visibleStart = clamp((scrollLeft / Math.max(1, trackWidth)) * settings.duration, 0, settings.duration);
  const visibleSpan = settings.duration / effectiveZoom;
  const tickStep = visibleSpan / 4;
  const firstTick = Math.ceil(visibleStart / tickStep) * tickStep;
  const ticks = useMemo(() => {
    const visibleEnd = Math.min(settings.duration, visibleStart + visibleSpan);
    const values: number[] = [];
    for (let time = firstTick; time <= visibleEnd + 0.0001 && values.length < 8; time += tickStep) values.push(time);
    return values;
  }, [firstTick, settings.duration, tickStep, visibleStart, visibleSpan]);

  useEffect(() => {
    setDurationDraft(String(settings.duration));
    setNow(subtitleTimeAt(clock, Date.now(), settings.duration));
    if (!clock.playing) return;
    const timer = window.setInterval(() => {
      const time = subtitleTimeAt(clock, Date.now(), settings.duration);
      setNow(time);
      if (time >= settings.duration) useAppStore.getState().setSubtitlePlaying(false);
    }, 100);
    return () => window.clearInterval(timer);
  }, [clock, settings.duration]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const measure = () => setTrackViewportWidth(track.clientWidth || 420);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [expanded]);

  const commitDuration = () => {
    const parsed = Number(durationDraft);
    if (!Number.isFinite(parsed)) { setDurationDraft(String(settings.duration)); return; }
    const duration = clamp(parsed, 1, 7200);
    for (const cue of settings.cues) {
      if (cue.start >= duration) {
        const start = Math.max(0, duration - MIN_CUE_LENGTH);
        actions.updateSubtitleCue(cue.id, { start, end: duration });
      } else if (cue.end > duration) {
        actions.updateSubtitleCue(cue.id, { end: duration });
      }
    }
    actions.patchSubtitleSettings({ duration });
    actions.seekSubtitle(Math.min(now, duration));
    setDurationDraft(String(duration));
  };

  const addCue = () => {
    const start = clamp(now, 0, Math.max(0, settings.duration - MIN_CUE_LENGTH));
    actions.addSubtitleCue({ start, end: Math.min(settings.duration, Math.max(start + MIN_CUE_LENGTH, start + 3)) });
    actions.patchSubtitleSettings({ enabled: true });
  };

  const importSrt = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const parsed = parseSrt(await file.text());
      if (!parsed.length) return;
      const stamp = Date.now().toString(36);
      const imported = parsed.map((cue, index) => ({ ...cue, id: `srt-${stamp}-${index + 1}` }));
      const duration = clamp(Math.max(settings.duration, ...imported.map((cue) => cue.end)), 1, 7200);
      actions.patchSubtitleSettings({ duration, cues: [...settings.cues, ...imported].slice(0, 500), enabled: true });
      actions.seekSubtitle(Math.min(imported[0].start, duration));
      actions.selectSubtitleCue(imported[0].id);
      setDurationDraft(String(duration));
    } catch {
      useAppStore.getState().setStatus("No se pudo leer el archivo SRT");
    } finally {
      input.value = "";
    }
  };

  const downloadSrt = () => {
    if (!settings.cues.length) return;
    const url = URL.createObjectURL(new Blob([exportSrt(settings.cues)], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "subtitulos.srt";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };

  const seekFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest("[data-cue-interactive]")) return;
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const contentWidth = Math.max(rect.width, trackWidth);
    const time = clamp((event.clientX - rect.left + event.currentTarget.scrollLeft) / contentWidth, 0, 1) * settings.duration;
    actions.seekSubtitle(time);
  };

  const togglePlayback = () => {
    if (!clock.playing && now >= settings.duration) actions.seekSubtitle(0);
    actions.setSubtitlePlaying(!clock.playing);
  };

  return (
    <section className="subtitle-dock" aria-label="Editor de subtítulos">
      <div className="subtitle-dock-heading">
      <div className="subtitle-dock-title"><Captions aria-hidden="true" /><strong>Subtítulos</strong></div>
        <div className="subtitle-dock-actions">
          <label className="subtitle-enabled-toggle">
            <input type="checkbox" checked={settings.enabled} onChange={(event) => actions.patchSubtitleSettings({ enabled: event.currentTarget.checked })} />
            <span>En salida</span>
          </label>
          <label className="subtitle-duration-control"><span>Duración</span><input type="number" aria-label="Duración de la línea de tiempo en segundos" min="1" max="7200" step="1" value={durationDraft} onChange={(event) => setDurationDraft(event.currentTarget.value)} onBlur={commitDuration} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} /><span>s</span></label>
          <input ref={importRef} className="subtitle-import-input" type="file" accept=".srt,application/x-subrip,text/plain" aria-label="Importar archivo de subtítulos SRT" onChange={(event) => void importSrt(event)} />
          <Button type="button" variant="ghost" size="icon" aria-label="Importar archivo SRT" title="Importar archivo SRT" onClick={() => importRef.current?.click()}><Upload aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon" aria-label="Exportar archivo SRT" title="Exportar archivo SRT" disabled={!settings.cues.length} onClick={downloadSrt}><Download aria-hidden="true" /></Button>
          <Button type="button" variant="secondary" size="sm" onClick={addCue}><Plus aria-hidden="true" /> Añadir subtítulo</Button>
          <Button type="button" variant="ghost" size="icon" aria-label={expanded ? "Ocultar línea de tiempo" : "Mostrar línea de tiempo"} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>{expanded ? <ChevronDown /> : <ChevronUp />}</Button>
        </div>
      </div>

      {expanded && (
        <div className="subtitle-dock-body">
          <div className="subtitle-track-controls">
            <Button type="button" variant="ghost" size="icon" aria-label={clock.playing ? "Pausar línea de tiempo" : "Reproducir línea de tiempo"} onClick={togglePlayback}>
              {clock.playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            </Button>
            <div className="subtitle-clock-readout" aria-live="off">{timeLabel(now)} <span>/ {timeLabel(settings.duration)}</span></div>
            <Slider aria-label="Posición de la línea de tiempo" value={[now]} min={0} max={settings.duration} step={0.05} onValueChange={([value]) => actions.seekSubtitle(value)} className="subtitle-seek-slider" />
            <label className="subtitle-zoom-control"><span>Zoom</span><Slider aria-label="Zoom de la línea de tiempo" value={[zoomValue]} min={0} max={100} step={1} onValueChange={([value]) => setZoom(maxZoom <= 1 ? 1 : Math.pow(maxZoom, value / 100))} /><output aria-label="Nivel de zoom">×{effectiveZoom.toFixed(1)}</output></label>
          </div>

          <div className="subtitle-ruler" aria-hidden="true">{ticks.map((value) => <span key={value} style={{ left: `${(value / settings.duration) * trackWidth - scrollLeft}px` }}>{timeLabel(value)}</span>)}</div>
          <div
            ref={trackRef}
            className="subtitle-track"
            role="group"
            aria-label={`Pista de subtítulos de cero a ${settings.duration} segundos`}
            onPointerDown={seekFromPointer}
            onScroll={(event) => setScrollLeft(event.currentTarget.scrollLeft)}
            style={{ height: Math.min(88, lanes.count * 32 + 12) }}
          >
            <div className="subtitle-track-content" style={{ width: `${effectiveZoom * 100}%`, height: `${Math.min(88, lanes.count * 32 + 12)}px` }}>
              {ticks.map((value) => <span key={value} className="subtitle-track-tick" style={{ left: `${(value / settings.duration) * 100}%` }} aria-hidden="true" />)}
              {settings.cues.map((cue) => (
                <CueBlock
                  key={cue.id}
                  cue={cue}
                  selected={cue.id === selectedId}
                  duration={settings.duration}
                  trackWidth={trackWidth}
                  lane={lanes.cueLanes.get(cue.id) ?? 0}
                  onSelect={actions.selectSubtitleCue}
                  onUpdate={actions.updateSubtitleCue}
                />
              ))}
              <span className="subtitle-playhead" style={{ left: `${clamp((now / settings.duration) * 100, 0, 100)}%` }} aria-hidden="true"><i /></span>
            </div>
          </div>

          <CueProperties cue={selectedCue} duration={settings.duration} />
        </div>
      )}
    </section>
  );
}
