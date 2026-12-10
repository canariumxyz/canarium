// The local fork of Robinhood Chain mainnet (anvil on 127.0.0.1:8690, hardfork osaka so the P-256 precompile at 0x100
// exists as it does on mainnet). Everything that writes goes through here and it refuses any URL that is not a local
// fork. Every write is journaled (data/journal.jsonl) so a re-fork at a newer mainnet block replays the same history at
// the same addresses. Pattern from ONCE scripts/lib/fork.mjs and PERMAFROST server/fork.mjs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, decodeFunctionResult, decodeErrorResult, encodeDeployData, keccak256, toHex, pad, numberToHex, stringToHex } from "viem";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DATA = path.join(ROOT, "data");
const BRAND = JSON.parse(fs.readFileSync(path.join(ROOT, "brand.json"), "utf8"));
export const PORTS = BRAND.ports;
export const FORK_URL = process.env.FORK_URL || `http://127.0.0.1:${PORTS.anvil}`;
export const MAINNET_PROXY = process.env.MAINNET_PROXY || `http://127.0.0.1:${PORTS.rpc_proxy}`;
export const JOURNAL = path.join(DATA, "journal.jsonl");
export const DEPLOY_FILE = path.join(ROOT, "config", "fork.json");
export const FORK_RUN_FILE = path.join(DATA, "fork-run.json");
export const FORK_STATE = path.join(DATA, "fork-state.json");
export const TOKENS = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "tokens.json"), "utf8"));
export const USDG = TOKENS.tokens.find((t) => t.symbol === "USDG").address;
export const NUMS = JSON.parse(fs.readFileSync(path.join(DATA, "nums.json"), "utf8"));

const art = (file, name) => JSON.parse(fs.readFileSync(path.join(ROOT, "contracts", "out", `${file}.sol`, `${name}.json`), "utf8"));
const A = {
  Lifeboat: art("Lifeboat", "Lifeboat"),
  Cover: art("Cover", "Cover"),
  Secp256k1Canary: art("Canary", "Secp256k1Canary"),
  Bn254Canary: art("Canary", "Bn254Canary"),
  P256Canary: art("Canary", "P256Canary"),
  DemoCanary: art("Canary", "DemoCanary"),
};
export const ABI = Object.fromEntries(Object.entries(A).map(([k, v]) => [k, v.abi]));
export const ALL_ERRORS = [...new Map(Object.values(ABI).flat().filter((x) => x.type === "error").map((e) => [e.name, e])).values()];
export const ERC20_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
];

// Fork-only actors: deterministic addresses with no mainnet history, driven by anvil's auto-impersonation.
export const actor = (label) => "0x" + keccak256(toHex("canarium.fork." + label)).slice(-40);
export const DEPLOYER = actor("deployer");
export const curveId = (s) => stringToHex(s, { size: 32 });

if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(FORK_URL)) throw new Error("FORK_URL must be a local anvil fork");
fs.mkdirSync(DATA, { recursive: true });

