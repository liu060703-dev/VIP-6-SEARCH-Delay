/* AI篩選 v2 前端快速掃描、MACD+ 範本字卡渲染、同日瀏覽器快取與圖片報告模組 */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const EXCLUDED_INDUSTRIES = new Set(['金融保險', '金融業', '生技醫療', '生技醫療業', '建材營造']);

  const state = {
    running: false,
    abortRequested: false,
    lastReport: null,
    forceRescan: false,
  };

  const $ = (id) => doc.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function fetchJsonNoStore(relPath) {
    const res = await fetch(`${relPath}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`無法載入 ${relPath}（HTTP ${res.status}）`);
    return res.json();
  }

  function setProgress(pct, text) {
    const bar = $('aiScreenerProgressBar');
    const txt = $('aiScreenerProgressText');
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (txt && text !== undefined) txt.textContent = text;
  }

  function showError(msg) {
    const err = $('aiScreenerError');
    if (!err) return;
    if (!msg) {
      err.style.display = 'none';
      err.textContent = '';
    } else {
      err.style.display = 'block';
      err.textContent = msg;
    }
  }

  function setButtonsBusy(running) {
    const scanBtn = $('aiScreenerScanButton');
    const stopBtn = $('aiScreenerStopButton');
    if (scanBtn) {
      scanBtn.disabled = running;
      scanBtn.textContent = running ? '⏳ AI篩選掃描中...' : '🔎 查詢';
    }
    if (stopBtn) stopBtn.disabled = !running;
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
      `行情基準日：${report.tradeDateIso}｜大盤燈號：${report.regime?.label || '—'}`,
      `全市場行情：${report.totalUniverse} 檔｜初篩（排除全額交割/ETF/金融生技營建＋均額近門檻）：${report.preFiltered} 檔｜通過硬門檻：${report.passedHardGate} 檔｜通過雙軌型態：${report.passedPattern} 檔｜最終入選：${report.totalQualified} 檔（顯示前 ${report.top.length} 名）`,
      '',
      '【未入選原因統計】',
    ];
    for (const [reason, count] of Object.entries(report.rejectCounts || {}).sort((a, b) => b[1] - a[1])) {
      lines.push(`• ${reason}：${count} 檔`);
    }
    return lines.join('\n');
  }

  function renderResult(report) {
    const section = $('aiScreenerResult');
    if (!section) return;
    section.style.display = 'block';

    const meta = $('aiScreenerMeta');
    if (meta) {
      const r = report.regime || {};
      const riskPct = Math.round((r.risk_per_trade || r.riskPerTrade || 0.01) * 1000) / 10;
      const maxWtPct = Math.round((r.max_single_weight || r.maxSingleWeight || 0.15) * 100);
      meta.textContent = `行情基準：${report.tradeDateIso}｜大盤燈號：${r.label || '—'}（單筆風險 ${riskPct}%｜單股上限 ${maxWtPct}%）｜雙軌分流＋100分AI評分`;
    }

    const setVal = (id, val) => {
      const el = $(id);
      if (el) el.textContent = String(val);
    };
    setVal('aiScreenerUniverseCount', report.totalUniverse);
    setVal('aiScreenerHardGateCount', report.passedHardGate);
    setVal('aiScreenerPatternCount', report.passedPattern);
    setVal('aiScreenerQualifiedCount', report.totalQualified);

    const audit = $('aiScreenerAudit');
    if (audit) audit.textContent = buildAuditText(report);

    const listEl = $('aiScreenerList');
    if (!listEl) return;

    if (!report.top || !report.top.length) {
      listEl.innerHTML = `
        <div class="macdplus-empty">
          本交易日（${esc(report.tradeDateIso)}）沒有同時通過「AI篩選 v2（1億均額＋${esc(report.regime?.label || '燈號均線')}＋雙軌型態＋>=60分）」之普通股。<br>
          本策略維持嚴格雙軌與風控口徑，不會為了湊足名額而放寬條件。
        </div>
      `;
      return;
    }

    listEl.innerHTML = report.top
      .map((item, idx) => {
        const gradeCls = item.grade === 'S' ? 's' : item.grade === 'A' ? 'a' : 'b';
        const pctCls = item.pct_chg_pct > 0 ? 'ux-up' : item.pct_chg_pct < 0 ? 'ux-down' : '';
        const pctText = `${item.pct_chg_pct >= 0 ? '+' : ''}${Number(item.pct_chg_pct).toFixed(2)}%`;
        const isTrackA = item.sub_track === 'TRACK_A_SQUEEZE';
        const trackLabel = isTrackA ? '清單A・蓄勢壓縮' : '清單B・強勢初動';
        const isBuyAction = item.action_tag === 'BUY';
        const actionPillCls = isBuyAction ? 'is-buy' : 'is-wait';
        const actionLabel = isBuyAction ? '直接進場 BUY' : '等回測低接';
        const mktUpper = String(item.market || '').toUpperCase();
        const resText = item.resistance !== null && item.resistance !== undefined ? `${item.resistance}` : 'Blue-Sky 無壓';
        const bd = item.score_breakdown || {};
        const penVal = bd['異常扣分'] ?? 0;
        const stopDistPct =
          Number(item.trigger_price) > 0 && Number(item.stop_loss) > 0
            ? Math.round(((Number(item.trigger_price) - Number(item.stop_loss)) / Number(item.trigger_price)) * 10000) / 100
            : null;
        const summaryParts = [
          `${trackLabel}`,
          `觸發 ${item.trigger_price} / 停損 ${item.stop_loss}${stopDistPct !== null ? ` (-${stopDistPct}%)` : ''}｜RR ${item.rr_ratio}x`,
          `5日均成交 ${item.turnover_ma5_yi} 億｜5日中位量比 ${item.vol_med5_ratio}x`,
          ...(item.notes || []),
        ];

        return `
          <article class="momentum-card macdplus-card ${gradeCls}" data-code="${esc(item.code)}">
            <div class="macdplus-card-head">
              <div class="macdplus-card-title-wrap">
                <span class="macdplus-rank">#${idx + 1}</span>
                <span class="momentum-badge ${gradeCls}">${esc(item.grade)}級｜${Number(item.score).toFixed(1)} 分</span>
                <strong class="momentum-name">${esc(item.code)} ${esc(item.name)}</strong>
                <span class="strategy-action-pill ${actionPillCls}">${esc(actionLabel)}</span>
                <span class="macdplus-tag">${mktUpper === 'TPEX' ? '上櫃' : '上市'}${item.sector ? `・${esc(item.sector)}` : ''}</span>
                <span class="macdplus-tag macdplus-cap-tag">${esc(trackLabel)}</span>
              </div>
              <button type="button" class="mini-btn macdplus-jump-btn" data-ai-stock="${esc(item.code)}">🔎 查個股詳情</button>
            </div>
            <div class="macdplus-metrics-grid">
              <div class="momentum-metric">
                <div class="k">最新收盤</div>
                <div class="v">${item.close} <small class="${pctCls}">${pctText}</small></div>
                <div class="macdplus-sub">MA20 乖離 ${item.bias_atr >= 0 ? '+' : ''}${item.bias_atr} ATR</div>
              </div>
              <div class="momentum-metric">
                <div class="k">觸發參考 / 呼吸帶停損</div>
                <div class="v">${item.trigger_price} / ${item.stop_loss}</div>
                <div class="macdplus-sub">${stopDistPct !== null ? `風險 -${stopDistPct}%｜` : ''}上方HVN ${esc(resText)}</div>
              </div>
              <div class="momentum-metric">
                <div class="k">5日均成交值 / 量比</div>
                <div class="v">${item.turnover_ma5_yi} 億</div>
                <div class="macdplus-sub">5日中位 ${item.vol_med5_ratio}x｜賺賠比 ${item.rr_ratio}x</div>
              </div>
              <div class="momentum-metric">
                <div class="k">建議部位（百萬基準）</div>
                <div class="v">${item.suggested_lots} 張</div>
                <div class="macdplus-sub">操作：<span class="strategy-action-text ${actionPillCls}">${esc(actionLabel)}</span></div>
              </div>
            </div>
            <div class="macdplus-score-pills">
              <span>RS與族群(25)：<strong>${bd['RS與族群(25)'] ?? 0}</strong></span>
              <span>結構量價(30)：<strong>${bd['結構量價(30)'] ?? 0}</strong></span>
              <span>籌碼純度(25)：<strong>${bd['籌碼純度(25)'] ?? 0}</strong></span>
              <span>乖離與RR(20)：<strong>${bd['乖離與RR(20)'] ?? 0}</strong></span>
              ${penVal < 0 ? `<span>異常扣分：<strong>${penVal}</strong></span>` : ''}
            </div>
            <div class="macdplus-summary">${esc(summaryParts.join('｜'))}</div>
          </article>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-ai-stock]').forEach((btn) => {
      btn.addEventListener('click', () => jumpToStock(btn.dataset.aiStock));
    });

    const imgBtn = $('aiScreenerImageButton');
    if (imgBtn) imgBtn.disabled = !report.top.length;
  }

  async function runAiScreenerScanV2() {
    if (state.running) return;
    const Engine = root.ShitouAiScreenerV2;
    if (!Engine) {
      showError('AI篩選 v2 核心引擎尚未載入，請重新整理頁面。');
      return;
    }

    const cache = root.ShitouScanCacheV1;
    cache?.clearNotice?.('aiScreenerResult');
    if (!state.forceRescan && root.ShitouPostCloseHubV1) {
      try {
        const shared = await root.ShitouPostCloseHubV1.getStrategyReport('aiScreener');
        if (shared?.report?.schema === Engine.SCHEMA) {
          state.lastReport = shared.report;
          renderResult(shared.report);
          setProgress(
            100,
            `⚡ 已載入 ${shared.tradeDateIso} 證交所盤後共享資料｜AI篩選 v2 入選 ${shared.report.totalQualified} 檔（顯示 Top ${shared.report.top?.length || 0}）`
          );
          cache?.showNotice?.('aiScreenerResult', {
            kind: 'restored',
            info: { dataDate: shared.tradeDateIso, savedAt: shared.generatedAt, summary: `證交所共享資料｜入選 ${shared.report.totalQualified} 檔` },
            onRescan: () => {
              state.forceRescan = true;
              runAiScreenerScanV2();
            },
          });
          $('aiScreenerResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      } catch {
        /* fallback to cache/live scan */
      }
    }
    if (!state.forceRescan && cache) {
      const hit = await cache.load('aiscreener');
      if (hit && hit.payload) {
        state.lastReport = hit.payload;
        renderResult(hit.payload);
        setProgress(100, `已載入今日 AI篩選快取（${hit.payload.tradeDateIso}，入選 ${hit.payload.totalQualified} 檔）`);
        cache.showNotice('aiScreenerResult', {
          kind: 'restored',
          info: hit.info,
          onRescan: () => {
            state.forceRescan = true;
            runAiScreenerScanV2();
          },
        });
        $('aiScreenerResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    state.forceRescan = false;

    state.running = true;
    state.abortRequested = false;
    showError('');
    setButtonsBusy(true);
    setProgress(6, '正在載入全市場行情、大盤燈號、三大法人籌碼與研究日 K...');

    try {
      const [marketDoc, exclusionsDoc, chipsDoc, manifestDoc, taiexDoc] = await Promise.all([
        root.ShitouPostCloseHubV1?.getDataset
          ? root.ShitouPostCloseHubV1.getDataset('data/market/latest.json')
          : fetchJsonNoStore('./data/market/latest.json'),
        fetchJsonNoStore('./data/market/scan-exclusions.json').catch(() => ({})),
        fetchJsonNoStore('./data/chips/stocks-latest.json').catch(() => ({ stocks: {} })),
        fetchJsonNoStore('./data/research/manifest.json'),
        fetchJsonNoStore('./data/index/TAIEX.json').catch(() => ({ dailySeries: [] })),
      ]);

      const rows = Array.isArray(marketDoc?.rows) ? marketDoc.rows : Object.values(marketDoc?.rows || {});
      const tradeDate = String(marketDoc?.tradeDate || '').replace(/-/g, '');
      const tradeDateIso =
        marketDoc?.tradeDateIso ||
        (tradeDate.length === 8 ? `${tradeDate.slice(0, 4)}-${tradeDate.slice(4, 6)}-${tradeDate.slice(6, 8)}` : tradeDate);
      const chipsMap = chipsDoc?.stocks || {};
      const manifestStocks = manifestDoc?.stocks || {};

      const taiexSeries = Array.isArray(taiexDoc?.dailySeries) ? taiexDoc.dailySeries : [];
      const taiexMap = new Map();
      for (const b of taiexSeries) {
        if (b?.date && Number(b.close) > 0) taiexMap.set(String(b.date), Number(b.close));
      }
      const regime = Engine.detectMarketRegime(taiexSeries);

      const fullDeliverySet = new Set([
        ...(Array.isArray(exclusionsDoc?.twseCodes) ? exclusionsDoc.twseCodes : []),
        ...(Array.isArray(exclusionsDoc?.tpexCodes) ? exclusionsDoc.tpexCodes : []),
      ].map(String));
      const specialSet = new Set(
        (Array.isArray(exclusionsDoc?.specialCodes) ? exclusionsDoc.specialCodes : []).map(String)
      );

      // 統計各族群強勢股家數（漲幅 >= 2%）
      const sectorStrongMap = new Map();
      for (const r of rows) {
        const code = String(r?.code || '');
        if (!/^[1-9]\d{3}$/.test(code)) continue;
        const ind = String(r?.industryName || r?.industry || chipsMap[code]?.ind || '').trim();
        if (!ind) continue;
        if (Number(r?.pct) >= 2.0) {
          sectorStrongMap.set(ind, (sectorStrongMap.get(ind) || 0) + 1);
        }
      }

      // 初篩：排除 ETF/DR/特殊股/全額交割/金融生技營建，且當日成交額 >= 5,000萬（確保 5日均額可能達 1億）
      const pool = [];
      for (const r of rows) {
        const code = String(r?.code || '');
        if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) continue;
        if (fullDeliverySet.has(code) || specialSet.has(code)) continue;
        const ind = String(r?.industryName || r?.industry || chipsMap[code]?.ind || '').trim();
        if (EXCLUDED_INDUSTRIES.has(ind)) continue;
        const tv = Number(r?.tradeValue || r?.officialTradeValue || r?.estimatedTradeValue || 0);
        if (tv < 5e7) continue;
        const mEntry = manifestStocks[code];
        if (!mEntry || !mEntry.path || mEntry.ready === false) continue;
        pool.push({ row: r, code, ind, path: mEntry.path });
      }

      pool.sort((a, b) => Number(b.row?.tradeValue || 0) - Number(a.row?.tradeValue || 0));
      setProgress(15, `大盤 ${regime.label}｜流動性初篩 ${pool.length} 檔，開始雙軌 AI 評分...`);

      const BATCH_SIZE = 18;
      const qualified = [];
      const rejectCounts = {};
      let passedHardGate = 0;
      let passedPattern = 0;

      for (let i = 0; i < pool.length; i += BATCH_SIZE) {
        if (state.abortRequested) break;
        const batch = pool.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(
          batch.map(async (c) => {
            try {
              const res = await fetch(`./data/research/${c.path}`, { cache: 'force-cache' });
              if (!res.ok) return null;
              const docJson = await res.json();
              const series = Array.isArray(docJson?.dailySeries) ? docJson.dailySeries : [];
              const chip = chipsMap[c.code] || null;
              const meta = {
                ticker: c.code,
                name: String(c.row?.name || chip?.n || c.code),
                market: String(c.row?.market || 'TWSE'),
                sector: c.ind,
                isDisposition: fullDeliverySet.has(c.code),
                sector_strong_count: sectorStrongMap.get(c.ind) || 0,
                foreign_net_buy: Number(chip?.f1 || 0),
                trust_net_buy: Number(chip?.t1 || 0),
                inst_net_buy: Number(chip?.tot1 ?? ((chip?.f1 || 0) + (chip?.t1 || 0) + (chip?.d1 || 0))),
                trust_buy_streak: Math.max(0, Number(chip?.st?.[1] || 0)),
              };
              return Engine.evaluateStock({ rawBars: series, meta, taiexMap, regime, capital: 1000000, volumeInShares: true });
            } catch (_) {
              return null;
            }
          })
        );

        for (const r of results) {
          if (!r) continue;
          if (r.eligible) {
            passedHardGate += 1;
            passedPattern += 1;
            qualified.push(r);
          } else {
            if (r.stage === 'PATTERN') passedHardGate += 1;
            else if (r.stage === 'GRADE') {
              passedHardGate += 1;
              passedPattern += 1;
            }
            rejectCounts[r.reason] = (rejectCounts[r.reason] || 0) + 1;
          }
        }

        const done = Math.min(pool.length, i + BATCH_SIZE);
        const pct = 15 + Math.round((done / Math.max(1, pool.length)) * 82);
        setProgress(pct, `AI篩選 v2 掃描中：${done} / ${pool.length} 檔（已入選 ${qualified.length} 檔）`);
      }

      if (state.abortRequested) {
        setProgress(0, 'AI篩選 v2 掃描已手動停止。');
        return;
      }

      const top = Engine.selectWithQuota(qualified, regime, 8);
      const report = {
        schema: Engine.SCHEMA,
        tradeDate,
        tradeDateIso,
        regime,
        totalUniverse: rows.length,
        preFiltered: pool.length,
        passedHardGate,
        passedPattern,
        totalQualified: qualified.length,
        rejectCounts,
        top,
        completed: true,
      };

      state.lastReport = report;
      renderResult(report);
      setProgress(100, `✅ AI篩選 v2 完成（${tradeDateIso}｜${regime.label}）：入選 ${qualified.length} 檔，顯示前 ${top.length} 名`);

      if (cache) {
        const info = await cache.save('aiscreener', report, {
          quality: true,
          summary: `AI篩選 入選 ${qualified.length} 檔`,
        });
        if (info) cache.showNotice('aiScreenerResult', { kind: 'saved', info });
      }

      $('aiScreenerResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showError(`AI篩選 v2 掃描失敗：${err?.message || err}`);
      setProgress(0, '掃描失敗');
    } finally {
      state.running = false;
      setButtonsBusy(false);
    }
  }

  function stopAiScreenerScanV2() {
    if (state.running) {
      state.abortRequested = true;
      setProgress(0, '正在停止掃描...');
    }
  }

  function showAiScreenerImageV2() {
    const report = state.lastReport;
    const msgEl = $('aiScreenerImageMessage');
    if (!report || !report.top || !report.top.length) {
      if (msgEl) msgEl.textContent = '目前沒有可匯出的 AI篩選候選清單，請先執行查詢。';
      return;
    }

    const items = report.top.slice(0, 8);
    const W = 1200;
    const headerH = 154;
    const rowH = 112;
    const footerH = 70;
    const H = headerH + items.length * rowH + footerH;

    const canvas = doc.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#091026');
    bg.addColorStop(1, '#0e1736');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = '#d8b35a';
    ctx.fillRect(0, 0, W, 6);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 34px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('齊天大聖 QUANT Terminal V9.6｜🤖 AI篩選 v2 雙軌候選排行', 44, 60);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '20px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(
      `資料日期：${report.tradeDateIso}｜大盤燈號：${report.regime?.label || '—'}｜入選 ${report.totalQualified} 檔（顯示前 ${items.length} 名）`,
      44,
      100
    );

    ctx.fillStyle = '#e7c97a';
    ctx.font = '17px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('雙軌策略：清單 A（蓄勢壓縮）＋ 清單 B（強勢初動）｜5日中位數量比＋100分評分卡', 44, 132);

    items.forEach((item, idx) => {
      const y = headerH + idx * rowH;
      ctx.fillStyle = 'rgba(20, 31, 66, 0.92)';
      ctx.strokeStyle = item.grade === 'S' ? 'rgba(216, 179, 90, 0.65)' : 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(40, y + 6, W - 80, rowH - 14, 14);
      else ctx.rect(40, y + 6, W - 80, rowH - 14);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#f3d485';
      ctx.font = 'bold 26px "Noto Sans TC", sans-serif';
      ctx.fillText(`#${idx + 1}`, 62, y + 46);

      ctx.fillStyle = item.grade === 'S' ? '#d8b35a' : item.grade === 'A' ? '#38bdf8' : '#94a3b8';
      ctx.font = 'bold 22px "Noto Sans TC", sans-serif';
      ctx.fillText(`${item.grade}級`, 122, y + 46);

      const isBuyAction = item.action_tag === 'BUY';
      const actionLabel = isBuyAction ? '直接進場 BUY' : '等回測低接';

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 26px "Noto Sans TC", sans-serif';
      const trackTxt = item.sub_track === 'TRACK_A_SQUEEZE' ? '[清單A 蓄勢]' : '[清單B 初動]';
      const headTxt = `${item.code} ${item.name}  ${trackTxt}`;
      ctx.fillText(headTxt, 190, y + 46);

      // Action pill badge
      const pillX = Math.min(820, 190 + ctx.measureText(headTxt).width + 18);
      ctx.font = 'bold 17px "Noto Sans TC", sans-serif';
      const pillW = ctx.measureText(actionLabel).width + 24;
      ctx.fillStyle = isBuyAction ? 'rgba(235, 87, 107, 0.24)' : 'rgba(245, 158, 11, 0.22)';
      ctx.strokeStyle = isBuyAction ? 'rgba(255, 117, 136, 0.72)' : 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(pillX, y + 23, pillW, 30, 8);
      else ctx.rect(pillX, y + 23, pillW, 30);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isBuyAction ? '#ffd5dc' : '#fde68a';
      ctx.fillText(actionLabel, pillX + 12, y + 44);

      ctx.fillStyle = '#facc15';
      ctx.font = 'bold 28px "Noto Sans TC", sans-serif';
      ctx.fillText(`${Number(item.score).toFixed(1)} 分`, 1020, y + 46);

      const pctText = `${item.pct_chg_pct >= 0 ? '+' : ''}${Number(item.pct_chg_pct).toFixed(2)}%`;
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '18px "Noto Sans TC", sans-serif';
      const line2 =
        `收盤 ${item.close} (${pctText}) ｜ 觸發 ${item.trigger_price} / 停損 ${item.stop_loss} ｜ RR ${item.rr_ratio}x ｜ 中位量比 ${item.vol_med5_ratio}x ｜ 建議 ${item.suggested_lots}張（${actionLabel}）`;
      ctx.fillText(line2, 62, y + 82);
    });

    ctx.fillStyle = '#94a3b8';
    ctx.font = '16px "Noto Sans TC", sans-serif';
    ctx.fillText('⚠️ 僅供盤後量化結構與籌碼研究參考，非投資建議；實際進場請依個人風控與盤中量價確認。', 44, H - 24);

    const dataUrl = canvas.toDataURL('image/png');
    const modal = $('imagePreviewModal');
    const img = $('imagePreviewImg');
    const dl = $('imagePreviewDownloadLink');
    const meta = $('imagePreviewMeta');
    if (modal && img) {
      img.src = dataUrl;
      if (dl) {
        dl.href = dataUrl;
        dl.download = `齊天大聖_AI篩選v2_${report.tradeDate || 'report'}.png`;
      }
      if (meta) meta.textContent = `AI篩選 v2 圖片報告（${report.tradeDateIso}，前 ${items.length} 名）`;
      modal.classList.add('show');
      if (msgEl) msgEl.textContent = `✅ 已生成 AI篩選 v2 圖片報告（前 ${items.length} 名）。`;
    }
  }

  function copyAiScreenerTextV2() {
    const report = state.lastReport;
    const msgEl = $('aiScreenerImageMessage');
    if (!report || !Array.isArray(report.top) || !report.top.length) {
      if (msgEl) msgEl.textContent = '尚無可複製的 AI篩選 v2 報告，請先執行查詢。';
      return;
    }
    const lines = [
      `🤖 齊天大聖 QUANT Terminal V9.6｜AI篩選 v2 Top ${report.top.length}（${report.tradeDateIso}）`,
      `大盤燈號：${report.regime?.label || '—'}｜符合 ${report.totalQualified} 檔`,
      '',
    ];
    report.top.forEach((item, idx) => {
      const trackTxt = item.sub_track === 'TRACK_A_SQUEEZE' ? '清單A・蓄勢壓縮' : '清單B・強勢初動';
      const actionLabel = item.action_tag === 'BUY' ? '直接進場 BUY' : '等回測低接';
      const pctText = `${item.pct_chg_pct >= 0 ? '+' : ''}${Number(item.pct_chg_pct).toFixed(2)}%`;
      lines.push(
        `#${idx + 1} [${item.grade}級 ${Number(item.score).toFixed(1)}分] ${item.code} ${item.name}（${trackTxt}｜${actionLabel}）`,
        `   收盤 ${item.close} (${pctText})｜觸發 ${item.trigger_price} / 停損 ${item.stop_loss}｜RR ${item.rr_ratio}x｜5日均額 ${item.turnover_ma5_yi}億｜量比 ${item.vol_med5_ratio}x｜建議 ${item.suggested_lots}張`
      );
    });
    const text = lines.join('\n');
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => { if (msgEl) msgEl.textContent = '✅ 已複製 AI篩選 v2 文字報告至剪貼簿。'; },
        () => { if (msgEl) msgEl.textContent = '⚠️ 瀏覽器不允許自動複製，請手動複製。'; }
      );
    }
  }

  root.ShitouAiScreenerUiV2 = Object.freeze({
    run: runAiScreenerScanV2,
    stop: stopAiScreenerScanV2,
    showImage: showAiScreenerImageV2,
    copyText: copyAiScreenerTextV2,
    getState: () => state,
  });
  root.runAiScreenerScanV2 = runAiScreenerScanV2;
  root.stopAiScreenerScanV2 = stopAiScreenerScanV2;
  root.showAiScreenerImageV2 = showAiScreenerImageV2;
  root.copyAiScreenerTextV2 = copyAiScreenerTextV2;
})(typeof window !== 'undefined' ? window : globalThis);
