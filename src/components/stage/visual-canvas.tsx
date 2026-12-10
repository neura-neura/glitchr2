import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { GLITCHR_SEEK_RANDOM_EVENT } from "@/lib/media-random";
import { publishOutput } from "@/lib/output-mirror";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import {
  GLITCHR_DECK_READY_EVENT,
  GLITCHR_DECK_UNREADY_EVENT,
  GLITCHR_TRACK_CUT_EVENT,
  GLITCHR_TRACK_CUT_READY_EVENT,
  GLITCHR_TRACK_CUT_CANCEL_EVENT,
  VisualEngine,
  type DeckReadySignal,
  type EngineSnapshot,
  type TrackCutSignal,
} from "@/engine/visual-engine";

const createEngineSnapshot = (state: ReturnType<typeof useAppStore.getState>, mediaById: Map<string, ReturnType<typeof useAppStore.getState>["media"][number]>): EngineSnapshot => ({
  tracks: state.tracks,
  chaos: state.chaos,
  mediaById,
  mediaA: state.deckA.mediaId ? mediaById.get(state.deckA.mediaId) ?? null : null,
  mediaB: state.deckB.mediaId ? mediaById.get(state.deckB.mediaId) ?? null : null,
  deckA: state.deckA,
  deckB: state.deckB,
  crossfader: state.crossfader,
  visual: state.visual,
  overlay: state.overlay,
  audio: state.audioMeter,
  output: state.output,
  subtitleSettings: state.subtitleSettings,
  subtitleClock: state.subtitleClock,
});

interface VisualCanvasProps {
  className?: string;
  onFrame?: (canvas: HTMLCanvasElement) => void;
}

export const STUTTER_EVENT = "glitchr:stutter";

