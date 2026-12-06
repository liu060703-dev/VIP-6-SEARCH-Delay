'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const workerUrl = pathToFileURL(path.resolve(__dirname, '../../telegram-bot-worker.mjs')).href;
const ROOT = path.resolve(__dirname, '../..');

function createMockKv() {
  const store = new Map();
  return {
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, String(v)); },
    store,
  };
}

function createSiteAssetsBinding() {
  return {
    async fetch(url) {
      const p = new URL(url).pathname.replace(/^\/+/, '');
      const full = path.join(ROOT, p);
      if (!fs.existsSync(full)) return new Response('Not Found', { status: 404 });
      return new Response(fs.readFileSync(full, 'utf8'), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
}

test('parseUserInput parses commands, group @mentions, subscribe/daily, codes, and Chinese names', async () => {
  const bot = await import(workerUrl);
  assert.deepEqual(bot.parseUserInput('/start'), { type: 'help' });
  assert.deepEqual(bot.parseUserInput('/market@shitou_bot'), { type: 'market' });
  assert.deepEqual(bot.parseUserInput('大盤'), { type: 'market' });
  assert.deepEqual(bot.parseUserInput('/daily'), { type: 'daily' });
  assert.deepEqual(bot.parseUserInput('盤後日報'), { type: 'daily' });
  assert.deepEqual(bot.parseUserInput('/subscribe'), { type: 'subscribe' });
  assert.deepEqual(bot.parseUserInput('訂閱'), { type: 'subscribe' });
  assert.deepEqual(bot.parseUserInput('/unsubscribe'), { type: 'unsubscribe' });
  assert.deepEqual(bot.parseUserInput('2330'), { type: 'stock_code', code: '2330' });
  assert.deepEqual(bot.parseUserInput('/2317'), { type: 'stock_code', code: '2317' });
  assert.deepEqual(bot.parseUserInput('/s 2454'), { type: 'stock_code', code: '2454' });
  assert.deepEqual(bot.parseUserInput('台積電'), { type: 'stock_query', query: '台積電' });
  assert.deepEqual(bot.parseUserInput('/主升'), { type: 'screen', mode: 'momentum' });
  assert.deepEqual(bot.parseUserInput('/當沖'), { type: 'screen', mode: 'daytrade' });
  assert.deepEqual(bot.parseUserInput('/short'), { type: 'screen', mode: 'daytradeShort' });
  assert.deepEqual(bot.parseUserInput('當沖空'), { type: 'screen', mode: 'daytradeShort' });
  assert.deepEqual(bot.parseUserInput('/飆股'), { type: 'screen', mode: 'strong' });
  assert.deepEqual(bot.parseUserInput('/macd'), { type: 'screen', mode: 'macdPlus' });
  assert.deepEqual(bot.parseUserInput('強化MACD+'), { type: 'screen', mode: 'macdPlus' });
  assert.deepEqual(bot.parseUserInput('/ai'), { type: 'screen', mode: 'aiScreener' });
  assert.deepEqual(bot.parseUserInput('AI篩選'), { type: 'screen', mode: 'aiScreener' });
  assert.deepEqual(bot.parseUserInput('/sentiment'), { type: 'sentiment' });
  assert.deepEqual(bot.parseUserInput('情緒波動'), { type: 'sentiment' });
  assert.deepEqual(bot.parseUserInput('/chips'), { type: 'chips' });
  assert.deepEqual(bot.parseUserInput('法人籌碼'), { type: 'chips' });
  assert.deepEqual(bot.parseUserInput('/etf'), { type: 'etf' });
  assert.deepEqual(bot.parseUserInput('ETF持股'), { type: 'etf' });
  assert.deepEqual(bot.parseUserInput('/myid'), { type: 'myid' });
});

test('SITE_ASSETS service binding serves all V9.7 commands (market, sentiment, chips, etf, 6 strategies, daily) without external fetch', async () => {
  const bot = await import(workerUrl);
  const env = { SITE_ASSETS: createSiteAssetsBinding(), TELEGRAM_BOT_KV: createMockKv() };
  const forbiddenFetch = async () => { throw new Error('Should not hit external fetch when SITE_ASSETS works'); };

  const market = await bot.handleCommand({ type: 'market' }, 1001, env, forbiddenFetch);
  assert.match(market.text, /台股加權指數/);
  assert.match(market.text, /明日 Kronos 推演/);
  assert.match(market.text, /未來 20 交易日模擬/);

  const sentiment = await bot.handleCommand({ type: 'sentiment' }, 1001, env, forbiddenFetch);
  assert.match(sentiment.text, /多空情緒與波動率風險監控/);
  assert.match(sentiment.text, /HV20/);

  const chips = await bot.handleCommand({ type: 'chips' }, 1001, env, forbiddenFetch);
  assert.match(chips.text, /法人籌碼與板塊資金流向/);
  assert.match(chips.text, /板塊四象限/);

  const etf = await bot.handleCommand({ type: 'etf' }, 1001, env, forbiddenFetch);
  assert.match(etf.text, /台股 ETF 持股買賣超總覽/);
  assert.match(etf.text, /淨加碼/);

  const mom = await bot.handleCommand({ type: 'screen', mode: 'momentum' }, 1001, env, forbiddenFetch);
  assert.match(mom.text, /主升段 v2\.1/);

  const dt = await bot.handleCommand({ type: 'screen', mode: 'daytrade' }, 1001, env, forbiddenFetch);
  assert.match(dt.text, /當沖多 V5/);

  const dts = await bot.handleCommand({ type: 'screen', mode: 'daytradeShort' }, 1001, env, forbiddenFetch);
  assert.match(dts.text, /當沖空 V5/);

  const strong = await bot.handleCommand({ type: 'screen', mode: 'strong' }, 1001, env, forbiddenFetch);
  assert.match(strong.text, /強勢飆股 v2\.1/);

  const macd = await bot.handleCommand({ type: 'screen', mode: 'macdPlus' }, 1001, env, forbiddenFetch);
  assert.match(macd.text, /MACD\+ v2/);

  const ai = await bot.handleCommand({ type: 'screen', mode: 'aiScreener' }, 1001, env, forbiddenFetch);
  assert.match(ai.text, /AI篩選 v2/);

  const daily = await bot.handleCommand({ type: 'daily' }, 1001, env, forbiddenFetch);
  assert.equal(Array.isArray(daily), true);
  assert.equal(daily.length, 2);
  assert.match(daily[0].text, /台股加權指數/);
  assert.match(daily[0].text, /大盤三大法人買賣超/);
  assert.match(daily[1].text, /齊天大聖 QUANT Terminal V9\.7｜每日盤後六大策略總覽/);
  assert.match(daily[1].text, /主升段 v2\.1/);
  assert.match(daily[1].text, /當沖空 V5/);
  assert.match(daily[1].text, /AI篩選 v2/);

  // Guard against unescaped `<` breaking Telegram HTML parse_mode across ALL messages
  const invalidHtmlLt = /<(?!\/?(?:b|i|u|s|code|pre|a|blockquote)(?:\s|>))/;
  for (const m of [market, sentiment, chips, etf, mom, dt, dts, strong, macd, ai, ...daily, bot.formatHelpMessage()]) {
    assert.ok(m.text.length <= 4096, `Telegram message exceeded 4096 chars: ${m.text.length}`);
    assert.equal(invalidHtmlLt.test(m.text), false, `Unescaped HTML < detected in Telegram message: ${m.text}`);
  }
});

test('subscribe, unsubscribe, and runDailyBroadcast deduplicate by tradeDate', async () => {
  const bot = await import(workerUrl);
  const kv = createMockKv();
  const env = {
    TELEGRAM_BOT_TOKEN: 'TEST_TOKEN',
    SITE_ASSETS: createSiteAssetsBinding(),
    TELEGRAM_BOT_KV: kv,
  };
  const sent = [];
  const mockFetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error('fallback to SITE_ASSETS');
  };

  // Subscribe chat 777
  const sub = await bot.handleCommand({ type: 'subscribe' }, 777, env, mockFetch);
  assert.match(sub.text, /訂閱成功/);
  assert.deepEqual(await bot.getSubscribers(env), ['777']);

  // First broadcast delivers 2 messages (Market + 6 Strategies)
  const run1 = await bot.runDailyBroadcast(env, mockFetch);
  assert.equal(run1.sent, true);
  assert.equal(run1.delivered, 1);
  assert.match(run1.tradeDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /每日盤後自動推播/);
  assert.match(sent[1].text, /齊天大聖 QUANT Terminal V9\.7｜每日盤後六大策略總覽/);

  // Second broadcast on same tradeDate skips cleanly
  const run2 = await bot.runDailyBroadcast(env, mockFetch);
  assert.equal(run2.sent, false);
  assert.equal(run2.reason, 'already_broadcasted');

  // Unsubscribe removes chat 777
  const unsub = await bot.handleCommand({ type: 'unsubscribe' }, 777, env, mockFetch);
  assert.match(unsub.text, /已取消/);
  assert.deepEqual(await bot.getSubscribers(env), []);
});

test('webhook enforces X-Telegram-Bot-Api-Secret-Token and dispatches stock queries safely', async () => {
  const bot = await import(workerUrl);
  const env = {
    TELEGRAM_BOT_TOKEN: 'TEST_TOKEN',
    TELEGRAM_WEBHOOK_SECRET: 'super-secret-xyz',
    SITE_ASSETS: createSiteAssetsBinding(),
    STOCK_API: {
      async fetch() {
        return new Response(
          JSON.stringify({
            stock: '2330',
            name: '台積電',
            market: 'TWSE',
            closeDate: '2026-11-27',
            close: 2180,
            stage: '觀察區',
            dailyRsi5: 53.46,
            dailySeries: [
              { date: '2026-11-26', open: 2150, high: 2170, low: 2120, close: 2145, volume: 45892693 },
              { date: '2026-11-27', open: 2145, high: 2180, low: 2135, close: 2180, volume: 37646000 },
            ],
            fib: { A: 2020, B: 2230, C: null, message: 'N字尚未形成' },
            volume: { latest: { relativeVolume20: 0.73, grade: { label: '量縮' } } },
            actionGate: { icon: '⚪', label: '條件不足', dayTradeFitScore: 54 },
            chaseRisk: { icon: '🟢', label: '低' },
            exitRisk: { icon: '🟡', label: '中' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    },
  };

  const badReq = new Request('https://bot.invalid/webhook', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' },
    body: JSON.stringify({}),
  });
  const badRes = await bot.default.fetch(badReq, env);
  assert.equal(badRes.status, 401);

  const sent = [];
  const mockFetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) {
      sent.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error('Unexpected fetch ' + url);
  };

  await bot.processTelegramUpdate(
    { message: { chat: { id: 123456, type: 'private' }, text: '台積電' } },
    env,
    mockFetch
  );
  const msgCall = sent.find((s) => s.url.endsWith('/sendMessage'));
  assert.ok(msgCall);
  assert.equal(msgCall.body.chat_id, 123456);
  assert.match(msgCall.body.text, /台積電（2330）/);
  assert.match(msgCall.body.text, /2,180\.00/);
  assert.match(msgCall.body.text, /三大法人買賣超/);
  assert.match(msgCall.body.text, /外資：[+-]?[\d,]+ 張/);
  assert.match(msgCall.body.text, /投信：[+-]?[\d,]+ 張/);
  assert.match(msgCall.body.text, /隔日操作進出場建議/);
  assert.match(msgCall.body.text, /操作定位：/);
  assert.match(msgCall.body.text, /進場規劃：/);
  assert.match(msgCall.body.text, /停利參考：/);
  assert.match(msgCall.body.text, /停損紀律：/);
});

test('formatStockMessage prefers Chinese company name over English API fallback and uses SCAN_LITE', async () => {
  const bot = await import(workerUrl);
  const requestedUrls = [];
  const env = {
    SITE_ASSETS: createSiteAssetsBinding(),
    __DISABLE_STOCK_CACHE: true,
    STOCK_API: {
      async fetch(url) {
        requestedUrls.push(String(url));
        return new Response(
          JSON.stringify({
            stock: '6488',
            name: 'GlobalWafers Co., Ltd.',
            market: 'TPEx',
            closeDate: '2026-11-27',
            close: 511,
            stage: '觀察區',
            dailyRsi5: 48.2,
            dailySeries: [
              { date: '2026-11-26', open: 505, high: 515, low: 500, close: 510, volume: 2100000 },
              { date: '2026-11-27', open: 510, high: 518, low: 507, close: 511, volume: 1950000 },
            ],
            fib: { A: 450, B: 540, C: null, message: 'N字尚未形成' },
            volume: { latest: { relativeVolume20: 0.92, grade: { label: '平量' } } },
            actionGate: { icon: '⚪', label: '條件不足', dayTradeFitScore: 52 },
            chaseRisk: { icon: '🟢', label: '低' },
            exitRisk: { icon: '🟡', label: '中' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    },
  };

  const res = await bot.handleCommand({ type: 'stock_code', code: '6488' }, 999, env);
  assert.match(res.text, /環球晶（6488）/);
  assert.doesNotMatch(res.text, /GlobalWafers/);
  assert.match(res.text, /上櫃/);
  assert.match(res.text, /三大法人買賣超（\d{4}-\d{2}-\d{2}）/);
  assert.match(res.text, /隔日操作進出場建議/);
  assert.match(res.text, /籌碼搭配：/);
  assert.equal(requestedUrls.length, 1);
  assert.match(requestedUrls[0], /mode=SCAN_LITE/);

  // Direct helper test for 2454 English fallback
  assert.equal(
    bot.pickChineseCompanyName({ name: 'MediaTek Inc.' }, { code: '2454', name: '聯發科' }, '2454'),
    '聯發科'
  );
});

test('Telegram Bot V9.7 supports /rt realtime buy/sell signal and /fetch live TWSE post-close fetch via MARKET_API', async () => {
  const bot = await import(workerUrl);

  assert.deepEqual(bot.parseUserInput('/rt 2330'), {
    type: 'realtime',
    query: '2330',
    posMode: 'none',
    entryPrice: null,
  });
  assert.deepEqual(bot.parseUserInput('/rt 2330 2300 dt'), {
    type: 'realtime',
    query: '2330',
    posMode: 'daytrade',
    entryPrice: 2300,
  });
  assert.deepEqual(bot.parseUserInput('/rt 台積電 2250'), {
    type: 'realtime',
    query: '台積電',
    posMode: 'swing',
    entryPrice: 2250,
  });
  assert.deepEqual(bot.parseUserInput('/fetch'), { type: 'postclose_fetch' });
  assert.deepEqual(bot.parseUserInput('擷取盤後'), { type: 'postclose_fetch' });

  const env = {
    SITE_ASSETS: createSiteAssetsBinding(),
    MARKET_API: {
      async fetch(url) {
        const u = new URL(String(url));
        const market = u.searchParams.get('market');
        if (market === 'TWSE_REALTIME') {
          return new Response(
            JSON.stringify({
              ok: true,
              type: 'TWSE_REALTIME',
              code: '2330',
              name: '台積電',
              market: 'TWSE',
              source: 'TWSE MIS 官方即時報價＋當日5分K',
              mis: {
                code: '2330',
                name: '台積電',
                market: 'TWSE',
                date: '2026-12-03',
                time: '10:30:00',
                price: 2315,
                prevClose: 2310,
                open: 2300,
                high: 2330,
                low: 2280,
                change: 5,
                pct: 0.22,
                volumeLots: 23665,
                bids: [{ price: 2315, vol: 401 }],
                asks: [{ price: 2320, vol: 736 }],
              },
              bars5m: [
                { time: '10:20', open: 2305, high: 2312, low: 2300, close: 2310, volumeLots: 300 },
                { time: '10:25', open: 2310, high: 2318, low: 2308, close: 2315, volumeLots: 420 },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (market === 'POSTCLOSE_LIVE_FETCH') {
          return new Response(
            JSON.stringify({
              ok: true,
              type: 'POSTCLOSE_LIVE_FETCH',
              tradeDateIso: '2026-12-03',
              elapsedMs: 2800,
              counts: { twse: 1084, tpex: 871, total: 1955, chipsCount: 1830 },
              taiex: { close: 42043.09, pct: 1.92 },
              marketChips: { foreignYi: 344, trustYi: 92.3, dealerYi: 72.3, totalYi: 508 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('not found', { status: 404 });
      },
    },
  };

  const rtSwing = await bot.handleCommand({ type: 'realtime', query: '2330', posMode: 'swing', entryPrice: 2250 }, 123, env);
  assert.match(rtSwing.text, /證交所雙模式即時買賣建議｜台積電（2330）/);
  assert.match(rtSwing.text, /當沖模式 DAYTRADE/);
  assert.match(rtSwing.text, /波段模式 SWING/);
  assert.match(rtSwing.text, /波段持倉/);
  assert.match(rtSwing.text, /防守停損價/);
  assert.match(rtSwing.text, /即時五檔/);

  const liveFetch = await bot.handleCommand({ type: 'postclose_fetch' }, 123, env);
  assert.match(liveFetch.text, /證交所盤後資料手動擷取完成｜2026-12-03/);
  assert.match(liveFetch.text, /1955/);
  assert.match(liveFetch.text, /42,043\.09/);
  assert.match(liveFetch.text, /\+508億/);
});
