#!/usr/bin/env node
'use strict';
// Fetches official TWSE (t187ap03_L) + TPEx (mopsfin_t187ap03_O) company paid-in capital
// and listing dates into data/market/company-capital.json for 強化 MACD+.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT_PATH = path.join(ROOT, 'data/market/company-capital.json');
const TWSE_URL = 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L';
const TPEX_URL = 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O';

function parseNtd(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const cleaned = String(raw).replace(/,/g, '').trim();
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function normalizeDate(raw) {
  const s = String(raw || '').replace(/[^\d]/g, '').trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{7}$/.test(s)) {
    const y = Number(s.slice(0, 3)) + 1911;
    return `${String(y).padStart(4, '0')}-${s.slice(3, 5)}-${s.slice(5, 7)}`;
  }
  return null;
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function updateCompanyCapital() {
  const [twseRows, tpexRows] = await Promise.all([fetchJson(TWSE_URL), fetchJson(TPEX_URL)]);
  if (!Array.isArray(twseRows) || twseRows.length < 700) {
    throw new Error(`TWSE company directory incomplete: ${twseRows?.length || 0}`);
  }
  if (!Array.isArray(tpexRows) || tpexRows.length < 500) {
    throw new Error(`TPEx company directory incomplete: ${tpexRows?.length || 0}`);
  }

  const companies = {};
  let twseDate = null;
  let tpexDate = null;
  let validCapitalCount = 0;

  for (const row of twseRows) {
    const code = String(row['公司代號'] || '').trim();
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    const cap = parseNtd(row['實收資本額']);
    const listingDate = normalizeDate(row['上市日期']);
    const d = normalizeDate(row['出表日期']);
    if (d && (!twseDate || d > twseDate)) twseDate = d;
    if (cap !== null) validCapitalCount++;
    companies[code] = {
      name: String(row['公司簡稱'] || row['公司名稱'] || '').trim(),
      market: 'TWSE',
      paidInCapitalNtd: cap,
      listingDate,
    };
  }

  for (const row of tpexRows) {
    const code = String(row.SecuritiesCompanyCode || '').trim();
    if (!/^[1-9]\d{3}$/.test(code)) continue;
    const cap = parseNtd(row['Paidin.Capital.NTDollars'] ?? row.PaidinCapitalNTDollars ?? row['實收資本額']);
    const listingDate = normalizeDate(row.DateOfListing);
    const d = normalizeDate(row.Date);
    if (d && (!tpexDate || d > tpexDate)) tpexDate = d;
    if (cap !== null) validCapitalCount++;
    companies[code] = {
      name: String(row.CompanyAbbreviation || row.CompanyName || '').trim(),
      market: 'TPEx',
      paidInCapitalNtd: cap,
      listingDate,
    };
  }

  const payload = {
    schema: 'shitou-company-capital-v1',
    generatedAt: new Date().toISOString(),
    sources: {
      twse: TWSE_URL,
      tpex: TPEX_URL,
    },
    sourceDates: {
      twse: twseDate,
      tpex: tpexDate,
    },
    counts: {
      total: Object.keys(companies).length,
      validCapital: validCapitalCount,
    },
    companies,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(
    JSON.stringify({
      ok: true,
      out: 'data/market/company-capital.json',
      total: payload.counts.total,
      validCapital: payload.counts.validCapital,
      sourceDates: payload.sourceDates,
    })
  );
  return payload;
}

if (require.main === module) {
  updateCompanyCapital().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { updateCompanyCapital };
