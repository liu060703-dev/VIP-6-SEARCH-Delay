#!/usr/bin/env node
'use strict';
// Fetches official TWSE (BFI82U + T86) and TPEx (insti/dailyTrade) post-close
// institutional chips data for the latest 20 verified trading days, caches each
// day in data/chips/days/YYYY-MM-DD.json.gz, and builds:
//   1. data/chips/sector-flow.json    (4-quadrant sector bubble map + market summary + top movers)
//   2. data/chips/stocks-latest.json  (per-stock 1d/5d/20d/streak/20d-series for 個股分析)
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { classifyStockSector } = require('./lib/sector-taxonomy-v1.cjs');

const ROOT = path.resolve(__dirname, '..');
const DAYS_DIR = path.join(ROOT, 'data/chips/days');
const SECTOR_OUT = path.join(ROOT, 'data/chips/sector-flow.json');
const STOCKS_OUT = path.join(ROOT, 'data/chips/stocks-latest.json');
const LOOKBACK_DAYS = 20;

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'application/json, text/plain, */*',
};

function parseNum(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const cleaned = String(raw).replace(/,/g, '').replace(/[＋+]/g, '').trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function round(v, digits = 2) {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJsonWithRetry(url, attempts = 3) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (i < attempts) await sleep(600 * i);
    }
  }
  throw new Error(`Failed ${url}: ${lastErr?.message || lastErr}`);
}

async function fetchBfi82u(isoDate) {
  const ymd = isoDate.replace(/-/g, '');
  const json = await fetchJsonWithRetry(
    `https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json&dayDate=${ymd}`
  );
  if (String(json?.stat || '').toUpperCase() !== 'OK' || !Array.isArray(json?.data)) {
    return null;
  }
  let foreignNtd = 0;
  let trustNtd = 0;
  let dealerNtd = 0;
  let totalNtd = 0;
  for (const row of json.data) {
    const label = String(row[0] || '').trim();
    const diff = parseNum(row[3]);
    if (label.includes('外資')) foreignNtd += diff;
    else if (label.includes('投信')) trustNtd += diff;
    else if (label.includes('自營商')) dealerNtd += diff;
    else if (label.includes('合計')) totalNtd = diff;
  }
  if (!totalNtd) totalNtd = foreignNtd + trustNtd + dealerNtd;
  return {
    foreignYi: round(foreignNtd / 1e8, 2),
    trustYi: round(trustNtd / 1e8, 2),
    dealerYi: round(dealerNtd / 1e8, 2),
    totalYi: round(totalNtd / 1e8, 2),
  };
}

async function fetchTwseT86(isoDate) {
  const ymd = isoDate.replace(/-/g, '');
  const json = await fetchJsonWithRetry(
    `https://www.twse.com.tw/rwd/zh/fund/T86?response=json&date=${ymd}&selectType=ALLBUT0999`
  );
  if (String(json?.stat || '').toUpperCase() !== 'OK' || !Array.isArray(json?.data)) {
    return {};
  }
  const map = {};
  for (const r of json.data) {
    const code = String(r[0] || '').trim();
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    const f = parseNum(r[4]) + parseNum(r[7]);
    const t = parseNum(r[10]);
    const d = parseNum(r[11]);
    const tot = parseNum(r[18]);
    map[code] = [f, t, d, tot];
  }
  return map;
}

