// "Try it now" playground (homepage section #try). Every button calls the server's /api/play/* routes, which act on the
// LOCAL FORK with a fork-only demo account; this file only makes keys, signs, and shows the real tx hash + gas that
// came back. Keys made here never leave the tab (only a WOTS+ root and signatures are sent).
import { secp256k1 } from "@noble/curves/secp256k1";
import { p256 } from "@noble/curves/p256";
import { keccak_256 } from "@noble/hashes/sha3";
import * as S from "../../sdk/src/index.ts";
import { $, $$, api, fmt, glitch, setText } from "./common.js";

const root = $("[data-play]");
const hex = (b) => "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const short = (h) => (h ? h.slice(0, 10) + "..." + h.slice(-6) : "");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
let contracts = null;
const abi = async () => (contracts ||= (await api("/api/abi")).contracts);

// ---------------------------------------------------------------- shared log + tabs
function logger(ol) {
  return {
    clear() { ol.innerHTML = ""; },
    line(html, cls = "") {
      ol.querySelector(".idle")?.remove();
      const li = document.createElement("li");
      li.className = cls;
      li.innerHTML = html;
      ol.append(li);
      ol.scrollTop = ol.scrollHeight;
      requestAnimationFrame(() => li.classList.add("on"));
      return li;
    },
    err(e) { return this.line(`<span class="k">Stopped</span><span>${esc(e.message || e)}</span>`, "err"); },
  };
}
const txLine = (r) => `<span class="tx mono">tx ${short(r.tx)} <span class="g">gas ${fmt.int(r.gasUsed)}${r.block ? ` / block ${fmt.int(r.block)}` : ""}</span></span>`;

function tabs() {
  const list = $$("[role=tab]", root);
  const show = (t, focus) => {
    for (const x of list) {
      const on = x === t;
      x.setAttribute("aria-selected", String(on));
      x.tabIndex = on ? 0 : -1;
      $("#" + x.getAttribute("aria-controls")).hidden = !on;
    }
    if (focus) t.focus();
  };
  list.forEach((t, i) => {
    t.addEventListener("click", () => show(t));
    t.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (d) { e.preventDefault(); show(list[(i + d + list.length) % list.length], true); }
    });
  });
}
function seg(el, onChange) {
  $$("button", el).forEach((b) => b.addEventListener("click", () => {
    $$("button", el).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    onChange(b.dataset.v);
  }));
  return () => $("[aria-pressed=true]", el).dataset.v;
}
async function busy(btn, label, fn) {
  const was = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try { return await fn(); } finally { btn.textContent = was; btn.disabled = false; }
}

