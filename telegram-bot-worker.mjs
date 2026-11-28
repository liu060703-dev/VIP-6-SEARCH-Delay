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

const DEFAULT_SITE_BASE = "https://vip-6-search-delay.liu060703.workers.dev";
const DEFAULT_DATA_FALLBACK = "https://liu060703-dev.github.io/VIP-6-SEARCH-Delay";
const DEFAULT_STOCK_API_BASE = "https://vip-6-stock-api.liu060703.workers.dev";
const CACHE_TTL_MS = 5 * 60 * 1000;
const KV_SUBSCRIBERS_KEY = "tg:subscribers:v1";
const KV_LAST_BROADCAST_KEY = "tg:last_broadcast_date:v1";

const STOCK_CACHE_MAX = 200;

let snapshotCache = { data: null, fetchedAt: 0 };
let chipsCache = { data: null, fetchedAt: 0 };
const stockReportCache = new Map();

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
  if (/^\/(momentum|主升|top)$/.test(lower) || /^(主升|主升股|主動式主升)$/.test(normalized)) {
    return { type: "screen", mode: "momentum" };
  }
  if (/^\/(daytrade|dt|當沖)$/.test(lower) || /^(當沖|明日當沖)$/.test(normalized)) {
    return { type: "screen", mode: "daytrade" };
  }
  if (/^\/(strong|飆股)$/.test(lower) || /^(飆股|強勢飆股)$/.test(normalized)) {
    return { type: "screen", mode: "strong" };
  }
  if (/^\/(macd\+?|強化macd\+?)$/.test(lower) || /^(macd\+?|強化\s*macd\+?)$/i.test(normalized)) {
    return { type: "screen", mode: "macdPlus" };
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
    "🐒 <b>孫悟空STOCK 9.2LX｜台股查股與盤後推播機器人</b>",
    "<i>從🪨石頭少爺Agent蹦出來的</i>",
    "",
    "直接傳送指令或股票代號／名稱即可查詢：",
    "• <code>/market</code> 或 <code>大盤</code> — 大盤分析（位階、明日與 20 日 Kronos 推演）",
    "• <code>/daily</code> 或 <code>盤後日報</code> — 立即查看完整盤後推播日報",
    "• <code>2330</code> 或 <code>台積電</code> — 查詢個股技術結構、三大法人買賣超與隔日進出場建議",
    "• <code>/momentum</code>（<code>/主升</code>）— 主升段正式候選",
    "• <code>/daytrade</code>（<code>/當沖</code>）— 當沖標的正式候選",
    "• <code>/strong</code>（<code>/飆股</code>）— 強勢飆股篩選正式候選",
    "• <code>/macd</code>（<code>強化MACD+</code>）— MACD 剛金叉＋股本 &lt; 50 億 Top 8",
    "• <code>/subscribe</code> ／ <code>/unsubscribe</code> — 訂閱或取消每日盤後自動推播",
    "• <code>/myid</code> — 顯示此對話 Chat ID",
    "",
    "<i>註：本機器人僅提供盤後公開行情與結構化研究參考，不構成買賣建議。</i>",
  ].join("\n");

  const reply_markup = {
    inline_keyboard: [
      [
        { text: "📈 大盤分析", callback_data: "cmd:market" },
        { text: "📰 今日盤後日報", callback_data: "cmd:daily" },
      ],
      [
        { text: "🚀 主升段", callback_data: "cmd:screen:momentum" },
        { text: "⚡ 當沖標的", callback_data: "cmd:screen:daytrade" },
      ],
      [
        { text: "🔥 強勢飆股", callback_data: "cmd:screen:strong" },
        { text: "📊 強化 MACD+", callback_data: "cmd:screen:macdPlus" },
      ],
      [
        { text: "🔔 訂閱每日盤後推播", callback_data: "cmd:subscribe" },
        { text: "🔎 查台積電 2330", callback_data: "stock:2330" },
      ],
      [{ text: "🌐 開啟完整網頁版", url: siteBase }],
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
          { text: "🔄 重新整理大盤", callback_data: "cmd:market" },
          { text: "📰 完整盤後日報", callback_data: "cmd:daily" },
        ],
        [
          { text: "🚀 主升", callback_data: "cmd:screen:momentum" },
          { text: "⚡ 當沖", callback_data: "cmd:screen:daytrade" },
          { text: "🔥 飆股", callback_data: "cmd:screen:strong" },
          { text: "📊 MACD+", callback_data: "cmd:screen:macdPlus" },
        ],
        [{ text: "🌐 開啟網頁版大盤圖表與圖片報告", url: siteBase }],
      ],
    },
  };
}

