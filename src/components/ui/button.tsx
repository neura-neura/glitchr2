import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md text-[11px] font-medium tracking-wide transition-colors outline-none disabled:pointer-events-none disabled:opacity-40 focus-visible:ring-1 focus-visible:ring-white/70 [&_svg]:pointer-events-none [&_svg]:size-3.5",
  {
    variants: {
      variant: {
        default: "bg-white text-black hover:bg-white/86",
        secondary: "border border-white/12 bg-white/6 text-white hover:bg-white/10",
        ghost: "text-white/62 hover:bg-white/7 hover:text-white",
        destructive: "border border-red-400/30 bg-red-500/12 text-red-200 hover:bg-red-500/20",
        outline: "border border-white/20 bg-transparent text-white hover:bg-white/8",
      },
      size: {
        default: "h-8 px-3",
        sm: "h-7 rounded px-2.5 text-[10px]",
        icon: "size-8",
        "icon-sm": "size-7",
        lg: "h-10 px-5 text-xs",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp ref={ref} className={cn(buttonVariants({ variant, size, className }))} {...props} />;
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };

