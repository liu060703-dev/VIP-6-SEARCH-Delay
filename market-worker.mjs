// BEGIN EMBEDDED DAILY CONTRACT
/* Shared wire contract. Embedded verbatim in both standalone Workers by build-worker-contract.cjs. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.ShitouWorkerDataContractV1=api;})(globalThis,function(){
'use strict';
const SCHEMA='shitou-daily-contract-v1',VERSION='R4.9.3-CONTRACT.1';
const fields=['date','open','high','low','close','volume'];
const clone=x=>JSON.parse(JSON.stringify(x));
const bars=x=>(x||[]).map(r=>Object.fromEntries(fields.map(k=>[k,k==='date'?String(r[k]):Number(r[k])])));
function fingerprint(rows){const text=JSON.stringify(bars(rows));let h=2166136261;for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,16777619);}return rows.length+'-'+(h>>>0).toString(16);}
const adapters=Object.freeze({YAHOO_CHART:{field:'indicators.quote.volume',inputUnit:'shares',multiplier:1},TWSE_MIS:{field:'v',inputUnit:'lots',multiplier:1000},TWSE_STOCK_DAY:{field:'成交股數',inputUnit:'shares',multiplier:1},TPEX_DAILY_HISTORY:{field:'成交仟股',inputUnit:'thousand-shares',multiplier:1000},VERIFIED_LATEST_SNAPSHOT:{field:'volume',inputUnit:'shares',multiplier:1},GITHUB_VERIFIED_OFFICIAL_DAILY_ARCHIVE:{field:'volume',inputUnit:'shares',multiplier:1}});
function unitEvidence(ids){return [...new Set(ids)].map(adapter=>({adapter,...adapters[adapter],outputUnit:'shares'}));}
function refresh(report,rows,extra={}){
 const r={...report},m=r.dailySeriesMeta||{},out=clone(rows);
 r.dailySeries=out;if(Array.isArray(r.canonicalBars))r.canonicalBars=clone(out);
 r.dailySeriesMeta={...m,returnedBars:out.length,completedDailyRowsAvailable:out.length,completeOhlcvRowsAvailable:out.length,countScope:'RETURNED_SERIES',canonicalBarCount:Array.isArray(r.canonicalBars)?out.length:0,dailySeriesCount:out.length,firstDate:out[0]?.date||null,lastDate:out.at(-1)?.date||null,ascending:out.every((b,i)=>!i||b.date>out[i-1].date),onlyCompletedBars:m.onlyCompletedBars===true,...extra};
 return r;
}
function seal(report,{evidence,originalRows,officialRecoveryEvidence=[],snapshotVerified=false,predecessor=null}={}){
 if(!report||!Array.isArray(report.dailySeries)||!report.dailySeries.length)return report;
 const r=refresh(report,report.dailySeries),prior=report.dataContract;
 const original=clone(originalRows||report.originalDailySeries||report.dailySeries);
 r.originalDailySeries=original;
 const c={schemaVersion:SCHEMA,sourceVersion:VERSION,source:r.dailySeriesMeta.source||null,sourceMode:r.scanMode||r.dailySeriesMeta.mode||'FULL',stock:String(r.stock||r.code||''),market:String(r.market||'').toUpperCase(),closeDate:r.closeDate,completed:r.completed!==false&&r.isComplete!==false&&r.dailySeriesMeta.onlyCompletedBars===true,onlyCompletedBars:r.dailySeriesMeta.onlyCompletedBars===true,volumeUnit:'shares',volumeUnitSource:clone(evidence||prior?.volumeUnitSource||[]),historyBarCount:r.dailySeries.length,originalHistoryFingerprint:fingerprint(original),normalizedHistoryFingerprint:fingerprint(r.dailySeries),officialRecoveryApplied:officialRecoveryEvidence.length>0,officialRecoveryEvidence:clone(officialRecoveryEvidence),snapshotVerified:snapshotVerified===true,revision:predecessor?{reason:'OFFICIAL_GAP_RECOVERY',predecessor}:null};
 r.dataContract=c;r.volumeUnit='shares';r.completed=c.completed;r.isComplete=c.completed;
 r.dailySeriesMeta={...r.dailySeriesMeta,schemaVersion:SCHEMA,volumeUnit:'shares',volumeUnitSource:c.volumeUnitSource};
 return r;
}
function auditQuote(q){
 const official=q.officialTradeValue??(q.tradeValueSource==='ESTIMATED_CLOSE_X_VOLUME'?null:q.tradeValue),volume=Number(q.volume),avg=Number(official)/volume;
 const available=official!=null&&Number(official)>0&&volume>0;
 const conflict=available&&(avg<Number(q.low)-.02||avg>Number(q.high)+.02);
 return {...q,volumeUnit:q.volumeUnit||'shares',volumeSource:q.volumeSource||'OFFICIAL_MARKET_SNAPSHOT',volumeScope:q.volumeScope||'OFFICIAL_REPORTED_SCOPE_UNVERIFIED',tradeValueScope:q.tradeValueScope||'OFFICIAL_REPORTED_SCOPE_UNVERIFIED',volumeScopeAudit:{status:conflict?'UNRESOLVED_SCOPE_CONFLICT':available?'RANGE_CONSISTENT_SCOPE_UNVERIFIED':'AMOUNT_UNAVAILABLE',impliedAverage:available?avg:null,formalVolumeEligible:!conflict,reason:conflict?'成交金額／股數與日K區間口徑待查證；保留原值，不認定假行情':''}};
}
function verify(report){
 const c=report?.dataContract,rows=report?.dailySeries,original=report?.originalDailySeries;
 const bad=reason=>({ok:false,reason});
 if(!c||c.schemaVersion!==SCHEMA||c.sourceVersion!==VERSION)return bad('未知結構化資料契約版本');
 if(report.dailySeriesMeta?.schema!=='daily-ohlcv-v1'||c.sourceMode!==(report.scanMode||report.dailySeriesMeta?.mode||'FULL'))return bad('結構化日K格式／模式衝突');
 if(!Array.isArray(rows)||!rows.length||!Array.isArray(original)||!original.length)return bad('缺少可追蹤原始日K');
 if(c.stock!==String(report.stock||report.code||'')||c.market!==String(report.market||'').toUpperCase()||c.closeDate!==report.closeDate)return bad('結構化資料身分衝突');
 if(c.completed!==true||c.onlyCompletedBars!==true||report.dailySeriesMeta?.onlyCompletedBars!==true)return bad('未確認完成日K');
 if(c.volumeUnit!=='shares'||c.historyBarCount!==rows.length||!['FULL','CORE','DAILY_ONLY','SCAN_LITE','MOMENTUM_LITE'].includes(c.sourceMode))return bad('結構化成交量單位／根數／模式衝突');
 if(c.originalHistoryFingerprint!==fingerprint(original)||c.normalizedHistoryFingerprint!==fingerprint(rows))return bad('原始／標準化指紋不符');
 if(original.some(b=>b.stock&&String(b.stock)!==c.stock||b.code&&String(b.code)!==c.stock||b.market&&String(b.market).toUpperCase()!==c.market))return bad('原始日K股票／市場身分衝突');
 if(!Array.isArray(c.volumeUnitSource)||!c.volumeUnitSource.length)return bad('缺少成交量解析器證據');
 for(const e of c.volumeUnitSource){const a=adapters[e.adapter];if(!a||e.field!==a.field||e.inputUnit!==a.inputUnit||e.multiplier!==a.multiplier||e.outputUnit!=='shares')return bad('成交量來源證據或單位衝突');}
 if(typeof c.snapshotVerified!=='boolean'||typeof c.officialRecoveryApplied!=='boolean'||!Array.isArray(c.officialRecoveryEvidence))return bad('驗證狀態格式錯誤');
 if(c.officialRecoveryApplied!==!!c.officialRecoveryEvidence.length)return bad('官方補K宣告缺少證據');
 for(const e of c.officialRecoveryEvidence){
  const row=rows.find(b=>b.date===e.date),adapter=adapters[e.adapter];
  if(!row||!adapter||!['TWSE_STOCK_DAY','TPEX_DAILY_HISTORY','VERIFIED_LATEST_SNAPSHOT','GITHUB_VERIFIED_OFFICIAL_DAILY_ARCHIVE'].includes(e.adapter)||e.stock!==c.stock||e.market!==c.market||e.volumeUnit!=='shares'||e.rowFingerprint!==fingerprint([row]))return bad('官方補K證據未對齊日K');
 }
 return {ok:true,contract:c};
}
return Object.freeze({SCHEMA,VERSION,adapters,bars,fingerprint,unitEvidence,refresh,seal,verify,auditQuote});
});

// END EMBEDDED DAILY CONTRACT
// 石頭少爺 Agent V49｜R5.3.2.4.26-R4.9.3：休市日備援＋DAILY_ONLY＋MOMENTUM_LITE 輕量批次掃描。
// 修正：即使 latest.json 的 marketCalendar 尚未同步，2026 官方休市日也不會被誤判成必須取得當日行情。
// 石頭少爺 Agent V47｜R5.3.2.4.13-R4.1：沿用 .13 五本教材策略母版；市場掃描改讀 isu9922004a/VIP-BOWTOWER-4-SEARCH 由 GitHub Actions 產生的 TWSE＋TPEx 官方完整盤後快照，Cloudflare 不再直連 TPEx。
// 石頭少爺 Agent V40 正式版｜市場深入分析支援精簡與完整模式，預設維持完整相容。
// ============================================================
// 石頭少爺 Agent｜台股大盤＋全市場掃描專用雲端資料服務
// 正式顯示版本：石頭少爺 Agent V40 正式版
// V40 Action Gate 契約：profile=CORE 固定使用 mode=SCAN_LITE；profile=FULL 改取真正完整個股結果，
// 供最終候選與個股頁共用同一 Action Gate。TPEx／Cache+KV／TAIEX／全市場快篩不變。
// V2.6.17：TPEx 先以公司清單過濾＋OHLC 驗證＋四碼普通股去重，只有「乾淨快照」達完整性門檻才可保存/採用；last-good 改存約 880+ 檔有效行情，不再存 10,000+ 原始 CSV 列。
// V2.6.16：TPEx last-good 改為 Cache API＋可選 KV 雙層持久備援；同交易日 date-key；只保存足夠完整的上櫃行情。
// V2.6.15：新增政府資料開放平臺所指向的 TPEx「上櫃股票收盤行情」otc_quotes_no1430 歷史全市場端點；盤前以 TWSE 最新交易日轉民國日期查詢。
// V2.6.13：TPEx 三層容錯（OpenAPI → TWSE MIS OTC → 同交易日 last-good 快取）＋不快取不完整市場快照＋force=1 真正強制刷新
//
// 路由：
// 1) ?market=TAIEX
//    - TWSE 官方 TAIEX 日線 OHLC
//    - FMTQIK 市場成交股數
//    - MA5/10/20/60、RSI5、MA20斜率/乖離
//    - pivot-abc-v2.4 A/B/C、N字生命週期
//    - 最近最多120根 dailySeries OHLCV
//
// 2) ?market=ALL_STOCKS
//    ?market=SCAN
//    ?market=MOMENTUM
//    - Worker 代理 TWSE + TPEx 全市場行情
//    - 同步取得公司產業資料
//    - 統一回傳 code/name/market/OHLC/volume/tradeValue/pct/industry
//    - Cloudflare edge cache 300 秒
//    - 給前端主升動能掃描第一階段使用
//
// 測試：
// https://你的worker.workers.dev/?market=TAIEX
// https://你的worker.workers.dev/?market=TAIEX&debug=1
// https://你的worker.workers.dev/?market=ALL_STOCKS
// https://你的worker.workers.dev/?market=ALL_STOCKS&debug=1
// V2.6.1 meta.marketCoverageReady=true 才允許前端產生正式排行
// ============================================================

const VERSION = "石頭少爺 Agent V49｜R5.3.2.4.26-R4.9.3-DATEGATE.1-CLOSED-BAR.1-CONTRACT.1｜盤後交易日完整性修補";

// V2.6.21｜全市場相對強弱 Context
// - 保留 V2.6.20 Key Broker / Big5、V2.6.17 全市場完整性、V2.6.9 Service Binding DeepScan。
// - ALL_STOCKS 每檔新增：相對全市場、相對產業、產業上漲家數比、全市場上漲家數比。
// - 只用同一盤後快照做橫向比較，不改 Fib / ABC / DeepScan / 三榜核心。

// ------------------------------
// TAIEX 核心參數
// ------------------------------
const RSI_PERIOD = 5;
const FIB_LOOKBACK_DAYS = 360;
const FIB_PIVOT_LEFT = 3;
const FIB_PIVOT_RIGHT = 3;
const FIB_MIN_AB_PCT = 0.06;
const FIB_MIN_RETRACE_OF_AB = 0.15;
const FIB_MAX_RETRACE_OF_AB = 0.85;
const TAIWAN_COMPLETED_BAR_HOUR = 14;
const TAIWAN_COMPLETED_BAR_MINUTE = 30;
const FETCH_TIMEOUT_MS = 8000;
const TAIEX_FETCH_MONTHS = 24;
const TAIEX_BATCH_SIZE = 4;
const B_RETEST_TOLERANCE_PCT = 1.5;
const TAIEX_DAILY_SERIES_RETURN_BARS = 120;
const TAIEX_DAILY_SERIES_MIN_RECOMMENDED_BARS = 60;
const TAIEX_VOLUME_FETCH_MONTHS = 8;

// V2.6｜第二階段深度分析代理：由 Market Worker 代替 Safari 呼叫個股分析 Worker。
// V2.6.10：移除舊 2330 四模式健康 Probe，Service Binding 存在即直接用 ?stock= 測真正要求的股票。
// V2.6.9：DeepScan 改走 Cloudflare Service Binding（變數名稱固定 FIB_API）。
// TWSE／TPEx／MIS 等既有外部 fetch 保持原樣，只改個股分析 Worker 的呼叫。
const STOCK_ANALYSIS_API_V26 = "https://vip-6-stock-api.liu060703.workers.dev";
// V2.6.11：1597 直得已證實個股 Worker 可直接正常回傳；Market Worker 原 22 秒 AbortController 會過早中止慢股。
// 本版只把單次 DeepScan 等待提高到 65 秒，並取消同一檔的重複重試，避免 22秒×2 造成約44秒後仍失敗。
// V2.6.12：單檔 1597、3094 均已證實可成功；大量掃描失敗集中在多檔同時執行。
// 因此只把 DeepScan 內部併行數由 4 降到 2，降低個股 Worker / 上游資料源瞬間壓力。
// 65 秒 timeout、單次嘗試、Service Binding、TWSE/TPEx/MIS、MOMENTUM_FAST 邏輯全部保持不變。
const DEEP_SCAN_MAX_CODES_V26 = 20;
const DEEP_SCAN_CONCURRENCY_V26 = 2;
// R4.9 DAILY_ONLY 每檔只做完成日K，允許較高但仍保守的服務綁定併行。
const DEEP_SCAN_DAILY_ONLY_CONCURRENCY_R49 = 4;
const DEEP_SCAN_DAILY_ONLY_TIMEOUT_MS_R49 = 25000;
// R4.9.3 主升MOMENTUM_LITE只做日線Fib/量價/structure，避開官方月K與Decision Layer。
const DEEP_SCAN_MOMENTUM_LITE_CONCURRENCY_R493 = 3;
const DEEP_SCAN_MOMENTUM_LITE_TIMEOUT_MS_R493 = 32000;
const DEEP_SCAN_TIMEOUT_MS_V26 = 65000;
const DEEP_SCAN_RETRIES_V26 = 1;
// V2.6.5｜DeepScan 個股 Worker 相容偵測／健康檢查
const DEEP_SCAN_DIAGNOSTIC_PREVIEW_V265 = 320;
let deepScanCompatStateV265 = { mode: null, checkedAt: 0, diagnostic: null };


export default {
  async fetch(request, env) {
    const reqOrigin = request.headers.get("Origin") || "";
    const allowedOrigin =
      !reqOrigin ||
      reqOrigin === "https://vip-6-search-delay.liu060703.workers.dev" ||
      reqOrigin === "https://liu060703-dev.github.io" ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqOrigin);
    const corsHeaders = {
      "Access-Control-Allow-Origin": allowedOrigin ? (reqOrigin || "https://vip-6-search-delay.liu060703.workers.dev") : "https://vip-6-search-delay.liu060703.workers.dev",
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const market = String(
      url.searchParams.get("market") ||
      url.searchParams.get("index") ||
      "TAIEX"
    ).trim().toUpperCase();

    const debugMode = url.searchParams.get("debug") === "1";

    if (market === "POSTCLOSE_STATUS") {
      if (request.method !== "GET") {
        return jsonResponse({ version: VERSION, error: "POSTCLOSE_STATUS 僅支援 GET 請求。" }, 405, corsHeaders);
      }
      return handlePostCloseStatusV93(request, corsHeaders, env);
    }
    if (market === "POSTCLOSE_LIVE_FETCH") {
      if (!["GET", "POST"].includes(request.method)) {
        return jsonResponse({ version: VERSION, error: "POSTCLOSE_LIVE_FETCH 僅支援 GET 或 POST 請求。" }, 405, corsHeaders);
      }
      return handlePostCloseLiveFetchV93(request, corsHeaders, env);
    }
    if (market === "POSTCLOSE_REFRESH") {
      if (request.method !== "POST") {
        return jsonResponse({ version: VERSION, error: "POSTCLOSE_REFRESH 僅支援 POST 請求。" }, 405, corsHeaders);
      }
      return handlePostCloseRefreshV93(request, corsHeaders, env);
    }
    if (market === "TWSE_REALTIME") {
      if (request.method !== "GET") {
        return jsonResponse({ version: VERSION, error: "TWSE_REALTIME 僅支援 GET 請求。" }, 405, corsHeaders);
      }
      return handleTwseRealtimeQuoteV93(request, corsHeaders, env);
    }

    if (request.method !== "GET") {
      return jsonResponse({ version: VERSION, error: "僅支援 GET 請求。" }, 405, corsHeaders);
    }

    // V2.6：全市場掃描快照與第二階段深度分析代理。
    if (["ALL_STOCKS", "SCAN", "MOMENTUM", "MOMENTUM_FAST", "FAST_SCAN", "FAST"].includes(market)) {
      return handleAllStocksSnapshotV264(request, corsHeaders, debugMode, env);
    }
    if (["DEEP_HEALTH", "DEEP_DIAG", "MOMENTUM_HEALTH"].includes(market)) {
      return handleDeepHealthV265(request, corsHeaders, true, env);
    }
    if (["DEEP_SCAN", "DEEP", "MOMENTUM_DEEP"].includes(market)) {
      return handleDeepScanProxyV265(request, corsHeaders, debugMode, env);
    }
    if (["KEY_BROKERS", "BROKER_TOP10", "BROKER_SCAN"].includes(market)) {
      return jsonResponse({
        version: VERSION,
        type: "KEY_BROKER_SCAN",
        available: false,
        status: "unavailable",
        source: "官方公開資料檢查",
        message: "關鍵分點：官方資料不足，本項不計分。",
        reason: "本版只接受免登入、免金鑰且可確認授權與穩定性的官方資料；舊版非官方券商頁面路徑已停用。",
        results: []
      }, 200, corsHeaders);
    }

    if (!["TAIEX", "TWII", "^TWII"].includes(market)) {
      return jsonResponse({
        version: VERSION,
        error: "目前僅支援 TAIEX、ALL_STOCKS/SCAN/MOMENTUM、MOMENTUM_FAST、DEEP_SCAN、DEEP_HEALTH 或 KEY_BROKERS。",
        market
      }, 400, corsHeaders);
    }

    return handleTaiexV25(request, corsHeaders, debugMode, market);
  },

  // R5｜Cloudflare Cron 主動同步層
  // Cron 本身不複製一套 TWSE/TPEx 正規化邏輯；
  // 它先檢查 GitHub latest.json，若盤後仍舊檔或讀取失敗，
  // 就主動 dispatch GitHub Actions 的 update-market-snapshot.yml。
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(handleMarketSyncCronR5(controller, env));
  }
};

// ============================================================
// 路由 A｜TAIEX
// ============================================================
// Shared by the Worker route and verified Pages snapshots. No fetch, clock or alternate N engine.
export function buildTaiexReportFromHistory({rows, dailySeries, dailySeriesMeta}) {
  if (!Array.isArray(rows) || rows.length < 80 || !rows.every((row,i) =>
      isValidDailyRow(row) && (!i || row.date > rows[i-1].date))) {
    throw new Error("大盤完成日線不足或日期、價格未核對");
  }
    const latest = rows[rows.length - 1];
    const previous = rows.length >= 2 ? rows[rows.length - 2] : null;
    const closes = rows.map(row => row.close);

    const dailyRsiSeries = calculateRSISeries(closes, RSI_PERIOD);
    const dailyRsi5 = dailyRsiSeries.length
      ? dailyRsiSeries[dailyRsiSeries.length - 1]
      : null;

    const ma5 = simpleMovingAverage(closes, 5);
    const ma10 = simpleMovingAverage(closes, 10);
    const ma20 = simpleMovingAverage(closes, 20);
    const ma60 = simpleMovingAverage(closes, 60);
    const ma20Series = simpleMovingAverageSeries(closes, 20);
    const ma20Slope5Pct = calculateSeriesSlopePct(ma20Series, 5);
    const ma20GapPct = ma20 && ma20 > 0
      ? ((latest.close - ma20) / ma20) * 100
      : null;

    const fibBase = analyzeFibonacciNPattern(rows, latest.close);
    const fib = augmentTaiexFibLevels(fibBase);
    const state = deriveTaiexNState(fib, latest);

    const change = previous ? latest.close - previous.close : null;
    const changePct = previous && previous.close
      ? (change / previous.close) * 100
      : null;

    const trend = classifyTaiexTrend({
      close: latest.close,
      ma5,
      ma10,
      ma20,
      ma60,
      ma20Slope5Pct
    });

    const result = {
      version: VERSION,
      type: "MARKET_INDEX",
      market: "TWSE",
      index: "TAIEX",
      symbol: "TAIEX",
      name: "臺灣加權股價指數",
      source: dailySeries.length >= 2
        ? "TWSE Official｜TAIEX OHLC + FMTQIK 市場成交股數"
        : "TWSE Official｜TAIEX OHLC（FMTQIK量能暫不可用）",
      dailySeries,
      dailySeriesMeta,
      close: round(latest.close, 2),
      open: round(latest.open, 2),
      high: round(latest.high, 2),
      low: round(latest.low, 2),
      closeDate: latest.date,
      latestDailyHigh: round(latest.high, 2),
      latestDailyLow: round(latest.low, 2),
      previousClose: previous ? round(previous.close, 2) : null,
      change: round(change, 2),
      changePct: round(changePct, 2),
      dailyRsi5: round(dailyRsi5, 2),
      ma5: round(ma5, 2),
      ma10: round(ma10, 2),
      ma20: round(ma20, 2),
      ma60: round(ma60, 2),
      ma20Slope5Pct: round(ma20Slope5Pct, 2),
      ma20GapPct: round(ma20GapPct, 2),
      trend,
      nStatus: state.nStatus,
      N_STATUS: state.nStatus,
      nPhase: state.nPhase,
      N_PHASE: state.nPhase,
      fib,
      historyRows: rows.length,
      historyMonthsRequested: TAIEX_FETCH_MONTHS,
      logic: {
        data: "TWSE 官方發行量加權股價指數歷史資料（日 OHLC）",
        completedDaily: "台灣時間 14:30 前不把當日日K視為正式完成日K",
        volume: "大盤V使用TWSE官方FMTQIK集中市場每日成交股數；僅供量價與三叉戟判讀，不改TAIEX指數核心OHLC",
        dailySeries: "最近最多120根已完成交易日OHLCV，依日期合併 TAIEX OHLC + FMTQIK 成交股數",
        fib: "pivot-abc-v2.4：lookback 360 日、pivot 3/3、A→B 至少 6%、C 回檔 15%～85%",
        retracement: "回檔價 = B - (B - A) × 回檔比例",
        extension: "延伸目標 = C + (B - A) × 延伸倍數"
      },
    };
    return result;
}

async function handleTaiexV25(request, corsHeaders, debugMode, market) {
  const debug = { version: VERSION, market, steps: [] };

  try {
    const [history, marketVolumeHistory] = await Promise.all([
      fetchTaiexHistoryOfficial(TAIEX_FETCH_MONTHS, debugMode),
      fetchTaiexMarketVolumeOfficial(TAIEX_VOLUME_FETCH_MONTHS, debugMode)
        .catch(error => ({
          rows: [],
          monthKeys: [],
          error: error?.message || String(error),
          debug: debugMode ? [{ error: error?.message || String(error) }] : undefined
        }))
    ]);

    const rawRowsCount = history.rows.length;
    const rows = getCompletedDailyRows(history.rows);

    if (debugMode) {
      debug.steps.push({
        step: "completed-daily-filter",
        rawRows: rawRowsCount,
        completedRows: rows.length,
        filteredRows: rawRowsCount - rows.length
      });
    }

    if (rows.length < 80) {
      return jsonResponse({
        version: VERSION,
        error: "有效加權指數日線不足，暫時無法完成 MA60 與 N 字分析。",
        rowsFetched: rows.length,
        ...(debugMode ? { debug } : {})
      }, 422, corsHeaders);
    }

    const dailySeries = buildTaiexDailySeries(
      rows,
      marketVolumeHistory.rows,
      TAIEX_DAILY_SERIES_RETURN_BARS
    );

    const dailySeriesMeta = buildTaiexDailySeriesMeta(
      rows,
      marketVolumeHistory.rows,
      dailySeries,
      marketVolumeHistory.error || null
    );

    if (debugMode) {
      debug.steps.push({
        step: "daily-ohlcv-merge",
        taiexOhlcRows: rows.length,
        fmtqikVolumeRows: marketVolumeHistory.rows.length,
        returnedBars: dailySeries.length,
        firstDate: dailySeries[0]?.date || null,
        lastDate: dailySeries[dailySeries.length - 1]?.date || null,
        readyForTrident: dailySeriesMeta.readyForTrident
      });
    }

    const result = buildTaiexReportFromHistory({rows,dailySeries,dailySeriesMeta});
    if (debugMode) result.debug = {
      ...debug, requestedMonthKeys: history.monthKeys,
      monthFetch: history.debug || null, volumeMonthFetch: marketVolumeHistory.debug || null,
      volumeFetchError: marketVolumeHistory.error || null,
      recentRows: rows.slice(-10), recentDailySeries: dailySeries.slice(-10)
    };

    return jsonResponse(result, 200, corsHeaders);
  } catch (error) {
    debug.fatal = { message: error?.message || String(error) };
    return jsonResponse({
      version: VERSION,
      error: "大盤加權指數分析失敗",
      message: error?.message || String(error),
      ...(debugMode ? { debug } : {})
    }, 500, corsHeaders);
  }
}

// ============================================================
const TAIWAN_INDUSTRY_NAME_MAP_V251 = Object.freeze({
  "01":"水泥工業","02":"食品工業","03":"塑膠工業","04":"紡織纖維","05":"電機機械",
  "06":"電器電纜","08":"玻璃陶瓷","09":"造紙工業","10":"鋼鐵工業","11":"橡膠工業",
  "12":"汽車工業","14":"建材營造","15":"航運業","16":"觀光餐旅","17":"金融保險",
  "18":"貿易百貨","20":"其他","21":"化學工業","22":"生技醫療","23":"油電燃氣",
  "24":"半導體業","25":"電腦及週邊設備業","26":"光電業","27":"通信網路業","28":"電子零組件業",
  "29":"電子通路業","30":"資訊服務業","31":"其他電子業","32":"文化創意業","33":"農業科技業",
  "34":"電子商務","35":"綠能環保","36":"數位雲端","37":"運動休閒","38":"居家生活"
});

function isOrdinaryFourDigitStockCodeV251(code) {
  return /^[1-9]\d{3}$/.test(String(code || "").trim());
}

function normalizeIndustryV251(raw) {
  const text = String(raw || "").trim();
  let code = "";
  const m = text.match(/(?:^|\D)(\d{2})(?:\D|$)/);
  if (m && TAIWAN_INDUSTRY_NAME_MAP_V251[m[1]]) code = m[1];
  if (!code) {
    for (const [k, name] of Object.entries(TAIWAN_INDUSTRY_NAME_MAP_V251)) {
      if (text.includes(name)) { code = k; break; }
    }
  }
  const name = code ? TAIWAN_INDUSTRY_NAME_MAP_V251[code] : text;
  return { industryCode: code, industryName: name || "", industryRaw: text };
}

function hasValidOhlcV251(q) {
  return !!q && Number.isFinite(q.open) && Number.isFinite(q.high) && Number.isFinite(q.low) &&
    Number.isFinite(q.close) && q.open > 0 && q.high > 0 && q.low > 0 && q.close > 0 &&
    q.high >= q.low && q.high >= q.open && q.high >= q.close && q.low <= q.open && q.low <= q.close;
}


// V2.6.8｜主升動能漏斗式快篩：只做低成本 Gate，不假裝已完成 MA20 / RSI / ABC / 盈虧比。
const MOMENTUM_FAST_MIN_TRADE_VALUE_V268=15000000;
const MOMENTUM_FAST_MIN_VOLUME_V268=150000;
const MOMENTUM_FAST_MIN_CLOSE_V268=8;
const MOMENTUM_FAST_MIN_CLOSE_POS_V268=0.50;
const MOMENTUM_FAST_MIN_PCT_V268=-1.50;

function momentumFastScoreV268(q){
  if(!q||!(q.close>0))return -Infinity;
  let s=0;
  const pct=Number.isFinite(Number(q.pct))?Number(q.pct):null;
  const cp=Number.isFinite(Number(q.closePos))?Number(q.closePos):null;
  const tv=Number.isFinite(Number(q.tradeValue))?Number(q.tradeValue):0;
  const o=Number(q.open),h=Number(q.high),l=Number(q.low),c=Number(q.close);
  if(pct!==null){
    if(pct>=2&&pct<5)s+=24; else if(pct>=0&&pct<2)s+=18;
    else if(pct>=5&&pct<8)s+=20; else if(pct>=8)s+=12; else if(pct>=-1.5)s+=6;
  }
  if(cp!==null)s+=Math.max(0,Math.min(24,cp*24));
  if(tv>0)s+=Math.max(0,Math.min(28,(Math.log10(tv)-7)*18));
  if(Number.isFinite(o)&&c>=o)s+=10; else s-=4;
  if(Number.isFinite(h)&&Number.isFinite(l)&&l>0&&h>l){
    const rp=(h-l)/l*100; if(rp<=6)s+=6; else if(rp>=12)s-=6;
  }
  return Math.round(s*100)/100;
}
function buildMomentumFastRowsV268(rows,limit=60){
  const st={input:Array.isArray(rows)?rows.length:0,excludedFinancial:0,excludedBiotech:0,excludedLiquidity:0,excludedPrice:0,excludedWeakClose:0,excludedWeakPct:0,passedGate:0,returned:0};
  const passed=[];
  for(const q of Array.isArray(rows)?rows:[]){
    const ic=String(q?.industryCode||"").trim();
    if(ic==="17"){st.excludedFinancial++;continue;}
    if(ic==="22"){st.excludedBiotech++;continue;}
    const c=Number(q?.close),v=Number(q?.volume),tv=Number(q?.tradeValue),cp=Number(q?.closePos),pct=Number(q?.pct);
    if(!(c>=MOMENTUM_FAST_MIN_CLOSE_V268)){st.excludedPrice++;continue;}
    if(!(v>=MOMENTUM_FAST_MIN_VOLUME_V268)||!(tv>=MOMENTUM_FAST_MIN_TRADE_VALUE_V268)){st.excludedLiquidity++;continue;}
    if(!Number.isFinite(cp)||cp<MOMENTUM_FAST_MIN_CLOSE_POS_V268){st.excludedWeakClose++;continue;}
    if(!Number.isFinite(pct)||pct<MOMENTUM_FAST_MIN_PCT_V268){st.excludedWeakPct++;continue;}
    const fastScore=momentumFastScoreV268(q); if(!Number.isFinite(fastScore))continue;
    st.passedGate++; passed.push({...q,fastScore});
  }
  passed.sort((a,b)=>(b.fastScore||0)-(a.fastScore||0)||(b.tradeValue||0)-(a.tradeValue||0));
  const out=passed.slice(0,limit); st.returned=out.length; return {rows:out,stats:st};
}


// 路由 B｜ALL_STOCKS 全市場快照
// ============================================================
// R5.3.2.4.13-R4｜GitHub Actions 官方完整盤後快照架構
// - Cloudflare Market Worker 不再直接向 TPEx 取全市場行情或公司清單。
// - GitHub Actions 直接抓 TWSE＋TPEx 官方資料，兩市場同一交易日且完整才更新 latest.json。
// - Worker 每次 ALL_STOCKS / MOMENTUM_FAST 只需讀取一份 GitHub Raw 靜態快照。
// - MARKET_SNAPSHOT_URL 可用 Worker 環境變數覆寫；預設直接指向實際 repo：isu9922004a/VIP-BOWTOWER-4-SEARCH。
// - 使用 raw.githubusercontent.com 可避開 GitHub Pages 發布延遲；資料仍由同一 GitHub Actions 產生。
// ============================================================
const MARKET_SNAPSHOT_DEFAULT_URL_R13R4 = "https://raw.githubusercontent.com/liu060703-dev/VIP-6-SEARCH-Delay/main/data/market/latest.json";
const MARKET_SNAPSHOT_MIN_TWSE_ROWS_R13R4 = 800;
const MARKET_SNAPSHOT_MIN_TPEX_ROWS_R13R4 = 600;
const MARKET_SNAPSHOT_MAX_AGE_DAYS_R13R4 = 14;

// ============================================================
// R5｜Cloudflare Cron 主動同步層
// 架構：
// Cloudflare Cron（主動喚醒）→ GitHub workflow_dispatch
// GitHub Actions schedule（第二層備援）
// 瀏覽器 GitHub Raw / Pages fallback（第三層）
//
// 安全原則：
// - 不把 GitHub Token 寫死在程式碼。
// - Token 只讀 Cloudflare Secret：GITHUB_ACTIONS_TOKEN。
// - Cron 先檢查 latest.json；只有交易日盤後仍舊檔／快照讀取失敗才 dispatch。
// - MARKET_KV 已綁定時，會保存最後 dispatch 狀態並做冷卻；未綁 KV 仍可運作。
// ============================================================
const MARKET_SYNC_GITHUB_REPO_R5 = "liu060703-dev/VIP-6-SEARCH-Delay";
const MARKET_SYNC_GITHUB_WORKFLOW_R5 = "update-market-snapshot.yml";
const MARKET_SYNC_GITHUB_REF_R5 = "main";
const MARKET_SYNC_STATE_KEY_R5 = "shitou:market-sync:last-dispatch:v1";
const MARKET_SYNC_COOLDOWN_MS_R5 = 8 * 60 * 1000;

function marketSyncConfigR5(env) {
  const repo = String(env?.GITHUB_REPO || MARKET_SYNC_GITHUB_REPO_R5).trim();
  const workflow = String(env?.GITHUB_WORKFLOW || MARKET_SYNC_GITHUB_WORKFLOW_R5).trim();
  const ref = String(env?.GITHUB_REF || MARKET_SYNC_GITHUB_REF_R5).trim();
  const token = String(env?.GITHUB_ACTIONS_TOKEN || "").trim();
  return { repo, workflow, ref, token };
}

async function readMarketSyncStateR5(env) {
  if (!env?.MARKET_KV?.get) return null;
  try {
    const raw = await env.MARKET_KV.get(MARKET_SYNC_STATE_KEY_R5);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

async function writeMarketSyncStateR5(env, state) {
  if (!env?.MARKET_KV?.put) return;
  try {
    await env.MARKET_KV.put(
      MARKET_SYNC_STATE_KEY_R5,
      JSON.stringify(state),
      { expirationTtl: 24 * 60 * 60 }
    );
  } catch (_) {
    // 狀態保存失敗不能阻斷正式同步。
  }
}

async function githubWorkflowBusyR5(env) {
  const cfg = marketSyncConfigR5(env);
  if (!cfg.token || !cfg.repo || !cfg.workflow) return null;

  const api =
    `https://api.github.com/repos/${cfg.repo}/actions/workflows/` +
    `${encodeURIComponent(cfg.workflow)}/runs?branch=${encodeURIComponent(cfg.ref)}&per_page=10`;

  try {
    const res = await fetch(api, {
      method: "GET",
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${cfg.token}`,
        "User-Agent": "Shitou-Market-Cron/1.0",
        "X-GitHub-Api-Version": "2022-11-28"
      }
    });
    if (!res.ok) return null;

    const data = await res.json();
    const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
    const busy = runs.find(r =>
      ["queued", "in_progress", "waiting", "requested", "pending"].includes(
        String(r?.status || "").toLowerCase()
      )
    );

    return busy ? {
      id: busy.id,
      status: busy.status,
      event: busy.event,
      createdAt: busy.created_at || null,
      url: busy.html_url || null
    } : false;
  } catch (_) {
    return null;
  }
}

async function dispatchMarketSnapshotWorkflowR5(env, reason, expectedTradeDate, extraInputs = null) {
  const cfg = marketSyncConfigR5(env);
  if (!cfg.token) {
    throw new Error(
      "Cloudflare Secret GITHUB_ACTIONS_TOKEN 尚未設定；Cron 無法 dispatch GitHub Actions。"
    );
  }
  if (!cfg.repo || !cfg.workflow || !cfg.ref) {
    throw new Error("GitHub dispatch 設定不完整。");
  }

  const api =
    `https://api.github.com/repos/${cfg.repo}/actions/workflows/` +
    `${encodeURIComponent(cfg.workflow)}/dispatches`;

  const payload = { ref: cfg.ref };
  if (extraInputs && typeof extraInputs === "object" && Object.keys(extraInputs).length) {
    payload.inputs = extraInputs;
  }

  const res = await fetch(api, {
    method: "POST",
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
      "User-Agent": "Shitou-Market-Cron/1.0",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    body: JSON.stringify(payload)
  });

  const body = await res.text();

  if (!res.ok) {
    throw new Error(
      `GitHub workflow_dispatch HTTP ${res.status}` +
      (body ? `｜${body.slice(0, 300)}` : "")
    );
  }

  const state = {
    dispatchedAt: new Date().toISOString(),
    expectedTradeDate: expectedTradeDate || null,
    reason: String(reason || "stale-snapshot"),
    workflow: cfg.workflow,
    ref: cfg.ref,
    repo: cfg.repo,
    status: res.status
  };
  await writeMarketSyncStateR5(env, state);
  return state;
}

async function handleMarketSyncCronR5(controller, env) {
  const scheduledAt = new Date(
    Number(controller?.scheduledTime) || Date.now()
  );

  const loaded = await fetchMarketSnapshotR13R4(env);
  const snapshot = loaded.snapshot || {};
  const targetDate = normalizeMarketDateV2613(
    snapshot.tradeDate || snapshot.tradeDateIso || ""
  );
  const freshness = marketSnapshotTimelinessR42(
    targetDate,
    snapshot.marketCalendar,
    scheduledAt
  );

  const diagnostic = {
    event: "MARKET_SYNC_CRON_R5",
    cron: controller?.cron || null,
    scheduledAt: scheduledAt.toISOString(),
    targetDate,
    taipeiToday: freshness.today,
    afterCutoff: freshness.afterCutoff,
    expectedTradeDate: freshness.expectedTradeDate,
    todayMarketClosed: freshness.todayMarketClosed,
    snapshotOk: loaded.ok,
    snapshotError: loaded.diag?.error || null,
    freshnessReady: freshness.ready,
    freshnessReason: freshness.reason || null
  };

  // 休市日 / 週末：保留最近完整交易日，不 dispatch。
  if (freshness.todayMarketClosed) {
    console.log(JSON.stringify({
      ...diagnostic,
      action: "SKIP_MARKET_CLOSED"
    }));
    return;
  }

  // Cron 即使被誤設到盤中，也不在 17:35 前觸發盤後更新。
  if (!freshness.afterCutoff) {
    console.log(JSON.stringify({
      ...diagnostic,
      action: "SKIP_BEFORE_POST_CLOSE_CUTOFF"
    }));
    return;
  }

  // 今天完整資料已經存在，不再重跑 GitHub Actions。
  if (loaded.ok && freshness.ready) {
    console.log(JSON.stringify({
      ...diagnostic,
      action: "SKIP_ALREADY_FRESH"
    }));
    return;
  }

  const expectedTradeDate = freshness.expectedTradeDate || freshness.today;

  // 若同一個 GitHub workflow 已經 queued / in_progress，
  // Cloudflare Cron 不再重複 dispatch，避免 concurrency 把前一輪取消掉。
  const busyRun = await githubWorkflowBusyR5(env);
  if (busyRun) {
    console.log(JSON.stringify({
      ...diagnostic,
      action: "SKIP_GITHUB_WORKFLOW_BUSY",
      busyRun
    }));
    return;
  }

  const prior = await readMarketSyncStateR5(env);
  const priorAt = Date.parse(prior?.dispatchedAt || "");

  if (
    prior?.expectedTradeDate === expectedTradeDate &&
    Number.isFinite(priorAt) &&
    Date.now() - priorAt < MARKET_SYNC_COOLDOWN_MS_R5
  ) {
    console.log(JSON.stringify({
      ...diagnostic,
      action: "SKIP_DISPATCH_COOLDOWN",
      priorDispatch: prior
    }));
    return;
  }

  const reason =
    loaded.diag?.error ||
    freshness.reason ||
    `盤後 ${expectedTradeDate} 快照尚未完成`;

  try {
    const dispatch = await dispatchMarketSnapshotWorkflowR5(
      env,
      reason,
      expectedTradeDate
    );
    console.log(JSON.stringify({
      ...diagnostic,
      action: "DISPATCH_GITHUB_ACTIONS",
      dispatch
    }));
  } catch (error) {
    console.error(JSON.stringify({
      ...diagnostic,
      action: "DISPATCH_FAILED",
      error: String(error?.message || error)
    }));
    throw error;
  }
}

// ============================================================
// V9.3｜手動擷取證交所盤後資料 API（即時 TWSE/TPEx 擷取＋雲端排程狀態／觸發）
// ============================================================
const POSTCLOSE_LIVE_META_KEY_V93 = "shitou:postclose:live-meta:v1";
const POSTCLOSE_LIVE_DATA_KEY_V93 = "shitou:postclose:live-data:v1";
const POSTCLOSE_MANUAL_DISPATCH_COOLDOWN_MS_V93 = 3 * 60 * 1000;

function parseTwNumV93(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const cleaned = String(raw).replace(/,/g, "").replace(/[＋+]/g, "").replace(/[－−]/g, "-").replace(/[%％]/g, "").trim();
  if (!cleaned || cleaned === "--" || cleaned === "---" || /^N\/?A$/i.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseRocDateToIsoV93(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const slash = s.match(/^(\d{2,3})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);
  if (slash) {
    const y = Number(slash[1]) + 1911;
    const m = String(Number(slash[2])).padStart(2, "0");
    const d = String(Number(slash[3])).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const compact = s.match(/^(\d{3})(\d{2})(\d{2})$/);
  if (compact) {
    return `${Number(compact[1]) + 1911}-${compact[2]}-${compact[3]}`;
  }
  return "";
}

async function fetchJsonSafeV93(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "application/json, text/plain, */*"
      },
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatestGithubWorkflowRunV93(env) {
  const cfg = marketSyncConfigR5(env);
  if (!cfg.repo || !cfg.workflow) return null;
  const api =
    `https://api.github.com/repos/${cfg.repo}/actions/workflows/` +
    `${encodeURIComponent(cfg.workflow)}/runs?branch=${encodeURIComponent(cfg.ref)}&per_page=5`;
  const headers = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "Shitou-PostClose-UI/1.0",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (cfg.token) headers["Authorization"] = `Bearer ${cfg.token}`;
  try {
    const res = await fetch(api, { headers, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const data = await res.json();
    const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
    const latest = runs[0] || null;
    const busy = runs.find((r) =>
      ["queued", "in_progress", "waiting", "requested", "pending"].includes(String(r?.status || "").toLowerCase())
    );
    return {
      busy: busy
        ? { id: busy.id, status: busy.status, event: busy.event, createdAt: busy.created_at || null, url: busy.html_url || null }
        : false,
      latest: latest
        ? {
            id: latest.id,
            status: latest.status,
            conclusion: latest.conclusion || null,
            event: latest.event || null,
            createdAt: latest.created_at || null,
            updatedAt: latest.updated_at || null,
            url: latest.html_url || null
          }
        : null
    };
  } catch (_) {
    return null;
  }
}

async function handlePostCloseStatusV93(request, corsHeaders, env) {
  const cfg = marketSyncConfigR5(env);
  const actionsUrl = `https://github.com/${cfg.repo}/actions/workflows/${cfg.workflow}`;
  const [loaded, runInfo, liveMetaRaw, lastDispatch] = await Promise.all([
    fetchMarketSnapshotR13R4(env).catch(() => ({ ok: false, snapshot: null })),
    fetchLatestGithubWorkflowRunV93(env),
    env?.MARKET_KV?.get ? env.MARKET_KV.get(POSTCLOSE_LIVE_META_KEY_V93).catch(() => null) : Promise.resolve(null),
    readMarketSyncStateR5(env)
  ]);

  const snap = loaded?.snapshot || {};
  const snapDateRaw = normalizeMarketDateV2613(snap.tradeDate || snap.tradeDateIso || "");
  const snapDateIso = snapDateRaw.length === 8 ? `${snapDateRaw.slice(0, 4)}-${snapDateRaw.slice(4, 6)}-${snapDateRaw.slice(6, 8)}` : "";
  const freshness = marketSnapshotTimelinessR42(snapDateRaw, snap.marketCalendar, new Date());
  let liveCache = null;
  try {
    liveCache = liveMetaRaw ? JSON.parse(liveMetaRaw) : null;
  } catch (_) {
    liveCache = null;
  }

  return jsonResponse({
    ok: true,
    version: VERSION,
    type: "POSTCLOSE_STATUS",
    checkedAt: new Date().toISOString(),
    repo: cfg.repo,
    actionsUrl,
    snapshotDateIso: snapDateIso || null,
    expectedTradeDate: freshness.expectedTradeDate || null,
    taipeiToday: freshness.today || null,
    afterCutoff: Boolean(freshness.afterCutoff),
    todayMarketClosed: Boolean(freshness.todayMarketClosed),
    freshnessReady: Boolean(freshness.ready),
    freshnessReason: freshness.reason || "",
    canDispatchCloud: Boolean(cfg.token),
    workflowBusy: runInfo?.busy || false,
    latestRun: runInfo?.latest || null,
    lastDispatch: lastDispatch || null,
    liveCache
  }, 200, corsHeaders);
}

async function handlePostCloseLiveFetchV93(request, corsHeaders, env) {
  const startedAt = Date.now();
  const url = new URL(request.url);
  const force = url.searchParams.get("force") === "1";

  // Short-term KV cache (120s) when not forced, to protect TWSE/TPEx upstream from rapid repeated clicks
  if (!force && env?.MARKET_KV?.get) {
    try {
      const cachedRaw = await env.MARKET_KV.get(POSTCLOSE_LIVE_DATA_KEY_V93);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        const ageMs = Date.now() - Date.parse(cached?.fetchedAt || "");
        if (Number.isFinite(ageMs) && ageMs < 120 * 1000) {
          return jsonResponse({ ...cached, fromCache: true, cacheAgeSec: Math.round(ageMs / 1000) }, 200, corsHeaders);
        }
      }
    } catch (_) {
      /* ignore cache read failure */
    }
  }

  const [twseRes, tpexRes, taiexRes, taiexVolRes] = await Promise.allSettled([
    fetchJsonSafeV93("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", 12000),
    fetchJsonSafeV93("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes", 12000),
    fetchTaiexHistoryOfficial(2, false).catch(() => null),
    fetchTaiexMarketVolumeOfficial(2, false).catch(() => null)
  ]);

  const rows = [];
  const rowMap = new Map();
  let twseDateIso = "";
  let tpexDateIso = "";
  let twseCount = 0;
  let tpexCount = 0;
  const sourceErrors = [];

  // Determine Taipei today (YYYY-MM-DD) & check whether MI_INDEX has a newer completed date than OpenAPI cache
  const taipeiNow = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const taipeiYmd = taipeiNow.replace(/-/g, "");
  const taipeiHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Taipei", hour: "2-digit", hourCycle: "h23" }).format(new Date()));

  let openApiTwseDate = "";
  if (twseRes.status === "fulfilled" && Array.isArray(twseRes.value) && twseRes.value.length) {
    openApiTwseDate = parseRocDateToIsoV93(twseRes.value[0]?.Date);
  }

  let usedMiIndex = false;
  if (taipeiHour >= 14 && (!openApiTwseDate || openApiTwseDate < taipeiNow)) {
    try {
      const miJson = await fetchJsonSafeV93(
        `https://www.twse.com.tw/exchangeReport/MI_INDEX?response=json&date=${taipeiYmd}&type=ALLBUT0999`,
        12000
      );
      if (String(miJson?.stat || "").toUpperCase() === "OK" && normalizeMarketDateV2613(miJson?.date) === taipeiYmd) {
        const tables = Array.isArray(miJson.tables) ? miJson.tables : [];
        let targetTable = tables.find((t) => Array.isArray(t?.fields) && t.fields.join("|").includes("證券代號") && t.fields.join("|").includes("收盤價") && Array.isArray(t?.data) && t.data.length > 500);
        if (!targetTable) {
          for (const [k, f] of Object.entries(miJson)) {
            const m = k.match(/^fields(\d*)$/i);
            if (!m || !Array.isArray(f)) continue;
            const d = miJson[`data${m[1] || ""}`];
            if (f.join("|").includes("證券代號") && f.join("|").includes("收盤價") && Array.isArray(d) && d.length > 500) {
              targetTable = { fields: f, data: d };
              break;
            }
          }
        }
        if (targetTable) {
          const idxCode = targetTable.fields.findIndex((x) => String(x).includes("證券代號"));
          const idxName = targetTable.fields.findIndex((x) => String(x).includes("證券名稱"));
          const idxVol = targetTable.fields.findIndex((x) => String(x).includes("成交股數"));
          const idxVal = targetTable.fields.findIndex((x) => String(x).includes("成交金額"));
          const idxOpen = targetTable.fields.findIndex((x) => String(x).includes("開盤價"));
          const idxHigh = targetTable.fields.findIndex((x) => String(x).includes("最高價"));
          const idxLow = targetTable.fields.findIndex((x) => String(x).includes("最低價"));
          const idxClose = targetTable.fields.findIndex((x) => String(x).includes("收盤價"));
          const idxSign = targetTable.fields.findIndex((x) => String(x).includes("漲跌("));
          const idxDiff = targetTable.fields.findIndex((x) => String(x).includes("漲跌價差"));
          for (const r of targetTable.data) {
            const code = String(r?.[idxCode] || "").trim();
            if (!/^[1-9]\d{3}$/.test(code) || code.startsWith("91")) continue;
            const close = parseTwNumV93(r?.[idxClose]);
            if (!Number.isFinite(close) || close <= 0) continue;
            const open = parseTwNumV93(r?.[idxOpen]) ?? close;
            const high = parseTwNumV93(r?.[idxHigh]) ?? close;
            const low = parseTwNumV93(r?.[idxLow]) ?? close;
            const volume = parseTwNumV93(r?.[idxVol]) ?? 0;
            const tradeValue = parseTwNumV93(r?.[idxVal]) ?? 0;
            const rawDiff = parseTwNumV93(r?.[idxDiff]) ?? 0;
            const signTxt = String(r?.[idxSign] || "");
            const change = signTxt.includes("-") || signTxt.includes("－") ? -Math.abs(rawDiff) : signTxt.includes("+") || signTxt.includes("＋") ? Math.abs(rawDiff) : rawDiff;
            const prevClose = close - change;
            const pct = prevClose > 0 ? Math.round((change / prevClose) * 10000) / 100 : 0;
            const closePos = high > low ? Math.round(((close - low) / (high - low)) * 10000) / 10000 : 0.5;
            const item = {
              code,
              name: String(r?.[idxName] || code).trim(),
              market: "TWSE",
              quoteDate: taipeiYmd,
              open, high, low, close,
              change: Math.round(change * 100) / 100,
              pct, closePos, volume, tradeValue, officialTradeValue: tradeValue
            };
            rowMap.set(code, item);
            rows.push(item);
            twseCount += 1;
          }
          if (twseCount >= 500) {
            twseDateIso = taipeiNow;
            usedMiIndex = true;
          }
        }
      }
    } catch (_) {
      /* fall back to OpenAPI */
    }
  }

  if (!usedMiIndex && twseRes.status === "fulfilled" && Array.isArray(twseRes.value)) {
    for (const r of twseRes.value) {
      const code = String(r?.Code || "").trim();
      if (!/^[1-9]\d{3}$/.test(code) || code.startsWith("91")) continue;
      if (!twseDateIso) twseDateIso = parseRocDateToIsoV93(r?.Date);
      const close = parseTwNumV93(r?.ClosingPrice);
      const open = parseTwNumV93(r?.OpeningPrice) ?? close;
      const high = parseTwNumV93(r?.HighestPrice) ?? close;
      const low = parseTwNumV93(r?.LowestPrice) ?? close;
      const volume = parseTwNumV93(r?.TradeVolume) ?? 0;
      const tradeValue = parseTwNumV93(r?.TradeValue) ?? 0;
      const change = parseTwNumV93(r?.Change) ?? 0;
      if (!Number.isFinite(close) || close <= 0) continue;
      const prevClose = close - change;
      const pct = prevClose > 0 ? Math.round((change / prevClose) * 10000) / 100 : 0;
      const closePos = high > low ? Math.round(((close - low) / (high - low)) * 10000) / 10000 : 0.5;
      const item = {
        code,
        name: String(r?.Name || code).trim(),
        market: "TWSE",
        quoteDate: twseDateIso ? twseDateIso.replace(/-/g, "") : "",
        open,
        high,
        low,
        close,
        change: Math.round(change * 100) / 100,
        pct,
        closePos,
        volume,
        tradeValue,
        officialTradeValue: tradeValue
      };
      rowMap.set(code, item);
      rows.push(item);
      twseCount += 1;
    }
  } else if (!usedMiIndex) {
    sourceErrors.push(`TWSE 行情：${twseRes.reason?.message || "暫無回應"}`);
  }

  let openApiTpexDate = "";
  if (tpexRes.status === "fulfilled" && Array.isArray(tpexRes.value) && tpexRes.value.length) {
    openApiTpexDate = parseRocDateToIsoV93(tpexRes.value[0]?.Date);
  }
  let usedTpexDaily = false;
  if (twseDateIso && (!openApiTpexDate || openApiTpexDate < twseDateIso)) {
    try {
      const tpexSlash = twseDateIso.replace(/-/g, "/");
      const tpJson = await fetchJsonSafeV93(
        `https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${encodeURIComponent(tpexSlash)}&id=&response=json`,
        12000
      );
      const tRows = tpJson?.tables?.[0]?.data || tpJson?.aaData || [];
      if (Array.isArray(tRows) && tRows.length > 400) {
        for (const r of tRows) {
          const code = String(r?.[0] || "").trim();
          if (!/^[1-9]\d{3}$/.test(code) || code.startsWith("91") || rowMap.has(code)) continue;
          const close = parseTwNumV93(r?.[2]);
          if (!Number.isFinite(close) || close <= 0) continue;
          const change = parseTwNumV93(r?.[3]) ?? 0;
          const open = parseTwNumV93(r?.[4]) ?? close;
          const high = parseTwNumV93(r?.[5]) ?? close;
          const low = parseTwNumV93(r?.[6]) ?? close;
          const volume = parseTwNumV93(r?.[7]) ?? 0;
          const tradeValue = parseTwNumV93(r?.[8]) ?? 0;
          const prevClose = close - change;
          const pct = prevClose > 0 ? Math.round((change / prevClose) * 10000) / 100 : 0;
          const closePos = high > low ? Math.round(((close - low) / (high - low)) * 10000) / 10000 : 0.5;
          const item = {
            code,
            name: String(r?.[1] || code).trim(),
            market: "TPEx",
            quoteDate: twseDateIso ? twseDateIso.replace(/-/g, "") : "",
            open, high, low, close,
            change: Math.round(change * 100) / 100,
            pct, closePos, volume, tradeValue, officialTradeValue: tradeValue
          };
          rowMap.set(code, item);
          rows.push(item);
          tpexCount += 1;
        }
        if (tpexCount >= 400) {
          tpexDateIso = twseDateIso;
          usedTpexDaily = true;
        }
      }
    } catch (_) {
      /* fall back to OpenAPI */
    }
  }

  if (!usedTpexDaily && tpexRes.status === "fulfilled" && Array.isArray(tpexRes.value)) {
    for (const r of tpexRes.value) {
      const code = String(r?.SecuritiesCompanyCode || "").trim();
      if (!/^[1-9]\d{3}$/.test(code) || code.startsWith("91") || rowMap.has(code)) continue;
      if (!tpexDateIso) tpexDateIso = parseRocDateToIsoV93(r?.Date);
      const close = parseTwNumV93(r?.Close);
      const open = parseTwNumV93(r?.Open) ?? close;
      const high = parseTwNumV93(r?.High) ?? close;
      const low = parseTwNumV93(r?.Low) ?? close;
      const volume = parseTwNumV93(r?.TradingShares) ?? 0;
      const tradeValue = parseTwNumV93(r?.TransactionAmount) ?? 0;
      const change = parseTwNumV93(r?.Change) ?? 0;
      if (!Number.isFinite(close) || close <= 0) continue;
      const prevClose = close - change;
      const pct = prevClose > 0 ? Math.round((change / prevClose) * 10000) / 100 : 0;
      const closePos = high > low ? Math.round(((close - low) / (high - low)) * 10000) / 10000 : 0.5;
      const item = {
        code,
        name: String(r?.CompanyName || code).trim(),
        market: "TPEx",
        quoteDate: tpexDateIso ? tpexDateIso.replace(/-/g, "") : "",
        open,
        high,
        low,
        close,
        change: Math.round(change * 100) / 100,
        pct,
        closePos,
        volume,
        tradeValue,
        officialTradeValue: tradeValue
      };
      rowMap.set(code, item);
      rows.push(item);
      tpexCount += 1;
    }
  } else if (!usedTpexDaily) {
    sourceErrors.push(`TPEx 行情：${tpexRes.reason?.message || "暫無回應"}`);
  }

  const tradeDateIso = twseDateIso || tpexDateIso || "";
  const tradeDate = tradeDateIso ? tradeDateIso.replace(/-/g, "") : "";

  // Fetch same-day official TWSE BFI82U + T86 + TPEx institutional chips
  let marketChips = null;
  const chipsByCode = {};
  if (tradeDateIso && tradeDate.length === 8) {
    const slashDate = tradeDateIso.replace(/-/g, "/");
    const [bfiRes, t86Res, tpexInstRes] = await Promise.allSettled([
      fetchJsonSafeV93(`https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json&dayDate=${tradeDate}`, 10000),
      fetchJsonSafeV93(`https://www.twse.com.tw/rwd/zh/fund/T86?response=json&date=${tradeDate}&selectType=ALLBUT0999`, 12000),
      fetchJsonSafeV93(`https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${encodeURIComponent(slashDate)}&response=json`, 12000)
    ]);

    if (bfiRes.status === "fulfilled" && String(bfiRes.value?.stat || "").toUpperCase() === "OK" && Array.isArray(bfiRes.value?.data)) {
      let foreignNtd = 0, trustNtd = 0, dealerNtd = 0, totalNtd = 0;
      for (const r of bfiRes.value.data) {
        const label = String(r?.[0] || "").trim();
        const diff = parseTwNumV93(r?.[3]) || 0;
        if (label.includes("外資")) foreignNtd += diff;
        else if (label.includes("投信")) trustNtd += diff;
        else if (label.includes("自營商")) dealerNtd += diff;
        else if (label.includes("合計")) totalNtd = diff;
      }
      if (!totalNtd) totalNtd = foreignNtd + trustNtd + dealerNtd;
      marketChips = {
        date: tradeDateIso,
        foreignYi: Math.round((foreignNtd / 1e8) * 100) / 100,
        trustYi: Math.round((trustNtd / 1e8) * 100) / 100,
        dealerYi: Math.round((dealerNtd / 1e8) * 100) / 100,
        totalYi: Math.round((totalNtd / 1e8) * 100) / 100
      };
    }

    if (t86Res.status === "fulfilled" && String(t86Res.value?.stat || "").toUpperCase() === "OK" && Array.isArray(t86Res.value?.data)) {
      for (const r of t86Res.value.data) {
        const code = String(r?.[0] || "").trim();
        if (!/^[1-9]\d{3}$/.test(code)) continue;
        const f = Math.round(((parseTwNumV93(r?.[4]) || 0) + (parseTwNumV93(r?.[7]) || 0)) / 1000);
        const t = Math.round((parseTwNumV93(r?.[10]) || 0) / 1000);
        const d = Math.round((parseTwNumV93(r?.[11]) || 0) / 1000);
        const tot = Math.round((parseTwNumV93(r?.[18]) || 0) / 1000);
        chipsByCode[code] = [f, t, d, tot];
      }
    }

    if (tpexInstRes.status === "fulfilled") {
      const tRows = tpexInstRes.value?.tables?.[0]?.data || tpexInstRes.value?.aaData || [];
      if (Array.isArray(tRows)) {
        for (const r of tRows) {
          const code = String(r?.[0] || "").trim();
          if (!/^[1-9]\d{3}$/.test(code) || chipsByCode[code]) continue;
          let f = 0, t = 0, d = 0, tot = 0;
          if (r.length >= 24) {
            f = Math.round((parseTwNumV93(r[10]) || 0) / 1000);
            t = Math.round((parseTwNumV93(r[13]) || 0) / 1000);
            d = Math.round((parseTwNumV93(r[22]) || 0) / 1000);
            tot = Math.round((parseTwNumV93(r[23]) || 0) / 1000);
          } else if (r.length >= 16) {
            f = Math.round((parseTwNumV93(r[4]) || 0) / 1000);
            t = Math.round((parseTwNumV93(r[7]) || 0) / 1000);
            d = Math.round((parseTwNumV93(r[10]) || 0) / 1000);
            tot = Math.round((parseTwNumV93(r[r.length - 1]) || 0) / 1000);
          } else {
            continue;
          }
          chipsByCode[code] = [f, t, d, tot];
        }
      }
    }
  }

  let taiexLatest = null;
  const taiexRows = Array.isArray(taiexRes.status === "fulfilled" ? taiexRes.value?.rows : null)
    ? taiexRes.value.rows
    : Array.isArray(taiexRes.status === "fulfilled" ? taiexRes.value : null)
    ? taiexRes.value
    : [];
  if (taiexRows.length) {
    const last = taiexRows[taiexRows.length - 1];
    const prev = taiexRows.length >= 2 ? taiexRows[taiexRows.length - 2] : null;
    const volRows = Array.isArray(taiexVolRes.status === "fulfilled" ? taiexVolRes.value?.rows : null)
      ? taiexVolRes.value.rows
      : [];
    const matchedVolRow = volRows.find((vr) => vr?.date === last.date) || null;
    const resolvedVolume =
      Number(matchedVolRow?.volume) > 0
        ? Math.round(Number(matchedVolRow.volume))
        : Number(last.volume) > 0
        ? Math.round(Number(last.volume))
        : null;
    const chg = prev && prev.close ? Math.round((last.close - prev.close) * 100) / 100 : null;
    const pct = prev && prev.close ? Math.round(((last.close - prev.close) / prev.close) * 10000) / 100 : null;
    taiexLatest = {
      date: last.date,
      open: last.open,
      high: last.high,
      low: last.low,
      close: last.close,
      volume: resolvedVolume,
      completed: true,
      change: chg,
      pct
    };
  }

  const fetchedAt = new Date().toISOString();
  const elapsedMs = Date.now() - startedAt;
  const counts = {
    twse: twseCount,
    tpex: tpexCount,
    total: rows.length,
    chipsCount: Object.keys(chipsByCode).length
  };
  const ok = rows.length >= 500 && Boolean(tradeDateIso);

  const metaSummary = {
    ok,
    tradeDate,
    tradeDateIso,
    twseDateIso,
    tpexDateIso,
    fetchedAt,
    elapsedMs,
    counts,
    taiex: taiexLatest,
    marketChips,
    sourceErrors
  };

  const fullPayload = {
    version: VERSION,
    type: "POSTCLOSE_LIVE_FETCH",
    fromCache: false,
    ...metaSummary,
    rows,
    chipsByCode
  };

  if (ok && env?.MARKET_KV?.put) {
    try {
      await Promise.all([
        env.MARKET_KV.put(POSTCLOSE_LIVE_META_KEY_V93, JSON.stringify(metaSummary), { expirationTtl: 12 * 60 * 60 }),
        env.MARKET_KV.put(POSTCLOSE_LIVE_DATA_KEY_V93, JSON.stringify(fullPayload), { expirationTtl: 12 * 60 * 60 })
      ]);
    } catch (_) {
      /* KV write failure should not fail live response */
    }
  }

  return jsonResponse(fullPayload, ok ? 200 : 502, corsHeaders);
}

async function handlePostCloseRefreshV93(request, corsHeaders, env) {
  const cfg = marketSyncConfigR5(env);
  const actionsUrl = `https://github.com/${cfg.repo}/actions/workflows/${cfg.workflow}`;
  let body = {};
  try {
    body = await request.json();
  } catch (_) {
    body = {};
  }
  const forceRefresh = Boolean(body?.force);

  if (!cfg.token) {
    return jsonResponse({
      ok: false,
      code: "TOKEN_MISSING",
      message: "Cloudflare Worker 尚未設定 GITHUB_ACTIONS_TOKEN，無法直接從雲端觸發 GitHub Actions 排程；請使用「即時擷取證交所盤後資料」或點擊下方連結前往 GitHub Actions 手動執行。",
      actionsUrl
    }, 200, corsHeaders);
  }

  const busyRun = await githubWorkflowBusyR5(env);
  if (busyRun) {
    return jsonResponse({
      ok: true,
      action: "ALREADY_RUNNING",
      message: "雲端證交所盤後排程已在執行中，請稍候完成後自動更新。",
      busyRun,
      actionsUrl
    }, 200, corsHeaders);
  }

  const prior = await readMarketSyncStateR5(env);
  const priorAt = Date.parse(prior?.dispatchedAt || "");
  if (Number.isFinite(priorAt) && Date.now() - priorAt < POSTCLOSE_MANUAL_DISPATCH_COOLDOWN_MS_V93) {
    const remainSec = Math.max(1, Math.ceil((POSTCLOSE_MANUAL_DISPATCH_COOLDOWN_MS_V93 - (Date.now() - priorAt)) / 1000));
    return jsonResponse({
      ok: true,
      action: "COOLDOWN",
      message: `近期已觸發過雲端更新，請於 ${remainSec} 秒後再重試。`,
      cooldownRemainingSec: remainSec,
      priorDispatch: prior,
      actionsUrl
    }, 200, corsHeaders);
  }

  const loaded = await fetchMarketSnapshotR13R4(env).catch(() => ({ snapshot: null }));
  const snap = loaded?.snapshot || {};
  const targetDate = normalizeMarketDateV2613(snap.tradeDate || snap.tradeDateIso || "");
  const freshness = marketSnapshotTimelinessR42(targetDate, snap.marketCalendar, new Date());
  const expectedDate = freshness.expectedTradeDate || freshness.today || null;

  try {
    const dispatch = await dispatchMarketSnapshotWorkflowR5(
      env,
      forceRefresh ? "manual-ui-force-refresh" : "manual-ui-refresh",
      expectedDate,
      forceRefresh ? { force_refresh: "true" } : null
    );
    return jsonResponse({
      ok: true,
      action: "DISPATCHED",
      message: "已成功觸發 GitHub Actions 完整擷取證交所盤後行情、日K研究歷史、三大法人籌碼、ETF持股與六大策略共享中樞！",
      dispatch,
      actionsUrl
    }, 200, corsHeaders);
  } catch (error) {
    return jsonResponse({
      ok: false,
      code: "DISPATCH_FAILED",
      message: `觸發雲端排程失敗：${String(error?.message || error)}`,
      actionsUrl
    }, 502, corsHeaders);
  }
}

// ============================================================
// V9.3｜個股即時串聯證交所 MIS API + 當日 5分K (?market=TWSE_REALTIME&code=XXXX)
// ============================================================
function parseMisOrderBookV93(priceStr, volStr) {
  const ps = String(priceStr || "").split("_").filter((x) => x !== "");
  const vs = String(volStr || "").split("_").filter((x) => x !== "");
  const out = [];
  for (let i = 0; i < Math.min(5, ps.length); i++) {
    const price = parseTwNumV93(ps[i]);
    const vol = parseTwNumV93(vs[i]) ?? 0;
    if (Number.isFinite(price) && price > 0) {
      out.push({ price, vol });
    }
  }
  return out;
}

async function fetchYahoo5mIntradayV93(code, marketHint = "") {
  const suffixes = marketHint === "TPEx" ? ["TWO", "TW"] : marketHint === "TWSE" ? ["TW", "TWO"] : ["TW", "TWO"];
  for (const sfx of suffixes) {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(code)}.${sfx}?interval=5m&range=1d&_=${Date.now()}`;
      const json = await fetchJsonSafeV93(url, 8000);
      const res = json?.chart?.result?.[0];
      const ts = res?.timestamp;
      const q = res?.indicators?.quote?.[0];
      if (!Array.isArray(ts) || !ts.length || !q) continue;
      const bars = [];
      for (let i = 0; i < ts.length; i++) {
        const c = Number(q.close?.[i]);
        if (!Number.isFinite(c) || c <= 0) continue;
        const o = Number(q.open?.[i]) || c;
        const h = Number(q.high?.[i]) || Math.max(o, c);
        const l = Number(q.low?.[i]) || Math.min(o, c);
        const vShares = Number(q.volume?.[i]) || 0;
        const tStr = new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Taipei",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23"
        }).format(new Date(ts[i] * 1000));
        bars.push({
          time: tStr,
          open: Math.round(o * 100) / 100,
          high: Math.round(h * 100) / 100,
          low: Math.round(l * 100) / 100,
          close: Math.round(c * 100) / 100,
          volumeLots: Math.round(vShares / 1000)
        });
      }
      if (bars.length) return { bars, suffix: sfx };
    } catch (_) {
      /* try next suffix */
    }
  }
  return { bars: [], suffix: null };
}

async function handleTwseRealtimeQuoteV93(request, corsHeaders, env) {
  const startedAt = Date.now();
  const url = new URL(request.url);
  const code = String(url.searchParams.get("code") || url.searchParams.get("stock") || "").trim();
  if (!/^[0-9A-Za-z]{4,6}$/.test(code)) {
    return jsonResponse({ ok: false, error: "請提供有效的台股代號（例如 2330）。" }, 400, corsHeaders);
  }

  const misUrl = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(`tse_${code}.tw|otc_${code}.tw`)}&json=1&delay=0&_=${Date.now()}`;
  let misJson = null;
  let misError = null;
  try {
    misJson = await fetchJsonSafeV93(misUrl, 9000);
  } catch (err) {
    misError = String(err?.message || err);
  }

  const arr = Array.isArray(misJson?.msgArray) ? misJson.msgArray : [];
  const rec = arr.find((r) => String(r?.c || "").trim() === code && (parseTwNumV93(r?.y) || parseTwNumV93(r?.z) || r?.b || r?.a)) || arr[0] || null;
  const marketHint = rec ? (String(rec.ex || "").toLowerCase() === "otc" ? "TPEx" : "TWSE") : "";

  const intraday = await fetchYahoo5mIntradayV93(code, marketHint);

  if (!rec) {
    return jsonResponse({
      ok: false,
      type: "TWSE_REALTIME",
      code,
      error: misError ? `證交所即時報價暫時無法連線：${misError}` : `證交所 MIS 查無代號 ${code} 之即時報價。`,
      bars5m: intraday.bars,
      fetchedAt: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt
    }, 502, corsHeaders);
  }

  const bids = parseMisOrderBookV93(rec.b, rec.g);
  const asks = parseMisOrderBookV93(rec.a, rec.f);
  const tradePrice = parseTwNumV93(rec.z);
  const prevClose = parseTwNumV93(rec.y);
  const open = parseTwNumV93(rec.o);
  const high = parseTwNumV93(rec.h);
  const low = parseTwNumV93(rec.l);
  const volumeLots = parseTwNumV93(rec.v) ?? 0;
  const tickLots = parseTwNumV93(rec.tv) ?? 0;
  const last5mClose = intraday.bars.length ? intraday.bars[intraday.bars.length - 1].close : null;

  let price = tradePrice;
  let priceSource = "TWSE_MIS_LAST_TRADE";
  if (!(price > 0)) {
    if (bids[0]?.price && asks[0]?.price) {
      price = Math.round(((bids[0].price + asks[0].price) / 2) * 100) / 100;
      priceSource = "TWSE_MIS_MID_QUOTE";
    } else if (bids[0]?.price || asks[0]?.price) {
      price = bids[0]?.price || asks[0]?.price;
      priceSource = "TWSE_MIS_TOP_BOOK";
    } else if (last5mClose > 0) {
      price = last5mClose;
      priceSource = "INTRADAY_5M_LAST";
    } else if (prevClose > 0) {
      price = prevClose;
      priceSource = "TWSE_MIS_PREV_CLOSE";
    }
  }

  const dateIso = parseRocDateToIsoV93(rec.d);
  const timeStr = String(rec.t || "").trim();
  const change = price > 0 && prevClose > 0 ? Math.round((price - prevClose) * 100) / 100 : null;
  const pct = change !== null && prevClose > 0 ? Math.round((change / prevClose) * 10000) / 100 : null;

  return jsonResponse({
    ok: true,
    version: VERSION,
    type: "TWSE_REALTIME",
    code,
    name: String(rec.n || rec.nf || code).trim(),
    market: marketHint || "TWSE",
    fetchedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt,
    source: intraday.bars.length ? "TWSE MIS 官方即時報價＋當日5分K" : "TWSE MIS 官方即時報價",
    mis: {
      code,
      name: String(rec.n || rec.nf || code).trim(),
      market: marketHint || "TWSE",
      date: dateIso,
      time: timeStr,
      price,
      tradePrice,
      priceSource,
      prevClose,
      open,
      high,
      low,
      change,
      pct,
      volumeLots,
      tickLots,
      upperLimit: parseTwNumV93(rec.u) || (prevClose > 0 ? Math.round(prevClose * 1.1 * 100) / 100 : null),
      lowerLimit: parseTwNumV93(rec.w) || (prevClose > 0 ? Math.round(prevClose * 0.9 * 100) / 100 : null),
      bids,
      asks
    },
    bars5m: intraday.bars
  }, 200, corsHeaders);
}


function marketSnapshotUrlR13R4(env){
  const custom=String(env?.MARKET_SNAPSHOT_URL||"").trim();
  return /^https:\/\//i.test(custom)?custom:MARKET_SNAPSHOT_DEFAULT_URL_R13R4;
}
function marketSnapshotAgeDaysR13R4(tradeDate){
  const s=String(tradeDate||"").replace(/\D/g,"");
  if(!/^\d{8}$/.test(s))return null;
  const d=new Date(`${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}T00:00:00+08:00`);
  if(!Number.isFinite(d.getTime()))return null;
  return (Date.now()-d.getTime())/86400000;
}
// GitHub 的「最後一份完整快照」不等於今天的「最新盤後快照」。
// 17:35 只是保守閘門（非保證發布時間）。R4.9.2：官方 marketCalendar 優先；若欄位尚未同步，
// 2026 年使用已核對的 TWSE 官方休市日備援，避免 9/25、9/28 這類平日休市被誤判為資料過期。
const TWSE_CLOSED_FALLBACK_R492=Object.freeze({
  '20260101':'中華民國開國紀念日','20260212':'市場無交易','20260213':'市場無交易',
  '20260215':'農曆除夕及春節','20260216':'農曆除夕及春節','20260217':'農曆除夕及春節','20260218':'農曆除夕及春節','20260219':'農曆除夕及春節','20260220':'農曆除夕及春節',
  '20260227':'和平紀念日補假','20260228':'和平紀念日','20260403':'兒童節補假','20260404':'兒童節','20260405':'清明節','20260406':'清明節補假',
  '20260501':'勞動節','20260619':'端午節','20260925':'中秋節','20260928':'孔子誕辰紀念日／教師節',
  '20261023':'薔琵颱風：TWSE／TPEx 全日臨時休市（https://eshop.twse.com.tw/zh/home/index）',
  '20261009':'國慶日補假','20261010':'國慶日','20261025':'臺灣光復暨金門古寧頭大捷紀念日','20261026':'紀念日補假','20261225':'行憲紀念日'
});
function marketCalendarClosureR48(calendar,date){
  const d=normalizeMarketDateV2613(date);if(!d)return null;
  const rows=Array.isArray(calendar?.closures)?calendar.closures:[];
  const hit=rows.find(x=>normalizeMarketDateV2613(x?.date)===d);
  if(hit)return {date:d,name:String(hit?.name||"官方休市日"),source:String(calendar?.source||"TWSE holiday schedule")};
  const fallback=TWSE_CLOSED_FALLBACK_R492[d];
  return fallback?{date:d,name:fallback,source:'TWSE 2026 官方休市日備援 R4.9.2'}:null;
}
// 2026-10-17 DATA-GATE. Determine the latest *completed trading session* on
// weekends/holidays and before the 17:35 conservatively completed-bar cutoff.
// Do not conflate a coherent old snapshot with the latest eligible session.
function marketExpectedCompletedSessionR202610(calendar, now, hour, minute){
  const local = new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);
  const part=k=>String(local.find(p=>p.type===k)?.value||"");
  const todayUtc=Date.UTC(Number(part("year")), Number(part("month"))-1, Number(part("day")));
  const afterCutoff=hour*60+minute>=17*60+35;
  for(let back=0;back<=30;back++){
    if(back===0&&!afterCutoff)continue;
    const dt=new Date(todayUtc-back*86400000),weekday=dt.getUTCDay();
    if(weekday===0||weekday===6)continue;
    const compact=dt.toISOString().slice(0,10).replace(/-/g,"");
    if(marketCalendarClosureR48(calendar,compact))continue;
    return compact;
  }
  return null;
}
function marketSnapshotTimelinessR42(tradeDate, calendar=null, now = new Date()){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
  const get=k=>String(parts.find(p=>p.type===k)?.value||"");
  const today=`${get("year")}${get("month")}${get("day")}`;
  const weekday=new Date(`${get("year")}-${get("month")}-${get("day")}T00:00:00Z`).getUTCDay();
  const isWeekday=weekday>=1&&weekday<=5;
  const isWeekend=weekday===0||weekday===6;
  const closure=marketCalendarClosureR48(calendar,today);
  const todayMarketClosed=isWeekend||!!closure;
  const hour=Number(get("hour")),minute=Number(get("minute"));
  const afterCutoff=hour*60+minute>=17*60+35;
  const date=normalizeMarketDateV2613(tradeDate);
  const expectedTradeDate=marketExpectedCompletedSessionR202610(calendar,now,hour,minute);
  let reason=null;
  if(!date)reason="市場快照缺少有效交易日";
  else if(date>today)reason=`快照日期 ${date} 晚於台灣今天 ${today}`;
  else if(date===today&&!afterCutoff&&!todayMarketClosed)reason=`當日 ${today} 尚在保守盤後整理時段，17:35 後再核對`;
  else if(!expectedTradeDate)reason="無法確定最近已完成交易日，暫停正式掃描";
  else if(date!==expectedTradeDate)reason=`快照 ${date} 並非最近已完成交易日 ${expectedTradeDate}；需同步盤後資料`;
  return {ready:!reason,reason,today,expectedTradeDate,afterCutoff,isWeekday,todayMarketClosed,
    marketClosureName:closure?.name||(isWeekend?"週末":null),calendarReady:Array.isArray(calendar?.closures)&&calendar.closures.length>0,calendarSource:calendar?.source||null};
}

