const fs = require('fs');
const path = require('path');
const { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const { AnchorProvider, Wallet } = require('@anchor-lang/core');
const { getAssociatedTokenAddressSync } = require('@solana/spl-token');
const { PmAmmClient } = require('@pm-amm/sdk');

const RPC = 'https://api.devnet.solana.com';
const FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
const PROGRAM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const FUNDER = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync('/root/scoutvault/.local/keys/deployer-keypair.json', 'utf8'))));
const OUT = path.resolve(__dirname, '../src/markets.json');
const BUILDERS = path.resolve(__dirname, '../../.local/deep-market-builders.json');
const MARKETS = [
  { key: 'sol300', name: 'SOL closes above $300 by Jan 31', initialPriceBps: 5200, yesProbability: 52 },
  { key: 'btc150k', name: 'BTC trades above $150k before 2027', initialPriceBps: 3800, yesProbability: 38 },
  { key: 'fedcut', name: 'Fed cuts rates at the December meeting', initialPriceBps: 6400, yesProbability: 64 },
  { key: 'eth5k', name: 'ETH closes above $5k by Jan 31', initialPriceBps: 2700, yesProbability: 27 },
  { key: 'sol_etf', name: 'Spot SOL ETF approved by Q1', initialPriceBps: 7100, yesProbability: 71 },
  { key: 'sol_eth', name: 'SOL/ETH ratio closes above 0.08', initialPriceBps: 4500, yesProbability: 45 },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function claim(connection, publicKey) {
  const res = await fetch(FAUCET, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: publicKey.toBase58() }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`faucet ${res.status}: ${JSON.stringify(body)}`);
  await connection.confirmTransaction(body.signature, 'confirmed');
  return body;
}

async function main() {
  const connection = new Connection(RPC, 'confirmed');
  const rows = [];
  const builders = [];
  for (const spec of MARKETS) {
    const kp = Keypair.generate();
    console.log('builder', spec.key, kp.publicKey.toBase58());
    const fundTx = new Transaction().add(SystemProgram.transfer({ fromPubkey: FUNDER.publicKey, toPubkey: kp.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL }));
    await sendAndConfirmTransaction(connection, fundTx, [FUNDER], { commitment: 'confirmed' });
    const faucet = await claim(connection, kp.publicKey);
    console.log('  faucet', faucet.signature, 'sol', faucet.sol ?? 0);
    const provider = new AnchorProvider(connection, new Wallet(kp), { commitment: 'confirmed' });
    const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
    const out = await client.send.createMarket({
      name: spec.name,
      durationSecs: 35 * 24 * 3600,
      initialPriceBps: spec.initialPriceBps,
      depositUsdc: 900,
    });
    const market = new PublicKey(out.marketPda);
    const data = await client.fetchMarket(market);
    rows.push({
      ...spec,
      depositUsdc: 900,
      marketId: out.marketId.toString(),
      market: out.marketPda,
      yesMint: client.yesMint(market).toBase58(),
      noMint: client.noMint(market).toBase58(),
      marketVault: client.marketVault(market).toBase58(),
      authority: data.authority.toBase58(),
      createdAt: new Date().toISOString(),
      signature: out.signature,
    });
    builders.push({ key: spec.key, secret: Array.from(kp.secretKey), authority: kp.publicKey.toBase58() });
    console.log('  market', out.marketPda, 'sig', out.signature);
    await sleep(750);
  }
  fs.writeFileSync(OUT, JSON.stringify(rows, null, 2) + '\n');
  fs.writeFileSync(BUILDERS, JSON.stringify(builders, null, 2) + '\n', { mode: 0o600 });
  console.log('wrote', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
