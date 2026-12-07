import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  DISC,
  MAX_BATCH,
  PERPS_PROGRAM_ID,
  PM_AMM_PROGRAM_ID,
  PROGRAM_ID,
  PROTOCOL_DAO,
  USDC_MINT,
  perpsMarketPda,
  perpsMarketVaultPda,
} from './constants';
import { connection, userUsdcAta, withRpcRetry } from './wallet';
import type { ShotTemplate } from './shots';
import { marketByKey } from './markets';

export type VaultState = {
  address: string;
  authority: string;
  usdcMint: string;
  vaultToken: string;
  epoch: bigint;
  bump: number;
};

export type ReservationState = {
  address: string;
  vault: string;
  owner: string;
  resId: bigint;
  epoch: bigint;
  amount: bigint;
  venue: number;
  side: number;
  triggerPrice: bigint;
  targetMarket: string;
  status: number;
  bump: number;
};

export type VaultSnapshot = {
  vault: VaultState;
  reservations: Record<number, ReservationState | null>;
  vaultBalance: bigint;
};

export function vaultPda(authority: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('vault'), authority.toBuffer()], PROGRAM_ID)[0];
}

export function vaultTokenPda(authority: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('vault_token'), authority.toBuffer()], PROGRAM_ID)[0];
}

export function reservationPda(vault: PublicKey, id: number | bigint): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('res'), vault.toBuffer(), u64(id)],
    PROGRAM_ID,
  )[0];
}

export function parseVault(address: PublicKey, data: Uint8Array): VaultState {
  return {
    address: address.toBase58(),
    authority: pubkeyAt(data, 8).toBase58(),
    usdcMint: pubkeyAt(data, 40).toBase58(),
    vaultToken: pubkeyAt(data, 72).toBase58(),
    epoch: u64At(data, 104),
    bump: data[112],
  };
}

export function parseReservation(address: PublicKey, data: Uint8Array): ReservationState {
  return {
    address: address.toBase58(),
    vault: pubkeyAt(data, 8).toBase58(),
    owner: pubkeyAt(data, 40).toBase58(),
    resId: u64At(data, 72),
    epoch: u64At(data, 80),
    amount: u64At(data, 88),
    venue: data[96],
    side: data[97],
    triggerPrice: u64At(data, 98),
    targetMarket: pubkeyAt(data, 106).toBase58(),
    status: data[138],
    bump: data[139],
  };
}

export async function loadVaultSnapshot(authority: PublicKey, ids: number[]): Promise<VaultSnapshot | null> {
  const vaultAddress = vaultPda(authority);
  const vaultInfo = await withRpcRetry(() => connection.getAccountInfo(vaultAddress, 'confirmed'));
  if (!vaultInfo || !vaultInfo.owner.equals(PROGRAM_ID)) return null;
  const vault = parseVault(vaultAddress, vaultInfo.data);
  const resAddresses = ids.map((id) => reservationPda(vaultAddress, id));
  const infos = await withRpcRetry(() => connection.getMultipleAccountsInfo([vaultTokenPda(authority), ...resAddresses], 'confirmed'));
  const vaultTokenInfo = infos[0];
  const reservations: Record<number, ReservationState | null> = {};
  ids.forEach((id, index) => {
    const info = infos[index + 1];
    reservations[id] = info && info.owner.equals(PROGRAM_ID) ? parseReservation(resAddresses[index], info.data) : null;
  });
  let vaultBalance = 0n;
  if (vaultTokenInfo) {
    // SPL token amount is a u64 at offset 64.
    vaultBalance = u64At(vaultTokenInfo.data, 64);
  }
  return { vault, reservations, vaultBalance };
}

export function initializeIx(authority: PublicKey): TransactionInstruction {
  return ix('initialize', [
    meta(authority, true, true),
    meta(USDC_MINT, false, false),
    meta(vaultPda(authority), false, true),
    meta(vaultTokenPda(authority), false, true),
    meta(TOKEN_PROGRAM_ID, false, false),
    meta(SystemProgram.programId, false, false),
  ]);
}

export function depositIx(authority: PublicKey, amount: bigint): TransactionInstruction {
  return ix(
    'deposit',
    [
      meta(authority, true, true),
      meta(vaultPda(authority), false, false),
      meta(userUsdcAta(authority), false, true),
      meta(vaultTokenPda(authority), false, true),
      meta(TOKEN_PROGRAM_ID, false, false),
    ],
    u64(amount),
  );
}

export function batchReserveIx(
  authority: PublicKey,
  vaultAddress: PublicKey,
  shots: ShotTemplate[],
  amount: bigint,
): TransactionInstruction {
  if (shots.length === 0 || shots.length > MAX_BATCH) throw new Error('Choose 1–10 shots');
  const params = shots.map((shot) => {
    const target = shot.kind === 'predict' ? new PublicKey(marketByKey(shot.marketKey!).market) : PublicKey.default;
    return Buffer.concat([
      u64(shot.id),
      u64(amount),
      Buffer.from([shot.kind === 'predict' ? 0 : 1, shot.side]),
      u64(shot.trigger),
      target.toBuffer(),
    ]);
  });
  const data = Buffer.concat([Buffer.from(DISC.batchReserve), u32(shots.length), ...params]);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      meta(authority, true, true),
      meta(vaultAddress, false, false),
      meta(SystemProgram.programId, false, false),
      ...shots.map((shot) => meta(reservationPda(vaultAddress, shot.id), false, true)),
    ],
    data,
  });
}

