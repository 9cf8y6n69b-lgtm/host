const Database = require('better-sqlite3');
const fs = require('fs');
const crypto = require('crypto');
fs.mkdirSync('data', { recursive: true });
const db = new Database('data/norv.db');
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER, name TEXT NOT NULL, description TEXT,
  price REAL NOT NULL, duration_days INTEGER DEFAULT 30, file_path TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, percent REAL, max_uses INTEGER DEFAULT 0,
  uses INTEGER DEFAULT 0, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS tickets (channel_id TEXT PRIMARY KEY, user_id TEXT, status TEXT DEFAULT 'open', created INTEGER);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, service_id INTEGER, channel_id TEXT,
  price REAL, discount REAL DEFAULT 0, total REAL, coupon TEXT, status TEXT DEFAULT 'draft',
  kind TEXT DEFAULT 'new', sub_id INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, order_id INTEGER, service_id INTEGER,
  bot_id TEXT, bot_name TEXT, token_enc TEXT, guild_id TEXT, dir TEXT, status TEXT DEFAULT 'active',
  expires_at INTEGER, warned INTEGER DEFAULT 0, created INTEGER);
`);

const key = crypto.createHash('sha256').update(process.env.ENCRYPTION_KEY || 'change-me').digest();
const encrypt = (t) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(t, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
};
const decrypt = (s) => {
  const [iv, tag, enc] = s.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
};
const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
const setSetting = (k, v) =>
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

try { db.exec('ALTER TABLE tickets ADD COLUMN type TEXT'); } catch {}

module.exports = { db, encrypt, decrypt, getSetting, setSetting };
