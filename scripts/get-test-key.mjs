// HopperPay devnet setup: fresh throwaway devnet-only keypair + MultiHopper
// SIWS via the dashboard's own public tRPC API (same calls the UI makes):
//   POST /trpc/auth.createMessage -> { nonce, message }
//   sign message with throwaway keypair -> base58 signature
//   POST /trpc/auth.verifyUserWithSignature { nonce, address, signature, isHardwareWallet:false } -> { token }
//   POST /trpc/integrations.createApiKey { mode:"test", deliverToVerifiedEmail:false } -> { key: mh_test_... }
// The API key is written to .secrets/ (mode 600) and NEVER printed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'https://devnet.multihopper.com';
const SECRETS = path.join(__dirname, '..', '..', '.secrets');
const WALLET_FILE = path.join(SECRETS, 'devnet-wallet.json');
const KEY_FILE = path.join(SECRETS, 'multihopper-test-key.txt');

async function trpc(proc, input, token) {
  const url = `${BASE}/trpc/${proc}?batch=1`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ 0: input ?? null }),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`tRPC ${proc} non-JSON HTTP ${res.status}: ${text.slice(0, 300)}`); }
  const item = Array.isArray(json) ? json[0] : json;
  if (item?.error) throw new Error(`tRPC ${proc} error: ${JSON.stringify(item.error).slice(0, 500)}`);
  return item?.result?.data;
}

let kp;
if (fs.existsSync(WALLET_FILE)) {
  kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(WALLET_FILE, 'utf8'))));
  console.log('Reusing existing throwaway devnet wallet:', kp.publicKey.toBase58());
} else {
  kp = Keypair.generate();
  fs.writeFileSync(WALLET_FILE, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  console.log('Generated fresh throwaway devnet wallet:', kp.publicKey.toBase58());
  console.log('Secret key saved (mode 600) at:', WALLET_FILE);
}

const msg = await trpc('auth.createMessage', null);
console.log('createMessage ok, nonce:', msg?.nonce);
if (!msg?.message || !msg?.nonce) throw new Error('createMessage returned no message/nonce');

const sig = nacl.sign.detached(new TextEncoder().encode(msg.message), kp.secretKey);
const verified = await trpc('auth.verifyUserWithSignature', {
  nonce: msg.nonce, address: kp.publicKey.toBase58(), signature: bs58.encode(sig), isHardwareWallet: false,
});
if (!verified?.token) throw new Error('verify returned no token: ' + JSON.stringify(verified).slice(0, 300));
console.log('SIWS verified, session token obtained (not printed).');

const created = await trpc('integrations.createApiKey', { mode: 'test', deliverToVerifiedEmail: false }, verified.token);
const key = created?.key;
if (!key || !key.startsWith('mh_test_')) throw new Error('createApiKey unexpected: ' + JSON.stringify(created).slice(0, 300));
fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
console.log('SUCCESS: mh_test_ key created, saved (mode 600) at:', KEY_FILE);
// L10: print only the key-type prefix — no key characters at all.
console.log('Key prefix: mh_test_... (full value never printed)');
