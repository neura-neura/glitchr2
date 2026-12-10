import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

const STORAGE_KEY = "glitchr-studio-panel-widths-v1";
const SPLITTER_WIDTH = 12;

interface PanelWidths {
  library: number;
  inspector: number;
}

interface ResizableStudioLayoutProps {
  library: ReactNode;
  stage: ReactNode;
  inspector: ReactNode;
}

interface DragState {
  panel: keyof PanelWidths;
  pointerX: number;
  widths: PanelWidths;
}

const DEFAULT_WIDTHS: PanelWidths = { library: 236, inspector: 352 };

function loadWidths(): PanelWidths {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) return DEFAULT_WIDTHS;
    const parsed = JSON.parse(stored) as Partial<PanelWidths>;
    return {
      library: Number.isFinite(parsed.library) ? Number(parsed.library) : DEFAULT_WIDTHS.library,
      inspector: Number.isFinite(parsed.inspector) ? Number(parsed.inspector) : DEFAULT_WIDTHS.inspector,
    };
  } catch {
    return DEFAULT_WIDTHS;
  }
}

function saveWidths(widths: PanelWidths) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
  } catch {
    // Panel sizing still works when browser storage is unavailable.
  }
}

function panelBounds(layoutWidth: number, widths: PanelWidths, panel: keyof PanelWidths) {
  const minLibrary = Math.min(184, layoutWidth * 0.22);
  const minInspector = Math.min(240, layoutWidth * 0.28);
  const minStage = Math.min(280, layoutWidth * 0.32);
  const available = Math.max(0, layoutWidth - SPLITTER_WIDTH * 2 - minStage);

  if (panel === "library") {
    return {
      min: minLibrary,
      max: Math.max(minLibrary, available - Math.max(minInspector, widths.inspector)),
    };
  }
  return {
    min: minInspector,
    max: Math.max(minInspector, available - Math.max(minLibrary, widths.library)),
  };
}

function fitWidths(widths: PanelWidths, layoutWidth: number): PanelWidths {
  const minLibrary = Math.min(184, layoutWidth * 0.22);
  const minInspector = Math.min(240, layoutWidth * 0.28);
  const minStage = Math.min(280, layoutWidth * 0.32);
  const available = Math.max(minLibrary + minInspector, layoutWidth - SPLITTER_WIDTH * 2 - minStage);
  const library = Math.max(minLibrary, Math.min(available - minInspector, widths.library));
  const inspector = Math.max(minInspector, Math.min(available - library, widths.inspector));
  return { library, inspector };
}

export function ResizableStudioLayout({ library, stage, inspector }: ResizableStudioLayoutProps) {
  const layoutRef = useRef<HTMLElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [widths, setWidths] = useState<PanelWidths>(loadWidths);
  const measureLayoutWidth = () => layoutRef.current?.getBoundingClientRect().width || window.innerWidth;

  const fitToLayout = useCallback(() => {
    const layoutWidth = measureLayoutWidth();
    setWidths((current) => fitWidths(current, layoutWidth));
  }, []);

  useEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(fitToLayout);
      observer.observe(layout);
      fitToLayout();
      return () => observer.disconnect();
    }
    fitToLayout();
  }, [fitToLayout]);

  useEffect(() => {
    const timer = window.setTimeout(() => saveWidths(widths), 180);
    return () => window.clearTimeout(timer);
  }, [widths]);

  const resize = (panel: keyof PanelWidths, value: number) => {
    const layoutWidth = measureLayoutWidth();
    setWidths((current) => {
      const bounds = panelBounds(layoutWidth, current, panel);
      return fitWidths({ ...current, [panel]: Math.max(bounds.min, Math.min(bounds.max, value)) }, layoutWidth);
    });
  };

  const beginDrag = (panel: keyof PanelWidths) => (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragRef.current = { panel, pointerX: event.clientX, widths };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const delta = event.clientX - drag.pointerX;
    resize(drag.panel, drag.widths[drag.panel] + (drag.panel === "library" ? delta : -delta));
  };

  const stopDrag = () => {
    if (dragRef.current) saveWidths(widths);
    dragRef.current = null;
  };

  const onSeparatorKeyDown = (panel: keyof PanelWidths) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const bounds = panelBounds(measureLayoutWidth(), widths, panel);
      resize(panel, event.key === "Home" ? bounds.min : bounds.max);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    resize(panel, widths[panel] + direction * (event.shiftKey ? 48 : 16) * (panel === "library" ? 1 : -1));
  };

  const layoutWidth = measureLayoutWidth();
  const libraryBounds = panelBounds(layoutWidth, widths, "library");
  const inspectorBounds = panelBounds(layoutWidth, widths, "inspector");
  const style = {
    "--library-width": `${widths.library}px`,
    "--inspector-width": `${widths.inspector}px`,
  } as CSSProperties;

  return (
    <main ref={layoutRef} className="studio-layout" style={style}>
      {library}
      <div
        role="separator"
        tabIndex={0}
        aria-label="Ancho de biblioteca"
        aria-orientation="vertical"
        aria-controls="library-panel"
        aria-valuemin={Math.round(libraryBounds.min)}
        aria-valuemax={Math.round(libraryBounds.max)}
        aria-valuenow={Math.round(widths.library)}
        className="studio-splitter"
        onPointerDown={beginDrag("library")}
        onPointerMove={moveDrag}
        onPointerUp={stopDrag}
        onLostPointerCapture={stopDrag}
        onKeyDown={onSeparatorKeyDown("library")}
      />
      <div className="studio-stage-column">{stage}</div>
      <div
        role="separator"
        tabIndex={0}
        aria-label="Ancho de inspector"
        aria-orientation="vertical"
        aria-controls="inspector-panel"
        aria-valuemin={Math.round(inspectorBounds.min)}
        aria-valuemax={Math.round(inspectorBounds.max)}
        aria-valuenow={Math.round(widths.inspector)}
        className="studio-splitter"
        onPointerDown={beginDrag("inspector")}
        onPointerMove={moveDrag}
        onPointerUp={stopDrag}
        onLostPointerCapture={stopDrag}
        onKeyDown={onSeparatorKeyDown("inspector")}
      />
      {inspector}
    </main>
  );
}
