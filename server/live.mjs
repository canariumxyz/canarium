// Live numbers for the site, read from the fork with eth_call. Everything here is what the contracts say right now;
// nothing is computed from assumptions. Cached for a few seconds so many visitors make one set of calls.
import * as F from "../scripts/lib/fork.mjs";

const CACHE_MS = 4000;
const QUOTE_PAYOUT = 1_000_000_000n; // 1,000 USDG: the "cover from" line quotes this payout
const CANARY_ABI = { secp256k1: F.ABI.Secp256k1Canary, bn254: F.ABI.Bn254Canary, p256: F.ABI.P256Canary };

export function createLive({ log = () => {} } = {}) {
  let cache = null;
  let at = 0;

  async function read() {
    const dep = F.deployment();
    const head = await F.rpc("eth_getBlockByNumber", ["latest", false]);
    const block = Number(head.number);
    const ts = Number(head.timestamp);
    const canaries = [];
    for (const [i, curve] of dep.pools.entries()) {
      const addr = dep.canaries[curve].address;
      const abi = CANARY_ABI[curve];
      const [alive, bounty, aliveSince, diedAt] = await Promise.all([
        F.call(addr, abi, "alive"), F.call(addr, abi, "bounty"), F.call(addr, abi, "aliveSince"), F.call(addr, abi, "diedAt"),
      ]);
      const pool = await F.call(dep.Cover.address, F.ABI.Cover, "pool", [BigInt(i)]);
      const free = pool.assets > pool.reserved ? pool.assets - pool.reserved : 0n;
      const quotes = {};
      for (const [t, days] of [[0, 30], [1, 90], [2, 180]]) {
        quotes[days] = free >= QUOTE_PAYOUT ? Number(await F.call(dep.Cover.address, F.ABI.Cover, "quote", [BigInt(i), BigInt(t), QUOTE_PAYOUT])) / 1e6 : null;
      }
      const rateBps = Number(await F.call(dep.Cover.address, F.ABI.Cover, "rateBps", [BigInt(i), 0n]));
      canaries.push({
        curve, pool: i, address: addr, alive, bountyWei: bounty.toString(), bountyEth: Number(bounty) / 1e18,
        aliveSince: Number(aliveSince), diedAt: Number(diedAt), aliveForSec: alive ? ts - Number(aliveSince) : 0,
        seed: F.NUMS[curve].seed, point: { x: F.NUMS[curve].x, y: F.NUMS[curve].y }, numsAddress: F.NUMS[curve].address || null,
        cover: {
          assetsUsdg: Number(pool.assets) / 1e6, reservedUsdg: Number(pool.reserved) / 1e6, freeUsdg: Number(free) / 1e6,
          premiumsUsdg: Number(pool.premiums) / 1e6, paidUsdg: Number(pool.paid) / 1e6,
          utilisation: pool.assets === 0n ? 0 : Number((pool.reserved * 10000n) / pool.assets) / 10000,
          rateNowBps: rateBps, quotePer1000: quotes,
        },
      });
    }
    const [policies, lifeboats] = await Promise.all([
      F.call(dep.Cover.address, F.ABI.Cover, "policyCount"),
      F.call(dep.Lifeboat.address, F.ABI.Lifeboat, "count"),
    ]);
    return {
      network: "fork", chainId: 4663, block, timestamp: ts, readAt: Math.floor(Date.now() / 1000),
      totalBountyEth: canaries.reduce((s, c) => s + c.bountyEth, 0),
      canaries, policies: Number(policies), lifeboats: Number(lifeboats),
      contracts: { Lifeboat: dep.Lifeboat.address, Cover: dep.Cover.address, USDG: F.USDG, ...Object.fromEntries(Object.entries(dep.canaries).map(([k, v]) => [`canary_${k}`, v.address])) },
    };
  }

  return {
    async get() {
      if (cache && Date.now() - at < CACHE_MS) return cache;
      try {
        cache = await read();
        at = Date.now();
      } catch (e) {
        log("live read failed: " + e.message);
        if (!cache) throw e;
      }
      return cache;
    },
    reset() { at = 0; },
  };
}
