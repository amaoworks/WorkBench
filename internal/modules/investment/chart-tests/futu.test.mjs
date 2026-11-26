import test from 'node:test';
import assert from 'node:assert/strict';
import Datafeed from '../chart/datafeed.js';
import { futuBarTime } from '../chart/datafeed-bars.js';
import { isOvernightET, isSchwabExtendedET } from '../chart/futu.js';

test('ET session helpers classify regular/extended vs overnight boundaries', () => {
    assert.equal(isSchwabExtendedET(Date.parse('2026-01-15T09:00:00Z')), true);  // 04:00 EST
    assert.equal(isOvernightET(Date.parse('2026-01-15T09:00:00Z')), false);
    assert.equal(isOvernightET(Date.parse('2026-01-16T01:00:00Z')), true);       // 20:00 EST
    assert.equal(isSchwabExtendedET(Date.parse('2026-01-16T01:00:00Z')), false);
});

test('futuBarTime normalizes ET daily timestamps without shifting UTC date markers', () => {
    const utcDay = Date.parse('2026-11-02T00:00:00Z');
    assert.equal(futuBarTime('1D', utcDay), utcDay);
    assert.equal(futuBarTime('1D', Date.parse('2026-11-02T14:30:00Z')), utcDay);
});

test('regular history never calls Futu and Night commands wait for Futu readiness', async t => {
    const events = new EventTarget();
    const futuCalls = [];
    const feed = new Datafeed({
        events, stream: { ready: true },
        request: async () => new Response(JSON.stringify({ candles: [] })),
        overnightRequest: async () => new Response(JSON.stringify({ enabled: true, providerEnabled: true })),
        futuRequest: async (_path, init) => {
            futuCalls.push(init?.body ? JSON.parse(init.body) : _path);
            return new Response(JSON.stringify({ success: true, applied: true, generation: 'g1', owner: 'o1' }));
        },
    });
    t.after(() => feed.destroy());

    await feed.readBars({ name: 'AAPL', subsession_id: 'regular' }, '5', { from: 1700000000, to: 1700003600 });
    assert.deepEqual(futuCalls, []);

    feed.subscribeBars({ name: 'AAPL', subsession_id: 'night' }, '5', () => {}, 'night');
    assert.deepEqual(futuCalls, []);
    events.dispatchEvent(new CustomEvent('FUTU_STREAM_READY', { detail: { generation: 'g1', owner: 'o1' } }));
    for (let i = 0; i < 50 && futuCalls.length === 0; i++) await new Promise(r => setTimeout(r, 5));
    assert.deepEqual(futuCalls[0], { command: 'ADD', symbol: 'AAPL', resolution: '5', generation: 'g1', owner: 'o1' });
});
