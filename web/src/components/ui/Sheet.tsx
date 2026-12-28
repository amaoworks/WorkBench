import * as RadixDialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../../shared/cn";
import { Button } from "./Button";

export type SheetWidth = "sm" | "md" | "lg";

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  headerExtra,
  footer,
  width = "md",
  className,
  bodyClassName,
  onOpenAutoFocus,
  onCloseAutoFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: string;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  width?: SheetWidth;
  className?: string;
  bodyClassName?: string;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="ui-overlay" />
        <RadixDialog.Content
          className={cn("ui-sheet", `ui-sheet-${width}`, className)}
          {...(description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <div className="ui-sheet-header">
            <RadixDialog.Title className="ui-sheet-title">{title}</RadixDialog.Title>
            {description && <RadixDialog.Description className="sr-only">{description}</RadixDialog.Description>}
            <div className="ui-sheet-header-actions">
              {headerExtra}
              <RadixDialog.Close asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="关闭">
                  <X size={16} />
                </Button>
              </RadixDialog.Close>
            </div>
          </div>
          <div className={cn("ui-sheet-body", bodyClassName)}>{children}</div>
          {footer && <div className="ui-sheet-footer">{footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
