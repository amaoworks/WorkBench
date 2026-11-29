import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PRICE_PANE_INDEX,
  VOLUME_STRETCH,
  applyPriceVolumeStretch,
  allowsLongPeriod,
  fallbackIntraday,
  isLongPeriod,
  replaceSeries,
  selectionForPeriod,
  selectionForQuickRange,
} from '../../../../web/src/modules/investment/preview/chartHelpers.js';

test('isLongPeriod recognizes daily, weekly and monthly only', () => {
  assert.equal(isLongPeriod('1D'), true);
  assert.equal(isLongPeriod('1W'), true);
  assert.equal(isLongPeriod('1M'), true);
  assert.equal(isLongPeriod('60'), false);
  assert.equal(isLongPeriod('240'), false);
  assert.equal(isLongPeriod('5'), false);
});

test('allowsLongPeriod is true for regular, and for Schwab extended only', () => {
  assert.equal(allowsLongPeriod('regular'), true);
  assert.equal(allowsLongPeriod('extended', 'schwab'), true);
  assert.equal(allowsLongPeriod('extended', 'futu'), false);
  assert.equal(allowsLongPeriod('night', 'futu'), false);
  assert.equal(allowsLongPeriod('equity24h', 'schwab'), false);
});

test('24H or night selecting daily/weekly/monthly switches session to regular', () => {
  assert.deepEqual(selectionForPeriod({ symbol: 'SOXL', session: 'equity24h', provider: 'schwab', nextResolution: '1D' }), {
    symbol: 'SOXL', resolution: '1D', session: 'regular', sessionSwitched: true,
  });
  assert.deepEqual(selectionForPeriod({ symbol: 'SOXL', session: 'night', provider: 'futu', nextResolution: '1W' }), {
    symbol: 'SOXL', resolution: '1W', session: 'regular', sessionSwitched: true,
  });
  assert.deepEqual(selectionForPeriod({ symbol: 'SOXL', session: 'extended', provider: 'futu', nextResolution: '1M' }), {
    symbol: 'SOXL', resolution: '1M', session: 'regular', sessionSwitched: true,
  });
});

test('selecting daily on regular or Schwab extended keeps the current session', () => {
  assert.deepEqual(selectionForPeriod({ symbol: 'SOXL', session: 'regular', provider: 'schwab', nextResolution: '1D' }), {
    symbol: 'SOXL', resolution: '1D', session: 'regular', sessionSwitched: false,
  });
  assert.deepEqual(selectionForPeriod({ symbol: 'SOXL', session: 'extended', provider: 'schwab', nextResolution: '1D' }), {
    symbol: 'SOXL', resolution: '1D', session: 'extended', sessionSwitched: false,
  });
});

test('switching from daily back to an hour or minute period does not restore 24H', () => {
  const afterDaily = selectionForPeriod({ symbol: 'SOXL', session: 'regular', provider: 'schwab', nextResolution: '60' });
  assert.deepEqual(afterDaily, { symbol: 'SOXL', resolution: '60', session: 'regular', sessionSwitched: false });
  const afterHour = selectionForPeriod({ symbol: 'SOXL', session: 'regular', provider: 'schwab', nextResolution: '5' });
  assert.equal(afterHour.session, 'regular');
});

test('fallbackIntraday drops daily to 5 minutes when leaving regular/Schwab-extended', () => {
  assert.equal(fallbackIntraday('1D', 'equity24h', 'schwab'), '5');
  assert.equal(fallbackIntraday('1W', 'night', 'futu'), '5');
  assert.equal(fallbackIntraday('1D', 'extended', 'schwab'), '1D');
  assert.equal(fallbackIntraday('15', 'equity24h', 'schwab'), '15');
});

test('quick ranges that need daily bars switch 24H to regular; 1D/5D keep 24H', () => {
  const day = selectionForQuickRange({
    symbol: 'SOXL', session: 'equity24h', provider: 'schwab',
    spec: { regularRes: '5', extendedRes: '5' },
  });
  assert.deepEqual(day, { symbol: 'SOXL', resolution: '5', session: 'equity24h', sessionSwitched: false });
  const threeMonths = selectionForQuickRange({
    symbol: 'SOXL', session: 'equity24h', provider: 'schwab',
    spec: { regularRes: '1D' },
  });
  assert.deepEqual(threeMonths, { symbol: 'SOXL', resolution: '1D', session: 'regular', sessionSwitched: true });
});

test('replaceSeries adds on pane 0 before removing the previous series', () => {
  const events = [];
  const chart = {
    removeSeries(series) { events.push({ op: 'remove', id: series.id }); },
  };
  const previous = { id: 'candles' };
  const next = replaceSeries(chart, previous, (paneIndex) => {
    events.push({ op: 'add', pane: paneIndex });
    return { id: 'line' };
  });
  assert.equal(next.id, 'line');
  assert.deepEqual(events, [{ op: 'add', pane: PRICE_PANE_INDEX }, { op: 'remove', id: 'candles' }]);
  assert.equal(events[0].pane, 0);
  assert.ok(events.findIndex(item => item.op === 'add') < events.findIndex(item => item.op === 'remove'));
});

test('applyPriceVolumeStretch keeps volume at 0.42 and starts studies at pane 2', () => {
  const stretches = [];
  const pane = (name) => ({ setStretchFactor(value) { stretches.push([name, value]); } });
  applyPriceVolumeStretch({ panes: () => [pane('price'), pane('volume')] });
  assert.deepEqual(stretches, [['price', 1], ['volume', VOLUME_STRETCH]]);
  stretches.length = 0;
  applyPriceVolumeStretch({ panes: () => [pane('price'), pane('volume'), pane('rsi')] });
  assert.deepEqual(stretches, [['price', 1], ['volume', VOLUME_STRETCH], ['rsi', 1]]);
});
