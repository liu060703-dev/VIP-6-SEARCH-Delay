export default {
  accountId: "c95eb3b495b6a27223103b763135f183",
  worker: {
    name: "vip-6-telegram-bot",
    entrypoint: "../../telegram-bot-worker.mjs",
    compatibilityDate: "2026-11-01",
    workersDev: true,
    triggers: [
      // UTC 12:15-14:45 Mon-Fri = Taipei 20:15-22:45 (runs right after the unified 20:00 Taipei capture)
      { type: "scheduled", schedule: "15,45 12-14 * * 1-5" },
    ],
    env: {
      STOCK_API: { type: "worker", worker: "vip-6-stock-api" },
      MARKET_API: { type: "worker", worker: "vip-6-market-api" },
      SITE_ASSETS: { type: "worker", worker: "vip-6-search-delay" },
      TELEGRAM_BOT_KV: { type: "kv", id: "7e69d19f86e84036a4a8b97f06f92930" },
      SITE_BASE_URL: {
        type: "text",
        value: "https://vip-6-search-delay.liu060703.workers.dev",
      },
      DATA_FALLBACK_URL: {
        type: "text",
        value: "https://liu060703-dev.github.io/VIP-6-SEARCH-Delay",
      },
    },
  },
};
