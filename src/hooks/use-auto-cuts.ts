import { useEffect } from "react";
import { GLITCHR_TRACK_CUT_EVENT, GLITCHR_TRACK_CUT_READY_EVENT, GLITCHR_TRACK_CUT_CANCEL_EVENT } from "@/engine/visual-engine";
import { pickRandomPlayableMedia, randomBetween } from "@/lib/media-random";
import { useAppStore } from "@/store/use-app-store";

type CutReason = "peak" | "timed" | "manual";
export const RANDOMIZE_TRACKS_EVENT = "glitchr:randomize-tracks";
interface PendingCut { mediaId: string; requestedAt: number; reason: CutReason; armed: boolean; ready?: boolean }
interface TrackCutSignal { deck: string; mediaId: string; preload?: boolean; reserve?: boolean; promote?: boolean }
const bounded = (value: number, min: number, max: number, fallback: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function useAutoCuts(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const deadlines = new Map<string, number>();
    const pending = new Map<string, PendingCut>();
    const reserved = new Map<string, PendingCut>();
    // A counter preserves every eligible peak without retaining media/frames per request.
    const queuedPeaks = new Map<string, number>();
    const queuedAudioPeaks = new Map<string, number>();
    const queuedChaosPeaks = new Map<string, number>();
    const queuedTimers = new Map<string, number>();
    let lastPeakCut = -Infinity;
    const chaosBurstFor = (state: ReturnType<typeof useAppStore.getState>) => {
      const chaos = state.chaos;
      return chaos.enabled && chaos.amount > 0 && chaos.mutateOnPeak
        && (chaos.scene === "broken-signal" || chaos.scene === "explosion")
        ? Math.min(3, Math.max(1, Math.ceil(bounded(chaos.amount, 0, 1, 0) * 3)))
        : 0;
    };
    const enqueuePeaks = (deck: string, count: number, source: "audio" | "chaos") => {
      if (count <= 0) return;
      const queue = source === "chaos" ? queuedChaosPeaks : queuedAudioPeaks;
      queue.set(deck, (queue.get(deck) ?? 0) + count);
      queuedPeaks.set(deck, (queuedPeaks.get(deck) ?? 0) + count);
    };
    const dequeuePeak = (deck: string): "audio" | "chaos" | null => {
      const source = (queuedAudioPeaks.get(deck) ?? 0) > 0 ? "audio"
        : (queuedChaosPeaks.get(deck) ?? 0) > 0 ? "chaos"
          : null;
      if (!source) return null;
      const queue = source === "chaos" ? queuedChaosPeaks : queuedAudioPeaks;
      const remaining = (queue.get(deck) ?? 0) - 1;
      if (remaining > 0) queue.set(deck, remaining);
      else queue.delete(deck);
      const total = (queuedPeaks.get(deck) ?? 0) - 1;
      if (total > 0) queuedPeaks.set(deck, total);
      else queuedPeaks.delete(deck);
      return source;
    };
    const clearQueuedChaos = () => {
      for (const [deck, count] of queuedChaosPeaks) {
        const total = (queuedPeaks.get(deck) ?? 0) - count;
        queuedChaosPeaks.delete(deck);
        if (total > 0) {
          queuedPeaks.set(deck, total);
          continue;
        }
        queuedPeaks.delete(deck);
        const timer = queuedTimers.get(deck);
        if (timer !== undefined) window.clearTimeout(timer);
        queuedTimers.delete(deck);
      }
    };
    const schedule = (deck: string, now: number) => {
      const audio = useAppStore.getState().audio;
      deadlines.set(deck, now + randomBetween(
        bounded(audio.cutMinSeconds, 0.05, 30, 1),
        bounded(audio.cutMaxSeconds, 0.05, 30, 5),
      ) * 1_000);
    };
    const allowed = (reason: CutReason) => {
      const audio = useAppStore.getState().audio;
      return reason === "manual" || (reason === "timed" ? audio.autoCut : audio.enabled && audio.cutOnPeak);
    };
    const cancel = (deck: string) => {
      pending.delete(deck);
      reserved.delete(deck);
      queuedPeaks.delete(deck);
      queuedAudioPeaks.delete(deck);
      queuedChaosPeaks.delete(deck);
      const timer = queuedTimers.get(deck);
      if (timer !== undefined) window.clearTimeout(timer);
      queuedTimers.delete(deck);
      window.dispatchEvent(new CustomEvent(GLITCHR_TRACK_CUT_CANCEL_EVENT, { detail: { deck } }));
    };
    const requestCut = (deck: string, reason: CutReason, now: number, preload = false) => {
      const state = useAppStore.getState();
      const track = state.tracks.find((candidate) => candidate.id === deck);
      if (!track?.deck.playing || !allowed(reason)) return false;
      const prepared = pending.get(deck);
      if (prepared) {
        const next = reserved.get(deck);
        if (!preload && !prepared.ready && next?.ready) {
          reserved.set(deck, { ...prepared, armed: false });
          pending.set(deck, { ...next, armed: true, reason, requestedAt: now });
          window.dispatchEvent(new CustomEvent<TrackCutSignal>(GLITCHR_TRACK_CUT_EVENT, { detail: { deck, mediaId: next.mediaId, reserve: true, promote: true } }));
          return true;
        }
        if (!preload && !prepared.armed) {
          prepared.armed = true;
          prepared.reason = reason;
          prepared.requestedAt = now;
          window.dispatchEvent(new CustomEvent<TrackCutSignal>(GLITCHR_TRACK_CUT_EVENT, { detail: { deck, mediaId: prepared.mediaId } }));
        } else if (!preload && reason === "peak") {
          enqueuePeaks(deck, 1, "audio");
        }
        return true;
      }
      const queued = reserved.get(deck);
      if (queued) {
        reserved.delete(deck);
        pending.set(deck, { ...queued, armed: !preload, reason, requestedAt: now });
        window.dispatchEvent(new CustomEvent<TrackCutSignal>(GLITCHR_TRACK_CUT_EVENT, { detail: { deck, mediaId: queued.mediaId, reserve: true, promote: true, ...(preload ? { preload: true } : {}) } }));
        return true;
      }
      const ids = new Set(track.mediaIds);
      const candidate = pickRandomPlayableMedia(state.media.filter((item) => ids.has(item.id)), track.deck.mediaId);
      if (!candidate || (candidate.kind === "image" && candidate.id === track.deck.mediaId)) { schedule(deck, now); return true; }
      pending.set(deck, { mediaId: candidate.id, requestedAt: now, reason, armed: !preload });
      // Keep the current source playing until the spare decoder is ready.
      window.dispatchEvent(new CustomEvent<TrackCutSignal>(GLITCHR_TRACK_CUT_EVENT, { detail: { deck, mediaId: candidate.id, ...(preload ? { preload: true } : {}) } }));
      return true;
    };
    const reserveCut = (deck: string, reason: CutReason, now: number) => {
      const state = useAppStore.getState();
      const track = state.tracks.find((candidate) => candidate.id === deck);
      const head = pending.get(deck);
      if (!track?.deck.playing || !head || reserved.has(deck) || !allowed(reason)) return;
      const ids = new Set(track.mediaIds);
      const library = state.media.filter((item) => ids.has(item.id));
      const alternatives = library.filter((item) => item.id !== head.mediaId);
      const candidate = pickRandomPlayableMedia(alternatives.length ? alternatives : library, head.mediaId);
      if (!candidate || candidate.kind === "camera" || candidate.kind === "screen" || (candidate.kind === "image" && candidate.id === head.mediaId)) return;
      reserved.set(deck, { mediaId: candidate.id, requestedAt: now, reason, armed: false });
      window.dispatchEvent(new CustomEvent<TrackCutSignal>(GLITCHR_TRACK_CUT_EVENT, { detail: { deck, mediaId: candidate.id, preload: true, reserve: true } }));
    };
    const onReady = (event: Event) => {
      const signal = (event as CustomEvent<TrackCutSignal>).detail;
      if (!signal) return;
      if (signal.preload) {
        const candidate = (signal.reserve ? reserved : pending).get(signal.deck);
        if (candidate?.mediaId === signal.mediaId) candidate.ready = true;
        const waiting = pending.get(signal.deck);
        if (signal.reserve && waiting?.armed && !waiting.ready && allowed(waiting.reason)) requestCut(signal.deck, waiting.reason, performance.now());
        return;
      }
      const request = pending.get(signal.deck);
      if (!request?.armed || request.mediaId !== signal.mediaId) return;
      const state = useAppStore.getState();
      const track = state.tracks.find((candidate) => candidate.id === signal.deck);
      if (!track?.deck.playing || !track.mediaIds.includes(signal.mediaId) || !allowed(request.reason)) { cancel(signal.deck); return; }
      state.assignMedia(signal.deck, signal.mediaId);
      pending.delete(signal.deck);
      schedule(signal.deck, performance.now());
      // A peak received during decoding remains pending. Allow the committed
      // frame to appear before replaying it; never burst multiple swaps in one frame.
      const queued = queuedPeaks.get(signal.deck) ?? 0;
      if (queued > 0 && !queuedTimers.has(signal.deck)) {
        const timer = window.setTimeout(() => {
          queuedTimers.delete(signal.deck);
          const source = dequeuePeak(signal.deck);
          if (source === "chaos" && chaosBurstFor(useAppStore.getState()) === 0) return;
          if (source) requestCut(signal.deck, "peak", performance.now());
        }, Math.ceil(1_000 / Math.max(1, state.output.fps)));
        queuedTimers.set(signal.deck, timer);
      }
    };
    window.addEventListener(GLITCHR_TRACK_CUT_READY_EVENT, onReady);
    const randomizeSelected = (event: Event) => {
      const ids = (event as CustomEvent<{ trackIds: string[] }>).detail?.trackIds;
      if (!Array.isArray(ids)) return;
      const state = useAppStore.getState();
      for (const id of new Set(ids)) {
        if (!state.tracks.some((track) => track.id === id && track.mediaIds.length)) continue;
        // A predecoded random candidate can be used immediately by this button.
        if (pending.get(id)?.armed) cancel(id);
        state.patchDeck(id, { playing: true });
        requestCut(id, "manual", performance.now());
      }
    };
    window.addEventListener(RANDOMIZE_TRACKS_EVENT, randomizeSelected);
    const processPeak = () => {
      const state = useAppStore.getState();
      if (!state.audio.enabled || !state.audio.cutOnPeak) return;
      const now = performance.now();
      const threshold = bounded(state.audio.peakThreshold, 0.01, 1, 0.55);
      const cooldown = bounded(state.audio.peakCooldownMs, 10, 2_000, 80);
      // Level reflects the selected band and sensitivity. Fast peak cuts use
      // their own cooldown, independently of timed fragment duration.
      if (state.audioMeter.level < threshold || now - lastPeakCut < cooldown) return;
      lastPeakCut = now;
      const chaosBurst = chaosBurstFor(state);
      for (const track of state.tracks) {
        // The normal eligible peak still requests its usual cut. Caos only
        // adds lightweight queue counts; media candidates are prepared later
        // by the existing decoder path, never retained per burst.
        if (!requestCut(track.id, "peak", now) || chaosBurst === 0) continue;
        enqueuePeaks(track.id, chaosBurst, "chaos");
      }
    };
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.audioMeter !== previous.audioMeter) processPeak();
      if (state.chaos !== previous.chaos && chaosBurstFor(state) === 0) clearQueuedChaos();
      if (state.audio !== previous.audio) {
        if (state.audio.cutMinSeconds !== previous.audio.cutMinSeconds || state.audio.cutMaxSeconds !== previous.audio.cutMaxSeconds || state.audio.autoCut !== previous.audio.autoCut) {
          for (const track of state.tracks) schedule(track.id, performance.now());
        }
        if (!state.audio.cutOnPeak || !state.audio.enabled) {
          lastPeakCut = -Infinity;
          clearQueuedChaos();
        }
      }
      if (state.audio !== previous.audio || state.tracks !== previous.tracks) {
        for (const [deck, request] of pending) {
          const track = state.tracks.find((candidate) => candidate.id === deck);
          if (!track?.deck.playing || !track.mediaIds.includes(request.mediaId) || !allowed(request.reason)) cancel(deck);
        }
        for (const [deck, request] of reserved) {
          const track = state.tracks.find((candidate) => candidate.id === deck);
          if (!track?.deck.playing || !track.mediaIds.includes(request.mediaId) || !allowed(request.reason)) cancel(deck);
        }
      }
    });
    const timer = window.setInterval(() => {
      const state = useAppStore.getState();
      const now = performance.now();
      const ids = new Set(state.tracks.map((track) => track.id));
      for (const deck of deadlines.keys()) if (!ids.has(deck)) deadlines.delete(deck);
      for (const [deck, request] of pending) {
        if (request.armed && now - request.requestedAt > 5_000) { cancel(deck); schedule(deck, now); }
      }
      for (const track of state.tracks) {
        if (!deadlines.has(track.id) || !track.deck.playing) schedule(track.id, now);
        if (state.audio.autoCut && now >= (deadlines.get(track.id) ?? Infinity)) requestCut(track.id, "timed", now);
        // Decode and park the next random fragment before a timer or audio peak.
        // Two parked candidates per track absorb bursts without continuous playback.
        if (state.audio.autoCut || (state.audio.enabled && state.audio.cutOnPeak)) {
          requestCut(track.id, state.audio.autoCut ? "timed" : "peak", now, true);
          reserveCut(track.id, state.audio.autoCut ? "timed" : "peak", now);
        }
      }
    }, 16);
    return () => {
      unsubscribe(); clearInterval(timer);
      window.removeEventListener(GLITCHR_TRACK_CUT_READY_EVENT, onReady);
      window.removeEventListener(RANDOMIZE_TRACKS_EVENT, randomizeSelected);
      for (const deck of new Set([...pending.keys(), ...reserved.keys()])) cancel(deck);
      for (const timer of queuedTimers.values()) window.clearTimeout(timer);
    };
  }, [enabled]);
}
