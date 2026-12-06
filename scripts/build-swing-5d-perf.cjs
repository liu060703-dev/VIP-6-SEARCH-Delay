'use strict';
/**
 * 齊天大聖 QUANT Terminal｜波段四策略每日選股「5日內漲跌幅 & 命中率」追蹤建置腳本
 * ----------------------------------------------------------------------------
 * 涵蓋 4 大波段策略（嚴格排除當沖多、當沖空）：
 *   - momentum   (🚀 主升段 v2.1)
 *   - strong     (🔥 強勢飆股 v2.1)
 *   - macdPlus   (📊 MACD+ v2)
 *   - aiScreener (🤖 AI篩選 v2)
 *
 * 零前視偏差設計：
 *   1. 當日及未來每日盤後由 build-postclose-hub.cjs 自動把最新 live Top 8 歸檔至
 *      data/market/swing-5d-perf.json（source: "live"），永久保留當下真實選股結果。
 *   2. 尚未有 live 歸檔的近期交易日（預設回溯近 15 個交易日，含 10 個已滿 5 日結算日），
 *      嚴格將所有個股 dailySeries 與 TAIEX 裁切至 <= 選股日 T 後重跑四大引擎（source: "pit_replay"）。
 *   3. 針對每檔選股計算 T+1 ~ T+5 實際盤後表現：
 *      - maxGain5dPct : 5日內最高漲幅 (max High - Close_T) / Close_T
 *      - close5dPct   : 5日收盤漲跌幅 (Close_{T+k} - Close_T) / Close_T（未滿5日則為至最新日）
 *      - maxLoss5dPct : 5日內最大回撤 (min Low - Close_T) / Close_T
 *      - closeWinRate : 5日收紅勝率 (close5dPct > 0%，僅統計已滿5日結算樣本)
 *      - peak5HitRate : 5日內漲≥5%命中率 (maxGain5dPct >= 5.0%，至少超過5%才算命中)
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MacdPlus = require('../macd-plus-filter-v1.js');
const MainUptrendV21 = require('../main-uptrend-v21-engine.js');
const StrongMomentumV21 = require('../strong-momentum-v21-engine.js');
const AiScreenerV2 = require('../ai-screener-v2-engine.js');

const SCHEMA = 'shitou-swing-5d-perf-v1';
const HORIZON_DAYS = 5;
const PEAK_HIT_THRESHOLD_PCT = 5.0;
const LOOKBACK_TRADING_DAYS = 30; // 25 settled 5-day cohorts + 4 tracking + 1 latest (covers ~6 weeks across bull & pullback regimes)

const STRATEGY_META = Object.freeze([
  { key: 'momentum', label: '🚀 主升段', shortLabel: '主升段', accent: '#f59e0b' },
  { key: 'strong', label: '🔥 強勢飆股', shortLabel: '強勢飆股', accent: '#ef4444' },
  { key: 'macdPlus', label: '📊 MACD+', shortLabel: 'MACD+', accent: '#38bdf8' },
  { key: 'aiScreener', label: '🤖 AI篩選', shortLabel: 'AI篩選', accent: '#a855f7' },
]);

const AI_EXCLUDED_IND = new Set(['金融保險', '金融業', '生技醫療', '生技醫療業', '建材營造', '營建業']);

const num = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const round2 = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);

function readJsonSafe(relPath, fallback = null) {
  const full = path.isAbsolute(relPath) ? relPath : path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * 計算單檔個股在選股日 pickDate 後 1~5 個交易日內的實際漲跌幅與命中狀態（純函式，便於單元測試）
 */
