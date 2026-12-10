# Cover: how it is priced and paid (contracts/src/Cover.sol)

One pool per canary (secp256k1, BN254, P-256). Everything is in USDG (6 decimals).

## Underwriters
- `deposit(pool, amount)` mints shares: first deposit 1 share per unit, later `amount * totalShares / assets`.
- Premiums are added to the pool's `assets`, so every share earns them pro-rata. There is no fee.
- A deposit is locked for 30 days (`LOCK`); every new deposit restarts the lock for that address.
- `withdraw(pool, shares)` pays `shares * assets / totalShares`, but only out of free capacity (`assets - reserved`).
- If the canary dies, active covers are paid from the pool: underwriters carry that loss. That is the risk they are paid for.

## Buyers
- Terms: 30, 90 or 180 days. Minimum payout 1 USDG.
- The payout must fit in free capacity and is **reserved** at purchase. Invariant: `assets >= reserved` (tested in
  `test/Invariant.t.sol` over random sequences and in `test_poolCanNeverBeShortByDesign`).
- Price, with utilisation measured AFTER the purchase:

```
u       = min(1, (reserved + payout) / assets)
rateBps = 200 + 1800 * u^2            (2 % a year when idle, 20 % a year when the pool is full)
premium = ceil(payout * rateBps * termDays / (10000 * 365))
```

  Example: a pool of 100,000 USDG with nothing reserved, 50,000 payout for 90 days: u = 0.5, rate = 650 bps,
  premium = 50,000 x 0.065 x 90 / 365 = 801.37 USDG.
- `buy(pool, term, payout, lifeboatId, maxPremium)` refuses if the premium moved above `maxPremium`.

## Payout
- `claim(id)`: if the pool's canary died at a time inside `[start, end]` of the cover, the payout goes into the cover's
  lifeboat. Anyone may call it; the money can only go to that lifeboat. A cover is paid once.
- Pro-rata branch: if `assets < reserved` the payout is cut to `payout * assets / reserved`. By design this cannot happen
  (capacity is reserved before money is taken, withdrawals only take free capacity); the branch exists so a claim never
  reverts.
- `expire(id)`: after the end of a term with no death inside it, anyone can release the reserved capacity.

## Holder perk
Holders of $CANARIUM get a premium discount on cover. It is announced at launch and is OFF until then: the contract on
the fork has no discount code path.

## What is not there
No owner, no admin, no pause, no upgrade, no oracle. The only trigger is the canary contract's own `diedAt()`.
