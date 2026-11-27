// ============================================================
// 石頭少爺 Agent｜Telegram 雙向互動查股 Bot (Cloudflare Worker)
// - 透過 Service Binding 串接 vip-6-stock-api 與 vip-6-market-api
// - 讀取最新驗證盤後大盤日K、明日與 20 交易日 Kronos 模型
// - 支援：/start, /help, /大盤 (/market), 4碼代號或中文股名查股,
//         /主升, /當沖, /飆股, /myid 與 Inline Keyboard 快速操作
// ============================================================

const DEFAULT_SITE_BASE = "https://vip-6-search-delay.liu060703.workers.dev";
const DEFAULT_STOCK_API_BASE = "https://vip-6-stock-api.liu060703.workers.dev";
const CACHE_TTL_MS = 5 * 60 * 1000;

let snapshotCache = { data: null, fetchedAt: 0 };

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtNum(v, digits = 2) {
  return Number.isFinite(v)
    ? v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : "—";
}

function fmtSignedPct(v) {
  if (!Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function fmtBillion(ntd) {
  if (!Number.isFinite(ntd) || ntd <= 0) return "—";
  return `${(ntd / 1e8).toFixed(2)} 億`;
}

function calcMA(bars, period) {
  if (!Array.isArray(bars) || bars.length < period) return null;
  const slice = bars.slice(-period);
  const sum = slice.reduce((acc, b) => acc + Number(b.close || 0), 0);
  return Number.isFinite(sum) ? sum / period : null;
}

function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function constantTimeEqual(a, b) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

export function parseUserInput(rawText) {
  const text = String(rawText ?? "").trim();
  if (!text) return { type: "unknown", raw: "" };

  // Strip @bot_username suffix in group commands (e.g. /market@my_bot -> /market)
  const normalized = text.replace(/^(\/\S+?)@[A-Za-z0-9_]+(\s|$)/, "$1$2").trim();
  const lower = normalized.toLowerCase();

  if (/^\/(start|help|menu)$/.test(lower) || /^(幫助|說明|選單|指令)$/.test(normalized)) {
    return { type: "help" };
  }
  if (/^\/(myid|id)$/.test(lower)) {
    return { type: "myid" };
  }
  if (/^\/(market|taiex|大盤)$/.test(lower) || /^(大盤|加權|加權指數|台股大盤)$/.test(normalized)) {
    return { type: "market" };
  }
  if (/^\/(momentum|主升|top)$/.test(lower) || /^(主升|主升股|主動式主升)$/.test(normalized)) {
    return { type: "screen", mode: "momentum" };
  }
  if (/^\/(daytrade|dt|當沖)$/.test(lower) || /^(當沖|明日當沖)$/.test(normalized)) {
    return { type: "screen", mode: "daytrade" };
  }
  if (/^\/(strong|飆股)$/.test(lower) || /^(飆股|強勢飆股)$/.test(normalized)) {
    return { type: "screen", mode: "strong" };
  }

  // Explicit stock command: /s 2330, /stock 2330, /查 台積電, /2330
  const cmdStock = normalized.match(/^\/(?:s|stock|q|查)\s+(.+)$/i);
  if (cmdStock) {
    const arg = cmdStock[1].trim();
    if (/^[1-9]\d{3}$/.test(arg)) return { type: "stock_code", code: arg };
    return { type: "stock_query", query: arg };
  }

  const slashCode = normalized.match(/^\/([1-9]\d{3})$/);
  if (slashCode) return { type: "stock_code", code: slashCode[1] };

  const bareCode = normalized.match(/^([1-9]\d{3})$/);
  if (bareCode) return { type: "stock_code", code: bareCode[1] };

  // Plain Chinese/short stock name query (e.g. 台積電, 鴻海, 聯發科)
  if (!normalized.startsWith("/") && normalized.length >= 2 && normalized.length <= 12) {
    return { type: "stock_query", query: normalized };
  }

  return { type: "unknown", raw: normalized };
}

export function resolveStockFromSnapshot(query, snapshot) {
  const q = String(query ?? "").trim();
  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  if (!q || !rows.length) return { exact: null, matches: [] };

  if (/^[1-9]\d{3}$/.test(q)) {
    const found = rows.find((r) => String(r.code) === q);
    return { exact: found || { code: q, name: q }, matches: found ? [found] : [] };
  }

  const exactName = rows.find((r) => String(r.name || "").trim() === q);
  if (exactName) return { exact: exactName, matches: [exactName] };

  const lower = q.toLowerCase();
  const partial = rows.filter(
    (r) => String(r.name || "").toLowerCase().includes(lower) || String(r.code || "").includes(lower)
  );
  if (partial.length === 1) return { exact: partial[0], matches: partial };
  return { exact: null, matches: partial.slice(0, 6) };
}

export function pickScreenCandidates(snapshot, mode = "momentum", limit = 5) {
  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const ordinary = rows.filter(
    (r) =>
      /^[1-9]\d{3}$/.test(String(r.code || "")) &&
      Number.isFinite(r.close) &&
      r.close > 0 &&
      Number.isFinite(r.pct) &&
      Number.isFinite(r.tradeValue) &&
      r.tradeValue >= 1e8 &&
      !/金融保險|建材營造|生技醫療/.test(String(r.industry || ""))
  );

  if (mode === "daytrade") {
    return ordinary
      .filter((r) => r.tradeValue >= 5e8 && Number.isFinite(r.high) && Number.isFinite(r.low))
      .map((r) => ({ ...r, ampPct: ((r.high - r.low) / r.close) * 100 }))
      .filter((r) => r.ampPct >= 3.0)
      .sort((a, b) => b.ampPct * Math.log10(b.tradeValue) - a.ampPct * Math.log10(a.tradeValue))
      .slice(0, limit);
  }

  if (mode === "strong") {
    return ordinary
      .filter((r) => r.pct >= 4.5 && (r.closePos ?? 0) >= 0.72)
      .sort((a, b) => b.pct - a.pct || b.tradeValue - a.tradeValue)
      .slice(0, limit);
  }

  // Default: momentum (主升焦點)
  return ordinary
    .filter((r) => r.tradeValue >= 2e8 && r.pct >= 2.0 && r.pct <= 9.8 && (r.closePos ?? 0) >= 0.65)
    .sort((a, b) => b.pct * 0.6 + (b.closePos || 0) * 4 - (a.pct * 0.6 + (a.closePos || 0) * 4) || b.tradeValue - a.tradeValue)
    .slice(0, limit);
}

export function formatHelpMessage(siteBase = DEFAULT_SITE_BASE) {
  const text = [
    "🤖 <b>石頭少爺 V8.8｜台股查股機器人</b>",
    "",
    "直接傳送以下指令或股票代號／名稱即可查詢：",
    "• <code>/大盤</code> 或輸入 <code>大盤</code> — 大盤位階、明日與 20 日 Kronos 推演",
    "• <code>2330</code> 或 <code>台積電</code> — 查詢個股收盤、均線、A/B/C 結構與風險",
    "• <code>/主升</code> — 今日主升動能焦點 Top 5",
    "• <code>/當沖</code> — 今日高流動性波動當沖焦點 Top 5",
    "• <code>/飆股</code> — 今日強勢飆股焦點 Top 5",
    "• <code>/myid</code> — 顯示此對話 Chat ID",
    "",
    "<i>註：本機器人僅提供盤後公開行情與結構化研究參考，不構成買賣建議。</i>",
  ].join("\n");

  const reply_markup = {
    inline_keyboard: [
      [
        { text: "📈 大盤判讀", callback_data: "cmd:market" },
        { text: "🔎 查台積電 2330", callback_data: "stock:2330" },
      ],
      [
        { text: "🚀 主升焦點", callback_data: "cmd:screen:momentum" },
        { text: "⚡ 當沖焦點", callback_data: "cmd:screen:daytrade" },
        { text: "🔥 飆股焦點", callback_data: "cmd:screen:strong" },
      ],
      [{ text: "🌐 開啟完整網頁版", url: siteBase }],
    ],
  };

  return { text, reply_markup };
}

export function formatMarketMessage({ taiex, snapshot, kronos1d, kronos20d, siteBase = DEFAULT_SITE_BASE }) {
  const bars = Array.isArray(taiex?.dailySeries) ? taiex.dailySeries : [];
  const last = bars.at(-1);
  const prev = bars.at(-2);
  const close = Number.isFinite(taiex?.close) ? taiex.close : last?.close;
  const diff = Number.isFinite(close) && Number.isFinite(prev?.close) ? close - prev.close : null;
  const pct = Number.isFinite(diff) && prev?.close > 0 ? (diff / prev.close) * 100 : null;
  const ma5 = calcMA(bars, 5);
  const ma20 = calcMA(bars, 20);
  const ma60 = calcMA(bars, 60);

  // Market breadth from latest.json
  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const validRows = rows.filter((r) => Number.isFinite(r.pct));
  const up = validRows.filter((r) => r.pct > 0).length;
  const down = validRows.filter((r) => r.pct < 0).length;
  const breadthPct = validRows.length ? Math.round((up / validRows.length) * 100) : null;
  const medianPct = validRows.length ? quantile(validRows.map((r) => r.pct), 0.5) : null;

  let regimeLabel = "中性震盪";
  if (Number.isFinite(close) && Number.isFinite(ma20)) {
    if (close >= ma20 && (breadthPct === null || breadthPct >= 50)) regimeLabel = "🟢 偏多順風";
    else if (close < ma20 && (breadthPct === null || breadthPct < 45)) regimeLabel = "🔴 偏空防守";
    else regimeLabel = "🟡 震盪整理";
  }

  const lines = [
    `📈 <b>台股加權指數（TAIEX）｜${escapeHtml(taiex?.closeDate || "未取得")}</b>`,
    `收盤：<b>${fmtNum(close)}</b> 點（${diff !== null ? `${diff >= 0 ? "+" : ""}${fmtNum(diff)} / ${fmtSignedPct(pct)}` : "—"}）`,
    `大盤位階：<b>${regimeLabel}</b>`,
  ];

  if (validRows.length) {
    lines.push(
      `市場廣度：上漲 ${up} ／ 下跌 ${down} 家（廣度 ${breadthPct}%｜中位數 ${fmtSignedPct(medianPct)}）`
    );
  }
  lines.push(`均線參考：MA5 ${fmtNum(ma5)} ｜ MA20 ${fmtNum(ma20)} ｜ MA60 ${fmtNum(ma60)}`);

  // Tomorrow Kronos 1-day summary
  if (kronos1d?.asOf === taiex?.closeDate && Array.isArray(kronos1d.samples) && kronos1d.samples.length) {
    const closes = kronos1d.samples.map((s) => Number(s?.[0]?.close)).filter(Number.isFinite);
    if (closes.length && Number.isFinite(close)) {
      const med = quantile(closes, 0.5);
      const ret = ((med - close) / close) * 100;
      const bull = (closes.filter((v) => v > close * 1.0015).length / closes.length) * 100;
      const bear = (closes.filter((v) => v < close * 0.9985).length / closes.length) * 100;
      const flat = Math.max(0, 100 - bull - bear);
      lines.push(
        "",
        `🤖 <b>明日 Kronos 推演（${escapeHtml(kronos1d.targetDates?.[0] || "次交易日")}）</b>`,
        `收盤中位數：<b>${fmtNum(med)}</b> 點（${fmtSignedPct(ret)}）`,
        `取樣分布（${closes.length}條）：多 ${bull.toFixed(1)}% ／ 空 ${bear.toFixed(1)}% ／ 平 ${flat.toFixed(1)}%`
      );
    }
  }

  // 20-session Kronos summary
  if (
    kronos20d?.asOf === taiex?.closeDate &&
    Array.isArray(kronos20d.closePaths) &&
    kronos20d.closePaths.length
  ) {
    const day20 = kronos20d.closePaths.map((p) => Number(p?.[p.length - 1])).filter(Number.isFinite);
    if (day20.length && Number.isFinite(close)) {
      const med20 = quantile(day20, 0.5);
      const p10 = quantile(day20, 0.1);
      const p90 = quantile(day20, 0.9);
      const ret20 = ((med20 - close) / close) * 100;
      const rangeStr = `${kronos20d.targetDates?.[0] || ""}～${kronos20d.targetDates?.at(-1) || ""}`;
      lines.push(
        "",
        `🗓️ <b>未來 20 交易日模擬（${escapeHtml(rangeStr)}）</b>`,
        `第 20 日中位數：<b>${fmtNum(med20)}</b> 點（${fmtSignedPct(ret20)}）`,
        `中間八成區間：${fmtNum(p10)} ～ ${fmtNum(p90)} 點（${day20.length}條路徑）`
      );
    }
  }

  lines.push("", "<i>取樣占比僅供研究參考，不代表實際勝率或操作建議。</i>");

  return {
    text: lines.join("\n"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🔄 重新整理大盤", callback_data: "cmd:market" },
          { text: "🚀 主升焦點", callback_data: "cmd:screen:momentum" },
        ],
        [{ text: "🌐 開啟網頁版大盤圖表與圖片報告", url: siteBase }],
      ],
    },
  };
}

