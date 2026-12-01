/* 孫悟空STOCK 9.2LX｜四策略掃描結果「同一日免重掃」瀏覽器快取
 * 為什麼不用 Cookie：Cookie 單筆上限約 4KB，而且每次請求都會被送到伺服器；掃描結果動輒數百 KB～數 MB。
 * 這裡改存瀏覽器的 IndexedDB（同樣只在這台電腦的這個瀏覽器、不會上傳），關閉瀏覽器後仍保留。
 * 有效期間：以「最近一個已完成交易日」為準（平日 15:00 後算當日；週末／15:00 前沿用前一個平日），
 * 結果的資料日期必須 ≥ 該日期才會直接載入；新的交易日收盤後會自動失效並重新掃描。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ShitouScanCacheV1 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const DB_NAME = 'shitou-scan-cache-v1';
  const STORE = 'results';
  const MAX_JSON_CHARS = 60 * 1024 * 1024;
  const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const pad = (n) => String(n).padStart(2, '0');

  function cutoffMinutes() {
    const v = Number(root.ShitouReleaseV50?.postcloseDataCutoffMinutes);
    return Number.isFinite(v) && v > 0 ? v : 900;
  }

  function taipeiParts(now = new Date()) {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
      }).formatToParts(now).map((x) => [x.type, x.value])
    );
    return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hour: Number(p.hour), minute: Number(p.minute), weekday: WEEKDAYS[p.weekday] ?? 1 };
  }

  /** 最近一個「應已完成」的交易日（YYYYMMDD）。未處理平日國定假日：遇假日時只會多掃一次，不會誤用舊資料。 */
  function effectiveSessionDate(now = new Date(), cutoff = cutoffMinutes()) {
    const t = taipeiParts(now);
    const dt = new Date(Date.UTC(t.y, t.m - 1, t.d));
    const back = (n) => dt.setUTCDate(dt.getUTCDate() - n);
    const afterCutoff = t.hour * 60 + t.minute >= cutoff;
    if (t.weekday === 6) back(1);
    else if (t.weekday === 0) back(2);
    else if (!afterCutoff) back(t.weekday === 1 ? 3 : 1);
    return `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}`;
  }

  function normalizeDate(value) {
    const digits = String(value ?? '').replace(/\D/g, '');
    return digits.length >= 8 ? digits.slice(0, 8) : '';
  }

  function dataDateOf(scan) {
    const meta = scan?.marketBundleMeta || scan?.meta || {};
    const list = [
      scan?.dataDate, scan?.tradeDate, scan?.marketDate,
      meta.targetTradeDate, meta.completedTradeDate, meta.twseQuoteDate, meta.tradeDate,
      scan?.candidates?.[0]?.report?.closeDate,
    ];
    for (const v of list) {
      const n = normalizeDate(v);
      if (n) return n;
    }
    return '';
  }

  /* ---- 保留物件參照、Map／Set／Date 與循環參照的序列化 ---- */
  function encode(input) {
    const seen = new Map();
    let next = 0;
    const isNode = (v) => typeof Node !== 'undefined' && v instanceof Node;
    const enc = (v) => {
      if (v === null) return null;
      const type = typeof v;
      if (type === 'function' || type === 'symbol' || type === 'undefined') return undefined;
      if (type === 'bigint') return { $n: `big:${v}` };
      if (type === 'number') return Number.isFinite(v) ? v : { $n: String(v) };
      if (type !== 'object') return v;
      if (isNode(v)) return undefined;
      if (seen.has(v)) return { $r: seen.get(v) };
      const id = next++;
      seen.set(v, id);
      if (v instanceof Date) return { $d: id, v: v.toISOString() };
      if (Array.isArray(v)) return { $a: id, v: v.map((x) => { const y = enc(x); return y === undefined ? null : y; }) };
      if (v instanceof Map) return { $m: id, v: [...v].map(([k, x]) => [enc(k) ?? null, enc(x) ?? null]) };
      if (v instanceof Set) return { $s: id, v: [...v].map((x) => enc(x) ?? null) };
      const out = { $o: id };
      for (const k of Object.keys(v)) {
        const y = enc(v[k]);
        if (y !== undefined) out[k] = y;
      }
      return out;
    };
    return enc(input);
  }

  function decode(input) {
    const table = new Map();
    const dec = (v) => {
      if (v === null || typeof v !== 'object') return v;
      if ('$n' in v) {
        const s = String(v.$n);
        return s.startsWith('big:') ? BigInt(s.slice(4)) : Number(s);
      }
      if ('$r' in v) return table.get(v.$r);
      if ('$d' in v) { const d = new Date(v.v); table.set(v.$d, d); return d; }
      if ('$a' in v) { const arr = []; table.set(v.$a, arr); for (const x of v.v) arr.push(dec(x)); return arr; }
      if ('$m' in v) { const m = new Map(); table.set(v.$m, m); for (const [k, x] of v.v) m.set(dec(k), dec(x)); return m; }
      if ('$s' in v) { const s = new Set(); table.set(v.$s, s); for (const x of v.v) s.add(dec(x)); return s; }
      if ('$o' in v) {
        const o = {};
        table.set(v.$o, o);
        for (const k of Object.keys(v)) if (k !== '$o') o[k] = dec(v[k]);
        return o;
      }
      return v;
    };
    return dec(input);
  }

  /* ---- IndexedDB ---- */
  let dbPromise = null;
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!root.indexedDB) return reject(new Error('IndexedDB unavailable'));
      const req = root.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      req.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
  }
  const db = () => dbPromise || (dbPromise = openDb().catch((e) => { dbPromise = null; throw e; }));
  async function idbRequest(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const rq = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(rq?.result);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  async function load(strategy) {
    try {
      const entry = await idbRequest('readonly', (s) => s.get(strategy));
      if (!entry || typeof entry.json !== 'string') return null;
      if (!entry.dataDate || entry.dataDate < effectiveSessionDate()) return null;
      const payload = decode(JSON.parse(entry.json));
      if (!payload || typeof payload !== 'object') return null;
      return {
        payload,
        info: { dataDate: entry.dataDate, savedAt: entry.savedAt, quality: entry.quality, summary: entry.summary || '' },
      };
    } catch (_) {
      return null;
    }
  }

  async function save(strategy, scan, options = {}) {
    try {
      const dataDate = dataDateOf(scan);
      if (!dataDate || dataDate < effectiveSessionDate()) return null;
      const json = JSON.stringify(encode(scan));
      if (!json || json.length > MAX_JSON_CHARS) return null;
      const info = { dataDate, savedAt: new Date().toISOString(), quality: options.quality ?? null, summary: options.summary || '' };
      await idbRequest('readwrite', (s) => s.put({ ...info, json }, strategy));
      return info;
    } catch (_) {
      return null;
    }
  }

  async function clear(strategy) {
    try { await idbRequest('readwrite', (s) => (strategy ? s.delete(strategy) : s.clear())); } catch (_) { /* ignore */ }
  }

  /* ---- 畫面提示 ---- */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (d) => (d && d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d || '—');
  function fmtSaved(iso) {
    try {
      return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
    } catch (_) { return iso || ''; }
  }

  function noticeHost(resultId) {
    const doc = root.document;
    const host = doc?.getElementById(resultId);
    if (!host) return null;
    return host.querySelector(':scope > section.panel') || host;
  }

  function clearNotice(resultId) {
    const panel = noticeHost(resultId);
    panel?.querySelectorAll(':scope > .scan-cache-notice').forEach((n) => n.remove());
  }

  function showNotice(resultId, { kind, info, onRescan } = {}) {
    const panel = noticeHost(resultId);
    if (!panel || !info) return;
    clearNotice(resultId);
    const box = root.document.createElement('div');
    box.className = 'scan-cache-notice';
    box.dataset.kind = kind || 'saved';
    box.setAttribute('role', 'status');
    const quality = info.quality === false ? '｜此次部分資料未通過檢查，必要時可重新掃描' : '';
    const text = kind === 'restored'
      ? `⚡ 已載入今日掃描結果（資料日期 ${fmtDate(info.dataDate)}，掃描於 ${fmtSaved(info.savedAt)}）：同一日不需重新掃描${quality}`
      : `💾 掃描結果已保存在此瀏覽器（資料日期 ${fmtDate(info.dataDate)}）：今日再次按「查詢」會直接載入，不需重新掃描`;
    box.innerHTML = `<span class="scan-cache-text">${esc(text)}</span>`;
    if (kind === 'restored' && typeof onRescan === 'function') {
      const btn = root.document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini-btn scan-cache-rescan';
      btn.textContent = '🔄 重新掃描';
      btn.addEventListener('click', () => { clearNotice(resultId); onRescan(); });
      box.appendChild(btn);
    }
    panel.prepend(box);
  }

  /* ---- 主升段／當沖：以外層包裝接上既有掃描流程（不改動原篩選邏輯） ---- */
  function installLegacyWrappers() {
    const doc = root.document;
    if (!doc) return;
    const show = (resultId, errId) => {
      const result = doc.getElementById(resultId);
      if (result) result.style.display = 'block';
      const err = doc.getElementById(errId);
      if (err) { err.style.display = 'none'; err.textContent = ''; }
    };
    const defs = [
      {
        key: 'momentum', fn: 'runMomentumScanV3769', resultId: 'momentumResult', errId: 'momentumError',
        isRunning: () => momentumScanRunningV3762 || dayTradeScanRunningV1,
        aborted: () => momentumScanAbortV3762,
        get: () => lastMomentumScanDataV3762,
        restore(scan) {
          lastMomentumScanDataV3762 = scan;
          try { setMomentumProgressV3762(scan.done, scan.total, (scan.candidates || []).length, scan.failed || 0, scan.dataSkippedCount || 0, scan.financialSkipped || 0, scan.retryRecovered || 0); } catch (_) { /* optional UI */ }
          renderMomentumScanResultV3765(scan);
        },
      },
    ];
    for (const def of defs) {
      const original = root[def.fn];
      if (typeof original !== 'function' || original.__shitouScanCache) continue;
      let busy = false;
      let force = false;
      const wrapped = async function (...args) {
        if (busy) return;
        try { if (def.isRunning()) return; } catch (_) { /* fall through */ }
        busy = true;
        try {
          clearNotice(def.resultId);
          if (!force) {
            const hit = await load(def.key);
            if (hit) {
              try {
                def.restore(hit.payload);
                show(def.resultId, def.errId);
                doc.getElementById(def.resultId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                showNotice(def.resultId, { kind: 'restored', info: hit.info, onRescan: () => { force = true; wrapped(); } });
                return;
              } catch (e) {
                console.warn('[scan-cache] restore failed, rescanning', e);
                await clear(def.key);
              }
            }
          }
          force = false;
          await original.apply(this, args);
          let scan = null;
          let aborted = false;
          try { scan = def.get(); aborted = def.aborted(); } catch (_) { /* ignore */ }
          if (scan && scan.completed === true && !aborted && (scan.candidates?.length || scan.launchCandidates?.length || scan.done > 0)) {
            const info = await save(def.key, scan, { quality: scan.qualityPass, summary: `候選 ${(scan.candidates || []).length} 檔` });
            if (info) showNotice(def.resultId, { kind: 'saved', info });
          }
        } finally {
          busy = false;
        }
      };
      wrapped.__shitouScanCache = true;
      root[def.fn] = wrapped;
    }
  }

  /* ---- 切換至策略分頁時，若本機已有今日掃描結果則自動載入（無需重按查詢） ---- */
  const autoChecked = new Set();
  function tryAutoRestoreTab() {
    const doc = root.document;
    if (!doc || doc.body?.dataset?.workspaceV831 !== 'filters') return;
    const filter = String(doc.body.dataset.workspaceFilterV831 || '');
    if (filter === 'daytrade') {
      if (autoChecked.has('daytrade_v2')) return;
      autoChecked.add('daytrade_v2');
      const panel = doc.getElementById('dayTradeResult');
      if (panel && panel.style.display === 'block') return;
      Promise.resolve(root.ShitouDayTradeV2Ui?.restoreCached?.()).catch(() => {});
      return;
    }
    const map = {
      momentum: { key: 'momentum', resultId: 'momentumResult', fn: 'runMomentumScanV3769' },
      strong: { key: 'strong', resultId: 'strongStockResult', fn: 'runStrongStockScanV47' },
      macdplus: { key: 'macdplus_v2', resultId: 'macdPlusResult', fn: 'runMacdPlusScanV1' },
      aiscreener: { key: 'aiscreener', resultId: 'aiScreenerResult', fn: 'runAiScreenerScanV2' },
    };
    const spec = map[filter];
    if (!spec || autoChecked.has(spec.key)) return;
    autoChecked.add(spec.key);
    const panel = doc.getElementById(spec.resultId);
    if (panel && panel.style.display === 'block') return;
    load(spec.key).then((hit) => {
      if (!hit) return;
      const curPanel = doc.getElementById(spec.resultId);
      if (curPanel && curPanel.style.display === 'block') return;
      if (typeof root[spec.fn] === 'function') {
        Promise.resolve(root[spec.fn]()).catch(() => {});
      }
    }).catch(() => {});
  }

  function initAutoRestore() {
    const doc = root.document;
    if (!doc?.body) return;
    installLegacyWrappers();
    new root.MutationObserver(tryAutoRestoreTab).observe(doc.body, {
      attributes: true,
      attributeFilter: ['data-workspace-v831', 'data-workspace-filter-v831'],
    });
    tryAutoRestoreTab();
  }

  if (root.document) {
    if (root.document.readyState === 'complete') initAutoRestore();
    else root.addEventListener('load', initAutoRestore, { once: true });
  }

  return Object.freeze({
    effectiveSessionDate, normalizeDate, dataDateOf, encode, decode,
    load, save, clear, showNotice, clearNotice, installLegacyWrappers, tryAutoRestoreTab,
  });
});
