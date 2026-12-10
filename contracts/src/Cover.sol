// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20, ICanary, ILifeboat, SafeTransfer} from "./Interfaces.sol";

/// @title Cover
/// @notice Cover against a curve break, priced and paid in USDG, one pool per canary.
///  - Underwriters deposit USDG into a curve's pool and get shares. Premiums are added to the pool, so they are earned
///    pro-rata by share. A deposit is locked for LOCK; after that only the FREE part (assets - reserved) can leave.
///  - A buyer picks a curve, a term (30 / 90 / 180 days) and a payout. The payout must fit in free capacity and is
///    RESERVED at once, so the pool always holds every payout it has promised (invariant: assets >= reserved).
///  - If that curve's canary dies inside the term, anyone can call claim(id): the payout goes into the buyer's lifeboat.
///  - When a term ends without a death in it, expire(id) returns the reserved capacity to the pool.
/// Premium (written out in docs/COVER.md): utilisation u = (reserved + payout) / assets after the purchase,
///   annual rate = BASE_BPS + SLOPE_BPS * u^2, premium = payout * rate * termDays / 365.
/// No owner, no admin, no fee, no upgrade.
contract Cover {
    using SafeTransfer for IERC20;

    uint256 public constant BASE_BPS = 200; // 2 % a year at zero utilisation
    uint256 public constant SLOPE_BPS = 1800; // + 18 % a year at full utilisation
    uint256 public constant LOCK = 30 days;
    uint256 public constant MIN_PAYOUT = 1e6; // 1 USDG
    uint256 internal constant WAD = 1e18;

    enum State {
        None,
        Active,
        Paid,
        Expired
    }

    struct Pool {
        ICanary canary;
        uint256 assets; // USDG the pool owns: deposits + premiums - withdrawals - payouts
        uint256 reserved; // sum of payouts of active covers
        uint256 totalShares;
        uint256 premiums; // lifetime premiums earned (display)
        uint256 paid; // lifetime payouts
    }

    struct Policy {
        uint8 pool;
        uint8 term;
        State state;
        uint64 start;
        uint64 end;
        uint128 payout;
        uint128 premium;
        uint256 lifeboatId;
        address buyer;
    }

    struct Position {
        uint256 shares;
        uint64 unlockAt;
    }

    IERC20 public immutable usdg;
    ILifeboat public immutable lifeboat;
    Pool[] internal pools;
    Policy[] internal policies; // id = index + 1
    mapping(uint256 => mapping(address => Position)) public positions;
    uint256 private locked = 1;

    event Deposited(uint256 indexed pool, address indexed who, uint256 amount, uint256 shares, uint256 unlockAt);
    event Withdrawn(uint256 indexed pool, address indexed who, uint256 amount, uint256 shares);
    event Bought(uint256 indexed id, uint256 indexed pool, address indexed buyer, uint256 payout, uint256 premium, uint256 start, uint256 end, uint256 lifeboatId);
    event Claimed(uint256 indexed id, uint256 indexed pool, uint256 paid, uint256 lifeboatId);
    event Expired(uint256 indexed id, uint256 indexed pool);

    error BadPool();
    error BadTerm();
    error CanaryDead();
    error NoCapacity();
    error TooSmall();
    error PremiumTooHigh();
    error Locked();
    error NotActive();
    error NotClaimable();
    error NotExpired();
    error UnknownLifeboat();
    error Reentrancy();
    error ZeroAmount();

    modifier nonReentrant() {
        if (locked != 1) revert Reentrancy();
        locked = 2;
        _;
        locked = 1;
    }

    constructor(IERC20 usdg_, ILifeboat lifeboat_, ICanary[] memory canaries) {
        usdg = usdg_;
        lifeboat = lifeboat_;
        for (uint256 i; i < canaries.length; ++i) pools.push(Pool(canaries[i], 0, 0, 0, 0, 0));
        usdg_.safeApprove(address(lifeboat_), type(uint256).max);
    }

    // ------------------------------------------------------------------ views

    function termDays(uint256 term) public pure returns (uint256) {
        if (term == 0) return 30;
        if (term == 1) return 90;
        if (term == 2) return 180;
        revert BadTerm();
    }

    function poolCount() external view returns (uint256) {
        return pools.length;
    }

    function pool(uint256 id) external view returns (Pool memory) {
        if (id >= pools.length) revert BadPool();
        return pools[id];
    }

    function policyCount() external view returns (uint256) {
        return policies.length;
    }

    function policy(uint256 id) external view returns (Policy memory) {
        return policies[id - 1];
    }

    function freeCapacity(uint256 p) public view returns (uint256) {
        Pool storage pl = pools[p];
        return pl.assets > pl.reserved ? pl.assets - pl.reserved : 0;
    }

    /// @notice Annual rate in bps after adding `payout` to the reserved amount.
    function rateBps(uint256 p, uint256 payout) public view returns (uint256) {
        Pool storage pl = pools[p];
        if (pl.assets == 0) return BASE_BPS + SLOPE_BPS;
        uint256 u = ((pl.reserved + payout) * WAD) / pl.assets;
        if (u > WAD) u = WAD;
        return BASE_BPS + (SLOPE_BPS * u * u) / (WAD * WAD);
    }

    function quote(uint256 p, uint256 term, uint256 payout) public view returns (uint256 premium) {
        if (p >= pools.length) revert BadPool();
        uint256 d = termDays(term);
        if (payout > freeCapacity(p)) revert NoCapacity();
        // rounded up: the pool never under-charges by a unit
        premium = (payout * rateBps(p, payout) * d + 10_000 * 365 - 1) / (10_000 * 365);
    }

    /// @notice USDG value of `who`'s shares in pool `p`.
    function valueOf(uint256 p, address who) external view returns (uint256) {
        Pool storage pl = pools[p];
        return pl.totalShares == 0 ? 0 : (positions[p][who].shares * pl.assets) / pl.totalShares;
    }

    // ------------------------------------------------------------------ underwriters

    function deposit(uint256 p, uint256 amount) external nonReentrant returns (uint256 shares) {
        if (p >= pools.length) revert BadPool();
        if (amount == 0) revert ZeroAmount();
        Pool storage pl = pools[p];
        if (!pl.canary.alive()) revert CanaryDead();
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        shares = pl.totalShares == 0 ? amount : (amount * pl.totalShares) / pl.assets;
        if (shares == 0) revert TooSmall();
        pl.totalShares += shares;
        pl.assets += amount;
        Position storage pos = positions[p][msg.sender];
        pos.shares += shares;
        pos.unlockAt = uint64(block.timestamp + LOCK);
        emit Deposited(p, msg.sender, amount, shares, pos.unlockAt);
    }

    /// @notice Burn `shares` for their USDG value. Only after the lock, and only out of free capacity.
    function withdraw(uint256 p, uint256 shares) external nonReentrant returns (uint256 amount) {
        if (p >= pools.length) revert BadPool();
        Position storage pos = positions[p][msg.sender];
        if (shares == 0 || shares > pos.shares) revert ZeroAmount();
        if (block.timestamp < pos.unlockAt) revert Locked();
        Pool storage pl = pools[p];
        amount = (shares * pl.assets) / pl.totalShares;
        if (amount > freeCapacity(p)) revert NoCapacity();
        pos.shares -= shares;
        pl.totalShares -= shares;
        pl.assets -= amount;
        usdg.safeTransfer(msg.sender, amount);
        emit Withdrawn(p, msg.sender, amount, shares);
    }

    // ------------------------------------------------------------------ buyers

    function buy(uint256 p, uint256 term, uint256 payout, uint256 lifeboatId, uint256 maxPremium)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (p >= pools.length) revert BadPool();
        Pool storage pl = pools[p];
        if (!pl.canary.alive()) revert CanaryDead();
        if (payout < MIN_PAYOUT) revert TooSmall();
        if (!lifeboat.exists(lifeboatId)) revert UnknownLifeboat();
        uint256 premium = quote(p, term, payout);
        if (premium > maxPremium) revert PremiumTooHigh();
        usdg.safeTransferFrom(msg.sender, address(this), premium);
        pl.assets += premium;
        pl.premiums += premium;
        pl.reserved += payout;
        uint64 start = uint64(block.timestamp);
        uint64 end = uint64(block.timestamp + termDays(term) * 1 days);
        policies.push(Policy(uint8(p), uint8(term), State.Active, start, end, uint128(payout), uint128(premium), lifeboatId, msg.sender));
        id = policies.length;
        emit Bought(id, p, msg.sender, payout, premium, start, end, lifeboatId);
    }

    function claimable(uint256 id) public view returns (bool) {
        Policy storage c = policies[id - 1];
        if (c.state != State.Active) return false;
        uint64 died = pools[c.pool].canary.diedAt();
        return died != 0 && died >= c.start && died <= c.end;
    }

    /// @notice Pay a cover whose canary died inside its term. Anyone may call; the money only goes to the cover's lifeboat.
    function claim(uint256 id) external nonReentrant returns (uint256 paid) {
        if (id == 0 || id > policies.length) revert NotActive();
        Policy storage c = policies[id - 1];
        if (c.state != State.Active) revert NotActive();
        if (!claimable(id)) revert NotClaimable();
        Pool storage pl = pools[c.pool];
        paid = c.payout;
        // Cannot happen while assets >= reserved (tested as an invariant); kept so a shortfall pays pro-rata, never reverts.
        if (pl.assets < pl.reserved) paid = (paid * pl.assets) / pl.reserved;
        c.state = State.Paid;
        pl.reserved -= c.payout;
        pl.assets -= paid;
        pl.paid += paid;
        lifeboat.deposit(c.lifeboatId, address(usdg), paid);
        emit Claimed(id, c.pool, paid, c.lifeboatId);
    }

    /// @notice Release the capacity of a cover whose term ended with no death inside it. Anyone may call.
    function expire(uint256 id) external {
        if (id == 0 || id > policies.length) revert NotActive();
        Policy storage c = policies[id - 1];
        if (c.state != State.Active) revert NotActive();
        if (block.timestamp <= c.end || claimable(id)) revert NotExpired();
        c.state = State.Expired;
        pools[c.pool].reserved -= c.payout;
        emit Expired(id, c.pool);
    }
}
