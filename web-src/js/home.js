// Home: live numbers from the fork, the hero subject (lazy three.js on capable desktops), the pinned scroll story
// (story.js, desktop), the "Try it now" playground (play.js, loaded when it nears the screen), the cover price curve.
import { $, $$, api, boot, fmt, setText, poll, reduced, glitch, copy, smooth, CURVES, txStrip, testBar } from "./common.js";

boot();
let live = null;
let hero = null;
const prod = $("[data-prod]");
let prodCurve = "secp256k1";

// ---------------------------------------------------------------- live data
async function refresh() {
  live = await api("/api/live");
  setText("[data-total-bounty]", fmt.eth(live.totalBountyEth));
  setText("[data-block]", `block ${fmt.int(live.block)}`);
  setText("[data-block-n]", fmt.int(live.block));
  setText("[data-hud-alive]", `${live.canaries.filter((c) => c.alive).length} / 3 alive`);
  setText("[data-chip-alive]", `${live.canaries.filter((c) => c.alive).length} / 3 canaries alive`);
  setText("[data-chip-block]", `fork block ${fmt.int(live.block)}`);
  setText("[data-chip-boats]", fmt.int(live.lifeboats));
  for (const c of live.canaries) setText(`[data-node-bounty="${c.curve}"]`, `${fmt.eth(c.bountyEth)} ETH`);
  const nc = $("[data-numcol]");
  if (nc) nc.textContent = Array.from({ length: 6 }, (_, i) => String((live.block - i) % 1e6).padStart(6, "0")).join("\n");
  hero?.setBlock?.(live.block);
  api("/api/play/stats").then((s) => { setText("[data-chip-killed]", fmt.int(s.killed)); setText("[data-chip-attempts]", `attempts so far: ${fmt.int(s.attempts)}`); }).catch(() => {});
  fillProd();
  ticks();
  board();
  chart();
  calc();
}
function fillProd() {
  const c = live?.canaries.find((x) => x.curve === prodCurve);
  if (!c) return;
  setText("[data-prod-name]", CURVES[c.curve].label);
  setText("[data-prod-used]", CURVES[c.curve].used);
  setText("[data-prod-alive]", c.alive ? fmt.age(Date.now() / 1000 - c.aliveSince) : "dead");
  setText("[data-prod-quote]", c.cover.quotePer1000[90] == null ? "full" : fmt.usd(c.cover.quotePer1000[90]));
}
// node ids + HUD baseline: seconds each canary has been alive, as 6 digits, ticking
function ticks() {
  if (!live) return;
  for (const c of live.canaries) {
    const v = c.alive ? String(Math.floor(Date.now() / 1000 - c.aliveSince) % 1e6).padStart(6, "0") : "000000";
    setText(`[data-node-id="${c.curve}"]`, v);
    setText(`[data-hud-end="${c.curve}"]`, v);
  }
}
setInterval(() => { if (live && !document.hidden) { fillProd(); ticks(); } }, 1000);

