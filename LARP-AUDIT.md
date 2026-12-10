# LARP audit: every claim on the site, where it is, the evidence, the status

Network for everything below: **local anvil fork of Robinhood Chain mainnet (chain 4663) on 127.0.0.1:8590, hardfork
osaka**, forked first at mainnet block 133,279,235. Nothing was deployed to mainnet and no real transaction was sent.
Fork transaction hashes are local and not on any explorer. The server re-forks every 6 to 9 minutes (the public RPC
prunes old state) and replays `data/journal.jsonl`, so addresses stay the same; replayed tx hashes can change.
Test outputs: `docs/test-output-forge.txt` (62 forge tests), `docs/test-output-npm.txt` (4 SDK tests),
`data/outsider.json` (119 browser checks). Live contracts (fork): Cover `0x11b4...4338`, Lifeboat `0xfb4a...59cc`,
canaries secp256k1 `0xd743...72fa`, BN254 `0x228e...f11c`, P-256 `0xb818...b4ab` (full addresses: `config/fork.json`, /status).

Status: **OK** = true now with evidence. **FORK** = true on the fork, labelled fork on the site. **DEMO** = the simulated
death, labelled. **LAUNCH** = stated on the site as starting at launch. **OPEN** = not proven yet, labelled as such.

| Claim | Where | Evidence | Status |
|---|---|---|---|
| Live bounty total (1.00 ETH) and per-curve bounties (0.50 / 0.30 / 0.20 ETH) | Home hero card 1, hero nodes, board, /canaries | `GET /api/live` reads `bounty()` of each canary with eth_call each 4 s; funded in fork run steps 1-3 (`data/fork-run.json`) | FORK |
| "Alive for ..." / alive since | Hero card 2, board, /canaries | `aliveSince()` and `alive()` read live; set at deploy | FORK |
| "cover from X USDG for 1,000 USDG, 90 days" | Hero card 2 | `Cover.quote(pool, 1, 1000e6)` eth_call in `server/live.mjs` | FORK |
| 3 / 3 alive, fork block number | Hero HUD, board caption | `alive()` x3 and `eth_getBlockByNumber` on the fork | FORK |
| A canary can only be claimed by breaking its curve; "Math decides, not us" | Hero right column, statement, FAQ | `contracts/src/Canary.sol`: no owner, no withdraw; claim checks ecrecover / ecMul / P-256 precompile only. Tests `test_wrongKeyIsRefused`, `testFuzz_randomKeysCannotKillTheNumsCanary`, `test_bn254WrongKIsRefusedEvenWhenCommitted`, `test_p256NumsCanaryRefusesARandomKey` | OK |
| The canary key came out of a hash; nobody holds it | Statement sub line, /canaries, /docs#nums | `scripts/nums.mjs` try-and-increment from public seeds; `contracts/test/Nums.t.sol` recomputes all 3 points on chain (modexp) and checks the constants and `data/nums.json`; counters all 0 | OK |
| Copied claims fail (sender is signed; BN254 commit-reveal 60 s) | /canaries, /docs#canary, /security | `test_aSignatureCopiedByAnotherSenderIsRefused`, `test_p256CopiedSignatureIsRefused`, `test_bn254FrontRunnerWhoCopiesKFromTheRevealIsTooLate`; fork run refusal "A copier replays the breaker's claim signature" -> `BadProof` | OK |
| P-256 canary works because the chain has the P-256 verify precompile at 0x100 | /canaries, /docs#canary | Probe at mainnet block 133,272,850 (LOG.md A1): valid signature -> `...01`, flipped -> empty; anvil `--hardfork osaka` answers the same (LOG.md A2); `test_p256ClaimWithTheKnownKeyWorks` | OK |
| Cover price: 2 % + 18 % x u^2 a year, terms 30/90/180, ceil | Home cover section, calculator, /docs#cover, docs/COVER.md | `Cover.sol` constants `BASE_BPS = 200`, `SLOPE_BPS = 1800`; `test_premiumFollowsTheWrittenFormula` (650 bps at u = 0.5) | OK |
| Calculator premium "same formula as Cover.sol" | Home calculator | `web-src/js/home.js rateBps` mirrors the contract in floating point (no ceil to 1e-6); /app shows the on-chain `quote()` before buying | OK (display rounding only) |
| Utilisation dots and capacity bars per pool | Home chart | `pool(i)` assets / reserved from `/api/live` | FORK |
| A payout is reserved when you buy; the pool cannot be short | FAQ, /docs#cover, /security | `invariant_poolAssetsCoverReservedPayouts`, `invariant_reservedEqualsActivePayouts`, `invariant_tokenBalanceCoversBooks` (64 runs x 32 depth), `test_poolCanNeverBeShortByDesign`, `test_cannotBuyMoreThanFreeCapacity` | OK |
| Cover pays into the lifeboat when the canary dies inside the term; double claim refused | Hero claims, trio card (a), FAQ, /docs | `test_deathInsideTheTermPaysEveryActiveCoverToItsLifeboat`, `test_doubleClaimIsRefused`, `test_deathAfterTheTermPaysNothingAndTheCoverExpires`; fork run steps 28-30 and refusal "Cover #1 claimed a second time" -> `NotActive` | OK |
| Underwriters earn premiums pro-rata; 30-day lock; only free capacity withdraws | Home cover section, /app 02, /docs | `test_premiumsAreSharedProRata`, `test_lateDepositorDoesNotTakeEarlierPremiums`, `test_underwriterLockAndFreeCapacityLimitWithdrawals`; outsider "early withdraw is refused (Locked)"; fork run refusal -> `Locked` | OK |
| Lifeboat: 67 hash chains per key, 64 keys per boat; only a one-time hash signature moves it | Trio card (c), lifeboat section, FAQ, /docs#lifeboat | `WotsVerifier.sol` (ONCE, unchanged body: 67 chains, w = 16), `Lifeboat.sol` `LEAVES = 64`, `HEIGHT = 6`; `test_releaseWithAOneTimeSignature`, `test_allSixtyFourKeysWorkOnce`, `test_theRegistrantHasNoPower` | OK |
| A key signs once; a redirected signature fails | Lifeboat section, chain drawing caption, /app 04, /security | `test_aKeyCannotSignTwice`, `test_signatureBindsDestinationAmountTokenAndBoat`, bit-flip fuzz (signature, path, amount, destination: 256 runs each), `test_checksumAttackFails`; fork run refusals `LeafUsed`, `BadSignature`; outsider "replaying the used key is refused (LeafUsed)" | OK |
| SDK keys and signatures verify in the contract | /app, /docs | `contracts/test/CrossSdk.t.sol` (ffi to `sdk/bin/ffi.mjs`: SDK root == Solidity root, SDK signature releases on chain); `test/sdk.test.mjs` digests == contract `releaseDigest` / `evacuateDigest` on the fork | OK |
| Chain drawing = one real signature over the fork run's death tx | Home lifeboat section | `home.js chains()`: digits of keccak256 of the death tx hash `0xf8cda1ea...6d5c`, checksum chains coloured | OK |
| "Make a test key in this tab": 64 keys, nothing sent | Home lifeboat section | `sdk/src/lifeboat.ts buildBoat` runs in the page; the handler (`home.js keygen`) has no fetch: the only request is the SDK script chunk itself; the timing printed is measured; the seed is zeroed after use | OK |
| Simulate a break: walk of the fork run, tx by tx | Trio card (b) | `GET /api/fork-run` = `data/fork-run.json`: 33 txs, 7 refusals, DemoCanary `0x879b...524b`, death tx `0xf8cd...6d5c` (gas 106,346), homes received 2,000 / 1,500 / 1,000 USDG; labelled "fork run (simulated death)" | DEMO |
| Fork run numbers (33 txs, 7 refused, death gas 106,346, 4,500 USDG into lifeboats) | Home proof card 3, /status | `data/fork-run.json`, `docs/gas.md` | DEMO |
| 62 / 62 tests pass | Home proof card 2, /docs, /security | `docs/test-output-forge.txt` ("62 tests passed, 0 failed"); /security table generated from that file at build | OK |
| NUMS terminal output | Home proof card 1 | Copied from a real run of `node scripts/nums.mjs --check` (counter 0 x3, address `0x775e...61c1`, "match") | OK |
| No owner, no admin key, no upgrade path, no oracle | Home proof card 4, /docs, FAQ | Source: no `owner`, `onlyOwner`, `selfdestruct`, `delegatecall`, proxy or oracle in `contracts/src/*.sol` | OK |
| No external audit yet | Proof card 4, footer, /security, /docs#limits | True; stated, not hidden | OK |
| Real USDG contract on the fork; balances from a fork-only faucet | /app banner, FAQ, /status | `config/tokens.json` USDG `0x5fc5...d168` (has code on mainnet, LOG.md A1); `scripts/lib/fork.mjs faucetToken` writes storage on the fork only | FORK |
| Timeline: NIST FIPS 203/204/205 (13 Aug 2024) | Rush rail | nist.gov announcement (linked) | OK |
| Timeline: NIST IR 8547 draft, ECDSA deprecated after 2030, disallowed after 2035 (12 Nov 2024) | Rush rail | csrc.nist.gov/pubs/ir/8547/ipd (linked) | OK |
| Timeline: Google Willow, 105 qubits (9 Dec 2024) | Rush rail | blog.google (linked) | OK |
| Timeline: Gidney May 2025, RSA-2048 under a million noisy qubits, about 20x fewer than 2019 | Rush rail | arXiv 2505.15917 (linked) | OK |
| Dec 2026: AI labs claim a crack in elliptic curves; BTC reportedly lost about $200B in a day | Rush rail ("reported", "source link pending") | From the brief's narrative. Web search was not permitted in the build run, so no source link was verified. The site says "reported" and "source link pending" | **OPEN**: add the source links before launch |
| Dec 2026: EF researchers say BN254 should no longer be treated as secure; Ethereum PQ devnets | Rush rail ("reported", "source link pending") | Same as above | **OPEN**: add the source links before launch |
| "From launch, tax buys the bounty bigger" | Holders | Token not deployed. Mechanism today: `topUp()` accepts ETH from anyone (`canary.topUp` gas 36,950 in `docs/gas.md`) | LAUNCH |
| Holder discount on premiums, off until launch | Holders, /docs, /security | Not in `Cover.sol`; site says off until launch; admin flag `holderPerk` only changes the label | LAUNCH |
| CA / Buy | Nav | Admin config (`/api/config`); "CA at launch", Buy inert until the admin sets a URL and turns it on | LAUNCH |
| Lifeboat registration uses ECDSA; after a break an attacker can register boats but not touch yours | /security | `Lifeboat.register` stores root only; `test_theRegistrantHasNoPower` | OK |
| Gas per action | docs/gas.md (linked from report) | `contracts/test/Gas.t.sol` -> `data/gas/forge-gas.json`; fork receipts | OK |

