'use strict';
// Builds data/market/telegram-strategies.json using the EXACT website scan engines:
// 1. Momentum (主動式主升): buildMomentumPoolV377737 + momentumCandidateV3768 + momentumLaunchCompareV37617
// 2. DayTrade (明日當沖):   buildDayTradePhase1PoolV1 + dayTradeCandidateV1 + applyDayTradeActionGateV40 + dayTradeCompareV1
// 3. Strong   (強勢飆股):   ShitouStrongStockFilterV47.evaluate + ShitouScanPolicy5328.classify
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const Contract = require('../worker-data-contract-v1.js');
const MacdPlus = require('../macd-plus-filter-v1.js');
const MainUptrendV21 = require('../main-uptrend-v21-engine.js');
const StrongMomentumV21 = require('../strong-momentum-v21-engine.js');
const DayTradeV2 = require('../daytrade-v2-engine.js');
const AiScreenerV2 = require('../ai-screener-v2-engine.js');

function loadWebsiteEvaluators() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const noop = () => {};
  const makeEl = () => ({
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: noop,
    append: noop,
    replaceChildren: noop,
    insertAdjacentHTML: noop,
    closest: () => null,
    focus: noop,
    remove: noop,
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    children: [],
    childNodes: [],
  });
  const doc = {
    readyState: 'complete',
    baseURI: 'http://127.0.0.1/',
    documentElement: makeEl(),
    head: makeEl(),
    body: makeEl(),
    getElementById: () => makeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => makeEl(),
    createTextNode: () => makeEl(),
    createDocumentFragment: () => makeEl(),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener: noop,
    removeEventListener: noop,
  };
  const ctx = {
    console: { log: noop, warn: noop, error: noop, info: noop },
    Math, Date, Intl, JSON, Number, String, Boolean, Array, Object, Map, Set, WeakMap, WeakSet,
    RegExp, Error, TypeError, Promise, URL, URLSearchParams, parseInt, parseFloat, isNaN, isFinite,
    encodeURIComponent, decodeURIComponent, structuredClone,
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: noop,
    document: doc,
    navigator: { userAgent: 'node' },
    location: { href: 'http://127.0.0.1/', search: '', pathname: '/', origin: 'http://127.0.0.1' },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: noop,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    fetch: async () => ({ ok: false, status: 500, text: async () => '', json: async () => ({}) }),
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);

  const tagRx = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  let idx = 0;
  while ((m = tagRx.exec(html))) {
    const attrs = m[1];
    const body = m[2];
    const srcM = attrs.match(/\bsrc=["']([^"'?]+)/i);
    if (srcM) {
      const file = srcM[1].replace(/^\.\//, '');
      if (
        /ui-polish|ux-enhance|workspace-v831|market\.js|market-simple-report|kronos-future-report|elliott-wave-report|filter-unified|kronos-data|research-integration|daytrade-v2-|scan-result-cache|sentiment-risk-ui|etf-holdings-ui|chips-sector-ui|viewport-mode-v90|ai-screener-v2-/i.test(
          file
        )
      ) {
        continue;
      }
      const full = path.join(ROOT, file);
      if (fs.existsSync(full)) {
        try {
          vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: file });
        } catch (_) {}
      }
    } else if (body.trim()) {
      try {
        vm.runInContext(body, ctx, { filename: `index-inline-${idx++}.js` });
      } catch (_) {}
    }
  }
  return ctx;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const round2 = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);

