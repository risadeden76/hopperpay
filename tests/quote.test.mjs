// Unit tests for CoinGecko quote conversion + error paths.
// Run: npm test   (no network, no real keys)
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.COINGECKO_MOCK = '1';
delete process.env.COINGECKO_API_KEY;
const cg = await import('../server/coingecko.mjs');

test('convertAmount: Rp150.000 at mock 2,500,000 IDR/SOL = 0.06 SOL', () => {
  assert.equal(cg.convertAmount(150000, 2_500_000, 6), '0.06');
});

test('convertAmount: rounds UP at 6dp so seller is never underpaid', () => {
  // 100000 / 16000 = 6.25 exactly; 100001/16000 = 6.2500625 -> ceil 6.250063
  assert.equal(cg.convertAmount(100000, 16000, 6), '6.25');
  assert.equal(cg.convertAmount(100001, 16000, 6), '6.250063');
  assert.equal(cg.convertAmount(10, 150, 6), '0.066667');
});

test('convertAmount: rejects non-positive inputs', () => {
  assert.equal(cg.convertAmount(0, 150, 6), null);
  assert.equal(cg.convertAmount(100, 0, 6), null);
  assert.equal(cg.convertAmount(-5, 150, 6), null);
});

test('mock quote: labelled mock, attribution, 2-min expiry', async () => {
  cg._clearCache();
  const q = await cg.getQuote({ amount: 150000, currency: 'idr', token: 'SOL' });
  assert.equal(q.tokenAmount, '0.06');
  assert.equal(q.rate, 2_500_000);
  assert.equal(q.mock, true);
  assert.match(q.source, /MOCK/);
  assert.equal(q.attribution, 'Data by CoinGecko');
  assert.equal(new Date(q.expiresAt) - new Date(q.quotedAt), 120_000);
});

test('mock quote: USD -> USDC', async () => {
  const q = await cg.getQuote({ amount: '25', currency: 'usd', token: 'USDC' });
  assert.equal(q.tokenAmount, '25');
  assert.equal(q.currency, 'USD');
});

test('validation: bad currency/token/amount rejected', async () => {
  await assert.rejects(() => cg.getQuote({ amount: 1, currency: 'eur', token: 'SOL' }), /currency/);
  await assert.rejects(() => cg.getQuote({ amount: 1, currency: 'idr', token: 'DOGE' }), /token/);
  await assert.rejects(() => cg.getQuote({ amount: -1, currency: 'idr', token: 'SOL' }), /amount/);
});

test('no key + no mock: clear error, never a fabricated rate', async () => {
  const prev = process.env.COINGECKO_MOCK;
  delete process.env.COINGECKO_MOCK;
  delete process.env.COINGECKO_API_KEY;
  cg._clearCache();
  await assert.rejects(
    () => cg.getQuote({ amount: 150000, currency: 'idr', token: 'SOL' }),
    (e) => e.code === 'COINGECKO_NO_KEY' && e.status === 503,
  );
  process.env.COINGECKO_MOCK = prev;
  cg._clearCache();
});
