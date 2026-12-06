import http from 'node:http';
import fs from 'node:fs';
import { requestDemoSol } from '../api/_sol-faucet-core.js';

const port = Number(process.env.SOL_FAUCET_PORT || 4174);
const secret = process.env.SOL_FAUCET_SECRET_KEY
  || JSON.stringify(Array.from(JSON.parse(fs.readFileSync(process.env.SOL_FAUCET_KEYPAIR || '/root/scoutvault/.local/keys/deployer-keypair.json', 'utf8'))));

const server = http.createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  res.setHeader('access-control-allow-origin', '*');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  if (req.method !== 'POST' || !req.url?.startsWith('/api/sol-faucet')) {
    res.writeHead(404).end(JSON.stringify({ error: 'Not found' }));
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  try {
    const wallet = JSON.parse(raw || '{}').wallet;
    const result = await requestDemoSol(wallet, { secret });
    res.writeHead(200).end(JSON.stringify(result));
    console.log('faucet', wallet, result.skipped ? 'already funded' : result.signature);
  } catch (error) {
    console.error('faucet error', error?.message || error);
    res.writeHead(error?.status || 400).end(JSON.stringify({ error: error?.message || 'SOL faucet failed' }));
  }
});

server.listen(port, '0.0.0.0', () => console.log(`SOL faucet listening on ${port}`));
