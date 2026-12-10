// /app (also /cover and /lifeboat): a fork wallet made in the browser, cover purchase, underwriting, and the lifeboat
// flow with real WOTS+ signatures from the SDK. Every transaction is signed here and sent to the fork through /rpc.
import { createPublicClient, createWalletClient, http, formatUnits, parseUnits, maxUint256, zeroAddress } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { $, $$, api, boot, fmt, setText, CURVES } from "./common.js";
import * as S from "../../sdk/src/lifeboat.ts";

boot();
const chain = { id: 4663, name: "Robinhood Chain (local fork)", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [location.origin + "/rpc"] } } };
const pub = createPublicClient({ chain, transport: http(location.origin + "/rpc") });
const U = (v) => parseUnits(String(v), 6);
const u2 = (v) => fmt.usd(Number(formatUnits(v, 6)));
let A, C; // abi, contracts
let live = null;

// ---------------------------------------------------------------- wallet (fork only)
const KEY = "canarium.forkKey";
let pk = localStorage.getItem(KEY);
if (!/^0x[0-9a-f]{64}$/i.test(pk || "")) { pk = generatePrivateKey(); localStorage.setItem(KEY, pk); }
let account = privateKeyToAccount(pk);
let wallet = createWalletClient({ account, chain, transport: http(location.origin + "/rpc") });

const show = (el, text, kind = "") => { el.textContent = text; el.className = "msg" + (kind ? " " + kind : ""); };
/** The contract's custom error name when there is one (viem keeps it on the cause chain), else the first line. */
function errText(e) {
  let name = null;
  try { e?.walk?.((x) => { if (x?.data?.errorName) name = x.data.errorName; return false; }); } catch { /* not a viem error */ }
  if (name) return name;
  return (e?.shortMessage || e?.message || String(e)).split("\n")[0];
}

