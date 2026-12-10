// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {World} from "./Helpers.sol";
import {Cover} from "../src/Cover.sol";
import {Lifeboat} from "../src/Lifeboat.sol";
import {Secp256k1Canary} from "../src/Canary.sol";
import {MockUSDG} from "./Helpers.sol";

/// Random sequences of deposit / buy / withdraw / expire / time / death / claim.
contract CoverHandler is Test {
    uint256 constant U = 1e6;
    Cover cover;
    MockUSDG usdg;
    Secp256k1Canary[2] cans;
    uint256[2] keys;
    uint256 boat;
    address[3] actors;
    uint256 public claims;

    constructor(Cover c, MockUSDG u, Secp256k1Canary a, Secp256k1Canary b, uint256 ka, uint256 kb, uint256 boat_) {
        cover = c;
        usdg = u;
        cans = [a, b];
        keys = [ka, kb];
        boat = boat_;
        actors = [makeAddr("h1"), makeAddr("h2"), makeAddr("h3")];
        for (uint256 i; i < 3; ++i) {
            usdg.mint(actors[i], 10_000_000 * U);
            vm.prank(actors[i]);
            usdg.approve(address(c), type(uint256).max);
        }
    }

    function deposit(uint256 who, uint256 p, uint256 amount) external {
        p %= 2;
        if (!cans[p].alive()) return;
        amount = bound(amount, 1, 500_000 * U);
        vm.prank(actors[who % 3]);
        cover.deposit(p, amount);
    }

    function buy(uint256 who, uint256 p, uint256 term, uint256 payout) external {
        p %= 2;
        uint256 free = cover.freeCapacity(p);
        if (!cans[p].alive() || free < U) return;
        payout = bound(payout, U, free);
        uint256 q = cover.quote(p, term % 3, payout);
        vm.prank(actors[who % 3]);
        cover.buy(p, term % 3, payout, boat, q);
    }

    function withdraw(uint256 who, uint256 p, uint256 frac) external {
        p %= 2;
        address a = actors[who % 3];
        (uint256 shares, uint64 unlockAt) = cover.positions(p, a);
        if (shares == 0 || block.timestamp < unlockAt) return;
        shares = bound(frac, 1, shares);
        Cover.Pool memory pl = cover.pool(p);
        if ((shares * pl.assets) / pl.totalShares > cover.freeCapacity(p)) return;
        vm.prank(a);
        cover.withdraw(p, shares);
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 60 days));
    }

    function expire(uint256 id) external {
        uint256 n = cover.policyCount();
        if (n == 0) return;
        id = bound(id, 1, n);
        Cover.Policy memory c = cover.policy(id);
        if (c.state != Cover.State.Active || block.timestamp <= c.end || cover.claimable(id)) return;
        cover.expire(id);
    }

    function die(uint256 p) external {
        p %= 2;
        if (!cans[p].alive()) return;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[p], cans[p].claimDigest(address(this)));
        cans[p].claim(abi.encodePacked(r, s, v), address(this), 0);
    }

    function claim(uint256 id) external {
        uint256 n = cover.policyCount();
        if (n == 0) return;
        id = bound(id, 1, n);
        if (!cover.claimable(id)) return;
        uint256 paid = cover.claim(id);
        assertEq(paid, cover.policy(id).payout, "paid pro-rata: pool was short");
        ++claims;
    }

    receive() external payable {}
}

contract InvariantTest is World {
    CoverHandler h;

    function setUp() public {
        setUpWorld();
        uint256 boat = boats.register(keccak256("r"), keccak256("s"));
        h = new CoverHandler(cover, usdg, canA, canB, KEY_A, KEY_B, boat);
        targetContract(address(h));
    }

    /// The pool always holds every payout it has promised.
    function invariant_poolAssetsCoverReservedPayouts() public view {
        for (uint256 p; p < 2; ++p) {
            Cover.Pool memory pl = cover.pool(p);
            assertGe(pl.assets, pl.reserved);
        }
    }

    /// The contract's USDG covers the books of both pools (premiums in, payouts out, nothing leaks).
    function invariant_tokenBalanceCoversBooks() public view {
        assertGe(usdg.balanceOf(address(cover)), cover.pool(0).assets + cover.pool(1).assets);
    }

    /// Sum of active payouts equals the reserved counter.
    function invariant_reservedEqualsActivePayouts() public view {
        uint256[2] memory sum;
        uint256 n = cover.policyCount();
        for (uint256 id = 1; id <= n; ++id) {
            Cover.Policy memory c = cover.policy(id);
            if (c.state == Cover.State.Active) sum[c.pool] += c.payout;
        }
        assertEq(cover.pool(0).reserved, sum[0]);
        assertEq(cover.pool(1).reserved, sum[1]);
    }
}
