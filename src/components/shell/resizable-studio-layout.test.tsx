import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ResizableStudioLayout } from "@/components/shell/resizable-studio-layout";

describe("ResizableStudioLayout", () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  });
  afterEach(cleanup);

  it("resizes panels with the keyboard, preserves the stage minimum, and saves widths", async () => {
    render(
      <ResizableStudioLayout
        library={<aside id="library-panel">Library</aside>}
        stage={<section id="stage-panel">Stage</section>}
        inspector={<aside id="inspector-panel">Inspector</aside>}
      />,
    );

    const librarySplitter = screen.getByRole("separator", { name: "Ancho de biblioteca" });
    const inspectorSplitter = screen.getByRole("separator", { name: "Ancho de inspector" });

    expect(librarySplitter).toHaveAttribute("aria-valuemax", "784");
    const initialLibraryMax = Number(librarySplitter.getAttribute("aria-valuemax"));
    fireEvent.keyDown(librarySplitter, { key: "End" });
    expect(Number(librarySplitter.getAttribute("aria-valuenow"))).toBe(initialLibraryMax);
    fireEvent.keyDown(inspectorSplitter, { key: "Home" });

    const libraryWidth = Number(librarySplitter.getAttribute("aria-valuenow"));
    const inspectorWidth = Number(inspectorSplitter.getAttribute("aria-valuenow"));
    expect(libraryWidth + inspectorWidth + 24 + 280).toBeLessThanOrEqual(window.innerWidth);
    expect(inspectorWidth).toBe(240);

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem("glitchr-studio-panel-widths-v1") ?? "{}") as { library: number; inspector: number };
      expect(saved).toEqual({ library: libraryWidth, inspector: inspectorWidth });
    });
  });

  it("limits either panel against the other panel at a 1280px workspace", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    render(
      <ResizableStudioLayout
        library={<aside id="library-panel">Library</aside>}
        stage={<section id="stage-panel">Stage</section>}
        inspector={<aside id="inspector-panel">Inspector</aside>}
      />,
    );

    const librarySplitter = screen.getByRole("separator", { name: "Ancho de biblioteca" });
    const inspectorSplitter = screen.getByRole("separator", { name: "Ancho de inspector" });
    fireEvent.keyDown(librarySplitter, { key: "End" });
    fireEvent.keyDown(inspectorSplitter, { key: "End" });

    const libraryWidth = Number(librarySplitter.getAttribute("aria-valuenow"));
    const inspectorWidth = Number(inspectorSplitter.getAttribute("aria-valuenow"));
    expect(Number(inspectorSplitter.getAttribute("aria-valuemax"))).toBe(inspectorWidth);
    expect(libraryWidth + inspectorWidth + 24 + 280).toBeLessThanOrEqual(1280);
  });
});
