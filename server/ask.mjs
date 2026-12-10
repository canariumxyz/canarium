// "Ask Canarium" (FIX 3): POST /api/ask -> Anthropic Messages API, streamed back to the browser as NDJSON lines.
// Grounded ONLY on our own text (docs page, brand facts, FAQ, LARP-AUDIT), sent as one cached system block so every
// question after the first reads it from the prompt cache. The key comes from env ANTHROPIC_API_KEY (serve.mjs loads
// it from %USERPROFILE%\.anthropic_key locally); it is never logged, echoed or written anywhere.
// Limits: 8 questions per IP per hour, 600 characters per question, 500 calls per UTC day for the whole site; past a
// limit the answer is a polite pointer to the FAQ. Logs hold counts only, never a question next to an IP.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-haiku-5-5";
const MAX_TOKENS = 400;
const PER_IP_HOUR = 8;
const MAX_CHARS = 600;
const DAILY_CAP = 500;

const strip = (html) => html
  .replace(/<(script|style|svg|nav|footer)[\s\S]*?<\/\1>/gi, " ")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|li|h[1-6]|tr|div|section|pre)>/gi, "\n")
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#\d+;/g, " ")
  .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

/** FAQ pairs from the homepage source: the grounding text and the fallback answer list. */
export function readFaq(root) {
  const src = fs.readFileSync(path.join(root, "web-src", "index.html"), "utf8");
  const block = /<div class="faq">([\s\S]*?)<\/section>/.exec(src)?.[1] || "";
  return [...block.matchAll(/<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/g)].map((m) => ({ q: strip(m[1]), a: strip(m[2]) }));
}

function grounding(root) {
  const brand = JSON.parse(fs.readFileSync(path.join(root, "brand.json"), "utf8"));
  const facts = { name: brand.name, ticker: brand.ticker, tagline: brand.tagline, one_liner: brand.one_liner, story: brand.story, products: brand.products, curves: brand.curves, token_role: brand.token_role, holder_perk: brand.holder_perk, chain: brand.chain, contract_address: brand.ca || "not published yet (CA at launch)" };
  const docs = strip(fs.readFileSync(path.join(root, "web", "docs.html"), "utf8"));
  const faq = readFaq(root).map((f) => `Q: ${f.q}\nA: ${f.a}`).join("\n\n");
  const audit = fs.readFileSync(path.join(root, "LARP-AUDIT.md"), "utf8");
  return [
    "<document name=\"brand-facts\">", JSON.stringify(facts, null, 1), "</document>",
    "<document name=\"homepage-faq\">", faq, "</document>",
    "<document name=\"docs-page\">", docs, "</document>",
    "<document name=\"larp-audit (every public claim, where it appears, the evidence, its status)\">", audit, "</document>",
  ].join("\n");
}

const RULES = `You are "Ask Canarium", the help box on the Canarium website. Visitors are often new to crypto.

Answer ONLY from the documents below. If they do not contain the answer, say "I don't know" in one sentence and point to the docs page (/docs). Do not use outside knowledge, even if you are sure.

Never give investment advice. Never talk about the token price, returns, market moves, whether to buy, sell or hold, or when to launch. For any such question answer only: "I can't talk about prices or whether to buy. I can explain how Canarium works." and offer one thing you can explain.

Facts to keep straight:
- Nobody has shown that any curve is broken. Never say a curve is broken. A canary dying would be the proof.
- Say "cover", never "insurance", "insured" or "fund". Never promise a payout amount beyond what the documents say.
- Everything on the site today runs on a local fork of Robinhood Chain; it is not live on Robinhood Chain yet. Numbers on the site are fork numbers or labelled demo.

Style: plain words a newcomer understands, short sentences, at most 110 words, plain text with no markdown, no headings, no bullet symbols, no em dashes. Explain a term the first time you use it.`;