// ---------------------------------------------------------------- a. try to kill the canary
async function counts() {
  const s = await api("/api/play/stats").catch(() => null);
  if (s) {
    setText("[data-kill-count]", `attempts so far: ${fmt.int(s.attempts)} / canaries killed: ${fmt.int(s.killed)}`);
    setText("[data-chip-attempts]", `attempts so far: ${fmt.int(s.attempts)}`);
    setText("[data-chip-killed]", fmt.int(s.killed));
  }
}
function killTab() {
  const curve = seg($("[data-kill-curve]", root), () => {});
  const log = logger($("[data-kill-log]", root));
  const btn = $("[data-kill]", root);
  btn.addEventListener("click", () => busy(btn, "Signing and sending...", async () => {
    log.clear();
    try {
      const c = curve();
      const ch = await api(`/api/play/challenge?curve=${c}`);
      let body, who;
      if (c === "secp256k1") {
        const sk = secp256k1.utils.randomPrivateKey();
        who = hex(keccak_256(secp256k1.getPublicKey(sk, false).slice(1)).slice(-20));
        const sig = secp256k1.sign(ch.digest.slice(2), sk);
        body = { curve: c, sig: "0x" + sig.toCompactHex() + (27 + sig.recovery).toString(16) };
        sk.fill(0);
      } else {
        const sk = p256.utils.randomPrivateKey();
        who = hex(p256.getPublicKey(sk, true));
        const sig = p256.sign(ch.digest.slice(2), sk, { prehash: false });
        body = { curve: c, r: "0x" + sig.r.toString(16).padStart(64, "0"), s: "0x" + sig.s.toString(16).padStart(64, "0") };
        sk.fill(0);
      }
      log.line(`<span class="k">1</span><span>Random ${c === "p256" ? "P-256" : "secp256k1"} key made in this tab: <b class="mono">${short(who)}</b>. It is thrown away after this.</span>`);
      log.line(`<span class="k">2</span><span>Signed the claim message <b class="mono">${short(ch.digest)}</b>. It is bound to the claimer, the demo account <span class="mono">${short(ch.claimer)}</span>.</span>`);
      log.line(`<span class="k">3</span><span>The server sends <span class="mono">claim()</span> to the ${c === "p256" ? "P-256" : "secp256k1"} canary <span class="mono">${short(ch.canary)}</span> on the fork.</span>`);
      const r = await api("/api/play/kill", { method: "POST", body: JSON.stringify(body) });
      if (r.ok) log.line(`<span class="k">!</span><span>The claim went through. This canary is dead.</span>${txLine(r)}`, "death");
      else {
        log.line(`<span class="k">x</span><span><b>Reverted: ${esc(r.error)}.</b> Your signature is valid for your key, not for the canary's. Nobody holds the canary's key, so only a break of the curve can make one that passes.</span>${txLine(r)}`, "refused");
      }
      setText("[data-kill-count]", `attempts so far: ${fmt.int(r.stats.attempts)} / canaries killed: ${fmt.int(r.stats.killed)}`);
      btn.textContent = "Try again";
    } catch (e) { log.err(e); }
  }).then(() => { btn.textContent = "Try again"; }));
}

