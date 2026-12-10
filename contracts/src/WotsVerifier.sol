// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28; // copied from ONCE (pinned 0.8.28 there); body unchanged

/// @title WotsVerifier
/// @notice WOTS+ one-time signatures over keccak256: n = 32 bytes, w = 16, len1 = 64, len2 = 3 (67 chains).
/// Same chain construction as the PERMAFROST verifier, with one change for trees of keys: the chain mask also binds the
/// leaf index, so no two leaves of a tree share a mask (XMSS-style address separation). Exact spec: docs/SPEC.md.
///   digits     d[0..63]  = the 64 nibbles of the 32-byte message, high nibble first
///              csum      = sum(15 - d[i]) for i < 64           (0 ..= 960, fits in 3 nibbles)
///              d[64..66] = csum >> 8, (csum >> 4) & 15, csum & 15
///   mask(l,i,j) = keccak256(pubSeed ++ uint256(l << 16 | i << 8 | j))
///   F_lij(x)    = keccak256(pubSeed ++ (x xor mask(l, i, j)))     one step of chain i of leaf l, position j -> j + 1
///   leafHash    = keccak256(pubSeed ++ pk[0] ++ ... ++ pk[66])    where pk[i] = chain end (position 15)
library WotsVerifier {
    /// @notice Walk every chain of `sig` to its end and return the leaf hash (hash of the implied public key).
    /// A signature is valid for `msgHash` at leaf `leaf` iff this equals the leaf the Merkle path proves.
    function leafFromSig(bytes32 msgHash, bytes32[67] calldata sig, bytes32 pubSeed, uint256 leaf)
        internal
        pure
        returns (bytes32 h)
    {
        assembly ("memory-safe") {
            let buf := mload(0x40) // pubSeed ++ 67 chain ends = 68 words
            mstore(buf, pubSeed)
            let scratch := add(buf, 2176) // 2 words: pubSeed ++ value
            mstore(scratch, pubSeed)
            let base := shl(16, leaf)
            let csum := 0
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                let d
                switch lt(i, 64)
                case 1 {
                    d := and(shr(sub(252, mul(i, 4)), msgHash), 0xf)
                    csum := add(csum, sub(15, d))
                }
                default { d := and(shr(mul(sub(66, i), 4), csum), 0xf) }
                let x := calldataload(add(sig, mul(i, 32)))
                let idx := or(base, shl(8, i))
                for { let j := d } lt(j, 15) { j := add(j, 1) } {
                    mstore(add(scratch, 32), or(idx, j))
                    let m := keccak256(scratch, 64)
                    mstore(add(scratch, 32), xor(x, m))
                    x := keccak256(scratch, 64)
                }
                mstore(add(buf, mul(add(i, 1), 32)), x)
            }
            h := keccak256(buf, 2176)
        }
    }

    /// @notice The 67 base-16 digits a signature over `msgHash` reveals (for tests, tools and the site).
    function digits(bytes32 msgHash) internal pure returns (uint8[67] memory d) {
        uint256 csum;
        for (uint256 i; i < 64; ++i) {
            d[i] = uint8((uint256(msgHash) >> (252 - 4 * i)) & 0xf);
            csum += 15 - d[i];
        }
        d[64] = uint8((csum >> 8) & 0xf);
        d[65] = uint8((csum >> 4) & 0xf);
        d[66] = uint8(csum & 0xf);
    }
}

/// @notice Binary Merkle tree over 2^10 leaves, node = keccak256(left ++ right).
library MerkleTree {
    uint256 internal constant HEIGHT = 10;

    function rootFrom(bytes32 leafHash, uint256 index, bytes32[10] calldata path) internal pure returns (bytes32 node) {
        node = leafHash;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            for { let k := 0 } lt(k, 10) { k := add(k, 1) } {
                let sibling := calldataload(add(path, mul(k, 32)))
                switch and(shr(k, index), 1)
                case 0 {
                    mstore(ptr, node)
                    mstore(add(ptr, 32), sibling)
                }
                default {
                    mstore(ptr, sibling)
                    mstore(add(ptr, 32), node)
                }
                node := keccak256(ptr, 64)
            }
        }
    }
}
