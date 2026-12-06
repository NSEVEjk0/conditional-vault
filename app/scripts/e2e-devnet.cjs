const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey,
  SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} = require('@solana/web3.js');
const {
  TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction,
  getAccount, getAssociatedTokenAddressSync,
} = require('@solana/spl-token');

const RPC = process.env.DEVNET_RPC || 'https://devnet.rpcpool.com';
const FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
const PROGRAM_ID = new PublicKey('FmLBu9AS15LbovvYosFnZvByHyn25cjsMfgAx2aRbPUS');
const PM_AMM = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const DAO = new PublicKey('4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph');
const PAYER_PATH = process.env.DEVNET_PAYER_KEYPAIR || '/root/scoutvault/.local/keys/deployer-keypair.json';
const MARKETS_PATH = process.env.MARKETS_FILE || path.resolve(__dirname, '../src/markets.json');

const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(PAYER_PATH, 'utf8'))));
const markets = JSON.parse(fs.readFileSync(MARKETS_PATH, 'utf8'));
const connection = new Connection(RPC, 'confirmed');
const user = Keypair.generate();
const disc = (name) => crypto.createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const ata = (mint, owner, offCurve = false) => getAssociatedTokenAddressSync(mint, owner, offCurve);
const ix = (name, keys, data = Buffer.alloc(0)) => new TransactionInstruction({
  programId: PROGRAM_ID, keys, data: Buffer.concat([disc(name), data]),
});
const vault = pda([Buffer.from('vault'), user.publicKey.toBuffer()]);
const vaultToken = pda([Buffer.from('vault_token'), user.publicKey.toBuffer()]);
const userUsdc = ata(USDC, user.publicKey);
const reservation = (id) => pda([Buffer.from('res'), vault.toBuffer(), u64(id)]);

async function send(label, instructions, signers = [user]) {
  const tx = new Transaction().add(...instructions);
  const signature = await sendAndConfirmTransaction(connection, tx, signers, { commitment: 'confirmed' });
  console.log(`${label}: ${signature}`);
  return signature;
}

async function tokenAmount(address) {
  try { return (await getAccount(connection, address, 'confirmed')).amount; } catch { return 0n; }
}

async function main() {
  console.log('user:', user.publicKey.toBase58());
  console.log('vault:', vault.toBase58());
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
  console.log('faucet:', faucet.signature, 'mUSDC', await tokenAmount(userUsdc));

  const market = markets[0];
  const marketKey = new PublicKey(market.market);
  const yesMint = new PublicKey(market.yesMint);
  const noMint = new PublicKey(market.noMint);
  const pmVault = new PublicKey(market.marketVault);
  const userYes = ata(yesMint, user.publicKey);
  const userNo = ata(noMint, user.publicKey);
  const vaultYes = ata(yesMint, vault, true);
  const vaultNo = ata(noMint, vault, true);
  const creatorUsdc = ata(USDC, new PublicKey(market.authority));
  const daoUsdc = ata(USDC, DAO, true);

  await send('create token accounts', [
    createAssociatedTokenAccountIdempotentInstruction(user.publicKey, userYes, user.publicKey, yesMint),
    createAssociatedTokenAccountIdempotentInstruction(user.publicKey, userNo, user.publicKey, noMint),
    createAssociatedTokenAccountIdempotentInstruction(user.publicKey, vaultYes, vault, yesMint),
    createAssociatedTokenAccountIdempotentInstruction(user.publicKey, vaultNo, vault, noMint),
    createAssociatedTokenAccountIdempotentInstruction(user.publicKey, daoUsdc, DAO, USDC),
  ]);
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

  const reserve = (id, venue, side, trigger, target) => ix('reserve', [
    { pubkey: user.publicKey, isSigner: true, isWritable: true },
    { pubkey: vault, isSigner: false, isWritable: false },
    { pubkey: reservation(id), isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ], Buffer.concat([u64(id), u64(500_000_000), Buffer.from([venue, side]), u64(trigger), target.toBuffer()]));
  await send('reserve prediction + perp', [
    reserve(1, 0, 1, 4500, marketKey),
    reserve(2, 1, 0, 200, PublicKey.default),
  ]);

  await send('settle_predict via pm-AMM CPI', [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    ix('settle_predict', [
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: reservation(1), isSigner: false, isWritable: true },
      { pubkey: vaultToken, isSigner: false, isWritable: true },
      { pubkey: vaultYes, isSigner: false, isWritable: true },
      { pubkey: vaultNo, isSigner: false, isWritable: true },
      { pubkey: userYes, isSigner: false, isWritable: true },
      { pubkey: userNo, isSigner: false, isWritable: true },
      { pubkey: marketKey, isSigner: false, isWritable: true },
      { pubkey: USDC, isSigner: false, isWritable: false },
      { pubkey: yesMint, isSigner: false, isWritable: true },
      { pubkey: noMint, isSigner: false, isWritable: true },
      { pubkey: pmVault, isSigner: false, isWritable: true },
      { pubkey: daoUsdc, isSigner: false, isWritable: true },
      { pubkey: creatorUsdc, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: PM_AMM, isSigner: false, isWritable: false },
    ], Buffer.concat([u64(6500), u64(0)])),
  ]);

  let staleRejected = false;
  try {
    await send('settle stale perp', [ix('settle', [
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: reservation(2), isSigner: false, isWritable: true },
      { pubkey: vaultToken, isSigner: false, isWritable: true },
      { pubkey: userUsdc, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ], u64(999))]);
  } catch (error) {
    const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
    staleRejected = /InvalidEpoch|0x1774|6004/.test(text);
    console.log('stale rejected:', staleRejected, String(error.message).split('\n')[0]);
  }

  const vaultInfo = await connection.getAccountInfo(vault, 'confirmed');
  const epoch = vaultInfo.data.readBigUInt64LE(104);
  const userYesBalance = await tokenAmount(userYes);
  const vaultUsdcBalance = await tokenAmount(vaultToken);
  const vaultYesBalance = await tokenAmount(vaultYes);
  console.log('epoch:', epoch.toString(), 'user YES:', userYesBalance.toString(), 'vault USDC:', vaultUsdcBalance.toString(), 'vault YES:', vaultYesBalance.toString());
  if (epoch !== 1n || userYesBalance <= 0n || vaultUsdcBalance !== 0n || vaultYesBalance !== 0n || !staleRejected) {
    throw new Error('prediction settlement invariant failed');
  }

  const beforeRent = await connection.getBalance(user.publicKey, 'confirmed');
  await send('reclaim rent', [ix('reclaim_rent', [
    { pubkey: user.publicKey, isSigner: true, isWritable: true },
    { pubkey: vault, isSigner: false, isWritable: false },
    { pubkey: reservation(1), isSigner: false, isWritable: true },
    { pubkey: reservation(2), isSigner: false, isWritable: true },
  ])]);
  const afterRent = await connection.getBalance(user.publicKey, 'confirmed');
  const r1 = await connection.getAccountInfo(reservation(1), 'confirmed');
  const r2 = await connection.getAccountInfo(reservation(2), 'confirmed');
  console.log('reclaim lamports:', (afterRent - beforeRent).toString(), 'r1 exists:', !!r1, 'r2 exists:', !!r2);
  if (r1 || r2 || afterRent <= beforeRent) throw new Error('rent reclaim failed');
  console.log('DEVNET PREDICT + RECLAIM PASSED');
}

main().catch((error) => { console.error(error); process.exit(1); });
