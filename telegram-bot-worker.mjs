// ============================================================
// 石頭少爺 Agent｜Telegram 雙向互動查股 ＋ 每日盤後自動推播 Bot
// - 使用 Cloudflare Service Binding (SITE_ASSETS / STOCK_API / MARKET_API)
//   避免 workers.dev 同帳號跨 Worker fetch 觸發 Error 1042
// - 支援：/start, /help, /大盤 (/market), /日報 (/daily),
//         4碼代號或中文股名查股, /主升, /當沖, /飆股,
//         /subscribe (訂閱每日盤後自動推播), /unsubscribe, /myid
// - 內建 Cloudflare Cron Trigger (台北 15:15-19:45 週一~五)，
//   偵測新交易日大盤＋明日＆20日 Kronos 模型就緒後自動推播一次
// ============================================================

import RealtimeSignal from "./realtime-signal-engine-v1.js";

const DEFAULT_SITE_BASE = "https://vip-6-search-delay.liu060703.workers.dev";
const DEFAULT_DATA_FALLBACK = "https://liu060703-dev.github.io/VIP-6-SEARCH-Delay";
const DEFAULT_STOCK_API_BASE = "https://vip-6-stock-api.liu060703.workers.dev";
const DEFAULT_MARKET_API_BASE = "https://vip-6-market-api.liu060703.workers.dev";
const CACHE_TTL_MS = 5 * 60 * 1000;
const KV_SUBSCRIBERS_KEY = "tg:subscribers:v1";
const KV_LAST_BROADCAST_KEY = "tg:last_broadcast_date:v1";

const STOCK_CACHE_MAX = 200;

let snapshotCache = { data: null, fetchedAt: 0 };
let chipsCache = { data: null, fetchedAt: 0 };
let commandsSynced = false;
const stockReportCache = new Map();

const BOT_COMMANDS_V93 = [
  { command: "start", description: "📋 開啟齊天大聖 QUANT Terminal V9.6 主選單" },
  { command: "market", description: "📈 大盤分析（位階・法人・明日與20日推演）" },
  { command: "sentiment", description: "🌡️ 情緒波動（紅黃綠燈・HV20・建議倉位）" },
  { command: "chips", description: "💰 法人籌碼（現貨流向・四象限・板塊前5）" },
  { command: "etf", description: "🧺 ETF 持股（21檔跨基金新納入與加減碼）" },
  { command: "momentum", description: "🚀 主升段 v2.1（三軌平衡＋呼吸停損）" },
  { command: "daytrade", description: "📈 當沖多 V5（L1/L2 核心 Top 3）" },
  { command: "short", description: "📉 當沖空 V5（S1/S2 核心 Top 3）" },
  { command: "strong", description: "🔥 強勢飆股 v2.1（S_BUY／S_FLAG／S_WAIT）" },
  { command: "macd", description: "📊 MACD+ v2（近3日金叉／零軸二次翻紅）" },
  { command: "ai", description: "🤖 AI篩選 v2（雙軌蓄勢＋強勢初動）" },
  { command: "daily", description: "📰 今日盤後日報（大盤＋六大策略總覽）" },
  { command: "rt", description: "⚡ 個股證交所即時買賣建議（例 /rt 2330）" },
  { command: "fetch", description: "📡 手動即時擷取證交所最新盤後資料" },
  { command: "subscribe", description: "🔔 訂閱每日盤後自動推播" },
  { command: "unsubscribe", description: "🔕 取消每日盤後自動推播" },
];

export function pickChineseCompanyName(report, snapshotRow = null, fallbackCode = "") {
  const candidates = [snapshotRow?.name, report?.zhName, report?.companyName, report?.name]
    .map((v) => String(v ?? "").trim())
    .filter(Boolean);
  const cjk = candidates.find((v) => /[\u4e00-\u9fff]/.test(v));
  if (cjk) return cjk;
  return candidates[0] || String(fallbackCode || "");
}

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

function fmtSignedLots(v) {
  if (!Number.isFinite(v)) return "—";
  const rounded = Math.round(v);
  return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString("en-US")} 張`;
}

function fmtSignedYi(v) {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}億`;
}

function fmtStreak(n) {
  const v = Number(n) || 0;
  if (v === 0) return "";
  return `｜連 ${Math.abs(v)} ${v > 0 ? "買" : "賣"}`;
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
  if (/^\/(subscribe|sub|訂閱)$/.test(lower) || /^(訂閱|開啟推播|訂閱推播)$/.test(normalized)) {
    return { type: "subscribe" };
  }
  if (/^\/(unsubscribe|unsub|退訂|取消訂閱)$/.test(lower) || /^(取消訂閱|關閉推播|退訂)$/.test(normalized)) {
    return { type: "unsubscribe" };
  }
  if (/^\/(daily|report|日報|盤後日報)$/.test(lower) || /^(日報|盤後日報|今日日報)$/.test(normalized)) {
    return { type: "daily" };
  }
  if (/^\/(market|taiex|大盤)$/.test(lower) || /^(大盤|加權|加權指數|台股大盤)$/.test(normalized)) {
    return { type: "market" };
  }
  if (/^\/(sentiment|risk|情緒|情緒波動|風險)$/.test(lower) || /^(情緒|情緒波動|風險監控|波動率)$/.test(normalized)) {
    return { type: "sentiment" };
  }
  if (/^\/(chips|sector|籌碼|法人|板塊)$/.test(lower) || /^(籌碼|法人籌碼|板塊|資金流向)$/.test(normalized)) {
    return { type: "chips" };
  }
  if (/^\/(etf|etf持股|投信etf)$/.test(lower) || /^(etf|etf持股|投信etf)$/i.test(normalized)) {
    return { type: "etf" };
  }
  if (/^\/(momentum|主升|主升段|top)$/.test(lower) || /^(主升|主升段|主升股|主動式主升)$/.test(normalized)) {
    return { type: "screen", mode: "momentum" };
  }
  if (/^\/(daytrade|dt|當沖|當沖多)$/.test(lower) || /^(當沖|當沖多|明日當沖|明日當沖多)$/.test(normalized)) {
    return { type: "screen", mode: "daytrade" };
  }
  if (/^\/(short|dtshort|當沖空|放空)$/.test(lower) || /^(當沖空|明日當沖空|放空當沖)$/.test(normalized)) {
    return { type: "screen", mode: "daytradeShort" };
  }
  if (/^\/(strong|飆股|強勢飆股)$/.test(lower) || /^(飆股|強勢飆股)$/.test(normalized)) {
    return { type: "screen", mode: "strong" };
  }
  if (/^\/(macd\+?|強化macd\+?)$/.test(lower) || /^(macd\+?|強化\s*macd\+?)$/i.test(normalized)) {
    return { type: "screen", mode: "macdPlus" };
  }
  if (/^\/(ai|aiscreener|ai篩選)$/.test(lower) || /^(ai篩選|ai選股|ai)$/i.test(normalized)) {
    return { type: "screen", mode: "aiScreener" };
  }
  if (/^\/(fetch|sync|擷取盤後|手動擷取)$/.test(lower) || /^(擷取盤後|手動擷取盤後|更新盤後)$/.test(normalized)) {
    return { type: "postclose_fetch" };
  }

  // Real-time TWSE buy/sell signal command:
  // /rt 2330 | /rt 台積電 | /rt 2330 2300 (swing) | /rt 2330 2300 dt (daytrade long) | /rt 2330 2300 short (daytrade short) | 即時 2330
  const rtMatch = normalized.match(/^(?:\/(?:rt|realtime|即時|買賣)|(?:即時|即時買賣|買賣建議))\s+(.+)$/i);
  if (rtMatch) {
    const tokens = rtMatch[1].trim().split(/\s+/).filter(Boolean);
    const target = tokens[0] || "";
    const entryPrice = tokens[1] && Number.isFinite(Number(tokens[1])) ? Number(tokens[1]) : null;
    const third = String(tokens[2] || "").toLowerCase();
    const posMode = entryPrice
      ? /^(short|空|當沖空|dtshort|dts)$/.test(third)
        ? "daytrade_short"
        : /^(dt|day|daytrade|當沖|當沖多)$/.test(third)
        ? "daytrade"
        : "swing"
      : "none";
    return { type: "realtime", query: target, posMode, entryPrice };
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
    .sort(
      (a, b) =>
        b.pct * 0.6 + (b.closePos || 0) * 4 - (a.pct * 0.6 + (a.closePos || 0) * 4) ||
        b.tradeValue - a.tradeValue
    )
    .slice(0, limit);
}

export function formatHelpMessage(siteBase = DEFAULT_SITE_BASE) {
  const text = [
    "🐒 <b>齊天大聖 QUANT Terminal V9.6｜台股全功能查股與盤後推播機器人</b>",
    "<i>與網頁版 V9.6 功能完全同步（從🪨石頭少爺Agent蹦出來的）</i>",
    "",
    "直接傳送指令、點擊下方按鈕或輸入 4 碼代號／中文股名：",
    "• <code>/market</code>（<code>大盤</code>）— 大盤分析、三大法人與明日／20日 Kronos 推演",
    "• <code>/sentiment</code>（<code>情緒波動</code>）— 大盤燈號、HV20 波動率與建議倉位",
    "• <code>/chips</code>（<code>法人籌碼</code>）— 法人現貨、四象限與板塊買賣超前 5",
    "• <code>/etf</code>（<code>ETF持股</code>）— 21 檔台股 ETF 跨基金新納入與加減碼排行",
    "• <code>/momentum</code>（<code>/主升</code>）— 主升段 v2.1（三軌平衡＋呼吸停損）",
    "• <code>/daytrade</code>（<code>/當沖多</code>）— 當沖多 V5（L1/L2 核心 Top 3）",
    "• <code>/short</code>（<code>/當沖空</code>）— 當沖空 V5（S1/S2 核心 Top 3）",
    "• <code>/strong</code>（<code>/飆股</code>）— 強勢飆股 v2.1（S_BUY／S_FLAG／S_WAIT）",
    "• <code>/macd</code>（<code>MACD+</code>）— MACD+ v2（近3日金叉／零軸二次翻紅）",
    "• <code>/ai</code>（<code>AI篩選</code>）— AI篩選 v2（雙軌蓄勢＋強勢初動 Top 8）",
    "• <code>/daily</code>（<code>盤後日報</code>）— 完整 V9.6 盤後推播日報",
    "• <code>/rt 2330</code>（<code>即時 2330</code>）— 證交所 MIS 即時五檔＋5分K 買進／賣出建議（持倉加輸入進場價，如 <code>/rt 2330 2300</code> 或 <code>/rt 2330 2300 dt</code>）",
    "• <code>/fetch</code>（<code>擷取盤後</code>）— 立即連線證交所／櫃買中心擷取最新盤後行情與三大法人",
    "• <code>2330</code> 或 <code>台積電</code> — 查詢個股盤後技術結構、三大法人與隔日計畫",
    "• <code>/subscribe</code> ／ <code>/unsubscribe</code> — 訂閱或取消每日盤後自動推播",
    "",
    "<i>註：本機器人僅提供盤後公開行情與結構化研究參考，不構成買賣建議。</i>",
  ].join("\n");

  const reply_markup = {
    inline_keyboard: [
      [
        { text: "📈 大盤分析", callback_data: "cmd:market" },
        { text: "🌡️ 情緒波動", callback_data: "cmd:sentiment" },
      ],
      [
        { text: "💰 法人籌碼", callback_data: "cmd:chips" },
        { text: "🧺 ETF 持股", callback_data: "cmd:etf" },
      ],
      [
        { text: "🚀 主升段 v2.1", callback_data: "cmd:screen:momentum" },
        { text: "🔥 強勢飆股 v2.1", callback_data: "cmd:screen:strong" },
      ],
      [
        { text: "📈 當沖多 V5", callback_data: "cmd:screen:daytrade" },
        { text: "📉 當沖空 V5", callback_data: "cmd:screen:daytradeShort" },
      ],
      [
        { text: "📊 MACD+ v2", callback_data: "cmd:screen:macdPlus" },
        { text: "🤖 AI篩選 v2", callback_data: "cmd:screen:aiScreener" },
      ],
      [
        { text: "📰 今日盤後日報", callback_data: "cmd:daily" },
        { text: "📡 擷取證交所盤後", callback_data: "cmd:fetch" },
      ],
      [
        { text: "🔔 訂閱每日推播", callback_data: "cmd:subscribe" },
        { text: "🌐 開啟網頁版 V9.6", url: siteBase },
      ],
    ],
  };

  return { text, reply_markup };
}

export function formatMarketMessage({ taiex, snapshot, kronos1d, kronos20d, sectorFlow, siteBase = DEFAULT_SITE_BASE }) {
  const bars = Array.isArray(taiex?.dailySeries) ? taiex.dailySeries : [];
  const last = bars.at(-1);
  const prev = bars.at(-2);
  const close = Number.isFinite(taiex?.close) ? taiex.close : last?.close;
  const diff = Number.isFinite(close) && Number.isFinite(prev?.close) ? close - prev.close : null;
  const pct = Number.isFinite(diff) && prev?.close > 0 ? (diff / prev.close) * 100 : null;
  const ma5 = calcMA(bars, 5);
  const ma20 = calcMA(bars, 20);
  const ma60 = calcMA(bars, 60);

  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const validRows = rows.filter((r) => Number.isFinite(r.pct));
  const up = validRows.filter((r) => r.pct > 0).length;
  const down = validRows.filter((r) => r.pct < 0).length;
  const breadthPct = validRows.length ? Math.round((up / validRows.length) * 100) : null;
  const medianPct = validRows.length ? quantile(validRows.map((r) => r.pct), 0.5) : null;

  let regimeLabel = "🟡 震盪整理";
  if (Number.isFinite(close) && Number.isFinite(ma20)) {
    if (close >= ma20 && (breadthPct === null || breadthPct >= 50)) regimeLabel = "🟢 偏多順風";
    else if (close < ma20 && (breadthPct === null || breadthPct < 45)) regimeLabel = "🔴 偏空防守";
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

  // Official TWSE/TPEx market institutional flow + top buy/sell sectors
  const mktChips = sectorFlow?.marketSummary?.latest;
  if (mktChips && Number.isFinite(mktChips.totalYi)) {
    const sectors = Array.isArray(sectorFlow?.sectors) ? sectorFlow.sectors : [];
    const buyTop = [...sectors]
      .filter((s) => Number(s.net1dYi) > 0)
      .sort((a, b) => b.net1dYi - a.net1dYi)
      .slice(0, 3)
      .map((s) => `${s.name} ${fmtSignedYi(s.net1dYi)}`)
      .join("、");
    const sellTop = [...sectors]
      .filter((s) => Number(s.net1dYi) < 0)
      .sort((a, b) => a.net1dYi - b.net1dYi)
      .slice(0, 3)
      .map((s) => `${s.name} ${fmtSignedYi(s.net1dYi)}`)
      .join("、");
    lines.push(
      "",
      `🏦 <b>大盤三大法人買賣超（${escapeHtml(sectorFlow.tradeDate || taiex?.closeDate || "")}）</b>`,
      `合計：<b>${fmtSignedYi(mktChips.totalYi)}</b>｜外資 ${fmtSignedYi(mktChips.foreignYi)}｜投信 ${fmtSignedYi(mktChips.trustYi)}｜自營商 ${fmtSignedYi(mktChips.dealerYi)}`
    );
    if (buyTop) lines.push(`• 板塊買超前 3：${escapeHtml(buyTop)}`);
    if (sellTop) lines.push(`• 板塊賣超前 3：${escapeHtml(sellTop)}`);
  }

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
          { text: "🔄 重整大盤", callback_data: "cmd:market" },
          { text: "🌡️ 情緒波動", callback_data: "cmd:sentiment" },
          { text: "📰 完整日報", callback_data: "cmd:daily" },
        ],
        [
          { text: "💰 法人籌碼", callback_data: "cmd:chips" },
          { text: "🧺 ETF 持股", callback_data: "cmd:etf" },
        ],
        [
          { text: "🚀 主升", callback_data: "cmd:screen:momentum" },
          { text: "📈 當沖多", callback_data: "cmd:screen:daytrade" },
          { text: "📉 當沖空", callback_data: "cmd:screen:daytradeShort" },
        ],
        [
          { text: "🔥 飆股", callback_data: "cmd:screen:strong" },
          { text: "📊 MACD+", callback_data: "cmd:screen:macdPlus" },
          { text: "🤖 AI篩選", callback_data: "cmd:screen:aiScreener" },
        ],
        [{ text: "🌐 開啟網頁版大盤圖表與圖片報告", url: siteBase }],
      ],
    },
  };
}

