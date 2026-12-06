import crypto from 'node:crypto';
import bs58Module from 'bs58';

const bs58 = bs58Module.default ?? bs58Module;
const DEFAULT_RPC = process.env.SOLANA_RPC_URL || 'https://devnet.rpcpool.com';
const FALLBACK_RPC = 'https://api.devnet.solana.com';
const TOPUP_LAMPORTS = Number(process.env.SOL_FAUCET_LAMPORTS || 60_000_000);
const MIN_LAMPORTS = Number(process.env.SOL_FAUCET_MIN_LAMPORTS || 50_000_000);
const SYSTEM_PROGRAM = new Uint8Array(32);

export async function requestDemoSol(walletAddress, options = {}) {
  const owner = decodePublicKey(walletAddress);
  const rpcUrl = options.rpcUrl || DEFAULT_RPC;
  const topupLamports = options.topupLamports || TOPUP_LAMPORTS;
  const minLamports = options.minLamports || MIN_LAMPORTS;

  const current = await getBalance(rpcUrl, walletAddress);
  if (current >= minLamports) {
    return { ok: true, skipped: true, sol: current / 1_000_000_000 };
  }

  const secret = options.secret || process.env.SOL_FAUCET_SECRET_KEY;
  if (!secret) throw Object.assign(new Error('SOL faucet is not configured'), { status: 503 });
  const payer = payerFromSecret(secret);
  const payerBalance = await getBalance(rpcUrl, payer.address);
  if (payerBalance < topupLamports + 10_000) {
    throw Object.assign(new Error('SOL faucet is temporarily empty'), { status: 503 });
  }

  const blockhash = await getLatestBlockhash(rpcUrl);
  const message = buildTransferMessage(payer.publicKey, owner, blockhash, topupLamports);
  const signatureBytes = crypto.sign(null, message, payer.privateKey);
  const raw = Buffer.concat([shortvec(1), signatureBytes, message]);
  const signature = await rpc(rpcUrl, 'sendTransaction', [
    raw.toString('base64'),
    { encoding: 'base64', preflightCommitment: 'confirmed', skipPreflight: false },
  ]);
  await waitForConfirmation(rpcUrl, signature);
  return { ok: true, signature, lamports: topupLamports, sol: topupLamports / 1_000_000_000 };
}

function payerFromSecret(secret) {
  const trimmed = String(secret).trim();
  const bytes = trimmed.startsWith('[')
    ? Uint8Array.from(JSON.parse(trimmed))
    : bs58.decode(trimmed);
  if (bytes.length !== 64) throw new Error('Faucet secret must be a 64-byte Solana keypair');
  const seed = Buffer.from(bytes.slice(0, 32));
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32);
  return { privateKey, publicKey, address: bs58.encode(publicKey) };
}

function decodePublicKey(address) {
  const bytes = bs58.decode(String(address || '').trim());
  if (bytes.length !== 32) throw Object.assign(new Error('Invalid wallet address'), { status: 400 });
  return Buffer.from(bytes);
}

function buildTransferMessage(payer, recipient, blockhash, lamports) {
  const blockhashBytes = bs58.decode(blockhash);
  if (blockhashBytes.length !== 32) throw new Error('Invalid blockhash from RPC');
  const data = Buffer.alloc(12);
  data.writeUInt32LE(2, 0);
  data.writeBigUInt64LE(BigInt(lamports), 4);
  return Buffer.concat([
    Buffer.from([1, 0, 1]),
    shortvec(3), payer, recipient, SYSTEM_PROGRAM,
    blockhashBytes,
    shortvec(1),
    Buffer.from([2]),
    shortvec(2), Buffer.from([0, 1]),
    shortvec(data.length), data,
  ]);
}

function shortvec(value) {
  const out = [];
  let n = value;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>= 7;
  }
  out.push(n);
  return Buffer.from(out);
}

async function getBalance(rpcUrl, address) {
  const result = await rpc(rpcUrl, 'getBalance', [address, { commitment: 'confirmed' }]);
  return Number(result?.value ?? 0);
}

async function getLatestBlockhash(rpcUrl) {
  const result = await rpc(rpcUrl, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const blockhash = result?.value?.blockhash;
  if (!blockhash) throw new Error('RPC did not return a blockhash');
  return blockhash;
}

async function waitForConfirmation(rpcUrl, signature, timeoutMs = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const result = await rpc(rpcUrl, 'getSignatureStatuses', [[signature], { searchTransactionHistory: false }]);
    const status = result?.value?.[0];
    if (status?.err) throw new Error(`SOL transfer failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  throw new Error('SOL transfer confirmation timed out');
}

async function rpc(rpcUrl, method, params) {
  const urls = rpcUrl === DEFAULT_RPC ? [DEFAULT_RPC, FALLBACK_RPC] : [rpcUrl];
  let lastError;
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const text = await response.text();
      let body;
      try { body = JSON.parse(text); } catch { throw new Error(`RPC returned ${response.status}`); }
      if (!response.ok || body.error) {
        const message = body?.error?.message || `RPC returned ${response.status}`;
        const rateLimited = response.status === 429 || /rate limit/i.test(message);
        throw Object.assign(new Error(message), { rateLimited });
      }
      return body.result;
    } catch (error) {
      lastError = error;
      if (!error?.rateLimited) break;
    }
  }
  throw lastError;
}
