# Gas per action

Two measurements. Neither is a mainnet number: nothing was deployed to mainnet.

## 1. Execution gas in forge (contracts/test/Gas.t.sol)

Measured around the external call (no 21,000 base cost, no calldata cost). Source: `data/gas/forge-gas.json`.

| Action | Gas |
|---|---:|
| canary.claim p256 (0x100) | 115,951 |
| canary.claim secp256k1 (into lifeboat) | 146,444 |
| canary.commit bn254 | 50,750 |
| canary.reveal bn254 (ecMul) | 116,171 |
| canary.topUp | 36,950 |
| cover.buy | 256,102 |
| cover.claim (payout into lifeboat) | 160,559 |
| cover.deposit (first) | 166,795 |
| cover.deposit | 115,870 |
| cover.expire | 49,064 |
| cover.withdraw | 71,564 |
| lifeboat.deposit (USDG) | 93,060 |
| lifeboat.depositETH | 62,108 |
| lifeboat.evacuate (2 tokens) | 291,676 |
| lifeboat.register | 136,217 |
| lifeboat.release (WOTS+ verify) | 239,683 |

## 2. Whole transactions on the fork run (receipt gasUsed)

Local anvil fork of Robinhood Chain mainnet at block 133,279,240, hardfork osaka, real USDG token contract. Includes the 21,000 base and calldata. Source: `data/fork-run.json` (2026-12-08T18:32:13.689Z).

| # | Phase | Step | Gas |
|---:|---|---|---:|
| 1 | live | Fund the secp256k1 canary with 0.5 ETH | 25,110 |
| 2 | live | Fund the bn254 canary with 0.3 ETH | 25,088 |
| 3 | live | Fund the p256 canary with 0.2 ETH | 25,110 |
| 4 | live | Underwriter 1 approves USDG to Cover | 58,324 |
| 5 | live | Underwriter 2 approves USDG to Cover | 58,324 |
| 6 | live | Underwriter 1 deposits 25,000 USDG into the secp256k1 pool | 178,423 |
| 7 | live | Underwriter 1 deposits 10,000 USDG into the bn254 pool | 161,292 |
| 8 | live | Underwriter 2 deposits 15,000 USDG into the secp256k1 pool | 127,498 |
| 9 | live | Underwriter 2 deposits 8,000 USDG into the p256 pool | 161,324 |
| 10 | live | Buyer ada registers a lifeboat (64 WOTS+ keys, root 0x612bb65f...) | 113,358 |
| 11 | live | Buyer bo registers a lifeboat (64 WOTS+ keys, root 0xfdddcd58...) | 96,258 |
| 12 | live | Buyer cy registers a lifeboat (64 WOTS+ keys, root 0xdbc4482d...) | 96,246 |
| 13 | live | Buyer ada approves USDG to Cover | 58,324 |
| 14 | live | Buyer bo approves USDG to Cover | 58,324 |
| 15 | live | Buyer cy approves USDG to Cover | 58,324 |
| 16 | live | Buyer ada buys 5,000 USDG of secp256k1 cover for 90 days, premium 28.11 USDG | 243,216 |
| 17 | live | Buyer bo buys 3,000 USDG of bn254 cover for 180 days, premium 53.56 USDG | 226,119 |
| 18 | live | Buyer cy buys 2,000 USDG of p256 cover for 30 days, premium 5.13 USDG | 226,035 |
| 19 | demo | Deploy a DemoCanary locked to a key whose private key is public (fork run only) | 721,655 |
| 20 | demo | Deploy a separate Cover pool for the DemoCanary | 2,078,540 |
| 21 | demo | Fund the DemoCanary with 0.1 ETH | 25,110 |
| 22 | demo | Underwriter 1 approves USDG to the demo pool | 58,324 |
| 23 | demo | Underwriter 1 deposits 10,000 USDG into the demo pool | 178,423 |
| 24 | demo | Buyer ada buys 2,000 USDG of demo cover for 90 days, premium 13.41 USDG | 243,192 |
| 25 | demo | Buyer bo buys 1,500 USDG of demo cover for 180 days, premium 30.99 USDG | 191,950 |
| 26 | demo | Buyer cy buys 1,000 USDG of demo cover for 30 days, premium 4.61 USDG | 191,834 |
| 27 | death | SIMULATED BREAK: the claim verifies, the DemoCanary dies and pays its 0.1 ETH bounty to the breaker | 106,346 |
| 28 | payout | Cover #1 paid: 2,000 USDG into lifeboat #1 (ada) | 167,137 |
| 29 | payout | Cover #2 paid: 1,500 USDG into lifeboat #2 (bo) | 132,937 |
| 30 | payout | Cover #3 paid: 1,000 USDG into lifeboat #3 (cy) | 128,137 |
| 31 | payout | Lifeboat #1 (ada) releases 2,000 USDG to a new home with one-time key 0 | 252,342 |
| 32 | payout | Lifeboat #2 (bo) releases 1,500 USDG to a new home with one-time key 0 | 240,906 |
| 33 | payout | Lifeboat #3 (cy) evacuates every balance to a new home with one signature (key 0) | 231,144 |

Total gas of the fork run: 6,944,674.

Notes
- A lifeboat release carries a 67 x 32-byte WOTS+ signature plus a 6-node Merkle path (about 2.6 KB of calldata). On Robinhood Chain (an Arbitrum Orbit chain) the L1 data charge for that calldata comes on top of the L2 gas above.
- The first deposit into a pool and the first purchase write fresh storage slots, so they cost more than later ones.
