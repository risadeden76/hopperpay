// HopperPay server — Node.js, zero framework deps.
// Serves the frontend and a small JSON API. The MultiHopper API key lives
// server-side only (env var or build/.secrets file); it is never sent to clients.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PublicKey } from '@solana/web3.js';
import QRCode from 'qrcode';
import * as mh from './multihopper.mjs';
import * as store from './store.mjs';
import * as cg from './coingecko.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, '..', 'public');
const PORT = Number(process.env.PORT || 3000);

// Token table, branched by environment (H3): the devnet and mainnet mints
// differ, and a cutover that kept the devnet USDC mint on mainnet would send
// real money to a devnet mint. mh.envName comes from MULTIHOPPER_ENV.
const TOKENS = mh.envName === 'mainnet' ? {
  SOL: { symbol: 'SOL', mint: null, decimals: 9, label: 'SOL', devnetOnly: false },
  USDC: { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, label: 'USDC', devnetOnly: false },
  USDT: { symbol: 'USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb', decimals: 6, label: 'USDT', devnetOnly: false },
} : {
  SOL: { symbol: 'SOL', mint: null, decimals: 9, label: 'SOL (devnet)', devnetOnly: false },
  USDC: { symbol: 'USDC', mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDnc', decimals: 6, label: 'USDC devnet (Circle devnet mint)', devnetOnly: true },
  // USDT has no reliable devnet mint; mainnet-only. Listed here so the UI is honest about it.
  USDT: { symbol: 'USDT', mint: null, decimals: 6, label: 'USDT (mainnet only — not on devnet)', devnetOnly: true, unavailable: true },
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

function send(res, status, obj) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  // CORS: the GitHub Pages frontend calls this API cross-origin. The API
  // exposes no secrets (the MultiHopper key stays server-side) and no private
  // data, so cross-origin API access is allowed.
  res.writeHead(status, {
    'content-type': typeof obj === 'string' ? 'text/plain' : 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  });
  res.end(body);
}

function isValidAddress(a) {
  try { new PublicKey(a); return true; } catch { return false; }
}

function toBaseUnits(amountStr, decimals) {
  if (!/^\d+(\.\d{1,18})?$/.test(amountStr)) return null;
  const [whole, frac = ''] = amountStr.split('.');
  if (frac.length > decimals) return null;
  const raw = BigInt(whole + frac.padEnd(decimals, '0'));
  return raw > 0n ? raw.toString() : null;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    // B-4: cap request bodies so a huge JSON payload can't exhaust memory.
    if (size > 1_000_000) throw Object.assign(new Error('Request body too large (max 1 MB)'), { status: 413 });
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }); }
}

// Public view of a link: never includes API keys (there are none stored on links).
// M10: the list view strips payer wallets (enumeration risk); the single-link
// and status endpoints keep them — the payer needs their own refund address.
function publicLink(l, stripPayer = false) {
  if (!stripPayer) return { ...l };
  return { ...l, payments: l.payments.map(({ payerWallet, ...rest }) => rest) };
}

