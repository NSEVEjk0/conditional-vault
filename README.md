# ShotStack

### One bankroll. Ten conditional shots. Exactly one winner.

ShotStack is a non-custodial conditional-capital vault for **Solana perps and prediction markets**. One mUSDC deposit can back up to ten independent perp-limit or pm-AMM prediction reservations. The first shot to trigger settles against the shared bankroll and advances the vault epoch, permanently invalidating every competing reservation in the same transaction.

The user signs once. There is no operator, no split collateral, and no race that can spend the bankroll twice.

**Live devnet app:** https://shotstack-five.vercel.app  
**Public repo:** https://github.com/NSEVEjk0/shotstack  
**Program:** `CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr`  
**Network:** Solana devnet  
**Hackathon:** Solana Perps and Prediction Markets Hackathon

## Why this is different

- **One signature, ten conditional orders.** `batch_reserve` creates ten reservation PDAs in one 1,199-byte transaction, below Solana's 1,232-byte packet limit.
- **Winner-take-all without an escrow operator.** Every reservation is stamped with the current vault epoch. Settlement requires `reservation.epoch == vault.epoch`, then increments the epoch. Any later settlement fails with `InvalidEpoch`.
- **Real pm-AMM execution.** Prediction shots settle through a PDA-signed `swap` CPI into the live PREDICT pm-AMM devnet program. The vault receives outcome tokens and forwards them to the owner in the same instruction.
- **Rent recovery.** Losing reservations can be closed permissionlessly, returning their SOL rent to the owner.
- **Zero-setup judging path.** The production demo creates a browser burner, claims mUSDC from the PREDICT faucet, and requests devnet fee SOL from ShotStack's serverless faucet.

The core promise is simple: **$500.00 of capital can express ten conditional trades without risking $5,000.00.**

## Live deployment

| Item | Value |
| --- | --- |
| Vercel production | https://shotstack-five.vercel.app |
| Program | `CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr` |
| ProgramData | `eNJHokcbDu75BDYHBYvQEy6XDtjde5aAZfU6upHrW3N` |
| Upgrade authority | `9YaY8NLqutg5FkBKCypWGQ3wFUhpE4F3jPqLUwBwfPxo` |
| ShotStack Perps program | `31qdjiZnybULTWxgkNHiR5MT3KSQ695FUdtMAfpWGiuD` |
| Perps market (mUSDC) | `fgkwW6DvzuE2w4KZ8yUd9LZxnXr5R4J4CgRWSxrZx3v` |
| Keeper | `keeper/keeper.mjs` — permissionless, always-on |
| pm-AMM devnet program | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| mUSDC mint | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` |
| Protocol DAO | `4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph` |
| Program artifact SHA-256 | `710bb4cf90457c30e7023451922898c5de7e849e819a09e2e266f740a0100984` |
| Perps artifact SHA-256 | `de86e86de5d7d47687bce65328ba9a74d5d762dd75666223528bf40905f45a6a` |

The on-chain ProgramData ELF is byte-for-byte identical to `target/deploy/conditional_vault.so` (an SBPF v3 build, zero-padded to the 500 KB max length so the program can grow without redeploying).

## Product flow

1. **Boot** — the browser creates a burner, claims 1,000 mUSDC and 0.06 devnet SOL, and loads six live pm-AMM markets.
2. **Deposit once** — create a per-wallet vault and move mUSDC into its token account.
3. **Arm up to ten shots** — one transaction creates every selected reservation in the current epoch.
4. **Settle one winner** — a prediction shot executes a real pm-AMM swap; a perp-limit shot releases the conditional collateral. The vault epoch increments atomically.
5. **Automatic invalidation** — every rival reservation is now stale and can never settle.
6. **Reclaim rent** — close the dead tickets and recover their SOL rent.

## Architecture

```text
owner ──deposit──► Vault PDA + mUSDC token account
                         │
                         ├── Reservation #1  epoch N
                         ├── Reservation #2  epoch N
                         ├── ...
                         └── Reservation #10 epoch N

keeper / user ──settle_predict──► vault epoch guard
                                      ├── PDA-signed pm-AMM swap
                                      ├── forward YES/NO tokens
                                      └── epoch = N + 1

