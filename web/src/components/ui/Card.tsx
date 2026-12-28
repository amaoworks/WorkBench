import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../shared/cn";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("ui-card", className)} {...props} />;
}

export function CardHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="ui-card-header">
      <h2>{title}</h2>
      {action}
    </div>
  );
}
