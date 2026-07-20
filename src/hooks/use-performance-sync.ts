import { useEffect } from "react";
import { useAppStore } from "@/store/use-app-store";
import type { RealtimeBroadcastState, StructuralBroadcastState, SyncMessage } from "@/types";

const CHANNEL_NAME = "glitchr-performance-sync-v1";

const structuralMessage = (): StructuralBroadcastState => {
  const state = useAppStore.getState();
  return {
    type: "structural-state",
    payload: {
      media: state.media,
      deckA: state.deckA,
      deckB: state.deckB,
      output: state.output,
      audio: state.audio,
      customPresets: state.customPresets,
    },
  };
};

const realtimeSnapshot = (): RealtimeBroadcastState => {
  const state = useAppStore.getState();
  return {
    type: "realtime-state",
    payload: {
      crossfader: state.crossfader,
      visual: state.visual,
      overlay: state.overlay,
      audioMeter: state.audioMeter,
    },
  };
};

const structuralChanged = (state: ReturnType<typeof useAppStore.getState>, previous: ReturnType<typeof useAppStore.getState>) =>
  state.media !== previous.media ||
  state.deckA !== previous.deckA ||
  state.deckB !== previous.deckB ||
  state.output !== previous.output ||
  state.audio !== previous.audio ||
  state.customPresets !== previous.customPresets;

export function usePerformanceSync(isOutput: boolean) {
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CHANNEL_NAME);
    let frame = 0;
    let pendingRealtime: RealtimeBroadcastState["payload"] = {};

    if (isOutput) {
      channel.onmessage = (event: MessageEvent<SyncMessage>) => {
        if (event.data.type === "structural-state" || event.data.type === "realtime-state") {
          useAppStore.setState(event.data.payload);
        }
      };
      channel.postMessage({ type: "request-state" } satisfies SyncMessage);
    } else {
      const publishStructural = () => channel.postMessage(structuralMessage());
      const publishRealtimeSnapshot = () => channel.postMessage(realtimeSnapshot());
      const publishRealtime = () => {
        frame = 0;
        if (!Object.keys(pendingRealtime).length) return;
        const message: RealtimeBroadcastState = { type: "realtime-state", payload: pendingRealtime };
        pendingRealtime = {};
        channel.postMessage(message);
      };
      const scheduleRealtime = () => {
        if (frame) return;
        frame = requestAnimationFrame(publishRealtime);
      };
      channel.onmessage = (event: MessageEvent<SyncMessage>) => {
        if (event.data.type === "request-state") {
          publishStructural();
          publishRealtimeSnapshot();
        }
      };
      const unsubscribe = useAppStore.subscribe((state, previous) => {
        if (structuralChanged(state, previous)) publishStructural();
        if (state.crossfader !== previous.crossfader) pendingRealtime.crossfader = state.crossfader;
        if (state.visual !== previous.visual) pendingRealtime.visual = state.visual;
        if (state.overlay !== previous.overlay) pendingRealtime.overlay = state.overlay;
        if (state.audioMeter !== previous.audioMeter) pendingRealtime.audioMeter = state.audioMeter;
        if (Object.keys(pendingRealtime).length) scheduleRealtime();
      });
      publishStructural();
      publishRealtimeSnapshot();
      return () => {
        unsubscribe();
        cancelAnimationFrame(frame);
        channel.close();
      };
    }

    return () => channel.close();
  }, [isOutput]);
}
