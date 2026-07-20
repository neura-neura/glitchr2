import type { ReactNode } from "react";
import { Switch } from "@/components/ui/switch";

interface ToggleRowProps {
  label: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  icon?: ReactNode;
  disabled?: boolean;
}

export function ToggleRow({ label, description, checked, onCheckedChange, icon, disabled }: ToggleRowProps) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5">
      <span className="flex min-w-0 items-center gap-2">
        {icon && <span className="text-white/38">{icon}</span>}
        <span className="min-w-0">
          <span className="block text-[10px] font-medium text-white/65">{label}</span>
          {description && <span className="mt-0.5 block text-[9px] leading-tight text-white/30">{description}</span>}
        </span>
      </span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
    </label>
  );
}

