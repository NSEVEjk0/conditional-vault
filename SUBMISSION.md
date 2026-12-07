# ShotStack — Hackathon Submission

**One bankroll. Ten conditional shots. Exactly one winner.**

## Submission links

- **Live devnet app:** https://shotstack-five.vercel.app
- **GitHub:** https://github.com/NSEVEjk0/shotstack
- **Program:** `CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr`
- **ProgramData:** `BshhjUMMTqgwrDLPyKGf12tRweRFBPXNuHJu5DizEFn3`
- **Upgrade authority:** `9YaY8NLqutg5FkBKCypWGQ3wFUhpE4F3jPqLUwBwfPxo`
- **Official event:** https://hackathons.solana.com/hackathons/perps-and-prediction-markets

## One-line pitch

ShotStack is a non-custodial Solana vault that lets one mUSDC bankroll back ten conditional perp-limit and pm-AMM prediction reservations, with exactly one execution allowed per epoch.

## What it does

A trader deposits mUSDC once, selects up to ten conditional outcomes, and arms them with one signature. Every selected shot receives a PDA reservation stamped with the vault epoch. When one shot settles, the vault executes the corresponding pm-AMM swap or collateral release and increments the epoch in the same transaction. Every rival reservation becomes permanently stale and can never settle.

The user can then reclaim the SOL rent locked in the losing reservation accounts.

## Why it matters

- Removes the need to pre-fund ten separate conditional orders.
- Preserves strict mutual exclusion without an operator or escrow middleman.
- Makes the race explicit and testable: the epoch guard is the source of truth.
- Uses a real pm-AMM CPI for prediction-market execution, not a mocked fill.
- Provides a one-click devnet judging experience with no wallet extension setup.

## What judges can verify

- **16/16 deterministic vault invariant tests.**
- **One-signature 10-shot transaction:** 1,199 bytes, below Solana's 1,232-byte packet limit.
- **Real pm-AMM settlement:** `settle_predict` performs a PDA-signed `swap` CPI and forwards outcome tokens to the owner.
- **Epoch invalidation:** after one settlement, every competing reservation fails with `InvalidEpoch`.
- **Rent reclaim:** stale ticket accounts close and return SOL to the owner.
- **Artifact integrity:** on-chain ProgramData ELF SHA-256 equals the local deployed artifact.

## Production proof transactions

| Step | Devnet signature |
| --- | --- |
| Create vault + deposit 500 mUSDC | `3jj7ohpN1PSQCZnC9NBvNGfpm5ZGPxbbVqcG2JfsdLjme7dZjqzEpho7KsPFMx1VicFrfSyx5ojfBFqxqMShkkEt` |
| Arm 10 shots in one signature | `5GYgghLb8UEEscuWLzEpYFoTWAkfFkT5fs5KXeW4CNLbvXUyewhxLLVAwXgh9VSyVvQYbGwYZRDANhuCKNRVz3XA` |
| Settle prediction + pm-AMM swap | `4EQf7jjhJ58MCB1kRPe9YsEVn3B946s6A2kutaagEx34BMvUeEU9hWzhJaYpRZrpUoYZWw59yQRDrHsik794SFJR` |
| Reclaim 9 stale tickets | `FkjArqDav9jQ1yHB5TEX2Pb2BEaALt8f4W8VyvUh8rEZj528zJH6PKH3HRpXY9M6U1tUTt3r9EZyowW9nwpCiaT` |

## Hackathon requirement mapping

| Official requirement | ShotStack response |
| --- | --- |
| Perps and prediction markets on Solana | Conditional capital layer for perp-limit reservations and pm-AMM prediction positions. |
| Real user and problem | One bankroll can express many conditional branches without locking capital for every branch. |
| Working end-to-end demo | Deposit → arm 10 → settle → epoch bump → 9 stale → reclaim rent, live on devnet. |
| Reason it belongs on Solana | Atomic transactions, PDAs, cheap batching, SPL Token accounts, and composable pm-AMM CPI. |
| Quality of execution | Tested invariant model, live devnet scripts, production browser E2E, explicit error handling. |
| pm-AMM as core, not a mock | Real `swap` CPI with minimum-output protection and outcome-token delivery. |
| Disclose what is new | Entire ShotStack program, interface, mark, tests, and deployment were built during the hackathon window; dependencies are disclosed in the README. |

## Honest limitations

- Prediction shots are fully integrated with the pm-AMM.
- Perp-limit shots CPI-open a real 5× position on ShotStack Perps, a minimal mUSDC venue built for this submission (Drift/Zeta devnet cannot accept PREDICT mUSDC as collateral; the CPI boundary is the same one a third-party adapter would use).
- Settlement is permissionless: an always-on keeper (`keeper/keeper.mjs`) settles eligible shots with no owner signature, and anyone can run it.
- Devnet only; the faucet and browser burner are demo infrastructure and have not been production-audited.

## Judge demo

Two films are rendered and downloadable at [shotstack-studio.vercel.app](https://shotstack-studio.vercel.app): the 2:06 pitch film (`ShotStack-Demo.mp4`) and the 1:11 technical walkthrough (`ShotStack-Technical.mp4`) covering architecture, batch reserve, epoch invalidation, the pm-AMM and perps CPI paths, and the permissionless keeper.
