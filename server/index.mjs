// HopperPay server — Node.js, zero framework deps.
// Serves the frontend and a small JSON API. The MultiHopper API key lives
// server-side only (env var or build/.secrets file); it is never sent to clients.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PublicKey } from '@solana/web3.js';
import * as mh from './multihopper.mjs';
import * as store from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, '..', 'public');
const PORT = Number(process.env.PORT || 3000);

export const TOKENS = {
  SOL: { symbol: 'SOL', mint: null, decimals: 9, label: 'SOL (devnet)', devnetOnly: false },
  USDC: { symbol: 'USDC', mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDnc', decimals: 6, label: 'USDC devnet (Circle devnet mint)', devnetOnly: true },
  // USDT has no reliable devnet mint; mainnet-only. Listed here so the UI is honest about it.
  USDT: { symbol: 'USDT', mint: null, decimals: 6, label: 'USDT (mainnet only — not on devnet)', devnetOnly: true, unavailable: true },
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

function send(res, status, obj) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(status, { 'content-type': typeof obj === 'string' ? 'text/plain' : 'application/json' });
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
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }); }
}

// Public view of a link: never includes API keys (there are none stored on links).
function publicLink(l) {
  return { ...l };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // ---- static frontend ----
    if (req.method === 'GET' && !p.startsWith('/api/')) {
      let file = p === '/' ? 'index.html' : p.slice(1);
      if (file.includes('..')) return send(res, 400, 'bad path');
      const full = path.join(PUBLIC, file);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        return send(res, 404, 'not found');
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream' });
      return fs.createReadStream(full).pipe(res);
    }

    // ---- API ----
    if (req.method === 'GET' && p === '/api/health') {
      return send(res, 200, { ok: true, env: mh.envName, multihopper: mh.baseUrl, apiKeyConfigured: mh.keyConfigured() });
    }
    if (req.method === 'GET' && p === '/api/config') {
      return send(res, 200, {
        env: mh.envName,
        feeBps: 50,
        feeNote: 'MultiHopper charges 0.5% of the delivered amount, on top of the amount. Hop fee $0 under $50.',
        explorer: 'https://explorer.solana.com/?cluster=devnet',
        tokens: Object.entries(TOKENS).map(([k, t]) => ({ id: k, symbol: t.symbol, decimals: t.decimals, label: t.label, unavailable: !!t.unavailable })),
        apiKeyConfigured: mh.keyConfigured(),
      });
    }
    if (req.method === 'GET' && p === '/api/links') {
      return send(res, 200, { links: store.listLinks().map(publicLink) });
    }
    if (req.method === 'GET' && p.startsWith('/api/links/') && !p.endsWith('/status')) {
      const link = store.getLink(p.split('/')[3]);
      if (!link) return send(res, 404, { error: 'link not found' });
      return send(res, 200, { link: publicLink(link) });
    }

    if (req.method === 'POST' && p === '/api/links') {
      const b = await readBody(req);
      const token = TOKENS[b.token];
      if (!token || token.unavailable) return send(res, 400, { error: 'Unsupported token for this environment' });
      if (!isValidAddress(b.sellerWallet)) return send(res, 400, { error: 'sellerWallet is not a valid Solana address' });
      const amountRaw = toBaseUnits(String(b.amount ?? ''), token.decimals);
      if (!amountRaw) return send(res, 400, { error: 'amount must be a positive number within token decimals' });
      const hopCount = Number(b.hopCount ?? 3);
      if (!Number.isInteger(hopCount) || hopCount < 1 || hopCount > 10) return send(res, 400, { error: 'hopCount must be 1–10' });
      const arrivalMinutes = Number(b.arrivalMinutes ?? 10);
      if (!Number.isFinite(arrivalMinutes) || arrivalMinutes < 1 || arrivalMinutes > 43200) return send(res, 400, { error: 'arrivalMinutes must be 1–43200' });
      const link = {
        id: randomUUID().slice(0, 8),
        label: String(b.label || '').slice(0, 120),
        sellerWallet: b.sellerWallet,
        token: b.token,
        tokenSymbol: token.symbol,
        tokenMint: token.mint,
        amount: String(b.amount),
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
      // Reuse an existing awaiting_payment transfer instead of creating a duplicate.
      const open = link.payments.find((x) => x.status === 'awaiting_payment' || x.status === 'preparing');
      if (open) return send(res, 200, { payment: open, reused: true });
      const arrivalTime = new Date(Date.now() + link.arrivalMinutes * 60_000).toISOString();
      const body = {
        refundAddress: b.payerWallet,
        payer: b.payerWallet,
        amount: link.amountRaw,
        destination: link.sellerWallet,
        hopCount: link.hopCount,
        arrivalTime,
        referenceId: `hopperpay-${link.id}`,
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
        store.saveLink(link);
      } catch (e) {
        // Keep last known status; surface the error so the UI is honest.
        return send(res, 200, { link: publicLink(link), payment: last, refreshError: e.message });
      }
      return send(res, 200, { link: publicLink(link), payment: last });
    }

    if (req.method === 'GET' && p.startsWith('/api/transfers/')) {
      const tid = p.split('/')[3];
      const t = await mh.getV2Transfer(tid);
      return send(res, 200, { transfer: t });
    }

    return send(res, 404, { error: 'not found' });
  } catch (e) {
    if (e.code === 'NO_API_KEY') return send(res, 503, { error: e.message });
    if (e.status) return send(res, e.status, { error: e.message, code: e.code });
    console.error(e);
    return send(res, 500, { error: 'internal error: ' + e.message });
  }
});

server.listen(PORT, () => {
  console.log(`HopperPay listening on http://localhost:${PORT} (env=${mh.envName}, apiKeyConfigured=${mh.keyConfigured()})`);
});
