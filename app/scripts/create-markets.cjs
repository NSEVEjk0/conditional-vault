const fs = require('fs');
const path = require('path');
const { Connection, Keypair, PublicKey } = require('@solana/web3.js');
const { AnchorProvider, Wallet } = require('@anchor-lang/core');
const { getAssociatedTokenAddressSync } = require('@solana/spl-token');
const { PmAmmClient } = require('@pm-amm/sdk');

const RPC = 'https://api.devnet.solana.com';
const FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
const PROGRAM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const WALLET = process.env.WALLET || '/root/scoutvault/.local/keys/deployer-keypair.json';
const OUT = path.resolve(__dirname, '../src/markets.json');

const MARKETS = [
  { key: 'sol300', name: 'SOL closes above $300 by Jan 31', initialPriceBps: 5200, depositUsdc: 12 },
  { key: 'btc150k', name: 'BTC trades above $150k before 2027', initialPriceBps: 3800, depositUsdc: 12 },
  { key: 'fedcut', name: 'Fed cuts rates at the December meeting', initialPriceBps: 6400, depositUsdc: 12 },
  { key: 'eth5k', name: 'ETH closes above $5k by Jan 31', initialPriceBps: 2700, depositUsdc: 12 },
  { key: 'sol_etf', name: 'Spot SOL ETF approved by Q1', initialPriceBps: 7100, depositUsdc: 12 },
  { key: 'sol_eth', name: 'SOL/ETH ratio closes above 0.08', initialPriceBps: 4500, depositUsdc: 12 },
];

async function main() {
  const connection = new Connection(RPC, 'confirmed');
  const keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(WALLET, 'utf8'))));
  console.log('builder', keypair.publicKey.toBase58());

  const ata = getAssociatedTokenAddressSync(USDC_MINT, keypair.publicKey);
  let balance = 0;
  try { balance = Number((await connection.getTokenAccountBalance(ata)).value.uiAmount); } catch {}
  if (balance < 100) {
    console.log('claiming pm-AMM faucet...');
    const res = await fetch(FAUCET, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ wallet: keypair.publicKey.toBase58() }),
    });
    const body = await res.json();
    console.log('faucet', res.status, body);
    if (!res.ok) throw new Error(body.error || `faucet ${res.status}`);
    await connection.confirmTransaction(body.signature, 'confirmed');
  }

  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: 'confirmed' });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
  const rows = [];

  for (const m of MARKETS) {
    console.log(`creating ${m.key}: ${m.name}`);
    const out = await client.send.createMarket({
      name: m.name,
      durationSecs: 35 * 24 * 3600,
      initialPriceBps: m.initialPriceBps,
      depositUsdc: m.depositUsdc,
    });
    const market = new PublicKey(out.marketPda);
    const data = await client.fetchMarket(market);
    rows.push({
      ...m,
      marketId: out.marketId.toString(),
      market: out.marketPda,
      yesMint: client.yesMint(market).toBase58(),
      noMint: client.noMint(market).toBase58(),
      marketVault: client.marketVault(market).toBase58(),
      authority: data.authority.toBase58(),
      createdAt: new Date().toISOString(),
      signature: out.signature,
    });
    console.log('  market', out.marketPda, 'sig', out.signature);
  }

  fs.writeFileSync(OUT, JSON.stringify(rows, null, 2) + '\n');
  console.log('wrote', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
