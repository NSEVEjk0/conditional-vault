import { requestDemoSol } from './_sol-faucet-core.js';

const recent = new Map();

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  let wallet = req.body?.wallet;
  if (typeof req.body === 'string') {
    try { wallet = JSON.parse(req.body).wallet; } catch { /* handled below */ }
  }
  wallet = String(wallet || '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) {
    return res.status(400).json({ error: 'Missing or invalid wallet address' });
  }

  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const key = `${ip}:${wallet}`;
  const now = Date.now();
  const last = recent.get(key) || 0;
  if (now - last < 30_000) {
    return res.status(429).json({ error: 'SOL faucet is cooling down. Try again shortly.', retryAfterSecs: 30 });
  }
  recent.set(key, now);
  if (recent.size > 2_000) recent.clear();

  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await requestDemoSol(wallet);
      return res.status(200).json(result);
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  console.error('sol-faucet', lastError?.message || lastError);
  return res.status(lastError?.status || 500).json({ error: lastError?.message || 'SOL faucet failed' });
}
