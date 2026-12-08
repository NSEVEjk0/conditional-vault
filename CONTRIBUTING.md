# Contributing

ShotStack is an open-source Solana protocol. Contributions are welcome.

## Project layout

```text
programs/conditional_vault/   vault, reservations, pm-AMM and perp settlement
programs/shotstack_perps/     mUSDC reference perp venue
sim/                          deterministic invariant suite
app/                          Vite + React frontend and serverless faucet
keeper/                       permissionless keeper and devnet metrics
```

## Local checks

Run these before opening a pull request:

```sh
# frontend
cd app
npm ci
npm run build

# protocol invariants
cargo test --manifest-path sim/Cargo.toml

# keeper metrics (devnet read-only)
cd keeper
npm ci
npm run metrics
```

## Pull requests

- Keep each change focused and describe the behavior it changes.
- Preserve the account layouts and instruction discriminators; on-chain state depends on them.
- Add or update invariant tests for settlement, epoch invalidation, and payout logic.
- Update `README.md` when a public behavior, command, or deployment address changes.
- Do not commit keypairs, `.env` files, faucet secrets, or funded wallets.

## Security

Report vulnerabilities through a private GitHub security advisory rather than a public issue. Do not test against mainnet funds or third-party deployments.

## License

By contributing, you agree that your contribution is licensed under the repository's MIT license.
