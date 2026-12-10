// "Try it now" playground (FIX 3): three hands-on tabs that act on the LOCAL FORK through a server-side demo account.
// The demo account exists only on the fork (auto-impersonated by anvil, fork balances from the faucet), it holds no real
// funds, and none of its writes are journaled: the next re-fork (every 6-9 minutes) wipes them, so the live pools
// return to their journaled state on their own. The server builds every calldata itself from a fixed list of calls;
// the browser only supplies signatures, roots and choices, never a target or raw calldata.
//   GET  /api/play/stats       attempts / killed / lifeboats / covers / Q-Day runs (counts only, no IPs)
//   GET  /api/play/challenge   what the browser must sign to claim a canary as the demo account
//   POST /api/play/kill        send that claim to the real canary contract (it reverts: nobody holds the key)
//   POST /api/play/lifeboat    register a WOTS+ root made in the browser, put 1 USDG in it
//   POST /api/play/evacuate    relay a one-time signature (first use moves the USDG, a second use is refused)
//   GET  /api/play/quote       Cover.quote for curve / term / payout
//   POST /api/play/buy         buy that cover with the demo account into the browser's lifeboat
//   POST /api/play/qday        on an evm_snapshot: replay the same cover against a stand-in canary with a public key,
//                              kill it, pay the cover into the lifeboat, read the balance, then evm_revert
import fs from "node:fs";
import path from "node:path";
import { encodeFunctionData, keccak256, toHex, numberToHex } from "viem";
import { sign as signHash, privateKeyToAccount } from "viem/accounts";
import * as F from "../scripts/lib/fork.mjs";

const DEMO = F.actor("playground-demo"); // fork-only account, no key anyone needs: anvil impersonates it
const KNOWN_KEY = keccak256(toHex("canarium/demo/known-key/fork-only")); // the fork run's public demo key (DemoCanary)
const KNOWN = privateKeyToAccount(KNOWN_KEY);
const STATS_FILE = path.join(F.DATA, "playground-stats.json");
const U = (n) => BigInt(Math.round(n * 1e6));
const POOLS = ["secp256k1", "bn254", "p256"];
const KILLABLE = { secp256k1: "Secp256k1Canary", p256: "P256Canary" };
const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const MAX_U256 = 2n ** 256n - 1n;

