const RPC = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const PROGRAM = 'FmLBu9AS15LbovvYosFnZvByHyn25cjsMfgAx2aRbPUS';

// Observed on devnet: Vault accounts = 113 bytes, Reservation accounts = 140 bytes.
const VAULT_SIZE = 113;
const RES_SIZE = 140;

async function rpc(method, params) {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || 'rpc error');
  return json.result;
}

export default async function handler(_req, res) {
  res.setHeader('Cache-Control', 's-maxage=20, stale-while-revalidate=60');
  try {
    const accounts = await rpc('getProgramAccounts', [PROGRAM, { encoding: 'base64' }]);
    let vaults = 0;
    let reservations = 0;
    let maxEpoch = 0;
    for (const { account } of accounts) {
      const len = Buffer.from(account.data[0], 'base64').length;
      if (len === VAULT_SIZE) {
        vaults += 1;
        // Vault: disc(8) authority(32) usdc_mint(32) vault_token(32) epoch(8) ... — epoch at offset 104.
        try {
          const buf = Buffer.from(account.data[0], 'base64');
          const epoch = Number(buf.readBigUInt64LE(104));
          if (Number.isFinite(epoch) && epoch > maxEpoch) maxEpoch = epoch;
        } catch { /* keep counting */ }
      } else if (len === RES_SIZE) {
        reservations += 1;
      }
    }
    return res.status(200).json({
      vaults,
      reservations,
      settled: 0,
      armed: reservations,
      maxEpoch,
      accounts: accounts.length,
      live: accounts.length >= 0,
    });
  } catch (error) {
    return res.status(200).json({
      vaults: 0, reservations: 0, settled: 0, armed: 0, maxEpoch: 0, accounts: 0, live: false,
      error: String((error && error.message) || error),
    });
  }
}