async function fetchTpexInsti(isoDate) {
  const slashDate = isoDate.replace(/-/g, '/');
  const json = await fetchJsonWithRetry(
    `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${encodeURIComponent(slashDate)}&response=json`
  );
  const rows = json?.tables?.[0]?.data || json?.aaData || [];
  if (!Array.isArray(rows) || !rows.length) return {};
  const map = {};
  for (const r of rows) {
    const code = String(r[0] || '').trim();
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    // TPEx 24-col schema: [10]=外資合計淨買賣超, [13]=投信淨買賣超, [22]=自營商合計淨買賣超, [23]=三大法人合計
    let f, t, d, tot;
    if (r.length >= 24) {
      f = parseNum(r[10]);
      t = parseNum(r[13]);
      d = parseNum(r[22]);
      tot = parseNum(r[23]);
    } else if (r.length >= 16) {
      f = parseNum(r[4]);
      t = parseNum(r[7]);
      d = parseNum(r[10]);
      tot = parseNum(r[r.length - 1]);
    } else {
      continue;
    }
    map[code] = [f, t, d, tot];
  }
  return map;
}

async function loadOrFetchDay(isoDate) {
  const cachePath = path.join(DAYS_DIR, `${isoDate}.json.gz`);
  if (fs.existsSync(cachePath)) {
    const raw = zlib.gunzipSync(fs.readFileSync(cachePath)).toString('utf8');
    return JSON.parse(raw);
  }
  const [bfi, twse, tpex] = await Promise.all([
    fetchBfi82u(isoDate).catch(() => null),
    fetchTwseT86(isoDate).catch(() => ({})),
    fetchTpexInsti(isoDate).catch(() => ({})),
  ]);
  const stocks = { ...tpex, ...twse };
  const dayDoc = {
    date: isoDate,
    market: bfi,
    counts: { twse: Object.keys(twse).length, tpex: Object.keys(tpex).length, total: Object.keys(stocks).length },
    stocks,
  };
  if (dayDoc.counts.total >= 500) {
    fs.mkdirSync(DAYS_DIR, { recursive: true });
    fs.writeFileSync(cachePath, zlib.gzipSync(JSON.stringify(dayDoc)));
  }
  return dayDoc;
}

function loadDailyCloseMap(isoDate, fallbackCloseMap) {
  const map = new Map();
  for (const mkt of ['TWSE', 'TPEX']) {
    const p = path.join(ROOT, `data/research/days/${mkt}-${isoDate}.json.gz`);
    if (!fs.existsSync(p)) continue;
    try {
      const doc = JSON.parse(zlib.gunzipSync(fs.readFileSync(p)).toString('utf8'));
      const rows = doc?.rows || doc?.stocks || (Array.isArray(doc) ? doc : []);
      if (Array.isArray(rows)) {
        for (const r of rows) {
          const code = String(r.code || r.stock || '').trim();
          const c = Number(r.close);
          if (code && Number.isFinite(c) && c > 0) map.set(code, c);
        }
      } else if (rows && typeof rows === 'object') {
        for (const [code, r] of Object.entries(rows)) {
          const c = Number(r?.close);
          if (Number.isFinite(c) && c > 0) map.set(code, c);
        }
      }
    } catch (_) {}
  }
  return (code) => map.get(code) ?? fallbackCloseMap.get(code) ?? 0;
}

function computeStreak(values) {
  if (!values.length) return 0;
  const last = values[values.length - 1];
  if (!last) return 0;
  const sign = last > 0 ? 1 : -1;
  let count = 0;
  for (let i = values.length - 1; i >= 0; i--) {
    if ((sign > 0 && values[i] > 0) || (sign < 0 && values[i] < 0)) count++;
    else break;
  }
  return sign * count;
}

