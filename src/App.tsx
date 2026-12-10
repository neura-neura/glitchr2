import { useMemo, useRef } from "react";
import { InspectorPanel } from "@/components/inspector/inspector-panel";
import { MediaLibrary } from "@/components/library/media-library";
import { OutputView } from "@/components/output/output-view";
import { StatusBar } from "@/components/shell/status-bar";
import { TopBar } from "@/components/shell/top-bar";
import { StageWorkspace, type StageWorkspaceHandle } from "@/components/stage/stage-workspace";
import { ResizableStudioLayout } from "@/components/shell/resizable-studio-layout";
import { FACTORY_PRESETS } from "@/lib/constants";
import { toggleOutputFullscreen } from "@/lib/desktop";
import { useAudioEngine } from "@/hooks/use-audio-engine";
import { useAutoCuts } from "@/hooks/use-auto-cuts";
import { useAppStore } from "@/store/use-app-store";
import { usePerformanceControls, type MidiVisualParameter, type PresetSlot } from "@/features/control";

function OperatorApp() {
  const stageRef = useRef<StageWorkspaceHandle>(null);
  useAudioEngine(true);
  useAutoCuts(true);

  const actions = useMemo(() => ({
    togglePlayback: () => {
      const state = useAppStore.getState();
      const track = state.tracks.find((candidate) => candidate.id === state.activeDeck);
      if (track) state.patchDeck(track.id, { playing: !track.deck.playing });
    },
    recallPreset: (slot: PresetSlot) => {
      const state = useAppStore.getState();
      const presets = [...FACTORY_PRESETS, ...state.customPresets];
      const preset = presets[slot - 1];
      if (preset) { state.applyPreset(preset); state.setStatus(`LOOK ${slot} · ${preset.name}`); }
    },
    selectDeck: (deck: string) => useAppStore.getState().setActiveDeck(deck),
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
    <div className="studio-app flex size-full flex-col">
      <TopBar midi={controls.midi} />
      <ResizableStudioLayout
        library={<MediaLibrary />}
        stage={<StageWorkspace ref={stageRef} />}
        inspector={<InspectorPanel />}
      />
      <StatusBar />
    </div>
  );
}

export default function App() {
  const isOutput = new URLSearchParams(window.location.search).get("output") === "1";
  return isOutput ? <OutputView /> : <OperatorApp />;
}
