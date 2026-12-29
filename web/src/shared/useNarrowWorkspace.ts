import { useLayoutEffect, useState, type RefObject } from "react";

/** Use the same content box as @container workspace, including after a pane resize. */
export function useNarrowWorkspace(anchor: RefObject<HTMLElement | null>, breakpoint: number) {
  const [narrow, setNarrow] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const target = anchor.current?.closest<HTMLElement>(".workspace-body") ?? anchor.current;
    if (!target) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width <= breakpoint);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [anchor, breakpoint]);
  return narrow;
}
