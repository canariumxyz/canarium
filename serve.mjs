// Canarium site + API on 127.0.0.1:5460 (brand.json ports.web). Needs the fork from `npm run fork` (anvil :8690, proxy :8691).
//   /, /app, /canaries, /docs, /security, /status, /admin   static pages from web/ (clean URLs)
//   /rpc                same-origin JSON-RPC to the local fork (browsers cannot reach the official RPC on every network)
//   /api/live           canaries, pools, quotes, counts (read from the fork, cached 4 s)
//   /api/fork-run       data/fork-run.json (the simulated death)        /api/status  fork health + addresses
//   /api/config         public launch config (CA, buy URL, links, flags) /api/admin/*  login once, then edit
//   /api/faucet         fork-only: gives a fresh browser key 0.05 ETH + 5,000 USDG on the FORK (rate-limited)
// Pattern from PERMAFROST serve.mjs (re-fork + journal replay, /rpc allowlist, admin) and ONCE.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import * as F from "./scripts/lib/fork.mjs";
import { createLive } from "./server/live.mjs";
import { createAdmin } from "./server/admin.mjs";
import { createPlay } from "./server/play.mjs";
import { createAsk } from "./server/ask.mjs";
import os from "node:os";
import { encodeFunctionData, decodeFunctionResult } from "viem";

// .env (ADMIN_HASH, SESSION_SECRET) written by scripts/admin-password.mjs; never committed
if (fs.existsSync(path.join(F.ROOT, ".env"))) {
  for (const line of fs.readFileSync(path.join(F.ROOT, ".env"), "utf8").split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

// Anthropic key for /api/ask: env first (VPS), else the local key file. Read once, never printed or written anywhere.
if (!process.env.ANTHROPIC_API_KEY) {
  const keyFile = path.join(os.homedir(), ".anthropic_key");
  if (fs.existsSync(keyFile)) process.env.ANTHROPIC_API_KEY = fs.readFileSync(keyFile, "utf8").trim();
}

const PORT = +(process.env.PORT || F.PORTS.web);
const WEB = path.join(F.ROOT, "web");
const startedAt = Math.floor(Date.now() / 1000);
const log = (m) => console.log(new Date().toISOString(), m);
const dep = F.deployment();
if (!dep) { console.error("No fork deployment found. Run `npm run fork` first."); process.exit(1); }

const live = createLive({ log });
const admin = createAdmin({ dataDir: F.DATA });
const json = (res, status, body, extra = {}) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-cache", "x-content-type-options": "nosniff", ...extra });
  res.end(JSON.stringify(body));
};
async function readBody(req, max) {
  let body = "";
  for await (const d of req) { body += d; if (body.length > max) throw Object.assign(new Error("too large"), { status: 413 }); }
  return body;
}

// ------------------------------------------------------------------ fork freshness (PERMAFROST pattern)
// The public RPC keeps recent state only, so an old fork cannot read storage it has not cached. Re-fork at the newest
// mainnet block and replay the journal when the fork is 6+ minutes old and idle 15 s (or 9+ minutes), and at once when a
// call hits pruned state. A re-fork waits for calls in flight and holds new ones.
let refreshing = null, inflight = 0, lastUse = 0, forkedAt = Date.now(), lastRefork = null;
const STALE = /historical state|not available|missing trie node/i;
function refreshFork(reason, held = 0) {
  refreshing ||= (async () => {
    for (let i = 0; inflight > held && i < 400; i++) await new Promise((t) => setTimeout(t, 50));
    log(`re-fork (${reason})`);
    const r = await F.refresh(log);
    lastRefork = { at: Math.floor(Date.now() / 1000), reason, block: r.block, replayed: r.entries };
    live.reset();
    forkedAt = Date.now();
  })().catch((e) => { forkedAt = Date.now(); log("re-fork failed: " + e.message); }).finally(() => { refreshing = null; });
  return refreshing;
}
if (process.env.REFORK !== "0") setInterval(() => {
  const age = Date.now() - forkedAt;
  if ((age > 6 * 60_000 && Date.now() - lastUse > 15_000) || age > 9 * 60_000) refreshFork("age");
}, 20_000).unref();
async function track(fn) {
  await (refreshing || Promise.resolve());
  inflight++;
  lastUse = Date.now();
  try { return await fn(); } finally { inflight--; }
}

/** Run fn with the fork to itself: new calls wait, calls in flight finish first (the Q-Day snapshot/revert window). */
async function exclusive(fn) {
  while (refreshing) await refreshing.catch(() => {});
  let release;
  refreshing = new Promise((r) => { release = r; });
  try {
    for (let i = 0; inflight > 0 && i < 400; i++) await new Promise((t) => setTimeout(t, 50));
    return await fn();
  } finally { const g = refreshing; refreshing = null; release(); void g; }
}
const play = createPlay({ log, live, exclusive });
const ask = createAsk({ root: F.ROOT, apiKey: /^sk-ant-/.test(process.env.ANTHROPIC_API_KEY || "") ? process.env.ANTHROPIC_API_KEY : undefined, log }); // the deploy placeholder counts as no key

// per-IP limits for the playground: writes (each tab step) and Q-Day runs (snapshot + 8 txs + revert)
const playHits = new Map();
function playLimited(ip, kind, max, windowMs) {
  const k = ip + ":" + kind, now = Date.now();
  const list = (playHits.get(k) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) return true;
  list.push(now);
  playHits.set(k, list);
  return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of playHits) if (!v.some((t) => now - t < 600_000)) playHits.delete(k); }, 120_000).unref();