async function build() {
  const SW = await import(pathToFileURL(path.join(ROOT, 'stock-worker.mjs')).href);
  const ctx = loadWebsiteEvaluators();

  const latest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market/latest.json'), 'utf8'));
  const excl = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market/scan-exclusions.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/research/manifest.json'), 'utf8'));
  const tradeDate = latest.tradeDateIso;
  if (!tradeDate || manifest.date !== tradeDate) {
    throw new Error(`Market snapshot (${tradeDate}) and research manifest (${manifest.date}) dates do not match`);
  }

  const fullSet = new Set([...(excl.twseCodes || []), ...(excl.tpexCodes || [])]);
  const specSet = new Set([...(excl.specialCodes || [])]);
  const map = new Map();
  const sectorMap = new Map();
  for (const q of latest.rows || []) {
    const code = String(q.code);
    const q2 = {
      ...q,
      fullDelivery: fullSet.has(code),
      fullDeliveryDate: excl.date,
      isSpecialProduct: q.isSpecialProduct === true || specSet.has(code),
    };
    map.set(code, q2);
    sectorMap.set(code, {
      industryCode: q.industryCode,
      industryName: q.industryName || q.industry,
      industry: q.industry,
    });
  }

  const bundle = {
    map,
    sectorMap,
    snapshotRows: latest.rows.length,
    meta: {
      targetTradeDate: tradeDate,
      completedTradeDate: tradeDate,
      expectedTradeDate: tradeDate,
      twseQuoteDate: tradeDate,
      tpexQuoteDate: tradeDate,
      snapshotTimelinessReady: true,
      exclusionCoverageReady: true,
      exclusionDate: excl.date,
      marketCoverageReady: true,
      industryCoverageReady: true,
      quoteSourcesReady: { twse: true, tpex: true },
      total: latest.rows.length,
      rawSnapshotRows: latest.rows.length,
      snapshotRows: latest.rows.length,
      snapshotContentSha256: latest.contentSha256,
    },
  };
  ctx.ShitouSelectionDataV2.bind(bundle);

  const srcCache = new Map();
  function readResearch(code) {
    if (srcCache.has(code)) return srcCache.get(code);
    const entry = manifest.stocks?.[code];
    if (!entry?.ready) return null;
    const src = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/research', entry.path), 'utf8'));
    srcCache.set(code, src);
    return src;
  }

  function buildReport(code, q, scanMode) {
    const src = readResearch(code);
    const rows = src?.dailySeries || [];
    if (rows.length < 30) return null;
    const last = rows.at(-1);
    const rsiSeries = SW.calculateRSISeries(rows.map((r) => r.close), 5);
    const dailyRsi5 = rsiSeries.length ? Number(rsiSeries.at(-1).toFixed(2)) : null;
    const fib = SW.analyzeFibonacciNPatternScanLiteV29130(rows, last.close);
    const volume = SW.analyzeVolumeContextScanLiteV29130(rows, fib);
    const structure = SW.analyzeStructureQualityScanLiteV29130(rows, fib, volume);
    const evidence = Contract.unitEvidence(['GITHUB_VERIFIED_OFFICIAL_DAILY_ARCHIVE']);
    const raw = {
      ...src,
      stock: code,
      code,
      name: q.name,
      market: q.market,
      close: last.close,
      closeDate: last.date,
      completed: true,
      isComplete: true,
      dailyRsi5,
      dailyRsi: dailyRsi5,
      fib,
      volume,
      structure,
      scanMode,
      dailySeries: rows,
      dailySeriesMeta: {
        schema: 'daily-ohlcv-v1',
        mode: scanMode,
        onlyCompletedBars: true,
        source: 'GitHub Verified Official Daily Archive',
        volumeUnit: 'shares',
        volumeUnitSource: evidence,
      },
      monthlyStatus: 'UNAVAILABLE',
      monthlyPass: false,
    };
    const sealed = Contract.seal(raw, { evidence, snapshotVerified: true });
    try {
      ctx.ShitouSelectionDataV2.remember(sealed, code);
    } catch (_) {
      return null;
    }
    return sealed;
  }

  // 1. Momentum (主升段 v2.1 平衡版：三軌分流 + 100分評分卡 + 停損呼吸帶)
  const chipsPathEarly = path.join(ROOT, 'data/chips/stocks-latest.json');
  const taiexPathEarly = path.join(ROOT, 'data/index/TAIEX.json');
  const chipsDocEarly = fs.existsSync(chipsPathEarly) ? JSON.parse(fs.readFileSync(chipsPathEarly, 'utf8')) : { stocks: {} };
  const taiexDocEarly = fs.existsSync(taiexPathEarly) ? JSON.parse(fs.readFileSync(taiexPathEarly, 'utf8')) : null;
  const uptrendRegime = MainUptrendV21.detectRegimeFromTaiex(
    taiexDocEarly?.dailySeries || taiexDocEarly?.bars || taiexDocEarly?.data || []
  );
  const sectorStrongMap = new Map();
  for (const [, q] of map) {
    const ind = String(q?.industryName || q?.industry || chipsDocEarly.stocks?.[q?.code]?.ind || '').trim();
    if (ind && num(q.pct) >= 1.5) sectorStrongMap.set(ind, (sectorStrongMap.get(ind) || 0) + 1);
  }
  const momRawHits = [];
  let momScanned = 0;
  for (const [code, q] of map) {
    const pre = MainUptrendV21.checkPreFilterV21(q);
    if (!pre.pass) continue;
    const src = readResearch(code);
    if (!src) continue;
    momScanned++;
    const chipEntry = chipsDocEarly.stocks?.[code] || null;
    const ind = String(q?.industryName || q?.industry || chipEntry?.ind || '').trim();
    const res = MainUptrendV21.evaluateStockV21({
      quote: q,
      dailySeries: src.dailySeries || [],
      regimeInfo: uptrendRegime,
      chipEntry,
      sectorStrongCount: ind ? Math.max(1, sectorStrongMap.get(ind) || 1) : 1,
    });
    if (res.eligible) {
      momRawHits.push(res);
    }
  }
  const momRanked = MainUptrendV21.rankMainUptrendV21(momRawHits, 15);
  const momHits = momRanked.all.map((res) => ({
    raw: res,
    code: res.code,
    name: res.name,
    market: res.market,
    industry: res.industry || '',
    grade: res.grade,
    score: round2(res.score),
    scoreMax: 100,
    stage: res.trackLabel || '',
    actionTag: res.actionTag || 'BUY',
    close: round2(res.close),
    pct: round2(res.pct),
    tradeValue: Math.round((res.turnoverMa5Million || 0) * 1e6),
    trigger: round2(res.metrics?.triggerPrice),
    stopLoss: round2(res.metrics?.stopLoss),
    rrRatio: round2(res.metrics?.rrRatio),
  }));
  const momPool = { deep: { length: momScanned } };

  // 2. DayTrade Long V5 (共同母池硬門檻 + L1 強勢突破續航 / L2 強勢縮量回測)
  const capPathDt = path.join(ROOT, 'data/market/company-capital.json');
  const capDocDt = fs.existsSync(capPathDt) ? JSON.parse(fs.readFileSync(capPathDt, 'utf8')) : { companies: {} };
  const rankedByTvDt = [...map.entries()]
    .filter(([code]) => /^[1-9]\d{3}$/.test(code) && !code.startsWith('91'))
    .map(([code, q]) => ({ code, tv: num(q.tradeValue) || num(q.close) * num(q.volume) }))
    .sort((a, b) => b.tv - a.tv);
  const tvRankMapDt = new Map();
  rankedByTvDt.forEach((x, idx) => tvRankMapDt.set(x.code, idx + 1));

  const dtSectorStrongMap = new Map();
  for (const [code, q] of map) {
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    const ind = String(q?.industryName || q?.industry || chipsDocEarly.stocks?.[code]?.ind || '').trim();
    const tv = num(q.tradeValue) || num(q.close) * num(q.volume);
    if (ind && num(q.pct) >= 1.5 && tv >= 5e7) {
      dtSectorStrongMap.set(ind, (dtSectorStrongMap.get(ind) || 0) + 1);
    }
  }

  const dtHitsV5 = [];
  let dtScannedV5 = 0;
  for (const [code, q] of map) {
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) continue;
    const closePx = num(q.close);
    const lots = num(q.volume) / 1000;
    const tv = num(q.tradeValue) || closePx * num(q.volume);
    const tvRank = tvRankMapDt.get(code) || 9999;
    if (closePx < 20) continue;
    if (lots < (closePx >= 100 ? 1000 : 3000)) continue;
    if (tv < 5e8 && tvRank > 100) continue;
    const src = readResearch(code);
    if (!src) continue;
    dtScannedV5++;
    const chipEntry = chipsDocEarly.stocks?.[code] || null;
    const ind = String(q?.industryName || q?.industry || chipEntry?.ind || '').trim();
    const res = DayTradeV2.evaluateDaytradeLongV5({
      quote: q,
      dailySeries: src.dailySeries || [],
      chipEntry,
      capitalEntry: capDocDt.companies?.[code] || null,
      turnoverRank: tvRank,
      sectorStrongCount: dtSectorStrongMap.get(ind) || 1,
      isDisposition: Boolean(q?.fullDelivery || q?.disposition),
      isFullCash: Boolean(q?.fullDelivery),
    });
    if (res.eligible) {
      dtHitsV5.push({
        code,
        name: q.name,
        market: q.market,
        industry: ind || '',
        close: round2(q.close),
        pct: round2(q.pct),
        tradeValue: num(q.tradeValue),
        evalResult: res,
      });
    }
  }
  const dtConverged = DayTradeV2.convergeDaytradeCoreV5(dtHitsV5, 'long', 3);
  const dtFormal = dtConverged.core.map((item, idx) => ({
    code: item.code,
    name: item.name,
    market: item.market,
    industry: item.industry || '',
    grade: item.evalResult.gradeChar,
    score: round2(item.evalResult.final_score),
    setup: item.evalResult.modelLabel || '',
    gateLabel: item.evalResult.tags.join('｜'),
    earlyWatchOnly: false,
    displayRank: idx + 1,
    close: item.close,
    pct: item.pct,
    tradeValue: item.tradeValue,
    trigger: round2(item.evalResult.premarket_key_levels?.['1_prev_high'] || item.close),
    support: round2(item.evalResult.premarket_key_levels?.ref_stop_price_from_close),
  }));
  const dtEarly = [];
  const dtPool = { deep: { length: dtScannedV5 } };

  // 3. Strong Stock (強勢飆股 v2.1 平衡版：S_BUY / S_FLAG / S_WAIT)
  const strongRegime = StrongMomentumV21.detectRegimeFromTaiex(
    taiexDocEarly?.dailySeries || taiexDocEarly?.bars || taiexDocEarly?.data || []
  );
  const strongSectorMap = new Map();
  for (const [, q] of map) {
    const ind = String(q?.industryName || q?.industry || chipsDocEarly.stocks?.[q?.code]?.ind || '').trim();
    if (ind && num(q.pct) >= 2.0) strongSectorMap.set(ind, (strongSectorMap.get(ind) || 0) + 1);
  }
  const strongRawHits = [];
  let strongScanned = 0;
  for (const [code, q] of map) {
    const pre = StrongMomentumV21.checkPreFilterV21(q);
    if (!pre.pass) continue;
    const src = readResearch(code);
    if (!src) continue;
    strongScanned++;
    const chipEntry = chipsDocEarly.stocks?.[code] || null;
    const ind = String(q?.industryName || q?.industry || chipEntry?.ind || '').trim();
    const res = StrongMomentumV21.evaluateStrongMomentumV21({
      quote: q,
      dailySeries: src.dailySeries || [],
      regimeInfo: strongRegime,
      chipEntry,
      sectorStrongCount: ind ? Math.max(1, strongSectorMap.get(ind) || 1) : 1,
    });
    if (res.eligible) {
      strongRawHits.push(res);
    }
  }
  const strongRanked = StrongMomentumV21.rankStrongMomentumV21(strongRawHits, 15);
  const strongHits = strongRanked.all.map((res) => ({
    code: res.code,
    name: res.name,
    market: res.market,
    industry: res.industry || '',
    grade: res.grade,
    score: round2(res.score),
    executionQuality: round2(res.metrics?.rrRatio),
    phase: `${res.track}｜${res.trackName}`,
    actionTag: res.actionTag,
    close: round2(res.close),
    pct: round2(res.pct),
    tradeValue: Math.round(res.turnoverMa5 || 0),
    trigger: round2(res.metrics?.triggerPrice),
    support: round2(res.metrics?.stopLoss),
    partialTakeProfit: round2(res.metrics?.partialTakeProfitPrice),
  }));

  // 4. MACD+ v2 (strategy_macd_plus.py：近3日金叉或零軸二次翻紅 + 量 1,000~25,000 張 + 股本 ≤ 80 億)
  const capPath = path.join(ROOT, 'data/market/company-capital.json');
  const chipsPath = path.join(ROOT, 'data/chips/stocks-latest.json');
  const taiexPath = path.join(ROOT, 'data/index/TAIEX.json');
  const capDoc = fs.existsSync(capPath) ? JSON.parse(fs.readFileSync(capPath, 'utf8')) : { companies: {} };
  const chipsDoc = fs.existsSync(chipsPath) ? JSON.parse(fs.readFileSync(chipsPath, 'utf8')) : { stocks: {} };
  const taiexDoc = fs.existsSync(taiexPath) ? JSON.parse(fs.readFileSync(taiexPath, 'utf8')) : null;
  const macdRegime = MacdPlus.detectMacdPlusRegime(taiexDoc?.dailySeries || taiexDoc?.bars || taiexDoc?.data || []);
  const macdPlusRaw = [];
  const macdRejectCounts = {};
  let macdPreFiltered = 0;
  let macdDeepScanned = 0;
  for (const [code, q] of map) {
    const capEntry = capDoc.companies?.[code] || null;
    const pre = MacdPlus.checkPreFilterV2(q, capEntry);
    if (!pre.pass) {
      macdRejectCounts[pre.reason] = (macdRejectCounts[pre.reason] || 0) + 1;
      continue;
    }
    macdPreFiltered++;
    const src = readResearch(code);
    if (!src) {
      macdRejectCounts.MISSING_RESEARCH_HISTORY = (macdRejectCounts.MISSING_RESEARCH_HISTORY || 0) + 1;
      continue;
    }
    macdDeepScanned++;
    const res = MacdPlus.evaluateMacdPlusV2({
      quote: q,
      capital: capEntry,
      dailySeries: src.dailySeries || [],
      chipEntry: chipsDoc.stocks?.[code] || null,
      regime: macdRegime,
    });
    if (res.eligible) {
      macdPlusRaw.push(res);
    } else {
      macdRejectCounts[res.rejectReason] = (macdRejectCounts[res.rejectReason] || 0) + 1;
    }
  }
  const macdRanked = MacdPlus.rankMacdPlusV2(macdPlusRaw, 8);

  // 2B. DayTrade Short V5 (共同母池 + S1 隔日沖避雷針 / S2 帶量破線轉空 + HVN>=2x 收斂 Top 3)
  const dtSectorWeakMap = new Map();
  for (const [code, q] of map) {
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    const ind = String(q?.industryName || q?.industry || chipsDocEarly.stocks?.[code]?.ind || '').trim();
    const tv = num(q.tradeValue) || num(q.close) * num(q.volume);
    if (ind && num(q.pct) <= -1.5 && tv >= 5e7) {
      dtSectorWeakMap.set(ind, (dtSectorWeakMap.get(ind) || 0) + 1);
    }
  }
  const dtShortRaw = [];
  let dtShortScanned = 0;
  for (const [code, q] of map) {
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) continue;
    const closePx = num(q.close);
    const lots = num(q.volume) / 1000;
    const tv = num(q.tradeValue) || closePx * num(q.volume);
    const tvRank = tvRankMapDt.get(code) || 9999;
    if (closePx < 20) continue;
    if (lots < (closePx >= 100 ? 1000 : 3000)) continue;
    if (tv < 5e8 && tvRank > 100) continue;
    const src = readResearch(code);
    if (!src) continue;
    dtShortScanned++;
    const chipEntry = chipsDocEarly.stocks?.[code] || null;
    const ind = String(q?.industryName || q?.industry || chipEntry?.ind || '').trim();
    const res = DayTradeV2.evaluateDaytradeShortV5({
      quote: q,
      dailySeries: src.dailySeries || [],
      chipEntry,
      capitalEntry: capDocDt.companies?.[code] || null,
      turnoverRank: tvRank,
      sectorWeakCount: dtSectorWeakMap.get(ind) || 1,
      isDisposition: Boolean(q?.fullDelivery || q?.disposition),
      isFullCash: Boolean(q?.fullDelivery),
    });
    if (res.eligible) {
      dtShortRaw.push({
        code,
        name: q.name,
        market: q.market,
        industry: ind || '',
        close: round2(q.close),
        pct: round2(q.pct),
        tradeValue: num(q.tradeValue),
        evalResult: res,
      });
    }
  }
  const dtShortConverged = DayTradeV2.convergeDaytradeCoreV5(dtShortRaw, 'short', 3);
  const dtShortCore = dtShortConverged.core.map((item, idx) => ({
    code: item.code,
    name: item.name,
    market: item.market,
    industry: item.industry || '',
    grade: item.evalResult.gradeChar,
    score: round2(item.evalResult.final_score),
    setup: item.evalResult.modelLabel || '',
    gateLabel: item.evalResult.tags.join('｜'),
    displayRank: idx + 1,
    close: item.close,
    pct: item.pct,
    tradeValue: item.tradeValue,
    trigger: round2(item.evalResult.premarket_short_key_levels?.['1_prev_low'] || item.close),
    support: round2(item.evalResult.premarket_short_key_levels?.ref_stop_price_from_close),
    hvnRr: item.convergence?.hvnRr ?? null,
  }));

  // 5. AI Screener v2 (雙軌蓄勢＋強勢初動 + 燈號配額 Top 8)
  const AI_EXCLUDED_IND = new Set(['金融保險', '金融業', '生技醫療', '生技醫療業', '建材營造', '營建業']);
  const taiexBarsAi = taiexDocEarly?.dailySeries || taiexDocEarly?.bars || taiexDocEarly?.data || [];
  const taiexMapAi = new Map();
  for (const b of taiexBarsAi) {
    if (b?.date && Number(b.close) > 0) taiexMapAi.set(String(b.date), Number(b.close));
  }
  const aiRegime = AiScreenerV2.detectMarketRegime(taiexBarsAi);
  const aiQualified = [];
  let aiScanned = 0;
  for (const [code, q] of map) {
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) continue;
    if (q?.fullDelivery || q?.disposition) continue;
    const chip = chipsDocEarly.stocks?.[code] || null;
    const ind = String(q?.industryName || q?.industry || chip?.ind || '').trim();
    if (AI_EXCLUDED_IND.has(ind)) continue;
    const tv = num(q.tradeValue) || num(q.close) * num(q.volume);
    if (tv < 5e7) continue;
    const src = readResearch(code);
    if (!src) continue;
    aiScanned++;
    const meta = {
      ticker: code,
      name: String(q.name || chip?.n || code),
      market: String(q.market || 'TWSE'),
      sector: ind,
      isDisposition: Boolean(q?.fullDelivery || q?.disposition),
      sector_strong_count: strongSectorMap.get(ind) || 0,
      foreign_net_buy: Number(chip?.f1 || 0),
      trust_net_buy: Number(chip?.t1 || 0),
      inst_net_buy: Number(chip?.tot1 ?? ((chip?.f1 || 0) + (chip?.t1 || 0) + (chip?.d1 || 0))),
      trust_buy_streak: Math.max(0, Number(chip?.st?.[1] || 0)),
    };
    const r = AiScreenerV2.evaluateStock({
      rawBars: src.dailySeries || [],
      meta,
      taiexMap: taiexMapAi,
      regime: aiRegime,
      capital: 1000000,
      volumeInShares: true,
    });
    if (r?.eligible) aiQualified.push(r);
  }
  const aiTop = AiScreenerV2.selectWithQuota(aiQualified, aiRegime, 8);

  const output = {
    schema: 'shitou-telegram-strategies-v1',
    tradeDateIso: tradeDate,
    generatedAt: new Date().toISOString(),
    source: 'EXACT_WEBSITE_ENGINES_V9_3',
    universeTotal: latest.rows.length,
    regime: {
      regime: uptrendRegime.regime,
      label: uptrendRegime.label,
    },
    momentum: {
      scanned: momPool.deep.length,
      total: momHits.length,
      items: momHits.slice(0, 15).map(({ raw, ...rest }) => rest),
    },
    daytrade: {
      scanned: dtPool.deep.length,
      total: dtHitsV5.length,
      passedRr: dtConverged.allPassedRr.length,
      earlyWatchCount: dtEarly.length,
      items: dtFormal.slice(0, 15),
      earlyWatch: dtEarly.slice(0, 10),
    },
    daytradeShort: {
      scanned: dtShortScanned,
      total: dtShortRaw.length,
      passedRr: dtShortConverged.allPassedRr.length,
      items: dtShortCore,
    },
    strong: {
      scanned: strongScanned,
      total: strongHits.length,
      items: strongHits.slice(0, 15),
    },
    macdPlus: {
      scanned: macdDeepScanned,
      preFiltered: macdPreFiltered,
      total: macdRanked.all.length,
      rejectCounts: macdRejectCounts,
      items: macdRanked.top,
    },
    aiScreener: {
      scanned: aiScanned,
      total: aiQualified.length,
      regime: { regime: aiRegime.regime, label: aiRegime.label },
      items: aiTop,
    },
  };

  const outPath = path.join(ROOT, 'data/market/telegram-strategies.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n');
  console.log(
    JSON.stringify({
      tradeDateIso: output.tradeDateIso,
      momentum: output.momentum.items.slice(0, 5).map((x) => `${x.code} ${x.name} (${x.grade}/${x.score})`),
      daytradeLong: output.daytrade.items.map((x) => `${x.code} ${x.name} (${x.grade}/${x.score})`),
      daytradeShort: output.daytradeShort.items.map((x) => `${x.code} ${x.name} (${x.grade}/${x.score}｜${x.setup})`),
      strong: output.strong.items.slice(0, 5).map((x) => `${x.code} ${x.name} (${x.grade}/${x.score})`),
      macdPlus: output.macdPlus.items.slice(0, 5).map((x) => `${x.code} ${x.name} (${x.grade}/${x.totalScore})`),
      aiScreener: output.aiScreener.items.slice(0, 5).map((x) => `${x.code} ${x.name} (${x.grade}/${x.score}｜${x.sub_track})`),
    }, null, 2)
  );
  return output;
}

if (require.main === module) {
  build().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { build };