## FIX 3 claims (hero line, scroll story, playground, Ask Canarium), 9 Dec 2026

| Claim | Where | Evidence | Status |
|---|---|---|---|
| "Canarium puts a bounty on the math that guards your wallet. Only a real break can claim it." | Hero line | Canary contracts only pay a proof that verifies against a NUMS key (`Canary.sol`, forge tests in `docs/test-output-forge.txt`); options + reasoning in `docs/copy-options.md` | OK (bounties are fork balances, labelled on the bounty card) |
| "Elliptic curves protect almost every wallet" / secp256k1 for Bitcoin, Ethereum, Robinhood Chain accounts, P-256 for passkeys, BN254 for ZK provers | Story step 1 | `brand.json` curves (used_by); standard public facts about those curves | OK |
| "A NIST draft retires these signatures by 2035" | Story step 2 | NIST IR 8547 initial public draft: quantum-vulnerable signatures deprecated after 2030, disallowed after 2035 (same source as the rush rail) | OK (draft, said as draft) |
| News dates drifting past (Aug 2024 to Dec 2026) | Story step 2 | Same rows as the rush rail; the two Dec 2026 items say "reported" | OK / **OPEN** for the two Dec 2026 links (unchanged from V1) |
| "successful canary claims 0", "attempts so far: N" | Story step 2 chip, playground tab a | `GET /api/play/stats` counts from `data/playground-stats.json` (every playground claim, written by the server; counts only); `alive()` of the 3 canaries in `/api/live` | FORK |
| "live bounty, fork" | Story step 3 chip | `bounty()` of the 3 canaries via `/api/live` | FORK |
| "fork run, simulated death: 4,500 USDG paid into 3 lifeboats" (counter runs with the scroll) | Story step 4 chip | `data/fork-run.json` demoPool.paidUsdg = 4500, 3 cover claim txs in phase "payout" | DEMO (labelled "fork run, simulated death") |
| "Cover pays automatically" | Story step 4 | `Cover.claim(id)` is callable by anyone once the canary died inside the term and pays only into the cover's lifeboat (`Cover.sol`; fork run step "calledBy: a third party") | OK (wording from `brand.json` products.cover) |
| "a hash key a quantum computer cannot forge" | Story step 5 | WOTS+ one-time signatures, hash-based (`WotsVerifier.sol`, `sdk/src/wots.ts`); same claim as `brand.json` one_liner; reuse refused (`LeafUsed`) | OK (security of hash-based signatures against quantum attacks is the standard assumption; no audit yet, stated on /security) |
| "lifeboats on the fork: N" | Story step 5 chip | `Lifeboat.count()` via `/api/live` (includes playground boats until the next re-fork) | FORK |
| "Each tab sends real transactions to the local fork through a demo account that only exists there", "fork demo, no real funds" | Playground header | `server/play.mjs`: demo account `0x6bdc...d585` = `actor("playground-demo")`, anvil auto-impersonation, fork faucet balances, writes not journaled (`record: false`); every tab prints the tx hash + gas from the fork receipt | FORK |
| Tab a: the claim is refused by the real canary contract (`BadProof`) | Playground tab a | `tools/f3/play-smoke.mjs` PASS (secp256k1 + P-256), outsider "play a" PASS; the tx is mined on the fork as a revert with its gas | FORK |
| Tab b: 64 one-time keys x 67 chains built in the browser; only the root is sent; first signature moves 1 USDG; second use refused (`LeafUsed`) | Playground tab b | SDK `buildBoat` / `signWithBoat` in the page; `POST /api/play/lifeboat` gets root + pubSeed only; smoke + outsider "play b" PASS. The chain drawing replays the build after it finished (stated in code; the ms shown is the real build time) | FORK |
| Tab c: live price from `Cover.quote`, cover bought into your lifeboat, receipt with tx + gas | Playground tab c | `GET /api/play/quote` = `Cover.quote` + `freeCapacity` on the fork; `POST /api/play/buy` receipt; outsider "play c" PASS | FORK |
| "Simulate Q-Day" pays the cover into your lifeboat on a throwaway copy, live fork unchanged | Playground tab c | `POST /api/play/qday`: `evm_snapshot` -> stand-in DemoCanary (public key) + its own Cover pool -> same payout/term/lifeboat -> real claim + `Cover.claim` -> `Lifeboat.balanceOf` read -> `evm_revert`; smoke: 0 -> 500 USDG on the snapshot, 0 after revert, 3/3 canaries alive. The site says it is a stand-in canary, not the real one | DEMO (labelled) |
| "Answers come only from our docs, the FAQ and the claim audit. No price talk, no advice." | Ask Canarium panel + FAQ field | `server/ask.mjs`: system prompt = rules + docs page text + brand facts + FAQ + this file (cached block); rules forbid price/investment talk and require "I don't know" outside the documents | **OPEN**: the local API key was rejected (401) during FIX 3, so no live answer or refusal could be verified; the route falls back to the FAQ |
| "Claude Haiku answers from our text. 8 questions an hour." | Ask panel footer | Model `claude-haiku-5-5`, max_tokens 400; limits in `server/ask.mjs` (8/IP/hour, 600 chars, 500/day) | OK (config) / OPEN (live answers, see above) |
