import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import {
  GLITCHR_DECK_READY_EVENT,
  GLITCHR_DECK_UNREADY_EVENT,
  GLITCHR_OUTPUT_CONNECTION_EVENT,
  GLITCHR_OUTPUT_DECK_READY_EVENT,
  GLITCHR_OUTPUT_DECK_UNREADY_EVENT,
  VisualEngine,
  type DeckReadySignal,
  type EnginePlaybackSnapshot,
} from "@/engine/visual-engine";

const PLAYBACK_CHANNEL = "glitchr-engine-playback-v1";

type PlaybackChannelMessage =
  | { type: "request-playback" }
  | { type: "request-output-state" }
  | { type: "output-online" }
  | { type: "output-offline" }
  | { type: "output-ready"; payload: DeckReadySignal }
  | { type: "output-unready"; payload: DeckReadySignal }
  | { type: "playback"; payload: EnginePlaybackSnapshot };

interface VisualCanvasProps {
  mode?: "preview" | "output";
  className?: string;
}

export const VisualCanvas = forwardRef<HTMLCanvasElement, VisualCanvasProps>(({ mode = "preview", className }, forwardedRef) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<VisualEngine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const {
    media,
    deckA,
    deckB,
    crossfader,
    visual,
    overlay,
    audioMeter,
    output,
    setEngineStats,
    setStatus,
  } = useAppStore();

  useImperativeHandle(forwardedRef, () => canvasRef.current as HTMLCanvasElement, []);

  const mediaA = useMemo(() => media.find((item) => item.id === deckA.mediaId) ?? null, [media, deckA.mediaId]);
  const mediaB = useMemo(() => media.find((item) => item.id === deckB.mediaId) ?? null, [media, deckB.mediaId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let channel: BroadcastChannel | null = null;
    let publishTimer = 0;
    let engine: VisualEngine | null = null;
    const publishPlayback = () => {
      if (!channel || !engine || mode !== "preview") return;
      try {
        channel.postMessage({ type: "playback", payload: engine.getPlaybackSnapshot() } satisfies PlaybackChannelMessage);
      } catch {
        // Playback sync is optional; rendering must survive a disabled BroadcastChannel.
      }
    };
    try {
      const qualityScale = 1;
      if (typeof BroadcastChannel !== "undefined") {
        try {
          channel = new BroadcastChannel(PLAYBACK_CHANNEL);
        } catch {
          channel = null;
        }
      }
      engine = new VisualEngine(canvas, {
        qualityScale,
        preserveDrawingBuffer: mode === "preview",
        playbackRole: mode === "preview" ? "leader" : "follower",
        onStats: mode === "preview" ? setEngineStats : undefined,
        onError: (message) => {
          setError(message);
          if (mode === "preview") setStatus(message);
        },
        onDeckReady: (signal: DeckReadySignal) => {
          if (mode === "preview") {
            window.dispatchEvent(new CustomEvent<DeckReadySignal>(GLITCHR_DECK_READY_EVENT, { detail: signal }));
            publishPlayback();
          } else {
            try {
              channel?.postMessage({ type: "output-ready", payload: signal } satisfies PlaybackChannelMessage);
            } catch {
              // The clean output remains usable if its optional sync channel closes.
            }
          }
        },
        onDeckUnavailable: (signal: DeckReadySignal) => {
          if (mode === "preview") {
            window.dispatchEvent(new CustomEvent<DeckReadySignal>(GLITCHR_DECK_UNREADY_EVENT, { detail: signal }));
          } else {
            try {
              channel?.postMessage({ type: "output-unready", payload: signal } satisfies PlaybackChannelMessage);
            } catch {
              // The clean output remains usable if its optional sync channel closes.
            }
          }
        },
      });
      engineRef.current = engine;
      engine.start();

      if (channel && mode === "preview") {
        channel.onmessage = (event: MessageEvent<PlaybackChannelMessage>) => {
          if (event.data?.type === "request-playback") publishPlayback();
          else if (event.data?.type === "output-ready") {
            window.dispatchEvent(new CustomEvent<DeckReadySignal>(GLITCHR_OUTPUT_DECK_READY_EVENT, { detail: event.data.payload }));
          } else if (event.data?.type === "output-unready") {
            window.dispatchEvent(new CustomEvent<DeckReadySignal>(GLITCHR_OUTPUT_DECK_UNREADY_EVENT, { detail: event.data.payload }));
          } else if (event.data?.type === "output-online" || event.data?.type === "output-offline") {
            window.dispatchEvent(new CustomEvent<boolean>(GLITCHR_OUTPUT_CONNECTION_EVENT, { detail: event.data.type === "output-online" }));
          }
        };
        publishTimer = window.setInterval(publishPlayback, 250);
        publishPlayback();
        try {
          channel.postMessage({ type: "request-output-state" } satisfies PlaybackChannelMessage);
        } catch {
          // Presence handshake is optional.
        }
      } else if (channel) {
        channel.onmessage = (event: MessageEvent<PlaybackChannelMessage>) => {
          if (event.data?.type === "playback") engine?.applyPlaybackSnapshot(event.data.payload);
          else if (event.data?.type === "request-output-state") {
            channel?.postMessage({ type: "output-online" } satisfies PlaybackChannelMessage);
          }
        };
        try {
          channel.postMessage({ type: "output-online" } satisfies PlaybackChannelMessage);
          channel.postMessage({ type: "request-playback" } satisfies PlaybackChannelMessage);
        } catch {
          channel.close();
          channel = null;
        }
      }

      return () => {
        window.clearInterval(publishTimer);
        if (mode === "output") {
          try {
            channel?.postMessage({ type: "output-offline" } satisfies PlaybackChannelMessage);
          } catch {
            // Channel is already unavailable.
          }
        }
        channel?.close();
        engine?.destroy();
        engineRef.current = null;
      };
    } catch (cause) {
      window.clearInterval(publishTimer);
      if (mode === "output") {
        try {
          channel?.postMessage({ type: "output-offline" } satisfies PlaybackChannelMessage);
        } catch {
          // Channel is already unavailable.
        }
      }
      channel?.close();
      engine?.destroy();
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [mode, setEngineStats, setStatus]);

  useEffect(() => {
    engineRef.current?.update({ mediaA, mediaB, deckA, deckB, crossfader, visual, overlay, audio: audioMeter, output });
  }, [mediaA, mediaB, deckA, deckB, crossfader, visual, overlay, audioMeter, output]);

  return (
    <div className={cn("relative size-full overflow-hidden bg-black", className)}>
      <canvas ref={canvasRef} className="size-full object-contain [image-rendering:auto]" aria-label="Salida visual Glitchr" />
      {output.safeArea && (
        <div className="pointer-events-none absolute inset-[5%] border border-dashed border-white/18">
          <div className="absolute inset-[5%] border border-white/8" />
        </div>
      )}
      {output.showHud && (
        <div className="pointer-events-none absolute bottom-4 left-4 rounded-sm bg-black/65 px-2 py-1 font-mono text-[9px] tracking-wider text-white/68 backdrop-blur-sm">
          {Math.round(audioMeter.level * 100).toString().padStart(3, "0")} AUDIO · {visual.ditherMode.toUpperCase()} · A/B {Math.round(crossfader * 100)}
        </div>
      )}
      {error && (
        <div className="absolute inset-x-6 bottom-6 rounded border border-red-400/30 bg-black/88 p-3 text-center text-[11px] text-red-200">
          {error}
        </div>
      )}
    </div>
  );
});
VisualCanvas.displayName = "VisualCanvas";
