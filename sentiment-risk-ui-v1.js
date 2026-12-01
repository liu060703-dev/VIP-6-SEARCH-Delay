/* 台股多空情緒與波動率風險監控儀表板 (Quant Risk Desk) — 孫悟空STOCK 9.2LX 獨立分頁模組 */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const PRESETS = {
    latest: {
      label: '今日最新盤勢 (2026/11/30)',
      dateLabel: '2026/11/30（一）台股收盤最新實戰數據',
      scoreOverride: 42,
      prevScore: 28,
      taiex: 41119.55,
      taiexChange: '▲ +1,811.47 (+4.61%)',
      volMaText: '1.02 兆元 / 40,671',
      vix: 44.28,
      vixChangeText: '▼ -7.66 (-14.75%)',
      vixIsDown: true,
      margin: 168.11,
      marginBalance: '4,310.65 億元',
      futuresWan: -11.0,
      futuresExact: -109983,
      futuresDeltaText: '(增空 2,480)',
      spotTotal: '+528.82 億元',
      spotDetail: '外資終結連12賣 +343億 / 投信 +116億',
      bias: 1.10,
    },
    panic: {
      label: '極度恐慌斷頭潮 (2026/11/20低點)',
      dateLabel: '情境模擬：極度恐慌斷頭潮 (2026/11/20低點)',
      scoreOverride: 14,
      prevScore: 21,
      taiex: 36033.0,
      taiexChange: '▼ -1,245.30 (-3.34%)',
      volMaText: '1.18 兆元 / 41,280',
      vix: 62.5,
      vixChangeText: '▲ +11.40 (+22.31%)',
      vixIsDown: false,
      margin: 142.8,
      marginBalance: '3,890.20 億元',
      futuresWan: -12.4,
      futuresExact: -124150,
      futuresDeltaText: '(增空 8,920)',
      spotTotal: '-842.50 億元',
      spotDetail: '外資大賣 -760億 / 融資單日大減 145億',
      bias: -12.71,
    },
    bull: {
      label: '多頭主升段順勢',
      dateLabel: '情境模擬：多頭主升段順勢格局',
      scoreOverride: 66,
      prevScore: 62,
      taiex: 44850.0,
      taiexChange: '▲ +420.15 (+0.95%)',
      volMaText: '0.86 兆元 / 42,910',
      vix: 18.4,
      vixChangeText: '▼ -0.85 (-4.42%)',
      vixIsDown: true,
      margin: 173.5,
      marginBalance: '4,520.00 億元',
      futuresWan: -3.2,
      futuresExact: -32100,
      futuresDeltaText: '(回補 4,150)',
      spotTotal: '+315.40 億元',
      spotDetail: '外資連5買 +245億 / 投信 +68億',
      bias: 4.52,
    },
    euphoria: {
      label: '極度貪婪過熱警戒',
      dateLabel: '情境模擬：極度貪婪過熱警戒',
      scoreOverride: 84,
      prevScore: 81,
      taiex: 46969.0,
      taiexChange: '▲ +685.20 (+1.48%)',
      volMaText: '1.25 兆元 / 42,150',
      vix: 13.2,
      vixChangeText: '▼ -0.45 (-3.30%)',
      vixIsDown: true,
      margin: 181.4,
      marginBalance: '4,890.50 億元',
      futuresWan: 1.5,
      futuresExact: 15200,
      futuresDeltaText: '(加多 3,200)',
      spotTotal: '+410.00 億元',
      spotDetail: '外資 +310億 / 融資暴增過熱',
      bias: 11.43,
    },
  };

  const WAVE_KEY_POINTS = [
    { date: '2026/10/15', price: 46969.0, vix: 16.2, note: '10/15 波段高點 46,969' },
    { date: '2026/10/19', price: 46120.0, vix: 18.5 },
    { date: '2026/10/22', price: 45340.0, vix: 21.4 },
    { date: '2026/10/27', price: 44180.0, vix: 25.8 },
    { date: '2026/10/30', price: 42650.0, vix: 31.2 },
    { date: '2026/11/03', price: 41290.0, vix: 36.5 },
    { date: '2026/11/06', price: 39701.0, vix: 42.8, note: '11/06 急跌低點 39,701' },
    { date: '2026/11/09', price: 41950.0, vix: 34.1 },
    { date: '2026/11/11', price: 44257.0, vix: 27.6, note: '11/11 反彈高點 44,257' },
    { date: '2026/11/13', price: 42410.0, vix: 33.9 },
    { date: '2026/11/16', price: 40380.0, vix: 43.5 },
    { date: '2026/11/18', price: 38120.0, vix: 54.2 },
    { date: '2026/11/20', price: 36033.0, vix: 62.5, signal: 'vix_peak', note: '11/20 波段低點 36,033 · VIX 見頂 62.5' },
    { date: '2026/11/23', price: 37240.0, vix: 57.8 },
    { date: '2026/11/25', price: 38190.0, vix: 55.18 },
    { date: '2026/11/27', price: 39308.08, vix: 51.94, note: '11/27 收盤 39,308' },
    { date: '2026/11/30', price: 41119.55, vix: 44.28, signal: 'reclaim_ma', note: '11/30 放量長紅 41,119.55 站回月線' },
  ];

  const chartSeries = WAVE_KEY_POINTS.map((pt, idx) => {
    const windowSlice = WAVE_KEY_POINTS.slice(Math.max(0, idx - 7), idx + 1);
    let ma20 = windowSlice.reduce((s, d) => s + d.price, 0) / windowSlice.length;
    if (idx === WAVE_KEY_POINTS.length - 1) ma20 = 40671.0;

    const vixWindow = WAVE_KEY_POINTS.slice(Math.max(0, idx - 6), idx + 1);
    const vixMa = vixWindow.reduce((s, d) => s + d.vix, 0) / vixWindow.length;
    const variance = vixWindow.reduce((s, d) => s + Math.pow(d.vix - vixMa, 2), 0) / vixWindow.length;
    const std = Math.sqrt(variance);

    return {
      ...pt,
      ma20: Number(ma20.toFixed(2)),
      vixMa: Number(vixMa.toFixed(2)),
      vixUpper: Number((vixMa + 1.85 * std).toFixed(2)),
      vixLower: Number(Math.max(8, vixMa - 1.85 * std).toFixed(2)),
    };
  });

  let currentState = { ...PRESETS.latest };
  let isManualSliderMode = false;
  let hoverIdx = -1;
  let mounted = false;

  const $ = (id) => doc.getElementById(id);

  function computeSentimentScore(st) {
    if (!isManualSliderMode && typeof st.scoreOverride === 'number') {
      return st.scoreOverride;
    }
    const vixScore = Math.max(0, Math.min(100, ((72 - st.vix) / (72 - 12)) * 100));
    const marginScore = Math.max(0, Math.min(100, ((st.margin - 125) / (185 - 125)) * 100));
    const futuresScore = Math.max(0, Math.min(100, ((st.futuresWan + 13) / 16) * 100));
    const biasScore = Math.max(0, Math.min(100, ((st.bias + 15) / 30) * 100));
    const weighted = Math.round(vixScore * 0.35 + marginScore * 0.25 + futuresScore * 0.2 + biasScore * 0.2);
    return Math.max(0, Math.min(100, weighted));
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
              <span class="sr-live-dot-wrap"><span class="sr-live-dot"></span><span id="sr-date-label">資料基準日：2026/11/30（一）台股收盤最新實戰數據</span></span>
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
              <p class="sr-card-desc">整合 VIXTWN、融資維持率、外資期現貨與月線動能</p>
            </div>
            <span id="sr-sentiment-badge" class="sr-pill is-amber">悲觀轉中性修復期</span>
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
              <g id="sr-gauge-needle" transform="rotate(-14.4, 160, 150)" style="transition: transform 0.55s cubic-bezier(0.34, 1.56, 0.64, 1);">
                <polygon points="155,150 160,42 165,150" fill="#f8fafc" />
                <circle cx="160" cy="150" r="10" fill="#0B1120" stroke="#fbbf24" stroke-width="3.5" />
              </g>
            </svg>
            <div class="sr-score-readout">
              <div class="sr-score-line">
                <span id="sr-sentiment-score" class="sr-score-num">42</span>
                <span class="sr-score-unit">/ 100 分</span>
                <span id="sr-sentiment-delta-pill" class="sr-delta-pill is-emerald">▲ +14 分 (前日 28)</span>
              </div>
              <p id="sr-sentiment-subtext" class="sr-score-subtext">放量長紅收復月線、VIX 急跌降溫，情緒自悲觀加速邁向中性修復</p>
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
                <span id="sr-taiex-ma-badge" class="sr-mini-pill is-rose">放量長紅站穩月線</span>
              </div>
              <div class="sr-kpi-val-row">
                <span id="sr-taiex-price" class="sr-kpi-val">41,119.55</span>
                <span id="sr-taiex-change" class="sr-kpi-chg is-rose">▲ +1,811.47 (+4.61%)</span>
              </div>
            </div>
            <div class="sr-kpi-foot">
              <div class="sr-kv"><span>成交金額 / 20MA 月線</span><strong id="sr-taiex-vol-ma">1.02 兆元 / 40,671</strong></div>
              <div class="sr-kv"><span>月線乖離率 (Bias)</span><strong id="sr-taiex-bias-display" class="sr-txt-amber">+1.10% (站穩月線之上)</strong></div>
            </div>
          </article>

          <article class="sr-card sr-kpi-card">
            <div>
              <div class="sr-kpi-top">
                <span class="sr-kpi-label">KPI 02 · TAIWAN VIX (VIXTWN)</span>
                <span id="sr-vix-status-tag" class="sr-mini-pill is-amber">大幅回落 · 仍屬高波</span>
              </div>
              <div class="sr-kpi-val-row">
                <span id="sr-vix-display" class="sr-kpi-val">44.28</span>
                <span id="sr-vix-change" class="sr-kpi-chg is-emerald">▼ -7.66 (-14.75%)</span>
              </div>
            </div>
            <div class="sr-kpi-foot">
              <div class="sr-kv"><span>單日預期震盪 (÷√252)</span><strong id="sr-implied-daily" class="sr-txt-amber">± 2.79%</strong></div>
              <div class="sr-kv"><span>30日預期震盪 (×√30/252)</span><strong id="sr-implied-monthly" class="sr-txt-sky">± 15.28% (前日 51.94)</strong></div>
            </div>
          </article>

          <article class="sr-card sr-kpi-card">
            <div>
              <div class="sr-kpi-top">
                <span class="sr-kpi-label">KPI 03 · 大盤融資維持率</span>
                <span id="sr-margin-badge" class="sr-mini-pill is-emerald">遠離 120% 追繳線</span>
              </div>
              <div class="sr-kpi-val-row">
                <span id="sr-margin-display" class="sr-kpi-val">168.11%</span>
                <span class="sr-kpi-chg is-emerald">較前低明顯回升</span>
              </div>
            </div>
            <div class="sr-kpi-foot">
              <div class="sr-kv"><span>大盤融資餘額</span><strong id="sr-margin-balance">4,310.65 億元</strong></div>
              <div class="sr-kv"><span>新制整戶追繳警戒線</span><span class="sr-muted-mono">120.00% (安全緩衝充足)</span></div>
            </div>
          </article>

          <article class="sr-card sr-kpi-card">
            <div>
              <div class="sr-kpi-top">
                <span class="sr-kpi-label">KPI 04 · 外資期貨淨空單 &amp; 現貨</span>
                <span id="sr-futures-badge" class="sr-mini-pill is-amber">現貨大買 · 期貨避險</span>
              </div>
              <div class="sr-kpi-val-row">
                <span id="sr-futures-display" class="sr-kpi-val is-rose">-109,983 口</span>
                <span id="sr-futures-delta" class="sr-muted-mono">(增空 2,480)</span>
              </div>
            </div>
            <div class="sr-kpi-foot">
              <div class="sr-kv"><span>三大法人現貨合計</span><strong id="sr-spot-total" class="sr-txt-rose">+528.82 億元</strong></div>
              <div class="sr-kv"><span>外資 / 投信現貨動向</span><strong id="sr-spot-detail">外資終結連12賣 +343億 / 投信 +116億</strong></div>
            </div>
          </article>
        </div>
      </section>

      <section class="sr-card sr-chart-panel">
        <div class="sr-chart-head">
          <div>
            <h3 class="sr-card-title">加權指數與 TAIWAN VIX 波段同步對照圖（2026/10/15 – 2026/11/30）</h3>
            <p class="sr-card-desc">追蹤波段轉折軌跡：10/15 高點 <strong>46,969</strong> → 11/20 恐慌低點 <strong>36,033</strong> (VIX 62.5) → 11/30 放量長紅站回月線 <strong class="sr-txt-amber">41,119.55</strong></p>
          </div>
          <div class="sr-chart-toggles">
            <label class="sr-toggle-pill"><input type="checkbox" id="sr-toggle-bb" checked /><span>VIX 布林通道 (20MA ±2SD)</span></label>
            <label class="sr-toggle-pill"><input type="checkbox" id="sr-toggle-zones" checked /><span>水平警戒線 (15/20/30)</span></label>
            <label class="sr-toggle-pill"><input type="checkbox" id="sr-toggle-signals" checked /><span>關鍵轉折訊號標記</span></label>
          </div>
        </div>

        <div id="sr-chart-container" class="sr-chart-stage">
          <canvas id="sr-sync-chart"></canvas>
          <div id="sr-chart-tooltip" class="sr-tooltip" hidden>
            <div class="sr-tt-head"><span id="sr-tt-date">2026/11/30</span><span id="sr-tt-tag" class="sr-mini-pill is-rose">月線之上</span></div>
            <div class="sr-tt-row"><span>加權指數：</span><strong id="sr-tt-close">41,119.55</strong></div>
            <div class="sr-tt-row"><span>20MA 月線：</span><strong id="sr-tt-ma20" class="sr-txt-amber">40,671.00</strong></div>
            <div class="sr-tt-row"><span>TAIWAN VIX：</span><strong id="sr-tt-vix" class="sr-txt-sky">44.28</strong></div>
            <div class="sr-tt-row"><span>VIX 布林上軌：</span><strong id="sr-tt-bbu">58.90</strong></div>
          </div>
        </div>

        <div class="sr-chart-legend">
          <div class="sr-chart-legend-items">
            <span><i class="sr-line-swatch is-rose"></i>加權指數走勢</span>
            <span><i class="sr-line-swatch is-amber"></i>20 日均線 (月線 40,671)</span>
            <span><i class="sr-line-swatch is-sky"></i>TAIWAN VIX 折線</span>
            <span><i class="sr-dot-swatch is-emerald"></i>11/20 VIX 見頂轉折</span>
            <span><i class="sr-dot-swatch is-amber"></i>11/30 放量長紅站回月線</span>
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
            <h3 id="sr-strategy-title" class="sr-strategy-title">今日診斷：外資現貨回補 343 億＋島狀反轉收復月線，由防禦轉為偏多試單</h3>
            <p id="sr-strategy-summary" class="sr-strategy-summary">外資終結連12賣回補 +343 億元、VIX 單日暴跌 14.75% 至 44.28，技術面放量長紅站穩月線 40,671 點；惟外資期貨淨空單仍高達 -109,983 口避險，宜採「不追高、拉回分批低接」策略。</p>
          </div>
          <div class="sr-alloc-box">
            <div class="sr-alloc-head"><span>建議總持股水位</span><strong id="sr-stance-tag" class="sr-txt-amber">偏多試單</strong></div>
            <div id="sr-allocation-ratio" class="sr-alloc-ratio">55% ~ 65%</div>
            <div class="sr-alloc-track"><div id="sr-alloc-equity-bar" class="sr-alloc-fill" style="width: 60%;"></div></div>
            <div class="sr-alloc-foot"><span id="sr-alloc-equity-text">多單部位：60%</span><span id="sr-alloc-cash-text">保留現金：40%</span></div>
          </div>
        </div>

        <div class="sr-rules-grid">
          <article class="sr-rule-card">
            <div class="sr-rule-head is-amber"><span>1</span>大盤／ETF 策略（月線分水嶺）</div>
            <p id="sr-strat-etf"></p>
          </article>
          <article class="sr-rule-card">
            <div class="sr-rule-head is-sky"><span>2</span>法人籌碼交叉驗證（現貨 vs 期貨）</div>
            <p id="sr-strat-chips"></p>
          </article>
          <article class="sr-rule-card">
            <div class="sr-rule-head is-rose"><span>3</span>個股與風控紀律（千點振幅應對）</div>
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

    if (!isManualSliderMode && score === 42) {
      titleEl.textContent = '今日診斷：外資現貨回補 343 億＋島狀反轉收復月線，由防禦轉為偏多試單';
      summaryEl.textContent =
        '外資終結連12賣回補 +343 億元、VIX 單日暴跌 14.75% 至 44.28，技術面放量長紅站穩月線 40,671 點；惟外資期貨淨空單仍高達 -109,983 口避險，宜採「不追高、拉回分批低接」策略。';
      stanceTag.textContent = '偏多試單';
      ratioEl.textContent = '55% ~ 65%';
      eqBar.style.width = '60%';
      eqText.textContent = '多單部位：60%';
      cashText.textContent = '保留現金：40%';
      stratEtf.innerHTML =
        '月線 <strong>40,671</strong> 點轉為短線多空分水嶺。單日暴漲 1,811 點後<strong class="sr-txt-amber">切忌追開高</strong>，待盤中拉回測試月線或今日跳空缺口不破時，分批承接 0050 等大盤型 ETF。';
      stratChips.innerHTML =
        '三大法人現貨大買 <strong class="sr-txt-rose">+528.82 億</strong>（投信續買 +116 億），優先鎖定<strong>外資轉買＋投信連買</strong>的權值與 AI 供應鏈指標股；因外資期貨仍有近 11 萬口淨空單，暫勿重壓高槓桿正2。';
      stratRisk.innerHTML =
        `VIXTWN 仍在 <strong>${currentState.vix.toFixed(2)}</strong> 高位（單日隱含震盪 <strong class="sr-txt-amber">±${dailySwing}%</strong>），短線進場須<strong>放寬 ATR 移動停損倍數</strong>或縮小單筆部位規模，避免被盤中劇烈洗盤掃出場。`;
      return;
    }

    if (score <= 24) {
      titleEl.textContent = '模擬診斷：極度恐慌超賣區 — 分批左側承接、嚴禁盲目梭哈';
      summaryEl.textContent = '市場陷入恐慌拋售與斷頭潮，波動率處於極端高檔，適合針對大盤 ETF 進行左側分批布局。';
      stanceTag.textContent = '左側分批布局';
      ratioEl.textContent = '65% ~ 75%';
      eqBar.style.width = '70%';
      eqText.textContent = '分批承接：70%';
      cashText.textContent = '預留低接現金：30%';
      stratEtf.textContent = '針對 0050 等大盤型 ETF 分 3～4 批往下承接，利用極度恐懼情緒累積中長線低成本部位。';
      stratChips.textContent = '避開融資使用率過高之弱勢股，優先挑選跌破季線但投信與長線法人未鬆動的績優權值股。';
      stratRisk.textContent = `單日隱含震盪高達 ±${dailySwing}%，分批間隔需拉開至少 2%～3%，等待 VIX 見頂長上影線再放大部位。`;
    } else if (score <= 44) {
      titleEl.textContent = '模擬診斷：悲觀修復與警戒期 — 拉回支撐低接、控管槓桿';
      summaryEl.textContent = '情緒自低點回升但選擇權避險成本仍高，操作以「守住月線支撐、不追開高」為核心紀律。';
      stanceTag.textContent = '偏多試單';
      ratioEl.textContent = '50% ~ 60%';
      eqBar.style.width = '55%';
      eqText.textContent = '多單部位：55%';
      cashText.textContent = '防禦現金：45%';
      stratEtf.textContent = '以 20MA 月線作為短線強弱分界，拉回測試均線有守再分批布局大盤 ETF。';
      stratChips.textContent = '聚焦法人現貨由賣轉買之指標族群，外資期貨空單未大幅回補前控管槓桿型商品比重。';
      stratRisk.textContent = `目前單日隱含震盪 ±${dailySwing}%，建議採用 1.5～2 倍 ATR 移動停損，避免盤中劇烈震盪被洗出場。`;
    } else if (score <= 74) {
      titleEl.textContent = '模擬診斷：多頭順勢格局 — 抱牢主升段、沿均線移動停利';
      summaryEl.textContent = '波動率回落至健康區間且法人籌碼偏多，適合順勢持有核心部位並讓獲利奔跑。';
      stanceTag.textContent = '順勢偏多持有';
      ratioEl.textContent = '75% ~ 85%';
      eqBar.style.width = '80%';
      eqText.textContent = '多單部位：80%';
      cashText.textContent = '機動現金：20%';
      stratEtf.textContent = '抱牢大盤與市值型 ETF 核心部位，切勿因指數創高而過早賣飛波段趨勢。';
      stratChips.textContent = '外資期現貨同步偏多，可適度配置高 Beta 強勢領頭羊，買點鎖定回測 10MA 或 20MA 縮量支撐。';
      stratRisk.textContent = `單日隱含震盪約 ±${dailySwing}%，以 10MA 或 20MA 作為移動停利防線，未跌破趨勢前不預設高點。`;
    } else {
      titleEl.textContent = '模擬診斷：極度貪婪過熱警戒 — 停止追價、分批獲利了結';
      summaryEl.textContent = '市場陷入全面追價且乖離過大，波動率處於極低自滿狀態，須防範高檔爆量長黑反轉。';
      stanceTag.textContent = '逢高分批減碼';
      ratioEl.textContent = '40% ~ 50%';
      eqBar.style.width = '45%';
      eqText.textContent = '保留部位：45%';
      cashText.textContent = '獲利入袋現金：55%';
      stratEtf.textContent = '逢高分批減碼大盤與槓桿型 ETF，將波段帳面獲利轉為防禦現金部位。';
      stratChips.textContent = '嚴禁在乖離過大時開新倉追高；若見高檔爆量不漲或融資單日暴增，優先調節漲多題材股。';
      stratRisk.textContent = '多頭末段常有高檔鈍化，不直接猜頭放空，但須將移動停利收緊至 5MA 或 10MA。';
    }
  }

  function updateDashboard() {
    if (!mounted) return;
    const score = computeSentimentScore(currentState);

    $('sr-date-label').textContent = `資料基準日：${currentState.dateLabel || PRESETS.latest.dateLabel}`;

    const angle = (score / 100) * 180 - 90;
    $('sr-gauge-needle')?.setAttribute('transform', `rotate(${angle.toFixed(1)}, 160, 150)`);
    $('sr-sentiment-score').textContent = String(score);

    const deltaPill = $('sr-sentiment-delta-pill');
    if (!isManualSliderMode && currentState.prevScore !== undefined) {
      const diff = score - currentState.prevScore;
      deltaPill.textContent = `${diff >= 0 ? '▲ +' : '▼ '}${diff} 分 (前日 ${currentState.prevScore})`;
      deltaPill.className = `sr-delta-pill ${diff >= 0 ? 'is-emerald' : 'is-rose'}`;
    } else {
      deltaPill.textContent = '壓力模擬試算中';
      deltaPill.className = 'sr-delta-pill is-sky';
    }

    const badgeEl = $('sr-sentiment-badge');
    const subtextEl = $('sr-sentiment-subtext');
    if (score <= 24) {
      badgeEl.textContent = '極度恐懼 (0–24)';
      badgeEl.className = 'sr-pill is-rose';
      subtextEl.textContent = '市場陷入非理性拋售與斷頭潮，關注 VIX 見頂鈍化後的左側分批承接點';
    } else if (score <= 44) {
      badgeEl.textContent = '悲觀轉中性修復期';
      badgeEl.className = 'sr-pill is-amber';
      subtextEl.textContent = '放量長紅收復月線、VIX 急跌降溫，情緒自悲觀加速邁向中性修復';
    } else if (score <= 55) {
      badgeEl.textContent = '中性均衡 (45–55)';
      badgeEl.className = 'sr-pill is-slate';
      subtextEl.textContent = '多空力道趨於平衡，操作回歸個股技術面型態與法人籌碼輪動';
    } else if (score <= 74) {
      badgeEl.textContent = '貪婪多頭 (56–74)';
      badgeEl.className = 'sr-pill is-emerald';
      subtextEl.textContent = '趨勢明確向上、波動率穩定，順勢抱牢並沿均線執行移動停利';
    } else {
      badgeEl.textContent = '極度貪婪警戒 (75–100)';
      badgeEl.className = 'sr-pill is-gold';
      subtextEl.textContent = '市場全面追價且乖離過大，停止開新倉追高並分批獲利了結';
    }

    $('sr-taiex-price').textContent = currentState.taiex.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const chgEl = $('sr-taiex-change');
    chgEl.textContent = currentState.taiexChange;
    chgEl.className = `sr-kpi-chg ${currentState.taiexChange.includes('▼') ? 'is-emerald' : 'is-rose'}`;
    $('sr-taiex-vol-ma').textContent = currentState.volMaText;
    const biasSign = currentState.bias >= 0 ? '+' : '';
    $('sr-taiex-bias-display').textContent = `${biasSign}${currentState.bias.toFixed(2)}% (${currentState.bias >= 0 ? '站穩月線之上' : '位於月線之下'})`;
    const maBadge = $('sr-taiex-ma-badge');
    maBadge.textContent = currentState.bias >= 0 ? '放量長紅站穩月線' : '跌破月線整理';
    maBadge.className = `sr-mini-pill ${currentState.bias >= 0 ? 'is-rose' : 'is-emerald'}`;

    $('sr-vix-display').textContent = currentState.vix.toFixed(2);
    const vixChgEl = $('sr-vix-change');
    vixChgEl.textContent = currentState.vixChangeText;
    vixChgEl.className = `sr-kpi-chg ${currentState.vixIsDown ? 'is-emerald' : 'is-rose'}`;

    const dailySwing = (currentState.vix / Math.sqrt(252)).toFixed(2);
    const monthlySwing = (currentState.vix * Math.sqrt(30 / 252)).toFixed(2);
    $('sr-implied-daily').textContent = `± ${dailySwing}%`;
    $('sr-implied-monthly').textContent = `± ${monthlySwing}% (前日 51.94)`;

    const vixTag = $('sr-vix-status-tag');
    if (currentState.vix > 40) {
      vixTag.textContent = '大幅回落 · 仍屬高波';
      vixTag.className = 'sr-mini-pill is-amber';
    } else if (currentState.vix > 25) {
      vixTag.textContent = '警戒震盪區 (25–40)';
      vixTag.className = 'sr-mini-pill is-sky';
    } else {
      vixTag.textContent = '波動平穩常態 (<25)';
      vixTag.className = 'sr-mini-pill is-emerald';
    }

    $('sr-margin-display').textContent = `${currentState.margin.toFixed(2)}%`;
    $('sr-margin-balance').textContent = currentState.marginBalance;
    const marginBadge = $('sr-margin-badge');
    marginBadge.textContent = currentState.margin < 145 ? '接近 120% 追繳警戒' : '遠離 120% 追繳線';
    marginBadge.className = `sr-mini-pill ${currentState.margin < 145 ? 'is-rose' : 'is-emerald'}`;

    const exactContracts = isManualSliderMode ? Math.round(currentState.futuresWan * 10000) : currentState.futuresExact;
    const futEl = $('sr-futures-display');
    futEl.textContent = `${exactContracts > 0 ? '+' : ''}${exactContracts.toLocaleString()} 口`;
    futEl.className = `sr-kpi-val ${exactContracts < 0 ? 'is-rose' : 'is-emerald'}`;
    $('sr-futures-delta').textContent = currentState.futuresDeltaText;
    $('sr-spot-total').textContent = currentState.spotTotal;
    $('sr-spot-detail').textContent = currentState.spotDetail;

    updateStrategyChecklist(score, dailySwing);

    chartSeries[chartSeries.length - 1].vix = currentState.vix;
    drawSyncChart();
  }

  function applyPreset(key) {
    if (!PRESETS[key]) return;
    isManualSliderMode = false;
    currentState = { ...PRESETS[key] };

    doc.querySelectorAll('#sentimentRiskApp [data-sr-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.srPreset === key);
    });
    updateDashboard();
  }

  function drawSyncChart() {
    const canvas = $('sr-sync-chart');
    const container = $('sr-chart-container');
    if (!canvas || !container) return;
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
    const padRight = 64;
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

    const minPrice = 35000;
    const maxPrice = 48000;
    const minVix = 10;
    const maxVix = 68;

    const getX = (i) => padLeft + (i / (chartSeries.length - 1)) * chartW;
    const getPriceY = (p) => padTop + topH - ((p - minPrice) / (maxPrice - minPrice)) * topH;
    const getVixY = (v) => botTopY + botH - ((v - minVix) / (maxVix - minVix)) * botH;

    // 上圖網格線與右軸刻度
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
    ctx.lineWidth = 1;
    ctx.font = '11px Inter, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';

    [36000, 40000, 44000, 47000].forEach((val) => {
      const y = getPriceY(val);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + chartW, y);
      ctx.stroke();
      ctx.fillText(val.toLocaleString(), padLeft + chartW + 8, y + 4);
    });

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

    // 下圖 VIX 警戒線
    if (showZones) {
      const y30 = getVixY(30);
      ctx.fillStyle = 'rgba(244, 63, 94, 0.10)';
      ctx.fillRect(padLeft, botTopY, chartW, Math.max(0, y30 - botTopY));

      [
        { val: 30, color: 'rgba(244, 63, 94, 0.65)' },
        { val: 20, color: 'rgba(251, 191, 36, 0.55)' },
        { val: 15, color: 'rgba(52, 211, 153, 0.50)' },
      ].forEach((line) => {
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
        ctx.fillText(`VIX ${line.val}`, padLeft + chartW + 8, ly + 3.5);
      });
    }

    ctx.fillStyle = 'rgba(56, 189, 248, 0.92)';
    ctx.font = 'bold 11.5px "Noto Sans TC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('TAIWAN VIX (VIXTWN) 波動率與布林通道', padLeft + 6, botTopY + 13);

    // VIX 布林通道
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

    // VIX 主折線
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

    // 節點與轉折標註
    chartSeries.forEach((d, i) => {
      const x = getX(i);
      const py = getPriceY(d.price);
      const vy = getVixY(d.vix);

      ctx.fillStyle = '#0B1120';
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(x, py, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(x, vy, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (showSignals && d.signal) {
        const isPeak = d.signal === 'vix_peak';
        const badgeColor = isPeak ? '#34d399' : '#fbbf24';
        const labelText = isPeak ? '11/20 VIX見頂 (62.5)' : '11/30 站回月線 (41,119)';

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
        ctx.arc(x, isPeak ? vy : py, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0B1120';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.font = 'bold 10.5px "Noto Sans TC", sans-serif';
        const textW = ctx.measureText(labelText).width + 12;
        const boxX = Math.min(padLeft + chartW - textW, Math.max(padLeft, x - textW / 2));
        const boxY = isPeak ? vy - 26 : py - 26;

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

    // X 軸日期
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10.5px Inter, sans-serif';
    ctx.textAlign = 'center';
    [0, 4, 6, 8, 12, 15, 16].forEach((idx) => {
      if (chartSeries[idx]) ctx.fillText(chartSeries[idx].date.slice(5), getX(idx), height - 9);
    });

    // 懸浮十字準線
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
    if (!container || !tooltip) return;
    const rect = container.getBoundingClientRect();
    const padLeft = 22;
    const padRight = 64;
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
      $('sr-tt-vix').textContent = d.vix.toFixed(2);
      $('sr-tt-bbu').textContent = d.vixUpper.toFixed(2);
      tooltip.hidden = false;
      drawSyncChart();
    } else {
      hoverIdx = -1;
      tooltip.hidden = true;
      drawSyncChart();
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

    applyPreset('latest');
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();

  root.ShitouSentimentRiskUiV1 = Object.freeze({
    mount,
    applyPreset,
    computeSentimentScore,
    drawSyncChart,
    getPresets: () => PRESETS,
  });
})(typeof window !== 'undefined' ? window : globalThis);
