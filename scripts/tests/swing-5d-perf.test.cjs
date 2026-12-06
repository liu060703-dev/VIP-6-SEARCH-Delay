'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Perf = require('../build-swing-5d-perf.cjs');
const SwingPerfUI = require('../../swing-5d-perf-ui.js');

const ROOT = path.resolve(__dirname, '../..');

test('computeForward5dMetrics calculates exact 5-day max gain, close return, drawdown, and hit flags', () => {
  const series = [
    { date: '2026-11-16', open: 98, high: 101, low: 97, close: 100, volume: 1000000 },
    { date: '2026-11-17', open: 100, high: 102, low: 99, close: 101, volume: 1000000 },
    { date: '2026-11-18', open: 101, high: 106, low: 100.5, close: 105, volume: 1200000 },
    { date: '2026-11-19', open: 105, high: 105.5, low: 98, close: 99, volume: 1100000 },
    { date: '2026-11-20', open: 99, high: 103, low: 98.5, close: 102, volume: 900000 },
    { date: '2026-11-23', open: 102, high: 104, low: 101, close: 103, volume: 950000 },
    { date: '2026-11-24', open: 103, high: 120, low: 102, close: 118, volume: 2000000 }, // Day 6 must NOT be included!
  ];

  // Full 5-day settled cohort (T = 2026-11-16 -> T+1..T+5 = 11-17..11-23)
  const m5 = Perf.computeForward5dMetrics(series, '2026-11-16', null, 5);
  assert.equal(m5.entryClose, 100);
  assert.equal(m5.daysTracked, 5);
  assert.equal(m5.settled, true);
  assert.equal(m5.latestDate, '2026-11-23');
  assert.equal(m5.latestClose, 103);
  assert.equal(m5.close5dPct, 3);
  assert.equal(m5.maxGain5dPct, 6); // high=106 on Day 2 (2026-11-18), NOT 120 on Day 6!
  assert.equal(m5.maxLoss5dPct, -2); // low=98 on Day 3
  assert.equal(m5.bestDayOffset, 2);
  assert.equal(m5.hitClose, true);
  assert.equal(m5.hitPeak5, true);

  // In-progress cohort (T = 2026-11-20 -> only 2 forward days available)
  const m2 = Perf.computeForward5dMetrics(series, '2026-11-20', null, 5);
  assert.equal(m2.daysTracked, 2);
  assert.equal(m2.settled, false);
  assert.equal(m2.latestDate, '2026-11-24');

  // Latest-day pending cohort (T = 2026-11-24 -> 0 forward days)
  const m0 = Perf.computeForward5dMetrics(series, '2026-11-24', null, 5);
  assert.equal(m0.daysTracked, 0);
  assert.equal(m0.settled, false);
  assert.equal(m0.close5dPct, null);
});

test('summarizeStrategy5dPerf computes >=5% hit rate strictly on settled 5-day picks', () => {
  const picks = [
    { date: '2026-11-16', code: '1101', name: 'A', settled: true, daysTracked: 5, close5dPct: 4.0, maxGain5dPct: 8.0, maxLoss5dPct: -1.0, hitClose: true, hitPeak5: true, hitPeakPos: true },
    { date: '2026-11-16', code: '1102', name: 'B', settled: true, daysTracked: 5, close5dPct: -2.0, maxGain5dPct: 5.5, maxLoss5dPct: -4.0, hitClose: false, hitPeak5: true, hitPeakPos: true },
    { date: '2026-11-17', code: '1103', name: 'C', settled: true, daysTracked: 5, close5dPct: -5.0, maxGain5dPct: 1.0, maxLoss5dPct: -6.0, hitClose: false, hitPeak5: false, hitPeakPos: true },
    { date: '2026-11-17', code: '1104', name: 'D', settled: true, daysTracked: 5, close5dPct: 2.0, maxGain5dPct: 4.5, maxLoss5dPct: -1.0, hitClose: true, hitPeak5: false, hitPeakPos: true },
    // Incomplete tracking pick must NOT distort settled hit rates
    { date: '2026-12-03', code: '2330', name: 'T', settled: false, daysTracked: 1, close5dPct: 9.0, maxGain5dPct: 9.5, maxLoss5dPct: 0.0, hitClose: true, hitPeak5: true, hitPeakPos: true },
  ];

  const s = Perf.summarizeStrategy5dPerf(picks);
  assert.equal(s.settledCount, 4);
  assert.equal(s.trackingCount, 1);
  assert.equal(s.closeWinRate, 50); // 2 of 4
  assert.equal(s.peak5HitRate, 50); // 2 of 4 (>=5%)
  assert.equal(s.avgClose5dPct, -0.25);
  assert.equal(s.avgMaxGain5dPct, 4.75);
  assert.equal(s.bestPick.code, '1101');
});

