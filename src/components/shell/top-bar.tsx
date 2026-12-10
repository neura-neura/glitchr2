import { MidiDialog } from "@/components/shell/midi-dialog";
import { AboutDialog } from "@/components/shell/about-dialog";
import type { MidiControlsState } from "@/features/control";
export function TopBar({ midi }: { midi: MidiControlsState }) {
  return <header className="studio-header"><div><h1>GLITCHR <span>STUDIO</span></h1><p>Mezcla videos. Transforma la imagen. Graba el momento.</p></div><div className="flex items-center gap-2"><AboutDialog /><MidiDialog midi={midi} /></div></header>;
}