function marketSnapshotObservedDateR42(rows){
  const dates=new Map();
  for(const row of rows){
    const d=normalizeMarketDateV2613(row?.quoteDate);
    if(d)dates.set(d,(dates.get(d)||0)+1);
  }
  return [...dates.entries()].sort((a,b)=>b[1]-a[1]||b[0].localeCompare(a[0]))[0]?.[0]||null;
}
async function fetchMarketSnapshotR13R4(env){
  const base=marketSnapshotUrlR13R4(env);
  const url=`${base}${base.includes("?")?"&":"?"}_=${Date.now()}`;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),15000);
  const diag={label:"GitHub Repo 官方完整盤後快照",url:base,status:null,finalUrl:null,contentType:null,error:null};
  try{
    const res=await fetch(url,{method:"GET",signal:controller.signal,cf:{cacheTtl:30,cacheEverything:true}});
    diag.status=res.status;diag.finalUrl=res.url||base;diag.contentType=String(res.headers.get("content-type")||"");
    const text=await res.text();
    if(!res.ok){diag.error=`快照 HTTP ${res.status}`;return {ok:false,snapshot:null,diag};}
    if(/text\/html|application\/xhtml/i.test(diag.contentType)||text.trim().startsWith("<")){
      diag.error="快照回傳 HTML，latest.json 尚未產生或 GitHub Raw 尚未更新";return {ok:false,snapshot:null,diag};
    }
    let data=null;try{data=JSON.parse(text);}catch(_){diag.error="快照 JSON 解析失敗";return {ok:false,snapshot:null,diag};}
    if(!data||typeof data!=="object"||!Array.isArray(data.rows)){diag.error="快照格式錯誤：缺少 rows";return {ok:false,snapshot:data,diag};}
    return {ok:true,snapshot:data,diag};
  }catch(e){
    diag.error=e?.name==="AbortError"?"快照讀取 timeout":String(e?.message||e||"快照讀取失敗");
    return {ok:false,snapshot:null,diag};
  }finally{clearTimeout(timer);}
}