function computeForward5dMetrics(dailySeries, pickDate, entryCloseOverride = null, horizon = HORIZON_DAYS) {
  const list = Array.isArray(dailySeries) ? dailySeries : [];
  const idx = list.findIndex((b) => String(b?.date || '').slice(0, 10) === pickDate);
  if (idx < 0) {
    return {
      entryClose: round2(entryCloseOverride),
      daysTracked: 0,
      settled: false,
      latestDate: null,
      latestClose: null,
      close5dPct: null,
      maxGain5dPct: null,
      maxLoss5dPct: null,
      bestDayOffset: null,
      hitClose: null,
      hitPeak5: null,
      hitPeakPos: null,
    };
  }
  const baseBar = list[idx];
  const entryClose = Number(entryCloseOverride) > 0 ? Number(entryCloseOverride) : Number(baseBar?.close) || 0;
  if (!(entryClose > 0)) {
    return {
      entryClose: null,
      daysTracked: 0,
      settled: false,
      latestDate: null,
      latestClose: null,
      close5dPct: null,
      maxGain5dPct: null,
      maxLoss5dPct: null,
      bestDayOffset: null,
      hitClose: null,
      hitPeak5: null,
      hitPeakPos: null,
    };
  }

  const fwd = list.slice(idx + 1, idx + 1 + horizon).filter((b) => Number(b?.close) > 0);
  const daysTracked = fwd.length;
  if (!daysTracked) {
    return {
      entryClose: round2(entryClose),
      daysTracked: 0,
      settled: false,
      latestDate: null,
      latestClose: null,
      close5dPct: null,
      maxGain5dPct: null,
      maxLoss5dPct: null,
      bestDayOffset: null,
      hitClose: null,
      hitPeak5: null,
      hitPeakPos: null,
    };
  }

  let maxHigh = -Infinity;
  let minLow = Infinity;
  let bestDayOffset = 1;
  fwd.forEach((b, i) => {
    const h = Number(b.high) > 0 ? Number(b.high) : Number(b.close);
    const l = Number(b.low) > 0 ? Number(b.low) : Number(b.close);
    if (h > maxHigh) {
      maxHigh = h;
      bestDayOffset = i + 1;
    }
    if (l < minLow) minLow = l;
  });

  const endBar = fwd[daysTracked - 1];
  const latestClose = Number(endBar.close);
  const close5dPct = round2(((latestClose - entryClose) / entryClose) * 100);
  const maxGain5dPct = round2(((maxHigh - entryClose) / entryClose) * 100);
  const maxLoss5dPct = round2(((minLow - entryClose) / entryClose) * 100);

  return {
    entryClose: round2(entryClose),
    daysTracked,
    settled: daysTracked >= horizon,
    latestDate: String(endBar.date || '').slice(0, 10),
    latestClose: round2(latestClose),
    close5dPct,
    maxGain5dPct,
    maxLoss5dPct,
    bestDayOffset,
    hitClose: close5dPct > 0,
    hitPeak5: maxGain5dPct >= PEAK_HIT_THRESHOLD_PCT,
    hitPeakPos: maxGain5dPct > 0,
  };
}

/**
 * 彙整單一策略（或全體 4 波段策略）的 5 日績效與命中率統計（命中定義：5日內漲幅 ≥ 5%）
 */
