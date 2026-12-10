import { useId } from "react";
import { RotateCcw } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";

interface ControlSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  disabled?: boolean;
  className?: string;
}

export function ControlSlider({ label, value, min, max, step = 0.01, defaultValue, onChange, format, disabled, className }: ControlSliderProps) {
  const labelId = useId();
  const display = format ? format(value) : value.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0);
  return (
    <div className={cn("group py-2", className)}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <label id={labelId} className="text-[10px] font-medium text-white/54">{label}</label>
        <div className="flex items-center gap-1.5">
          {defaultValue !== undefined && Math.abs(value - defaultValue) > step / 2 && (
            <button className="opacity-0 transition-opacity group-hover:opacity-60 hover:!opacity-100" onClick={() => onChange(defaultValue)} title="Restablecer" type="button">
              <RotateCcw className="size-2.5" />
            </button>
          )}
          <span className="min-w-10 text-right font-mono text-[9px] text-white/78">{display}</span>
        </div>
      </div>
      <Slider aria-labelledby={labelId} value={[value]} min={min} max={max} step={step} disabled={disabled} onValueChange={([next]) => onChange(next)} />
    </div>
  );
}