export function formatSentimentMessage({ taiex, snapshot, sectorFlow, siteBase = DEFAULT_SITE_BASE }) {
  const bars = Array.isArray(taiex?.dailySeries) ? taiex.dailySeries : [];
  const last = bars.at(-1);
  const close = Number.isFinite(taiex?.close) ? taiex.close : Number(last?.close);
  const ma20 = calcMA(bars, 20);
  const ma60 = calcMA(bars, 60);
  const ma20Prev5 = bars.length >= 25 ? calcMA(bars.slice(0, -5), 20) : null;
  const bias20Pct = Number.isFinite(close) && Number.isFinite(ma20) && ma20 > 0 ? ((close - ma20) / ma20) * 100 : null;

  // 20-day annualized realized volatility (HV20)
  let hv20Pct = null;
  if (bars.length >= 21) {
    const rets = [];
    for (let i = bars.length - 20; i < bars.length; i++) {
      const c0 = Number(bars[i - 1]?.close);
      const c1 = Number(bars[i]?.close);
      if (c0 > 0 && c1 > 0) rets.push(Math.log(c1 / c0));
    }
    if (rets.length >= 10) {
      const avg = rets.reduce((s, x) => s + x, 0) / rets.length;
      const variance = rets.reduce((s, x) => s + (x - avg) ** 2, 0) / Math.max(1, rets.length - 1);
      hv20Pct = Math.sqrt(variance * 252) * 100;
    }
  }

  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const validRows = rows.filter((r) => Number.isFinite(r.pct));
  const up = validRows.filter((r) => r.pct > 0).length;
  const down = validRows.filter((r) => r.pct < 0).length;
  const limitUp = validRows.filter((r) => r.pct >= 9.5).length;
  const limitDown = validRows.filter((r) => r.pct <= -9.5).length;
  const breadthPct = validRows.length ? Math.round((up / validRows.length) * 100) : null;
  const totalTurnoverYi = rows.reduce((s, r) => s + Number(r.tradeValue || 0), 0) / 1e8;

  const mktChips = sectorFlow?.marketSummary?.latest || null;
  const ma20Rising = Number.isFinite(ma20) && Number.isFinite(ma20Prev5) ? ma20 > ma20Prev5 : true;

  let light = "🟡 黃燈（震盪整理）";
  let exposureAdvice = "45%～60%（控制單筆風險 1.0%，汰弱留強）";
  if (Number.isFinite(close) && Number.isFinite(ma20) && Number.isFinite(ma60)) {
    if (close < ma20 && close < ma60) {
      light = "🔴 紅燈（防禦去槓桿）";
      exposureAdvice = "≤ 20%（單筆風險 0.5%，僅做縮量回測或空方防守）";
    } else if (close >= ma20 && ma20Rising && (breadthPct === null || breadthPct >= 48)) {
      light = "🟢 綠燈（多頭順風）";
      exposureAdvice = "65%～80%（單筆風險 1.5%，依三軌策略順勢操作）";
    }
  }

  let volRegime = "正常波動";
  if (Number.isFinite(hv20Pct)) {
    if (hv20Pct >= 28) volRegime = "🔥 高波動警戒（宜縮部位、嚴守 ATR 停損）";
    else if (hv20Pct >= 20) volRegime = "⚡ 偏高波動（留意日內振幅與洗盤）";
    else volRegime = "🟢 溫和波動（趨勢結構較穩定）";
  }

  const lines = [
    `🌡️ <b>台股多空情緒與波動率風險監控｜${escapeHtml(taiex?.closeDate || snapshot?.tradeDateIso || "最新交易日")}</b>`,
    `大盤燈號：<b>${light}</b>`,
    `建議水位：${exposureAdvice}`,
    "",
    "📊 <b>波動與位階指標</b>",
    `• 加權收盤：<b>${fmtNum(close)}</b> 點（20MA 乖離 ${fmtSignedPct(bias20Pct)}）`,
    `• 20日年化波動率 (HV20)：<b>${Number.isFinite(hv20Pct) ? `${hv20Pct.toFixed(1)}%` : "—"}</b>（${volRegime}）`,
    `• 均線位置：MA20 ${fmtNum(ma20)} ｜ MA60 ${fmtNum(ma60)}`,
    "",
    "🧭 <b>市場廣度與資金動能</b>",
    `• 上漲／下跌：${up} 家 ／ ${down} 家（廣度 <b>${breadthPct ?? "—"}%</b>）`,
    `• 漲停／跌停家數：漲停 ${limitUp} 家 ／ 跌停 ${limitDown} 家`,
    `• 上市櫃總成交值：<b>${Number.isFinite(totalTurnoverYi) && totalTurnoverYi > 0 ? `${totalTurnoverYi.toFixed(0)} 億` : "—"}</b>`,
  ];

  if (mktChips && Number.isFinite(mktChips.totalYi)) {
    lines.push(
      `• 三大法人現貨：<b>${fmtSignedYi(mktChips.totalYi)}</b>（外資 ${fmtSignedYi(mktChips.foreignYi)}｜投信 ${fmtSignedYi(mktChips.trustYi)}｜自營 ${fmtSignedYi(mktChips.dealerYi)}）`
    );
  }
  lines.push("", "<i>與網站「🌡️ 情緒波動」儀表板同步，僅供盤後風險控管參考。</i>");

  return {
    text: lines.join("\n"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📈 大盤分析", callback_data: "cmd:market" },
          { text: "💰 法人籌碼", callback_data: "cmd:chips" },
          { text: "🧺 ETF 持股", callback_data: "cmd:etf" },
        ],
        [
          { text: "🚀 主升段", callback_data: "cmd:screen:momentum" },
          { text: "🔥 強勢飆股", callback_data: "cmd:screen:strong" },
          { text: "🤖 AI篩選", callback_data: "cmd:screen:aiScreener" },
        ],
        [{ text: "🌐 開啟網頁版情緒波動圖表", url: siteBase }],
      ],
    },
  };
}

