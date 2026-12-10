// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Lifeboat} from "../src/Lifeboat.sol";
import {Cover} from "../src/Cover.sol";
import {ICanary, ILifeboat, IERC20} from "../src/Interfaces.sol";
import {Secp256k1Canary} from "../src/Canary.sol";

/// Reference lifeboat key (WOTS+ x 64 leaves) written plainly in Solidity for tests. Mirrors sdk/src/lifeboat.ts:
///   pubSeed = keccak256("CANARIUM-PUB" ++ seed ++ uint64 chainId)
///   keySeed = keccak256("CANARIUM-KEY" ++ seed ++ uint64 chainId ++ uint32 leaf), sk[i] = keccak256(keySeed ++ uint8 i)
library BoatKeys {
    struct Tree {
        bytes32 seed;
        bytes32 pubSeed;
        bytes32 root;
        bytes32[] nodes; // 127 nodes: 64 leaves first, root last
    }

    function pubSeedOf(bytes32 seed) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("CANARIUM-PUB", seed, uint64(block.chainid)));
    }

    function sk(bytes32 seed, uint256 leaf, uint256 i) internal view returns (bytes32) {
        bytes32 keySeed = keccak256(abi.encodePacked("CANARIUM-KEY", seed, uint64(block.chainid), uint32(leaf)));
        return keccak256(abi.encodePacked(keySeed, uint8(i)));
    }

    function chain(bytes32 x, uint256 leaf, uint256 i, uint256 from, uint256 to, bytes32 pubSeed) internal pure returns (bytes32) {
        for (uint256 j = from; j < to; ++j) {
            bytes32 m = keccak256(abi.encode(pubSeed, (leaf << 16) | (i << 8) | j));
            x = keccak256(abi.encode(pubSeed, x ^ m));
        }
        return x;
    }

    function digits(bytes32 h) internal pure returns (uint8[67] memory d) {
        uint256 csum;
        for (uint256 i; i < 64; ++i) {
            d[i] = uint8((uint256(h) >> (252 - 4 * i)) & 0xf);
            csum += 15 - d[i];
        }
        d[64] = uint8((csum >> 8) & 0xf);
        d[65] = uint8((csum >> 4) & 0xf);
        d[66] = uint8(csum & 0xf);
    }

    function leafHash(bytes32 seed, uint256 leaf) internal view returns (bytes32) {
        bytes32 ps = pubSeedOf(seed);
        bytes32[67] memory pk;
        for (uint256 i; i < 67; ++i) pk[i] = chain(sk(seed, leaf, i), leaf, i, 0, 15, ps);
        return keccak256(abi.encodePacked(ps, pk));
    }

    function sign(bytes32 seed, uint256 leaf, bytes32 msgHash) internal view returns (bytes32[67] memory sig) {
        bytes32 ps = pubSeedOf(seed);
        uint8[67] memory d = digits(msgHash);
        for (uint256 i; i < 67; ++i) sig[i] = chain(sk(seed, leaf, i), leaf, i, 0, d[i], ps);
    }

    function levelStart(uint256 h) internal pure returns (uint256) {
        return 128 - (128 >> h);
    }

    /// Real keys at the leaves in `real`, filler hashes elsewhere (the contract only checks leaf -> root).
    function build(bytes32 seed, uint256[] memory real) internal view returns (Tree memory t) {
        t.seed = seed;
        t.pubSeed = pubSeedOf(seed);
        t.nodes = new bytes32[](127);
        for (uint256 l; l < 64; ++l) t.nodes[l] = keccak256(abi.encode("filler", seed, l));
        for (uint256 r; r < real.length; ++r) t.nodes[real[r]] = leafHash(seed, real[r]);
        for (uint256 h; h < 6; ++h) {
            uint256 s = levelStart(h);
            uint256 n = 64 >> h;
            uint256 up = levelStart(h + 1);
            for (uint256 i; i < n; i += 2) t.nodes[up + i / 2] = keccak256(abi.encodePacked(t.nodes[s + i], t.nodes[s + i + 1]));
        }
        t.root = t.nodes[126];
    }

    function path(Tree memory t, uint256 leaf) internal pure returns (bytes32[6] memory p) {
        uint256 i = leaf;
        for (uint256 h; h < 6; ++h) {
            p[h] = t.nodes[levelStart(h) + (i ^ 1)];
            i >>= 1;
        }
    }

    function range(uint256 n) internal pure returns (uint256[] memory r) {
        r = new uint256[](n);
        for (uint256 i; i < n; ++i) r[i] = i;
    }
}

/// USDG stand-in for unit tests (6 decimals). The fork run uses the real USDG token of Robinhood Chain.
contract MockUSDG {
    string public constant symbol = "USDG";
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[f][msg.sender];
        if (al != type(uint256).max) allowance[f][msg.sender] = al - a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

/// Shared world: a lifeboat registry, USDG, two canaries with KNOWN test keys (so tests can kill them), one cover contract.
abstract contract World is Test {
    uint256 internal constant U = 1e6;
    uint256 internal constant KEY_A = 0xA11CE;
    uint256 internal constant KEY_B = 0xB0B;

    Lifeboat internal boats;
    MockUSDG internal usdg;
    Secp256k1Canary internal canA;
    Secp256k1Canary internal canB;
    Cover internal cover;

    address internal uw1 = makeAddr("underwriter-1");
    address internal uw2 = makeAddr("underwriter-2");
    address internal buyer = makeAddr("buyer");
    address internal claimer = makeAddr("claimer");

    function setUpWorld() internal {
        vm.warp(1_765_000_000);
        boats = new Lifeboat();
        usdg = new MockUSDG();
        canA = new Secp256k1Canary("test-a", vm.addr(KEY_A), ILifeboat(address(boats)));
        canB = new Secp256k1Canary("test-b", vm.addr(KEY_B), ILifeboat(address(boats)));
        ICanary[] memory cs = new ICanary[](2);
        cs[0] = ICanary(address(canA));
        cs[1] = ICanary(address(canB));
        cover = new Cover(IERC20(address(usdg)), ILifeboat(address(boats)), cs);
        address[3] memory who = [uw1, uw2, buyer];
        for (uint256 i; i < 3; ++i) {
            usdg.mint(who[i], 1_000_000 * U);
            vm.prank(who[i]);
            usdg.approve(address(cover), type(uint256).max);
        }
    }

    function claimSig(Secp256k1Canary c, uint256 key, address who) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, c.claimDigest(who));
        return abi.encodePacked(r, s, v);
    }

    function kill(Secp256k1Canary c, uint256 key) internal {
        bytes memory sig = claimSig(c, key, claimer);
        vm.prank(claimer);
        c.claim(sig, claimer, 0);
    }
}

