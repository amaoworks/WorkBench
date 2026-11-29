// Display helpers for hour aggregation and Heikin Ashi, built on 30-minute source bars.
const HOUR_MS = {
    '60': 3_600_000,
    '120': 7_200_000,
    '240': 14_400_000,
};

export const HOUR_RESOLUTIONS = new Set(Object.keys(HOUR_MS));
export const HOUR_SOURCE_RESOLUTION = '30';

export function isHourResolution(resolution) {
    return HOUR_RESOLUTIONS.has(resolution);
}

export function hourSourceResolution(resolution) {
    return isHourResolution(resolution) ? HOUR_SOURCE_RESOLUTION : resolution;
}

export function hourBucketTime(resolution, timestamp) {
    const ms = HOUR_MS[resolution];
    return Math.floor(timestamp / ms) * ms;
}

export function mergeBarIntoBucket(existing, bar, bucketTime) {
    if (!existing) {
        return {
            time: bucketTime, open: bar.open, high: bar.high, low: bar.low,
            close: bar.close, volume: bar.volume,
        };
    }
    return {
        time: bucketTime,
        open: existing.open,
        high: Math.max(existing.high, bar.high),
        low: Math.min(existing.low, bar.low),
        close: bar.close,
        volume: existing.volume + bar.volume,
    };
}

export function aggregateBars(bars, resolution) {
    if (!isHourResolution(resolution)) return bars.slice();
    const buckets = new Map();
    for (const bar of bars) {
        const time = hourBucketTime(resolution, bar.time);
        buckets.set(time, mergeBarIntoBucket(buckets.get(time), bar, time));
    }
    return [...buckets.values()].sort((a, b) => a.time - b.time);
}

function updateLastBar(bars, bar) {
    if (bars.at(-1)?.time === bar.time) bars[bars.length - 1] = bar;
    else bars.push(bar);
}

export function updateDisplayBar(source, displayed, bar, resolution) {
    const last = source.at(-1);
    if (last && bar.time < last.time) return;
    updateLastBar(source, bar);
    let next = bar;
    if (isHourResolution(resolution)) {
        const bucket = hourBucketTime(resolution, bar.time);
        let first = source.length - 1;
        while (first > 0 && source[first - 1].time >= bucket) first--;
        // A correction can lower a high or volume, so rebuild just this bucket.
        next = mergeBarIntoBucket(undefined, source[first], bucket);
        for (let i = first + 1; i < source.length; i++) {
            next = mergeBarIntoBucket(next, source[i], bucket);
        }
    }
    updateLastBar(displayed, next);
    return next;
}

export function updateHeikinAshiBar(result, bar) {
    const last = result.at(-1);
    const previous = last?.time === bar.time ? result.at(-2) : last;
    const close = (bar.open + bar.high + bar.low + bar.close) / 4;
    const open = previous ? (previous.open + previous.close) / 2 : (bar.open + bar.close) / 2;
    const next = {
        time: bar.time, open, high: Math.max(bar.high, open, close),
        low: Math.min(bar.low, open, close), close, volume: bar.volume,
    };
    updateLastBar(result, next);
    return next;
}

export function heikinAshiBars(bars) {
    const result = [];
    for (const bar of bars) updateHeikinAshiBar(result, bar);
    return result;
}