export function formatChipsMessage(sectorFlow, siteBase = DEFAULT_SITE_BASE) {
  if (!sectorFlow || !Array.isArray(sectorFlow.sectors)) {
    return {
      text: "💰 <b>法人籌碼板塊資金流向</b>\n\n⚠️ 目前尚未取得板塊法人籌碼資料，請稍後再試。",
      reply_markup: { inline_keyboard: [[{ text: "🌐 開啟網頁版籌碼圖表", url: siteBase }]] },
    };
  }

  const mkt = sectorFlow.marketSummary?.latest || {};
  const q = sectorFlow.quadrantCounts || {};
  const sectors = sectorFlow.sectors;
  const buyTop = [...sectors].filter((s) => Number(s.net1dYi) > 0).sort((a, b) => b.net1dYi - a.net1dYi).slice(0, 5);
  const sellTop = [...sectors].filter((s) => Number(s.net1dYi) < 0).sort((a, b) => a.net1dYi - b.net1dYi).slice(0, 5);

  const lines = [
    `💰 <b>台股法人籌碼與板塊資金流向｜${escapeHtml(sectorFlow.tradeDate || "最新交易日")}</b>`,
    `三大法人合計：<b>${fmtSignedYi(mkt.totalYi)}</b>`,
    `外資 ${fmtSignedYi(mkt.foreignYi)} ｜ 投信 ${fmtSignedYi(mkt.trustYi)} ｜ 自營商 ${fmtSignedYi(mkt.dealerYi)}`,
    `板塊四象限：強勢加速 ${q.leading ?? 0} ｜ 轉強改善 ${q.improving ?? 0} ｜ 獲利減緩 ${q.weakening ?? 0} ｜ 弱勢流出 ${q.receding ?? 0}`,
    "",
    "🔴 <b>當日法人買超前 5 大板塊</b>",
  ];

  const leadButtons = [];
  if (!buyTop.length) {
    lines.push("• 今日無顯著買超板塊");
  } else {
    buyTop.forEach((s, idx) => {
      const lead = s.topBuyers1d?.[0];
      const leadStr = lead ? `｜領頭 ${lead.code} ${lead.name} (${fmtSignedYi(lead.tot1Yi)})` : "";
      lines.push(
        `${idx + 1}. <b>${escapeHtml(s.name)}</b>：<b>${fmtSignedYi(s.net1dYi)}</b>（5日 ${fmtSignedYi(s.net5dYi)}）${escapeHtml(leadStr)}`
      );
      if (lead && leadButtons.length < 4 && !leadButtons.some((x) => x.code === lead.code)) {
        leadButtons.push({ code: lead.code, name: lead.name });
      }
    });
  }

  lines.push("", "🟢 <b>當日法人賣超前 5 大板塊</b>");
  if (!sellTop.length) {
    lines.push("• 今日無顯著賣超板塊");
  } else {
    sellTop.forEach((s, idx) => {
      const lead = s.topSellers1d?.[0];
      const leadStr = lead ? `｜主力調節 ${lead.code} ${lead.name} (${fmtSignedYi(lead.tot1Yi)})` : "";
      lines.push(
        `${idx + 1}. <b>${escapeHtml(s.name)}</b>：<b>${fmtSignedYi(s.net1dYi)}</b>（5日 ${fmtSignedYi(s.net5dYi)}）${escapeHtml(leadStr)}`
      );
    });
  }

  lines.push("", "<i>與網站「💰 法人籌碼」四象限泡泡圖同步，點下方按鈕可查領頭個股。</i>");

  const kb = [];
  for (let i = 0; i < leadButtons.length; i += 2) {
    kb.push(
      leadButtons.slice(i, i + 2).map((x) => ({ text: `🔎 ${x.code} ${x.name}`, callback_data: `stock:${x.code}` }))
    );
  }
  kb.push([
    { text: "🧺 ETF 持股", callback_data: "cmd:etf" },
    { text: "🌡️ 情緒波動", callback_data: "cmd:sentiment" },
    { text: "📈 看大盤", callback_data: "cmd:market" },
  ]);
  kb.push([{ text: "🌐 開啟網頁版法人籌碼", url: siteBase }]);

  return { text: lines.join("\n"), reply_markup: { inline_keyboard: kb } };
}

export function formatEtfMessage(etfDoc, siteBase = DEFAULT_SITE_BASE) {
  if (!etfDoc || !etfDoc.crossEtf) {
    return {
      text: "🧺 <b>台股 ETF 每日持股買賣超總覽</b>\n\n⚠️ 目前尚未取得 ETF 持股異動資料，請稍後再試。",
      reply_markup: { inline_keyboard: [[{ text: "🌐 開啟網頁版 ETF 持股", url: siteBase }]] },
    };
  }

  const s = etfDoc.summary || {};
  const cx = etfDoc.crossEtf || {};
  const newBuys = Array.isArray(cx.newBuys) ? cx.newBuys.slice(0, 5) : [];
  const topAdds = Array.isArray(cx.topAdds) ? cx.topAdds.slice(0, 5) : [];
  const topReduces = Array.isArray(cx.topReduces) ? cx.topReduces.slice(0, 5) : [];
  const exits = Array.isArray(cx.exits) ? cx.exits.slice(0, 3) : [];

  const lines = [
    `🧺 <b>台股 ETF 持股買賣超總覽｜${escapeHtml(etfDoc.tradeDate || "最新交易日")}</b>`,
    `追蹤 ${s.etfCount ?? 0} 檔 ETF（主動 ${s.activeCount ?? 0}／被動 ${s.passiveCount ?? 0}）｜新納入 ${s.new ?? 0}｜加碼 ${s.add ?? 0}｜減碼 ${s.reduce ?? 0}｜剔除 ${s.exit ?? 0}`,
  ];

  const stockButtons = [];
  const pushBtn = (r) => {
    if (r?.code && stockButtons.length < 6 && !stockButtons.some((x) => x.code === r.code)) {
      stockButtons.push({ code: r.code, name: r.name });
    }
  };

  if (newBuys.length) {
    lines.push("", "🆕 <b>跨 ETF 新納入建倉（前 5）</b>");
    newBuys.forEach((r, idx) => {
      const etfTags = (r.etfs || []).slice(0, 2).map((e) => e.code).join("、");
      lines.push(
        `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${fmtSignedLots(r.netDeltaLots)}（${fmtSignedYi(r.netDeltaYi)}）｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）${etfTags ? `｜${escapeHtml(etfTags)}` : ""}`
      );
      pushBtn(r);
    });
  }

  if (topAdds.length) {
    lines.push("", "📈 <b>跨 ETF 淨加碼金額排行（前 5）</b>");
    topAdds.forEach((r, idx) => {
      const buyEtfCnt = (r.newCount || 0) + (r.addCount || 0);
      lines.push(
        `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${fmtSignedLots(r.netDeltaLots)}（<b>${fmtSignedYi(r.netDeltaYi)}</b>）｜${buyEtfCnt}檔買超｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）`
      );
      pushBtn(r);
    });
  }

  if (topReduces.length) {
    lines.push("", "📉 <b>跨 ETF 淨減碼金額排行（前 5）</b>");
    topReduces.forEach((r, idx) => {
      lines.push(
        `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${fmtSignedLots(r.netDeltaLots)}（<b>${fmtSignedYi(r.netDeltaYi)}</b>）｜${r.reduceCount || 0}檔減碼｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）`
      );
    });
  }

  if (exits.length) {
    lines.push("", "🚪 <b>跨 ETF 清倉剔除</b>");
    exits.forEach((r, idx) => {
      lines.push(
        `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${fmtSignedLots(r.netDeltaLots)}（${fmtSignedYi(r.netDeltaYi)}）`
      );
    });
  }

  lines.push("", "<i>與網站「🧺 ETF 持股」同步，點下方按鈕可直接查個股明細。</i>");

  const kb = [];
  for (let i = 0; i < stockButtons.length; i += 2) {
    kb.push(
      stockButtons.slice(i, i + 2).map((x) => ({ text: `🔎 ${x.code} ${x.name}`, callback_data: `stock:${x.code}` }))
    );
  }
  kb.push([
    { text: "💰 法人籌碼", callback_data: "cmd:chips" },
    { text: "🌡️ 情緒波動", callback_data: "cmd:sentiment" },
    { text: "📈 看大盤", callback_data: "cmd:market" },
  ]);
  kb.push([{ text: "🌐 開啟網頁版 ETF 持股", url: siteBase }]);

  return { text: lines.join("\n"), reply_markup: { inline_keyboard: kb } };
}

function resolveStrategyActionLabel(item, mode) {
  const raw = String(item?.actionTag || item?.action_tag || "").toUpperCase();
  if (mode === "daytradeShort") {
    if (raw === "WAIT_BOUNCE") return "等反彈放空";
    if (raw === "SHORT") return "破低放空 SHORT";
    const setup = String(item?.setup || "");
    const pct = Number(item?.pct);
    if (/S1/i.test(setup) || (Number.isFinite(pct) && pct >= 4.0)) return "等反彈放空";
    return "破低放空 SHORT";
  }
  if (mode === "daytrade") {
    if (raw === "WAIT_PULLBACK") return "等回測低接";
    if (raw === "BUY") return "直接進場 BUY";
    const setup = String(item?.setup || "");
    const pct = Number(item?.pct);
    if (/L2/i.test(setup) || (Number.isFinite(pct) && pct >= 5.5)) return "等回測低接";
    return "直接進場 BUY";
  }
  return raw === "BUY" ? "直接進場 BUY" : "等回測低接";
}

export function formatDailyStrategiesMessage(strategies, siteBase = DEFAULT_SITE_BASE) {
  const date = strategies?.tradeDateIso || "最新交易日";
  if (strategies?.schema !== "shitou-telegram-strategies-v1") {
    return {
      text: `⚠️ <b>每日盤後六大策略焦點（V9.6）</b>\n目前尚未取得已核對的正式策略掃描結果，請稍後再試或於網頁版執行掃描。`,
      reply_markup: { inline_keyboard: [[{ text: "🌐 開啟網頁版掃描", url: siteBase }]] },
    };
  }

  const sections = [
    { key: "momentum", title: "🚀 主升段 v2.1（三軌平衡）", limit: 3 },
    { key: "daytrade", title: "📈 當沖多 V5（L1/L2 核心）", limit: 3 },
    { key: "daytradeShort", title: "📉 當沖空 V5（S1/S2 核心）", limit: 3 },
    { key: "strong", title: "🔥 強勢飆股 v2.1（三軌分流）", limit: 3 },
    { key: "macdPlus", title: "📊 MACD+ v2（量1k~25k・股本≤80億）", limit: 3 },
    { key: "aiScreener", title: "🤖 AI篩選 v2（雙軌蓄勢＋初動）", limit: 3 },
  ];

  const regimeStr = strategies.regime?.label ? `｜大盤 ${strategies.regime.label}` : "";
  const lines = [
    `🎯 <b>齊天大聖 QUANT Terminal V9.6｜每日盤後六大策略總覽（${escapeHtml(date)}）</b>`,
    `與網站 V9.6 引擎完全同步${escapeHtml(regimeStr)}`,
  ];
  const seen = new Map();

  for (const sec of sections) {
    const bucket = strategies[sec.key] || {};
    const list = Array.isArray(bucket.items) ? bucket.items.slice(0, sec.limit) : [];
    const total = Number.isFinite(bucket.total) ? bucket.total : list.length;
    lines.push("", `<b>${escapeHtml(sec.title)}（入選 ${total} 檔）</b>`);
    if (!list.length) {
      lines.push("• 今日無符合嚴格條件之標的（不放寬條件）");
      continue;
    }
    list.forEach((r, idx) => {
      const actionBadge = `[${resolveStrategyActionLabel(r, sec.key)}]`;
      if (sec.key === "macdPlus") {
        const capStr = r.paidInCapitalYi != null ? `股本${r.paidInCapitalYi}億` : "股本缺值";
        const scoreVal = r.totalScore ?? r.score;
        const trackStr = r.sub_track === "MACD_SECOND_EXPAND" ? "二次翻紅" : "3日金叉";
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> ${escapeHtml(actionBadge)}｜${escapeHtml(r.grade)}級 ${scoreVal}分｜${trackStr}｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜${capStr}`
        );
      } else if (sec.key === "aiScreener") {
        const trackStr = r.sub_track === "TRACK_A_SQUEEZE" ? "蓄勢A" : "初動B";
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> ${escapeHtml(actionBadge)}｜${escapeHtml(r.grade)}級 ${r.score}分｜${trackStr}｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct_chg_pct ?? r.pct)}）｜觸 ${fmtNum(r.trigger_price)}／損 ${fmtNum(r.stop_loss)}`
        );
      } else if (sec.key === "momentum") {
        const refText = Number.isFinite(r.trigger) ? `觸 ${fmtNum(r.trigger)}／損 ${fmtNum(r.stopLoss)}` : `B ${fmtNum(r.B)}／A ${fmtNum(r.A)}`;
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> ${escapeHtml(actionBadge)}｜${escapeHtml(r.grade)}級 ${r.score}分｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜${refText}`
        );
      } else {
        const tag = r.setup || r.phase || "";
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> ${escapeHtml(actionBadge)}｜${escapeHtml(r.grade)}級 ${r.score}分｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜觸 ${fmtNum(r.trigger)}／防 ${fmtNum(r.support)}${tag ? `｜${escapeHtml(tag.split("｜")[0])}` : ""}`
        );
      }
      if (!seen.has(r.code) && seen.size < 6) seen.set(r.code, r);
    });
  }

  lines.push("", "<i>以上與齊天大聖 QUANT Terminal V9.6 網頁版正式掃描一致，僅供盤後研究參考，不構成買賣建議。</i>");

  const quickButtons = [...seen.values()].map((r) => ({
    text: `🔎 ${r.code} ${r.name}`,
    callback_data: `stock:${r.code}`,
  }));
  const keyboard = [];
  for (let i = 0; i < quickButtons.length; i += 2) {
    keyboard.push(quickButtons.slice(i, i + 2));
  }
  keyboard.push([
    { text: "🌡️ 情緒波動", callback_data: "cmd:sentiment" },
    { text: "💰 法人籌碼", callback_data: "cmd:chips" },
    { text: "🧺 ETF 持股", callback_data: "cmd:etf" },
  ]);
  keyboard.push([
    { text: "🌐 開啟網頁版 V9.6", url: siteBase },
    { text: "🔕 取消每日推播", callback_data: "cmd:unsubscribe" },
  ]);

  return { text: lines.join("\n"), reply_markup: { inline_keyboard: keyboard } };
}

