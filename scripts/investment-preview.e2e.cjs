// Real Workbench + Lightweight Charts. Fixture brokerage responses are confined to the browser.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const trader = /\/trader(\/|$)/;
const preferences = '/api/modules/investment/preferences';
const oldLayoutPath = preferences + '?name=layout';
const previewLayoutPath = preferences + '?name=lwc%3Alayout';
const watchlists = '/api/modules/investment/watchlists';
const subscription = /\/(schwab\/marketdata|futu\/quote)\/ws\/command$/;
const initialPassword = 'Read-only preview Fixture 1!';
const loginPassword = 'Changed preview Fixture 2!';
const fixedTime = new Date('2026-11-05T15:30:00Z');
const regular = Date.parse('2026-11-04T15:00:00Z');
const premarket = Date.parse('2026-11-04T09:00:00Z');
const night = Date.parse('2026-11-05T08:55:00Z');
const boundary = Date.parse('2026-11-05T09:00:00Z');
const candle = (time, close) => ({ time, open: close - 1, high: close + 1, low: close - 2, close, volume: 100 });
// Recreated from the phase 0 TradingView save structure and input names.
const legacyLayout = { charts: [{ panes: [{ sources: [
  { type: 'MainSeries', state: { symbol: 'NASDAQ:AAPL', interval: '1D' } },
  { type: 'study_Volume' },
  { type: 'Study', metaInfo: { id: 'Moving Average@tv-basicstudies-1' },
    state: { inputs: { length: 13, source: 'close' }, styles: { plot_0: { color: '#ea26ec' } } } },
  { type: 'Study', metaInfo: { id: 'Relative Strength Index@tv-basicstudies-1' },
    state: { inputs: { length: 14, source: 'close' }, styles: { plot_0: { color: '#9635ef' } } } },
  { type: 'Study', metaInfo: { id: 'Moving Average Convergence/Divergence@tv-basicstudies-1' },
    state: { inputs: { in_0: 12, in_1: 26, in_2: 9, in_3: 'close' }, styles: { plot_0: { color: '#1655ef' } } } },
  { type: 'LineToolHorzLine', state: { linecolor: '#f6902a', linewidth: 2 }, points: [{ price: 101.25 }] },
  ...['LineToolTrendLine', 'LineToolFibRetracement'].map(type => ({
    type, state: { symbol: 'NASDAQ:AAPL', linecolor: '#406aab', linestyle: 2 },
    points: ['2026-11-02T14:30:00Z', '2026-11-04T14:30:00Z'].map((iso, i) => ({
      interval: '1D', time_t: Date.parse(iso) / 1000, price: 99 + i * 7, offset: 0,
    })),
  })),
  { type: 'LineToolPitchfork', state: {} },
] }] }] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const pathName = url => new URL(url).pathname;

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const closed = once(server, 'close');
  server.close();
  await closed;
  return port;
}

async function start(binary, dir, port) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(WORKBENCH_|OPENAI_|FUTU_|SCHWAB_)/.test(key)));
  const child = spawn(binary, ['-data', join(dir, 'data.db'), '-auth', 'password', '-listen', '127.0.0.1:' + port],
  { env: { ...env, WORKBENCH_PASSWORD: initialPassword }, stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port;
  for (let tries = 0; tries < 100; tries++) {
    if (child.exitCode !== null) throw new Error('temporary Workbench exited');
    if (await fetch(base + '/health/ready').then(response => response.ok).catch(() => false)) return child;
    await pause(100);
  }
  await stop(child);
  throw new Error('temporary Workbench did not start');
}

async function stop(child) {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit');
    child.kill('SIGTERM');
    await exit;
  }
}

async function token(origin, password) {
  const response = await fetch(origin + '/api/auth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password, deviceName: 'Preview device fixture', platform: 'ios' }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function grant(origin, accessToken) {
  const response = await fetch(origin + '/api/auth/browser-grant', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken }, body: '{}',
  });
  assert.equal(response.status, 200);
  return (await response.json()).urlPath;
}

