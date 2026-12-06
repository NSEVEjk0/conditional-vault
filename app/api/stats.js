import { Connection, PublicKey } from '@solana/web3.js';

const RPC = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const PROGRAM_ID = new PublicKey('FmLBu9AS15LbovvYosFnZvByHyn25cjsMfgAx2aRbPUS');

// Vault:      disc(8) authority(32) usdc_mint(32) vault_token(32) epoch(8) next_res_id(8) bump(1) = 121
// Reservation: disc(8) vault(32) owner(32) res_id(8) epoch(8) amount(8) market(1) trigger(8) status(1) bump(1) = 107
const VAULT_SIZE = 121;
const RES_SIZE = 107;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 's-maxage=20, stale-while-revalidate=60');
  try {
    const conn = new Connection(RPC, 'confirmed');
    const accounts = await conn.getProgramAccounts(PROGRAM_ID, { commitment: 'confirmed' });
    let vaults = 0;
    let reservations = 0;
    let settled = 0;
    let maxEpoch = 0;
    let armed = 0;
    for (const { account } of accounts) {
      const d = account.data;
      if (d.length === VAULT_SIZE) {
        vaults += 1;
        const epoch = Number(d.readBigUInt64LE(8 + 96));
        if (epoch > maxEpoch) maxEpoch = epoch;
      } else if (d.length === RES_SIZE) {
        reservations += 1;
        const status = d[8 + 97];
        if (status === 1) settled += 1;
        else armed += 1;
      }
    }
    return res.status(200).json({ vaults, reservations, settled, armed, maxEpoch, live: true });
  } catch (error) {
    return res.status(200).json({
      vaults: 0, reservations: 0, settled: 0, armed: 0, maxEpoch: 0, live: false,
      error: String((error && error.message) || error),
    });
  }
}