export function buildNextDayTradePlan(report, chipsRow = null) {
  const bars = Array.isArray(report?.dailySeries) ? report.dailySeries : [];
  const last = bars.at(-1) || {};
  const close = Number.isFinite(report?.close) ? report.close : Number(last.close);
  const ma5 = calcMA(bars, 5);
  const ma20 = calcMA(bars, 20);
  const fib = report?.fib || {};
  const gate = report?.actionGate || {};
  const chase = report?.chaseRisk || {};
  const exit = report?.exitRisk || {};
  const rsi5 = Number.isFinite(report?.dailyRsi5) ? report.dailyRsi5 : null;

  const recent20 = bars.slice(-20);
  const recentHigh20 = recent20.length ? Math.max(...recent20.map((b) => Number(b.high || b.close || 0))) : null;
  const lastLow = Number.isFinite(last.low) ? Number(last.low) : null;
  const lastHigh = Number.isFinite(last.high) ? Number(last.high) : null;

  const isOverheated = /高|過熱/.test(String(chase.label || "")) || (rsi5 !== null && rsi5 >= 80);
  const isWeakExit = /高|轉弱/.test(String(exit.label || "")) && Number.isFinite(ma20) && Number.isFinite(close) && close < ma20;
  const isStrongGate =
    (Number.isFinite(gate.dayTradeFitScore) && gate.dayTradeFitScore >= 70) ||
    /可執行|偏多|突破|轉強/.test(String(gate.label || ""));

  let stance = "🟡 震盪觀望（等收盤站回關鍵位再佈局）";
  if (isOverheated) {
    stance = "⚠️ 短線偏熱忌追高（等量縮回測支撐再評估）";
  } else if (isWeakExit) {
    stance = "🛡️ 偏弱防守（未站回均線／支撐前不急著抄底）";
  } else if (isStrongGate && (!Number.isFinite(ma20) || close >= ma20)) {
    stance = "🟢 偏多觀察（依關鍵價位分批執行，嚴守紀律）";
  } else if (Number.isFinite(ma20) && Number.isFinite(close) && close >= ma20) {
    stance = "🟡 多頭整理觀察（守穩月線待量能表態）";
  }

  // Pick nearest pullback support strictly below close
  const supportCandidates = [
    { price: fib.C, label: "回檔位 C" },
    { price: ma5, label: "5日線" },
    { price: ma20, label: "20日均線" },
    { price: lastLow, label: "前日低點" },
  ]
    .filter((x) => Number.isFinite(x.price) && Number.isFinite(close) && x.price < close && x.price >= close * 0.85)
    .sort((a, b) => b.price - a.price);
  const support = supportCandidates[0] || null;

  // Pick breakout confirmation level above close
  const triggerCandidates = [
    { price: fib.B, label: "突破位 B" },
    { price: ma20, label: "20日均線" },
    { price: lastHigh, label: "前日高點" },
  ]
    .filter((x) => Number.isFinite(x.price) && Number.isFinite(close) && x.price > close)
    .sort((a, b) => a.price - b.price);
  const trigger = triggerCandidates[0] || null;

  let entryPlan = "等待收盤站穩關鍵位並配合成交量放大再分批評估，不開高硬追。";
  if (Number.isFinite(fib.B) && Number.isFinite(close) && close >= fib.B) {
    entryPlan = support
      ? `已站上突破位 ${fmtNum(fib.B)}，切忌開高追價；優先等量縮回測 ${fmtNum(support.price)}（${support.label}）守穩再低接。`
      : `已站上突破位 ${fmtNum(fib.B)}，切忌追高，等盤中回測不破前日低點再小量試單。`;
  } else if (trigger && support) {
    entryPlan = `轉強確認看站穩 ${fmtNum(trigger.price)}（${trigger.label}）；拉回觀察 ${fmtNum(support.price)}（${support.label}）量縮不破再分批試單。`;
  } else if (trigger) {
    entryPlan = `需放量站穩 ${fmtNum(trigger.price)}（${trigger.label}）才具備轉強條件，未過前先觀望。`;
  } else if (support) {
    entryPlan = `先觀察 ${fmtNum(support.price)}（${support.label}）量縮守穩表現，確認止跌再分批切入。`;
  }

  // Take-profit / resistance target above close
  const resVal = Number.isFinite(gate.firstResistance?.value) && gate.firstResistance.value > close
    ? gate.firstResistance.value
    : Number.isFinite(fib.B) && fib.B > close
    ? fib.B
    : Number.isFinite(recentHigh20) && recentHigh20 > close * 1.005
    ? recentHigh20
    : null;
  let takeProfitPlan = "盤中急拉遇爆量留長上影或乖離過大時，分批獲利了結並上移移動停利。";
  if (Number.isFinite(resVal) && Number.isFinite(close) && close > 0) {
    const dist = ((resVal - close) / close) * 100;
    takeProfitPlan = `上檔接近 ${fmtNum(resVal)}（+${dist.toFixed(1)}%）壓力區或爆量滯漲時，建議分批減碼／移動停利。`;
  }

  // Stop-loss / defense discipline
  const stopCandidates = [
    { price: fib.C, label: "C點" },
    { price: ma20, label: "20日均線" },
    { price: fib.A, label: "結構防守 A" },
    { price: lastLow, label: "前日低點" },
  ]
    .filter((x) => Number.isFinite(x.price) && Number.isFinite(close) && x.price < close)
    .sort((a, b) => b.price - a.price);
  const stopMain = stopCandidates[0] || null;
  let stopLossPlan = "以收盤有效跌破前日低點或短線支撐作為停損依據，嚴禁向下攤平。";
  if (stopMain) {
    const extraA =
      Number.isFinite(fib.A) && fib.A < stopMain.price * 0.995
        ? `；若再破結構底 ${fmtNum(fib.A)} 視為波段失效`
        : "";
    stopLossPlan = `收盤有效跌破 ${fmtNum(stopMain.price)}（${stopMain.label}）建議減碼／停損退出${extraA}。`;
  }

  // Institutional chips alignment note
  let chipNote = "";
  if (chipsRow) {
    const tot1 = Number(chipsRow.tot1) || 0;
    const tot5 = Number(chipsRow.tot5) || 0;
    const f1 = Number(chipsRow.f1) || 0;
    const t1 = Number(chipsRow.t1) || 0;
    if (tot1 > 0 && tot5 > 0) {
      chipNote = "三大法人當日與近 5 日同步買超，籌碼偏多加分。";
    } else if (tot1 < 0 && tot5 < 0) {
      chipNote = "三大法人短線連續調節，反彈遇壓宜嚴守停損、勿貿然攤平。";
    } else if (f1 * t1 < 0) {
      chipNote = "外資與投信土洋對作，隔日易震盪，宜採支撐低接不追高。";
    } else {
      chipNote = "法人籌碼偏向中性，以關鍵價位與量能確認為主。";
    }
  }

  return { stance, entryPlan, takeProfitPlan, stopLossPlan, chipNote };
}

export function formatStockMessage(report, snapshotRow = null, siteBase = DEFAULT_SITE_BASE, chipsInfo = null) {
  const code = String(report?.stock || report?.code || snapshotRow?.code || "");
  const name = pickChineseCompanyName(report, snapshotRow, code);
  const marketLabel =
    String(report?.market || snapshotRow?.market || "").toUpperCase() === "TPEX" ? "上櫃" : "上市";
  const industry = snapshotRow?.industry ? `・${snapshotRow.industry}` : "";
  const bars = Array.isArray(report?.dailySeries) ? report.dailySeries : [];
  const last = bars.at(-1);
  const prev = bars.at(-2);
  const close = Number.isFinite(report?.close) ? report.close : last?.close;
  const pct = Number.isFinite(snapshotRow?.pct)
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
  const chipsRow = chipsInfo?.row || null;
  const chipsDate = chipsInfo?.tradeDate || "";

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

  // Section: 三大法人買賣超
  lines.push("", `🏦 <b>三大法人買賣超${chipsDate ? `（${escapeHtml(chipsDate)}）` : ""}</b>`);
  if (chipsRow) {
    const [stF, stT, stD, stTot] = Array.isArray(chipsRow.st) ? chipsRow.st : [0, 0, 0, 0];
    lines.push(
      `• 外資：${fmtSignedLots(chipsRow.f1)}（估 ${fmtSignedYi(chipsRow.f1Yi)}｜5日 ${fmtSignedLots(chipsRow.f5)}${fmtStreak(stF)}）`,
      `• 投信：${fmtSignedLots(chipsRow.t1)}（估 ${fmtSignedYi(chipsRow.t1Yi)}｜5日 ${fmtSignedLots(chipsRow.t5)}${fmtStreak(stT)}）`,
      `• 自營商：${fmtSignedLots(chipsRow.d1)}（估 ${fmtSignedYi(chipsRow.d1Yi)}｜5日 ${fmtSignedLots(chipsRow.d5)}${fmtStreak(stD)}）`,
      `• 合計：<b>${fmtSignedLots(chipsRow.tot1)}</b>（今日 ${fmtSignedYi(chipsRow.tot1Yi)}｜5日 ${fmtSignedYi(chipsRow.tot5Yi)}${fmtStreak(stTot)}）`
    );
  } else {
    lines.push("• 尚無此標的最新官方三大法人盤後買賣超資料");
  }

  const keyPrices = [];
  if (Number.isFinite(fib.B)) keyPrices.push(`突破觀察 B：${fmtNum(fib.B)}`);
  if (Number.isFinite(fib.C)) keyPrices.push(`回檔參考 C：${fmtNum(fib.C)}`);
  if (Number.isFinite(fib.A)) keyPrices.push(`結構防守 A：${fmtNum(fib.A)}`);
  if (Number.isFinite(gate.firstResistance?.value)) {
    keyPrices.push(
      `第一壓力：${fmtNum(gate.firstResistance.value)}（+${Number(gate.firstResistance.distancePct || 0).toFixed(1)}%）`
    );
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

  // Section: 隔日操作進出場建議
  const plan = buildNextDayTradePlan(report, chipsRow);
  lines.push(
    "",
    "📋 <b>隔日操作進出場建議</b>",
    `• 操作定位：<b>${escapeHtml(plan.stance)}</b>`,
    `• 進場規劃：${escapeHtml(plan.entryPlan)}`,
    `• 停利參考：${escapeHtml(plan.takeProfitPlan)}`,
    `• 停損紀律：${escapeHtml(plan.stopLossPlan)}`
  );
  if (plan.chipNote) {
    lines.push(`• 籌碼搭配：${escapeHtml(plan.chipNote)}`);
  }

  lines.push("", "<i>以上為盤後量化研究與紀律參考，非即時報價或保證獲利之買賣建議。</i>");

  return {
    text: lines.join("\n"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: "⚡ 證交所即時買賣", callback_data: `rt:${code}:none` },
          { text: `🔄 重查 ${name === code ? code : `${name} ${code}`}`, callback_data: `stock_refresh:${code}` },
        ],
        [
          { text: "📈 看大盤", callback_data: "cmd:market" },
          { text: "🌐 網頁版完整圖表", url: `${siteBase}/?stock=${encodeURIComponent(code)}` },
        ],
      ],
    },
  };
}