async function fixtures(context) {
  const state = {
    provider: 'futu', overnight: false, failNight: false, futuClose: 101, schwabClose: 301,
    brokerRead: [], forbidden: [], commands: [], sockets: [], pageErrors: [], settingsReads: [], settingsWrites: [],
  };
  context.on('page', page => page.on('pageerror', error => state.pageErrors.push(error.message)));
  await context.route('**/charting_library/**', route => {
    state.forbidden.push('TradingView resource ' + pathName(route.request().url()));
    return route.abort();
  });
  await context.routeWebSocket('**/api/modules/investment/**/ws*', ws => {
    const url = new URL(ws.url());
    const type = url.pathname.includes('/futu/') ? 'futu' : 'schwab';
    const n = state.sockets.length + 1;
    const socket = { ws, type, mode: url.searchParams.get('mode'), identity: { owner: 'fixture-' + n, generation: 'phase1:' + n } };
    state.sockets.push(socket);
    if (trader.test(url.pathname)) {
      if (state.trading) state.trading.socket = ws;
      else state.forbidden.push('trader socket');
    }
    ws.send(JSON.stringify({ stream: { status: 'ready', ...(type === 'futu' && socket.identity) } }));
  });
  await context.route('**/api/modules/investment/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, p = url.searchParams;
    const json = (value, status = 200) => route.fulfill({ json: value, status });
    const method = request.method();
    if (path === preferences || path === watchlists) {
      if (method === 'GET' && (path === watchlists || p.get('includeLayout') === 'false' ||
          p.get('name') === 'lwc:layout' || (p.get('name') === 'layout' && state.allowLegacyRead) ||
          (p.get('name') === 'account' && state.trading))) {
        state.settingsReads.push({ path, query: url.search });
        return route.continue();
      }
      if (method === 'PUT') {
        const draft = request.postDataJSON();
        if (path === watchlists || draft.name === 'chart' || draft.name === 'lwc:layout' || (draft.name === 'account' && state.trading)) {
          state.settingsWrites.push({ path, draft });
          if (state.blockSave === path) return json({ message: 'fixture save unavailable' }, 503);
          return route.continue();
        }
      }
      state.forbidden.push(method + ' ' + path + url.search);
      return json({ message: 'invalid preview persistence endpoint' }, 500);
    }
    if (state.trading && trader.test(path)) return state.trading.handle(route, url, json);
    if (trader.test(path) || (method !== 'GET' && !subscription.test(path))) {
      state.forbidden.push(method + ' ' + path);
      return json({ message: 'unexpected endpoint' }, 500);
    }
    const market = { provider: state.provider, schwabConnected: state.provider === 'schwab', futuEnabled: true,
      reauthorizationRequired: state.provider === 'futu' && Boolean(state.reauth), overnightEnabled: state.overnight };
    if (path.endsWith('/market-data')) return json(market);
    if (path.endsWith('/schwab')) {
      return json({configured:true,appKey:'',callbackUrl:'',hasAppSecret:false,connected:market.schwabConnected,
        reauthorizationRequired:market.reauthorizationRequired,lastError:''});
    }
    if (path.endsWith('/overnight')) return json({ enabled: state.overnight, providerEnabled: true });
    if (path.endsWith('/futu/symbols')) {
      const symbol = p.get('query').toUpperCase();
      state.brokerRead.push({ source: 'futu', search: symbol });
      return json({ items: ['AAPL', 'MSFT'].includes(symbol)
        ? [{ symbol, description: symbol === 'AAPL' ? 'Apple Inc.' : 'Microsoft', type: 'stock' }] : [] });
    }
    if (path.endsWith('/schwab/marketdata/v1/instruments')) {
      state.brokerRead.push({ source: 'schwab', search: p.get('symbol'), projection: p.get('projection') });
      return json({ instruments: [{ symbol: p.get('symbol').toUpperCase(), description: 'Apple Inc.', exchange: 'NASDAQ', assetType: 'EQUITY' }] });
    }
    if (path.endsWith('/futu/quotes')) {
      return json({ items: p.get('symbols').split(',').map(symbol => ({
        symbol, description: symbol === 'AAPL' ? 'Apple Inc.' : 'Microsoft', price: symbol === 'MSFT' ? 152 : 107,
        change: symbol === 'MSFT' ? 0 : 1, changePct: symbol === 'MSFT' ? 0 : 1,
        high: 200, low: 99, volume: 2500, time: regular, session: 'regular',
      })) });
    }
    if (path.endsWith('/schwab/marketdata/v1/quotes')) {
      const symbols = p.get('symbols').split(',');
      return json(Object.fromEntries(symbols.map(symbol => [symbol, {
        assetMainType: 'EQUITY',
        reference: { description: 'Apple Inc.', exchangeName: 'NASDAQ' },
        quote: { lastPrice: 311, closePrice: 300, bidPrice: 309, askPrice: 311, openPrice: 305,
          highPrice: 315, lowPrice: 304, totalVolume: 8000, tradeTime: premarket },
        regular: { regularMarketLastPrice: 310, regularMarketNetChange: 10, regularMarketPercentChange: 3.33 },
      }])));
    }
    if (subscription.test(path)) {
      const body = request.postDataJSON();
      state.commands.push({ path, body });
      if (path.includes('/futu/')) {
        assert(state.sockets.some(socket => socket.type === 'futu' && socket.identity.owner === body.owner &&
          socket.identity.generation === body.generation));
        return json({ ...body, success: true, applied: true });
      }
      return json({ success: true });
    }
    if (path.endsWith('/futu/kline')) {
      state.brokerRead.push({ source: 'futu', session: p.get('session'), resolution: p.get('resolution'),
        requireHistory: p.get('requireHistory'), symbol: p.get('symbol'), to: Number(p.get('to')) });
      if (state.failNight && p.get('requireHistory') === 'true') return json({ message: '富途夜盘历史不可用' }, 503);
      let rows = [candle(regular, p.get('symbol') === 'MSFT' ? 151 : state.futuClose)];
      if (p.get('session') === 'extended') rows = [candle(premarket, 91), candle(regular, 102)];
      if (p.get('session') === 'night' || !p.has('session')) {
        rows = [candle(night, p.has('requireHistory') ? 212 : 211)];
        if (p.has('requireHistory')) rows.push(candle(boundary, 999));
      }
      if (p.get('session') === 'equity24h') rows = [candle(regular, 103), candle(night, 222)];
      if (Number(p.get('to')) <= regular / 1000) rows = [candle(regular - 86_400_000, 98)];
      if (state.layoutBars && p.get('resolution') === '1D') {
        const close = p.get('symbol') === 'MSFT' ? 151 : 106;
        rows = Array.from({ length: 40 }, (_, i) => candle(regular - (39 - i) * 86_400_000, i === 39 ? close : close - 10 + i % 13));
      }
      return json({ candles: rows });
    }
    if (path.endsWith('/schwab/marketdata/v1/pricehistory')) {
      const extended = p.get('needExtendedHoursData') === 'true';
      state.brokerRead.push({ source: 'schwab', extended, symbol: p.get('symbol'), frequency: p.get('frequencyType'), to: Number(p.get('endDate')) });
      const close = p.get('symbol') === 'MSFT' ? 351 : extended ? 302 : state.schwabClose;
      return json({ candles: (extended ? [candle(premarket, 291), candle(regular, close)] : [candle(regular, close)])
        .map(({ time, ...bar }) => ({ ...bar, datetime: time })) });
    }
    state.forbidden.push(method + ' ' + path);
    return json({ message: 'fixture route missing' }, 500);
  });
  return state;
}

