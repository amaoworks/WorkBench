import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateBars, heikinAshiBars, hourBucketTime, hourSourceResolution, isHourResolution, updateDisplayBar, updateHeikinAshiBar } from '../chart/chart-series.js';

function bar(time, open, high, low, close, volume = 100) {
    return { time, open, high, low, close, volume };
}

test('hour resolutions map to 30-minute source bars', () => {
    assert.equal(hourSourceResolution('60'), '30');
    assert.equal(hourSourceResolution('120'), '30');
    assert.equal(hourSourceResolution('240'), '30');
    assert.equal(hourSourceResolution('1D'), '1D');
    assert.equal(isHourResolution('30'), false);
});

test('aggregateBars groups 30-minute bars into clock-hour buckets', () => {
    // 14:00 and 14:30 UTC belong to the 14:00 1h bucket.
    const first = Date.UTC(2024, 0, 2, 14, 0);
    const second = Date.UTC(2024, 0, 2, 14, 30);
    const third = Date.UTC(2024, 0, 2, 15, 0);
    const bars = [
        bar(first, 10, 12, 9, 11, 10),
        bar(second, 11, 13, 10, 12, 20),
        bar(third, 12, 14, 11, 13, 5),
    ];
    const hourly = aggregateBars(bars, '60');
    assert.equal(hourly.length, 2);
    assert.equal(hourly[0].time, hourBucketTime('60', first));
    assert.equal(hourly[0].open, 10);
    assert.equal(hourly[0].high, 13);
    assert.equal(hourly[0].low, 9);
    assert.equal(hourly[0].close, 12);
    assert.equal(hourly[0].volume, 30);
    assert.equal(hourly[1].time, hourBucketTime('60', third));
    assert.equal(hourly[1].open, 12);
    assert.equal(hourly[1].close, 13);
    assert.equal(hourly[1].volume, 5);
});

test('aggregateBars leaves non-hour resolutions unchanged', () => {
    const bars = [bar(1000, 1, 2, 1, 2)];
    assert.deepEqual(aggregateBars(bars, '30'), bars);
    assert.notEqual(aggregateBars(bars, '30'), bars);
});

test('heikinAshiBars uses standard HA open/close formulas', () => {
    const bars = [
        bar(1, 10, 12, 9, 11, 8),
        bar(2, 11, 14, 10, 13, 9),
    ];
    const ha = heikinAshiBars(bars);
    assert.equal(ha.length, 2);
    assert.equal(ha[0].close, (10 + 12 + 9 + 11) / 4);
    assert.equal(ha[0].open, (10 + 11) / 2);
    assert.equal(ha[0].high, Math.max(12, ha[0].open, ha[0].close));
    assert.equal(ha[0].low, Math.min(9, ha[0].open, ha[0].close));
    assert.equal(ha[0].volume, 8);
    assert.equal(ha[1].open, (ha[0].open + ha[0].close) / 2);
    assert.equal(ha[1].close, (11 + 14 + 10 + 13) / 4);
});

test('live corrections and new buckets match a full history rebuild', () => {
    const halfHour = 1_800_000;
    for (const resolution of ['30', '60', '120', '240']) {
        const source = [bar(0, 1, 5, 1, 3), bar(halfHour, 3, 12, 1, 8)];
        const displayed = aggregateBars(source, resolution);
        const heikin = heikinAshiBars(displayed);
        for (const tick of [
            bar(halfHour, 3, 6, 2, 4, 50),
            bar(2 * halfHour, 4, 8, 3, 7),
            bar(8 * halfHour, 7, 9, 6, 8),
            bar(8 * halfHour, 7, 8, 5, 6, 25),
        ]) {
            const next = updateDisplayBar(source, displayed, tick, resolution);
            updateHeikinAshiBar(heikin, next);
            const expected = aggregateBars(source, resolution);
            assert.deepEqual(displayed, expected);
            assert.deepEqual(heikin, heikinAshiBars(expected));
        }
        assert.equal(updateDisplayBar(source, displayed, bar(0, 1, 2, 1, 2), resolution), undefined);
        assert.equal(source.length, 4);
    }
});