export function formatScreenMessage(strategies, mode, siteBase = DEFAULT_SITE_BASE) {
  const titles = {
    momentum: "🚀 主升段 v2.1（平衡版）｜Top 8 精選",
    daytrade: "📈 當沖多 V5（L1突破／L2回測）｜核心 Top 3",
    daytradeShort: "📉 當沖空 V5（S1隔日沖／S2破線）｜核心 Top 3",
    strong: "🔥 強勢飆股 v2.1（平衡版）｜Top 8 精選",
    macdPlus: "📊 MACD+ v2（起漲轉折捕手）｜Top 8",
    aiScreener: "🤖 AI篩選 v2（雙軌蓄勢＋初動）｜Top 8",
  };
  const title = titles[mode] || titles.momentum;
  if (strategies?.schema !== "shitou-telegram-strategies-v1") {
    return {
      text: `<b>${title}</b>\n\n⚠️ 尚未取得已核對的正式策略掃描結果，請稍後再試或直接使用網頁版掃描。`,
      reply_markup: { inline_keyboard: [[{ text: "🌐 開啟網頁版掃描", url: siteBase }]] },
    };
  }

  const bucket = strategies[mode] || {};
  const list = Array.isArray(bucket.items) ? bucket.items.slice(0, 8) : [];
  const total = Number.isFinite(bucket.total) ? bucket.total : list.length;
  const date = strategies.tradeDateIso || "最新交易日";
  const regimeNote =
    bucket.regime?.label || strategies.regime?.label
      ? `｜大盤 ${escapeHtml(bucket.regime?.label || strategies.regime?.label)}`
      : "";

  const lines = [
    `<b>${title}（入選 ${total} 檔）</b>`,
    `行情基準：${escapeHtml(date)}${regimeNote}｜深度核對 ${bucket.scanned ?? "—"} 檔`,
    "",
  ];

  if (!list.length) {
    lines.push("今日無符合嚴格量化條件之候選標的（不放寬條件或硬湊名額）。");
  } else {
    list.forEach((r, idx) => {
      const actionLbl = resolveStrategyActionLabel(r, mode);
      if (mode === "momentum") {
        const refText = Number.isFinite(r.trigger)
          ? `觸發 ${fmtNum(r.trigger)}／停損 ${fmtNum(r.stopLoss)}（RR ${r.rrRatio ?? "—"}x）`
          : `B ${fmtNum(r.B)}／C ${fmtNum(r.C)}／A ${fmtNum(r.A)}`;
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> [${escapeHtml(actionLbl)}]｜${escapeHtml(r.grade)}級 ${r.score}分`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜${refText}｜${escapeHtml(r.stage || "")}`
        );
      } else if (mode === "daytrade" || mode === "daytradeShort") {
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> [${escapeHtml(actionLbl)}]｜${escapeHtml(r.grade)}級 ${r.score}分｜${escapeHtml(r.setup || "核心盯盤")}`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜關鍵價 ${fmtNum(r.trigger)}／停損 ${fmtNum(r.support)}｜${escapeHtml(r.gateLabel || "")}`
        );
      } else if (mode === "macdPlus") {
        const capStr = r.paidInCapitalYi != null ? `股本 ${r.paidInCapitalYi}億` : "股本缺值";
        const trackStr = r.sub_track === "MACD_SECOND_EXPAND" ? "零軸二次翻紅" : "近3日金叉";
        const volRatio = r.vol_med5_ratio ?? r.volRatio5 ?? "—";
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> [${escapeHtml(actionLbl)}]｜${escapeHtml(r.grade)}級 ${r.totalScore ?? r.score}分｜${trackStr}`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜觸發 ${fmtNum(r.trigger_price)}／停損 ${fmtNum(r.stop_loss)}（RR ${r.rr_ratio ?? "—"}x）｜量 ${r.lots}張(${volRatio}x)｜${capStr}`
        );
      } else if (mode === "aiScreener") {
        const trackStr = r.sub_track === "TRACK_A_SQUEEZE" ? "清單A・蓄勢壓縮" : "清單B・強勢初動";
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> [${escapeHtml(actionLbl)}]｜${escapeHtml(r.grade)}級 ${r.score}分｜${trackStr}`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct_chg_pct ?? r.pct)}）｜觸發 ${fmtNum(r.trigger_price)}／停損 ${fmtNum(r.stop_loss)}（RR ${r.rr_ratio ?? "—"}x）｜量比 ${r.vol_med5_ratio ?? "—"}x`
        );
      } else {
        const tpStr = Number.isFinite(r.partialTakeProfit) ? `｜1.5R ${fmtNum(r.partialTakeProfit)}` : "";
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b> [${escapeHtml(actionLbl)}]｜${escapeHtml(r.grade)}級 ${r.score}分（RR ${r.executionQuality ?? "—"}x）`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜觸發 ${fmtNum(r.trigger)}／停損 ${fmtNum(r.support)}${tpStr}｜${escapeHtml(r.phase || "")}`
        );
      }
    });
  }

  lines.push("", "<i>點下方按鈕可直接查個股完整結構、三大法人與隔日操作計畫；資料僅供盤後研究參考。</i>");

  const stockButtons = list.slice(0, 6).map((r) => ({
    text: `🔎 ${r.code} ${r.name}`,
    callback_data: `stock:${r.code}`,
  }));
  const rows = [];
  for (let i = 0; i < stockButtons.length; i += 2) {
    rows.push(stockButtons.slice(i, i + 2));
  }
  rows.push([
    { text: "📈 大盤", callback_data: "cmd:market" },
    { text: "🌡️ 情緒", callback_data: "cmd:sentiment" },
    { text: "📋 主選單", callback_data: "cmd:help" },
  ]);
  rows.push([{ text: "🌐 開啟齊天大聖 QUANT Terminal V9.6 網頁版", url: siteBase }]);

  return { text: lines.join("\n"), reply_markup: { inline_keyboard: rows } };
}

export async function fetchMarketApiJson(queryString, env, fetcher = fetch, { method = "GET" } = {}) {
  const qs = String(queryString || "").replace(/^\?/, "");
  if (env.MARKET_API && typeof env.MARKET_API.fetch === "function") {
    const res = await env.MARKET_API.fetch(`https://market-api.internal/?${qs}`, {
      method,
      headers: { Accept: "application/json" },
    });
    const data = await res.json().catch(() => null);
    if (!res.ok && !data) throw new Error(`MARKET_API HTTP ${res.status}`);
    return data;
  }
  const base = (env.MARKET_API_BASE_URL || DEFAULT_MARKET_API_BASE).replace(/\/$/, "");
  const res = await fetcher(`${base}/?${qs}`, {
    method,
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok && !data) throw new Error(`MARKET_API HTTP ${res.status}`);
  return data;
}

export function formatPostCloseFetchMessage(liveData, siteBase = DEFAULT_SITE_BASE) {
  if (!liveData || !liveData.ok) {
    return {
      text: `❌ <b>手動擷取證交所盤後資料失敗</b>\n${escapeHtml(liveData?.error || (liveData?.sourceErrors || []).join("；") || "證交所暫時無回應，請稍後再試。")}`,
      reply_markup: {
        inline_keyboard: [[{ text: "🔄 重試擷取", callback_data: "cmd:fetch" }, { text: "📈 看大盤", callback_data: "cmd:market" }]],
      },
    };
  }
  const taiexTxt = liveData.taiex
    ? `${fmtNum(liveData.taiex.close)}（${fmtSignedPct(liveData.taiex.pct)}）`
    : "—";
  const mc = liveData.marketChips;
  const mcTxt = mc
    ? `合計 <b>${fmtSignedYi(mc.totalYi)}</b>（外資 ${fmtSignedYi(mc.foreignYi)}｜投信 ${fmtSignedYi(mc.trustYi)}｜自營 ${fmtSignedYi(mc.dealerYi)}）`
    : "尚未公告";
  const sec = Number.isFinite(liveData.elapsedMs) ? `${(liveData.elapsedMs / 1000).toFixed(1)} 秒` : "—";

  const lines = [
    `📡 <b>證交所盤後資料手動擷取完成｜${escapeHtml(liveData.tradeDateIso || "最新")}</b>`,
    `耗時 ${sec}${liveData.fromCache ? "（快取）" : ""}`,
    "",
    `• 📈 全市場收盤：<b>${liveData.counts?.total ?? 0}</b> 檔（上市 ${liveData.counts?.twse ?? 0}＋上櫃 ${liveData.counts?.tpex ?? 0}）`,
    `• 🏛️ 加權指數 (TAIEX)：<b>${taiexTxt}</b>`,
    `• 💰 三大法人：${mcTxt}`,
    `• 🧾 個股法人買賣超：<b>${liveData.counts?.chipsCount ?? 0}</b> 檔`,
    "",
    `<i>已同步最新盤後行情與法人籌碼，可立即點選下方查大盤、籌碼或六大策略。</i>`,
  ];

  return {
    text: lines.join("\n"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📈 大盤分析", callback_data: "cmd:market" },
          { text: "💰 法人籌碼", callback_data: "cmd:chips" },
          { text: "📰 盤後日報", callback_data: "cmd:daily" },
        ],
        [
          { text: "🔄 再次擷取", callback_data: "cmd:fetch" },
          { text: "🌐 開啟網頁版 V9.6", url: siteBase },
        ],
      ],
    },
  };
}

