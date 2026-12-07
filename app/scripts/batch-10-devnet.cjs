const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey,
  SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} = require('@solana/web3.js');
const { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } = require('@solana/spl-token');

const RPC = process.env.DEVNET_RPC || 'https://devnet.rpcpool.com';
const FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
const PROGRAM_ID = new PublicKey('CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr');
const USDC = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const PAYER_PATH = process.env.DEVNET_PAYER_KEYPAIR || '/root/scoutvault/.local/keys/deployer-keypair.json';
const MARKETS_PATH = process.env.MARKETS_FILE || path.resolve(__dirname, '../src/markets.json');

const connection = new Connection(RPC, 'confirmed');
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(PAYER_PATH, 'utf8'))));
const user = Keypair.generate();
const markets = JSON.parse(fs.readFileSync(MARKETS_PATH, 'utf8'));
const disc = (name) => crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const vault = pda([Buffer.from('vault'), user.publicKey.toBuffer()]);
const vaultToken = pda([Buffer.from('vault_token'), user.publicKey.toBuffer()]);
const userUsdc = getAssociatedTokenAddressSync(USDC, user.publicKey);
const reservation = (id) => pda([Buffer.from('res'), vault.toBuffer(), u64(id)]);
const ix = (name, keys, data = Buffer.alloc(0)) => new TransactionInstruction({
  programId: PROGRAM_ID, keys, data: Buffer.concat([disc(name), data]),
});

async function send(label, instructions, signers = [user]) {
  const tx = new Transaction().add(...instructions);
  const signature = await sendAndConfirmTransaction(connection, tx, signers, { commitment: 'confirmed' });
  console.log(`${label}: ${signature} (${tx.serialize().length} bytes)`);
  return signature;
}

async function main() {
  console.log('user', user.publicKey.toBase58(), 'vault', vault.toBase58());
  await send('fund user SOL', [SystemProgram.transfer({
    fromPubkey: payer.publicKey, toPubkey: user.publicKey, lamports: 0.08 * LAMPORTS_PER_SOL,
  })], [payer]);
  const faucetRes = await fetch(FAUCET, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet: user.publicKey.toBase58() }),
  });
  const faucet = await faucetRes.json();
  if (!faucetRes.ok) throw new Error(`faucet: ${JSON.stringify(faucet)}`);
  await connection.confirmTransaction(faucet.signature, 'confirmed');

  await send('initialize', [ix('initialize', [
    { pubkey: user.publicKey, isSigner: true, isWritable: true },
    { pubkey: USDC, isSigner: false, isWritable: false },
    { pubkey: vault, isSigner: false, isWritable: true },
    { pubkey: vaultToken, isSigner: false, isWritable: true },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ])]);
  await send('deposit 500 mUSDC', [ix('deposit', [
    { pubkey: user.publicKey, isSigner: true, isWritable: true },
    { pubkey: vault, isSigner: false, isWritable: false },
    { pubkey: userUsdc, isSigner: false, isWritable: true },
    { pubkey: vaultToken, isSigner: false, isWritable: true },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
  ], u64(500_000_000))]);

  const shots = [];
  for (let i = 1; i <= 6; i += 1) {
    shots.push({ id: i, venue: 0, side: 1, trigger: 5000, target: new PublicKey(markets[i - 1].market) });
  }
  for (let i = 7; i <= 10; i += 1) {
    shots.push({ id: i, venue: 1, side: 0, trigger: 120 + i, target: PublicKey.default });
  }
  const params = [Buffer.alloc(4)];
  params[0].writeUInt32LE(shots.length, 0);
  for (const shot of shots) {
    params.push(Buffer.concat([
      u64(shot.id), u64(500_000_000), Buffer.from([shot.venue, shot.side]), u64(shot.trigger), shot.target.toBuffer(),
    ]));
  }
  const batch = ix('batch_reserve', [
    { pubkey: user.publicKey, isSigner: true, isWritable: true },
    { pubkey: vault, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ...shots.map((shot) => ({ pubkey: reservation(shot.id), isSigner: false, isWritable: true })),
  ], Buffer.concat(params));
  await send('batch reserve 10', [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), batch]);

  for (const shot of shots) {
    const account = await connection.getAccountInfo(reservation(shot.id), 'confirmed');
    if (!account) throw new Error(`missing reservation ${shot.id}`);
    if (account.data.length !== 140) throw new Error(`bad reservation size ${account.data.length}`);
    if (account.data[96] !== shot.venue || account.data[97] !== shot.side || account.data[138] !== 0) {
      throw new Error(`bad reservation data ${shot.id}`);
    }
  }
  console.log('BATCH 10 PASSED');
}

main().catch((error) => { console.error(error); process.exit(1); });
