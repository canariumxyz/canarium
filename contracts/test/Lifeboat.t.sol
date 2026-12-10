// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {World, BoatKeys} from "./Helpers.sol";
import {Lifeboat} from "../src/Lifeboat.sol";
import {WotsVerifier} from "../src/WotsVerifier.sol";

/// Calls the library with calldata arguments (WotsVerifier takes calldata).
contract WotsHarness {
    function leaf(bytes32 h, bytes32[67] calldata sig, bytes32 ps, uint256 l) external pure returns (bytes32) {
        return WotsVerifier.leafFromSig(h, sig, ps, l);
    }
}

contract LifeboatTest is World {
    bytes32 constant SEED = keccak256("lifeboat test seed");
    BoatKeys.Tree t;
    uint256 id;
    address dest = makeAddr("pq-destination");

    function setUp() public {
        setUpWorld();
        t = BoatKeys.build(SEED, BoatKeys.range(4));
        id = boats.register(t.root, t.pubSeed);
        usdg.mint(address(this), 1_000 * U);
        usdg.approve(address(boats), type(uint256).max);
        boats.deposit(id, address(usdg), 500 * U);
        vm.deal(address(this), 10 ether);
        boats.depositETH{value: 2 ether}(id);
    }

    function releaseSig(uint256 leaf, address token, uint256 amount, address to) internal view returns (bytes32[67] memory) {
        return BoatKeys.sign(SEED, leaf, boats.releaseDigest(id, leaf, token, amount, to));
    }

    function test_wotsSignAndVerifyRoundTrip() public {
        WotsHarness h = new WotsHarness();
        bytes32 m = keccak256("message");
        bytes32[67] memory sig = BoatKeys.sign(SEED, 2, m);
        assertEq(h.leaf(m, sig, t.pubSeed, 2), BoatKeys.leafHash(SEED, 2));
    }

    function test_releaseWithAOneTimeSignature() public {
        bytes32[67] memory sig = releaseSig(0, address(usdg), 200 * U, dest);
        vm.prank(makeAddr("any relayer")); // anyone may submit; the signature fixes token, amount and destination
        boats.release(id, address(usdg), 200 * U, dest, 0, sig, BoatKeys.path(t, 0));
        assertEq(usdg.balanceOf(dest), 200 * U);
        assertEq(boats.balanceOf(id, address(usdg)), 300 * U);
        assertTrue(boats.leafUsed(id, 0));
    }

    function test_aKeyCannotSignTwice() public {
        bytes32[67] memory sig = releaseSig(0, address(usdg), 100 * U, dest);
        boats.release(id, address(usdg), 100 * U, dest, 0, sig, BoatKeys.path(t, 0));
        vm.expectRevert(Lifeboat.LeafUsed.selector);
        boats.release(id, address(usdg), 100 * U, dest, 0, sig, BoatKeys.path(t, 0));
        // a fresh, valid signature with the same leaf is also refused
        bytes32[67] memory sig2 = releaseSig(0, address(usdg), 50 * U, dest);
        vm.expectRevert(Lifeboat.LeafUsed.selector);
        boats.release(id, address(usdg), 50 * U, dest, 0, sig2, BoatKeys.path(t, 0));
    }

    function test_signatureBindsDestinationAmountTokenAndBoat() public {
        bytes32[67] memory sig = releaseSig(1, address(usdg), 100 * U, dest);
        bytes32[6] memory p = BoatKeys.path(t, 1);
        address thief = makeAddr("thief");
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 100 * U, thief, 1, sig, p);
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 101 * U, dest, 1, sig, p);
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(0), 100 * U, dest, 1, sig, p);
        uint256 other = boats.register(t.root, t.pubSeed); // same key material, different boat id
        usdg.mint(address(this), 100 * U);
        boats.deposit(other, address(usdg), 100 * U);
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(other, address(usdg), 100 * U, dest, 1, sig, p);
        vm.chainId(1);
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 100 * U, dest, 1, sig, p);
    }

    function test_anotherLeafsSignatureAndBadLeafIndexAreRefused() public {
        bytes32[67] memory sig = releaseSig(1, address(usdg), 100 * U, dest);
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 100 * U, dest, 2, sig, BoatKeys.path(t, 2));
        vm.expectRevert(Lifeboat.LeafOutOfRange.selector);
        boats.release(id, address(usdg), 100 * U, dest, 64, sig, BoatKeys.path(t, 1));
    }

    function test_theRegistrantHasNoPower() public {
        // the ECDSA address that registered the boat cannot move anything without a WOTS signature
        bytes32[67] memory junk;
        bytes32[6] memory p = BoatKeys.path(t, 0);
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 1, address(this), 0, junk, p);
    }

    function test_cannotReleaseMoreThanTheBalance() public {
        bytes32[67] memory sig = releaseSig(0, address(usdg), 501 * U, dest);
        vm.expectRevert(Lifeboat.Insufficient.selector);
        boats.release(id, address(usdg), 501 * U, dest, 0, sig, BoatKeys.path(t, 0));
        assertFalse(boats.leafUsed(id, 0)); // a reverted release does not burn the key
    }

    function test_evacuateMovesEveryListedBalanceInOneSignature() public {
        address[] memory tokens = new address[](2);
        tokens[0] = address(usdg);
        tokens[1] = address(0);
        bytes32[67] memory sig = BoatKeys.sign(SEED, 3, boats.evacuateDigest(id, 3, tokens, dest));
        boats.evacuate(id, tokens, dest, 3, sig, BoatKeys.path(t, 3));
        assertEq(usdg.balanceOf(dest), 500 * U);
        assertEq(dest.balance, 2 ether);
        assertEq(boats.balanceOf(id, address(usdg)), 0);
        assertEq(boats.balanceOf(id, address(0)), 0);
        // the token list is signed: dropping or reordering a token breaks the signature
        address[] memory one = new address[](1);
        one[0] = address(usdg);
        bytes32[67] memory sig2 = BoatKeys.sign(SEED, 2, boats.evacuateDigest(id, 2, tokens, dest));
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.evacuate(id, one, dest, 2, sig2, BoatKeys.path(t, 2));
    }

    function test_registerAndDepositGuards() public {
        vm.expectRevert(Lifeboat.BadRoot.selector);
        boats.register(bytes32(0), t.pubSeed);
        vm.expectRevert(Lifeboat.UnknownLifeboat.selector);
        boats.deposit(77, address(usdg), 1);
        vm.expectRevert(Lifeboat.ZeroAmount.selector);
        boats.deposit(id, address(usdg), 0);
        vm.expectRevert(Lifeboat.UnknownLifeboat.selector);
        boats.depositETH{value: 1}(77);
    }

    function test_allSixtyFourKeysWorkOnce() public {
        BoatKeys.Tree memory full = BoatKeys.build(SEED, BoatKeys.range(64));
        uint256 b = boats.register(full.root, full.pubSeed);
        usdg.mint(address(this), 64 * U);
        boats.deposit(b, address(usdg), 64 * U);
        for (uint256 l; l < 64; ++l) {
            bytes32[67] memory sig = BoatKeys.sign(SEED, l, boats.releaseDigest(b, l, address(usdg), U, dest));
            boats.release(b, address(usdg), U, dest, l, sig, BoatKeys.path(full, l));
        }
        assertEq(usdg.balanceOf(dest), 64 * U);
    }

    // ---------------------------------------------------------------- bit-flip fuzz

    function testFuzz_flipAnyBitOfTheSignatureIsRejected(uint256 elem, uint256 bit) public {
        elem = bound(elem, 0, 66);
        bit = bound(bit, 0, 255);
        bytes32[67] memory sig = releaseSig(0, address(usdg), 10 * U, dest);
        sig[elem] = sig[elem] ^ bytes32(uint256(1) << bit);
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 10 * U, dest, 0, sig, BoatKeys.path(t, 0));
    }

    function testFuzz_flipAnyBitOfThePathIsRejected(uint256 level, uint256 bit) public {
        level = bound(level, 0, 5);
        bit = bound(bit, 0, 255);
        bytes32[67] memory sig = releaseSig(0, address(usdg), 10 * U, dest);
        bytes32[6] memory p = BoatKeys.path(t, 0);
        p[level] = p[level] ^ bytes32(uint256(1) << bit);
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 10 * U, dest, 0, sig, p);
    }

    function testFuzz_flipAnyBitOfTheAmountIsRejected(uint256 bit) public {
        bit = bound(bit, 0, 255);
        uint256 amount = 10 * U;
        bytes32[67] memory sig = releaseSig(0, address(usdg), amount, dest);
        uint256 bad = amount ^ (uint256(1) << bit);
        vm.expectRevert(Lifeboat.BadSignature.selector); // the signature is checked before the balance
        boats.release(id, address(usdg), bad, dest, 0, sig, BoatKeys.path(t, 0));
    }

    function testFuzz_flipAnyBitOfTheDestinationIsRejected(uint256 bit) public {
        bit = bound(bit, 0, 159);
        bytes32[67] memory sig = releaseSig(0, address(usdg), 10 * U, dest);
        address bad = address(uint160(dest) ^ uint160(uint256(1) << bit));
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 10 * U, bad, 0, sig, BoatKeys.path(t, 0));
    }

    /// Raising one digit of a signature (walking a chain forward) breaks the checksum chains: rejected.
    function test_checksumAttackFails() public {
        bytes32 m = boats.releaseDigest(id, 0, address(usdg), 10 * U, dest);
        bytes32[67] memory sig = BoatKeys.sign(SEED, 0, m);
        uint8[67] memory d = BoatKeys.digits(m);
        uint256 i;
        while (d[i] == 15) ++i;
        sig[i] = BoatKeys.chain(sig[i], 0, i, d[i], d[i] + 1, t.pubSeed); // forger can only go forward
        vm.expectRevert(Lifeboat.BadSignature.selector);
        boats.release(id, address(usdg), 10 * U, dest, 0, sig, BoatKeys.path(t, 0));
    }
}