export function formatDailyStrategiesMessage(strategies, siteBase = DEFAULT_SITE_BASE) {
  const date = strategies?.tradeDateIso || "最新交易日";
  if (strategies?.schema !== "shitou-telegram-strategies-v1") {
    return {
      text: `⚠️ <b>每日盤後四大策略焦點</b>\n目前尚未取得已核對的正式策略掃描結果，請稍後再試或於網頁版執行掃描。`,
      reply_markup: { inline_keyboard: [[{ text: "🌐 開啟網頁版掃描", url: siteBase }]] },
    };
  }

  const sections = [
    { key: "momentum", title: "🚀 主動式主升（正式候選）" },
    { key: "daytrade", title: "⚡ 明日當沖（正式候選）" },
    { key: "strong", title: "🔥 強勢飆股（正式候選）" },
    { key: "macdPlus", title: "📊 強化 MACD+（剛金叉＋股本 < 50 億）" },
  ];

  const lines = [
    `🎯 <b>每日盤後四大策略正式結果｜${escapeHtml(date)}</b>`,
    "與網站四大策略引擎完全一致；點下方按鈕可查個股明細",
  ];
  const seen = new Map();

  for (const sec of sections) {
    const bucket = strategies[sec.key] || {};
    const list = Array.isArray(bucket.items) ? bucket.items.slice(0, 5) : [];
    const total = Number.isFinite(bucket.total) ? bucket.total : list.length;
    lines.push("", `<b>${escapeHtml(sec.title)}（共 ${total} 檔）</b>`);
    if (!list.length) {
      lines.push("• 今日無符合嚴格條件之正式候選");
      continue;
    }
    list.forEach((r, idx) => {
      if (sec.key === "macdPlus") {
        const volText = r.insufficientPrev5Vol ? `量 ${r.lots}張` : `量 ${r.lots}張(${r.volRatio5}x)`;
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${escapeHtml(r.grade)}級 ${r.totalScore}分｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜${volText}｜股本 ${r.paidInCapitalYi}億`
        );
      } else {
        const scoreText = sec.key === "momentum" ? `${r.grade}級 ${r.score}/${r.scoreMax || 10}` : `${r.grade}級 ${r.score}分`;
        const refText =
          sec.key === "momentum"
            ? `B ${fmtNum(r.B)}／A ${fmtNum(r.A)}`
            : `觸發 ${fmtNum(r.trigger)}／防 ${fmtNum(r.support)}`;
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${escapeHtml(scoreText)}｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜${refText}`
        );
      }
      if (!seen.has(r.code) && seen.size < 6) seen.set(r.code, r);
    });
    if (sec.key === "daytrade" && Number(bucket.earlyWatchCount) > 0) {
      lines.push(`   <i>另含 🌱 提前注意觀察股 ${bucket.earlyWatchCount} 檔（輸入 /daytrade 查看）</i>`);
    }
  }

  lines.push("", "<i>以上與網站四大策略正式掃描一致，僅供盤後研究參考，不構成買賣建議。</i>");

  const quickButtons = [...seen.values()].map((r) => ({
    text: `🔎 ${r.code} ${r.name}`,
    callback_data: `stock:${r.code}`,
  }));
  const keyboard = [];
  for (let i = 0; i < quickButtons.length; i += 2) {
    keyboard.push(quickButtons.slice(i, i + 2));
  }
  keyboard.push([
    { text: "🌐 開啟網頁版完整掃描", url: siteBase },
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
          { text: `🔄 重查 ${name === code ? code : `${name} ${code}`}`, callback_data: `stock_refresh:${code}` },
          { text: "📈 看大盤", callback_data: "cmd:market" },
        ],
        [{ text: "🌐 開啟網頁版完整圖表", url: `${siteBase}/?stock=${encodeURIComponent(code)}` }],
      ],
    },
  };
}

