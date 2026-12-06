// Server-side proxy for the shared PREDICT mUSDC faucet.
// The faucet caps per caller IP; proxying through Vercel's egress IP keeps
// judges from hitting their own cap. Small per-wallet cooldown to be polite.
const PREDICT_FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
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
  if (now - last < 15_000) return res.status(429).json({ error: 'Faucet cooling down. Try again shortly.' });
  recent.set(key, now);
  if (recent.size > 2_000) recent.clear();

  try {
    const upstream = await fetch(PREDICT_FAUCET, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ wallet }),
    });
    const json = await upstream.json().catch(() => ({ error: 'Upstream faucet returned a non-JSON response' }));
    return res.status(upstream.status).json(json);
  } catch (error) {
    return res.status(502).json({ error: String((error && error.message) || error) });
  }
}