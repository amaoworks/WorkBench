import { createContext, useContext } from "react";

export type AIWorkspaceState = {
  open: boolean;
  busy: boolean;
  fullscreen: boolean;
  mobile: boolean;
  toggle: () => void;
};

export const AIWorkspaceContext = createContext<AIWorkspaceState | null>(null);

export function useAIWorkspace() {
  return useContext(AIWorkspaceContext);
}