async function run() {
  const latest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market/latest.json'), 'utf8'));
  const cal = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market/research-calendar.json'), 'utf8'));
  const tradeDate = latest.tradeDateIso;
  const allDates = (cal.dates || []).filter((d) => d <= tradeDate);
  const targetDates = allDates.slice(-LOOKBACK_DAYS);
  if (!targetDates.length) throw new Error('No trading dates found in research-calendar.json');

  const stockMeta = new Map();
  const fallbackCloseMap = new Map();
  for (const r of latest.rows || []) {
    const code = String(r.code || '').trim();
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    const cls = classifyStockSector(code, r.industryName || r.industry, r.industryCode);
    stockMeta.set(code, {
      code,
      name: r.name || code,
      market: String(r.market || 'TWSE').toUpperCase() === 'TPEX' ? 'TPEX' : 'TWSE',
      industry: cls.officialIndustry,
      industryCode: cls.officialCode,
      fineSector: cls.fineSector,
      excludeFromSectorBoard: cls.excludeFromSectorBoard,
      close: Number(r.close) || 0,
      pct: Number.isFinite(Number(r.pct)) ? Number(r.pct) : 0,
    });
    if (Number(r.close) > 0) fallbackCloseMap.set(code, Number(r.close));
  }

  // Fetch sequentially in small batches of 4 to stay polite with TWSE/TPEx rate limits
  const dayDocs = [];
  for (let i = 0; i < targetDates.length; i += 4) {
    const batch = targetDates.slice(i, i + 4);
    const loaded = await Promise.all(batch.map((d) => loadOrFetchDay(d)));
    dayDocs.push(...loaded);
    if (i + 4 < targetDates.length) await sleep(350);
  }
  dayDocs.sort((a, b) => a.date.localeCompare(b.date));
  const validDays = dayDocs.filter((d) => d.counts.total >= 500);
  if (!validDays.length) throw new Error('No valid institutional trading days fetched');

  const latestDay = validDays[validDays.length - 1];
  const last5Days = validDays.slice(-5);
  const last20Days = validDays.slice(-20);
  const n5 = last5Days.length;
  const n20 = last20Days.length;

  // Build close lookups per day
  const closeLookupByDate = new Map();
  for (const d of validDays) {
    closeLookupByDate.set(d.date, loadDailyCloseMap(d.date, fallbackCloseMap));
  }

  // Per-stock aggregation
  const stockSeriesMap = new Map(); // code -> [{ date, fLots, tLots, dLots, totLots, fYi, tYi, dYi, totYi }]
  for (const d of validDays) {
    const getClose = closeLookupByDate.get(d.date);
    for (const [code, meta] of stockMeta.entries()) {
      const tuple = d.stocks[code] || [0, 0, 0, 0];
      const [fSh, tSh, dSh, totSh] = tuple;
      const close = getClose(code);
      const toYi = (sh) => (close > 0 ? (sh * close) / 1e8 : 0);
      if (!stockSeriesMap.has(code)) stockSeriesMap.set(code, []);
      stockSeriesMap.get(code).push({
        date: d.date,
        fLots: Math.round(fSh / 1000),
        tLots: Math.round(tSh / 1000),
        dLots: Math.round(dSh / 1000),
        totLots: Math.round(totSh / 1000),
        fYi: toYi(fSh),
        tYi: toYi(tSh),
        dYi: toYi(dSh),
        totYi: toYi(totSh),
      });
    }
  }

  // Build stocks-latest.json AND both fine-grained & official sector buckets
  const stocksOut = {};
  const fineSectorAcc = new Map();
  const officialSectorAcc = new Map();

  const accumulateSector = (accMap, sectorName, industryCode, meta, s1, tot5, f5Yi, t5Yi, d5Yi, tot5Yi, tot20Yi, abs20Yi) => {
    if (!accMap.has(sectorName)) {
      accMap.set(sectorName, {
        name: sectorName,
        industryCode: industryCode || '20',
        stockCount: 0,
        buyCount1d: 0,
        sellCount1d: 0,
        buyCount5d: 0,
        sellCount5d: 0,
        f1Yi: 0,
        t1Yi: 0,
        d1Yi: 0,
        net1dYi: 0,
        f5Yi: 0,
        t5Yi: 0,
        d5Yi: 0,
        net5dYi: 0,
        net20dYi: 0,
        abs20dYi: 0,
        stocks: [],
      });
    }
    const sec = accMap.get(sectorName);
    sec.stockCount++;
    if (s1.totLots > 0) sec.buyCount1d++;
    else if (s1.totLots < 0) sec.sellCount1d++;
    if (tot5 > 0) sec.buyCount5d++;
    else if (tot5 < 0) sec.sellCount5d++;
    sec.f1Yi += s1.fYi;
    sec.t1Yi += s1.tYi;
    sec.d1Yi += s1.dYi;
    sec.net1dYi += s1.totYi;
    sec.f5Yi += f5Yi;
    sec.t5Yi += t5Yi;
    sec.d5Yi += d5Yi;
    sec.net5dYi += tot5Yi;
    sec.net20dYi += tot20Yi;
    sec.abs20dYi += abs20Yi;
    sec.stocks.push({
      code: meta.code,
      name: meta.name,
      market: meta.market,
      industry: meta.industry,
      sector: meta.fineSector,
      close: meta.close,
      pct: round(meta.pct, 2),
      tot1Lots: s1.totLots,
      tot1Yi: round(s1.totYi, 2),
      tot5Lots: tot5,
      tot5Yi: round(tot5Yi, 2),
    });
  };

  for (const [code, meta] of stockMeta.entries()) {
    const ser = stockSeriesMap.get(code) || [];
    const s1 = ser[ser.length - 1] || { fLots: 0, tLots: 0, dLots: 0, totLots: 0, fYi: 0, tYi: 0, dYi: 0, totYi: 0 };
    const s5 = ser.slice(-5);
    const s20 = ser.slice(-20);

    const sumKey = (arr, k) => arr.reduce((acc, x) => acc + (x[k] || 0), 0);
    const f5 = sumKey(s5, 'fLots');
    const t5 = sumKey(s5, 'tLots');
    const d5 = sumKey(s5, 'dLots');
    const tot5 = sumKey(s5, 'totLots');
    const f5Yi = sumKey(s5, 'fYi');
    const t5Yi = sumKey(s5, 'tYi');
    const d5Yi = sumKey(s5, 'dYi');
    const tot5Yi = sumKey(s5, 'totYi');

    const f20 = sumKey(s20, 'fLots');
    const t20 = sumKey(s20, 'tLots');
    const d20 = sumKey(s20, 'dLots');
    const tot20 = sumKey(s20, 'totLots');
    const tot20Yi = sumKey(s20, 'totYi');
    const abs20Yi = s20.reduce((acc, x) => acc + Math.abs(x.totYi || 0), 0);

    stocksOut[code] = {
      n: meta.name,
      m: meta.market,
      ind: meta.industry,
      sec: meta.fineSector,
      f1: s1.fLots,
      t1: s1.tLots,
      d1: s1.dLots,
      tot1: s1.totLots,
      f1Yi: round(s1.fYi, 2),
      t1Yi: round(s1.tYi, 2),
      d1Yi: round(s1.dYi, 2),
      tot1Yi: round(s1.totYi, 2),
      f5,
      t5,
      d5,
      tot5,
      tot5Yi: round(tot5Yi, 2),
      f20,
      t20,
      d20,
      tot20,
      tot20Yi: round(tot20Yi, 2),
      st: [
        computeStreak(s20.map((x) => x.fLots)),
        computeStreak(s20.map((x) => x.tLots)),
        computeStreak(s20.map((x) => x.dLots)),
        computeStreak(s20.map((x) => x.totLots)),
      ],
      // Compact 20-day series: [MM-DD, fLots, tLots, dLots, totLots, totYi]
      s: s20.map((x) => [x.date.slice(5), x.fLots, x.tLots, x.dLots, x.totLots, round(x.totYi, 2)]),
    };

    if (!meta.excludeFromSectorBoard) {
      accumulateSector(fineSectorAcc, meta.fineSector, meta.industryCode, meta, s1, tot5, f5Yi, t5Yi, d5Yi, tot5Yi, tot20Yi, abs20Yi);
      accumulateSector(officialSectorAcc, meta.industry, meta.industryCode, meta, s1, tot5, f5Yi, t5Yi, d5Yi, tot5Yi, tot20Yi, abs20Yi);
    }
  }

  const finalizeSectors = (accMap) => {
    const out = [];
    for (const sec of accMap.values()) {
      if (sec.stockCount < 2) continue;
      const avg5dYi = sec.net5dYi / n5;
      const avg20dYi = sec.net20dYi / n20;
      const accelYiPerDay = avg5dYi - avg20dYi;
      let quadrant = 'receding';
      if (sec.net5dYi > 0 && accelYiPerDay > 0) quadrant = 'accelerate';
      else if (sec.net5dYi > 0 && accelYiPerDay <= 0) quadrant = 'weaken';
      else if (sec.net5dYi <= 0 && accelYiPerDay > 0) quadrant = 'bottoming';

      const by5Desc = [...sec.stocks].sort((a, b) => b.tot5Yi - a.tot5Yi);
      const by1Desc = [...sec.stocks].sort((a, b) => b.tot1Yi - a.tot1Yi);

      out.push({
        name: sec.name,
        industryCode: sec.industryCode,
        stockCount: sec.stockCount,
        buyCount1d: sec.buyCount1d,
        sellCount1d: sec.sellCount1d,
        buyCount5d: sec.buyCount5d,
        sellCount5d: sec.sellCount5d,
        quadrant,
        net1dYi: round(sec.net1dYi, 2),
        net5dYi: round(sec.net5dYi, 2),
        net20dYi: round(sec.net20dYi, 2),
        avg5dYi: round(avg5dYi, 2),
        avg20dYi: round(avg20dYi, 2),
        accelYiPerDay: round(accelYiPerDay, 2),
        abs20dYi: round(sec.abs20dYi, 2),
        breakdown1d: {
          foreignYi: round(sec.f1Yi, 2),
          trustYi: round(sec.t1Yi, 2),
          dealerYi: round(sec.d1Yi, 2),
          totalYi: round(sec.net1dYi, 2),
        },
        breakdown5d: {
          foreignYi: round(sec.f5Yi, 2),
          trustYi: round(sec.t5Yi, 2),
          dealerYi: round(sec.d5Yi, 2),
          totalYi: round(sec.net5dYi, 2),
        },
        topBuyers5d: by5Desc.filter((x) => x.tot5Yi > 0).slice(0, 5),
        topSellers5d: [...by5Desc].reverse().filter((x) => x.tot5Yi < 0).slice(0, 5),
        topBuyers1d: by1Desc.filter((x) => x.tot1Yi > 0).slice(0, 5),
        topSellers1d: [...by1Desc].reverse().filter((x) => x.tot1Yi < 0).slice(0, 5),
      });
    }
    out.sort((a, b) => Math.abs(b.net5dYi) - Math.abs(a.net5dYi));
    return out;
  };

  const countQuadrants = (list) => ({
    accelerate: list.filter((s) => s.quadrant === 'accelerate').length,
    weaken: list.filter((s) => s.quadrant === 'weaken').length,
    bottoming: list.filter((s) => s.quadrant === 'bottoming').length,
    receding: list.filter((s) => s.quadrant === 'receding').length,
  });

  const sectors = finalizeSectors(fineSectorAcc);
  const officialSectors = finalizeSectors(officialSectorAcc);

  // Market-wide top institutional movers
  const allStockFlows = [];
  for (const sec of fineSectorAcc.values()) {
    for (const st of sec.stocks) {
      allStockFlows.push({ ...st, industry: st.sector || st.industry });
    }
  }
  const topStocks1dBuy = [...allStockFlows].sort((a, b) => b.tot1Yi - a.tot1Yi).slice(0, 10);
  const topStocks1dSell = [...allStockFlows].sort((a, b) => a.tot1Yi - b.tot1Yi).slice(0, 10);
  const topStocks5dBuy = [...allStockFlows].sort((a, b) => b.tot5Yi - a.tot5Yi).slice(0, 10);
  const topStocks5dSell = [...allStockFlows].sort((a, b) => a.tot5Yi - b.tot5Yi).slice(0, 10);

  // Market-level BFI82U summary + 10d history
  const marketHistory = validDays.slice(-10).map((d) => ({
    date: d.date,
    ...(d.market || { foreignYi: 0, trustYi: 0, dealerYi: 0, totalYi: 0 }),
  }));
  const marketLatest = latestDay.market || { foreignYi: 0, trustYi: 0, dealerYi: 0, totalYi: 0 };
  const market5d = last5Days.reduce(
    (acc, d) => {
      const m = d.market || { foreignYi: 0, trustYi: 0, dealerYi: 0, totalYi: 0 };
      acc.foreignYi += m.foreignYi;
      acc.trustYi += m.trustYi;
      acc.dealerYi += m.dealerYi;
      acc.totalYi += m.totalYi;
      return acc;
    },
    { foreignYi: 0, trustYi: 0, dealerYi: 0, totalYi: 0 }
  );

  const sectorFlowPayload = {
    schema: 'shitou-sector-chips-v1',
    tradeDate: latestDay.date,
    dates: validDays.map((d) => d.date),
    generatedAt: new Date().toISOString(),
    sources: {
      twseMarket: 'TWSE BFI82U 三大法人買賣金額統計表',
      twseStocks: 'TWSE T86 三大法人買賣超日報',
      tpexStocks: 'TPEx 三大法人買賣明細資訊',
    },
    marketSummary: {
      latest: marketLatest,
      sum5d: {
        foreignYi: round(market5d.foreignYi, 2),
        trustYi: round(market5d.trustYi, 2),
        dealerYi: round(market5d.dealerYi, 2),
        totalYi: round(market5d.totalYi, 2),
      },
      history10d: marketHistory,
    },
    quadrantCounts: countQuadrants(sectors),
    sectors,
    officialQuadrantCounts: countQuadrants(officialSectors),
    officialSectors,
    topStocks: {
      buy1d: topStocks1dBuy,
      sell1d: topStocks1dSell,
      buy5d: topStocks5dBuy,
      sell5d: topStocks5dSell,
    },
  };

  const stocksPayload = {
    schema: 'shitou-stock-chips-v1',
    tradeDate: latestDay.date,
    dates: validDays.map((d) => d.date),
    generatedAt: new Date().toISOString(),
    stockCount: Object.keys(stocksOut).length,
    stocks: stocksOut,
  };

  fs.mkdirSync(path.dirname(SECTOR_OUT), { recursive: true });
  fs.writeFileSync(SECTOR_OUT, JSON.stringify(sectorFlowPayload, null, 2) + '\n', 'utf8');
  fs.writeFileSync(STOCKS_OUT, JSON.stringify(stocksPayload), 'utf8');

  console.log(
    JSON.stringify(
      {
        ok: true,
        tradeDate: latestDay.date,
        daysFetched: validDays.length,
        marketLatest,
        quadrantCounts: sectorFlowPayload.quadrantCounts,
        sectorCount: sectors.length,
        stockCount: stocksPayload.stockCount,
        sectorFileKB: Math.round(fs.statSync(SECTOR_OUT).size / 1024),
        stocksFileKB: Math.round(fs.statSync(STOCKS_OUT).size / 1024),
        top3Buy5dSectors: [...sectors]
          .sort((a, b) => b.net5dYi - a.net5dYi)
          .slice(0, 3)
          .map((s) => `${s.name} (${s.net5dYi > 0 ? '+' : ''}${s.net5dYi}億)`),
        top3Sell5dSectors: [...sectors]
          .sort((a, b) => a.net5dYi - b.net5dYi)
          .slice(0, 3)
          .map((s) => `${s.name} (${s.net5dYi}億)`),
      },
      null,
      2
    )
  );
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
