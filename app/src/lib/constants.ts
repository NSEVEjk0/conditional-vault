import { PublicKey } from '@solana/web3.js';

export const RPC_URL = import.meta.env.VITE_RPC_URL || 'https://devnet.rpcpool.com';
export const PROGRAM_ID = new PublicKey('CKarDbXtbs71oJT9PqzwjwPCbGLjfxGdtwKwjw8fQmqr');
export const PM_AMM_PROGRAM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
export const PERPS_PROGRAM_ID = new PublicKey('31qdjiZnybULTWxgkNHiR5MT3KSQ695FUdtMAfpWGiuD');
export const PERPS_LEVERAGE_BPS = 50_000;

export function perpsMarketPda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('market'), mint.toBuffer()], PERPS_PROGRAM_ID)[0];
}

export function perpsMarketVaultPda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('market_vault'), mint.toBuffer()], PERPS_PROGRAM_ID)[0];
}
export const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
export const PROTOCOL_DAO = new PublicKey('4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph');
export const FAUCET_URL = '/api/usdc-faucet';
export const SOL_FAUCET_URL = import.meta.env.VITE_SOL_FAUCET_URL || '/api/sol-faucet';
export const TOKEN_DECIMALS = 6;
export const SHOT_COUNT = 10;
export const MAX_BATCH = 10;

export const DISC = {
  initialize: Uint8Array.from([175, 175, 109, 31, 13, 152, 155, 237]),
  deposit: Uint8Array.from([242, 35, 198, 137, 82, 225, 242, 182]),
  reserve: Uint8Array.from([92, 99, 244, 209, 28, 65, 213, 157]),
  batchReserve: Uint8Array.from([65, 236, 112, 38, 237, 7, 127, 159]),
  settle: Uint8Array.from([175, 42, 185, 87, 144, 131, 102, 212]),
  settlePredict: Uint8Array.from([11, 125, 222, 245, 24, 93, 39, 243]),
  closePerp: Uint8Array.from([195, 141, 61, 39, 139, 229, 112, 245]),
  reclaimRent: Uint8Array.from([218, 200, 19, 197, 227, 89, 192, 22]),
} as const;

export const SOLSCAN = {
  tx: (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`,
  account: (key: string) => `https://solscan.io/account/${key}?cluster=devnet`,
};
