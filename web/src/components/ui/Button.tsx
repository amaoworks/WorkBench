import { forwardRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../shared/cn";

const variants = cva("ui-button focus-ring disabled:pointer-events-none", {
  variants: {
    variant: {
      primary: "bg-[var(--cta)] text-[var(--on-cta)] hover:opacity-88",
      secondary: "border border-[var(--border)] bg-[var(--surface)] text-[var(--heading)] hover:bg-[var(--soft)]",
      ghost: "text-[var(--ink)] hover:bg-[var(--soft)]",
      danger: "bg-[var(--danger-soft)] text-[var(--danger)] hover:opacity-88",
    },
    size: { sm: "", md: "", icon: "" },
  },
  defaultVariants: { variant: "primary", size: "md" },
});

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof variants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, ...props }, ref) => (
  <button
    ref={ref}
    data-size={size ?? "md"}
    data-variant={variant ?? "primary"}
    className={cn(variants({ variant, size }), className)}
    {...props}
  />
));
Button.displayName = "Button";

// Navigation actions share the exact sizing and variants of buttons while retaining link semantics.
export interface ButtonLinkProps extends LinkProps, VariantProps<typeof variants> {}

export const ButtonLink = forwardRef<HTMLAnchorElement, ButtonLinkProps>(({ className, variant, size, ...props }, ref) => (
  <Link
    ref={ref}
    data-size={size ?? "md"}
    data-variant={variant ?? "primary"}
    className={cn(variants({ variant, size }), className)}
    {...props}
  />
));
ButtonLink.displayName = "ButtonLink";

export interface ButtonAnchorProps extends AnchorHTMLAttributes<HTMLAnchorElement>, VariantProps<typeof variants> {}

export const ButtonAnchor = forwardRef<HTMLAnchorElement, ButtonAnchorProps>(({ className, variant, size, ...props }, ref) => (
  <a
    ref={ref}
    data-size={size ?? "md"}
    data-variant={variant ?? "primary"}
    className={cn(variants({ variant, size }), className)}
    {...props}
  />
));
ButtonAnchor.displayName = "ButtonAnchor";
