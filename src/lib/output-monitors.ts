export interface MonitorGeometry {
  name?: string | null;
  position: { x: number; y: number };
  size: { width: number; height: number };
  workArea: {
    position: { x: number; y: number };
    size: { width: number; height: number };
  };
  scaleFactor: number;
}

export interface OutputWindowBounds {
  position: { x: number; y: number };
  size: { width: number; height: number };
}

const sameMonitor = (left: MonitorGeometry, right: MonitorGeometry) =>
  left.position.x === right.position.x
  && left.position.y === right.position.y
  && left.size.width === right.size.width
  && left.size.height === right.size.height;

export function selectInitialOutputMonitor<T extends MonitorGeometry>(
  monitors: readonly T[],
  primary: MonitorGeometry | null,
): T | null {
  if (monitors.length === 0) return null;
  if (monitors.length === 1) return monitors[0];

  if (primary) {
    const secondary = monitors.find((monitor) => !sameMonitor(monitor, primary));
    if (secondary) return secondary;
  }

  // Tauri normally returns the primary monitor first. This fallback still favors
  // a second display when the platform cannot identify the primary endpoint.
  return monitors[1];
}

function distanceSquaredToMonitor(
  monitor: MonitorGeometry,
  point: { x: number; y: number },
) {
  const centerX = monitor.position.x + monitor.size.width / 2;
  const centerY = monitor.position.y + monitor.size.height / 2;
  return (centerX - point.x) ** 2 + (centerY - point.y) ** 2;
}

function monitorIndexForWindow(
  monitors: readonly MonitorGeometry[],
  bounds: OutputWindowBounds,
) {
  const center = {
    x: bounds.position.x + bounds.size.width / 2,
    y: bounds.position.y + bounds.size.height / 2,
  };
  const containingIndex = monitors.findIndex((monitor) => (
    center.x >= monitor.position.x
    && center.x < monitor.position.x + monitor.size.width
    && center.y >= monitor.position.y
    && center.y < monitor.position.y + monitor.size.height
  ));
  if (containingIndex >= 0) return containingIndex;

  let nearestIndex = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  monitors.forEach((monitor, index) => {
    const distance = distanceSquaredToMonitor(monitor, center);
    if (distance < nearestDistance) {
      nearestIndex = index;
      nearestDistance = distance;
    }
  });
  return nearestIndex;
}

export function selectNextOutputMonitor<T extends MonitorGeometry>(
  monitors: readonly T[],
  currentBounds: OutputWindowBounds,
): T | null {
  if (monitors.length === 0) return null;
  const currentIndex = monitorIndexForWindow(monitors, currentBounds);
  return monitors[(currentIndex + 1) % monitors.length];
}

export function fitOutputWindowToMonitor(
  monitor: MonitorGeometry,
  desiredLogicalSize = { width: 1280, height: 720 },
): OutputWindowBounds {
  const scaleFactor = Math.max(0.1, monitor.scaleFactor);
  const desiredWidth = Math.max(1, Math.round(desiredLogicalSize.width * scaleFactor));
  const desiredHeight = Math.max(1, Math.round(desiredLogicalSize.height * scaleFactor));
  const availableWidth = Math.max(1, monitor.workArea.size.width);
  const availableHeight = Math.max(1, monitor.workArea.size.height);
  const fitScale = Math.min(1, availableWidth / desiredWidth, availableHeight / desiredHeight);
  const width = Math.max(1, Math.floor(desiredWidth * fitScale));
  const height = Math.max(1, Math.floor(desiredHeight * fitScale));

  return {
    position: {
      x: monitor.workArea.position.x + Math.floor((availableWidth - width) / 2),
      y: monitor.workArea.position.y + Math.floor((availableHeight - height) / 2),
    },
    size: { width, height },
  };
}

export function toLogicalWindowOptions(bounds: OutputWindowBounds, scaleFactor: number) {
  const safeScaleFactor = Math.max(0.1, scaleFactor);
  return {
    x: bounds.position.x / safeScaleFactor,
    y: bounds.position.y / safeScaleFactor,
    width: bounds.size.width / safeScaleFactor,
    height: bounds.size.height / safeScaleFactor,
  };
}