export const VisualCanvas = forwardRef<HTMLCanvasElement, VisualCanvasProps>(({ className, onFrame }, forwardedRef) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<VisualEngine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const output = useAppStore(useShallow((state) => state.output));
  const setEngineStats = useAppStore((state) => state.setEngineStats);
  const setStatus = useAppStore((state) => state.setStatus);

  useImperativeHandle(forwardedRef, () => canvasRef.current as HTMLCanvasElement, []);

  useEffect(() => {
    // Clear errors from an older engine instance when this canvas is remounted.
    setError(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    let engine: VisualEngine | null = null;
    let mirror: ReturnType<typeof publishOutput> | undefined;
    let unsubscribeStore: (() => void) | null = null;
    const onStutter = (event: Event) => {
      const { active, rate } = (event as CustomEvent<{ active: boolean; rate: number }>).detail;
      engine?.setStutter(active, rate);
    };
    const onTrackCut = (event: Event) => {
      const signal = (event as CustomEvent<TrackCutSignal>).detail;
      if (signal?.deck && signal.mediaId) engine?.prepareTrackCut(signal.deck, signal.mediaId, signal.preload, signal.reserve, signal.promote);
    };
    const onTrackCutCancel = (event: Event) => {
      const detail = (event as CustomEvent<{ deck: string }>).detail;
      if (detail?.deck) engine?.cancelTrackCut(detail.deck);
    };
    const dispose = () => {
      window.removeEventListener(STUTTER_EVENT, onStutter);
      window.removeEventListener(GLITCHR_TRACK_CUT_EVENT, onTrackCut);
      window.removeEventListener(GLITCHR_TRACK_CUT_CANCEL_EVENT, onTrackCutCancel);
      unsubscribeStore?.();
      mirror?.dispose();
      engine?.destroy();
      engineRef.current = null;
    };
    try {
      if (typeof BroadcastChannel !== "undefined") {
        mirror = publishOutput(canvas, () => {
          const state = useAppStore.getState();
          return {
            safeArea: state.output.safeArea, showHud: state.output.showHud,
            level: state.output.showHud ? state.audioMeter.level : 0,
            dither: state.visual.ditherMode, crossfader: state.crossfader,
          };
        });
      }
      engine = new VisualEngine(canvas, {
        preserveDrawingBuffer: true,
        desynchronized: false,
        playbackRole: "leader",
        enableStutter: true,
        onFrame: (surface) => {
          onFrame?.(surface);
          mirror?.frame(useAppStore.getState().output.fps);
        },
        onStats: setEngineStats,
        onError: (message) => {
          setError(message);
          setStatus(message);
        },
        onDeckReady: (signal: DeckReadySignal) => {
          window.dispatchEvent(new CustomEvent<DeckReadySignal>(GLITCHR_DECK_READY_EVENT, { detail: signal }));
        },
        onDeckUnavailable: (signal: DeckReadySignal) => {
          window.dispatchEvent(new CustomEvent<DeckReadySignal>(GLITCHR_DECK_UNREADY_EVENT, { detail: signal }));
        },
        onTrackCutReady: (signal: TrackCutSignal) => {
          window.dispatchEvent(new CustomEvent<TrackCutSignal>(GLITCHR_TRACK_CUT_READY_EVENT, { detail: signal }));
        },
      });
      engineRef.current = engine;
      window.addEventListener(STUTTER_EVENT, onStutter);
      engine.start();

      let mediaItems: ReturnType<typeof useAppStore.getState>["media"] | null = null;
      let mediaById = new Map<string, ReturnType<typeof useAppStore.getState>["media"][number]>();
      const updateFromStore = (state: ReturnType<typeof useAppStore.getState>) => {
        if (state.media !== mediaItems) {
          mediaItems = state.media;
          mediaById = new Map(state.media.map((item) => [item.id, item]));
        }
        engine?.update(createEngineSnapshot(state, mediaById));
      };
      updateFromStore(useAppStore.getState());
      window.addEventListener(GLITCHR_TRACK_CUT_EVENT, onTrackCut);
      window.addEventListener(GLITCHR_TRACK_CUT_CANCEL_EVENT, onTrackCutCancel);
      unsubscribeStore = useAppStore.subscribe((state, previous) => {
        if (
          state.media !== previous.media
          || state.deckA !== previous.deckA
          || state.deckB !== previous.deckB
          || state.tracks !== previous.tracks
          || state.crossfader !== previous.crossfader
          || state.visual !== previous.visual
          || state.overlay !== previous.overlay
          || state.chaos !== previous.chaos
          || state.audioMeter !== previous.audioMeter
          || state.output !== previous.output
          || state.subtitleSettings !== previous.subtitleSettings
          || state.subtitleClock !== previous.subtitleClock
        ) updateFromStore(state);
      });

      return dispose;
    } catch (cause) {
      dispose();
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [onFrame, setEngineStats, setStatus]);

  useEffect(() => {
    const onSeek = (event: Event) => {
      const detail = (event as CustomEvent<{ deck: string; mediaId: string }>).detail;
      if (detail?.deck && detail.mediaId) void engineRef.current?.seekRandom(detail.deck, detail.mediaId);
    };
    window.addEventListener(GLITCHR_SEEK_RANDOM_EVENT, onSeek);
    return () => window.removeEventListener(GLITCHR_SEEK_RANDOM_EVENT, onSeek);
  }, []);


  return (
    <div className={cn("relative size-full overflow-hidden bg-black", className)}>
      <canvas ref={canvasRef} className="size-full object-contain [image-rendering:auto]" aria-label="Salida visual Glitchr" />
      {output.safeArea && (
        <div className="pointer-events-none absolute inset-[5%] border border-dashed border-white/18">
          <div className="absolute inset-[5%] border border-white/8" />
        </div>
      )}
      {output.showHud && <VisualHud />}
      {error && (
        <div className="absolute inset-x-6 bottom-6 rounded border border-red-400/30 bg-black/88 p-3 text-center text-[11px] text-red-200">
          {error}
        </div>
      )}
    </div>
  );
});
VisualCanvas.displayName = "VisualCanvas";

function VisualHud() {
  const { level, ditherMode, crossfader } = useAppStore(useShallow((state) => ({
    level: state.audioMeter.level,
    ditherMode: state.visual.ditherMode,
    crossfader: state.crossfader,
  })));
  return (
    <div className="pointer-events-none absolute bottom-4 left-4 rounded-sm bg-black/65 px-2 py-1 font-mono text-[9px] tracking-wider text-white/68 backdrop-blur-sm">
      {Math.round(level * 100).toString().padStart(3, "0")} AUDIO · {ditherMode.toUpperCase()} · A/B {Math.round(crossfader * 100)}
    </div>
  );
}
