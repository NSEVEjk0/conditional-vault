# 60-second judge demo

1. Open https://shotstack-five.vercel.app.
2. Wait for the burner to boot. The wallet chip should show `1,000 mUSDC` and activity should show `Demo wallet funded`.
3. Leave the default `$500` and click **Create vault + deposit $500**. Approve nothing; the burner signs locally.
4. Click **Arm 10 shots in one signature**. One Solana transaction creates all ten reservations. The meter shows `10 live` and `$500` backing each shot.
5. Click **Simulate trigger · atomic settle →** on shot #1 (SOL above $300). The vault executes a real pm-AMM `swap` CPI, receives YES tokens, and bumps the epoch.
6. Point out the result:
   - `1 filled`
   - `9 stale`
   - `EPOCH 1`
   - shot #1 says `FILLED · view transaction ↗`
   - the other nine say `AUTO-CANCELED · EPOCH BUMPED`
7. Click **Reclaim rent · 9 tickets**. The nine losing reservation PDAs close and their SOL rent returns to the wallet.
8. Open the winner card's transaction link or any `View tx ↗` link in Live Activity to show the on-chain proof.

### What to say

> This is one bankroll backing ten conditional trades. The user signed once. The first trigger won the epoch, executed a real pm-AMM swap, and invalidated the other nine reservations atomically. There is no operator and no overspend path: a competing settle cannot pass the epoch guard.

### Proof points

- 10-shot batch: `5GYgghLb8UEEscuWLzEpYFoTWAkfFkT5fs5KXeW4CNLbvXUyewhxLLVAwXgh9VSyVvQYbGwYZRDANhuCKNRVz3XA`
- pm-AMM settlement: `4EQf7jjhJ58MCB1kRPe9YsEVn3B946s6A2kutaagEx34BMvUeEU9hWzhJaYpRZrpUoYZWw59yQRDrHsik794SFJR`
- Rent reclaim: `FkjArqDav9jQ1yHB5TEX2Pb2BEaALt8f4W8VyvUh8rEZj528zJH6PKH3HRpXY9M6U1tUTt3r9EZyowW9nwpCiaT`

Add `?cluster=devnet` when opening a signature on Solscan.
