import { useEffect, useRef } from "react";
import {
  GLITCHR_DECK_READY_EVENT,
  GLITCHR_DECK_UNREADY_EVENT,
  GLITCHR_OUTPUT_CONNECTION_EVENT,
  GLITCHR_OUTPUT_DECK_READY_EVENT,
  GLITCHR_OUTPUT_DECK_UNREADY_EVENT,
  type DeckReadySignal,
} from "@/engine/visual-engine";
import { useAppStore } from "@/store/use-app-store";
import type { DeckId } from "@/types";

const nextDeadline = (level: number) => {
  const [min, max] = level > 0.55 ? [160, 620] : level > 0.25 ? [320, 1050] : [900, 2600];
  return performance.now() + min + Math.random() * (max - min);
};

export function useAutoCuts(enabled = true) {
  const deadline = useRef(performance.now() + 1_200);
  const lastCut = useRef(0);
  const lastPeak = useRef(false);
  const animation = useRef(0);
  const transitionWatchdog = useRef(0);
  const transitioning = useRef(false);
  const readyMedia = useRef<Record<DeckId, string | null>>({ a: null, b: null });
  const outputReadyMedia = useRef<Record<DeckId, string | null>>({ a: null, b: null });
  const outputConnected = useRef(false);
  const observedMedia = useRef<Record<DeckId, { id: string | null; since: number }>>({
    a: { id: null, since: performance.now() },
    b: { id: null, since: performance.now() },
  });

  useEffect(() => {
    if (!enabled) return;
    const onDeckReady = (event: Event) => {
      const signal = (event as CustomEvent<DeckReadySignal>).detail;
      if (!signal || (signal.deck !== "a" && signal.deck !== "b")) return;
      readyMedia.current[signal.deck] = signal.mediaId;
      observedMedia.current[signal.deck] = { id: signal.mediaId, since: performance.now() };
    };
    const onOutputDeckReady = (event: Event) => {
      const signal = (event as CustomEvent<DeckReadySignal>).detail;
      if (!signal || (signal.deck !== "a" && signal.deck !== "b")) return;
      outputReadyMedia.current[signal.deck] = signal.mediaId;
      observedMedia.current[signal.deck] = { id: signal.mediaId, since: performance.now() };
    };
    const onDeckUnavailable = (event: Event) => {
      const signal = (event as CustomEvent<DeckReadySignal>).detail;
      if (!signal || readyMedia.current[signal.deck] !== signal.mediaId) return;
      readyMedia.current[signal.deck] = null;
      observedMedia.current[signal.deck] = { id: signal.mediaId, since: performance.now() };
    };
    const onOutputDeckUnavailable = (event: Event) => {
      const signal = (event as CustomEvent<DeckReadySignal>).detail;
      if (!signal || outputReadyMedia.current[signal.deck] !== signal.mediaId) return;
      outputReadyMedia.current[signal.deck] = null;
    };
    const onOutputConnection = (event: Event) => {
      outputConnected.current = Boolean((event as CustomEvent<boolean>).detail);
      if (!outputConnected.current) outputReadyMedia.current = { a: null, b: null };
    };
    window.addEventListener(GLITCHR_DECK_READY_EVENT, onDeckReady);
    window.addEventListener(GLITCHR_DECK_UNREADY_EVENT, onDeckUnavailable);
    window.addEventListener(GLITCHR_OUTPUT_DECK_READY_EVENT, onOutputDeckReady);
    window.addEventListener(GLITCHR_OUTPUT_DECK_UNREADY_EVENT, onOutputDeckUnavailable);
    window.addEventListener(GLITCHR_OUTPUT_CONNECTION_EVENT, onOutputConnection);

    const timer = window.setInterval(() => {
      const state = useAppStore.getState();
      if (!state.audio.enabled || !state.audio.autoCut || state.media.length === 0) return;
      const now = performance.now();
      for (const deck of ["a", "b"] as const) {
        const mediaId = deck === "a" ? state.deckA.mediaId : state.deckB.mediaId;
        if (observedMedia.current[deck].id !== mediaId) {
          observedMedia.current[deck] = { id: mediaId, since: now };
          readyMedia.current[deck] = null;
          outputReadyMedia.current[deck] = null;
        }
      }

      const level = state.audioMeter.level;
      const risingPeak = state.audioMeter.peak && !lastPeak.current;
      lastPeak.current = state.audioMeter.peak;
      const minGap = 110 + (1 - level) * 220;
      const transient = state.audio.cutOnPeak && risingPeak && now - lastCut.current > minGap;
      const musicalDeadline = now >= deadline.current && level > 0.1;
      const safetyDeadline = now >= deadline.current + 2_400;
      if (transitioning.current || (!transient && !musicalDeadline && !safetyDeadline)) return;

      const sourceDeck: DeckId = state.crossfader >= 0.5 ? "b" : "a";
      const targetDeck: DeckId = sourceDeck === "a" ? "b" : "a";
      const targetState = targetDeck === "a" ? state.deckA : state.deckB;
      const previewReady = Boolean(targetState.mediaId && readyMedia.current[targetDeck] === targetState.mediaId);
      const independentOutputReady = !outputConnected.current || outputReadyMedia.current[targetDeck] === targetState.mediaId;
      if (!targetState.mediaId || !previewReady || !independentOutputReady) {
        // Never put an undecoded source on air. If a clip has been stuck for a
        // few seconds, rotate the hidden deck and keep the current output live.
        const waiting = observedMedia.current[targetDeck];
        if (now - waiting.since > 3_500) {
          const sourceMediaId = sourceDeck === "a" ? state.deckA.mediaId : state.deckB.mediaId;
          const alternatives = state.media.filter((item) =>
            (item.kind === "video" || item.kind === "image")
            && item.id !== sourceMediaId
            && item.id !== targetState.mediaId,
          );
          const replacement = alternatives[Math.floor(Math.random() * alternatives.length)];
          if (replacement) {
            state.assignMedia(targetDeck, replacement.id);
            observedMedia.current[targetDeck] = { id: replacement.id, since: now };
            readyMedia.current[targetDeck] = null;
            outputReadyMedia.current[targetDeck] = null;
          }
        }
        return;
      }

      const from = state.crossfader;
      const target = targetDeck === "a" ? 0 : 1;
      const duration = transient ? 42 : 120;
      const started = performance.now();
      let lastWritten = from;
      transitioning.current = true;
      cancelAnimationFrame(animation.current);
      clearTimeout(transitionWatchdog.current);
      const abortTransition = () => {
        clearTimeout(transitionWatchdog.current);
        transitioning.current = false;
      };
      const refillHiddenDeck = () => {
        clearTimeout(transitionWatchdog.current);
        if (!transitioning.current) return;
        // Refill the deck that just went off-air. The next cut therefore uses
        // an already decoded frame instead of racing the video decoder.
        const latest = useAppStore.getState();
        const onAirMediaId = targetDeck === "a" ? latest.deckA.mediaId : latest.deckB.mediaId;
        const hiddenState = sourceDeck === "a" ? latest.deckA : latest.deckB;
        const candidates = latest.media.filter((item) =>
          (item.kind === "video" || item.kind === "image")
          && item.id !== onAirMediaId
          && item.id !== hiddenState.mediaId,
        );
        const next = candidates[Math.floor(Math.random() * candidates.length)];
        if (next) {
          latest.assignMedia(sourceDeck, next.id);
          observedMedia.current[sourceDeck] = { id: next.id, since: performance.now() };
          readyMedia.current[sourceDeck] = null;
          outputReadyMedia.current[sourceDeck] = null;
        }
        transitioning.current = false;
      };
      const fade = (time: number) => {
        const live = useAppStore.getState();
        if (!live.audio.enabled || !live.audio.autoCut || Math.abs(live.crossfader - lastWritten) > 0.002) {
          abortTransition();
          return;
        }
        const progress = Math.min(1, (time - started) / duration);
        lastWritten = from + (target - from) * progress;
        live.setCrossfader(lastWritten);
        if (progress < 1) {
          animation.current = requestAnimationFrame(fade);
          return;
        }
        refillHiddenDeck();
      };
      animation.current = requestAnimationFrame(fade);
      transitionWatchdog.current = window.setTimeout(() => {
        if (!transitioning.current) return;
        const live = useAppStore.getState();
        if (!live.audio.enabled || !live.audio.autoCut || Math.abs(live.crossfader - lastWritten) > 0.002) {
          abortTransition();
          return;
        }
        lastWritten = target;
        live.setCrossfader(target);
        refillHiddenDeck();
      }, duration + 500);
      lastCut.current = now;
      deadline.current = nextDeadline(level);
      state.setStatus(`${transient ? "PEAK" : "AUTO"} CUT → DECK ${targetDeck.toUpperCase()}`);
    }, 32);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(animation.current);
      clearTimeout(transitionWatchdog.current);
      transitioning.current = false;
      window.removeEventListener(GLITCHR_DECK_READY_EVENT, onDeckReady);
      window.removeEventListener(GLITCHR_DECK_UNREADY_EVENT, onDeckUnavailable);
      window.removeEventListener(GLITCHR_OUTPUT_DECK_READY_EVENT, onOutputDeckReady);
      window.removeEventListener(GLITCHR_OUTPUT_DECK_UNREADY_EVENT, onOutputDeckUnavailable);
      window.removeEventListener(GLITCHR_OUTPUT_CONNECTION_EVENT, onOutputConnection);
    };
  }, [enabled]);
}
