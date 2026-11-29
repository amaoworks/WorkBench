/* global window */
import { previewQuoteSchema, previewSymbolSchema } from '../schema.ts';
import Datafeed from '../../../../../internal/modules/investment/chart/datafeed.js';
import { identifyAssetType } from '../../../../../internal/modules/investment/chart/datafeed-symbols.js';
import { FutuStream } from '../../../../../internal/modules/investment/chart/futu.js';
import { loadMarketData, watchMarketData } from '../../../../../internal/modules/investment/chart/market-data.js';
import { SchwabStream } from '../../../../../internal/modules/investment/chart/stream.js';

export { futuBarTime, getBucketTime } from '../../../../../internal/modules/investment/chart/datafeed-bars.js';
export { aggregateBars, heikinAshiBars, hourBucketTime, hourSourceResolution, isHourResolution, updateDisplayBar, updateHeikinAshiBar } from '../../../../../internal/modules/investment/chart/chart-series.js';

export function supportsNight(symbol) {
    return identifyAssetType(symbol) === 'EQUITIES';
}

export async function observeMarket(onChange, onError, signal) {
    await window.terminalIdentity.ready;
    signal.throwIfAborted();
    const market = await loadMarketData();
    signal.throwIfAborted();
    let stop;
    const watch = current => {
        if (signal.aborted) return;
        onChange(current);
        stop = watchMarketData(current, watch, { onError });
    };
    watch(market);
    signal.addEventListener('abort', () => stop?.(), { once: true });
}

export function createPreviewMarket(provider) {
    const stream = provider === 'schwab'
        ? new SchwabStream({ url: '/api/modules/investment/schwab/marketdata/ws' })
        : undefined;
    const futu = new FutuStream({ mode: provider === 'futu' ? 'main' : 'night' });
    const feed = new Datafeed({ provider, stream, futuStream: futu });

    return {
        resolve: (symbol, session, signal) => feed.resolveMarketSymbol(symbol, session, signal),
        read: (symbol, resolution, period, signal) => feed.readBars(symbol, resolution, period, signal),
        async search(query, signal) {
            return previewSymbolSchema.array().parse(await feed.findSymbols(query, signal));
        },
        watchQuotes(symbols, onData, onError) {
            // Lists from the old terminal can include non-US symbols. The
            // Futu quote endpoint rejects a batch containing invalid codes.
            const wanted = provider === 'futu' ? symbols.filter(symbol => /^[A-Z][A-Z0-9.-]{0,14}$/.test(symbol)) : symbols;
            if (!wanted.length) {
                if (symbols.length) onData(symbols.map(symbol => ({ s: 'error', n: symbol, v: {} })));
                return () => {};
            }
            const id = Symbol('preview quotes');
            let stopped = false;
            const publish = values => {
                if (stopped) return;
                const quotes = previewQuoteSchema.array().safeParse(values);
                if (quotes.success) onData(quotes.data);
                else onError(new Error('报价响应格式无效'));
            };
            const refresh = () => void feed.getQuotes(wanted, publish, error => {
                if (!stopped) onError(error);
            });
            feed.subscribeQuotes(wanted, [], publish, id);
            window.addEventListener('SCHWAB_STREAM_READY', refresh);
            window.addEventListener('FUTU_STREAM_READY', refresh);
            refresh();
            return () => {
                stopped = true;
                feed.unsubscribeQuotes(id);
                window.removeEventListener('SCHWAB_STREAM_READY', refresh);
                window.removeEventListener('FUTU_STREAM_READY', refresh);
            };
        },
        subscribe(symbol, resolution, { onBar, onConnection }) {
            const id = Symbol('preview bars');
            const session = symbol.subsession_id;
            const sockets = [];
            if (stream && session !== 'night') sockets.push([stream, 'SCHWAB_STREAM']);
            if (provider === 'futu' || session === 'night' || session === 'equity24h') sockets.push([futu, 'FUTU_STREAM']);
            let interrupted = false;
            const status = () => {
                if (sockets.some(([socket]) => !socket.ready)) {
                    onConnection(interrupted ? 'disconnected' : 'connecting');
                    return;
                }
                const state = interrupted ? 'restored' : 'ready';
                interrupted = false;
                onConnection(state);
            };
            const closed = () => {
                interrupted = true;
                status();
            };
            for (const [, prefix] of sockets) {
                window.addEventListener(prefix + '_READY', status);
                window.addEventListener(prefix + '_CLOSED', closed);
            }
            status();
            feed.subscribeBars(symbol, resolution, onBar, id);
            return () => {
                feed.unsubscribeBars(id);
                for (const [, prefix] of sockets) {
                    window.removeEventListener(prefix + '_READY', status);
                    window.removeEventListener(prefix + '_CLOSED', closed);
                }
            };
        },
        close() {
            feed.destroy();
            futu.close();
            stream?.close();
        },
    };
}
