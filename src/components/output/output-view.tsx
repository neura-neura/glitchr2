import { useEffect, useState } from "react";
import { VisualCanvas } from "@/components/stage/visual-canvas";
import { usePerformanceSync } from "@/hooks/use-performance-sync";
import { startCurrentWindowDrag, toggleCurrentFullscreen } from "@/lib/desktop";

export function OutputView() {
  usePerformanceSync(true);
  const [cursorVisible, setCursorVisible] = useState(true);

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
      <button
        type="button"
        aria-label="Arrastrar ventana Output"
        title="Arrastrar Output a otra pantalla"
        className="group fixed left-1/2 top-0 z-50 flex h-7 w-36 -translate-x-1/2 cursor-grab items-start justify-center rounded-b active:cursor-grabbing"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          void startCurrentWindowDrag();
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <span className="rounded-b border-x border-b border-white/10 bg-black/75 px-3 py-1 font-mono text-[7px] tracking-[0.18em] text-white/0 opacity-0 backdrop-blur transition group-hover:text-white/55 group-hover:opacity-100 group-focus-visible:text-white/55 group-focus-visible:opacity-100">
          ARRASTRAR OUTPUT
        </span>
      </button>
      <VisualCanvas mode="output" />
    </main>
  );
}