async function latest(frame, price) {
  if (frame.mouse) await frame.mouse.move(0, 0);
  try {
    await frame.locator('.tv-legend-ohlc > span').filter({ hasText: '收' + price.toFixed(2) }).waitFor({ timeout: 12000 });
  } catch (error) {
    const body = await frame.locator('.tv-shell').innerText({ timeout: 1000 }).catch(() => '');
    throw new Error('Expected preview close ' + price + '. ' + body, { cause: error });
  }
  await frame.locator('.tv-chart-canvas canvas').first().waitFor({ state: 'visible' });
}

async function choose(page, name, option) {
  await page.getByRole('combobox', { name, exact: true }).click();
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const marketSession = (page, label) => choose(page, '行情时段', new RegExp(label));

async function findSymbol(page, query, symbol) {
  await page.getByRole('button', { name: '切换或搜索标的' }).click();
  const field = page.getByRole('searchbox');
  await field.fill(query);
  if (!symbol) {
    await page.getByText('未找到标的', { exact: true }).waitFor();
    await field.press('Escape');
    return;
  }
  await page.getByRole('list', { name: '标的搜索结果' }).getByText(symbol, { exact: true }).click();
}

async function waitSaved(context, origin, endpoint, check) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const response = await context.request.get(origin + endpoint);
    assert(response.ok());
    const body = await response.json();
    if (check(body)) return body;
    await pause(80);
  }
  assert.fail('expected saved workspace state at ' + endpoint);
}

async function checkWorkspace(page, context, origin, direct, state) {
  const watch = current => current.getByRole('region', { name: '自选' });
  const detail = current => current.getByRole('region', { name: '报价详情' });
  const title = async (current, mode, name) => {
    await watch(current).getByRole('button', { name: mode, exact: true }).click();
    await watch(current).getByLabel('列表名称').fill(name);
    await watch(current).getByRole('button', { name: '确认', exact: true }).click();
  };
  const chart = check => waitSaved(context, origin, preferences, body => check(body.entries.chart?.value));
  const lists = check => waitSaved(context, origin, watchlists, body => body.state && check(body.state));

  await findSymbol(page, 'UNKNOWN', null);
  await findSymbol(page, 'MSFT', 'MSFT');
  await latest(page, 151);
  await detail(page).getByText('152.00', { exact: true }).first().waitFor();
  const liveFutu = state.sockets.findLast(socket => socket.mode === 'main');
  await liveFutu.ws.send(JSON.stringify({ data: [{ service: 'FUTU_QUOTE', symbol: 'MSFT',
    quote: { price: 153, change: 1, changePct: 1, session: 'regular', time: regular + 5000 },
  }] }));
  await detail(page).locator('[aria-label="最新价"]').filter({ hasText: /^153.00$/ }).waitFor();

  await title(page, '新建列表', '核心');
  await watch(page).getByRole('button', { name: '加入 MSFT' }).click();
  await watch(page).getByRole('button', { name: '添加分组' }).click();
  await watch(page).getByLabel('分组名称').fill('科技');
  await watch(page).getByRole('button', { name: '确认', exact: true }).click();
  await findSymbol(page, 'AAPL', 'AAPL');
  await latest(page, 106);
  await watch(page).getByRole('button', { name: '加入 AAPL' }).click();
  await watch(page).locator('.tv-wl-row').filter({ hasText: 'AAPL' }).hover();
  await watch(page).getByRole('button', { name: '上移 AAPL' }).click();
  await lists(body => body.lists[0].symbols.join(',') === 'MSFT,AAPL,###科技');
  await watch(page).locator('.tv-wl-row').filter({ hasText: 'AAPL' }).hover();
  await watch(page).getByRole('button', { name: '下移 AAPL' }).click();
  await lists(body => body.lists[0].symbols.join(',') === 'MSFT,###科技,AAPL');

  state.blockSave = watchlists;
  await title(page, '重命名列表', '关注');
  const watchError = watch(page).getByRole('alert').filter({ hasText: '自选未保存' });
  await watchError.waitFor();
  assert.equal(await watch(page).getByLabel('自选列表', { exact: true }).innerText(), '关注');
  state.blockSave = undefined;
  await watchError.getByRole('button', { name: '重试保存' }).click();
  await lists(body => body.lists[0].title === '关注');
  await watchError.waitFor({ state: 'hidden' });
  await title(page, '新建列表', '空表');
  const { state: saved } = await lists(body => body.lists[1]?.title === '空表' && body.lists[1].id === body.activeId);
  assert.deepEqual(saved.lists[1].symbols, []);

  await watch(page).getByRole('button', { name: '删除列表' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
  await watch(page).getByRole('button', { name: '删除列表' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: '确认删除' }).click();
  await lists(body => body.lists.length === 1);
  await title(page, '新建列表', '空表');
  const restoredLists = await lists(body => body.lists[1]?.title === '空表' && body.activeId === body.lists[1].id);
  assert.deepEqual(restoredLists.state.lists[1].symbols, []);
  const watched = restoredLists.state.lists[0].id;

  state.blockSave = preferences;
  await button(page, '15 分钟').click();
  const chartError = page.getByRole('alert').filter({ hasText: '图表偏好未保存' });
  await chartError.waitFor();
  state.blockSave = undefined;
  await chartError.getByRole('button', { name: '重试保存' }).click();
  await chart(value => value?.symbol === 'AAPL' && value.resolution === '15');
  await chartError.waitFor({ state: 'hidden' });

  const other = await context.newPage();
  await other.clock.setFixedTime(fixedTime);
  await other.goto(origin + direct + '?symbol=MSFT');
  await latest(other, 151);
  assert.equal(await button(other, '15 分钟').getAttribute('aria-pressed'), 'true');
  assert.equal(await watch(other).getByLabel('自选列表', { exact: true }).innerText(), '空表');
  await watch(other).getByText('暂无自选标的').waitFor();

  await button(page, '30 分钟').click();
  await chart(value => value?.resolution === '30');
  await button(other, '1 分钟').click();
  const chartConflict = other.getByRole('alert').filter({ hasText: '图表偏好未保存' });
  await chartConflict.getByRole('button', { name: '加载工作台版本' }).waitFor();
  assert.equal(await button(other, '1 分钟').getAttribute('aria-pressed'), 'true');
  await chartConflict.getByRole('button', { name: '加载工作台版本' }).click();
  await latest(other, 106);
  assert.equal(await button(other, '30 分钟').getAttribute('aria-pressed'), 'true');

  await choose(page, '自选列表', '关注');
  await lists(body => body.activeId === watched);
  await title(other, '重命名列表', '另一窗口草稿');
  const watchConflict = watch(other).getByRole('alert').filter({ hasText: '自选未保存' });
  await watchConflict.getByRole('button', { name: '加载工作台版本' }).waitFor();
  await watch(other).getByText('另一窗口草稿', { exact: true }).waitFor({ state: 'attached' });
  await watchConflict.getByRole('button', { name: '加载工作台版本' }).click();
  await watch(other).getByText('MSFT', { exact: true }).first().waitFor();
  assert.equal(await watch(other).getByLabel('自选列表', { exact: true }).innerText(), '关注');

  const identityPage = await context.newPage();
  // Identity transport is exercised by the terminal identity tests. The
  // preview handles the resulting event without showing the old workspace.
  await identityPage.goto(origin + direct);
  await identityPage.getByRole('region', { name: '报价详情' }).waitFor();
  await identityPage.evaluate(() => {
    window.dispatchEvent(new Event('terminal:identity-lost'));
  });
  await identityPage.getByText('登录用户已变更，请重新加载。').waitFor();
  assert.equal(await identityPage.getByRole('region', { name: '自选' }).count(), 0);
  assert.equal(await identityPage.getByRole('region', { name: '报价详情' }).count(), 0);
  await identityPage.close();
  await other.close();

}

async function waitForPaint(page, hex) {
  await page.waitForFunction(hex => {
    const rgb = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
    for (const canvas of document.querySelectorAll('.tv-chart-canvas td:nth-child(2) canvas')) {
      if (!canvas.width || !canvas.height) continue;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === rgb[0] && data[i + 1] === rgb[1] && data[i + 2] === rgb[2] && data[i + 3] === 255 && ++count >= 10) return true;
      }
    }
    return false;
  }, hex, { polling: 200, timeout: 4000 });
}

