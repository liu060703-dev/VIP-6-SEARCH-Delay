'use strict';
/**
 * 孫悟空STOCK 9.2LX｜台股 ETF 每日持股異動（新購買／加碼／減碼／出清）官方盤後更新腳本
 *
 * 資料來源（全官方公開盤後介面，零模擬、零編造）：
 * 1. 元大投信 Official PCF/Daily API (0050 / 0056 / 00713 / 00940 / 00850 / 0051)
 * 2. 群益投信 Official CFWeb /api/etf/buyback (00982A / 00992A / 00415A / 00919 / 00923 / 00927 / 00946)
 * 3. 復華投信 Official /api/assetsExcel (00991A / 00418A / 00929 / 00731)
 * 4. 野村投信 Official /API/ETFAPI/api/Fund/GetFundAssets (00980A / 00985A / 00999A / 00935 / 00944)
 * 5. 統一投信 Official /ETF/Fund/Info (00981A / 00939) — 累積每日快照供次日自動比對
 * 6. 臺灣證券交易所 T86 (selectType=0099P) 官方盤後 ETF 三大法人買賣超
 *
 * 輸出：
 * - data/etf/days/YYYY-MM-DD.json.gz  (每日原始持股快照封存)
 * - data/etf/holdings-latest.json     (前端「ETF持股」分頁讀取之彙整＋個股異動檔)
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { classifyStockSector } = require('./lib/sector-taxonomy-v1.cjs');

const ROOT = path.resolve(__dirname, '..');
const MARKET_LATEST_PATH = path.join(ROOT, 'data/market/latest.json');
const CHIPS_STOCKS_PATH = path.join(ROOT, 'data/chips/stocks-latest.json');
const ETF_DIR = path.join(ROOT, 'data/etf');
const ETF_DAYS_DIR = path.join(ETF_DIR, 'days');
const ETF_OUT_PATH = path.join(ETF_DIR, 'holdings-latest.json');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Tracked major Taiwan equity ETFs (Active + Mega Passive / High-Dividend)
const ETF_UNIVERSE = [
  // ---- Active Taiwan Equity ETFs (主動式台股 ETF — 每日換股最活絡) ----
  { code: '00982A', name: '主動群益台灣強棒', issuer: '群益投信', category: 'active', provider: 'capital', fundId: '399' },
  { code: '00992A', name: '主動群益科技創新', issuer: '群益投信', category: 'active', provider: 'capital', fundId: '500' },
  { code: '00415A', name: '主動群益核心50', issuer: '群益投信', category: 'active', provider: 'capital', fundId: '504' },
  { code: '00980A', name: '主動野村臺灣優選', issuer: '野村投信', category: 'active', provider: 'nomura' },
  { code: '00985A', name: '主動野村台灣50', issuer: '野村投信', category: 'active', provider: 'nomura' },
  { code: '00999A', name: '主動野村臺灣高息', issuer: '野村投信', category: 'active', provider: 'nomura' },
  { code: '00991A', name: '主動復華未來50', issuer: '復華投信', category: 'active', provider: 'fuhhwa', fuhhwaId: 'ETF23' },
  { code: '00418A', name: '主動復華台灣新星', issuer: '復華投信', category: 'active', provider: 'fuhhwa', fuhhwaId: 'ETF27' },
  { code: '00981A', name: '主動統一台股增長', issuer: '統一投信', category: 'active', provider: 'ezmoney', ezCode: '49YTW' },

  // ---- Mega Passive & High-Dividend Taiwan Equity ETFs ----
  { code: '0050', name: '元大台灣50', issuer: '元大投信', category: 'passive', provider: 'yuanta' },
  { code: '0056', name: '元大高股息', issuer: '元大投信', category: 'passive', provider: 'yuanta' },
  { code: '00713', name: '元大台灣高息低波', issuer: '元大投信', category: 'passive', provider: 'yuanta' },
  { code: '00940', name: '元大台灣價值高息', issuer: '元大投信', category: 'passive', provider: 'yuanta' },
  { code: '00850', name: '元大臺灣ESG永續', issuer: '元大投信', category: 'passive', provider: 'yuanta' },
  { code: '00919', name: '群益台灣精選高息', issuer: '群益投信', category: 'passive', provider: 'capital', fundId: '195' },
  { code: '00923', name: '群益台ESG低碳50', issuer: '群益投信', category: 'passive', provider: 'capital', fundId: '365' },
  { code: '00927', name: '群益半導體收益', issuer: '群益投信', category: 'passive', provider: 'capital', fundId: '366' },
  { code: '00946', name: '群益科技高息成長', issuer: '群益投信', category: 'passive', provider: 'capital', fundId: '388' },
  { code: '00929', name: '復華台灣科技優息', issuer: '復華投信', category: 'passive', provider: 'fuhhwa', fuhhwaId: 'ETF21' },
  { code: '00731', name: '復華富時高息低波', issuer: '復華投信', category: 'passive', provider: 'fuhhwa', fuhhwaId: 'ETF08' },
  { code: '00935', name: '野村臺灣新科技50', issuer: '野村投信', category: 'passive', provider: 'nomura' },
  { code: '00944', name: '野村趨勢動能高息', issuer: '野村投信', category: 'passive', provider: 'nomura' },
  { code: '00939', name: '統一台灣高息動能', issuer: '統一投信', category: 'passive', provider: 'ezmoney', ezCode: '44YTW' },
];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const parseNum = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const s = String(v ?? '').replace(/[,%\s]/g, '');
  if (!s || s === '-' || s === '--') return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};

function normalizeDateIso(raw) {
  const s = String(raw || '').trim();
  const m1 = s.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (m1) return `${m1[1]}-${m1[2].padStart(2, '0')}-${m1[3].padStart(2, '0')}`;
  const m2 = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m2) return `${m2[1]}-${m2[2]}-${m2[3]}`;
  return '';
}

function isoToCompact(iso) {
  return String(iso || '').replace(/-/g, '');
}

function shiftIsoDate(iso, daysDelta) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + daysDelta));
  return dt.toISOString().slice(0, 10);
}

function isTwEquityCode(code) {
  return /^[1-9]\d{3}$/.test(String(code || '').trim());
}

function loadMarketLookup() {
  const map = new Map();
  let tradeDate = '';
  let recentDates = [];

  if (fs.existsSync(MARKET_LATEST_PATH)) {
    const latest = JSON.parse(fs.readFileSync(MARKET_LATEST_PATH, 'utf8'));
    tradeDate = normalizeDateIso(latest.tradeDateIso || latest.tradeDate || '');
    const list = Array.isArray(latest.rows) ? latest.rows : Array.isArray(latest.stocks) ? latest.stocks : [];
    for (const r of list) {
      const code = String(r.code || '').trim();
      if (!code) continue;
      const cls = classifyStockSector(code, r.industryName || r.industry, r.industryCode);
      map.set(code, {
        name: String(r.name || '').trim(),
        market: String(r.market || '').toUpperCase() === 'TPEX' ? 'TPEX' : 'TWSE',
        industry: cls.officialIndustry,
        sector: cls.fineSector,
        close: parseNum(r.close),
        pct: round2(parseNum(r.changePct ?? r.pct)),
      });
    }
  }

  if (fs.existsSync(CHIPS_STOCKS_PATH)) {
    const chips = JSON.parse(fs.readFileSync(CHIPS_STOCKS_PATH, 'utf8'));
    if (!tradeDate && chips.tradeDate) tradeDate = normalizeDateIso(chips.tradeDate);
    for (const [code, st] of Object.entries(chips.stocks || {})) {
      if (!map.has(code)) {
        const cls = classifyStockSector(code, st.ind);
        map.set(code, {
          name: st.n || code,
          market: st.m === 'TPEX' ? 'TPEX' : 'TWSE',
          industry: cls.officialIndustry,
          sector: st.sec || cls.fineSector,
          close: parseNum(st.c),
          pct: round2(parseNum(st.p)),
        });
      } else {
        const cur = map.get(code);
        if (!cur.close && st.c) cur.close = parseNum(st.c);
        if (st.sec) cur.sector = st.sec;
      }
    }
  }

  // Pull verified recent trading dates from chips sector-flow.json if present
  const sfPath = path.join(ROOT, 'data/chips/sector-flow.json');
  if (fs.existsSync(sfPath)) {
    const sf = JSON.parse(fs.readFileSync(sfPath, 'utf8'));
    if (Array.isArray(sf.dates) && sf.dates.length) {
      recentDates = sf.dates.map(normalizeDateIso).filter(Boolean);
      if (!tradeDate) tradeDate = recentDates[recentDates.length - 1];
    }
  }
  if (!recentDates.length && tradeDate) {
    // Fallback weekday sequence
    for (let i = 7; i >= 0; i--) {
      const d = shiftIsoDate(tradeDate, -i);
      const wd = new Date(d + 'T00:00:00Z').getUTCDay();
      if (wd !== 0 && wd !== 6) recentDates.push(d);
    }
  }
  return { map, tradeDate, recentDates };
}

// ---- Minimal pure-Node XLSX reader (zero external dependencies) ----
function readXlsxRows(buf) {
  if (!buf || buf.length < 30 || buf[0] !== 0x50 || buf[1] !== 0x4b) return [];
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const lfh = buf.readUInt32LE(pos + 42);
    const name = buf.slice(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (name === 'xl/worksheets/sheet1.xml' || name === 'xl/sharedStrings.xml') {
      const lName = buf.readUInt16LE(lfh + 26);
      const lExtra = buf.readUInt16LE(lfh + 28);
      const start = lfh + 30 + lName + lExtra;
      const slice = buf.slice(start, start + compSize);
      files[name] = method === 8 ? zlib.inflateRawSync(slice).toString('utf8') : slice.toString('utf8');
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  const ssXml = files['xl/sharedStrings.xml'] || '';
  const shared = [...ssXml.matchAll(/<(?:x:)?si>([\s\S]*?)<\/(?:x:)?si>/g)].map((m) =>
    [...m[1].matchAll(/<(?:x:)?t[^>]*>([\s\S]*?)<\/(?:x:)?t>/g)].map((t) => t[1]).join('')
  );
  const sheetXml = files['xl/worksheets/sheet1.xml'] || '';
  const rows = [];
  for (const rm of sheetXml.matchAll(/<(?:x:)?row\b[^>]*>([\s\S]*?)<\/(?:x:)?row>/g)) {
    const cells = [];
    for (const cm of rm[1].matchAll(/<(?:x:)?c\b([^>]*)>([\s\S]*?)<\/(?:x:)?c>/g)) {
      const attrs = cm[1];
      const inner = cm[2];
      const isShared = /\bt="s"/.test(attrs);
      const isInline = /\bt="inlineStr"/.test(attrs);
      if (isInline) {
        cells.push([...inner.matchAll(/<(?:x:)?t[^>]*>([\s\S]*?)<\/(?:x:)?t>/g)].map((t) => t[1]).join(''));
      } else {
        const v = inner.match(/<(?:x:)?v>([\s\S]*?)<\/(?:x:)?v>/)?.[1] ?? '';
        cells.push(isShared ? shared[Number(v)] ?? '' : v);
      }
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

// ---- Provider 1: Yuanta Official PCF/Daily API ----
// Note: omitting `date` returns latest PCF (`trandate=T`). Passing `date=YYYYMMDD` returns the trading day PRIOR to that date (e.g. date=20261127 -> trandate=20261126).
async function fetchYuantaSnapshot(etf, queryDateCompact) {
  const qs = queryDateCompact
    ? `APIType=ETFAPI&CompanyName=YUANTAFUNDS&FuncId=PCF/Daily&ticker=${encodeURIComponent(etf.code)}&date=${queryDateCompact}`
    : `APIType=ETFAPI&CompanyName=YUANTAFUNDS&FuncId=PCF/Daily&ticker=${encodeURIComponent(etf.code)}`;
  const url = `https://etfapi.yuantaetfs.com/ectranslation/api/bridge?${qs}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Yuanta HTTP ${res.status}`);
  const j = await res.json();
  if (!j?.PCF || !Array.isArray(j?.FundWeights?.StockWeights)) return null;
  const date = normalizeDateIso(j.PCF.trandate);
  const holdings = {};
  for (const s of j.FundWeights.StockWeights) {
    const code = String(s.code || '').trim();
    if (!isTwEquityCode(code)) continue;
    const shares = Math.round(parseNum(s.qty));
    if (shares <= 0) continue;
    holdings[code] = {
      name: String(s.name || '').trim(),
      shares,
      weight: round3(parseNum(s.weights)),
    };
  }
  return {
    date,
    nav: round2(parseNum(j.PCF.nav)),
    aumYi: round2(parseNum(j.PCF.totalav) / 1e8),
    holdings,
  };
}

// ---- Provider 2: Capital (群益投信) Official CFWeb /api/etf/buyback ----
async function fetchCapitalSnapshot(etf, isoDate) {
  const res = await fetch('https://www.capitalfund.com.tw/CFWeb/api/etf/buyback', {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fundId: String(etf.fundId), date: isoDate }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`Capital HTTP ${res.status}`);
  const j = await res.json();
  if (j.code !== 200 || !j.data || !Array.isArray(j.data.stocks)) return null;
  const pcf = j.data.pcf || {};
  const date = normalizeDateIso(pcf.date1 || j.data.stocks[0]?.date1 || isoDate);
  const holdings = {};
  for (const s of j.data.stocks) {
    const code = String(s.stocNo || '').trim();
    if (!isTwEquityCode(code)) continue;
    const shares = Math.round(parseNum(s.share));
    if (shares <= 0) continue;
    holdings[code] = {
      name: String(s.stocName || '').trim(),
      shares,
      weight: round3(parseNum(s.weight ?? s.weightRound)),
    };
  }
  const navTotal = parseNum(pcf.nav);
  const totUnit = parseNum(pcf.totUnit);
  const navPerUnit = totUnit > 0 ? round2(navTotal / totUnit) : round2(parseNum(pcf.navPerUnit));
  return {
    date,
    nav: navPerUnit,
    aumYi: round2(navTotal / 1e8),
    holdings,
  };
}

// ---- Provider 3: FuhHwa (復華投信) Official /api/assetsExcel ----
async function fetchFuhHwaSnapshot(etf, isoDate) {
  const compact = isoToCompact(isoDate);
  const url = `https://www.fhtrust.com.tw/api/assetsExcel/${encodeURIComponent(etf.fuhhwaId)}/${compact}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  const rows = readXlsxRows(buf);
  if (!rows.length) return null;
  let date = isoDate;
  let nav = 0;
  let aumYi = 0;
  const holdings = {};
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const c0 = String(r[0] || '').trim();
    if (c0.startsWith('日期:')) {
      const parsed = normalizeDateIso(c0);
      if (parsed) date = parsed;
    } else if (c0 === '基金資產淨值' && rows[i + 1]) {
      aumYi = round2(parseNum(rows[i + 1][0]) / 1e8);
    } else if (c0 === '基金每單位淨值' && rows[i + 1]) {
      nav = round2(parseNum(rows[i + 1][0]));
    } else if (isTwEquityCode(c0) && r.length >= 5) {
      const shares = Math.round(parseNum(r[2]));
      if (shares <= 0) continue;
      holdings[c0] = {
        name: String(r[1] || '').trim(),
        shares,
        weight: round3(parseNum(r[4])),
      };
    }
  }
  if (!Object.keys(holdings).length) return null;
  return { date, nav, aumYi, holdings };
}

// ---- Provider 4: Nomura (野村投信) Official /API/ETFAPI/api/Fund/GetFundAssets ----
async function fetchNomuraSnapshot(etf, isoDate) {
  const res = await fetch('https://www.nomurafunds.com.tw/API/ETFAPI/api/Fund/GetFundAssets', {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/json' },
    body: JSON.stringify({ FundID: etf.code, SearchDate: isoDate }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`Nomura HTTP ${res.status}`);
  const j = await res.json();
  const data = j?.Entries?.Data;
  if (!data || !Array.isArray(data.Table)) return null;
  const fa = data.FundAsset || {};
  const date = normalizeDateIso(fa.NavDate || isoDate);
  const stockTable = data.Table.find((t) => /股票/.test(t.TableTitle || '')) || data.Table[0];
  const holdings = {};
  for (const row of stockTable?.Rows || []) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const code = String(row[0] || '').trim();
    if (!isTwEquityCode(code)) continue;
    const shares = Math.round(parseNum(row[2]));
    if (shares <= 0) continue;
    holdings[code] = {
      name: String(row[1] || '').trim(),
      shares,
      weight: round3(parseNum(row[3])),
    };
  }
  if (!Object.keys(holdings).length) return null;
  return {
    date,
    nav: round2(parseNum(fa.Nav)),
    aumYi: round2(parseNum(fa.Aum) / 1e8),
    holdings,
  };
}

// ---- Provider 5: EZMoney (統一投信) Official /ETF/Fund/Info (HTML-encoded JSON) ----
let ezCookieCache = '';
async function getEzMoneyCookie() {
  if (ezCookieCache) return ezCookieCache;
  const r = await fetch('https://www.ezmoney.com.tw/ETF/Fund/Index', {
    headers: { 'User-Agent': UA },
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });
  ezCookieCache = (r.headers.get('set-cookie') || '').split(';')[0];
  return ezCookieCache;
}

async function fetchEzMoneyLatest(etf) {
  const cookie = await getEzMoneyCookie();
  const res = await fetch(`https://www.ezmoney.com.tw/ETF/Fund/Info?fundCode=${encodeURIComponent(etf.ezCode)}`, {
    headers: { 'User-Agent': UA, Cookie: cookie },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return null;
  const html = await res.text();
  const m = html.match(/data-content="([^"]*DetailCode[^"]*)"/);
  if (!m) return null;
  const decoded = m[1]
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'");
  const arr = JSON.parse(decoded);
  const holdings = {};
  let date = '';
  let totalAmount = 0;
  for (const item of arr) {
    if (item.AssetCode !== 'ST') continue;
    const code = String(item.DetailCode || '').trim();
    if (!isTwEquityCode(code)) continue;
    const shares = Math.round(parseNum(item.Share));
    if (shares <= 0) continue;
    if (!date && item.TranDate) date = normalizeDateIso(item.TranDate);
    totalAmount += parseNum(item.Amount);
    holdings[code] = {
      name: String(item.DetailName || '').trim(),
      shares,
      weight: round3(parseNum(item.NavRate)),
    };
  }
  if (!date) {
    const dm = html.match(/(\d{4}[\/\-]\d{2}[\/\-]\d{2})/);
    if (dm) date = normalizeDateIso(dm[1]);
  }
  if (!Object.keys(holdings).length) return null;
  return {
    date,
    nav: 0,
    aumYi: round2(totalAmount / 1e8),
    holdings,
  };
}

// ---- Provider 6: TWSE T86 (selectType=0099P) Official ETF Three-Institutions Buy/Sell ----
async function fetchTwseEtfInst(tradeDate) {
  const map = new Map();
  try {
    const compact = isoToCompact(tradeDate);
    const url = `https://www.twse.com.tw/rwd/zh/fund/T86?response=json&date=${compact}&selectType=0099P`;
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) return map;
    const j = await res.json();
    if (j.stat !== 'OK' || !Array.isArray(j.data)) return map;
    for (const row of j.data) {
      const code = String(row[0] || '').trim();
      if (!code) continue;
      const foreignLots = Math.round((parseNum(row[4]) + parseNum(row[7])) / 1000);
      const trustLots = Math.round(parseNum(row[10]) / 1000);
      const dealerLots = Math.round(parseNum(row[11]) / 1000);
      const totalLots = Math.round(parseNum(row[18]) / 1000);
      map.set(code, { foreignLots, trustLots, dealerLots, totalLots });
    }
  } catch (err) {
    console.warn('[etf] TWSE T86 0099P fetch warning:', err.message);
  }
  return map;
}

function loadArchivedDay(isoDate) {
  const fp = path.join(ETF_DAYS_DIR, `${isoDate}.json.gz`);
  if (!fs.existsSync(fp)) return null;
  try {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(fp)).toString('utf8'));
  } catch (_) {
    return null;
  }
}

function saveArchivedDay(isoDate, snapshotObj) {
  if (!isoDate) return;
  fs.mkdirSync(ETF_DAYS_DIR, { recursive: true });
  const fp = path.join(ETF_DAYS_DIR, `${isoDate}.json.gz`);
  fs.writeFileSync(fp, zlib.gzipSync(JSON.stringify(snapshotObj)));
}

async function fetchEtfPair(etf, latestDate, prevDatesCandidates, prevArchive) {
  let curr = null;
  let prev = null;

  try {
    if (etf.provider === 'yuanta') {
      curr = await fetchYuantaSnapshot(etf, '');
      if (curr?.date) {
        prev = await fetchYuantaSnapshot(etf, isoToCompact(curr.date));
        // Guard against duplicate date
        if (prev && prev.date === curr.date) {
          prev = await fetchYuantaSnapshot(etf, isoToCompact(prevDatesCandidates[0] || shiftIsoDate(curr.date, -1)));
        }
      }
    } else if (etf.provider === 'capital') {
      curr = await fetchCapitalSnapshot(etf, latestDate);
      for (const pd of prevDatesCandidates) {
        if (curr?.date && pd >= curr.date) continue;
        const cand = await fetchCapitalSnapshot(etf, pd);
        if (cand && Object.keys(cand.holdings).length && cand.date !== curr?.date) {
          prev = cand;
          break;
        }
      }
    } else if (etf.provider === 'fuhhwa') {
      curr = await fetchFuhHwaSnapshot(etf, latestDate);
      for (const pd of prevDatesCandidates) {
        if (curr?.date && pd >= curr.date) continue;
        const cand = await fetchFuhHwaSnapshot(etf, pd);
        if (cand && Object.keys(cand.holdings).length && cand.date !== curr?.date) {
          prev = cand;
          break;
        }
      }
    } else if (etf.provider === 'nomura') {
      curr = await fetchNomuraSnapshot(etf, latestDate);
      for (const pd of prevDatesCandidates) {
        if (curr?.date && pd >= curr.date) continue;
        const cand = await fetchNomuraSnapshot(etf, pd);
        if (cand && Object.keys(cand.holdings).length && cand.date !== curr?.date) {
          prev = cand;
          break;
        }
      }
    } else if (etf.provider === 'ezmoney') {
      curr = await fetchEzMoneyLatest(etf);
      if (prevArchive?.etfs?.[etf.code] && prevArchive.date !== curr?.date) {
        prev = prevArchive.etfs[etf.code];
      }
    }
  } catch (err) {
    console.warn(`[etf] ${etf.code} (${etf.provider}) fetch failed:`, err.message);
  }

  return { curr, prev };
}

function diffHoldings(curr, prev, marketMap) {
  const currMap = curr?.holdings || {};
  const prevMap = prev?.holdings || {};
  const hasDiff = Boolean(prev && Object.keys(prevMap).length > 0 && prev.date !== curr?.date);
  const allCodes = new Set([...Object.keys(currMap), ...(hasDiff ? Object.keys(prevMap) : [])]);

  const changes = { new: [], add: [], reduce: [], exit: [] };
  const counts = { new: 0, add: 0, reduce: 0, exit: 0, hold: 0 };
  const topHoldings = [];

  for (const code of allCodes) {
    const c = currMap[code] || null;
    const p = hasDiff ? prevMap[code] || null : null;
    const currShares = c ? c.shares : 0;
    const prevShares = p ? p.shares : 0;
    const deltaShares = hasDiff ? currShares - prevShares : 0;
    const currLots = Math.round(currShares / 1000);
    const prevLots = Math.round(prevShares / 1000);
    const deltaLots = hasDiff ? Math.round(deltaShares / 1000) : 0;
    const currWeight = c ? c.weight : 0;
    const prevWeight = p ? p.weight : 0;
    const deltaWeight = hasDiff ? round3(currWeight - prevWeight) : 0;

    const mk = marketMap.get(code) || {};
    const name = mk.name || c?.name || p?.name || code;
    const close = mk.close || 0;
    const pct = mk.pct || 0;
    const deltaYi = close > 0 ? round2((deltaShares * close) / 1e8) : 0;

    let action = 'hold';
    if (hasDiff) {
      if (prevShares === 0 && currShares > 0) action = 'new';
      else if (prevShares > 0 && currShares === 0) action = 'exit';
      else if (deltaLots > 0 && currLots > prevLots) action = 'add';
      else if (deltaLots < 0 && currLots < prevLots) action = 'reduce';
    }

    if (hasDiff) counts[action]++;

    const item = {
      code,
      name,
      market: mk.market || 'TWSE',
      industry: mk.industry || '其他',
      sector: mk.sector || mk.industry || '其他',
      close,
      pct,
      prevLots,
      currLots,
      deltaLots,
      deltaYi,
      prevWeight,
      currWeight,
      deltaWeight,
      action,
    };

    if (action !== 'hold') {
      changes[action].push(item);
    }
    if (currShares > 0) {
      topHoldings.push({
        code,
        name,
        market: item.market,
        sector: item.sector,
        close,
        pct,
        lots: currLots,
        weight: currWeight,
        deltaLots,
        deltaYi,
        action,
      });
    }
  }

  for (const key of ['new', 'add', 'reduce', 'exit']) {
    changes[key].sort((a, b) => Math.abs(b.deltaYi) - Math.abs(a.deltaYi) || Math.abs(b.deltaLots) - Math.abs(a.deltaLots));
  }
  topHoldings.sort((a, b) => b.weight - a.weight || b.lots - a.lots);

  return {
    hasDiff,
    counts,
    changes,
    topHoldings: topHoldings.slice(0, 20),
    totalHoldings: Object.keys(currMap).length,
  };
}

function buildCrossEtfSummary(etfEntries) {
  const byStock = new Map();
  const ensure = (item) => {
    let rec = byStock.get(item.code);
    if (!rec) {
      rec = {
        code: item.code,
        name: item.name,
        market: item.market,
        industry: item.industry,
        sector: item.sector,
        close: item.close,
        pct: item.pct,
        newCount: 0,
        addCount: 0,
        reduceCount: 0,
        exitCount: 0,
        netDeltaLots: 0,
        netDeltaYi: 0,
        etfs: [],
      };
      byStock.set(item.code, rec);
    }
    return rec;
  };

  for (const etf of etfEntries) {
    if (!etf.hasDiff) continue;
    for (const action of ['new', 'add', 'reduce', 'exit']) {
      for (const item of etf.changes[action]) {
        const rec = ensure(item);
        rec[`${action}Count`]++;
        rec.netDeltaLots += item.deltaLots;
        rec.netDeltaYi = round2(rec.netDeltaYi + item.deltaYi);
        rec.etfs.push({
          code: etf.code,
          name: etf.name,
          category: etf.category,
          action,
          deltaLots: item.deltaLots,
          deltaYi: item.deltaYi,
          currWeight: item.currWeight,
        });
      }
    }
  }

  const all = [...byStock.values()];
  for (const r of all) {
    r.etfs.sort((a, b) => Math.abs(b.deltaYi) - Math.abs(a.deltaYi));
  }

  const newBuys = all
    .filter((r) => r.newCount > 0)
    .sort((a, b) => b.newCount - a.newCount || b.netDeltaYi - a.netDeltaYi)
    .slice(0, 60);

  const exits = all
    .filter((r) => r.exitCount > 0)
    .sort((a, b) => b.exitCount - a.exitCount || a.netDeltaYi - b.netDeltaYi)
    .slice(0, 60);

  const topAdds = all
    .filter((r) => r.addCount > 0 || r.newCount > 0)
    .filter((r) => r.netDeltaLots > 0)
    .sort((a, b) => b.netDeltaYi - a.netDeltaYi || b.netDeltaLots - a.netDeltaLots)
    .slice(0, 80);

  const topReduces = all
    .filter((r) => r.reduceCount > 0 || r.exitCount > 0)
    .filter((r) => r.netDeltaLots < 0)
    .sort((a, b) => a.netDeltaYi - b.netDeltaYi || a.netDeltaLots - b.netDeltaLots)
    .slice(0, 80);

  return { newBuys, exits, topAdds, topReduces };
}

async function main() {
  const { map: marketMap, tradeDate: marketDate, recentDates } = loadMarketLookup();
  const targetDate = marketDate || recentDates[recentDates.length - 1];
  if (!targetDate) throw new Error('Unable to determine target trade date from market snapshot.');

  // Candidate previous trading dates (most recent first, excluding targetDate)
  const prevCandidates = [...recentDates].filter((d) => d < targetDate).reverse().slice(0, 4);
  if (!prevCandidates.length) prevCandidates.push(shiftIsoDate(targetDate, -1), shiftIsoDate(targetDate, -2), shiftIsoDate(targetDate, -3));

  // Find latest archived day before targetDate (for providers like EZMoney)
  let prevArchive = null;
  if (fs.existsSync(ETF_DAYS_DIR)) {
    const archived = fs
      .readdirSync(ETF_DAYS_DIR)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f))
      .map((f) => f.slice(0, 10))
      .filter((d) => d < targetDate)
      .sort()
      .reverse();
    if (archived.length) prevArchive = loadArchivedDay(archived[0]);
  }

  const [twseInstMap, pairs] = await Promise.all([
    fetchTwseEtfInst(targetDate),
    Promise.all(ETF_UNIVERSE.map((etf) => fetchEtfPair(etf, targetDate, prevCandidates, prevArchive))),
  ]);

  const etfEntries = [];
  const currArchiveMap = {};
  const prevArchiveMap = {};
  let detectedPrevDate = '';

  for (let i = 0; i < ETF_UNIVERSE.length; i++) {
    const meta = ETF_UNIVERSE[i];
    const { curr, prev } = pairs[i];
    if (!curr || !Object.keys(curr.holdings || {}).length) continue;

    currArchiveMap[meta.code] = curr;
    if (prev && Object.keys(prev.holdings || {}).length) {
      prevArchiveMap[meta.code] = prev;
      if (!detectedPrevDate || prev.date > detectedPrevDate) detectedPrevDate = prev.date;
    }

    const diff = diffHoldings(curr, prev, marketMap);
    etfEntries.push({
      code: meta.code,
      name: meta.name,
      issuer: meta.issuer,
      category: meta.category,
      tradeDate: curr.date || targetDate,
      prevDate: diff.hasDiff ? prev.date : null,
      nav: curr.nav || 0,
      aumYi: curr.aumYi || 0,
      totalHoldings: diff.totalHoldings,
      hasDiff: diff.hasDiff,
      twseInst: twseInstMap.get(meta.code) || null,
      counts: diff.counts,
      changes: diff.changes,
      topHoldings: diff.topHoldings,
    });
  }

  if (!etfEntries.length) {
    throw new Error('No ETF holdings could be fetched from any official provider.');
  }

  // Save today's and yesterday's raw archives for permanent daily history
  saveArchivedDay(targetDate, { date: targetDate, etfs: currArchiveMap });
  if (detectedPrevDate && Object.keys(prevArchiveMap).length && !fs.existsSync(path.join(ETF_DAYS_DIR, `${detectedPrevDate}.json.gz`))) {
    saveArchivedDay(detectedPrevDate, { date: detectedPrevDate, etfs: prevArchiveMap });
  }

  // Sort: Active ETFs first (by activity), then Passive ETFs (by AUM desc)
  etfEntries.sort((a, b) => {
    if (a.category !== b.category) return a.category === 'active' ? -1 : 1;
    const actA = a.counts.new * 5 + a.counts.exit * 5 + a.counts.add + a.counts.reduce;
    const actB = b.counts.new * 5 + b.counts.exit * 5 + b.counts.add + b.counts.reduce;
    if (a.category === 'active' && actB !== actA) return actB - actA;
    return b.aumYi - a.aumYi;
  });

  const totals = { new: 0, add: 0, reduce: 0, exit: 0, hold: 0, activeCount: 0, passiveCount: 0, diffReadyCount: 0 };
  for (const e of etfEntries) {
    if (e.category === 'active') totals.activeCount++;
    else totals.passiveCount++;
    if (e.hasDiff) {
      totals.diffReadyCount++;
      totals.new += e.counts.new;
      totals.add += e.counts.add;
      totals.reduce += e.counts.reduce;
      totals.exit += e.counts.exit;
      totals.hold += e.counts.hold;
    }
  }

  const crossEtf = buildCrossEtfSummary(etfEntries);

  const output = {
    schemaVersion: 'ETF_HOLDINGS_V1',
    tradeDate: targetDate,
    prevDate: detectedPrevDate || prevCandidates[0] || null,
    generatedAt: new Date().toISOString(),
    sources: [
      '臺灣證券交易所 T86 (0099P ETF三大法人)',
      '元大投信官方每日 PCF',
      '群益投信官方每日 PCF',
      '復華投信官方每日持股清單',
      '野村投信官方每日資產明細',
      '統一投信官方每日持股清單',
    ],
    summary: {
      etfCount: etfEntries.length,
      ...totals,
    },
    crossEtf,
    etfs: etfEntries,
  };

  fs.mkdirSync(ETF_DIR, { recursive: true });
  fs.writeFileSync(ETF_OUT_PATH, JSON.stringify(output));
  const kb = Math.round(fs.statSync(ETF_OUT_PATH).size / 1024);

  console.log(
    JSON.stringify(
      {
        ok: true,
        tradeDate: output.tradeDate,
        prevDate: output.prevDate,
        fileKB: kb,
        summary: output.summary,
        sampleNewBuys: crossEtf.newBuys.slice(0, 5).map((x) => `${x.code}${x.name}(${x.newCount}檔ETF, +${x.netDeltaLots}張)`),
        sampleExits: crossEtf.exits.slice(0, 5).map((x) => `${x.code}${x.name}(${x.exitCount}檔ETF, ${x.netDeltaLots}張)`),
        sampleTopAdds: crossEtf.topAdds.slice(0, 5).map((x) => `${x.code}${x.name}(+${x.netDeltaYi}億, +${x.netDeltaLots}張)`),
        sampleTopReduces: crossEtf.topReduces.slice(0, 5).map((x) => `${x.code}${x.name}(${x.netDeltaYi}億, ${x.netDeltaLots}張)`),
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('[update-etf-holdings] ERROR:', err);
  process.exit(1);
});
