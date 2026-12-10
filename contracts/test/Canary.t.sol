// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {World, BoatKeys} from "./Helpers.sol";
import {CanaryBase, Secp256k1Canary, Bn254Canary, P256Canary, DemoCanary} from "../src/Canary.sol";
import {CanaryNums} from "../src/CanaryNums.sol";
import {ILifeboat} from "../src/Interfaces.sol";

contract CanaryTest is World {
    Secp256k1Canary nums;

    function setUp() public {
        setUpWorld();
        nums = new Secp256k1Canary("secp256k1", CanaryNums.SECP256K1_ADDRESS, ILifeboat(address(boats)));
        vm.deal(address(this), 100 ether);
        (bool ok,) = address(canA).call{value: 2 ether}("");
        require(ok);
        nums.topUp{value: 1 ether}();
    }

    // ---------------------------------------------------------------- secp256k1

    function test_aliveViews() public view {
        assertTrue(canA.alive());
        assertEq(canA.bounty(), 2 ether);
        assertEq(canA.aliveSince(), block.timestamp);
        assertEq(canA.diedAt(), 0);
    }

    function test_validClaimPaysTheWholeBountyAndEmits() public {
        bytes memory sig = claimSig(canA, KEY_A, claimer);
        vm.expectEmit(true, true, false, true, address(canA));
        emit CanaryBase.CanaryDied("test-a", claimer, block.number, 2 ether, claimer, 0);
        vm.prank(claimer);
        canA.claim(sig, claimer, 0);
        assertFalse(canA.alive());
        assertEq(claimer.balance, 2 ether);
        assertEq(canA.bounty(), 0);
        assertEq(canA.claimer(), claimer);
        assertEq(canA.diedAt(), block.timestamp);
    }

    function test_claimCanPayIntoALifeboat() public {
        uint256 id = boats.register(keccak256("root"), keccak256("seed"));
        bytes memory sig = claimSig(canA, KEY_A, claimer);
        vm.prank(claimer);
        canA.claim(sig, address(0), id);
        assertEq(boats.balanceOf(id, address(0)), 2 ether);
    }

    function test_wrongKeyIsRefused() public {
        bytes memory sig = claimSig(canA, KEY_B, claimer);
        vm.prank(claimer);
        vm.expectRevert(CanaryBase.BadProof.selector);
        canA.claim(sig, claimer, 0);
    }

    function test_aSignatureCopiedByAnotherSenderIsRefused() public {
        bytes memory sig = claimSig(canA, KEY_A, claimer); // seen in the mempool
        address thief = makeAddr("thief");
        vm.prank(thief);
        vm.expectRevert(CanaryBase.BadProof.selector);
        canA.claim(sig, thief, 0);
        assertTrue(canA.alive());
    }

    function test_aSignatureForAnotherCanaryIsRefused() public {
        // same key on a second canary: the digest binds the canary address
        Secp256k1Canary twin = new Secp256k1Canary("twin", vm.addr(KEY_A), ILifeboat(address(boats)));
        bytes memory sig = claimSig(twin, KEY_A, claimer);
        vm.prank(claimer);
        vm.expectRevert(CanaryBase.BadProof.selector);
        canA.claim(sig, claimer, 0);
    }

    function test_aSignatureForAnotherChainIsRefused() public {
        bytes memory sig = claimSig(canA, KEY_A, claimer);
        vm.chainId(1);
        vm.prank(claimer);
        vm.expectRevert(CanaryBase.BadProof.selector);
        canA.claim(sig, claimer, 0);
    }

    function test_afterDeathNoSecondClaimAndNoTopUp() public {
        kill(canA, KEY_A);
        bytes memory sig = claimSig(canA, KEY_A, claimer);
        vm.prank(claimer);
        vm.expectRevert(CanaryBase.Dead.selector);
        canA.claim(sig, claimer, 0);
        vm.expectRevert(CanaryBase.Dead.selector);
        canA.topUp{value: 1}();
    }

    function test_malformedSignatureLengthsAreRefused() public {
        vm.startPrank(claimer);
        vm.expectRevert(CanaryBase.BadProof.selector);
        canA.claim(hex"", claimer, 0);
        vm.expectRevert(CanaryBase.BadProof.selector);
        canA.claim(new bytes(64), claimer, 0);
        vm.expectRevert(CanaryBase.BadProof.selector);
        canA.claim(new bytes(66), claimer, 0);
        vm.stopPrank();
    }

    function test_needsADestination() public {
        bytes memory sig = claimSig(canA, KEY_A, claimer);
        vm.prank(claimer);
        vm.expectRevert(CanaryBase.NoDestination.selector);
        canA.claim(sig, address(0), 0);
    }

    /// The live NUMS canary: random keys never verify (nobody holds the key).
    function testFuzz_randomKeysCannotKillTheNumsCanary(uint256 key) public {
        key = bound(key, 1, 115792089237316195423570985008687907852837564279074904382605163141518161494336);
        bytes memory sig = claimSig(nums, key, claimer);
        assertFalse(nums.verify(claimer, sig));
        vm.prank(claimer);
        vm.expectRevert(CanaryBase.BadProof.selector);
        nums.claim(sig, claimer, 0);
    }

    function test_numsCanaryIsLockedToTheNumsAddress() public view {
        assertEq(nums.numsAddress(), CanaryNums.SECP256K1_ADDRESS);
        assertEq(nums.bounty(), 1 ether);
    }

    function test_demoCanaryIsMarkedDemoAndDiesToItsPublicKey() public {
        uint256 known = uint256(keccak256("canarium/demo/known-key/fork-only"));
        DemoCanary d = new DemoCanary(vm.addr(known), ILifeboat(address(boats)));
        assertTrue(d.DEMO());
        assertEq(d.curveId(), bytes32("demo-secp256k1"));
        d.topUp{value: 1 ether}();
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(known, d.claimDigest(claimer));
        vm.prank(claimer);
        d.claim(abi.encodePacked(r, s, v), claimer, 0);
        assertFalse(d.alive());
    }

    // ---------------------------------------------------------------- BN254 commit-reveal

    function bnPoint(uint256 k) internal view returns (uint256 x, uint256 y) {
        (bool ok, bytes memory out) = address(0x07).staticcall(abi.encode(uint256(1), uint256(2), k));
        require(ok);
        (x, y) = abi.decode(out, (uint256, uint256));
    }

    /// A canary on a FAKE point whose discrete log we know (k = 0xC0FFEE), to prove the claim path works.
    function fakeBn() internal returns (Bn254Canary c, uint256 k) {
        k = 0xC0FFEE;
        (uint256 x, uint256 y) = bnPoint(k);
        c = new Bn254Canary("bn254-test", x, y, ILifeboat(address(boats)));
        c.topUp{value: 1 ether}();
    }

    function test_bn254CommitThenRevealAfterTheDelay() public {
        (Bn254Canary c, uint256 k) = fakeBn();
        assertTrue(c.isDiscreteLog(k));
        assertFalse(c.isDiscreteLog(k + 1));
        vm.prank(claimer);
        c.commit(c.commitmentOf(k, claimer));
        vm.warp(block.timestamp + 59);
        vm.prank(claimer);
        vm.expectRevert(Bn254Canary.TooEarly.selector);
        c.reveal(k, claimer, 0);
        vm.warp(block.timestamp + 1);
        vm.prank(claimer);
        c.reveal(k, claimer, 0);
        assertFalse(c.alive());
        assertEq(claimer.balance, 1 ether);
    }

    function test_bn254FrontRunnerWhoCopiesKFromTheRevealIsTooLate() public {
        (Bn254Canary c, uint256 k) = fakeBn();
        vm.prank(claimer);
        c.commit(c.commitmentOf(k, claimer));
        vm.warp(block.timestamp + 60);
        // the thief sees k in the mempool, but has no old commitment of its own
        address thief = makeAddr("thief");
        vm.prank(thief);
        vm.expectRevert(Bn254Canary.NotCommitted.selector);
        c.reveal(k, thief, 0);
        vm.prank(thief);
        c.commit(c.commitmentOf(k, thief));
        vm.prank(thief);
        vm.expectRevert(Bn254Canary.TooEarly.selector);
        c.reveal(k, thief, 0);
        // the honest reveal lands first
        vm.prank(claimer);
        c.reveal(k, claimer, 0);
        assertEq(c.claimer(), claimer);
    }

    function test_bn254WrongKIsRefusedEvenWhenCommitted() public {
        (Bn254Canary c, uint256 k) = fakeBn();
        vm.prank(claimer);
        c.commit(c.commitmentOf(k + 7, claimer));
        vm.warp(block.timestamp + 60);
        vm.prank(claimer);
        vm.expectRevert(CanaryBase.BadProof.selector);
        c.reveal(k + 7, claimer, 0);
    }

    function test_bn254ZeroAndOutOfRangeKAreRefused() public {
        (Bn254Canary c,) = fakeBn();
        assertFalse(c.isDiscreteLog(0));
        assertFalse(c.isDiscreteLog(type(uint256).max));
    }

    function test_bn254DoubleCommitRefused() public {
        (Bn254Canary c, uint256 k) = fakeBn();
        bytes32 h = c.commitmentOf(k, claimer);
        c.commit(h);
        vm.expectRevert(Bn254Canary.AlreadyCommitted.selector);
        c.commit(h);
    }

    function test_bn254NumsPointIsNotTheFakePoint() public {
        Bn254Canary live = new Bn254Canary("bn254", CanaryNums.BN254_X, CanaryNums.BN254_Y, ILifeboat(address(boats)));
        assertFalse(live.isDiscreteLog(0xC0FFEE));
        assertFalse(live.isDiscreteLog(1));
    }

    // ---------------------------------------------------------------- P-256 (precompile 0x100)

    function fakeP256() internal returns (P256Canary c, uint256 key) {
        key = 0x5EC12E7;
        (uint256 x, uint256 y) = vm.publicKeyP256(key);
        c = new P256Canary("p256-test", x, y, address(0x100), ILifeboat(address(boats)));
        c.topUp{value: 1 ether}();
    }

    function test_p256ClaimWithTheKnownKeyWorks() public {
        (P256Canary c, uint256 key) = fakeP256();
        (bytes32 r, bytes32 s) = vm.signP256(key, c.claimHash(claimer));
        assertTrue(c.verify(claimer, uint256(r), uint256(s)));
        vm.prank(claimer);
        c.claim(uint256(r), uint256(s), claimer, 0);
        assertFalse(c.alive());
    }

    function test_p256CopiedSignatureIsRefused() public {
        (P256Canary c, uint256 key) = fakeP256();
        (bytes32 r, bytes32 s) = vm.signP256(key, c.claimHash(claimer));
        address thief = makeAddr("thief");
        vm.prank(thief);
        vm.expectRevert(CanaryBase.BadProof.selector);
        c.claim(uint256(r), uint256(s), thief, 0);
    }

    function test_p256NumsCanaryRefusesARandomKey() public {
        P256Canary live = new P256Canary("p256", CanaryNums.P256_X, CanaryNums.P256_Y, address(0x100), ILifeboat(address(boats)));
        (bytes32 r, bytes32 s) = vm.signP256(0xBAD, live.claimHash(claimer));
        assertFalse(live.verify(claimer, uint256(r), uint256(s)));
    }
}