all other reservations: epoch N < vault epoch N+1 → InvalidEpoch forever
```

Program surface:

- `initialize` — create the per-authority vault and vault token account.
- `deposit(amount)` — move mUSDC into the non-custodial vault.
- `reserve(...)` — create one reservation PDA.
- `batch_reserve(Vec<ReservationParams>)` — create up to ten reservation PDAs in one transaction.
- `settle(price)` — CPI-opens a real 5× position on ShotStack Perps with the reserved mUSDC; permissionless and epoch-guarded.
- `settle_predict(price, min_output)` — pm-AMM `swap` CPI, permissionless and epoch-guarded.
- `close_perp(exit_price)` — CPI-closes the perp position and forwards the payout to the owner.
- `reclaim_rent` — close stale reservations and return rent.

## Quick start

### Frontend

```sh
cd app
npm ci
npm run build
npm run dev
```

### Deterministic invariant suite

```sh
cargo test --manifest-path sim/Cargo.toml
# 16 passed; 0 failed
```

## Keeper and automation

Settlement is permissionless by design: the vault PDA signs the pm-AMM swap, so the owner never has to be online. [`keeper/keeper.mjs`](keeper/keeper.mjs) scans every open reservation on the program, decodes live pm-AMM prices, and fires `settle_predict` the moment a trigger is met. It runs continuously during judging (a `screen` session on the deployment host) and anyone can run another instance.

```sh
cd keeper
npm ci
KEEPER_KEYPAIR=/path/to/keypair.json node keeper.mjs
```

## Verified evidence

Program `CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr` exercised end-to-end on devnet. The production browser demo created the vault, deposited mUSDC, and armed all ten shots in one signature; settlement and reclaim then executed with the fee-aware slippage bound:

| Step | Devnet signature |
| --- | --- |
| Create vault + deposit 33 mUSDC | `2CSWvJMQj1CpNwLf2SRAJUa9fHTPkoPbheFd9naWjXKX9La7tWkYC4ksxrjgY5nqcPGo8cdVLwe3eCKduJ2vnqqo` |
| Arm 10 shots, one signature | `4u6uYc6b6bLdwTz2X1BZM2wAW3jo9H14YB7FoRcRBaRm1dHjajx7AZfzuBBAfK6L8PjNgthfYQUMivuBdWidm5a1` |
| Settle prediction through pm-AMM (epoch 0 → 1) | `4L2XFhcBdB7kwvFUx2sZq2haowk4xaQN1CBgtxLX9qKNzfxPQ8LrdWDk1AD5N9c69BRAN3GvctN8P531no2Qc8j8` |
| Reclaim 10 stale tickets | `5vxRNyNcsh88UTaiBaRRGrfLaxeC4v51xDhU5T6R5GabZiqL3bD6xwVSaTZLMN3JhAdtBkPxK1Qtfq5rhDRcL19D` |
| Open a real 5× perp position with the vault's mUSDC (`fgkwW6…`, entry 200) | `3CMG9S2ZznuVGR6GxCg1ajvdRvVfGnKhvkc1Kn5N8Cb4rjTeiE1fSSQvWcBdjoxr24QFM9D1twZ5ThPDqc9ZDU3f` |
| Keeper settles a prediction with no owner online (trigger 1%, live 99.31%) | `4JADFzkVD9yj8v9Ea8UVLfUUu7cWG3U39qNuRdRYwQUiCvKSmvzyc5sDc2pkjhrupvF6ctSeVfG6V5LGKpSLmSmb` |

After settlement the vault token account was empty, the winning wallet held the pm-AMM outcome tokens, and every rival reservation was closed. A controlled-mint run additionally closed a 5× long at 140 and paid **692.31 tokens** back to the owner (`4cRs8P6sxuh3zETy8UZxgtYWUP1AYaDsvLHVC3t63GtYinQgmeKwsVkLMZpt1PQfXqdPMUZnofxwDz6om7DzWsXY`).

All signatures are devnet transactions. Replace the network selector with devnet on any Solana explorer.

## Live devnet markets

Six seeded pm-AMM markets with 900 mUSDC each are configured in `app/src/markets.json`:

| Key | Market PDA |
| --- | --- |
| `sol300` | `CihYsgNaufMMcJ1BWgnwD3J4pNqjs8ugeraLCFibQED8` |
| `btc150k` | `8q9TRYMLR748hABhTeYVDrF69Lo52TJML7obnBFgoy8C` |
| `fedcut` | `4N8Ehgim7YYojiCHjGQsqUjPyU2h4fAVjPfwbJcWB8Wy` |
| `eth5k` | `E5A9ZUi5bMVLQnvj8atcsBd9hDtbKZdAhnwuQKeNXv9r` |
| `sol_etf` | `ANpnfsteRjCgKAT7e8ryyQr7hjrWXPCev2DDUnJEEwoa` |
| `sol_eth` | `3fdMMq22NpXDb788PrRDEfkeQjnCSZj3BwgbTNU4k6c9` |

## Hackathon alignment

Verified against the official [Perps and Prediction Markets event page](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) on 2026-12-06:

- **Theme:** perpetuals and prediction markets on Solana.
- **Main prize:** $50,000 across six places, plus a $1,000 PREDICT pm-AMM bounty.
- **Deadline:** Tuesday, 8 December 2026 at 4:00pm ET.
- **Judging:** could this be a real product people will use, with a working end-to-end demo, a real reason to be on Solana, and strong execution?
- **Eligibility:** individuals or teams; one submission per team; new projects and new features on existing projects are welcome when the submitted work was built during the hackathon.
- **Submission:** at least one of GitHub, live demo, or video; disclose what is new when extending an existing project; open-source components are fine when disclosed.

The submission copy is in [`SUBMISSION.md`](SUBMISSION.md). Both videos are rendered and downloadable at [shotstack-studio.vercel.app](https://shotstack-studio.vercel.app): the 2:06 pitch film and the 1:20 technical walkthrough (architecture, batch reserve, epoch invalidation, both CPI paths, and the keeper).

## Honest scope

- Prediction shots are fully integrated with the PREDICT pm-AMM and execute a real `swap` CPI.
- Perp-limit shots CPI-open a real 5× position on **ShotStack Perps**, a minimal mUSDC-collateral venue built for this submission. Drift, Zeta and Jupiter Perps cannot accept PREDICT's devnet mUSDC as collateral, so the position is opened on our reference venue through the same cross-program boundary a third-party adapter would use. The venue handles collateral, leverage, entry price, and close payouts on-chain.
- The keeper is permissionless and runs continuously during judging. Anyone can run `keeper/keeper.mjs`; no owner signature is needed to settle.
- The app and faucet are devnet-only demo infrastructure. Do not reuse the faucet with mainnet keys.
- This repository is a hackathon build, not a security-audited production protocol.

## Deploy

### Program (devnet)

Devnet's Agave 4.5 runtime only accepts SBPF v3 deployments, so use the Agave 4.4+ toolchain and target v3:

```sh
cargo-build-sbf --arch v3   # platform-tools v1.57; writes target/deploy/conditional_vault.so

