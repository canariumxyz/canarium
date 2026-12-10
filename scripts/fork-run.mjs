// The fork run, on the local anvil fork of Robinhood Chain (chain 4663), in the real USDG token:
//   live set   fund the three NUMS canaries, 2 underwriters deposit, 3 lifeboats registered (SDK keys), 3 covers bought
//   demo set   a SEPARATE DemoCanary whose private key is public + its own Cover pool: underwriter, 3 covers, then a
//              SIMULATED death (claim signed with the public demo key) -> 3 covers paid into lifeboats -> each lifeboat
//              releases with a WOTS+ one-time signature from the SDK; a reused key and a redirected signature are refused.
// Every tx hash and gas used goes to data/fork-run.json. The site shows the demo part as "fork run (simulated death)" and
// never mixes it into the live canary numbers. Run through `npm run fork` (first start).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, keccak256, toHex, formatEther } from "viem";
import { sign as signHash, privateKeyToAccount } from "viem/accounts";
import * as F from "./lib/fork.mjs";
import * as S from "../sdk/src/index.ts";

const log = (m) => console.log(`[fork-run] ${m}`);
const U = (n) => BigInt(Math.round(n * 1e6)); // USDG, 6 decimals
const E = (n) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const fmtU = (v) => (Number(v) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });

/** Public, fork-only demo material. Never used for anything but this fork. */
export const DEMO_KEY = keccak256(toHex("canarium/demo/known-key/fork-only"));
const demoSeed = (name) => S.fromHex(keccak256(toHex("canarium.fork.lifeboat-seed." + name)));