const FORK_DOWN = /fetch failed|ECONNREFUSED|ECONNRESET|socket hang up|fork unreachable/i;
async function handlePlay(req, res, url, ip) {
  const p = url.pathname.slice("/api/play/".length);
  const body = async () => { try { return JSON.parse(await readBody(req, 16_000)); } catch { throw Object.assign(new Error("bad json"), { status: 400, expose: true }); } };
  try {
    if (p === "stats" && req.method === "GET") return json(res, 200, { ok: true, data: play.stats() });
    if (p === "challenge" && req.method === "GET") return json(res, 200, { ok: true, data: await track(() => play.challenge(url.searchParams.get("curve") || "secp256k1")) });
    if (p === "quote" && req.method === "GET") return json(res, 200, { ok: true, data: await track(() => play.quote(Object.fromEntries(url.searchParams))) });
    const writes = { kill: play.kill, lifeboat: play.lifeboat, evacuate: play.evacuate, buy: play.buy };
    if (writes[p] && req.method === "POST") {
      if (playLimited(ip, "w", 40, 600_000)) return json(res, 429, { ok: false, error: "Playground limit: 40 fork actions per 10 minutes. Wait a little." });
      const b = await body();
      return json(res, 200, { ok: true, data: await track(() => writes[p](b)) });
    }
    if (p === "qday" && req.method === "POST") {
      if (playLimited(ip, "q", 6, 600_000)) return json(res, 429, { ok: false, error: "Q-Day replay limit: 6 per 10 minutes." });
      const b = await body();
      return json(res, 200, { ok: true, data: await play.qday(b) });
    }
    return json(res, 404, { ok: false, error: "not found" });
  } catch (e) {
    if (e.expose) return json(res, e.status || 400, { ok: false, error: e.message });
    if (FORK_DOWN.test(e.message || "") || FORK_DOWN.test(String(e.cause?.code || ""))) return json(res, 503, { ok: false, forkDown: true, error: "The fork is not reachable right now, so this can't run. Nothing was sent. Try again in a minute." });
    log("play error " + e.message);
    return json(res, 500, { ok: false, error: "The fork refused this step: " + String(e.message || "error").slice(0, 160) });
  }
}

async function handleAsk(req, res, ip) {
  let msg;
  try { msg = JSON.parse(await readBody(req, 4_000)); } catch { return json(res, 400, { ok: false, error: "bad json" }); }
  const r = ask.prepare(ip, msg.question);
  if (r.error) return json(res, 400, { ok: false, error: r.error });
  if (r.fallback) return json(res, 200, { ok: true, data: r });
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-accel-buffering": "no" });
  await r.stream((o) => res.write(JSON.stringify(o) + "\n"));
  res.end();
}

