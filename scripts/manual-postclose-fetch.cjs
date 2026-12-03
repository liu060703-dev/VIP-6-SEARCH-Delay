#!/usr/bin/env node
'use strict';
/**
 * 孫悟空STOCK V9.3｜本機一鍵手動擷取證交所盤後資料並重建全站共享中樞
 * ----------------------------------------------------------------------------
 * 依序執行：
 *   1. TWSE / TPEx 官方全市場收盤行情快照 (update-market-snapshot.mjs + verify)
 *   2. 官方加權指數日K (update-index-snapshot.cjs)
 *   3. 官方公司實收資本額 (update-company-capital.cjs)
 *   4. 三大法人籌碼 (update-institutional-chips.cjs)
 *   5. 台股主被動 ETF 每日持股異動 (update-etf-holdings.cjs)
 *   6. 重建全站共享中樞 (data/market/postclose-hub.json + telegram-strategies.json)
 *
 * 使用方式：
 *   npm.cmd run postclose:fetch
 *   node scripts/manual-postclose-fetch.cjs --skip-etf
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));

const steps = [
  { name: '證交所／櫃買中心全市場收盤行情', cmd: ['scripts/update-market-snapshot.mjs'], optional: false },
  { name: '盤後行情完整性驗證', cmd: ['scripts/verify-market-snapshot.mjs'], optional: false },
  { name: '加權指數 (TAIEX) 官方日K', cmd: ['scripts/update-index-snapshot.cjs'], optional: true },
  { name: '上市公司／上櫃公司實收資本額', cmd: ['scripts/update-company-capital.cjs'], optional: true },
  { name: '三大法人買賣超籌碼板塊', cmd: ['scripts/update-institutional-chips.cjs'], optional: true },
  ...(!args.has('--skip-etf')
    ? [{ name: '台股 20 檔主被動 ETF 每日持股異動', cmd: ['scripts/update-etf-holdings.cjs'], optional: true }]
    : []),
  { name: '重建八大版塊共享中樞與 Telegram 策略快照', cmd: ['scripts/build-postclose-hub.cjs'], optional: false },
];

for (const step of steps) {
  console.log(`\n=== 📡 [手動擷取] ${step.name} ===`);
  const res = spawnSync(process.execPath, step.cmd, { cwd: ROOT, stdio: 'inherit' });
  if (res.status !== 0) {
    if (step.optional) {
      console.warn(`⚠️ ${step.name} 執行未完全成功（exit ${res.status}），繼續後續步驟。`);
    } else {
      console.error(`❌ ${step.name} 失敗（exit ${res.status}），已中止。`);
      process.exit(res.status || 1);
    }
  }
}

console.log('\n✅ 手動擷取證交所盤後資料並同步至全站共享中樞完成！');