export function perpsPositionPda(vault: PublicKey, resId: bigint): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('position'), vault.toBuffer(), u64(resId)],
    PERPS_PROGRAM_ID,
  )[0];
}

export function settleIx(
  vault: VaultState,
  reservation: ReservationState,
  authority: PublicKey,
  price: bigint,
): TransactionInstruction {
  const vaultKey = new PublicKey(vault.address);
  const mint = new PublicKey(vault.usdcMint);
  return ix(
    'settle',
    [
      meta(vaultKey, false, true),
      meta(new PublicKey(reservation.address), false, true),
      meta(new PublicKey(vault.vaultToken), false, true),
      meta(PERPS_PROGRAM_ID, false, false),
      meta(perpsMarketPda(mint), false, true),
      meta(perpsMarketVaultPda(mint), false, true),
      meta(perpsPositionPda(vaultKey, BigInt(reservation.resId)), false, true),
      meta(authority, false, false),
      meta(authority, true, true),
      meta(TOKEN_PROGRAM_ID, false, false),
      meta(SystemProgram.programId, false, false),
    ],
    u64(price),
  );
}

export function closePerpIx(
  vault: VaultState,
  reservation: ReservationState,
  authority: PublicKey,
  exitPrice: bigint,
): TransactionInstruction {
  const vaultKey = new PublicKey(vault.address);
  const mint = new PublicKey(vault.usdcMint);
  return ix(
    'closePerp',
    [
      meta(vaultKey, false, false),
      meta(new PublicKey(reservation.address), false, false),
      meta(PERPS_PROGRAM_ID, false, false),
      meta(perpsMarketPda(mint), false, true),
      meta(perpsMarketVaultPda(mint), false, true),
      meta(perpsPositionPda(vaultKey, BigInt(reservation.resId)), false, true),
      meta(new PublicKey(vault.vaultToken), false, true),
      meta(userUsdcAta(authority), false, true),
      meta(TOKEN_PROGRAM_ID, false, false),
    ],
    u64(exitPrice),
  );
}

export type PredictSettlementAccounts = {
  vault: VaultState;
  reservation: ReservationState;
  authority: PublicKey;
  marketKey: string;
  minOutput: bigint;
  price: bigint;
};

export function settlePredictIx(accounts: PredictSettlementAccounts): TransactionInstruction {
  const { vault, reservation, authority, marketKey, minOutput, price } = accounts;
  const market = marketByKey(marketKey);
  const yesMint = new PublicKey(market.yesMint);
  const noMint = new PublicKey(market.noMint);
  const vaultAddress = new PublicKey(vault.address);
  const vaultToken = new PublicKey(vault.vaultToken);
  const vaultYes = getAssociatedTokenAddressSync(yesMint, vaultAddress, true);
  const vaultNo = getAssociatedTokenAddressSync(noMint, vaultAddress, true);
  const ownerYes = getAssociatedTokenAddressSync(yesMint, authority);
  const ownerNo = getAssociatedTokenAddressSync(noMint, authority);
  const creatorUsdc = getAssociatedTokenAddressSync(USDC_MINT, new PublicKey(market.authority));
  const daoUsdc = getAssociatedTokenAddressSync(USDC_MINT, PROTOCOL_DAO, true);
  return ix(
    'settlePredict',
    [
      meta(vaultAddress, false, true),
      meta(new PublicKey(reservation.address), false, true),
      meta(vaultToken, false, true),
      meta(vaultYes, false, true),
      meta(vaultNo, false, true),
      meta(ownerYes, false, true),
      meta(ownerNo, false, true),
      meta(new PublicKey(market.market), false, true),
      meta(USDC_MINT, false, false),
      meta(yesMint, false, true),
      meta(noMint, false, true),
      meta(new PublicKey(market.marketVault), false, true),
      meta(daoUsdc, false, true),
      meta(creatorUsdc, false, true),
      meta(TOKEN_PROGRAM_ID, false, false),
      meta(PM_AMM_PROGRAM_ID, false, false),
    ],
    Buffer.concat([u64(price), u64(minOutput)]),
  );
}

export function reclaimRentIx(
  authority: PublicKey,
  vaultAddress: PublicKey,
  stale: PublicKey[],
): TransactionInstruction {
  return ix(
    'reclaimRent',
    [
      meta(authority, true, true),
      meta(vaultAddress, false, false),
      ...stale.map((address) => meta(address, false, true)),
    ],
  );
}

function ix(name: keyof typeof DISC, keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[], data: Uint8Array = Buffer.alloc(0)): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys,
    data: Buffer.concat([Buffer.from(DISC[name]), data]),
  });
}

function meta(pubkey: PublicKey, isSigner: boolean, isWritable: boolean) {
  return { pubkey, isSigner, isWritable };
}

function u64(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

function u64At(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset + offset, 8).getBigUint64(0, true);
}

function pubkeyAt(data: Uint8Array, offset: number): PublicKey {
  return new PublicKey(data.slice(offset, offset + 32));
}
