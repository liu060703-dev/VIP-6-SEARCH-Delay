/* 強化 MACD+ 前端掃描、渲染與純圖片報告匯出模組 */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const state = {
    running: false,
    abortRequested: false,
    lastReport: null,
    forceRescan: false,
  };

  const $ = (id) => doc.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const REJECT_LABELS = {
    FULL_DELIVERY: '全額交割 / 變更交易',
    ETF_EXCLUDED: 'ETF 商品',
    CAPITAL_UNAVAILABLE: '官方實收資本額缺漏或為 0',
    CAPITAL_OVER_LIMIT: '官方實收資本額 ≥ 50 億元',
    VOLUME_UNAVAILABLE: '成交量缺漏',
    VOLUME_OUT_OF_RANGE: '成交量不在 2,000～10,000 張',
    CALENDAR_UNAVAILABLE: '市場交易日曆未備妥',
    INSUFFICIENT_BARS: '有效日 K 數不足（標準 < 100 根或新掛牌未滿 50 根完整核對）',
    MISSING_RECENT_MARKET_SESSION: '最近兩個市場交易日缺收盤（不補價）',
    MISSING_RESEARCH_HISTORY: '官方歷史日 K 檔尚未就緒',
    MACD_UNAVAILABLE: 'MACD(12,26,9) 無法計算',
    NO_FRESH_GOLDEN_CROSS: '非最新交易日剛黃金交叉',
  };

  async function fetchJsonNoStore(relPath) {
    const res = await fetch(`${relPath}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`無法載入 ${relPath}（HTTP ${res.status}）`);
    return res.json();
  }

  function setProgress(pct, text) {
    const bar = $('macdPlusProgressBar');
    const txt = $('macdPlusProgressText');
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (txt && text !== undefined) txt.textContent = text;
  }

  function showError(msg) {
    const err = $('macdPlusError');
    if (!err) return;
    if (!msg) {
      err.style.display = 'none';
      err.textContent = '';
    } else {
      err.style.display = 'block';
      err.textContent = msg;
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

  function buildAuditText(report) {
    const lines = [
      `行情基準日：${report.tradeDate}｜大盤燈號：${report.regime?.label || '—'}`,
      `全市場行情：${report.totalUniverse} 檔｜初篩（股本 ≤ 80 億＋量 1,000～25,000 張＋排除金融/營建/生技）：${report.preFiltered} 檔｜核對日 K：${report.deepScanned} 檔｜最終入選（≥60分）：${report.totalQualified} 檔`,
      '',
      '【未入選原因統計】',
    ];
    for (const [k, count] of Object.entries(report.rejectCounts || {}).sort((a, b) => b[1] - a[1])) {
      lines.push(`• ${REJECT_LABELS[k] || k}：${count} 檔`);
    }
    return lines.join('\n');
  }

  function renderResult(report) {
    const section = $('macdPlusResult');
    if (!section) return;
    section.style.display = 'block';

    const meta = $('macdPlusMeta');
    if (meta) {
      meta.textContent = `行情基準：${report.tradeDate}｜大盤燈號：${report.regime?.label || '—'}｜符合 ${report.totalQualified} 檔（顯示 Top ${report.top.length}）`;
    }

    const setVal = (id, val) => {
      const el = $(id);
      if (el) el.textContent = String(val);
    };
    setVal('macdPlusUniverseCount', report.totalUniverse);
    setVal('macdPlusPreFilterCount', report.preFiltered);
    setVal('macdPlusScannedCount', report.deepScanned);
    setVal('macdPlusQualifiedCount', report.totalQualified);

    const audit = $('macdPlusAudit');
    if (audit) audit.textContent = buildAuditText(report);

    const listEl = $('macdPlusList');
    if (!listEl) return;

    if (!report.top.length) {
      listEl.innerHTML = `
        <div class="macdplus-empty">
          本交易日（${esc(report.tradeDate)}）沒有同時符合「MACD+ v2（近3日金叉或零軸二次翻紅、量 1,000～25,000 張、股本 ≤ 80 億、總分 ≥ 60）」之普通股。<br>
          本策略維持嚴格口徑，不會為了湊足名額而放寬條件。
        </div>
      `;
      return;
    }

    listEl.innerHTML = report.top
      .map((item, idx) => {
        const gradeCls = item.grade === 'S' ? 's' : item.grade === 'A' ? 'a' : 'b';
        const pctCls = item.pct > 0 ? 'ux-up' : item.pct < 0 ? 'ux-down' : '';
        const pctText = `${item.pct >= 0 ? '+' : ''}${Number(item.pct).toFixed(2)}%`;
        const trackLabel = item.sub_track === 'MACD_SECOND_EXPAND' ? '零軸上二次翻紅' : '近3日金叉翻正';
        const isBuyAction = item.action_tag === 'BUY';
        const actionPillCls = isBuyAction ? 'is-buy' : 'is-wait';
        const actionLabel = isBuyAction ? '直接進場 BUY' : '等回測低接';
        const capTag = item.paidInCapitalYi !== null && item.paidInCapitalYi !== undefined ? `股本 ${item.paidInCapitalYi} 億` : '股本缺值(人工確認)';
        const resText = item.resistance !== null && item.resistance !== undefined ? `${item.resistance}` : 'Blue-Sky 無壓';
        const bd = item.score_breakdown || {};
        const penVal = bd['異常扣分'] ?? 0;

        return `
          <article class="momentum-card macdplus-card ${gradeCls}">
            <div class="macdplus-card-head">
              <div class="macdplus-card-title-wrap">
                <span class="macdplus-rank">#${idx + 1}</span>
                <span class="momentum-badge ${gradeCls}">${esc(item.grade)}級｜${item.totalScore} 分</span>
                <strong class="momentum-name">${esc(item.code)} ${esc(item.name)}</strong>
                <span class="strategy-action-pill ${actionPillCls}">${esc(actionLabel)}</span>
                <span class="macdplus-tag">${item.market === 'TPEx' ? '上櫃' : '上市'}${item.industry ? `・${esc(item.industry)}` : ''}</span>
                <span class="macdplus-tag macdplus-cap-tag">${esc(capTag)}</span>
                <span class="macdplus-tag">${esc(trackLabel)}</span>
              </div>
              <button type="button" class="mini-btn macdplus-jump-btn" data-macd-stock="${esc(item.code)}">🔎 查個股詳情</button>
            </div>
            <div class="macdplus-metrics-grid">
              <div class="momentum-metric">
                <div class="k">最新收盤</div>
                <div class="v">${item.close} <small class="${pctCls}">${pctText}</small></div>
                <div class="macdplus-sub">MA20 乖離 ${item.bias_atr >= 0 ? '+' : ''}${item.bias_atr} ATR</div>
              </div>
              <div class="momentum-metric">
                <div class="k">成交量（1,000～25,000 張）</div>
                <div class="v">${Number(item.lots).toLocaleString('en-US')} 張</div>
                <div class="macdplus-sub">5 日中位量比 ${item.vol_med5_ratio}x</div>
              </div>
              <div class="momentum-metric">
                <div class="k">觸發參考 / 停損參考</div>
                <div class="v">${item.trigger_price} / ${item.stop_loss}</div>
                <div class="macdplus-sub">HVN：${esc(resText)}｜RR ${item.rr_ratio}x</div>
              </div>
              <div class="momentum-metric">
                <div class="k">建議部位（百萬基準）</div>
                <div class="v">${item.suggested_lots} 張</div>
                <div class="macdplus-sub">操作：<span class="strategy-action-text ${actionPillCls}">${esc(actionLabel)}</span>｜DIF ${item.macd.dif}</div>
              </div>
            </div>
            <div class="macdplus-score-pills">
              <span>MACD與均線(30)：<strong>${bd['MACD與均線(30)'] ?? 0}</strong></span>
              <span>量能與OBV(25)：<strong>${bd['量能與OBV(25)'] ?? 0}</strong></span>
              <span>籌碼純度(25)：<strong>${bd['籌碼純度(25)'] ?? 0}</strong></span>
              <span>位階與RR(20)：<strong>${bd['位階與RR(20)'] ?? 0}</strong></span>
              ${penVal < 0 ? `<span>異常扣分：<strong>${penVal}</strong></span>` : ''}
            </div>
            <div class="macdplus-summary">${esc(item.summary)}</div>
          </article>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-macd-stock]').forEach((btn) => {
      btn.addEventListener('click', () => jumpToStock(btn.dataset.macdStock));
    });
  }

  async function runMacdPlusScanV1() {
    if (state.running) return;
    const Engine = root.ShitouMacdPlusFilterV1;
    if (!Engine || !Engine.evaluateMacdPlusV2) {
      showError('MACD+ v2 核心引擎尚未載入，請重新整理頁面。');
      return;
    }

    state.running = true;
    state.abortRequested = false;
    showError('');

    const scanBtn = $('macdPlusScanButton');
    const stopBtn = $('macdPlusStopButton');
    if (scanBtn) {
      scanBtn.disabled = true;
      scanBtn.setAttribute('aria-busy', 'true');
    }
    if (stopBtn) stopBtn.disabled = false;

    try {
      const ScanCache = root.ShitouScanCacheV1;
      if (ScanCache) ScanCache.clearNotice('macdPlusResult');
      if (!state.forceRescan && root.ShitouPostCloseHubV1) {
        try {
          const shared = await root.ShitouPostCloseHubV1.getStrategyReport('macdPlus');
          if (shared?.report?.schema === Engine.SCHEMA_V2) {
            state.lastReport = shared.report;
            renderResult(shared.report);
            setProgress(
              100,
              `⚡ 已載入 ${shared.tradeDateIso} 證交所盤後共享資料｜MACD+ v2 符合 ${shared.report.totalQualified} 檔（顯示 Top ${shared.report.top?.length || 0}）。`
            );
            ScanCache?.showNotice?.('macdPlusResult', {
              kind: 'restored',
              info: { dataDate: shared.tradeDateIso, savedAt: shared.generatedAt, summary: `證交所共享資料｜符合 ${shared.report.totalQualified} 檔` },
              onRescan: () => {
                state.forceRescan = true;
                runMacdPlusScanV1();
              },
            });
            return;
          }
        } catch {
          /* fallback to cache/live scan */
        }
      }
      if (ScanCache) {
        if (!state.forceRescan) {
          const hit = await ScanCache.load('macdplus_v2');
          if (hit) {
            state.lastReport = hit.payload;
            renderResult(hit.payload);
            setProgress(
              100,
              `已載入今日 MACD+ v2 掃描結果｜符合 ${hit.payload.totalQualified} 檔（顯示 Top ${hit.payload.top?.length || 0}）。`
            );
            ScanCache.showNotice('macdPlusResult', {
              kind: 'restored',
              info: hit.info,
              onRescan: () => {
                state.forceRescan = true;
                runMacdPlusScanV1();
              },
            });
            return;
          }
        }
        state.forceRescan = false;
      }

      setProgress(8, '正在載入最新盤後行情、官方資本額、三大法人籌碼與大盤燈號…');
      const [latest, excl, capitalDoc, chipsDoc, taiexDoc, manifest] = await Promise.all([
        root.ShitouPostCloseHubV1?.getDataset
          ? root.ShitouPostCloseHubV1.getDataset('data/market/latest.json')
          : fetchJsonNoStore('./data/market/latest.json'),
        fetchJsonNoStore('./data/market/scan-exclusions.json'),
        fetchJsonNoStore('./data/market/company-capital.json'),
        fetchJsonNoStore('./data/chips/stocks-latest.json').catch(() => ({ stocks: {} })),
        fetchJsonNoStore('./data/index/TAIEX.json').catch(() => ({ dailySeries: [] })),
        fetchJsonNoStore('./data/research/manifest.json'),
      ]);

      const tradeDate = latest?.tradeDateIso;
      if (!tradeDate || manifest?.date !== tradeDate) {
        throw new Error(`行情日期（${tradeDate || '—'}）與官方日 K 檔案日期（${manifest?.date || '—'}）尚未一致，已停止計算。`);
      }

      const regime = Engine.detectMacdPlusRegime(taiexDoc?.dailySeries || []);
      const chipsMap = chipsDoc?.stocks || {};
      const fullSet = new Set([...(excl?.twseCodes || []), ...(excl?.tpexCodes || [])]);
      const specSet = new Set([...(excl?.specialCodes || [])]);
      const rows = Array.isArray(latest?.rows) ? latest.rows : [];
      const rejectCounts = {};
      const prePassed = [];

      for (const q of rows) {
        const code = String(q.code || '').trim();
        const enriched = {
          ...q,
          fullDelivery: fullSet.has(code),
          isSpecialProduct: q.isSpecialProduct === true || specSet.has(code),
        };
        const capEntry = capitalDoc?.companies?.[code] || null;
        const pre = Engine.checkPreFilterV2(enriched, capEntry);
        if (!pre.pass) {
          rejectCounts[pre.reason] = (rejectCounts[pre.reason] || 0) + 1;
          continue;
        }
        const entry = manifest?.stocks?.[code];
        if (!entry?.ready || !entry?.path) {
          rejectCounts['官方歷史日K尚未就緒'] = (rejectCounts['官方歷史日K尚未就緒'] || 0) + 1;
          continue;
        }
        prePassed.push({ code, quote: enriched, capital: capEntry, chip: chipsMap[code] || null, path: entry.path });
      }

      setProgress(22, `大盤 ${regime.label}｜初篩通過 ${prePassed.length} 檔（股本 ≤ 80 億、量 1,000～25,000 張），開始核對 MACD+ v2 轉折…`);

      const qualified = [];
      let done = 0;
      const BATCH = 18;
      for (let i = 0; i < prePassed.length; i += BATCH) {
        if (state.abortRequested) break;
        const slice = prePassed.slice(i, i + BATCH);
        const batchResults = await Promise.all(
          slice.map(async (item) => {
            try {
              const src = await fetchJsonNoStore(`./data/research/${item.path}`);
              return Engine.evaluateMacdPlusV2({
                quote: item.quote,
                capital: item.capital,
                dailySeries: src?.dailySeries || [],
                chipEntry: item.chip,
                regime,
                capitalEquity: 1000000,
              });
            } catch {
              return { eligible: false, rejectReason: '官方歷史日K讀取失敗' };
            }
          })
        );
        for (const res of batchResults) {
          if (res.eligible) qualified.push(res);
          else rejectCounts[res.rejectReason] = (rejectCounts[res.rejectReason] || 0) + 1;
        }
        done += slice.length;
        const pct = 22 + Math.round((done / Math.max(1, prePassed.length)) * 76);
        setProgress(pct, `MACD+ v2 核對中：${done} / ${prePassed.length} 檔（目前入選：${qualified.length} 檔）…`);
      }

      const ranked = Engine.rankMacdPlusV2(qualified, 8);
      const report = {
        schema: Engine.SCHEMA_V2,
        tradeDate,
        regime,
        capitalSourceDate: capitalDoc?.sourceDates?.twse || capitalDoc?.sourceDates?.tpex || tradeDate,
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
          .save('macdplus_v2', report, { quality: true, summary: `符合 ${ranked.all.length} 檔` })
          .then((info) => {
            if (info) root.ShitouScanCacheV1.showNotice('macdPlusResult', { kind: 'saved', info });
          })
          .catch(() => {});
      }
      setProgress(
        100,
        state.abortRequested
          ? `已手動停止：已核對 ${done}/${prePassed.length} 檔，符合 ${ranked.all.length} 檔。`
          : `掃描完成｜大盤 ${regime.label}｜全市場 ${rows.length} 檔 → 初篩 ${prePassed.length} 檔 → MACD+ v2 入選 ${ranked.all.length} 檔（顯示 Top ${ranked.top.length}）。`
      );
    } catch (err) {
      showError(`MACD+ v2 掃描失敗：${err?.message || err}`);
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

  function stopMacdPlusScanV1() {
    if (state.running) state.abortRequested = true;
  }

  async function showMacdPlusImageV1() {
    const Engine = root.ShitouMacdPlusFilterV1;
    if (!state.lastReport || !Engine) {
      const msg = $('macdPlusMessage');
      if (msg) msg.textContent = '請先執行「MACD+ v2 掃描」，再產生 Top 8 圖片報告。';
      return;
    }
    const canvas = Engine.renderMacdPlusInfographicCanvas(state.lastReport);
    if (!canvas) return;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const modal = $('imagePreviewModal');
    const img = $('imagePreviewImg');
    const title = $('imagePreviewTitle');
    const dl = $('imageDownloadLink');
    if (title) title.textContent = `📊 MACD+ v2（起漲轉折捕手）｜Top 8 圖片報告（${state.lastReport.tradeDate}）`;
    if (dl) {
      dl.href = url;
      dl.download = `MACD+v2_${state.lastReport.tradeDate}_Top8.png`;
    }
    if (img) {
      img.onload = () => {};
      img.src = url;
    }
    if (modal) {
      modal.classList.add('show');
      modal.setAttribute('aria-hidden', 'false');
      doc.body.style.overflow = 'hidden';
    }
  }

  async function copyMacdPlusTextV1() {
    const msg = $('macdPlusMessage');
    if (!state.lastReport) {
      if (msg) msg.textContent = '請先執行「MACD+ v2 掃描」。';
      return;
    }
    const r = state.lastReport;
    const regimeText = r.regime?.label ? `｜大盤 ${r.regime.label}` : '';
    const lines = [
      `📊 MACD+ v2（起漲轉折捕手）｜Top ${r.top.length} 候選（行情基準 ${r.tradeDate}${regimeText}）`,
      `口徑：近3日金叉或零軸二次翻紅｜量 1,000～25,000 張｜股本 ≤ 80 億｜共入選 ${r.totalQualified} 檔`,
      '',
    ];
    if (!r.top.length) {
      lines.push('本交易日無符合 MACD+ v2 條件之標的。');
    } else {
      r.top.forEach((x, idx) => {
        const trackStr = x.sub_track === 'MACD_SECOND_EXPAND' ? '零軸二次翻紅' : '近3日金叉';
        const capStr = x.paidInCapitalYi != null ? `${x.paidInCapitalYi}億` : '未取得';
        const actionStr = x.action_tag === 'BUY' ? '直接進場 BUY' : '等回測低接';
        lines.push(
          `${idx + 1}. ${x.code} ${x.name}｜${x.grade}級 ${x.totalScore}分｜${trackStr}・${actionStr}｜收 ${x.close}（${x.pct >= 0 ? '+' : ''}${x.pct}%）｜觸發 ${x.trigger_price} / 停損 ${x.stop_loss}（RR ${x.rr_ratio}x）｜量 ${x.lots}張(${x.vol_med5_ratio ?? x.volRatio5}x)｜股本 ${capStr}`
        );
      });
    }
    lines.push('', '⚠️ 本報告為盤後量化研究參考，除權息或拆併股可能影響指標訊號，不構成投資建議。');
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      if (msg) msg.textContent = '✅ 已複製 MACD+ v2 文字報告到剪貼簿。';
    } catch {
      if (msg) msg.textContent = '無法自動寫入剪貼簿，請改用圖片報告。';
    }
  }

  root.runMacdPlusScanV1 = runMacdPlusScanV1;
  root.stopMacdPlusScanV1 = stopMacdPlusScanV1;
  root.showMacdPlusImageV1 = showMacdPlusImageV1;
  root.copyMacdPlusTextV1 = copyMacdPlusTextV1;
  root.ShitouMacdPlusUiV1 = Object.freeze({
    run: runMacdPlusScanV1,
    stop: stopMacdPlusScanV1,
    showImage: showMacdPlusImageV1,
    copyText: copyMacdPlusTextV1,
    getLastReport: () => state.lastReport,
  });
})(globalThis);
