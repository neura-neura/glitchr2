import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { useAppStore } from "@/store/use-app-store";
import type { SubtitleCue } from "@/types";

interface CuePointerDrag {
  pointerId: number;
  mode: "move" | "resize";
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  originFontSize: number;
  frameWidth: number;
  frameHeight: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function SubtitleOverlayEditor() {
  const settings = useAppStore((state) => state.subtitleSettings);
  const selectedId = useAppStore((state) => state.selectedSubtitleId);
  const selectSubtitleCue = useAppStore((state) => state.selectSubtitleCue);
  const updateSubtitleCue = useAppStore((state) => state.updateSubtitleCue);
  const dragRef = useRef<CuePointerDrag | null>(null);
  const cue = settings.cues.find((item) => item.id === selectedId) ?? null;

  if (!cue) return null;

  const beginPointer = (event: PointerEvent<HTMLDivElement>) => {
    const frame = event.currentTarget.closest(".subtitle-overlay-root");
    const bounds = frame?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    event.preventDefault();
    selectSubtitleCue(cue.id);
    const resize = event.target instanceof Element && event.target.closest("[data-subtitle-resize]");
    dragRef.current = {
      pointerId: event.pointerId,
      mode: resize ? "resize" : "move",
      startX: event.clientX,
      startY: event.clientY,
      originX: cue.x,
      originY: cue.y,
      originFontSize: cue.fontSize,
      frameWidth: bounds.width,
      frameHeight: bounds.height,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const movePointer = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.mode === "move") {
      updateSubtitleCue(cue.id, {
        x: clamp(drag.originX + (event.clientX - drag.startX) / drag.frameWidth, 0.02, 0.98),
        y: clamp(drag.originY + (event.clientY - drag.startY) / drag.frameHeight, 0.02, 0.98),
      });
    } else {
      updateSubtitleCue(cue.id, { fontSize: clamp(drag.originFontSize + (event.clientY - drag.startY) / drag.frameHeight * 100, 1, 30) });
    }
  };

  const endPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  };

  const handleKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    const resize = event.target instanceof Element && event.target.closest("[data-subtitle-resize]");
    if (resize && ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const delta = (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 1 : 0.5);
      updateSubtitleCue(cue.id, { fontSize: clamp(cue.fontSize + delta, 1, 30) });
      return;
    }
    const step = event.shiftKey ? 0.05 : 0.01;
    const next: Partial<SubtitleCue> = {};
    if (event.key === "ArrowLeft") next.x = clamp(cue.x - step, 0.02, 0.98);
    else if (event.key === "ArrowRight") next.x = clamp(cue.x + step, 0.02, 0.98);
    else if (event.key === "ArrowUp") next.y = clamp(cue.y - step, 0.02, 0.98);
    else if (event.key === "ArrowDown") next.y = clamp(cue.y + step, 0.02, 0.98);
    else return;
    event.preventDefault();
    event.stopPropagation();
    updateSubtitleCue(cue.id, next);
  };

  return (
    <div className="subtitle-overlay-root" aria-label="Posición del subtítulo seleccionado">
      <div
        className="subtitle-guide"
        role="group"
        aria-label={`Mover y redimensionar subtítulo: ${cue.text || "sin texto"}`}
        tabIndex={0}
        onPointerDown={beginPointer}
        onPointerMove={movePointer}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onLostPointerCapture={endPointer}
        onKeyDown={handleKeyboard}
        onClick={() => selectSubtitleCue(cue.id)}
        style={{
          left: `${cue.x * 100}%`,
          top: `${cue.y * 100}%`,
          fontFamily: cue.fontFamily,
          fontSize: `${cue.fontSize}cqh`,
          color: "transparent",
        }}
      >
        <span className="subtitle-guide-text">{cue.text || "Escribe el subtítulo"}</span>
        <span className="subtitle-guide-label" aria-hidden="true">Mover · ajustar tamaño</span>
        <button type="button" data-subtitle-resize aria-label="Cambiar tamaño del texto arrastrando o con flechas" title="Arrastra o usa flechas para ajustar tamaño" className="subtitle-guide-resize" />
      </div>
    </div>
  );
}
