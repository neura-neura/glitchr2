import { useEffect, useRef, useState } from "react";
import { receiveOutput, type MirrorSettings } from "@/lib/output-mirror";
import { toggleCurrentFullscreen } from "@/lib/desktop";

export function OutputView() {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [direct, setDirect] = useState(false);
  const [status, setStatus] = useState<string | null>("Conectando con la vista previa…");
  const [settings, setSettings] = useState<MirrorSettings>();
  const [cursorVisible, setCursorVisible] = useState(true);

  useEffect(() => {
    if (!video.current || !canvas.current) return;
    try {
      return receiveOutput(video.current, canvas.current, setSettings, setStatus, setDirect);
    } catch {
      setStatus("Esta ventana no pudo recibir la vista previa");
    }
  }, []);

  useEffect(() => {
    let timer = window.setTimeout(() => setCursorVisible(false), 1_500);
    const onMove = () => {
      setCursorVisible(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => setCursorVisible(false), 1_500);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "f" || event.key === "F11") {
        event.preventDefault();
        void toggleCurrentFullscreen();
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("keydown", onKey);
    return () => { clearTimeout(timer); window.removeEventListener("mousemove", onMove); window.removeEventListener("keydown", onKey); };
  }, []);

  return (
    <main
      className="size-full bg-black"
      style={{ cursor: cursorVisible ? "default" : "none" }}
      onDoubleClick={() => void toggleCurrentFullscreen()}
    >
      <canvas ref={canvas} hidden={!direct} className="size-full -scale-y-100 object-contain" aria-label="Salida visual Glitchr" />
      <video ref={video} className={direct ? "hidden" : "block size-full object-contain"} aria-label="Salida visual Glitchr"
        autoPlay muted playsInline disablePictureInPicture onClick={() => void video.current?.play().catch(() => undefined)} />
      {settings?.safeArea && <div className="pointer-events-none absolute inset-[5%] border border-dashed border-white/18">
        <div className="absolute inset-[5%] border border-white/8" />
      </div>}
      {settings?.showHud && <div className="pointer-events-none absolute bottom-4 left-4 rounded-sm bg-black/65 px-2 py-1 font-mono text-[9px] text-white/68">
        {Math.round(settings.level * 100)} AUDIO · {settings.dither.toUpperCase()} · A/B {Math.round(settings.crossfader * 100)}
      </div>}
      {status && <p role="status" className="pointer-events-none absolute inset-x-4 bottom-8 text-center text-xs text-white/65">{status}</p>}
    </main>
  );
}
