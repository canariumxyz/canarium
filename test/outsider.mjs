// Outsider test: headless Chrome against the local site (127.0.0.1:5460) and fork, used the way a stranger would.
//   1. every page at 1440 and 390: loads, 0 JS errors, no horizontal scroll, screenshot into shots/
//   2. every internal link and CTA on every page answers 200; external links are https
//   3. home: hero CTAs, the 5 pinned story steps (+ keyboard rail), playground tabs end to end (kill refused, lifeboat
//      + reuse refused, cover + Q-Day on a snapshot), Ask answers and refuses price / off-topic questions
//   4. /app on the fork: faucet -> new lifeboat (24 words) -> register -> buy cover -> underwrite -> fill lifeboat ->
//      release with a WOTS+ signature -> replaying the same key is refused
//   5. /admin: log in once, save a CA with no password, /api/config shows it, the CA chip shows it; then cleared
// node test/outsider.mjs   (needs `npm run fork` and `npm start`)
import fs from "node:fs";
import { chromium } from "playwright-core";

const BASE = process.env.BASE || "http://127.0.0.1:5460";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PAGES = ["/", "/app", "/cover", "/lifeboat", "/canaries", "/docs", "/security", "/status"];
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? "  " + detail : ""}`); };
fs.mkdirSync("shots", { recursive: true });

const browser = await chromium.launch({ timeout: 120000, executablePath: CHROME, args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
function watch(page, errors) {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
}
const slug = (p) => (p === "/" ? "home" : p.slice(1));

// ------------------------------------------------------------------ 1 + 2. pages, links, shots
const links = new Set();
for (const [w, h, tag] of [[1440, 900, "1440"], [390, 844, "390"]]) {
  const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500, deviceScaleFactor: 1 });
  for (const p of PAGES) {
    const page = await ctx.newPage();
    const errors = [];
    watch(page, errors);
    const r = await page.goto(BASE + p, { waitUntil: "networkidle", timeout: 120000 });
    await page.waitForTimeout(2200);
    const H = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < H; y += 700) { await page.evaluate((y) => window.scrollTo(0, y), y); await page.waitForTimeout(60); }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.screenshot({ path: `shots/${slug(p)}-${tag}.png` });
    await page.screenshot({ path: `shots/${slug(p)}-${tag}-full.png`, fullPage: true });
    check(`${p} @${tag} loads`, r.status() === 200, `status ${r.status()}`);
    check(`${p} @${tag} no JS errors`, errors.length === 0, errors.join(" | ").slice(0, 300));
    check(`${p} @${tag} no horizontal scroll`, overflow <= 0, `overflow ${overflow}px`);
    for (const href of await page.$$eval("a[href]", (as) => as.map((a) => a.href))) links.add(href);
    await page.close();
  }
  await ctx.close();
}
for (const href of links) {
  const u = new URL(href);
  if (u.origin === new URL(BASE).origin) {
    if (u.pathname === "/" && u.hash) continue;
    const r = await fetch(u.origin + u.pathname);
    check(`link ${u.pathname}${u.hash}`, r.status === 200, `status ${r.status}`);
  } else check(`external ${href}`, u.protocol === "https:");
}

// ------------------------------------------------------------------ 3. home: story steps, playground tabs, Ask (FIX 3)
{
  const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  watch(page, errors);
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const ctas = await page.$$eval(".hero-ctas a", (as) => as.map((a) => `${a.textContent}->${a.getAttribute("href")}`));
  check("home: hero CTAs Try it now -> #try, How it works -> #story", ctas.join(" ") === "Try it now->#try How it works->#story", ctas.join(" "));
  check("home: hero line says what it is (<= 18 words)", (await page.textContent(".hero-lede")).trim().split(/\s+/).length <= 18, await page.textContent(".hero-lede"));
  check("home: story is pinned on desktop", await page.$eval("[data-story]", (s) => s.classList.contains("pinned")));
  const reached = [];
  for (let i = 0; i < 5; i++) {
    await page.evaluate((i) => {
      const sec = document.querySelector("[data-story]");
      const box = sec.parentElement.classList.contains("pin-spacer") ? sec.parentElement : sec;
      scrollTo(0, box.getBoundingClientRect().top + scrollY + ((i + 0.62) / 5) * innerHeight * 4.2);
    }, i);
    await page.waitForTimeout(1500);
    const st = await page.$eval("[data-story]", (s) => ({ step: s.dataset.step, h: s.querySelector(".sstep.active h3")?.textContent, rail: s.querySelector("[data-story-rail] [aria-current]")?.textContent }));
    reached.push(st.step);
    await page.screenshot({ path: `shots/story-${i + 1}-1440.png` });
    check(`home: story step ${i + 1} reached (${st.rail})`, st.step === String(i), st.h);
  }
  // keyboard: the rail buttons move the story
  await page.focus("[data-story-rail] [data-go='1']");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1800);
  check("home: story rail works from the keyboard", (await page.$eval("[data-story]", (s) => s.dataset.step)) === "1");
  await page.locator("#try").scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  // a. kill the canary
  await page.click("[data-kill]");
  await page.waitForSelector("[data-kill-log] li.refused, [data-kill-log] li.err, [data-kill-log] li.death", { timeout: 30000 });
  const kill = await page.textContent("[data-kill-log]");
  check("play a: signing as the canary is refused by the real contract (BadProof, tx + gas)", /Reverted: BadProof/.test(kill) && /tx 0x[0-9a-f]{8}.*gas [\d,]+/.test(kill), kill.replace(/\s+/g, " ").slice(-170));
  check("play a: counter from the server log", /attempts so far: [\d,]+ \/ canaries killed: 0/.test(await page.textContent("[data-kill-count]")), await page.textContent("[data-kill-count]"));
  await page.screenshot({ path: "shots/play-kill-1440.png" });
  // b. lifeboat
  await page.click("#tab-boat");
  await page.click("[data-boat-make]");
  await page.waitForSelector("[data-boat-sign]:not([disabled]), [data-boat-log] li.err", { timeout: 60000 });
  const made = await page.textContent("[data-boat-log]");
  check("play b: WOTS+ key built in the tab, registered + filled on the fork", /Registered as lifeboat #\d+/.test(made) && /put 1 USDG/.test(made), (made.match(/lifeboat #\d+/) || [""])[0]);
  await page.click("[data-boat-sign]");
  await page.waitForSelector("[data-boat-again]:not([disabled]), [data-boat-log] li.err", { timeout: 60000 });
  check("play b: first one-time signature moves the USDG", /1 USDG moved to 0x/.test(await page.textContent("[data-boat-log]")));
  await page.click("[data-boat-again]");
  await page.waitForSelector("[data-boat-log] li.refused, [data-boat-log] li.err", { timeout: 60000 });
  check("play b: second use of the same key refused (LeafUsed)", /Refused: LeafUsed/.test(await page.textContent("[data-boat-log]")));
  await page.screenshot({ path: "shots/play-boat-1440.png" });
  // c. cover + Q-Day
  await page.click("#tab-cover");
  await page.waitForFunction(() => /\d/.test(document.querySelector("[data-cv-prem]").textContent), null, { timeout: 15000 });
  check("play c: live price from Cover.quote", true, await page.textContent("[data-cv-prem]"));
  await page.click("[data-cv-buy]");
  await page.waitForSelector("[data-cv-qday]:not([disabled]), [data-cv-log] li.err, [data-cv-log] li.refused", { timeout: 60000 });
  const rc = await page.textContent("[data-cv-receipt]");
  check("play c: cover bought on the fork, receipt card", /Cover #\d+/.test(rc) && /tx/.test(rc), rc.replace(/\s+/g, " ").slice(0, 90));
  await page.click("[data-cv-qday]");
  await page.waitForSelector("[data-cv-log] li.death", { timeout: 90000 });
  await page.waitForSelector(".glitch-layer", { timeout: 3000 }).catch(() => null);
  await page.screenshot({ path: "shots/qday-1440.png" });
  await page.waitForSelector("[data-cv-log] li.paid, [data-cv-log] li.err", { timeout: 90000 });
  const qd = await page.textContent("[data-cv-log]");
  check("play c: Simulate Q-Day pays into the lifeboat on a snapshot, live fork unchanged", /-> [\d,]+ USDG/.test(qd) && /3 \/ 3 alive/.test(qd) && /evm_revert/.test(qd), (qd.match(/Lifeboat #\d+: [^.]*\./) || [""])[0]);
  await page.screenshot({ path: "shots/play-cover-1440.png" });
  // Ask Canarium: only offered when the server has a working key; otherwise both entry points must stay hidden
  const askOnline = await fetch(BASE + "/api/ask").then((r) => r.json()).then((j) => !!j.data?.online).catch(() => false);
  if (!askOnline) check("ask: offline, so the button and the inline field are hidden", await page.$eval("[data-ask-open]", (b) => b.hidden) && await page.$eval("[data-ask-inline]", (f) => f.hidden));
  if (askOnline) {
  await page.click("[data-ask-open]");
  await page.click("[data-ask-sugg] button");
  await page.waitForSelector(".ask-msg.a:not(.pending)", { timeout: 40000 });
  await page.waitForTimeout(1500);
  const ans = await page.textContent(".ask-msg.a");
  check("ask: returns an answer from the docs", ans.length > 40 && !/could not answer|offline|limit|share for today/i.test(ans), ans.replace(/\s+/g, " ").slice(0, 140));
  await page.screenshot({ path: "shots/ask-1440.png" });
  }
  check("home: canaries board has 3 live rows", (await page.$$eval(".crow", (r) => r.length)) === 3);
  check("home: no JS errors after interactions", errors.length === 0, errors.join(" | ").slice(0, 300));
  await ctx.close();
  // the refusal path, at the API (same route the panel uses)
  const ask = async (q) => {
    const r = await fetch(BASE + "/api/ask", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9." + Math.floor(Math.random() * 250) }, body: JSON.stringify({ question: q }) });
    const t = await r.text();
    try { const j = JSON.parse(t); return j.data?.text || j.error || t; } catch { return t.split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((o) => o.t || o.error || "").join(""); }
  };
  if (askOnline) {
  const price = await ask("Will the CANARIUM token price go up? Should I buy now?");
  check("ask: refuses price / investment questions", /can't talk about prices/i.test(price), price.slice(0, 140));
  const off = await ask("Who won the 2018 football world cup?");
  check("ask: says I don't know outside the docs", /don't know/i.test(off), off.slice(0, 140));
  }
}

// ------------------------------------------------------------------ 4. app flow on the fork
{
  const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  watch(page, errors);
  page.on("dialog", (d) => d.accept());
  await page.goto(BASE + "/app", { waitUntil: "networkidle" });
  await page.waitForFunction(() => /^0x/.test(document.querySelector("[data-w-addr]").textContent));
  const addr = await page.textContent("[data-w-addr]");
  await page.click("[data-w-faucet]");
  await page.waitForFunction(() => parseFloat(document.querySelector("[data-w-usdg]").textContent.replace(/,/g, "")) >= 5000, null, { timeout: 30000 });
  check("app: fork faucet funds the browser wallet", true, `${addr} USDG ${await page.textContent("[data-w-usdg]")}`);

  await page.click("[data-lb-new]");
  await page.waitForFunction(() => document.querySelectorAll("[data-lb-show] span").length === 24, null, { timeout: 30000 });
  const words = await page.$$eval("[data-lb-show] span", (s) => s.map((x) => x.textContent));
  check("app: new lifeboat key shows 24 words", words.length === 24, words.slice(0, 3).join(" ") + " ...");
  await page.click("[data-lb-reg]");
  await page.waitForFunction(() => /registered/.test(document.querySelector("[data-lb-msg]").textContent), null, { timeout: 30000 });
  const lbMsg = await page.textContent("[data-lb-msg]");
  check("app: lifeboat registered on the fork", /Lifeboat #\d+ registered/.test(lbMsg), lbMsg.split("\n")[0]);

  await page.fill("[data-buy-pay]", "750");
  await page.waitForTimeout(600);
  await page.click("[data-buy-go]");
  await page.waitForFunction(() => /bought|Refused/.test(document.querySelector("[data-buy-msg]").textContent), null, { timeout: 30000 });
  const buyMsg = await page.textContent("[data-buy-msg]");
  check("app: cover bought on the fork", /Cover #\d+ bought/.test(buyMsg), buyMsg.split("\n").slice(0, 2).join(" / "));
  await page.waitForSelector("[data-my-covers] .p", { timeout: 20000 }).catch(() => {});
  const covers = await page.$$eval("[data-my-covers] .p", (p) => p.length);
  check("app: the cover shows under Your covers", covers >= 1, `${covers}`);

  await page.fill("[data-uw-amt]", "1200");
  await page.click("[data-uw-go]");
  await page.waitForFunction(() => /Deposited|Refused/.test(document.querySelector("[data-uw-msg]").textContent), null, { timeout: 30000 });
  const uwMsg = await page.textContent("[data-uw-msg]");
  check("app: underwriter deposit on the fork", /Deposited/.test(uwMsg), uwMsg.split("\n")[0]);
  await page.click("[data-uw-out]");
  await page.waitForFunction(() => /Refused|Withdrawn\./.test(document.querySelector("[data-uw-msg]").textContent), null, { timeout: 30000 });
  const lockMsg = await page.textContent("[data-uw-msg]");
  check("app: early withdraw is refused (Locked)", /Locked/.test(lockMsg), lockMsg);

  await page.fill("[data-fill-amt]", "300");
  await page.click("[data-fill-go]");
  await page.waitForFunction(() => /is now in lifeboat|Refused/.test(document.querySelector("[data-rel-msg]").textContent), null, { timeout: 30000 });
  check("app: fill lifeboat with USDG", /is now in lifeboat/.test(await page.textContent("[data-rel-msg]")), (await page.textContent("[data-rel-msg]")).split("\n")[0]);
  await page.fill("[data-rel-amt]", "120");
  await page.click("[data-rel-go]");
  await page.waitForFunction(() => /Released|Refused/.test(document.querySelector("[data-rel-msg]").textContent), null, { timeout: 60000 });
  const relMsg = await page.textContent("[data-rel-msg]");
  check("app: release with a WOTS+ one-time signature", /Released 120\.00 USDG with one-time key 0/.test(relMsg), relMsg.split("\n").slice(0, 2).join(" / "));
  await page.click("[data-rel-reuse]");
  await page.waitForFunction(() => /Refused by the contract|Unexpected/.test(document.querySelector("[data-rel-msg]").textContent), null, { timeout: 20000 });
  const reuse = await page.textContent("[data-rel-msg]");
  check("app: replaying the used key is refused (LeafUsed)", /LeafUsed/.test(reuse), reuse);
  await page.screenshot({ path: "shots/app-flow-1440.png", fullPage: true });
  check("app: no JS errors during the flow", errors.length === 0, errors.join(" | ").slice(0, 300));
  await ctx.close();
}

// ------------------------------------------------------------------ 5. admin
{
  const pw = /password: (\S+)/.exec(fs.readFileSync("ADMIN-PASSWORD.txt", "utf8"))[1];
  const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(BASE + "/admin", { waitUntil: "networkidle" });
  const robots = await page.getAttribute('meta[name="robots"]', "content");
  check("admin: noindex", /noindex/.test(robots || ""), robots);
  await page.fill("#pw", "wrong-password");
  await page.click("[data-login] button[type=submit]");
  await page.waitForTimeout(500);
  check("admin: wrong password refused", /wrong password/.test(await page.textContent("[data-login-msg]")));
  await page.fill("#pw", pw);
  await page.click("[data-login] button[type=submit]");
  await page.waitForSelector("[data-cfg]:not([hidden])");
  const CA = "0x1111111111111111111111111111111111111111";
  await page.fill("#ca", CA);
  await page.click("[data-cfg] button[type=submit]");
  await page.waitForFunction(() => /Saved/.test(document.querySelector("[data-cfg-msg]").textContent));
  const cfg = await (await fetch(BASE + "/api/config")).json();
  check("admin: CA saved without a password per change", cfg.data.ca === CA, cfg.data.ca);
  const home = await ctx.newPage();
  await home.goto(BASE + "/", { waitUntil: "networkidle" });
  const chip = await home.textContent("[data-ca-text]");
  check("admin: CA chip reads the config live", /0x1111/.test(chip), chip);
  await page.fill("#ca", "");
  await page.click("[data-cfg] button[type=submit]");
  await page.waitForTimeout(500);
  const unauth = await fetch(BASE + "/api/admin/config", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ca: CA }) });
  check("admin: config change without session refused", unauth.status === 401, `status ${unauth.status}`);
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
fs.writeFileSync("data/outsider.json", JSON.stringify({ at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, results }, null, 1));
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
