/* 明日當沖 V2（當沖多 / 當沖空）前端快速掃描、MACD+ 卡片渲染、當日瀏覽器快取與圖片報告模組 */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const LAST_DIR_KEY = 'shitou_daytrade_v2_last_dir';
  const EXCLUDED_INDUSTRIES = new Set(['金融保險', '金融業', '生技醫療', '生技醫療業']);

  const state = {
    running: false,
    abortRequested: false,
    activeDirection: 'long',
    lastReports: { long: null, short: null },
    forceRescan: { long: false, short: false },
  };

  const $ = (id) => doc.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function cacheKeyFor(dir) {
    return dir === 'short' ? 'daytrade_short_v5' : 'daytrade_long_v5';
  }

  function dirLabel(dir) {
    return dir === 'short' ? '當沖空' : '當沖多';
  }

  function dirIcon(dir) {
    return dir === 'short' ? '📉' : '📈';
  }

  function rememberDir(dir) {
    state.activeDirection = dir === 'short' ? 'short' : 'long';
    try {
      root.localStorage?.setItem(LAST_DIR_KEY, state.activeDirection);
    } catch (_) {
      /* ignore */
    }
  }

  function recallDir() {
    try {
      const saved = root.localStorage?.getItem(LAST_DIR_KEY);
      if (saved === 'short' || saved === 'long') return saved;
    } catch (_) {
      /* ignore */
    }
    return 'long';
  }

  async function fetchJsonNoStore(relPath) {
    const res = await fetch(`${relPath}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`無法載入 ${relPath}（HTTP ${res.status}）`);
    return res.json();
  }

  function setProgress(pct, text) {
    const bar = $('dayTradeProgressBar');
    const txt = $('dayTradeProgressText');
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (txt && text !== undefined) txt.textContent = text;
  }

  function showError(msg) {
    const err = $('dayTradeError');
    if (!err) return;
    if (!msg) {
      err.style.display = 'none';
      err.textContent = '';
    } else {
      err.style.display = 'block';
      err.textContent = msg;
    }
  }

  function setButtonsBusy(running, dir) {
    const longBtn = $('dayTradeLongButton');
    const shortBtn = $('dayTradeShortButton');
    const stopBtn = $('dayTradeStopButton');
    if (longBtn) {
      longBtn.disabled = running;
      longBtn.classList.toggle('is-active', dir === 'long');
      longBtn.textContent = running && dir === 'long' ? '⏳ 掃描當沖多中...' : '📈 當沖多';
    }
    if (shortBtn) {
      shortBtn.disabled = running;
      shortBtn.classList.toggle('is-active', dir === 'short');
      shortBtn.textContent = running && dir === 'short' ? '⏳ 掃描當沖空中...' : '📉 當沖空';
    }
    if (stopBtn) {
      stopBtn.disabled = !running;
      stopBtn.classList.add('show');
    }
  }

  function jumpToStock(code) {
    const input = $('stockInput');
    if (input) input.value = String(code);
    root.ShitouWorkspaceV831?.select?.('stock');
    if (typeof root.analyzeStock === 'function') {
      setTimeout(() => root.analyzeStock(), 40);
    }
  }

  function fmtPrice(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1000) return n.toFixed(0);
    if (n >= 100) return n.toFixed(1);
    return n.toFixed(2);
  }

  function computeMarketRegime(Engine, taiexDoc, rows) {
    const series = Array.isArray(taiexDoc?.dailySeries) ? taiexDoc.dailySeries : [];
    const closes = series.map((b) => Number(b?.close)).filter((n) => Number.isFinite(n) && n > 0);
    let taiexBelow20ma = false;
    let taiexClose = null;
    let taiexMa20 = null;
    if (closes.length >= 20) {
      taiexClose = closes[closes.length - 1];
      const last20 = closes.slice(-20);
      taiexMa20 = last20.reduce((s, v) => s + v, 0) / 20;
      taiexBelow20ma = taiexClose < taiexMa20;
    }
    let advCount = 0;
    let decCount = 0;
    for (const r of rows) {
      const pct = Number(r?.pct);
      if (!Number.isFinite(pct)) continue;
      if (pct > 0) advCount += 1;
      else if (pct < 0) decCount += 1;
    }
    const regime = Engine.checkMarketShortRegime({ taiexBelow20ma, advCount, decCount });
    return { ...regime, taiexClose, taiexMa20, taiexBelow20ma, advCount, decCount };
  }

  function resolveDayTradeAction(item, dir) {
    const isShort = dir === 'short';
    const ev = item?.evalResult || {};
    const pct = Number(item?.pct);
    const bias20Atr = Number(ev.metricsV5?.bias20Atr);
    const model = String(ev.model || '').toUpperCase();
    if (isShort) {
      const waitBounce =
        ev.actionTag === 'WAIT_BOUNCE' ||
        model === 'S1' ||
        (Number.isFinite(pct) && pct >= 4.0);
      if (waitBounce) {
        return { tag: 'WAIT_BOUNCE', label: '等反彈放空', pillCls: 'is-wait', textCls: 'is-wait' };
      }
      return { tag: 'SHORT', label: '破低放空 SHORT', pillCls: 'is-short', textCls: 'is-short' };
    }
    const waitPullback =
      ev.actionTag === 'WAIT_PULLBACK' ||
      model === 'L2' ||
      (Number.isFinite(pct) && pct >= 5.5) ||
      (Number.isFinite(bias20Atr) && bias20Atr >= 2.2);
    if (waitPullback) {
      return { tag: 'WAIT_PULLBACK', label: '等回測低接', pillCls: 'is-wait', textCls: 'is-wait' };
    }
    return { tag: 'BUY', label: '直接進場 BUY', pillCls: 'is-buy', textCls: 'is-buy' };
  }

  function buildCardHtml(item, idx, dir) {
    const isShort = dir === 'short';
    const ev = item.evalResult;
    const action = resolveDayTradeAction(item, dir);
    const gradeChar = ev.gradeChar || 'B';
    const gradeCls = gradeChar === 'S' ? 's' : gradeChar === 'A' ? 'a' : 'b';
    const pct = Number(item.pct);
    const pctCls = Number.isFinite(pct) ? (pct > 0 ? 'ux-up' : pct < 0 ? 'ux-down' : '') : '';
    const pctText = Number.isFinite(pct) ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : '—';

    const levels = isShort ? ev.premarket_short_key_levels : ev.premarket_key_levels;
    const prevKeyLabel = isShort ? '前日低點' : '前日高點';
    const prevKeyVal = isShort ? levels['1_prev_low'] : levels['1_prev_high'];
    const hvnLabel = isShort ? '下方 HVN' : '上方 HVN';
    const hvnRaw = isShort ? levels['2_below_hvn_price'] : levels['2_overhead_hvn_price'];
    const hvnText = typeof hvnRaw === 'number' ? `${fmtPrice(hvnRaw)}（${levels.hvn_source_window || '20D'}）` : String(hvnRaw || '籌碼真空');
    const spaceVal = isShort ? levels.downside_space_pct : levels.overhead_space_pct;
    const spaceText = spaceVal === null || spaceVal === undefined ? '真空無壓' : `${Number(spaceVal).toFixed(2)}%`;

    const stopPts = levels['3_stop_loss_pts_06atr'];
    const refStop = levels.ref_stop_price_from_close;
    const maxLots = isShort
      ? levels.suggested_max_lots_3k_risk
      : (levels.suggested_max_lots_5k_risk ?? levels.suggested_max_lots_3k_risk);
    const riskBudgetText = isShort ? '單筆 3,000 元風險上限' : '單筆 5,000 元 (0.5%) 風險上限';
    const verTag = 'V5';
    const v4StopSub = !isShort && levels.target_1_half
      ? `${riskBudgetText}：${maxLots} 張｜+1.5R ${fmtPrice(levels.target_1_half)} / 保本 ${fmtPrice(levels.breakeven_stop)}`
      : `${riskBudgetText}：${maxLots} 張`;

    const bd = ev.breakdown || {};
    const d1 = bd['1_volatility_liquidity'] ?? 0;
    const d2 = isShort ? (bd['2_bear_trend_bb_breakdown'] ?? 0) : (bd['2_trend_bb_expansion'] ?? 0);
    const d3 = isShort ? (bd['3_weak_volume_price'] ?? 0) : (bd['3_volume_price_tension'] ?? 0);
    const d4 = isShort ? (bd['4_breakdown_hvn_downside'] ?? 0) : (bd['4_breakout_hvn_space'] ?? 0);
    const d5 = isShort ? (bd['5_chip_dump_cmf'] ?? 0) : (bd['5_chip_purity_cmf'] ?? 0);
    const bonus = bd.bonus ?? 0;
    const penalty = bd.penalty ?? 0;

    const tags = Array.isArray(ev.tags) ? ev.tags : [];
    const tagPills = tags
      .map((t) => `<span class="macdplus-tag">${esc(t)}</span>`)
      .join('');

    const dimLabels = isShort
      ? [
          ['波動流動(20)', d1],
          ['空頭擴張(20)', d2],
          ['弱勢量價(20)', d3],
          ['破底真空(20)', d4],
          ['籌碼倒貨(20)', d5],
        ]
      : [
          ['波動流動(20)', d1],
          ['趨勢擴張(20)', d2],
          ['量價張力(20)', d3],
          ['突破真空(20)', d4],
          ['籌碼純度(20)', d5],
        ];

    const dimHtml = dimLabels
      .map(([lbl, val]) => `<span>${esc(lbl)}：<strong>${val}</strong></span>`)
      .join('');
    const bonusHtml = bonus > 0 ? `<span>加分：<strong>+${bonus}</strong></span>` : '';
    const penaltyHtml = penalty < 0 ? `<span>扣分：<strong>${penalty}</strong></span>` : '';
    const summaryText = [
      `${dirIcon(dir)} ${dirLabel(dir)} ${verTag}｜${action.label}｜${ev.grade || ''}`,
      `${prevKeyLabel} ${fmtPrice(prevKeyVal)} / ${hvnLabel} ${hvnText}（空間 ${spaceText}）`,
      `${v4StopSub}`,
      ...tags,
    ].filter(Boolean).join('｜');

    return `
      <article class="momentum-card macdplus-card ${gradeCls}" data-code="${esc(item.code)}" data-dir="${esc(dir)}">
        <div class="macdplus-card-head">
          <div class="macdplus-card-title-wrap">
            <span class="macdplus-rank">#${idx + 1}</span>
            <span class="momentum-badge ${gradeCls}">${esc(gradeChar)}級｜${Number(ev.final_score).toFixed(1)} 分</span>
            <strong class="momentum-name">${esc(item.code)} ${esc(item.name)}</strong>
            <span class="strategy-action-pill ${action.pillCls}">${esc(action.label)}</span>
            <span class="macdplus-tag">${esc(item.market === 'TPEX' || item.market === 'TPEx' ? '上櫃' : '上市')}${item.industry ? `・${esc(item.industry)}` : ''}</span>
            <span class="macdplus-tag macdplus-cap-tag">${dirIcon(dir)} ${dirLabel(dir)} ${verTag}</span>
            ${tagPills}
          </div>
          <button type="button" class="mini-btn macdplus-jump-btn" data-open-code="${esc(item.code)}">🔎 查個股詳情</button>
        </div>
        <div class="macdplus-metrics-grid">
          <div class="momentum-metric">
            <div class="k">最新收盤</div>
            <div class="v">${fmtPrice(item.close)} <small class="${pctCls}">${pctText}</small></div>
            <div class="macdplus-sub">ATR(5) ${Number(item.atr5Pct || 0).toFixed(2)}%｜操作：<span class="strategy-action-text ${action.textCls}">${esc(action.label)}</span></div>
          </div>
          <div class="momentum-metric">
            <div class="k">${prevKeyLabel} / ${hvnLabel}</div>
            <div class="v">${fmtPrice(prevKeyVal)} / ${esc(typeof hvnRaw === 'number' ? fmtPrice(hvnRaw) : '真空')}</div>
            <div class="macdplus-sub">${esc(hvnText)}｜空間 ${esc(spaceText)}</div>
          </div>
          <div class="momentum-metric">
            <div class="k">${isShort ? '0.6×ATR 停損與部位' : 'V5 停損(1~2.2%)與 +1.5R 目標'}</div>
            <div class="v">${Number(stopPts).toFixed(2)} 點（${fmtPrice(refStop)}）</div>
            <div class="macdplus-sub">${esc(v4StopSub)}</div>
          </div>
          <div class="momentum-metric">
            <div class="k">成交額 / 量比</div>
            <div class="v">${Number(item.turnoverYi || 0).toFixed(1)} 億（${Number(item.volRatio || 0).toFixed(2)}x）</div>
            <div class="macdplus-sub">5日均量 ${Math.round(item.volMa5Lots || 0).toLocaleString('zh-TW')} 張｜上限 ${maxLots} 張</div>
          </div>
        </div>
        <div class="macdplus-score-pills">
          ${dimHtml}${bonusHtml}${penaltyHtml}
        </div>
        <div class="macdplus-summary">${esc(summaryText)}</div>
      </article>
    `;
  }

  function renderResult(report) {
    const section = $('dayTradeResult');
    if (!section) return;
    section.style.display = 'block';

    const dir = report.direction === 'short' ? 'short' : 'long';
    const isShort = dir === 'short';

    const titleEl = $('dayTradeHeroTitle') || section.querySelector(':scope > section.panel > .section-title');
    if (titleEl) {
      titleEl.textContent = isShort
        ? '📉 當沖空 V5｜核心盯盤 Top 3（S1隔日沖避雷針／S2破線轉空）'
        : '📈 當沖多 V5｜核心盯盤 Top 3（L1突破／L2回測收斂）';
    }

    const metaEl = $('dayTradeMeta');
    if (metaEl) {
      const counts = report.gradeCounts || { S: 0, A: 0, B: 0 };
      const verLabel = 'V5';
      const regimeStr =
        isShort && report.marketRegime
          ? `｜大盤空方濾網：${report.marketRegime.level}（${report.marketRegime.advice}）`
          : '';
      metaEl.textContent = `行情基準：${report.tradeDateIso || report.tradeDate}｜${dirIcon(dir)} ${dirLabel(dir)} ${verLabel}｜初選 ${report.totalQualified} 檔 → HVN≥2x 通過 ${report.passedRrCount ?? report.top.length} 檔 → 核心盯盤 ${report.top.length} 檔（S ${counts.S} / A ${counts.A} / B ${counts.B}）${regimeStr}`;
    }

    const setVal = (id, val) => {
      const el = $(id);
      if (el) el.textContent = String(val);
    };
    setVal('dayTradeUniverseCount', report.totalUniverse ?? '—');
    setVal('dayTradePreFilterCount', report.preFiltered ?? '—');
    setVal('dayTradeScannedCount', report.deepScanned ?? '—');
    setVal('dayTradeQualifiedCount', report.totalQualified ?? 0);

    const auditEl = $('dayTradeAudit');
    if (auditEl) {
      const counts = report.gradeCounts || { S: 0, A: 0, B: 0 };
      const rejectStr = report.rejectCounts
        ? Object.entries(report.rejectCounts)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([k, v]) => `${k}：${v} 檔`)
            .join('｜')
        : '';
      auditEl.textContent = `全市場 ${report.totalUniverse ?? '—'} 檔 → 流動性初篩 ${report.preFiltered ?? '—'} 檔 → 深入評估 ${report.deepScanned ?? '—'} 檔 → 入選 ${report.totalQualified ?? 0} 檔（S ${counts.S} / A ${counts.A} / B ${counts.B}）。${rejectStr ? `\n淘汰統計：${rejectStr}` : ''}`;
    }

    const listEl = $('dayTradeList');
    if (!listEl) return;

    if (!report.top || !report.top.length) {
      const extraHint =
        isShort && report.marketRegime && report.marketRegime.level === 'C_SKIP_SHORT'
          ? `<br><strong>⚠️ 大盤強勢偏多（${esc(report.marketRegime.advice)}）</strong>，空方勝率偏低，建議改看「📈 當沖多」。`
          : '';
      listEl.innerHTML = `
        <div class="macdplus-empty">
          本交易日（${esc(report.tradeDateIso || report.tradeDate)}）沒有同時通過「${isShort ? '當沖空 V5（共同母池＋S1 隔日沖／避雷針／S2 帶量破線轉空＋HVN≥2x）' : '當沖多 V5（共同母池＋L1 強勢突破／L2 縮量回測＋HVN≥2x）'}」條件之標的。${extraHint}<br>
          本策略維持嚴格量化門檻，不會為了湊足名額而放寬條件；可展開上方「查看全市場篩選與淘汰原因統計」檢視當日漏斗。
        </div>
      `;
    } else {
      listEl.innerHTML = report.top.map((item, idx) => buildCardHtml(item, idx, dir)).join('');
      listEl.querySelectorAll('[data-open-code]').forEach((btn) => {
        btn.addEventListener('click', () => jumpToStock(btn.getAttribute('data-open-code')));
      });
    }

    const imgBtn = $('dayTradeV2ImageButton');
    if (imgBtn) {
      imgBtn.disabled = !report.top || !report.top.length;
    }
  }

  async function runDayTradeV2Scan(direction = 'long') {
    const dir = direction === 'short' ? 'short' : 'long';
    if (state.running) return;
    const Engine = root.ShitouDayTradeV2Engine;
    if (!Engine) {
      showError('當沖 V2 運算引擎尚未載入，請重新整理頁面。');
      return;
    }

    rememberDir(dir);
    const cache = root.ShitouScanCacheV1;
    const cacheKey = cacheKeyFor(dir);
    cache?.clearNotice?.('dayTradeResult');

    if (!state.forceRescan[dir] && root.ShitouPostCloseHubV1) {
      try {
        const shared = await root.ShitouPostCloseHubV1.getStrategyReport(dir === 'short' ? 'daytradeShort' : 'daytradeLong');
        if (shared?.report) {
          state.lastReports[dir] = shared.report;
          renderResult(shared.report);
          setProgress(
            100,
            `⚡ 已載入 ${shared.tradeDateIso} 證交所盤後共享資料｜${dirLabel(dir)} V5 核心 ${shared.report.top?.length || 0} 檔`
          );
          setButtonsBusy(false, dir);
          cache?.showNotice?.('dayTradeResult', {
            kind: 'restored',
            info: { dataDate: shared.tradeDateIso, savedAt: shared.generatedAt, summary: `證交所共享資料｜核心 ${shared.report.top?.length || 0} 檔` },
            onRescan: () => {
              state.forceRescan[dir] = true;
              runDayTradeV2Scan(dir);
            },
          });
          $('dayTradeResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      } catch {
        /* fallback to cache/live scan */
      }
    }

    if (!state.forceRescan[dir] && cache) {
      const hit = await cache.load(cacheKey);
      if (hit && hit.payload) {
        state.lastReports[dir] = hit.payload;
        renderResult(hit.payload);
        setProgress(
          100,
          `已載入今日${dirLabel(dir)}快取（${hit.payload.tradeDateIso || hit.payload.tradeDate}，入選 ${hit.payload.totalQualified} 檔）`
        );
        setButtonsBusy(false, dir);
        cache.showNotice('dayTradeResult', {
          kind: 'restored',
          info: hit.info,
          onRescan: () => {
            state.forceRescan[dir] = true;
            runDayTradeV2Scan(dir);
          },
        });
        $('dayTradeResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    state.forceRescan[dir] = false;

    state.running = true;
    state.abortRequested = false;
    showError('');
    setButtonsBusy(true, dir);
    setProgress(5, `正在載入全市場行情、法人籌碼與研究日 K 清單（${dirLabel(dir)} V2）...`);

    try {
      const [marketDoc, exclusionsDoc, chipsDoc, manifestDoc, taiexDoc, capitalDoc] = await Promise.all([
        root.ShitouPostCloseHubV1?.getDataset
          ? root.ShitouPostCloseHubV1.getDataset('data/market/latest.json')
          : fetchJsonNoStore('./data/market/latest.json'),
        fetchJsonNoStore('./data/market/scan-exclusions.json').catch(() => ({})),
        fetchJsonNoStore('./data/chips/stocks-latest.json').catch(() => ({ stocks: {} })),
        fetchJsonNoStore('./data/research/manifest.json'),
        fetchJsonNoStore('./data/index/TAIEX.json').catch(() => ({ dailySeries: [] })),
        fetchJsonNoStore('./data/market/company-capital.json').catch(() => ({ companies: {} })),
      ]);

      const rows = Array.isArray(marketDoc?.rows) ? marketDoc.rows : Object.values(marketDoc?.rows || {});
      const tradeDate = String(marketDoc?.tradeDate || '').replace(/-/g, '');
      const tradeDateIso = marketDoc?.tradeDateIso || (tradeDate.length === 8 ? `${tradeDate.slice(0, 4)}-${tradeDate.slice(4, 6)}-${tradeDate.slice(6, 8)}` : tradeDate);
      const chipsMap = chipsDoc?.stocks || {};
      const capitalMap = capitalDoc?.companies || {};
      const manifestStocks = manifestDoc?.stocks || {};

      const fullDeliverySet = new Set([
        ...(Array.isArray(exclusionsDoc?.twseCodes) ? exclusionsDoc.twseCodes : []),
        ...(Array.isArray(exclusionsDoc?.tpexCodes) ? exclusionsDoc.tpexCodes : []),
      ].map(String));
      const specialSet = new Set(
        (Array.isArray(exclusionsDoc?.specialCodes) ? exclusionsDoc.specialCodes : []).map(String)
      );

      // 全市場成交值排名（用於共同母池：成交值 >= 5億 或 前 100 名）
      const rankedByTv = rows
        .filter((r) => /^[1-9]\d{3}$/.test(String(r?.code || '')) && !String(r?.code || '').startsWith('91'))
        .map((r) => ({
          code: String(r.code),
          tv: Number(r?.tradeValue || r?.officialTradeValue || r?.estimatedTradeValue || Number(r?.close || 0) * Number(r?.volume || 0) || 0),
        }))
        .sort((a, b) => b.tv - a.tv);
      const turnoverRankMap = new Map();
      rankedByTv.forEach((x, idx) => turnoverRankMap.set(x.code, idx + 1));

      // 統計同細分族群強勢／轉弱家數（L1 須強勢 >= 2 檔、S2 須轉弱 >= 2 檔）
      const peersUp3ByInd = new Map();
      const peersDown3ByInd = new Map();
      const sectorStrongByInd = new Map();
      const sectorWeakByInd = new Map();
      for (const r of rows) {
        const code = String(r?.code || '');
        if (!/^[1-9]\d{3}$/.test(code)) continue;
        const ind = String(r?.industryName || r?.industry || chipsMap[code]?.ind || '').trim();
        if (!ind) continue;
        const pct = Number(r?.pct);
        const tv = Number(r?.tradeValue || r?.officialTradeValue || 0);
        if (!Number.isFinite(pct)) continue;
        if (pct >= 3.0) peersUp3ByInd.set(ind, (peersUp3ByInd.get(ind) || 0) + 1);
        if (pct <= -3.0) peersDown3ByInd.set(ind, (peersDown3ByInd.get(ind) || 0) + 1);
        if (pct >= 1.5 && tv >= 5e7) sectorStrongByInd.set(ind, (sectorStrongByInd.get(ind) || 0) + 1);
        if (pct <= -1.5 && tv >= 5e7) sectorWeakByInd.set(ind, (sectorWeakByInd.get(ind) || 0) + 1);
      }

      const marketRegime = computeMarketRegime(Engine, taiexDoc, rows);

      // 初篩：多空通用共同母池快速初篩（收盤>=20、量>=1000/3000張、成交值>=5億或前100名、排除處置／全額／ETF／DR）
      const candidates = [];
      const rejectCounts = {};
      const addReject = (reason) => {
        const key = String(reason || '未達標');
        rejectCounts[key] = (rejectCounts[key] || 0) + 1;
      };
      for (const r of rows) {
        const code = String(r?.code || '');
        if (!/^[1-9]\d{3}$/.test(code)) continue;
        if (code.startsWith('91')) continue; // DR
        if (fullDeliverySet.has(code) || specialSet.has(code)) {
          addReject('處置／全額交割排除');
          continue;
        }
        const ind = String(r?.industryName || r?.industry || chipsMap[code]?.ind || '').trim();

        const closePx = Number(r?.close || 0);
        const tv = Number(r?.tradeValue || r?.officialTradeValue || r?.estimatedTradeValue || closePx * Number(r?.volume || 0) || 0);
        const volShares = Number(r?.volume || 0);
        const lots = volShares / 1000;
        const tvRank = turnoverRankMap.get(code) || 9999;

        if (closePx < 20) {
          addReject('收盤價低於20元');
          continue;
        }
        const minLots = closePx >= 100 ? 1000 : 3000;
        if (lots < minLots) {
          addReject(`成交量低於${minLots}張`);
          continue;
        }
        if (tv < 5e8 && tvRank > 100) {
          addReject('成交值低於5億且未進前100名');
          continue;
        }

        const mEntry = manifestStocks[code];
        if (!mEntry || !mEntry.path || mEntry.ready === false) continue;

        candidates.push({ row: r, code, ind, tvRank, manifestPath: mEntry.path });
      }

      // 依成交額由高到低排，優先掃描流動性最佳的標的
      candidates.sort((a, b) => Number(b.row?.tradeValue || 0) - Number(a.row?.tradeValue || 0));

      setProgress(15, `全市場 ${rows.length} 檔 → 共同母池初篩 ${candidates.length} 檔，開始計算 ${dirLabel(dir)} V5 評分...`);

      const BATCH_SIZE = 18;
      const qualified = [];
      const gradeCounts = { S: 0, A: 0, B: 0 };
      let deepScanned = 0;

      for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
        if (state.abortRequested) break;
        const batch = candidates.slice(i, i + BATCH_SIZE);
        const batchResults = await Promise.all(
          batch.map(async (c) => {
            try {
              const res = await fetch(`./data/research/${c.manifestPath}`, { cache: 'force-cache' });
              if (!res.ok) return null;
              const docJson = await res.json();
              const series = Array.isArray(docJson?.dailySeries) ? docJson.dailySeries : [];
              if (series.length < 25) return null;

              const chipEntry = chipsMap[c.code] || null;
              const evalResult =
                dir === 'long' && typeof Engine.evaluateDaytradeLongV5 === 'function'
                  ? Engine.evaluateDaytradeLongV5({
                      quote: c.row,
                      dailySeries: series,
                      chipEntry,
                      capitalEntry: capitalMap[c.code] || null,
                      turnoverRank: c.tvRank,
                      sectorStrongCount: sectorStrongByInd.get(c.ind) || 1,
                      isDisposition: fullDeliverySet.has(c.code),
                      isFullCash: fullDeliverySet.has(c.code),
                    })
                  : dir === 'short' && typeof Engine.evaluateDaytradeShortV5 === 'function'
                  ? Engine.evaluateDaytradeShortV5({
                      quote: c.row,
                      dailySeries: series,
                      chipEntry,
                      capitalEntry: capitalMap[c.code] || null,
                      turnoverRank: c.tvRank,
                      sectorWeakCount: sectorWeakByInd.get(c.ind) || 1,
                      isDisposition: fullDeliverySet.has(c.code),
                      isFullCash: fullDeliverySet.has(c.code),
                      marketRegime,
                    })
                  : Engine.extractAndEvaluate({
                      direction: dir,
                      quote: c.row,
                      dailySeries: series,
                      chipEntry,
                      sectorPeersUp3: peersUp3ByInd.get(c.ind) || 0,
                      sectorPeersDown3: peersDown3ByInd.get(c.ind) || 0,
                      isDisposition: fullDeliverySet.has(c.code),
                      marketRegime,
                    });
              if (!evalResult) return null;

              const lastBar = series[series.length - 1];
              const last5 = series.slice(-5);
              const volMa5Lots =
                last5.reduce((s, b) => s + Number(b?.volume || 0) / 1000, 0) / Math.max(1, last5.length);
              const prev5 = series.slice(-6, -1);
              const prev5AvgLots =
                prev5.reduce((s, b) => s + Number(b?.volume || 0) / 1000, 0) / Math.max(1, prev5.length);
              const lastLots = Number(lastBar?.volume || 0) / 1000;
              const volRatio = evalResult.metricsV5?.volMed5Ratio ?? (prev5AvgLots > 0 ? lastLots / prev5AvgLots : 1);
              const tv = Number(c.row?.tradeValue || c.row?.officialTradeValue || 0);
              const turnoverYi = tv > 0 ? tv / 1e8 : (Number(c.row?.close || 0) * Number(c.row?.volume || 0)) / 1e8;
              const levels = dir === 'short' ? evalResult.premarket_short_key_levels : evalResult.premarket_key_levels;
              const closePx = Number(c.row?.close || lastBar?.close || 0);
              const atr5Pct =
                evalResult.metricsV5?.atr14Pct ??
                (closePx > 0 && levels && Number.isFinite(levels['3_stop_loss_pts_06atr'])
                  ? ((levels['3_stop_loss_pts_06atr'] / 0.6) / closePx) * 100
                  : 0);

              return {
                code: c.code,
                name: String(c.row?.name || c.code),
                market: String(c.row?.market || 'TWSE'),
                industry: c.ind,
                close: closePx,
                pct: Number(c.row?.pct),
                turnoverYi,
                volMa5Lots,
                volRatio,
                atr5Pct,
                evalResult,
              };
            } catch (_) {
              return null;
            }
          })
        );

        for (const item of batchResults) {
          if (!item) continue;
          deepScanned += 1;
          if (item.evalResult.eligible) {
            qualified.push(item);
            const g = item.evalResult.gradeChar;
            if (g === 'S' || g === 'A' || g === 'B') gradeCounts[g] += 1;
          } else if (item.evalResult.rejectReason) {
            addReject(item.evalResult.rejectReason);
          }
        }

        const done = Math.min(candidates.length, i + BATCH_SIZE);
        const pct = 15 + Math.round((done / Math.max(1, candidates.length)) * 82);
        setProgress(pct, `${dirLabel(dir)} ${dir === 'short' ? 'V2' : 'V5'} 掃描中：${done} / ${candidates.length} 檔（已入選 ${qualified.length} 檔）`);
      }

      if (state.abortRequested) {
        setProgress(0, `${dirLabel(dir)} 掃描已手動停止。`);
        return;
      }

      // 四、名單收斂排序（HVN 空間 >= 2x 停損 → 族群共振優先 → 距離關鍵價最近 → 核心 Top 3）
      const converged =
        typeof Engine.convergeDaytradeCoreV5 === 'function'
          ? Engine.convergeDaytradeCoreV5(qualified, dir, 3)
          : { core: qualified.slice(0, 3), allPassedRr: qualified, rrRejected: [] };
      if (converged.rrRejected.length) {
        rejectCounts['HVN空間未達預估停損2倍'] =
          (rejectCounts['HVN空間未達預估停損2倍'] || 0) + converged.rrRejected.length;
      }

      const coreCodeSet = new Set((converged.core || []).map((x) => x.code));
      const watchCandidates = [
        ...(converged.allPassedRr || []),
        ...(converged.rrRejected || []).map((r) => r?.item || r),
      ]
        .filter((x) => x && x.code && !coreCodeSet.has(x.code))
        .sort((a, b) => (b.evalResult?.final_score || 0) - (a.evalResult?.final_score || 0))
        .slice(0, 6)
        .map((x) => ({
          code: x.code,
          name: x.name,
          market: x.market,
          industry: x.industry || '',
          close: x.close,
          pct: x.pct,
          grade: x.evalResult?.gradeChar || 'B',
          score: Math.round((x.evalResult?.final_score || 0) * 100) / 100,
          model: x.evalResult?.model || '',
          modelLabel: x.evalResult?.modelLabel || '',
        }));

      const verLabel = 'V5';
      const report = {
        schema: dir === 'short' ? Engine.SCHEMA_SHORT_V5 : Engine.SCHEMA_LONG_V5,
        direction: dir,
        tradeDate,
        tradeDateIso,
        totalUniverse: rows.length,
        preFiltered: candidates.length,
        deepScanned,
        totalQualified: qualified.length,
        passedRrCount: converged.allPassedRr.length,
        gradeCounts,
        rejectCounts,
        marketRegime,
        top: converged.core,
        watchCandidates,
        completed: true,
      };

      state.lastReports[dir] = report;
      renderResult(report);
      setProgress(100, `✅ ${dirLabel(dir)} ${verLabel} 完成（${tradeDateIso}）：入選 ${qualified.length} 檔 → HVN≥2x 收斂核心 ${converged.core.length} 檔`);

      if (cache) {
        const info = await cache.save(cacheKey, report, {
          quality: true,
          summary: `${dirLabel(dir)} 入選 ${qualified.length} 檔`,
        });
        if (info) cache.showNotice('dayTradeResult', { kind: 'saved', info });
      }

      $('dayTradeResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showError(`當沖 V2 掃描失敗：${err?.message || err}`);
      setProgress(0, '掃描失敗');
    } finally {
      state.running = false;
      setButtonsBusy(false, dir);
    }
  }

  function stopDayTradeV2Scan() {
    if (state.running) {
      state.abortRequested = true;
      setProgress(0, '正在停止掃描...');
    }
  }

  async function restoreCachedDayTradeV2() {
    const cache = root.ShitouScanCacheV1;
    if (!cache || state.running) return false;
    const preferred = recallDir();
    const order = preferred === 'short' ? ['short', 'long'] : ['long', 'short'];
    for (const dir of order) {
      const hit = await cache.load(cacheKeyFor(dir));
      if (hit && hit.payload) {
        rememberDir(dir);
        state.lastReports[dir] = hit.payload;
        renderResult(hit.payload);
        setProgress(
          100,
          `已載入今日${dirLabel(dir)}快取（${hit.payload.tradeDateIso || hit.payload.tradeDate}，入選 ${hit.payload.totalQualified} 檔）`
        );
        setButtonsBusy(false, dir);
        cache.showNotice('dayTradeResult', {
          kind: 'restored',
          info: hit.info,
          onRescan: () => {
            state.forceRescan[dir] = true;
            runDayTradeV2Scan(dir);
          },
        });
        return true;
      }
    }
    return false;
  }

  function showDayTradeV2Image() {
    const dir = state.activeDirection === 'short' ? 'short' : 'long';
    const report = state.lastReports[dir];
    const msgEl = $('dayTradeImageMessage');
    if (!report || !report.top || !report.top.length) {
      if (msgEl) msgEl.textContent = '目前沒有可匯出的當沖 V2 候選清單，請先執行掃描。';
      return;
    }

    const isShort = dir === 'short';
    const items = report.top.slice(0, 8);
    const W = 1200;
    const headerH = 156;
    const rowH = 112;
    const footerH = 72;
    const H = headerH + items.length * rowH + footerH;

    const canvas = doc.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // 背景漸層（勝色 Kachi）
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#091026');
    bg.addColorStop(1, '#0e1736');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 頂部金箔橫線
    ctx.fillStyle = isShort ? '#34d399' : '#d8b35a';
    ctx.fillRect(0, 0, W, 6);

    // 標題
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 34px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(
      isShort ? '齊天大聖 QUANT Terminal V9.6｜📉 當沖空 V5（S1隔日沖／S2破線）排行' : '齊天大聖 QUANT Terminal V9.6｜📈 當沖多 V5（L1突破／L2回測）排行',
      44,
      62
    );

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '20px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    const counts = report.gradeCounts || { S: 0, A: 0, B: 0 };
    ctx.fillText(
      `資料日期：${report.tradeDateIso || report.tradeDate}｜入選 ${report.totalQualified} 檔（S ${counts.S} / A ${counts.A} / B ${counts.B}）｜顯示前 ${items.length} 名`,
      44,
      102
    );

    ctx.fillStyle = isShort ? '#6ee7b7' : '#e7c97a';
    ctx.font = '17px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(
      isShort
        ? '五構面 100 分制（波動流動 / 空頭擴張 / 弱勢量價 / 破底真空 / 籌碼倒貨）＋ 三基準線（前日低 / 下方HVN / 0.6×ATR停損）'
        : '五構面 100 分制（波動流動 / 趨勢擴張 / 量價張力 / 突破真空 / 籌碼純度）＋ 三基準線（前日高 / 上方HVN / 0.6×ATR停損）',
      44,
      134
    );

    items.forEach((item, idx) => {
      const y = headerH + idx * rowH;
      const ev = item.evalResult;
      const levels = isShort ? ev.premarket_short_key_levels : ev.premarket_key_levels;
      const prevKey = isShort ? levels['1_prev_low'] : levels['1_prev_high'];
      const hvnRaw = isShort ? levels['2_below_hvn_price'] : levels['2_overhead_hvn_price'];
      const hvnStr = typeof hvnRaw === 'number' ? fmtPrice(hvnRaw) : '真空';
      const spaceVal = isShort ? levels.downside_space_pct : levels.overhead_space_pct;
      const spaceStr = spaceVal === null || spaceVal === undefined ? '無壓' : `${Number(spaceVal).toFixed(1)}%`;

      // 卡片底框
      ctx.fillStyle = 'rgba(20, 31, 66, 0.92)';
      ctx.strokeStyle = ev.gradeChar === 'S' ? 'rgba(216, 179, 90, 0.65)' : 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(40, y + 6, W - 80, rowH - 14, 14);
      ctx.fill();
      ctx.stroke();

      // 名次 + 等級
      ctx.fillStyle = isShort ? '#6ee7b7' : '#f3d485';
      ctx.font = 'bold 26px "Noto Sans TC", sans-serif';
      ctx.fillText(`#${idx + 1}`, 62, y + 48);

      ctx.fillStyle = ev.gradeChar === 'S' ? '#d8b35a' : ev.gradeChar === 'A' ? '#38bdf8' : '#94a3b8';
      ctx.font = 'bold 22px "Noto Sans TC", sans-serif';
      ctx.fillText(`${ev.gradeChar}級`, 122, y + 48);

      // 代號名稱 + 操作標籤膠囊
      const action = resolveDayTradeAction(item, dir);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 26px "Noto Sans TC", sans-serif';
      const titleTxt = `${item.code} ${item.name}`;
      ctx.fillText(titleTxt, 190, y + 48);

      const pillX = Math.min(810, 190 + ctx.measureText(titleTxt).width + 18);
      ctx.font = 'bold 17px "Noto Sans TC", sans-serif';
      const pillW = ctx.measureText(action.label).width + 24;
      const isBuyPill = action.pillCls === 'is-buy';
      const isShortPill = action.pillCls === 'is-short';
      ctx.fillStyle = isBuyPill
        ? 'rgba(235, 87, 107, 0.24)'
        : isShortPill
        ? 'rgba(16, 185, 129, 0.22)'
        : 'rgba(245, 158, 11, 0.22)';
      ctx.strokeStyle = isBuyPill
        ? 'rgba(255, 117, 136, 0.72)'
        : isShortPill
        ? 'rgba(52, 211, 153, 0.72)'
        : 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(pillX, y + 25, pillW, 30, 8);
      else ctx.rect(pillX, y + 25, pillW, 30);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isBuyPill ? '#ffd5dc' : isShortPill ? '#a7f3d0' : '#fde68a';
      ctx.fillText(action.label, pillX + 12, y + 46);

      // 分數
      ctx.fillStyle = isShort ? '#34d399' : '#facc15';
      ctx.font = 'bold 28px "Noto Sans TC", sans-serif';
      ctx.fillText(`${Number(ev.final_score).toFixed(1)} 分`, 1020, y + 48);

      // 第二行：收盤 / 三基準線 / 部位
      const pctText = Number.isFinite(item.pct) ? `${item.pct >= 0 ? '+' : ''}${item.pct.toFixed(2)}%` : '—';
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '18px "Noto Sans TC", sans-serif';
      const line2 =
        `收盤 ${fmtPrice(item.close)} (${pctText}) ｜ ${isShort ? '前低' : '前高'} ${fmtPrice(prevKey)} ｜ HVN ${hvnStr} (${spaceStr}) ｜ 0.6ATR停損 ${Number(levels['3_stop_loss_pts_06atr']).toFixed(2)}點（參考 ${fmtPrice(levels.ref_stop_price_from_close)}｜上限 ${levels.suggested_max_lots_3k_risk}張）`;
      ctx.fillText(line2, 62, y + 84);
    });

    // 頁尾
    ctx.fillStyle = '#94a3b8';
    ctx.font = '16px "Noto Sans TC", sans-serif';
    ctx.fillText(
      '⚠️ 僅供盤前量價與籌碼研究參考，非投資建議；請依 08:55 試撮跳空與 5 分 K 訊號嚴守 0.6×ATR 停損紀律。',
      44,
      H - 26
    );

    const dataUrl = canvas.toDataURL('image/png');
    const modal = $('imagePreviewModal');
    const img = $('imagePreviewImg');
    const dl = $('imagePreviewDownloadLink');
    const meta = $('imagePreviewMeta');
    if (modal && img) {
      img.src = dataUrl;
      if (dl) {
        dl.href = dataUrl;
        dl.download = `齊天大聖_${dirLabel(dir)}V2_${report.tradeDate || 'report'}.png`;
      }
      if (meta) {
        meta.textContent = `${dirLabel(dir)} V2 圖片報告（${report.tradeDateIso || report.tradeDate}，前 ${items.length} 名）`;
      }
      modal.classList.add('show');
      if (msgEl) msgEl.textContent = `✅ 已生成${dirLabel(dir)} V2 圖片報告（前 ${items.length} 名）。`;
    }
  }

  root.ShitouDayTradeV2Ui = Object.freeze({
    run: runDayTradeV2Scan,
    runLong: () => runDayTradeV2Scan('long'),
    runShort: () => runDayTradeV2Scan('short'),
    stop: stopDayTradeV2Scan,
    restoreCached: restoreCachedDayTradeV2,
    showImage: showDayTradeV2Image,
    getState: () => state,
  });

  // 覆寫舊全域入口，確保外部按鈕與快取皆走 V2 引擎
  root.runDayTradeLongScanV2 = () => runDayTradeV2Scan('long');
  root.runDayTradeShortScanV2 = () => runDayTradeV2Scan('short');
  root.runDayTradeScanV1 = () => runDayTradeV2Scan('long');
  root.stopDayTradeScanV1 = stopDayTradeV2Scan;
  root.showDayTradeV2Image = showDayTradeV2Image;
})(typeof window !== 'undefined' ? window : globalThis);
