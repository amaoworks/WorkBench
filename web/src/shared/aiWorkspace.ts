import { createContext, useContext } from "react";

export type AIPageContext = { route: string; label: string };

export type AIWorkspaceState = {
  open: boolean;
  busy: boolean;
  fullscreen: boolean;
  mobile: boolean;
  toggle: () => void;
  setPageContext: (context: AIPageContext | undefined) => void;
};

export const AIWorkspaceContext = createContext<AIWorkspaceState | null>(null);

export function useAIWorkspace() {
  return useContext(AIWorkspaceContext);
}
