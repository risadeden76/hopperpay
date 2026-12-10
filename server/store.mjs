// Tiny JSON-file store for payment links. Links are local HopperPay records;
// the MultiHopper transfer is created lazily at pay time (the payer's wallet
// is only known then, and v2 needs payer/refundAddress up front).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.HOPPERPAY_DATA || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'links.json');

function readAll() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { links: [] }; }
}
function writeAll(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}

export function listLinks() { return readAll().links.slice().reverse(); }
export function getLink(id) { return readAll().links.find((l) => l.id === id) || null; }
export function saveLink(link) {
  const db = readAll();
  const i = db.links.findIndex((l) => l.id === link.id);
  if (i >= 0) db.links[i] = link; else db.links.push(link);
  writeAll(db);
  return link;
}