async function checkLayouts(page, context, origin, csrf, state) {
  assert(!state.settingsReads.some(read => read.query === '?name=layout'));
  assert(state.settingsReads.some(read => read.query === '?name=lwc%3Alayout'));
  assert(!state.settingsWrites.some(write => write.draft.name === 'lwc:layout'));
  state.layoutBars = true;
  const daily = page.waitForResponse(result => result.url().includes('/futu/kline') && result.url().includes('resolution=1D'));
  await button(page, '日线').click();
  await daily;
  await latest(page, 106);

  const tools = page.getByRole('dialog', { name: '技术指标' });
  const objects = tools.getByRole('list', { name: '已添加指标' });
  const open = tools.getByRole('button', { name: '导入旧布局' });
  const dialog = page.getByRole('dialog', { name: '导入旧布局' });
  const confirm = dialog.getByRole('button', { name: '确认导入' });
  const close = dialog.getByRole('button', { name: '关闭' });
  const report = dialog.getByText('3 项指标 · 3 条画线', { exact: true });
  const saved = check => waitSaved(context, origin, previewLayoutPath, result => check(result.entries['lwc:layout']?.value));
  const old = value => context.request.put(origin + preferences, {
    headers: { Origin: origin, 'X-CSRF-Token': csrf.token },
    data: { name: 'layout', revision: 0, writer: 'fixture', sequence: value.revision, value: value.content },
  });

  await button(page, '技术指标').click();
  state.allowLegacyRead = true;
  await open.click();
  await report.waitFor();
  await dialog.getByText(/LineToolPitchfork/).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await open.and(page.locator(':focus')).waitFor();
  assert.deepEqual((await (await context.request.get(origin + previewLayoutPath)).json()).entries, {});

  await tools.getByRole('button', { name: '添加', exact: true }).first().click();
  await saved(value => value?.indicators.length === 1);
  await open.click();
  await dialog.getByText('新布局已有内容，保留现有布局。').waitFor();
  assert(await confirm.isDisabled());
  await close.click();
  await tools.getByRole('button', { name: /^删除 / }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '确认删除' }).click();
  await saved(value => value?.indicators.length === 0);

  await open.click();
  await report.waitFor();
  const updated = { ...legacyLayout, marker: 'updated before confirmation' };
  assert((await old({ revision: 2, content: updated })).ok());
  await confirm.click();
  await dialog.getByText('旧布局已更新，请重新核对。').waitFor();
  assert.equal(await objects.getByRole('listitem').count(), 0);
  assert(state.settingsWrites.filter(write => write.draft.name === 'lwc:layout').length === 2);
  await confirm.click();
  await dialog.waitFor({ state: 'hidden' });
  const imported = await saved(value => value?.sourceRevision === 2 && value.drawings.length === 3);
  const importedLayout = imported.entries['lwc:layout'].value;
  assert.equal(importedLayout.indicators[0].length, 13);
  assert.deepEqual(importedLayout.drawings[1].points.map(point => point.time),
    ['2026-11-02', '2026-11-04'].map(date => Date.parse(date) / 1000));
  assert.equal(await objects.getByRole('listitem').count(), 3);
  for (const hex of ['#ea26ec', '#9635ef', '#1655ef', '#f6902a', '#406aab']) await waitForPaint(page, hex);

  await open.click();
  await dialog.getByText('此版本已导入').waitFor();
  assert(await confirm.isDisabled());
  await close.click();
  state.allowLegacyRead = false;

  await tools.getByRole('button', { name: /^编辑 / }).first().click();
  await tools.getByLabel('指标周期').fill('5');
  await tools.getByRole('button', { name: '保存指标' }).click();
  await saved(value => value?.indicators[0]?.length === 5);
  await button(page, '关闭指标面板').click();
  await button(page, '趋势线').click();
  const plot = page.locator('.tv-chart-canvas tr').first().locator('td:nth-child(2) canvas').last();
  const bounds = await plot.boundingBox();
  await plot.click({ position: { x: bounds.width * 0.45, y: bounds.height * 0.4 } });
  await page.getByText('点击主图确定终点（Esc 取消）').waitFor();
  await plot.click({ position: { x: bounds.width * 0.6, y: bounds.height * 0.45 } });
  const created = await saved(value => value?.drawings.length === 4);
  const createdLine = created.entries['lwc:layout'].value.drawings.at(-1);
  assert.equal(createdLine.kind, 'trend');
  assert.notEqual(createdLine.points[0].time, createdLine.points[1].time);

  await button(page, '画线对象管理').click();
  await page.getByRole('button', { name: /编辑 AAPL.*趋势线/ }).last().click();
  await page.getByLabel('价格 1', { exact: true }).fill('101.25');
  await page.locator('select[name=style]').selectOption('dotted');
  await page.getByRole('button', { name: '保存画线' }).click();
  const edited = await saved(value => value?.drawings.at(-1)?.style === 'dotted');
  assert.equal(edited.entries['lwc:layout'].value.drawings.at(-1).points[0].price, 101.25);
  return { original: { value: updated, revision: 2 }, saved: edited.entries['lwc:layout'] };
}