let id = 0;
export async function rpc(method, params = [], url = FORK_URL) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
  const j = await r.json();
  if (j.error) {
    const e = new Error(j.error.message || "rpc error");
    e.code = j.error.code;
    e.data = j.error.data;
    throw e;
  }
  return j.result;
}
export const now = async () => Number((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp);

// ------------------------------------------------------------------ journal
let replaying = false;
export function journal(entry) {
  if (!replaying) fs.appendFileSync(JOURNAL, JSON.stringify(entry) + "\n");
}
export const readJournal = () => (fs.existsSync(JOURNAL) ? fs.readFileSync(JOURNAL, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// ------------------------------------------------------------------ writes
export async function waitReceipt(hash) {
  for (let i = 0; i < 1200; i++) {
    const r = await rpc("eth_getTransactionReceipt", [hash]);
    if (r) return r;
    await new Promise((t) => setTimeout(t, 50));
  }
  throw new Error("no receipt for " + hash);
}

/** Send from a fork actor (auto-impersonated). Returns the receipt; throws on revert unless allowRevert. */
/** `record: false` keeps a write out of the journal (playground demo writes: a re-fork wipes them on purpose). */
export async function send(from, to, data, { value = 0n, label = "", gas = 8_000_000n, allowRevert = false, record = true } = {}) {
  const ts = await now();
  const tx = { from, to: to || undefined, data, value: numberToHex(value), gas: numberToHex(gas) };
  const hash = await rpc("eth_sendTransaction", [tx]);
  const rc = await waitReceipt(hash);
  if (record) journal({ op: "send", ts, tx, label });
  if (rc.status !== "0x1" && !allowRevert) throw new Error(`fork tx reverted: ${label || data.slice(0, 10)}`);
  return rc;
}

/** Send a transaction signed with a real private key (fork-only public keys). Raw bytes are journaled for replay. */
export async function sendSigned(account, to, data, { value = 0n, label = "", gas = 1_500_000n, allowRevert = false } = {}) {
  const ts = await now();
  const nonce = Number(await rpc("eth_getTransactionCount", [account.address, "latest"]));
  const raw = await account.signTransaction({ chainId: 4663, to, data, value, gas, nonce, type: "eip1559", maxFeePerGas: 10n ** 9n, maxPriorityFeePerGas: 0n });
  const hash = await rpc("eth_sendRawTransaction", [raw]);
  const rc = await waitReceipt(hash);
  journal({ op: "raw", ts, raw, label });
  if (rc.status !== "0x1" && !allowRevert) throw new Error(`fork tx reverted: ${label}`);
  return rc;
}

export async function call(to, abi, functionName, args = [], url = FORK_URL) {
  const data = await rpc("eth_call", [{ to, data: encodeFunctionData({ abi, functionName, args }) }, "latest"], url);
  return decodeFunctionResult({ abi, functionName, data });
}

/** eth_call expected to revert: returns the decoded custom error name, or null if it did not revert. */
export async function revertName(from, to, data) {
  try {
    await rpc("eth_call", [{ from, to, data }, "latest"]);
    return null;
  } catch (e) {
    const hex = typeof e.data === "string" ? e.data : e.data?.data;
    if (hex && hex.length >= 10) {
      try { return decodeErrorResult({ abi: ALL_ERRORS, data: hex }).errorName; } catch { return hex.slice(0, 10); }
    }
    return e.message;
  }
}

export const write = (from, to, abi, functionName, args, label, value = 0n) =>
  send(from, to, encodeFunctionData({ abi, functionName, args }), { label: label || functionName, value });

export async function fund(who, wei = 10n ** 20n) {
  await rpc("anvil_setBalance", [who, numberToHex(wei)]);
  journal({ op: "fund", ts: await now(), who, wei: wei.toString() });
}

const OZ5_ERC20_SLOT = "0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00";
const SLOT_CACHE = path.join(DATA, "token-slots.json");
const slots = fs.existsSync(SLOT_CACHE) ? JSON.parse(fs.readFileSync(SLOT_CACHE, "utf8")) : {};
async function balanceSlot(token) {
  if (slots[token] !== undefined) return slots[token];
  const probe = "0x00000000000000000000000000000000c1a99e01";
  for (const base of [OZ5_ERC20_SLOT, ...Array.from({ length: 256 }, (_, i) => pad(numberToHex(i)))]) {
    const key = keccak256("0x" + pad(probe).slice(2) + base.slice(2));
    const before = await rpc("eth_getStorageAt", [token, key, "latest"]);
    await rpc("anvil_setStorageAt", [token, key, pad(numberToHex(123456789n))]);
    const bal = await call(token, ERC20_ABI, "balanceOf", [probe]);
    await rpc("anvil_setStorageAt", [token, key, before]);
    if (bal === 123456789n) {
      slots[token] = base;
      fs.writeFileSync(SLOT_CACHE, JSON.stringify(slots, null, 1));
      return base;
    }
  }
  throw new Error("balance slot not found for " + token);
}

/** Fork faucet: write a token balance straight into storage. Fork only. */
export async function faucetToken(token, to, amount, { record = true } = {}) {
  const base = await balanceSlot(token);
  const key = keccak256("0x" + pad(to).slice(2) + base.slice(2));
  const cur = BigInt(await rpc("eth_getStorageAt", [token, key, "latest"]));
  await rpc("anvil_setStorageAt", [token, key, pad(numberToHex(cur + amount))]);
  if (record) journal({ op: "faucet", ts: await now(), token, to, amount: amount.toString() });
}

// ------------------------------------------------------------------ deploy
async function deployOne(name, args, label, { record = true, from = DEPLOYER } = {}) {
  const rc = await send(from, null, encodeDeployData({ abi: A[name].abi, bytecode: A[name].bytecode.object, args }), { label: label || `deploy ${name}`, gas: 12_000_000n, record });
  return { address: rc.contractAddress, tx: rc.transactionHash, block: Number(BigInt(rc.blockNumber)), gasUsed: Number(BigInt(rc.gasUsed)) };
}

/** The live set: Lifeboat, three NUMS canaries, Cover over them in real USDG. */
export async function deploy() {
  await fund(DEPLOYER);
  const Lifeboat = await deployOne("Lifeboat", []);
  const s = NUMS.secp256k1, b = NUMS.bn254, p = NUMS.p256;
  const canaries = {
    secp256k1: await deployOne("Secp256k1Canary", [curveId("secp256k1"), s.address, Lifeboat.address], "deploy Secp256k1Canary (NUMS)"),
    bn254: await deployOne("Bn254Canary", [curveId("bn254"), BigInt(b.x), BigInt(b.y), Lifeboat.address], "deploy Bn254Canary (NUMS)"),
    p256: await deployOne("P256Canary", [curveId("p256"), BigInt(p.x), BigInt(p.y), "0x0000000000000000000000000000000000000100", Lifeboat.address], "deploy P256Canary (NUMS)"),
  };
  const Cover = await deployOne("Cover", [USDG, Lifeboat.address, [canaries.secp256k1.address, canaries.bn254.address, canaries.p256.address]]);
  const out = {
    network: "local anvil fork of Robinhood Chain mainnet (chain 4663)", chainId: 4663, rpc: FORK_URL, deployer: DEPLOYER,
    usdg: { address: USDG, note: "the real USDG token contract of Robinhood Chain, read on the fork; balances on the fork come from a fork-only faucet" },
    p256Verifier: "0x0000000000000000000000000000000000000100",
    Lifeboat, Cover, canaries, pools: ["secp256k1", "bn254", "p256"], deployedAt: await now(),
  };
  fs.mkdirSync(path.dirname(DEPLOY_FILE), { recursive: true });
  fs.writeFileSync(DEPLOY_FILE, JSON.stringify(out, null, 2));
  return out;
}
export { deployOne };
export const deployment = () => (fs.existsSync(DEPLOY_FILE) ? JSON.parse(fs.readFileSync(DEPLOY_FILE, "utf8")) : null);
export const forkRun = () => (fs.existsSync(FORK_RUN_FILE) ? JSON.parse(fs.readFileSync(FORK_RUN_FILE, "utf8")) : null);
export const readForkState = () => (fs.existsSync(FORK_STATE) ? JSON.parse(fs.readFileSync(FORK_STATE, "utf8")) : {});
export const writeForkState = (o) => fs.writeFileSync(FORK_STATE, JSON.stringify({ ...readForkState(), ...o }, null, 2));

// ------------------------------------------------------------------ refresh (re-fork at a newer block + replay)
export async function refresh(log = () => {}) {
  const entries = readJournal();
  const block = Number(await rpc("eth_blockNumber", [], MAINNET_PROXY));
  await rpc("anvil_reset", [{ forking: { jsonRpcUrl: MAINNET_PROXY, blockNumber: block } }]);
  const wall = Math.floor(Date.now() / 1000);
  replaying = true;
  try {
    for (const e of entries) {
      if (e.ts) await rpc("anvil_setTime", [e.ts]);
      if (e.op === "fund") await rpc("anvil_setBalance", [e.who, numberToHex(BigInt(e.wei))]);
      else if (e.op === "faucet") await faucetToken(e.token, e.to, BigInt(e.amount));
      else if (e.op === "send") {
        await rpc("anvil_setNextBlockBaseFeePerGas", ["0x0"]);
        const hash = await rpc("eth_sendTransaction", [{ ...e.tx, gasPrice: undefined, maxFeePerGas: undefined, maxPriorityFeePerGas: undefined }]);
        await waitReceipt(hash);
      } else if (e.op === "raw") {
        try { await waitReceipt(await rpc("eth_sendRawTransaction", [e.raw])); } catch (err) { log(`replay raw failed: ${err.message}`); }
      }
    }
  } finally {
    replaying = false;
  }
  await rpc("anvil_setTime", [Math.max(wall, (await now()) + 1)]);
  await rpc("evm_mine", []);
  writeForkState({ forkBlock: block, refreshedAt: wall, replayed: entries.length });
  log(`refreshed fork at mainnet block ${block}, replayed ${entries.length} journal entries`);
  return { block, entries: entries.length };
}

/** data/abi.json: what the browser, the docs and the status page read. */
export function writeAbiJson() {
  fs.writeFileSync(path.join(DATA, "abi.json"), JSON.stringify({ ...ABI, erc20: ERC20_ABI }, null, 1));
}