// ---------------------------------------------------------------- b. make your lifeboat
const boat = { seed: null, boat: null, id: 0, digits: [] };
function drawChains(cv, { progress = 0, first = null, second = null } = {}) {
  const g = cv.getContext("2d"), W = cv.width, H = cv.height;
  const L = 8, R = 8, T = 30, B = 10, cw = (W - L - R) / 67, ch = (H - T - B) / 16;
  g.clearRect(0, 0, W, H);
  g.font = "20px Geist Mono, monospace";
  g.fillStyle = "rgba(236,237,242,.7)";
  const label = first ? (second ? "key 0 signed twice: blue = links the second signature gives away" : "key 0 signed once: each chain revealed up to its digit") : `building ${Math.round(progress * 64)} / 64 one-time keys, 67 chains each`;
  g.fillText(label, L, 20);
  for (let i = 0; i < 67; i++) {
    const x = L + i * cw + cw * 0.15, w = cw * 0.7;
    for (let j = 0; j < 16; j++) {
      const y = H - B - (j + 1) * ch;
      let fill = "rgba(236,237,242,.08)";
      if (first) {
        if (j <= first[i]) fill = i >= 64 ? "rgba(111,132,255,.85)" : `rgba(236,237,242,${0.35 + 0.6 * (j / 15)})`;
        else if (second && j <= second[i]) fill = "#1f3bff";
      } else if (progress > 0) {
        const p = Math.min(1, progress * 1.15 - (i / 67) * 0.15);
        if (j < Math.round(p * 16)) fill = i >= 64 ? "rgba(111,132,255,.8)" : `rgba(236,237,242,${0.3 + 0.5 * (j / 15)})`;
      }
      g.fillStyle = fill;
      g.fillRect(x, y + 1, w, ch - 3);
    }
  }
}
async function makeBoat(log, cv) {
  const t0 = performance.now();
  boat.seed = S.newSeed();
  boat.boat = S.buildBoat(boat.seed);
  const ms = Math.round(performance.now() - t0);
  // the keys are already built (synchronously, ms above); the drawing replays that work in 0.9 s
  if (cv) await new Promise((done) => { const a = performance.now(); const f = (now) => { const p = Math.min(1, (now - a) / 900); drawChains(cv, { progress: p }); p < 1 ? requestAnimationFrame(f) : done(); }; requestAnimationFrame(f); });
  log.line(`<span class="k">1</span><span>64 one-time keys x 67 hash chains built in this tab in ${fmt.int(ms)} ms. Root <b class="mono">${short(boat.boat.root)}</b>.</span>`);
  const r = await api("/api/play/lifeboat", { method: "POST", body: JSON.stringify({ root: boat.boat.root, pubSeed: boat.boat.pubSeed }) });
  if (!r.register.ok) throw new Error("register reverted: " + r.register.error);
  boat.id = r.id;
  log.line(`<span class="k">2</span><span>Registered as lifeboat <b>#${r.id}</b> at <span class="mono">${short(r.lifeboat)}</span>. Only the root went on chain.</span>${txLine(r.register)}`);
  log.line(`<span class="k">3</span><span>The demo account put 1 USDG in it, so there is something to move.</span>${txLine(r.fill)}`);
  return r;
}
function freshAddress() { return hex(crypto.getRandomValues(new Uint8Array(20))); }
async function evac(leaf, to) {
  const c = await abi();
  const digest = S.evacuateDigest({ lifeboat: c.Lifeboat, id: BigInt(boat.id), leaf, tokens: [c.USDG], to });
  const t0 = performance.now();
  const { sig, path } = S.signWithBoat(boat.seed, boat.boat, leaf, digest);
  const ms = Math.round(performance.now() - t0);
  const r = await api("/api/play/evacuate", { method: "POST", body: JSON.stringify({ id: boat.id, leaf, to, sig, path }) });
  return { r, ms, digits: S.digits(digest) };
}
function boatTab() {
  const log = logger($("[data-boat-log]", root));
  const cv = $("[data-boat-chains]", root);
  const make = $("[data-boat-make]", root), once = $("[data-boat-sign]", root), again = $("[data-boat-again]", root);
  drawChains(cv);
  make.addEventListener("click", () => busy(make, "Building keys...", async () => {
    log.clear();
    once.disabled = again.disabled = true;
    try { await makeBoat(log, cv); once.disabled = false; } catch (e) { log.err(e); }
  }).then(() => { make.textContent = "Make another"; once.disabled = !boat.id; }));
  once.addEventListener("click", () => busy(once, "Signing...", async () => {
    try {
      const to = freshAddress();
      const { r, ms, digits } = await evac(0, to);
      boat.digits = digits;
      drawChains(cv, { first: digits });
      if (r.ok) log.line(`<span class="k">4</span><span>Signed once with key 0 (${ms} ms). The relayer cannot change where it goes: ${fmt.usd(r.movedUsdg, 0)} USDG moved to <span class="mono">${short(to)}</span>.</span>${txLine(r)}`);
      else log.line(`<span class="k">x</span><span>Refused: ${esc(r.error)}</span>${txLine(r)}`, "refused");
      again.disabled = false;
    } catch (e) { log.err(e); }
  }).then(() => { once.disabled = true; }));
  again.addEventListener("click", () => busy(again, "Signing again...", async () => {
    try {
      const { r, digits } = await evac(0, freshAddress());
      drawChains(cv, { first: boat.digits, second: digits.map((d, i) => Math.max(d, boat.digits[i])) });
      if (!r.ok) log.line(`<span class="k">x</span><span><b>Refused: ${esc(r.error)}.</b> A second message would reveal more of key 0's chains (blue), enough for anyone to forge a third. The contract burns each key after one use.</span>${txLine(r)}`, "refused");
      else log.line(`<span class="k">!</span><span>Unexpected: the second use went through.</span>${txLine(r)}`, "death");
    } catch (e) { log.err(e); }
  }).then(() => { again.disabled = true; }));
}

