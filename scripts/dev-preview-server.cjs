#!/usr/bin/env node
'use strict';
/**
 * Local preview HTTP server for VIP-6-SEARCH-Delay (port 8765 by default).
 * Serves static site files with Cache-Control: no-store AND mounts:
 *   - GET  /__api/postclose-status     → delegates to market-worker.mjs (?market=POSTCLOSE_STATUS)
 *   - POST /__api/postclose-live-fetch → delegates to market-worker.mjs (?market=POSTCLOSE_LIVE_FETCH)
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PREVIEW_PORT || 8765);
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const memKv = new Map();
const mockEnv = {
  GITHUB_REPO: 'liu060703-dev/VIP-6-SEARCH-Delay',
  MARKET_SNAPSHOT_URL: 'https://raw.githubusercontent.com/liu060703-dev/VIP-6-SEARCH-Delay/main/data/market/latest.json',
  MARKET_KV: {
    get: async (k) => (memKv.has(k) ? memKv.get(k) : null),
    put: async (k, v) => { memKv.set(k, String(v)); },
  },
};

let workerPromise = null;
function getWorker() {
  if (!workerPromise) {
    workerPromise = import(pathToFileURL(path.join(ROOT, 'market-worker.mjs')).href).then((m) => m.default);
  }
  return workerPromise;
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (
      reqUrl.pathname === '/__api/postclose-status' ||
      reqUrl.pathname === '/__api/postclose-live-fetch' ||
      reqUrl.pathname === '/__api/twse-realtime'
    ) {
      const worker = await getWorker();
      const market =
        reqUrl.pathname === '/__api/postclose-status'
          ? 'POSTCLOSE_STATUS'
          : reqUrl.pathname === '/__api/twse-realtime'
          ? 'TWSE_REALTIME'
          : 'POSTCLOSE_LIVE_FETCH';
      const targetUrl = new URL(`https://vip-6-market-api.liu060703.workers.dev/?market=${market}`);
      for (const [k, v] of reqUrl.searchParams.entries()) {
        if (k !== 'market') targetUrl.searchParams.set(k, v);
      }
      const wReq = new Request(targetUrl.toString(), {
        method: req.method,
        headers: { Origin: `http://${HOST}:${PORT}` },
      });
      const wRes = await worker.fetch(wReq, mockEnv);
      const body = await wRes.text();
      res.writeHead(wRes.status, {
        'Content-Type': wRes.headers.get('content-type') || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    const urlPath = decodeURIComponent(reqUrl.pathname);
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const fp = path.join(ROOT, rel);
    if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(fp).pipe(res);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Preview server (with live TWSE post-close API) listening on http://${HOST}:${PORT}/`);
});