// ---------------------------------------------------------------- hero subject
function heroNodes() {
  const nodes = Object.fromEntries($$("[data-node]").map((el) => [el.dataset.node, el]));
  for (const [k, el] of Object.entries(nodes)) {
    const on = () => { prodCurve = k; fillProd(); prod.classList.add("lit"); hero?.setHot(k); $$(`.crow`).forEach((r) => r.classList.toggle("lit", r.dataset.curve === k)); };
    const off = () => { prod.classList.remove("lit"); hero?.setHot(null); };
    el.addEventListener("pointerenter", on);
    el.addEventListener("focus", on);
    el.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") off(); });
    el.addEventListener("blur", off);
    el.addEventListener("click", () => { location.hash = "canaries"; });
  }
  return nodes;
}
const nodes = heroNodes();
const canGL = () => {
  if (reduced || innerWidth < 861 || navigator.connection?.saveData) return false;
  if ((navigator.hardwareConcurrency || 8) <= 4) return false;
  try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; }
};
// phones and low-power machines: the same scan as a pre-rendered 6 s loop (or the still with reduced motion)
function startLoop() {
  if (reduced || navigator.connection?.saveData) return;
  let v = $("[data-loop]");
  if (innerWidth >= 861) { // desktop without WebGL: move the loop into the big stage
    v.remove();
    v.style.cssText = "position:absolute;left:56%;top:46%;width:min(76vh,720px);height:auto;transform:translate(-50%,-50%);mix-blend-mode:screen";
    $("[data-stage]").append(v);
  }
  v.addEventListener("playing", () => v.classList.add("on"), { once: true });
  // the 1 MB loop waits until the poster has painted and the page is quiet: the poster is the LCP, not the video
  setTimeout(() => {
    v.preload = "auto";
    v.play().catch(() => { /* autoplay refused: the still stays */ });
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) v.play().catch(() => {}); else v.pause(); });
    io.observe(v);
  }, 2500);
  thumbFrom($(".hero-poster"));
}
function thumbFrom(img) {
  const cv = $("[data-thumb]");
  if (!cv || !img) return;
  const draw = () => cv.getContext("2d").drawImage(img, img.naturalWidth * 0.15, img.naturalHeight * 0.15, img.naturalWidth * 0.7, img.naturalHeight * 0.7, 0, 0, cv.width, cv.height);
  img.complete ? draw() : img.addEventListener("load", draw, { once: true });
}
const STAGE_RECT = [0.37, 0.1, 0.33, 0.74]; // the wireframe box area on desktop (stops short of the right column)
async function startHero() {
  if (!canGL()) return startLoop();
  const { startHero: start } = await import("./hero-gl.js");
  await new Promise((r) => setTimeout(r, 0)); // let the browser breathe between parsing three.js and creating the context
  let n = 0;
  hero = await start({
    stage: $("[data-stage]"), nodes, svg: $("[data-hairlines]"), hud: $(".hud"), numCol: $("[data-numcol]"), thumb: $("[data-thumb]"),
    // every third tile glitch also throws the blue blocks over the stage (never while the reader is below the hero)
    onGlitch: () => { if (!reduced && ++n % 3 === 0 && scrollY < innerHeight * 0.5) glitch($("[data-stage]"), { source: hero?.canvas, ms: 420, strength: 0.45, rect: STAGE_RECT }); },
  });
  if (live) hero.setBlock(live.block);
  document.documentElement.classList.add("gl-on");
}

// HUD heartbeat: one beat per second per alive canary, flat when none is alive
function heartbeat() {
  const cv = $("[data-wave]");
  if (!cv) return;
  const g = cv.getContext("2d");
  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(cv);
  const draw = () => {
    if (visible && !document.hidden) {
      const w = cv.width, h = cv.height, t = performance.now() / 1000;
      const alive = live ? live.canaries.filter((c) => c.alive).length : 3;
      g.clearRect(0, 0, w, h);
      g.strokeStyle = "rgba(236,237,242,.75)";
      g.lineWidth = 2;
      g.beginPath();
      for (let x = 0; x <= w; x += 2) {
        const ph = (x / w) * 4 - t * 0.9;
        const k = ph - Math.floor(ph);
        let y = Math.sin(x * 0.21 + t * 4) * 1.2;
        if (alive) y += k < 0.06 ? -Math.sin((k / 0.06) * Math.PI) * h * 0.38 : k < 0.1 ? Math.sin(((k - 0.06) / 0.04) * Math.PI) * h * 0.14 : 0;
        x ? g.lineTo(x, h / 2 + y) : g.moveTo(x, h / 2 + y);
      }
      g.stroke();
    }
    setTimeout(() => requestAnimationFrame(draw), reduced ? 1000 : 66);
  };
  draw();
}

// ---------------------------------------------------------------- canaries board
function board() {
  const el = $("[data-board]");
  if (!el || !live) return;
  if (!el.dataset.built) {
    el.innerHTML = live.canaries.map((c) => `
      <article class="crow" data-curve="${c.curve}">
        <figure class="ccrop"><img src="/img/crop-${c.curve}.webp" width="240" height="240" alt="" loading="lazy"><i class="pulse" aria-hidden="true"></i></figure>
        <div class="cname"><span class="state"><i></i><span data-c-state>alive</span></span><h3>${CURVES[c.curve].label}</h3><p class="used">${CURVES[c.curve].used}</p></div>
        <div class="kv"><span class="k">Bounty</span><span class="v"><span data-c-bounty></span> <small>ETH</small></span><span class="s">fork balance</span></div>
        <div class="kv"><span class="k">Alive since</span><span class="v mono" style="font-size:20px" data-c-since></span><span class="s" data-c-age></span></div>
        <div class="reproduce kv"><span class="k">Seed <span class="mono">"${c.seed}"</span></span>
          <div class="cmd"><code>node scripts/nums.mjs --check</code><button type="button" data-copy="node scripts/nums.mjs --check">copy</button></div>
          <span class="pt">x ${c.point.x.slice(0, 18)}...${c.point.x.slice(-6)}${c.numsAddress ? `<br>address ${c.numsAddress}` : ""}</span>
          <span class="addr">canary <a href="/status#contracts">${fmt.short(c.address)}</a> on the fork</span></div>
      </article>`).join("");
    el.dataset.built = "1";
    $$("[data-copy]", el).forEach((b) => b.addEventListener("click", () => copy(b, b.dataset.copy)));
  }
  for (const c of live.canaries) {
    const row = $(`.crow[data-curve="${c.curve}"]`, el);
    row.classList.toggle("dead", !c.alive);
    setText("[data-c-state]", c.alive ? "alive" : "dead", row);
    setText("[data-c-bounty]", fmt.eth(c.bountyEth), row);
    setText("[data-c-since]", fmt.utc(c.aliveSince), row);
    setText("[data-c-age]", c.alive ? `alive for ${fmt.age(Date.now() / 1000 - c.aliveSince)}` : `died ${fmt.utc(c.diedAt)}`, row);
  }
}