// ---------------------------------------------------------------- c. get cover + simulate Q-Day
function coverTab() {
  const log = logger($("[data-cv-log]", root));
  const state = { curve: "secp256k1", term: 1, payout: 500, cover: null };
  seg($("[data-cv-curve]", root), (v) => { state.curve = v; requote(); });
  seg($("[data-cv-term]", root), (v) => { state.term = +v; requote(); });
  const range = $("[data-cv-pay]", root);
  range.addEventListener("input", () => { state.payout = +range.value; setText("[data-cv-pay-v]", fmt.int(state.payout), root); requote(); });
  let qt = 0;
  function requote() {
    clearTimeout(qt);
    qt = setTimeout(async () => {
      try {
        const q = await api(`/api/play/quote?curve=${state.curve}&term=${state.term}&payout=${state.payout}`);
        setText("[data-cv-prem]", q.premiumUsdg == null ? "pool full" : fmt.usd(q.premiumUsdg), root);
      } catch (e) { setText("[data-cv-prem]", /fork/i.test(e.message) ? "fork down" : "-", root); }
    }, 180);
  }
  requote();
  const buyBtn = $("[data-cv-buy]", root), qBtn = $("[data-cv-qday]", root);
  const receipt = $("[data-cv-receipt]", root);
  buyBtn.addEventListener("click", () => busy(buyBtn, "Buying on the fork...", async () => {
    log.clear();
    receipt.hidden = true;
    qBtn.disabled = true;
    try {
      if (!boat.id) { log.line(`<span class="k">0</span><span>No lifeboat in this tab yet: making one first.</span>`); await makeBoat(log, $("[data-boat-chains]", root)); }
      const r = await api("/api/play/buy", { method: "POST", body: JSON.stringify({ curve: state.curve, term: state.term, payout: state.payout, lifeboatId: boat.id }) });
      if (!r.ok) { log.line(`<span class="k">x</span><span>Refused: ${esc(r.error)}</span>${txLine(r)}`, "refused"); return; }
      state.cover = r;
      receipt.innerHTML = `<p class="rc-top"><span>Cover #${r.coverId}</span><span class="fork-tag">fork demo</span></p><p class="rc-big">${fmt.int(r.payoutUsdg)} <small>USDG if the ${esc(r.curve === "p256" ? "P-256" : r.curve === "bn254" ? "BN254" : "secp256k1")} canary dies</small></p><dl><dt>premium</dt><dd>${fmt.usd(r.premiumUsdg)} USDG</dd><dt>term</dt><dd>${r.days} days, ends ${fmt.utc(r.end)}</dd><dt>pays into</dt><dd>lifeboat #${r.lifeboatId}</dd><dt>tx</dt><dd class="mono">${short(r.tx)}</dd><dt>gas</dt><dd class="mono">${fmt.int(r.gasUsed)}</dd></dl>`;
      receipt.hidden = false;
      log.line(`<span class="k">1</span><span>Cover bought from the live pool on the fork. The pool now holds your payout until the term ends.</span>${txLine(r)}`);
      qBtn.disabled = false;
    } catch (e) { log.err(e); }
  }));
  qBtn.addEventListener("click", () => busy(qBtn, "Replaying Q-Day...", async () => {
    if (!state.cover) return;
    try {
      log.line(`<span class="k">Q</span><span>Nobody can kill the real canary, so the server copies the fork (evm_snapshot) and replays your exact cover against a stand-in canary whose key is public.</span>`);
      const r = await api("/api/play/qday", { method: "POST", body: JSON.stringify({ coverId: state.cover.coverId }) });
      for (const s of r.steps) {
        const li = log.line(`<span class="k">${s.revert ? "=" : "-"}</span><span>${esc(s.title)}</span>${s.tx ? txLine(s) : ""}`, s.death ? "death" : "");
        if (s.death) await glitch(receipt.hidden ? li : receipt, { ms: 700, strength: 0.8 });
        await new Promise((t) => setTimeout(t, 260));
      }
      log.line(`<span class="k">=</span><span><b>Lifeboat #${r.lifeboatId}: ${fmt.usd(r.lifeboatUsdg.before, 0)} -> ${fmt.usd(r.lifeboatUsdg.onSnapshot, 0)} USDG</b> on the copy. After the revert it holds ${fmt.usd(r.lifeboatUsdg.afterRevert, 0)} again and the live canaries are ${r.liveCanariesAlive} / 3 alive.</span>`, "paid");
    } catch (e) { log.err(e); }
  }));
}

tabs();
killTab();
boatTab();
coverTab();
counts();