function summarizeStrategy5dPerf(picks) {
  const all = Array.isArray(picks) ? picks : [];
  const settled = all.filter((p) => p && p.settled && Number.isFinite(p.close5dPct));
  const tracking = all.filter((p) => p && !p.settled && p.daysTracked > 0 && Number.isFinite(p.close5dPct));
  const pending = all.filter((p) => p && p.daysTracked === 0);

  const calcGroup = (arr) => {
    const n = arr.length;
    if (!n) {
      return {
        count: 0,
        closeWins: 0,
        peak5Hits: 0,
        peakPosHits: 0,
        closeWinRate: null,
        peak5HitRate: null,
        peakPosHitRate: null,
        avgClose5dPct: null,
        avgMaxGain5dPct: null,
        avgMaxLoss5dPct: null,
        bestPick: null,
      };
    }
    let closeWins = 0;
    let peak5Hits = 0;
    let peakPosHits = 0;
    let sumClose = 0;
    let sumMaxGain = 0;
    let sumMaxLoss = 0;
    let best = null;
    for (const p of arr) {
      if (p.hitClose) closeWins += 1;
      if (p.hitPeak5) peak5Hits += 1;
      if (p.hitPeakPos) peakPosHits += 1;
      sumClose += Number(p.close5dPct) || 0;
      sumMaxGain += Number(p.maxGain5dPct) || 0;
      sumMaxLoss += Number(p.maxLoss5dPct) || 0;
      if (!best || (Number(p.maxGain5dPct) || -999) > (Number(best.maxGain5dPct) || -999)) {
        best = p;
      }
    }
    return {
      count: n,
      closeWins,
      peak5Hits,
      peakPosHits,
      closeWinRate: round2((closeWins / n) * 100),
      peak5HitRate: round2((peak5Hits / n) * 100),
      peakPosHitRate: round2((peakPosHits / n) * 100),
      avgClose5dPct: round2(sumClose / n),
      avgMaxGain5dPct: round2(sumMaxGain / n),
      avgMaxLoss5dPct: round2(sumMaxLoss / n),
      bestPick: best
        ? {
            date: best.date,
            code: best.code,
            name: best.name,
            maxGain5dPct: best.maxGain5dPct,
            close5dPct: best.close5dPct,
          }
        : null,
    };
  };

  const settledStats = calcGroup(settled);
  const trackingStats = calcGroup(tracking);
  const evaluatedStats = calcGroup([...settled, ...tracking]);

  return {
    totalPicks: all.length,
    settledCount: settled.length,
    trackingCount: tracking.length,
    pendingCount: pending.length,
    // Primary headline stats strictly use settled 5-day cohorts (zero incomplete bias)
    closeWins: settledStats.closeWins,
    peak5Hits: settledStats.peak5Hits,
    peakPosHits: settledStats.peakPosHits,
    closeWinRate: settledStats.closeWinRate,
    peak5HitRate: settledStats.peak5HitRate,
    peakPosHitRate: settledStats.peakPosHitRate,
    avgClose5dPct: settledStats.avgClose5dPct,
    avgMaxGain5dPct: settledStats.avgMaxGain5dPct,
    avgMaxLoss5dPct: settledStats.avgMaxLoss5dPct,
    bestPick: settledStats.bestPick || trackingStats.bestPick,
    trackingSummary: trackingStats,
    evaluatedSummary: evaluatedStats,
  };
}

function normalizePickRecord(strategyKey, item, fallbackMeta = {}) {
  const code = String(item?.code || item?.ticker || '').trim();
  const name = String(item?.name || fallbackMeta.name || code).trim();
  const market = String(item?.market || fallbackMeta.market || 'TWSE').trim();
  const industry = String(item?.industry || item?.sector || fallbackMeta.industry || '').trim();
  const close = round2(item?.close ?? item?.price ?? fallbackMeta.close);
  const score = round2(item?.score ?? item?.totalScore ?? item?.final_score ?? null);
  const grade = String(item?.grade || item?.tier || '').trim() || null;
  const track = String(item?.track || item?.trackLabel || item?.patternLabel || item?.modelLabel || '').trim() || null;
  return { code, name, market, industry, entryClose: close, score, grade, track };
}

function buildQuoteFromBar(meta, series, idx) {
  const b = series[idx];
  const prev = idx > 0 ? series[idx - 1] : null;
  const close = Number(b.close) || 0;
  const prevClose = prev && Number(prev.close) > 0 ? Number(prev.close) : Number(b.open) || close;
  const open = Number(b.open) || close;
  const high = Number(b.high) || close;
  const low = Number(b.low) || close;
  const volume = Number(b.volume) || 0;
  const pct = prevClose > 0 ? ((close - prevClose) / prevClose) * 100 : 0;
  const tradeValue = close * volume;
  const closePos = high > low ? (close - low) / (high - low) : 0.5;
  return {
    code: meta.code,
    name: meta.name,
    market: meta.market,
    industry: meta.industry,
    industryName: meta.industry,
    quoteDate: String(b.date || '').replace(/-/g, ''),
    open,
    high,
    low,
    close,
    prevClose,
    change: round2(close - prevClose),
    pct: round2(pct),
    volume,
    tradeValue,
    officialTradeValue: tradeValue,
    closePos: Math.round(closePos * 10000) / 10000,
    fullDelivery: Boolean(meta.fullDelivery),
  };
}