export function formatRealtimeSignalMessage({
  rtData,
  premarket,
  posMode = "none",
  entryPrice = null,
  marketRegime = "YELLOW",
  nowTime = null,
  siteBase = DEFAULT_SITE_BASE,
}) {
  const mis = rtData?.mis || {};
  const code = String(mis.code || rtData?.code || "");
  const name = String(mis.name || rtData?.name || code);
  const pre = premarket || {
    symbol: code,
    market: mis.market === "TPEx" ? "otc" : "tse",
    asOfDate: "—",
    n_high: mis.high || mis.price || 0,
    key_low: mis.low || mis.prevClose || 0,
    hvn_support: mis.low || mis.prevClose || 0,
    hvn_resist: mis.high || mis.price || 0,
    atr14: Math.max(0.5, Math.round(((mis.high || mis.price || 100) - (mis.low || mis.price || 100)) * 100) / 100),
    vol_5d: mis.volumeLots || 1000,
    ma5: mis.prevClose || mis.price || 0,
    bb_mid: mis.prevClose || mis.price || 0,
    bb_upper: mis.high || mis.price || 0,
  };

  const built = RealtimeSignal.buildSnapshotFromMisAnd5m({
    mis,
    bars5m: rtData?.bars5m || [],
    premarket: pre,
    nowTime,
  });
  const snap = built.snap;
  const regime = String(marketRegime || "YELLOW").toUpperCase();
  const effectiveEntry = Number.isFinite(Number(entryPrice)) && Number(entryPrice) > 0 ? Number(entryPrice) : mis.prevClose || mis.price;

  const dtStrat = new RealtimeSignal.DaytradeStrategy(RealtimeSignal.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, regime);
  const swStrat = new RealtimeSignal.SwingStrategy(RealtimeSignal.DEFAULT_DUAL_CONFIG.modes.SWING, regime);
  const dtPos =
    posMode === "daytrade"
      ? { symbol: code, mode: "DAYTRADE", side: "LONG", entry_price: effectiveEntry, held_minutes: 0 }
      : posMode === "daytrade_short"
      ? { symbol: code, mode: "DAYTRADE", side: "SHORT", entry_price: effectiveEntry, held_minutes: 0 }
      : null;
  const swPos = posMode === "swing" ? { symbol: code, mode: "SWING", side: "LONG", entry_price: effectiveEntry } : null;

  const sigDT = dtStrat.evaluate(snap, pre, dtPos);
  const sigSW = swStrat.evaluate(snap, pre, swPos);
  const decDT = RealtimeSignal.mapActionToDecision3(sigDT.action, sigDT.extra);
  const decSW = RealtimeSignal.mapActionToDecision3(sigSW.action, sigSW.extra);
  const decBadge = (d) => (d.key === "BUY" ? "🔴 買進" : d.key === "SELL" ? "🟢 賣出" : "🟡 持有");

  const actionMeta = {
    BUY_DAYTRADE: "⚡ 買進・突破ORB (BUY_DAYTRADE)",
    SHORT_ORB_BREAK: "🔻 放空・破ORB低點 (SHORT_ORB_BREAK)",
    SHORT_VWAP_REJECT: "🔻 放空・反彈不過VWAP (SHORT_VWAP_REJECT)",
    BUY_BREAKOUT: "🚀 買進・突破N字頸線 (BUY_BREAKOUT)",
    BUY_PULLBACK: "🎯 買進・回測轉強 (BUY_PULLBACK)",
    TAKE_PROFIT: "💰 達1R停利了結 (TAKE_PROFIT)",
    TRIM: "✂️ 爆量長上影分批減碼 (TRIM)",
    HOLD: "🛡️ 續抱防守 (HOLD)",
    STOP_LOSS_SOFT: "⚠️ 軟停損警戒 (STOP_LOSS_SOFT)",
    STOP_LOSS_HARD: "🛑 硬停損出場 (STOP_LOSS_HARD)",
    FORCE_CLOSE: "🚨 13:15 強制平倉 (FORCE_CLOSE)",
    FORCE_COVER_SQUEEZE: "🆘 防標借鎖漲停立即回補 (FORCE_COVER_SQUEEZE)",
    WATCH: "👀 價差過寬觀望 (WATCH)",
    WAIT: "⏳ 等待觸發 (WAIT)",
    DATA_STALE: "❌ 連續無效報價 (DATA_STALE)",
  };
  const posLabel =
    posMode === "daytrade"
      ? `當沖多單持倉（進場 ${fmtNum(effectiveEntry)}｜0.6x ATR）`
      : posMode === "daytrade_short"
      ? `當沖空單持倉（進場 ${fmtNum(effectiveEntry)}｜0.6x ATR＋防標借）`
      : posMode === "swing"
      ? `波段持倉（進場 ${fmtNum(effectiveEntry)}｜1.5x ATR）`
      : "空手（雙向當沖＋波段進場判斷）";
  const volRatio = pre.vol_5d > 0 ? `${(snap.est_vol / pre.vol_5d).toFixed(2)}x` : "—";
  const spreadPct = `${(Number(snap.spread_pct || 0) * 100).toFixed(2)}%`;
  const outerPct = `${(Number(snap.outer_ratio || 0) * 100).toFixed(1)}%`;
  const innerPct = `${((Number.isFinite(Number(snap.inner_ratio)) ? Number(snap.inner_ratio) : 1 - Number(snap.outer_ratio || 0.5)) * 100).toFixed(1)}%`;
  const distLu = RealtimeSignal.DaytradeStrategy.distToLimitUp(snap.price || mis.price, snap.limit_up);
  const distLuTxt = Number.isFinite(distLu) && snap.limit_up > 0 ? `${(distLu * 100).toFixed(1)}%` : "—";

  const lines = [
    `⚡ <b>證交所雙模式即時買賣建議｜${escapeHtml(name)}（${escapeHtml(code)}）</b>`,
    `${mis.market === "TPEx" ? "上櫃" : "上市"}｜大盤 ${escapeHtml(regime)}｜報價 ${escapeHtml(mis.date || "—")} ${escapeHtml(mis.time || "—")}`,
    `🧭 <b>即時決策（買進／持有／賣出）</b>：當沖 <b>${decBadge(decDT)}</b> ｜ 波段 <b>${decBadge(decSW)}</b>`,
    `倉位模式：<b>${posLabel}</b>`,
    "",
    `⚡ <b>【當沖模式 DAYTRADE｜${sigDT?.extra?.side === "SHORT" ? "空方" : "多方"}】${escapeHtml(actionMeta[sigDT.action] || sigDT.action)}</b>${sigDT.priority === "CRITICAL" ? " 🔥CRITICAL" : ""}`,
    `• 判定：${escapeHtml(sigDT.reason)}`,
    `• 停損：<b>${sigDT.stop_price ? fmtNum(sigDT.stop_price) : "—"}</b>｜目標：<b>${sigDT.target_price ? fmtNum(sigDT.target_price) : "—"}</b>｜距漲停緩衝 ${distLuTxt}｜必平倉 13:15`,
    "",
    `📈 <b>【波段模式 SWING】${escapeHtml(actionMeta[sigSW.action] || sigSW.action)}</b>${sigSW.priority === "CRITICAL" ? " 🔥CRITICAL" : ""}`,
    `• 判定：${escapeHtml(sigSW.reason)}`,
    `• 防守停損價：<b>${sigSW.stop_price ? fmtNum(sigSW.stop_price) : "—"}</b>（KEY_LOW ${fmtNum(pre.key_low)} / 1.5x ATR）｜HVN壓力：<b>${sigSW.target_price ? fmtNum(sigSW.target_price) : "—"}</b>｜尾盤 MA5 ${fmtNum(pre.ma5)}`,
    "",
    `💹 <b>證交所即時行情與 5分K（${built.barCount} 根）</b>`,
    `• 即時價：<b>${fmtNum(mis.price)}</b>（${Number.isFinite(mis.change) ? `${mis.change >= 0 ? "+" : ""}${mis.change}` : "—"} / ${fmtSignedPct(mis.pct)}）｜漲停 ${fmtNum(snap.limit_up)}／跌停 ${fmtNum(snap.limit_down)}`,
    `• 估計 VWAP：<b>${fmtNum(snap.est_vwap)}</b>｜ORB ${fmtNum(snap.orb_high)} / ${fmtNum(snap.orb_low)}｜U型預估量 ${Math.round(snap.est_vol).toLocaleString("en-US")} 張（${volRatio}）`,
    `• 外/內盤比：<b>${outerPct} / ${innerPct}</b>｜買一 ${fmtNum(snap.bid1)} / 賣一 ${fmtNum(snap.ask1)}（價差 ${spreadPct}）`,
    `• 5分K：收 ${fmtNum(snap.bar5m_close)}（${snap.bar5m_is_red ? "紅K" : "黑K"}）｜連破/站VWAP ${snap.consec_below_vwap}/${snap.consec_above_vwap || 0} 根｜反彈遇壓：${snap.touched_vwap_from_below ? "是" : "否"}`,
  ];

  const top3Book = [];
  for (let i = 0; i < 3; i++) {
    const b = mis.bids?.[i];
    const a = mis.asks?.[i];
    if (b || a) {
      top3Book.push(`檔${i + 1}：買 ${b ? `${fmtNum(b.price)}(${b.vol})` : "—"} ｜ 賣 ${a ? `${fmtNum(a.price)}(${a.vol})` : "—"}`);
    }
  }
  if (top3Book.length) {
    lines.push("", "📋 <b>即時五檔（前三檔）</b>", ...top3Book);
  }
  lines.push("", "<i>雙模式引擎：雙向當沖 DaytradeStrategy ＋ 波段 SwingStrategy（與網頁版完全同步）</i>");

  const refEp = Math.round((mis.prevClose || mis.price || 0) * 100) / 100;
  return {
    text: lines.join("\n"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🔄 立即更新即時", callback_data: `rt:${code}:${posMode}:${entryPrice || ""}` },
          { text: "📊 切換盤後分析", callback_data: `stock:${code}` },
        ],
        [
          { text: posMode === "none" ? "• 空手雙向" : "空手雙向", callback_data: `rt:${code}:none` },
          { text: posMode === "daytrade" ? "• 當沖多單" : "當沖多單", callback_data: `rt:${code}:daytrade:${refEp}` },
          { text: posMode === "daytrade_short" ? "• 當沖空單" : "當沖空單", callback_data: `rt:${code}:daytrade_short:${refEp}` },
          { text: posMode === "swing" ? "• 波段持倉" : "波段持倉", callback_data: `rt:${code}:swing:${refEp}` },
        ],
        [{ text: "🌐 網頁版開啟雙模式即時", url: `${siteBase}/?stock=${encodeURIComponent(code)}` }],
      ],
    },
  };
}

