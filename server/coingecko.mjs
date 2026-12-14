// CoinGecko price quotes + market data (server-side only — the API key never
// leaves this process). Merchants price in their own currency (IDR, USD, and
// other Southeast-Asian / major currencies); customers pay in token
// (SOL/USDC). Conversion rates, 24h change, and the 24h price sparkline all
// come from CoinGecko (simple/price + coins/{id}/market_chart, both on the
// free Demo plan).
//
// Honesty rules:
// - No COINGECKO_API_KEY and no explicit mock mode => clear 503 error.
//   A live rate is NEVER fabricated or hardcoded.
// - COINGECKO_MOCK=1 is a local-test-only mode with obviously round fake
//   rates; every response is labelled mock:true so it cannot be mistaken
//   for live data, and the UI shows a MOCK warning wherever it appears.
const API_BASE = process.env.COINGECKO_API_BASE || 'https://api.coingecko.com/api/v3';
const CACHE_TTL_MS = 60_000; // cache each coin/currency rate for ~60s
const MARKET_CACHE_TTL_MS = 300_000; // sparkline data is cached ~5 min
export const QUOTE_TTL_MS = 120_000; // a quote is valid for 2 minutes

// Token symbol -> CoinGecko coin id + display precision for converted amounts.
// 6 dp is plenty for SOL payments (lamport precision would be noise) and
// matches USDC/USDT's own 6 decimals.
export const QUOTE_TOKENS = {
  SOL: { coinId: 'solana', precision: 6 },
  USDC: { coinId: 'usd-coin', precision: 6 },
  USDT: { coinId: 'tether', precision: 6 },
};
// Fiat currencies a merchant can price in. IDR first (home market), then the
// rest of Southeast Asia + USD/EUR for cross-border sellers. All are valid
// CoinGecko vs_currencies values.
export const QUOTE_CURRENCIES = ['idr', 'usd', 'myr', 'sgd', 'php', 'thb', 'eur'];
export const CURRENCY_NAMES = {
  idr: 'IDR (rupiah)', usd: 'USD', myr: 'MYR (ringgit)', sgd: 'SGD',
  php: 'PHP (peso)', thb: 'THB (baht)', eur: 'EUR',
};

// Clearly-labelled mock rates (round numbers, local tests only).
const MOCK_RATES = {
  'solana:idr': 2_500_000, 'solana:usd': 150, 'solana:myr': 700,
  'solana:sgd': 200, 'solana:php': 9_000, 'solana:thb': 5_500, 'solana:eur': 140,
  'usd-coin:idr': 16_000, 'usd-coin:usd': 1, 'usd-coin:myr': 4.7,
  'usd-coin:sgd': 1.3, 'usd-coin:php': 58, 'usd-coin:thb': 36, 'usd-coin:eur': 0.92,
  'tether:idr': 16_000, 'tether:usd': 1, 'tether:myr': 4.7,
  'tether:sgd': 1.3, 'tether:php': 58, 'tether:thb': 36, 'tether:eur': 0.92,
};
const MOCK_CHANGE_24H = 1.23; // labelled mock, like the mock rates

export function mockMode() { return process.env.COINGECKO_MOCK === '1'; }
export function keyConfigured() { return Boolean((process.env.COINGECKO_API_KEY || '').trim()); }

const cache = new Map(); // "coinId:currency" -> { rate, change24h, fetchedAt }
const marketCache = new Map(); // "coinId:currency" -> { points, fetchedAt }

function quoteError(message, code, status = 503) {
  const e = new Error(message);
  e.code = code;
  e.status = status;
  return e;
}

/**
 * Parse a merchant-typed fiat amount. Indonesian sellers type "150.000" or
 * "150.000,50"; Number("150.000") is 150, which would silently misprice a
 * link 1000x. Rules: if both '.' and ',' appear, the last one is the decimal
 * separator; a lone separator followed by exactly 3 digits (and nothing
 * else) in a zero-decimal-style currency (IDR/PHP/THB) is a thousands
 * separator; otherwise it is a decimal separator. Returns NaN if unusable.
 */
export function parseFiatAmount(value, currency = '') {
  if (typeof value === 'number') return value;
  let s = String(value ?? '').trim().replace(/[\s_]/g, '');
  if (!s || !/^-?[\d.,]+$/.test(s)) return NaN;
  const cur = String(currency).toLowerCase();
  const zeroDecimal = ['idr', 'php', 'thb'].includes(cur);
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? '.' : ',';
    const grp = dec === '.' ? ',' : '.';
    s = s.split(grp).join('').replace(dec, '.');
  } else if (lastComma >= 0) {
    const tail = s.length - lastComma - 1;
    s = (zeroDecimal && tail === 3) || s.indexOf(',') !== lastComma
      ? s.split(',').join('')
      : s.replace(',', '.');
  } else if (lastDot >= 0) {
    const tail = s.length - lastDot - 1;
    if ((zeroDecimal && tail === 3) || s.indexOf('.') !== lastDot) s = s.split('.').join('');
  }
  return Number(s);
}

