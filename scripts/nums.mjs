// Nothing-up-my-sleeve canary points, by "try-and-increment" hash-to-curve from a public seed string.
//   for counter = 0, 1, 2, ...:  x = keccak256(utf8(seed) ++ uint32be(counter)) mod p
//   if x^3 + a*x + b is a square mod p: y = the EVEN square root, stop.
// The point is (x, y). Nobody chose it and nobody knows k with k*G = (x, y); finding k IS breaking the curve.
// secp256k1 also gets the Ethereum address of the point (keccak256(x ++ y), last 20 bytes): a signature that recovers
// to it can only come from someone who solved that discrete log.
//   node scripts/nums.mjs            prints the three points (and writes data/nums.json)
//   node scripts/nums.mjs --check    also checks contracts/src/CanaryNums.sol holds the same constants
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { keccak_256 } from "@noble/hashes/sha3";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CURVES = {
  secp256k1: {
    p: 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn,
    a: 0n,
    b: 7n,
  },
  bn254: {
    p: 21888242871839275222246405745257275088696311157297823662689037894645226208583n,
    a: 0n,
    b: 3n,
  },
  p256: {
    p: 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn,
    a: 0xffffffff00000001000000000000000000000000fffffffffffffffffffffffcn,
    b: 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn,
  },
};
export const SEEDS = { secp256k1: "canarium/secp256k1/v1", bn254: "canarium/bn254/v1", p256: "canarium/p256/v1" };

const modpow = (b, e, m) => {
  let r = 1n;
  b %= m;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
};
const hex32 = (n) => "0x" + n.toString(16).padStart(64, "0");
const bytesToBig = (b) => BigInt("0x" + Buffer.from(b).toString("hex"));

/** All three primes are 3 mod 4, so sqrt(r) = r^((p+1)/4) when r is a square. */
export function numsPoint(curveId, seed = SEEDS[curveId]) {
  const { p, a, b } = CURVES[curveId];
  if (p % 4n !== 3n) throw new Error("sqrt shortcut needs p = 3 mod 4");
  const s = Buffer.from(seed, "utf8");
  for (let counter = 0; counter < 1000; counter++) {
    const buf = Buffer.alloc(s.length + 4);
    s.copy(buf);
    buf.writeUInt32BE(counter, s.length);
    const x = bytesToBig(keccak_256(buf)) % p;
    const rhs = (((x * x) % p) * x + a * x + b) % p;
    let y = modpow(rhs, (p + 1n) / 4n, p);
    if ((y * y) % p !== rhs) continue;
    if (y & 1n) y = p - y;
    return { curve: curveId, seed, counter, x, y };
  }
  throw new Error("no point in 1000 tries");
}

export function ethAddress(x, y) {
  const h = keccak_256(Buffer.from(hex32(x).slice(2) + hex32(y).slice(2), "hex"));
  return "0x" + Buffer.from(h.slice(12)).toString("hex");
}

export function allPoints() {
  const out = {};
  for (const id of Object.keys(SEEDS)) {
    const pt = numsPoint(id);
    out[id] = { seed: pt.seed, counter: pt.counter, x: hex32(pt.x), y: hex32(pt.y) };
  }
  out.secp256k1.address = ethAddress(BigInt(out.secp256k1.x), BigInt(out.secp256k1.y));
  return out;
}

/** Read the constants out of CanaryNums.sol and compare. Returns a list of mismatches (empty = equal). */
export function checkSol(points) {
  const src = fs.readFileSync(path.join(ROOT, "contracts", "src", "CanaryNums.sol"), "utf8");
  const get = (name) => (src.match(new RegExp(`${name}\\s*=\\s*(0x[0-9a-fA-F]+|\\d+)`)) || [])[1];
  const want = {
    SECP256K1_X: points.secp256k1.x, SECP256K1_Y: points.secp256k1.y, SECP256K1_ADDRESS: points.secp256k1.address,
    SECP256K1_COUNTER: points.secp256k1.counter,
    BN254_X: points.bn254.x, BN254_Y: points.bn254.y, BN254_COUNTER: points.bn254.counter,
    P256_X: points.p256.x, P256_Y: points.p256.y, P256_COUNTER: points.p256.counter,
  };
  const bad = [];
  for (const [k, v] of Object.entries(want)) {
    const got = get(k);
    if (got === undefined || BigInt(got) !== BigInt(v)) bad.push(`${k}: sol ${got} != script ${v}`);
  }
  return bad;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pts = allPoints();
  for (const [id, pt] of Object.entries(pts)) {
    console.log(`${id}  seed "${pt.seed}"  counter ${pt.counter}`);
    console.log(`  x ${pt.x}`);
    console.log(`  y ${pt.y}`);
    if (pt.address) console.log(`  address ${pt.address}`);
  }
  fs.mkdirSync(path.join(ROOT, "data"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "data", "nums.json"), JSON.stringify(pts, null, 2));
  if (process.argv.includes("--check")) {
    const bad = checkSol(pts);
    if (bad.length) { console.error("MISMATCH\n" + bad.join("\n")); process.exit(1); }
    console.log("CanaryNums.sol constants match the script output");
  }
}
