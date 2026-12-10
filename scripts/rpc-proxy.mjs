// Local JSON-RPC proxy to Robinhood Chain mainnet for tools that cannot pin an IP (anvil --fork-url, cast).
// Read-only use; transactions are refused. node scripts/rpc-proxy.mjs [port=8691]
import http from "node:http";
import { initRpc, upstream } from "./lib/rpc.mjs";

export async function startMainnetProxy(port = 8691) {
  await initRpc();
  const server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const d of req) parts.push(d);
    const body = Buffer.concat(parts).toString();
    if (/eth_sendRawTransaction|eth_sendTransaction/.test(body)) {
      res.writeHead(403, { "content-type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "mainnet proxy is read-only" } }));
    }
    try {
      const r = await upstream(body);
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(r.body);
    } catch (e) {
      res.writeHead(502);
      res.end(String(e.message));
    }
  });
  await new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  return server;
}

if (process.argv[1]?.endsWith("rpc-proxy.mjs")) {
  const port = +(process.argv[2] || 8691);
  await startMainnetProxy(port);
  console.log(`mainnet rpc proxy (read-only) on http://127.0.0.1:${port}`);
}
