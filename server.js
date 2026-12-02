// Eddy OS – web POS server. Zero dependencies (Node 22+ with built-in node:sqlite).
// One SQLite file per store: data/<STORE_ID>.db  -> run one instance per supermarket.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { seedDemo } from './seed.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 3000;
const STORE = (process.env.STORE_ID || 'eddy').replace(/[^a-z0-9_-]/gi, '') || 'eddy';
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });

const DBF = path.join(DATA, `${STORE}.db`);
(function guardDatabase() { // after a power cut: if the database file is damaged, set it aside and restore the newest backup automatically
  if (!fs.existsSync(DBF)) return;
  let good = false; try { const t = new DatabaseSync(DBF); good = t.prepare('PRAGMA quick_check').get().quick_check === 'ok'; t.close(); } catch { /* damaged */ }
  if (good) return;
  const bkDir = process.env.BACKUP_DIR || path.join(DATA, 'backups'), re = new RegExp(`^${STORE}-\\d{4}-\\d{2}-\\d{2}-\\d{2}-\\d{2}\\.db$`);
  const newest = fs.existsSync(bkDir) ? fs.readdirSync(bkDir).filter((n) => re.test(n)).sort().reverse()[0] : null;
  const stamp = Date.now(); for (const x of ['', '-wal', '-shm']) if (fs.existsSync(DBF + x)) fs.renameSync(DBF + x, `${DBF}${x}.corrupt-${stamp}`);
  if (newest) { fs.copyFileSync(path.join(bkDir, newest), DBF); console.error(`  DATABASE WAS DAMAGED. Restored backup ${newest}. The damaged file was kept as ${path.basename(DBF)}.corrupt-${stamp}`); }
  else console.error('  DATABASE WAS DAMAGED and no backup exists. Starting empty; the damaged file was kept.');
})();
const db = new DatabaseSync(DBF);
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA checkpoint_fullfsync=ON; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('owner','cashier')),
  salt TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS items(
  id INTEGER PRIMARY KEY AUTOINCREMENT, barcode TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  name_ar TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL, cost_cents INTEGER NOT NULL DEFAULT 0,
  stock REAL NOT NULL DEFAULT 0, min_stock REAL NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT 'pc',
  image TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS item_barcodes(barcode TEXT PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS sales(
  id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, user_id INTEGER, user_name TEXT,
  total_cents INTEGER NOT NULL, cost_cents INTEGER NOT NULL DEFAULT 0, rate INTEGER NOT NULL,
  method TEXT NOT NULL, currency TEXT NOT NULL, tendered REAL, change_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok');
CREATE TABLE IF NOT EXISTS sale_items(
  id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  item_id INTEGER, barcode TEXT, name TEXT NOT NULL, qty REAL NOT NULL,
  price_cents INTEGER NOT NULL, cost_cents INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_sales_created ON sales(created_at);
CREATE INDEX IF NOT EXISTS ix_saleitems_sale ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS ix_saleitems_item ON sale_items(item_id);
`);

// ---------- settings ----------
const DEFAULTS = { store_name: 'Eddy’s Market', rate: '90000', footer: 'Thank you for shopping with us', tz: 'Asia/Beirut', shop_on: '1', shop_wa: '', shop_card: '1', shop_whish: '', shop_spin: '1', photo_auto: '1', lock_min: '15' };
const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? DEFAULTS[k];
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
const publicSettings = () => ({ shop_card: getSetting('shop_card') === '1', shop_whish: getSetting('shop_whish'), photo_auto: getSetting('photo_auto') === '1', lock_min: +getSetting('lock_min'), shop_on: getSetting('shop_on') === '1', shop_spin: getSetting('shop_spin') === '1', shop_wa: getSetting('shop_wa'), store_name: getSetting('store_name'), rate: +getSetting('rate'), footer: getSetting('footer'), tz: getSetting('tz'), store_id: STORE, print_mode: getSetting('print_mode') || 'browser', print_auto: getSetting('print_auto') === '1', print_drawer: getSetting('print_drawer') === '1' });
if (getSetting('store_name') === 'Eddy Market') setSetting('store_name', DEFAULTS.store_name); // renamed brand

// ---------- users / auth ----------
const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
function createUser(name, role, pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return db.prepare('INSERT INTO users(name,role,salt,hash) VALUES(?,?,?,?)').run(name, role, salt, hashPin(pin, salt)).lastInsertRowid;
}
function setPin(id, pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE users SET salt=?, hash=? WHERE id=?').run(salt, hashPin(pin, salt), id);
}
const randomPin = () => String(crypto.randomInt(100000, 1000000));
function announceOwnerPin(pin, why) {
  const file = path.join(DATA, `${STORE}.owner-pin.txt`);
  fs.writeFileSync(file, `${pin}\n`, { mode: 0o600 });
  console.log(`\n  ${why}\n  Owner PIN: ${pin}   (also saved in ${file})\n  Change it in Settings after your first login.\n`);
}
if (process.argv.includes('--reset-owner-pin')) {
  const o = db.prepare("SELECT id FROM users WHERE role='owner' ORDER BY id LIMIT 1").get();
  const pin = randomPin();
  if (o) setPin(o.id, pin); else createUser('Owner', 'owner', pin);
  announceOwnerPin(pin, 'Owner PIN reset.');
  process.exit(0);
}
if (!db.prepare("SELECT 1 FROM users WHERE role='owner'").get()) {
  const pin = randomPin();
  createUser('Owner', 'owner', pin);
  announceOwnerPin(pin, `First run for store "${STORE}".`);
}
if ((!db.prepare('SELECT 1 FROM items LIMIT 1').get() && process.env.SEED_DEMO !== '0') || process.env.SEED_DEMO === '1') {
  seedDemo(db);
  console.log('  Demo items loaded (set SEED_DEMO=0 to start empty).');
}

db.exec(`CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, exp INTEGER NOT NULL, keep INTEGER NOT NULL DEFAULT 0);`);
const sh = (t) => crypto.createHash('sha256').update(t).digest('hex'); // only a hash of each token is stored
const SESS_SHORT = 12 * 3600e3, SESS_KEEP = 30 * 86400e3;
const qSess = db.prepare('SELECT s.exp,s.keep,u.id,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id AND u.active=1 WHERE s.token=?');
db.prepare('DELETE FROM sessions WHERE exp<?').run(Date.now()); setInterval(() => db.prepare('DELETE FROM sessions WHERE exp<?').run(Date.now()), 3600e3).unref();
const fails = new Map();    // ip -> {n, until}
function authUser(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!t) return null; const h = sh(t), s = qSess.get(h);
  if (!s) return null;
  const n = Date.now();
  if (s.exp < n) { db.prepare('DELETE FROM sessions WHERE token=?').run(h); return null; }
  if (s.keep && s.exp - n < SESS_KEEP - 86400e3) db.prepare('UPDATE sessions SET exp=? WHERE token=?').run(n + SESS_KEEP, h); // stays signed in while it keeps being used
  return { id: s.id, name: s.name, role: s.role };
}

// ---------- money + search ----------
const toLL = (cents, rate) => Math.round((cents / 100) * rate / 1000) * 1000;
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const norm = (s) => String(s ?? '').toLowerCase().replace(/[\u00C0-\u024F]/g, (c) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
  .replace(/[ً-ْٰـ]/g, '').replace(/[إأآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d)).replace(/\s+/g, ' ').trim();

let cache = null;
const invalidate = () => { cache = null; };
function loadCache() {
  if (cache) return cache;
  const extra = new Map();
  for (const r of db.prepare('SELECT barcode,item_id FROM item_barcodes').all()) {
    if (!extra.has(r.item_id)) extra.set(r.item_id, []);
    extra.get(r.item_id).push(r.barcode);
  }
  cache = db.prepare('SELECT id,barcode,name,name_ar,category,price_cents,cost_cents,stock,min_stock,unit,updated_at,(image IS NOT NULL AND image<>\'\') AS has_image FROM items WHERE active=1 ORDER BY name').all()
    .map((i) => ({ ...i, has_image: !!i.has_image, extra: extra.get(i.id) || [], h: norm(`${i.name} ${i.name_ar} ${i.category} ${i.barcode} ${(extra.get(i.id) || []).join(' ')}`) }));
  cache.vocab = new Set(); for (const i of cache) for (const w of i.h.split(' ')) if (w && !/^\d+$/.test(w)) cache.vocab.add(w);
  return cache;
}
// Synonym groups (EN / FR / AR / common misspellings). A query word matches an item if the item contains the word or any synonym.
const SYN = [
  ['cigarette', 'cigarettes', 'cigarete', 'cigarret', 'cigar', 'tobacco', 'tabac', 'دخان', 'سجاير', 'سجائر', 'سيجاره', 'سيجارة', 'تبغ', 'دخّان'],
  ['chocolat', 'chocolate', 'choco', 'choc', 'شوكولا', 'شوكولاته', 'شوكلاته', 'شوكولاتة', 'شوكلا'],
  ['biscuit', 'biscuits', 'cookie', 'cookies', 'بسكويت', 'بسكوت'],
  ['water', 'eau', 'ماء', 'مياه', 'موية'],
  ['juice', 'jus', 'عصير'],
  ['milk', 'lait', 'حليب'],
  ['bread', 'pain', 'خبز'],
  ['coffee', 'cafe', 'قهوه', 'قهوة', 'نسكافيه', 'nescafe'],
  ['cheese', 'fromage', 'جبنه', 'جبنة'],
  ['chips', 'crisps', 'شيبس'],
  ['soda', 'drink', 'drinks', 'boisson', 'مشروب', 'مشروبات'],
  ['mars', 'مارس'], ['cedars', 'cedar', 'cedre', 'سيدرز', 'سيدرس', 'ارز'], ['pepsi', 'بيبسي'], ['cola', 'كولا', 'coca'], ['snickers', 'سنيكرز'], ['twix', 'تويكس'], ['kitkat', 'كيتكات'], ['nutella', 'نوتيلا'],
].map((g) => [...new Set(g.map((w) => norm(w)))]);
const SYNMAP = new Map(); for (const g of SYN) for (const w of g) SYNMAP.set(w, g);
const isWordy = (t) => t.length < 3 && !/^\d+$/.test(t);
const matches = (h, t) => (isWordy(t) ? (' ' + h + ' ').includes(' ' + t + ' ') : h.includes(t));
function editDist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let min = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (cur[j] < min) min = cur[j]; }
    if (min > max) return max + 1; prev = cur;
  }
  return prev[b.length];
}
function expand(t) {
  const alts = new Set([t]);
  for (const w of SYNMAP.get(t) || []) alts.add(w);
  if (t.length >= 8 && t.endsWith('s')) alts.add(t.slice(0, -1));
  return [...alts];
}
function search(q, { loose = false, category = '', limit = 60, offset = 0 } = {}) {
  let list = loadCache();
  if (category) list = list.filter((i) => i.category === category);
  const tokens = norm(q).replace(/[^\p{L}\p{N}\s.]/gu, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  let out = list;
  if (tokens.length) {
    const terms = tokens.map(expand);
    const col = (alts) => list.map((i) => alts.some((a) => matches(i.h, a)));
    let cols = terms.map(col);
    // A word nothing matches (typo): borrow the closest words from the catalogue's vocabulary.
    cols.forEach((c, k) => {
      if (c.some(Boolean) || tokens[k].length < 4 || /^\d+$/.test(tokens[k])) return;
      const max = tokens[k].length >= 7 ? 2 : 1, near = [];
      for (const w of loadCache().vocab) if (w.length >= 3 && editDist(tokens[k], w, max) <= max) near.push(w);
      if (near.length) { terms[k] = [...terms[k], ...near.slice(0, 12)]; cols[k] = col(terms[k]); }
    });
    const df = cols.map((c) => c.reduce((n, x) => n + (x ? 1 : 0), 0));
    const w = df.map((d) => Math.log((list.length + 1) / (d + 1)) + 0.1);
    const rows = [];
    list.forEach((i, r) => {
      let score = 0, all = true;
      cols.forEach((c, k) => { if (c[r]) score += w[k]; else all = false; });
      if (score > 0) rows.push({ i, score, all });
    });
    const strict = rows.filter((x) => x.all);
    let pick = strict;
    if (loose || !strict.length) pick = rows; // nothing matches every word: show what matches the most distinctive ones
    const first = tokens[0];
    pick.sort((a, b) => (b.all - a.all) || b.score - a.score || (b.i.name.toLowerCase().startsWith(first) - a.i.name.toLowerCase().startsWith(first)) || a.i.name.length - b.i.name.length);
    out = pick.map((x) => x.i);
  }
  return { total: out.length, rows: out.slice(offset, offset + limit) };
}
const findByBarcode = (code) => {
  const c = String(code).trim();
  return loadCache().find((i) => i.barcode === c || i.extra.includes(c)) || null;
};
function view(i, rate, owner) {
  const o = { id: i.id, barcode: i.barcode, name: i.name, name_ar: i.name_ar, category: i.category, price_cents: i.price_cents,
    price_ll: toLL(i.price_cents, rate), stock: i.stock, min_stock: i.min_stock, unit: i.unit, has_image: i.has_image, v: i.updated_at, extra_barcodes: i.extra };
  if (owner) o.cost_cents = i.cost_cents;
  return o;
}
const kioskView = (i, rate) => ({ id: i.id, barcode: i.barcode, name: i.name, name_ar: i.name_ar, category: i.category, unit: i.unit,
  price_cents: i.price_cents, price_ll: toLL(i.price_cents, rate), has_image: i.has_image, v: i.updated_at });

// ---------- helpers ----------
const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); };
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = (msg, code = 400) => { throw new HttpError(code, msg); };
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const cents = (usd) => Math.round(num(usd) * 100);
const dayKey = (iso, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 10e6) { reject(new HttpError(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
    req.on('error', reject);
  });
}
function parseItemBody(b, existing) {
  const barcode = String(b.barcode ?? existing?.barcode ?? '').trim();
  const name = String(b.name ?? existing?.name ?? '').trim();
  if (!barcode) bad('Barcode is required');
  if (!name) bad('Name is required');
  const price = b.price_cents ?? (b.price_usd !== undefined ? cents(b.price_usd) : existing?.price_cents);
  if (!Number.isInteger(price) || price < 0) bad('Price must be zero or more');
  return {
    barcode, name, name_ar: String(b.name_ar ?? existing?.name_ar ?? '').trim(), category: String(b.category ?? existing?.category ?? '').trim(),
    price_cents: price, cost_cents: b.cost_cents ?? (b.cost_usd !== undefined ? cents(b.cost_usd) : existing?.cost_cents ?? 0),
    stock: num(b.stock, existing?.stock ?? 0), min_stock: num(b.min_stock, existing?.min_stock ?? 0), unit: String(b.unit ?? existing?.unit ?? 'pc').trim() || 'pc',
  };
}
const now = () => new Date().toISOString();
function saveExtraBarcodes(itemId, list) {
  db.prepare('DELETE FROM item_barcodes WHERE item_id=?').run(itemId);
  for (const c of [...new Set((list || []).map((x) => String(x).trim()).filter(Boolean))]) {
    db.prepare('INSERT OR IGNORE INTO item_barcodes(barcode,item_id) VALUES(?,?)').run(c, itemId);
  }
}
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function saleView(id) {
  const s = db.prepare('SELECT * FROM sales WHERE id=?').get(id);
  if (!s) return null;
  s.total_ll = toLL(s.total_cents, s.rate);
  s.items = db.prepare('SELECT item_id,barcode,name,qty,price_cents FROM sale_items WHERE sale_id=? ORDER BY id').all(id);
  return s;
}

// ---------- backups ----------
// Daily snapshot of the whole database (VACUUM INTO is safe while the till is running). BACKUP_DIR can point at a USB drive or cloud-synced folder.
const BK = process.env.BACKUP_DIR || path.join(DATA, 'backups');
fs.mkdirSync(BK, { recursive: true });
const BK_RE = new RegExp(`^${STORE}-\\d{4}-\\d{2}-\\d{2}-\\d{2}-\\d{2}\\.db$`);
function listBackups() {
  return fs.readdirSync(BK).filter((n) => BK_RE.test(n)).map((n) => { const st = fs.statSync(path.join(BK, n)); return { name: n, size: st.size, at: st.mtime.toISOString() }; }).sort((a, b) => (a.name < b.name ? 1 : -1));
}
function makeBackup() {
  const name = `${STORE}-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16)}.db`;
  const file = path.join(BK, name);
  if (!fs.existsSync(file)) db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  for (const old of listBackups().slice(30)) fs.rmSync(path.join(BK, old.name), { force: true }); // keep the newest 30
  return name;
}
function backupIfDue() {
  try { const last = listBackups()[0]; if (!last || Date.now() - new Date(last.at).getTime() > 20 * 3600e3) console.log('  Backup saved:', makeBackup()); } catch (e) { console.error('  Backup failed:', e.message); }
}
backupIfDue(); setInterval(backupIfDue, 3600e3).unref();

// ---------- receipt printer (ESC/POS) ----------
// The browser draws the receipt as a bitmap (so Arabic shapes correctly) and we send it to the thermal printer over the
// network (port 9100), a shared Windows printer, or a Mac/Linux CUPS queue. The cash drawer opens through the printer.
const PRINT_DEFAULT = { mode: 'browser', host: '', port: '9100', share: '', drawer: '1', auto: '1' };
const printCfg = () => Object.fromEntries(Object.keys(PRINT_DEFAULT).map((k) => [k, getSetting('print_' + k) ?? PRINT_DEFAULT[k]]));
const DRAWER = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);
function escpos(raster, drawer) {
  const parts = [Buffer.from([0x1b, 0x40])];
  if (raster) {
    const wb = raster.w / 8;
    for (let y = 0; y < raster.h; y += 128) {
      const hh = Math.min(128, raster.h - y);
      parts.push(Buffer.from([0x1d, 0x76, 0x30, 0x00, wb & 255, wb >> 8, hh & 255, hh >> 8]), raster.buf.subarray(y * wb, (y + hh) * wb));
    }
    parts.push(Buffer.from([0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x03]));
  }
  if (drawer) parts.push(DRAWER);
  return Buffer.concat(parts);
}
function sendToPrinter(buf) {
  const c = printCfg();
  return new Promise((resolve, reject) => {
    const fail = (m) => reject(new HttpError(502, m));
    if (c.mode === 'lan') {
      if (!c.host) return fail('Printer address is not set');
      const sock = net.connect({ host: c.host, port: +c.port || 9100 });
      let bad = false;
      sock.setTimeout(5000);
      sock.on('timeout', () => { bad = true; sock.destroy(); fail('Printer did not answer'); });
      sock.on('error', () => { bad = true; fail('Printer is not reachable'); });
      sock.on('connect', () => sock.end(buf));
      sock.on('close', () => { if (!bad) resolve(); });
    } else if (c.mode === 'share' || c.mode === 'cups') {
      if (!c.share) return fail('Printer name is not set');
      const file = path.join(os.tmpdir(), `eddy-print-${crypto.randomBytes(6).toString('hex')}.bin`);
      const done = (err) => { fs.rmSync(file, { force: true }); if (err) fail('Could not send to the printer'); else resolve(); };
      if (c.mode === 'share' && process.platform !== 'win32') return fail('Shared-printer mode is for Windows');
      fs.writeFileSync(file, buf);
      if (c.mode === 'share') execFile('cmd.exe', ['/c', 'copy', '/b', file, `\\\\localhost\\${c.share}`], { windowsHide: true, timeout: 8000 }, done);
      else execFile('lp', ['-d', c.share, '-o', 'raw', file], { timeout: 8000 }, done);
    } else fail('Printer is set to browser printing');
  });
}
function parseRaster(r) {
  if (!r) return null;
  const w = Number(r.w), h = Number(r.h);
  if (w !== 576 || !Number.isInteger(h) || h < 1 || h > 6000) bad('Invalid receipt image');
  const buf = Buffer.from(String(r.data || ''), 'base64');
  if (buf.length !== (w / 8) * h) bad('Invalid receipt image');
  return { w, h, buf };
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, auth, fn) => routes.push({ method, re: new RegExp(`^${pattern}$`), auth, fn });

route('POST', '/api/login', null, ({ body, ip }) => {
  const f = fails.get(ip);
  if (f && f.until > Date.now()) bad('locked', 429);
  const u = db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(num(body.user_id));
  const ok = u && crypto.timingSafeEqual(Buffer.from(hashPin(body.pin ?? '', u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
  if (!ok) {
    const n = (f?.n || 0) + 1;
    fails.set(ip, { n, until: n >= 5 ? Date.now() + 5 * 60e3 : 0 });
    bad('wrong_pin', 401);
  }
  fails.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  const user = { id: u.id, name: u.name, role: u.role };
  const keep = body.keep === true; db.prepare('INSERT INTO sessions(token,user_id,exp,keep) VALUES(?,?,?,?)').run(sh(token), u.id, Date.now() + (keep ? SESS_KEEP : SESS_SHORT), keep ? 1 : 0);
  return { token, user };
});
route('GET', '/api/users', null, () => db.prepare('SELECT id,name,role FROM users WHERE active=1 ORDER BY role DESC,name').all());
route('GET', '/api/settings', null, () => publicSettings());
route('GET', '/api/me', 'any', ({ user }) => user);
route('POST', '/api/logout', 'any', ({ req }) => { db.prepare('DELETE FROM sessions WHERE token=?').run(sh((req.headers.authorization || '').replace(/^Bearer /, ''))); return { ok: true }; });
route('PUT', '/api/settings', 'owner', ({ body }) => {
  if (body.lock_min !== undefined) setSetting('lock_min', Math.max(0, Math.min(240, Math.round(Number(body.lock_min)) || 0)));
  if (body.store_name !== undefined) setSetting('store_name', String(body.store_name).trim().slice(0, 80) || DEFAULTS.store_name);
  if (body.footer !== undefined) setSetting('footer', String(body.footer).slice(0, 200));
  if (body.shop_on !== undefined) setSetting('shop_on', body.shop_on ? '1' : '0');
  if (body.shop_spin !== undefined) setSetting('shop_spin', body.shop_spin ? '1' : '0');
  if (body.shop_wa !== undefined) setSetting('shop_wa', normPhone(body.shop_wa));
  if (body.shop_card !== undefined) setSetting('shop_card', body.shop_card ? '1' : '0');
  if (body.shop_whish !== undefined) setSetting('shop_whish', normPhone(body.shop_whish));
  if (body.photo_auto !== undefined) setSetting('photo_auto', body.photo_auto ? '1' : '0');
  if (body.rate !== undefined) { const r = Math.round(num(body.rate)); if (r < 1) bad('Rate must be above zero'); setSetting('rate', r); }
  return publicSettings();
});

// items
route('GET', '/api/items', 'any', ({ url, user }) => {
  const rate = +getSetting('rate'); const p = url.searchParams;
  const { total, rows } = search(p.get('q') || '', { category: p.get('category') || '', limit: Math.min(Number(p.get('limit')) || 60, 500), offset: num(p.get('offset')) });
  return { total, items: rows.map((i) => view(i, rate, user.role === 'owner')) };
});
route('GET', '/api/categories', 'any', () => {
  const m = new Map();
  for (const i of loadCache()) m.set(i.category, (m.get(i.category) || 0) + 1);
  return [...m].map(([category, n]) => ({ category, n })).sort((a, b) => b.n - a.n);
});
route('GET', '/api/items/barcode/([^/]+)', 'any', ({ m, user }) => {
  const i = findByBarcode(decodeURIComponent(m[1]));
  if (!i) bad('not_found', 404);
  return view(i, +getSetting('rate'), user.role === 'owner');
});
route('POST', '/api/items', 'owner', ({ body }) => {
  const d = parseItemBody(body);
  if (findByBarcode(d.barcode) || db.prepare('SELECT 1 FROM items WHERE barcode=?').get(d.barcode)) bad('barcode_exists', 409);
  const id = tx(() => {
    const id = db.prepare('INSERT INTO items(barcode,name,name_ar,category,price_cents,cost_cents,stock,min_stock,unit,image,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(d.barcode, d.name, d.name_ar, d.category, d.price_cents, d.cost_cents, d.stock, d.min_stock, d.unit, body.image || null, now()).lastInsertRowid;
    saveExtraBarcodes(id, body.extra_barcodes);
    return id;
  });
  invalidate();
  return view(loadCache().find((i) => i.id === Number(id)), +getSetting('rate'), true);
});
route('PUT', '/api/items/(\\d+)', 'owner', ({ m, body }) => {
  const id = +m[1];
  const ex = db.prepare('SELECT * FROM items WHERE id=?').get(id);
  if (!ex) bad('not_found', 404);
  const d = parseItemBody(body, ex);
  const clash = db.prepare('SELECT id FROM items WHERE barcode=? AND id<>?').get(d.barcode, id);
  if (clash) bad('barcode_exists', 409);
  tx(() => {
    db.prepare('UPDATE items SET barcode=?,name=?,name_ar=?,category=?,price_cents=?,cost_cents=?,stock=?,min_stock=?,unit=?,updated_at=? WHERE id=?')
      .run(d.barcode, d.name, d.name_ar, d.category, d.price_cents, d.cost_cents, d.stock, d.min_stock, d.unit, now(), id);
    if (body.image !== undefined) db.prepare('UPDATE items SET image=? WHERE id=?').run(body.image || null, id);
    if (body.extra_barcodes !== undefined) saveExtraBarcodes(id, body.extra_barcodes);
  });
  invalidate();
  return view(loadCache().find((i) => i.id === id), +getSetting('rate'), true);
});
route('DELETE', '/api/items/(\\d+)', 'owner', ({ m }) => {
  db.prepare("UPDATE items SET active=0, barcode=barcode||'#removed'||id, updated_at=? WHERE id=?").run(now(), +m[1]);
  db.prepare('DELETE FROM item_barcodes WHERE item_id=?').run(+m[1]);
  invalidate();
  return { ok: true };
});
route('POST', '/api/items/import', 'owner', ({ body }) => {
  const rows = Array.isArray(body.rows) ? body.rows : bad('No rows');
  if (rows.length > 20000) bad('Too many rows (max 20,000)');
  let created = 0, updated = 0; const errors = [];
  tx(() => {
    rows.forEach((r, n) => {
      try {
        const barcode = String(r.barcode ?? '').trim();
        const ex = db.prepare('SELECT * FROM items WHERE barcode=?').get(barcode)
          || (db.prepare('SELECT i.* FROM item_barcodes b JOIN items i ON i.id=b.item_id WHERE b.barcode=?').get(barcode));
        const d = parseItemBody({ ...r, barcode: ex ? ex.barcode : barcode }, ex);
        const extra = String(r.extra_barcodes ?? '').split(';').map((s) => s.trim()).filter(Boolean);
        if (ex) {
          db.prepare('UPDATE items SET name=?,name_ar=?,category=?,price_cents=?,cost_cents=?,stock=?,min_stock=?,unit=?,active=1,updated_at=? WHERE id=?')
            .run(d.name, d.name_ar, d.category, d.price_cents, d.cost_cents, d.stock, d.min_stock, d.unit, now(), ex.id);
          if (extra.length) saveExtraBarcodes(ex.id, extra);
          updated++;
        } else {
          const id = db.prepare('INSERT INTO items(barcode,name,name_ar,category,price_cents,cost_cents,stock,min_stock,unit,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
            .run(d.barcode, d.name, d.name_ar, d.category, d.price_cents, d.cost_cents, d.stock, d.min_stock, d.unit, now()).lastInsertRowid;
          if (extra.length) saveExtraBarcodes(id, extra);
          created++;
        }
      } catch (e) { if (errors.length < 20) errors.push({ row: n + 2, error: e.message }); }
    });
  });
  invalidate();
  return { created, updated, errors };
});
route('GET', '/api/items/export', 'owner', ({ res }) => {
  const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const lines = ['barcode,name,name_ar,category,price_usd,cost_usd,stock,min_stock,unit,extra_barcodes'];
  for (const i of loadCache()) lines.push([q(i.barcode), q(i.name), q(i.name_ar), q(i.category), (i.price_cents / 100).toFixed(2), (i.cost_cents / 100).toFixed(2), i.stock, i.min_stock, q(i.unit), q(i.extra.join(';'))].join(','));
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${STORE}-items.csv"` });
  res.end('﻿' + lines.join('\n'));
  return undefined;
});
route('GET', '/api/admin/printer', 'owner', () => printCfg());
route('PUT', '/api/admin/printer', 'owner', ({ body }) => {
  const mode = String(body.mode || 'browser');
  if (!['browser', 'lan', 'share', 'cups'].includes(mode)) bad('Invalid printer mode');
  const host = String(body.host || '').trim(), share = String(body.share || '').trim(), port = String(Math.round(num(body.port, 9100)) || 9100);
  if (host && !/^[A-Za-z0-9.-]{1,100}$/.test(host)) bad('Invalid printer address');
  if (share && !/^[\w .-]{1,60}$/.test(share)) bad('Invalid printer name');
  if (+port < 1 || +port > 65535) bad('Invalid port');
  for (const [k, v] of Object.entries({ mode, host, port, share, drawer: body.drawer ? '1' : '0', auto: body.auto ? '1' : '0' })) setSetting('print_' + k, v);
  return printCfg();
});
route('POST', '/api/print', 'any', async ({ body }) => {
  await sendToPrinter(escpos(parseRaster(body.raster), body.drawer && printCfg().drawer === '1'));
  return { ok: true };
});
route('POST', '/api/drawer', 'any', async () => { await sendToPrinter(escpos(null, true)); return { ok: true }; });
route('GET', '/api/admin/backups', 'owner', () => listBackups().slice(0, 10));
route('POST', '/api/admin/backups', 'owner', () => ({ name: makeBackup() }));
route('GET', '/api/admin/backups/([^/]+)', 'owner', ({ m, res }) => {
  const n = decodeURIComponent(m[1]);
  if (!BK_RE.test(n) || !fs.existsSync(path.join(BK, n))) bad('not_found', 404);
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${n}"` });
  fs.createReadStream(path.join(BK, n)).pipe(res);
  return undefined;
});
route('GET', '/img/(\\d+)', null, ({ m, res }) => {
  const r = db.prepare('SELECT image FROM items WHERE id=?').get(+m[1]);
  const mm = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(r?.image || '');
  if (!mm) bad('not_found', 404);
  res.writeHead(200, { 'Content-Type': mm[1], 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.end(Buffer.from(mm[2], 'base64'));
  return undefined;
});

// sales
route('POST', '/api/sales', 'any', ({ body, user }) => {
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (!lines.length || lines.length > 200) bad('Add at least one item');
  const method = body.method === 'card' ? 'card' : 'cash';
  const currency = body.currency === 'LL' ? 'LL' : 'USD';
  const rate = +getSetting('rate');
  const id = tx(() => {
    let total = 0, cost = 0; const rows = [];
    for (const l of lines) {
      const it = db.prepare('SELECT * FROM items WHERE id=? AND active=1').get(num(l.item_id));
      const qty = num(l.qty);
      if (!it) bad('An item in the cart no longer exists');
      if (!(qty > 0) || qty > 10000) bad(`Invalid quantity for ${it.name}`);
      total += Math.round(qty * it.price_cents); cost += Math.round(qty * it.cost_cents);
      rows.push({ it, qty });
    }
    let tendered = null, change = 0;
    if (method === 'cash') {
      tendered = num(body.tendered, NaN);
      const paid = currency === 'USD' ? Math.round(tendered * 100) : Math.round((tendered / rate) * 100);
      if (!Number.isFinite(tendered) || paid < total - (currency === 'LL' ? 1 : 0)) bad('Amount received is less than the total');
      change = Math.max(0, paid - total);
    }
    const sid = db.prepare('INSERT INTO sales(created_at,user_id,user_name,total_cents,cost_cents,rate,method,currency,tendered,change_cents) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(now(), user.id, user.name, total, cost, rate, method, currency, tendered, change).lastInsertRowid;
    for (const { it, qty } of rows) {
      db.prepare('INSERT INTO sale_items(sale_id,item_id,barcode,name,qty,price_cents,cost_cents) VALUES(?,?,?,?,?,?,?)').run(sid, it.id, it.barcode, it.name, qty, it.price_cents, it.cost_cents);
      db.prepare('UPDATE items SET stock=ROUND(stock-?,3) WHERE id=?').run(qty, it.id);
    }
    return sid;
  });
  invalidate();
  return saleView(Number(id));
});
route('GET', '/api/sales', 'any', ({ url, user }) => {
  const limit = Math.min(Number(url.searchParams.get('limit')) || 100, 500);
  const rows = user.role === 'owner'
    ? db.prepare('SELECT * FROM sales ORDER BY id DESC LIMIT ?').all(limit)
    : db.prepare('SELECT * FROM sales WHERE user_id=? ORDER BY id DESC LIMIT ?').all(user.id, Math.min(limit, 50));
  return rows.map((s) => ({ ...s, total_ll: toLL(s.total_cents, s.rate) }));
});
route('GET', '/api/sales/(\\d+)', 'any', ({ m, user }) => {
  const s = saleView(+m[1]);
  if (!s || (user.role !== 'owner' && s.user_id !== user.id)) bad('not_found', 404);
  return s;
});
route('POST', '/api/sales/(\\d+)/void', 'owner', ({ m }) => {
  const id = +m[1];
  tx(() => {
    const s = db.prepare('SELECT status FROM sales WHERE id=?').get(id);
    if (!s) bad('not_found', 404);
    if (s.status !== 'ok') bad('Already voided');
    for (const l of db.prepare('SELECT item_id,qty FROM sale_items WHERE sale_id=?').all(id)) db.prepare('UPDATE items SET stock=ROUND(stock+?,3) WHERE id=?').run(l.qty, l.item_id);
    db.prepare("UPDATE sales SET status='void' WHERE id=?").run(id);
  });
  invalidate();
  return saleView(id);
});

// dashboard
route('GET', '/api/dashboard', 'owner', () => {
  const tz = getSetting('tz'); const rate = +getSetting('rate');
  const since = new Date(Date.now() - 9 * 86400e3).toISOString();
  const rows = db.prepare("SELECT id,created_at,total_cents,cost_cents FROM sales WHERE status='ok' AND created_at>=? ORDER BY id").all(since);
  const todayKey = dayKey(now(), tz);
  const days = [];
  for (let n = 6; n >= 0; n--) days.push({ day: dayKey(new Date(Date.now() - n * 86400e3).toISOString(), tz), total_cents: 0, count: 0 });
  const byDay = new Map(days.map((d) => [d.day, d]));
  let minToday = Infinity, min7 = Infinity; const t = { total_cents: 0, cost_cents: 0, count: 0 };
  for (const r of rows) {
    const k = dayKey(r.created_at, tz); const d = byDay.get(k);
    if (d) { d.total_cents += r.total_cents; d.count++; min7 = Math.min(min7, r.id); }
    if (k === todayKey) { t.total_cents += r.total_cents; t.cost_cents += r.cost_cents; t.count++; minToday = Math.min(minToday, r.id); }
  }
  const top = (minId) => minId === Infinity ? [] : db.prepare("SELECT si.name, SUM(si.qty) qty, SUM(ROUND(si.qty*si.price_cents)) revenue_cents FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.id>=? AND s.status='ok' AND s.created_at>=? GROUP BY si.item_id ORDER BY revenue_cents DESC LIMIT 8").all(minId, since);
  const low = loadCache().filter((i) => i.min_stock > 0 && i.stock <= i.min_stock).sort((a, b) => a.stock - b.stock).slice(0, 12).map((i) => ({ id: i.id, name: i.name, name_ar: i.name_ar, stock: i.stock, min_stock: i.min_stock, unit: i.unit }));
  return {
    rate, today: { ...t, total_ll: toLL(t.total_cents, rate), avg_cents: t.count ? Math.round(t.total_cents / t.count) : 0, profit_cents: t.total_cents - t.cost_cents },
    days, top_week: top(min7), low, negative_stock: loadCache().filter((i) => i.stock < 0).length,
  };
});

// team
route('GET', '/api/admin/users', 'owner', () => db.prepare('SELECT id,name,role,active FROM users ORDER BY active DESC,role DESC,name').all());
route('POST', '/api/admin/users', 'owner', ({ body }) => {
  const name = String(body.name ?? '').trim(); const pin = String(body.pin ?? '');
  if (!name) bad('Name is required');
  if (!/^\d{4,8}$/.test(pin)) bad('PIN must be 4 to 8 digits');
  return { id: createUser(name, body.role === 'owner' ? 'owner' : 'cashier', pin) };
});
route('PUT', '/api/admin/users/(\\d+)', 'owner', ({ m, body, user }) => {
  const id = +m[1];
  if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(id)) bad('not_found', 404);
  if (body.pin !== undefined) { if (!/^\d{4,8}$/.test(String(body.pin))) bad('PIN must be 4 to 8 digits'); setPin(id, body.pin); }
  if (body.name !== undefined && String(body.name).trim()) db.prepare('UPDATE users SET name=? WHERE id=?').run(String(body.name).trim(), id);
  if (body.active !== undefined) {
    if (id === user.id && !body.active) bad("You can't deactivate yourself");
    db.prepare('UPDATE users SET active=? WHERE id=?').run(body.active ? 1 : 0, id);
  }
  return { ok: true };
});

// kiosk (public, read-only, no cost or stock)
route('GET', '/api/kiosk/lookup', null, ({ url }) => {
  const i = findByBarcode(url.searchParams.get('barcode') || '');
  if (!i) bad('not_found', 404);
  return kioskView(i, +getSetting('rate'));
});
route('GET', '/api/kiosk/featured', null, () => {
  const rate = +getSetting('rate');
  return loadCache().filter((i) => i.has_image).slice(0, 8).map((i) => kioskView(i, rate)); // items with a photo, as tap-to-try examples
});
route('GET', '/api/kiosk/search', null, ({ url }) => {
  const rate = +getSetting('rate');
  const q = url.searchParams.get('q') || '';
  let rows = search(q, { limit: 8 }).rows; // every word must match first, so a specific phrase lands on one item
  if (!rows.length) rows = search(q, { loose: true, limit: 8 }).rows; // then any word, for sloppy voice input
  return rows.map((i) => kioskView(i, rate));
});


// ---------- online shop (customers) ----------
db.exec(`CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL,
  name TEXT NOT NULL, phone TEXT NOT NULL, mode TEXT NOT NULL, address TEXT, note TEXT, total_cents INTEGER NOT NULL, rate INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'new', items TEXT NOT NULL);`);
for (const c of ["pay_method TEXT NOT NULL DEFAULT 'cash'", "pay_status TEXT NOT NULL DEFAULT 'unpaid'", 'discount_cents INTEGER NOT NULL DEFAULT 0', "reward TEXT NOT NULL DEFAULT ''"]) { try { db.exec('ALTER TABLE orders ADD COLUMN ' + c); } catch { /* already there */ } }
// Payment methods. All are settled in person today; an online gateway plugs in here (see deploy/README.md, "Adding an online gateway").
const PAYMENTS = { cash: { online: false }, card: { online: false }, whish: { online: false, manual: true } };
const payOptions = () => ({ card: getSetting('shop_card') === '1', whish: getSetting('shop_whish') });
function markPaid(code, ref = '') { // call this from a gateway webhook once a payment is confirmed
  const r = db.prepare("UPDATE orders SET pay_status='paid' WHERE code=?").run(code); if (!r.changes) bad('not_found', 404); return { ok: true, ref };
}
// Lebanese numbers in any common form (03 123 456, +961 3 123456, 71123456) -> 9613123456
function normPhone(s) {
  let d = String(s || '').replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('961')) { /* already international */ } else if (d.startsWith('0')) d = '961' + d.slice(1); else if (d.length >= 7 && d.length <= 8) d = '961' + d;
  return d.length >= 10 && d.length <= 15 ? d : '';
}
const SHOP_HIDE = new Set(); // categories to keep off the online shop (empty = everything is sold)
const shopOk = (i) => !SHOP_HIDE.has(i.category) && i.price_cents > 0;
const orderHits = new Map();
function orderLimited(ip) {
  const now = Date.now(), a = (orderHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (a.length >= 8) { orderHits.set(ip, a); return true; }
  a.push(now); orderHits.set(ip, a); return false;
}
const orderCode = () => Array.from(crypto.randomBytes(6), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
const orderLines = (o) => JSON.parse(o.items);
const pubOrder = (o) => ({ code: o.code, status: o.status, mode: o.mode, created_at: o.created_at, total_cents: o.total_cents, total_ll: toLL(o.total_cents, o.rate), pay_method: o.pay_method, pay_status: o.pay_status, discount_cents: o.discount_cents || 0, reward: o.reward || '', items: orderLines(o) });
const staffOrder = (o) => ({ id: o.id, ...pubOrder(o), name: o.name, phone: o.phone, address: o.address, note: o.note });

if (process.env.SHOP_WA && !db.prepare("SELECT 1 FROM settings WHERE key='shop_wa'").get()) setSetting('shop_wa', normPhone(process.env.SHOP_WA));
let _bv = { at: 0, v: '' };
function buildStamp() { // changes whenever any app file is updated
  if (Date.now() - _bv.at < 10e3) return _bv.v;
  let m = 0; try { for (const f of fs.readdirSync(PUB)) m = Math.max(m, Math.floor(fs.statSync(path.join(PUB, f)).mtimeMs / 1000)); } catch { /* ignore */ }
  _bv = { at: Date.now(), v: String(m) }; return _bv.v;
}
route('GET', '/api/version', null, () => ({ build: buildStamp(), photos: db.prepare("SELECT COUNT(*) n FROM items WHERE active=1 AND image IS NOT NULL AND image<>''").get().n }));
route('GET', '/api/shop/home', null, () => {
  const rate = +getSetting('rate'), all = loadCache().filter(shopOk), counts = new Map();
  for (const i of all) counts.set(i.category, (counts.get(i.category) || 0) + 1);
  const withPic = all.filter((i) => i.has_image);
  return { store_name: getSetting('store_name'), rate, open: getSetting('shop_on') === '1', spin: getSetting('shop_spin') === '1', wa: getSetting('shop_wa'), pay: payOptions(),
    featured: withPic.slice(0, 12).map((i) => kioskView(i, rate)),
    recent: [...withPic].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, 12).map((i) => kioskView(i, rate)),
    cats: [...counts].map(([category, n]) => ({ category, n })).filter((c) => c.category !== 'other').sort((a, b) => b.n - a.n)
      .concat(counts.has('other') ? [{ category: 'other', n: counts.get('other') }] : []) };
});
route('GET', '/api/shop/items', null, ({ url }) => {
  const rate = +getSetting('rate'), q = url.searchParams.get('q') || '', category = url.searchParams.get('category') || '', ids = url.searchParams.get('ids');
  const lim = Math.min(60, +url.searchParams.get('limit') || 24), off = Math.max(0, +url.searchParams.get('offset') || 0);
  let rows;
  if (ids) { const set = new Set(ids.split(',').slice(0, 60).map(Number)); rows = loadCache().filter((i) => set.has(i.id)); } else rows = search(q, { category, limit: 5000 }).rows;
  rows = rows.filter(shopOk);
  if (!q && !ids) rows = [...rows.filter((i) => i.has_image), ...rows.filter((i) => !i.has_image)]; // photos first when browsing
  return { total: rows.length, items: rows.slice(off, off + lim).map((i) => kioskView(i, rate)) };
});
route('POST', '/api/shop/order', null, ({ body, ip }) => {
  if (getSetting('shop_on') !== '1') bad('Online ordering is closed right now', 403);
  const name = String(body.name || '').trim().slice(0, 60); if (name.length < 2) bad('Enter your name');
  const phone = normPhone(body.phone); if (!phone) bad('Enter a valid phone number');
  const mode = body.mode === 'delivery' ? 'delivery' : 'pickup';
  const address = String(body.address || '').trim().slice(0, 200); if (mode === 'delivery' && address.length < 5) bad('Enter your delivery address');
  const note = String(body.note || '').trim().slice(0, 200);
  const po = payOptions(), pay = body.pay === 'card' && po.card ? 'card' : body.pay === 'whish' && po.whish ? 'whish' : 'cash';
  const lines = Array.isArray(body.lines) ? body.lines : []; if (!lines.length || lines.length > 60) bad('Your cart is empty');
  const byId = new Map(loadCache().map((i) => [i.id, i])); let total = 0; const out = [];
  for (const l of lines) {
    const it = byId.get(+l.item_id), qty = Math.round(num(l.qty) * 100) / 100;
    if (!it || !shopOk(it) || !(qty > 0) || qty > 99) bad('One of the items is no longer available');
    total += Math.round(qty * it.price_cents); out.push({ item_id: it.id, name: it.name, name_ar: it.name_ar, qty, price_cents: it.price_cents, unit: it.unit });
  }
  if (orderLimited(ip)) bad('Too many orders from this connection. Try again later.', 429);
  let discount = 0, rewardKind = '';
  if (body.reward) {
    const r = readReward(body.reward); if (!r) bad('This reward has expired or was already used');
    if (r.kind === 'treat') rewardKind = 'treat'; else if (total >= SPIN_MIN) { discount = Math.min(SPIN_CAP, Math.round(total * r.pct / 100)); rewardKind = r.kind; }
    if (rewardKind) db.prepare('INSERT INTO spin_used(id,at) VALUES(?,?)').run(r.id, now());
  }
  total -= discount;
  let code; do code = orderCode(); while (db.prepare('SELECT 1 FROM orders WHERE code=?').get(code));
  const rate = +getSetting('rate');
  db.prepare('INSERT INTO orders(code,created_at,name,phone,mode,address,note,total_cents,rate,items,pay_method,discount_cents,reward) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(code, new Date().toISOString(), name, phone, mode, address, note, total, rate, JSON.stringify(out), pay, discount, rewardKind);
  return { code, status: 'new', pay_method: pay, total_cents: total, total_ll: toLL(total, rate), discount_cents: discount, reward: rewardKind };
});

// ---------- shop fun: daily spin, ready baskets, product share ----------
db.exec(`CREATE TABLE IF NOT EXISTS spin_used(id TEXT PRIMARY KEY, at TEXT NOT NULL);`);
const SPIN_MIN = 500, SPIN_CAP = 500; // a percent reward needs a $5+ cart and never takes off more than $5
const SPIN_PRIZES = [{ kind: 'pct3', pct: 3, w: 45 }, { kind: 'pct5', pct: 5, w: 30 }, { kind: 'pct10', pct: 10, w: 8 }, { kind: 'treat', pct: 0, w: 17 }];
const spinSecret = () => { let k = getSetting('spin_secret'); if (!k) { k = crypto.randomBytes(24).toString('hex'); setSetting('spin_secret', k); } return k; };
const signReward = (o) => { const b = Buffer.from(JSON.stringify(o)).toString('base64url'); return b + '.' + crypto.createHmac('sha256', spinSecret()).update(b).digest('base64url'); };
function readReward(tok) { // valid signature, not expired, not used yet
  try {
    const [b, sig] = String(tok).split('.'); const good = crypto.createHmac('sha256', spinSecret()).update(b).digest('base64url');
    if (!sig || sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
    const o = JSON.parse(Buffer.from(b, 'base64url').toString()); if (!o.id || o.exp < Date.now() || db.prepare('SELECT 1 FROM spin_used WHERE id=?').get(o.id)) return null; return o;
  } catch { return null; }
}
const spinDay = new Map();
route('POST', '/api/shop/spin', null, ({ ip }) => {
  if (getSetting('shop_on') !== '1' || getSetting('shop_spin') !== '1') bad('Spin is not available right now', 403);
  const day = new Date().toISOString().slice(0, 10), k = day + '|' + ip; if ((spinDay.get(k) || 0) >= 20) bad('Come back tomorrow for another spin', 429);
  spinDay.set(k, (spinDay.get(k) || 0) + 1); if (spinDay.size > 5000) for (const x of spinDay.keys()) if (!x.startsWith(day)) spinDay.delete(x);
  let r = Math.random() * SPIN_PRIZES.reduce((a, p) => a + p.w, 0), pr = SPIN_PRIZES[0]; for (const p of SPIN_PRIZES) { if ((r -= p.w) < 0) { pr = p; break; } }
  const exp = Date.now() + 36e5 * 30; return { kind: pr.kind, pct: pr.pct, exp, min_cents: SPIN_MIN, cap_cents: SPIN_CAP, token: signReward({ id: crypto.randomBytes(8).toString('hex'), kind: pr.kind, pct: pr.pct, exp }) };
});
const BASKETS = [
  { id: 'breakfast', e: '🍳', slots: [['bread', 'khobz', 'pita'], ['labneh', 'labne'], ['cheese', 'akkawi', 'halloumi'], ['eggs', 'egg'], ['milk', 'laban'], ['zaatar', 'thyme', 'jam']] },
  { id: 'bbq', e: '🔥', slots: [['chicken', 'djej'], ['kebab', 'kafta', 'kofta'], ['charcoal', 'coal', 'fahem'], ['bread', 'pita'], ['hummus', 'humus'], ['pepsi', 'cola', 'soda']] },
  { id: 'kids', e: '🧒', slots: [['juice', 'capri', 'tampico'], ['chips', 'crisps'], ['biscuit', 'cookies', 'oreo'], ['chocolate', 'kinder', 'milka'], ['wafer', 'cake', 'croissant']] },
  { id: 'clean', e: '🧼', slots: [['detergent', 'ariel', 'persil', 'omo'], ['dishwashing', 'dish soap', 'fairy', 'sunlight'], ['bleach', 'clorox', 'flash'], ['tissue', 'toilet paper', 'fine'], ['garbage bags', 'trash bags', 'sponge']] },
  { id: 'movie', e: '🎬', slots: [['popcorn'], ['chips', 'crisps', 'doritos', 'pringles'], ['chocolate', 'snickers', 'kitkat'], ['cola', 'pepsi', 'soda', 'fanta'], ['nuts', 'peanuts', 'seeds']] },
];
let _bk = { at: 0, v: [] };
route('GET', '/api/shop/baskets', null, () => {
  if (Date.now() - _bk.at < 300e3) return _bk.v;
  const rate = +getSetting('rate'), seen = new Set(), out = [];
  for (const b of BASKETS) {
    const items = [];
    for (const alts of b.slots) for (const w of alts) {
      const hit = search(w, { limit: 12 }).rows.filter((i) => shopOk(i) && !seen.has(i.id)); const pick = hit.find((i) => i.has_image) || hit[0];
      if (pick) { items.push(pick); seen.add(pick.id); break; }
    }
    if (items.length >= 3) out.push({ id: b.id, e: b.e, items: items.map((i) => kioskView(i, rate)) });
  }
  _bk = { at: Date.now(), v: out }; return out;
});
route('GET', '/api/shop/orders', null, ({ url }) => {
  const codes = (url.searchParams.get('codes') || '').split(',').filter((c) => /^[A-Z0-9]{6}$/.test(c)).slice(0, 20);
  return codes.map((c) => db.prepare('SELECT * FROM orders WHERE code=?').get(c)).filter(Boolean).map(pubOrder);
});
route('GET', '/api/orders', 'any', () => db.prepare(`SELECT * FROM orders WHERE status IN ('new','accepted','ready') OR created_at>? ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'accepted' THEN 1 WHEN 'ready' THEN 2 ELSE 3 END, id DESC LIMIT 100`)
  .all(new Date(Date.now() - 2 * 864e5).toISOString()).map(staffOrder));
route('PUT', '/api/orders/(\\d+)/paid', 'any', ({ m }) => { const o = db.prepare('SELECT code FROM orders WHERE id=?').get(+m[1]); if (!o) bad('not_found', 404); markPaid(o.code); return staffOrder(db.prepare('SELECT * FROM orders WHERE id=?').get(+m[1])); });
route('PUT', '/api/orders/(\\d+)/status', 'any', ({ m, body }) => {
  if (!['accepted', 'ready', 'done', 'rejected'].includes(body.status)) bad('Unknown status');
  const r = db.prepare('UPDATE orders SET status=? WHERE id=?').run(body.status, +m[1]); if (!r.changes) bad('not_found', 404);
  return staffOrder(db.prepare('SELECT * FROM orders WHERE id=?').get(+m[1]));
});


// ---------- product photo finder: barcode -> free open product databases ----------
db.exec(`CREATE TABLE IF NOT EXISTS photo_tried(item_id INTEGER PRIMARY KEY, at TEXT NOT NULL, found INTEGER NOT NULL DEFAULT 0);`);
const PHOTO_SRC = process.env.PHOTO_BASE ? [process.env.PHOTO_BASE] : ['https://world.openfoodfacts.org', 'https://world.openbeautyfacts.org', 'https://world.openproductsfacts.org'];
const PHOTO_DELAY = process.env.PHOTO_DELAY !== undefined ? +process.env.PHOTO_DELAY : 700; // be polite: under 100 requests a minute
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function validGtin(c) { // real manufacturer barcodes only: EAN-8 / UPC-A / EAN-13 / GTIN-14 with a correct check digit, not in-store (20-29) codes
  if (!/^\d+$/.test(c) || ![8, 12, 13, 14].includes(c.length) || (c.length === 13 && c[0] === '2')) return false;
  let sum = 0; for (let k = 0; k < c.length - 1; k++) sum += +c[c.length - 2 - k] * (k % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === +c[c.length - 1];
}
try { db.exec('ALTER TABLE items ADD COLUMN photo_src TEXT'); } catch { /* already there */ }
async function jget(url) { // JSON from an open product database; rate/net errors bubble up so the job can pause
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'EddyMarket/1.0 (+https://eddy.ci-ccg.com)' }, signal: AbortSignal.timeout(15000) });
    if (r.status === 429) throw new Error('rate');
    if (!r.ok) return null; return await r.json();
  } catch (e) { throw new Error(e.message === 'rate' ? 'rate' : 'net'); }
}
// ---- picture quality: resize to a crisp 720px JPEG and reject photos with hands in them ----
const IMTOOL = (() => { for (const [bin, kind] of [['/usr/bin/convert', 'im'], ['/usr/local/bin/convert', 'im'], ['/opt/homebrew/bin/convert', 'im'], ['/usr/bin/sips', 'sips']]) if (fs.existsSync(bin)) return { bin, kind }; return null; })();
const run = (bin, args, input) => new Promise((res) => { const p = execFile(bin, args, { encoding: 'buffer', maxBuffer: 20e6, timeout: 20000 }, (e, out) => res(e ? null : out)); if (input) p.stdin.end(input); });
async function skinRatio(buf) { // share of skin-coloured pixels on a tiny 24x24 version; null if it cannot be measured
  if (!IMTOOL) return null; let px;
  if (IMTOOL.kind === 'im') { const o = await run(IMTOOL.bin, ['-', '-background', 'white', '-alpha', 'remove', '-resize', '24x24!', '-depth', '8', 'rgb:-'], buf); if (!o || o.length < 24 * 24 * 3) return null; px = (i) => [o[i * 3], o[i * 3 + 1], o[i * 3 + 2]]; }
  else { const tmp = path.join(os.tmpdir(), 'eddy-' + crypto.randomBytes(5).toString('hex')); try { fs.writeFileSync(tmp + '.in', buf); if (!await run(IMTOOL.bin, ['-z', '24', '24', '-s', 'format', 'bmp', tmp + '.in', '--out', tmp + '.bmp'])) return null; const o = fs.readFileSync(tmp + '.bmp'), off = o.readUInt32LE(10), w = o.readInt32LE(18), h = Math.abs(o.readInt32LE(22)), bpp = o.readUInt16LE(28); if (bpp !== 24 && bpp !== 32) return null; const bp = bpp / 8, row = Math.ceil(w * bp / 4) * 4; px = (i) => { const y = Math.floor(i / w), x = i % w, p = off + y * row + x * bp; return [o[p + 2], o[p + 1], o[p]]; }; if (w * h < 400) return null; } catch { return null; } finally { for (const e of ['.in', '.bmp']) try { fs.unlinkSync(tmp + e); } catch { /* gone */ } } }
  let skin = 0, n = 576; for (let i = 0; i < n; i++) { const [r, g, b] = px(i), mx = Math.max(r, g, b), mn = Math.min(r, g, b); if (r > 95 && g > 40 && b > 20 && r > g && r > b && mx - mn > 15 && Math.abs(r - g) > 15 && r - b > 20 && g > b) skin++; }
  return skin / n;
}
async function polish(buf) { // -> data URL (<=720px, JPEG ~q82) or null when the picture is unusable
  if (buf.length < 1500) return null;
  if (!IMTOOL) return buf.length <= 140e3 && buf[0] === 0xff ? 'data:image/jpeg;base64,' + buf.toString('base64') : null;
  const sk = await skinRatio(buf); if (sk !== null && sk > 0.2) return null; // hands / people holding the product
  let out;
  if (IMTOOL.kind === 'im') out = await run(IMTOOL.bin, ['-', '-background', 'white', '-alpha', 'remove', '-resize', '720x720>', '-strip', '-quality', '82', 'jpeg:-'], buf);
  else { const tmp = path.join(os.tmpdir(), 'eddy-' + crypto.randomBytes(5).toString('hex')); try { fs.writeFileSync(tmp + '.in', buf); if (await run(IMTOOL.bin, ['-Z', '720', '-s', 'format', 'jpeg', '-s', 'formatOptions', '82', tmp + '.in', '--out', tmp + '.jpg'])) out = fs.readFileSync(tmp + '.jpg'); } catch { /* skip */ } finally { for (const e of ['.in', '.jpg']) try { fs.unlinkSync(tmp + e); } catch { /* gone */ } } }
  if (!out || out.length < 1500 || out.length > 240e3) return null;
  return 'data:image/jpeg;base64,' + out.toString('base64');
}
async function grab(urls) { // try the biggest version first, fall back to smaller ones
  const seen = new Set();
  for (const u0 of urls) for (const u of [u0 && u0.replace(/\.(\d+)\.jpg$/, '.full.jpg'), u0]) {
    if (!u || seen.has(u)) continue; seen.add(u);
    try {
      const ir = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!ir.ok) continue;
      const ct = (ir.headers.get('content-type') || '').split(';')[0]; if (!/^image\/(jpeg|png|webp)$/.test(ct)) continue;
      const buf = Buffer.from(await ir.arrayBuffer()); if (buf.length > 4e6) continue;
      const d = IMTOOL ? await polish(buf) : (buf.length <= 140e3 ? `data:${ct};base64,${buf.toString('base64')}` : null); if (d) return d;
    } catch { throw new Error('net'); }
  }
  return null;
}
// ---- name / size sanity so a wrong product can never get a photo ----
const STOP = new Set(['the','and','with','for','pack','box','bag','pcs','piece','pieces','gr','gm','kg','ml','ltr','new','big','small','extra','original','classic']);
const plain = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const tokensOf = (name) => plain(name).split(' ').filter((w) => w.length >= 3 && !/^\d/.test(w) && !STOP.has(w));
function parseQty(s) { // "75cl", "6 x 33cl", "1.5 l", "400 g", "16 oz" -> { kind:'v'|'w', n: ml|g }
  const m = String(s || '').toLowerCase().replace(',', '.').match(/(?:(\d+)\s*[x×]\s*)?(\d+(?:\.\d+)?)\s*(cl|ml|ltr|litre|liter|l|kg|gr|gm|g|oz|lb)\b/); if (!m) return null;
  const k = +(m[1] || 1), v = +m[2], u = m[3], vol = { cl: 10, ml: 1, ltr: 1000, litre: 1000, liter: 1000, l: 1000 }[u], wt = { kg: 1000, gr: 1, gm: 1, g: 1, oz: 28.35, lb: 453.6 }[u];
  return vol ? { kind: 'v', n: v * vol * k } : { kind: 'w', n: v * wt * k };
}
function sameProduct(item, p, strict) { // item: {name}, p: {brands, product_name, quantity}; strict = name search (no barcode proof)
  const toks = tokensOf(item.name), text = ' ' + plain((p.brands || '') + ' ' + (p.product_name || '')) + ' ';
  const hit = toks.filter((w) => text.includes(' ' + w)).length;
  if (toks.length && (strict ? (hit < (strict === 2 ? 1 : 2) || hit / toks.length < 0.75) : hit === 0)) return false;
  const a = parseQty(item.name), b = parseQty(p.quantity);
  if (a && b) { if (a.kind !== b.kind) return false; if (Math.abs(a.n - b.n) / Math.max(a.n, b.n) > 0.08) return false; }
  else if (a && strict) return false; // item has a size but the database product does not: too risky
  return true;
}
async function fetchPhoto(item, code) {
  for (const base of PHOTO_SRC) {
    const j = await jget(`${base}/api/v2/product/${code}.json?fields=product_name,brands,quantity,image_front_url,image_front_small_url`);
    if (!j || j.status !== 1) continue;
    const p = j.product || {}; if (!sameProduct(item, p, false)) continue;
    const d = await grab([p.image_front_url, p.image_front_small_url]); if (d) return d;
  }
  return null;
}
async function fetchByName(item) { // strict fallback for items without a usable barcode
  const toks = tokensOf(item.name); if (toks.length < 2) return null;
  for (const base of PHOTO_SRC) {
    const j = await jget(`${base}/cgi/search.pl?search_terms=${encodeURIComponent(toks.join(' '))}&search_simple=1&action=process&json=1&page_size=10&fields=code,product_name,brands,quantity,image_front_url`);
    for (const p of (j && j.products) || []) { if (!p.image_front_url || !sameProduct(item, p, true)) continue; const d = await grab([p.image_front_url]); if (d) return d; }
  }
  return null;
}
const SKEY = process.env.SERPER_KEY || '', SBASE = process.env.PHOTO_SERPER_BASE || 'https://google.serper.dev'; // optional: Google Images results via serper.dev for HD pack shots
async function fetchGoogle(item) {
  if (!SKEY || !tokensOf(item.name).length) return null;
  let j; try {
    const r = await fetch(`${SBASE}/images`, { method: 'POST', headers: { 'X-API-KEY': SKEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ q: item.name + ' product', num: 8, gl: 'lb' }), signal: AbortSignal.timeout(15000) });
    if (r.status === 429 || r.status === 402) throw new Error('rate'); if (!r.ok) return null; j = await r.json();
  } catch (e) { throw new Error(e.message === 'rate' ? 'rate' : 'net'); }
  for (const r of (j && j.images) || []) {
    const w = r.imageWidth || 0, h = r.imageHeight || 0; if (w < 500 || h < 500 || w / h > 2 || h / w > 2) continue;
    if (!sameProduct(item, { product_name: (r.title || '') + ' ' + (r.source || '') + ' ' + (r.link || ''), quantity: r.title || '' }, 2)) continue;
    const d = await grab([r.imageUrl]); if (d) return d;
  }
  return null;
}
const photo = { running: false, stop: false, done: 0, found: 0, total: 0, error: '' };
async function photoJob() {
  if (photo.running) return; Object.assign(photo, { running: true, stop: false, done: 0, found: 0, error: '' });
  try {
    const todo = db.prepare(`SELECT id,barcode,name FROM items WHERE active=1 AND (image IS NULL OR image='') AND id NOT IN (SELECT item_id FROM photo_tried) ORDER BY id`).all();
    photo.total = todo.length;
    const extras = db.prepare('SELECT barcode FROM item_barcodes WHERE item_id=?'), mark = db.prepare('INSERT OR REPLACE INTO photo_tried(item_id,at,found) VALUES(?,?,?)');
    for (const it of todo) {
      if (photo.stop) break;
      const codes = [it.barcode, ...extras.all(it.id).map((x) => x.barcode)].filter(validGtin).slice(0, 3); let img = null;
      for (const c of codes) { img = await fetchPhoto(it, c); await sleep(PHOTO_DELAY); if (img) break; }
      let src = 'barcode';
      if (!img) { img = await fetchByName(it); await sleep(PHOTO_DELAY); src = 'name'; }
      if (!img && SKEY) { img = await fetchGoogle(it); await sleep(PHOTO_DELAY); src = 'name'; }
      if (img) { db.prepare('UPDATE items SET image=?, photo_src=?, updated_at=? WHERE id=?').run(img, src, now(), it.id); photo.found++; }
      mark.run(it.id, now(), img ? 1 : 0); photo.done++; if (photo.done % 20 === 0) invalidate();
    }
  } catch (e) { photo.error = e.message === 'rate' ? 'The photo database asked us to slow down. It will continue automatically later.' : 'No connection to the photo database. It will try again automatically.'; }
  finally { photo.running = false; invalidate(); }
}
if (getSetting('photo_v2') !== '1') { // one-time: earlier auto-found photos were unchecked (hands, wrong products) -> clear them so the stricter finder redoes them
  const ids = db.prepare("SELECT id FROM items WHERE photo_src IN ('barcode','name')").all().map((x) => x.id);
  db.prepare("UPDATE items SET image=NULL, photo_src=NULL WHERE photo_src IN ('barcode','name')").run();
  db.prepare('DELETE FROM photo_tried WHERE found=0').run(); for (const id of ids) db.prepare('DELETE FROM photo_tried WHERE item_id=?').run(id);
  setSetting('photo_v2', '1'); if (ids.length) invalidate();
}
setTimeout(() => { if (getSetting('photo_auto') === '1') photoJob(); }, 20e3);
setInterval(() => { if (getSetting('photo_auto') === '1') photoJob(); }, 3600e3).unref();
route('GET', '/api/admin/photos', 'owner', () => ({ ...photo, missing: db.prepare("SELECT COUNT(*) n FROM items WHERE active=1 AND (image IS NULL OR image='')").get().n,
  with_photo: db.prepare("SELECT COUNT(*) n FROM items WHERE active=1 AND image IS NOT NULL AND image<>''").get().n, no_match: db.prepare('SELECT COUNT(*) n FROM photo_tried WHERE found=0').get().n }));
