export default {
  accountId: "c95eb3b495b6a27223103b763135f183",
  worker: {
    name: "vip-6-market-api",
    entrypoint: "../../market-worker.mjs",
    compatibilityDate: "2026-11-01",
    workersDev: true,
    env: {
      MARKET_KV: { type: "kv", id: "ffa07aff4ecb4787be50e2377c1aa6a3" },
      FIB_API: { type: "worker", worker: "vip-6-stock-api" },
      MARKET_SNAPSHOT_URL: {
        type: "text",
        value: "https://raw.githubusercontent.com/liu060703-dev/VIP-6-SEARCH-Delay/main/data/market/latest.json",
      },
      GITHUB_REPO: {
        type: "text",
        value: "liu060703-dev/VIP-6-SEARCH-Delay",
      },
    },
  },
};
