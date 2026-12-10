// Lifeboat keys: 64 WOTS+ one-time keys under a height-6 Merkle root, and the exact digests contracts/src/Lifeboat.sol
// checks. WOTS+ itself (wots.ts, bytes.ts) is copied unchanged from ONCE; only the key derivation and tree size are ours.
//   pubSeed = keccak256("CANARIUM-PUB" ++ seed ++ uint64 chainId)
//   keySeed = keccak256("CANARIUM-KEY" ++ seed ++ uint64 chainId ++ uint32 leaf), sk[i] = keccak256(keySeed ++ uint8 i)
import { concat, keccak, toHex, fromHex, utf8, u256, uN, addr32, sha256, randomBytes, type Hex } from "./bytes.ts";
import { leafHashOf, publicKey, sign, type WotsKey } from "./wots.ts";
import { WORDLIST } from "./wordlist.ts";

export const CHAIN_ID = 4663;
export const LB_HEIGHT = 6;
export const LB_LEAVES = 64;
export const RELEASE_TAG = keccak(utf8("canarium-lifeboat-release-v1"));
export const EVACUATE_TAG = keccak(utf8("canarium-lifeboat-evacuate-v1"));

export interface Boat {
  pubSeed: Hex;
  root: Hex;
  levels: Uint8Array[][]; // levels[0] = 64 leaf hashes ... levels[6] = [root]; public data
}

export function newSeed(): Uint8Array {
  return randomBytes(32);
}

export function pubSeedOf(seed: Uint8Array, chainId = CHAIN_ID): Uint8Array {
  return keccak(concat(utf8("CANARIUM-PUB"), seed, uN(chainId, 8)));
}

export function deriveKey(seed: Uint8Array, leaf: number, chainId = CHAIN_ID): WotsKey {
  if (leaf < 0 || leaf >= LB_LEAVES) throw new Error("leaf out of range");
  const keySeed = keccak(concat(utf8("CANARIUM-KEY"), seed, uN(chainId, 8), uN(leaf, 4)));
  const sk: Uint8Array[] = [];
  for (let i = 0; i < 67; i++) sk.push(keccak(concat(keySeed, uN(i, 1))));
  keySeed.fill(0);
  return { pubSeed: pubSeedOf(seed, chainId), leaf, sk };
}

/** All 64 one-time public keys and the tree over them (about 64 x 67 x 15 = 64k keccak calls). */
export function buildBoat(seed: Uint8Array, chainId = CHAIN_ID, onLeaf?: (done: number) => void): Boat {
  const leaves: Uint8Array[] = [];
  for (let l = 0; l < LB_LEAVES; l++) {
    const key = deriveKey(seed, l, chainId);
    leaves.push(leafHashOf(key.pubSeed, publicKey(key)));
    key.sk.forEach((s) => s.fill(0));
    onLeaf?.(l + 1);
  }
  const levels = [leaves];
  for (let h = 0; h < LB_HEIGHT; h++) {
    const prev = levels[h];
    const next: Uint8Array[] = [];
    for (let i = 0; i < prev.length; i += 2) next.push(keccak(concat(prev[i], prev[i + 1])));
    levels.push(next);
  }
  return { pubSeed: toHex(pubSeedOf(seed, chainId)), root: toHex(levels[LB_HEIGHT][0]), levels };
}

export function pathOf(boat: Pick<Boat, "levels">, leaf: number): Hex[] {
  const out: Hex[] = [];
  let i = leaf;
  for (let h = 0; h < LB_HEIGHT; h++) {
    out.push(toHex(boat.levels[h][i ^ 1]));
    i >>= 1;
  }
  return out;
}

const word = (v: bigint | number) => u256(v);

/** keccak256(abi.encode(RELEASE_TAG, chainid, lifeboat, id, leaf, token, amount, to)) */
export function releaseDigest(a: { chainId?: number; lifeboat: string; id: bigint | number; leaf: number; token: string; amount: bigint; to: string }): Uint8Array {
  return keccak(concat(RELEASE_TAG, word(a.chainId ?? CHAIN_ID), addr32(a.lifeboat), word(a.id), word(a.leaf), addr32(a.token), word(a.amount), addr32(a.to)));
}

/** keccak256(abi.encode(EVACUATE_TAG, chainid, lifeboat, id, leaf, keccak256(abi.encode(tokens)), to)) */
export function evacuateDigest(a: { chainId?: number; lifeboat: string; id: bigint | number; leaf: number; tokens: string[]; to: string }): Uint8Array {
  const tokensHash = keccak(concat(word(32), word(a.tokens.length), ...a.tokens.map(addr32)));
  return keccak(concat(EVACUATE_TAG, word(a.chainId ?? CHAIN_ID), addr32(a.lifeboat), word(a.id), word(a.leaf), tokensHash, addr32(a.to)));
}

/** Sign a digest with one-time key `leaf`; returns the 67-element signature and the 6-node Merkle path. */
export function signWithBoat(seed: Uint8Array, boat: Pick<Boat, "levels">, leaf: number, digest: Uint8Array, chainId = CHAIN_ID) {
  const key = deriveKey(seed, leaf, chainId);
  const sig = sign(digest, key);
  key.sk.forEach((s) => s.fill(0));
  return { leaf, sig, path: pathOf(boat, leaf) };
}

// ------------------------------------------------------------------ 24 words (BIP-39 encoding of the 32-byte seed)
export function seedToWords(seed: Uint8Array): string[] {
  if (seed.length !== 32) throw new Error("seed must be 32 bytes");
  let bits = "";
  for (const b of seed) bits += b.toString(2).padStart(8, "0");
  bits += sha256(seed)[0].toString(2).padStart(8, "0");
  const words: string[] = [];
  for (let i = 0; i < 24; i++) words.push(WORDLIST[parseInt(bits.slice(i * 11, i * 11 + 11), 2)]);
  return words;
}

export function wordsToSeed(input: string | string[]): Uint8Array {
  const words = (Array.isArray(input) ? input : input.trim().split(/\s+/)).map((w) => w.toLowerCase());
  if (words.length !== 24) throw new Error("expected 24 words, got " + words.length);
  let bits = "";
  for (const w of words) {
    const i = WORDLIST.indexOf(w);
    if (i < 0) throw new Error(`"${w}" is not in the word list`);
    bits += i.toString(2).padStart(11, "0");
  }
  const seed = new Uint8Array(32);
  for (let i = 0; i < 32; i++) seed[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  if (parseInt(bits.slice(256), 2) !== sha256(seed)[0]) throw new Error("checksum mismatch: a word is wrong or out of order");
  return seed;
}

export { toHex, fromHex };
