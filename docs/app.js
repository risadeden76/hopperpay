// HopperPay frontend — vanilla JS, no build step. Talks to this server's
// /api/* endpoints by default; when served from GitHub Pages (or any static
// host), window.HOPPERPAY_API_BASE (set in config.js) points it at the live
// backend instead. The MultiHopper key never reaches the browser.
let CONFIG = null;
let pollTimer = null;

// API base: same origin by default, overridable for static hosting.
const API_BASE = (window.HOPPERPAY_API_BASE || '').replace(/\/$/, '');

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// M2: no inline onclick with interpolated values — esc() is HTML-escaping, not
// JS-string escaping, so a quote could break out of the handler. Copy buttons
// carry the value in data-copy; one delegated listener does the work.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn) return;
  navigator.clipboard.writeText(btn.dataset.copy).then(() => {
    const old = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = old; }, 1500);
  });
});

function copyBtn(text) {
  return `<button type="button" class="copybtn" data-copy="${esc(text)}">Copy</button>`;
}

// Mirror of the server's parseFiatAmount: Indonesian sellers type "150.000"
// (thousands separator) — Number() would read that as 150 and misprice the
// link 1000x. Keep the two implementations in sync.
function parseFiatAmount(value, currency = '') {
  let s = String(value ?? '').trim().replace(/[\s_]/g, '');
  if (!s || !/^-?[\d.,]+$/.test(s)) return NaN;
  const zeroDecimal = ['idr', 'php', 'thb'].includes(String(currency).toLowerCase());
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? '.' : ',';
    const grp = dec === '.' ? ',' : '.';
    s = s.split(grp).join('').replace(dec, '.');
  } else if (lastComma >= 0) {
    const tail = s.length - lastComma - 1;
    s = (zeroDecimal && tail === 3) || s.indexOf(',') !== lastComma
      ? s.split(',').join('') : s.replace(',', '.');
  } else if (lastDot >= 0) {
    const tail = s.length - lastDot - 1;
    if ((zeroDecimal && tail === 3) || s.indexOf('.') !== lastDot) s = s.split('.').join('');
  }
  return Number(s);
}

// 24h change chip from CoinGecko (green up / red down); hidden when absent.
function changeChip(change24h) {
  if (typeof change24h !== 'number' || !Number.isFinite(change24h)) return '';
  const up = change24h >= 0;
  return ` <span class="change ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${Math.abs(change24h).toFixed(2)}% (24h)</span>`;
}

// M3: one shared formatter for base-unit amounts (SOL lamports, USDC/USDT
// base units) — the token branch and the "received" line used raw division
// or raw integers before.
function formatBaseUnits(raw, decimals) {
  return (Number(raw) / 10 ** decimals).toFixed(decimals).replace(/0+$/, '').replace(/\.$/, '') || '0';
}

