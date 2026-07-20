import { useMemo, useRef } from "react";
import { InspectorPanel } from "@/components/inspector/inspector-panel";
import { MediaLibrary } from "@/components/library/media-library";
import { OutputView } from "@/components/output/output-view";
import { StatusBar } from "@/components/shell/status-bar";
import { TopBar } from "@/components/shell/top-bar";
import { StageWorkspace, type StageWorkspaceHandle } from "@/components/stage/stage-workspace";
import { FACTORY_PRESETS } from "@/lib/constants";
import { toggleOutputFullscreen } from "@/lib/desktop";
import { useAudioEngine } from "@/hooks/use-audio-engine";
import { useAutoCuts } from "@/hooks/use-auto-cuts";
import { usePerformanceSync } from "@/hooks/use-performance-sync";
import { useAppStore } from "@/store/use-app-store";
import { usePerformanceControls, type MidiVisualParameter, type PresetSlot } from "@/features/control";

function OperatorApp() {
  const stageRef = useRef<StageWorkspaceHandle>(null);
  usePerformanceSync(false);
  useAudioEngine(true);
  useAutoCuts(true);

  const actions = useMemo(() => ({
    togglePlayback: () => {
      const state = useAppStore.getState();
      const deck = state.activeDeck === "a" ? state.deckA : state.deckB;
      state.patchDeck(state.activeDeck, { playing: !deck.playing });
    },
    recallPreset: (slot: PresetSlot) => {
      const state = useAppStore.getState();
      const presets = [...FACTORY_PRESETS, ...state.customPresets];
      const preset = presets[slot - 1];
      if (preset) { state.applyPreset(preset); state.setStatus(`LOOK ${slot} · ${preset.name}`); }
    },
    selectDeck: (deck: "a" | "b") => useAppStore.getState().setActiveDeck(deck),
    nudgeCrossfader: (delta: number) => {
      const state = useAppStore.getState();
      state.setCrossfader(state.crossfader + delta);
    },
    toggleOutputFullscreen: () => {
      void toggleOutputFullscreen().catch((error) => useAppStore.getState().setStatus(String(error)));
    },
    toggleMonitor: () => {
      const state = useAppStore.getState();
      state.patchOutput({ showHud: !state.output.showHud });
    },
    panicBypass: () => {
      const state = useAppStore.getState();
      state.panicBypass();
      state.setStatus("PANIC · efectos en bypass");
    },
    toggleRecording: () => stageRef.current?.toggleRecording(),
    setCrossfader: (value: number) => useAppStore.getState().setCrossfader(value),
    setVisualParameter: (parameter: MidiVisualParameter, value: number) => useAppStore.getState().patchVisual({ [parameter]: value }),
  }), []);

  const controls = usePerformanceControls({ actions, midi: { autoConnect: false } });

  return (
    <div className="app-noise flex size-full flex-col">
      <TopBar midi={controls.midi} />
      <main className="grid min-h-0 flex-1 grid-cols-[236px_minmax(0,1fr)_302px]">
        <MediaLibrary />
        <StageWorkspace ref={stageRef} />
        <InspectorPanel />
      </main>
      <StatusBar />
    </div>
  );
}

export default function App() {
  const isOutput = new URLSearchParams(window.location.search).get("output") === "1";
  return isOutput ? <OutputView /> : <OperatorApp />;
}