solana program deploy target/deploy/conditional_vault.so \
  --program-id <program-keypair.json> \
  --keypair <upgrade-authority.json> \
  --url https://devnet.rpcpool.com \
  --max-len 500000
```

The 500 KB max length leaves headroom for upgrades: an upgradeable programdata account cannot grow in place, so deploying a larger ELF over a smaller program fails with `invalid account data`.

### App

The Vercel project is `ckay/shotstack`.

```sh
cd app
npm run build
npx vercel --prod
```

Required Vercel environment variables:

- `SOL_FAUCET_SECRET_KEY` — base58 secret for the funded devnet SOL payer, stored as a Vercel Secret.
- `SOLANA_RPC_URL` — defaults to the public devnet RPC.

The serverless faucet gates on destination balance, sends 0.06 SOL only to wallets below 0.05 SOL, and refuses to drain below its next transfer. It is deliberately devnet-only.

## Repository layout

```text
programs/conditional_vault/   the ShotStack vault + clearing program
programs/shotstack_perps/     mUSDC reference perp venue (leverage CPI target)
sim/                          deterministic invariant simulator (16 tests)
app/                          Vite + React browser app
app/api/                      serverless faucet endpoints
keeper/                       permissionless settlement keeper
```

## Open-source components

ShotStack uses Anchor, Solana Web3.js, SPL Token, the PREDICT pm-AMM SDK, React, Vite, and the Geist typefaces. The custom ShotStack mark, interface, vault program, batching logic, and settlement flow were built during the hackathon window.

## License

MIT. See [`LICENSE`](LICENSE).

## Links

- [Official hackathon page](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)
- [PREDICT pm-AMM docs](https://predict-pm-amm.dev/)
- [Solana Playground](https://playground.solana.com/)
- [Live ShotStack devnet app](https://shotstack-five.vercel.app)
- [ShotStack Studio — voiceover-to-film renderer](https://shotstack-studio.vercel.app)
