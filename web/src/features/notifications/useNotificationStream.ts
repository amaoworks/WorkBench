import { useEffect } from "react";
import { useQueryClient, type Query } from "@tanstack/react-query";
import { useCurrentUser } from "../../shared/auth";
import { notificationStreamEvent } from "./streamEvent";

export function useNotificationStream() {
  const queryClient = useQueryClient();
  const user = useCurrentUser();
  useEffect(() => {
    const source = new EventSource(`/api/notifications/stream?workbenchUser=${encodeURIComponent(user.id)}`, { withCredentials: true });
    const pending = new Set<string>();
    let batch: number | undefined;
    let fallback: number | undefined;
    const subscribed = (query: Query) => query.queryKey[0] === "notifications" || Array.isArray(query.meta?.resources);
    const poll = () => {
      if (!document.hidden) void queryClient.refetchQueries({ type: "active", predicate: subscribed }, { cancelRefetch: false });
    };
    const queue = (resource: string) => {
      pending.add(resource);
      if (batch !== undefined) return;
      batch = window.setTimeout(() => {
        batch = undefined;
        const changed = new Set(pending);
        pending.clear();
        void queryClient.invalidateQueries({
          predicate: (query) => {
            if (query.queryKey[0] === "notifications") return changed.has("core.notification");
            const resources = query.meta?.resources;
            return Array.isArray(resources) && resources.some((key) => changed.has(key));
          },
          refetchType: document.hidden ? "none" : "active",
        });
      }, 250);
    };
    for (const topic of ["core.notification.created", "core.notification.updated", "core.notification.archived"]) {
      source.addEventListener(topic, () => queue("core.notification"));
    }
    source.addEventListener("core.module.changed", (event) => {
      const topic: unknown = event.data;
      if (typeof topic === "string") queue(topic.slice(0, topic.lastIndexOf(".")));
    });
    source.onopen = () => {
      if (fallback !== undefined && notificationStreamEvent("open").refresh) {
        void queryClient.invalidateQueries({ predicate: subscribed, refetchType: document.hidden ? "none" : "active" });
      }
      window.clearInterval(fallback);
      fallback = undefined;
    };
    source.onerror = () => {
      fallback ??= window.setInterval(poll, 60_000);
    };
    return () => {
      source.close();
      window.clearTimeout(batch);
      window.clearInterval(fallback);
    };
  }, [queryClient, user.id]);
}