async function handleAllStocksSnapshotV264(request, corsHeaders, debugMode = false, env = {}) {
  const requestUrl=new URL(request.url);
  const marketMode=String(requestUrl.searchParams.get("market")||"ALL_STOCKS").toUpperCase();
  const fastMode=["MOMENTUM_FAST","FAST_SCAN","FAST"].includes(marketMode);
  const requestedLimit=Number(requestUrl.searchParams.get("limit"));
  const fastLimit=Number.isFinite(requestedLimit)?Math.max(20,Math.min(120,Math.round(requestedLimit))):60;
  const startedAt=Date.now();

  const loaded=await fetchMarketSnapshotR13R4(env);
  const snap=loaded.snapshot||{};
  const targetDate=normalizeMarketDateV2613(snap.tradeDate||snap.tradeDateIso||"");
  const inputRows=Array.isArray(snap.rows)?snap.rows:[];
  const twseRows=inputRows.filter(r=>String(r?.market||"").toUpperCase()==="TWSE");
  const tpexRows=inputRows.filter(r=>String(r?.market||"").toUpperCase()==="TPEX");
  const dateMismatchRows=inputRows.filter(r=>{
    const qd=normalizeMarketDateV2613(r?.quoteDate);return !!targetDate&&!!qd&&qd!==targetDate;
  }).length;
  const dateMissingRows=inputRows.filter(r=>!normalizeMarketDateV2613(r?.quoteDate)).length;
  const twseObservedDate=marketSnapshotObservedDateR42(twseRows);
  const tpexObservedDate=marketSnapshotObservedDateR42(tpexRows);
  const twseSourceDate=normalizeMarketDateV2613(snap?.sourceMeta?.twseQuotes?.finalDate)||twseObservedDate;
  const tpexSourceDate=normalizeMarketDateV2613(snap?.sourceMeta?.tpexQuotes?.finalDate)||tpexObservedDate;
  const sourceDateMismatch=!!targetDate&&([twseSourceDate,tpexSourceDate].some(d=>!!d&&d!==targetDate)||
    (twseSourceDate&&twseObservedDate&&twseSourceDate!==twseObservedDate)||
    (tpexSourceDate&&tpexObservedDate&&tpexSourceDate!==tpexObservedDate));
  const isoDateMismatch=!!snap.tradeDateIso&&normalizeMarketDateV2613(snap.tradeDateIso)!==targetDate;
  const declaredCountsMismatch=!!snap.counts&&[
    [snap.counts.totalRows,inputRows.length],
    [snap.counts.twseRows,twseRows.length],
    [snap.counts.tpexRows,tpexRows.length]
  ].some(([declared,actual])=>declared!==undefined&&declared!==null&&Number(declared)!==actual);
  const twseUsable=twseRows.filter(r=>isOrdinaryFourDigitStockCodeV251(r?.code)&&hasValidOhlcV251(r)).length;
  const tpexUsable=tpexRows.filter(r=>isOrdinaryFourDigitStockCodeV251(r?.code)&&hasValidOhlcV251(r)).length;
  const freshness=marketSnapshotTimelinessR42(targetDate,snap.marketCalendar);
  const ageDays=marketSnapshotAgeDaysR13R4(targetDate);
  const ageReady=ageDays!==null&&ageDays>=0&&ageDays<=MARKET_SNAPSHOT_MAX_AGE_DAYS_R13R4;
  const twseReady=twseUsable>=MARKET_SNAPSHOT_MIN_TWSE_ROWS_R13R4;
  const tpexReady=tpexUsable>=MARKET_SNAPSHOT_MIN_TPEX_ROWS_R13R4;
  const snapshotDeclaredReady=snap.marketCoverageReady===true;
  const schemaReady=Number(snap.schemaVersion)>=1&&!!targetDate&&dateMismatchRows===0&&dateMissingRows===0&&
    !!twseObservedDate&&!!tpexObservedDate&&!sourceDateMismatch&&!isoDateMismatch&&!declaredCountsMismatch;
  const marketReady=loaded.ok&&snapshotDeclaredReady&&schemaReady&&ageReady&&freshness.ready&&twseReady&&tpexReady;

  if(!marketReady){
    const reason=[
      loaded.diag?.error,
      !targetDate?"快照缺少有效交易日":null,
      dateMismatchRows?`快照內有 ${dateMismatchRows} 檔日期不一致`:null,
      dateMissingRows?`快照內有 ${dateMissingRows} 檔缺少交易日期`:null,
      sourceDateMismatch?`來源日期與快照不一致：快照 ${targetDate||"未知"}／上市 ${twseSourceDate||"未知"}／上櫃 ${tpexSourceDate||"未知"}`:null,
      isoDateMismatch?"快照 tradeDate 與 tradeDateIso 不一致":null,
      declaredCountsMismatch?"快照 counts 與實際行情筆數不一致":null,
      freshness.reason,
      !ageReady&&ageDays!==null?`快照交易日距今 ${roundV25(ageDays,1)} 天，超過安全上限或日期不合理`:null,
      !twseReady?`上市可用行情不足 ${twseUsable}/${MARKET_SNAPSHOT_MIN_TWSE_ROWS_R13R4}（原始 ${twseRows.length}）`:null,
      !tpexReady?`上櫃可用行情不足 ${tpexUsable}/${MARKET_SNAPSHOT_MIN_TPEX_ROWS_R13R4}（原始 ${tpexRows.length}）`:null,
      snap.marketCoverageReady===false?"GitHub Action 標記市場不完整":null
    ].filter(Boolean).join("｜")||"市場快照未達完整門檻";
    return jsonResponseV25({
      version:VERSION,type:"MARKET_SCAN_SNAPSHOT",mode:fastMode?"MOMENTUM_FAST":"ALL_STOCKS",rows:[],error:reason,
      meta:{
        total:0,returnedRows:0,targetTradeDate:targetDate,completedTradeDate:targetDate,
        twseQuotes:twseRows.length,tpexQuotes:tpexRows.length,twseQuoteDate:twseSourceDate,tpexQuoteDate:tpexSourceDate,
        tpexQuoteSource:"GitHub Actions｜TPEx 官方 daily_close_quotes → 靜態完整快照",
        tpexQuoteAttempts:[{...loaded.diag,label:"GitHub Repo latest.json",rows:tpexRows.length,date:targetDate,error:reason}],
        marketCoverageReady:false,industryCoverageReady:false,
        missingMarkets:[...(twseReady?[]:["TWSE"]),...(tpexReady?[]:["TPEX"]),...(!schemaReady?["SNAPSHOT_SCHEMA"]:[]),...(!ageReady||!freshness.ready?["STALE_SNAPSHOT"]:[])],
        quoteSourcesReady:{twse:twseReady&&twseSourceDate===targetDate,tpex:tpexReady&&tpexSourceDate===targetDate},
        companySourcesReady:{twse:!!snap?.counts?.twseCompanies,tpex:!!snap?.counts?.tpexCompanies},
        expectedTradeDate:freshness.expectedTradeDate,taipeiToday:freshness.today,snapshotTimelinessReady:freshness.ready,todayMarketClosed:freshness.todayMarketClosed,marketClosureName:freshness.marketClosureName,marketCalendarReady:freshness.calendarReady,marketCalendarSource:freshness.calendarSource,
        snapshotDateMismatchRows:dateMismatchRows,snapshotDateMissingRows:dateMissingRows,
        snapshotDeclaredCountsMismatch:declaredCountsMismatch,snapshotIsoDateMismatch:isoDateMismatch,
        twseUsableQuotes:twseUsable,tpexUsableQuotes:tpexUsable,
        snapshotUrl:marketSnapshotUrlR13R4(env),snapshotGeneratedAt:snap.generatedAt||null,snapshotContentSha256:snap.contentSha256||null,
        snapshotAgeDays:roundV25(ageDays,2),subrequestPolicy:"R13R4_ONE_GITHUB_SNAPSHOT_FETCH_NO_DIRECT_TPEX_R492_HOLIDAY_FALLBACK",plannedExternalFetchMax:1,
        elapsedMs:Date.now()-startedAt,
        ...(debugMode?{snapshotCounts:snap.counts||null,diagnostic:loaded.diag}:{})
      }
    },200,corsHeaders,0);
  }

  let rows=inputRows.filter(r=>isOrdinaryFourDigitStockCodeV251(r?.code)).filter(hasValidOhlcV251).map(r=>{
    const ind=normalizeIndustryV251(r?.industryRaw||r?.industryName||r?.industry||"");
    return {
      ...r,
      market:String(r.market||"").toUpperCase()==="TWSE"?"TWSE":"TPEx",
      quoteDate:normalizeMarketDateV2613(r.quoteDate),
      industry:ind.industryName||String(r?.industryName||r?.industry||""),
      industryCode:ind.industryCode||String(r?.industryCode||""),
      industryName:ind.industryName||String(r?.industryName||r?.industry||""),
      industryRaw:ind.industryRaw||String(r?.industryRaw||"")
    };
  }).sort((a,b)=>String(a.code).localeCompare(String(b.code),"zh-TW",{numeric:true}));
  rows=enrichSnapshotRelativeContextV2621(rows);

  const fastBundle=fastMode?buildMomentumFastRowsV268(rows,fastLimit):null;
  const responseRows=fastBundle?fastBundle.rows:rows;
  const industryRate=rows.length?rows.filter(r=>r.industryCode).length/rows.length:0;
  const industryReady=rows.length>0&&industryRate>=0.85;
  const payload={
    version:VERSION,type:"MARKET_SCAN_SNAPSHOT",
    source:fastMode?`${VERSION}｜.13策略主升快篩｜GitHub官方完整快照`:`${VERSION}｜.13策略｜GitHub官方完整快照`,
    generatedAt:new Date().toISOString(),cached:false,mode:fastMode?"MOMENTUM_FAST":"ALL_STOCKS",rows:responseRows,
    meta:{
      total:rows.length,returnedRows:responseRows.length,targetTradeDate:targetDate,completedTradeDate:targetDate,
      fastFilter:fastMode?{...fastBundle.stats,limit:fastLimit,thresholds:{minTradeValue:MOMENTUM_FAST_MIN_TRADE_VALUE_V268,minVolume:MOMENTUM_FAST_MIN_VOLUME_V268,minClose:MOMENTUM_FAST_MIN_CLOSE_V268,minClosePos:MOMENTUM_FAST_MIN_CLOSE_POS_V268,minPct:MOMENTUM_FAST_MIN_PCT_V268},note:"快篩不計 MA20/RSI/ABC/盈虧比；這些保留給 DeepScan。"}:null,
      twseQuotes:twseRows.length,tpexQuotes:tpexRows.length,twseQuoteDate:twseSourceDate,tpexQuoteDate:tpexSourceDate,
      twseCompanyRows:Number(snap?.counts?.twseCompanies)||null,tpexCompanyRows:Number(snap?.counts?.tpexCompanies)||null,
      rawQuoteTotal:inputRows.length,nonOrdinaryExcluded:inputRows.length-rows.length,invalidOhlcExcluded:0,ordinaryValidTotal:rows.length,
      industryMapped:rows.filter(r=>r.industryCode).length,industryCodeReady:rows.filter(r=>r.industryCode).length,
      financialIndustryCount:rows.filter(r=>r.industryCode==="17").length,biotechIndustryCount:rows.filter(r=>r.industryCode==="22").length,
      industryCoverageRate:roundV25(industryRate,4),marketCoverageReady:true,industryCoverageReady:industryReady,
      missingMarkets:[],quoteSourcesReady:{twse:true,tpex:true},companySourcesReady:{twse:true,tpex:true},
      expectedTradeDate:freshness.expectedTradeDate,taipeiToday:freshness.today,snapshotTimelinessReady:true,todayMarketClosed:freshness.todayMarketClosed,marketClosureName:freshness.marketClosureName,marketCalendarReady:freshness.calendarReady,marketCalendarSource:freshness.calendarSource,
      snapshotDateMismatchRows:0,snapshotDateMissingRows:0,
      snapshotDeclaredCountsMismatch:false,snapshotIsoDateMismatch:false,
      twseUsableQuotes:twseUsable,tpexUsableQuotes:tpexUsable,
      tpexQuoteSource:"GitHub Actions｜TPEx 官方 daily_close_quotes → 靜態完整快照",
      tpexQuoteAttempts:[{label:"GitHub Repo latest.json",ok:true,rows:tpexRows.length,date:targetDate,status:loaded.diag?.status,finalUrl:loaded.diag?.finalUrl,contentType:loaded.diag?.contentType,error:null}],
      snapshotUrl:marketSnapshotUrlR13R4(env),snapshotGeneratedAt:snap.generatedAt||null,snapshotContentSha256:snap.contentSha256||null,
      snapshotAgeDays:roundV25(ageDays,2),subrequestPolicy:"R13R4_ONE_GITHUB_SNAPSHOT_FETCH_NO_DIRECT_TPEX_R492_HOLIDAY_FALLBACK",plannedExternalFetchMax:1,
      cacheApiCalls:0,kvCalls:0,misShardCalls:0,historicalFallbackCalls:0,directTpexCalls:0,
      elapsedMs:Date.now()-startedAt,
      ...(debugMode?{snapshotCounts:snap.counts||null,diagnostic:loaded.diag}:{})
    }
  };
  return jsonResponseV25(payload,200,corsHeaders,industryReady?60:0);
}



