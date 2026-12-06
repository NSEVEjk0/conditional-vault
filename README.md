# Conditional Vault — "One Bankroll, Ten Shots"

A non-custodial Solana (Anchor) vault that lets **one deposit back many conditional
reservations** across independent markets (pm-AMM outcomes + perp limits). The first
shot to trigger **atomically claims the deposit and invalidates the rest in the same
slot** — strict mutual exclusion, no overspend, zero solvency risk.

Built for the **Solana Perps & Prediction Markets Hackathon** (deadline Dec 8, 2026).

## The core invariant
- A single `Vault` (PDA per authority) holds the deposited USDC.
- `reserve()` opens a `Reservation` PDA stamped with `vault.epoch`.
- `settle()` is **permissionless**: once the trigger is met it releases the USDC to the
  winning market and does `vault.epoch += 1`. Every other open reservation now has a
  stale epoch and can never settle.
- **Same-slot race:** two `settle()` txs in one slot both write the vault; Solana
  serializes them, the first bumps the epoch, the second fails `InvalidEpoch`. Exactly
  one winner. This is the credibility test (see `tests/`).

## Program surface (`programs/conditional_vault/src/lib.rs`)
- `initialize` — create the singleton vault + vault token account.
- `deposit(amount)` — fund the vault (owner = user).
- `reserve(res_id, amount, market, trigger_price)` — open one shot (client batches N of
  these into a single transaction so the user signs once).
- `settle(price)` — permissionless; epoch-guarded atomic release + `epoch += 1`.
- `reclaim_rent()` — close stale shots and return SOL rent to the owner.

## Build & test (needs Solana CLI + Anchor; not installable on this box)
```sh
# one-time toolchain
sh -c "$(curl --proto '=https' --tlsv1.2 -sSfL https://release.solana.com/stable/install | sh)"
cargo install --git https://github.com/coral-xyz/anchor avm --locked
avm install 0.30.1 && avm use 0.30.1

# build + test
anchor build
anchor test   # runs the same-slot race test + full flow
```

## Demo narrative
1. User deposits $500 once.
2. Places 10 reservations (dip levels + event bets) — **one signature**.
3. A "1-of-10 Winner-Take-All" meter shows $500 backing 10 shots.
4. One triggers → keeper calls `settle()` → that shot fills, the other 9 auto-cancel
   (toast: "Shot #3 filled! Shots #1–2 & #4–10 auto-canceled.").
5. "Reclaim Rent" returns the tiny SOL locked in the 9 dead tickets.

## Status
- Anchor program + vault/reservation state machine: **written**.
- Toolchain install blocked on this VPS (release.solana.com unreachable) → **not yet compiled**.
- Next: install toolchain, `anchor build`, fix any compile errors, run the same-slot race test.