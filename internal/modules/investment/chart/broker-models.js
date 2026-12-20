const ORDER_TYPES = { 1: 'LIMIT', 2: 'MARKET', 3: 'STOP', 4: 'STOP_LIMIT' };
const DURATIONS = { DAY: 'DAY', GTC: 'GOOD_TILL_CANCEL', GOOD_TILL_CANCEL: 'GOOD_TILL_CANCEL', FOK: 'FILL_OR_KILL', FILL_OR_KILL: 'FILL_OR_KILL', IOC: 'IMMEDIATE_OR_CANCEL', IMMEDIATE_OR_CANCEL: 'IMMEDIATE_OR_CANCEL' };
const SESSIONS = ['NORMAL', 'AM', 'PM', 'SEAMLESS'];

function positive(value, label) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) throw new Error(`${label}必须大于零`);
    return number;
}

export function buildOrder(order, original) {
    if (original && (original.orderLegCollection?.length !== 1 || original.childOrderStrategies?.length || original.orderStrategyType !== 'SINGLE')) {
        throw new Error('复杂订单请在 Schwab 修改，不能转换成单腿订单');
    }
    if (original && !Object.values(ORDER_TYPES).includes(original.orderType)) {
        throw new Error('当前不支持修改此订单类型，请在 Schwab 操作');
    }
    if (original?.session && !SESSIONS.includes(original.session)) {
        throw new Error('当前接口不支持修改此交易时段的订单，请在 Schwab 操作');
    }
    const originalLeg = original?.orderLegCollection?.[0];
    const symbol = originalLeg?.instrument?.symbol || String(order.symbol || '').trim();
    if (!symbol) throw new Error('缺少交易品种');
    const assetType = originalLeg?.instrument?.assetType || (symbol.includes(' ') ? 'OPTION' : 'EQUITY');
    if (!['EQUITY', 'OPTION'].includes(assetType) || symbol.includes('/')) throw new Error('当前下单仅支持股票和股票期权');
    if (![1, -1].includes(order.side)) throw new Error('无效的买卖方向');
    const type = ORDER_TYPES[order.type];
    if (!type) throw new Error('不支持的订单类型');
    const durationType = order.duration?.type ?? original?.duration ?? 'DAY';
    const duration = DURATIONS[durationType];
    if (!duration || order.duration?.datetime) throw new Error('不支持的订单有效期');
    if (original && duration !== DURATIONS[original.duration]) throw new Error('改单须保留原订单有效期');
    const session = String(order.customFields?.session ?? order.session ?? original?.session ?? 'NORMAL');
    if (!SESSIONS.includes(session)) throw new Error('不支持的交易时段，请重新选择');
    if (session !== 'NORMAL') {
        const allowed = session === 'SEAMLESS' ? ['DAY', 'GOOD_TILL_CANCEL'] : ['DAY'];
        const preserved = original?.session === session && DURATIONS[original.duration] === duration && !allowed.includes(duration);
        if (type !== 'LIMIT' || assetType !== 'EQUITY' || (!allowed.includes(duration) && !preserved)) {
            throw new Error(session === 'SEAMLESS'
                ? '延长时段仅支持当天有效或取消前有效的股票限价单'
                : '盘前和盘后仅支持当天有效的股票限价单');
        }
    }
    if (type !== 'LIMIT' && ['FILL_OR_KILL', 'IMMEDIATE_OR_CANCEL'].includes(duration)) throw new Error('FOK/IOC 仅支持限价单');
    if (['STOP', 'STOP_LIMIT'].includes(type) && !['DAY', 'GOOD_TILL_CANCEL'].includes(duration)) throw new Error('止损单仅支持 DAY/GTC');
    if (order.stopLoss != null || order.takeProfit != null) throw new Error('当前不支持附加止盈止损订单');
    let instruction = originalLeg?.instruction;
    if (!instruction) {
        const buy = order.side === 1;
        if (assetType === 'OPTION') {
            const closing = order.isClose === true || order.isOpening === false;
            instruction = `${buy ? 'BUY' : 'SELL'}_TO_${closing ? 'CLOSE' : 'OPEN'}`;
        } else {
            if (buy) instruction = order.isClose ? 'BUY_TO_COVER' : 'BUY';
            else if (order.isClose || order.longQuantity > 0) instruction = 'SELL';
            else if (order.longQuantity === 0) instruction = 'SELL_SHORT';
            else throw new Error('请等待账户持仓加载后再核对卖单');
        }
    }
    const payload = {
        orderStrategyType: 'SINGLE', session, duration, orderType: type,
        orderLegCollection: [{ instruction, instrument: { assetType, symbol }, quantity: positive(order.qty, '数量') }]
    };
    if (type === 'LIMIT' || type === 'STOP_LIMIT') payload.price = positive(order.limitPrice, '限价');
    if (type === 'STOP' || type === 'STOP_LIMIT') payload.stopPrice = positive(order.stopPrice, '止损价');
    return payload;
}