async function send(label, address, abi, functionName, args, msgEl) {
  show(msgEl, `${label}: signing in this tab and sending to the fork...`);
  const { request } = await pub.simulateContract({ account, address, abi, functionName, args });
  const hash = await wallet.writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${label} reverted`);
  return rc;
}
async function ensureAllowance(spender, need, msgEl) {
  const have = await pub.readContract({ address: C.USDG, abi: A.erc20, functionName: "allowance", args: [account.address, spender] });
  if (have >= need) return null;
  return send("Approve USDG", C.USDG, A.erc20, "approve", [spender, maxUint256], msgEl);
}

async function walletView() {
  const [eth, usdg, blk] = await Promise.all([
    pub.getBalance({ address: account.address }),
    pub.readContract({ address: C.USDG, abi: A.erc20, functionName: "balanceOf", args: [account.address] }),
    pub.getBlockNumber(),
  ]);
  setText("[data-w-addr]", account.address);
  setText("[data-w-eth]", fmt.eth(Number(formatUnits(eth, 18)), 4));
  setText("[data-w-usdg]", u2(usdg));
  setText("[data-f-block]", fmt.int(blk));
  const to = $("[data-rel-to]");
  if (to && !to.value) to.value = account.address;
  return { eth, usdg };
}
$("[data-w-faucet]").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  try { await api("/api/faucet", { method: "POST", body: JSON.stringify({ address: account.address }) }); await walletView(); b.textContent = "Funded (fork)"; }
  catch (err) { b.textContent = errText(err).slice(0, 60); }
  setTimeout(() => { b.disabled = false; b.textContent = "Get fork ETH + USDG"; }, 2500);
});
$("[data-w-reset]").addEventListener("click", () => {
  if (!confirm("Make a new fork wallet? The old fork key is forgotten (it only ever held fork balances).")) return;
  pk = generatePrivateKey(); localStorage.setItem(KEY, pk);
  account = privateKeyToAccount(pk);
  wallet = createWalletClient({ account, chain, transport: http(location.origin + "/rpc") });
  localStorage.removeItem("canarium.covers");
  walletView(); covers();
});

// ---------------------------------------------------------------- segmented controls
function seg(root, onChange, labels) {
  if (labels) root.innerHTML = labels.map((l, i) => `<button type="button" data-v="${i}" aria-pressed="${i === 0}">${l}</button>`).join("");
  $$("button", root).forEach((b) => b.addEventListener("click", () => {
    $$("button", root).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    onChange(+b.dataset.v);
  }));
  return +($("[aria-pressed=true]", root)?.dataset.v || 0);
}

// ---------------------------------------------------------------- buy cover
const buy = { pool: 0, term: 1 };
async function quote() {
  const pay = Number($("[data-buy-pay]").value);
  const c = live?.canaries[buy.pool];
  if (c) setText("[data-buy-free]", `free in pool: ${fmt.usd(c.cover.freeUsdg, 0)} USDG (fork)`);
  if (!(pay >= 1)) return setText("[data-buy-quote]", "-");
  try {
    const q = await pub.readContract({ address: C.Cover, abi: A.Cover, functionName: "quote", args: [BigInt(buy.pool), BigInt(buy.term), U(pay)] });
    const r = await pub.readContract({ address: C.Cover, abi: A.Cover, functionName: "rateBps", args: [BigInt(buy.pool), U(pay)] });
    setText("[data-buy-quote]", `${u2(q)} USDG`);
    setText("[data-buy-rate]", `${(Number(r) / 100).toFixed(2)}% a year after your purchase`);
    const blk = await pub.getBlock();
    setText("[data-buy-end]", fmt.utc(Number(blk.timestamp) + [30, 90, 180][buy.term] * 86400));
  } catch (e) { setText("[data-buy-quote]", /NoCapacity/.test(errText(e)) ? "no room" : "-"); }
}
$("[data-buy-pay]").addEventListener("input", quote);
$("[data-buy-go]").addEventListener("click", async (e) => {
  const b = e.currentTarget, m = $("[data-buy-msg]");
  const boat = $("[data-buy-boat]").value;
  if (!boat) return show(m, "Make and register a lifeboat first (03). A cover pays into a lifeboat, never into an ECDSA address.", "err");
  b.disabled = true;
  try {
    const pay = U($("[data-buy-pay]").value);
    const q = await pub.readContract({ address: C.Cover, abi: A.Cover, functionName: "quote", args: [BigInt(buy.pool), BigInt(buy.term), pay] });
    await ensureAllowance(C.Cover, q, m);
    const rc = await send("Buy cover", C.Cover, A.Cover, "buy", [BigInt(buy.pool), BigInt(buy.term), pay, BigInt(boat), q + q / 100n + 1n], m);
    const id = Number(await pub.readContract({ address: C.Cover, abi: A.Cover, functionName: "policyCount" }));
    const mine = JSON.parse(localStorage.getItem("canarium.covers") || "[]");
    mine.push(id);
    localStorage.setItem("canarium.covers", JSON.stringify(mine));
    show(m, `Cover #${id} bought: ${u2(pay)} USDG of ${CURVES[live.canaries[buy.pool].curve].label} cover, premium ${u2(q)} USDG.\ntx ${rc.transactionHash}\ngas ${fmt.int(rc.gasUsed)}, block ${fmt.int(rc.blockNumber)} (fork)`, "ok");
    await Promise.all([refreshLive(), walletView(), covers()]);
  } catch (err) { show(m, "Refused: " + errText(err), "err"); }
  b.disabled = false;
});
async function covers() {
  const el = $("[data-my-covers]");
  const mine = JSON.parse(localStorage.getItem("canarium.covers") || "[]");
  if (!mine.length) { el.innerHTML = `<p class="muted" style="font-size:14px">None yet. Buy one in 01.</p>`; return; }
  const rows = [];
  for (const id of mine.slice(-6).reverse()) {
    try {
      const p = await pub.readContract({ address: C.Cover, abi: A.Cover, functionName: "policy", args: [BigInt(id)] });
      const st = ["none", "active", "paid", "expired"][p.state];
      rows.push(`<div class="p"><span>#${id} ${CURVES[live.canaries[p.pool].curve].label}</span><span>${u2(p.payout)} USDG</span><span class="mono">${st}, ends ${fmt.utc(Number(p.end)).slice(0, 10)}</span><span class="mono">lifeboat #${p.lifeboatId}</span></div>`);
    } catch { /* fork was reset: skip */ }
  }
  el.innerHTML = rows.join("") || `<p class="muted" style="font-size:14px">None on this fork.</p>`;
}