/** Human rate label, e.g. "1 SOL = 1.060.536 IDR" / "1 USDC = 0.9997 USD". */
export function formatRate(rate, currency) {
  const cur = String(currency).toLowerCase();
  const locale = cur === 'idr' ? 'id-ID' : 'en-US';
  const digits = rate >= 100 ? 0 : rate >= 1 ? 2 : 4;
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 0, maximumFractionDigits: digits,
  }).format(rate);
}

export function rateLabel(token, rate, currency) {
  return `1 ${token} = ${formatRate(rate, currency)} ${String(currency).toUpperCase()}`;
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

async function cgFetch(pathAndQuery) {
  const apiKey = (process.env.COINGECKO_API_KEY || '').trim();
  if (!apiKey) {
    throw quoteError(
      'CoinGecko API key not configured. Set COINGECKO_API_KEY (free Demo key from coingecko.com) to enable fiat pricing. No rate is shown without live data.',
      'COINGECKO_NO_KEY',
    );
  }
  let res;
  try {
    res = await fetch(`${API_BASE}${pathAndQuery}`, {
      headers: { accept: 'application/json', 'x-cg-demo-api-key': apiKey },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw quoteError(`CoinGecko unreachable: ${e.name === 'TimeoutError' ? 'timed out after 10s' : e.message}`, 'COINGECKO_UNREACHABLE', 502);
  }
  if (!res.ok) {
    // Do not echo the response body (could contain anything); status is enough.
    throw quoteError(`CoinGecko request failed: HTTP ${res.status}. No rate is shown without live data.`, 'COINGECKO_HTTP_' + res.status, 502);
  }
  return res.json().catch(() => null);
}

async function fetchRate(coinId, currency) {
  const cacheKey = `${coinId}:${currency}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit;

  if (mockMode()) {
    const rate = MOCK_RATES[cacheKey];
    if (!rate) throw quoteError(`No mock rate for ${cacheKey}`, 'COINGECKO_MOCK_MISSING', 400);
    const entry = { rate, change24h: MOCK_CHANGE_24H, fetchedAt: Date.now(), mock: true };
    cache.set(cacheKey, entry);
    return entry;
  }

  const json = await cgFetch(
    `/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=${encodeURIComponent(currency)}&include_24hr_change=true&include_last_updated_at=true`,
  );
  const rate = json?.[coinId]?.[currency];
  if (typeof rate !== 'number' || !(rate > 0)) {
    throw quoteError('CoinGecko returned no usable price for this pair. No rate is shown without live data.', 'COINGECKO_BAD_RESPONSE', 502);
  }
  const change = json[coinId][`${currency}_24h_change`];
  const entry = {
    rate,
    change24h: typeof change === 'number' && Number.isFinite(change) ? change : null,
    fetchedAt: Date.now(), mock: false,
    lastUpdatedAt: json[coinId].last_updated_at || null,
  };
  cache.set(cacheKey, entry);
  return entry;
}

function validatePair(currency, token) {
  const cur = String(currency || '').toLowerCase();
  const tok = String(token || '').toUpperCase();
  if (!QUOTE_CURRENCIES.includes(cur)) {
    throw quoteError(`currency must be one of: ${QUOTE_CURRENCIES.join(', ')}`, 'BAD_CURRENCY', 400);
  }
  const spec = QUOTE_TOKENS[tok];
  if (!spec) {
    throw quoteError(`token must be one of: ${Object.keys(QUOTE_TOKENS).join(', ')}`, 'BAD_TOKEN', 400);
  }
  return { cur, tok, spec };
}

const ATTRIBUTION = { attribution: 'Data by CoinGecko', attributionUrl: 'https://www.coingecko.com' };

/**
 * Quote: fiatAmount of `currency` priced in `token` (SOL|USDC|USDT).
 * Returns rate, 24h change, converted token amount, timestamps, attribution.
 */
export async function getQuote({ amount, currency, token }) {
  const { cur, tok, spec } = validatePair(currency, token);
  const fiat = parseFiatAmount(amount, cur);
  if (!Number.isFinite(fiat) || fiat <= 0 || fiat > 1e12) {
    throw quoteError('amount must be a positive number', 'BAD_AMOUNT', 400);
  }
  const { rate, change24h, fetchedAt, mock, lastUpdatedAt } = await fetchRate(spec.coinId, cur);
  const tokenAmount = convertAmount(fiat, rate, spec.precision);
  if (!tokenAmount) throw quoteError('Converted amount is too small to quote', 'AMOUNT_TOO_SMALL', 400);
  const now = Date.now();
  return {
    fiatAmount: fiat,
    currency: cur.toUpperCase(),
    token: tok,
    coinId: spec.coinId,
    rate, // 1 token = `rate` units of currency
    rateLabel: rateLabel(tok, rate, cur),
    change24h, // percent, may be null if CoinGecko omits it
    tokenAmount,
    precision: spec.precision,
    quotedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + QUOTE_TTL_MS).toISOString(),
    rateFetchedAt: new Date(fetchedAt).toISOString(),
    coinGeckoLastUpdatedAt: lastUpdatedAt ? new Date(lastUpdatedAt * 1000).toISOString() : null,
    mock: Boolean(mock),
    source: mock ? 'MOCK — local test only, NOT live CoinGecko data' : 'CoinGecko',
    ...ATTRIBUTION,
  };
}

/** Live price board for the home ticker: every token priced in `currency`. */
export async function getPrices({ currency }) {
  const cur = String(currency || 'idr').toLowerCase();
  if (!QUOTE_CURRENCIES.includes(cur)) {
    throw quoteError(`currency must be one of: ${QUOTE_CURRENCIES.join(', ')}`, 'BAD_CURRENCY', 400);
  }
  const prices = [];
  let mock = false;
  for (const [tok, spec] of Object.entries(QUOTE_TOKENS)) {
    const r = await fetchRate(spec.coinId, cur);
    mock = mock || Boolean(r.mock);
    prices.push({
      token: tok, coinId: spec.coinId, rate: r.rate,
      rateLabel: rateLabel(tok, r.rate, cur), change24h: r.change24h,
    });
  }
  return {
    currency: cur.toUpperCase(), prices, mock,
    source: mock ? 'MOCK — local test only, NOT live CoinGecko data' : 'CoinGecko',
    ...ATTRIBUTION,
  };
}

/**
 * 24h price sparkline data from CoinGecko market_chart (Demo plan),
 * downsampled to at most 48 points. Cached ~5 min. On any failure this
 * throws and the UI simply hides the sparkline — never fabricated points.
 */
export async function getMarket({ token, currency }) {
  const { cur, tok, spec } = validatePair(currency, token);
  const cacheKey = `${spec.coinId}:${cur}`;
  const hit = marketCache.get(cacheKey);
  if (hit && Date.now() - hit.fetchedAt < MARKET_CACHE_TTL_MS) return hit.data;

  let points;
  let mock = false;
  if (mockMode()) {
    mock = true;
    const base = MOCK_RATES[cacheKey];
    if (!base) throw quoteError(`No mock rate for ${cacheKey}`, 'COINGECKO_MOCK_MISSING', 400);
    const now = Date.now();
    points = Array.from({ length: 24 }, (_, i) => [
      now - (23 - i) * 3_600_000,
      base * (1 + 0.01 * Math.sin(i / 3)),
    ]);
  } else {
    const json = await cgFetch(
      `/coins/${encodeURIComponent(spec.coinId)}/market_chart?vs_currency=${encodeURIComponent(cur)}&days=1`,
    );
    const raw = Array.isArray(json?.prices) ? json.prices : null;
    if (!raw || raw.length < 2) {
      throw quoteError('CoinGecko returned no chart data for this pair.', 'COINGECKO_BAD_RESPONSE', 502);
    }
    points = raw.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0);
    if (points.length < 2) {
      throw quoteError('CoinGecko returned no usable chart data for this pair.', 'COINGECKO_BAD_RESPONSE', 502);
    }
    const step = Math.ceil(points.length / 48);
    if (step > 1) points = points.filter((_, i) => i % step === 0 || i === points.length - 1);
  }

  const values = points.map((p) => p[1]);
  const data = {
    token: tok, coinId: spec.coinId, currency: cur.toUpperCase(),
    points, // [[timestampMs, price], ...] oldest -> newest
    first: values[0], last: values[values.length - 1],
    min: Math.min(...values), max: Math.max(...values),
    change24h: ((values[values.length - 1] - values[0]) / values[0]) * 100,
    mock,
    source: mock ? 'MOCK — local test only, NOT live CoinGecko data' : 'CoinGecko',
    ...ATTRIBUTION,
  };
  marketCache.set(cacheKey, { data, fetchedAt: Date.now() });
  return data;
}

// Test hook: clear the caches between unit tests.
export function _clearCache() { cache.clear(); marketCache.clear(); }
