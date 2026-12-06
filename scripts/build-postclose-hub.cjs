'use strict';
/**
 * 孫悟空STOCK V9.4｜每日盤後「證交所官方資料 → 全版塊共享中心」統一建置腳本
 * ----------------------------------------------------------------------------
 * 讀取同一交易日之官方盤後資料：
 *   - data/market/latest.json           (TWSE / TPEx 全市場官方盤後行情)
 *   - data/index/TAIEX.json             (TWSE 官方加權指數日K)
 *   - data/market/company-capital.json  (TWSE / TPEx 官方實收資本額)
 *   - data/market/scan-exclusions.json  (變更交易／全額交割／處置排除清單)
 *   - data/research/manifest.json + stocks/*.json (官方驗證日K序列)
 *   - data/chips/sector-flow.json + stocks-latest.json (三大法人板塊與個股買賣超)
 *   - data/etf/holdings-latest.json     (台股 21 檔主被動 ETF 持股異動)
 *
 * 一次產出兩份完全同源的共享快照：
 *   1. data/market/postclose-hub.json       → 網頁版 8 大功能版塊＋個股頁共享（0秒載入＋跨版塊共振徽章）
 *   2. data/market/telegram-strategies.json → Telegram Bot 與每日盤後推播同步使用
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MacdPlus = require('../macd-plus-filter-v1.js');
const MainUptrendV21 = require('../main-uptrend-v21-engine.js');
const StrongMomentumV21 = require('../strong-momentum-v21-engine.js');
const DayTradeV2 = require('../daytrade-v2-engine.js');
const AiScreenerV2 = require('../ai-screener-v2-engine.js');
const { buildSwing5dPerformance } = require('./build-swing-5d-perf.cjs');

const num = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const round2 = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);

function readJsonSafe(relPath, fallback = null) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    return fallback;
  }
}

function computeShortRegime(taiexBars, rows) {
  const closes = (Array.isArray(taiexBars) ? taiexBars : [])
    .map((b) => Number(b?.close))
    .filter((n) => Number.isFinite(n) && n > 0);
  let taiexBelow20ma = false;
  let taiexClose = null;
  let taiexMa20 = null;
  if (closes.length >= 20) {
    taiexClose = closes[closes.length - 1];
    taiexMa20 = closes.slice(-20).reduce((s, v) => s + v, 0) / 20;
    taiexBelow20ma = taiexClose < taiexMa20;
  }
  let advCount = 0;
  let decCount = 0;
  for (const r of rows) {
    const pct = Number(r?.pct);
    if (!Number.isFinite(pct)) continue;
    if (pct > 0) advCount += 1;
    else if (pct < 0) decCount += 1;
  }
  const regime = DayTradeV2.checkMarketShortRegime({ taiexBelow20ma, advCount, decCount });
  return { ...regime, taiexClose, taiexMa20, taiexBelow20ma, advCount, decCount };
}

function buildPostCloseHub() {
  const latest = readJsonSafe('data/market/latest.json');
  const manifest = readJsonSafe('data/research/manifest.json');
  if (!latest || !Array.isArray(latest.rows) || !manifest?.stocks) {
    throw new Error('Missing data/market/latest.json or data/research/manifest.json');
  }

  const taiexDoc = readJsonSafe('data/index/TAIEX.json', { dailySeries: [] });
  const capitalDoc = readJsonSafe('data/market/company-capital.json', { companies: {} });
  const exclusionsDoc = readJsonSafe('data/market/scan-exclusions.json', {});
  const chipsStocksDoc = readJsonSafe('data/chips/stocks-latest.json', { stocks: {} });
  const sectorFlowDoc = readJsonSafe('data/chips/sector-flow.json', null);
  const etfDoc = readJsonSafe('data/etf/holdings-latest.json', null);

  const tradeDateIso = String(latest.tradeDateIso || '').slice(0, 10);
  const tradeDate = String(latest.tradeDate || tradeDateIso.replace(/-/g, ''));
  const rows = latest.rows;
  const chipsStocks = chipsStocksDoc?.stocks || {};
  const capitalCompanies = capitalDoc?.companies || {};
  const manifestStocks = manifest.stocks || {};
  const taiexBars = taiexDoc?.dailySeries || taiexDoc?.bars || taiexDoc?.data || [];

  const fullDeliverySet = new Set([
    ...(Array.isArray(exclusionsDoc?.twseCodes) ? exclusionsDoc.twseCodes : []),
    ...(Array.isArray(exclusionsDoc?.tpexCodes) ? exclusionsDoc.tpexCodes : []),
  ].map(String));
  const specialSet = new Set((Array.isArray(exclusionsDoc?.specialCodes) ? exclusionsDoc.specialCodes : []).map(String));

  // Lazy disk cache for research stock files (read each stock JSON at most ONCE across all 6 strategies!)
  const seriesCache = new Map();
  const readSeries = (code) => {
    if (seriesCache.has(code)) return seriesCache.get(code);
    const entry = manifestStocks[code];
    if (!entry || !entry.path || entry.ready === false) {
      seriesCache.set(code, null);
      return null;
    }
    const full = path.join(ROOT, 'data/research', entry.path);
    if (!fs.existsSync(full)) {
      seriesCache.set(code, null);
      return null;
    }
    try {
      const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
      const series = Array.isArray(doc?.dailySeries) ? doc.dailySeries : [];
      seriesCache.set(code, series);
      return series;
    } catch {
      seriesCache.set(code, null);
      return null;
    }
  };

  // Shared market-wide rankings & sector counters
  const rankedByTv = rows
    .filter((r) => /^[1-9]\d{3}$/.test(String(r?.code || '')) && !String(r?.code || '').startsWith('91'))
    .map((r) => ({
      code: String(r.code),
      tv: num(r.tradeValue || r.officialTradeValue || num(r.close) * num(r.volume)),
    }))
    .sort((a, b) => b.tv - a.tv);
  const tvRankMap = new Map();
  rankedByTv.forEach((x, idx) => tvRankMap.set(x.code, idx + 1));

  const sectorStrong15 = new Map();
  const sectorStrong20 = new Map();
  const sectorStrongTv = new Map();
  const sectorWeakTv = new Map();
  for (const r of rows) {
    const code = String(r?.code || '');
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    const ind = String(r?.industryName || r?.industry || chipsStocks[code]?.ind || '').trim();
    if (!ind) continue;
    const pct = Number(r?.pct);
    const tv = num(r?.tradeValue || r?.officialTradeValue || num(r?.close) * num(r?.volume));
    if (!Number.isFinite(pct)) continue;
    if (pct >= 1.5) sectorStrong15.set(ind, (sectorStrong15.get(ind) || 0) + 1);
    if (pct >= 2.0) sectorStrong20.set(ind, (sectorStrong20.get(ind) || 0) + 1);
    if (pct >= 1.5 && tv >= 5e7) sectorStrongTv.set(ind, (sectorStrongTv.get(ind) || 0) + 1);
    if (pct <= -1.5 && tv >= 5e7) sectorWeakTv.set(ind, (sectorWeakTv.get(ind) || 0) + 1);
  }

  // --------------------------------------------------------------------------
  // 1. 主升段 v2.1 (平衡版)
  // --------------------------------------------------------------------------
  const uptrendRegime = MainUptrendV21.detectRegimeFromTaiex(taiexBars);
  const momRejects = {};
  const momQualified = [];
  let momPreFiltered = 0;
  let momDeepScanned = 0;
  for (const q of rows) {
    const code = String(q?.code || '');
    const qEnriched = fullDeliverySet.has(code) ? { ...q, fullDelivery: true } : q;
    const pre = MainUptrendV21.checkPreFilterV21(qEnriched);
    if (!pre.pass) {
      momRejects[pre.reason] = (momRejects[pre.reason] || 0) + 1;
      continue;
    }
    momPreFiltered++;
    const series = readSeries(code);
    if (!series || !series.length) {
      momRejects['缺少個股歷史日K'] = (momRejects['缺少個股歷史日K'] || 0) + 1;
      continue;
    }
    momDeepScanned++;
    const chip = chipsStocks[code] || null;
    const ind = String(q?.industryName || q?.industry || chip?.ind || '').trim();
    const res = MainUptrendV21.evaluateStockV21({
      quote: qEnriched,
      dailySeries: series,
      regimeInfo: uptrendRegime,
      chipEntry: chip,
      sectorStrongCount: ind ? Math.max(1, sectorStrong15.get(ind) || 1) : 1,
    });
    if (res.eligible) momQualified.push(res);
    else momRejects[res.rejectReason || '未通過主升段 v2.1'] = (momRejects[res.rejectReason || '未通過主升段 v2.1'] || 0) + 1;
  }
  const momRanked = MainUptrendV21.rankMainUptrendV21(momQualified, 8);
  const momentumReport = {
    schema: MainUptrendV21.SCHEMA,
    tradeDate: tradeDateIso,
    regime: {
      regime: uptrendRegime.regime,
      label: uptrendRegime.label,
      riskPerTrade: uptrendRegime.riskPerTrade,
      maxTotalExposure: uptrendRegime.maxTotalExposure,
      biasSoftCap: uptrendRegime.biasSoftCap,
      biasHardCap: uptrendRegime.biasHardCap,
      allowedTracks: uptrendRegime.allowedTracks,
      taiexClose: uptrendRegime.taiexClose,
      taiexMa20: uptrendRegime.taiexMa20,
      taiexMa60: uptrendRegime.taiexMa60,
    },
    totalUniverse: rows.length,
    preFiltered: momPreFiltered,
    deepScanned: momDeepScanned,
    totalQualified: momRanked.all.length,
    aborted: false,
    rejectCounts: momRejects,
    top: momRanked.top,
    all: momRanked.all.slice(0, 20),
  };

  // --------------------------------------------------------------------------
  // 2A & 2B. 當沖多 V5 (L1/L2) + 當沖空 V5 (S1/S2) + 核心 Top 3 收斂
  // --------------------------------------------------------------------------
  const dtMarketRegime = computeShortRegime(taiexBars, rows);
  const dtLongRejects = {};
  const dtShortRejects = {};
  const dtLongQual = [];
  const dtShortQual = [];
  const dtLongGrades = { S: 0, A: 0, B: 0 };
  const dtShortGrades = { S: 0, A: 0, B: 0 };
  let dtPreFiltered = 0;
  let dtDeepScanned = 0;

  for (const q of rows) {
    const code = String(q?.code || '');
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) continue;
    if (fullDeliverySet.has(code) || specialSet.has(code)) {
      dtLongRejects['處置／全額交割排除'] = (dtLongRejects['處置／全額交割排除'] || 0) + 1;
      dtShortRejects['處置／全額交割排除'] = (dtShortRejects['處置／全額交割排除'] || 0) + 1;
      continue;
    }
    const closePx = num(q.close);
    const lots = num(q.volume) / 1000;
    const tv = num(q.tradeValue || q.officialTradeValue || closePx * num(q.volume));
    const tvRank = tvRankMap.get(code) || 9999;
    if (closePx < 20) {
      dtLongRejects['收盤價低於20元'] = (dtLongRejects['收盤價低於20元'] || 0) + 1;
      dtShortRejects['收盤價低於20元'] = (dtShortRejects['收盤價低於20元'] || 0) + 1;
      continue;
    }
    const minLots = closePx >= 100 ? 1000 : 3000;
    if (lots < minLots) {
      const k = `成交量低於${minLots}張`;
      dtLongRejects[k] = (dtLongRejects[k] || 0) + 1;
      dtShortRejects[k] = (dtShortRejects[k] || 0) + 1;
      continue;
    }
    if (tv < 5e8 && tvRank > 100) {
      dtLongRejects['成交值低於5億且未進前100名'] = (dtLongRejects['成交值低於5億且未進前100名'] || 0) + 1;
      dtShortRejects['成交值低於5億且未進前100名'] = (dtShortRejects['成交值低於5億且未進前100名'] || 0) + 1;
      continue;
    }
    dtPreFiltered++;
    const series = readSeries(code);
    if (!series || series.length < 25) continue;
    dtDeepScanned++;

    const chip = chipsStocks[code] || null;
    const cap = capitalCompanies[code] || null;
    const ind = String(q?.industryName || q?.industry || chip?.ind || '').trim();
    const last5 = series.slice(-5);
    const volMa5Lots = last5.reduce((s, b) => s + num(b?.volume) / 1000, 0) / Math.max(1, last5.length);
    const turnoverYi = tv / 1e8;

    // Long V5
    const rLong = DayTradeV2.evaluateDaytradeLongV5({
      quote: q,
      dailySeries: series,
      chipEntry: chip,
      capitalEntry: cap,
      turnoverRank: tvRank,
      sectorStrongCount: sectorStrongTv.get(ind) || 1,
      isDisposition: fullDeliverySet.has(code),
      isFullCash: fullDeliverySet.has(code),
    });
    if (rLong.eligible) {
      if (dtLongGrades[rLong.gradeChar] !== undefined) dtLongGrades[rLong.gradeChar] += 1;
      dtLongQual.push({
        code,
        name: String(q.name || code),
        market: String(q.market || 'TWSE'),
        industry: ind,
        close: closePx,
        pct: num(q.pct),
        turnoverYi,
        volMa5Lots,
        volRatio: rLong.metricsV5?.volMed5Ratio ?? 1,
        atr5Pct: rLong.metricsV5?.atr14Pct ?? 0,
        evalResult: rLong,
      });
    } else if (rLong.rejectReason) {
      dtLongRejects[rLong.rejectReason] = (dtLongRejects[rLong.rejectReason] || 0) + 1;
    }

    // Short V5
    const rShort = DayTradeV2.evaluateDaytradeShortV5({
      quote: q,
      dailySeries: series,
      chipEntry: chip,
      capitalEntry: cap,
      turnoverRank: tvRank,
      sectorWeakCount: sectorWeakTv.get(ind) || 1,
      isDisposition: fullDeliverySet.has(code),
      isFullCash: fullDeliverySet.has(code),
      marketRegime: dtMarketRegime,
    });
    if (rShort.eligible) {
      if (dtShortGrades[rShort.gradeChar] !== undefined) dtShortGrades[rShort.gradeChar] += 1;
      dtShortQual.push({
        code,
        name: String(q.name || code),
        market: String(q.market || 'TWSE'),
        industry: ind,
        close: closePx,
        pct: num(q.pct),
        turnoverYi,
        volMa5Lots,
        volRatio: rShort.metricsV5?.volMed5Ratio ?? 1,
        atr5Pct: rShort.metricsV5?.atr14Pct ?? 0,
        evalResult: rShort,
      });
    } else if (rShort.rejectReason) {
      dtShortRejects[rShort.rejectReason] = (dtShortRejects[rShort.rejectReason] || 0) + 1;
    }
  }

  const dtLongConv = DayTradeV2.convergeDaytradeCoreV5(dtLongQual, 'long', 3);
  if (dtLongConv.rrRejected.length) {
    dtLongRejects['HVN空間未達預估停損2倍'] = dtLongConv.rrRejected.length;
  }
  const dtShortConv = DayTradeV2.convergeDaytradeCoreV5(dtShortQual, 'short', 3);
  if (dtShortConv.rrRejected.length) {
    dtShortRejects['HVN空間未達預估停損2倍'] = dtShortConv.rrRejected.length;
  }

  const buildDaytradeWatchList = (conv, maxWatch = 6) => {
    const coreSet = new Set((conv.core || []).map((x) => x.code));
    const pool = [
      ...(conv.allPassedRr || []),
      ...(conv.rrRejected || []).map((r) => r?.item || r),
    ]
      .filter((x) => x && x.code && !coreSet.has(x.code))
      .sort((a, b) => (b.evalResult?.final_score || 0) - (a.evalResult?.final_score || 0));
    const seenW = new Set();
    const out = [];
    for (const x of pool) {
      if (seenW.has(x.code)) continue;
      seenW.add(x.code);
      out.push({
        code: x.code,
        name: x.name,
        market: x.market,
        industry: x.industry || '',
        close: x.close,
        pct: x.pct,
        grade: x.evalResult?.gradeChar || 'B',
        score: round2(x.evalResult?.final_score || 0),
        model: x.evalResult?.model || '',
        modelLabel: x.evalResult?.modelLabel || '',
      });
      if (out.length >= maxWatch) break;
    }
    return out;
  };

  const daytradeLongReport = {
    schema: DayTradeV2.SCHEMA_LONG_V5,
    direction: 'long',
    tradeDate,
    tradeDateIso,
    totalUniverse: rows.length,
    preFiltered: dtPreFiltered,
    deepScanned: dtDeepScanned,
    totalQualified: dtLongQual.length,
    passedRrCount: dtLongConv.allPassedRr.length,
    gradeCounts: dtLongGrades,
    rejectCounts: dtLongRejects,
    marketRegime: dtMarketRegime,
    top: dtLongConv.core,
    watchCandidates: buildDaytradeWatchList(dtLongConv, 6),
    completed: true,
  };

  const daytradeShortReport = {
    schema: DayTradeV2.SCHEMA_SHORT_V5,
    direction: 'short',
    tradeDate,
    tradeDateIso,
    totalUniverse: rows.length,
    preFiltered: dtPreFiltered,
    deepScanned: dtDeepScanned,
    totalQualified: dtShortQual.length,
    passedRrCount: dtShortConv.allPassedRr.length,
    gradeCounts: dtShortGrades,
    rejectCounts: dtShortRejects,
    marketRegime: dtMarketRegime,
    top: dtShortConv.core,
    watchCandidates: buildDaytradeWatchList(dtShortConv, 6),
    completed: true,
  };

  // --------------------------------------------------------------------------
  // 3. 強勢飆股 v2.1 (平衡版)
  // --------------------------------------------------------------------------
  const strongRegime = StrongMomentumV21.detectRegimeFromTaiex(taiexBars);
  const strongRejects = {};
  const strongQual = [];
  let strongPreFiltered = 0;
  let strongDeepScanned = 0;
  for (const q of rows) {
    const code = String(q?.code || '');
    const qEnriched = fullDeliverySet.has(code) ? { ...q, fullDelivery: true } : q;
    const pre = StrongMomentumV21.checkPreFilterV21(qEnriched);
    if (!pre.pass) {
      strongRejects[pre.reason] = (strongRejects[pre.reason] || 0) + 1;
      continue;
    }
    strongPreFiltered++;
    const series = readSeries(code);
    if (!series || !series.length) {
      strongRejects['缺少個股歷史日K'] = (strongRejects['缺少個股歷史日K'] || 0) + 1;
      continue;
    }
    strongDeepScanned++;
    const chip = chipsStocks[code] || null;
    const ind = String(q?.industryName || q?.industry || chip?.ind || '').trim();
    const res = StrongMomentumV21.evaluateStrongMomentumV21({
      quote: qEnriched,
      dailySeries: series,
      regimeInfo: strongRegime,
      chipEntry: chip,
      sectorStrongCount: ind ? Math.max(1, sectorStrong20.get(ind) || 1) : 1,
    });
    if (res.eligible) strongQual.push(res);
    else strongRejects[res.rejectReason || '未通過強勢飆股 v2.1'] = (strongRejects[res.rejectReason || '未通過強勢飆股 v2.1'] || 0) + 1;
  }
  const strongRanked = StrongMomentumV21.rankStrongMomentumV21(strongQual, 8);
  const strongReport = {
    schema: StrongMomentumV21.SCHEMA,
    tradeDate: tradeDateIso,
    regime: {
      regime: strongRegime.regime,
      label: strongRegime.label,
      riskPerTrade: strongRegime.riskPerTrade,
      maxSingleWeight: strongRegime.maxSingleWeight,
      maxTotalExposure: strongRegime.maxTotalExposure,
      biasSoftCapAtr: strongRegime.biasSoftCapAtr,
      biasHardCapAtr: strongRegime.biasHardCapAtr,
      allowedTracks: strongRegime.allowedTracks,
      taiexClose: strongRegime.taiexClose,
      taiexMa20: strongRegime.taiexMa20,
      taiexMa60: strongRegime.taiexMa60,
    },
    totalUniverse: rows.length,
    preFiltered: strongPreFiltered,
    deepScanned: strongDeepScanned,
    totalQualified: strongRanked.all.length,
    aborted: false,
    rejectCounts: strongRejects,
    top: strongRanked.top,
    all: strongRanked.all.slice(0, 20),
  };

  // --------------------------------------------------------------------------
  // 4. MACD+ v2 (起漲轉折捕手)
  // --------------------------------------------------------------------------
  const macdRegime = MacdPlus.detectMacdPlusRegime(taiexBars);
  const macdRejects = {};
  const macdQual = [];
  let macdPreFiltered = 0;
  let macdDeepScanned = 0;
  for (const q of rows) {
    const code = String(q?.code || '');
    const qEnriched = fullDeliverySet.has(code) ? { ...q, fullDelivery: true } : q;
    const cap = capitalCompanies[code] || null;
    const pre = MacdPlus.checkPreFilterV2(qEnriched, cap);
    if (!pre.pass) {
      macdRejects[pre.reason] = (macdRejects[pre.reason] || 0) + 1;
      continue;
    }
    macdPreFiltered++;
    const series = readSeries(code);
    if (!series || !series.length) {
      macdRejects['MISSING_RESEARCH_HISTORY'] = (macdRejects['MISSING_RESEARCH_HISTORY'] || 0) + 1;
      continue;
    }
    macdDeepScanned++;
    const res = MacdPlus.evaluateMacdPlusV2({
      quote: qEnriched,
      capital: cap,
      dailySeries: series,
      chipEntry: chipsStocks[code] || null,
      regime: macdRegime,
    });
    if (res.eligible) macdQual.push(res);
    else macdRejects[res.rejectReason] = (macdRejects[res.rejectReason] || 0) + 1;
  }
  const macdRanked = MacdPlus.rankMacdPlusV2(macdQual, 8);
  const macdPlusReport = {
    schema: MacdPlus.SCHEMA_V2,
    tradeDate: tradeDateIso,
    regime: macdRegime,
    capitalSourceDate: capitalDoc?.sourceDates?.twse || capitalDoc?.sourceDates?.tpex || tradeDateIso,
    totalUniverse: rows.length,
    preFiltered: macdPreFiltered,
    deepScanned: macdDeepScanned,
    totalQualified: macdRanked.all.length,
    aborted: false,
    rejectCounts: macdRejects,
    top: macdRanked.top,
    all: macdRanked.all.slice(0, 20),
  };

  // --------------------------------------------------------------------------
  // 5. AI篩選 v2 (雙軌蓄勢＋強勢初動)
  // --------------------------------------------------------------------------
  const AI_EXCLUDED_IND = new Set(['金融保險', '金融業', '生技醫療', '生技醫療業', '建材營造', '營建業']);
  const taiexMapAi = new Map();
  for (const b of taiexBars) {
    if (b?.date && Number(b.close) > 0) taiexMapAi.set(String(b.date), Number(b.close));
  }
  const aiRegime = AiScreenerV2.detectMarketRegime(taiexBars);
  const aiRejects = {};
  const aiQual = [];
  let aiPreFiltered = 0;
  let aiPassedHardGate = 0;
  let aiPassedPattern = 0;
  for (const q of rows) {
    const code = String(q?.code || '');
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) continue;
    if (fullDeliverySet.has(code) || specialSet.has(code)) continue;
    const chip = chipsStocks[code] || null;
    const ind = String(q?.industryName || q?.industry || chip?.ind || '').trim();
    if (AI_EXCLUDED_IND.has(ind)) continue;
    const tv = num(q.tradeValue || q.officialTradeValue || num(q.close) * num(q.volume));
    if (tv < 5e7) continue;
    const series = readSeries(code);
    if (!series || !series.length) continue;
    aiPreFiltered++;
    const meta = {
      ticker: code,
      name: String(q.name || chip?.n || code),
      market: String(q.market || 'TWSE'),
      sector: ind,
      isDisposition: fullDeliverySet.has(code),
      sector_strong_count: sectorStrong20.get(ind) || 0,
      foreign_net_buy: Number(chip?.f1 || 0),
      trust_net_buy: Number(chip?.t1 || 0),
      inst_net_buy: Number(chip?.tot1 ?? ((chip?.f1 || 0) + (chip?.t1 || 0) + (chip?.d1 || 0))),
      trust_buy_streak: Math.max(0, Number(chip?.st?.[1] || 0)),
    };
    const r = AiScreenerV2.evaluateStock({
      rawBars: series,
      meta,
      taiexMap: taiexMapAi,
      regime: aiRegime,
      capital: 1000000,
      volumeInShares: true,
    });
    if (r?.eligible) {
      aiPassedHardGate++;
      aiPassedPattern++;
      aiQual.push(r);
    } else if (r) {
      if (r.stage === 'PATTERN') aiPassedHardGate++;
      else if (r.stage === 'GRADE') {
        aiPassedHardGate++;
        aiPassedPattern++;
      }
      aiRejects[r.reason] = (aiRejects[r.reason] || 0) + 1;
    }
  }
  const aiTop = AiScreenerV2.selectWithQuota(aiQual, aiRegime, 8);
  const aiScreenerReport = {
    schema: AiScreenerV2.SCHEMA,
    tradeDate,
    tradeDateIso,
    regime: aiRegime,
    totalUniverse: rows.length,
    preFiltered: aiPreFiltered,
    passedHardGate: aiPassedHardGate,
    passedPattern: aiPassedPattern,
    totalQualified: aiQual.length,
    rejectCounts: aiRejects,
    top: aiTop,
    completed: true,
  };

  // --------------------------------------------------------------------------
  // 6. 跨版塊共用個股共振索引 (byStock[code]) — 共享給全部 8 大功能區與個股頁
  // --------------------------------------------------------------------------
  const byStock = {};
  const ensureStock = (code) => {
    const c = String(code || '').trim();
    if (!c) return null;
    if (!byStock[c]) byStock[c] = { strategies: [], chips: null, etf: null };
    return byStock[c];
  };
  const addStrategyTag = (code, tag) => {
    const rec = ensureStock(code);
    if (!rec) return;
    if (!rec.strategies.some((s) => s.key === tag.key)) {
      rec.strategies.push(tag);
    }
  };

  momRanked.all.forEach((x) => addStrategyTag(x.code, { key: 'momentum', label: '🚀主升', grade: x.grade, score: x.score }));
  dtLongConv.allPassedRr.forEach((x) => addStrategyTag(x.code, { key: 'daytrade', label: '📈當沖多', grade: x.evalResult.gradeChar, score: x.evalResult.final_score }));
  dtShortConv.allPassedRr.forEach((x) => addStrategyTag(x.code, { key: 'daytradeShort', label: '📉當沖空', grade: x.evalResult.gradeChar, score: x.evalResult.final_score }));
  strongRanked.all.forEach((x) => addStrategyTag(x.code, { key: 'strong', label: '🔥飆股', grade: x.grade, score: x.score }));
  macdRanked.all.forEach((x) => addStrategyTag(x.code, { key: 'macdplus', label: '📊MACD+', grade: x.grade, score: x.totalScore }));
  aiQual.forEach((x) => addStrategyTag(x.code, { key: 'aiscreener', label: '🤖AI篩選', grade: x.grade, score: x.score }));

  // Attach ETF cross-fund movement summary
  const cx = etfDoc?.crossEtf || {};
  const attachEtf = (list, action) => {
    if (!Array.isArray(list)) return;
    for (const r of list) {
      const rec = ensureStock(r.code);
      if (!rec || rec.etf) continue;
      rec.etf = {
        action,
        netDeltaLots: Math.round(num(r.netDeltaLots)),
        netDeltaYi: round2(r.netDeltaYi),
        etfCount: (r.newCount || 0) + (r.addCount || 0) + (r.reduceCount || 0) + (r.exitCount || 0),
        etfs: Array.isArray(r.etfs) ? r.etfs.slice(0, 3).map((e) => e.code) : [],
      };
    }
  };
  attachEtf(cx.newBuys, 'new');
  attachEtf(cx.topAdds, 'add');
  attachEtf(cx.exits, 'exit');
  attachEtf(cx.topReduces, 'reduce');

  // Attach institutional chips summary for all stocks present in byStock
  for (const code of Object.keys(byStock)) {
    const ch = chipsStocks[code];
    if (ch) {
      byStock[code].chips = {
        f1: Math.round(num(ch.f1)),
        t1: Math.round(num(ch.t1)),
        d1: Math.round(num(ch.d1)),
        tot1: Math.round(num(ch.tot1)),
        tot1Yi: round2(ch.tot1Yi),
        tot5Yi: round2(ch.tot5Yi),
        st: Array.isArray(ch.st) ? ch.st : [0, 0, 0, 0],
      };
    }
  }

  // Write 1: data/market/postclose-hub.json (for website 8-module shared hub)
  const hubOutput = {
    schema: 'shitou-postclose-hub-v1',
    version: 'V9.4',
    tradeDate,
    tradeDateIso,
    generatedAt: new Date().toISOString(),
    sources: {
      market: tradeDateIso,
      taiex: taiexDoc?.closeDate || '',
      chips: sectorFlowDoc?.tradeDate || chipsStocksDoc?.tradeDate || '',
      etf: etfDoc?.tradeDate || '',
      capital: capitalDoc?.sourceDates?.twse || capitalDoc?.sourceDates?.tpex || '',
    },
    regime: {
      regime: uptrendRegime.regime,
      label: uptrendRegime.label,
      taiexClose: uptrendRegime.taiexClose,
      taiexMa20: uptrendRegime.taiexMa20,
      taiexMa60: uptrendRegime.taiexMa60,
    },
    marketChips: sectorFlowDoc?.marketSummary?.latest || null,
    etfSummary: etfDoc?.summary || null,
    counts: {
      universe: rows.length,
      momentum: momentumReport.totalQualified,
      daytradeLong: daytradeLongReport.top.length,
      daytradeShort: daytradeShortReport.top.length,
      strong: strongReport.totalQualified,
      macdPlus: macdPlusReport.totalQualified,
      aiScreener: aiScreenerReport.totalQualified,
      resonanceStocks: Object.values(byStock).filter((v) => v.strategies.length >= 2).length,
    },
    reports: {
      momentum: momentumReport,
      daytradeLong: daytradeLongReport,
      daytradeShort: daytradeShortReport,
      strong: strongReport,
      macdPlus: macdPlusReport,
      aiScreener: aiScreenerReport,
    },
    byStock,
  };

  fs.writeFileSync(path.join(ROOT, 'data/market/postclose-hub.json'), JSON.stringify(hubOutput) + '\n');

  // Write 2: data/market/telegram-strategies.json (100% synced for Telegram Bot)
  const tgOutput = {
    schema: 'shitou-telegram-strategies-v1',
    tradeDateIso,
    generatedAt: hubOutput.generatedAt,
    source: 'EXACT_WEBSITE_POSTCLOSE_HUB_V9_3',
    universeTotal: rows.length,
    regime: { regime: uptrendRegime.regime, label: uptrendRegime.label },
    momentum: {
      scanned: momentumReport.deepScanned,
      total: momentumReport.totalQualified,
      items: momRanked.all.slice(0, 15).map((res) => ({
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
      })),
    },
    daytrade: {
      scanned: daytradeLongReport.deepScanned,
      total: daytradeLongReport.totalQualified,
      passedRr: daytradeLongReport.passedRrCount,
      earlyWatchCount: 0,
      items: daytradeLongReport.top.map((item, idx) => ({
        code: item.code,
        name: item.name,
        market: item.market,
        industry: item.industry || '',
        grade: item.evalResult.gradeChar,
        score: round2(item.evalResult.final_score),
        setup: item.evalResult.modelLabel || '',
        actionTag:
          item.evalResult.model === 'L2' ||
          Number(item.pct) >= 5.5 ||
          Number(item.evalResult.metricsV5?.bias20Atr ?? 0) >= 2.2
            ? 'WAIT_PULLBACK'
            : 'BUY',
        gateLabel: item.evalResult.tags.join('｜'),
        earlyWatchOnly: false,
        displayRank: idx + 1,
        close: item.close,
        pct: item.pct,
        tradeValue: Math.round((item.turnoverYi || 0) * 1e8),
        trigger: round2(item.evalResult.premarket_key_levels?.['1_prev_high'] || item.close),
        support: round2(item.evalResult.premarket_key_levels?.ref_stop_price_from_close),
      })),
      earlyWatch: [],
    },
    daytradeShort: {
      scanned: daytradeShortReport.deepScanned,
      total: daytradeShortReport.totalQualified,
      passedRr: daytradeShortReport.passedRrCount,
      items: daytradeShortReport.top.map((item, idx) => ({
        code: item.code,
        name: item.name,
        market: item.market,
        industry: item.industry || '',
        grade: item.evalResult.gradeChar,
        score: round2(item.evalResult.final_score),
        setup: item.evalResult.modelLabel || '',
        actionTag:
          item.evalResult.model === 'S1' || Number(item.pct) >= 4.0
            ? 'WAIT_BOUNCE'
            : 'SHORT',
        gateLabel: item.evalResult.tags.join('｜'),
        displayRank: idx + 1,
        close: item.close,
        pct: item.pct,
        tradeValue: Math.round((item.turnoverYi || 0) * 1e8),
        trigger: round2(item.evalResult.premarket_short_key_levels?.['1_prev_low'] || item.close),
        support: round2(item.evalResult.premarket_short_key_levels?.ref_stop_price_from_close),
        hvnRr: item.convergence?.hvnRr ?? null,
      })),
    },
    strong: {
      scanned: strongReport.deepScanned,
      total: strongReport.totalQualified,
      items: strongRanked.all.slice(0, 15).map((res) => ({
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
      })),
    },
    macdPlus: {
      scanned: macdPlusReport.deepScanned,
      preFiltered: macdPlusReport.preFiltered,
      total: macdPlusReport.totalQualified,
      rejectCounts: macdPlusReport.rejectCounts,
      items: macdPlusReport.top,
    },
    aiScreener: {
      scanned: aiScreenerReport.preFiltered,
      total: aiScreenerReport.totalQualified,
      regime: { regime: aiRegime.regime, label: aiRegime.label },
      items: aiScreenerReport.top,
    },
  };

  fs.writeFileSync(path.join(ROOT, 'data/market/telegram-strategies.json'), JSON.stringify(tgOutput, null, 2) + '\n');

  // Write 3: data/market/swing-5d-perf.json (4 swing strategies 5-day return & hit rate tracker, excluding daytrade)
  let swing5dSummary = null;
  try {
    const swingPerf = buildSwing5dPerformance({ hubData: hubOutput, writeFile: true });
    swing5dSummary = {
      asOfDate: swingPerf.asOfDate,
      settledCount: swingPerf.overall?.settledCount || 0,
      closeWinRate: swingPerf.overall?.closeWinRate ?? null,
      peak5HitRate: swingPerf.overall?.peak5HitRate ?? null,
    };
  } catch (err) {
    console.warn('[postclose-hub] swing-5d-perf build skipped:', err?.message || err);
  }

  console.log(
    JSON.stringify(
      {
        tradeDateIso: hubOutput.tradeDateIso,
        sources: hubOutput.sources,
        regime: hubOutput.regime.label,
        counts: hubOutput.counts,
        byStockCount: Object.keys(byStock).length,
        swing5dPerf: swing5dSummary,
      },
      null,
      2
    )
  );
  return { hub: hubOutput, telegram: tgOutput };
}

if (require.main === module) {
  buildPostCloseHub();
}

module.exports = { buildPostCloseHub };