// M10: simple in-memory rate limit for link creation (demo-grade; a real
// deployment needs auth + a persistent limiter). 10/min per IP.
const createHits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const hits = (createHits.get(ip) || []).filter((t) => now - t < 60_000);
  hits.push(now);
  createHits.set(ip, hits);
  return hits.length > 10;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // Preflight for cross-origin API calls (GitHub Pages frontend).
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
      });
      return res.end();
    }

    // ---- static frontend ----
    if (req.method === 'GET' && !p.startsWith('/api/')) {
      let file = p === '/' ? 'index.html' : p.slice(1);
      if (file.includes('..')) return send(res, 400, 'bad path');
      const full = path.join(PUBLIC, file);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        return send(res, 404, 'not found');
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream' });
      const stream = fs.createReadStream(full);
      // L-9: a file vanishing between stat and stream start must not crash the server.
      stream.on('error', () => res.destroy());
      return stream.pipe(res);
    }

    // ---- API ----
    if (req.method === 'GET' && p === '/api/health') {
      return send(res, 200, { ok: true, env: mh.envName, multihopper: mh.baseUrl, apiKeyConfigured: mh.keyConfigured(), coinGeckoConfigured: cg.keyConfigured(), coinGeckoMock: cg.mockMode() });
    }
    if (req.method === 'GET' && p === '/api/config') {
      return send(res, 200, {
        env: mh.envName,
        feeBps: 50,
        feeNote: 'MultiHopper charges 0.5% of the delivered amount, plus a screening fee ($0.04/screen) and network fees. The exact total is shown at pay time — the amount you send covers everything.',
        explorer: 'https://explorer.solana.com',
        tokens: Object.entries(TOKENS).map(([k, t]) => ({ id: k, symbol: t.symbol, decimals: t.decimals, label: t.label, unavailable: !!t.unavailable })),
        apiKeyConfigured: mh.keyConfigured(),
        pricingCurrencies: cg.QUOTE_CURRENCIES.map((c) => c.toUpperCase()),
        coinGeckoConfigured: cg.keyConfigured(),
        coinGeckoMock: cg.mockMode(),
      });
    }
    // Fiat -> token quote from CoinGecko (server-side key, ~60s rate cache,
    // 2-min quote expiry). Missing key / API failure => clear error, never a
    // fabricated rate. COINGECKO_MOCK=1 is local-test-only and labelled mock.
    if (req.method === 'GET' && p === '/api/quote') {
      const quote = await cg.getQuote({
        amount: url.searchParams.get('amount'),
        currency: url.searchParams.get('currency'),
        token: url.searchParams.get('token'),
      });
      return send(res, 200, { quote });
    }
    // Live price board (home ticker): SOL/USDC/USDT in one fiat currency,
    // with 24h change. Same server-side CoinGecko path + cache as quotes.
    if (req.method === 'GET' && p === '/api/prices') {
      const board = await cg.getPrices({ currency: url.searchParams.get('currency') || 'idr' });
      return send(res, 200, board);
    }
    // 24h sparkline data (CoinGecko market_chart, cached ~5 min). Failure
    // returns an error and the UI hides the sparkline — never fake points.
    if (req.method === 'GET' && p === '/api/market') {
      const market = await cg.getMarket({
        token: url.searchParams.get('token'),
        currency: url.searchParams.get('currency'),
      });
      return send(res, 200, { market });
    }
    // QR code (SVG) for a payment link share URL or a Solana Pay URL.
    // Input is strictly allowlisted so this cannot become an open QR proxy.
    if (req.method === 'GET' && p === '/api/qr') {
      const text = url.searchParams.get('text') || '';
      const solanaPay = /^solana:[1-9A-HJ-NP-Za-km-z]{32,44}(\?[^\s]*)?$/.test(text);
      const payPage = /^https:\/\/[^\s]+\/#\/pay\/[0-9a-f]{8}$/.test(text);
      if (text.length > 512 || (!solanaPay && !payPage)) {
        return send(res, 400, { error: 'text must be a Solana Pay URL or a HopperPay pay-page URL' });
      }
      const svg = await QRCode.toString(text, { type: 'svg', margin: 1, width: 220 });
      res.writeHead(200, {
        'content-type': 'image/svg+xml',
        'cache-control': 'public, max-age=3600',
        'access-control-allow-origin': '*',
      });
      return res.end(svg);
    }
    if (req.method === 'GET' && p === '/api/links') {
      return send(res, 200, { links: store.listLinks().map((l) => publicLink(l, true)) });
    }
    if (req.method === 'GET' && /^\/api\/links\/[^/]+$/.test(p)) {
      const link = store.getLink(p.split('/')[3]);
      if (!link) return send(res, 404, { error: 'link not found' });
      return send(res, 200, { link: publicLink(link) });
    }

    if (req.method === 'POST' && p === '/api/links') {
      // M10: rate-limit link creation per IP.
      const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
      if (rateLimited(ip)) return send(res, 429, { error: 'Too many links created — try again in a minute' });
      const b = await readBody(req);
      const token = TOKENS[b.token];
      if (!token || token.unavailable) return send(res, 400, { error: 'Unsupported token for this environment' });
      if (!isValidAddress(b.sellerWallet)) return send(res, 400, { error: 'sellerWallet is not a valid Solana address' });
      // Pricing: either directly in token (b.amount, original flow) or in the
      // seller's own currency (b.priceAmount + b.priceCurrency IDR/USD).
      // For fiat pricing the server re-quotes from CoinGecko itself — the
      // client's displayed quote is never trusted — and rejects if the fresh
      // rate moved >0.5% from what the seller saw, so they re-confirm.
      let tokenAmount = String(b.amount ?? '');
      let pricing = null;
      if (b.priceCurrency) {
        const quote = await cg.getQuote({ amount: b.priceAmount, currency: b.priceCurrency, token: b.token });
        const seenRate = Number(b.quotedRate);
        if (Number.isFinite(seenRate) && seenRate > 0 && Math.abs(quote.rate - seenRate) / seenRate > 0.005) {
          return send(res, 409, { error: 'Rate moved since your quote — refresh the quote and confirm the new amount.', quote });
        }
        tokenAmount = quote.tokenAmount;
        pricing = {
          fiatAmount: quote.fiatAmount, currency: quote.currency,
          rate: quote.rate, rateLabel: quote.rateLabel, change24h: quote.change24h,
          quotedAt: quote.quotedAt, expiresAt: quote.expiresAt,
          mock: quote.mock, source: quote.source, attribution: quote.attribution,
        };
      }
      const amountRaw = toBaseUnits(tokenAmount, token.decimals);
      if (!amountRaw) return send(res, 400, { error: 'amount must be a positive number within token decimals' });
      // B-5: sanity cap — a link for an absurd amount only fails later at MultiHopper.
      if (BigInt(amountRaw) > 10n ** 15n) return send(res, 400, { error: 'amount too large' });
      // L-8: form values arrive as strings; booleans must not pass as 1/0.
      const toInt = (v, def) => {
        if (v === undefined || v === null || v === '') return def;
        if (typeof v === 'boolean') return null;
        if (typeof v === 'number') return Number.isInteger(v) ? v : null;
        if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim());
        return null;
      };
      const hopCount = toInt(b.hopCount, 3);
      if (hopCount === null || hopCount < 1 || hopCount > 10) return send(res, 400, { error: 'hopCount must be 1–10' });
      const arrivalMinutes = toInt(b.arrivalMinutes, 10);
      if (arrivalMinutes === null || arrivalMinutes < 1 || arrivalMinutes > 43200) return send(res, 400, { error: 'arrivalMinutes must be 1–43200' });
      // L-4: 8-hex-char ids can collide; loop until unique.
      let id = randomUUID().slice(0, 8);
      while (store.getLink(id)) id = randomUUID().slice(0, 8);
      const link = {
        id,
        label: String(b.label || '').slice(0, 120),
        sellerWallet: b.sellerWallet,
        token: b.token,
        tokenSymbol: token.symbol,
        tokenMint: token.mint,
        amount: tokenAmount,
        pricing,
        amountRaw,
        hopCount,
        arrivalMinutes,
        createdAt: new Date().toISOString(),
        payments: [],
      };
      store.saveLink(link);
      return send(res, 201, { link: publicLink(link) });
    }

    // Create a MultiHopper v2 transfer for a link (payer known now).
    if (req.method === 'POST' && /^\/api\/links\/[^/]+\/payments$/.test(p)) {
      const id = p.split('/')[3];
      const link = store.getLink(id);
      if (!link) return send(res, 404, { error: 'link not found' });
      const b = await readBody(req);
      if (!isValidAddress(b.payerWallet)) return send(res, 400, { error: 'payerWallet is not a valid Solana address' });
      // H-1/M-4: reuse an open transfer ONLY for the same payer and only while
      // its payment window is still open. v2 binds payer/refundAddress, so
      // re-serving another wallet's transfer would refund payer_mismatch, and
      // re-serving an expired window would refund payment_window_closed.
      // Refresh the stored status first — never trust a stale one.
      const TERMINAL = ['delivered', 'refunded', 'failed', 'payment_window_closed', 'completed'];
      const open = link.payments.find((x) => !TERMINAL.includes(x.status));
      if (open) {
        try {
          const t = await mh.getV2Transfer(open.transferId);
          open.status = t.status;
          open.progress = t.progress || null;
          open.refundReason = t.refundReason || null;
          if (t.payment) open.payment = t.payment;
          if (t.fees) open.fees = t.fees;
          store.saveLink(link);
        } catch { /* keep last known status; the checks below still apply */ }
        const stillOpen = !TERMINAL.includes(open.status);
        const payBy = open.payment && open.payment.payBy ? new Date(open.payment.payBy) : null;
        const windowOpen = payBy && payBy.getTime() > Date.now();
        if (stillOpen && windowOpen && open.payerWallet === b.payerWallet) {
          return send(res, 200, { payment: open, reused: true });
        }
        if (stillOpen && windowOpen) {
          return send(res, 409, { error: 'This link already has an open payment for a different wallet. Pay from the wallet that started it, or ask the seller for a fresh link.' });
        }
        // Expired or terminal: fall through and create a fresh transfer.
      }
      const arrivalTime = new Date(Date.now() + link.arrivalMinutes * 60_000).toISOString();
      const body = {
        refundAddress: b.payerWallet,
        payer: b.payerWallet,
        amount: link.amountRaw,
        destination: link.sellerWallet,
        hopCount: link.hopCount,
        arrivalTime,
        // L-5: referenceId must identify this payment, not just the link.
        referenceId: `hopperpay-${link.id}-${link.payments.length + 1}`,
      };
      if (link.tokenMint) body.tokenMint = link.tokenMint;
      const t = await mh.createV2Transfer(body);
      const payment = {
        transferId: t.transferId,
        status: t.status,
        amount: t.amount,
        tokenMint: t.tokenMint || null,
        refundAddress: t.refundAddress,
        createdAt: t.createdAt,
        deadline: t.deadline,
        payment: t.payment || null,
        screening: t.screening || null,
        // M-6: keep the fee breakdown so the UI can show it (was discarded).
        fees: t.fees || null,
        payerWallet: b.payerWallet,
      };
      link.payments.push(payment);
      store.saveLink(link);
      return send(res, 201, { payment });
    }

    // Poll latest status for a link's most recent payment.
    if (req.method === 'GET' && /^\/api\/links\/[^/]+\/status$/.test(p)) {
      const id = p.split('/')[3];
      const link = store.getLink(id);
      if (!link) return send(res, 404, { error: 'link not found' });
      const last = link.payments[link.payments.length - 1];
      if (!last) return send(res, 200, { link: publicLink(link), payment: null });
      try {
        const t = await mh.getV2Transfer(last.transferId);
        last.status = t.status;
        last.progress = t.progress || null;
        last.refundReason = t.refundReason || null;
        if (t.payment) last.payment = t.payment;
        if (t.fees) last.fees = t.fees;
        store.saveLink(link);
      } catch (e) {
        // Keep last known status; surface the error so the UI is honest.
        return send(res, 200, { link: publicLink(link), payment: last, refreshError: e.message });
      }
      return send(res, 200, { link: publicLink(link), payment: last });
    }

    if (req.method === 'GET' && p.startsWith('/api/transfers/')) {
      const tid = p.split('/')[3];
      // L-3: transfer IDs are 64 hex chars; reject anything else before proxying.
      if (!/^[0-9a-f]{64}$/i.test(tid || '')) return send(res, 400, { error: 'invalid transfer id' });
      const t = await mh.getV2Transfer(tid);
      return send(res, 200, { transfer: t });
    }

    return send(res, 404, { error: 'not found' });
  } catch (e) {
    if (e.code === 'NO_API_KEY') return send(res, 503, { error: e.message });
    if (e.status) return send(res, e.status, { error: e.message, code: e.code });
    console.error(e);
    // L-2: never leak internals (fs/TypeError text) to clients.
    return send(res, 500, { error: 'internal error' });
  }
});

server.listen(PORT, () => {
  console.log(`HopperPay listening on http://localhost:${PORT} (env=${mh.envName}, apiKeyConfigured=${mh.keyConfigured()})`);
});