function medianV2621(values) {
  const xs=(Array.isArray(values)?values:[]).map(Number).filter(Number.isFinite).sort((a,b)=>a-b);
  if(!xs.length)return null;
  const m=Math.floor(xs.length/2);
  return xs.length%2?xs[m]:(xs[m-1]+xs[m])/2;
}

function enrichSnapshotRelativeContextV2621(rows) {
  const source=Array.isArray(rows)?rows:[];
  if(!source.length)return source;
  const marketPcts=source.map(r=>Number(r?.pct)).filter(Number.isFinite);
  const marketMedian=medianV2621(marketPcts);
  const marketBreadth=marketPcts.length?marketPcts.filter(x=>x>0).length/marketPcts.length*100:null;
  const sectorMap=new Map();
  for(const r of source){
    const key=String(r?.industryCode||r?.industryName||"UNKNOWN");
    if(!sectorMap.has(key))sectorMap.set(key,[]);
    if(Number.isFinite(Number(r?.pct)))sectorMap.get(key).push(Number(r.pct));
  }
  const sectorStats=new Map();
  for(const [key,xs] of sectorMap.entries()){
    sectorStats.set(key,{
      medianPct:medianV2621(xs),
      breadthPct:xs.length?xs.filter(x=>x>0).length/xs.length*100:null,
      count:xs.length
    });
  }
  return source.map(r=>{
    const pct=Number.isFinite(Number(r?.pct))?Number(r.pct):null;
    const key=String(r?.industryCode||r?.industryName||"UNKNOWN");
    const sec=sectorStats.get(key)||{medianPct:null,breadthPct:null,count:0};
    const relM=pct!==null&&marketMedian!==null?pct-marketMedian:null;
    const relS=pct!==null&&sec.medianPct!==null?pct-sec.medianPct:null;
    let label="中性";
    if(relM!==null&&relS!==null){
      if(relM>=1&&relS>=0.5)label="明顯相對強";
      else if(relM>=0.3&&relS>=0)label="相對偏強";
      else if(relM<=-1&&relS<=-0.5)label="明顯相對弱";
      else if(relM<=-0.3&&relS<=0)label="相對偏弱";
    }
    return {
      ...r,
      marketContext:{
        marketMedianPct:roundV25(marketMedian,2),
        marketBreadthPct:roundV25(marketBreadth,1),
        relativeToMarketPct:roundV25(relM,2),
        sectorMedianPct:roundV25(sec.medianPct,2),
        sectorBreadthPct:roundV25(sec.breadthPct,1),
        relativeToSectorPct:roundV25(relS,2),
        sectorSampleSize:sec.count,
        label,
        timing:"POST_CLOSE_SNAPSHOT",
        rule:"同一交易日漲跌幅相對全市場／同產業中位數；不是多日歷史RS，也不是盤中即時訊號。"
      }
    };
  });
}


