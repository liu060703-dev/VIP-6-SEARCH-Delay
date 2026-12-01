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

  // 1. Momentum (主動式主升)
  const momPool = ctx.buildMomentumPoolV377737(bundle, Infinity);
  const momHits = [];
  for (const item of momPool.deep) {
    const q = item.q;
    if (ctx.ShitouScanPolicy5328.classify(item.code, q, sectorMap.get(item.code), bundle.meta).excluded) continue;
    const report = buildReport(item.code, q, 'MOMENTUM_LITE');
    if (!report) continue;
    const c = ctx.momentumCandidateV3768(report);
    if (c?.eligible) {
      momHits.push({
        raw: c,
        code: item.code,
        name: q.name,
        market: q.market,
        industry: q.industry || '',
        grade: c.grade,
        score: num(c.score),
        scoreMax: num(c.scoreMax) || 10,
        stage: c.stage?.label || '',
        close: round2(q.close),
        pct: round2(q.pct),
        tradeValue: num(q.tradeValue),
        B: round2(c.B),
        C: round2(c.C),
        A: round2(c.A),
      });
    }
  }
  momHits.sort((a, b) => ctx.momentumLaunchCompareV37617(a.raw, b.raw));

  // 2. DayTrade (明日當沖)
  const dtPool = ctx.buildDayTradePhase1PoolV1(bundle, Infinity);
  const dtRawHits = [];
  for (const item of dtPool.deep) {
    const q = item.q;
    if (ctx.ShitouScanPolicy5328.classify(item.code, q, sectorMap.get(item.code), bundle.meta).excluded) continue;
    const report = buildReport(item.code, q, 'CORE');
    if (!report) continue;
    const c = ctx.dayTradeCandidateV1(report, q);
    if (c?.eligible) {
      if (typeof ctx.applyDayTradeActionGateV40 === 'function') ctx.applyDayTradeActionGateV40(c);
      dtRawHits.push({ c, q, code: item.code });
    }
  }
  dtRawHits.sort((a, b) => ctx.dayTradeCompareV1(a.c, b.c));
  if (typeof ctx.assignDayTradeDisplayRanksV40 === 'function') {
    ctx.assignDayTradeDisplayRanksV40(dtRawHits.map((x) => x.c));
  }
  const mapDt = ({ c, q, code }) => ({
    code,
    name: q.name,
    market: q.market,
    industry: q.industry || '',
    grade: c.grade,
    score: round2(c.score?.final),
    setup: c.setup?.label || '',
    gateLabel: c.actionGate?.label || '',
    earlyWatchOnly: c.earlyWatchOnly === true,
    displayRank: c.displayRankV40 ?? null,
    close: round2(q.close),
    pct: round2(q.pct),
    tradeValue: num(q.tradeValue),
    trigger: round2(c.levels?.trigger),
    support: round2(c.levels?.support?.value),
  });
  const dtFormal = dtRawHits.filter((x) => !x.c.earlyWatchOnly).map(mapDt);
  const dtEarly = dtRawHits.filter((x) => x.c.earlyWatchOnly).map(mapDt);

  // 3. Strong Stock (強勢飆股)
  const strongHits = [];
  let strongScanned = 0;
  for (const [code, q] of map) {
    if (ctx.ShitouScanPolicy5328.classify(code, q, sectorMap.get(code), bundle.meta).excluded) continue;
    const src = readResearch(code);
    if (!src) continue;
    strongScanned++;
    const r = ctx.ShitouStrongStockFilterV47.evaluate(src, tradeDate, q);
    if (r?.eligible) {
      strongHits.push({
        code,
        name: q.name,
        market: q.market,
        industry: q.industry || '',
        grade: r.status,
        score: round2(r.score),
        executionQuality: num(r.executionQuality),
        phase: r.phaseLabel || '',
        close: round2(q.close),
        pct: round2(q.pct),
        tradeValue: num(q.tradeValue),
        trigger: round2(r.trigger),
        support: round2(r.support),
      });
    }
  }
  const rankGrade = { S: 0, A: 1, B: 2 };
  strongHits.sort(
    (a, b) =>
      (rankGrade[a.grade] ?? 9) - (rankGrade[b.grade] ?? 9) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (b.executionQuality ?? 0) - (a.executionQuality ?? 0) ||
      (b.tradeValue ?? 0) - (a.tradeValue ?? 0) ||
      a.code.localeCompare(b.code)
  );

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

  const output = {
    schema: 'shitou-telegram-strategies-v1',
    tradeDateIso: tradeDate,
    generatedAt: new Date().toISOString(),
    source: 'EXACT_WEBSITE_ENGINES_V8_8',
    universeTotal: latest.rows.length,
    momentum: {
      scanned: momPool.deep.length,
      total: momHits.length,
      items: momHits.slice(0, 15).map(({ raw, ...rest }) => rest),
    },
    daytrade: {
      scanned: dtPool.deep.length,
      total: dtFormal.length,
      earlyWatchCount: dtEarly.length,
      items: dtFormal.slice(0, 15),
      earlyWatch: dtEarly.slice(0, 10),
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
  };

  const outPath = path.join(ROOT, 'data/market/telegram-strategies.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n');
  console.log(
    JSON.stringify({
      tradeDateIso: output.tradeDateIso,
      momentum: output.momentum.items.map((x) => `${x.code} ${x.name} (${x.grade}/${x.score})`),
      daytradeFormal: output.daytrade.items.map((x) => `${x.code} ${x.name} (${x.grade}/${x.score})`),
      daytradeEarly: output.daytrade.earlyWatch.map((x) => `${x.code} ${x.name} (${x.grade}/${x.score})`),
      strong: output.strong.items.map((x) => `${x.code} ${x.name} (${x.grade}/${x.score})`),
      macdPlus: output.macdPlus.items.map((x) => `${x.code} ${x.name} (${x.grade}/${x.totalScore}｜量${x.lots}張｜股本${x.paidInCapitalYi}億)`),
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
