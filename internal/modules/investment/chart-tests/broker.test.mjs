import test from 'node:test';
import assert from 'node:assert/strict';
import Broker from '../chart/broker.js';
import { buildOrder, mapOrder, mapPositions } from '../chart/broker-models.js';

const order = { symbol: 'AAPL', side: 1, type: 1, qty: 10, limitPrice: 100 };
const rawOrder = {
    orderId: 42, orderType: 'LIMIT', orderStrategyType: 'SINGLE', session: 'NORMAL', duration: 'GOOD_TILL_CANCEL',
    quantity: 10, price: 100, status: 'WORKING', enteredTime: '2026-01-01T15:00:00Z',
    orderLegCollection: [{ instruction: 'BUY', quantity: 10, instrument: { symbol: 'AAPL', assetType: 'EQUITY' } }],
};
test('changing sessions cannot shorten the original duration', () => {
    assert.throws(() => buildOrder({ ...order, session: 'PM', duration: { type: 'DAY' } }, rawOrder), /保留原订单有效期/);
    assert.throws(() => buildOrder({ ...order, duration: { type: 'DAY' } }, rawOrder), /保留原订单有效期/);
    assert.equal(buildOrder({ ...order, session: 'SEAMLESS', duration: { type: 'GTC' } }, rawOrder).duration, 'GOOD_TILL_CANCEL');
});

const json = (data, status = 200, headers) => new Response(JSON.stringify(data), { status, headers });

async function setup(t, handler = () => undefined, options = {}) {
    const calls = [], errors = [];
    const events = new EventTarget();
    const broker = new Broker({
        connectionStatusUpdate() {}, currentAccountUpdate() {},
        ordersFullUpdate() {}, positionsFullUpdate() {}, orderUpdate() {}, positionUpdate() {},
        showNotification(_title, message) { errors.push(message); },
    }, {
        events, pollInterval: 0, ...options,
        request: async (path, init = {}) => {
            calls.push({ path, init });
            const result = await handler(path, init);
            if (result !== undefined) return result;
            if (path.endsWith('/accountNumbers')) return json([{ hashValue: 'A', accountNumber: '111' }, { hashValue: 'B', accountNumber: '222' }]);
            if (path.includes('?fields=positions')) return json({ securitiesAccount: { positions: [] } });
            if (path.includes('/orders?')) return json([rawOrder]);
            if (path.endsWith('/orders/42')) return json(rawOrder);
            throw new Error('unexpected request: ' + path);
        },
    });
    t.after(() => broker.destroy());
    await broker._ready;
    clearTimeout(broker._refreshTimer);
    broker._refreshTimer = undefined;
    return { broker, calls, errors };
}

test('buildOrder enforces session, duration, type and option constraints', () => {
    assert.equal(buildOrder(order).duration, 'DAY');
    assert.equal(buildOrder(order).session, 'NORMAL');
    assert.equal(buildOrder({ ...order, session: 'SEAMLESS', duration: { type: 'GTC' } }).duration, 'GOOD_TILL_CANCEL');
    assert.equal(buildOrder({ ...order, session: 'AM' }).session, 'AM');
    assert.throws(() => buildOrder({ ...order, session: 'AM', duration: { type: 'GTC' } }), /盘前和盘后/);
    assert.throws(() => buildOrder({ ...order, session: 'PM', duration: { type: 'GTC' } }), /盘前和盘后/);
    assert.equal(buildOrder(
        { ...order, session: 'AM', duration: { type: 'GTC' } },
        { ...rawOrder, session: 'AM', duration: 'GOOD_TILL_CANCEL' },
    ).duration, 'GOOD_TILL_CANCEL');
    assert.throws(() => buildOrder({ ...order, side: -1 }), /持仓/);
    assert.equal(buildOrder({ ...order, side: -1, longQuantity: 0 }).orderLegCollection[0].instruction, 'SELL_SHORT');
    assert.equal(buildOrder({ ...order, side: -1, longQuantity: 8 }).orderLegCollection[0].instruction, 'SELL');
    assert.equal(buildOrder({ ...order, side: -1, isClose: true }).orderLegCollection[0].instruction, 'SELL');
    assert.equal(buildOrder({ ...order, side: 1, isClose: true }).orderLegCollection[0].instruction, 'BUY_TO_COVER');
    assert.equal(buildOrder({ ...order, symbol: 'AAPL  261218C00200000', side: -1, isClose: true }).orderLegCollection[0].instruction, 'SELL_TO_CLOSE');
    assert.throws(() => buildOrder({ ...order, qty: 0 }), /数量/);
    assert.throws(() => buildOrder({ ...order, type: 2, session: 'AM' }), /股票限价单/);
    assert.throws(() => buildOrder({ ...order, type: 2, duration: { type: 'FOK' } }), /FOK\/IOC 仅支持限价单/);
    assert.throws(() => buildOrder({ ...order, type: 2, duration: { type: 'IOC' } }), /FOK\/IOC 仅支持限价单/);
    assert.throws(() => buildOrder({ ...order, session: 'EXTO' }), /不支持的交易时段/);
    assert.throws(() => buildOrder({ ...order, stopLoss: 90 }), /不支持附加止盈止损/);
    assert.throws(() => buildOrder(order, { ...rawOrder, orderStrategyType: 'OCO' }), /复杂订单/);
});