export function formatStockMessage(report, snapshotRow = null, siteBase = DEFAULT_SITE_BASE) {
  const code = String(report?.stock || report?.code || snapshotRow?.code || "");
  const name = String(report?.name || snapshotRow?.name || code);
  const marketLabel = report?.market === "TPEX" ? "上櫃" : "上市";
  const industry = snapshotRow?.industry ? `・${snapshotRow.industry}` : "";
  const bars = Array.isArray(report?.dailySeries) ? report.dailySeries : [];
  const last = bars.at(-1);
  const prev = bars.at(-2);
  const close = Number.isFinite(report?.close) ? report.close : last?.close;
  const pct =
    Number.isFinite(snapshotRow?.pct)
      ? snapshotRow.pct
      : Number.isFinite(close) && Number.isFinite(prev?.close) && prev.close > 0
      ? ((close - prev.close) / prev.close) * 100
      : null;

  const ma5 = calcMA(bars, 5);
  const ma20 = calcMA(bars, 20);
  const ma60 = calcMA(bars, 60);
  const tradeValue =
    snapshotRow?.tradeValue ??
    (Number.isFinite(last?.volume) && Number.isFinite(close) ? last.volume * close : null);
  const relVol = report?.volume?.latest?.relativeVolume20;
  const volGrade = report?.volume?.latest?.grade?.label || "";

  const fib = report?.fib || {};
  const gate = report?.actionGate || {};
  const chase = report?.chaseRisk || {};
  const exit = report?.exitRisk || {};

  const lines = [
    `🔎 <b>${escapeHtml(name)}（${escapeHtml(code)}）</b>｜${marketLabel}${escapeHtml(industry)}`,
    `基準日：${escapeHtml(report?.closeDate || last?.date || "—")} ｜ 階段：<b>${escapeHtml(report?.stage || "觀察")}</b>`,
    `收盤價：<b>${fmtNum(close)}</b> 元（${fmtSignedPct(pct)}）`,
    `成交金額：${fmtBillion(tradeValue)} ｜ 20日量比：${Number.isFinite(relVol) ? `${relVol.toFixed(2)}x` : "—"}${volGrade ? `（${escapeHtml(volGrade)}）` : ""}`,
    `均線位置：MA5 ${fmtNum(ma5)} ｜ MA20 ${fmtNum(ma20)} ｜ MA60 ${fmtNum(ma60)}`,
  ];

  if (Number.isFinite(report?.dailyRsi5)) {
    lines.push(`短線動能：RSI5 = ${report.dailyRsi5.toFixed(1)}`);
  }

  const keyPrices = [];
  if (Number.isFinite(fib.B)) keyPrices.push(`突破觀察 B：${fmtNum(fib.B)}`);
  if (Number.isFinite(fib.C)) keyPrices.push(`回檔參考 C：${fmtNum(fib.C)}`);
  if (Number.isFinite(fib.A)) keyPrices.push(`結構防守 A：${fmtNum(fib.A)}`);
  if (Number.isFinite(gate.firstResistance?.value)) {
    keyPrices.push(`第一壓力：${fmtNum(gate.firstResistance.value)}（+${Number(gate.firstResistance.distancePct || 0).toFixed(1)}%）`);
  }
  if (keyPrices.length) {
    lines.push("", "🎯 <b>關鍵參考價位</b>", ...keyPrices.map((p) => `• ${p}`));
  }

  lines.push(
    "",
    `🧭 <b>風控判讀</b>`,
    `• 盤前適配門檻：${escapeHtml(gate.icon || "")} ${escapeHtml(gate.label || "待核對")}${Number.isFinite(gate.dayTradeFitScore) ? `（${gate.dayTradeFitScore}分）` : ""}`,
    `• 追價風險：${escapeHtml(chase.icon || "")} ${escapeHtml(chase.label || "—")} ｜ 轉弱風險：${escapeHtml(exit.icon || "")} ${escapeHtml(exit.label || "—")}`
  );

  if (fib.message) {
    lines.push(`• 結構說明：${escapeHtml(fib.message)}`);
  }
  lines.push("", "<i>盤後研究資料，非即時報價或買賣建議。</i>");

  return {
    text: lines.join("\n"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: `🔄 重查 ${code}`, callback_data: `stock:${code}` },
          { text: "📈 看大盤", callback_data: "cmd:market" },
        ],
        [{ text: "🌐 開啟網頁版完整圖表", url: `${siteBase}/?stock=${encodeURIComponent(code)}` }],
      ],
    },
  };
}

