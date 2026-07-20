import type { ReactNode } from "react";
import {
  usePerformanceControls,
  type PerformanceControlsState,
  type UsePerformanceControlsOptions,
} from "./use-performance-controls";

export interface PerformanceControlsProps extends UsePerformanceControlsOptions {
  /** Optional render prop for a MIDI status/learn UI. Without it this component is headless. */
  children?: ReactNode | ((controls: PerformanceControlsState) => ReactNode);
}

export function PerformanceControls({ children, ...options }: PerformanceControlsProps) {
  const controls = usePerformanceControls(options);
  if (typeof children === "function") return <>{children(controls)}</>;
  return children ? <>{children}</> : null;
}