// Fetch static JSON safely:
// 1. Prefer Cloudflare Service Binding SITE_ASSETS (avoids workers.dev same-account Error 1042)
// 2. Fallback to external GitHub Pages origin (DATA_FALLBACK_URL)
// Note: when preferExternal=true (used by daily scheduled cron), try GitHub Pages first so
// GitHub Actions daily data updates are picked up immediately without waiting for manual CF deploy.
export async function fetchSiteJson(relPath, env, fetcher = fetch, { preferExternal = false } = {}) {
  const cleanPath = String(relPath).replace(/^\/+/, "");
  const fallbackBase = (env.DATA_FALLBACK_URL || DEFAULT_DATA_FALLBACK).replace(/\/$/, "");
  const tryBinding = async () => {
    if (!env.SITE_ASSETS || typeof env.SITE_ASSETS.fetch !== "function") {
      throw new Error("SITE_ASSETS binding unavailable");
    }
    const res = await env.SITE_ASSETS.fetch(`https://site.internal/${cleanPath}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`SITE_ASSETS HTTP ${res.status} for ${cleanPath}`);
    return res.json();
  };
  const tryExternal = async () => {
    const res = await fetcher(`${fallbackBase}/${cleanPath}?t=${Math.floor(Date.now() / 60000)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`FALLBACK HTTP ${res.status} for ${cleanPath}`);
    return res.json();
  };

  if (preferExternal) {
    try {
      return await tryExternal();
    } catch {
      return await tryBinding();
    }
  }
  try {
    return await tryBinding();
  } catch {
    return await tryExternal();
  }
}

async function getSnapshot(env, fetcher = fetch, options = {}) {
  const now = Date.now();
  if (!options.preferExternal && snapshotCache.data && now - snapshotCache.fetchedAt < CACHE_TTL_MS) {
    return snapshotCache.data;
  }
  const data = await fetchSiteJson("data/market/latest.json", env, fetcher, options);
  if (!options.preferExternal) snapshotCache = { data, fetchedAt: now };
  return data;
}

async function getChipsStocks(env, fetcher = fetch, options = {}) {
  const now = Date.now();
  if (!options.preferExternal && chipsCache.data && now - chipsCache.fetchedAt < CACHE_TTL_MS) {
    return chipsCache.data;
  }
  const data = await fetchSiteJson("data/chips/stocks-latest.json", env, fetcher, options);
  if (!options.preferExternal) chipsCache = { data, fetchedAt: now };
  return data;
}

async function fetchStockApi(code, mode, env, fetcher = fetch, timeoutMs = 18000) {
  const query = `?stock=${encodeURIComponent(code)}&mode=${encodeURIComponent(mode)}`;
  if (env.STOCK_API && typeof env.STOCK_API.fetch === "function") {
    const res = await env.STOCK_API.fetch(`https://stock-api.internal/${query}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`STOCK_API HTTP ${res.status}`);
    return res.json();
  }
  const base = (env.STOCK_API_BASE || DEFAULT_STOCK_API_BASE).replace(/\/$/, "");
  const res = await fetcher(`${base}/${query}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`STOCK_API HTTP ${res.status}`);
  return res.json();
}

async function queryStockReport(code, env, fetcher = fetch, { bypassCache = false } = {}) {
  const cacheKey = String(code);
  const now = Date.now();
  if (!bypassCache && !env.__DISABLE_STOCK_CACHE) {
    const cached = stockReportCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.data;
    }
  }

  let data = null;
  try {
    // Use SCAN_LITE (default FULL profile): skips 20-month official TWSE monthly CSV loop
    // (cuts cold-cache latency on TWSE stocks like 2454 from ~26s down to ~1-2s)
    // while keeping dailySeries (220 bars), dailyRsi5, fib, volume, actionGate, chaseRisk, exitRisk.
    data = await fetchStockApi(code, "SCAN_LITE", env, fetcher, 18000);
  } catch {
    data = null;
  }

  if (!data || data.error || !Array.isArray(data.dailySeries) || !data.dailySeries.length) {
    data = await fetchStockApi(code, "FULL", env, fetcher, 20000);
  }

  if (data && !data.error && !env.__DISABLE_STOCK_CACHE) {
    if (stockReportCache.size >= STOCK_CACHE_MAX) {
      const oldestKey = stockReportCache.keys().next().value;
      if (oldestKey !== undefined) stockReportCache.delete(oldestKey);
    }
    stockReportCache.set(cacheKey, { data, fetchedAt: now });
  }
  return data;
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

async function sendFormattedMessage(chatId, msg, env, fetcher = fetch) {
  return callTelegram(
    env,
    "sendMessage",
    {
      chat_id: chatId,
      text: msg.text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(msg.reply_markup ? { reply_markup: msg.reply_markup } : {}),
    },
    fetcher
  );
}

// --- Subscriber KV management ---
export async function getSubscribers(env) {
  if (!env.TELEGRAM_BOT_KV) return [];
  const raw = await env.TELEGRAM_BOT_KV.get(KV_SUBSCRIBERS_KEY);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

export async function addSubscriber(chatId, env) {
  if (!env.TELEGRAM_BOT_KV) throw new Error("尚未綁定訂閱儲存空間 (TELEGRAM_BOT_KV)");
  const id = String(chatId);
  const list = await getSubscribers(env);
  const already = list.includes(id);
  if (!already) {
    list.push(id);
    await env.TELEGRAM_BOT_KV.put(KV_SUBSCRIBERS_KEY, JSON.stringify(list));
  }
  return { already, total: list.length };
}

export async function removeSubscriber(chatId, env) {
  if (!env.TELEGRAM_BOT_KV) throw new Error("尚未綁定訂閱儲存空間 (TELEGRAM_BOT_KV)");
  const id = String(chatId);
  const list = await getSubscribers(env);
  const next = list.filter((x) => x !== id);
  const removed = next.length !== list.length;
  if (removed) {
    await env.TELEGRAM_BOT_KV.put(KV_SUBSCRIBERS_KEY, JSON.stringify(next));
  }
  return { removed, total: next.length };
}

export async function loadMarketBundle(env, fetcher = fetch, options = {}) {
  const [taiex, snapshot, kronos1d, kronos20d, strategies, sectorFlow] = await Promise.all([
    fetchSiteJson("data/index/TAIEX.json", env, fetcher, options),
    getSnapshot(env, fetcher, options).catch(() => null),
    fetchSiteJson("data/kronos/TAIEX.json", env, fetcher, options).catch(() => null),
    fetchSiteJson("data/kronos-future/TAIEX.json", env, fetcher, options).catch(() => null),
    fetchSiteJson("data/market/telegram-strategies.json", env, fetcher, options).catch(() => null),
    fetchSiteJson("data/chips/sector-flow.json", env, fetcher, options).catch(() => null),
  ]);
  return { taiex, snapshot, kronos1d, kronos20d, strategies, sectorFlow };
}

// Daily post-close broadcast runner (invoked by Cloudflare Cron Trigger or POST /broadcast)
export async function runDailyBroadcast(env, fetcher = fetch, { force = false } = {}) {
  const siteBase = (env.SITE_BASE_URL || DEFAULT_SITE_BASE).replace(/\/$/, "");
  const subscribers = await getSubscribers(env);
  if (!subscribers.length) {
    return { sent: false, reason: "no_subscribers", subscriberCount: 0 };
  }

  const bundle = await loadMarketBundle(env, fetcher, { preferExternal: true });
  const tradeDate = bundle.taiex?.closeDate;
  if (!tradeDate || !bundle.snapshot?.tradeDateIso) {
    return { sent: false, reason: "data_unavailable" };
  }
  // Ensure market snapshot, index, 1-day model, 20-day model, and 3-strategy snapshot are aligned on the same trade date
  const aligned =
    bundle.snapshot.tradeDateIso === tradeDate &&
    bundle.kronos1d?.asOf === tradeDate &&
    bundle.kronos20d?.asOf === tradeDate &&
    bundle.strategies?.tradeDateIso === tradeDate;
  if (!force && !aligned) {
    return {
      sent: false,
      reason: "waiting_same_day_models",
      dates: {
        taiex: tradeDate,
        snapshot: bundle.snapshot?.tradeDateIso || null,
        kronos1d: bundle.kronos1d?.asOf || null,
        kronos20d: bundle.kronos20d?.asOf || null,
        strategies: bundle.strategies?.tradeDateIso || null,
      },
    };
  }

  if (!force && env.TELEGRAM_BOT_KV) {
    const lastDate = await env.TELEGRAM_BOT_KV.get(KV_LAST_BROADCAST_KEY);
    if (lastDate && lastDate >= tradeDate) {
      return { sent: false, reason: "already_broadcasted", tradeDate, lastDate };
    }
  }

  const marketMsg = formatMarketMessage({ ...bundle, siteBase });
  marketMsg.text = `🔔 <b>【每日盤後自動推播｜${escapeHtml(tradeDate)}】</b>\n\n${marketMsg.text}`;
  const strategyMsg = formatDailyStrategiesMessage(bundle.strategies, siteBase);

  let delivered = 0;
  let failed = 0;
  for (const chatId of subscribers) {
    try {
      await sendFormattedMessage(chatId, marketMsg, env, fetcher);
      await sendFormattedMessage(chatId, strategyMsg, env, fetcher);
      delivered++;
    } catch {
      failed++;
    }
  }

  if (delivered > 0 && env.TELEGRAM_BOT_KV) {
    await env.TELEGRAM_BOT_KV.put(KV_LAST_BROADCAST_KEY, tradeDate);
  }
  return { sent: delivered > 0, tradeDate, delivered, failed, subscriberCount: subscribers.length };
}

function isChatAllowed(chatId, env) {
  const allow = String(env.ALLOWED_CHAT_IDS || "").trim();
  if (!allow) return true;
  const set = new Set(allow.split(",").map((s) => s.trim()).filter(Boolean));
  return set.has(String(chatId));
}

// Returns either a single message object { text, reply_markup } or an array of messages
export async function handleCommand(parsed, chatId, env, fetcher = fetch) {
  const siteBase = (env.SITE_BASE_URL || DEFAULT_SITE_BASE).replace(/\/$/, "");

  if (parsed.type === "help") return formatHelpMessage(siteBase);
  if (parsed.type === "myid") {
    return { text: `🪪 這個對話的 <b>Chat ID</b> 是：<code>${escapeHtml(chatId)}</code>` };
  }

  if (parsed.type === "subscribe") {
    const res = await addSubscriber(chatId, env);
    return {
      text: res.already
        ? "✅ 這個對話已經在<b>每日盤後自動推播</b>名單中！\n每個交易日盤後（大盤日K、明日與 20 日 Kronos 模型更新完成後）將自動發送大盤預測與六大策略總覽（V9.6）。"
        : "🔔 <b>訂閱成功！</b>\n之後每個交易日盤後（約 15:15～18:00，待資料與模型同日核對完成），會自動推播：\n1. 大盤位階、三大法人籌碼＋明日與未來 20 交易日 Kronos 推演\n2. 齊天大聖 QUANT Terminal V9.6 六大策略（主升段 v2.1／當沖多空 V5／強勢飆股 v2.1／MACD+ v2／AI篩選 v2）",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "📰 立即看今日盤後日報", callback_data: "cmd:daily" },
            { text: "🔕 取消訂閱", callback_data: "cmd:unsubscribe" },
          ],
        ],
      },
    };
  }

  if (parsed.type === "unsubscribe") {
    const res = await removeSubscriber(chatId, env);
    return {
      text: res.removed
        ? "🔕 已取消此對話的每日盤後自動推播。之後仍可隨時手動查詢，或輸入 /subscribe 重新訂閱。"
        : "ℹ️ 此對話目前尚未訂閱每日盤後推播。",
      reply_markup: {
        inline_keyboard: [[{ text: "🔔 重新訂閱每日推播", callback_data: "cmd:subscribe" }]],
      },
    };
  }

  if (parsed.type === "market") {
    const bundle = await loadMarketBundle(env, fetcher);
    return formatMarketMessage({ ...bundle, siteBase });
  }

  if (parsed.type === "sentiment") {
    const [taiex, snapshot, sectorFlow] = await Promise.all([
      fetchSiteJson("data/index/TAIEX.json", env, fetcher).catch(() => null),
      getSnapshot(env, fetcher).catch(() => null),
      fetchSiteJson("data/chips/sector-flow.json", env, fetcher).catch(() => null),
    ]);
    return formatSentimentMessage({ taiex, snapshot, sectorFlow, siteBase });
  }

  if (parsed.type === "chips") {
    const sectorFlow = await fetchSiteJson("data/chips/sector-flow.json", env, fetcher).catch(() => null);
    return formatChipsMessage(sectorFlow, siteBase);
  }

  if (parsed.type === "etf") {
    const etfDoc = await fetchSiteJson("data/etf/holdings-latest.json", env, fetcher).catch(() => null);
    return formatEtfMessage(etfDoc, siteBase);
  }

  if (parsed.type === "daily") {
    const bundle = await loadMarketBundle(env, fetcher);
    const m1 = formatMarketMessage({ ...bundle, siteBase });
    const m2 = formatDailyStrategiesMessage(bundle.strategies, siteBase);
    return [m1, m2];
  }

  if (parsed.type === "screen") {
    const strategies = await fetchSiteJson("data/market/telegram-strategies.json", env, fetcher).catch(() => null);
    return formatScreenMessage(strategies, parsed.mode, siteBase);
  }

  if (parsed.type === "postclose_fetch") {
    const liveData = await fetchMarketApiJson("market=POSTCLOSE_LIVE_FETCH&force=1", env, fetcher, { method: "POST" }).catch((err) => ({
      ok: false,
      error: String(err?.message || err),
    }));
    return formatPostCloseFetchMessage(liveData, siteBase);
  }

  if (parsed.type === "realtime") {
    let code = "";
    const q = String(parsed.query || "").trim();
    if (/^[1-9]\d{3}$/.test(q)) {
      code = q;
    } else {
      const snapshot = await getSnapshot(env, fetcher).catch(() => null);
      const resolved = resolveStockFromSnapshot(q, snapshot);
      if (resolved.exact?.code) {
        code = String(resolved.exact.code);
      } else if (resolved.matches.length > 1) {
        return {
          text: `找到多檔符合「<b>${escapeHtml(q)}</b>」的股票，請點選要查即時買賣的標的：`,
          reply_markup: {
            inline_keyboard: resolved.matches.map((m) => [
              { text: `⚡ ${m.code} ${m.name}（${fmtNum(m.close)}）`, callback_data: `rt:${m.code}:none` },
            ]),
          },
        };
      } else {
        return {
          text: `⚠️ 找不到「<b>${escapeHtml(q)}</b>」對應的台股代號，請輸入例如 <code>/rt 2330</code>。`,
        };
      }
    }

    const [rtData, manifest, hub] = await Promise.all([
      fetchMarketApiJson(`market=TWSE_REALTIME&code=${encodeURIComponent(code)}`, env, fetcher, { method: "GET" }).catch((err) => ({
        ok: false,
        error: String(err?.message || err),
      })),
      fetchSiteJson("data/research/manifest.json", env, fetcher).catch(() => null),
      fetchSiteJson("data/market/postclose-hub.json", env, fetcher).catch(() => null),
    ]);

    if (!rtData || !rtData.ok) {
      return {
        text: `⚠️ 無法取得 <code>${escapeHtml(code)}</code> 證交所即時報價：${escapeHtml(rtData?.error || "請稍後再試")}`,
        reply_markup: {
          inline_keyboard: [[{ text: "🔄 重試即時", callback_data: `rt:${code}:none` }, { text: "📊 改看盤後分析", callback_data: `stock:${code}` }]],
        },
      };
    }

    let premarket = null;
    try {
      const entry = manifest?.stocks?.[code];
      const rel = typeof entry === "string" ? entry : entry?.path;
      if (rel) {
        const stockDoc = await fetchSiteJson(`data/research/${rel}`, env, fetcher).catch(() => null);
        const series = stockDoc?.dailySeries || stockDoc?.bars || [];
        if (series.length >= 10) {
          premarket = RealtimeSignal.computePremarketCache(series, {
            excludeDate: rtData?.mis?.date || "",
            volumeInShares: true,
          });
        }
      }
    } catch {
      /* fallback inside formatter */
    }

    return formatRealtimeSignalMessage({
      rtData,
      premarket,
      posMode: parsed.posMode || "none",
      entryPrice: parsed.entryPrice ?? null,
      marketRegime: hub?.regime?.regime || "YELLOW",
      siteBase,
    });
  }

  if (parsed.type === "stock_code" || parsed.type === "stock_query") {
    let code = parsed.code;
    let snapRow = null;
    let report = null;
    let chipsDoc = null;

    if (parsed.type === "stock_code") {
      // Run snapshot lookup, institutional chips lookup, and Stock API in parallel
      const [snapshot, chips, fetchedReport] = await Promise.all([
        getSnapshot(env, fetcher).catch(() => null),
        getChipsStocks(env, fetcher).catch(() => null),
        queryStockReport(code, env, fetcher, { bypassCache: Boolean(parsed.refresh) }),
      ]);
      if (snapshot?.rows) {
        snapRow = snapshot.rows.find((r) => String(r.code) === String(code)) || null;
      }
      chipsDoc = chips;
      report = fetchedReport;
    } else {
      const [snapshot, chips] = await Promise.all([
        getSnapshot(env, fetcher).catch(() => null),
        getChipsStocks(env, fetcher).catch(() => null),
      ]);
      chipsDoc = chips;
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
      report = await queryStockReport(code, env, fetcher, { bypassCache: Boolean(parsed.refresh) });
    }

    if (!report || report.error) {
      return {
        text: `⚠️ 查無 <code>${escapeHtml(code)}</code> 的分析資料：${escapeHtml(report?.error || "請確認代號是否為上市／上櫃普通股")}`,
      };
    }
    const chipsRow = chipsDoc?.stocks?.[String(code)] || null;
    const chipsInfo = chipsRow ? { row: chipsRow, tradeDate: chipsDoc?.tradeDate || "" } : null;
    return formatStockMessage(report, snapRow, siteBase, chipsInfo);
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
    else if (data === "cmd:sentiment") parsed = { type: "sentiment" };
    else if (data === "cmd:chips") parsed = { type: "chips" };
    else if (data === "cmd:etf") parsed = { type: "etf" };
    else if (data === "cmd:daily") parsed = { type: "daily" };
    else if (data === "cmd:fetch") parsed = { type: "postclose_fetch" };
    else if (data === "cmd:subscribe") parsed = { type: "subscribe" };
    else if (data === "cmd:unsubscribe") parsed = { type: "unsubscribe" };
    else if (data === "cmd:help") parsed = { type: "help" };
    else if (data.startsWith("cmd:screen:")) parsed = { type: "screen", mode: data.split(":")[2] || "momentum" };
    else if (data.startsWith("rt:")) {
      const parts = data.split(":");
      parsed = {
        type: "realtime",
        query: parts[1] || "",
        posMode: parts[2] || "none",
        entryPrice: parts[3] && Number.isFinite(Number(parts[3])) ? Number(parts[3]) : null,
      };
    }
    else if (data.startsWith("stock_refresh:")) parsed = { type: "stock_code", code: data.slice(14), refresh: true };
    else if (data.startsWith("stock:")) parsed = { type: "stock_code", code: data.slice(6) };
    else parsed = { type: "help" };
  } else if (update.message?.text) {
    chatId = update.message.chat?.id;
    parsed = parseUserInput(update.message.text);
    const chatType = update.message.chat?.type;
    if ((chatType === "group" || chatType === "supergroup") && parsed.type === "unknown") {
      return;
    }
    if (
      (chatType === "group" || chatType === "supergroup") &&
      parsed.type === "stock_query" &&
      !update.message.text.startsWith("/")
    ) {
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

  if (!commandsSynced && parsed.type === "help" && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_BOT_TOKEN !== "TEST_TOKEN") {
    commandsSynced = true;
    callTelegram(env, "setMyCommands", { commands: BOT_COMMANDS_V93 }, fetcher).catch(() => {
      commandsSynced = false;
    });
  }

  try {
    const reply = await handleCommand(parsed, chatId, env, fetcher);
    const messages = Array.isArray(reply) ? reply : [reply];
    for (const msg of messages) {
      await sendFormattedMessage(chatId, msg, env, fetcher);
    }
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

    if (request.method === "GET" && url.pathname === "/") {
      const subscribers = await getSubscribers(env).catch(() => []);
      const lastBroadcast = env.TELEGRAM_BOT_KV
        ? await env.TELEGRAM_BOT_KV.get(KV_LAST_BROADCAST_KEY).catch(() => null)
        : null;
      return new Response(
        JSON.stringify({
          ok: true,
          service: "vip-6-telegram-bot",
          version: "V9.6",
          webhookConfigured: Boolean(env.TELEGRAM_BOT_TOKEN),
          hasSiteAssetsBinding: Boolean(env.SITE_ASSETS),
          hasKvBinding: Boolean(env.TELEGRAM_BOT_KV),
          subscriberCount: subscribers.length,
          lastBroadcastDate: lastBroadcast,
          commands: ["/start", "/help", "/market", "/sentiment", "/chips", "/etf", "/daily", "/2330", "/momentum", "/daytrade", "/short", "/strong", "/macd", "/ai", "/subscribe", "/unsubscribe", "/myid"],
        }),
        { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    // Secret-protected diagnostics endpoint to verify all commands inside live Worker runtime
    if (request.method === "GET" && url.pathname === "/diag") {
      if (env.TELEGRAM_WEBHOOK_SECRET) {
        const provided = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
        if (!constantTimeEqual(provided, env.TELEGRAM_WEBHOOK_SECRET)) {
          return new Response("Unauthorized", { status: 401 });
        }
      }
      try {
        const [m, sent, ch, etf, mom, dt, dts, st, mp, ai] = await Promise.all([
          handleCommand({ type: "market" }, "diag", env),
          handleCommand({ type: "sentiment" }, "diag", env),
          handleCommand({ type: "chips" }, "diag", env),
          handleCommand({ type: "etf" }, "diag", env),
          handleCommand({ type: "screen", mode: "momentum" }, "diag", env),
          handleCommand({ type: "screen", mode: "daytrade" }, "diag", env),
          handleCommand({ type: "screen", mode: "daytradeShort" }, "diag", env),
          handleCommand({ type: "screen", mode: "strong" }, "diag", env),
          handleCommand({ type: "screen", mode: "macdPlus" }, "diag", env),
          handleCommand({ type: "screen", mode: "aiScreener" }, "diag", env),
        ]);
        return new Response(
          JSON.stringify({
            ok: true,
            version: "V9.6",
            marketLen: m.text.length,
            sentimentLen: sent.text.length,
            chipsLen: ch.text.length,
            etfLen: etf.text.length,
            momentumLen: mom.text.length,
            daytradeLen: dt.text.length,
            daytradeShortLen: dts.text.length,
            strongLen: st.text.length,
            macdPlusLen: mp.text.length,
            aiScreenerLen: ai.text.length,
            marketPreview: m.text.slice(0, 140),
          }),
          { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e?.message || String(e) }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
    }

    // Secret-protected manual broadcast trigger
    if (request.method === "POST" && url.pathname === "/broadcast") {
      if (env.TELEGRAM_WEBHOOK_SECRET) {
        const provided = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
        if (!constantTimeEqual(provided, env.TELEGRAM_WEBHOOK_SECRET)) {
          return new Response("Unauthorized", { status: 401 });
        }
      }
      const force = url.searchParams.get("force") === "1";
      const result = await runDailyBroadcast(env, fetch, { force });
      return new Response(JSON.stringify(result), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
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

  async scheduled(_event, env, ctx) {
    const job = runDailyBroadcast(env, fetch, { force: false }).catch((e) => {
      console.error("Daily Telegram broadcast failed:", e?.message || e);
    });
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(job);
    } else {
      await job;
    }
  },
};
