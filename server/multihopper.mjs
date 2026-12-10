// MultiHopper API client (server-side only — the API key never leaves this process).
// v2 flow (docs 2026-12-08): POST /api/v2/solana/transfers -> payer sends ONE plain
// payment to payment.address -> poll GET /api/v2/solana/transfers/{id} until delivered.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.MULTIHOPPER_BASE || 'https://devnet.multihopper.com';
const ENV = process.env.MULTIHOPPER_ENV || 'devnet';

function loadKey() {
  if (process.env.MULTIHOPPER_API_KEY) return process.env.MULTIHOPPER_API_KEY.trim();
  for (const p of [
    path.join(__dirname, '..', '..', '.secrets', 'multihopper-test-key.txt'),
    path.join(__dirname, '..', '.secrets', 'multihopper-test-key.txt'),
  ]) {
    try { const k = fs.readFileSync(p, 'utf8').trim(); if (k) return k; } catch { /* not present */ }
  }
  return null;
}

export const apiKey = loadKey();
export const envName = ENV;
export const baseUrl = BASE;

export function keyConfigured() { return Boolean(apiKey); }

async function call(method, p, body) {
  if (!apiKey) {
    const e = new Error('MultiHopper API key not configured. Set MULTIHOPPER_API_KEY or place mh_test_ key in build/.secrets/multihopper-test-key.txt (mode 600).');
    e.code = 'NO_API_KEY'; throw e;
  }
  const headers = { 'x-api-key': apiKey, 'content-type': 'application/json' };
  if (method === 'POST') headers['Idempotency-Key'] = randomUUID();
  const res = await fetch(`${BASE}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep raw */ }
  if (!res.ok) {
    const err = new Error(json?.error?.message || `MultiHopper ${method} ${p} failed: HTTP ${res.status} ${text.slice(0, 300)}`);
    err.code = json?.error?.code || `HTTP_${res.status}`;
    err.status = res.status;
    err.body = json || text;
    throw err;
  }
  return json;
}

/** Create a v2 settlement transfer. body per OpenAPI SolanaSettlementCreate. */
export function createV2Transfer(body) {
  return call('POST', '/api/v2/solana/transfers', body);
}

/** Get one v2 transfer (status read from chain). */
export function getV2Transfer(transferId) {
  return call('GET', `/api/v2/solana/transfers/${transferId}`);
}

/** List recent v2 transfers for this key. */
export function listV2Transfers(limit = 20) {
  return call('GET', `/api/v2/solana/transfers?limit=${limit}`);
}

/** v1 fee estimate (used to verify a token mint is supported before offering it). */
export function estimateV1(body) {
  return call('POST', '/api/v1/transfers/estimate', body);
}