export function formatScreenMessage(snapshot, mode, siteBase = DEFAULT_SITE_BASE) {
  const titles = {
    momentum: "🚀 主動式主升焦點（Top 5）",
    daytrade: "⚡ 明日當沖波動焦點（Top 5）",
    strong: "🔥 強勢飆股焦點（Top 5）",
  };
  const list = pickScreenCandidates(snapshot, mode, 5);
  const date = snapshot?.tradeDateIso || "最新交易日";

  if (!list.length) {
    return {
      text: `<b>${titles[mode] || titles.momentum}</b>\n基準日：${escapeHtml(date)}\n\n今日沒有符合篩選條件的候選標的。`,
      reply_markup: { inline_keyboard: [[{ text: "📈 看大盤", callback_data: "cmd:market" }]] },
    };
  }

  const lines = [
    `<b>${titles[mode] || titles.momentum}</b>`,
    `行情基準：${escapeHtml(date)}｜點下方按鈕可直接查個股明細`,
    "",
  ];
  list.forEach((r, idx) => {
    lines.push(
      `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${fmtNum(r.close)} 元（${fmtSignedPct(r.pct)}）｜量額 ${fmtBillion(r.tradeValue)}`
    );
  });
  lines.push("", "<i>快速條件快篩僅供研究觀察，完整條件請以網頁版掃描為準。</i>");

  const stockButtons = list.map((r) => ({
    text: `🔎 ${r.code} ${r.name}`,
    callback_data: `stock:${r.code}`,
  }));
  const rows = [];
  for (let i = 0; i < stockButtons.length; i += 2) {
    rows.push(stockButtons.slice(i, i + 2));
  }
  rows.push([
    { text: "📈 看大盤", callback_data: "cmd:market" },
    { text: "🌐 開啟網頁版掃描", url: siteBase },
  ]);

  return { text: lines.join("\n"), reply_markup: { inline_keyboard: rows } };
}

