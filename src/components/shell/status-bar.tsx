import { useAppStore } from "@/store/use-app-store";

export function StatusBar() {
  const status = useAppStore((state) => state.statusMessage);
  const stats = useAppStore((state) => state.engineStats);
  const meter = useAppStore((state) => state.audioMeter);
  return (
    <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-white/[0.075] bg-[#080808] px-3 font-mono text-[7px] uppercase tracking-[0.11em] text-white/26">
      <div className="flex min-w-0 flex-1 items-center gap-2"><span className="signal-dot text-white/38" /><span className="truncate">{status}</span></div>
      <div className="hidden items-center gap-3 2xl:flex"><span>SPACE PLAY</span><span>A/B DECK</span><span>← → MIX</span><span>1–8 LOOK</span><span>P PANIC</span><span>R REC</span></div>
      <div className="ml-auto flex shrink-0 items-center gap-3 text-white/36">
        <span>AUDIO {Math.round(meter.level * 100).toString().padStart(3, "0")}</span>
        <span>{stats.width}×{stats.height}</span>
        <span>{stats.droppedFrames} DROP</span>
      </div>
    </footer>
  );
}

