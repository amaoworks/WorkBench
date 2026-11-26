declare module "*chart/preferences.js" {
  export function loadPreferences(options?: {
    request?: typeof fetch; report?: (error: (Error & { conflict?: boolean }) | null) => void; includeLayout?: boolean; name?: string;
  }): Promise<{
    get(name: string): unknown;
    set(name: string, value: unknown): void;
    retry(): Promise<void>;
    leave(): void;
    discard(): void;
  }>;
}

declare module "*chart/watchlists.js" {
  type State = import("../schema").WatchlistsState;
  type WatchlistStore = {
    initial: { revision: number; state: unknown };
    stage(state: State): void;
    save(revision: number, state: State): Promise<number>;
  };

  export function loadWatchlists(request?: typeof fetch): Promise<WatchlistStore>;
  export function watchlistDrafts(
    store: Omit<WatchlistStore, "initial"> & { initial: { revision: number; state: State | null } },
    report?: (error: (Error & { conflict?: boolean }) | null) => void,
  ): {
    set(state: State): void;
    flush(): Promise<void>;
    retry(): Promise<void> | undefined;
    dispose(options?: { discard?: boolean }): void;
  };
}