function runPitSwingSelectionForDate({
  dateIso,
  taiexBarsAll,
  stockStore,
  capitalCompanies,
  fullDeliverySet,
  specialSet,
}) {
  const taiexSlice = taiexBarsAll.filter((b) => String(b?.date || '').slice(0, 10) <= dateIso);
  if (taiexSlice.length < 20) {
    return { momentum: [], strong: [], macdPlus: [], aiScreener: [] };
  }

  // Build point-in-time quotes & sector momentum counters for dateIso
  const dayQuotes = [];
  const sectorStrong15 = new Map();
  const sectorStrong20 = new Map();
  for (const st of stockStore.values()) {
    const idx = st.dateIndex.get(dateIso);
    if (idx === undefined || idx < 25) continue;
    const q = buildQuoteFromBar(st.meta, st.series, idx);
    dayQuotes.push({ q, st, idx });
    const ind = st.meta.industry;
    if (ind && Number.isFinite(q.pct)) {
      if (q.pct >= 1.5) sectorStrong15.set(ind, (sectorStrong15.get(ind) || 0) + 1);
      if (q.pct >= 2.0) sectorStrong20.set(ind, (sectorStrong20.get(ind) || 0) + 1);
    }
  }

  const taiexMapAi = new Map();
  for (const b of taiexSlice) {
    if (b?.date && Number(b.close) > 0) taiexMapAi.set(String(b.date).slice(0, 10), Number(b.close));
  }

  const uptrendRegime = MainUptrendV21.detectRegimeFromTaiex(taiexSlice);
  const strongRegime = StrongMomentumV21.detectRegimeFromTaiex(taiexSlice);
  const macdRegime = MacdPlus.detectMacdPlusRegime(taiexSlice);
  const aiRegime = AiScreenerV2.detectMarketRegime(taiexSlice);

  const momQual = [];
  const strongQual = [];
  const macdQual = [];
  const aiQual = [];

  for (const { q, st, idx } of dayQuotes) {
    const code = st.meta.code;
    const ind = st.meta.industry;
    let slice = null;
    const getSlice = () => {
      if (!slice) slice = st.series.slice(0, idx + 1);
      return slice;
    };

    // 1. 🚀 主升段 v2.1
    if (MainUptrendV21.checkPreFilterV21(q).pass) {
      const r = MainUptrendV21.evaluateStockV21({
        quote: q,
        dailySeries: getSlice(),
        regimeInfo: uptrendRegime,
        chipEntry: null,
        sectorStrongCount: ind ? Math.max(1, sectorStrong15.get(ind) || 1) : 1,
      });
      if (r?.eligible) momQual.push(r);
    }

    // 2. 🔥 強勢飆股 v2.1
    if (StrongMomentumV21.checkPreFilterV21(q).pass) {
      const r = StrongMomentumV21.evaluateStrongMomentumV21({
        quote: q,
        dailySeries: getSlice(),
        regimeInfo: strongRegime,
        chipEntry: null,
        sectorStrongCount: ind ? Math.max(1, sectorStrong20.get(ind) || 1) : 1,
      });
      if (r?.eligible) strongQual.push(r);
    }

    // 3. 📊 MACD+ v2
    const cap = capitalCompanies[code] || null;
    if (MacdPlus.checkPreFilterV2(q, cap).pass) {
      const r = MacdPlus.evaluateMacdPlusV2({
        quote: q,
        capital: cap,
        dailySeries: getSlice(),
        chipEntry: null,
        regime: macdRegime,
      });
      if (r?.eligible) macdQual.push(r);
    }

    // 4. 🤖 AI篩選 v2
    if (
      /^[1-9]\d{3}$/.test(code) &&
      !code.startsWith('91') &&
      !fullDeliverySet.has(code) &&
      !specialSet.has(code) &&
      !AI_EXCLUDED_IND.has(ind) &&
      q.tradeValue >= 5e7
    ) {
      const r = AiScreenerV2.evaluateStock({
        rawBars: getSlice(),
        meta: {
          ticker: code,
          name: st.meta.name,
          market: st.meta.market,
          sector: ind,
          isDisposition: fullDeliverySet.has(code),
          sector_strong_count: sectorStrong20.get(ind) || 0,
          foreign_net_buy: 0,
          trust_net_buy: 0,
          inst_net_buy: 0,
          trust_buy_streak: 0,
        },
        taiexMap: taiexMapAi,
        regime: aiRegime,
        capital: 1000000,
        volumeInShares: true,
      });
      if (r?.eligible) aiQual.push(r);
    }
  }

  return {
    momentum: MainUptrendV21.rankMainUptrendV21(momQual, 8).top.map((x) => normalizePickRecord('momentum', x)),
    strong: StrongMomentumV21.rankStrongMomentumV21(strongQual, 8).top.map((x) => normalizePickRecord('strong', x)),
    macdPlus: MacdPlus.rankMacdPlusV2(macdQual, 8).top.map((x) => normalizePickRecord('macdPlus', x)),
    aiScreener: AiScreenerV2.selectWithQuota(aiQual, aiRegime, 8).map((x) => normalizePickRecord('aiScreener', x)),
  };
}