// ---------------------------------------------------------------- underwrite
const uw = { pool: 0 };
async function position() {
  const [pos, val, pool] = await Promise.all([
    pub.readContract({ address: C.Cover, abi: A.Cover, functionName: "positions", args: [BigInt(uw.pool), account.address] }),
    pub.readContract({ address: C.Cover, abi: A.Cover, functionName: "valueOf", args: [BigInt(uw.pool), account.address] }),
    pub.readContract({ address: C.Cover, abi: A.Cover, functionName: "pool", args: [BigInt(uw.pool)] }),
  ]);
  setText("[data-uw-pos]", pos[0] ? `${u2(val)} USDG` : "none");
  setText("[data-uw-unlock]", pos[0] ? `unlocks ${fmt.utc(Number(pos[1]))}` : "deposit to start earning premiums");
  setText("[data-uw-pool]", `${fmt.usd(Number(formatUnits(pool.assets, 6)), 0)} / ${fmt.usd(Number(formatUnits(pool.reserved, 6)), 0)}`);
  return pos;
}
$("[data-uw-go]").addEventListener("click", async (e) => {
  const b = e.currentTarget, m = $("[data-uw-msg]");
  b.disabled = true;
  try {
    const amt = U($("[data-uw-amt]").value);
    await ensureAllowance(C.Cover, amt, m);
    const rc = await send("Deposit", C.Cover, A.Cover, "deposit", [BigInt(uw.pool), amt], m);
    show(m, `Deposited ${u2(amt)} USDG into the ${CURVES[live.canaries[uw.pool].curve].label} pool. Locked 30 days.\ntx ${rc.transactionHash}\ngas ${fmt.int(rc.gasUsed)} (fork)`, "ok");
    await Promise.all([position(), walletView(), refreshLive()]);
  } catch (err) { show(m, "Refused: " + errText(err), "err"); }
  b.disabled = false;
});
$("[data-uw-out]").addEventListener("click", async (e) => {
  const b = e.currentTarget, m = $("[data-uw-msg]");
  b.disabled = true;
  try {
    const pos = await position();
    if (!pos[0]) throw new Error("You have no shares in this pool.");
    await send("Withdraw", C.Cover, A.Cover, "withdraw", [BigInt(uw.pool), pos[0]], m);
    show(m, "Withdrawn.", "ok");
    await Promise.all([position(), walletView()]);
  } catch (err) {
    const t = errText(err);
    show(m, /Locked/.test(t) ? "Refused by the contract: Locked. Deposits stay 30 days so buyers can count on the pool." : /NoCapacity/.test(t) ? "Refused by the contract: NoCapacity. That USDG is promised to cover buyers until their terms end." : "Refused: " + t, "err");
  }
  b.disabled = false;
});

