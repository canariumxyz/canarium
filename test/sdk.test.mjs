// SDK unit tests (node --test): lifeboat keys, words, signatures, and the digests against the live contract on the fork.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../sdk/src/index.ts";

const seed = S.fromHex("0x" + "11".repeat(32));

test("24 words round-trip, and one wrong word is caught", () => {
  const w = S.seedToWords(seed);
  assert.equal(w.length, 24);
  assert.deepEqual(S.wordsToSeed(w), seed);
  const bad = [...w];
  bad[5] = bad[5] === "abandon" ? "ability" : "abandon";
  assert.throws(() => S.wordsToSeed(bad), /checksum|not in the word list/);
});

test("a boat has 64 leaves and a root; same seed, same root; other chain, other root", () => {
  const a = S.buildBoat(seed), b = S.buildBoat(seed), c = S.buildBoat(seed, 1);
  assert.equal(a.levels[0].length, 64);
  assert.equal(a.root, b.root);
  assert.notEqual(a.root, c.root);
});

test("a signature walks back to its leaf and the path proves the root; a flipped bit does not", () => {
  const boat = S.buildBoat(seed);
  const digest = S.keccak(S.utf8("message"));
  const { sig, path } = S.signWithBoat(seed, boat, 9, digest);
  const leaf = S.leafFromSig(digest, sig, S.fromHex(boat.pubSeed), 9);
  let node = leaf;
  for (let h = 0; h < 6; h++) node = (9 >> h) & 1 ? S.keccak(S.concat(S.fromHex(path[h]), node)) : S.keccak(S.concat(node, S.fromHex(path[h])));
  assert.equal(S.toHex(node), boat.root);
  const bad = [...sig];
  bad[3] = "0x" + (BigInt(bad[3]) ^ 1n).toString(16).padStart(64, "0");
  assert.notEqual(S.toHex(S.leafFromSig(digest, bad, S.fromHex(boat.pubSeed), 9)), S.toHex(leaf));
});

test("releaseDigest and evacuateDigest equal the contract's own (fork, skipped if the site is down)", async (t) => {
  let d;
  try { d = (await (await fetch("http://127.0.0.1:5460/api/abi")).json()).data; } catch { return t.skip("site not running"); }
  const { createPublicClient, http } = await import("viem");
  const pub = createPublicClient({ transport: http("http://127.0.0.1:5460/rpc") });
  const to = "0x000000000000000000000000000000000000dEaD";
  const want = await pub.readContract({ address: d.contracts.Lifeboat, abi: d.abi.Lifeboat, functionName: "releaseDigest", args: [7n, 3n, d.contracts.USDG, 123456n, to] });
  assert.equal(S.toHex(S.releaseDigest({ lifeboat: d.contracts.Lifeboat, id: 7n, leaf: 3, token: d.contracts.USDG, amount: 123456n, to })), want);
  const tokens = [d.contracts.USDG, "0x0000000000000000000000000000000000000000"];
  const want2 = await pub.readContract({ address: d.contracts.Lifeboat, abi: d.abi.Lifeboat, functionName: "evacuateDigest", args: [7n, 3n, tokens, to] });
  assert.equal(S.toHex(S.evacuateDigest({ lifeboat: d.contracts.Lifeboat, id: 7n, leaf: 3, tokens, to })), want2);
});