function buildSwing5dPerformance({ hubData = null, lookbackDays = LOOKBACK_TRADING_DAYS, writeFile = true } = {}) {
  const latest = readJsonSafe('data/market/latest.json');
  const manifest = readJsonSafe('data/research/manifest.json');
  const taiexDoc = readJsonSafe('data/index/TAIEX.json', { dailySeries: [] });
  const capitalDoc = readJsonSafe('data/market/company-capital.json', { companies: {} });
  const exclusionsDoc = readJsonSafe('data/market/scan-exclusions.json', {});
  const chipsStocksDoc = readJsonSafe('data/chips/stocks-latest.json', { stocks: {} });
  const hub = hubData || readJsonSafe('data/market/postclose-hub.json', null);
  const existingPerf = readJsonSafe('data/market/swing-5d-perf.json', null);

  if (!latest || !Array.isArray(latest.rows) || !manifest?.stocks) {
    throw new Error('Missing data/market/latest.json or data/research/manifest.json');
  }

  const taiexBarsAll = (taiexDoc?.dailySeries || taiexDoc?.bars || taiexDoc?.data || [])
    .filter((b) => b?.date && Number(b.close) > 0)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const capitalCompanies = capitalDoc?.companies || {};
  const chipsStocks = chipsStocksDoc?.stocks || {};
  const fullDeliverySet = new Set(
    [
      ...(Array.isArray(exclusionsDoc?.twseCodes) ? exclusionsDoc.twseCodes : []),
      ...(Array.isArray(exclusionsDoc?.tpexCodes) ? exclusionsDoc.tpexCodes : []),
    ].map(String)
  );
  const specialSet = new Set((Array.isArray(exclusionsDoc?.specialCodes) ? exclusionsDoc.specialCodes : []).map(String));

  // Build metadata map from latest.json
  const quoteMetaMap = new Map();
  for (const r of latest.rows) {
    const code = String(r?.code || '').trim();
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) continue;
    const chip = chipsStocks[code] || null;
    quoteMetaMap.set(code, {
      code,
      name: String(r?.name || chip?.n || code).trim(),
      market: String(r?.market || 'TWSE').trim(),
      industry: String(r?.industryName || r?.industry || chip?.ind || '').trim(),
      fullDelivery: fullDeliverySet.has(code),
    });
  }

  // Load each stock's dailySeries ONCE into RAM
  const stockStore = new Map();
  for (const [code, entry] of Object.entries(manifest.stocks || {})) {
    if (!quoteMetaMap.has(code) || !entry?.path || entry.ready === false) continue;
    const full = path.join(ROOT, 'data/research', entry.path);
    if (!fs.existsSync(full)) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
      const series = Array.isArray(doc?.dailySeries)
        ? doc.dailySeries.filter((b) => b?.date && Number(b.close) > 0)
        : [];
      if (series.length < 25) continue;
      const dateIndex = new Map();
      series.forEach((b, i) => dateIndex.set(String(b.date).slice(0, 10), i));
      stockStore.set(code, { meta: quoteMetaMap.get(code), series, dateIndex });
    } catch {
      /* ignore corrupt file */
    }
  }

  // Determine target trading dates from TAIEX (latest N trading dates up to latest.tradeDateIso)
  const latestDateIso = String(latest.tradeDateIso || taiexBarsAll[taiexBarsAll.length - 1]?.date || '').slice(0, 10);
  const validTaiexDates = taiexBarsAll
    .map((b) => String(b.date).slice(0, 10))
    .filter((d) => d && d <= latestDateIso);
  const targetDates = validTaiexDates.slice(-Math.max(6, Number(lookbackDays) || LOOKBACK_TRADING_DAYS));

  // Preserve previously archived live picks (source === 'live') by strategy+date
  const archivedLiveMap = new Map();
  if (existingPerf?.strategies) {
    for (const { key } of STRATEGY_META) {
      const cohorts = existingPerf.strategies[key]?.byDate || [];
      for (const c of cohorts) {
        if (c?.date && c.source === 'live' && Array.isArray(c.picks)) {
          archivedLiveMap.set(`${key}:${c.date}`, c.picks.map((p) => normalizePickRecord(key, p)));
        }
      }
    }
  }

  // Extract live picks from current postclose-hub.json for hub.tradeDateIso
  const hubDateIso = String(hub?.tradeDateIso || '').slice(0, 10);
  const hubLivePicks = {};
  if (hubDateIso && hub?.reports) {
    for (const { key } of STRATEGY_META) {
      const top = Array.isArray(hub.reports[key]?.top) ? hub.reports[key].top : [];
      hubLivePicks[key] = top.map((item) => {
        const c = String(item?.code || item?.ticker || '').trim();
        return normalizePickRecord(key, item, quoteMetaMap.get(c) || {});
      });
    }
  }

  // Build daily cohorts for every targetDate (descending display order later)
  const rawCohortsByStrategy = {
    momentum: [],
    strong: [],
    macdPlus: [],
    aiScreener: [],
  };

  for (const dateIso of targetDates) {
    const isHubDate = dateIso === hubDateIso && Boolean(hub?.reports);
    let pitResult = null;
    const needPit = STRATEGY_META.some(
      ({ key }) => !isHubDate && !archivedLiveMap.has(`${key}:${dateIso}`)
    );
    if (needPit) {
      pitResult = runPitSwingSelectionForDate({
        dateIso,
        taiexBarsAll,
        stockStore,
        capitalCompanies,
        fullDeliverySet,
        specialSet,
      });
    }

    for (const { key } of STRATEGY_META) {
      let source = 'pit_replay';
      let basePicks = [];
      if (isHubDate) {
        source = 'live';
        basePicks = hubLivePicks[key] || [];
      } else if (archivedLiveMap.has(`${key}:${dateIso}`)) {
        source = 'live';
        basePicks = archivedLiveMap.get(`${key}:${dateIso}`) || [];
      } else {
        source = 'pit_replay';
        basePicks = pitResult?.[key] || [];
      }

      const evaluatedPicks = basePicks
        .filter((p) => p && p.code)
        .map((p) => {
          const st = stockStore.get(p.code);
          const fwd = computeForward5dMetrics(st?.series || [], dateIso, p.entryClose, HORIZON_DAYS);
          return {
            date: dateIso,
            code: p.code,
            name: p.name || st?.meta?.name || p.code,
            market: p.market || st?.meta?.market || 'TWSE',
            industry: p.industry || st?.meta?.industry || '',
            score: p.score,
            grade: p.grade,
            track: p.track,
            ...fwd,
          };
        });

      const trackedDays = evaluatedPicks.length
        ? Math.max(...evaluatedPicks.map((p) => Number(p.daysTracked) || 0))
        : Math.min(HORIZON_DAYS, Math.max(0, validTaiexDates.length - 1 - validTaiexDates.indexOf(dateIso)));
      const settled = trackedDays >= HORIZON_DAYS;
      const dayStats = summarizeStrategy5dPerf(evaluatedPicks);
      const dispStats = settled ? dayStats : dayStats.evaluatedSummary;

      rawCohortsByStrategy[key].push({
        date: dateIso,
        source,
        daysTracked: trackedDays,
        settled,
        pickCount: evaluatedPicks.length,
        closeWinRate: dispStats.closeWinRate,
        peak5HitRate: dispStats.peak5HitRate,
        avgClose5dPct: dispStats.avgClose5dPct,
        avgMaxGain5dPct: dispStats.avgMaxGain5dPct,
        avgMaxLoss5dPct: dispStats.avgMaxLoss5dPct,
        picks: evaluatedPicks,
      });
    }
  }

  // Assemble final output JSON (newest date first in byDate)
  const strategiesOut = {};
  const allCombinedPicks = [];
  for (const meta of STRATEGY_META) {
    const cohortsDesc = rawCohortsByStrategy[meta.key].slice().reverse();
    const flatPicks = cohortsDesc.flatMap((c) => c.picks);
    allCombinedPicks.push(...flatPicks);
    strategiesOut[meta.key] = {
      key: meta.key,
      label: meta.label,
      shortLabel: meta.shortLabel,
      accent: meta.accent,
      summary: summarizeStrategy5dPerf(flatPicks),
      byDate: cohortsDesc,
    };
  }

  const output = {
    schema: SCHEMA,
    version: 'V9.7',
    generatedAt: new Date().toISOString(),
    asOfDate: latestDateIso,
    horizonDays: HORIZON_DAYS,
    peakHitThresholdPct: PEAK_HIT_THRESHOLD_PCT,
    excludedStrategies: ['daytradeLong', 'daytradeShort'],
    evaluatedDates: targetDates.slice().reverse(),
    overall: summarizeStrategy5dPerf(allCombinedPicks),
    strategies: strategiesOut,
  };

  if (writeFile) {
    const outPath = path.join(ROOT, 'data/market/swing-5d-perf.json');
    fs.writeFileSync(outPath, JSON.stringify(output) + '\n', 'utf8');
  }

  return output;
}