// ---------------------------------------------------------------- cover: price curve + capacity + calculator
const rateBps = (u) => 200 + 1800 * Math.min(1, u) ** 2;
function chart() {
  const svg = $("[data-chart]");
  if (!svg || !live) return;
  const W = 640, H = 260, L = 46, B = 36, T = 16, R = 14;
  const X = (u) => L + u * (W - L - R), Y = (r) => H - B - ((r - 0) / 2000) * (H - B - T);
  let d = "";
  for (let i = 0; i <= 50; i++) { const u = i / 50; d += `${i ? "L" : "M"}${X(u).toFixed(1)},${Y(rateBps(u)).toFixed(1)}`; }
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((u) => `<g class="tick"><line class="axis" x1="${X(u)}" x2="${X(u)}" y1="${H - B}" y2="${H - B + 5}"/><text x="${X(u)}" y="${H - B + 20}" text-anchor="middle">${u * 100}%</text></g>`).join("");
  const yt = [200, 500, 1000, 1500, 2000].map((r) => `<g class="tick"><line class="axis" x1="${L - 5}" x2="${L}" y1="${Y(r)}" y2="${Y(r)}"/><text x="${L - 9}" y="${Y(r) + 4}" text-anchor="end">${r / 100}%</text></g>`).join("");
  // hairline grid every 5% utilisation / 1% rate, a glowing curve over a violet fill, dots with leaders to their labels
  let grid = "";
  for (let i = 1; i < 20; i++) grid += `<line x1="${X(i / 20).toFixed(1)}" x2="${X(i / 20).toFixed(1)}" y1="${T}" y2="${H - B}"/>`;
  for (let r = 100; r <= 2000; r += 100) grid += `<line x1="${L}" x2="${W - R}" y1="${Y(r).toFixed(1)}" y2="${Y(r).toFixed(1)}"/>`;
  const area = `${d}L${X(1)},${H - B}L${X(0)},${H - B}Z`;
  const marks = live.canaries.map((c, i) => {
    const u = c.cover.utilisation, x = X(u), y = Y(rateBps(u)), ly = y - 34 - i * 18;
    return `<line class="lead" x1="${x}" x2="${x}" y1="${y - 6}" y2="${ly + 4}"/><circle class="mark" cx="${x}" cy="${y}" r="5"/><text x="${x + 6}" y="${ly}">${CURVES[c.curve].label} ${(u * 100).toFixed(1)}%</text>`;
  }).join("");
  const defs = '<defs><filter id="cglow" x="-10%" y="-30%" width="120%" height="160%"><feGaussianBlur stdDeviation="6"/></filter><linearGradient id="carea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5B4BD6" stop-opacity=".32"/><stop offset="1" stop-color="#5B4BD6" stop-opacity="0"/></linearGradient></defs>';
  svg.innerHTML = `${defs}<g class="grid">${grid}</g><path d="${area}" fill="url(#carea)"/><path class="curve-glow" d="${d}"/><line class="axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/><line class="axis" x1="${L}" x2="${L}" y1="${T}" y2="${H - B}"/>${ticks}${yt}<path class="curve" d="${d}"/>${marks}<text x="${W - R}" y="${H - 4}" text-anchor="end">utilisation</text><text x="${L}" y="${T - 2}">annual rate</text>`;
  setText("[data-curve-note]", `dots: each pool now, fork block ${fmt.int(live.block)}`);
  const caps = $("[data-caps]");
  caps.innerHTML = live.canaries.map((c) => {
    const a = c.cover.assetsUsdg, r = c.cover.reservedUsdg;
    return `<div class="cap"><span>${CURVES[c.curve].label}</span><span class="bar" title="${fmt.usd(r, 0)} of ${fmt.usd(a, 0)} USDG promised"><span class="res" style="width:${a ? Math.max(1, (r / a) * 100) : 0}%"></span></span><span>${fmt.usd(r, 0)} / ${fmt.usd(a, 0)} USDG</span></div>`;
  }).join("") + `<p class="fork-label">Bar: promised payouts out of the pool. Every promised USDG is held until the cover ends.</p>`;
}
const calcState = { curve: 0, term: 1, pay: 1000 };
function calc() {
  const root = $("[data-calc]");
  if (!root || !live) return;
  const seg = $("[data-calc-curve]", root);
  if (!seg.dataset.built) {
    seg.innerHTML = live.canaries.map((c, i) => `<button type="button" data-v="${i}" aria-pressed="${i === 0}">${CURVES[c.curve].label}</button>`).join("");
    seg.dataset.built = "1";
    const bind = (g, key) => $$("button", g).forEach((b) => b.addEventListener("click", () => {
      $$("button", g).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      calcState[key] = +b.dataset.v;
      calc();
    }));
    bind(seg, "curve");
    bind($("[data-calc-term]", root), "term");
    $("[data-calc-pay]", root).addEventListener("input", (e) => { calcState.pay = +e.target.value; calc(); });
  }
  const cur = live.canaries[calcState.curve];
  const big = $("[data-cover-img]");
  if (big && !big.src.endsWith(`crop-${cur.curve}-lg.webp`)) big.src = `/img/crop-${cur.curve}-lg.webp`;
  setText("[data-cover-curve]", `${CURVES[cur.curve].label} canary`);
  setText("[data-cover-util]", `pool ${(cur.cover.utilisation * 100).toFixed(1)}% promised, fork`);
  const c = live.canaries[calcState.curve].cover;
  const days = [30, 90, 180][calcState.term];
  setText("[data-calc-pay-v]", fmt.int(calcState.pay), root);
  setText("[data-calc-free]", fmt.usd(c.freeUsdg, 0), root);
  if (calcState.pay > c.freeUsdg) { setText("[data-calc-prem]", "no room", root); return; }
  const u = c.assetsUsdg ? (c.reservedUsdg + calcState.pay) / c.assetsUsdg : 1;
  setText("[data-calc-prem]", fmt.usd((calcState.pay * rateBps(u) * days) / (10000 * 365)), root);
}

