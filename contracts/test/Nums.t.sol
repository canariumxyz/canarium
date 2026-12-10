// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {CanaryNums} from "../src/CanaryNums.sol";

/// The canary points are reproducible by anyone: recompute try-and-increment ON CHAIN (modexp precompile for the square
/// root) and compare with the constants, and compare the constants with the output of scripts/nums.mjs (data/nums.json).
contract NumsTest is Test {
    uint256 constant SECP_P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f;
    uint256 constant BN_P = 21888242871839275222246405745257275088696311157297823662689037894645226208583;
    uint256 constant P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff;
    uint256 constant P256_A = 0xffffffff00000001000000000000000000000000fffffffffffffffffffffffc;
    uint256 constant P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b;

    function modexp(uint256 b, uint256 e, uint256 m) internal view returns (uint256 r) {
        (bool ok, bytes memory out) = address(0x05).staticcall(abi.encodePacked(uint256(32), uint256(32), uint256(32), b, e, m));
        require(ok, "modexp");
        r = abi.decode(out, (uint256));
    }

    /// try-and-increment: x = keccak256(seed ++ uint32be(counter)) mod p until x^3 + ax + b is a square; even root.
    function hashToCurve(string memory seed, uint256 p, uint256 a, uint256 b) internal view returns (uint256 counter, uint256 x, uint256 y) {
        for (counter = 0; counter < 1000; ++counter) {
            x = uint256(keccak256(abi.encodePacked(seed, uint32(counter)))) % p;
            uint256 rhs = addmod(addmod(mulmod(mulmod(x, x, p), x, p), mulmod(a, x, p), p), b, p);
            y = modexp(rhs, (p + 1) / 4, p);
            if (mulmod(y, y, p) != rhs) continue;
            if (y & 1 == 1) y = p - y;
            return (counter, x, y);
        }
        revert("no point");
    }

    function test_secp256k1PointIsReproducedOnChain() public view {
        (uint256 c, uint256 x, uint256 y) = hashToCurve(CanaryNums.SECP256K1_SEED, SECP_P, 0, 7);
        assertEq(c, CanaryNums.SECP256K1_COUNTER);
        assertEq(x, CanaryNums.SECP256K1_X);
        assertEq(y, CanaryNums.SECP256K1_Y);
        assertEq(address(uint160(uint256(keccak256(abi.encodePacked(x, y))))), CanaryNums.SECP256K1_ADDRESS);
    }

    function test_bn254PointIsReproducedOnChainAndIsOnTheCurve() public view {
        (uint256 c, uint256 x, uint256 y) = hashToCurve(CanaryNums.BN254_SEED, BN_P, 0, 3);
        assertEq(c, CanaryNums.BN254_COUNTER);
        assertEq(x, CanaryNums.BN254_X);
        assertEq(y, CanaryNums.BN254_Y);
        // the ecAdd precompile rejects points that are not on the curve: P + P must succeed
        (bool ok,) = address(0x06).staticcall(abi.encode(x, y, x, y));
        assertTrue(ok);
    }

    function test_p256PointIsReproducedOnChain() public view {
        (uint256 c, uint256 x, uint256 y) = hashToCurve(CanaryNums.P256_SEED, P256_P, P256_A, P256_B);
        assertEq(c, CanaryNums.P256_COUNTER);
        assertEq(x, CanaryNums.P256_X);
        assertEq(y, CanaryNums.P256_Y);
    }

    /// data/nums.json is written by `node scripts/nums.mjs`; the constants must equal it.
    function test_constantsEqualTheScriptOutput() public view {
        string memory j = vm.readFile("../data/nums.json");
        assertEq(vm.parseJsonUint(j, ".secp256k1.x"), CanaryNums.SECP256K1_X);
        assertEq(vm.parseJsonUint(j, ".secp256k1.y"), CanaryNums.SECP256K1_Y);
        assertEq(vm.parseJsonAddress(j, ".secp256k1.address"), CanaryNums.SECP256K1_ADDRESS);
        assertEq(vm.parseJsonUint(j, ".bn254.x"), CanaryNums.BN254_X);
        assertEq(vm.parseJsonUint(j, ".bn254.y"), CanaryNums.BN254_Y);
        assertEq(vm.parseJsonUint(j, ".p256.x"), CanaryNums.P256_X);
        assertEq(vm.parseJsonUint(j, ".p256.y"), CanaryNums.P256_Y);
        assertEq(vm.parseJsonString(j, ".secp256k1.seed"), CanaryNums.SECP256K1_SEED);
        assertEq(vm.parseJsonString(j, ".bn254.seed"), CanaryNums.BN254_SEED);
        assertEq(vm.parseJsonString(j, ".p256.seed"), CanaryNums.P256_SEED);
    }

    /// A different seed gives a different point: the seed string really is the only input.
    function test_seedChangesThePoint() public view {
        (, uint256 x,) = hashToCurve("canarium/secp256k1/v2", SECP_P, 0, 7);
        assertTrue(x != CanaryNums.SECP256K1_X);
    }
}
