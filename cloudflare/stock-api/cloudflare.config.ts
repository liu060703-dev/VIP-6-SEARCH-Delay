export default {
  accountId: "c95eb3b495b6a27223103b763135f183",
  worker: {
    name: "vip-6-stock-api",
    entrypoint: "../../stock-worker.mjs",
    compatibilityDate: "2026-11-01",
    workersDev: true,
    env: {
      STOCK_MONTH_KV: { type: "kv", id: "3a3c309963834208bfe4f6e7e622e5d0" },
      STOCK_CACHE: { type: "kv", id: "91da580ef66e4ab59b3e5bdbf2995d50" },
    },
  },
};
