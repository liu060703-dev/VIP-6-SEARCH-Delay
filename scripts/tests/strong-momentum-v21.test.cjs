'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Mod = require('../../strong-momentum-v21-engine.js');

function makeTradingDates(count, startDate = '2026-01-01') {
  const out = [];
  const d = new Date(`${startDate}T00:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

test('StrongMomentumV21 routes S_BUY, S_FLAG, S_WAIT (locked limit-up), enforces climaxBlowOff and RED regime gating', () => {
  const dates = makeTradingDates(80);
  const taiexBars = dates.map((date, i) => ({
    date,
    open: 21000 + i * 20,
    high: 21100 + i * 20,
    low: 20900 + i * 20,
    close: 21020 + i * 20,
    volume: 5e9,
  }));
  const greenRegime = Mod.detectRegimeFromTaiex(taiexBars);
  assert.equal(greenRegime.regime, 'GREEN');

  // 1. S_BUY: +5% breakout, 2.2x volMed5Ratio, strong closePos, OBV new high
  const buyBars = dates.map((date, i) => {
    const base = 100 + i * 0.22;
    const isLast = i === dates.length - 1;
    const close = isLast ? base * 1.05 : base;
    return {
      date,
      open: Number((base * 0.995).toFixed(2)),
      high: Number((close * 1.005).toFixed(2)),
      low: Number((base * 0.985).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: (isLast ? 4400 : 2000) * 1000,
    };
  });
  const buyRes = Mod.evaluateStrongMomentumV21({
    quote: { code: '2383', name: '點火測試', market: 'TWSE', close: buyBars.at(-1).close, volume: buyBars.at(-1).volume, industryName: '電子零組件業' },
    dailySeries: buyBars,
    regimeInfo: greenRegime,
    chipEntry: { f1: 600, t1: 250, tot1: 850, st: [2, 2, 1, 2] },
    sectorStrongCount: 4,
  });
  assert.equal(buyRes.eligible, true);
  assert.equal(buyRes.track, 'S_BUY');
  assert.equal(buyRes.grade, 'S');
  assert.ok(buyRes.metrics.stopDistAtr >= 0.8 && buyRes.metrics.stopDistAtr <= 1.5);
  assert.ok(buyRes.metrics.partialTakeProfitPrice > buyRes.metrics.triggerPrice);

  // 2. S_WAIT: locked limit-up (+9.8%, close === high) is NOT rejected; routed to S_WAIT
  const waitBars = dates.map((date, i) => {
    const base = 100 + i * 0.22;
    const isLast = i === dates.length - 1;
    const close = isLast ? base * 1.098 : base;
    return {
      date,
      open: Number((isLast ? base * 1.03 : base * 0.995).toFixed(2)),
      high: Number((isLast ? close : base * 1.025).toFixed(2)),
      low: Number((isLast ? base * 1.02 : base * 0.975).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: (isLast ? 3000 : 2000) * 1000,
    };
  });
  const waitRes = Mod.evaluateStrongMomentumV21({
    quote: { code: '3017', name: '漲停分流測試', market: 'TWSE', close: waitBars.at(-1).close, volume: waitBars.at(-1).volume, industryName: '電腦及週邊設備業' },
    dailySeries: waitBars,
    regimeInfo: greenRegime,
    chipEntry: { f1: 500, t1: 100, tot1: 600, st: [1, 1, 0, 1] },
    sectorStrongCount: 3,
  });
  assert.equal(waitRes.eligible, true);
  assert.equal(waitRes.track, 'S_WAIT');
  assert.equal(waitRes.actionTag, 'WAIT_PULLBACK');

  // 3. S_FLAG: recent 5d surge >= 5%, holds MA5, volume shrinks <= 0.75x, flat day (+0.5%)
  const flagBars = dates.map((date, i) => {
    const base = i < dates.length - 6 ? 100 + i * 0.15 : i < dates.length - 1 ? 111.5 + (i - (dates.length - 6)) * 1.6 : 118.2;
    const isLast = i === dates.length - 1;
    return {
      date,
      open: Number((base * 0.995).toFixed(2)),
      high: Number((base * 1.022).toFixed(2)),
      low: Number((base * 0.978).toFixed(2)),
      close: Number(base.toFixed(2)),
      volume: (isLast ? 1100 : 2400) * 1000,
    };
  });
  const flagRes = Mod.evaluateStrongMomentumV21({
    quote: { code: '6187', name: '縮量旗形測試', market: 'TPEx', close: flagBars.at(-1).close, volume: flagBars.at(-1).volume, industryName: '半導體業' },
    dailySeries: flagBars,
    regimeInfo: greenRegime,
    chipEntry: { f1: 300, t1: 180, tot1: 480, st: [2, 2, 0, 2] },
    sectorStrongCount: 3,
  });
  assert.equal(flagRes.eligible, true);
  assert.equal(flagRes.track, 'S_FLAG');

  // 4. RED regime: S_FLAG without trust net buy is rejected
  const redRegime = Object.assign({}, Mod.CONFIG.regimes.RED, { taiexRet20: -0.05 });
  const redNoTrust = Mod.evaluateStrongMomentumV21({
    quote: { code: '6187', name: '紅燈無投信測試', market: 'TPEx', close: flagBars.at(-1).close, volume: flagBars.at(-1).volume, industryName: '半導體業' },
    dailySeries: flagBars,
    regimeInfo: redRegime,
    chipEntry: { f1: 300, t1: -50, tot1: 250, st: [2, -1, 0, 1] },
    sectorStrongCount: 3,
  });
  assert.equal(redNoTrust.eligible, false);
});

test('StrongMomentumV21 rejects Climax Blow-Off (high bias + >=4.5x vol + weak closePos) and applies attention penalty (-8)', () => {
  const dates = makeTradingDates(80);
  const taiexBars = dates.map((date, i) => ({
    date,
    open: 21000 + i * 20,
    high: 21100 + i * 20,
    low: 20900 + i * 20,
    close: 21020 + i * 20,
    volume: 5e9,
  }));
  const greenRegime = Mod.detectRegimeFromTaiex(taiexBars);

  // Climax Blow-Off: big surge into biasAtr >= 2.5, volMed5Ratio >= 4.5, closePos <= 0.5
  const blowBars = dates.map((date, i) => {
    const base = i < dates.length - 5 ? 100 + i * 0.1 : 107.5 + (i - (dates.length - 5)) * 2.1;
    const isLast = i === dates.length - 1;
    return {
      date,
      open: Number((base - 0.5).toFixed(2)),
      high: Number((isLast ? base + 8.0 : base + 0.8).toFixed(2)),
      low: Number((base - 1.0).toFixed(2)),
      close: Number(base.toFixed(2)),
      volume: (isLast ? 10000 : 1800) * 1000,
    };
  });
  const blowRes = Mod.evaluateStrongMomentumV21({
    quote: { code: '9999', name: '天量見頂測試', market: 'TWSE', close: blowBars.at(-1).close, volume: blowBars.at(-1).volume },
    dailySeries: blowBars,
    regimeInfo: greenRegime,
  });
  assert.equal(blowRes.eligible, false);
  assert.match(blowRes.rejectReason, /Climax Blow-Off/);

  // Attention stock gets -8 penalty, not hard-rejected
  const cleanBars = dates.map((date, i) => {
    const base = 100 + i * 0.22;
    const isLast = i === dates.length - 1;
    const close = isLast ? base * 1.05 : base;
    return {
      date,
      open: Number((base * 0.995).toFixed(2)),
      high: Number((close * 1.005).toFixed(2)),
      low: Number((base * 0.985).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: (isLast ? 4400 : 2000) * 1000,
    };
  });
  const normalRes = Mod.evaluateStrongMomentumV21({
    quote: { code: '2383', name: '正常股', market: 'TWSE', close: cleanBars.at(-1).close, volume: cleanBars.at(-1).volume },
    dailySeries: cleanBars,
    regimeInfo: greenRegime,
    chipEntry: { f1: 600, t1: 250, tot1: 850, st: [2, 2, 1, 2] },
    sectorStrongCount: 4,
  });
  const attnRes = Mod.evaluateStrongMomentumV21({
    quote: { code: '2383', name: '注意股', market: 'TWSE', close: cleanBars.at(-1).close, volume: cleanBars.at(-1).volume },
    dailySeries: cleanBars,
    regimeInfo: greenRegime,
    chipEntry: { f1: 600, t1: 250, tot1: 850, st: [2, 2, 1, 2] },
    sectorStrongCount: 4,
    isAttention: true,
  });
  assert.equal(attnRes.eligible, true);
  assert.equal(normalRes.score - attnRes.score, 8);
  assert.equal(attnRes.breakdown.penalty, -8);
});
