/* ============================================================================
 * 🔥 強勢飆股（平衡版 v2.1）— 前端掃描流程與互動介面 (strong-momentum-v21-ui.js)
 * ----------------------------------------------------------------------------
 * - 取代原有強勢飆股掃描 (runStrongStockScanV47 / stopStrongStockScanV47 / showStrongStockImageV47)
 * - 串接 ShitouStrongMomentumV21 (strong_momentum_v2_1)
 * - 採用與 MACD+ / AI篩選 / 主升段 v2.1 一致之卡片介面，並整合 ShitouScanCacheV1 ('strong_v21')
 * ============================================================================ */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const state = {
    running: false,
    abortRequested: false,
    lastReport: null,
  };

  function $(id) {
    return doc.getElementById(id);
  }

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setProgress(pct, text) {
    const bar = $('strongStockProgressBar');
    const txt = $('strongStockProgressText');
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (txt) txt.textContent = text || '';
  }

  function showError(msg) {
    const el = $('strongStockError');
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.style.display = 'block';
    } else {
      el.textContent = '';
      el.style.display = 'none';
    }
  }

  async function fetchJson(url, timeoutMs = 15000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchTaiexBars(targetDate) {
    try {
      const local = await fetchJson('./data/index/TAIEX.json', 10000);
      const bars = local?.dailySeries || local?.bars || local?.data || [];
      const lastDate = bars.length ? String(bars[bars.length - 1]?.date || '').slice(0, 10) : '';
      if (bars.length >= 60 && (!targetDate || lastDate >= targetDate)) return bars;
    } catch {
      /* fallback below */
    }
    try {
      const live = await fetchJson('https://vip-6-market-api.liu060703.workers.dev/?market=TAIEX', 12000);
      const bars = live?.dailySeries || live?.bars || live?.data || [];
      if (bars.length >= 60) return bars;
    } catch {
      /* fallback below */
    }
    try {
      const local = await fetchJson('./data/index/TAIEX.json', 8000);
      return local?.dailySeries || local?.bars || local?.data || [];
    } catch {
      return [];
    }
  }

  function buildAuditText(report) {
    const counts = report.rejectCounts || {};
    const topReasons = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([k, v]) => `${k}：${v} 檔`)
      .join('｜');
    const r = report.regime || {};
    const tracks = Array.isArray(r.allowedTracks) ? r.allowedTracks.join(' / ') : '—';
    return [
      `大盤燈號：${r.label || '—'}（單筆風險 ${Math.round((r.riskPerTrade || 0.01) * 1000) / 10}%｜單股上限 ${Math.round((r.maxSingleWeight || 0.15) * 100)}%｜硬乖離上限 ${r.biasHardCapAtr ?? '—'} ATR｜允許軌道：${tracks}）`,
      `掃描漏斗：全市場 ${report.totalUniverse} 檔 → 預篩 ${report.preFiltered} 檔 → 日K深度核對 ${report.deepScanned} 檔 → 強勢飆股 v2.1 入選 ${report.totalQualified} 檔（顯示 Top ${report.top.length}）`,
      `淘汰原因分佈：${topReasons || '無'}`,
    ].join('\n');
  }

  function trackShortLabel(item) {
    if (item.track === 'S_BUY') return 'S_BUY・初動點火';
    if (item.track === 'S_FLAG') return 'S_FLAG・縮量旗形';
    return 'S_WAIT・過熱分流';
  }

  function resolveActionMeta(actionTag) {
    if (actionTag === 'BUY') {
      return { label: '直接進場 BUY', pillCls: 'is-buy', textCls: 'is-buy' };
    }
    return { label: '等回測低接', pillCls: 'is-wait', textCls: 'is-wait' };
  }

  function renderCard(item, rankIdx) {
    const gradeCls = item.grade === 'S' ? 's' : item.grade === 'A' ? 'a' : 'b';
    const pctCls = item.pct > 0 ? 'ux-up' : item.pct < 0 ? 'ux-down' : '';
    const pctText = `${item.pct >= 0 ? '+' : ''}${Number(item.pct).toFixed(2)}%`;
    const action = resolveActionMeta(item.actionTag);
    const b = item.breakdown || {};
    const m = item.metrics || {};
    const sz = item.sizing || {};
    const resText = m.isBlueSky ? 'Blue-Sky 無壓' : `${item.resistance}`;

    return `
      <article class="momentum-card macdplus-card ${gradeCls}" data-code="${esc(item.code)}">
        <div class="macdplus-card-head">
          <div class="macdplus-card-title-wrap">
            <span class="macdplus-rank">#${rankIdx + 1}</span>
            <span class="momentum-badge ${gradeCls}">${esc(item.grade)}級｜${Number(item.score).toFixed(1)} 分</span>
            <strong class="momentum-name">${esc(item.code)} ${esc(item.name)}</strong>
            <span class="strategy-action-pill ${action.pillCls}">${esc(action.label)}</span>
            <span class="macdplus-tag">${item.market === 'TPEx' ? '上櫃' : '上市'}${item.industry ? `・${esc(item.industry)}` : ''}</span>
            <span class="macdplus-tag macdplus-cap-tag">${esc(trackShortLabel(item))}</span>
          </div>
          <button type="button" class="mini-btn macdplus-jump-btn" data-jump-code="${esc(item.code)}">🔎 查個股詳情</button>
        </div>
        <div class="macdplus-metrics-grid">
          <div class="momentum-metric">
            <div class="k">最新收盤</div>
            <div class="v">${esc(item.close)} <small class="${pctCls}">${pctText}</small></div>
            <div class="macdplus-sub">5日 ${item.ret5dPct >= 0 ? '+' : ''}${esc(item.ret5dPct)}%｜20日RS ${item.excessRet20Pct >= 0 ? '+' : ''}${esc(item.excessRet20Pct)}%</div>
          </div>
          <div class="momentum-metric">
            <div class="k">觸發參考 / 呼吸帶停損</div>
            <div class="v">${esc(m.triggerPrice)} / ${esc(m.stopLoss)}</div>
            <div class="macdplus-sub">${esc(m.stopDistAtr)} ATR (-${esc(m.stopDistPct)}%)｜1.5R ${esc(m.partialTakeProfitPrice)}</div>
          </div>
          <div class="momentum-metric">
            <div class="k">5日均成交值 / 量比</div>
            <div class="v">${esc(item.turnoverMa5Yi)} 億</div>
            <div class="macdplus-sub">5日中位 ${esc(item.volMed5Ratio)}x｜HVN ${esc(resText)}（RR ${esc(m.rrRatio)}x）</div>
          </div>
          <div class="momentum-metric">
            <div class="k">建議部位（百萬基準）</div>
            <div class="v">${esc(sz.lots)} 張</div>
            <div class="macdplus-sub">操作：<span class="strategy-action-text ${action.textCls}">${esc(action.label)}</span>｜上限 ${esc(m.maxAllowedGapUpPrice)}</div>
          </div>
        </div>
        <div class="macdplus-score-pills">
          <span>RS族群(25)：<strong>${esc(b.rsAndSector)}</strong></span>
          <span>動能OBV(25)：<strong>${esc(b.momentumAndObv)}</strong></span>
          <span>籌碼乾淨(25)：<strong>${esc(b.chipAndCleanliness)}</strong></span>
          <span>空間位階(25)：<strong>${esc(b.headroomAndPosition)}</strong></span>
          ${b.penalty < 0 ? `<span>異常扣分：<strong>${esc(b.penalty)}</strong></span>` : ''}
        </div>
        <div class="macdplus-summary">${esc(item.summary)}</div>
      </article>
    `;
  }

  function renderResult(report) {
    const box = $('strongStockResult');
    if (box) box.style.display = 'block';

    const meta = $('strongStockMeta');
    if (meta) {
      const r = report.regime || {};
      meta.textContent = `行情基準：${report.tradeDate}｜大盤燈號：${r.label || '—'}（單筆風險 ${Math.round((r.riskPerTrade || 0.01) * 1000) / 10}%｜單股上限 ${Math.round((r.maxSingleWeight || 0.15) * 100)}%）｜三軌分流＋100分平衡評分`;
    }

    const setVal = (id, val) => {
      const el = $(id);
      if (el) el.textContent = String(val);
    };
    setVal('strongUniverseCount', report.totalUniverse);
    setVal('strongPreFilterCount', report.preFiltered);
    setVal('strongScannedCount', report.deepScanned);
    setVal('strongQualifiedCount', report.totalQualified);

    const audit = $('strongStockAudit');
    if (audit) audit.textContent = buildAuditText(report);

    const list = $('strongStockList');
    if (list) {
      if (!report.top.length) {
        list.innerHTML = `<div class="macdplus-empty">本交易日（${esc(report.tradeDate)}）無符合強勢飆股 v2.1 硬門檻、三軌型態與評分門檻之標的。<br>可展開上方「查看全市場篩選與淘汰原因統計」檢視漏斗統計。</div>`;
      } else {
        list.innerHTML = report.top.map((item, idx) => renderCard(item, idx)).join('');
        list.querySelectorAll('[data-jump-code]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const code = btn.getAttribute('data-jump-code');
            const input = $('stockInput');
            if (input) input.value = code;
            if (typeof root.setWorkspaceV831 === 'function') root.setWorkspaceV831('stock');
            if (typeof root.analyzeStock === 'function') root.analyzeStock();
          });
        });
      }
    }

    const msg = $('strongStockMessage');
    if (msg) msg.textContent = '';
  }

  async function runStrongMomentumScanV21(opts = {}) {
    const Engine = root.ShitouStrongMomentumV21;
    if (!Engine) {
      showError('強勢飆股 v2.1 引擎模組尚未載入，請重新整理頁面。');
      return;
    }
    if (state.running) return;

    const forceRescan = opts === true || Boolean(opts?.force);
    if (!forceRescan && root.ShitouPostCloseHubV1) {
      try {
        const shared = await root.ShitouPostCloseHubV1.getStrategyReport('strong');
        if (shared?.report?.schema === Engine.SCHEMA) {
          state.lastReport = shared.report;
          showError('');
          renderResult(shared.report);
          root.ShitouScanCacheV1?.showNotice?.('strongStockResult', {
            kind: 'restored',
            info: { dataDate: shared.tradeDateIso, savedAt: shared.generatedAt, summary: `證交所共享資料｜入選 ${shared.report.totalQualified} 檔` },
            onRescan: () => runStrongMomentumScanV21({ force: true }),
          });
          setProgress(
            100,
            `⚡ 已載入 ${shared.tradeDateIso} 證交所盤後共享資料｜強勢飆股 v2.1 入選 ${shared.report.totalQualified} 檔（顯示 Top ${shared.report.top.length}）。`
          );
          $('strongStockResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      } catch {
        /* fallback to cache/live scan */
      }
    }
    if (!forceRescan && root.ShitouScanCacheV1) {
      try {
        const hit = await root.ShitouScanCacheV1.load('strong_v21');
        if (hit?.payload?.schema === Engine.SCHEMA) {
          state.lastReport = hit.payload;
          showError('');
          renderResult(hit.payload);
          root.ShitouScanCacheV1.showNotice('strongStockResult', {
            kind: 'restored',
            info: hit.info,
            onRescan: () => runStrongMomentumScanV21({ force: true }),
          });
          setProgress(
            100,
            `已從本機快取載入今日強勢飆股 v2.1 結果｜入選 ${hit.payload.totalQualified} 檔（顯示 Top ${hit.payload.top.length}）。`
          );
          $('strongStockResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      } catch {
        /* fallback to live scan */
      }
    }

    state.running = true;
    state.abortRequested = false;
    showError('');
    if (root.ShitouScanCacheV1) root.ShitouScanCacheV1.clearNotice('strongStockResult');

    const scanBtn = $('strongStockScanButton');
    const stopBtn = $('strongStockStopButton');
    if (scanBtn) {
      scanBtn.disabled = true;
      scanBtn.setAttribute('aria-busy', 'true');
    }
    if (stopBtn) stopBtn.disabled = false;

    try {
      setProgress(6, '載入最新盤後快照、加權指數與法人籌碼…');
      const [marketDoc, manifestDoc, chipsDoc] = await Promise.all([
        root.ShitouPostCloseHubV1?.getDataset
          ? root.ShitouPostCloseHubV1.getDataset('data/market/latest.json')
          : fetchJson('./data/market/latest.json', 15000),
        fetchJson('./data/research/manifest.json', 15000),
        fetchJson('./data/chips/stocks-latest.json', 15000).catch(() => ({ stocks: {} })),
      ]);

      const tradeDate = String(marketDoc?.tradeDateIso || marketDoc?.date || '').slice(0, 10);
      const taiexBars = await fetchTaiexBars(tradeDate);
      const regimeInfo = Engine.detectRegimeFromTaiex(taiexBars);

      const rows = Array.isArray(marketDoc?.rows) ? marketDoc.rows : [];
      const chipsStocks = chipsDoc?.stocks || {};
      const manifestItems = manifestDoc?.stocks || manifestDoc?.files || manifestDoc?.items || {};

      // 統計同族群強勢股家數（sectorStrongCount）
      const sectorStrongMap = new Map();
      for (const q of rows) {
        const ind = String(q?.industryName || q?.industry || chipsStocks[q?.code]?.ind || '').trim();
        if (!ind) continue;
        const pct = Number(q?.pct ?? q?.changePct ?? 0);
        if (pct >= 2.0) {
          sectorStrongMap.set(ind, (sectorStrongMap.get(ind) || 0) + 1);
        }
      }

      setProgress(16, `大盤 ${regimeInfo.label}｜預篩 ${rows.length} 檔流動性與資格…`);
      const rejectCounts = {};
      const prePassed = [];
      for (const q of rows) {
        const pre = Engine.checkPreFilterV21(q);
        if (!pre.pass) {
          rejectCounts[pre.reason] = (rejectCounts[pre.reason] || 0) + 1;
          continue;
        }
        const mInfo = manifestItems[q.code];
        const path = typeof mInfo === 'string' ? mInfo : mInfo?.path || `stocks/${q.code}.json`;
        prePassed.push({ quote: q, path });
      }

      const qualified = [];
      const BATCH_SIZE = 16;
      let done = 0;

      for (let i = 0; i < prePassed.length; i += BATCH_SIZE) {
        if (state.abortRequested) break;
        const slice = prePassed.slice(i, i + BATCH_SIZE);
        const loaded = await Promise.all(
          slice.map(async (item) => {
            const url = item.path.startsWith('data/') ? `./${item.path}` : `./data/research/${item.path}`;
            try {
              const docJson = await fetchJson(url, 12000);
              return { item, dailySeries: docJson?.dailySeries || docJson?.bars || [] };
            } catch {
              return { item, dailySeries: null };
            }
          })
        );

        for (const { item, dailySeries } of loaded) {
          if (!dailySeries || !dailySeries.length) {
            rejectCounts['缺少個股歷史日K'] = (rejectCounts['缺少個股歷史日K'] || 0) + 1;
            continue;
          }
          const chipEntry = chipsStocks[item.quote.code] || null;
          const ind = String(item.quote?.industryName || item.quote?.industry || chipEntry?.ind || '').trim();
          const sectorStrongCount = ind ? Math.max(1, sectorStrongMap.get(ind) || 1) : 1;

          const res = Engine.evaluateStrongMomentumV21({
            quote: item.quote,
            dailySeries,
            regimeInfo,
            chipEntry,
            sectorStrongCount,
          });
          if (res.eligible) {
            qualified.push(res);
          } else {
            const key = res.rejectReason || '未通過強勢飆股 v2.1';
            rejectCounts[key] = (rejectCounts[key] || 0) + 1;
          }
        }
        done += slice.length;
        const pct = 18 + Math.round((done / Math.max(1, prePassed.length)) * 80);
        setProgress(pct, `強勢飆股 v2.1 核對中：${done} / ${prePassed.length} 檔（已入選：${qualified.length} 檔）…`);
      }

      const ranked = Engine.rankStrongMomentumV21(qualified, 8);
      const report = {
        schema: Engine.SCHEMA,
        tradeDate,
        regime: {
          regime: regimeInfo.regime,
          label: regimeInfo.label,
          riskPerTrade: regimeInfo.riskPerTrade,
          maxSingleWeight: regimeInfo.maxSingleWeight,
          maxTotalExposure: regimeInfo.maxTotalExposure,
          biasSoftCapAtr: regimeInfo.biasSoftCapAtr,
          biasHardCapAtr: regimeInfo.biasHardCapAtr,
          allowedTracks: regimeInfo.allowedTracks,
          taiexClose: regimeInfo.taiexClose,
          taiexMa20: regimeInfo.taiexMa20,
          taiexMa60: regimeInfo.taiexMa60,
        },
        totalUniverse: rows.length,
        preFiltered: prePassed.length,
        deepScanned: done,
        totalQualified: ranked.all.length,
        aborted: state.abortRequested,
        rejectCounts,
        top: ranked.top,
        all: ranked.all,
      };

      state.lastReport = report;
      renderResult(report);
      if (root.ShitouScanCacheV1 && !state.abortRequested) {
        root.ShitouScanCacheV1
          .save('strong_v21', report, { quality: true, summary: `符合 ${ranked.all.length} 檔` })
          .then((info) => {
            if (info) root.ShitouScanCacheV1.showNotice('strongStockResult', { kind: 'saved', info });
          })
          .catch(() => {});
      }
      setProgress(
        100,
        state.abortRequested
          ? `已手動停止：已核對 ${done}/${prePassed.length} 檔，符合 ${ranked.all.length} 檔。`
          : `掃描完成｜大盤 ${regimeInfo.label}｜全市場 ${rows.length} 檔 → 預篩 ${prePassed.length} 檔 → 強勢飆股 v2.1 入選 ${ranked.all.length} 檔（顯示 Top ${ranked.top.length}）。`
      );
      $('strongStockResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showError(`強勢飆股 v2.1 掃描失敗：${err?.message || err}`);
      setProgress(0, '掃描中斷，請確認資料狀態後重試。');
    } finally {
      state.running = false;
      if (scanBtn) {
        scanBtn.disabled = false;
        scanBtn.removeAttribute('aria-busy');
      }
      if (stopBtn) stopBtn.disabled = true;
    }
  }

  function stopStrongMomentumScanV21() {
    if (state.running) state.abortRequested = true;
  }

  async function showStrongMomentumImageV21() {
    const Engine = root.ShitouStrongMomentumV21;
    const msg = $('strongStockMessage');
    if (!state.lastReport || !Engine) {
      if (msg) msg.textContent = '請先執行「強勢飆股 v2.1 掃描」，再產生 Top 8 圖片報告。';
      return;
    }
    const canvas = Engine.renderStrongMomentumInfographicCanvas(state.lastReport);
    if (!canvas) return;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const modal = $('imagePreviewModal');
    const img = $('imagePreviewImg');
    const title = $('imagePreviewTitle');
    const dl = $('imageDownloadLink');
    if (title) title.textContent = `🔥 強勢飆股（平衡版 v2.1）｜Top 8 圖片報告（${state.lastReport.tradeDate}）`;
    if (dl) {
      dl.href = url;
      dl.download = `強勢飆股v2.1_${state.lastReport.tradeDate}_Top8.png`;
    }
    if (img) img.src = url;
    if (modal) {
      modal.classList.add('show');
      modal.setAttribute('aria-hidden', 'false');
      doc.body.style.overflow = 'hidden';
    }
  }

  async function copyStrongMomentumTextV21() {
    const msg = $('strongStockMessage');
    if (!state.lastReport) {
      if (msg) msg.textContent = '請先執行「強勢飆股 v2.1 掃描」。';
      return;
    }
    const r = state.lastReport;
    const lines = [
      `🔥 強勢飆股（平衡版 v2.1）｜Top ${r.top.length} 精選（行情基準 ${r.tradeDate}｜大盤 ${r.regime?.label || '—'}）`,
      `口徑：S_BUY初動／S_FLAG縮量旗形／S_WAIT過熱分流｜5日均成交 ≥ 1億｜共入選 ${r.totalQualified} 檔`,
      '',
    ];
    if (!r.top.length) {
      lines.push('本交易日無符合強勢飆股 v2.1 條件之標的。');
    } else {
      r.top.forEach((x, idx) => {
        const m = x.metrics;
        const actionStr = resolveActionMeta(x.actionTag).label;
        lines.push(
          `${idx + 1}. ${x.code} ${x.name}｜${x.grade}級 ${x.score}分｜${x.track}(${x.trackName})・${actionStr}｜收 ${x.close}（${x.pct >= 0 ? '+' : ''}${x.pct}%）｜觸發 ${m.triggerPrice} / 停損 ${m.stopLoss}（-${m.stopDistPct}%）｜1.5R ${m.partialTakeProfitPrice}｜建議 ${x.sizing.lots} 張`
        );
      });
    }
    lines.push('', '⚠️ 09:15 後確認 VWAP、跳空逾 +3.5% 不追高；達 1.5R 減碼 1/3、餘倉 1.8 ATR 移停、3 日時間停損。');
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      if (msg) msg.textContent = '✅ 已複製強勢飆股 v2.1 文字報告到剪貼簿。';
    } catch {
      if (msg) msg.textContent = '無法自動寫入剪貼簿，請改用圖片報告。';
    }
  }

  // 覆寫既有全域入口，確保所有按鈕、手機選單與自動快取皆切換至強勢飆股 v2.1
  root.runStrongStockScanV47 = runStrongMomentumScanV21;
  root.stopStrongStockScanV47 = stopStrongMomentumScanV21;
  root.showStrongStockImageV47 = showStrongMomentumImageV21;
  root.runStrongMomentumScanV21 = runStrongMomentumScanV21;
  root.stopStrongMomentumScanV21 = stopStrongMomentumScanV21;
  root.showStrongMomentumImageV21 = showStrongMomentumImageV21;
  root.copyStrongMomentumTextV21 = copyStrongMomentumTextV21;
  root.ShitouStrongMomentumV21Ui = Object.freeze({
    run: runStrongMomentumScanV21,
    stop: stopStrongMomentumScanV21,
    showImage: showStrongMomentumImageV21,
    copyText: copyStrongMomentumTextV21,
    getLastReport: () => state.lastReport,
  });
})(globalThis);
