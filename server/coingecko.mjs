// CoinGecko price quotes (server-side only — the API key never leaves this
// process). Merchants price in their own currency (IDR/USD); customers pay in
// token (SOL/USDC). The conversion rate comes from CoinGecko simple/price.
//
// Honesty rules:
// - No COINGECKO_API_KEY and no explicit mock mode => clear 503 error.
//   A live rate is NEVER fabricated or hardcoded.
// - COINGECKO_MOCK=1 is a local-test-only mode with obviously round fake
//   rates; every response is labelled mock:true so it cannot be mistaken
//   for live data, and the UI shows a MOCK warning wherever it appears.
const API_BASE = process.env.COINGECKO_API_BASE || 'https://api.coingecko.com/api/v3';
const CACHE_TTL_MS = 60_000; // cache each coin/currency rate for ~60s
export const QUOTE_TTL_MS = 120_000; // a quote is valid for 2 minutes

// Token symbol -> CoinGecko coin id + display precision for converted amounts.
// 6 dp is plenty for SOL payments (lamport precision would be noise) and
// matches USDC/USDT's own 6 decimals.
export const QUOTE_TOKENS = {
  SOL: { coinId: 'solana', precision: 6 },
  USDC: { coinId: 'usd-coin', precision: 6 },
  USDT: { coinId: 'tether', precision: 6 },
};
export const QUOTE_CURRENCIES = ['idr', 'usd'];

// Clearly-labelled mock rates (round numbers, local tests only).
const MOCK_RATES = {
  'solana:idr': 2_500_000,
  'solana:usd': 150,
  'usd-coin:idr': 16_000,
  'usd-coin:usd': 1,
  'tether:idr': 16_000,
  'tether:usd': 1,
};

export function mockMode() { return process.env.COINGECKO_MOCK === '1'; }
export function keyConfigured() { return Boolean((process.env.COINGECKO_API_KEY || '').trim()); }

const cache = new Map(); // "coinId:currency" -> { rate, fetchedAt }

function quoteError(message, code, status = 503) {
  const e = new Error(message);
  e.code = code;
  e.status = status;
  return e;
}

/**
 * Convert a fiat amount to a token amount at a given rate.
 * Rounds UP at the token's display precision so the seller is never
 * underpaid by rounding. Returns a decimal string (no float artefacts).
 */
export function convertAmount(fiatAmount, rate, precision) {
  if (!(fiatAmount > 0) || !(rate > 0)) return null;
  const factor = 10 ** precision;
  const units = Math.ceil((fiatAmount / rate) * factor - 1e-9);
  if (!Number.isFinite(units) || units <= 0) return null;
  const whole = Math.floor(units / factor);
  const frac = String(units % factor).padStart(precision, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

async function fetchRate(coinId, currency) {
  const cacheKey = `${coinId}:${currency}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit;

  if (mockMode()) {
    const rate = MOCK_RATES[cacheKey];
    if (!rate) throw quoteError(`No mock rate for ${cacheKey}`, 'COINGECKO_MOCK_MISSING', 400);
    const entry = { rate, fetchedAt: Date.now(), mock: true };
    cache.set(cacheKey, entry);
    return entry;
  }

  const apiKey = (process.env.COINGECKO_API_KEY || '').trim();
  if (!apiKey) {
    throw quoteError(
      'CoinGecko API key not configured. Set COINGECKO_API_KEY (free Demo key from coingecko.com) to enable fiat pricing. No rate is shown without live data.',
      'COINGECKO_NO_KEY',
    );
  }

  const url = `${API_BASE}/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=${encodeURIComponent(currency)}&include_last_updated_at=true`;
  let res;
  try {
    res = await fetch(url, {
      headers: { accept: 'application/json', 'x-cg-demo-api-key': apiKey },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw quoteError(`CoinGecko unreachable: ${e.name === 'TimeoutError' ? 'timed out after 10s' : e.message}`, 'COINGECKO_UNREACHABLE', 502);
  }
  if (!res.ok) {
    // Do not echo the response body (could contain anything); status is enough.
    throw quoteError(`CoinGecko price request failed: HTTP ${res.status}. No rate is shown without live data.`, 'COINGECKO_HTTP_' + res.status, 502);
  }
  const json = await res.json().catch(() => null);
  const rate = json?.[coinId]?.[currency];
  if (typeof rate !== 'number' || !(rate > 0)) {
    throw quoteError('CoinGecko returned no usable price for this pair. No rate is shown without live data.', 'COINGECKO_BAD_RESPONSE', 502);
  }
  const entry = { rate, fetchedAt: Date.now(), mock: false, lastUpdatedAt: json[coinId].last_updated_at || null };
  cache.set(cacheKey, entry);
  return entry;
}

/**
 * Quote: fiatAmount of `currency` (idr|usd) priced in `token` (SOL|USDC|USDT).
 * Returns rate, converted token amount, timestamps and attribution.
 */
export async function getQuote({ amount, currency, token }) {
  const cur = String(currency || '').toLowerCase();
  const tok = String(token || '').toUpperCase();
  if (!QUOTE_CURRENCIES.includes(cur)) {
    throw quoteError(`currency must be one of: ${QUOTE_CURRENCIES.join(', ')}`, 'BAD_CURRENCY', 400);
  }
  const spec = QUOTE_TOKENS[tok];
  if (!spec) {
    throw quoteError(`token must be one of: ${Object.keys(QUOTE_TOKENS).join(', ')}`, 'BAD_TOKEN', 400);
  }
  const fiat = Number(amount);
  if (!Number.isFinite(fiat) || fiat <= 0 || fiat > 1e12) {
    throw quoteError('amount must be a positive number', 'BAD_AMOUNT', 400);
  }
  const { rate, fetchedAt, mock, lastUpdatedAt } = await fetchRate(spec.coinId, cur);
  const tokenAmount = convertAmount(fiat, rate, spec.precision);
  if (!tokenAmount) throw quoteError('Converted amount is too small to quote', 'AMOUNT_TOO_SMALL', 400);
  const now = Date.now();
  return {
    fiatAmount: fiat,
    currency: cur.toUpperCase(),
    token: tok,
    coinId: spec.coinId,
    rate, // 1 token = `rate` units of currency
    rateLabel: `1 ${tok} = ${rate} ${cur.toUpperCase()}`,
    tokenAmount,
    precision: spec.precision,
    quotedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + QUOTE_TTL_MS).toISOString(),
    rateFetchedAt: new Date(fetchedAt).toISOString(),
    coinGeckoLastUpdatedAt: lastUpdatedAt ? new Date(lastUpdatedAt * 1000).toISOString() : null,
    mock: Boolean(mock),
    source: mock ? 'MOCK — local test only, NOT live CoinGecko data' : 'CoinGecko',
    attribution: 'Data by CoinGecko',
    attributionUrl: 'https://www.coingecko.com',
  };
}

// Test hook: clear the rate cache between unit tests.
export function _clearCache() { cache.clear(); }
