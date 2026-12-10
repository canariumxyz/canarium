// Byte and hex helpers plus keccak256 / sha256 (from @noble/hashes, audited, no other runtime dependency).
import { keccak_256 } from "@noble/hashes/sha3";
import { sha256 as nobleSha256 } from "@noble/hashes/sha2";

export type Hex = `0x${string}`;

export function toHex(b: Uint8Array): Hex {
  let s = "0x";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s as Hex;
}

export function fromHex(h: string): Uint8Array {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  if (s.length % 2 || /[^0-9a-fA-F]/.test(s)) throw new Error("bad hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const keccak = (b: Uint8Array): Uint8Array => keccak_256(b);
export const sha256 = (b: Uint8Array): Uint8Array => nobleSha256(b);
export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** uint256 big-endian, 32 bytes */
export function u256(v: bigint | number): Uint8Array {
  let x = BigInt(v);
  if (x < 0n || x >= 1n << 256n) throw new Error("uint256 out of range");
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(x & 0xffn); x >>= 8n; }
  return out;
}

/** big-endian unsigned integer of `bytes` length */
export function uN(v: bigint | number, bytes: number): Uint8Array {
  return u256(v).slice(32 - bytes);
}

/** address left-padded to 32 bytes (abi.encode) */
export function addr32(a: string): Uint8Array {
  const b = fromHex(a);
  if (b.length !== 20) throw new Error("bad address " + a);
  return concat(new Uint8Array(12), b);
}

export function b32(h: string | Uint8Array): Uint8Array {
  const b = typeof h === "string" ? fromHex(h) : h;
  if (b.length !== 32) throw new Error("expected 32 bytes");
  return b;
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** EIP-55 checksum address */
export function checksumAddress(a: string): Hex {
  const lower = a.toLowerCase().replace(/^0x/, "");
  const h = toHex(keccak(utf8(lower))).slice(2);
  let out = "0x";
  for (let i = 0; i < 40; i++) out += parseInt(h[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out as Hex;
}

/** Overwrite secret material in place (best effort; JS cannot guarantee no copies). */
export function wipe(...bufs: Uint8Array[]): void {
  for (const b of bufs) b.fill(0);
}
