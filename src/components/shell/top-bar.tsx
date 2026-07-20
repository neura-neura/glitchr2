import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MidiDialog } from "@/components/shell/midi-dialog";
import { openOutputWindow } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import type { MidiControlsState } from "@/features/control";
import { AboutDialog } from "@/components/shell/about-dialog";

interface TopBarProps {
  midi: MidiControlsState;
}

function Indicator({ label, active, detail }: { label: string; active: boolean; detail?: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className={cn("signal-dot", active ? "text-white/72" : "text-white/14")} />
      <span className="font-mono text-[8px] uppercase tracking-[0.12em] text-white/30">{label}{detail ? ` · ${detail}` : ""}</span>
    </div>
  );
}

export function TopBar({ midi }: TopBarProps) {
  const audio = useAppStore((state) => state.audio);
  const meter = useAppStore((state) => state.audioMeter);
  const stats = useAppStore((state) => state.engineStats);
  const setStatus = useAppStore((state) => state.setStatus);
  return (
    <header className="flex h-11 shrink-0 items-center border-b border-white/[0.075] bg-[#090909]/95 px-3 backdrop-blur-xl">
      <div className="flex min-w-56 items-center gap-3">
        <div className="flex size-6 items-center justify-center rounded-sm bg-white text-[11px] font-black tracking-tighter text-black">G</div>
        <div className="flex items-baseline gap-2">
          <h1 className="text-[12px] font-black tracking-[0.26em] text-white">GLITCHR</h1>
          <span className="font-mono text-[7px] tracking-wider text-white/25">LIVE / 2.0</span>
        </div>
      </div>

      <div className="flex flex-1 items-center justify-center gap-5">
        <Indicator label="GPU" active={stats.fps > 0} detail={stats.fps > 0 ? `${Math.round(stats.fps)} FPS` : "BOOT"} />
        <Indicator label="AUDIO" active={audio.enabled && !meter.error} detail={audio.band} />
        <Indicator label="MIDI" active={midi.availability === "ready"} detail={midi.availability === "ready" ? String(midi.inputs.length) : undefined} />
      </div>

      <div className="flex min-w-56 items-center justify-end gap-1">
        <AboutDialog />
        <MidiDialog midi={midi} />
        <Button variant="secondary" size="sm" onClick={() => void openOutputWindow().catch((error) => setStatus(String(error)))}><ExternalLink /> Output</Button>
      </div>
    </header>
  );
}