function tradingFixture() {
  const blank = orderId => ({
    orderId, status: 'WORKING', editable: true, cancelable: true, orderStrategyType: 'SINGLE',
    session: 'AM', duration: 'GOOD_TILL_CANCEL', orderType: 'LIMIT', price: 123.4, quantity: 2, filledQuantity: 0,
    enteredTime: new Date(regular).toISOString(),
    orderLegCollection: [{ instruction: 'SELL', quantity: 2, instrument: { symbol: 'AAPL', assetType: 'EQUITY' } }],
  });
  const orders = new Map([['41', { ...blank(41), session: 'NORMAL' }], ['42', blank(42)], ['43', { ...blank(43), status: 'FILLED', filledQuantity: 2 }]]);
  const writes = [];
  const reads = [];
  return { orders, reads, writes, async handle(route, url, json) {
    const request = route.request();
    const method = request.method();
    const path = url.pathname.split('/trader/v1/accounts').at(-1).split('/');
    const [account, resource, id] = path.slice(1);
    const headers = await request.allHeaders();
    assert(headers['x-workbench-user'], 'trader request must be bound to the terminal identity');
    if (method === 'GET') reads.push({ account, resource, id });
    else {
      assert(headers['x-csrf-token'], 'transaction must use CSRF protection');
      writes.push({ method, account, id, body: request.postDataJSON() });
    }
    if (account === 'accountNumbers') return json([
      { accountNumber: '0000001111', hashValue: 'hash-a' }, { accountNumber: '0000002222', hashValue: 'hash-b' },
    ]);
    if (!['hash-a', 'hash-b'].includes(account)) return json({ message: 'no account' }, 404);
    if (!resource) return json({ securitiesAccount: {
      currentBalances: { liquidationValue: account === 'hash-a' ? 1500 : 2700, cashBalance: 600, buyingPower: 1200 },
      positions: account === 'hash-a' ? [{ instrument: { symbol: 'AAPL', assetType: 'EQUITY' },
        longQuantity: 2, averagePrice: 115, marketValue: 240, currentDayProfitLoss: 10 }] : [],
    } });
    if (resource === 'transactions') return json(
      [{ activityId: 8, time: new Date(regular).toISOString(), transferItems: [
        { instrument: { symbol: 'AAPL', assetType: 'EQUITY' }, amount: 2, price: 305.25 },
      ] }],
    );
    assert.equal(resource, 'orders');
    if (method === 'GET') {
      if (account === 'hash-b') return json(id ? { message: 'no order' } : [], id ? 404 : 200);
      if (!id) return json([...orders.values()]);
      if (this.failRead === id) return json({ message: 'temporary read failure' }, 503);
      return orders.has(id) ? json(orders.get(id)) : json({ message: 'no order' }, 404);
    }
    assert.equal(account, 'hash-a');
    if (this.failWrite) return json({ message: 'uncertain result' }, 503);
    if (method === 'DELETE') {
      orders.get(id).status = 'PENDING_CANCEL';
      return route.fulfill({ status: 204 });
    }
    const newID = method === 'POST' ? '49' : '50';
    const body = request.postDataJSON();
    if (id) orders.get(id).status = 'REPLACED';
    orders.set(newID, { ...blank(Number(newID)), ...body, quantity: body.orderLegCollection[0].quantity });
    return route.fulfill({ status: 201, headers: { Location: '/trader/v1/accounts/hash-a/orders/' + newID } });
  } };
}