async function api(path, opts) {
  const r = await fetch(API_BASE + path, { headers: { 'content-type': 'application/json' }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

async function loadConfig() {
  CONFIG = await api('/api/config');
  const h = await api('/api/health').catch(() => null);
  const badge = $('#envBadge');
  badge.textContent = `Solana ${CONFIG.env} · MultiHopper fee 0.5% · API key ${CONFIG.apiKeyConfigured ? 'configured' : 'NOT configured — payments disabled until the server has a key'}`;
  badge.className = 'badge ' + (CONFIG.apiKeyConfigured ? 'ok' : 'bad');
  const sel = $('#tokenSelect');
  sel.innerHTML = CONFIG.tokens.map((t) => `<option value="${esc(t.id)}" ${t.unavailable ? 'disabled' : ''}>${esc(t.label)}${t.unavailable ? ' (unavailable)' : ''}</option>`).join('');
}

// Fiat-pricing line for a link (merchant priced in IDR/USD, CoinGecko rate).
function pricingLine(l) {
  if (!l.pricing) return '';
  const pr = l.pricing;
  return `<p>Priced at <strong>${esc(Number(pr.fiatAmount).toLocaleString('id-ID'))} ${esc(pr.currency)}</strong> · ${esc(pr.rateLabel)}${changeChip(pr.change24h)} · quoted ${esc(new Date(pr.quotedAt).toLocaleString())}${pr.mock ? ' · <span class="mock">MOCK rate (local test)</span>' : ''} <span class="attribution">Data by <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko</a></span></p>`;
}

function payPageUrl(id) {
  return location.origin + location.pathname + '#/pay/' + id;
}

function linkCard(l) {
  const last = l.payments[l.payments.length - 1];
  const st = last ? `<span class="status ${esc(last.status)}">${esc(last.status)}</span>` : '<span class="status">unpaid</span>';
  const url = payPageUrl(l.id);
  return `<div class="card">
    <div class="cardflex">
      <div class="cardmain">
        <h3>${esc(l.label || 'Payment link')} — ${esc(l.amount)} ${esc(l.tokenSymbol)}</h3>
        ${pricingLine(l)}
        <p>Seller: <span class="mono">${esc(l.sellerWallet)}</span></p>
        <p>Hops: ${l.hopCount} · deliver within ${l.arrivalMinutes} min · created ${esc(new Date(l.createdAt).toLocaleString())} ${st}</p>
        <p><a href="#/pay/${esc(l.id)}">Open pay view →</a> &nbsp; ${copyBtn(url)}</p>
        ${last ? `<p>Transfer: <span class="mono">${esc(last.transferId)}</span></p>` : ''}
      </div>
      <figure class="qrbox">
        <img class="qr" alt="QR code for this payment link" loading="lazy" src="${esc(API_BASE)}/api/qr?text=${encodeURIComponent(url)}">
        <figcaption>Scan to pay</figcaption>
      </figure>
    </div>
  </div>`;
}

async function loadLinks() {
  const { links } = await api('/api/links');
  $('#linksList').innerHTML = links.length ? links.map(linkCard).join('') : '<p class="hint">No links yet — create one above.</p>';
}

async function showHome() {
  clearInterval(pollTimer);
  $('#view-home').hidden = false;
  $('#view-pay').hidden = true;
  $('#view-receipt').hidden = true;
  await loadLinks().catch((e) => { $('#linksList').innerHTML = `<p class="msg err">${esc(e.message)}</p>`; });
}

// M4: generation counter — a slow fetch must not re-show the pay view or
// start polling after the user navigated away.
let payGen = 0;

async function showPay(id) {
  // M5: link IDs are 8 hex chars; anything else is rejected before fetching
  // (a path like ../../api/config would otherwise be fetched as a "link").
  if (!/^[0-9a-f]{8}$/.test(id)) {
    $('#view-home').hidden = true;
    $('#view-pay').hidden = false;
    $('#payStep1').hidden = true;
    $('#payDetails').innerHTML = '<p class="msg err">Invalid link ID.</p>';
    $('#payForm').dataset.linkId = '';
    return;
  }
  const gen = ++payGen;
  $('#view-home').hidden = true;
  $('#view-pay').hidden = false;
  $('#view-receipt').hidden = true;
  $('#payStep1').hidden = false;
  $('#payStep2').hidden = true;
  $('#payMsg').textContent = '';
  clearInterval(pollTimer);
  const { link } = await api(`/api/links/${id}`).catch((e) => {
    if (gen !== payGen) return {};
    // M5: on a bad/expired link, hide the pay form and clear the bound link
    // ID — otherwise Step 1 stays live and submits for a stale link.
    $('#payDetails').innerHTML = `<p class="msg err">${esc(e.message)}</p>`;
    $('#payStep1').hidden = true;
    $('#payForm').dataset.linkId = '';
    throw e;
  });
  if (gen !== payGen || !link) return;
  $('#payTitle').textContent = `Pay ${link.amount} ${link.tokenSymbol}${link.label ? ' — ' + link.label : ''}`;
  $('#payDetails').innerHTML = `<div class="card">
    <p>Amount: <strong>${esc(link.amount)} ${esc(link.tokenSymbol)}</strong> (MultiHopper fees on top, paid by you — the exact total is shown in step 2)</p>
    ${pricingLine(link)}
    <p>To (seller): <span class="mono">${esc(link.sellerWallet)}</span></p>
    <p>Route: ${link.hopCount} hops · delivery within ${link.arrivalMinutes} minutes of payment</p>
    <p>Network: Solana ${esc(CONFIG.env)}</p>
  </div>`;
  $('#payForm').dataset.linkId = id;
  // If this link already has an open payment, jump straight to its instructions.
  // M-4: any non-terminal transfer is still in flight — resume it. `preparing`
  // is not a v2 status; the old check missed screening/in_transit/paying.
  // H6: re-validate with the server first — the stored status may be stale
  // (a payment refunded/expired since the list was loaded would otherwise be
  // served as live instructions with a dead payBy).
  const TERMINAL = ['delivered', 'refunded', 'failed', 'payment_window_closed', 'completed'];
  const last = link.payments[link.payments.length - 1];
  if (last) {
    try {
      const { payment } = await api(`/api/links/${id}/status`);
      if (gen !== payGen) return;
      if (payment) {
        if (!TERMINAL.includes(payment.status)) {
          renderPayment(link, payment);
          startPolling(id);
        } else {
          // B-26: a terminal payment must show its outcome (status card +
          // receipt), not Step 1 — a payer reloading a delivered link was
          // asked to enter a wallet for a payment that already happened.
          $('#payStep1').hidden = true;
          $('#payStep2').hidden = false;
          renderStatus(payment); // renders the receipt too when delivered
        }
        return;
      }
    } catch { /* fall back to the stored payment below */ }
    if (!TERMINAL.includes(last.status)) {
      renderPayment(link, last);
      startPolling(id);
    } else {
      $('#payStep1').hidden = true;
      $('#payStep2').hidden = false;
      renderStatus(last); // renders the receipt too when delivered
    }
  }
}

function renderPayment(link, pay) {
  $('#payStep1').hidden = true;
  $('#payStep2').hidden = false;
  const p = pay.payment;
  if (!p) { $('#payInstructions').innerHTML = '<p class="msg err">Payment instructions not available yet — refresh.</p>'; return; }
  const token = link.tokenSymbol;
  const isSol = !link.tokenMint;
  const dec = isSol ? 9 : (CONFIG.tokens.find((t) => t.id === link.token)?.decimals || 6);
  const amountHuman = `${formatBaseUnits(p.amount, dec)} ${token}`;
  // M-6: show the fee breakdown so the total adds up (amount + platform +
  // screening + network + hops = exact total). v2 fee fields are in the
  // token's base units (lamports for SOL).
  const feeRows = pay.fees ? (() => {
    const fmt = (v) => formatBaseUnits(v, dec);
    const f = pay.fees;
    return `<p class="hint">Fee breakdown (all included in the total above): amount ${fmt(link.amountRaw)} + platform ${fmt(f.platformFee)} + screening ${fmt(f.screeningFeeLamports)} + network ${fmt(f.networkFeeLamports)} + hops ${fmt(f.hopFeeLamports)}${f.intermediateHops ? ` (${f.intermediateHops} intermediate hops)` : ''} ${token}.</p>`;
  })() : '';
  // L1: the payment window is derived from payBy − createdAt, not hard-coded —
  // a MultiHopper change to the window length must not silently lie.
  const windowMin = Math.max(1, Math.round((new Date(p.payBy) - new Date(pay.createdAt)) / 60000));
  // Solana Pay URL: wallet apps prefill recipient + exact total (+ SPL mint
  // for token payments). The QR encodes the same URL for scan-to-pay.
  const totalHuman = formatBaseUnits(p.amount, dec);
  const solanaPay = `solana:${p.address}?amount=${totalHuman}`
    + (link.tokenMint ? `&spl-token=${link.tokenMint}` : '')
    + `&label=${encodeURIComponent('HopperPay')}&message=${encodeURIComponent(link.label || 'HopperPay payment')}`;
  $('#payInstructions').innerHTML = `<div class="card">
    <div class="cardflex">
      <div class="cardmain">
        <p>Send exactly <strong>${esc(amountHuman)}</strong> as ONE plain transfer to:</p>
        <p class="mono">${esc(p.address)} ${copyBtn(p.address)}</p>
        ${feeRows}
        <p>Pay before: <strong>${esc(new Date(p.payBy).toLocaleString())}</strong> (${windowMin}-min window)</p>
        <p>Received so far: ${esc(formatBaseUnits(p.received || '0', dec))} ${esc(token)} · Transfer ID: <span class="mono">${esc(pay.transferId)}</span></p>
        <p><a class="walletbtn" href="${esc(solanaPay)}">Open in wallet app</a></p>
        <p class="hint">Send from the wallet you entered (${esc(pay.payerWallet)}). Any other sender, or a partial payment, is refunded automatically to that wallet — only the screening fee is kept on a refused screening.</p>
      </div>
      <figure class="qrbox">
        <img class="qr" alt="Solana Pay QR code for the exact payment" src="${esc(API_BASE)}/api/qr?text=${encodeURIComponent(solanaPay)}">
        <figcaption>Scan with a Solana wallet</figcaption>
      </figure>
    </div>
  </div>`;
  renderStatus(pay);
}

function renderStatus(pay) {
  const prog = pay.progress ? `<p>Progress: ${pay.progress.hops ? `hops ${pay.progress.hops.done}/${pay.progress.hops.total}` : ''} ${pay.progress.payouts ? `· payouts ${pay.progress.payouts.paid}/${pay.progress.payouts.total}` : ''}</p>` : '';
  // M-5: the explorer base is now bare (no query string) — append the cluster
  // param per environment, otherwise the path is swallowed into the query.
  // M7: no Explorer link at all when there is no payment address to link to.
  const cluster = CONFIG.env === 'mainnet' ? '' : '?cluster=devnet';
  const explorerLink = pay.payment?.address
    ? ` — verify it on <a target="_blank" rel="noopener" href="${esc(CONFIG.explorer)}/address/${esc(pay.payment.address)}${cluster}">Solana Explorer (${esc(CONFIG.env)})</a>`
    : '';
  $('#payStatus').innerHTML = `<div class="card">
    <p>Status: <span class="status ${esc(pay.status)}">${esc(pay.status)}</span></p>
    ${prog}
    ${pay.refundReason ? `<p>Refund reason: ${esc(pay.refundReason)}</p>` : ''}
    ${pay.status === 'delivered' ? `<p>✅ <strong>Delivered.</strong> The seller has been paid. Transfer ID <span class="mono">${esc(pay.transferId)}</span>${explorerLink}.</p>` : ''}
    ${pay.status === 'refunded' ? `<p>Funds were returned to your refund address (${esc(pay.refundAddress)})${pay.refundReason === 'screening_refused' || pay.refundReason === 'payer_mismatch' ? ', minus the screening fee kept by MultiHopper' : ''}.</p>` : ''}
    ${pay.status === 'payment_window_closed' ? `<p>Payment window closed — no payment was made, so nothing was refunded.</p>` : ''}
  </div>`;
  if (pay.status === 'delivered') renderReceipt(pay);
}

// H4: a real receipt — the docs and the demo script claimed one, but the
// #view-receipt section was empty and never populated. Filled on delivered.
function renderReceipt(pay) {
  // All v2 amounts are in the token's base units: 9 decimals for SOL,
  // 6 for the SPL tokens used here.
  const dec = pay.tokenMint ? 6 : 9;
  const fmt = (v) => formatBaseUnits(v, dec);
  const fees = pay.fees;
  const totalSent = pay.payment?.amount || pay.amount || '0';
  const deliveredAt = new Date().toLocaleString();
  const cluster = CONFIG.env === 'mainnet' ? '' : '?cluster=devnet';
  const explorerLink = pay.payment?.address
    ? `<a target="_blank" rel="noopener" href="${esc(CONFIG.explorer)}/address/${esc(pay.payment.address)}${cluster}">Solana Explorer (${esc(CONFIG.env)})</a>`
    : '—';
  const section = $('#view-receipt');
  section.innerHTML = `<div class="card">
    <h3>Receipt — delivered ${esc(deliveredAt)}</h3>
    <p>Amount delivered: <strong>${esc(fmt(pay.amount || '0'))}</strong></p>
    ${fees ? `<p>Paid by payer (total): <strong>${esc(fmt(totalSent))}</strong> — amount ${esc(fmt(pay.amount))} + platform ${esc(fmt(fees.platformFee))} + screening ${esc(fmt(fees.screeningFeeLamports))} + network ${esc(fmt(fees.networkFeeLamports))} + hops ${esc(fmt(fees.hopFeeLamports))}</p>` : ''}
    <p>Transfer ID: <span class="mono">${esc(pay.transferId)}</span></p>
    <p>Verify: ${explorerLink}</p>
  </div>`;
  section.hidden = false;
}

function startPolling(id) {
  clearInterval(pollTimer);
  // M6: after repeated failures, tell the user instead of polling silently
  // forever; stop after ~10 consecutive failures with a refresh hint.
  let failures = 0;
  pollTimer = setInterval(async () => {
    try {
      const { payment } = await api(`/api/links/${id}/status`);
      failures = 0;
      const note = $('#pollNote');
      if (note) note.remove();
      if (!payment) return;
      renderStatus(payment);
      if (['delivered', 'refunded', 'failed', 'payment_window_closed', 'completed'].includes(payment.status)) clearInterval(pollTimer);
    } catch (e) {
      failures++;
      if (failures === 3) {
        $('#payStatus').insertAdjacentHTML('beforeend', '<p id="pollNote" class="msg err">Status refresh failed — retrying…</p>');
      }
      if (failures >= 10) {
        clearInterval(pollTimer);
        const note = $('#pollNote');
        if (note) note.textContent = 'Status refresh failed repeatedly — the server may be down. Refresh the page to retry.';
      }
    }
  }, 5000);
}

// ---- Fiat pricing (CoinGecko) ----
// Seller prices in IDR/USD; the server quotes the token amount from
// CoinGecko. The quote expires in 2 minutes; creating a link re-quotes
// server-side and rejects if the rate moved >0.5%.
let currentQuote = null;
let quoteTimer = null;
let quoteDebounce = null;
// 24h sparkline (CoinGecko market_chart via /api/market), cached client-side
// per token/currency; hidden entirely if the fetch fails — never fake data.
let spark = { key: '', svg: '' };

function pricingMode() { return $('#pricingMode').value; }

const AMOUNT_PLACEHOLDERS = {
  IDR: 'e.g. 150.000', USD: 'e.g. 10', MYR: 'e.g. 50', SGD: 'e.g. 15',
  PHP: 'e.g. 500', THB: 'e.g. 350', EUR: 'e.g. 10', TOKEN: 'e.g. 10.5',
};

async function loadSparkline(token, currency) {
  const key = `${token}:${currency}`;
  if (spark.key === key) return;
  spark = { key, svg: '' };
  try {
    const { market } = await api(`/api/market?token=${encodeURIComponent(token)}&currency=${encodeURIComponent(currency.toLowerCase())}`);
    if (spark.key !== key) return; // selection changed while fetching
    const pts = market.points.map((p) => p[1]);
    const min = Math.min(...pts); const max = Math.max(...pts);
    const range = max - min || 1;
    const w = 260; const h = 48; const pad = 3;
    const coords = pts.map((v, i) => [
      pad + (i / (pts.length - 1)) * (w - pad * 2),
      h - pad - ((v - min) / range) * (h - pad * 2),
    ]);
    const line = coords.map((c) => c.map((n) => n.toFixed(1)).join(',')).join(' ');
    const up = market.change24h >= 0;
    spark.svg = `<svg class="spark" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(token)} price, last 24 hours">`
      + `<polyline points="${line}" fill="none" stroke="${up ? '#2e9e5b' : '#c0392b'}" stroke-width="2" stroke-linejoin="round"/></svg>`
      + `<span class="hint">${esc(token)} last 24h${market.mock ? ' (MOCK)' : ''}</span>`;
  } catch { spark.svg = ''; }
  renderQuote();
}

function renderQuote() {
  const box = $('#quoteBox');
  const mode = pricingMode();
  $('#amountLabel').textContent = mode === 'TOKEN' ? 'Amount (token)' : `Price (${mode})`;
  $('#amountInput').placeholder = AMOUNT_PLACEHOLDERS[mode] || 'e.g. 10';
  if (mode === 'TOKEN') { box.innerHTML = ''; currentQuote = null; return; }
  if (!currentQuote) { box.innerHTML = '<span class="hint">Enter a price to see the live converted amount.</span>'; return; }
  if (currentQuote.error) {
    box.innerHTML = `<span class="msg err">${esc(currentQuote.error)}</span> <button type="button" id="quoteRefresh">Retry</button>`;
    $('#quoteRefresh').addEventListener('click', refreshQuote);
    return;
  }
  const q = currentQuote;
  const secsLeft = Math.max(0, Math.round((new Date(q.expiresAt) - Date.now()) / 1000));
  const expired = secsLeft <= 0;
  box.innerHTML = `${q.mock ? '<span class="mock">⚠ MOCK rate — local test only, not live data.</span><br>' : ''}
    Customer pays <strong>${esc(q.tokenAmount)} ${esc(q.token)}</strong>
    for ${esc(Number(q.fiatAmount).toLocaleString('id-ID'))} ${esc(q.currency)}<br>
    Rate: ${esc(q.rateLabel)}${changeChip(q.change24h)} · quoted ${esc(new Date(q.quotedAt).toLocaleTimeString())} ·
    ${expired ? '<strong>quote expired</strong>' : `expires in ${secsLeft}s`}
    <button type="button" id="quoteRefresh">Refresh quote</button><br>
    ${spark.key === `${q.token}:${q.currency}` && spark.svg ? `<span class="sparkwrap">${spark.svg}</span><br>` : ''}
    <span class="attribution">Data by <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko</a></span>`;
  $('#quoteRefresh').addEventListener('click', refreshQuote);
}

async function refreshQuote() {
  const mode = pricingMode();
  if (mode === 'TOKEN') { renderQuote(); return; }
  const raw = $('#amountInput').value.trim();
  const amount = parseFiatAmount(raw, mode);
  const token = $('#tokenSelect').value;
  if (!raw || !(amount > 0) || !token) { currentQuote = null; renderQuote(); return; }
  loadSparkline(token, mode);
  try {
    const { quote } = await api(`/api/quote?amount=${encodeURIComponent(amount)}&currency=${mode.toLowerCase()}&token=${encodeURIComponent(token)}`);
    currentQuote = quote;
  } catch (e) {
    currentQuote = { error: e.message };
  }
  renderQuote();
  clearInterval(quoteTimer);
  quoteTimer = setInterval(renderQuote, 1000); // expiry countdown
}

function scheduleQuote() {
  clearTimeout(quoteDebounce);
  quoteDebounce = setTimeout(refreshQuote, 400);
}
document.addEventListener('DOMContentLoaded', () => {
  $('#pricingMode').addEventListener('change', scheduleQuote);
  $('#amountInput').addEventListener('input', scheduleQuote);
  $('#tokenSelect').addEventListener('change', scheduleQuote);
  // Remember the seller's own (public) wallet address between visits.
  try {
    const saved = localStorage.getItem('hopperpay.sellerWallet');
    if (saved) $('#createForm').elements.sellerWallet.value = saved;
  } catch { /* private mode */ }
  renderQuote();
});

// Live price ticker (CoinGecko via /api/prices, refreshed every 60s).
// Hidden entirely on error — no rate is ever shown without live data.
async function loadTicker() {
  const el = $('#priceTicker');
  try {
    const board = await api('/api/prices?currency=idr');
    el.innerHTML = board.prices
      .filter((p) => p.token !== 'USDT')
      .map((p) => `<span class="tick"><strong>${esc(p.token)}</strong> ${esc(p.rateLabel.replace(`1 ${p.token} = `, ''))}${changeChip(p.change24h)}</span>`)
      .join('')
      + `<span class="attribution">${board.mock ? 'MOCK rates · ' : ''}Data by <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko</a></span>`;
  } catch { el.innerHTML = ''; }
}

function route() {
  const h = location.hash || '#/';
  if (h.startsWith('#/pay/')) showPay(h.slice(6)).catch(() => {});
  else showHome();
}

$('#createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const msg = $('#createMsg');
  msg.textContent = 'Creating…'; msg.className = 'msg';
  // M-1: disable while in flight so a double-click can't create two links.
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    const payload = Object.fromEntries(f);
    const mode = pricingMode();
    if (mode !== 'TOKEN') {
      if (!currentQuote || currentQuote.error) throw new Error('No live quote yet — check the quote box above before creating the link.');
      if (new Date(currentQuote.expiresAt) <= new Date()) throw new Error('Quote expired — refresh the quote and confirm the new amount.');
      payload.priceCurrency = mode;
      payload.priceAmount = parseFiatAmount(payload.amount, mode);
      payload.quotedRate = currentQuote.rate;
      delete payload.amount; // server converts from the CoinGecko quote
    }
    const { link } = await api('/api/links', { method: 'POST', body: JSON.stringify(payload) });
    // L3: the created link is a real clickable link, not plain text.
    msg.innerHTML = `Link created: <a href="#/pay/${esc(link.id)}">${esc(payPageUrl(link.id))}</a>`;
    // Keep the seller wallet filled for the next link (and remember it).
    const sellerWallet = payload.sellerWallet;
    e.target.reset();
    e.target.elements.sellerWallet.value = sellerWallet || '';
    try { localStorage.setItem('hopperpay.sellerWallet', sellerWallet || ''); } catch { /* private mode */ }
    currentQuote = null; renderQuote();
    await loadLinks();
  } catch (err) { msg.textContent = err.message; msg.className = 'msg err'; }
  finally { btn.disabled = false; }
});

$('#payForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = e.target.dataset.linkId;
  const f = new FormData(e.target);
  const msg = $('#payMsg');
  msg.textContent = 'Contacting MultiHopper…'; msg.className = 'msg';
  // M-1: disable while in flight so a double-click can't create two transfers.
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    const { link } = await api(`/api/links/${id}`);
    const { payment } = await api(`/api/links/${id}/payments`, { method: 'POST', body: JSON.stringify({ payerWallet: f.get('payerWallet') }) });
    renderPayment(link, payment);
    startPolling(id);
  } catch (err) { msg.textContent = err.message; msg.className = 'msg err'; }
  finally { btn.disabled = false; }
});

window.addEventListener('hashchange', route);
// M12: if /api/config fails, route() must still run — otherwise the link list
// stays stuck on "Loading…" forever with no error shown.
loadConfig().catch((e) => { $('#envBadge').textContent = 'Server unreachable: ' + e.message; $('#envBadge').className = 'badge bad'; }).finally(route);
loadTicker();
setInterval(loadTicker, 60_000);
