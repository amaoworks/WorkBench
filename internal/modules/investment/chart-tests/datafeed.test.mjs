import test from 'node:test';
import assert from 'node:assert/strict';
import Datafeed from '../chart/datafeed.js';
import { merge24HourBars } from '../chart/datafeed-bars.js';
import { EQUITY_24H_SESSION } from '../chart/futu.js';

const timestamp = Date.parse('2026-09-10T14:30:00Z');
const candle = { datetime: timestamp, open: 100, high: 100, low: 100, close: 100, volume: 10 };
const symbol = { name: 'AAPL', subsession_id: 'regular' };
const period = { from: timestamp / 1000 - 3600, to: timestamp / 1000 + 60, firstDataRequest: true };
const json = candles => new Response(JSON.stringify({ candles }));

test('Schwab history, live tick aggregation and reconnect invalidation', async t => {
    let resets = 0;
    const events = new EventTarget();
    const feed = new Datafeed({
        events, stream: { ready: false },
        request: async (_path, init) => init?.method ? new Response('{}') : json([candle]),
        resetCharts: () => resets++,
    });
    t.after(() => feed.destroy());

    const bars = await feed.readBars(symbol, '1', period);
    assert.equal(bars.length, 1);

    const live = [];
    feed.subscribeBars(symbol, '1', bar => live.push({ ...bar }), 'chart');
    const tick = (price, volume) => events.dispatchEvent(new CustomEvent('LEVELONE_ANY', {
        detail: { service: 'LEVELONE_EQUITIES', timestamp, content: [{ key: 'AAPL', '3': price, '8': volume }] },
    }));
    tick(100, 1000);
    tick(102, 1005);
    assert.equal(live.at(-1).close, 102);
    assert.equal(live.at(-1).volume, 15);

    events.dispatchEvent(new Event('SCHWAB_STREAM_CLOSED'));
    events.dispatchEvent(new Event('SCHWAB_STREAM_READY'));
    assert.equal(resets, 1);
    assert.equal(feed.latestBars.size, 0);
});

test('readBars deduplicates and sorts Futu night candles ascending', async t => {
    const feed = new Datafeed({
        events: new EventTarget(), stream: { ready: false },
        overnightRequest: async () => new Response(JSON.stringify({ enabled: true, providerEnabled: true })),
        request: async () => json([]),
        futuRequest: async () => new Response(JSON.stringify({
            candles: [
                { time: 1700000600000, open: 102, high: 103, low: 101, close: 102.5, volume: 20 },
                { time: 1700000300000, open: 100, high: 101, low: 99, close: 100.5, volume: 10 },
                { time: 1700000300000, open: 100, high: 101, low: 99, close: 100.8, volume: 12 },
            ],
        })),
    });
    t.after(() => feed.destroy());
    const bars = await feed.readBars({ name: 'AAPL', subsession_id: 'night' }, '5', { from: 1700000000, to: 1700001000 });
    assert.deepEqual(bars.map(bar => [bar.time, bar.close]), [
        [1700000300000, 100.8],
        [1700000600000, 102.5],
    ]);
});

test('merge24HourBars keeps Schwab 04:00-20:00 ET and Futu 20:00-04:00 ET bars only', () => {
    const regularET = Date.parse('2026-01-15T15:00:00Z'); // 10:00 EST
    const nightET = Date.parse('2026-01-15T02:00:00Z');   // 21:00 EST (prev evening)
    const merged = merge24HourBars(
        [{ time: regularET, close: 101 }, { time: nightET, close: 999 }],
        [{ time: nightET, close: 202 }, { time: regularET, close: 888 }],
    );
    assert.deepEqual(merged.map(bar => [bar.time, bar.close]), [
        [nightET, 202],
        [regularET, 101],
    ]);
});

test('Futu main provider searches, resolves equities only and enforces session rules', async t => {
    const feed = new Datafeed({
        provider: 'futu', events: new EventTarget(), stream: { ready: false },
        overnightRequest: async () => new Response(JSON.stringify({ enabled: false, providerEnabled: true })),
        futuRequest: async path => {
            if (path.startsWith('/symbols')) return new Response(JSON.stringify({ items: [{ symbol: 'AAPL', description: 'Apple', type: 'stock' }] }));
            return new Response(JSON.stringify({ candles: [] }));
        },
    });
    t.after(() => feed.destroy());
    const results = await feed.findSymbols('AAPL');
    assert.equal(results[0].symbol, 'AAPL');
    const resolved = await feed.resolveMarketSymbol('NASDAQ:AAPL', EQUITY_24H_SESSION);
    assert.equal(resolved.name, 'AAPL');
    assert.equal(resolved.subsession_id, 'regular');
    await assert.rejects(feed.resolveMarketSymbol('/ES'), /仅支持美股和 ETF/);
});

test('Futu night stream stays open across rapid symbol switches and stops when idle', async t => {
    let starts = 0, stops = 0;
    const feed = new Datafeed({
        events: new EventTarget(), stream: { ready: false }, futuIdleStopDelay: 40,
        overnightRequest: async () => new Response(JSON.stringify({ enabled: true, providerEnabled: true })),
        futuStream: { start: () => starts++, stop: () => stops++ },
    });
    t.after(() => feed.destroy());

    feed.subscribeBars({ name: 'SOXL', subsession_id: EQUITY_24H_SESSION }, '15', () => {}, 'bar-1');
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(starts, 1);
    assert.equal(stops, 0);

    // Switching symbols transiently drops barListeners to 0 and triggers queueFutuSubscriptions via unsubscribeQuotes.
    feed.unsubscribeBars('bar-1');
    feed.queueFutuSubscriptions();
    await new Promise(resolve => setTimeout(resolve, 15));
    feed.subscribeBars({ name: 'ANT', subsession_id: EQUITY_24H_SESSION }, '15', () => {}, 'bar-2');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(stops, 0);

    // Leaving 24H session stops the idle night stream after the grace window.
    feed.unsubscribeBars('bar-2');
    feed.queueFutuSubscriptions();
    await new Promise(resolve => setTimeout(resolve, 65));
    assert.equal(stops, 1);
});
