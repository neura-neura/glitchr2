import { describe, expect, it } from "vitest";
import {
  fitOutputWindowToMonitor,
  selectInitialOutputMonitor,
  selectNextOutputMonitor,
  toLogicalWindowOptions,
  type MonitorGeometry,
} from "@/lib/output-monitors";

const monitor = (
  name: string,
  x: number,
  width = 1920,
  height = 1080,
  scaleFactor = 1,
): MonitorGeometry => ({
  name,
  position: { x, y: 0 },
  size: { width, height },
  workArea: { position: { x, y: 0 }, size: { width, height: height - 40 } },
  scaleFactor,
});

describe("output monitor placement", () => {
  it("opens on a non-primary monitor when one is available", () => {
    const primary = monitor("Operator", 0);
    const projector = monitor("Projector", -1920);

    expect(selectInitialOutputMonitor([primary, projector], primary)).toBe(projector);
  });

  it("cycles from the monitor containing the output center", () => {
    const operator = monitor("Operator", 0);
    const projector = monitor("Projector", 1920);
    const confidence = monitor("Confidence", 3840);

    expect(selectNextOutputMonitor(
      [operator, projector, confidence],
      { position: { x: 2100, y: 100 }, size: { width: 1280, height: 720 } },
    )).toBe(confidence);
  });

  it("fits and centers a 16:9 output inside the monitor work area", () => {
    const smallDisplay = monitor("Small", 1920, 1024, 768);
    const bounds = fitOutputWindowToMonitor(smallDisplay);

    expect(bounds.size).toEqual({ width: 1024, height: 576 });
    expect(bounds.position).toEqual({ x: 1920, y: 76 });
  });

  it("converts physical placement to logical creation options for HiDPI", () => {
    const hidpi = monitor("HiDPI", 1920, 2560, 1440, 2);
    const options = toLogicalWindowOptions(fitOutputWindowToMonitor(hidpi), hidpi.scaleFactor);

    expect(options.width).toBe(1244);
    expect(options.height).toBe(700);
    expect(options.x).toBe(978);
  });
});
