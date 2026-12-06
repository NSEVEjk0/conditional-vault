# Hackathon Alignment Audit

Last verified: **2026-12-06**

Primary source: [Solana Perps and Prediction Markets Hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)

Sponsor track source: [Best use of the pm-AMM by PREDICT](https://hackathons.solana.com/hackathons/perps-and-prediction-markets#bounties)

## Official event requirements

| Requirement | Official language | ShotStack response |
| --- | --- | --- |
| Theme | "Long the future. Build perpetuals and prediction markets on Solana." | ShotStack is conditional-capital infrastructure spanning perp-limit reservations and pm-AMM prediction positions. |
| Timeline | Submissions close Tuesday, 8 December 2026 at 4:00pm ET. | Built, tested, and deployed on Solana devnet before the deadline. |
| Main prize | $50,000 main track: $9,900 / $9,000 / $8,500 / $8,000 / $7,500 / $7,100. | Main-track submission; no prize claim is implied by this repository. |
| PREDICT bounty | $1,000 investment for the best use of the pm-AMM; the pm-AMM must be core, not a mock. | Prediction shots execute a real PDA-signed pm-AMM `swap` CPI and deliver outcome tokens to the user. |
| Product standard | "Could this be a real product that people will actually use?" | Solves collateral fragmentation for traders who want many conditional outcomes without pre-funding every one. |
| Demo standard | Working end-to-end demo. | Live devnet app verifies deposit, one-signature batching, settlement, epoch invalidation, and rent reclaim. |
| Solana necessity | "A reason it belongs on Solana." | Atomic settlement, cheap PDA reservations, sub-second confirmations, and composable token/CPI execution are core to the mechanism. |
| Submission link | At least one of GitHub, live demo, or video. | Includes both the public GitHub repository and a live devnet application. |
| Eligibility | Individuals and teams; one submission per team. | Single-product repository intended for one team submission. |
| Originality | Work submitted must be built during the hackathon; existing projects may submit new work if disclosed. | The vault program, batching flow, settlement logic, interface, mark, tests, and deployment were produced during the hackathon window. Open-source dependencies are disclosed below. |

## Product-to-theme mapping

### Real user and problem

A trader may want to express several conditional outcomes around one thesis: a SOL breakout, a SOL/ETH ratio trade, a BTC prediction market, or a perp entry if price reaches a level. Pre-funding every order separately locks too much capital. ShotStack lets one bankroll reserve all ten outcomes conditionally while enforcing that exactly one can execute.

### Working end-to-end product

The production flow is:

1. Create a devnet burner and fund it.
2. Create a non-custodial mUSDC vault.
3. Arm ten reservations in one 1,199-byte transaction.
4. Trigger one prediction shot.
5. Execute a real pm-AMM swap through CPI.
6. Increment the vault epoch.
7. Reject every competing reservation as stale.
8. Reclaim the dead reservations' SOL rent.

### Why Solana

- Reservations are lightweight PDAs, making ten conditional orders cheap enough to create in one transaction.
- Solana's atomic execution and account locking make the epoch guard enforceable without a separate operator or sequencer.
- The pm-AMM, SPL Token accounts, and vault settle in one composable transaction.
- The browser experience can fund, sign, and settle in seconds, which fits a trading terminal.

### Quality of execution

- 16 deterministic invariant tests.
- Live devnet batch and settlement scripts.
- Production browser E2E covering the complete flow.
- ProgramData ELF hash verified against the local deployed artifact.
- Explicit handling for stale reservations, missing token accounts, pm-AMM slippage, and transaction-size limits.

## PREDICT pm-AMM bounty fit

| Criterion | ShotStack evidence |
| --- | --- |
| Traction | Early devnet usage can be measured from the program and pm-AMM market accounts; this is a fresh hackathon deployment, not a claim of existing scale. |
| Why the pm-AMM | Outcome-token pricing is native to the product. The pm-AMM gives each prediction reservation a live probability and executable swap without requiring an order book or a human market maker. |
| Narrative | Conditional capital is the missing capital-efficiency layer for traders who want multiple shots without funding every branch. |
| Depth of integration | `settle_predict` invokes the pm-AMM program through CPI, uses outcome-token accounts, calculates a minimum output, and forwards the received tokens to the owner. |
| Product today | The live app executes the full flow on devnet today. |
| Standalone potential | The vault primitive can expand to perp DEX position opening, keeper-triggered settlement, strategy vaults, and multi-user copy trading. |

## Honest scope and limitations

- **Prediction shots:** fully implemented against the PREDICT pm-AMM devnet program.
- **Perp-limit shots:** the vault releases conditional collateral when the trigger is met. A production version should CPI into a perp DEX to open the leveraged position; that integration is roadmap, not current behavior.
- **Custody:** the app uses a browser burner for one-click judging. The vault itself remains non-custodial and owner-controlled.
- **Security:** this is a hackathon build and has not received a professional security audit.
- **Network:** devnet only. The fee faucet must never be reused with mainnet keys.

## Submission checklist

- [x] Public GitHub repository
- [x] Live deployed demo
- [x] Working on-chain program
- [x] End-to-end devnet proof transactions
- [x] README with architecture and reproducible tests
- [x] Explicit disclosure of existing open-source components
- [x] Honest disclosure of what is and is not implemented
- [x] Demo narration script for a short video
- [ ] Submit through the official Solana hackathon form before 8 December 2026, 4:00pm ET

## Open-source disclosure

ShotStack builds on public Solana and web tooling, including Anchor, Solana Web3.js, SPL Token, the PREDICT pm-AMM SDK, React, Vite, and the Geist typefaces. No third-party proprietary product source was copied into this repository.