test('generated swing-5d-perf.json covers only the 4 swing strategies (excluding daytrade) and UI is wired cleanly', () => {
  const dataPath = path.join(ROOT, 'data/market/swing-5d-perf.json');
  assert.ok(fs.existsSync(dataPath), 'data/market/swing-5d-perf.json must exist');
  const doc = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

  assert.equal(doc.schema, Perf.SCHEMA);
  assert.equal(doc.horizonDays, 5);
  assert.equal(doc.peakHitThresholdPct, 5);
  assert.deepEqual(Object.keys(doc.strategies).sort(), ['aiScreener', 'macdPlus', 'momentum', 'strong']);
  assert.ok(!('daytradeLong' in doc.strategies), 'daytradeLong must be excluded');
  assert.ok(!('daytradeShort' in doc.strategies), 'daytradeShort must be excluded');
  assert.ok(doc.overall.settledCount > 0, 'must have settled 5-day samples');
  for (const key of ['momentum', 'strong', 'macdPlus', 'aiScreener']) {
    const st = doc.strategies[key];
    assert.ok(Array.isArray(st.byDate) && st.byDate.length >= 15, `${key} should have >=15 daily cohorts`);
    assert.ok(st.summary.settledCount > 0, `${key} should have settled 5-day samples`);
  }

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('./swing-5d-perf-ui.js?v=9.7.0'));
  assert.ok(html.includes('id="swingPerfShortcut"') && html.includes('id="swingPerfApp"'));
  assert.ok(html.includes('id="swingStrategySubtabsV97"'), 'unified 波段策略 sub-tab bar required');
  const walkerExemptions = html.match(/#rtNotifyToastV95,\.swing-5d-perf-card,#swingPerfShortcut,#swingStrategySubtabsV97/g) || [];
  assert.equal(walkerExemptions.length, 3, 'all 3 plain-language walkers must exempt .swing-5d-perf-card, #swingPerfShortcut, and #swingStrategySubtabsV97');

  const uiJs = fs.readFileSync(path.join(ROOT, 'swing-5d-perf-ui.js'), 'utf8');
  assert.ok(uiJs.includes("getElementById('swingPerfApp')"), 'must mount into standalone #swingPerfApp tab');
  assert.ok(uiJs.includes('data-s5d-select-strat'), 'must support in-tab strategy switching');
  assert.ok(!uiJs.includes('dayTradeResult'), 'swing 5d tracker must never mount into dayTradeResult');

  const navJs = fs.readFileSync(path.join(ROOT, 'ui-polish-v85.js'), 'utf8');
  assert.ok(navJs.includes("label:'🎯 波段策略'") && navJs.includes("filters:['momentum','strong','macdplus','aiscreener']"), 'desktop nav must merge the 4 swing strategies into 波段策略');
  assert.ok(navJs.includes("filter:'swingperf'"), 'desktop nav must include standalone 5日績效 tab');
  const vpJs = fs.readFileSync(path.join(ROOT, 'viewport-mode-v90.js'), 'utf8');
  assert.ok(vpJs.includes('data-msheet-filter="momentum"') && vpJs.includes('data-msheet-filter="strong"') && vpJs.includes('data-msheet-filter="macdplus"') && vpJs.includes('data-msheet-filter="aiscreener"'), 'mobile strategy sheet must keep the 4 swing strategies independent');
  assert.ok(vpJs.includes('data-msheet-filter="swingperf"'), 'mobile strategy sheet must include standalone 5日績效 entry');
  const css = fs.readFileSync(path.join(ROOT, 'ux-enhance-v1.css'), 'utf8');
  assert.ok(css.includes('grid-auto-flow: column !important') && css.includes('grid-auto-columns: minmax(0, 1fr) !important'), 'desktop top nav must auto-distribute equal-width columns flush to both edges');
  const wsJs = fs.readFileSync(path.join(ROOT, 'research-v83/workspace-v831.js'), 'utf8');
  assert.ok(wsJs.includes("key:'swingperf'") && wsJs.includes('getLastSwingFilter'), 'workspace-v831 must register swingperf filter and remember last swing sub-tab');

  // Verify daily automatic sync wiring across workflow, hub, and scan cache
  const cfYml = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy-cloudflare.yml'), 'utf8');
  assert.ok(cfYml.includes('data/market/swing-5d-perf.json') && cfYml.includes('swing-5d-perf-ui.js'));
  const hubJs = fs.readFileSync(path.join(ROOT, 'postclose-shared-hub-v1.js'), 'utf8');
  assert.ok(hubJs.includes('ShitouSwing5dPerfUI?.syncWithLiveData'));
  const cacheJs = fs.readFileSync(path.join(ROOT, 'scan-result-cache-v1.js'), 'utf8');
  assert.ok(cacheJs.includes('shitou:strategy-scan-updated'));
});

