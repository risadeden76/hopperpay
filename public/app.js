// HopperPay frontend — vanilla JS, no build step. Talks only to this server's
// /api/* endpoints; the MultiHopper key never reaches the browser.
let CONFIG = null;
let pollTimer = null;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function copyBtn(text) {
  return `<button type="button" class="copybtn" onclick="navigator.clipboard.writeText('${esc(text)}').then(()=>{this.textContent='Copied!';setTimeout(()=>this.textContent='Copy',1500)})">Copy</button>`;
}

async function api(path, opts) {
  const r = await fetch(path, { headers: { 'content-type': 'application/json' }, ...opts });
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

function linkCard(l) {
  const last = l.payments[l.payments.length - 1];
  const st = last ? `<span class="status ${esc(last.status)}">${esc(last.status)}</span>` : '<span class="status">unpaid</span>';
  return `<div class="card">
    <h3>${esc(l.label || 'Payment link')} — ${esc(l.amount)} ${esc(l.tokenSymbol)}</h3>
    <p>Seller: <span class="mono">${esc(l.sellerWallet)}</span></p>
    <p>Hops: ${l.hopCount} · deliver within ${l.arrivalMinutes} min · created ${esc(new Date(l.createdAt).toLocaleString())} ${st}</p>
    <p><a href="#/pay/${esc(l.id)}">Open pay view →</a> &nbsp; <a href="#/pay/${esc(l.id)}" onclick="event.preventDefault(); navigator.clipboard.writeText(location.origin + location.pathname + '#/pay/${esc(l.id)}').then(()=>alert('Link copied'))">Copy share link</a></p>
    ${last ? `<p>Transfer: <span class="mono">${esc(last.transferId)}</span></p>` : ''}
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
  await loadLinks().catch((e) => { $('#linksList').innerHTML = `<p class="msg err">${esc(e.message)}</p>`; });
}

async function showPay(id) {
  $('#view-home').hidden = true;
  $('#view-pay').hidden = false;
  $('#payStep1').hidden = false;
  $('#payStep2').hidden = true;
  $('#payMsg').textContent = '';
  clearInterval(pollTimer);
  const { link } = await api(`/api/links/${id}`).catch((e) => { $('#payDetails').innerHTML = `<p class="msg err">${esc(e.message)}</p>`; throw e; });
  $('#payTitle').textContent = `Pay ${link.amount} ${link.tokenSymbol}${link.label ? ' — ' + link.label : ''}`;
  $('#payDetails').innerHTML = `<div class="card">
    <p>Amount: <strong>${esc(link.amount)} ${esc(link.tokenSymbol)}</strong> (fee 0.5% on top, paid by you)</p>
    <p>To (seller): <span class="mono">${esc(link.sellerWallet)}</span></p>
    <p>Route: ${link.hopCount} hops · delivery within ${link.arrivalMinutes} minutes of payment</p>
    <p>Network: Solana ${esc(CONFIG.env)}</p>
  </div>`;
  $('#payForm').dataset.linkId = id;
  // If this link already has an open payment, jump straight to its instructions.
  const last = link.payments[link.payments.length - 1];
  if (last && (last.status === 'awaiting_payment' || last.status === 'preparing')) {
    renderPayment(link, last);
    startPolling(id);
  }
}

function renderPayment(link, pay) {
  $('#payStep1').hidden = true;
  $('#payStep2').hidden = false;
  const p = pay.payment;
  if (!p) { $('#payInstructions').innerHTML = '<p class="msg err">Payment instructions not available yet — refresh.</p>'; return; }
  const token = link.tokenSymbol;
  const isSol = !link.tokenMint;
  const amountHuman = isSol ? `${(Number(p.amount) / 1e9).toFixed(9).replace(/0+$/, '').replace(/\.$/, '')} SOL` : `${(Number(p.amount) / 10 ** (CONFIG.tokens.find((t) => t.id === link.token)?.decimals || 6))} ${token}`;
  $('#payInstructions').innerHTML = `<div class="card">
    <p>Send exactly <strong>${esc(amountHuman)}</strong>${p.solAmount ? ` plus <strong>${(Number(p.solAmount) / 1e9).toFixed(9)} SOL</strong> (screening fee, same address)` : ''} as ONE plain transfer to:</p>
    <p class="mono">${esc(p.address)} ${copyBtn(p.address)}</p>
    ${p.tokenAccount ? `<p>Token account (use this if your wallet won't send to the address above — it's an off-curve address):</p><p class="mono">${esc(p.tokenAccount)} ${copyBtn(p.tokenAccount)}</p>` : ''}
    <p>Pay before: <strong>${esc(new Date(p.payBy).toLocaleString())}</strong> (30-min window)</p>
    <p>Received so far: ${esc(p.received || '0')} · Transfer ID: <span class="mono">${esc(pay.transferId)}</span></p>
    <p class="hint">Send from the wallet you entered (${esc(pay.payerWallet)}). Any other sender, or a partial payment, is refunded automatically to that wallet — only the screening fee is kept on a refused screening.</p>
  </div>`;
  renderStatus(pay);
}

function renderStatus(pay) {
  const prog = pay.progress ? `<p>Progress: ${pay.progress.hops ? `hops ${pay.progress.hops.done}/${pay.progress.hops.total}` : ''} ${pay.progress.payouts ? `· payouts ${pay.progress.payouts.paid}/${pay.progress.payouts.total}` : ''}</p>` : '';
  $('#payStatus').innerHTML = `<div class="card">
    <p>Status: <span class="status ${esc(pay.status)}">${esc(pay.status)}</span></p>
    ${prog}
    ${pay.refundReason ? `<p>Refund reason: ${esc(pay.refundReason)}</p>` : ''}
    ${pay.status === 'delivered' ? `<p>✅ <strong>Delivered.</strong> The seller has been paid. Transfer ID <span class="mono">${esc(pay.transferId)}</span> — verify it on <a target="_blank" rel="noopener" href="${esc(CONFIG.explorer)}/address/${esc(pay.payment?.address || '')}">Solana Explorer (devnet)</a>.</p>` : ''}
    ${pay.status === 'refunded' || pay.status === 'payment_window_closed' ? `<p>Funds were returned to your refund address (${esc(pay.refundAddress)}).</p>` : ''}
  </div>`;
}

function startPolling(id) {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const { payment } = await api(`/api/links/${id}/status`);
      if (!payment) return;
      renderStatus(payment);
      if (['delivered', 'refunded', 'failed', 'payment_window_closed', 'completed'].includes(payment.status)) clearInterval(pollTimer);
    } catch (e) { /* keep last status; next tick retries */ }
  }, 5000);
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
  try {
    const { link } = await api('/api/links', { method: 'POST', body: JSON.stringify(Object.fromEntries(f)) });
    msg.textContent = `Link created: ${location.origin}${location.pathname}#/pay/${link.id}`;
    e.target.reset();
    await loadLinks();
  } catch (err) { msg.textContent = err.message; msg.className = 'msg err'; }
});

$('#payForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = e.target.dataset.linkId;
  const f = new FormData(e.target);
  const msg = $('#payMsg');
  msg.textContent = 'Contacting MultiHopper…'; msg.className = 'msg';
  try {
    const { link } = await api(`/api/links/${id}`);
    const { payment } = await api(`/api/links/${id}/payments`, { method: 'POST', body: JSON.stringify({ payerWallet: f.get('payerWallet') }) });
    renderPayment(link, payment);
    startPolling(id);
  } catch (err) { msg.textContent = err.message; msg.className = 'msg err'; }
});

window.addEventListener('hashchange', route);
loadConfig().then(route).catch((e) => { $('#envBadge').textContent = 'Server unreachable: ' + e.message; $('#envBadge').className = 'badge bad'; });