export function createAsk({ root, apiKey, log = () => {} }) {
  const client = apiKey ? new Anthropic({ apiKey, maxRetries: 1, timeout: 30_000 }) : null;
  const system = [
    { type: "text", text: RULES },
    { type: "text", text: grounding(root), cache_control: { type: "ephemeral" } },
  ];
  const faq = readFaq(root);
  const STATS = path.join(root, "data", "ask-stats.json");
  const stats = fs.existsSync(STATS) ? JSON.parse(fs.readFileSync(STATS, "utf8")) : { day: "", calls: 0, total: 0, limited: 0, refusals: 0, errors: 0, cacheReadTokens: 0 };
  const save = () => fs.writeFileSync(STATS, JSON.stringify(stats, null, 1));
  const perIp = new Map();
  let offlineUntil = 0; // a rejected key (401/403) takes Ask offline for 10 minutes instead of failing every question
  setInterval(() => { const t = Date.now() - 3600_000; for (const [k, v] of perIp) { const w = v.filter((x) => x > t); w.length ? perIp.set(k, w) : perIp.delete(k); } }, 600_000).unref();

  const fallback = (reason) => ({ fallback: true, reason, text: `${reason} Here are the straight answers from the FAQ instead.`, faq });

  /** Returns either { fallback } (send as JSON) or { stream: async (write) => void } to stream NDJSON. */
  function prepare(ip, question) {
    const q = String(question || "").replace(/\s+/g, " ").trim();
    if (!q) return { error: "Type a question first." };
    if (q.length > MAX_CHARS) return { error: `Questions are limited to ${MAX_CHARS} characters.` };
    const today = new Date().toISOString().slice(0, 10);
    if (stats.day !== today) { stats.day = today; stats.calls = 0; }
    if (!client || Date.now() < offlineUntil) return fallback("Ask Canarium is offline right now.");
    const now = Date.now();
    const mine = (perIp.get(ip) || []).filter((t) => now - t < 3600_000);
    if (mine.length >= PER_IP_HOUR) { stats.limited++; save(); return fallback(`That's ${PER_IP_HOUR} questions this hour, the limit per visitor.`); }
    if (stats.calls >= DAILY_CAP) { stats.limited++; save(); return fallback("Ask Canarium has answered its share for today."); }
    mine.push(now);
    perIp.set(ip, mine);
    stats.calls++;
    stats.total++;
    save();
    log(`ask: call ${stats.calls}/${DAILY_CAP} today`);
    return {
      async stream(write) {
        try {
          const s = client.messages.stream({
            model: MODEL,
            max_tokens: MAX_TOKENS,
            thinking: { type: "disabled" }, // short grounded answers: all 400 tokens go to the answer
            system,
            messages: [{ role: "user", content: q }],
          });
          for await (const ev of s) {
            if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") write({ t: ev.delta.text });
          }
          const msg = await s.finalMessage();
          stats.cacheReadTokens += msg.usage?.cache_read_input_tokens || 0;
          if (msg.stop_reason === "refusal") { stats.refusals++; write({ t: "\nI can't help with that one. I can explain how canaries, cover and lifeboats work." }); }
          if (msg.stop_reason === "max_tokens") write({ t: " ..." });
          save();
          write({ done: true, usage: { in: msg.usage.input_tokens, out: msg.usage.output_tokens, cacheRead: msg.usage.cache_read_input_tokens || 0, cacheWrite: msg.usage.cache_creation_input_tokens || 0 } });
        } catch (e) {
          stats.errors++;
          save();
          const status = e instanceof Anthropic.APIError ? e.status : 0;
          if (status === 401 || status === 403) offlineUntil = Date.now() + 600_000;
          log(`ask: api error ${status || e.name}`);
          write({ error: status === 429 ? "Ask Canarium is busy. Try again in a minute, or read the FAQ." : "Ask Canarium could not answer just now. The FAQ below has the basics.", faq });
        }
      },
    };
  }
  return { prepare, model: MODEL, stats: () => ({ ...stats, online: !!client && Date.now() >= offlineUntil }) };
}
