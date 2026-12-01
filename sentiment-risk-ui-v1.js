/* 台股多空情緒與波動率風險監控儀表板 (Quant Risk Desk) — 動態串接每日真實大盤、法人籌碼與市場廣度 */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const LIVE_TAIEX_API = 'https://vip-6-market-api.liu060703.workers.dev/?market=TAIEX';
  const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

  let currentState = {
    dateIso: '2026-11-30',
    dateLabel: '資料載入中…',
    score: 50,
    prevScore: 50,
    taiex: 41119.55,
    taiexChangeVal: 0,
    taiexChangePct: 0,
    taiexChange: '載入中…',
    ma20: 40671.0,
    turnoverText: '—',
    volMaText: '— / —',
    vix: 25.0,
    prevVix: 25.0,
    vixChangeText: '—',
    vixIsDown: true,
    advCount: 0,
    decCount: 0,
    flatCount: 0,
    breadthPct: 50.0,
    medianPct: 0,
    spotTotalYi: 0,
    foreignYi: 0,
    trustYi: 0,
    dealerYi: 0,
    sum5dYi: 0,
    bias: 0,
    isLiveFallback: false,
  };

  let chartSeries = [];
  let hoverIdx = -1;
  let mounted = false;

  const $ = (id) => doc.getElementById(id);

  function fmtDateSlash(iso) {
    return String(iso || '').replace(/-/g, '/');
  }

  function fmtDateWithWeekday(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return String(iso || '—');
    const d = new Date(`${iso}T00:00:00Z`);
    const wd = Number.isFinite(d.getTime()) ? WEEKDAYS[d.getUTCDay()] : '';
    return `${fmtDateSlash(iso)}${wd ? `（${wd}）` : ''}台股收盤最新實戰數據`;
  }

  function fmtSigned(v, digits = 2, suffix = '') {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const sign = n > 0 ? '+' : '';
    return `${sign}${n.toFixed(digits)}${suffix}`;
  }

  function computeSentimentScore({ vix, breadthPct, spotTotalYi, bias }) {
    // 1) 年化波動率 (HV20) 分數：低波動偏多，高波動偏恐懼 (12~65%)
    const vixScore = Math.max(0, Math.min(100, ((65 - vix) / (65 - 12)) * 100));
    // 2) 市場廣度分數：上漲家數占比 (15%~85%)
    const breadthScore = Math.max(0, Math.min(100, ((breadthPct - 15) / (85 - 15)) * 100));
    // 3) 三大法人現貨買賣超 (-600億 ~ +600億)
    const chipScore = Math.max(0, Math.min(100, ((spotTotalYi + 600) / 1200) * 100));
    // 4) 月線乖離率 (-12% ~ +12%)
    const biasScore = Math.max(0, Math.min(100, ((bias + 12) / 24) * 100));

    const weighted = Math.round(vixScore * 0.30 + breadthScore * 0.25 + chipScore * 0.25 + biasScore * 0.20);
    return Math.max(0, Math.min(100, weighted));
  }

  function computeAnnualizedVol(bars, endIdx, lookback = 20) {
    const start = Math.max(1, endIdx - lookback + 1);
    const rets = [];
    for (let i = start; i <= endIdx; i++) {
      const prev = Number(bars[i - 1]?.close);
      const curr = Number(bars[i]?.close);
      if (prev > 0 && curr > 0) {
        rets.push(Math.log(curr / prev));
      }
    }
    if (rets.length < 5) return 22.0;
    const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
    const variance = rets.reduce((s, x) => s + Math.pow(x - mean, 2), 0) / Math.max(1, rets.length - 1);
    return Math.sqrt(variance) * Math.sqrt(252) * 100;
  }

  function buildSeriesFromTaiex(bars) {
    if (!Array.isArray(bars) || bars.length < 22) return [];
    const valid = bars
      .filter((b) => b && b.date && Number(b.close) > 0)
      .map((b) => ({
        date: String(b.date),
        close: Number(b.close),
        high: Number(b.high || b.close),
        low: Number(b.low || b.close),
        volume: Number(b.volume || 0),
      }));
    if (valid.length < 22) return [];

    const count = Math.min(32, valid.length);
    const startIdx = valid.length - count;
    const rawPts = [];

    for (let i = startIdx; i < valid.length; i++) {
      const maStart = Math.max(0, i - 19);
      const maSlice = valid.slice(maStart, i + 1);
      const ma20 = maSlice.reduce((s, x) => s + x.close, 0) / maSlice.length;
      const hv20 = computeAnnualizedVol(valid, i, 20);
      rawPts.push({
        date: fmtDateSlash(valid[i].date),
        isoDate: valid[i].date,
        price: valid[i].close,
        ma20: Number(ma20.toFixed(2)),
        vix: Number(hv20.toFixed(2)),
      });
    }

    // 找出區間波動高點與最後一日站回/跌破月線標記
    let peakVixIdx = -1;
    let peakVixVal = -Infinity;
    for (let i = 0; i < rawPts.length; i++) {
      if (rawPts[i].vix > peakVixVal) {
        peakVixVal = rawPts[i].vix;
        peakVixIdx = i;
      }
    }

    return rawPts.map((pt, idx) => {
      const win = rawPts.slice(Math.max(0, idx - 14), idx + 1);
      const vixMa = win.reduce((s, d) => s + d.vix, 0) / win.length;
      const variance = win.reduce((s, d) => s + Math.pow(d.vix - vixMa, 2), 0) / win.length;
      const std = Math.sqrt(variance);
      let signal = null;
      if (idx === peakVixIdx && idx < rawPts.length - 1 && peakVixVal >= 22) {
        signal = 'vix_peak';
      } else if (idx === rawPts.length - 1) {
        signal = pt.price >= pt.ma20 ? 'reclaim_ma' : 'below_ma';
      }
      return {
        ...pt,
        signal,
        vixMa: Number(vixMa.toFixed(2)),
        vixUpper: Number((vixMa + 1.85 * std).toFixed(2)),
        vixLower: Number(Math.max(5, vixMa - 1.85 * std).toFixed(2)),
      };
    });
  }

  function buildTemplate() {
    return `
      <header class="sr-header">
        <div class="sr-brand-row">
          <div class="sr-brand-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M7 12l3-3 3 3 4-4M8 21l4-4 4 4M3 4h18M4 4h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V4z" />
            </svg>
          </div>
          <div class="sr-brand-meta">
            <div class="sr-title-row">
              <h2 class="sr-title">台股多空情緒與波動率風險監控儀表板</h2>
              <span class="sr-badge-quant">QUANT RISK DESK</span>
            </div>
            <div class="sr-subtitle-row">
              <span class="sr-live-dot-wrap"><span class="sr-live-dot"></span><span id="sr-date-label">資料基準日：載入最新盤後數據中…</span></span>
              <span class="sr-sep">|</span>
              <span class="sr-en-sub">Taiwan Stock Fear &amp; Greed &amp; Volatility Risk Dashboard</span>
            </div>
          </div>
        </div>
      </header>

      <section class="sr-top-grid">
        <article class="sr-card sr-card-highlight sr-gauge-panel">
          <div class="sr-card-head">
            <div>
              <h3 class="sr-card-title">台股多空情緒綜合指數 <span class="sr-muted-inline">(0–100 分)</span></h3>
              <p class="sr-card-desc">整合大盤波動率 (HV20)、全市場漲跌廣度、三大法人現貨與月線動能</p>
            </div>
            <span id="sr-sentiment-badge" class="sr-pill is-amber">計算中…</span>
          </div>

          <div class="sr-gauge-wrap">
            <svg viewBox="0 0 320 182" class="sr-gauge-svg" aria-label="台股多空情緒半圓儀表板">
              <defs>
                <linearGradient id="srFearGreedGradient" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stop-color="#f43f5e" />
                  <stop offset="24%" stop-color="#fb7185" />
                  <stop offset="35%" stop-color="#f59e0b" />
                  <stop offset="50%" stop-color="#64748b" />
                  <stop offset="68%" stop-color="#10b981" />
                  <stop offset="85%" stop-color="#eab308" />
                  <stop offset="100%" stop-color="#fde047" />
                </linearGradient>
              </defs>
              <path d="M 35 150 A 125 125 0 0 1 285 150" fill="none" stroke="#1e293b" stroke-width="24" stroke-linecap="round" />
              <path d="M 35 150 A 125 125 0 0 1 285 150" fill="none" stroke="url(#srFearGreedGradient)" stroke-width="24" stroke-linecap="round" />
              <circle cx="66" cy="64" r="2.2" fill="#0B1120" opacity="0.7" />
              <circle cx="141" cy="26" r="2.2" fill="#0B1120" opacity="0.7" />
              <circle cx="179" cy="26" r="2.2" fill="#0B1120" opacity="0.7" />
              <circle cx="254" cy="64" r="2.2" fill="#0B1120" opacity="0.7" />
              <text x="26" y="172" fill="#fb7185" font-size="10.5" font-weight="700" text-anchor="middle">0 極度恐懼</text>
              <text x="160" y="14" fill="#94a3b8" font-size="10.5" font-weight="600" text-anchor="middle">50 中性</text>
              <text x="294" y="172" fill="#fde047" font-size="10.5" font-weight="700" text-anchor="middle">100 極度貪婪</text>
              <g id="sr-gauge-needle" transform="rotate(0, 160, 150)" style="transition: transform 0.55s cubic-bezier(0.34, 1.56, 0.64, 1);">
                <polygon points="155,150 160,42 165,150" fill="#f8fafc" />
                <circle cx="160" cy="150" r="10" fill="#0B1120" stroke="#fbbf24" stroke-width="3.5" />
              </g>
            </svg>
            <div class="sr-score-readout">
              <div class="sr-score-line">
                <span id="sr-sentiment-score" class="sr-score-num">--</span>
                <span class="sr-score-unit">/ 100 分</span>
                <span id="sr-sentiment-delta-pill" class="sr-delta-pill is-emerald">同步中…</span>
              </div>
              <p id="sr-sentiment-subtext" class="sr-score-subtext">正在整合最新台股盤後數據…</p>
            </div>
          </div>

          <div class="sr-legend-grid">
            <div class="sr-legend-cell is-rose">0–24<br/>極度恐懼</div>
            <div class="sr-legend-cell is-amber">25–44<br/>恐懼警戒</div>
            <div class="sr-legend-cell is-slate">45–55<br/>中性灰藍</div>
            <div class="sr-legend-cell is-emerald">56–74<br/>貪婪多頭</div>
            <div class="sr-legend-cell is-gold">75–100<br/>極度貪婪</div>
          </div>
        </article>

        <div class="sr-kpi-grid">
          <article class="sr-card sr-kpi-card">
            <div>
              <div class="sr-kpi-top">
                <span class="sr-kpi-label">KPI 01 · 加權指數 (TAIEX)</span>
                <span id="sr-taiex-ma-badge" class="sr-mini-pill is-rose">—</span>
              </div>
              <div class="sr-kpi-val-row">
                <span id="sr-taiex-price" class="sr-kpi-val">—</span>
                <span id="sr-taiex-change" class="sr-kpi-chg is-rose">—</span>
              </div>
            </div>
            <div class="sr-kpi-foot">
              <div class="sr-kv"><span>成交金額 / 20MA 月線</span><strong id="sr-taiex-vol-ma">—</strong></div>
              <div class="sr-kv"><span>月線乖離率 (Bias)</span><strong id="sr-taiex-bias-display" class="sr-txt-amber">—</strong></div>
            </div>
          </article>

          <article class="sr-card sr-kpi-card">
            <div>
              <div class="sr-kpi-top">
                <span class="sr-kpi-label">KPI 02 · 大盤波動率 (20日年化 HV20)</span>
                <span id="sr-vix-status-tag" class="sr-mini-pill is-amber">—</span>
              </div>
              <div class="sr-kpi-val-row">
                <span id="sr-vix-display" class="sr-kpi-val">—</span>
                <span id="sr-vix-change" class="sr-kpi-chg is-emerald">—</span>
              </div>
            </div>
            <div class="sr-kpi-foot">
              <div class="sr-kv"><span>單日預期震盪 (÷√252)</span><strong id="sr-implied-daily" class="sr-txt-amber">—</strong></div>
              <div class="sr-kv"><span>30日預期震盪 (×√30/252)</span><strong id="sr-implied-monthly" class="sr-txt-sky">—</strong></div>
            </div>
          </article>

          <article class="sr-card sr-kpi-card">
            <div>
              <div class="sr-kpi-top">
                <span class="sr-kpi-label">KPI 03 · 全市場漲跌廣度</span>
                <span id="sr-breadth-badge" class="sr-mini-pill is-emerald">—</span>
              </div>
              <div class="sr-kpi-val-row">
                <span id="sr-breadth-display" class="sr-kpi-val">—</span>
                <span id="sr-breadth-median" class="sr-kpi-chg is-emerald">—</span>
              </div>
            </div>
            <div class="sr-kpi-foot">
              <div class="sr-kv"><span>上漲 / 下跌家數</span><strong id="sr-breadth-counts">—</strong></div>
              <div class="sr-kv"><span>平盤 / 廣度水位</span><span id="sr-breadth-sub" class="sr-muted-mono">—</span></div>
            </div>
          </article>

          <article class="sr-card sr-kpi-card">
            <div>
              <div class="sr-kpi-top">
                <span class="sr-kpi-label">KPI 04 · 三大法人現貨動向</span>
                <span id="sr-futures-badge" class="sr-mini-pill is-amber">—</span>
              </div>
              <div class="sr-kpi-val-row">
                <span id="sr-spot-total" class="sr-kpi-val is-rose">—</span>
                <span id="sr-spot-5d" class="sr-muted-mono">—</span>
              </div>
            </div>
            <div class="sr-kpi-foot">
              <div class="sr-kv"><span>外資 / 投信現貨</span><strong id="sr-spot-ft">—</strong></div>
              <div class="sr-kv"><span>自營商 / 籌碼基準日</span><strong id="sr-spot-dealer">—</strong></div>
            </div>
          </article>
        </div>
      </section>

      <section class="sr-card sr-chart-panel">
        <div class="sr-chart-head">
          <div>
            <h3 id="sr-chart-title" class="sr-card-title">加權指數與波動率 (HV20) 波段同步對照圖</h3>
            <p id="sr-chart-desc" class="sr-card-desc">正在載入最新 30 個交易日波段軌跡…</p>
          </div>
          <div class="sr-chart-toggles">
            <label class="sr-toggle-pill"><input type="checkbox" id="sr-toggle-bb" checked /><span>波動率布林通道 (MA ±1.85SD)</span></label>
            <label class="sr-toggle-pill"><input type="checkbox" id="sr-toggle-zones" checked /><span>水平警戒線 (15/20/30)</span></label>
            <label class="sr-toggle-pill"><input type="checkbox" id="sr-toggle-signals" checked /><span>關鍵轉折訊號標記</span></label>
          </div>
        </div>

        <div id="sr-chart-container" class="sr-chart-stage">
          <canvas id="sr-sync-chart"></canvas>
          <div id="sr-chart-tooltip" class="sr-tooltip" hidden>
            <div class="sr-tt-head"><span id="sr-tt-date">—</span><span id="sr-tt-tag" class="sr-mini-pill is-rose">—</span></div>
            <div class="sr-tt-row"><span>加權指數：</span><strong id="sr-tt-close">—</strong></div>
            <div class="sr-tt-row"><span>20MA 月線：</span><strong id="sr-tt-ma20" class="sr-txt-amber">—</strong></div>
            <div class="sr-tt-row"><span>年化波動率 (HV20)：</span><strong id="sr-tt-vix" class="sr-txt-sky">—</strong></div>
            <div class="sr-tt-row"><span>波動布林上軌：</span><strong id="sr-tt-bbu">—</strong></div>
          </div>
        </div>

        <div class="sr-chart-legend">
          <div class="sr-chart-legend-items">
            <span><i class="sr-line-swatch is-rose"></i>加權指數走勢</span>
            <span><i class="sr-line-swatch is-amber"></i><em id="sr-legend-ma20" style="font-style:normal;">20 日均線 (月線)</em></span>
            <span><i class="sr-line-swatch is-sky"></i>年化波動率 (HV20) 折線</span>
            <span><i class="sr-dot-swatch is-emerald"></i>區間波動峰值</span>
            <span><i class="sr-dot-swatch is-amber"></i>最新交易日位置</span>
          </div>
          <span class="sr-chart-hint">移動滑鼠或手指滑動檢視每日點位</span>
        </div>
      </section>

      <section class="sr-card sr-card-highlight sr-strategy-panel">
        <div class="sr-strategy-top">
          <div class="sr-strategy-copy">
            <div class="sr-strategy-kicker">
              <span class="sr-badge-quant">實戰執行清單 · ACTIONABLE CHECKLIST</span>
              <span class="sr-muted-inline">盤勢診斷引擎</span>
            </div>
            <h3 id="sr-strategy-title" class="sr-strategy-title">正在分析最新盤勢…</h3>
            <p id="sr-strategy-summary" class="sr-strategy-summary">—</p>
          </div>
          <div class="sr-alloc-box">
            <div class="sr-alloc-head"><span>建議總持股水位</span><strong id="sr-stance-tag" class="sr-txt-amber">—</strong></div>
            <div id="sr-allocation-ratio" class="sr-alloc-ratio">—</div>
            <div class="sr-alloc-track"><div id="sr-alloc-equity-bar" class="sr-alloc-fill" style="width: 50%;"></div></div>
            <div class="sr-alloc-foot"><span id="sr-alloc-equity-text">多單部位：—</span><span id="sr-alloc-cash-text">保留現金：—</span></div>
          </div>
        </div>

        <div class="sr-rules-grid">
          <article class="sr-rule-card">
            <div class="sr-rule-head is-amber"><span>1</span>大盤／ETF 策略（月線分水嶺）</div>
            <p id="sr-strat-etf"></p>
          </article>
          <article class="sr-rule-card">
            <div class="sr-rule-head is-sky"><span>2</span>法人籌碼交叉驗證（外資 vs 投信）</div>
            <p id="sr-strat-chips"></p>
          </article>
          <article class="sr-rule-card">
            <div class="sr-rule-head is-rose"><span>3</span>個股與風控紀律（波動振幅應對）</div>
            <p id="sr-strat-risk"></p>
          </article>
        </div>
      </section>
    `;
  }

  function updateStrategyChecklist(score, dailySwing) {
    const titleEl = $('sr-strategy-title');
    const summaryEl = $('sr-strategy-summary');
    const stanceTag = $('sr-stance-tag');
    const ratioEl = $('sr-allocation-ratio');
    const eqBar = $('sr-alloc-equity-bar');
    const eqText = $('sr-alloc-equity-text');
    const cashText = $('sr-alloc-cash-text');
    const stratEtf = $('sr-strat-etf');
    const stratChips = $('sr-strat-chips');
    const stratRisk = $('sr-strat-risk');

    const ma20Str = Math.round(currentState.ma20).toLocaleString('en-US');
    const taiexStr = currentState.taiex.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const spotStr = fmtSigned(currentState.spotTotalYi, 2, ' 億');
    const fStr = fmtSigned(currentState.foreignYi, 1, ' 億');
    const tStr = fmtSigned(currentState.trustYi, 1, ' 億');
    const swingPts = Math.round((currentState.taiex * Number(dailySwing)) / 100).toLocaleString('en-US');

    if (score <= 24) {
      titleEl.textContent = `今日診斷（${fmtDateSlash(currentState.dateIso)}）：極度恐懼超賣區 — 分批左側承接、嚴禁盲目梭哈`;
      summaryEl.textContent = `加權收 ${taiexStr}（乖離 ${fmtSigned(currentState.bias, 2, '%')}）、市場廣度僅 ${currentState.breadthPct.toFixed(0)}%，波動率偏高（${currentState.vix.toFixed(2)}%），適合針對大盤 ETF 進行左側分批布局。`;
      stanceTag.textContent = '左側分批布局';
      ratioEl.textContent = '65% ~ 75%';
      eqBar.style.width = '70%';
      eqText.textContent = '分批承接：70%';
      cashText.textContent = '預留低接現金：30%';
      stratEtf.innerHTML = `針對 0050 等大盤型 ETF 分 3～4 批往下承接；短線月線位於 <strong>${ma20Str}</strong> 點，利用恐慌情緒累積低成本部位。`;
      stratChips.innerHTML = `三大法人現貨 <strong>${spotStr}</strong>（外資 ${fStr}／投信 ${tStr}），優先挑選跌深但投信未鬆動的績優權值股。`;
      stratRisk.innerHTML = `單日隱含震盪達 <strong class="sr-txt-amber">±${dailySwing}%</strong>（約 ±${swingPts} 點），分批間隔拉開至少 2%～3%，等待波動見頂鈍化。`;
    } else if (score <= 44) {
      titleEl.textContent = `今日診斷（${fmtDateSlash(currentState.dateIso)}）：悲觀轉中性修復期 — 守穩月線偏多試單、不追開高`;
      summaryEl.textContent = `加權收 ${taiexStr}（20MA ${ma20Str}，乖離 ${fmtSigned(currentState.bias, 2, '%')}），三大法人現貨 ${spotStr}；波動率仍在 ${currentState.vix.toFixed(2)}% 偏高區間，宜採「拉回分批低接、控管槓桿」策略。`;
      stanceTag.textContent = '偏多試單';
      ratioEl.textContent = '55% ~ 65%';
      eqBar.style.width = '60%';
      eqText.textContent = '多單部位：60%';
      cashText.textContent = '保留現金：40%';
      stratEtf.innerHTML = `月線 <strong>${ma20Str}</strong> 點為短線多空分水嶺。盤中<strong class="sr-txt-amber">切忌追開高</strong>，待拉回測試月線或支撐有守時分批承接大盤型 ETF。`;
      stratChips.innerHTML = `三大法人現貨 <strong class="${currentState.spotTotalYi >= 0 ? 'sr-txt-rose' : 'sr-txt-emerald'}">${spotStr}</strong>（外資 ${fStr}／投信 ${tStr}），鎖定法人同步偏多之權值與強勢主流族群。`;
      stratRisk.innerHTML = `年化波動率 <strong>${currentState.vix.toFixed(2)}%</strong>（單日隱含震盪 <strong class="sr-txt-amber">±${dailySwing}%</strong>，約 ±${swingPts} 點），短線進場須放寬 ATR 停損或縮小單筆部位。`;
    } else if (score <= 55) {
      titleEl.textContent = `今日診斷（${fmtDateSlash(currentState.dateIso)}）：中性均衡震盪 — 選股不選市、沿支撐操作`;
      summaryEl.textContent = `加權收 ${taiexStr}（20MA ${ma20Str}），上漲廣度 ${currentState.breadthPct.toFixed(0)}%、三大法人現貨 ${spotStr}；多空力道趨於平衡，操作回歸主流族群與個股型態。`;
      stanceTag.textContent = '中性偏多輪動';
      ratioEl.textContent = '60% ~ 70%';
      eqBar.style.width = '65%';
      eqText.textContent = '多單部位：65%';
      cashText.textContent = '機動現金：35%';
      stratEtf.innerHTML = `以月線 <strong>${ma20Str}</strong> 點為核心觀察，區間震盪格局下維持基本持股，拉回低接、反彈不追價。`;
      stratChips.innerHTML = `三大法人現貨 <strong class="${currentState.spotTotalYi >= 0 ? 'sr-txt-rose' : 'sr-txt-emerald'}">${spotStr}</strong>（外資 ${fStr}／投信 ${tStr}），聚焦籌碼板塊中法人連買且量價轉強族群。`;
      stratRisk.innerHTML = `單日隱含震盪約 <strong class="sr-txt-amber">±${dailySwing}%</strong>（約 ±${swingPts} 點），嚴守停損紀律，避免在量縮盤中頻繁換股。`;
    } else if (score <= 74) {
      titleEl.textContent = `今日診斷（${fmtDateSlash(currentState.dateIso)}）：多頭順勢格局 — 抱牢主升段、沿均線移動停利`;
      summaryEl.textContent = `加權收 ${taiexStr} 站穩月線（乖離 ${fmtSigned(currentState.bias, 2, '%')}），廣度 ${currentState.breadthPct.toFixed(0)}% 且三大法人現貨 ${spotStr}，適合順勢持有核心部位。`;
      stanceTag.textContent = '順勢偏多持有';
      ratioEl.textContent = '75% ~ 85%';
      eqBar.style.width = '80%';
      eqText.textContent = '多單部位：80%';
      cashText.textContent = '機動現金：20%';
      stratEtf.innerHTML = `抱牢大盤與市值型 ETF 核心部位，月線 <strong>${ma20Str}</strong> 未有效跌破前不預設高點。`;
      stratChips.innerHTML = `三大法人現貨 <strong class="sr-txt-rose">${spotStr}</strong>（外資 ${fStr}／投信 ${tStr}），可鎖定強勢領頭羊回測 10MA/20MA 縮量支撐點。`;
      stratRisk.innerHTML = `單日隱含震盪約 <strong class="sr-txt-amber">±${dailySwing}%</strong>（約 ±${swingPts} 點），以 10MA 或 20MA 作為移動停利防線。`;
    } else {
      titleEl.textContent = `今日診斷（${fmtDateSlash(currentState.dateIso)}）：極度貪婪過熱警戒 — 停止追價、分批獲利了結`;
      summaryEl.textContent = `加權收 ${taiexStr} 且乖離達 ${fmtSigned(currentState.bias, 2, '%')}、廣度 ${currentState.breadthPct.toFixed(0)}%，短線追價過熱，須防範高檔爆量拉回。`;
      stanceTag.textContent = '逢高分批減碼';
      ratioEl.textContent = '40% ~ 50%';
      eqBar.style.width = '45%';
      eqText.textContent = '保留部位：45%';
      cashText.textContent = '獲利現金：55%';
      stratEtf.innerHTML = `逢高分批減碼大盤與槓桿型 ETF，將帳面獲利轉為防禦現金，靜待乖離收斂回測月線 <strong>${ma20Str}</strong>。`;
      stratChips.innerHTML = `三大法人現貨 <strong>${spotStr}</strong>（外資 ${fStr}／投信 ${tStr}）；嚴禁在高乖離時追高，優先調節漲多題材股。`;
      stratRisk.innerHTML = `多頭末段不猜頭放空，但須將移動停利收緊至 5MA 或 10MA，防範單日 ±${dailySwing}% 急殺回吐。`;
    }
  }

  function updateDashboard() {
    if (!mounted) return;
    const score = currentState.score;

    $('sr-date-label').textContent = `資料基準日：${currentState.dateLabel}`;

    const angle = (score / 100) * 180 - 90;
    $('sr-gauge-needle')?.setAttribute('transform', `rotate(${angle.toFixed(1)}, 160, 150)`);
    $('sr-sentiment-score').textContent = String(score);

    const deltaPill = $('sr-sentiment-delta-pill');
    const diff = score - currentState.prevScore;
    deltaPill.textContent = `${diff >= 0 ? '▲ +' : '▼ '}${diff} 分 (前日 ${currentState.prevScore})`;
    deltaPill.className = `sr-delta-pill ${diff >= 0 ? 'is-emerald' : 'is-rose'}`;

    const badgeEl = $('sr-sentiment-badge');
    const subtextEl = $('sr-sentiment-subtext');
    if (score <= 24) {
      badgeEl.textContent = '極度恐懼 (0–24)';
      badgeEl.className = 'sr-pill is-rose';
      subtextEl.textContent = '市場偏空拋售與波動高檔，關注波動見頂鈍化後的左側分批承接點';
    } else if (score <= 44) {
      badgeEl.textContent = '悲觀轉中性修復期';
      badgeEl.className = 'sr-pill is-amber';
      subtextEl.textContent = '情緒自悲觀邁向中性修復，留意外資與月線支撐確認';
    } else if (score <= 55) {
      badgeEl.textContent = '中性均衡 (45–55)';
      badgeEl.className = 'sr-pill is-slate';
      subtextEl.textContent = '多空力道趨於平衡，操作回歸個股技術面型態與法人籌碼輪動';
    } else if (score <= 74) {
      badgeEl.textContent = '貪婪多頭 (56–74)';
      badgeEl.className = 'sr-pill is-emerald';
      subtextEl.textContent = '趨勢明確向上、籌碼偏多，順勢抱牢並沿均線執行移動停利';
    } else {
      badgeEl.textContent = '極度貪婪警戒 (75–100)';
      badgeEl.className = 'sr-pill is-gold';
      subtextEl.textContent = '市場全面追價且乖離過大，停止開新倉追高並分批獲利了結';
    }

    // KPI 01: TAIEX
    $('sr-taiex-price').textContent = currentState.taiex.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const chgEl = $('sr-taiex-change');
    chgEl.textContent = currentState.taiexChange;
    chgEl.className = `sr-kpi-chg ${currentState.taiexChangeVal < 0 ? 'is-emerald' : 'is-rose'}`;
    $('sr-taiex-vol-ma').textContent = currentState.volMaText;
    $('sr-taiex-bias-display').textContent = `${fmtSigned(currentState.bias, 2, '%')} (${currentState.bias >= 0 ? '站穩月線之上' : '位於月線之下'})`;
    const maBadge = $('sr-taiex-ma-badge');
    maBadge.textContent = currentState.bias >= 0 ? '站穩月線之上' : '位於月線之下';
    maBadge.className = `sr-mini-pill ${currentState.bias >= 0 ? 'is-rose' : 'is-emerald'}`;

    // KPI 02: HV20 Volatility
    $('sr-vix-display').textContent = `${currentState.vix.toFixed(2)}%`;
    const vixChgEl = $('sr-vix-change');
    vixChgEl.textContent = currentState.vixChangeText;
    vixChgEl.className = `sr-kpi-chg ${currentState.vixIsDown ? 'is-emerald' : 'is-rose'}`;

    const dailySwing = (currentState.vix / Math.sqrt(252)).toFixed(2);
    const monthlySwing = (currentState.vix * Math.sqrt(30 / 252)).toFixed(2);
    $('sr-implied-daily').textContent = `± ${dailySwing}%`;
    $('sr-implied-monthly').textContent = `± ${monthlySwing}% (前日 ${currentState.prevVix.toFixed(2)}%)`;

    const vixTag = $('sr-vix-status-tag');
    if (currentState.vix > 30) {
      vixTag.textContent = '高波動警戒 (>30%)';
      vixTag.className = 'sr-mini-pill is-amber';
    } else if (currentState.vix > 20) {
      vixTag.textContent = '中度震盪 (20–30%)';
      vixTag.className = 'sr-mini-pill is-sky';
    } else {
      vixTag.textContent = '波動平穩常態 (<20%)';
      vixTag.className = 'sr-mini-pill is-emerald';
    }

    // KPI 03: Market Breadth
    $('sr-breadth-display').textContent = `${currentState.breadthPct.toFixed(1)}%`;
    const medEl = $('sr-breadth-median');
    medEl.textContent = `中位數 ${fmtSigned(currentState.medianPct, 2, '%')}`;
    medEl.className = `sr-kpi-chg ${currentState.medianPct >= 0 ? 'is-rose' : 'is-emerald'}`;
    $('sr-breadth-counts').textContent = `漲 ${currentState.advCount} / 跌 ${currentState.decCount}`;
    $('sr-breadth-sub').textContent = `平盤 ${currentState.flatCount} 檔（${currentState.breadthPct >= 55 ? '多方擴散' : currentState.breadthPct <= 45 ? '空方偏弱' : '多空均衡'}）`;
    const bBadge = $('sr-breadth-badge');
    bBadge.textContent = currentState.breadthPct >= 55 ? '多頭廣度健康' : currentState.breadthPct <= 45 ? '廣度偏弱警戒' : '廣度中性均衡';
    bBadge.className = `sr-mini-pill ${currentState.breadthPct >= 55 ? 'is-rose' : currentState.breadthPct <= 45 ? 'is-emerald' : 'is-amber'}`;

    // KPI 04: Institutional Spot
    const spotEl = $('sr-spot-total');
    spotEl.textContent = `${fmtSigned(currentState.spotTotalYi, 2, ' 億元')}`;
    spotEl.className = `sr-kpi-val ${currentState.spotTotalYi >= 0 ? 'is-rose' : 'is-emerald'}`;
    $('sr-spot-5d').textContent = `(5日累計 ${fmtSigned(currentState.sum5dYi, 1, '億')})`;
    $('sr-spot-ft').textContent = `外資 ${fmtSigned(currentState.foreignYi, 1, '億')} / 投信 ${fmtSigned(currentState.trustYi, 1, '億')}`;
    $('sr-spot-dealer').textContent = `自營 ${fmtSigned(currentState.dealerYi, 1, '億')}｜${fmtDateSlash(currentState.chipsDate || currentState.dateIso)}`;
    const fBadge = $('sr-futures-badge');
    fBadge.textContent = currentState.spotTotalYi >= 100 ? '法人顯著買超' : currentState.spotTotalYi <= -100 ? '法人顯著賣超' : '法人小幅調節';
    fBadge.className = `sr-mini-pill ${currentState.spotTotalYi >= 100 ? 'is-rose' : currentState.spotTotalYi <= -100 ? 'is-emerald' : 'is-amber'}`;

    // Chart headers
    if (chartSeries.length >= 2) {
      const firstPt = chartSeries[0];
      const lastPt = chartSeries[chartSeries.length - 1];
      const hiPt = chartSeries.reduce((a, b) => (b.price > a.price ? b : a), chartSeries[0]);
      const loPt = chartSeries.reduce((a, b) => (b.price < a.price ? b : a), chartSeries[0]);
      $('sr-chart-title').textContent = `加權指數與波動率 (HV20) 波段同步對照圖（${firstPt.date} – ${lastPt.date}）`;
      $('sr-chart-desc').innerHTML =
        `追蹤近 ${chartSeries.length} 交易日軌跡：區間高點 <strong>${hiPt.price.toLocaleString('en-US', { maximumFractionDigits: 0 })}</strong>（${hiPt.date.slice(5)}） · 區間低點 <strong>${loPt.price.toLocaleString('en-US', { maximumFractionDigits: 0 })}</strong>（${loPt.date.slice(5)}） · 最新收盤 <strong class="sr-txt-amber">${lastPt.price.toLocaleString('en-US', { minimumFractionDigits: 2 })}</strong>（${lastPt.date.slice(5)}）`;
      $('sr-legend-ma20').textContent = `20 日均線 (月線 ${Math.round(currentState.ma20).toLocaleString('en-US')})`;
    }

    updateStrategyChecklist(score, dailySwing);
    drawSyncChart();
  }

  function drawSyncChart() {
    const canvas = $('sr-sync-chart');
    const container = $('sr-chart-container');
    if (!canvas || !container || chartSeries.length < 2) return;
    const rect = container.getBoundingClientRect();
    if (rect.width < 60 || rect.height < 60) return;

    const dpr = root.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const width = rect.width;
    const height = rect.height;
    ctx.clearRect(0, 0, width, height);

    const padLeft = 22;
    const padRight = 68;
    const padTop = 24;
    const padBottom = 28;
    const gap = 26;

    const chartW = width - padLeft - padRight;
    const innerH = height - padTop - padBottom - gap;
    const topH = innerH * 0.56;
    const botH = innerH * 0.44;
    const botTopY = padTop + topH + gap;

    const showBB = $('sr-toggle-bb')?.checked !== false;
    const showZones = $('sr-toggle-zones')?.checked !== false;
    const showSignals = $('sr-toggle-signals')?.checked !== false;

    const allPrices = chartSeries.flatMap((d) => [d.price, d.ma20]);
    const rawMinP = Math.min(...allPrices);
    const rawMaxP = Math.max(...allPrices);
    const padP = Math.max(400, (rawMaxP - rawMinP) * 0.14);
    const minPrice = Math.floor((rawMinP - padP) / 500) * 500;
    const maxPrice = Math.ceil((rawMaxP + padP) / 500) * 500;

    const allVix = chartSeries.flatMap((d) => [d.vix, d.vixUpper, d.vixLower]);
    const minVix = Math.max(5, Math.floor(Math.min(...allVix, 12) - 3));
    const maxVix = Math.ceil(Math.max(...allVix, 35) + 5);

    const getX = (i) => padLeft + (i / (chartSeries.length - 1)) * chartW;
    const getPriceY = (p) => padTop + topH - ((p - minPrice) / Math.max(1, maxPrice - minPrice)) * topH;
    const getVixY = (v) => botTopY + botH - ((v - minVix) / Math.max(1, maxVix - minVix)) * botH;

    // 上圖網格線與右軸刻度
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
    ctx.lineWidth = 1;
    ctx.font = '11px Inter, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';

    for (let k = 0; k <= 3; k++) {
      const val = Math.round(minPrice + ((maxPrice - minPrice) * k) / 3);
      const y = getPriceY(val);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + chartW, y);
      ctx.stroke();
      ctx.fillText(val.toLocaleString(), padLeft + chartW + 8, y + 4);
    }

    ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
    ctx.font = 'bold 11.5px "Noto Sans TC", sans-serif';
    ctx.fillText('加權指數 (TAIEX) 波段走勢與 20MA 月線', padLeft + 6, padTop + 13);

    const priceGrad = ctx.createLinearGradient(0, padTop, 0, padTop + topH);
    priceGrad.addColorStop(0, 'rgba(251, 113, 133, 0.24)');
    priceGrad.addColorStop(1, 'rgba(11, 17, 32, 0)');
    ctx.beginPath();
    chartSeries.forEach((d, i) => {
      const x = getX(i);
      const y = getPriceY(d.price);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(getX(chartSeries.length - 1), padTop + topH);
    ctx.lineTo(getX(0), padTop + topH);
    ctx.closePath();
    ctx.fillStyle = priceGrad;
    ctx.fill();

    // 20MA 月線
    ctx.beginPath();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    chartSeries.forEach((d, i) => {
      const x = getX(i);
      const y = getPriceY(d.ma20);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // 加權指數主折線
    ctx.beginPath();
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 2.6;
    chartSeries.forEach((d, i) => {
      const x = getX(i);
      const y = getPriceY(d.price);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // 下圖波動警戒線
    if (showZones) {
      const y30 = getVixY(30);
      if (y30 > botTopY && y30 < botTopY + botH) {
        ctx.fillStyle = 'rgba(244, 63, 94, 0.10)';
        ctx.fillRect(padLeft, botTopY, chartW, Math.max(0, y30 - botTopY));
      }

      [
        { val: 30, color: 'rgba(244, 63, 94, 0.65)' },
        { val: 20, color: 'rgba(251, 191, 36, 0.55)' },
        { val: 15, color: 'rgba(52, 211, 153, 0.50)' },
      ].forEach((line) => {
        if (line.val < minVix || line.val > maxVix) return;
        const ly = getVixY(line.val);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = line.color;
        ctx.beginPath();
        ctx.moveTo(padLeft, ly);
        ctx.lineTo(padLeft + chartW, ly);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = line.color;
        ctx.font = '10.5px Inter, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${line.val}%`, padLeft + chartW + 8, ly + 3.5);
      });
    }

    ctx.fillStyle = 'rgba(56, 189, 248, 0.92)';
    ctx.font = 'bold 11.5px "Noto Sans TC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('大盤 20 日年化波動率 (HV20) 與布林通道', padLeft + 6, botTopY + 13);

    if (showBB) {
      ctx.beginPath();
      chartSeries.forEach((d, i) => {
        const x = getX(i);
        const y = getVixY(d.vixUpper);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = chartSeries.length - 1; i >= 0; i--) {
        ctx.lineTo(getX(i), getVixY(chartSeries[i].vixLower));
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
      ctx.fill();

      ctx.beginPath();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
      ctx.lineWidth = 1.2;
      chartSeries.forEach((d, i) => {
        const x = getX(i);
        const y = getVixY(d.vixUpper);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.4;
    chartSeries.forEach((d, i) => {
      const x = getX(i);
      const y = getVixY(d.vix);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    chartSeries.forEach((d, i) => {
      const x = getX(i);
      const py = getPriceY(d.price);
      const vy = getVixY(d.vix);

      ctx.fillStyle = '#0B1120';
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, py, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(x, vy, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (showSignals && d.signal) {
        const isPeak = d.signal === 'vix_peak';
        const badgeColor = isPeak ? '#34d399' : '#fbbf24';
        const labelText = isPeak
          ? `${d.date.slice(5)} 波動峰值 (${d.vix.toFixed(1)}%)`
          : `${d.date.slice(5)} ${d.price >= d.ma20 ? '月線上' : '月線下'} (${Math.round(d.price).toLocaleString()})`;

        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = badgeColor;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x, py);
        ctx.lineTo(x, vy);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = badgeColor;
        ctx.beginPath();
        ctx.arc(x, isPeak ? vy : py, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0B1120';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.font = 'bold 10.5px "Noto Sans TC", sans-serif';
        const textW = ctx.measureText(labelText).width + 12;
        const boxX = Math.min(padLeft + chartW - textW, Math.max(padLeft, x - textW / 2));
        const boxY = Math.max(padTop + 4, (isPeak ? vy : py) - 26);

        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        ctx.strokeStyle = badgeColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(boxX, boxY, textW, 18, 5);
        else ctx.rect(boxX, boxY, textW, 18);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = badgeColor;
        ctx.textAlign = 'center';
        ctx.fillText(labelText, boxX + textW / 2, boxY + 12.5);
      }
    });

    // X 軸日期（均勻取 7 個刻度）
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10.5px Inter, sans-serif';
    ctx.textAlign = 'center';
    const step = Math.max(1, Math.floor((chartSeries.length - 1) / 6));
    const shownIdx = new Set();
    for (let i = 0; i < chartSeries.length; i += step) shownIdx.add(i);
    shownIdx.add(chartSeries.length - 1);
    shownIdx.forEach((idx) => {
      ctx.fillText(chartSeries[idx].date.slice(5), getX(idx), height - 9);
    });

    if (hoverIdx >= 0 && hoverIdx < chartSeries.length) {
      const hx = getX(hoverIdx);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(hx, padTop);
      ctx.lineTo(hx, height - padBottom);
      ctx.stroke();
      ctx.restore();
    }
  }

  function handlePointerMove(clientX) {
    const container = $('sr-chart-container');
    const tooltip = $('sr-chart-tooltip');
    if (!container || !tooltip || chartSeries.length < 2) return;
    const rect = container.getBoundingClientRect();
    const padLeft = 22;
    const padRight = 68;
    const chartW = rect.width - padLeft - padRight;
    const relX = clientX - rect.left - padLeft;
    const idx = Math.round((relX / chartW) * (chartSeries.length - 1));

    if (idx >= 0 && idx < chartSeries.length) {
      hoverIdx = idx;
      const d = chartSeries[idx];
      $('sr-tt-date').textContent = d.date;
      const tag = $('sr-tt-tag');
      tag.textContent = d.price >= d.ma20 ? '月線之上' : '月線之下';
      tag.className = `sr-mini-pill ${d.price >= d.ma20 ? 'is-rose' : 'is-emerald'}`;
      $('sr-tt-close').textContent = d.price.toLocaleString('en-US', { minimumFractionDigits: 2 });
      $('sr-tt-ma20').textContent = d.ma20.toLocaleString('en-US', { minimumFractionDigits: 2 });
      $('sr-tt-vix').textContent = `${d.vix.toFixed(2)}%`;
      $('sr-tt-bbu').textContent = `${d.vixUpper.toFixed(2)}%`;
      tooltip.hidden = false;
      drawSyncChart();
    } else {
      hoverIdx = -1;
      tooltip.hidden = true;
      drawSyncChart();
    }
  }

  function hydrateState(taiexDoc, marketDoc, chipsDoc, isLiveFallback) {
    const series = buildSeriesFromTaiex(taiexDoc?.dailySeries);
    if (series.length >= 2) {
      chartSeries = series;
      const last = series[series.length - 1];
      const prev = series[series.length - 2];
      const chgVal = last.price - prev.price;
      const chgPct = prev.price > 0 ? (chgVal / prev.price) * 100 : 0;
      const bias = last.ma20 > 0 ? ((last.price - last.ma20) / last.ma20) * 100 : 0;
      const prevBias = prev.ma20 > 0 ? ((prev.price - prev.ma20) / prev.ma20) * 100 : 0;

      // 市場廣度與全市場成交額
      const rows = Array.isArray(marketDoc?.rows) ? marketDoc.rows : Object.values(marketDoc?.rows || {});
      let adv = 0, dec = 0, flat = 0, totalTv = 0;
      const pcts = [];
      for (const r of rows) {
        const p = Number(r?.pct);
        if (Number.isFinite(p)) {
          pcts.push(p);
          if (p > 0) adv++;
          else if (p < 0) dec++;
          else flat++;
        }
        const tv = Number(r?.tradeValue || r?.officialTradeValue || 0);
        if (tv > 0) totalTv += tv;
      }
      pcts.sort((a, b) => a - b);
      const medianPct = pcts.length ? pcts[Math.floor(pcts.length / 2)] : 0;
      const breadthPct = adv + dec > 0 ? (adv / (adv + dec)) * 100 : 50;
      const turnoverText = totalTv >= 1e12 ? `${(totalTv / 1e12).toFixed(2)} 兆元` : totalTv > 0 ? `${Math.round(totalTv / 1e8).toLocaleString()} 億元` : '—';

      // 三大法人現貨
      const latestChip = chipsDoc?.marketSummary?.latest || {};
      const sum5dChip = chipsDoc?.marketSummary?.sum5d || {};
      const hist10 = Array.isArray(chipsDoc?.marketSummary?.history10d) ? chipsDoc.marketSummary.history10d : [];
      const prevChip = hist10.length >= 2 ? hist10[hist10.length - 2] : latestChip;

      const spotTotalYi = Number(latestChip.totalYi || 0);
      const prevSpotYi = Number(prevChip?.totalYi || 0);

      const vixDiff = last.vix - prev.vix;
      const vixPctChg = prev.vix > 0 ? (vixDiff / prev.vix) * 100 : 0;

      const score = computeSentimentScore({ vix: last.vix, breadthPct, spotTotalYi, bias });
      const prevScore = computeSentimentScore({ vix: prev.vix, breadthPct: 50, spotTotalYi: prevSpotYi, bias: prevBias });

      currentState = {
        dateIso: last.isoDate,
        dateLabel: fmtDateWithWeekday(last.isoDate) + (isLiveFallback ? '（即時補抓）' : ''),
        score,
        prevScore,
        taiex: last.price,
        taiexChangeVal: chgVal,
        taiexChangePct: chgPct,
        taiexChange: `${chgVal >= 0 ? '▲ +' : '▼ '}${chgVal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${fmtSigned(chgPct, 2, '%')})`,
        ma20: last.ma20,
        turnoverText,
        volMaText: `${turnoverText} / ${Math.round(last.ma20).toLocaleString('en-US')}`,
        vix: last.vix,
        prevVix: prev.vix,
        vixChangeText: `${vixDiff <= 0 ? '▼ ' : '▲ +'}${vixDiff.toFixed(2)} (${fmtSigned(vixPctChg, 1, '%')})`,
        vixIsDown: vixDiff <= 0,
        advCount: adv,
        decCount: dec,
        flatCount: flat,
        breadthPct,
        medianPct,
        spotTotalYi,
        foreignYi: Number(latestChip.foreignYi || 0),
        trustYi: Number(latestChip.trustYi || 0),
        dealerYi: Number(latestChip.dealerYi || 0),
        sum5dYi: Number(sum5dChip.totalYi || 0),
        chipsDate: chipsDoc?.tradeDate || last.isoDate,
        bias,
        isLiveFallback,
      };
      updateDashboard();
    }
  }

  async function loadLiveData() {
    const q = `?t=${Date.now()}`;
    const fetchJson = async (url, timeoutMs = 15000) => {
      try {
        const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) return null;
        return await r.json();
      } catch (_) {
        return null;
      }
    };

    const [taiexDoc, marketDoc, chipsDoc] = await Promise.all([
      fetchJson(`./data/index/TAIEX.json${q}`),
      fetchJson(`./data/market/latest.json${q}`),
      fetchJson(`./data/chips/sector-flow.json${q}`),
    ]);

    if (taiexDoc) {
      hydrateState(taiexDoc, marketDoc, chipsDoc, false);
    }

    // 若 TAIEX 靜態檔落後於 market/latest.json 或 chips 交易日（或已過今日收盤），自動向 Worker API 補抓最新 TAIEX
    const latestKnownDate = marketDoc?.tradeDateIso || chipsDoc?.tradeDate || '';
    const isStale =
      !taiexDoc ||
      (latestKnownDate && taiexDoc.closeDate && taiexDoc.closeDate < latestKnownDate) ||
      root.ShitouMarketFreshness?.historyStatus?.(taiexDoc)?.stale === true;

    if (isStale) {
      const live = await fetchJson(LIVE_TAIEX_API, 28000);
      if (live && live.index === 'TAIEX' && Array.isArray(live.dailySeries) && live.dailySeries.length >= 22) {
        if (!taiexDoc?.closeDate || live.closeDate > taiexDoc.closeDate) {
          hydrateState(live, marketDoc, chipsDoc, true);
        }
      }
    }
  }

  function mount() {
    const host = $('sentimentRiskApp');
    if (!host || mounted) return;
    host.innerHTML = buildTemplate();
    mounted = true;

    for (const id of ['sr-toggle-bb', 'sr-toggle-zones', 'sr-toggle-signals']) {
      $(id)?.addEventListener('change', drawSyncChart);
    }

    const stage = $('sr-chart-container');
    if (stage) {
      stage.addEventListener('mousemove', (e) => handlePointerMove(e.clientX));
      stage.addEventListener('mouseleave', () => {
        hoverIdx = -1;
        const tt = $('sr-chart-tooltip');
        if (tt) tt.hidden = true;
        drawSyncChart();
      });
      stage.addEventListener(
        'touchmove',
        (e) => {
          if (e.touches && e.touches.length > 0) handlePointerMove(e.touches[0].clientX);
        },
        { passive: true }
      );
      if (typeof root.ResizeObserver === 'function') {
        new root.ResizeObserver(() => drawSyncChart()).observe(stage);
      }
    }

    root.addEventListener('resize', drawSyncChart);
    if (doc.body && typeof root.MutationObserver === 'function') {
      new root.MutationObserver(() => {
        if (doc.body.dataset.workspaceV831 === 'filters' && doc.body.dataset.workspaceFilterV831 === 'sentiment') {
          requestAnimationFrame(drawSyncChart);
        }
      }).observe(doc.body, {
        attributes: true,
        attributeFilter: ['data-workspace-v831', 'data-workspace-filter-v831'],
      });
    }

    loadLiveData();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();

  root.ShitouSentimentRiskUiV1 = Object.freeze({
    mount,
    loadLiveData,
    computeSentimentScore,
    drawSyncChart,
  });
})(typeof window !== 'undefined' ? window : globalThis);