function roundV25(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  const f = 10 ** digits;
  return Math.round(Number(value) * f) / f;
}

function jsonResponseV25(data, status, corsHeaders, cacheSeconds = 0) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheSeconds > 0
        ? `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}`
        : "no-store",
      "X-Shitou-Cache": "MISS"
    }
  });
}

// ============================================================
// TAIEX 官方資料
// ============================================================
async function fetchTaiexHistoryOfficial(monthsCount, withDebug = false) {
  const monthKeys = getRecentMonthKeys(monthsCount);
  const rows = [];
  const debugRows = [];

  for (let i = 0; i < monthKeys.length; i += TAIEX_BATCH_SIZE) {
    const batch = monthKeys.slice(i, i + TAIEX_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(monthKey => fetchTaiexMonthOfficial(monthKey, withDebug))
    );

    results.forEach((item, index) => {
      rows.push(...item.rows);
      if (withDebug) debugRows.push({ month: batch[index], ...(item.debug || {}) });
    });

    if (i + TAIEX_BATCH_SIZE < monthKeys.length) await sleep(50);
  }

  const byDate = new Map();
  for (const row of rows) {
    if (isValidDailyRow(row)) byDate.set(row.date, row);
  }

  return {
    rows: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    monthKeys,
    debug: withDebug ? debugRows : undefined
  };
}

async function fetchTaiexMonthOfficial(monthKey, withDebug = false) {
  const urls = [
    "https://www.twse.com.tw/indicesReport/MI_5MINS_HIST",
    "https://wwwc.twse.com.tw/indicesReport/MI_5MINS_HIST"
  ];

  let lastError = null;

  for (const baseUrl of urls) {
    const apiUrl = `${baseUrl}?response=json&date=${monthKey}01`;
    const debug = { url: apiUrl };

    try {
      const response = await fetchWithTimeout(apiUrl, {
        headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" },
        redirect: "follow"
      });
      const text = await response.text();
      debug.status = response.status;
      debug.preview = text.slice(0, 180);

      if (!response.ok || text.trim().startsWith("<")) {
        lastError = new Error(`TWSE TAIEX HTTP ${response.status}`);
        continue;
      }

      const payload = JSON.parse(text);
      if (!payload || !Array.isArray(payload.data)) {
        lastError = new Error("TWSE TAIEX JSON 缺少 data");
        continue;
      }

      const rows = payload.data.map(parseTaiexOfficialRow).filter(Boolean);
      return {
        rows,
        debug: withDebug ? {
          ...debug,
          stat: payload.stat || null,
          rowCount: rows.length,
          title: payload.title || null
        } : undefined
      };
    } catch (error) {
      lastError = error;
      debug.error = error?.message || String(error);
    }
  }

  return {
    rows: [],
    debug: withDebug ? { error: lastError?.message || "unknown" } : undefined
  };
}

async function fetchTaiexMarketVolumeOfficial(monthsCount, withDebug = false) {
  const monthKeys = getRecentMonthKeys(monthsCount);
  const rows = [];
  const debugRows = [];

  for (let i = 0; i < monthKeys.length; i += TAIEX_BATCH_SIZE) {
    const batch = monthKeys.slice(i, i + TAIEX_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(monthKey => fetchTaiexMarketVolumeMonthOfficial(monthKey, withDebug))
    );

    results.forEach((item, index) => {
      rows.push(...item.rows);
      if (withDebug) debugRows.push({ month: batch[index], ...(item.debug || {}) });
    });

    if (i + TAIEX_BATCH_SIZE < monthKeys.length) await sleep(50);
  }

  const byDate = new Map();
  for (const row of rows) {
    if (row && typeof row.date === "string" && Number.isFinite(row.volume) && row.volume >= 0) {
      byDate.set(row.date, row);
    }
  }

  return {
    rows: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    monthKeys,
    debug: withDebug ? debugRows : undefined
  };
}

async function fetchTaiexMarketVolumeMonthOfficial(monthKey, withDebug = false) {
  const urls = [
    "https://www.twse.com.tw/exchangeReport/FMTQIK",
    "https://wwwc.twse.com.tw/exchangeReport/FMTQIK"
  ];
  let lastError = null;

  for (const baseUrl of urls) {
    const apiUrl = `${baseUrl}?response=json&date=${monthKey}01`;
    const debug = { url: apiUrl };

    try {
      const response = await fetchWithTimeout(apiUrl, {
        headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" },
        redirect: "follow"
      });
      const text = await response.text();
      debug.status = response.status;
      debug.preview = text.slice(0, 180);

      if (!response.ok || text.trim().startsWith("<")) {
        lastError = new Error(`TWSE FMTQIK HTTP ${response.status}`);
        continue;
      }

      const payload = JSON.parse(text);
      const raw = Array.isArray(payload?.data) ? payload.data : [];
      if (!raw.length) {
        lastError = new Error("TWSE FMTQIK JSON 缺少 data");
        continue;
      }

      const rows = raw.map(parseFmtqikVolumeRow).filter(Boolean);
      return {
        rows,
        debug: withDebug ? {
          ...debug,
          stat: payload.stat || null,
          rowCount: rows.length,
          title: payload.title || null,
          fields: payload.fields || null
        } : undefined
      };
    } catch (error) {
      lastError = error;
      debug.error = error?.message || String(error);
    }
  }

  return {
    rows: [],
    debug: withDebug ? { error: lastError?.message || "unknown" } : undefined
  };
}

function parseFmtqikVolumeRow(row) {
  if (!Array.isArray(row) || row.length < 2) return null;
  const date = taiwanIndexDateToISO(row[0]);
  const volume = parsePrice(row[1]);
  if (!date || volume === null || !Number.isFinite(volume) || volume < 0) return null;
  return { date, volume: Math.round(volume) };
}

function buildTaiexDailySeries(ohlcRows, volumeRows, limit = TAIEX_DAILY_SERIES_RETURN_BARS) {
  const volumeByDate = new Map();
  for (const row of Array.isArray(volumeRows) ? volumeRows : []) {
    if (row && typeof row.date === "string" && Number.isFinite(row.volume)) {
      volumeByDate.set(row.date, row.volume);
    }
  }

  const merged = [];
  for (const row of Array.isArray(ohlcRows) ? ohlcRows : []) {
    if (!isValidDailyRow(row)) continue;
    const volume = volumeByDate.get(row.date);
    if (!Number.isFinite(volume) || volume < 0) continue;
    merged.push({
      date: row.date,
      open: round(row.open, 2),
      high: round(row.high, 2),
      low: round(row.low, 2),
      close: round(row.close, 2),
      volume: Math.round(volume)
    });
  }

  const safeLimit = Math.max(
    2,
    Math.min(TAIEX_DAILY_SERIES_RETURN_BARS, Number(limit) || TAIEX_DAILY_SERIES_RETURN_BARS)
  );
  return merged.slice(-safeLimit);
}

function buildTaiexDailySeriesMeta(ohlcRows, volumeRows, dailySeries, volumeError = null) {
  return {
    schema: "taiex-daily-ohlcv-v1",
    requestedBars: TAIEX_DAILY_SERIES_RETURN_BARS,
    minRecommendedBars: TAIEX_DAILY_SERIES_MIN_RECOMMENDED_BARS,
    returnedBars: dailySeries.length,
    taiexOhlcRowsAvailable: Array.isArray(ohlcRows) ? ohlcRows.length : 0,
    fmtqikVolumeRowsAvailable: Array.isArray(volumeRows) ? volumeRows.length : 0,
    firstDate: dailySeries[0]?.date || null,
    lastDate: dailySeries[dailySeries.length - 1]?.date || null,
    ascending: true,
    onlyCompletedBars: true,
    readyForTrident: dailySeries.length >= 2,
    recommendedWindowReady: dailySeries.length >= TAIEX_DAILY_SERIES_MIN_RECOMMENDED_BARS,
    volumeMeaning: "TWSE集中市場每日成交股數（FMTQIK）",
    volumeSource: "TWSE Official FMTQIK",
    priceSource: "TWSE Official MI_5MINS_HIST",
    volumeFetchError: volumeError,
    note: dailySeries.length >= TAIEX_DAILY_SERIES_MIN_RECOMMENDED_BARS
      ? "大盤逐日OHLCV已可供真實日K、量能柱與三叉戟使用。"
      : dailySeries.length >= 2
        ? "大盤逐日OHLCV可啟用三叉戟，但歷史不足60根，較長週期型態請保守解讀。"
        : "FMTQIK量能尚未成功與TAIEX OHLC合併；大盤核心分析仍可使用，但真實量能／三叉戟暫停。"
  };
}

function parseTaiexOfficialRow(row) {
  if (!Array.isArray(row) || row.length < 5) return null;
  const date = taiwanIndexDateToISO(row[0]);
  const open = parsePrice(row[1]);
  const high = parsePrice(row[2]);
  const low = parsePrice(row[3]);
  const close = parsePrice(row[4]);

  if (!date || open === null || high === null || low === null || close === null) return null;
  return { date, open, high, low, close };
}

function taiwanIndexDateToISO(value) {
  const text = String(value ?? "").trim().replace(/\s+/g, "");

  let match = text.match(/^(\d{2,3})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);
  if (match) {
    const year = Number(match[1]) + 1911;
    const month = String(Number(match[2])).padStart(2, "0");
    const day = String(Number(match[3])).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  match = text.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);
  if (match) {
    return `${match[1]}-${String(Number(match[2])).padStart(2, "0")}-${String(Number(match[3])).padStart(2, "0")}`;
  }

  return null;
}

// ============================================================
// 指標
// ============================================================
function simpleMovingAverage(values, period) {
  if (!Array.isArray(values) || values.length < period) return null;
  const slice = values.slice(-period);
  if (slice.some(value => !Number.isFinite(Number(value)))) return null;
  return slice.reduce((sum, value) => sum + Number(value), 0) / period;
}

function simpleMovingAverageSeries(values, period) {
  const result = new Array(Array.isArray(values) ? values.length : 0).fill(null);
  if (!Array.isArray(values) || period <= 0) return result;

  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const value = Number(values[i]);
    if (!Number.isFinite(value)) sum = NaN;
    else sum += value;

    if (i >= period) {
      const leaving = Number(values[i - period]);
      if (Number.isFinite(leaving)) sum -= leaving;
    }

    if (i >= period - 1 && Number.isFinite(sum)) result[i] = sum / period;
  }
  return result;
}

function calculateSeriesSlopePct(series, barsBack = 5) {
  if (!Array.isArray(series) || series.length < barsBack + 1) return null;
  const latest = numberOrNull(series[series.length - 1]);
  const previous = numberOrNull(series[series.length - 1 - barsBack]);
  if (latest === null || previous === null || previous === 0) return null;
  return ((latest - previous) / previous) * 100;
}

function classifyTaiexTrend({ close, ma5, ma10, ma20, ma60, ma20Slope5Pct }) {
  const above20 = ma20 !== null && close >= ma20;
  const above60 = ma60 !== null && close >= ma60;
  const slopeUp = ma20Slope5Pct !== null && ma20Slope5Pct > 0;
  const shortBull = ma5 !== null && ma10 !== null && ma20 !== null && ma5 >= ma10 && ma10 >= ma20;

  let state = "中性整理";
  let risk = "中";

  if (above20 && above60 && slopeUp && shortBull) {
    state = "偏多";
    risk = "低";
  } else if (above20 && (above60 || slopeUp)) {
    state = "多方整理";
    risk = "中";
  } else if (!above20 && ma20Slope5Pct !== null && ma20Slope5Pct < 0) {
    state = "偏弱";
    risk = "高";
  }

  return {
    state,
    risk,
    description: state === "偏多"
      ? "加權指數位於主要均線之上，MA20斜率向上。"
      : state === "多方整理"
        ? "中期結構仍有支撐，但短線未完全多頭排列。"
        : state === "偏弱"
          ? "加權指數跌在MA20下方且MA20轉弱，個股新進與加碼宜提高門檻。"
          : "多空條件交錯，個股操作宜降低追價。"
  };
}

function calculateRSISeries(closes, period = 5) {
  const result = Array(Array.isArray(closes) ? closes.length : 0).fill(null);
  if (!Array.isArray(closes) || closes.length < period + 1) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) gainSum += change;
    else lossSum += Math.abs(change);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  result[period] = rsiFromAverages(avgGain, avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? Math.abs(change) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = rsiFromAverages(avgGain, avgLoss);
  }

  return result;
}