route('GET', '/api/admin/photos/found', 'owner', ({ url }) => {
  const off = Math.max(0, +(url.searchParams?.get('offset') || 0) || 0);
  return { items: db.prepare("SELECT id,name,updated_at v FROM items WHERE active=1 AND photo_src IN ('barcode','name') ORDER BY updated_at DESC, id LIMIT 60 OFFSET ?").all(off) };
});
route('POST', '/api/items/(\\d+)/photo/reject', 'owner', ({ m }) => {
  db.prepare("UPDATE items SET image=NULL, photo_src='rejected', updated_at=? WHERE id=?").run(now(), +m[1]);
  db.prepare('INSERT OR REPLACE INTO photo_tried(item_id,at,found) VALUES(?,?,1)').run(+m[1], now()); invalidate(); return { ok: true };
});
route('GET', '/api/admin/photos/needed', 'owner', () => ({ items: db.prepare(`SELECT i.id,i.name,i.category,COALESCE((SELECT SUM(qty) FROM sale_items si WHERE si.item_id=i.id),0) sold FROM items i WHERE i.active=1 AND (i.image IS NULL OR i.image='') ORDER BY sold DESC, i.name LIMIT 40`).all() }));
route('POST', '/api/items/(\\d+)/photo', 'any', ({ m, body }) => {
  const img = String(body.image || ''); if (!/^data:image\/(jpeg|png|webp);base64,/.test(img) || img.length > 300000) bad('bad_image');
  const r = db.prepare('UPDATE items SET image=?, photo_src=?, updated_at=? WHERE id=? AND active=1').run(img, 'manual', now(), +m[1]); if (!r.changes) bad('not_found', 404);
  invalidate(); return { ok: true };
});
route('POST', '/api/admin/photos', 'owner', ({ body }) => {
  if (body.action === 'stop') photo.stop = true;
  else { if (body.action === 'retry') db.prepare('DELETE FROM photo_tried WHERE found=0').run(); photoJob(); }
  return { ok: true };
});