export function flattenOrders(orders) {
    return orders.flatMap(order => [order, ...flattenOrders(order.childOrderStrategies || [])]);
}

export function mapOrder(order) {
    const leg = order.orderLegCollection?.[0];
    if (!leg?.instrument?.symbol || order.orderId == null) throw new Error('Schwab 返回了缺少品种或编号的订单');
    const status = { CANCELED: 1, EXPIRED: 1, REPLACED: 1, FILLED: 2, REJECTED: 5, AWAITING_PARENT_ORDER: 3 }[order.status] ?? 6;
    const type = Number(Object.keys(ORDER_TYPES).find(key => ORDER_TYPES[key] === order.orderType));
    const fills = (order.orderActivityCollection || []).flatMap(activity => activity.executionLegs || []);
    const filledQty = fills.reduce((total, fill) => total + Number(fill.quantity || 0), 0);
    return {
        id: String(order.orderId), symbol: leg.instrument.symbol,
        type: type || 1, side: leg.instruction?.includes('BUY') ? 1 : -1,
        qty: Number(order.quantity ?? leg.quantity), status,
        filledQty: Number(order.filledQuantity || 0),
        ...(filledQty ? { avgPrice: fills.reduce((total, fill) => total + Number(fill.price) * Number(fill.quantity || 0), 0) / filledQty } : {}),
        ...(['LIMIT', 'STOP_LIMIT'].includes(order.orderType) ? { limitPrice: Number(order.price) } : {}),
        ...(['STOP', 'STOP_LIMIT'].includes(order.orderType) ? { stopPrice: Number(order.stopPrice) } : {}),
        duration: { type: { GOOD_TILL_CANCEL: 'GTC', FILL_OR_KILL: 'FOK', IMMEDIATE_OR_CANCEL: 'IOC' }[order.duration] || order.duration || 'DAY' },
        customFields: { session: order.session || 'NORMAL' },
        updateTime: Date.parse(order.closeTime || order.enteredTime) || Date.now(),
    };
}

export function mapPositions(positions) {
    return positions.flatMap(position => {
        const symbol = position.instrument?.symbol;
        if (!symbol) return [];
        return [1, -1].flatMap(side => {
            const qty = Number(side === 1 ? position.longQuantity : position.shortQuantity);
            if (!Number.isFinite(qty) || qty <= 0) return [];
            const avgPrice = Number((side === 1 ? position.longAveragePrice ?? position.averageLongPrice : position.shortAveragePrice ?? position.averageShortPrice) ?? position.averagePrice);
            if (!Number.isFinite(avgPrice)) return [];
            const pl = Number(side === 1 ? position.longOpenProfitLoss : position.shortOpenProfitLoss);
            const marketValue = Number(position.marketValue);
            const marketPrice = Number.isFinite(marketValue) ? marketValue / qty : undefined;
            const dailyPnL = Number(position.currentDayProfitLoss);
            return [{
                id: `${symbol}:${side}`, symbol, side, qty, avgPrice, currency: 'USD',
                direction: side === 1 ? '持有' : '卖空',
                type: position.instrument?.assetType,
                assetTypeLabel: assetTypeLabel(position.instrument?.assetType),
                ...(Number.isFinite(pl) ? { pl } : {}),
                ...(Number.isFinite(marketPrice) ? { marketPrice } : {}),
                ...(Number.isFinite(dailyPnL) ? { dailyPnL } : {}),
            }];
        });
    });
}

// Schwab instrument assetType values shown in the positions table.
const ASSET_TYPE_LABELS = {
    EQUITY: '股票',
    ETF: 'ETF',
    COLLECTIVE_INVESTMENT: '基金/ETF',
    MUTUAL_FUND: '共同基金',
    OPTION: '期权',
    FUTURE: '期货',
    FUTURE_OPTION: '期货期权',
    FOREX: '外汇',
    CURRENCY: '货币',
    INDEX: '指数',
    FIXED_INCOME: '固定收益',
    CASH_EQUIVALENT: '现金等价物',
    PRODUCT: '产品',
};

export function assetTypeLabel(assetType) {
    if (!assetType) return '';
    return ASSET_TYPE_LABELS[assetType] || String(assetType);
}
