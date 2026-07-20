import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PanelSectionProps {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function PanelSection({ title, description, action, children, className }: PanelSectionProps) {
  return (
    <section className={cn("border-b border-white/[0.075] px-3.5 py-3.5 last:border-b-0", className)}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="mono-label text-white/74">{title}</h3>
          {description && <p className="mt-1 text-[9px] leading-relaxed text-white/32">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