async function checkTrading(page, context, origin, terminal, state) {
  const fixture = state.trading;
  await page.goto(origin + terminal + '?symbol=AAPL');
  const panel = page.locator('.tv-dock');
  const ticket = page.locator('.tv-order-panel');
  const confirm = ticket.getByRole('button', { name: '确认提交' });
  const review = ticket.locator('.tv-submit-btn');
  const limit = ticket.locator('input[name=limit]');
  const qty = ticket.locator('input[name=qty]');
  const quickBuy = page.locator('.tv-qt-buy');
  await quickBuy.click();
  await ticket.getByText(/持仓 2/).waitFor();
  assert(!(await ticket.innerText()).includes('0000001111'));
  await limit.fill('310');
  for (const [side, all, expected] of [['buy', '100%', '3'], ['sell', '全部', '2']]) {
    await ticket.locator('.tv-side-' + side).click();
    await qty.fill(expected);
    await button(ticket, '25%').click();
    assert.equal(await qty.inputValue(), '');
    assert(await review.isDisabled());
    await button(ticket, '50%').click();
    assert.equal(await qty.inputValue(), '1');
    await button(ticket, all).click();
    assert.equal(await qty.inputValue(), expected);
  }
  await quickBuy.click();
  await review.click();
  await findSymbol(page, 'MSFT', 'MSFT');
  await latest(page, 351);
  assert.match(await review.innerText(), /MSFT/);
  assert.equal(await confirm.count(), 0);
  await findSymbol(page, 'AAPL', 'AAPL');
  await latest(page, 306);
  await marketSession(page, '夜盘');
  await latest(page, 211);
  await quickBuy.click();
  assert.equal(await ticket.getByLabel('交易时段').innerText(), '常规');
  await qty.fill('3');
  await limit.fill('120.35');
  await choose(page, '交易时段', '盘后');
  await review.click();
  await ticket.getByText(/Schwab …1111[\s\S]*AAPL · 买入 · 3 · 限价/).waitFor();
  assert.equal(fixture.writes.length, 0);
  fixture.failRead = '49';
  await confirm.click();
  await page.locator('.tv-side').getByText('已提交订单 · 49').waitFor();
  assert.deepEqual(fixture.writes[0], { method: 'POST', account: 'hash-a', id: undefined,
    body: { orderStrategyType: 'SINGLE', session: 'PM', duration: 'DAY', orderType: 'LIMIT', price: 120.35,
      orderLegCollection: [{ instruction: 'BUY', instrument: { assetType: 'EQUITY', symbol: 'AAPL' }, quantity: 3 }] } });
  fixture.failRead = undefined;

  await button(page, '展开交易面板').click();
  await panel.getByRole('button', { name: /当前订单/ }).click();
  await button(panel, '改单 41').click();
  await page.getByText('修改 AAPL #41', { exact: true }).waitFor();
  const duration = ticket.getByRole('combobox', { name: '有效期' });
  assert.match(await duration.innerText(), /GTC/);
  assert(await duration.isDisabled());
  await ticket.getByRole('combobox', { name: '交易时段' }).click();
  assert.equal(await page.getByRole('option', { name: /盘后|盘前/ }).count(), 0);
  await page.getByRole('option', { name: '延长时段' }).click();
  await choose(page, '交易时段', '常规');
  assert.match(await duration.innerText(), /GTC/);
  await choose(page, '交易时段', '延长时段');
  await limit.fill('121.5');
  await review.click();
  await confirm.click();
  await panel.getByText('已提交改单请求 · 50').waitFor();
  assert.equal(fixture.writes[1].method, 'PUT');
  assert.equal(fixture.writes[1].id, '41');
  assert.equal(fixture.writes[1].body.duration, 'GOOD_TILL_CANCEL');
  assert.equal(fixture.writes[1].body.session, 'SEAMLESS');
  assert.equal(fixture.writes[1].body.orderLegCollection[0].instruction, 'SELL');

  const other = panel.getByRole('button', { name: '改单 42' });
  await other.click();
  await page.getByText('修改 AAPL #42', { exact: true }).waitFor();
  await review.click();
  fixture.orders.get('42').price = 115;
  await confirm.click();
  await panel.getByText('订单已变化，请重新核对').waitFor();
  assert.equal(fixture.writes.length, 2);

  await panel.getByRole('button', { name: '撤单 42' }).click();
  const cancel = page.getByRole('alertdialog');
  await cancel.getByRole('button', { name: '取消' }).click();
  assert.equal(fixture.writes.length, 2);
  await panel.getByRole('button', { name: '撤单 42' }).click();
  await cancel.getByRole('button', { name: '确认撤单' }).click();
  await panel.getByText('已提交撤单请求 · 42').waitFor();
  await panel.getByText('撤单中', { exact: true }).waitFor();
  assert.equal(fixture.writes[2].method, 'DELETE');
  fixture.orders.get('42').status = 'CANCELED';
  await fixture.socket.send(JSON.stringify({ data: [{ service: 'ACCT_ACTIVITY', content: [{ 2: 'OrderCanceled' }] }] }));
  await panel.getByRole('button', { name: /历史订单/ }).click();
  await panel.getByText('已撤销', { exact: true }).waitFor();
  await marketSession(page, '常规');
  await latest(page, 306);
  await panel.getByRole('button', { name: '成交', exact: true }).click();
  await panel.getByRole('table', { name: 'AAPL 成交' }).getByText('305.25').waitFor();
  await quickBuy.click();
  await button(ticket, '市价').click();
  await ticket.getByRole('combobox', { name: '有效期' }).click();
  assert.equal(await page.getByRole('option', { name: /FOK/ }).count(), 0);
  await page.keyboard.press('Escape');
  await review.click();
  fixture.failWrite = true;
  await confirm.click();
  await panel.getByText(/结果尚未确认.*勿重复提交/).waitFor();
  await pause(400);
  assert.equal(fixture.writes.length, 4);

  await panel.getByRole('button', { name: /当前订单/ }).click();
  await button(panel, '改单 50').click();
  await page.getByText('修改 AAPL #50', { exact: true }).waitFor();
  await choose(page, '交易账户', /2222/);
  await page.getByText('修改 AAPL #50', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await confirm.count(), 0);
  await panel.getByRole('button', { name: /^持仓/ }).click();
  await panel.getByText('暂无持仓', { exact: true }).waitFor();
  await waitSaved(context, origin, preferences + '?name=account', body => body.entries.account?.value === 'hash-b');
  await page.reload();
  await button(page, '展开交易面板').click();
  await panel.getByText(/2,700/).first().waitFor();
  assert.match(await panel.getByRole('combobox', { name: '交易账户' }).innerText(), /2222/);
  const previousSocket = fixture.socket;
  await previousSocket.close();
  await panel.getByText('正在恢复交易连接…').waitFor();
  await panel.getByText('正在恢复交易连接…').waitFor({ state: 'hidden' });
  assert.notEqual(fixture.socket, previousSocket);
  assert.match(await panel.getByRole('combobox', { name: '交易账户' }).innerText(), /2222/);
  await page.setViewportSize({ width: 360, height: 800 });
  await button(page, '收起交易面板').click();
  await quickBuy.click();
  assert(await ticket.evaluate(element => element.scrollWidth <= element.clientWidth));
  const afterSwitch = fixture.writes.length;
  state.provider = 'futu';
  state.reauth = true;
  state.overnight = false;
  await page.evaluate(() => window.dispatchEvent(new Event('terminal:market-data-changed')));
  await panel.waitFor({ state: 'hidden' });
  await latest(page, 106);
  assert.equal(fixture.writes.length, afterSwitch);
}

