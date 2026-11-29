export const PRICE_PANE_INDEX = 0;
export const VOLUME_PANE_INDEX = 1;
export const STUDY_PANE_START = 2;
export const PRICE_STRETCH = 1;
export const VOLUME_STRETCH = 0.42;
export const STUDY_STRETCH = 1;

export function isLongPeriod(resolution) {
  return resolution.endsWith("D") || resolution.endsWith("W") || resolution.endsWith("M");
}

export function allowsLongPeriod(session, provider) {
  return session === "regular" || (session === "extended" && provider === "schwab");
}

export function fallbackIntraday(resolution, session, provider) {
  return !allowsLongPeriod(session, provider) && isLongPeriod(resolution) ? "5" : resolution;
}

export function selectionForPeriod({ symbol, session, provider, nextResolution }) {
  const sessionSwitched = isLongPeriod(nextResolution) && !allowsLongPeriod(session, provider);
  return {
    symbol,
    resolution: nextResolution,
    session: sessionSwitched ? "regular" : session,
    sessionSwitched,
  };
}

export function selectionForQuickRange({ symbol, session, provider, spec }) {
  if (allowsLongPeriod(session, provider)) {
    return { symbol, resolution: spec.regularRes, session, sessionSwitched: false };
  }
  if (spec.extendedRes) {
    return { symbol, resolution: spec.extendedRes, session, sessionSwitched: false };
  }
  return { symbol, resolution: spec.regularRes, session: "regular", sessionSwitched: true };
}

/** Add the replacement series on pane 0 first, then remove the previous one so pane 0 is never torn down. */
export function replaceSeries(chart, previous, addNext) {
  const next = addNext(PRICE_PANE_INDEX);
  if (previous) chart.removeSeries(previous);
  return next;
}

export function applyPriceVolumeStretch(chart) {
  const panes = chart.panes();
  panes[0]?.setStretchFactor(PRICE_STRETCH);
  panes[1]?.setStretchFactor(VOLUME_STRETCH);
  for (let i = STUDY_PANE_START; i < panes.length; i++) {
    panes[i]?.setStretchFactor(STUDY_STRETCH);
  }
}
