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
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {
    // M-2: a corrupt store must NEVER silently wipe every link. Try the backup;
    // if that fails too, fail closed (throw) instead of returning empty.
    try { return JSON.parse(fs.readFileSync(FILE + '.bak', 'utf8')); } catch {
      if (e.code === 'ENOENT') return { links: [] };
      throw new Error('links store unreadable: ' + e.message);
    }
  }
}

function writeAll(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // M-2: atomic write (tmp + rename) so readers never see a torn file, and
  // keep a backup of the last good state.
  try { fs.copyFileSync(FILE, FILE + '.bak'); } catch { /* first write, no previous file */ }
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

// M-1: serialize writes through a promise queue. The old read-modify-write
// ran between an await (the MultiHopper call) and the write, so two concurrent
// pay requests could both read the same DB and the second write would drop
// the first payment record. Writes now run strictly in order.
let writeQueue = Promise.resolve();

export function listLinks() { return readAll().links.slice().reverse(); }
export function getLink(id) { return readAll().links.find((l) => l.id === id) || null; }
export function saveLink(link) {
  writeQueue = writeQueue.then(() => {
    const db = readAll();
    const i = db.links.findIndex((l) => l.id === link.id);
    if (i >= 0) db.links[i] = link; else db.links.push(link);
    writeAll(db);
  }).catch((e) => { console.error('store save failed:', e.message); });
  return link;
}