// ------------------------------------------------------------------ /rpc (fork)
const RPC_ALLOW = /^(eth_|net_version$|web3_clientVersion$)/;
const RPC_DENY = /^(eth_sign$|eth_signTransaction$|eth_accounts$|eth_sendTransaction$|eth_signTypedData)/;
async function handleRpc(req, res) {
  const body = await readBody(req, 512_000);
  let msg;
  try { msg = JSON.parse(body); } catch { return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "bad json" } }); }
  const batch = Array.isArray(msg) ? msg : [msg];
  if (batch.length > 20) return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "batch too large" } });
  for (const m of batch) {
    if (!RPC_ALLOW.test(m.method || "") || RPC_DENY.test(m.method)) {
      return json(res, 200, { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32601, message: `method ${m.method} not available on /rpc` } });
    }
  }
  const forward = () => fetch(F.FORK_URL, { method: "POST", headers: { "content-type": "application/json" }, body }).then((x) => x.text()).catch((e) => JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "fork unreachable: " + e.message } }));
  const ts = await F.now().catch(() => 0);
  let r = await forward();
  if (STALE.test(r)) { await refreshFork("pruned state", 1); r = await forward(); }
  for (const m of batch) if (m.method === "eth_sendRawTransaction") { F.journal({ op: "raw", ts, raw: m.params[0] }); live.reset(); }
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(r);
}

// ------------------------------------------------------------------ fork faucet (browser keys are fork-only)
const faucetHits = new Map();
const FAUCET_ETH = 5n * 10n ** 16n; // 0.05 ETH
const FAUCET_USDG = 5_000_000_000n; // 5,000 USDG
async function handleFaucet(req, res, ip) {
  const now = Date.now();
  const list = (faucetHits.get(ip) || []).filter((t) => now - t < 10 * 60_000);
  if (list.length >= 6) return json(res, 429, { ok: false, error: "fork faucet: 6 per 10 minutes, wait a little" });
  let msg;
  try { msg = JSON.parse(await readBody(req, 2_000)); } catch { return json(res, 400, { ok: false, error: "bad json" }); }
  if (!/^0x[0-9a-fA-F]{40}$/.test(msg.address || "")) return json(res, 400, { ok: false, error: "address must be 0x + 40 hex" });
  list.push(now);
  faucetHits.set(ip, list);
  await F.fund(msg.address, FAUCET_ETH);
  await F.faucetToken(F.USDG, msg.address, FAUCET_USDG);
  live.reset();
  return json(res, 200, { ok: true, data: { eth: "0.05", usdg: "5000", note: "fork only: these balances exist on the local fork, not on Robinhood Chain" } });
}

// ------------------------------------------------------------------ mainnet
// The live set on Robinhood Chain mainnet (config/mainnet.json, written by scripts/deploy-mainnet.mjs). alive/bounty are
// read from mainnet through the read-only proxy, cached 30 s.
const MAINNET_FILE = path.join(F.ROOT, "config", "mainnet.json");
const EXPLORER = "https://robinhoodchain.blockscout.com";
let mainnetCache = { at: 0, data: null };
async function mainnet() {
  if (!fs.existsSync(MAINNET_FILE)) return null;
  if (Date.now() - mainnetCache.at < 30_000 && mainnetCache.data) return mainnetCache.data;
  const m = JSON.parse(fs.readFileSync(MAINNET_FILE, "utf8"));
  const call = async (to, fn) => {
    const abi = F.ABI.Secp256k1Canary;
    const r = await F.rpc("eth_call", [{ to, data: encodeFunctionData({ abi, functionName: fn }) }, "latest"], F.MAINNET_PROXY);
    return decodeFunctionResult({ abi, functionName: fn, data: r });
  };
  const canaries = {};
  for (const [k, v] of Object.entries(m.canaries)) {
    let alive = null, bounty = null;
    try { alive = await call(v.address, "alive"); bounty = (await call(v.address, "bounty")).toString(); } catch {}
    canaries[k] = { ...v, alive, bountyWei: bounty };
  }
  const data = { chainId: m.chainId, deployer: m.deployer, deployedAt: m.deployedAt, explorer: EXPLORER, usdg: m.usdg, p256Verifier: m.p256Verifier, Lifeboat: m.Lifeboat, Cover: m.Cover, canaries };
  mainnetCache = { at: Date.now(), data };
  return data;
}

