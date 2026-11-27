'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const workerUrl = pathToFileURL(path.resolve(__dirname, '../../telegram-bot-worker.mjs')).href;
const ROOT = path.resolve(__dirname, '../..');

test('parseUserInput parses commands, group @mentions, 4-digit codes, and Chinese names', async () => {
  const bot = await import(workerUrl);
  assert.deepEqual(bot.parseUserInput('/start'), { type: 'help' });
  assert.deepEqual(bot.parseUserInput('/market@shitou_bot'), { type: 'market' });
  assert.deepEqual(bot.parseUserInput('大盤'), { type: 'market' });
  assert.deepEqual(bot.parseUserInput('2330'), { type: 'stock_code', code: '2330' });
  assert.deepEqual(bot.parseUserInput('/2317'), { type: 'stock_code', code: '2317' });
  assert.deepEqual(bot.parseUserInput('/s 2454'), { type: 'stock_code', code: '2454' });
  assert.deepEqual(bot.parseUserInput('台積電'), { type: 'stock_query', query: '台積電' });
  assert.deepEqual(bot.parseUserInput('/主升'), { type: 'screen', mode: 'momentum' });
  assert.deepEqual(bot.parseUserInput('/當沖'), { type: 'screen', mode: 'daytrade' });
  assert.deepEqual(bot.parseUserInput('/飆股'), { type: 'screen', mode: 'strong' });
  assert.deepEqual(bot.parseUserInput('/myid'), { type: 'myid' });
});

test('formatMarketMessage renders real 2026-11-27 TAIEX, 1-day, and 20-day Kronos summaries', async () => {
  const bot = await import(workerUrl);
  const taiex = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/index/TAIEX.json'), 'utf8'));
  const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market/latest.json'), 'utf8'));
  const kronos1d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/kronos/TAIEX.json'), 'utf8'));
  const kronos20d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/kronos-future/TAIEX.json'), 'utf8'));
  const msg = bot.formatMarketMessage({ taiex, snapshot, kronos1d, kronos20d });
  assert.match(msg.text, /2026-11-27/);
  assert.match(msg.text, /39,308\.08/);
  assert.match(msg.text, /明日 Kronos 推演/);
  assert.match(msg.text, /未來 20 交易日模擬/);
  assert.match(msg.text, /2026-11-30/);
  assert.match(msg.text, /2026-12-28/);
  assert.ok(Array.isArray(msg.reply_markup.inline_keyboard));
});

test('resolveStockFromSnapshot and pickScreenCandidates work on live snapshot', async () => {
  const bot = await import(workerUrl);
  const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market/latest.json'), 'utf8'));
  const tsmc = bot.resolveStockFromSnapshot('台積電', snapshot);
  assert.equal(tsmc.exact?.code, '2330');
  const screenMsg = bot.formatScreenMessage(snapshot, 'momentum');
  assert.match(screenMsg.text, /主動式主升焦點/);
  assert.ok(screenMsg.reply_markup.inline_keyboard.length >= 2);
});

test('webhook enforces X-Telegram-Bot-Api-Secret-Token and dispatches stock queries safely', async () => {
  const bot = await import(workerUrl);
  const env = {
    TELEGRAM_BOT_TOKEN: 'TEST_TOKEN',
    TELEGRAM_WEBHOOK_SECRET: 'super-secret-xyz',
    SITE_BASE_URL: 'https://example.invalid',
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

  // Unauthorized request rejected
  const badReq = new Request('https://bot.invalid/webhook', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' },
    body: JSON.stringify({}),
  });
  const badRes = await bot.default.fetch(badReq, env);
  assert.equal(badRes.status, 401);

  // Process a real stock command with mocked Telegram API
  const sent = [];
  const mockFetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) {
      sent.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ rows: [] }), { status: 200 });
  };

  await bot.processTelegramUpdate(
    { message: { chat: { id: 123456, type: 'private' }, text: '2330' } },
    env,
    mockFetch
  );
  const msgCall = sent.find((s) => s.url.endsWith('/sendMessage'));
  assert.ok(msgCall);
  assert.equal(msgCall.body.chat_id, 123456);
  assert.match(msgCall.body.text, /台積電（2330）/);
  assert.match(msgCall.body.text, /2,180\.00/);
  assert.match(msgCall.body.text, /突破觀察 B：2,230\.00/);
});
