import type { ReactNode } from "react";
import { Dialog } from "../../components/ui/Dialog";

export function NewsDialog({
  open,
  title,
  onOpenChange,
  children,
}: {
  open: boolean;
  title: string;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} title={title} onOpenChange={onOpenChange}>
      {children}
    </Dialog>
  );
}
