// ShotStack permissionless keeper.
//
// Watches every open pm-AMM reservation on the ShotStack program and fires
// `settle_predict` as soon as the market crosses that shot's trigger. Settlement
// is permissionless — the vault PDA signs the swap, the winner receives the
// outcome tokens, and the epoch bump invalidates every rival shot atomically.
//
// Run:
//   KEEPER_KEYPAIR=/path/to/keypair.json node keeper.mjs
//
// Env:
//   RPC_URL          (default https://devnet.rpcpool.com)
//   KEEPER_KEYPAIR   (default ~/.config/solana/id.json)
//   INTERVAL_MS      (default 20000)
//   MARKETS_FILE     (default ../app/src/markets.json)
//   DRY_RUN=1        log eligible shots without sending

import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  PmAmmClient,
  SWAP_FEE_BPS,
  estimateSwapOutput,
  i80f48ToNumber,
  priceFromReserves,
} from '@pm-amm/sdk';
import bs58 from 'bs58';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RPC = process.env.RPC_URL || 'https://devnet.rpcpool.com';
const KEYPAIR_PATH =
  process.env.KEEPER_KEYPAIR || path.join(os.homedir(), '.config/solana/id.json');
const INTERVAL = Number(process.env.INTERVAL_MS || 20_000);
const DRY_RUN = process.env.DRY_RUN === '1';

const PROGRAM_ID = new PublicKey('CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr');
const PM_AMM = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const DAO = new PublicKey('4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph');

const connection = new Connection(RPC, 'confirmed');
const pmClient = new PmAmmClient({ connection, programId: PM_AMM });

const disc = (name) => crypto.createHash('sha256').update(name).digest().subarray(0, 8);
const DISC = {
  settlePredict: disc('global:settle_predict'),
  reservation: disc('account:Reservation'),
};
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const ata = (mint, owner, offCurve = false) =>
  getAssociatedTokenAddressSync(mint, owner, offCurve);

function parseReservation(data) {
  return {
    vault: new PublicKey(data.subarray(8, 40)),
    owner: new PublicKey(data.subarray(40, 72)),
    resId: data.readBigUInt64LE(72),
    epoch: data.readBigUInt64LE(80),
    amount: data.readBigUInt64LE(88),
    venue: data[96],
    side: data[97],
    triggerPrice: data.readBigUInt64LE(98),
    targetMarket: new PublicKey(data.subarray(106, 138)),
    status: data[138],
  };
}

function parseVault(data) {
  return {
    authority: new PublicKey(data.subarray(8, 40)),
    usdcMint: new PublicKey(data.subarray(40, 72)),
    vaultToken: new PublicKey(data.subarray(72, 104)),
    epoch: data.readBigUInt64LE(104),
  };
}

const marketsFile =
  process.env.MARKETS_FILE || path.join(__dirname, '..', 'app', 'src', 'markets.json');
const marketsByAddress = new Map(
  JSON.parse(fs.readFileSync(marketsFile, 'utf8')).map((m) => [m.market, m]),
);

async function liveMarket(marketAddress) {
  const info = await connection.getAccountInfo(new PublicKey(marketAddress), 'confirmed');
  if (!info) return null;
  const m = pmClient.program.coder.accounts.decode('market', info.data);
  const now = Math.floor(Date.now() / 1000);
  const lEff = i80f48ToNumber(m.lZero) * Math.sqrt(Math.max(Number(m.endTs.toString()) - now, 1));
  const reserveYes = i80f48ToNumber(m.reserveYes);
  const reserveNo = i80f48ToNumber(m.reserveNo);
  const prob = priceFromReserves(reserveYes, reserveNo, lEff);
  return {
    reserveYes,
    reserveNo,
    lEff,
    prob: Number.isFinite(prob) ? prob : 0,
  };
}

function quoteMinOutput(reservation, live) {
  if (!live || live.lEff <= 0 || live.reserveYes <= 0 || live.reserveNo <= 0) return 0n;
  const side = reservation.side === 1 ? 'yes' : 'no';
  const quote = estimateSwapOutput(
    live.reserveYes,
    live.reserveNo,
    live.lEff,
    Number(reservation.amount),
    side,
  );
  if (!Number.isFinite(quote.output) || quote.output <= 0) return 0n;
  const net = quote.output * (1 - SWAP_FEE_BPS / 10_000) * 0.98;
  return BigInt(Math.max(0, Math.floor(net)));
}