// ---------------------------------------------------------------- lifeboat
const SS = "canarium.lifeboatSeed", SB = "canarium.lifeboats";
let seed = null, boat = null;
const boats = () => JSON.parse(localStorage.getItem(SB) || "[]");
function boatOptions() {
  const sel = $("[data-buy-boat]");
  const list = boats();
  sel.innerHTML = list.length ? list.map((x) => `<option value="${x.id}">lifeboat #${x.id} (${x.root.slice(0, 10)}...)</option>`).reverse().join("") : `<option value="">make a lifeboat first (03)</option>`;
}
async function derive(s) {
  seed = s;
  const prog = $("[data-lb-prog]");
  // 64 keys x 67 chains x 15 hashes, about 64k keccak calls: one paint first so the bar shows work started
  prog.style.width = "35%";
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const t0 = performance.now();
  boat = S.buildBoat(seed);
  prog.style.width = "100%";
  const words = S.seedToWords(seed);
  const show2 = $("[data-lb-show]");
  show2.innerHTML = words.map((w) => `<span>${w}</span>`).join("");
  show2.hidden = false;
  setText("[data-lb-root]", `root ${boat.root} (64 keys in ${Math.round(performance.now() - t0)} ms)`);
  sessionStorage.setItem(SS, S.toHex(seed));
  const known = boats().find((x) => x.root === boat.root);
  $("[data-lb-reg]").disabled = !!known;
  if (known) setText("[data-lb-msg]", `This key is lifeboat #${known.id} on the fork.`);
  relView();
}
$("[data-lb-new]").addEventListener("click", () => derive(S.newSeed()));
$("[data-lb-restore-open]").addEventListener("click", () => { $("[data-lb-restore]").hidden = false; $("[data-lb-words]").focus(); });
$("[data-lb-restore-go]").addEventListener("click", () => {
  try { derive(S.wordsToSeed($("[data-lb-words]").value)); } catch (e) { show($("[data-lb-msg]"), e.message, "err"); }
});
$("[data-lb-reg]").addEventListener("click", async (e) => {
  const b = e.currentTarget, m = $("[data-lb-msg]");
  if (!boat) return;
  b.disabled = true;
  try {
    const rc = await send("Register", C.Lifeboat, A.Lifeboat, "register", [boat.root, boat.pubSeed], m);
    const id = Number(await pub.readContract({ address: C.Lifeboat, abi: A.Lifeboat, functionName: "count" }));
    const list = boats();
    list.push({ id, root: boat.root, pubSeed: boat.pubSeed });
    localStorage.setItem(SB, JSON.stringify(list));
    boatOptions();
    show(m, `Lifeboat #${id} registered. Only the root went on chain.\ntx ${rc.transactionHash}\ngas ${fmt.int(rc.gasUsed)} (fork). Write the 24 words down: they are the only way to move what lands here.`, "ok");
    relView();
  } catch (err) { show(m, "Refused: " + errText(err), "err"); b.disabled = false; }
});

