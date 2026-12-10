// forge ffi bridge (tests only): prints ABI-encoded hex so Solidity can check the SDK against the contract.
//   node sdk/bin/ffi.mjs boat <seedHex>                                 -> abi.encode(bytes32 root, bytes32 pubSeed)
//   node sdk/bin/ffi.mjs release <seedHex> <lifeboat> <id> <leaf> <token> <amount> <to> <chainId>
//                                                                       -> abi.encode(bytes32[67] sig, bytes32[6] path)
import * as S from "../src/index.ts";
const [cmd, seedHex, ...rest] = process.argv.slice(2);
const seed = S.fromHex(seedHex);
const strip = (h) => h.slice(2);
if (cmd === "boat") {
  const b = S.buildBoat(seed, 31337);
  process.stdout.write("0x" + strip(b.root) + strip(b.pubSeed));
} else if (cmd === "release") {
  const [lifeboat, id, leaf, token, amount, to, chainId] = rest;
  const cid = Number(chainId);
  const b = S.buildBoat(seed, cid);
  const digest = S.releaseDigest({ chainId: cid, lifeboat, id: BigInt(id), leaf: Number(leaf), token, amount: BigInt(amount), to });
  const { sig, path } = S.signWithBoat(seed, b, Number(leaf), digest, cid);
  process.stdout.write("0x" + sig.map(strip).join("") + path.map(strip).join(""));
} else {
  process.exit(2);
}
