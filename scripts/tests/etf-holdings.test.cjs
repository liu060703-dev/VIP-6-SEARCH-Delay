'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const ETF_PATH = path.join(ROOT, 'data/etf/holdings-latest.json');

test('data/etf/holdings-latest.json contains real official ETF daily holdings and 4-action diffs', () => {
  assert.ok(fs.existsSync(ETF_PATH), 'holdings-latest.json must exist');
  const doc = JSON.parse(fs.readFileSync(ETF_PATH, 'utf8'));

  assert.equal(doc.schemaVersion, 'ETF_HOLDINGS_V1');
  assert.match(String(doc.tradeDate || ''), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(String(doc.prevDate || ''), /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(doc.tradeDate, doc.prevDate, 'tradeDate and prevDate must be distinct trading days');

  assert.ok(Array.isArray(doc.etfs) && doc.etfs.length >= 15, `expected >= 15 ETFs, got ${doc.etfs?.length}`);
  assert.ok(doc.summary.activeCount >= 5, 'must cover active Taiwan ETFs');
  assert.ok(doc.summary.passiveCount >= 10, 'must cover passive Taiwan ETFs');
  assert.ok(doc.summary.diffReadyCount >= 15, 'ETFs must have two-day diffs ready');

  const codes = new Set(doc.etfs.map((e) => e.code));
  for (const mustHave of ['0050', '0056', '00919', '00929', '00982A', '00991A', '00980A']) {
    assert.ok(codes.has(mustHave), `major ETF ${mustHave} must be present`);
  }

  for (const e of doc.etfs) {
    assert.ok(e.code && e.name && e.issuer);
    assert.ok(e.category === 'active' || e.category === 'passive');
    assert.ok(e.totalHoldings > 0, `${e.code} must have holdings`);
    assert.ok(e.changes && Array.isArray(e.changes.new) && Array.isArray(e.changes.add) && Array.isArray(e.changes.reduce) && Array.isArray(e.changes.exit));
    for (const r of e.changes.new) {
      assert.equal(r.prevLots, 0, `${e.code} new buy ${r.code} must have prevLots === 0`);
      assert.ok(r.currLots > 0 && r.deltaLots > 0);
    }
    for (const r of e.changes.exit) {
      assert.equal(r.currLots, 0, `${e.code} exit ${r.code} must have currLots === 0`);
      assert.ok(r.prevLots > 0 && r.deltaLots < 0);
    }
    for (const r of e.changes.add) {
      assert.ok(r.prevLots > 0 && r.currLots > r.prevLots && r.deltaLots > 0);
    }
    for (const r of e.changes.reduce) {
      assert.ok(r.prevLots > 0 && r.currLots > 0 && r.currLots < r.prevLots && r.deltaLots < 0);
    }
  }

  assert.ok(doc.crossEtf && Array.isArray(doc.crossEtf.newBuys) && Array.isArray(doc.crossEtf.exits));
  assert.ok(Array.isArray(doc.crossEtf.topAdds) && Array.isArray(doc.crossEtf.topReduces));
});

test('ETF持股 tab is wired right after 籌碼板塊 with dropdown selector and mobile popup sheet', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const polish = fs.readFileSync(path.join(ROOT, 'ui-polish-v85.js'), 'utf8');
  const ws = fs.readFileSync(path.join(ROOT, 'research-v83/workspace-v831.js'), 'utf8');
  const etfUi = fs.readFileSync(path.join(ROOT, 'etf-holdings-ui-v1.js'), 'utf8');
  const vp = fs.readFileSync(path.join(ROOT, 'viewport-mode-v90.js'), 'utf8');

  assert.ok(html.includes('id="etfHoldingsShortcut"'));
  assert.ok(html.includes('id="etfHoldingsApp"'));
  assert.ok(html.includes('./etf-holdings-ui-v1.js'));
  assert.equal((html.match(/#mobileChipsSheetV90/g) || []).length, 3, 'all 3 DOM walkers must skip mobileChipsSheetV90');

  const chipsIdx = polish.indexOf("label:'💰 籌碼板塊'");
  const etfIdx = polish.indexOf("label:'🏦 ETF持股'");
  const momIdx = polish.indexOf("label:'🚀 主升段'");
  assert.ok(chipsIdx > 0 && etfIdx > chipsIdx && momIdx > etfIdx, 'ETF持股 must be directly to the right of 籌碼板塊');

  assert.ok(ws.includes("{key:'etf',label:'ETF持股'}"));
  assert.ok(etfUi.includes('id="etfSelectDropdown"'), 'ETF selector must be a dropdown');
  assert.ok(!etfUi.includes('etf-pill-rail'), 'legacy multi-row ETF pill rail must be replaced by dropdown');
  assert.ok(vp.includes("chipsSheet.id = 'mobileChipsSheetV90'"), 'mobile chips/ETF popup sheet must exist');
});
