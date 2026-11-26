import { useEffect, useState } from "react";
import { loadPreferences } from "../../../../../internal/modules/investment/chart/preferences.js";
import { loadWatchlists, watchlistDrafts } from "../../../../../internal/modules/investment/chart/watchlists.js";
import { chartSelectionSchema, watchlistsStateSchema, type PreviewQuote } from "../schema";
import type { PreviewMarket } from "./market.js";

export type SaveIssue = Error & { conflict?: boolean };
type Reporter = (error: SaveIssue | null) => void;

export const defaultSelection = { symbol: "AAPL", resolution: "1D", session: "regular" } as const;
export const emptyWatchlists = { lists: [], activeId: "" } as const;

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "请求失败";
}

export async function readChartPreferences(report: Reporter) {
  const store = await loadPreferences({ report, includeLayout: false });
  const saved = chartSelectionSchema.nullish().parse(store.get("chart"));
  return { store, saved };
}

export async function readWatchlistDrafts(report: Reporter) {
  const loaded = await loadWatchlists();
  const saved = watchlistsStateSchema.nullable().parse(loaded.initial.state);
  return {
    saved: saved ?? { lists: [], activeId: "" },
    drafts: watchlistDrafts({ ...loaded, initial: { ...loaded.initial, state: saved } }, report),
  };
}

export function usePreviewQuotes(feed: PreviewMarket | null, symbols: string[]) {
  const key = [...new Set(symbols.filter(Boolean))].sort().join(",");
  const [value, setValue] = useState<{
    feed: PreviewMarket; key: string; items: Map<string, PreviewQuote>; error?: string;
  }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!feed || !key) return;
    return feed.watchQuotes(key.split(","), quotes => {
      setValue(current => {
        const items = new Map(current?.feed === feed && current.key === key ? current.items : []);
        for (const quote of quotes) items.set(quote.n, quote);
        return { feed, key, items };
      });
    }, error => {
      setValue(current => ({
        feed, key, items: current?.feed === feed && current.key === key ? current.items : new Map(),
        error: errorMessage(error),
      }));
    });
  }, [feed, key, attempt]);

  const current = value?.feed === feed && value.key === key ? value : undefined;
  return { items: current?.items, error: current?.error, retry: () => setAttempt(value => value + 1) };
}