function rsiFromAverages(avgGain, avgLoss) {
  if (avgLoss === 0 && avgGain === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

// ============================================================
// N字顯示狀態
// ============================================================
function augmentTaiexFibLevels(fib) {
  if (!fib || typeof fib !== "object") return fib;

  const A = numberOrNull(fib.A);
  const B = numberOrNull(fib.B);
  const C = numberOrNull(fib.C);
  const AB = A !== null && B !== null ? B - A : null;

  const retracement = A !== null && B !== null && AB > 0 ? {
    "0.236": round(B - AB * 0.236, 2),
    "0.382": round(B - AB * 0.382, 2),
    "0.500": round(B - AB * 0.5, 2),
    "0.618": round(B - AB * 0.618, 2),
    "0.764": round(B - AB * 0.764, 2)
  } : null;

  const extension = C !== null && AB !== null && AB > 0 ? {
    "1.000": round(C + AB * 1.0, 2),
    "1.272": round(C + AB * 1.272, 2),
    "1.382": round(C + AB * 1.382, 2),
    "1.618": round(C + AB * 1.618, 2),
    "2.000": round(C + AB * 2.0, 2),
    "2.618": round(C + AB * 2.618, 2)
  } : null;

  return {
    ...fib,
    retracement: retracement || fib.retracement || null,
    extension: extension || fib.extension || null,
    support618: retracement ? retracement["0.618"] : fib.support618 ?? null,
    stop764: retracement ? retracement["0.764"] : fib.stop764 ?? null,
    target1618: extension ? extension["1.618"] : fib.target1618 ?? null
  };
}

function deriveTaiexNState(fib, latestRow) {
  const close = numberOrNull(latestRow?.close);
  const low = numberOrNull(latestRow?.low);
  const B = numberOrNull(fib?.B);
  const C = numberOrNull(fib?.C);

  if (fib?.status === "confirmed" || fib?.confirmed === true) {
    if (B !== null && close !== null) {
      const distancePct = Math.abs(((close - B) / B) * 100);
      if (close < B) return { nStatus: "CONFIRMED", nPhase: "WEAKENING" };
      if ((low !== null && low <= B && close >= B) || distancePct <= B_RETEST_TOLERANCE_PCT) {
        return { nStatus: "CONFIRMED", nPhase: "RETESTING" };
      }
    }
    return { nStatus: "CONFIRMED", nPhase: "EXTENDING" };
  }

  if (AorBPresent(fib) && C !== null) {
    return { nStatus: "ABC_READY", nPhase: "WAIT_BREAKOUT" };
  }

  if (fib?.lastFailedFib && !AorBPresent(fib)) {
    return { nStatus: "FAILED", nPhase: "FAILED" };
  }

  return { nStatus: "FORMING", nPhase: "WAIT_C" };
}

function AorBPresent(fib) {
  return numberOrNull(fib?.A) !== null || numberOrNull(fib?.B) !== null;
}

// ============================================================
// pivot-abc-v2.4
// ============================================================
function analyzeFibonacciNPattern(rows, latestClose) {
  const sourceRows = Array.isArray(rows)
    ? rows.filter(isValidDailyRow).sort((a, b) => a.date.localeCompare(b.date)).slice(-FIB_LOOKBACK_DAYS)
    : [];

  const algorithm = {
    name: "pivot-abc-v2.4",
    lookbackDays: FIB_LOOKBACK_DAYS,
    pivotLeft: FIB_PIVOT_LEFT,
    pivotRight: FIB_PIVOT_RIGHT,
    minABPct: round(FIB_MIN_AB_PCT * 100, 2),
    minRetraceOfABPct: round(FIB_MIN_RETRACE_OF_AB * 100, 2),
    maxRetraceOfABPct: round(FIB_MAX_RETRACE_OF_AB * 100, 2),
    breakoutRule: "C形成後，任一已完成日K收盤價 > B，才算突破確認",
    invalidationRule: "尚未突破B前，任一已完成日K最低價 < A，該組A/B/C立即失效並重新尋找新的N字",
    cUpdateRule: "尚未突破B前，如後續形成更低的Swing Low，且仍滿足A < C < B及15%～85%回撤規則，C更新為新的較低Swing Low",
    completionRule: "突破B後，任一已完成日K最高價 >= 1.618延伸目標，該組N字標記completed並退出目前有效N字",
    postBreakFailureRule: "突破B後、尚未達1.618前，若任一已完成日K收盤價 < 0.764深度風控位，或日K最低價 < A，該組N字標記failed並退出目前有效N字",
    selectionRule: "completed或failed的N字不再當目前N字；目前有效N字的A之Swing確認日必須晚於最近一次completed/failed終止日"
  };

  const minimumRows = FIB_PIVOT_LEFT + FIB_PIVOT_RIGHT + 7;
  if (sourceRows.length < minimumRows) {
    return makeFibNotFormedResult("N字尚未形成：有效日K資料不足。", null, null, null, null, algorithm);
  }

  const pivots = normalizeSwingPivots(
    detectSwingPivots(sourceRows, FIB_PIVOT_LEFT, FIB_PIVOT_RIGHT)
  );

  const activePatterns = [];
  const completedPatterns = [];
  const failedPatterns = [];
  let latestInvalidated = null;

  for (let i = 0; i < pivots.length - 2; i++) {
    const A = pivots[i];
    const B = pivots[i + 1];
    const C = pivots[i + 2];

    if (A.type !== "low" || B.type !== "high" || C.type !== "low") continue;

    const AB = B.price - A.price;
    const abPct = A.price > 0 ? AB / A.price : 0;
    if (AB <= 0 || abPct < FIB_MIN_AB_PCT) continue;
    if (!(C.price > A.price && C.price < B.price)) continue;

    const retraceRatio = (B.price - C.price) / AB;
    if (retraceRatio < FIB_MIN_RETRACE_OF_AB || retraceRatio > FIB_MAX_RETRACE_OF_AB) continue;

    const lifecycle = evaluateFibonacciPatternLifecycle(
      { A, B, C, AB, abPct, retraceRatio },
      sourceRows,
      pivots
    );

    if (lifecycle.status === "invalidated") {
      if (!latestInvalidated || lifecycle.invalidatedDate > latestInvalidated.invalidatedDate) {
        latestInvalidated = lifecycle;
      }
      continue;
    }
    if (lifecycle.status === "completed") {
      completedPatterns.push(lifecycle);
      continue;
    }
    if (lifecycle.status === "failed") {
      failedPatterns.push(lifecycle);
      continue;
    }
    activePatterns.push(lifecycle);
  }

  completedPatterns.sort((x, y) => {
    const xDate = x.completedDate || x.C.date;
    const yDate = y.completedDate || y.C.date;
    const byDate = yDate.localeCompare(xDate);
    return byDate !== 0 ? byDate : y.C.date.localeCompare(x.C.date);
  });

  failedPatterns.sort((x, y) => {
    const xDate = x.failedDate || x.C.date;
    const yDate = y.failedDate || y.C.date;
    const byDate = yDate.localeCompare(xDate);
    return byDate !== 0 ? byDate : y.C.date.localeCompare(x.C.date);
  });

  const latestCompleted = completedPatterns[0] || null;
  const latestFailed = failedPatterns[0] || null;
  const terminalEvents = [];

  if (latestCompleted?.completedDate) {
    terminalEvents.push({ type: "completed", date: latestCompleted.completedDate, pattern: latestCompleted });
  }
  if (latestFailed?.failedDate) {
    terminalEvents.push({ type: "failed", date: latestFailed.failedDate, pattern: latestFailed });
  }
  terminalEvents.sort((a, b) => b.date.localeCompare(a.date));

  const latestTerminal = terminalEvents[0] || null;
  const afterDate = latestTerminal ? latestTerminal.date : null;
  const currentPatterns = afterDate
    ? activePatterns.filter(pattern => getPivotConfirmDate(pattern.A) > afterDate)
    : activePatterns;

  if (currentPatterns.length === 0) {
    const latestAB = findLatestActiveABPattern(pivots, sourceRows, afterDate);
    const relevantInvalidated = latestInvalidated && (!afterDate || latestInvalidated.invalidatedDate > afterDate)
      ? latestInvalidated
      : null;

    let message;
    if (latestAB) message = "N字尚未形成：目前只有新的有效 A → B，尚未出現符合規則的 C。";
    else if (relevantInvalidated) message = "N字尚未形成：最近一組 A → B → C 已失效，系統正在等待新的有效N字。";
    else if (latestTerminal?.type === "failed") message = "上一組已確認N字已觸發突破後失敗條件；目前尚無新的有效N字。";
    else if (latestTerminal?.type === "completed") message = "上一組N字已完成1.618目標；目前尚無新的有效N字。";
    else message = "N字尚未形成：尚未找到符合規則的有效 A → B。";

    return makeFibNotFormedResult(
      message,
      latestAB,
      relevantInvalidated,
      latestCompleted,
      latestFailed,
      algorithm
    );
  }

  currentPatterns.sort((x, y) => {
    const byC = y.C.date.localeCompare(x.C.date);
    if (byC !== 0) return byC;
    const byB = y.B.date.localeCompare(x.B.date);
    return byB !== 0 ? byB : y.A.date.localeCompare(x.A.date);
  });

  return buildFibPatternResult(
    currentPatterns[0],
    latestClose,
    latestCompleted,
    latestFailed,
    algorithm
  );
}

function evaluateFibonacciPatternLifecycle(candidate, sourceRows, pivots) {
  const A = candidate.A;
  const B = candidate.B;
  const AB = candidate.AB;
  let C = candidate.C;
  let retraceRatio = candidate.retraceRatio;
  const initialC = candidate.C;
  let cUpdateCount = 0;
  let breakoutRow = null;
  let target1618 = null;
  const stop764 = B.price - AB * 0.764;

  const pivotLowByDate = new Map(
    pivots
      .filter(pivot => pivot.type === "low" && pivot.date > initialC.date)
      .map(pivot => [pivot.date, pivot])
  );

  const rowsAfterInitialC = sourceRows.filter(row => row.date > initialC.date);

  for (const row of rowsAfterInitialC) {
    if (!breakoutRow) {
      if (row.low < A.price) {
        return {
          ...candidate, C, retraceRatio, initialC, cUpdateCount,
          status: "invalidated", confirmed: false,
          breakoutRow: null, completedRow: null, completedDate: null, completedHigh: null,
          failedRow: null, failedDate: null, failedClose: null, failedLow: null,
          stop764, target1618: null,
          invalidatedDate: row.date,
          invalidatedPrice: row.low,
          invalidatedReason: "C形成後、尚未突破B前價格跌破A，原A/B/C結構失效"
        };
      }

      const newPivotLow = pivotLowByDate.get(row.date);
      if (newPivotLow && newPivotLow.price < C.price) {
        const newRetraceRatio = (B.price - newPivotLow.price) / AB;

        if (newPivotLow.price <= A.price || newRetraceRatio > FIB_MAX_RETRACE_OF_AB) {
          return {
            ...candidate, C, retraceRatio, initialC, cUpdateCount,
            status: "invalidated", confirmed: false,
            breakoutRow: null, completedRow: null, completedDate: null, completedHigh: null,
            failedRow: null, failedDate: null, failedClose: null, failedLow: null,
            stop764, target1618: null,
            invalidatedDate: newPivotLow.date,
            invalidatedPrice: newPivotLow.price,
            invalidatedReason: newPivotLow.price <= A.price
              ? "新的Swing Low跌破或等於A，原A/B/C結構失效"
              : "新的Swing Low回撤超過允許上限，原A/B/C結構失效"
          };
        }

        if (newRetraceRatio >= FIB_MIN_RETRACE_OF_AB) {
          C = newPivotLow;
          retraceRatio = newRetraceRatio;
          cUpdateCount++;
        }
      }

      if (row.close > B.price) {
        breakoutRow = row;
        target1618 = C.price + AB * 1.618;
        if (row.high >= target1618) {
          return {
            ...candidate, C, retraceRatio, initialC, cUpdateCount,
            status: "completed", confirmed: true, breakoutRow,
            completedRow: row, completedDate: row.date, completedHigh: row.high,
            failedRow: null, failedDate: null, failedClose: null, failedLow: null,
            stop764, target1618,
            invalidatedDate: null, invalidatedPrice: null, invalidatedReason: null
          };
        }
      }
      continue;
    }

    if (row.high >= target1618) {
      return {
        ...candidate, C, retraceRatio, initialC, cUpdateCount,
        status: "completed", confirmed: true, breakoutRow,
        completedRow: row, completedDate: row.date, completedHigh: row.high,
        failedRow: null, failedDate: null, failedClose: null, failedLow: null,
        stop764, target1618,
        invalidatedDate: null, invalidatedPrice: null, invalidatedReason: null
      };
    }

    if (row.low < A.price) {
      return {
        ...candidate, C, retraceRatio, initialC, cUpdateCount,
        status: "failed", confirmed: false, breakoutRow,
        completedRow: null, completedDate: null, completedHigh: null,
        failedRow: row, failedDate: row.date, failedClose: row.close, failedLow: row.low,
        failureReason: "突破B後、尚未達1.618前，日K最低價跌破A，該組N字視為突破失敗",
        stop764, target1618,
        invalidatedDate: null, invalidatedPrice: null, invalidatedReason: null
      };
    }

    if (row.close < stop764) {
      return {
        ...candidate, C, retraceRatio, initialC, cUpdateCount,
        status: "failed", confirmed: false, breakoutRow,
        completedRow: null, completedDate: null, completedHigh: null,
        failedRow: row, failedDate: row.date, failedClose: row.close, failedLow: row.low,
        failureReason: "突破B後、尚未達1.618前，完成日K收盤跌破0.764深度風控位，該組N字視為突破失敗",
        stop764, target1618,
        invalidatedDate: null, invalidatedPrice: null, invalidatedReason: null
      };
    }
  }

  if (breakoutRow) {
    return {
      ...candidate, C, retraceRatio, initialC, cUpdateCount,
      status: "confirmed", confirmed: true, breakoutRow,
      completedRow: null, completedDate: null, completedHigh: null,
      failedRow: null, failedDate: null, failedClose: null, failedLow: null,
      stop764, target1618,
      invalidatedDate: null, invalidatedPrice: null, invalidatedReason: null
    };
  }

  return {
    ...candidate, C, retraceRatio, initialC, cUpdateCount,
    status: "forming", confirmed: false,
    breakoutRow: null, completedRow: null, completedDate: null, completedHigh: null,
    failedRow: null, failedDate: null, failedClose: null, failedLow: null,
    stop764, target1618: null,
    invalidatedDate: null, invalidatedPrice: null, invalidatedReason: null
  };
}

function findLatestActiveABPattern(pivots, sourceRows, afterDate = null) {
  let latestAB = null;

  for (let i = 0; i < pivots.length - 1; i++) {
    const A = pivots[i];
    const B = pivots[i + 1];
    if (A.type !== "low" || B.type !== "high") continue;
    if (afterDate && getPivotConfirmDate(A) <= afterDate) continue;

    const AB = B.price - A.price;
    const abPct = A.price > 0 ? AB / A.price : 0;
    if (AB <= 0 || abPct < FIB_MIN_AB_PCT) continue;

    const broken = sourceRows.some(row => row.date > B.date && row.low < A.price);
    if (broken) continue;

    latestAB = { A, B, AB, abPct };
  }

  return latestAB;
}

function buildFibPatternResult(pattern, latestClose, latestCompleted, latestFailed, algorithm) {
  const A = pattern.A;
  const B = pattern.B;
  const C = pattern.C;
  const AB = pattern.AB;
  const retraceRatio = pattern.retraceRatio;
  const breakoutRow = pattern.breakoutRow || null;
  const confirmed = pattern.status === "confirmed";

  const retracement = {
    "0.382": round(B.price - AB * 0.382, 2),
    "0.500": round(B.price - AB * 0.5, 2),
    "0.618": round(B.price - AB * 0.618, 2),
    "0.764": round(B.price - AB * 0.764, 2)
  };

  const extension = {
    "1.000": round(C.price + AB * 1.0, 2),
    "1.272": round(C.price + AB * 1.272, 2),
    "1.382": round(C.price + AB * 1.382, 2),
    "1.618": round(C.price + AB * 1.618, 2),
    "2.000": round(C.price + AB * 2.0, 2),
    "2.618": round(C.price + AB * 2.618, 2)
  };

  const support618 = retracement["0.618"];
  const stop764 = retracement["0.764"];
  const target1618 = extension["1.618"];
  const close = Number.isFinite(Number(latestClose)) ? Number(latestClose) : null;
  const distanceToSupport618Pct = close && close > 0 ? ((close - support618) / close) * 100 : null;
  const distanceToTarget1618Pct = close && close > 0 ? ((target1618 - close) / close) * 100 : null;
  const risk = close !== null ? close - stop764 : null;
  const potentialReward = close !== null ? target1618 - close : null;
  const riskRewardRatio = risk !== null && potentialReward !== null && risk > 0 && potentialReward > 0
    ? potentialReward / risk
    : null;

  return {
    status: confirmed ? "confirmed" : "forming",
    confirmed,
    message: confirmed
      ? "N字突破確認；1.618主要目標尚未完成。"
      : "N字形成中；延伸目標為預估／未確認。",
    A: round(A.price, 2),
    ADate: A.date,
    B: round(B.price, 2),
    BDate: B.date,
    C: round(C.price, 2),
    CDate: C.date,
    initialC: round(pattern.initialC.price, 2),
    initialCDate: pattern.initialC.date,
    cUpdateCount: pattern.cUpdateCount,
    AB: round(AB, 2),
    retraceDepthPct: round(retraceRatio * 100, 2),
    breakoutDate: breakoutRow ? breakoutRow.date : null,
    breakoutClose: breakoutRow ? round(breakoutRow.close, 2) : null,
    retracement,
    extension,
    support618,
    stop764,
    target1618,
    metrics: {
      distanceToSupport618Pct: round(distanceToSupport618Pct, 2),
      distanceToTarget1618Pct: round(distanceToTarget1618Pct, 2),
      risk: round(risk, 2),
      potentialReward: round(potentialReward, 2),
      riskRewardRatio: round(riskRewardRatio, 2),
      riskReward: riskRewardRatio !== null ? `1 : ${round(riskRewardRatio, 2).toFixed(2)}` : null
    },
    lastFailedFib: summarizeFailedFibPattern(latestFailed),
    lastCompletedFib: summarizeCompletedFibPattern(latestCompleted),
    algorithm
  };
}

function makeFibNotFormedResult(message, latestAB, latestInvalidated, latestCompleted, latestFailed, algorithm) {
  return {
    status: "not_formed",
    confirmed: false,
    message,
    A: latestAB ? round(latestAB.A.price, 2) : null,
    ADate: latestAB ? latestAB.A.date : null,
    B: latestAB ? round(latestAB.B.price, 2) : null,
    BDate: latestAB ? latestAB.B.date : null,
    C: null,
    CDate: null,
    AB: latestAB ? round(latestAB.AB, 2) : null,
    retracement: null,
    extension: null,
    support618: null,
    stop764: null,
    target1618: null,
    metrics: null,
    lastInvalidation: latestInvalidated ? {
      date: latestInvalidated.invalidatedDate,
      price: round(latestInvalidated.invalidatedPrice, 2),
      reason: latestInvalidated.invalidatedReason,
      A: round(latestInvalidated.A.price, 2),
      ADate: latestInvalidated.A.date,
      B: round(latestInvalidated.B.price, 2),
      BDate: latestInvalidated.B.date,
      C: round(latestInvalidated.C.price, 2),
      CDate: latestInvalidated.C.date
    } : null,
    lastFailedFib: summarizeFailedFibPattern(latestFailed),
    lastCompletedFib: summarizeCompletedFibPattern(latestCompleted),
    algorithm
  };
}

function summarizeFailedFibPattern(pattern) {
  if (!pattern) return null;
  const stop764 = pattern.stop764 ?? (pattern.B.price - pattern.AB * 0.764);
  const target1618 = pattern.target1618 ?? (pattern.C.price + pattern.AB * 1.618);
  return {
    status: "failed",
    message: "上一組已確認N字在達成1.618前觸發突破後失敗條件，已退出目前有效N字。",
    A: round(pattern.A.price, 2), ADate: pattern.A.date,
    B: round(pattern.B.price, 2), BDate: pattern.B.date,
    C: round(pattern.C.price, 2), CDate: pattern.C.date,
    AB: round(pattern.AB, 2),
    breakoutDate: pattern.breakoutRow ? pattern.breakoutRow.date : null,
    breakoutClose: pattern.breakoutRow ? round(pattern.breakoutRow.close, 2) : null,
    stop764: round(stop764, 2),
    target1618: round(target1618, 2),
    failedDate: pattern.failedDate || null,
    failedClose: round(pattern.failedClose, 2),
    failedLow: round(pattern.failedLow, 2),
    reason: pattern.failureReason || null
  };
}

function summarizeCompletedFibPattern(pattern) {
  if (!pattern) return null;
  const target1618 = pattern.target1618 ?? (pattern.C.price + pattern.AB * 1.618);
  return {
    status: "completed",
    message: "上一組N字已達1.618主要目標，已退出目前有效N字。",
    A: round(pattern.A.price, 2), ADate: pattern.A.date,
    B: round(pattern.B.price, 2), BDate: pattern.B.date,
    C: round(pattern.C.price, 2), CDate: pattern.C.date,
    AB: round(pattern.AB, 2),
    breakoutDate: pattern.breakoutRow ? pattern.breakoutRow.date : null,
    breakoutClose: pattern.breakoutRow ? round(pattern.breakoutRow.close, 2) : null,
    target1618: round(target1618, 2),
    completedDate: pattern.completedDate || null,
    completedHigh: round(pattern.completedHigh, 2)
  };
}

function detectSwingPivots(rows, left, right) {
  const pivots = [];

  for (let i = left; i < rows.length - right; i++) {
    const row = rows[i];
    const windowRows = rows.slice(i - left, i + right + 1);
    const minLow = Math.min(...windowRows.map(item => item.low));
    const maxHigh = Math.max(...windowRows.map(item => item.high));

    const isLow = row.low === minLow && row.low < rows[i - 1].low && row.low < rows[i + 1].low;
    const isHigh = row.high === maxHigh && row.high > rows[i - 1].high && row.high > rows[i + 1].high;

    if (isLow === isHigh) continue;

    if (isLow) {
      pivots.push({
        type: "low", price: row.low, date: row.date, index: i,
        confirmDate: rows[i + right]?.date || row.date
      });
    }

    if (isHigh) {
      pivots.push({
        type: "high", price: row.high, date: row.date, index: i,
        confirmDate: rows[i + right]?.date || row.date
      });
    }
  }

  return pivots.sort((a, b) => a.index - b.index);
}

function getPivotConfirmDate(pivot) {
  return pivot ? (pivot.confirmDate || pivot.date || null) : null;
}

function normalizeSwingPivots(pivots) {
  const result = [];
  for (const pivot of pivots) {
    const last = result[result.length - 1];
    if (!last) {
      result.push(pivot);
      continue;
    }
    if (last.type !== pivot.type) {
      result.push(pivot);
      continue;
    }

    const shouldReplace = pivot.type === "low"
      ? pivot.price < last.price
      : pivot.price > last.price;
    if (shouldReplace) result[result.length - 1] = pivot;
  }
  return result;
}

// ============================================================
// 通用日期／資料工具
// ============================================================
function getCompletedDailyRows(rows) {
  if (!Array.isArray(rows)) return [];

  const now = getTaipeiDateTimeParts();
  const cutoffMinutes = TAIWAN_COMPLETED_BAR_HOUR * 60 + TAIWAN_COMPLETED_BAR_MINUTE;
  const currentMinutes = now.hour * 60 + now.minute;

  const sorted = rows
    .filter(isValidDailyRow)
    .sort((a, b) => a.date.localeCompare(b.date));

  const byDate = new Map();
  for (const row of sorted) {
    if (row.date > now.date) continue;
    if (row.date === now.date && currentMinutes < cutoffMinutes) continue;
    byDate.set(row.date, row);
  }

  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function getTaipeiDateTimeParts() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());

  const get = type => parts.find(part => part.type === type)?.value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
    minute: Number(get("minute"))
  };
}

