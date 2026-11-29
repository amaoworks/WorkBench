import type { PreviewQuote, PreviewSymbol } from "../schema";

export type Provider = "schwab" | "futu";
export type Session = "regular" | "extended" | "night" | "equity24h";
export type Resolution = "1" | "5" | "15" | "30" | "60" | "120" | "240" | "1D" | "1W" | "1M";

export interface MarketStatus {
  provider: Provider | "none";
  schwabConnected: boolean;
  reauthorizationRequired: boolean;
  futuEnabled: boolean;
  overnightEnabled: boolean;
}

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface MarketSymbol {
  name: string;
  subsession_id: Session;
}

export type Connection = "connecting" | "ready" | "disconnected" | "restored";

export interface PreviewMarket {
  resolve(symbol: string, session: Session, signal: AbortSignal): Promise<MarketSymbol>;
  read(symbol: MarketSymbol, resolution: Resolution, period: { from: number; to: number }, signal: AbortSignal): Promise<Bar[]>;
  search(query: string, signal: AbortSignal): Promise<PreviewSymbol[]>;
  watchQuotes(symbols: string[], onData: (quotes: PreviewQuote[]) => void, onError: (error: Error) => void): () => void;
  subscribe(symbol: MarketSymbol, resolution: Resolution, callbacks: {
    onBar(bar: Bar): void;
    onConnection(state: Connection): void;
  }): () => void;
  close(): void;
}

export function supportsNight(symbol: string): boolean;
export function futuBarTime(resolution: Resolution, timestamp: number): number;
export function getBucketTime(resolution: Resolution, timestamp: number): number;
export function observeMarket(onChange: (market: MarketStatus) => void, onError: (error: Error) => void, signal: AbortSignal): Promise<void>;
export function createPreviewMarket(provider: Provider): PreviewMarket;

export function isHourResolution(resolution: Resolution): boolean;
export function hourSourceResolution(resolution: Resolution): Resolution;
export function hourBucketTime(resolution: Resolution, timestamp: number): number;
export function aggregateBars(bars: readonly Bar[], resolution: Resolution): Bar[];
export function heikinAshiBars(bars: readonly Bar[]): Bar[];
export function updateDisplayBar(source: Bar[], displayed: Bar[], bar: Bar, resolution: Resolution): Bar | undefined;
export function updateHeikinAshiBar(result: Bar[], bar: Bar): Bar;