if (require.main === module) {
  const t0 = Date.now();
  const out = buildSwing5dPerformance({ writeFile: true });
  const sec = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`[swing-5d-perf] Built in ${sec}s | asOf=${out.asOfDate} | dates=${out.evaluatedDates.length}`);
  console.log(
    `[swing-5d-perf] OVERALL (settled=${out.overall.settledCount}, tracking=${out.overall.trackingCount}): ` +
      `closeWin=${out.overall.closeWinRate}% | peak5Hit=${out.overall.peak5HitRate}% | avgMaxGain=${out.overall.avgMaxGain5dPct}% | avgClose5d=${out.overall.avgClose5dPct}%`
  );
  for (const meta of STRATEGY_META) {
    const s = out.strategies[meta.key].summary;
    console.log(
      `  ${meta.label.padEnd(10)} | settled=${String(s.settledCount).padStart(3)} | tracking=${String(s.trackingCount).padStart(2)} | ` +
        `5日收紅比例=${s.closeWinRate ?? '—'}% | 5日內漲≥5%命中=${s.peak5HitRate ?? '—'}% | 均最高=${s.avgMaxGain5dPct ?? '—'}% | 均5日收=${s.avgClose5dPct ?? '—'}%`
    );
  }
}

module.exports = {
  SCHEMA,
  HORIZON_DAYS,
  PEAK_HIT_THRESHOLD_PCT,
  STRATEGY_META,
  computeForward5dMetrics,
  summarizeStrategy5dPerf,
  buildSwing5dPerformance,
};