async function run() {
  const binary = process.env.WORKBENCH_BIN || '/tmp/workbench-investment-preview-test';
  const dir = await mkdtemp(join(tmpdir(), 'workbench-investment-preview-'));
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const terminal = '/investment/terminal';
  const direct = terminal;
  let child, browser;
  try {
    child = await start(binary, dir, port);
    assert.equal((await fetch(origin + '/investment-preview.html')).status, 404);
    const anonymous = await fetch(origin + terminal, { redirect: 'manual' });
    assert(!anonymous.ok);
    assert(!(await anonymous.text()).includes('id="investment-preview"'));

    const first = await token(origin, initialPassword);
    const changed = await fetch(origin + '/api/settings/password', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + first.accessToken },
      body: JSON.stringify({ currentPassword: initialPassword, newPassword: loginPassword }),
    });
    assert.equal(changed.status, 200);
    const { accessToken } = await token(origin, loginPassword);
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox', '--renderer-process-limit=2'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    context.setDefaultTimeout(12000);
    const state = await fixtures(context);
    const ticket = await grant(origin, accessToken);
    const session = await context.request.get(origin + ticket, { maxRedirects: 0 });
    assert.equal(session.status(), 303);
    assert.equal(session.headers().location, '/investment/terminal');
    assert.equal((await fetch(origin + ticket)).status, 401);
    const landing = await context.request.get(origin + session.headers().location);
    assert.match(await landing.text(), /id="investment-preview">/);

    const csrf = await (await context.request.get(origin + '/api/auth/csrf')).json();
    const seeded = await context.request.put(origin + preferences, {
      headers: { Origin: origin, 'X-CSRF-Token': csrf.token },
      data: { name: 'layout', revision: 0, writer: 'fixture', sequence: 1, value: legacyLayout },
    });
    assert(seeded.ok());

    const page = await context.newPage();
    await page.clock.setFixedTime(fixedTime);
    await page.addInitScript(() => {
      window.previewMessages = [];
      window.addEventListener('message', event => window.previewMessages.push(event.data?.type));
    });
    await page.goto(origin + '/investment?symbol=MSFT');
    const frame = page.frameLocator('iframe[title="投资终端"]');
    await latest(frame, 151);
    await page.waitForFunction(() => window.previewMessages.includes('workbench.terminal.ready'));
    assert.match(await frame.locator('.tv-symbol-trigger').innerText(), /MSFT/);
    await frame.locator('.tv-chart-canvas canvas').first().click({ force: true });
    await page.keyboard.press('Control+j');
    await page.locator('.ai-panel').waitFor();
    await page.keyboard.press('Escape');
    await page.goto(origin + terminal);
    await latest(page, 101);
    assert.equal(await page.locator('.tv-dock').count(), 0);
    assert.equal(await button(page, '日线').getAttribute('aria-pressed'), 'true');
    for (const value of ['1W', '1M']) {
      const read = page.waitForRequest(request => request.url().includes('/futu/kline') && new URL(request.url()).searchParams.get('resolution') === value);
      await button(page, value === '1W' ? '周线' : '月线').click();
      await read;
      await latest(page, 101);
    }

    state.overnight = true;
    await page.evaluate(() => window.dispatchEvent(new Event('terminal:market-data-changed')));
    await marketSession(page, '扩展');
    await latest(page, 102);
    assert.equal(await button(page, '5 分钟').getAttribute('aria-pressed'), 'true');
    await marketSession(page, '夜盘');
    await latest(page, 211);
    await marketSession(page, '全天');
    await latest(page, 222);
    await marketSession(page, '常规');
    await latest(page, 101);
    const futu = state.sockets.findLast(socket => socket.mode === 'main');
    const older = () => state.brokerRead.some(read => read.source === 'futu' && read.to <= regular / 1000);
    if (!older()) {
      await Promise.all([
        page.waitForRequest(request => request.url().includes('/futu/kline') && Number(new URL(request.url()).searchParams.get('to')) <= regular / 1000),
        page.getByRole('button', { name: '加载更早' }).click(),
      ]);
    }
    const sendFutu = (socket, price) => socket.ws.send(JSON.stringify({ data: [
      { service: 'FUTU_KL', symbol: 'AAPL', resolution: '5', bar: candle(regular, price) },
    ] }));
    await sendFutu(futu, 105);
    await latest(page, 105);
    state.futuClose = 106;
    await futu.ws.close();
    await page.getByText('实时行情已断开，正在重连…').waitFor();
    await latest(page, 106);
    const recovered = state.sockets.findLast(socket => socket.mode === 'main');
    assert.notEqual(recovered, futu);
    await page.waitForResponse(response => response.url().includes('/futu/quote/ws/command') &&
      response.request().postDataJSON()?.owner === recovered.identity.owner && response.request().postDataJSON()?.command === 'ADD',
    { timeout: 3000 }).catch(error => {
      if (!state.commands.some(command => command.body.owner === recovered.identity.owner && command.body.command === 'ADD')) throw error;
    });

    const cut = state.brokerRead.length;
    state.trading = tradingFixture();
    state.provider = 'schwab';
    await page.evaluate(() => window.dispatchEvent(new Event('terminal:market-data-changed')));
    await latest(page, 301);
    assert.equal(await page.locator('.tv-dock').count(), 1);
    assert(!state.brokerRead.slice(cut).some(read => read.source === 'futu'));
    const details = page.getByRole('region', { name: '报价详情' });
    await details.locator('[aria-label="最新价"]').filter({ hasText: /^310.00$/ }).waitFor();
    await details.getByText('311.00', { exact: true }).first().waitFor();
    await findSymbol(page, 'aapl', 'AAPL');
    assert(state.brokerRead.some(read => read.source === 'schwab' && read.search === 'AAPL' && read.projection === 'symbol-search'));
    await marketSession(page, '扩展');
    await latest(page, 302);
    await marketSession(page, '夜盘');
    await latest(page, 211);
    assert(state.brokerRead.some(read => read.source === 'futu' && read.session === null));
    await marketSession(page, '全天');
    await latest(page, 212);
    assert(state.brokerRead.some(read => read.source === 'futu' && read.requireHistory === 'true'));
    state.failNight = true;
    await marketSession(page, '常规');
    await latest(page, 301);
    await marketSession(page, '全天');
    await page.getByRole('alert').getByText(/获取夜盘数据失败/).waitFor();
    assert.equal(await page.locator('.tv-legend-ohlc').count(), 0);

    state.failNight = false;
    await marketSession(page, '常规');
    await latest(page, 301);
    const schwab = state.sockets.findLast(socket => socket.type === 'schwab' && socket.ws !== state.trading.socket);
    state.schwabClose = 306;
    await schwab.ws.close();
    await page.getByText('实时行情已断开，正在重连…').waitFor();
    await latest(page, 306);
    assert.notEqual(state.sockets.findLast(socket => socket.type === 'schwab' && socket.ws !== state.trading.socket), schwab);

    state.provider = 'futu';
    state.reauth = true;
    state.overnight = false;
    await page.evaluate(() => window.dispatchEvent(new Event('terminal:market-data-changed')));
    await latest(page, 106);
    await page.getByRole('combobox', { name: '行情时段' }).click();
    assert.equal(await page.getByRole('option').count(), 2);
    await page.keyboard.press('Escape');
    await checkWorkspace(page, context, origin, direct, state);
    assert.deepEqual(state.forbidden, []);
    assert.deepEqual(state.pageErrors, []);
    assert(state.settingsReads.some(read => read.path === preferences && read.query === '?includeLayout=false'));
    const storedLayout = await (await context.request.get(origin + preferences)).json();
    assert.deepEqual(storedLayout.entries.layout, { value: legacyLayout, revision: 1 });

    const layouts = await checkLayouts(page, context, origin, csrf, state);
    const legacyAfter = await (await context.request.get(origin + oldLayoutPath)).json();
    assert.deepEqual(legacyAfter.entries, { layout: layouts.original });
    assert.deepEqual(state.forbidden, []);
    assert.deepEqual(state.pageErrors, []);

    const phone = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 360, height: 800 } });
    const phoneState = await fixtures(phone);
    phoneState.layoutBars = true;
    const mobile = await phone.newPage();
    await mobile.clock.setFixedTime(fixedTime);
    const mobileTicket = await grant(origin, accessToken);
    await mobile.goto(origin + mobileTicket);
    await mobile.waitForURL(origin + terminal);
    await latest(mobile, 106);
    await mobile.goto(origin + terminal + '?symbol=MSFT&theme=dark');
    await latest(mobile, 151);
    assert(await mobile.locator('.tv-header').evaluate(el => el.scrollWidth <= el.clientWidth));
    assert((await mobile.locator('.tv-widget-bar').boundingBox()).y < 760);
    await mobile.getByRole('combobox', { name: '周期' }).tap();
    await mobile.getByRole('option', { name: '5 分钟', exact: true }).tap();
    await latest(mobile, 151);
    await findSymbol(mobile, 'AAPL', 'AAPL');
    await choose(mobile, '周期', '日线');
    await waitSaved(phone, origin, preferences, body => body.entries.chart?.value.resolution === '1D');
    assert.deepEqual(phoneState.forbidden, []);
    assert.deepEqual(phoneState.pageErrors, []);
    await phone.close();
    await page.close();
    await stop(child);
    child = await start(binary, dir, port);
    const restarted = await context.newPage();
    await restarted.clock.setFixedTime(fixedTime);
    await restarted.goto(origin + direct);
    await latest(restarted, 106);
    assert.equal(await button(restarted, '日线').getAttribute('aria-pressed'), 'true');
    assert.equal(await restarted.getByRole('region', { name: '自选' }).getByLabel('自选列表', { exact: true }).innerText(), '关注');
    await button(restarted, '画线对象管理').click();
    await restarted.getByRole('button', { name: /编辑 AAPL.*趋势线/ }).last().click();
    assert.equal(await restarted.getByLabel('价格 1', { exact: true }).inputValue(), '101.25');
    await waitForPaint(restarted, '#ea26ec');
    await restarted.close();
    assert.equal((await context.request.get(origin + '/investment-preview.html')).status(), 404);
    assert.deepEqual((await (await context.request.get(origin + oldLayoutPath)).json()).entries, { layout: layouts.original });
    assert.deepEqual((await (await context.request.get(origin + previewLayoutPath)).json()).entries, { 'lwc:layout': layouts.saved });
    state.provider = 'schwab';
    state.overnight = true;
    state.trading = tradingFixture();
    const tradePage = await context.newPage();
    await tradePage.clock.setFixedTime(fixedTime);
    await checkTrading(tradePage, context, origin, terminal, state);
    await tradePage.close();
    assert.deepEqual(state.forbidden, []);
    assert.deepEqual(state.pageErrors, []);

    console.log('PASS: web and WebView terminal, market, workspace, layouts, and Schwab trading');
  } finally {
    await browser?.close();
    await stop(child);
    await rm(dir, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
