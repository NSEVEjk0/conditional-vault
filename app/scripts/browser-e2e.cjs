const fs = require('node:fs');

const APP_URL = process.env.APP_URL || 'https://shotstack-five.vercel.app';
const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_PATH || 'playwright';
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || undefined;
const TEST_BURNER_SECRET = process.env.TEST_BURNER_SECRET || '';
const TEST_DEPOSIT_AMOUNT = process.env.TEST_DEPOSIT_AMOUNT || '500';

let chromium;
try {
  ({ chromium } = require(PLAYWRIGHT_PATH));
} catch {
  console.error('Playwright is required for the browser test.');
  console.error('Install it in the app or set PLAYWRIGHT_PATH to an installed playwright module.');
  process.exit(2);
}

async function main() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  if (TEST_BURNER_SECRET) {
    await page.addInitScript((secret) => {
      localStorage.setItem('shotstack-burner-v1', secret);
    }, TEST_BURNER_SECRET);
  }
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const depositButtonName = new RegExp(`Create vault \\+ deposit \\$${TEST_DEPOSIT_AMOUNT}`, 'i');
  await page.getByRole('button', { name: /Create vault \+ deposit \$500/i }).waitFor({ timeout: 90_000 });
  if (TEST_DEPOSIT_AMOUNT !== '500') {
    await page.locator('.amount-input input').fill(TEST_DEPOSIT_AMOUNT);
    await page.getByRole('button', { name: depositButtonName }).waitFor({ timeout: 10_000 });
  }
  console.log('boot + faucet ready');

  await page.getByRole('button', { name: depositButtonName }).click();
  await page.locator('.state-chip', { hasText: 'EPOCH 0' }).waitFor({ timeout: 90_000 });
  console.log('deposit confirmed');

  await page.getByRole('button', { name: /Arm 10 shots in one signature/i }).click();
  await page.getByText('10 shots armed', { exact: false }).first().waitFor({ timeout: 90_000 });
  console.log('10-shot batch confirmed');

  await page.locator('article.shot-card').first().getByRole('button', { name: /Simulate trigger/i }).click();
  await page.getByText('Shot #1 filled', { exact: false }).first().waitFor({ timeout: 120_000 });
  const settled = await page.locator('body').innerText();
  if (!settled.includes('1 filled') || !settled.includes('9 stale') || !settled.includes('EPOCH 1')) {
    throw new Error('settlement did not produce the expected 1 filled / 9 stale / epoch 1 state');
  }
  console.log('pm-AMM prediction settlement confirmed');

  await page.locator('button.reclaim-button').click();
  await page.getByText('Rent reclaimed', { exact: false }).first().waitFor({ timeout: 90_000 });
  const finalBody = await page.locator('body').innerText();
  if (!finalBody.includes('1 filled') || !finalBody.includes('0 stale') || !finalBody.includes('FILLED')) {
    throw new Error('reclaim did not preserve the winner while clearing stale tickets');
  }
  console.log('rent reclaim confirmed');

  const txLinks = await page.locator('a[href*="solscan.io/tx/"]').evaluateAll((nodes) => nodes.map((node) => node.href));
  await page.screenshot({ path: process.env.SCREENSHOT || '/tmp/shotstack-browser-e2e.png', fullPage: true });
  fs.writeFileSync('/tmp/shotstack-browser-e2e-transactions.json', JSON.stringify(txLinks, null, 2));
  console.log('transactions', JSON.stringify(txLinks));

  const meaningfulErrors = errors.filter((error) => {
    if (error.includes('favicon')) return false;
    if (/429|Too Many Requests|Retrying after/i.test(error)) return false;
    return true;
  });
  if (meaningfulErrors.length) throw new Error(`browser console errors: ${JSON.stringify(meaningfulErrors)}`);
  console.log('BROWSER E2E PASSED');
  await browser.close();
}

main().catch((error) => { console.error(error); process.exit(1); });
