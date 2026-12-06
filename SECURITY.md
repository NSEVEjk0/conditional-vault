# Security

ShotStack is a hackathon build on Solana devnet. It has not been professionally audited and must not be presented as production-ready or used with mainnet funds.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository rather than a public issue. Include the affected instruction, a minimal reproduction, and the expected versus actual behavior.

## Security model

- The vault is owned by the depositing wallet.
- Reservations are PDAs derived from the vault and reservation ID.
- Settlement requires the reservation's epoch to equal the vault epoch.
- A successful settlement increments the epoch in the same transaction, making every competing reservation permanently stale.
- Prediction settlement uses the vault PDA as the pm-AMM signer and enforces a caller-supplied minimum output.
- The devnet faucet is isolated infrastructure and must never hold mainnet keys.

## Known limitations

- No professional audit.
- Perp-limit shots release collateral but do not yet open a leveraged position through a perp DEX CPI.
- The browser burner is a demo convenience, not a production custody model.
- The devnet fee faucet is rate-limited by balance checks, not by an on-chain anti-abuse program.
