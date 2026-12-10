// JSON-RPC to Robinhood Chain mainnet (read-only, used only to fork). Some networks block the RPC host by DNS, so the host is
// resolved over DNS-over-HTTPS and called by IP with the right SNI. Adapted from the PERMAFROST server/rpc.mjs.
import https from "node:https";
import http from "node:http";
import { custom } from "viem";

const sleep = (ms) => new Promise((t) => setTimeout(t, ms));

async function lookup(host) {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: "application/dns-json" } });
    return (await r.json()).Answer?.filter((x) => x.type === 1).at(-1)?.data || null;
  } catch {
    return null;
  }
}

export function createRpc(rpcUrl) {
  const url = new URL(rpcUrl);
  let ip = null;
  let id = 0;

  async function init() {
    if (url.protocol === "https:") ip = (await lookup(url.hostname)) || ip || "104.20.46.209";
    setInterval(async () => { ip = (await lookup(url.hostname)) || ip; }, 30 * 60e3).unref();
  }

  /** Raw POST of a JSON-RPC body (string) → { status, body: Buffer } */
  function upstream(body) {
    const local = url.protocol === "http:";
    return new Promise((ok, bad) => {
      const opts = local
        ? { host: url.hostname, port: url.port || 80, path: url.pathname, method: "POST" }
        : { host: ip || url.hostname, servername: url.hostname, port: 443, path: url.pathname || "/", method: "POST" };
      const req = (local ? http : https).request(
        { ...opts, timeout: 25e3, headers: { host: url.host, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
        (res) => {
          const parts = [];
          res.on("data", (d) => parts.push(d));
          res.on("end", () => ok({ status: res.statusCode, body: Buffer.concat(parts) }));
        },
      );
      req.on("timeout", () => req.destroy(new Error("rpc timeout")));
      req.on("error", bad);
      req.end(body);
    });
  }

  async function rpc(method, params = []) {
    for (let i = 0; ; i++) {
      try {
        const r = await upstream(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }));
        if ((r.status === 429 || r.status >= 500) && i < 4) { await sleep(500 * (i + 1)); continue; }
        const j = JSON.parse(r.body.toString());
        if (j.error) {
          const e = new Error(j.error.message || "rpc error");
          e.code = j.error.code;
          e.data = j.error.data;
          throw e;
        }
        return j.result;
      } catch (e) {
        if (e.code !== undefined || i >= 4) throw e;
        await sleep(500 * (i + 1));
      }
    }
  }

  return { init, upstream, rpc, transport: custom({ request: ({ method, params }) => rpc(method, params) }) };
}

// Robinhood Chain mainnet (read-only use: eth_call, blockNumber, logs). Never used to send transactions.
const main = createRpc(process.env.MAINNET_RPC || "https://rpc.mainnet.chain.robinhood.com");
export const initRpc = main.init;
export const upstream = main.upstream;
export const rpc = main.rpc;
export const transport = main.transport;