// ---------------------------------------------------------------- proof lists
async function proof() {
  const run = await api("/api/fork-run");
  const ul = $("[data-proof-run]");
  if (ul && run) {
    const d = run.steps.find((s) => s.phase === "death");
    ul.innerHTML = `<li><span>transactions</span><span>${run.steps.length}</span></li><li><span>refused as designed</span><span>${run.refusals.length}</span></li><li><span>simulated death, gas</span><span>${fmt.int(d.gasUsed)}</span></li><li><span>death tx</span><span>${fmt.short(d.tx)}</span></li><li><span>paid into lifeboats</span><span>${fmt.int(run.demoPool.paidUsdg)} USDG</span></li>`;
  }
  txStrip($("[data-txstrip]"), run);
  if ($("[data-testbar]")) testBar($("[data-testbar]"), await (await fetch("/data/tests.json")).json().catch(() => null));
  const uc = $("[data-proof-contracts]");
  if (uc && live) uc.innerHTML = Object.entries({ Cover: live.contracts.Cover, Lifeboat: live.contracts.Lifeboat, "secp256k1 canary": live.contracts.canary_secp256k1, "BN254 canary": live.contracts.canary_bn254, "P-256 canary": live.contracts.canary_p256 }).map(([k, v]) => `<li><span>${k}</span><span>${fmt.short(v)}</span></li>`).join("");
  return run;
}

// ---------------------------------------------------------------- story + playground
async function story(sm, run) {
  const paid = run?.demoPool?.paidUsdg || 0;
  setText("[data-chip-paid]", fmt.int(paid));
  setText("[data-chip-paid-n]", run ? `paid into ${run.steps.filter((x) => x.phase === "payout" && x.coverId).length} lifeboats` : "paid into lifeboats");
  if (!sm || innerWidth < 1024 || innerHeight < 640) return;
  const { startStory } = await import("./story.js");
  await startStory({ ...sm, useGL: canGL(), paidUsdg: paid });
  sm.ScrollTrigger.refresh();
}
function playground() {
  const el = $("[data-play]");
  if (!el) return;
  const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); import("./play.js"); } }, { rootMargin: "600px" });
  io.observe(el);
}

// ---------------------------------------------------------------- go
poll(refresh, 8000);
heartbeat();
playground();
const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
const runP = (async () => {
  for (let i = 0; i < 20 && !live; i++) await new Promise((t) => setTimeout(t, 150));
  return proof().catch(() => null);
})();
addEventListener("load", () => idle(async () => { startHero(); const sm = await smooth(); story(sm, await runP); }), { once: true });
