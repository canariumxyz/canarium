// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {World, BoatKeys} from "./Helpers.sol";
import {Cover} from "../src/Cover.sol";

contract CoverTest is World {
    uint256 boat;

    function setUp() public {
        setUpWorld();
        boat = boats.register(keccak256("root"), keccak256("seed"));
    }

    function underwrite(address who, uint256 p, uint256 amount) internal returns (uint256 shares) {
        vm.prank(who);
        shares = cover.deposit(p, amount);
    }

    function buyCover(uint256 p, uint256 term, uint256 payout) internal returns (uint256 id, uint256 premium) {
        premium = cover.quote(p, term, payout);
        vm.prank(buyer);
        id = cover.buy(p, term, payout, boat, premium);
    }

    // ---------------------------------------------------------------- pricing

    function test_premiumFollowsTheWrittenFormula() public {
        underwrite(uw1, 0, 100_000 * U);
        // u = 50 %: rate = 200 + 1800 * 0.25 = 650 bps a year; 90 days of 50,000 USDG = 50,000 * 0.065 * 90 / 365
        assertEq(cover.rateBps(0, 50_000 * U), 650);
        assertEq(cover.quote(0, 1, 50_000 * U), (50_000 * U * 650 * 90 + 3_650_000 - 1) / 3_650_000);
        // empty pool quotes nothing (no capacity)
        vm.expectRevert(Cover.NoCapacity.selector);
        cover.quote(1, 1, 1 * U);
    }

    function test_premiumRisesWithUtilisationAndTerm() public {
        underwrite(uw1, 0, 100_000 * U);
        assertLt(cover.quote(0, 1, 10_000 * U) * 9, cover.quote(0, 1, 90_000 * U));
        assertLt(cover.quote(0, 0, 10_000 * U), cover.quote(0, 1, 10_000 * U));
        assertLt(cover.quote(0, 1, 10_000 * U), cover.quote(0, 2, 10_000 * U));
        vm.expectRevert(Cover.BadTerm.selector);
        cover.quote(0, 3, 10_000 * U);
    }

    // ---------------------------------------------------------------- buy + capacity

    function test_buyReservesCapacityAndRecordsThePolicy() public {
        underwrite(uw1, 0, 100_000 * U);
        (uint256 id, uint256 premium) = buyCover(0, 1, 40_000 * U);
        assertEq(id, 1);
        Cover.Pool memory pl = cover.pool(0);
        assertEq(pl.reserved, 40_000 * U);
        assertEq(pl.assets, 100_000 * U + premium);
        assertEq(cover.freeCapacity(0), 60_000 * U + premium);
        Cover.Policy memory c = cover.policy(id);
        assertEq(c.payout, 40_000 * U);
        assertEq(c.end - c.start, 90 days);
        assertEq(c.lifeboatId, boat);
        assertEq(uint8(c.state), uint8(Cover.State.Active));
    }

    function test_cannotBuyMoreThanFreeCapacity() public {
        underwrite(uw1, 0, 10_000 * U);
        buyCover(0, 0, 9_000 * U);
        uint256 free = cover.freeCapacity(0);
        vm.expectRevert(Cover.NoCapacity.selector);
        cover.quote(0, 0, free + 1);
        vm.prank(buyer);
        vm.expectRevert(Cover.NoCapacity.selector);
        cover.buy(0, 0, free + 1, boat, type(uint256).max);
    }

    function test_buyRefusesSlippageUnknownLifeboatAndDust() public {
        underwrite(uw1, 0, 10_000 * U);
        uint256 q = cover.quote(0, 0, 1_000 * U);
        vm.startPrank(buyer);
        vm.expectRevert(Cover.PremiumTooHigh.selector);
        cover.buy(0, 0, 1_000 * U, boat, q - 1);
        vm.expectRevert(Cover.UnknownLifeboat.selector);
        cover.buy(0, 0, 1_000 * U, 99, q);
        vm.expectRevert(Cover.TooSmall.selector);
        cover.buy(0, 0, 1, boat, q);
        vm.stopPrank();
    }

    function test_cannotBuyOrUnderwriteADeadCanary() public {
        underwrite(uw1, 0, 10_000 * U);
        kill(canA, KEY_A);
        vm.prank(buyer);
        vm.expectRevert(Cover.CanaryDead.selector);
        cover.buy(0, 0, 1_000 * U, boat, type(uint256).max);
        vm.prank(uw2);
        vm.expectRevert(Cover.CanaryDead.selector);
        cover.deposit(0, 1_000 * U);
    }

    // ---------------------------------------------------------------- death + payout

    function test_deathInsideTheTermPaysEveryActiveCoverToItsLifeboat() public {
        underwrite(uw1, 0, 100_000 * U);
        (uint256 a,) = buyCover(0, 0, 10_000 * U);
        (uint256 b,) = buyCover(0, 2, 25_000 * U);
        vm.warp(block.timestamp + 20 days);
        assertFalse(cover.claimable(a));
        kill(canA, KEY_A);
        assertTrue(cover.claimable(a) && cover.claimable(b));
        cover.claim(a);
        vm.prank(makeAddr("anyone"));
        cover.claim(b);
        assertEq(boats.balanceOf(boat, address(usdg)), 35_000 * U);
        assertEq(usdg.balanceOf(address(boats)), 35_000 * U);
        assertEq(cover.pool(0).reserved, 0);
        assertEq(cover.pool(0).paid, 35_000 * U);
    }

    function test_doubleClaimIsRefused() public {
        underwrite(uw1, 0, 100_000 * U);
        (uint256 a,) = buyCover(0, 0, 10_000 * U);
        kill(canA, KEY_A);
        cover.claim(a);
        vm.expectRevert(Cover.NotActive.selector);
        cover.claim(a);
        vm.expectRevert(Cover.NotActive.selector);
        cover.claim(999);
    }

    function test_aliveCanaryOrOtherCurveDeathPaysNothing() public {
        underwrite(uw1, 0, 100_000 * U);
        (uint256 a,) = buyCover(0, 1, 10_000 * U);
        vm.expectRevert(Cover.NotClaimable.selector);
        cover.claim(a);
        kill(canB, KEY_B); // another curve died
        vm.expectRevert(Cover.NotClaimable.selector);
        cover.claim(a);
    }

    function test_deathAfterTheTermPaysNothingAndTheCoverExpires() public {
        underwrite(uw1, 0, 100_000 * U);
        (uint256 a,) = buyCover(0, 0, 10_000 * U);
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(Cover.NotExpired.selector);
        cover.expire(a); // the last second of the term still counts
        vm.warp(block.timestamp + 1);
        kill(canA, KEY_A);
        assertFalse(cover.claimable(a));
        vm.expectRevert(Cover.NotClaimable.selector);
        cover.claim(a);
        cover.expire(a);
        assertEq(cover.pool(0).reserved, 0);
        assertEq(uint8(cover.policy(a).state), uint8(Cover.State.Expired));
    }

    function test_expiryReturnsCapacity() public {
        underwrite(uw1, 0, 10_000 * U);
        (uint256 a, uint256 premium) = buyCover(0, 0, 10_000 * U);
        assertEq(cover.freeCapacity(0), premium);
        vm.warp(block.timestamp + 31 days);
        cover.expire(a);
        assertEq(cover.freeCapacity(0), 10_000 * U + premium);
        vm.expectRevert(Cover.NotActive.selector);
        cover.expire(a);
    }

    function test_aClaimableCoverCannotBeExpiredAway() public {
        underwrite(uw1, 0, 10_000 * U);
        (uint256 a,) = buyCover(0, 0, 5_000 * U);
        vm.warp(block.timestamp + 10 days);
        kill(canA, KEY_A);
        vm.warp(block.timestamp + 60 days);
        vm.expectRevert(Cover.NotExpired.selector);
        cover.expire(a);
        cover.claim(a);
    }

    // ---------------------------------------------------------------- underwriters

    function test_underwriterLockAndFreeCapacityLimitWithdrawals() public {
        uint256 shares = underwrite(uw1, 0, 10_000 * U);
        vm.prank(uw1);
        vm.expectRevert(Cover.Locked.selector);
        cover.withdraw(0, shares);
        buyCover(0, 2, 8_000 * U);
        vm.warp(block.timestamp + 30 days);
        vm.prank(uw1);
        vm.expectRevert(Cover.NoCapacity.selector);
        cover.withdraw(0, shares); // 8,000 is promised to a buyer
        vm.prank(uw1);
        uint256 out = cover.withdraw(0, shares / 10);
        assertGt(out, 1_000 * U); // includes its share of the premium
    }

    function test_premiumsAreSharedProRata() public {
        underwrite(uw1, 0, 30_000 * U);
        underwrite(uw2, 0, 10_000 * U);
        (uint256 a, uint256 premium) = buyCover(0, 0, 20_000 * U);
        vm.warp(block.timestamp + 31 days);
        cover.expire(a);
        assertApproxEqAbs(cover.valueOf(0, uw1), 30_000 * U + (premium * 3) / 4, 1);
        assertApproxEqAbs(cover.valueOf(0, uw2), 10_000 * U + premium / 4, 1);
        (uint256 s1,) = cover.positions(0, uw1);
        (uint256 s2,) = cover.positions(0, uw2);
        vm.prank(uw1);
        uint256 o1 = cover.withdraw(0, s1);
        vm.prank(uw2);
        uint256 o2 = cover.withdraw(0, s2);
        assertApproxEqAbs(o1 + o2, 40_000 * U + premium, 1);
        assertLe(o1 + o2, 40_000 * U + premium); // rounding never pays out more than the pool has
    }

    function test_lateDepositorDoesNotTakeEarlierPremiums() public {
        underwrite(uw1, 0, 10_000 * U);
        (, uint256 premium) = buyCover(0, 0, 5_000 * U);
        underwrite(uw2, 0, 10_000 * U);
        assertApproxEqAbs(cover.valueOf(0, uw2), 10_000 * U, 1);
        assertApproxEqAbs(cover.valueOf(0, uw1), 10_000 * U + premium, 1);
    }

    function test_underwritersBearTheLossAfterADeath() public {
        uint256 shares = underwrite(uw1, 0, 10_000 * U);
        (uint256 a, uint256 premium) = buyCover(0, 0, 6_000 * U);
        kill(canA, KEY_A);
        cover.claim(a);
        vm.warp(block.timestamp + 30 days);
        vm.prank(uw1);
        uint256 out = cover.withdraw(0, shares);
        assertEq(out, 4_000 * U + premium);
    }

    /// "Pool pays pro-rata if short" cannot happen: every payout was reserved out of assets at purchase and withdrawals
    /// only take free capacity. Walk a full life and check assets >= reserved after every step.
    function test_poolCanNeverBeShortByDesign() public {
        underwrite(uw1, 0, 50_000 * U);
        _check();
        uint256 n;
        while (cover.freeCapacity(0) >= 2_000 * U) {
            buyCover(0, n % 3, 2_000 * U);
            _check();
            ++n;
        }
        vm.warp(block.timestamp + 30 days);
        (uint256 s,) = cover.positions(0, uw1);
        vm.prank(uw1);
        vm.expectRevert(Cover.NoCapacity.selector);
        cover.withdraw(0, s);
        kill(canA, KEY_A);
        for (uint256 id = 1; id <= n; ++id) {
            cover.claim(id);
            assertEq(cover.policy(id).payout, 2_000 * U); // paid in full, never pro-rata
            _check();
        }
        assertEq(cover.pool(0).paid, n * 2_000 * U);
    }

    function _check() internal view {
        Cover.Pool memory pl = cover.pool(0);
        assertGe(pl.assets, pl.reserved);
        assertGe(usdg.balanceOf(address(cover)), pl.assets + cover.pool(1).assets);
    }
}