async function settle(reservation, vault, market, live, keeper) {
  const yesMint = new PublicKey(market.yesMint);
  const noMint = new PublicKey(market.noMint);
  const creator = new PublicKey(market.authority);
  const vaultYes = ata(yesMint, reservation.vault, true);
  const vaultNo = ata(noMint, reservation.vault, true);
  const ownerYes = ata(yesMint, reservation.owner);
  const ownerNo = ata(noMint, reservation.owner);
  const creatorUsdc = ata(USDC, creator);
  const daoUsdc = ata(USDC, DAO, true);

  const ixs = [];
  const missing = [
    [ownerYes, yesMint, reservation.owner],
    [ownerNo, noMint, reservation.owner],
    [vaultYes, yesMint, reservation.vault],
    [vaultNo, noMint, reservation.vault],
    [creatorUsdc, USDC, creator],
    [daoUsdc, USDC, DAO],
  ];
  const infos = await connection.getMultipleAccountsInfo(missing.map((m) => m[0]), 'confirmed');
  const createIxs = missing
    .filter((_, i) => !infos[i])
    .map(([address, mint, owner]) =>
      createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, address, owner, mint),
    );
  if (createIxs.length) ixs.push(...createIxs);

  const trigger = reservation.triggerPrice;
  const liveBps = Math.round(live ? live.prob * 10_000 : 0);
  const price = BigInt(Math.max(Number(trigger), liveBps));
  const minOutput = quoteMinOutput(reservation, live);

  ixs.push(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: reservation.vault, isSigner: false, isWritable: true },
        { pubkey: pda([Buffer.from('res'), reservation.vault.toBuffer(), u64(reservation.resId)]), isSigner: false, isWritable: true },
        { pubkey: vault.vaultToken, isSigner: false, isWritable: true },
        { pubkey: vaultYes, isSigner: false, isWritable: true },
        { pubkey: vaultNo, isSigner: false, isWritable: true },
        { pubkey: ownerYes, isSigner: false, isWritable: true },
        { pubkey: ownerNo, isSigner: false, isWritable: true },
        { pubkey: reservation.targetMarket, isSigner: false, isWritable: true },
        { pubkey: vault.usdcMint, isSigner: false, isWritable: false },
        { pubkey: yesMint, isSigner: false, isWritable: true },
        { pubkey: noMint, isSigner: false, isWritable: true },
        { pubkey: new PublicKey(market.marketVault), isSigner: false, isWritable: true },
        { pubkey: daoUsdc, isSigner: false, isWritable: true },
        { pubkey: creatorUsdc, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: PM_AMM, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from(DISC.settlePredict), u64(price), u64(minOutput)]),
    }),
  );

  const tx = new Transaction().add(...ixs);
  tx.feePayer = keeper.publicKey;
  if (DRY_RUN) {
    console.log(`[dry] would settle res ${reservation.resId} price ${price} minOut ${minOutput}`);
    return null;
  }
  return sendAndConfirmTransaction(connection, tx, [keeper], { commitment: 'confirmed' });
}

function liveProBps(live) {
  return live ? live.prob * 10_000 : 0;
}

(async () => {
  const keeper = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR_PATH, 'utf8'))),
  );
  console.log(
    `keeper ${keeper.publicKey.toBase58()} · program ${PROGRAM_ID.toBase58()} · rpc ${RPC} · interval ${INTERVAL}ms${DRY_RUN ? ' · dry' : ''}`,
  );

  let loop = 0;
  for (;;) {
    loop += 1;
    const started = Date.now();
    let open = 0;
    let settled = 0;
    let skipped = 0;
    try {
      const bridge = await connection.getProgramAccounts(PROGRAM_ID, {
        filters: [{ memcmp: { offset: 0, bytes: bs58.encode(DISC.reservation) } }],
        dataSlice: { offset: 0, length: 140 },
      });
      const vaultCache = new Map();
      for (const { pubkey, account } of bridge) {
        let r;
        try {
          r = parseReservation(account.data);
        } catch {
          continue;
        }
        if (r.status !== 0 || r.venue !== 0) continue;
        open += 1;

        let vault = vaultCache.get(r.vault.toBase58());
        if (!vault) {
          const vi = await connection.getAccountInfo(r.vault, 'confirmed');
          if (!vi) continue;
          vault = parseVault(vi.data);
          vaultCache.set(r.vault.toBase58(), vault);
        }
        if (r.epoch !== vault.epoch) {
          skipped += 1;
          continue;
        }
        const market = marketsByAddress.get(r.targetMarket.toBase58());
        if (!market) continue;
        const live = await liveMarket(r.targetMarket.toBase58());
        const liveBps = Math.round(liveProBps(live));
        if (liveBps < Number(r.triggerPrice)) {
          skipped += 1;
          continue;
        }
        try {
          const sig = await settle(r, vault, market, live, keeper);
          if (sig) {
            settled += 1;
            console.log(
              `settled res ${r.resId} owner ${r.owner.toBase58()} · trigger ${r.triggerPrice} · live ${liveBps} · ${sig}`,
            );
          }
        } catch (e) {
          console.log(`settle failed res ${r.resId}: ${String(e.message || e).slice(0, 180)}`);
        }
      }
      console.log(
        `[${new Date().toISOString()}] loop ${loop} · open ${open} · eligible settled ${settled} · waiting ${skipped} · ${Date.now() - started}ms`,
      );
    } catch (e) {
      console.log(`loop error: ${String(e.message || e).slice(0, 200)}`);
    }
    await new Promise((r) => setTimeout(r, INTERVAL));
  }
})();
