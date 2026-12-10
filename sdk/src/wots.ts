// WOTS+ over keccak256, n = 32, w = 16, 67 chains, with leaf-separated masks. Byte-for-byte the scheme in
// docs/SPEC.md and contracts/src/WotsVerifier.sol.
import { concat, keccak, toHex, fromHex, type Hex } from "./bytes.ts";

export const N = 32;
export const W = 16;
export const LEN1 = 64;
export const LEN2 = 3;
export const LEN = 67;
export const LEAVES = 1024;
export const HEIGHT = 10;

export interface WotsKey {
  pubSeed: Uint8Array; // 32 bytes, public
  leaf: number; // index in the tree, 0 .. 1023 (goes into every mask)
  sk: Uint8Array[]; // 67 x 32 bytes, secret
}

/** The 67 base-16 digits: 64 message nibbles (high first) + 3 checksum nibbles. */
export function digits(msgHash: Uint8Array): number[] {
  if (msgHash.length !== 32) throw new Error("message hash must be 32 bytes");
  const d: number[] = [];
  let csum = 0;
  for (let i = 0; i < 32; i++) d.push(msgHash[i] >> 4, msgHash[i] & 15);
  for (let i = 0; i < LEN1; i++) csum += 15 - d[i];
  d.push((csum >> 8) & 15, (csum >> 4) & 15, csum & 15);
  return d;
}

/**
 * Walk chain i of leaf `leaf` from position `from` to `to` (to <= 15).
 * mask = keccak256(pubSeed ++ uint256(leaf << 16 | i << 8 | j)); next = keccak256(pubSeed ++ (x xor mask)).
 */
export function chain(x: Uint8Array, leaf: number, i: number, from: number, to: number, pubSeed: Uint8Array): Uint8Array {
  const mbuf = new Uint8Array(64);
  const fbuf = new Uint8Array(64);
  mbuf.set(pubSeed, 0);
  fbuf.set(pubSeed, 0);
  let cur = x;
  const base = (leaf << 16) | (i << 8);
  for (let j = from; j < to; j++) {
    const idx = base | j;
    mbuf[60] = (idx >> 24) & 255; // leaf is 10 bits wide: bits 24-25 of the index land in byte 60
    mbuf[61] = (idx >> 16) & 255;
    mbuf[62] = (idx >> 8) & 255;
    mbuf[63] = idx & 255;
    const m = keccak(mbuf);
    for (let k = 0; k < 32; k++) fbuf[32 + k] = cur[k] ^ m[k];
    cur = keccak(fbuf);
  }
  return cur;
}

export function publicKey(key: WotsKey): Uint8Array[] {
  return key.sk.map((s, i) => chain(s, key.leaf, i, 0, 15, key.pubSeed));
}

/** Leaf hash = keccak256(pubSeed ++ pk[0] ++ ... ++ pk[66]). */
export function leafHashOf(pubSeed: Uint8Array, pk: Uint8Array[]): Uint8Array {
  if (pk.length !== LEN) throw new Error("public key must have 67 elements");
  return keccak(concat(pubSeed, ...pk));
}

export type Progress = (chainIndex: number, digit: number) => void;

/** Sign a 32-byte digest. `onChain` fires after each of the 67 chains (for progress UIs). */
export function sign(msgHash: Uint8Array, key: WotsKey, onChain?: Progress): Hex[] {
  const d = digits(msgHash);
  return key.sk.map((s, i) => {
    const v = toHex(chain(s, key.leaf, i, 0, d[i], key.pubSeed));
    onChain?.(i, d[i]);
    return v;
  });
}

/** Recompute the leaf hash a signature implies. Valid iff the Merkle path proves it under the account root. */
export function leafFromSig(msgHash: Uint8Array, sig: (Hex | Uint8Array)[], pubSeed: Uint8Array, leaf: number): Uint8Array {
  if (sig.length !== LEN) throw new Error("signature must have 67 elements");
  const d = digits(msgHash);
  const ends = sig.map((s, i) => chain(typeof s === "string" ? fromHex(s) : s, leaf, i, d[i], 15, pubSeed));
  return leafHashOf(pubSeed, ends);
}