// ------------------------------------------------------------------ status
async function status() {
  let fork = { ok: false };
  try {
    const head = await F.rpc("eth_getBlockByNumber", ["latest", false]);
    fork = { ok: true, chainId: Number(await F.rpc("eth_chainId")), block: Number(head.number), timestamp: Number(head.timestamp) };
  } catch (e) { fork = { ok: false, error: e.message }; }
  const st = F.readForkState();
  const run = F.forkRun();
  return {
    fork: { ...fork, url: "local anvil fork (127.0.0.1)", hardfork: "osaka", forkedFromMainnetBlock: st.forkBlock, refreshedAt: st.refreshedAt || st.seededAt, replayedEntries: st.replayed, ageSec: Math.round((Date.now() - forkedAt) / 1000), lastRefork },
    server: { startedAt, uptimeSec: Math.floor(Date.now() / 1000) - startedAt },
    contracts: {
      Lifeboat: dep.Lifeboat, Cover: dep.Cover, canaries: dep.canaries, usdg: dep.usdg, p256Verifier: dep.p256Verifier,
    },
    forkRun: run ? { ranAt: run.ranAt, txs: run.steps.length, refusals: run.refusals.length, totalGas: run.totalGas, death: run.death, demo: { DemoCanary: run.contracts.DemoCanary, DemoCover: run.contracts.DemoCover } } : null,
    mainnet: await mainnet().catch(() => null),
  };
}

// ------------------------------------------------------------------ static
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".ico": "image/x-icon", ".dat": "application/octet-stream", ".glb": "model/gltf-binary", ".webm": "video/webm", ".mp4": "video/mp4" };
const PAGES = { "/": "index.html", "/app": "app.html", "/cover": "app.html", "/lifeboat": "app.html", "/canaries": "canaries.html", "/docs": "docs.html", "/security": "security.html", "/status": "status.html", "/admin": "admin.html" };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const gzCache = new Map();
function serveStatic(req, res, url) {
  let rel = PAGES[url.pathname.replace(/\/+$/, "") || "/"];
  if (!rel) {
    try { rel = decodeURIComponent(url.pathname).replace(/^\/+/, ""); } catch { rel = ""; }
  }
  const file = path.normalize(path.join(WEB, rel));
  if (!file.startsWith(WEB + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "content-type": TYPES[".html"], "content-security-policy": CSP });
    return res.end(fs.readFileSync(path.join(WEB, "404.html")));
  }
  const ext = path.extname(file);
  const headers = { "content-type": TYPES[ext] || "application/octet-stream", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
  headers["cache-control"] = ext === ".html" ? "no-cache" : /[\\/](fonts|img|assets)[\\/]/.test(file) ? "public, max-age=31536000, immutable" : "public, max-age=300";
  if (ext === ".html") {
    headers["content-security-policy"] = CSP;
    headers["x-frame-options"] = "DENY";
    if (rel === "admin.html") headers["x-robots-tag"] = "noindex, nofollow";
  }
  let data = fs.readFileSync(file);
  if (/\.(html|css|js|mjs|json|svg|txt|md|dat)$/.test(ext) && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
    const key = file + ":" + fs.statSync(file).mtimeMs;
    if (!gzCache.has(key)) gzCache.set(key, zlib.gzipSync(data, { level: 9 }));
    data = gzCache.get(key);
    headers["content-encoding"] = "gzip";
    headers.vary = "accept-encoding";
  }
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : data);
}

