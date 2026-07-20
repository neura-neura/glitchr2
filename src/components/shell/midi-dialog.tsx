import { Command, Radio, RotateCcw, Trash2, Unplug, Waves } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  MIDI_TARGET_SPECS,
  createDefaultMidiMappings,
  type MidiControlTarget,
  type MidiControlsState,
} from "@/features/control";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";

interface MidiDialogProps {
  midi: MidiControlsState;
}

const targets = Object.entries(MIDI_TARGET_SPECS) as Array<[MidiControlTarget, (typeof MIDI_TARGET_SPECS)[MidiControlTarget]]>;

export function MidiDialog({ midi }: MidiDialogProps) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<MidiControlTarget>("crossfader");
  const setStatus = useAppStore((state) => state.setStatus);
  const ready = midi.availability === "ready";

  const connect = async () => {
    const connected = await midi.connect();
    setStatus(connected ? "MIDI listo para performance" : midi.error ?? "MIDI no disponible");
    return connected;
  };

  const beginLearn = async () => {
    if (!ready && !(await connect())) return;
    midi.beginLearn(target);
    setStatus(`MIDI Learn · mueve un control para ${MIDI_TARGET_SPECS[target].label}`);
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => {
      setOpen(nextOpen);
      if (!nextOpen && midi.learningTarget) midi.cancelLearn();
    }}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" title="Configurar MIDI">
          <Command /> MIDI
        </Button>
      </DialogTrigger>
      <DialogContent className="w-[min(94vw,560px)]">
        <DialogHeader>
          <div className="mb-2 flex items-center gap-2">
            <span className={cn("signal-dot", ready ? "text-white/80" : "text-white/20")} />
            <span className="font-mono text-[8px] uppercase tracking-[0.16em] text-white/38">
              {ready ? `${midi.inputs.length} entradas activas` : midi.availability === "requesting" ? "Solicitando acceso" : "Desconectado"}
            </span>
          </div>
          <DialogTitle>Control MIDI</DialogTitle>
          <DialogDescription>CC1–CC8 vienen mapeados de fábrica en canal 1. MIDI Learn sustituye sólo el parámetro elegido.</DialogDescription>
        </DialogHeader>

        <div className="mb-4 flex items-center gap-2 rounded-md border border-white/9 bg-white/[0.025] p-2.5">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-medium text-white/72">{ready ? "Motor MIDI conectado" : midi.supported ? "Web MIDI disponible" : "Web MIDI no disponible"}</p>
            <p className="mt-0.5 truncate font-mono text-[8px] text-white/28">
              {midi.inputs.map((input) => input.name).join(" · ") || midi.error || "Conecta un controlador USB y autoriza el acceso."}
            </p>
          </div>
          {ready ? (
            <Button variant="ghost" size="sm" onClick={midi.disconnect}><Unplug /> Desconectar</Button>
          ) : (
            <Button variant="secondary" size="sm" disabled={!midi.supported || midi.availability === "requesting"} onClick={() => void connect()}><Radio /> Conectar</Button>
          )}
        </div>

        <div className="mb-4 rounded-md border border-white/9 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="mono-label text-white/62">MIDI Learn</span>
            {midi.lastMessage && <span className="font-mono text-[8px] text-white/30">CH {midi.lastMessage.channel} · CC {midi.lastMessage.cc} · {midi.lastMessage.value}</span>}
          </div>
          <div className="flex gap-2">
            <Select value={target} disabled={Boolean(midi.learningTarget)} onValueChange={(value) => setTarget(value as MidiControlTarget)}>
              <SelectTrigger className="flex-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                {targets.map(([value, spec]) => <SelectItem key={value} value={value}>{spec.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {midi.learningTarget ? (
              <Button variant="destructive" onClick={midi.cancelLearn}><Waves /> Cancelar</Button>
            ) : (
              <Button onClick={() => void beginLearn()}><Waves /> Aprender</Button>
            )}
          </div>
          {midi.learningTarget && (
            <p className="mt-2 animate-pulse font-mono text-[8px] uppercase tracking-wider text-white/62">Esperando CC para {MIDI_TARGET_SPECS[midi.learningTarget].label}…</p>
          )}
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="mono-label text-white/62">Mappings · {midi.mappings.length}</span>
            <div className="flex gap-1">
              <Button variant="ghost" size="sm" onClick={() => midi.replaceMappings(createDefaultMidiMappings())}><RotateCcw /> CC1–8</Button>
              <Button variant="ghost" size="sm" disabled={!midi.mappings.length} onClick={midi.clearMappings}><Trash2 /> Limpiar</Button>
            </div>
          </div>
          <div className="max-h-52 overflow-y-auto rounded-md border border-white/8 bg-black/25 p-1">
            {midi.mappings.length ? midi.mappings.map((binding) => (
              <div key={binding.id} className="flex h-9 items-center gap-2 rounded px-2 hover:bg-white/[0.04]">
                <span className="min-w-0 flex-1 truncate text-[9px] text-white/62">{MIDI_TARGET_SPECS[binding.target].label}</span>
                <span className="font-mono text-[8px] text-white/28">{binding.inputId === null ? "ANY" : binding.inputName ?? "DEVICE"} · CH {binding.channel} · CC {binding.cc}</span>
                <Button variant="ghost" size="icon-sm" title="Eliminar mapping" onClick={() => midi.removeMapping(binding.id)}><Trash2 /></Button>
              </div>
            )) : (
              <div className="p-5 text-center text-[9px] text-white/28">Sin mappings. Usa MIDI Learn o restaura CC1–CC8.</div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
