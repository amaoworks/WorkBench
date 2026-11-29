import type { Provider, Resolution, Session } from "./market.js";

export const PRICE_PANE_INDEX: 0;
export const VOLUME_PANE_INDEX: 1;
export const STUDY_PANE_START: 2;
export const PRICE_STRETCH: 1;
export const VOLUME_STRETCH: 0.42;
export const STUDY_STRETCH: 1;

export function isLongPeriod(resolution: string): boolean;
export function allowsLongPeriod(session: Session, provider?: Provider | "none"): boolean;
export function fallbackIntraday(resolution: Resolution, session: Session, provider?: Provider | "none"): Resolution;

export function selectionForPeriod(input: {
  symbol: string;
  session: Session;
  provider?: Provider | "none";
  nextResolution: Resolution;
}): { symbol: string; resolution: Resolution; session: Session; sessionSwitched: boolean };

export function selectionForQuickRange(input: {
  symbol: string;
  session: Session;
  provider?: Provider | "none";
  spec: { regularRes: Resolution; extendedRes?: Resolution };
}): { symbol: string; resolution: Resolution; session: Session; sessionSwitched: boolean };

export function replaceSeries<T>(
  chart: { removeSeries(series: T): void },
  previous: T | undefined,
  addNext: (paneIndex: number) => T,
): T;

export function applyPriceVolumeStretch(chart: {
  panes(): Array<{ setStretchFactor(value: number): void } | undefined>;
}): void;