async function fetchJson(url, fetcher = fetch, timeoutMs = 15000) {
  const res = await fetcher(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

async function getSnapshot(env, fetcher = fetch) {
  const now = Date.now();
  if (snapshotCache.data && now - snapshotCache.fetchedAt < CACHE_TTL_MS) {
    return snapshotCache.data;
  }
  const base = (env.SITE_BASE_URL || DEFAULT_SITE_BASE).replace(/\/$/, "");
  const data = await fetchJson(`${base}/data/market/latest.json`, fetcher, 15000);
  snapshotCache = { data, fetchedAt: now };
  return data;
}

async function queryStockReport(code, env, fetcher = fetch) {
  if (env.STOCK_API && typeof env.STOCK_API.fetch === "function") {
    const res = await env.STOCK_API.fetch(
      `https://stock-api.internal/?stock=${encodeURIComponent(code)}&mode=FULL`,
      { headers: { Accept: "application/json" } }
    );
    if (!res.ok) throw new Error(`STOCK_API HTTP ${res.status}`);
    return res.json();
  }
  const base = (env.STOCK_API_BASE || DEFAULT_STOCK_API_BASE).replace(/\/$/, "");
  return fetchJson(`${base}/?stock=${encodeURIComponent(code)}&mode=FULL`, fetcher, 20000);
}

async function callTelegram(env, method, payload, fetcher = fetch) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Missing TELEGRAM_BOT_TOKEN secret");
  const res = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Telegram ${method} HTTP ${res.status}: ${body.slice(0, 160)}`);
  }
  return res.json();
}

function isChatAllowed(chatId, env) {
  const allow = String(env.ALLOWED_CHAT_IDS || "").trim();
  if (!allow) return true;
  const set = new Set(allow.split(",").map((s) => s.trim()).filter(Boolean));
  return set.has(String(chatId));
}

export async function handleCommand(parsed, chatId, env, fetcher = fetch) {
  const siteBase = (env.SITE_BASE_URL || DEFAULT_SITE_BASE).replace(/\/$/, "");

  if (parsed.type === "help") return formatHelpMessage(siteBase);
  if (parsed.type === "myid") {
    return {
      text: `🪪 這個對話的 <b>Chat ID</b> 是：<code>${escapeHtml(chatId)}</code>`,
    };
  }

  if (parsed.type === "market") {
    const [taiex, snapshot, kronos1d, kronos20d] = await Promise.all([
      fetchJson(`${siteBase}/data/index/TAIEX.json`, fetcher, 15000),
      getSnapshot(env, fetcher).catch(() => null),
      fetchJson(`${siteBase}/data/kronos/TAIEX.json`, fetcher, 15000).catch(() => null),
      fetchJson(`${siteBase}/data/kronos-future/TAIEX.json`, fetcher, 15000).catch(() => null),
    ]);
    return formatMarketMessage({ taiex, snapshot, kronos1d, kronos20d, siteBase });
  }

  if (parsed.type === "screen") {
    const snapshot = await getSnapshot(env, fetcher);
    return formatScreenMessage(snapshot, parsed.mode, siteBase);
  }

  if (parsed.type === "stock_code" || parsed.type === "stock_query") {
    const snapshot = await getSnapshot(env, fetcher).catch(() => null);
    let code = parsed.code;
    let snapRow = null;

    if (parsed.type === "stock_query") {
      const resolved = resolveStockFromSnapshot(parsed.query, snapshot);
      if (resolved.exact) {
        code = String(resolved.exact.code);
        snapRow = resolved.exact;
      } else if (resolved.matches.length > 1) {
        return {
          text: `找到多檔符合「<b>${escapeHtml(parsed.query)}</b>」的股票，請點選要查詢的標的：`,
          reply_markup: {
            inline_keyboard: resolved.matches.map((m) => [
              { text: `${m.code} ${m.name}（${fmtNum(m.close)}）`, callback_data: `stock:${m.code}` },
            ]),
          },
        };
      } else {
        return {
          text: `找不到「<b>${escapeHtml(parsed.query)}</b>」對應的台股普通股。\n請直接輸入 4 碼股票代號（例如 <code>2330</code>），或輸入 <code>/help</code> 查看指令。`,
        };
      }
    } else if (snapshot?.rows) {
      snapRow = snapshot.rows.find((r) => String(r.code) === code) || null;
    }

    const report = await queryStockReport(code, env, fetcher);
    if (!report || report.error) {
      return {
        text: `⚠️ 查無 <code>${escapeHtml(code)}</code> 的分析資料：${escapeHtml(report?.error || "請確認代號是否為上市／上櫃普通股")}`,
      };
    }
    return formatStockMessage(report, snapRow, siteBase);
  }

  return formatHelpMessage(siteBase);
}

export async function processTelegramUpdate(update, env, fetcher = fetch) {
  if (!update || typeof update !== "object") return;

  let chatId = null;
  let parsed = null;
  let callbackQueryId = null;

  if (update.callback_query) {
    callbackQueryId = update.callback_query.id;
    chatId = update.callback_query.message?.chat?.id;
    const data = String(update.callback_query.data || "");
    if (data === "cmd:market") parsed = { type: "market" };
    else if (data.startsWith("cmd:screen:")) parsed = { type: "screen", mode: data.split(":")[2] || "momentum" };
    else if (data.startsWith("stock:")) parsed = { type: "stock_code", code: data.slice(6) };
    else parsed = { type: "help" };
  } else if (update.message?.text) {
    chatId = update.message.chat?.id;
    parsed = parseUserInput(update.message.text);
    // In group chats, ignore casual chatter that isn't a slash command or 4-digit stock code
    const chatType = update.message.chat?.type;
    if ((chatType === "group" || chatType === "supergroup") && parsed.type === "unknown") {
      return;
    }
    if ((chatType === "group" || chatType === "supergroup") && parsed.type === "stock_query" && !update.message.text.startsWith("/")) {
      return;
    }
  } else {
    return;
  }

  if (!chatId) return;

  if (callbackQueryId) {
    await callTelegram(env, "answerCallbackQuery", { callback_query_id: callbackQueryId }, fetcher).catch(() => {});
  }

  if (!isChatAllowed(chatId, env)) {
    await callTelegram(
      env,
      "sendMessage",
      { chat_id: chatId, text: "⛔ 此機器人目前僅限授權使用者查詢。" },
      fetcher
    );
    return;
  }

  await callTelegram(env, "sendChatAction", { chat_id: chatId, action: "typing" }, fetcher).catch(() => {});

  try {
    const reply = await handleCommand(parsed, chatId, env, fetcher);
    await callTelegram(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text: reply.text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(reply.reply_markup ? { reply_markup: reply.reply_markup } : {}),
      },
      fetcher
    );
  } catch (err) {
    await callTelegram(
      env,
      "sendMessage",
      {
        chat_id: chatId,
        text: `⚠️ 查詢暫時失敗，請稍後再試。\n原因：${escapeHtml(err?.message || "未知錯誤")}`,
        parse_mode: "HTML",
      },
      fetcher
    ).catch(() => {});
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET") {
      return new Response(
        JSON.stringify({
          ok: true,
          service: "vip-6-telegram-bot",
          webhookConfigured: Boolean(env.TELEGRAM_BOT_TOKEN),
          commands: ["/start", "/help", "/大盤", "/2330", "/主升", "/當沖", "/飆股", "/myid"],
        }),
        { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    if (env.TELEGRAM_WEBHOOK_SECRET) {
      const provided = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (!constantTimeEqual(provided, env.TELEGRAM_WEBHOOK_SECRET)) {
        return new Response("Unauthorized", { status: 401 });
      }
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(processTelegramUpdate(update, env));
    } else {
      await processTelegramUpdate(update, env);
    }

    return new Response("OK", { status: 200 });
  },
};
