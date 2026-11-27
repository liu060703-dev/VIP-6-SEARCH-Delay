export default {
  accountId: "c95eb3b495b6a27223103b763135f183",
  worker: {
    name: "vip-6-telegram-bot",
    entrypoint: "../../telegram-bot-worker.mjs",
    compatibilityDate: "2026-11-01",
    workersDev: true,
    env: {
      STOCK_API: { type: "worker", worker: "vip-6-stock-api" },
      MARKET_API: { type: "worker", worker: "vip-6-market-api" },
      SITE_BASE_URL: {
        type: "text",
        value: "https://vip-6-search-delay.liu060703.workers.dev",
      },
    },
  },
};