test('mapOrder and mapPositions normalize Schwab responses', () => {
    const mapped = mapOrder({ ...rawOrder, orderType: 'STOP_LIMIT', price: 99, stopPrice: 100 });
    assert.equal(mapped.id, '42');
    assert.equal(mapped.limitPrice, 99);
    assert.equal(mapped.stopPrice, 100);
    assert.equal(mapped.customFields.session, 'NORMAL');
    const [pos] = mapPositions([{ instrument: { symbol: 'SPY', assetType: 'COLLECTIVE_INVESTMENT' }, longQuantity: 2, shortQuantity: 0, averagePrice: 500, marketValue: 1020 }]);
    assert.equal(pos.symbol, 'SPY');
    assert.equal(pos.assetTypeLabel, '基金/ETF');
    assert.equal(pos.marketPrice, 510);
});

test('trade writes enforce account binding, review checks, and uncertain-result no-retry semantics', async t => {
    const snapshots = [];
    let writeStatus = 201;
    const { broker, calls } = await setup(t, (path, init = {}) => {
        if (init.method === 'POST' && path.endsWith('/orders')) {
            return writeStatus === 201 ? json({}, 201, { Location: '/trader/v1/accounts/A/orders/42' }) : json({ message: 'err' }, writeStatus);
        }
        return undefined;
    }, { preferredAccount: 'A', onSnapshot: snap => snapshots.push(snap) });

    await broker._refresh();
    assert.equal(snapshots.at(-1).account, 'A');
    assert.equal(snapshots.at(-1).orders[0].rawStatus, 'WORKING');

    await assert.rejects(broker.placeOrder(order, 'B'), /账户已切换/);

    const beforeWrites = calls.filter(call => ['POST', 'PUT', 'DELETE'].includes(call.init.method)).length;
    await assert.rejects(broker.modifyOrder({ ...order, id: '42' }, 'A', () => { throw new Error('订单已变化'); }), /订单已变化/);
    await assert.rejects(broker.cancelOrder('42', 'A', () => { throw new Error('订单已变化'); }), /订单已变化/);
    assert.equal(calls.filter(call => ['POST', 'PUT', 'DELETE'].includes(call.init.method)).length, beforeWrites);

    writeStatus = 503;
    await assert.rejects(broker.placeOrder(order, 'A'), /结果尚未确认.*勿重复提交/);
    assert.equal(calls.filter(call => call.init.method === 'POST').length, 1);
});

test('Broker ignores initial SCHWAB_STREAM_READY after healthy startup and re-inits only after disconnect', async t => {
    const events = new EventTarget();
    let accountLoads = 0;
    const broker = new Broker({
        connectionStatusUpdate() {}, currentAccountUpdate() {},
        ordersFullUpdate() {}, positionsFullUpdate() {}, orderUpdate() {}, positionUpdate() {},
        showNotification() {},
    }, {
        events, pollInterval: 0,
        request: async path => {
            if (path.endsWith('/accountNumbers')) {
                accountLoads++;
                return json([{ hashValue: 'A', accountNumber: '111' }]);
            }
            if (path.includes('?fields=positions')) return json({ securitiesAccount: { positions: [] } });
            return json([]);
        },
    });
    t.after(() => broker.destroy());
    await broker._ready;
    clearTimeout(broker._refreshTimer);
    broker._refreshTimer = undefined;
    assert.equal(accountLoads, 1);

    // Initial stream connect after healthy _init must not trigger a second _init.
    events.dispatchEvent(new Event('SCHWAB_STREAM_READY'));
    await broker._ready;
    assert.equal(accountLoads, 1);

    // A real disconnect followed by ready must re-init.
    events.dispatchEvent(new Event('SCHWAB_STREAM_CLOSED'));
    events.dispatchEvent(new Event('SCHWAB_STREAM_READY'));
    await broker._ready;
    assert.equal(accountLoads, 2);
});
