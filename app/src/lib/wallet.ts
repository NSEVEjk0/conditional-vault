import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { getAssociatedTokenAddressSync, getAccount } from '@solana/spl-token';
import bs58 from 'bs58';
import { FAUCET_URL, RPC_URL, SOL_FAUCET_URL, USDC_MINT } from './constants';

const STORAGE_KEY = 'shotstack-burner-v1';
// The serverless proxy shares one egress IP, which the PREDICT faucet can
// rate-limit; the browser-side fallback uses the judge's own IP (CORS: *).
const PREDICT_FAUCET_DIRECT = 'https://pm-amm-devnet.vercel.app/api/faucet';
export const connection = new Connection(RPC_URL, 'confirmed');

// Retry a flaky public-RPC call on 429/rate-limit with backoff.
export async function withRpcRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (e) {
      last = e;
      const msg = String((e as { message?: string })?.message || e);
      const retryable = /429|too many|rate.?limit|timeout|blockhash/i.test(msg);
      if (!retryable && i >= 1) throw e;
      await new Promise((r) => setTimeout(r, 350 * (i + 1)));
    }
  }
  throw last;
}

export type Balances = {
  sol: number;
  usdc: number;
  usdcRaw: bigint;
};

export function loadOrCreateBurner(): Keypair {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      const kp = Keypair.fromSecretKey(bs58.decode(saved));
      if (kp.secretKey.length === 64) return kp;
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }
  const kp = Keypair.generate();
  localStorage.setItem(STORAGE_KEY, bs58.encode(kp.secretKey));
  return kp;
}

export function resetBurner(): Keypair {
  localStorage.removeItem(STORAGE_KEY);
  return loadOrCreateBurner();
}

export function importBurner(secret: string): Keypair {
  const kp = Keypair.fromSecretKey(bs58.decode(secret.trim()));
  localStorage.setItem(STORAGE_KEY, bs58.encode(kp.secretKey));
  return kp;
}

export function exportBurner(kp: Keypair): string {
  return bs58.encode(kp.secretKey);
}

export function userUsdcAta(owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(USDC_MINT, owner);
}

export async function getBalances(owner: PublicKey): Promise<Balances> {
  const [lamports, token] = await Promise.all([
    withRpcRetry(() => connection.getBalance(owner, 'confirmed')),
    getAccount(connection, userUsdcAta(owner), 'confirmed').catch(() => null),
  ]);
  const usdcRaw = token?.amount ?? 0n;
  return {
    sol: lamports / LAMPORTS_PER_SOL,
    usdc: Number(usdcRaw) / 1_000_000,
    usdcRaw,
  };
}

export async function ensureFunded(owner: PublicKey): Promise<{ balances: Balances; faucetSignature?: string; solSignature?: string }> {
  let balances = await getBalances(owner);
  const needsUsdc = balances.usdcRaw < 50_000_000n;
  const needsSol = balances.sol < 0.05;
  if (!needsUsdc && !needsSol) return { balances };

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const post = async (url: string, network: string, fallbackUrl?: string) => {
    const attempt = async (target: string) => {
      let lastErr: unknown = null;
      for (let i = 0; i < 3; i++) {
        try {
          const res = await fetch(target, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ wallet: owner.toBase58() }),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            lastErr = new Error(body.error || `${network} faucet returned ${res.status}`);
            if (res.status === 429 || res.status >= 500) { await sleep(900 * (i + 1)); continue; }
            throw lastErr;
          }
          if (body.signature) await waitForConfirmation(body.signature);
          return body as { signature?: string };
        } catch (e) {
          lastErr = e;
          await sleep(900 * (i + 1));
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(`${network} faucet unavailable`);
    };
    try {
      return await attempt(url);
    } catch (e) {
      if (!fallbackUrl) throw e;
      return attempt(fallbackUrl);
    }
  };

  // Tolerate one faucet failing — the app still boots and retries in the UI.
  const settled = await Promise.allSettled([
    needsUsdc ? post(FAUCET_URL, 'mUSDC', PREDICT_FAUCET_DIRECT) : Promise.resolve(null),
    needsSol ? post(SOL_FAUCET_URL, 'SOL') : Promise.resolve(null),
  ]);
  const usdcFaucet = settled[0].status === 'fulfilled' ? settled[0].value : null;
  const solFaucet = settled[1].status === 'fulfilled' ? settled[1].value : null;
  balances = await getBalances(owner);
  return {
    balances,
    faucetSignature: usdcFaucet?.signature,
    solSignature: solFaucet?.signature,
  };
}

export async function sendTx(
  payer: Keypair,
  instructions: TransactionInstruction[],
  opts: { signers?: Keypair[]; computeUnits?: number } = {},
): Promise<string> {
  const tx = new Transaction();
  if (opts.computeUnits) {
    tx.add(
      new TransactionInstruction({
        programId: new PublicKey('ComputeBudget111111111111111111111111111111'),
        keys: [],
        data: Buffer.from([2, ...u32(opts.computeUnits)]),
      }),
    );
  }
  instructions.forEach((ix) => tx.add(ix));
  tx.feePayer = payer.publicKey;
  const latest = await connection.getLatestBlockhash('confirmed');
  tx.recentBlockhash = latest.blockhash;
  tx.sign(payer, ...(opts.signers ?? []));
  const raw = tx.serialize();
  if (raw.length > 1232) throw new Error(`Transaction is ${raw.length} bytes; Solana's limit is 1232.`);
  const signature = await withRpcRetry(() => connection.sendRawTransaction(raw, {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
  }));
  await waitForConfirmation(signature);
  return signature;
}

async function waitForConfirmation(signature: string, timeoutMs = 60_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const { value } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: false });
      const status = value[0];
      if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
      if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Transaction failed')) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_250));
  }
  throw new Error('Transaction confirmation timed out');
}

function u32(n: number): number[] {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return Array.from(b);
}
