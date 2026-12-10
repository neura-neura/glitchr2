import { version } from "../../../package.json";
import { Info, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export function AboutDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild><Button variant="ghost" size="icon-sm" title="Acerca de Glitchr"><Info /></Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <div className="mb-3 flex size-10 items-center justify-center rounded bg-white text-lg font-black text-black">G</div>
          <DialogTitle>Glitchr · Live Visual Engine</DialogTitle>
          <DialogDescription>Versión {version} · instrumento audiovisual local para performance y VJing.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-[9px] leading-relaxed text-white/43">
          <div className="flex gap-2 rounded border border-white/8 bg-white/[0.025] p-3">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-white/60" />
            <p>Sin nube, cuentas ni telemetría. Tus videos, audio y grabaciones permanecen en tu máquina.</p>
          </div>
          <p>El motor clásico contiene software derivado de <span className="text-white/70">Dithering Studio / Steinberg Image</span>, Copyright 2025 Oslo418 y colaboradores, bajo Apache License 2.0. Modificado para Glitchr en 2026.</p>
          <p>Las licencias y avisos completos se distribuyen en los recursos de la aplicación y en <span className="font-mono text-white/58">THIRD_PARTY_NOTICES.md</span>.</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