export async function runForkRun() {
  const dep = F.deployment();
  if (!dep) throw new Error("no deployment: start the fork first (npm run fork)");
  const L = dep.Lifeboat.address, C = dep.Cover.address;
  const forkBlock = Number(await F.rpc("eth_blockNumber"));
  const steps = [];
  const refusals = [];
  const t0 = Date.now();
  const rec = (phase, title, rc, extra = {}) => {
    const s = { n: steps.length + 1, phase, title, tx: rc.transactionHash, block: Number(BigInt(rc.blockNumber)), gasUsed: Number(BigInt(rc.gasUsed)), ...extra };
    steps.push(s);
    log(`${String(s.n).padStart(2)} ${phase.padEnd(7)} ${title} (gas ${s.gasUsed})`);
    return s;
  };
  const w = (from, to, abi, fn, args, label, value = 0n) => F.write(from, to, abi, fn, args, label, value);

  // ---------------------------------------------------------------- actors
  const who = {
    sponsor: F.actor("bounty-sponsor"),
    uw1: F.actor("underwriter-1"), uw2: F.actor("underwriter-2"),
    ada: F.actor("buyer-ada"), bo: F.actor("buyer-bo"), cy: F.actor("buyer-cy"),
    breaker: F.actor("demo-breaker"),
  };
  for (const a of Object.values(who)) await F.fund(a, E(5));
  await F.fund(who.sponsor, E(10));
  for (const a of [who.uw1, who.uw2]) await F.faucetToken(F.USDG, a, U(100_000));
  for (const a of [who.ada, who.bo, who.cy]) await F.faucetToken(F.USDG, a, U(2_000));

  // ---------------------------------------------------------------- live set: bounties
  const bounties = { secp256k1: 0.5, bn254: 0.3, p256: 0.2 };
  for (const [curve, eth] of Object.entries(bounties)) {
    const c = dep.canaries[curve].address;
    const abi = curve === "secp256k1" ? F.ABI.Secp256k1Canary : curve === "bn254" ? F.ABI.Bn254Canary : F.ABI.P256Canary;
    rec("live", `Fund the ${curve} canary with ${eth} ETH`, await w(who.sponsor, c, abi, "topUp", [], `topUp ${curve}`, E(eth)), { curve, amountEth: eth });
  }

  // ---------------------------------------------------------------- live set: underwriters
  for (const u of [who.uw1, who.uw2]) rec("live", `Underwriter ${u === who.uw1 ? 1 : 2} approves USDG to Cover`, await w(u, F.USDG, F.ERC20_ABI, "approve", [C, 2n ** 256n - 1n], "approve USDG"));
  const deposits = [[who.uw1, 0, 25_000], [who.uw1, 1, 10_000], [who.uw2, 0, 15_000], [who.uw2, 2, 8_000]];
  for (const [u, p, amt] of deposits) rec("live", `Underwriter ${u === who.uw1 ? 1 : 2} deposits ${amt.toLocaleString("en-US")} USDG into the ${dep.pools[p]} pool`, await w(u, C, F.ABI.Cover, "deposit", [BigInt(p), U(amt)], `deposit pool ${p}`), { pool: dep.pools[p], amountUsdg: amt });

  // ---------------------------------------------------------------- lifeboats (SDK keys, public demo seeds)
  const boats = {};
  for (const name of ["ada", "bo", "cy"]) {
    const seed = demoSeed(name);
    const boat = S.buildBoat(seed);
    const rc = await w(who[name], L, F.ABI.Lifeboat, "register", [boat.root, boat.pubSeed], `register lifeboat ${name}`);
    const id = Number(await F.call(L, F.ABI.Lifeboat, "count"));
    boats[name] = { id, seed, boat, root: boat.root, nextLeaf: 0 };
    rec("live", `Buyer ${name} registers a lifeboat (64 WOTS+ keys, root ${boat.root.slice(0, 10)}...)`, rc, { lifeboatId: id, root: boat.root });
  }

  // ---------------------------------------------------------------- live covers
  for (const name of ["ada", "bo", "cy"]) rec("live", `Buyer ${name} approves USDG to Cover`, await w(who[name], F.USDG, F.ERC20_ABI, "approve", [C, 2n ** 256n - 1n], "approve USDG"));
  const liveCovers = [["ada", 0, 1, 5_000], ["bo", 1, 2, 3_000], ["cy", 2, 0, 2_000]];
  for (const [name, p, term, payout] of liveCovers) {
    const q = await F.call(C, F.ABI.Cover, "quote", [BigInt(p), BigInt(term), U(payout)]);
    const rc = await w(who[name], C, F.ABI.Cover, "buy", [BigInt(p), BigInt(term), U(payout), BigInt(boats[name].id), q], `buy cover ${name}`);
    rec("live", `Buyer ${name} buys ${payout.toLocaleString("en-US")} USDG of ${dep.pools[p]} cover for ${[30, 90, 180][term]} days, premium ${fmtU(q)} USDG`, rc, { pool: dep.pools[p], payoutUsdg: payout, premiumUsdg: Number(q) / 1e6, termDays: [30, 90, 180][term], lifeboatId: boats[name].id });
  }

  // a refusal on the live set: underwriter lock
  refusals.push({ title: "Underwriter 1 tries to withdraw before the 30-day lock", error: await F.revertName(who.uw1, C, encodeFunctionData({ abi: F.ABI.Cover, functionName: "withdraw", args: [0n, U(1_000)] })) });
  // a refusal on the live set: a random key cannot kill the NUMS canary
  {
    const rnd = privateKeyToAccount(keccak256(toHex("canarium.fork.random-attacker")));
    const digest = await F.call(dep.canaries.secp256k1.address, F.ABI.Secp256k1Canary, "claimDigest", [rnd.address]);
    const sig = await signHash({ hash: digest, privateKey: keccak256(toHex("canarium.fork.random-attacker")), to: "hex" });
    refusals.push({ title: "A random key tries to claim the live secp256k1 canary", error: await F.revertName(rnd.address, dep.canaries.secp256k1.address, encodeFunctionData({ abi: F.ABI.Secp256k1Canary, functionName: "claim", args: [sig, rnd.address, 0n] })) });
  }

  // ---------------------------------------------------------------- demo set (SIMULATED death)
  const demoAccount = privateKeyToAccount(DEMO_KEY);
  const demoCanary = await F.deployOne("DemoCanary", [demoAccount.address, L], "deploy DemoCanary (public key, fork run only)");
  rec("demo", "Deploy a DemoCanary locked to a key whose private key is public (fork run only)", { transactionHash: demoCanary.tx, blockNumber: demoCanary.block, gasUsed: demoCanary.gasUsed }, { address: demoCanary.address });
  const demoCover = await F.deployOne("Cover", [F.USDG, L, [demoCanary.address]], "deploy demo Cover (DemoCanary pool)");
  rec("demo", "Deploy a separate Cover pool for the DemoCanary", { transactionHash: demoCover.tx, blockNumber: demoCover.block, gasUsed: demoCover.gasUsed }, { address: demoCover.address });
  const DC = demoCover.address;
  rec("demo", "Fund the DemoCanary with 0.1 ETH", await w(who.sponsor, demoCanary.address, F.ABI.DemoCanary, "topUp", [], "topUp demo", E(0.1)));
  rec("demo", "Underwriter 1 approves USDG to the demo pool", await w(who.uw1, F.USDG, F.ERC20_ABI, "approve", [DC, 2n ** 256n - 1n], "approve demo"));
  rec("demo", "Underwriter 1 deposits 10,000 USDG into the demo pool", await w(who.uw1, DC, F.ABI.Cover, "deposit", [0n, U(10_000)], "deposit demo"), { amountUsdg: 10_000 });
  const demoCovers = [["ada", 1, 2_000], ["bo", 2, 1_500], ["cy", 0, 1_000]];
  const demoIds = [];
  for (const [name, term, payout] of demoCovers) {
    await w(who[name], F.USDG, F.ERC20_ABI, "approve", [DC, 2n ** 256n - 1n], "approve demo");
    const q = await F.call(DC, F.ABI.Cover, "quote", [0n, BigInt(term), U(payout)]);
    const rc = await w(who[name], DC, F.ABI.Cover, "buy", [0n, BigInt(term), U(payout), BigInt(boats[name].id), q], `demo buy ${name}`);
    demoIds.push(Number(await F.call(DC, F.ABI.Cover, "policyCount")));
    rec("demo", `Buyer ${name} buys ${payout.toLocaleString("en-US")} USDG of demo cover for ${[30, 90, 180][term]} days, premium ${fmtU(q)} USDG`, rc, { payoutUsdg: payout, premiumUsdg: Number(q) / 1e6, lifeboatId: boats[name].id });
  }

  // the break: the "breaker" signs the claim with the public demo key (stands in for someone who solved the curve)
  const digest = await F.call(demoCanary.address, F.ABI.DemoCanary, "claimDigest", [who.breaker]);
  const claimSig = await signHash({ hash: digest, privateKey: DEMO_KEY, to: "hex" });
  // first, the same signature copied by someone else is refused
  refusals.push({ title: "A copier replays the breaker's claim signature from the mempool", error: await F.revertName(who.sponsor, demoCanary.address, encodeFunctionData({ abi: F.ABI.DemoCanary, functionName: "claim", args: [claimSig, who.sponsor, 0n] })) });
  const deathRc = await w(who.breaker, demoCanary.address, F.ABI.DemoCanary, "claim", [claimSig, who.breaker, 0n], "demo claim (simulated death)");
  const death = rec("death", "SIMULATED BREAK: the claim verifies, the DemoCanary dies and pays its 0.1 ETH bounty to the breaker", deathRc, { canary: demoCanary.address, bountyEth: 0.1 });
  refusals.push({ title: "Anyone tries to buy new demo cover after the death", error: await F.revertName(who.ada, DC, encodeFunctionData({ abi: F.ABI.Cover, functionName: "buy", args: [0n, 0n, U(100), BigInt(boats.ada.id), U(100)] })) });

  // payouts: anyone can trigger; money only goes to each cover's lifeboat
  for (let i = 0; i < demoIds.length; i++) {
    const [name, , payout] = demoCovers[i];
    rec("payout", `Cover #${demoIds[i]} paid: ${payout.toLocaleString("en-US")} USDG into lifeboat #${boats[name].id} (${name})`, await w(who.sponsor, DC, F.ABI.Cover, "claim", [BigInt(demoIds[i])], `demo claim cover ${demoIds[i]}`), { coverId: demoIds[i], payoutUsdg: payout, lifeboatId: boats[name].id, calledBy: "a third party (anyone may trigger)" });
  }
  refusals.push({ title: "Cover #1 claimed a second time", error: await F.revertName(who.sponsor, DC, encodeFunctionData({ abi: F.ABI.Cover, functionName: "claim", args: [1n] })) });

  // lifeboats release with WOTS+ one-time signatures (signed by the SDK, verified by the contract)
  const dest = { ada: F.actor("pq-home-ada"), bo: F.actor("pq-home-bo"), cy: F.actor("pq-home-cy") };
  let lastAda = null;
  for (const name of ["ada", "bo"]) {
    const b = boats[name];
    const amount = U(demoCovers.find((c) => c[0] === name)[2]);
    const leaf = b.nextLeaf++;
    const tSign = performance.now();
    const d = S.releaseDigest({ lifeboat: L, id: BigInt(b.id), leaf, token: F.USDG, amount, to: dest[name] });
    const { sig, path: p } = S.signWithBoat(b.seed, b.boat, leaf, d);
    const signMs = Math.round(performance.now() - tSign);
    const args = [BigInt(b.id), F.USDG, amount, dest[name], BigInt(leaf), sig, p];
    // a relayer submits it: the signature, not the sender, decides where the money goes
    const rc = await w(who.sponsor, L, F.ABI.Lifeboat, "release", args, `release ${name}`);
    rec("payout", `Lifeboat #${b.id} (${name}) releases ${fmtU(amount)} USDG to a new home with one-time key ${leaf}`, rc, { lifeboatId: b.id, leaf, amountUsdg: Number(amount) / 1e6, to: dest[name], signMs, calldataBytes: (encodeFunctionData({ abi: F.ABI.Lifeboat, functionName: "release", args }).length - 2) / 2 });
    if (name === "ada") lastAda = args;
  }
  // refusals: reuse the same one-time key; redirect a valid signature
  refusals.push({ title: "Lifeboat ada: the same one-time key signs again", error: await F.revertName(who.sponsor, L, encodeFunctionData({ abi: F.ABI.Lifeboat, functionName: "release", args: lastAda })) });
  {
    const b = boats.cy;
    const d = S.releaseDigest({ lifeboat: L, id: BigInt(b.id), leaf: 0, token: F.USDG, amount: U(1_000), to: dest.cy });
    const { sig, path: p } = S.signWithBoat(b.seed, b.boat, 0, d);
    refusals.push({ title: "Someone with a broken ECDSA key redirects lifeboat cy's signature to themselves", error: await F.revertName(who.breaker, L, encodeFunctionData({ abi: F.ABI.Lifeboat, functionName: "release", args: [BigInt(b.id), F.USDG, U(1_000), who.breaker, 0n, sig, p] })) });
  }
  // cy evacuates everything in one signature
  {
    const b = boats.cy;
    const leaf = b.nextLeaf++;
    const tokens = [F.USDG, "0x0000000000000000000000000000000000000000"];
    const d = S.evacuateDigest({ lifeboat: L, id: BigInt(b.id), leaf, tokens, to: dest.cy });
    const { sig, path: p } = S.signWithBoat(b.seed, b.boat, leaf, d);
    rec("payout", `Lifeboat #${b.id} (cy) evacuates every balance to a new home with one signature (key ${leaf})`, await w(who.sponsor, L, F.ABI.Lifeboat, "evacuate", [BigInt(b.id), tokens, dest.cy, BigInt(leaf), sig, p], "evacuate cy"), { lifeboatId: b.id, leaf, to: dest.cy });
  }

  // ---------------------------------------------------------------- final balances
  const bal = async (a) => Number(await F.call(F.USDG, F.ERC20_ABI, "balanceOf", [a])) / 1e6;
  const homes = {};
  for (const n of ["ada", "bo", "cy"]) homes[n] = { address: dest[n], usdg: await bal(dest[n]) };
  const demoPool = await F.call(DC, F.ABI.Cover, "pool", [0n]);
  const out = {
    label: "fork run (simulated death)",
    note: "Local anvil fork of Robinhood Chain mainnet, real USDG token contract, fork-only faucet balances. The live canaries were funded and covered; the death is SIMULATED with a separate DemoCanary whose private key is public. Nothing here touched mainnet.",
    chainId: 4663, forkBlock, ranAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000),
    contracts: { Lifeboat: L, Cover: C, canaries: Object.fromEntries(Object.entries(dep.canaries).map(([k, v]) => [k, v.address])), DemoCanary: demoCanary.address, DemoCover: DC },
    demoKey: { address: demoAccount.address, privateKeyDerivation: 'keccak256("canarium/demo/known-key/fork-only") (public on purpose)' },
    actors: who, lifeboats: Object.fromEntries(Object.entries(boats).map(([k, v]) => [k, { id: v.id, root: v.root, seedDerivation: `keccak256("canarium.fork.lifeboat-seed.${k}") (public, fork only)`, keysUsed: v.nextLeaf }])),
    death: { tx: death.tx, block: death.block, gasUsed: death.gasUsed, canary: demoCanary.address },
    demoPool: { assetsUsdg: Number(demoPool.assets) / 1e6, reservedUsdg: Number(demoPool.reserved) / 1e6, premiumsUsdg: Number(demoPool.premiums) / 1e6, paidUsdg: Number(demoPool.paid) / 1e6 },
    homes, steps, refusals,
    totalGas: steps.reduce((s, x) => s + x.gasUsed, 0),
  };
  fs.writeFileSync(F.FORK_RUN_FILE, JSON.stringify(out, null, 2));
  for (const r of refusals) log(`refused: ${r.title} -> ${r.error}`);
  log(`done: ${steps.length} txs, ${refusals.length} refusals, homes ${JSON.stringify(Object.fromEntries(Object.entries(homes).map(([k, v]) => [k, v.usdg])))}`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runForkRun();
}