export function formatScreenMessage(strategies, mode, siteBase = DEFAULT_SITE_BASE) {
  const titles = {
    momentum: "🚀 主動式主升｜正式候選",
    daytrade: "⚡ 明日當沖｜正式候選",
    strong: "🔥 強勢飆股｜正式候選",
    macdPlus: "📊 強化 MACD+｜Top 8 短線候選",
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
  const earlyList = mode === "daytrade" && Array.isArray(bucket.earlyWatch) ? bucket.earlyWatch.slice(0, 5) : [];
  const total = Number.isFinite(bucket.total) ? bucket.total : list.length;
  const date = strategies.tradeDateIso || "最新交易日";

  const lines = [
    `<b>${title}（共 ${total} 檔）</b>`,
    `行情基準：${escapeHtml(date)}｜已掃描 ${bucket.scanned ?? "—"} 檔（與網站引擎同步）`,
    "",
  ];

  if (!list.length) {
    lines.push("今日無符合嚴格條件之正式候選標的（不放寬條件或補塞其他股票）。");
  } else {
    list.forEach((r, idx) => {
      if (mode === "momentum") {
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${escapeHtml(r.grade)}級 ${r.score}/${r.scoreMax || 10}`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜B ${fmtNum(r.B)}／C ${fmtNum(r.C)}／A ${fmtNum(r.A)}｜${escapeHtml(r.stage || "")}`
        );
      } else if (mode === "daytrade") {
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${escapeHtml(r.grade)}級 ${r.score}分｜${escapeHtml(r.setup || "觀察")}`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜觸發 ${fmtNum(r.trigger)}／防 ${fmtNum(r.support)}｜量額 ${fmtBillion(r.tradeValue)}`
        );
      } else if (mode === "macdPlus") {
        const volStr = r.insufficientPrev5Vol ? `${r.lots}張(前5日均量不足)` : `${r.lots}張(${r.volRatio5}x)`;
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${escapeHtml(r.grade)}級 ${r.totalScore}分｜股本 ${r.paidInCapitalYi}億`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜量 ${volStr}｜MA20 ${fmtNum(r.ma20)}（${fmtSignedPct(r.ma20BiasPct)}）｜追高風險：${escapeHtml(r.riskLabel || "—")}`
        );
      } else {
        lines.push(
          `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜${escapeHtml(r.grade)}級 ${r.score}分（品質 ${r.executionQuality ?? "—"}）`,
          `   收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）｜觸發 ${fmtNum(r.trigger)}／防 ${fmtNum(r.support)}｜${escapeHtml(r.phase || "")}`
        );
      }
    });
  }

  if (earlyList.length) {
    lines.push("", `🌱 <b>提前注意（僅列隔日觀察，非正式順位｜共 ${bucket.earlyWatchCount || earlyList.length} 檔）</b>`);
    earlyList.forEach((r, idx) => {
      lines.push(
        `${idx + 1}. <b>${escapeHtml(r.code)} ${escapeHtml(r.name)}</b>｜C級 ${r.score}分｜收 ${fmtNum(r.close)}（${fmtSignedPct(r.pct)}）`
      );
    });
  }

  lines.push("", "<i>點下方按鈕可直接查個股完整結構與風控；資料僅供盤後研究參考。</i>");

  const buttonItems = [...list.slice(0, 6)];
  if (!buttonItems.length && earlyList.length) buttonItems.push(...earlyList.slice(0, 4));
  const stockButtons = buttonItems.map((r) => ({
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
        ? "✅ 這個對話已經在<b>每日盤後自動推播</b>名單中！\n每個交易日盤後（大盤日K、明日與 20 日 Kronos 模型更新完成後）將自動發送大盤預測與四大策略焦點。"
        : "🔔 <b>訂閱成功！</b>\n之後每個交易日盤後（約 15:15～18:00，待資料與模型同日核對完成），會自動推播：\n1. 大盤位階、三大法人籌碼＋明日與未來 20 交易日 Kronos 推演\n2. 主升／當沖／飆股／強化 MACD+ 四大策略焦點",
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
    else if (data === "cmd:daily") parsed = { type: "daily" };
    else if (data === "cmd:subscribe") parsed = { type: "subscribe" };
    else if (data === "cmd:unsubscribe") parsed = { type: "unsubscribe" };
    else if (data.startsWith("cmd:screen:")) parsed = { type: "screen", mode: data.split(":")[2] || "momentum" };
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
          webhookConfigured: Boolean(env.TELEGRAM_BOT_TOKEN),
          hasSiteAssetsBinding: Boolean(env.SITE_ASSETS),
          hasKvBinding: Boolean(env.TELEGRAM_BOT_KV),
          subscriberCount: subscribers.length,
          lastBroadcastDate: lastBroadcast,
          commands: ["/start", "/help", "/market", "/daily", "/2330", "/momentum", "/daytrade", "/strong", "/macd", "/subscribe", "/unsubscribe", "/myid"],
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
        const [m, mom, dt, st] = await Promise.all([
          handleCommand({ type: "market" }, "diag", env),
          handleCommand({ type: "screen", mode: "momentum" }, "diag", env),
          handleCommand({ type: "screen", mode: "daytrade" }, "diag", env),
          handleCommand({ type: "screen", mode: "strong" }, "diag", env),
        ]);
        return new Response(
          JSON.stringify({
            ok: true,
            marketLen: m.text.length,
            momentumLen: mom.text.length,
            daytradeLen: dt.text.length,
            strongLen: st.text.length,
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