let lastRelease = null;
const currentBoat = () => (boat ? boats().find((x) => x.root === boat.root) : null);
async function relView() {
  const cb = currentBoat();
  if (!cb) { setText("[data-rel-id]", boat ? "not registered" : "load a key in 03"); setText("[data-rel-usdg]", "-"); setText("[data-rel-used]", "-"); return null; }
  const bal = await pub.readContract({ address: C.Lifeboat, abi: A.Lifeboat, functionName: "balanceOf", args: [BigInt(cb.id), C.USDG] });
  const b = await pub.readContract({ address: C.Lifeboat, abi: A.Lifeboat, functionName: "boats", args: [BigInt(cb.id)] });
  const mask = BigInt(b[2]);
  let used = 0;
  for (let i = 0; i < 64; i++) if ((mask >> BigInt(i)) & 1n) used++;
  setText("[data-rel-id]", `#${cb.id}`);
  setText("[data-rel-usdg]", u2(bal));
  setText("[data-rel-used]", String(used));
  let next = 0;
  while (next < 64 && ((mask >> BigInt(next)) & 1n)) next++;
  return { cb, bal, next };
}
$("[data-fill-go]").addEventListener("click", async (e) => {
  const b = e.currentTarget, m = $("[data-rel-msg]");
  const cb = currentBoat();
  if (!cb) return show(m, "Load and register a lifeboat key first (03).", "err");
  b.disabled = true;
  try {
    const amt = U($("[data-fill-amt]").value);
    await ensureAllowance(C.Lifeboat, amt, m);
    const rc = await send("Deposit", C.Lifeboat, A.Lifeboat, "deposit", [BigInt(cb.id), C.USDG, amt], m);
    show(m, `${u2(amt)} USDG is now in lifeboat #${cb.id}. Your ECDSA key cannot take it back out.\ntx ${rc.transactionHash} (fork)`, "ok");
    await Promise.all([relView(), walletView()]);
  } catch (err) { show(m, "Refused: " + errText(err), "err"); }
  b.disabled = false;
});
$("[data-rel-go]").addEventListener("click", async (e) => {
  const b = e.currentTarget, m = $("[data-rel-msg]");
  b.disabled = true;
  try {
    const v = await relView();
    if (!v) throw new Error("Load and register a lifeboat key first (03).");
    if (v.next >= 64) throw new Error("All 64 keys of this lifeboat are used. Evacuate to a new one.");
    const to = $("[data-rel-to]").value.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("Destination must be a 0x address.");
    const amt = U($("[data-rel-amt]").value);
    const t0 = performance.now();
    const digest = S.releaseDigest({ lifeboat: C.Lifeboat, id: BigInt(v.cb.id), leaf: v.next, token: C.USDG, amount: amt, to });
    const { sig, path } = S.signWithBoat(seed, boat, v.next, digest);
    const ms = Math.round(performance.now() - t0);
    const args = [BigInt(v.cb.id), C.USDG, amt, to, BigInt(v.next), sig, path];
    const rc = await send("Release", C.Lifeboat, A.Lifeboat, "release", args, m);
    lastRelease = args;
    show(m, `Released ${u2(amt)} USDG with one-time key ${v.next} (signed in ${ms} ms, 67 hash chains + 6 path nodes).\ntx ${rc.transactionHash}\ngas ${fmt.int(rc.gasUsed)} (fork)`, "ok");
    await Promise.all([relView(), walletView()]);
  } catch (err) { show(m, "Refused: " + errText(err), "err"); }
  b.disabled = false;
});
$("[data-rel-reuse]").addEventListener("click", async () => {
  const m = $("[data-rel-msg]");
  if (!lastRelease) return show(m, "Release once first, then try to replay that signature.", "err");
  try {
    await pub.simulateContract({ account, address: C.Lifeboat, abi: A.Lifeboat, functionName: "release", args: lastRelease });
    show(m, "Unexpected: the replay was accepted.", "err");
  } catch (err) { show(m, `Refused by the contract: ${/LeafUsed/.test(errText(err)) ? "LeafUsed. A one-time key never signs twice." : errText(err)}`, "ok"); }
});

// ---------------------------------------------------------------- boot
async function refreshLive() { live = await api("/api/live"); quote(); }
(async () => {
  const d = await api("/api/abi");
  A = d.abi; C = d.contracts;
  setText("[data-f-cover]", fmt.short(C.Cover));
  setText("[data-f-lb]", fmt.short(C.Lifeboat));
  await refreshLive();
  const labels = live.canaries.map((c) => CURVES[c.curve].label);
  seg($("[data-buy-curve]"), (v) => { buy.pool = v; quote(); }, labels);
  buy.term = seg($("[data-buy-term]"), (v) => { buy.term = v; quote(); });
  seg($("[data-uw-curve]"), (v) => { uw.pool = v; position(); }, labels);
  boatOptions();
  await Promise.all([walletView(), position(), covers()]);
  const saved = sessionStorage.getItem(SS);
  if (saved) derive(S.fromHex(saved)); else relView();
  // rail highlight + deep links (/cover, /lifeboat)
  const target = { "/cover": "buy", "/lifeboat": "lifeboat" }[location.pathname.replace(/\/+$/, "")];
  if (target && !location.hash) document.getElementById(target)?.scrollIntoView();
  const io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) $$("[data-rail]").forEach((a) => a.classList.toggle("on", a.dataset.rail === en.target.id)); }), { rootMargin: "-40% 0px -55% 0px" });
  $$(".desk > section").forEach((s) => io.observe(s));
  setInterval(() => { if (!document.hidden) walletView().catch(() => {}); }, 15000);
})().catch((e) => show($("[data-buy-msg]"), "Could not reach the fork: " + errText(e), "err"));
