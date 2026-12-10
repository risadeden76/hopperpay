// HopperPay E2E test on Solana devnet (test money only, clearly labeled).
// 1. Airdrop devnet SOL to a fresh throwaway payer wallet.
// 2. Create a payment link via the local HopperPay API (seller = another fresh wallet).
// 3. Create a MultiHopper v2 transfer for the link (payer wallet = throwaway).
// 4. Send ONE plain SOL transfer to payment.address for exactly payment.amount.
// 5. Poll GET /api/v2/solana/transfers/{id} until status = delivered.
// 6. Write evidence (transfer ID, signatures, timestamps) to build/test-evidence.md.
// Requires: server running (npm start) AND a mh_test_ key in build/.secrets/.
// NEVER run against mainnet; never use a real/user wallet here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.HOPPERPAY_URL || 'http://localhost:3000';
const EVIDENCE = path.join(__dirname, '..', '..', 'test-evidence.md');
const WALLET_FILE = path.join(__dirname, '..', '..', '.secrets', 'devnet-wallet.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function api(path, opts) {
  const r = await fetch(`${BASE}${path}`, { headers: { 'content-type': 'application/json' }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path} HTTP ${r.status}: ${j.error || JSON.stringify(j).slice(0, 300)}`);
  return j;
}

const payer = fs.existsSync(WALLET_FILE)
  ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(WALLET_FILE, 'utf8'))))
  : Keypair.generate();
const seller = Keypair.generate();
log('Payer (throwaway devnet):', payer.publicKey.toBase58());
log('Seller (fresh devnet):', seller.publicKey.toBase58());

const connection = new Connection('https://api.devnet.solana.com', 'confirmed');

// 1. Fund payer with devnet SOL (free faucet).
let bal = await connection.getBalance(payer.publicKey);
log('Payer balance before airdrop:', bal / LAMPORTS_PER_SOL, 'SOL');
if (bal < 0.5 * LAMPORTS_PER_SOL) {
  const sig = await connection.requestAirdrop(payer.publicKey, 2 * LAMPORTS_PER_SOL);
  await connection.confirmTransaction(sig, 'confirmed');
  bal = await connection.getBalance(payer.publicKey);
  log('Airdrop confirmed:', sig, 'balance now', bal / LAMPORTS_PER_SOL, 'SOL');
}

const health = await api('/api/health');
log('Server health:', JSON.stringify(health));
if (!health.apiKeyConfigured) throw new Error('ABORT: MultiHopper API key not configured on server — run scripts/get-test-key.mjs first.');

// 2. Create link: seller asks for 0.1 SOL, 3 hops, 10 min.
const amountSol = '0.1';
const { link } = await api('/api/links', { method: 'POST', body: JSON.stringify({ sellerWallet: seller.publicKey.toBase58(), token: 'SOL', amount: amountSol, label: 'E2E test payment (devnet, test money)', hopCount: 3, arrivalMinutes: 10 }) });
log('Link created:', link.id, link.amount, link.tokenSymbol);

// 3. Create v2 transfer (payer known now).
const { payment } = await api(`/api/links/${link.id}/payments`, { method: 'POST', body: JSON.stringify({ payerWallet: payer.publicKey.toBase58() }) });
log('v2 transfer created:', payment.transferId, 'status:', payment.status);
log('Pay exactly', payment.payment.amount, 'lamports to', payment.payment.address, 'by', payment.payment.payBy);

// 4. Send ONE plain SOL transfer for exactly payment.amount.
const payTo = new PublicKey(payment.payment.address);
const payAmount = BigInt(payment.payment.amount);
const sim = await connection.simulateTransaction(new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: payTo, lamports: Number(payAmount) })), [payer]);
if (sim.value.err) throw new Error('Simulation failed, NOT broadcasting: ' + JSON.stringify(sim.value.err));
const paySig = await sendAndConfirmTransaction(connection, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: payTo, lamports: Number(payAmount) })), [payer]);
log('Payment sent, signature:', paySig);

// 5. Poll until delivered (max ~15 min; hops take time).
let final = null;
const t0 = Date.now();
for (let i = 0; i < 90; i++) {
  await sleep(10_000);
  const { payment: cur } = await api(`/api/links/${link.id}/status`);
  log(`poll ${i + 1}: status=${cur.status}`, cur.progress ? JSON.stringify(cur.progress) : '');
  if (['delivered', 'refunded', 'failed', 'payment_window_closed', 'completed'].includes(cur.status)) { final = cur; break; }
}
if (!final) throw new Error('Timed out waiting for a terminal status after 15 min.');
const sellerBal = await connection.getBalance(seller.publicKey);
log('Final status:', final.status, '| Seller balance:', sellerBal / LAMPORTS_PER_SOL, 'SOL');

// 6. Evidence file.
const evidence = `# HopperPay E2E test evidence — Solana devnet (test money only)
- Date (UTC): ${new Date().toISOString()}
- Environment: devnet, MultiHopper v2 flow (POST /api/v2/solana/transfers -> one plain payment -> poll)
- Link ID: ${link.id} — seller asked ${amountSol} SOL, ${link.hopCount} hops, deliver within ${link.arrivalMinutes} min
- Seller wallet (fresh throwaway): ${seller.publicKey.toBase58()}
- Payer wallet (throwaway devnet): ${payer.publicKey.toBase58()}
- MultiHopper transfer ID: ${payment.transferId}
- Payment address: ${payment.payment.address}
- Payment amount: ${payment.payment.amount} lamports (${Number(payment.payment.amount) / LAMPORTS_PER_SOL} SOL incl. 0.5% fee)
- Payment tx signature (devnet): ${paySig}
- Explorer (devnet): https://explorer.solana.com/tx/${paySig}?cluster=devnet
- Final status: ${final.status}
- Seller balance after: ${sellerBal / LAMPORTS_PER_SOL} SOL
- Polling took: ${Math.round((Date.now() - t0) / 1000)}s
- Verdict: ${final.status === 'delivered' ? 'PASS — transfer reached delivered on devnet.' : 'FAIL — transfer ended ' + final.status + ', see server logs.'}
`;
fs.writeFileSync(EVIDENCE, evidence);
log('Evidence written to', EVIDENCE);
if (final.status !== 'delivered') process.exit(1);
log('E2E PASS');
