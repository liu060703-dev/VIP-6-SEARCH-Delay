'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadChipsModule() {
  const rootDir = path.resolve(__dirname, '../..');
  const code = fs.readFileSync(path.join(rootDir, 'chips-sector-ui-v1.js'), 'utf8');
  const stubDoc = {
    readyState: 'complete',
    body: { dataset: {} },
    getElementById: () => null,
    addEventListener: () => {},
  };
  const sandbox = {
    document: stubDoc,
    MutationObserver: class {
      observe() {}
    },
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Date,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: 'chips-sector-ui-v1.js' });
  return sandbox.ShitouChipsUiV1;
}

test('selected-sector 1-month heatmap runs oldest(left) -> newest(right) with red inflow & green outflow', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const api = loadChipsModule();
  assert.equal(typeof api.buildSectorDailyHeatmapModel, 'function');
  assert.equal(typeof api.computeSectorHeatColor, 'function');

  const stocksDoc = JSON.parse(fs.readFileSync(path.join(rootDir, 'data/chips/stocks-latest.json'), 'utf8'));
  const sectorDoc = JSON.parse(fs.readFileSync(path.join(rootDir, 'data/chips/sector-flow.json'), 'utf8'));
  const targetName = '半導體設備與材料';
  const secMeta = sectorDoc.sectors.find((s) => s.name === targetName);
  assert.ok(secMeta, 'expected target sector in sector-flow.json');

  const model = api.buildSectorDailyHeatmapModel(stocksDoc, targetName, 'fine');
  assert.ok(model, 'expected non-null daily heatmap model');
  assert.equal(model.totalDays, stocksDoc.dates.length);
  assert.equal(model.firstDate, stocksDoc.dates[0].slice(5, 10), 'leftmost cell must be oldest date');
  assert.equal(model.lastDate, stocksDoc.dates[stocksDoc.dates.length - 1].slice(5, 10), 'rightmost cell must be newest date');
  assert.equal(model.days[model.days.length - 1].isLatest, true);
  assert.ok(Math.abs(model.days[model.days.length - 1].yi - secMeta.net1dYi) < 0.05, 'latest day should align with net1dYi');

  // Red dominates positive inflow days; green dominates negative outflow days
  const parseRgb = (s) => s.match(/\d+/g).map(Number);
  assert.ok(model.maxInflow && model.maxOutflow, 'expected both inflow and outflow days across 20 trading days');
  const [inR, inG] = parseRgb(model.maxInflow.color);
  const [outR, outG] = parseRgb(model.maxOutflow.color);
  assert.ok(inR > inG, `inflow day must be red-dominant, got ${model.maxInflow.color}`);
  assert.ok(outG > outR, `outflow day must be green-dominant, got ${model.maxOutflow.color}`);

  // Also works in official industry mode
  const officialModel = api.buildSectorDailyHeatmapModel(stocksDoc, '水泥工業', 'official');
  assert.ok(officialModel && officialModel.totalDays === stocksDoc.dates.length);

  const js = fs.readFileSync(path.join(rootDir, 'chips-sector-ui-v1.js'), 'utf8');
  assert.ok(js.includes('id="chipsSectorHeatmapV95"'));
  assert.ok(js.includes('最舊') && js.includes('最新'));

  const css = fs.readFileSync(path.join(rootDir, 'ux-enhance-v1.css'), 'utf8');
  assert.ok(css.includes('.chips-hm-box') && css.includes('.chips-hm-frame') && css.includes('.chips-hm-cell'));
});
