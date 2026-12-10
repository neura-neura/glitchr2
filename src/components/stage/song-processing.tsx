import { useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import { chooseRecordingSong } from "@/lib/desktop";
import { isTauri } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";

export function SongProcessing({ busy, setBusy }: { busy: boolean; setBusy: (value: boolean) => void }) {
  const output = useAppStore(state => state.output);
  const recording = useAppStore(state => state.recording);
  const job = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [skipped, setSkipped] = useState<{ name: string; reason: string }[]>([]);
  useEffect(() => () => job.current?.abort(), []);

  const choose = async () => {
    setChoosing(true);
    try {
      const song = await chooseRecordingSong();
      if (!song) return;
      const project = useAppStore.getState();
      if (project.output.recordSongPath?.startsWith("blob:")) URL.revokeObjectURL(project.output.recordSongPath);
      project.patchOutput({ recordSongPath: song.path, recordSongName: song.name });
    } catch (error) {
      useAppStore.getState().setStatus(`No se pudo cargar la canción: ${String(error)}`);
    } finally {
      setChoosing(false);
    }
  };

  const process = async () => {
    const project = useAppStore.getState();
    const path = project.output.recordSongPath;
    if (!path || job.current || project.recording) return;
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    setSkipped([]);
    setProgress(0);
    const title = (project.output.recordSongName ?? "cancion").replace(/\.[^.]+$/, "").replace(/[<>:"/\\|?*]/g, "-");
    const filename = `glitchr-${title}.webm`;
    try {
      const desktop = isTauri();
      const destination = desktop ? await save({ defaultPath: filename, filters: [{ name: "Video WebM", extensions: ["webm"] }] }) : null;
      if (desktop && !destination) return;
      const { processSong } = await import("@/lib/song-export");
      const omitted = await processSong(project, path, destination, filename, controller.signal, setProgress);
      setSkipped(omitted);
      project.setStatus(omitted.length
        ? `Video guardado. Archivos omitidos: ${omitted.length}. Consulta Procesar canción.`
        : "Video de la canción guardado");
    } catch (error) {
      project.setStatus(controller.signal.aborted
        ? "Procesamiento cancelado"
        : `No se pudo procesar la canción: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      job.current = null;
      setProgress(null);
      setCancelling(false);
      setBusy(false);
    }
  };

  return <details className="track-randomizer">
    <summary>Procesar canción</summary>
    <div className="track-randomizer-options" aria-busy={busy}>
      <Button variant="secondary" size="sm" disabled={recording || busy || choosing} onClick={() => void choose()}>
        {output.recordSongPath ? "Cambiar canción" : "Cargar canción"}
      </Button>
      {output.recordSongName && <span className="min-w-0 break-all text-xs">{output.recordSongName}</span>}
      <Button size="sm" disabled={recording || busy || choosing || !output.recordSongPath} onClick={() => void process()}>Procesar y exportar</Button>
      {progress !== null && <>
        <progress aria-label="Procesamiento de la canción" max={1} value={progress} />
        <span className="text-xs">{Math.round(progress * 100)} %</span>
        <Button size="sm" variant="secondary" disabled={cancelling} onClick={() => {
          setCancelling(true);
          job.current?.abort();
        }}>Cancelar</Button>
      </>}
    </div>
    {skipped.length > 0 && <details className="mt-2 text-xs">
      <summary>Archivos omitidos ({skipped.length})</summary>
      <ul className="my-1 space-y-1">
        {skipped.map(({ name, reason }, index) => <li key={index}><strong>{name}</strong> — {reason}</li>)}
      </ul>
    </details>}
  </details>;
}
