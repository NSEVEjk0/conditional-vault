// ShotStack devnet metrics.
//
// Reads the live program accounts and prints the current on-chain state:
// vaults, conditional reservations, settlements, perp positions, and the
// program's recent transaction count. This is a snapshot, not lifetime
// history: closed reservation accounts are gone, so the counters describe
// what is live on devnet right now.
//
// Run:
//   cd keeper && npm run metrics
//
// Env:
//   RPC_URL (default https://api.devnet.solana.com)

import { Connection, PublicKey } from '@solana/web3.js';

const RPC = process.env.RPC_URL || 'https://api.devnet.solana.com';
const VAULT = new PublicKey('CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr');
const PERPS = new PublicKey('31qdjiZnybULTWxgkNHiR5MT3KSQ695FUdtMAfpWGiuD');

const VAULT_SIZE = 113; // 8 discriminator + 32 authority + 32 mint + 32 token + 8 epoch + 1 bump
const RESERVATION_SIZE = 140; // 8 + 32 vault + 32 owner + 8 res_id + 8 epoch + 8 amount + 1 venue + 1 side + 8 trigger + 32 market + 1 status + 1 bump
const MARKET_SIZE = 113; // 8 + 32 authority + 32 mint + 32 vault + 8 open_positions + 1 bump
const POSITION_SIZE = 139; // 8 + 32 market + 32 trader + 32 authority + 8 res_id + 8 collateral + 8 leverage + 1 side + 8 entry + 1 status + 1 bump

const USDC_DECIMALS = 6;
const toUsdc = (raw) => Number(raw) / 10 ** USDC_DECIMALS;
const keyAt = (data, offset) => new PublicKey(data.subarray(offset, offset + 32));

async function accounts(connection, programId, dataSize) {
  return connection.getProgramAccounts(programId, {
    filters: [{ dataSize }],
    commitment: 'confirmed',
  });
}

async function main() {
  const connection = new Connection(RPC, 'confirmed');

  const [vaultAccounts, reservationAccounts, marketAccounts, positionAccounts] =
    await Promise.all([
      accounts(connection, VAULT, VAULT_SIZE),
      accounts(connection, VAULT, RESERVATION_SIZE),
      accounts(connection, PERPS, MARKET_SIZE),
      accounts(connection, PERPS, POSITION_SIZE),
    ]);

  const vaults = vaultAccounts.map(({ pubkey, account }) => {
    const d = account.data;
    return {
      address: pubkey.toBase58(),
      authority: keyAt(d, 8).toBase58(),
      epoch: Number(d.readBigUInt64LE(104)),
    };
  });

  const reservations = reservationAccounts.map(({ pubkey, account }) => {
    const d = account.data;
    return {
      address: pubkey.toBase58(),
      vault: keyAt(d, 8).toBase58(),
      owner: keyAt(d, 40).toBase58(),
      amount: toUsdc(d.readBigUInt64LE(88)),
      venue: d[96] === 0 ? 'prediction' : 'perp',
      status: d[138] === 1 ? 'settled' : 'open',
    };
  });

  const markets = marketAccounts.map(({ pubkey, account }) => {
    const d = account.data;
    return {
      address: pubkey.toBase58(),
      mint: keyAt(d, 8 + 32).toBase58(),
      openPositions: Number(d.readBigUInt64LE(104)),
    };
  });

  const positions = positionAccounts.map(({ pubkey, account }) => {
    const d = account.data;
    return {
      address: pubkey.toBase58(),
      trader: keyAt(d, 40).toBase58(),
      collateral: toUsdc(d.readBigUInt64LE(112)),
      leverage: Number(d.readBigUInt64LE(120)) / 10_000,
      status: d[137] === 1 ? 'closed' : 'open',
    };
  });

  const wallets = new Set([
    ...vaults.map((v) => v.authority),
    ...reservations.map((r) => r.owner),
    ...positions.map((p) => p.trader),
  ]);

  const settled = reservations.filter((r) => r.status === 'settled');
  const open = reservations.filter((r) => r.status === 'open');
  const predictionSettled = settled.filter((r) => r.venue === 'prediction');
  const perpSettled = settled.filter((r) => r.venue === 'perp');
  const settledNotional = settled.reduce((sum, r) => sum + r.amount, 0);
  const openNotional = open.reduce((sum, r) => sum + r.amount, 0);
  const settlements = vaults.reduce((sum, v) => sum + v.epoch, 0);

  // Recent program transactions, capped at the RPC's per-call limit. This is a
  // lower bound on lifetime activity, not a full history.
  const recentVaultTxs = await connection.getSignaturesForAddress(VAULT, {
    limit: 1000,
  });
  const recentPerpsTxs = await connection.getSignaturesForAddress(PERPS, {
    limit: 1000,
  });

  const report = {
    rpc: RPC,
    checkedAt: new Date().toISOString(),
    network: 'devnet',
    wallets: wallets.size,
    vaults: vaults.length,
    settlements,
    reservations: {
      current: reservations.length,
      open: open.length,
      settled: settled.length,
      predictionSettled: predictionSettled.length,
      perpSettled: perpSettled.length,
      openNotionalUsdc: openNotional,
      settledNotionalUsdc: settledNotional,
    },
    perps: {
      markets: markets.length,
      openPositions: markets.reduce((sum, m) => sum + m.openPositions, 0),
      positions: positions.length,
      open: positions.filter((p) => p.status === 'open').length,
      closed: positions.filter((p) => p.status === 'closed').length,
      collateralUsdc: positions.reduce((sum, p) => sum + p.collateral, 0),
      leverage: [...new Set(positions.map((p) => p.leverage))],
      traders: new Set(positions.map((p) => p.trader)).size,
    },
    recentTransactions: {
      vault: recentVaultTxs.length,
      perps: recentPerpsTxs.length,
    },
    accounts: { vaults, reservations, markets, positions },
  };

  console.log(JSON.stringify(report, null, 2));
  console.log('\n--- summary ---');
  console.log(`devnet wallets: ${report.wallets}`);
  console.log(`vaults: ${report.vaults}`);
  console.log(`epoch advances / settlements: ${report.settlements}`);
  console.log(
    `reservations: ${report.reservations.current} current, ${report.reservations.settled} settled (${report.reservations.predictionSettled} prediction, ${report.reservations.perpSettled} perp)`
  );
  console.log(
    `conditional notional: ${report.reservations.settledNotionalUsdc.toLocaleString()} mUSDC settled`
  );
  console.log(
    `perp positions: ${report.perps.positions} (${report.perps.open} open, ${report.perps.closed} closed), ${report.perps.collateralUsdc.toLocaleString()} mUSDC collateral at ${report.perps.leverage.join('/')}x`
  );
  console.log(
    `recent program txs (capped at 1,000): vault ${report.recentTransactions.vault}, perps ${report.recentTransactions.perps}`
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
