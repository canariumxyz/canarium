// Mainnet deploy of the live set (Lifeboat, three NUMS canaries, Cover) on Robinhood Chain 4663, same constructor args
// as scripts/lib/fork.mjs deploy(). No bounty is sent: canaries start at 0 and anyone can topUp() later.
// Usage: node scripts/deploy-mainnet.mjs          -> estimate only (no tx)
//        node scripts/deploy-mainnet.mjs --send   -> deploy, writes config/mainnet.json after every contract
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, encodeDeployData, stringToHex, formatEther, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const OUT = path.join(ROOT, "config", "mainnet.json");
const P256_PRECOMPILE = "0x0000000000000000000000000000000000000100";
const SEND = process.argv.includes("--send");

const chain = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const key = fs.readFileSync(path.join(ROOT, "MAINNET-DEPLOYER.txt"), "utf8").match(/key:\s*(0x[0-9a-fA-F]{64})/)[1];
const account = privateKeyToAccount(key);
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ chain, account, transport: http(RPC) });

const art = (file, name) => JSON.parse(fs.readFileSync(path.join(ROOT, "contracts", "out", `${file}.sol`, `${name}.json`), "utf8"));
const A = { Lifeboat: art("Lifeboat", "Lifeboat"), Cover: art("Cover", "Cover"), Secp256k1Canary: art("Canary", "Secp256k1Canary"), Bn254Canary: art("Canary", "Bn254Canary"), P256Canary: art("Canary", "P256Canary") };
const NUMS = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "nums.json"), "utf8"));
const USDG = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "tokens.json"), "utf8")).tokens.find((t) => t.symbol === "USDG").address;
const curveId = (s) => stringToHex(s, { size: 32 });
const data = (name, args) => encodeDeployData({ abi: A[name].abi, bytecode: A[name].bytecode.object, args });

const out = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { network: "Robinhood Chain mainnet", chainId: 4663, rpc: RPC, deployer: account.address, usdg: USDG, p256Verifier: P256_PRECOMPILE, canaries: {} };
const save = () => fs.writeFileSync(OUT, JSON.stringify(out, null, 2));

async function deployOne(name, args, label) {
  const d = data(name, args);
  const gas = await pub.estimateGas({ account, data: d });
  if (!SEND) { console.log(`estimate ${label}: ${gas} gas`); return { address: "0x0000000000000000000000000000000000000001", gas }; }
  const hash = await wallet.sendTransaction({ data: d, gas: (gas * 12n) / 10n });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  console.log(`${label}: ${rc.contractAddress} tx ${hash} gas ${rc.gasUsed}`);
  return { address: rc.contractAddress, tx: hash, block: Number(rc.blockNumber), gasUsed: Number(rc.gasUsed) };
}

const bal = await pub.getBalance({ address: account.address });
const gasPrice = await pub.getGasPrice();
console.log(`deployer ${account.address} balance ${formatEther(bal)} ETH, gasPrice ${gasPrice} wei, mode ${SEND ? "SEND" : "estimate"}`);

const s = NUMS.secp256k1, b = NUMS.bn254, p = NUMS.p256;
out.Lifeboat ??= await deployOne("Lifeboat", [], "Lifeboat");
if (SEND) save();
const lb = out.Lifeboat.address;
out.canaries.secp256k1 ??= await deployOne("Secp256k1Canary", [curveId("secp256k1"), s.address, lb], "Secp256k1Canary (NUMS)");
if (SEND) save();
out.canaries.bn254 ??= await deployOne("Bn254Canary", [curveId("bn254"), BigInt(b.x), BigInt(b.y), lb], "Bn254Canary (NUMS)");
if (SEND) save();
out.canaries.p256 ??= await deployOne("P256Canary", [curveId("p256"), BigInt(p.x), BigInt(p.y), P256_PRECOMPILE, lb], "P256Canary (NUMS)");
if (SEND) save();
out.Cover ??= await deployOne("Cover", [USDG, lb, [out.canaries.secp256k1.address, out.canaries.bn254.address, out.canaries.p256.address]], "Cover");
if (SEND) { out.deployedAt = new Date().toISOString(); save(); console.log(`saved ${OUT}`); }
else {
  const total = [out.Lifeboat, ...Object.values(out.canaries), out.Cover].reduce((a, x) => a + x.gas, 0n);
  console.log(`total ${total} gas ~ ${formatEther(total * gasPrice)} ETH`);
}
