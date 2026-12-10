// Shared by every page: launch config (CA chip, Buy, links), live data, nav state, reveals, smooth scroll on desktop.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
export const finePointer = matchMedia("(pointer: fine)").matches;

export const CURVES = {
  secp256k1: { label: "secp256k1", used: "Bitcoin, Ethereum, Robinhood Chain accounts", claim: "ECDSA signature from the NUMS address, bound to the claimer" },
  bn254: { label: "BN254", used: "ZK provers, privacy pools", claim: "scalar k with k*G = NUMS point (ecMul), commit then reveal" },
  p256: { label: "P-256", used: "passkeys, phones, secure enclaves", claim: "P-256 signature for the NUMS key, verified by the 0x100 precompile" },
};

export const fmt = {
  eth: (v, d = 2) => Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }),
  usd: (v, d = 2) => Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }),
  int: (v) => Number(v).toLocaleString("en-US"),
  short: (a) => (a ? a.slice(0, 6) + "..." + a.slice(-4) : ""),
  age(sec) {
    sec = Math.max(0, Math.floor(sec));
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${sec % 60}s`;
  },
  utc: (ts) => new Date(ts * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC",
};

export async function api(path, opts) {
  const r = await fetch(path, { headers: { "content-type": "application/json" }, ...opts });
  const j = await r.json().catch(() => ({ ok: false, error: "bad response" }));
  if (!j.ok) throw new Error(j.error || `request failed (${r.status})`);
  return j.data;
}

export const setText = (sel, v, root) => $$(sel, root).forEach((el) => { el.textContent = v; });

/** Launch config from the admin: CA chip, Buy button, X / GitHub links, holder perk flag. */
export async function applyConfig() {
  let cfg;
  try { cfg = await api("/api/config"); } catch { return null; }
  const chip = $("[data-ca-chip]");
  if (chip) {
    if (cfg.ca) {
      $("[data-ca-text]", chip).textContent = fmt.short(cfg.ca);
      chip.title = cfg.ca;
      chip.onclick = async () => {
        try { await navigator.clipboard.writeText(cfg.ca); chip.dataset.copied = ""; $("[data-ca-text]", chip).textContent = "Copied"; setTimeout(() => { delete chip.dataset.copied; $("[data-ca-text]", chip).textContent = fmt.short(cfg.ca); }, 1400); } catch { /* clipboard blocked: the title shows the full CA */ }
      };
    } else chip.onclick = null;
  }
  // Buy stays an inert label until the admin turns it on with a URL; then it becomes a real link
  if (cfg.flags?.buyLive && cfg.buyUrl) $$("[data-buy]").forEach((b) => {
    const a = document.createElement("a");
    a.className = b.className;
    a.dataset.buy = "";
    a.href = cfg.buyUrl;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Buy";
    b.replaceWith(a);
  });
  if (cfg.x) $$("[data-link-x]").forEach((a) => { a.href = cfg.x; });
  if (cfg.github) $$("[data-link-gh]").forEach((a) => { a.href = cfg.github; });
  if (cfg.flags?.holderPerk) setText("[data-perk]", "on: see the announcement on X");
  return cfg;
}

export function markNav() {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const key = { "/": "home", "/canaries": "canaries", "/cover": "cover", "/app": "cover", "/lifeboat": "lifeboat", "/docs": "docs" }[path];
  $$("[data-nav]").forEach((a) => { if (a.dataset.nav === key) a.setAttribute("aria-current", "page"); });
}

export function reveals() {
  if (reduced || !("IntersectionObserver" in window)) return;
  document.documentElement.classList.add("js");
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -8% 0px" });
  $$(".rise").forEach((el) => io.observe(el));
}

/** Lenis + GSAP ScrollTrigger, desktop only, loaded after first paint. Resolves to { gsap, ScrollTrigger } or null. */
export async function smooth() {
  if (reduced || !finePointer || innerWidth < 900) return null;
  const [{ gsap }, { ScrollTrigger }, { default: Lenis }] = await Promise.all([import("gsap"), import("gsap/ScrollTrigger"), import("lenis")]);
  gsap.registerPlugin(ScrollTrigger);
  const lenis = new Lenis({ lerp: 0.1, anchors: { offset: -20 } });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  document.fonts?.ready.then(() => ScrollTrigger.refresh());
  return { gsap, ScrollTrigger, lenis };
}

/** Live poll with backoff; stops while the tab is hidden. */
export function poll(fn, ms) {
  let t = null;
  const run = async () => { try { await fn(); } catch { /* keep the last numbers on screen */ } t = setTimeout(run, ms); };
  document.addEventListener("visibilitychange", () => { if (document.hidden) { clearTimeout(t); t = null; } else if (!t) run(); });
  run();
}

export function boot() {
  markNav();
  applyConfig();
  reveals();
  askButton();
}

/**
 * Ask Canarium: the panel's code loads on the first click (bottom-right button or the FAQ's inline field). Both entry
 * points ship hidden and only appear when the server says Ask has a working key, so the site never offers a dead feature.
 */
async function askButton() {
  const fab = $("[data-ask-open]");
  if (!fab) return;
  const online = await fetch("/api/ask", { cache: "no-store" }).then((r) => r.json()).then((j) => !!j.data?.online).catch(() => false);
  if (!online) return;
  fab.hidden = false;
  if ($("[data-ask-inline]")) $("[data-ask-inline]").hidden = false;
  // on the homepage the button waits below the hero (the hero has its own social pill in that corner)
  const hero = $(".hero");
  if (hero) new IntersectionObserver(([e]) => fab.classList.toggle("away", e.isIntersecting && $("#ask-panel").hidden), { threshold: 0.35 }).observe(hero);
  let mod = null;
  const load = async () => (mod ||= await import("./ask.js"));
  fab.addEventListener("click", async () => { if (!mod) (await load()).open(); }, { once: true });
  $("[data-ask-inline]")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = e.target.q.value;
    e.target.q.value = "";
    (await load()).open(q);
  });
}

/**
 * Block glitch over an element (ref motion-3-1, the death frame): the area is cut into a grid; a stack of cells on one
 * side turns solid signal blue, other cells show tiles of the subject's own image moved to the wrong place, some tinted
 * blue. `source` is any drawable (the live canvas or an <img>); without one, only the blue blocks play.
 */
export function glitch(host, { source = null, ms = 900, strength = 1, rect = null } = {}) {
  return new Promise((done) => {
    if (reduced) { host.animate([{ opacity: 1 }, { opacity: 0.4 }, { opacity: 1 }], { duration: 300 }); return done(); }
    const layer = document.createElement("div");
    layer.className = "glitch-layer";
    // rect = [left, top, width, height] as fractions of the host: keeps the blocks on the subject, off the copy
    if (rect) Object.assign(layer.style, { left: rect[0] * 100 + "%", top: rect[1] * 100 + "%", width: rect[2] * 100 + "%", height: rect[3] * 100 + "%", right: "auto", bottom: "auto" });
    const cv = document.createElement("canvas");
    layer.append(cv);
    host.append(layer);
    const r = layer.getBoundingClientRect();
    cv.width = Math.max(1, Math.round(r.width / 2));
    cv.height = Math.max(1, Math.round(r.height / 2));
    const g = cv.getContext("2d");
    const cols = 10, cw = cv.width / cols, rows = Math.max(4, Math.round(cv.height / cw)), ch = cv.height / rows;
    const sw = source ? source.naturalWidth || source.width : 0, sh = source ? source.naturalHeight || source.height : 0;
    const side = Math.random() < 0.5 ? 0 : cols - 3; // the blue stack sits on the left or the right
    const t0 = performance.now();
    const frame = (now) => {
      const p = (now - t0) / ms;
      g.clearRect(0, 0, cv.width, cv.height);
      if (p >= 1) { layer.remove(); return done(); }
      const env = Math.sin(Math.min(1, p) * Math.PI) * strength;
      for (let c = 0; c < cols; c++) {
        for (let rr = 0; rr < rows; rr++) {
          const x = c * cw, y = rr * ch, roll = Math.random();
          const inStack = c >= side && c < side + 3 && roll < 0.75 * env;
          if (inStack || roll < 0.06 * env) {
            g.fillStyle = "#1F3BFF";
            g.fillRect(Math.floor(x), Math.floor(y), Math.ceil(cw * (inStack ? 1 : 1 + Math.floor(Math.random() * 2))), Math.ceil(ch));
          } else if (source && sw && roll < 0.42 * env) {
            const fx = rect ? rect[0] + Math.random() * rect[2] : 0.15 + Math.random() * 0.7, fy = rect ? rect[1] + Math.random() * rect[3] : 0.1 + Math.random() * 0.8;
            const sx = fx * sw, sy = fy * sh;
            const tw = (cw / cv.width) * sw * (1 + Math.floor(Math.random() * 2)), th = (ch / cv.height) * sh;
            try {
              g.drawImage(source, sx, sy, tw, th, x, y, cw * (tw / ((cw / cv.width) * sw)), ch);
              if (Math.random() < 0.35) { g.globalCompositeOperation = "source-atop"; g.fillStyle = "rgba(31,59,255,.55)"; g.fillRect(x, y, cw * 2, ch); g.globalCompositeOperation = "source-over"; }
            } catch { /* source not ready */ }
          }
        }
      }
      setTimeout(() => requestAnimationFrame(frame), 70);
    };
    requestAnimationFrame(frame);
  });
}

export async function copy(btn, text) {
  try { await navigator.clipboard.writeText(text); const o = btn.textContent; btn.textContent = "copied"; setTimeout(() => { btn.textContent = o; }, 1200); } catch { btn.textContent = "select it"; }
}

/** Fork-run tx strip: one bar per tx, height = log(gas), demo txs dim, the simulated death blue, payouts white. */
export function txStrip(el, run) {
  if (!el || !run?.steps?.length) return;
  const lg = run.steps.map((x) => Math.log10(Math.max(1, x.gasUsed || 1)));
  const lo = Math.min(...lg), hi = Math.max(...lg);
  el.innerHTML = run.steps.map((x, i) => `<i class="${x.phase}" style="height:${(18 + ((lg[i] - lo) / Math.max(0.01, hi - lo)) * 82).toFixed(0)}%" title="${x.n}. ${String(x.title).replace(/"/g, "")}"></i>`).join("");
}
/** Test bar: one cell per forge test, grouped by suite (suites with 6+ tests get a label). */
export function testBar(el, tests) {
  if (!el || !tests?.tests) return;
  const by = {};
  for (const x of tests.tests) (by[x.suite] ??= []).push(x);
  el.innerHTML = Object.entries(by).map(([k, v]) => `<div class="suite"><div class="cells">${v.map((x) => `<i class="${x.status === "PASS" ? "" : "fail"}"></i>`).join("")}</div><span>${v.length >= 6 ? k.replace(".t.sol", "") : ""}</span></div>`).join("");
}
