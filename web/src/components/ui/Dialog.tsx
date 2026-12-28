import * as RadixDialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../../shared/cn";
import { Button } from "./Button";

export type DialogSize = "sm" | "md" | "lg";

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  headerExtra,
  footer,
  size = "md",
  className,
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
  size?: DialogSize;
  className?: string;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="ui-overlay" />
        <RadixDialog.Content
          className={cn("ui-dialog", `ui-dialog-${size}`, className)}
          {...(description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <div className="ui-dialog-header">
            <RadixDialog.Title className="ui-dialog-title">{title}</RadixDialog.Title>
            {description && <RadixDialog.Description className="sr-only">{description}</RadixDialog.Description>}
            <div className="ui-dialog-header-actions">
              {headerExtra}
              <RadixDialog.Close asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="关闭">
                  <X size={16} />
                </Button>
              </RadixDialog.Close>
            </div>
          </div>
          <div className="ui-dialog-body">{children}</div>
          {footer && <div className="ui-dialog-footer">{footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
