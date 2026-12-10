# Canarium

**Be out before the quantum rush.** Canaries for every curve, cover that pays the moment one dies, and a lifeboat key
no quantum computer can forge. Built for Robinhood Chain (chain 4663). Site: https://canarium.xyz

## What it is

- **Canary**: a bounty locked to a nothing-up-my-sleeve public key on one curve (secp256k1, BN254, P-256 where the
  precompile exists). Nobody holds its private key, so a claim is on-chain proof that the curve is broken.
- **Cover**: buy cover in USDG for a curve and a term. Underwriters deposit USDG and earn premiums while the canary
  lives. If the canary is claimed inside the term, cover pays out automatically.
- **Lifeboat**: register a hash-based (WOTS+) recovery key. Payouts and evacuations go to it and are claimed with a
  one-time hash signature, so a broken curve cannot steal them.

## Layout

| Path | What |
|---|---|
| `contracts/` | Foundry: `Canary.sol`, `CanaryNums.sol`, `Cover.sol`, `Lifeboat.sol`, `WotsVerifier.sol` + tests |
| `sdk/` | JS SDK + CLI (WOTS+ keys, NUMS points, contract calls) |
| `server/`, `serve.mjs` | site server, live reads, playground, admin |
| `scripts/` | NUMS derivation, fork + fork run, web build, RPC proxy |
| `web-src/` → `web/` | site source and built output |
| `config/`, `data/` | fork addresses, NUMS points, ABI, fork-run evidence |
| `docs/` | test outputs, gas, Lighthouse, outsider checks |
| `LARP-AUDIT.md` | every claim on the site with its evidence and status |

## Run

```bash
npm install
npm test                 # SDK tests
npm run test:forge       # 62 forge tests (needs Foundry)
npm run nums             # re-derive the NUMS points
npm run fork             # local anvil fork of Robinhood Chain + read-only proxy
npm run build && npm start   # site on http://127.0.0.1:5460
```

Admin (`/admin`): `node scripts/admin-password.mjs` writes a local `.env` (hash + session secret). Never commit it.

## Status

Deployed on Robinhood Chain mainnet (chain 4663), source verified on Blockscout and Sourcify (exact match):

| Contract | Address |
|---|---|
| Lifeboat | [0xdfa06754bec6646ae46b7a2e39b7573d330ef45c](https://robinhoodchain.blockscout.com/address/0xdfa06754bec6646ae46b7a2e39b7573d330ef45c) |
| Secp256k1Canary (NUMS) | [0x31ec56db01b2608636fc67c7c34d916f38e8ee41](https://robinhoodchain.blockscout.com/address/0x31ec56db01b2608636fc67c7c34d916f38e8ee41) |
| Bn254Canary (NUMS) | [0x80e08e2c1df5a4c7528e628dfcccaf2738a6ff17](https://robinhoodchain.blockscout.com/address/0x80e08e2c1df5a4c7528e628dfcccaf2738a6ff17) |
| P256Canary (NUMS) | [0xa2c16f30854195d952241d0f9d05658e014a0d7b](https://robinhoodchain.blockscout.com/address/0xa2c16f30854195d952241d0f9d05658e014a0d7b) |
| Cover | [0x7608052bb64efaab9773bb27d9275a3d649f1e61](https://robinhoodchain.blockscout.com/address/0x7608052bb64efaab9773bb27d9275a3d649f1e61) |

Deployed with `scripts/deploy-mainnet.mjs` (addresses and tx hashes in `config/mainnet.json`). The canaries start with no
bounty; `topUp()` adds to it and cannot be withdrawn. The site's interactive demo still runs on a local mainnet fork.
See `LARP-AUDIT.md` for which claims are live, fork-only, demo or open.

## License

MIT