// ---------- static + server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.jpg': 'image/jpeg' };
const PUB = path.join(ROOT, 'public');
// ---------- service hold switch ----------
// Create the file ~/.eddy-pause on the server to show every visitor the "coming soon" page; delete it to switch everything back on at once. Nothing in the data is touched.
const PAUSE_FILE = process.env.EDDY_PAUSE_FILE || path.join(os.homedir(), '.eddy-pause');
const isPaused = () => { try { return fs.existsSync(PAUSE_FILE); } catch { return false; } };
const PAUSE_OK_API = new Set(['/api/version', '/api/settings']); // health checks keep answering, so the watchdog stays calm
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname === '/kiosk' ? '/kiosk.html' : pathname === '/shop' || pathname === '/shop/' || /^\/shop\/p\/\d+$/.test(pathname) ? '/shop.html' : pathname;
  if (isPaused() && p.endsWith('.html')) p = '/paused.html';
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
  const ext = path.extname(file);
  if (ext === '.html') { // version every script/stylesheet by its modified time, so a new deploy is never hidden behind a cached copy (Cloudflare adds its own browser cache TTL)
    const html = fs.readFileSync(file, 'utf8').replace(/((?:src|href)=")(\/[^"?#]+\.(?:js|css))(")/g, (m, a, u, z) => { try { return `${a}${u}?v=${Math.floor(fs.statSync(path.join(PUB, u)).mtimeMs / 1000)}${z}`; } catch { return m; } });
    const origin = `${String(req.headers['x-forwarded-proto'] || 'https').split(',')[0]}://${String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0]}`.replace(/^https:\/\/(localhost|127\.)/, 'http://$1'); // absolute URLs for link previews
    let out = html.replaceAll('__ORIGIN__', origin), mm;
    if (p !== '/paused.html') out = out.replace('</body>', '<script src="/guard.js"></script></body>');
    if (p !== '/paused.html' && (mm = pathname.match(/^\/shop\/p\/(\d+)$/))) { // shared product link: rich preview with the product photo
      const it = loadCache().find((x) => x.id === +mm[1] && shopOk(x));
      if (it) { const title = `${it.name} · $${(it.price_cents / 100).toFixed(2)} · ${getSetting('store_name')}`, img = it.has_image ? `${origin}/img/${it.id}` : `${origin}/og-shop.jpg`, e = (x) => x.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
        out = out.replace(/(<title>)[^<]*/, '$1' + e(title)).replace(/(og:title" content=")[^"]*/, '$1' + e(title)).replace(/(twitter:title" content=")[^"]*/, '$1' + e(title)).replace(/(og:description" content=")[^"]*/, '$1' + e('Order it from ' + getSetting('store_name') + ' for pickup or delivery.')).replace(/(og:url" content=")[^"]*/, `$1${origin}/shop/p/${it.id}`).replace(/(og:image" content=")[^"]*/, '$1' + img).replace(/(twitter:image" content=")[^"]*/, '$1' + img).replace(/(og:image:(?:width|height)" content=")[^"]*/g, '$1' + (it.has_image ? '720' : '1200')); }
    }
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache, no-store' }); return res.end(out);
  }
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.woff2' || /[?&]v=/.test(req.url) ? 'public, max-age=31536000, immutable' : 'no-cache' });
  fs.createReadStream(file).pipe(res);
}
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(self), microphone=(self)',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; media-src 'self' blob:; frame-ancestors 'none'",
};
const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://x');
  const pathname = decodeURIComponent(url.pathname);
  try {
    if (!pathname.startsWith('/api/') && !pathname.startsWith('/img/')) return serveStatic(req, res, pathname);
    if (isPaused() && !PAUSE_OK_API.has(pathname)) { res.setHeader('X-Eddy-Paused', '1'); return json(res, 503, { error: 'Coming soon', paused: true }); }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(pathname);
      if (!m) continue;
      const user = authUser(req);
      if (r.auth && !user) bad('auth', 401);
      if (r.auth === 'owner' && user.role !== 'owner') bad('forbidden', 403);
      const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req);
      const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
      const out = await r.fn({ req, res, url, m, body, user, ip });
      if (out !== undefined) json(res, 200, out);
      return;
    }
    bad('not_found', 404);
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.code, { error: e.message });
    console.error(e);
    json(res, 500, { error: 'Something went wrong on the server' });
  }
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch { /* ignore */ } process.exit(0); }); // clean shutdown: everything saved to the main file
server.listen(PORT, () => console.log(`  Eddy OS (${STORE}) -> http://localhost:${PORT}   kiosk -> http://localhost:${PORT}/kiosk`));
