'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');

test('all 5 daily strategy UIs render color-coded Chinese action pills (直接進場 BUY / 等回測低接)', () => {
  const uiFiles = [
    'main-uptrend-v21-ui.js',
    'strong-momentum-v21-ui.js',
    'macd-plus-ui-v1.js',
    'ai-screener-v2-ui.js',
    'daytrade-v2-ui.js',
  ];
  for (const file of uiFiles) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(src, /class="strategy-action-pill /, `${file} must render .strategy-action-pill in card header`);
    assert.match(src, /直接進場 BUY/, `${file} must render 直接進場 BUY label`);
    assert.match(src, /等回測低接/, `${file} must render 等回測低接 label`);
    assert.doesNotMatch(
      src,
      /actionLabel\s*=\s*[^;\n]*'WAIT_PULLBACK'/,
      `${file} should not display raw WAIT_PULLBACK as visible label`
    );
  }
  const dtSrc = fs.readFileSync(path.join(ROOT, 'daytrade-v2-ui.js'), 'utf8');
  assert.match(dtSrc, /等反彈放空/, 'daytrade-v2-ui.js must label S1/overheated shorts as 等反彈放空');
  assert.match(dtSrc, /破低放空 SHORT/, 'daytrade-v2-ui.js must label S2 breakdown shorts as 破低放空 SHORT');
});

test('ux-enhance-v1.css defines .strategy-action-pill buy/wait/short variants', () => {
  const css = fs.readFileSync(path.join(ROOT, 'ux-enhance-v1.css'), 'utf8');
  assert.match(css, /\.strategy-action-pill\.is-buy\b/);
  assert.match(css, /\.strategy-action-pill\.is-wait\b/);
  assert.match(css, /\.strategy-action-pill\.is-short\b/);

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const skipMatches = html.match(/#stockPanelHeadingV93,\.strategy-action-pill,\.strategy-action-text/g) || [];
  assert.equal(skipMatches.length, 3, 'all 3 plain-language DOM walkers must exempt .strategy-action-pill and .strategy-action-text');
});

test('Telegram daily & per-strategy messages include Chinese action labels across all 6 buckets', async () => {
  const bot = await import(pathToFileURL(path.join(ROOT, 'telegram-bot-worker.mjs')).href);
  const strategies = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'data/market/telegram-strategies.json'), 'utf8')
  );

  const daily = bot.formatDailyStrategiesMessage(strategies);
  assert.match(daily.text, /\[等回測低接\]/);
  assert.match(daily.text, /\[直接進場 BUY\]/);
  assert.match(daily.text, /\[等反彈放空\]/);
  assert.ok(daily.text.length <= 4096, `daily message too long: ${daily.text.length}`);

  for (const mode of ['momentum', 'daytrade', 'daytradeShort', 'strong', 'macdPlus', 'aiScreener']) {
    const msg = bot.formatScreenMessage(strategies, mode);
    assert.match(
      msg.text,
      /\[(直接進場 BUY|等回測低接|等反彈放空|破低放空 SHORT)\]/,
      `${mode} screen message must contain Chinese action label`
    );
    assert.doesNotMatch(msg.text, /WAIT_PULLBACK/, `${mode} screen message must not leak raw WAIT_PULLBACK`);
    assert.ok(msg.text.length <= 4096, `${mode} message too long: ${msg.text.length}`);
  }
});
