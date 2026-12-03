'use strict';
/**
 * 向下相容入口：直接委派給統一盤後共享資料管線 (scripts/build-postclose-hub.cjs)，
 * 確保同時產出 data/market/postclose-hub.json 與 data/market/telegram-strategies.json。
 */
const { buildPostCloseHub } = require('./build-postclose-hub.cjs');

async function build() {
  const { telegram } = buildPostCloseHub();
  return telegram;
}

if (require.main === module) {
  build().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { build, buildPostCloseHub };