function getRecentMonthKeys(count) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit"
  }).formatToParts(new Date());

  const year = Number(parts.find(part => part.type === "year")?.value);
  const month = Number(parts.find(part => part.type === "month")?.value);
  const result = [];

  for (let i = count - 1; i >= 0; i--) {
    const date = new Date(Date.UTC(year, month - 1 - i, 1));
    result.push(`${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return result;
}

function isValidDailyRow(row) {
  return row &&
    typeof row.date === "string" &&
    Number.isFinite(row.open) &&
    Number.isFinite(row.high) &&
    Number.isFinite(row.low) &&
    Number.isFinite(row.close);
}

function parsePrice(value) {
  if (value === null || value === undefined) return null;
  const cleaned = String(value)
    .replace(/,/g, "")
    .replace(/[＋+]/g, "")
    .replace(/[－−]/g, "-")
    .trim();
  if (cleaned === "" || cleaned === "--" || cleaned === "---" || cleaned === "N/A") return null;
  return numberOrNull(cleaned);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function round(value, digits = 2) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const factor = 10 ** digits;
  return Math.round(number * factor) / factor;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}




// ============================================================
// V2.6.13｜TPEx last-good Cache API 容錯
// ============================================================
function normalizeMarketDateV2613(v) {
  const s = String(v ?? "").replace(/[^\d]/g, "").trim();
  if (/^\d{7}$/.test(s)) {
    const y = Number(s.slice(0, 3)) + 1911;
    return `${String(y).padStart(4, "0")}${s.slice(3)}`;
  }
  if (/^\d{8}$/.test(s)) return s;
  return null;
}


// ============================================================
// V2.6｜第二階段深度分析代理
// 前端每次最多送 20 檔；Safari 只需呼叫 Market Worker，
// Market Worker 再以 server-to-server 方式呼叫既有個股分析 Worker。
// ============================================================

function explainCloudflare1042V267(text = "") {
  const s = String(text || "");
  if (/error code:\s*1042/i.test(s) || /\b1042\b/.test(s)) {
    return "SERVICE_BINDING_ROUTE_ERROR｜Cloudflare 1042：目前 DeepScan 應走 FIB_API Service Binding，請檢查 Binding 是否已部署";
  }
  return null;
}

// ============================================================
// SHITOU-DAILY-BRIDGE-1 | 2026-10-13 | DAILY_ONLY 官方補K安全層
// 1. 市場行情以同交易日的完整 GitHub 快照為唯一補K來源。
// 2. 必須核對市場/股票代號/交易日/OHLC/成交量；不修改選股策略或歷史日K。
// 3. 僅在 Yahoo/MIS 最後日K落後快照時追加；資料不足/不符則一律不補。
// 4. 不信任使用者提供的任意 query/header OHLCV，杜絕外部偽造行情。
// ============================================================
let verifiedDailyBridgeCacheV1 = { until: 0, promise: null };

function officialBridgeISODateV1(compactDate) {
  const d = normalizeMarketDateV2613(compactDate);
  if (!d || !/^20\d{6}$/.test(d)) return null;
  const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

async function loadVerifiedDailyBridgeSnapshotV1(env) {
  // 45 秒記憶體暫存僅為減少批次間重抓；仍需經過嚴格快照驗證。
  if (verifiedDailyBridgeCacheV1.promise && Date.now() < verifiedDailyBridgeCacheV1.until) {
    return verifiedDailyBridgeCacheV1.promise;
  }
  const task = (async () => {
    const loaded = await fetchMarketSnapshotR13R4(env);
    const snap = loaded.snapshot;
    const day = officialBridgeISODateV1(snap?.tradeDate);
    const rows = Array.isArray(snap?.rows) ? snap.rows : [];
    const fail = status => ({ ready: false, status, tradeDate: day, rows: new Map() });
    if (!loaded.ok || snap?.marketCoverageReady !== true || Number(snap?.schemaVersion) < 1 || !day) {
      return fail('INVALID_SNAPSHOT');
    }
    if (snap.tradeDateIso && officialBridgeISODateV1(snap.tradeDateIso) !== day) {
      return fail('SNAPSHOT_DATE_MISMATCH');
    }
    const quoteByCode = new Map();
    let listed = 0, otc = 0;
    for (const r of rows) {
      const code = String(r?.code || '').trim();
      const market = String(r?.market || '').trim().toUpperCase();
      if (!/^[1-9]\d{3}$/.test(code) || !['TWSE', 'TPEX'].includes(market)) continue;
      if (officialBridgeISODateV1(r.quoteDate) !== day) return fail('ROW_DATE_MISMATCH');
      if (!hasValidOhlcV251(r)) return fail('ROW_OHLC_INVALID');
      const volume = Number(r.volume);
      if (!Number.isFinite(volume) || volume < 0) return fail('ROW_VOLUME_INVALID');
      if (quoteByCode.has(code)) return fail('DUPLICATE_STOCK_CODE');
      quoteByCode.set(code, {
        code, market, date: day,
        open: Number(r.open), high: Number(r.high), low: Number(r.low),
        close: Number(r.close), volume: Math.round(volume)
      });
      if (market === 'TWSE') listed++; else otc++;
    }
    if (listed < MARKET_SNAPSHOT_MIN_TWSE_ROWS_R13R4 || otc < MARKET_SNAPSHOT_MIN_TPEX_ROWS_R13R4) {
      return fail('SNAPSHOT_MARKETS_INCOMPLETE');
    }
    // 與現行 ALL_STOCKS 一致：來源聲明的市場日期必須一致。
    for (const key of ['twseQuotes', 'tpexQuotes']) {
      const declared = snap?.sourceMeta?.[key]?.finalDate;
      if (declared && officialBridgeISODateV1(declared) !== day) return fail('SOURCE_DATE_MISMATCH');
    }
    return { ready: true, status: 'VERIFIED', tradeDate: day, rows: quoteByCode, marketCalendar: snap.marketCalendar || null };
  })().catch(e => ({ready:false,status:`FETCH_FAILED:${String(e?.message || e).slice(0,100)}`, tradeDate:null,rows:new Map()}));
  verifiedDailyBridgeCacheV1 = { until: Date.now() + 45000, promise: task };
  return task;
}


// SHITOU-DAILY-BRIDGE-2 | ONLY DAILY_ONLY: check up to 60 recent market sessions.
// Use verified exchange historical OHLCV for interior gaps; never interpolate prices.
// Failure is explicit and excludes a stock from a verified ranking.
const DAILY_BRIDGE_V2_CHECK_SESSIONS = 60;
const DAILY_BRIDGE_V2_MAX_GAPS = 4; // bounded official requests; never silently pass larger gaps
const DAILY_BRIDGE_V2_TIMEOUT_MS = 10000;

function dailyBridgeNumericV2(value) {
  const s = String(value ?? '').replace(/,/g, '').replace(/[＋+]/g, '').replace(/[－−]/g, '-').trim();
  if (!s || s === '--' || s === '---' || s === 'N/A') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function dailyBridgeDateV2(value) {
  const s = String(value ?? '').trim();
  const m = s.match(/^(\d{2,4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
  if (!m) return null;
  let y = Number(m[1]);
  if (m[1].length <= 3) y += 1911;
  const iso = `${y}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[3])).padStart(2,'0')}`;
  return officialBridgeISODateV1(iso) || null;
}
function dailyBridgeRowV2(raw, market) {
  if (!Array.isArray(raw) || raw.length < 7) return null;
  const date = dailyBridgeDateV2(raw[0]);
  const open = dailyBridgeNumericV2(raw[3]);
  const high = dailyBridgeNumericV2(raw[4]);
  const low = dailyBridgeNumericV2(raw[5]);
  const close = dailyBridgeNumericV2(raw[6]);
  const qty = dailyBridgeNumericV2(raw[1]);
  const volume = qty === null ? null : (market === 'TPEX' ? Math.round(qty * 1000) : Math.round(qty));
  if (!date || ![open,high,low,close,volume].every(Number.isFinite) ||
    !(open > 0 && high > 0 && low > 0 && close > 0 && high >= low &&
      high >= open && high >= close && low <= open && low <= close && volume >= 0)) return null;
  return {date,open,high,low,close,volume};
}

function dailyBridgeMissingSessionsV2(series, lastOfficialDate, calendar) {
  const first = series[0]?.date;
  const result = [];
  const present = new Set(series.map(r=>r.date));
  // 60 market sessions back from the verified latest market close, not calendar days.
  let sessions = 0;
  let stamp = Date.parse(`${lastOfficialDate}T00:00:00Z`);
  let loops = 0;
  while (Number.isFinite(stamp) && sessions < DAILY_BRIDGE_V2_CHECK_SESSIONS && loops++ < 160) {
    const d = new Date(stamp);
    const date = d.toISOString().slice(0,10);
    if (date < first) break; // do not invent pre-IPO / pre-history bars
    const weekday = d.getUTCDay();
    if (weekday >= 1 && weekday <= 5 && !marketCalendarClosureR48(calendar,date.replace(/-/g,''))) {
      sessions++;
      if (!present.has(date)) result.push(date);
    }
    stamp -= 86400000;
  }
  return result.sort();
}

// SHITOU-DAILY-BRIDGE-2.1 | Only TPEx official history request fallback for HTTP 302/blocked routes.
// Keep TWSE original route and all DAILY_ONLY data validation, scoring, other profiles unchanged.
async function fetchOfficialHistoryForDailyBridgeV2(code, market, monthKey, signal) {
  const isTwse = market === 'TWSE';
  const primary = isTwse
    ? new URL('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY')
    : new URL('https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock');
  if (isTwse) {
    primary.searchParams.set('date', monthKey+'01');
    primary.searchParams.set('stockNo', code);
  } else {
    primary.searchParams.set('date', `${monthKey.slice(0,4)}/${monthKey.slice(4,6)}/01`);
    primary.searchParams.set('code', code);
  }
  primary.searchParams.set('response', 'json');
  const candidates = [{url: primary, name: isTwse ? 'TWSE_STOCK_DAY' : 'TPEX_TRADING_STOCK'}];
  if (!isTwse) {
    // Legacy TPEx monthly per-stock OHLCV endpoint. d uses ROC year/month.
    // A 302 from the modern route is never interpreted as a successful response.
    const legacy = new URL('https://www.tpex.org.tw/web/stock/aftertrading/daily_trading_info/st43_result.php');
    legacy.searchParams.set('d', `${Number(monthKey.slice(0,4))-1911}/${monthKey.slice(4,6)}`);
    legacy.searchParams.set('stkno', code);
    candidates.push({url: legacy, name: 'TPEX_ST43_LEGACY'});
  }
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(), DAILY_BRIDGE_V2_TIMEOUT_MS);
  const onAbort = ()=>controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener?.('abort', onAbort, {once:true});
  const errors=[];
  try {
    for (const candidate of candidates) {
      if (controller.signal.aborted) break;
      try {
        const res = await fetch(candidate.url.toString(), {
          headers:{Accept:'application/json,text/plain,*/*', ...(isTwse ? {} : {Referer:'https://www.tpex.org.tw/zh-tw/mainboard/trading/info/pricing.html'})},
          signal: controller.signal,
          cf:{cacheTtl:0},
          redirect:'manual'
        });
        if (!res.ok || (res.status>=300 && res.status<400)) {
          errors.push(`${candidate.name}:OFFICIAL_HTTP_${res.status}`);
          continue;
        }
        const body = await res.text();
        if (body.trim().startsWith('<')) {
          errors.push(`${candidate.name}:OFFICIAL_HTML_OR_GATEWAY_BLOCK`);
          continue;
        }
        let payload;
        try { payload = JSON.parse(body); }
        catch { errors.push(`${candidate.name}:OFFICIAL_JSON_INVALID`); continue; }
        const rawRows = isTwse ? payload?.data
          : (payload?.tables?.[0]?.data || payload?.aaData || payload?.data);
        if (!Array.isArray(rawRows) || rawRows.length===0) {
          errors.push(`${candidate.name}:OFFICIAL_MONTH_EMPTY`);
          continue;
        }
        const all = rawRows.map(r=>dailyBridgeRowV2(r,market)).filter(Boolean);
        if (!all.length) {
          errors.push(`${candidate.name}:OFFICIAL_ROWS_INVALID`);
          continue;
        }
        if (all.some(r=>r.date.replace(/-/g,'').slice(0,6)!==monthKey)) {
          errors.push(`${candidate.name}:OFFICIAL_MONTH_MISMATCH`);
          continue;
        }
        if (new Set(all.map(r=>r.date)).size !== all.length) {
          errors.push(`${candidate.name}:OFFICIAL_DUPLICATE_DATE`);
          continue;
        }
        return {ok:true,status:'OFFICIAL_MONTH_VERIFIED',rows:all,source:candidate.name};
      } catch(e) {
        errors.push(`${candidate.name}:${e?.name==='AbortError'?'OFFICIAL_TIMEOUT':`OFFICIAL_REQUEST_FAILED:${String(e?.message||e).slice(0,60)}`}`);
        if (controller.signal.aborted) break;
      }
    }
    if (controller.signal.aborted) errors.push('OFFICIAL_TIMEOUT_OR_CANCELLED');
    return {ok:false,status:errors.join('|')||'OFFICIAL_REQUEST_FAILED',rows:[]};
  } finally { clearTimeout(timer); signal?.removeEventListener?.('abort',onAbort); }
}
// SHITOU-DAILY-BRIDGE-2.2 | ONLY TPEx DAILY_ONLY archived-snapshot fallback.
// The existing GitHub Actions writes verified TWSE+TPEx per-session snapshots under
// data/market/archive/YYYY-MM-DD.json. Use this SAME configured source only if
// both direct official TPEx historical endpoints fail. No price interpolation.
const DAILY_BRIDGE_ARCHIVE_V22_TTL_MS = 120000;
const DAILY_BRIDGE_ARCHIVE_V22_FAIL_TTL_MS = 15000;
const DAILY_BRIDGE_ARCHIVE_V22_TIMEOUT_MS = 12000;
const DAILY_BRIDGE_ARCHIVE_V22_MAX_BYTES = 6000000;
const dailyBridgeArchiveV22Cache = new Map();
function dailyBridgeArchiveUrlV22(env,date) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date) || officialBridgeISODateV1(date)!==date) return null;
  let url;
  try {url = new URL(marketSnapshotUrlR13R4(env));} catch (_) {return null;}
  // Do not allow query-controlled URLs or arbitrary domains; only the existing
  // configured HTTPS GitHub Raw latest.json data source can supply archived rows.
  if (url.protocol!=='https:' || url.hostname!=='raw.githubusercontent.com' ||
      !url.pathname.endsWith('/data/market/latest.json')) return null;
  url.pathname=url.pathname.slice(0,-'latest.json'.length)+`archive/${date}.json`;
  url.search='';url.hash='';
  return url.toString();
}
async function loadOfficialDailyArchiveV22(date,env,signal) {
  const url=dailyBridgeArchiveUrlV22(env,date);
  if (!url) return {ok:false,status:'ARCHIVE_URL_NOT_CONFIGURED'};
  const now=Date.now(),cached=dailyBridgeArchiveV22Cache.get(url);
  if(cached && cached.until>now) return cached.promise;
  // Avoid retaining unbounded archive dates in long-lived isolates.
  for(const [key,v] of dailyBridgeArchiveV22Cache) if(v.until<=now)dailyBridgeArchiveV22Cache.delete(key);
  if(dailyBridgeArchiveV22Cache.size>16)dailyBridgeArchiveV22Cache.clear();
  const task=(async()=>{
    const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),DAILY_BRIDGE_ARCHIVE_V22_TIMEOUT_MS);
    const onAbort=()=>ctl.abort();
    if(signal?.aborted)ctl.abort();
    else signal?.addEventListener?.('abort',onAbort,{once:true});
    try {
      const res=await fetch(url,{method:'GET',signal:ctl.signal,redirect:'manual',headers:{Accept:'application/json'},cf:{cacheTtl:60,cacheEverything:true}});
      if(!res.ok || res.status>=300) return {ok:false,status:`ARCHIVE_HTTP_${res.status}`};
      const contentType=String(res.headers.get('content-type')||'');
      if(contentType && !/json|octet-stream|text\/plain/i.test(contentType))return {ok:false,status:'ARCHIVE_NON_JSON_CONTENT_TYPE'};
      const len=Number(res.headers.get('content-length')||0);
      if(len>DAILY_BRIDGE_ARCHIVE_V22_MAX_BYTES)return {ok:false,status:'ARCHIVE_TOO_LARGE'};
      const raw=await res.text();
      if(raw.length>DAILY_BRIDGE_ARCHIVE_V22_MAX_BYTES || raw.trim().startsWith('<')) return {ok:false,status:'ARCHIVE_HTML_OR_TOO_LARGE'};
      let doc;try{doc=JSON.parse(raw);}catch(_){return {ok:false,status:'ARCHIVE_INVALID_JSON'};}
      if(Number(doc?.schemaVersion)<1 || doc?.marketCoverageReady!==true ||
         officialBridgeISODateV1(doc?.tradeDate)!==date ||
         (doc?.tradeDateIso && officialBridgeISODateV1(doc.tradeDateIso)!==date)) return {ok:false,status:'ARCHIVE_INVALID_TRADE_DAY_OR_COVERAGE'};
      for(const key of ['twseQuotes','tpexQuotes']) {
        const meta=doc?.sourceMeta?.[key]?.finalDate;
        if(!meta || officialBridgeISODateV1(meta)!==date)return {ok:false,status:'ARCHIVE_SOURCE_DATE_MISMATCH'};
      }
      const rows=doc?.rows;
      if(!Array.isArray(rows))return {ok:false,status:'ARCHIVE_NO_ROWS'};
      const byCode=new Map();let twse=0,tpex=0;
      for(const rawRow of rows){
        const code=String(rawRow?.code||'').trim(), market=String(rawRow?.market||'').toUpperCase();
        if(!/^[1-9]\d{3}$/.test(code)||!['TWSE','TPEX'].includes(market))continue;
        if(byCode.has(code))return {ok:false,status:'ARCHIVE_DUPLICATE_CODE'};
        if(officialBridgeISODateV1(rawRow.quoteDate)!==date || !hasValidOhlcV251(rawRow)) return {ok:false,status:'ARCHIVE_BAD_ROW_DATE_OR_OHLC'};
        const vol=Number(rawRow.volume);
        if(!Number.isSafeInteger(vol) || vol<0)return {ok:false,status:'ARCHIVE_BAD_VOLUME'};
        byCode.set(code,{date,code,market,open:Number(rawRow.open),high:Number(rawRow.high),low:Number(rawRow.low),close:Number(rawRow.close),volume:vol});
        if(market==='TWSE')twse++;else tpex++;
      }
      if(twse<MARKET_SNAPSHOT_MIN_TWSE_ROWS_R13R4 || tpex<MARKET_SNAPSHOT_MIN_TPEX_ROWS_R13R4) return {ok:false,status:'ARCHIVE_MARKET_INCOMPLETE'};
      return {ok:true,rows:byCode,status:'VERIFIED_ARCHIVED_DAILY_SNAPSHOT'};
    }catch(e){return {ok:false,status:e?.name==='AbortError'?'ARCHIVE_TIMEOUT':`ARCHIVE_FETCH_FAILED:${String(e?.message||e).slice(0,80)}`};}
    finally{clearTimeout(timer);signal?.removeEventListener?.('abort',onAbort);}
  })();
  dailyBridgeArchiveV22Cache.set(url,{promise:task,until:now+DAILY_BRIDGE_ARCHIVE_V22_TTL_MS});
  task.then(result=>{const hit=dailyBridgeArchiveV22Cache.get(url);if(hit?.promise===task&&!result.ok)hit.until=Date.now()+DAILY_BRIDGE_ARCHIVE_V22_FAIL_TTL_MS;});
  return task;
}
async function recoverTpexMonthlyGapsFromArchivedSnapshotsV22(code,month,dates,env,signal){
  const recovered=[];
  for(const date of dates){
    if(date.slice(0,7).replace('-','')!==month)return {ok:false,status:'ARCHIVE_MONTH_MISMATCH'};
    const snapshot=await loadOfficialDailyArchiveV22(date,env,signal);
    if(!snapshot.ok)return {ok:false,status:`${date}:${snapshot.status}`};
    const row=snapshot.rows.get(code);
    if(!row || row.market!=='TPEX' || row.date!==date)return {ok:false,status:`${date}:ARCHIVE_STOCK_MISSING_OR_MARKET_MISMATCH`};
    recovered.push({date,open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume});
  }
  return {ok:true,rows:recovered,source:'GITHUB_VERIFIED_OFFICIAL_DAILY_ARCHIVE'};
}
async function applyVerifiedDailyBridgeImplementationR9(data, code, marketHint, bridge, signal, env) {
  const unchanged = (status, ok = true, additional = {}) => ({data,status,ok,...additional});
  if (!bridge?.ready) return unchanged(bridge?.status || 'NO_VERIFIED_SNAPSHOT',false);
  if (!data || String(data.stock||'')!==code || data.scanMode!=='DAILY_ONLY') return unchanged('UPSTREAM_CONTRACT_MISMATCH',false);
  const quote = bridge.rows.get(code);
  if (!quote) return unchanged('STOCK_NOT_IN_VERIFIED_SNAPSHOT',false);
  if (marketHint && quote.market !== String(marketHint).toUpperCase()) return unchanged('MARKET_HINT_MISMATCH',false);
  if (data.market && String(data.market).toUpperCase() !== quote.market) return unchanged('UPSTREAM_MARKET_MISMATCH',false);
  const series = Array.isArray(data.dailySeries)?data.dailySeries:[];
  if (series.length < 55) return unchanged('HISTORY_TOO_SHORT',false);
  let previousDate='';
  for(const row of series) {
    if (!row || officialBridgeISODateV1(row.date)!==row.date || (previousDate && row.date<=previousDate) ||
      ![row.open,row.high,row.low,row.close,row.volume].every(v=>Number.isFinite(Number(v))) ||
      !(Number(row.open)>0 && Number(row.high)>=Number(row.low) && Number(row.low)>0 && Number(row.close)>0 &&
        Number(row.high)>=Number(row.open) && Number(row.high)>=Number(row.close) &&
        Number(row.low)<=Number(row.open) && Number(row.low)<=Number(row.close) && Number(row.volume)>=0)) return unchanged('HISTORY_INVALID',false);
    previousDate=row.date;
  }
  const latest=series.at(-1).date;
  if (latest>quote.date) {
    // Only strip a verified non-session placeholder; never discard a newer real trading session.
    const after=series.filter(row=>row.date>quote.date);
    const placeholder=row=>{
      const d=new Date(row.date+'T00:00:00Z'),w=d.getUTCDay();
      return (w===0||w===6||marketCalendarClosureR48(bridge.marketCalendar,row.date.replace(/-/g,''))) &&
        Number(row.volume)===0 && Number(row.open)===Number(row.high) && Number(row.high)===Number(row.low) && Number(row.low)===Number(row.close);
    };
    if (!after.every(placeholder)) return unchanged('HISTORY_AHEAD_OF_OFFICIAL_SNAPSHOT',false);
    const retained=series.filter(row=>row.date<=quote.date),last=retained.at(-1);
    if(retained.length<55||last?.date!==quote.date)return unchanged('CLOSED_BAR_ANCHOR_MISSING',false);
    if(!['open','high','low','close'].every(k=>Math.abs(Number(last[k])-Number(quote[k]))<=Math.max(.02,Number(quote[k])*.0001)))return unchanged('CLOSED_BAR_OFFICIAL_OHLC_MISMATCH',false);
    const clean={...data,closeDate:quote.date,close:Number(last.close),dailySeries:retained,dailySeriesMeta:{...data.dailySeriesMeta,lastDate:quote.date,firstDate:retained[0].date,returnedBars:retained.length,closedSessionCleanup:{revision:'CLOSED-BAR.1',removedDates:after.map(row=>row.date),basis:'VERIFIED_EXCHANGE_CLOSURE_AND_ZERO_VOLUME_FLAT_PLACEHOLDER'}}};
    const checked=await applyVerifiedDailyBridgeImplementationR9(clean,code,marketHint,bridge,signal,env);
    return checked.ok?{...checked,status:'CLOSED_SESSION_PLACEHOLDER_REMOVED|'+checked.status}:checked;
  }
  if (data.closeDate && data.closeDate!==latest) return unchanged('UPSTREAM_CLOSE_DATE_MISMATCH',false);
  const missing = dailyBridgeMissingSessionsV2(series,quote.date,bridge.marketCalendar);
  if (!missing.length) return unchanged('ALREADY_CURRENT_OR_AHEAD');
  if (missing.length>DAILY_BRIDGE_V2_MAX_GAPS) return unchanged(`HISTORY_GAP_TOO_MANY:${missing.length}`,false,{missingDates:missing.slice(0,12)});

  const additions=[];
  const sources=[];
  const historic=missing.filter(d=>d!==quote.date);
  const months=[...new Set(historic.map(d=>d.slice(0,7).replace('-','')))];
  // 3 distinct months max is deliberately bounded and protects the free Workers quota.
  if (months.length>3) return unchanged('HISTORY_GAP_TOO_MANY_MONTHS',false,{missingDates:missing});
  const byDate=new Map();
  const sourceByMonth=new Map();
  for(const month of months) {
    let fetched=await fetchOfficialHistoryForDailyBridgeV2(code,quote.market,month,signal);
    // TPEx official origin can return HTTP 302 from BOTH historical endpoints
    // when called by Cloudflare. Fall back only to per-day archives written by
    // the SAME configured GitHub Actions official-source snapshot pipeline.
    if (!fetched.ok && quote.market==='TPEX') {
      const dates=historic.filter(d=>d.slice(0,7).replace('-','')===month);
      const archived=await recoverTpexMonthlyGapsFromArchivedSnapshotsV22(code,month,dates,env,signal);
      if(archived.ok) fetched=archived;
      else return unchanged(`HISTORY_GAP_SOURCE_UNAVAILABLE:${fetched.status}|GITHUB_ARCHIVE:${archived.status}`,false,{missingDates:missing});
    }
    if (!fetched.ok) return unchanged(`HISTORY_GAP_SOURCE_UNAVAILABLE:${fetched.status}`,false,{missingDates:missing});
    sourceByMonth.set(month, fetched.source || 'TWSE_TPEX_OFFICIAL_MONTH_HISTORY');
    for(const row of fetched.rows) byDate.set(row.date,row);
  }
  for(const date of missing) {
    const row=date===quote.date?quote:byDate.get(date);
    if (!row) return unchanged(`HISTORY_GAP_NOT_VERIFIED:${date}`,false,{missingDates:missing});
    additions.push({date:row.date,open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume});
    sources.push({date,source:date===quote.date?'VERIFIED_LATEST_SNAPSHOT':(sourceByMonth.get(date.slice(0,7).replace('-','')) || 'TWSE_TPEX_OFFICIAL_MONTH_HISTORY')});
  }
  const merged=[...series,...additions].sort((a,b)=>a.date.localeCompare(b.date));
  if(new Set(merged.map(r=>r.date)).size!==merged.length) return unchanged('HISTORY_GAP_DUPLICATE_AFTER_MERGE',false);
  const newest=merged.at(-1);
  if(!newest || newest.date!==quote.date) return unchanged('HISTORY_GAP_FINAL_DATE_MISMATCH',false);
  // The official latest snapshot is the only source of the current final close.
  if (Math.abs(newest.close-quote.close)>1e-8) return unchanged('HISTORY_GAP_LATEST_CLOSE_MISMATCH',false);
  const finalSeries=merged.slice(-160);
  const meta=data.dailySeriesMeta||{};
  const updatedMeta={...meta,firstDate:finalSeries[0].date,lastDate:quote.date,returnedBars:finalSeries.length,
    completedDailyRowsAvailable:Math.max(Number(meta.completedDailyRowsAvailable)||0,finalSeries.length),
    completeOhlcvRowsAvailable:Math.max(Number(meta.completeOhlcvRowsAvailable)||0,finalSeries.length),
    source:`${meta.source||'Yahoo/MIS'} + verified official historical gap recovery`,
    verifiedOfficialHistoryRepair:{applied:true,originalLastDate:latest,officialTradeDate:quote.date,stock:code,market:quote.market,inserted:sources}};
  return {ok:true,status:`HISTORY_GAP_REPAIRED:${missing.join(',')}`,
    data:{...data,closeDate:quote.date,close:quote.close,dailySeries:finalSeries,dailySeriesMeta:updatedMeta}};
}


// CONTRACT.1: validate, clean and seal once, after every bridge operation.
async function applyVerifiedDailyBridgeV2(data,code,marketHint,bridge,signal,env){
 const C=globalThis.ShitouWorkerDataContractV1,original=data;
 if(data?.dataContract&&!C.verify(data).ok)return {data,status:'UPSTREAM_DATA_CONTRACT_INVALID',ok:false};
 if(!bridge?.ready||!Array.isArray(data?.dailySeries))return applyVerifiedDailyBridgeImplementationR9(data,code,marketHint,bridge,signal,env);
 const kept=[],seen=new Map(),removed=[];
 for(const row of data.dailySeries){
  const date=officialBridgeISODateV1(row?.date);if(!date)return {data,status:'HISTORY_INVALID',ok:false};
  const w=new Date(date+'T00:00:00Z').getUTCDay();
  const closed=w===0||w===6||marketCalendarClosureR48(bridge.marketCalendar,date.replace(/-/g,''));
  if(closed&&Number(row.volume)===0&&['open','high','low'].every(k=>Number(row[k])===Number(row.close))){removed.push(date);continue;}
  if(closed)return {data,status:'NON_SESSION_REAL_BAR_CONFLICT',ok:false};
  if(seen.has(date)){if(C.fingerprint([row])!==C.fingerprint([seen.get(date)]))return {data,status:'HISTORY_CONFLICT_DUPLICATE_DATE',ok:false};continue;}
  seen.set(date,row);kept.push(row);
 }
 data=C.refresh(data,kept,removed.length?{closedSessionCleanup:{revision:'CONTRACT.1',removedDates:removed,basis:'VERIFIED_EXCHANGE_CLOSURE_AND_ZERO_VOLUME_FLAT_PLACEHOLDER'}}:{});
 if(removed.length){data.closeDate=kept.at(-1)?.date;data.close=kept.at(-1)?.close;}
 const result=await applyVerifiedDailyBridgeImplementationR9(data,code,marketHint,bridge,signal,env);
 if(!result.ok)return result;
 const quote=bridge.rows.get(code),out=result.data,last=out.dailySeries.at(-1);
 if(!quote||last?.date!==quote.date||!['open','high','low','close'].every(k=>Math.abs(Number(last[k])-Number(quote[k]))<=Math.max(.02,Number(quote[k])*.0001)))return {data:original,status:'SNAPSHOT_CONFLICT_OHLC',ok:false};
 if(!(last.volume>0&&quote.volume>0)||Math.abs(last.volume-quote.volume)/quote.volume>.2)return {data:original,status:'SNAPSHOT_CONFLICT_VOLUME',ok:false};
 const evidence=(out.dailySeriesMeta?.verifiedOfficialHistoryRepair?.inserted||[]).filter(e=>out.dailySeries.some(b=>b.date===e.date)).map(e=>{
  const adapter=e.source==='VERIFIED_LATEST_SNAPSHOT'||e.source==='GITHUB_VERIFIED_OFFICIAL_DAILY_ARCHIVE'?e.source:quote.market==='TWSE'?'TWSE_STOCK_DAY':'TPEX_DAILY_HISTORY';
  return {date:e.date,stock:code,market:quote.market,source:e.source,adapter,volumeUnit:'shares',rowFingerprint:C.fingerprint([out.dailySeries.find(b=>b.date===e.date)])};
 });
 // Legacy upstream versions may be bridged, but only an exact known serializer source
 // plus independent OHLCV checks can supply its missing unit evidence.
 let units=original.dataContract?.volumeUnitSource||original.dailySeriesMeta?.volumeUnitSource;
 if(!units?.length&&/^Yahoo Finance history(?: \+ (?:TWSE|TPEx|TPEX) MIS latest completed daily)? \(R4\.9\.3 DAILY_ONLY\)$/.test(original.dailySeriesMeta?.source||''))units=C.unitEvidence(['YAHOO_CHART',...(original.dailySeriesMeta.source.includes('MIS')?['TWSE_MIS']:[])]);
 if(!units?.length)return {data:original,status:'VOLUME_UNIT_EVIDENCE_MISSING',ok:false};
 return {...result,data:C.seal(out,{originalRows:original.originalDailySeries||original.dailySeries,evidence:[...units,...C.unitEvidence(evidence.map(e=>e.adapter))],officialRecoveryEvidence:evidence,snapshotVerified:true,predecessor:evidence.length?C.fingerprint(original.dailySeries):null})};
}

async function handleDeepScanProxyV265(request, corsHeaders, debugMode = false, env) {
  const url = new URL(request.url);
  const rawCodes = String(url.searchParams.get("codes") || "");
  const rawCodeList = rawCodes.split(",").map(x => x.trim());
  const rawMarketList = String(url.searchParams.get("markets") || "").split(",").map(x => x.trim().toUpperCase());
  const seenCodes = new Set();
  const codeEntries = [];
  for (let i = 0; i < rawCodeList.length && codeEntries.length < DEEP_SCAN_MAX_CODES_V26; i++) {
    const code = rawCodeList[i];
    if (!/^[1-9]\d{3}$/.test(code) || seenCodes.has(code)) continue;
    seenCodes.add(code);
    const rawMarket = rawMarketList[i] || "";
    const marketHint = rawMarket === "TPEX" ? "TPEx" : (rawMarket === "TWSE" ? "TWSE" : null);
    codeEntries.push({ code, marketHint });
  }
  const codes = codeEntries.map(x => x.code);
  const marketHints = new Map(codeEntries.map(x => [x.code, x.marketHint]));
  // R4.9：DAILY_ONLY 供強勢飆股全市場批次；CORE/FULL 維持既有主升/當沖/個股相容。
  const requestedProfile = String(url.searchParams.get("profile") || "FULL").trim().toUpperCase();
  const scanProfile = requestedProfile === "DAILY_ONLY" ? "DAILY_ONLY" : (requestedProfile === "MOMENTUM_LITE" ? "MOMENTUM_LITE" : (requestedProfile === "CORE" ? "CORE" : "FULL"));

  if (!codes.length) {
    return jsonResponseV25({
      version: VERSION,
      type: "MOMENTUM_DEEP_SCAN",
      error: "請提供 codes，例如 ?market=DEEP_SCAN&codes=2330,2454"
    }, 400, corsHeaders, 0);
  }

  const startedAt = Date.now();

  // SHITOU-DAILY-BRIDGE-1: DAILY_ONLY 以 GitHub 官方同日完整快照補 Yahoo/MIS 的最後一根缺漏日K。
  // 無法驗證快照時完全不補K，仍由前端健康檢查停止掃描。
  const dailyBridge = scanProfile === "DAILY_ONLY"
    ? await loadVerifiedDailyBridgeSnapshotV1(env)
    : null;

  // 先做一次相容層健檢。若連基準股票都無法取得，就不浪費 20 檔 downstream subrequests。
  const health = await ensureDeepScanCompatV265(false, env);
  if (!health.ok) {
    const results = codes.map(code => ({
      code,
      ok: false,
      error: `DEEP_COMPAT_FAIL｜個股Worker相容層未通過｜${health.summary}`,
      diagnostic: health
    }));
    return jsonResponseV25({
      version: VERSION,
      type: "MOMENTUM_DEEP_SCAN",
      source: `${VERSION}｜內部個股資料連線｜${scanProfile==="DAILY_ONLY"?"輕量完成日K":scanProfile==="MOMENTUM_LITE"?"主升日線輕量分析":scanProfile==="CORE"?"精簡掃描":"完整個股分析"}｜批次代理`,
      generatedAt: new Date().toISOString(),
      requested: codes.length,
      success: 0,
      failed: codes.length,
      successRate: 0,
      elapsedMs: Date.now() - startedAt,
      health,
      results
    }, 200, corsHeaders, 0);
  }

  const results = new Array(codes.length);
  let cursor = 0;
  async function workerLoop() {
    while (true) {
      const i = cursor++;
      if (i >= codes.length) break;
      const code = codes[i];
      try {
        const fetched = await fetchStockAnalysisViaProxyV265(
          code,
          health.mode,
          env,
          scanProfile,
          request.signal,
          marketHints.get(code) || null
        );
        const bridged = scanProfile === "DAILY_ONLY"
          ? await applyVerifiedDailyBridgeV2(fetched.data, code, marketHints.get(code) || null, dailyBridge, request.signal, env)
          : { data: fetched.data, status: "NOT_APPLICABLE", ok: true };
        results[i] = {
          code,
          ok: bridged.ok !== false,
          ...(bridged.ok === false ? {error: `DATA_HISTORY_GAP｜${bridged.status}`,dataUnavailable:!/SOURCE_UNAVAILABLE/.test(bridged.status),failureKind:/SOURCE_UNAVAILABLE/.test(bridged.status)?'SERVICE':'DATA',failureCode:/SOURCE_UNAVAILABLE/.test(bridged.status)?'SOURCE_UNAVAILABLE':/SNAPSHOT_CONFLICT/.test(bridged.status)?'SNAPSHOT_CONFLICT':/HISTORY_CONFLICT/.test(bridged.status)?'HISTORY_CONFLICT':/TOO_SHORT|TOO_MANY|NOT_VERIFIED/.test(bridged.status)?'INSUFFICIENT_HISTORY':'DATA_INVALID',retryable:false} : {}),
          recovered: fetched.recovered,
          compatMode: health.mode,
          ...(bridged.ok === false ? {} : {data: bridged.data}),
          ...(debugMode ? { diagnostic: { ...fetched.diagnostic, dailyBridge: bridged.status,
            ...(bridged.missingDates ? { missingDates: bridged.missingDates } : {}) } } : {})
        };
      } catch (e) {
        results[i] = {
          code,
          ok: false,
          error: e?.message || String(e),
          diagnostic: e?.diagnostic || null
        };
      }
    }
  }

  const activeConcurrency = scanProfile === "DAILY_ONLY"
    ? DEEP_SCAN_DAILY_ONLY_CONCURRENCY_R49
    : scanProfile === "MOMENTUM_LITE"
      ? DEEP_SCAN_MOMENTUM_LITE_CONCURRENCY_R493
      : DEEP_SCAN_CONCURRENCY_V26;
  await Promise.all(Array.from({ length: Math.min(activeConcurrency, codes.length) }, workerLoop));
  const success = results.filter(x => x?.ok).length;
  const failed = results.length - success;

  return jsonResponseV25({
    version: VERSION,
    type: "MOMENTUM_DEEP_SCAN",
    source: `${VERSION}｜內部個股資料連線｜${scanProfile==="DAILY_ONLY"?"輕量完成日K":scanProfile==="MOMENTUM_LITE"?"主升日線輕量分析":scanProfile==="CORE"?"精簡掃描":"完整個股分析"}｜批次代理`,
    generatedAt: new Date().toISOString(),
    requested: codes.length,
    success,
    failed,
    successRate: codes.length ? success / codes.length : 0,
    elapsedMs: Date.now() - startedAt,
    health,
    results,
    ...(debugMode ? { dailyBridge: dailyBridge ? { ready: dailyBridge.ready, tradeDate: dailyBridge.tradeDate || null, status: dailyBridge.status, rowCount: dailyBridge.rows?.size || 0 } : null } : {}),
    ...(debugMode ? { config: {
      concurrency: activeConcurrency,
      retries: DEEP_SCAN_RETRIES_V26,
      timeoutMs: scanProfile === "DAILY_ONLY" ? DEEP_SCAN_DAILY_ONLY_TIMEOUT_MS_R49 : (scanProfile === "MOMENTUM_LITE" ? DEEP_SCAN_MOMENTUM_LITE_TIMEOUT_MS_R493 : DEEP_SCAN_TIMEOUT_MS_V26),
      compatMode: health.mode,
      scanLite: scanProfile === "CORE",
      dailyOnly: scanProfile === "DAILY_ONLY",
      momentumLite: scanProfile === "MOMENTUM_LITE",
      scanProfile
    } } : {})
  }, 200, corsHeaders, 0);
}

async function handleDeepHealthV265(request, corsHeaders, debugMode = true, env) {
  // force=1 可強制重新偵測，不使用 isolate 暫存
  const url = new URL(request.url);
  if (url.searchParams.get("force") === "1") {
    deepScanCompatStateV265 = { mode: null, checkedAt: 0, diagnostic: null };
  }
  const startedAt = Date.now();
  const health = await ensureDeepScanCompatV265(true, env);
  return jsonResponseV25({
    version: VERSION,
    type: "MOMENTUM_DEEP_HEALTH",
    generatedAt: new Date().toISOString(),
    ok: health.ok,
    elapsedMs: Date.now() - startedAt,
    health
  }, 200, corsHeaders, 0);
}

async function ensureDeepScanCompatV265(forceVerbose = false, env) {
  // V2.6.10：
  // Service Binding 已經由 Cloudflare Bindings 保證目標 Worker。
  // 不再用 2330 連續測 stock / stock-browser / code-browser / symbol-browser。
  // 舊四模式健康檢查每次最多 22 秒，失敗時會先卡約 88 秒，
  // 而且會在真正要求的股票（例如 6584）執行前就把 DeepScan 擋掉。
  if (!env?.FIB_API || typeof env.FIB_API.fetch !== "function") {
    return {
      ok: false,
      mode: null,
      cached: false,
      summary: "SERVICE_BINDING_MISSING｜找不到 FIB_API Service Binding",
      diagnostic: forceVerbose ? {
        binding: "FIB_API",
        available: false,
        strategy: "service-binding-direct-stock"
      } : undefined
    };
  }

  return {
    ok: true,
    mode: "stock",
    cached: false,
    summary: "FIB_API Service Binding 已連接｜DAILY_ONLY只取完成日K；MOMENTUM_LITE只跑日線Fib/量價/structure；CORE使用SCAN_LITE；FULL使用完整個股模式",
    diagnostic: forceVerbose ? {
      binding: "FIB_API",
      available: true,
      mode: "stock",
      strategy: "service-binding-profile-aware",
      note: "已停用舊版2330四模式相容性Probe；DAILY_ONLY走完成日K；MOMENTUM_LITE走日線主升輕量分析；CORE走SCAN_LITE；FULL走完整個股模式。"
    } : undefined
  };
}
function compatModeSpecV265(modeKey) {
  switch (modeKey) {
    case "stock-browser": return { key: modeKey, param: "stock", browserLike: true };
    case "code-browser": return { key: modeKey, param: "code", browserLike: true };
    case "symbol-browser": return { key: modeKey, param: "symbol", browserLike: true };
    default: return { key: "stock", param: "stock", browserLike: false };
  }
}


async function fetchStockAnalysisViaProxyV265(code, modeKey, env, scanProfile = "FULL", externalSignal = null, marketHint = null) {
  let lastErr = null;
  const mode = compatModeSpecV265(modeKey);
  const diagnostics = [];

  for (let attempt = 1; attempt <= DEEP_SCAN_RETRIES_V26; attempt++) {
    const controller = new AbortController();
    const profileTimeoutMs = scanProfile === "DAILY_ONLY" ? DEEP_SCAN_DAILY_ONLY_TIMEOUT_MS_R49 : (scanProfile === "MOMENTUM_LITE" ? DEEP_SCAN_MOMENTUM_LITE_TIMEOUT_MS_R493 : DEEP_SCAN_TIMEOUT_MS_V26);
    const timer = setTimeout(() => controller.abort(), profileTimeoutMs);
    const abortFromExternal = () => controller.abort(externalSignal?.reason);
    if (externalSignal?.aborted) abortFromExternal();
    else externalSignal?.addEventListener?.("abort", abortFromExternal, { once: true });
    const u = new URL(STOCK_ANALYSIS_API_V26 + "/");
    u.searchParams.set(mode.param, code);
    if (scanProfile === "DAILY_ONLY") {
      u.searchParams.set("mode", "DAILY_ONLY");
      if (marketHint) u.searchParams.set("marketHint", marketHint === "TPEx" ? "TPEX" : "TWSE");
    } else if (scanProfile === "MOMENTUM_LITE") {
      u.searchParams.set("mode", "MOMENTUM_LITE");
      if (marketHint) u.searchParams.set("marketHint", marketHint === "TPEx" ? "TPEX" : "TWSE");
    } else if (scanProfile === "CORE") {
      u.searchParams.set("mode", "SCAN_LITE");
      u.searchParams.set("profile", "CORE");
    }

    const headers = { Accept: "application/json" };
    if (mode.browserLike) {
      headers["User-Agent"] = "Mozilla/5.0";
      headers["Referer"] = "https://vip-6-search-delay.liu060703.workers.dev/";
      headers["Origin"] = "https://vip-6-search-delay.liu060703.workers.dev";
    }

    try {
      if (!env?.FIB_API || typeof env.FIB_API.fetch !== "function") {
        const err = new Error("SERVICE_BINDING_MISSING｜找不到 FIB_API Service Binding");
        err.diagnostic = { code, mode: mode.key, attempts: diagnostics };
        throw err;
      }

      const res = await env.FIB_API.fetch(u.toString(), {
        method: "GET",
        headers,
        redirect: "manual",
        signal: controller.signal
      });
      const text = await res.text();
      const contentType = res.headers.get("content-type") || "";
      const preview = text.slice(0, DEEP_SCAN_DIAGNOSTIC_PREVIEW_V265);

      const d = {
        attempt,
        mode: mode.key,
        requestUrl: u.toString(),
        httpStatus: res.status,
        redirected: res.status >= 300 && res.status < 400,
        location: res.headers.get("location") || null,
        contentType,
        preview,
        scanProfile,
        marketHint
      };
      diagnostics.push(d);

      if (!res.ok) {
        const flagHint = explainCloudflare1042V267(preview);
        const err = new Error(flagHint ? `${flagHint}｜${code}` : `DEEP_UPSTREAM_HTTP｜${code}｜HTTP ${res.status}｜${preview}`);
        err.diagnostic = { code, mode: mode.key, attempts: diagnostics };
        // 400/404 是確定性錯誤，不做無意義重試；429/5xx/timeout 才重試。
        if ([400, 404].includes(res.status)) throw err;
        throw err;
      }

      let data;
      try { data = JSON.parse(text); }
      catch {
        const err = new Error(`DEEP_UPSTREAM_FORMAT｜${code}｜JSON parse failed｜${preview}`);
        err.diagnostic = { code, mode: mode.key, attempts: diagnostics };
        throw err;
      }

      if (!data || typeof data !== "object") {
        const err = new Error(`DEEP_UPSTREAM_EMPTY｜${code}｜empty stock analysis payload`);
        err.diagnostic = { code, mode: mode.key, attempts: diagnostics };
        throw err;
      }
      if (data.error || data.errors) {
        const msg = data.error || data.message || JSON.stringify(data.errors).slice(0, 180);
        const err = new Error(`DEEP_UPSTREAM_DATA｜${code}｜${msg}`);
        err.diagnostic = { code, mode: mode.key, attempts: diagnostics, payloadKeys: Object.keys(data).slice(0, 20) };
        throw err;
      }

      return {
        data,
        recovered: attempt > 1,
        diagnostic: { code, mode: mode.key, attempts: diagnostics, payloadKeys: Object.keys(data).slice(0, 20) }
      };
    } catch (e) {
      lastErr = e;
      const msg = String(e?.message || e);
      const deterministic = /HTTP (400|404)|DEEP_UPSTREAM_DATA/.test(msg);
      const cancelledByClient = externalSignal?.aborted === true;
      if (!deterministic && !cancelledByClient && attempt < DEEP_SCAN_RETRIES_V26) {
        await sleepV26(350 * attempt + Math.floor(Math.random() * 250));
      } else {
        break;
      }
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener?.("abort", abortFromExternal);
    }
  }

  if (lastErr && !lastErr.diagnostic) {
    lastErr.diagnostic = { code, mode: mode.key, attempts: diagnostics };
  }
  throw lastErr || new Error("stock analysis failed");
}

function sleepV26(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
export {applyVerifiedDailyBridgeV2,dailyBridgeMissingSessionsV2,dailyBridgeRowV2,fetchStockAnalysisViaProxyV265};

// Build-time official-source recovery reuses the Worker parsers and calculations.
export {fetchTaiexHistoryOfficial,fetchTaiexMarketVolumeOfficial,getCompletedDailyRows,buildTaiexDailySeries,buildTaiexDailySeriesMeta};