// ------------------------------------------------------------------ rate limit (per IP)
const hits = new Map();
const clientIp = (req) => {
  const ip = req.socket.remoteAddress || "";
  return /^(::ffff:)?127\.|^::1$/.test(ip) ? String(req.headers["x-forwarded-for"] || ip).split(",")[0].trim() : ip;
};
function limited(ip) {
  const now = Date.now();
  const h = hits.get(ip) || { n: 0, t: now };
  if (now - h.t > 10_000) { h.n = 0; h.t = now; }
  h.n++;
  hits.set(ip, h);
  return h.n > 600;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (now - v.t > 60_000) hits.delete(k); }, 60_000).unref();

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const ip = clientIp(req);
  if (limited(ip)) return res.writeHead(429).end("slow down");
  try {
    const p = url.pathname;
    if (p === "/rpc" && req.method === "POST") return await track(() => handleRpc(req, res));
    if (p === "/api/live") return json(res, 200, { ok: true, data: await track(() => live.get()) });
    if (p === "/api/fork-run") return json(res, 200, { ok: true, data: F.forkRun() });
    if (p === "/api/mainnet") return json(res, 200, { ok: true, data: await track(mainnet) });
    if (p === "/api/status") return json(res, 200, { ok: true, data: await track(status) });
    if (p === "/api/abi") return json(res, 200, { ok: true, data: { abi: JSON.parse(fs.readFileSync(path.join(F.DATA, "abi.json"), "utf8")), contracts: { Lifeboat: dep.Lifeboat.address, Cover: dep.Cover.address, USDG: F.USDG, canaries: Object.fromEntries(Object.entries(dep.canaries).map(([k, v]) => [k, v.address])) } } });
    if (p === "/api/config" && req.method === "GET") return json(res, 200, { ok: true, data: admin.read() });
    if (p === "/api/faucet" && req.method === "POST") return await track(() => handleFaucet(req, res, ip));
    if (p.startsWith("/api/play/")) return await handlePlay(req, res, url, ip);
    if (p === "/api/ask" && req.method === "GET") return json(res, 200, { ok: true, data: { online: ask.stats().online } }, { "cache-control": "no-store" });
    if (p === "/api/ask" && req.method === "POST") return await handleAsk(req, res, ip);
    if (p === "/api/admin/session" && req.method === "GET") return json(res, 200, { ok: true, data: { loggedIn: admin.valid(req.headers.cookie), configured: admin.configured() } }, { "cache-control": "no-store" });
    if (p === "/api/admin/login" && req.method === "POST") {
      let msg = {};
      try { msg = JSON.parse(await readBody(req, 2_000)); } catch { return json(res, 400, { ok: false, error: "bad json" }); }
      const r = admin.login(ip, msg.password);
      return json(res, r.status, r.body, { "cache-control": "no-store", ...(r.setCookie ? { "set-cookie": r.setCookie } : {}) });
    }
    if (p === "/api/admin/logout" && req.method === "POST") { const r = admin.logout(); return json(res, r.status, r.body, { "set-cookie": r.setCookie }); }
    if (p === "/api/admin/config" && req.method === "POST") {
      if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return json(res, 403, { ok: false, error: "cross-site request refused" });
      let msg = {};
      try { msg = JSON.parse(await readBody(req, 8_000)); } catch { return json(res, 400, { ok: false, error: "bad json" }); }
      const r = admin.update(req.headers.cookie, msg);
      return json(res, r.status, r.body, { "cache-control": "no-store" });
    }
    if (p.startsWith("/api/")) return json(res, 404, { ok: false, error: "not found" });
    if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
    return serveStatic(req, res, url);
  } catch (e) {
    log("error " + e.message);
    if (STALE.test(e.message || "")) refreshFork("pruned state");
    if (!res.headersSent) json(res, e.status || 500, { ok: false, error: e.status === 413 ? "request too large" : "server error" });
  }
}).listen(PORT, "127.0.0.1", () => log(`Canarium on http://127.0.0.1:${PORT} (fork ${F.FORK_URL}, Cover ${dep.Cover.address})`));