export function createPlay({ log = () => {}, live, exclusive }) {
  const stats = { attempts: 0, killed: 0, lifeboats: 0, evacuations: 0, reuseRefused: 0, covers: 0, qday: 0, ...(fs.existsSync(STATS_FILE) ? JSON.parse(fs.readFileSync(STATS_FILE, "utf8")) : {}) };
  const bump = (k) => { stats[k]++; fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 1)); };
  const dep = () => F.deployment();

  // one demo write at a time: the steps of a tab never interleave with another visitor's
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  const rc2out = (rc, extra = {}) => ({ tx: rc.transactionHash, block: Number(BigInt(rc.blockNumber)), gasUsed: Number(BigInt(rc.gasUsed)), ok: rc.status === "0x1", ...extra });
  async function demoSend(to, abi, functionName, args, { gas = 1_500_000n, value = 0n, label = functionName } = {}) {
    const data = encodeFunctionData({ abi, functionName, args });
    const error = await F.revertName(DEMO, to, data); // decode the custom error before it is mined
    const rc = await F.send(DEMO, to, data, { gas, value, label: "playground " + label, allowRevert: true, record: false });
    return rc2out(rc, rc.status === "0x1" ? {} : { error: error || "reverted" });
  }
  async function ensureFunds() {
    const eth = BigInt(await F.rpc("eth_getBalance", [DEMO, "latest"]));
    if (eth < 10n ** 18n) await F.rpc("anvil_setBalance", [DEMO, numberToHex(10n ** 19n)]);
    const usdg = await F.call(F.USDG, F.ERC20_ABI, "balanceOf", [DEMO]);
    if (usdg < U(20_000)) await F.faucetToken(F.USDG, DEMO, U(100_000), { record: false });
  }
  async function ensureAllowance(spender) {
    const a = await F.call(F.USDG, F.ERC20_ABI, "allowance", [DEMO, spender]);
    if (a < U(1_000_000)) {
      const r = await demoSend(F.USDG, F.ERC20_ABI, "approve", [spender, MAX_U256], { label: "approve" });
      if (!r.ok) throw new Error("approve failed on the fork");
    }
  }

  // ------------------------------------------------------------------ a. try to kill the canary
  async function challenge(curve) {
    if (!KILLABLE[curve]) throw bad("curve must be secp256k1 or p256 (BN254 claims need a commit first)");
    const c = dep().canaries[curve];
    const abi = F.ABI[KILLABLE[curve]];
    const digest = curve === "p256" ? await F.call(c.address, abi, "claimHash", [DEMO]) : await F.call(c.address, abi, "claimDigest", [DEMO]);
    return { curve, canary: c.address, claimer: DEMO, digest, chainId: 4663, alive: await F.call(c.address, abi, "alive") };
  }
  async function kill(body) {
    const curve = String(body.curve || "");
    if (!KILLABLE[curve]) throw bad("curve must be secp256k1 or p256");
    const c = dep().canaries[curve];
    let args;
    if (curve === "secp256k1") {
      if (!/^0x[0-9a-fA-F]{130}$/.test(body.sig || "")) throw bad("sig must be a 65-byte hex signature");
      args = [body.sig, DEMO, 0n];
    } else {
      if (!HEX32.test(body.r || "") || !HEX32.test(body.s || "")) throw bad("r and s must be 32-byte hex");
      args = [BigInt(body.r), BigInt(body.s), DEMO, 0n];
    }
    return serial(async () => {
      await ensureFunds();
      const out = await demoSend(c.address, F.ABI[KILLABLE[curve]], "claim", args, { gas: 400_000n, label: `claim ${curve} canary` });
      bump("attempts");
      if (out.ok) { bump("killed"); log(`playground: ${curve} canary claim SUCCEEDED (tx ${out.tx})`); }
      live.reset();
      return { ...out, curve, canary: c.address, stats: { attempts: stats.attempts, killed: stats.killed } };
    });
  }

  // ------------------------------------------------------------------ b. make a lifeboat
  async function lifeboat(body) {
    if (!HEX32.test(body.root || "") || !HEX32.test(body.pubSeed || "") || /^0x0+$/.test(body.root)) throw bad("root and pubSeed must be 32-byte hex");
    const L = dep().Lifeboat.address;
    return serial(async () => {
      await ensureFunds();
      const reg = await demoSend(L, F.ABI.Lifeboat, "register", [body.root, body.pubSeed], { gas: 300_000n, label: "register lifeboat" });
      if (!reg.ok) return { register: reg };
      const id = Number(await F.call(L, F.ABI.Lifeboat, "count"));
      await ensureAllowance(L);
      const fill = await demoSend(L, F.ABI.Lifeboat, "deposit", [BigInt(id), F.USDG, U(1)], { gas: 300_000n, label: "fill lifeboat" });
      bump("lifeboats");
      live.reset();
      return { id, lifeboat: L, register: reg, fill: { ...fill, amountUsdg: 1 }, token: F.USDG };
    });
  }
  async function evacuate(body) {
    const id = int(body.id, 1, 1e9, "id"), leaf = int(body.leaf, 0, 63, "leaf");
    if (!ADDR.test(body.to || "")) throw bad("to must be a 0x address");
    if (!Array.isArray(body.sig) || body.sig.length !== 67 || !body.sig.every((x) => HEX32.test(x))) throw bad("sig must be 67 x 32-byte hex");
    if (!Array.isArray(body.path) || body.path.length !== 6 || !body.path.every((x) => HEX32.test(x))) throw bad("path must be 6 x 32-byte hex");
    const L = dep().Lifeboat.address;
    return serial(async () => {
      await ensureFunds();
      const before = await F.call(L, F.ABI.Lifeboat, "balanceOf", [BigInt(id), F.USDG]);
      const out = await demoSend(L, F.ABI.Lifeboat, "evacuate", [BigInt(id), [F.USDG], body.to, BigInt(leaf), body.sig, body.path], { gas: 3_000_000n, label: "evacuate lifeboat" });
      if (out.ok) bump("evacuations"); else if (out.error === "LeafUsed") bump("reuseRefused");
      const after = await F.call(L, F.ABI.Lifeboat, "balanceOf", [BigInt(id), F.USDG]);
      const toBal = await F.call(F.USDG, F.ERC20_ABI, "balanceOf", [body.to]);
      return { ...out, id, leaf, to: body.to, movedUsdg: Number(before - after) / 1e6, toBalanceUsdg: Number(toBal) / 1e6, relayer: DEMO };
    });
  }

  // ------------------------------------------------------------------ c. get cover + simulate Q-Day
  function coverArgs(q) {
    const curve = String(q.curve || "");
    const p = POOLS.indexOf(curve);
    if (p < 0) throw bad("curve must be secp256k1, bn254 or p256");
    const term = int(q.term, 0, 2, "term");
    const payout = int(q.payout, 100, 2000, "payout (100 to 2,000 USDG)");
    return { curve, p, term, payout };
  }
  async function quote(q) {
    const { curve, p, term, payout } = coverArgs(q);
    const C = dep().Cover.address;
    const free = await F.call(C, F.ABI.Cover, "freeCapacity", [BigInt(p)]);
    const enough = free >= U(payout);
    const premium = enough ? await F.call(C, F.ABI.Cover, "quote", [BigInt(p), BigInt(term), U(payout)]) : null;
    return { curve, term, days: [30, 90, 180][term], payout, premiumUsdg: premium == null ? null : Number(premium) / 1e6, freeUsdg: Number(free) / 1e6 };
  }
  async function buy(body) {
    const { curve, p, term, payout } = coverArgs(body);
    const lb = int(body.lifeboatId, 1, 1e9, "lifeboatId");
    const C = dep().Cover.address;
    return serial(async () => {
      await ensureFunds();
      await ensureAllowance(C);
      const q = await F.call(C, F.ABI.Cover, "quote", [BigInt(p), BigInt(term), U(payout)]);
      const out = await demoSend(C, F.ABI.Cover, "buy", [BigInt(p), BigInt(term), U(payout), BigInt(lb), q], { gas: 600_000n, label: `buy ${curve} cover` });
      if (!out.ok) return { ...out, curve };
      const id = Number(await F.call(C, F.ABI.Cover, "policyCount"));
      const pol = await F.call(C, F.ABI.Cover, "policy", [BigInt(id)]);
      bump("covers");
      live.reset();
      return { ...out, coverId: id, curve, term, days: [30, 90, 180][term], payoutUsdg: payout, premiumUsdg: Number(q) / 1e6, lifeboatId: lb, start: Number(pol.start), end: Number(pol.end), buyer: DEMO };
    });
  }
  async function qday(body) {
    const id = int(body.coverId, 1, 1e9, "coverId");
    const d = dep();
    const C = d.Cover.address, L = d.Lifeboat.address;
    const pol = await F.call(C, F.ABI.Cover, "policy", [BigInt(id)]);
    if (pol.buyer.toLowerCase() !== DEMO.toLowerCase()) throw bad("only covers bought in this playground can be replayed");
    return exclusive(async () => {
      const steps = [];
      const step = (title, r) => { steps.push({ title, tx: r.tx, gasUsed: r.gasUsed, ok: r.ok, error: r.error }); if (!r.ok) throw new Error(`${title}: ${r.error}`); return r; };
      const before = await F.call(L, F.ABI.Lifeboat, "balanceOf", [pol.lifeboatId, F.USDG]);
      const snap = await F.rpc("evm_snapshot", []);
      let after = before, payout = 0n;
      try {
        await ensureFunds();
        const canary = await F.deployOne("DemoCanary", [KNOWN.address, L], "playground stand-in canary", { record: false, from: DEMO });
        steps.push({ title: "Deploy a stand-in canary whose private key is public", tx: canary.tx, gasUsed: canary.gasUsed, ok: true });
        const cover = await F.deployOne("Cover", [F.USDG, L, [canary.address]], "playground stand-in pool", { record: false, from: DEMO });
        steps.push({ title: "Deploy a Cover pool over it", tx: cover.tx, gasUsed: cover.gasUsed, ok: true });
        await ensureAllowance(cover.address);
        step("Underwrite the pool with 3x your payout", await demoSend(cover.address, F.ABI.Cover, "deposit", [0n, pol.payout * 3n], { label: "qday deposit" }));
        step("Fund the stand-in canary with 0.1 ETH", await demoSend(canary.address, F.ABI.DemoCanary, "topUp", [], { value: 10n ** 17n, label: "qday topUp" }));
        const q = await F.call(cover.address, F.ABI.Cover, "quote", [0n, BigInt(pol.term), pol.payout]);
        step(`Buy the same cover: ${Number(pol.payout) / 1e6} USDG, ${[30, 90, 180][pol.term]} days, into lifeboat #${pol.lifeboatId}`, await demoSend(cover.address, F.ABI.Cover, "buy", [0n, BigInt(pol.term), pol.payout, pol.lifeboatId, q], { gas: 600_000n, label: "qday buy" }));
        const digest = await F.call(canary.address, F.ABI.DemoCanary, "claimDigest", [DEMO]);
        const sig = await signHash({ hash: digest, privateKey: KNOWN_KEY, to: "hex" });
        step("Q-Day: a valid claim. The stand-in canary dies", await demoSend(canary.address, F.ABI.DemoCanary, "claim", [sig, DEMO, 0n], { gas: 400_000n, label: "qday claim" }));
        steps[steps.length - 1].death = true;
        step("Anyone triggers the payout: Cover pays into your lifeboat", await demoSend(cover.address, F.ABI.Cover, "claim", [1n], { gas: 600_000n, label: "qday payout" }));
        after = await F.call(L, F.ABI.Lifeboat, "balanceOf", [pol.lifeboatId, F.USDG]);
        payout = after - before;
      } finally {
        const ok = await F.rpc("evm_revert", [snap]);
        steps.push({ title: ok ? "evm_revert: the throwaway copy is gone, the live fork is unchanged" : "evm_revert FAILED", ok: !!ok, revert: true });
        live.reset();
      }
      const restored = await F.call(L, F.ABI.Lifeboat, "balanceOf", [pol.lifeboatId, F.USDG]);
      const alive = await Promise.all(POOLS.map((k) => F.call(d.canaries[k].address, F.ABI.Secp256k1Canary, "alive")));
      bump("qday");
      return { coverId: id, lifeboatId: Number(pol.lifeboatId), steps, lifeboatUsdg: { before: Number(before) / 1e6, onSnapshot: Number(after) / 1e6, afterRevert: Number(restored) / 1e6 }, paidUsdg: Number(payout) / 1e6, liveCanariesAlive: alive.filter(Boolean).length };
    });
  }

  const publicStats = () => ({ ...stats, demoAccount: DEMO });
  return { DEMO, challenge, kill, lifeboat, evacuate, quote, buy, qday, stats: publicStats };
}

function bad(msg) { return Object.assign(new Error(msg), { status: 400, expose: true }); }
function int(v, lo, hi, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${name} must be a whole number from ${lo} to ${hi}`);
  return n;
}