test('reconcileLiveData automatically advances tracking picks and ingests new daily strategy picks on a newer trade date', () => {
  const baseData = {
    schema: Perf.SCHEMA,
    asOfDate: '2026-12-04',
    horizonDays: 5,
    peakHitThresholdPct: 5,
    evaluatedDates: ['2026-12-04', '2026-11-30'],
    strategies: {
      momentum: {
        key: 'momentum',
        byDate: [
          {
            date: '2026-12-04',
            source: 'live',
            daysTracked: 0,
            settled: false,
            pickCount: 1,
            picks: [
              { date: '2026-12-04', code: '2474', name: '可成', entryClose: 200, daysTracked: 0, settled: false, latestDate: null, latestClose: null, close5dPct: null, maxGain5dPct: null, maxLoss5dPct: null, bestDayOffset: null, hitClose: null, hitPeak5: null, hitPeakPos: null },
            ],
          },
          {
            date: '2026-11-30',
            source: 'pit_replay',
            daysTracked: 4,
            settled: false,
            pickCount: 1,
            picks: [
              { date: '2026-11-30', code: '2330', name: '台積電', entryClose: 1000, daysTracked: 4, settled: false, latestDate: '2026-12-04', latestClose: 1030, close5dPct: 3, maxGain5dPct: 4, maxLoss5dPct: -1, bestDayOffset: 3, hitClose: true, hitPeak5: false, hitPeakPos: true },
            ],
          },
        ],
      },
      strong: { key: 'strong', byDate: [] },
      macdPlus: { key: 'macdPlus', byDate: [] },
      aiScreener: { key: 'aiScreener', byDate: [] },
    },
  };

  // Next trading day 2026-12-07 arrives via latest.json + new strategy scan
  const updated = SwingPerfUI.reconcileLiveData(baseData, {
    latestDoc: {
      tradeDateIso: '2026-12-07',
      rows: [
        { code: '2474', open: 202, high: 212, low: 201, close: 210 }, // +6% max, +5% close -> hitPeak5!
        { code: '2330', open: 1035, high: 1060, low: 1025, close: 1055 }, // Day 5 -> settles with +6% max -> hitPeak5!
      ],
    },
    scanUpdates: {
      momentum: {
        dateIso: '2026-12-07',
        picks: [{ date: '2026-12-07', code: '2454', name: '聯發科', entryClose: 1400, daysTracked: 0, settled: false }],
      },
    },
  });

  assert.equal(updated.asOfDate, '2026-12-07');
  assert.equal(updated.liveReconciled, true);
  const momCohorts = updated.strategies.momentum.byDate;
  assert.equal(momCohorts[0].date, '2026-12-07');
  assert.equal(momCohorts[0].picks[0].code, '2454');

  // 2026-12-04 cohort advanced from 0/5 -> 1/5 and hit >=5%
  const c1204 = momCohorts.find((c) => c.date === '2026-12-04');
  assert.equal(c1204.daysTracked, 1);
  assert.equal(c1204.picks[0].maxGain5dPct, 6);
  assert.equal(c1204.picks[0].close5dPct, 5);
  assert.equal(c1204.picks[0].hitPeak5, true);

  // 2026-11-30 cohort advanced from 4/5 -> 5/5 SETTLED and flipped from <5% to >=5% hit!
  const c1130 = momCohorts.find((c) => c.date === '2026-11-30');
  assert.equal(c1130.daysTracked, 5);
  assert.equal(c1130.settled, true);
  assert.equal(c1130.picks[0].maxGain5dPct, 6);
  assert.equal(c1130.picks[0].bestDayOffset, 5);
  assert.equal(c1130.picks[0].hitPeak5, true);
  assert.equal(updated.strategies.momentum.summary.settledCount, 1);
  assert.equal(updated.strategies.momentum.summary.peak5HitRate, 100);
});
