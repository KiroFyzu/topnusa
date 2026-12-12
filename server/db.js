import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'topnusa.db');

/**
 * Salin database lama ke data/backup/ sebelum migrasi struktur (login Google).
 * Memakai VACUUM INTO supaya hasil salinan utuh meski mode WAL sedang aktif.
 * Tidak pernah menimpa file yang sudah ada dan tidak menghapus data apa pun.
 */
function backupBeforeMigration(label) {
  if (!fs.existsSync(DB_FILE)) return null;
  const dir = path.join(DATA_DIR, 'backup');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const target = path.join(dir, `topnusa-${label}-${stamp}.db`);
  if (fs.existsSync(target)) return target;
  try {
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    return target;
  } catch (err) {
    console.warn(`[db] gagal membuat backup ${label}: ${err.message}`);
    return null;
  }
}

export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tagline TEXT,
  color TEXT NOT NULL DEFAULT '#2563eb',
  icon TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  description TEXT,
  highlights TEXT,
  logo_url TEXT,
  is_popular INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS product_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  plan_group TEXT,
  duration TEXT,
  cost_price INTEGER,
  cost_min INTEGER,
  cost_max INTEGER,
  margin_override INTEGER,
  manual_price INTEGER,
  price INTEGER,
  stock INTEGER NOT NULL DEFAULT 0,
  login_type TEXT NOT NULL DEFAULT 'email',
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pricing_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  min_cost INTEGER NOT NULL,
  max_cost INTEGER,
  margin INTEGER NOT NULL,
  label TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  whatsapp TEXT NOT NULL UNIQUE,
  name TEXT,
  email TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id),
  customer_name TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  email TEXT,
  notes TEXT,
  subtotal INTEGER NOT NULL,
  total INTEGER NOT NULL,
  cost_total INTEGER NOT NULL DEFAULT 0,
  profit INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  order_status TEXT NOT NULL DEFAULT 'pending_payment',
  delivery_note TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id INTEGER REFERENCES product_variants(id),
  product_name TEXT NOT NULL,
  variant_name TEXT NOT NULL,
  duration TEXT,
  qty INTEGER NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL,
  unit_cost INTEGER NOT NULL DEFAULT 0,
  line_total INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'manual',
  provider_ref TEXT,
  amount INTEGER NOT NULL,
  unique_code INTEGER,
  fee_amount INTEGER,
  mode TEXT,
  expires_at TEXT,
  qr_payload TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id INTEGER NOT NULL UNIQUE REFERENCES product_variants(id) ON DELETE CASCADE,
  stock INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Satu baris = satu akun/produk yang siap dikirim. Stok dihitung dari baris
-- berstatus 'available'; saat pembayaran lunas baris otomatis dipasangkan ke pesanan.
CREATE TABLE IF NOT EXISTS stock_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  email TEXT,
  password TEXT,
  link TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'available',
  order_id INTEGER,
  order_item_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  delivered_at TEXT
);

-- Akun pelanggan & admin. Identitas utama = Google Subject ID (sub), bukan email.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  google_sub TEXT UNIQUE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  name TEXT,
  picture TEXT,
  role TEXT NOT NULL DEFAULT 'customer',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT,
  last_active_at TEXT,
  last_order_at TEXT,
  chat_code TEXT
);

-- Sesi login (Google). Token acak disimpan dalam bentuk hash SHA-256.
CREATE TABLE IF NOT EXISTS user_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  last_seen_at TEXT,
  user_agent TEXT,
  ip TEXT
);

-- Log webhook masuk untuk mencegah webhook diproses dua kali (idempotency).
CREATE TABLE IF NOT EXISTS webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT,
  payload_hash TEXT,
  result TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  processed_at TEXT,
  UNIQUE (provider, event_id)
);

-- Pesanan nokos (smscode): mapping order TopNusa <-> smscode order.
CREATE TABLE IF NOT EXISTS nokos_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  invoice TEXT NOT NULL,
  smscode_order_id TEXT,
  phone_number TEXT,
  otp_code TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  raw_response TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id INTEGER NOT NULL,
  product_name TEXT,
  variant_name TEXT,
  old_cost INTEGER,
  new_cost INTEGER,
  old_price INTEGER,
  new_price INTEGER,
  mode TEXT,
  changed_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Email admin yang diundang dari dashboard (login lewat OTP email).
CREATE TABLE IF NOT EXISTS admin_emails (
  email TEXT PRIMARY KEY,
  added_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'login',
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_otp_email ON otp_codes(email);
CREATE INDEX IF NOT EXISTS idx_otp_expires ON otp_codes(expires_at);

-- Pendaftaran yang belum selesai diverifikasi. Password sudah di-hash di sini,
-- jadi frontend tidak perlu menyimpan password saat pindah aplikasi/reload.
CREATE TABLE IF NOT EXISTS pending_registrations (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);
CREATE INDEX IF NOT EXISTS idx_stock_variant ON stock_items(variant_id, status);
CREATE INDEX IF NOT EXISTS idx_stock_order ON stock_items(order_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(order_status);
CREATE INDEX IF NOT EXISTS idx_orders_whatsapp ON orders(whatsapp);
CREATE INDEX IF NOT EXISTS idx_logs_created ON activity_logs(created_at);
`);

// Migrasi kolom tambahan untuk database yang dibuat sebelum integrasi KiPay.
// Backup dibuat sekali, sebelum tabel/kolom baru ditambahkan.
const orderColumnsBefore = new Set(db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
if (!orderColumnsBefore.has('user_id')) backupBeforeMigration('pre-google-login');
const paymentColumns = new Set(
  db.prepare('PRAGMA table_info(payments)').all().map((c) => c.name)
);
for (const [name, type] of [
  ['unique_code', 'INTEGER'],
  ['fee_amount', 'INTEGER'],
  ['fee_bearer', 'TEXT'],
  ['mode', 'TEXT'],
  ['expires_at', 'TEXT'],
  ['qr_payload', 'TEXT'],
  ['cancel_token', 'TEXT']
]) {
  if (!paymentColumns.has(name)) db.exec(`ALTER TABLE payments ADD COLUMN ${name} ${type}`);
}

// Migrasi logo produk untuk database lama.
// Penanda email "data akun" sudah dikirim ke pembeli.
const orderColumnsForEmail = new Set(db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
if (!orderColumnsForEmail.has('account_email_sent_at'))
  db.exec('ALTER TABLE orders ADD COLUMN account_email_sent_at TEXT');
// Penanda pembeli sudah menekan "Konfirmasi selesai" di halaman pesanan.
if (!orderColumnsForEmail.has('buyer_confirmed_at'))
  db.exec('ALTER TABLE orders ADD COLUMN buyer_confirmed_at TEXT');

// Migrasi password pelanggan (daftar/masuk dengan password + OTP 2 langkah).
const userColumns = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
if (!userColumns.has('password_hash')) db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
if (!userColumns.has('last_active_at')) db.exec('ALTER TABLE users ADD COLUMN last_active_at TEXT');
if (!userColumns.has('last_order_at')) db.exec('ALTER TABLE users ADD COLUMN last_order_at TEXT');
if (!userColumns.has('chat_code')) db.exec('ALTER TABLE users ADD COLUMN chat_code TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_chat_code ON users(chat_code);');
// Backfill: user lama yang belum punya last_active_at pakai last_login_at/created_at.
db.exec("UPDATE users SET last_active_at = COALESCE(last_login_at, created_at) WHERE last_active_at IS NULL");
// Backfill kode unik akun untuk user yang dibuat sebelum fitur ini ada.
for (const row of all('SELECT id FROM users WHERE chat_code IS NULL OR chat_code = \'\'')) {
  run('UPDATE users SET chat_code = ? WHERE id = ?', [generateChatCode(), row.id]);
}

/**
 * Kode unik akun (contoh: TN-7K3M9Q2). Dipakai pelanggan saat mengirim gambar
 * atau video lewat email, supaya admin bisa mencocokkan lampiran ke akunnya.
 */
export function generateChatCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let code = 'TN-';
    for (const byte of crypto.randomBytes(7)) code += alphabet[byte % alphabet.length];
    if (!get('SELECT 1 FROM users WHERE chat_code = ?', [code])) return code;
  }
  throw new Error('Gagal membuat kode unik akun.');
}

// Migrasi tujuan kode OTP: login, register, atau reset password.
const otpColumns = new Set(db.prepare('PRAGMA table_info(otp_codes)').all().map((c) => c.name));
if (!otpColumns.has('purpose'))
  db.exec("ALTER TABLE otp_codes ADD COLUMN purpose TEXT NOT NULL DEFAULT 'login'");

const productColumns = new Set(db.prepare('PRAGMA table_info(products)').all().map((c) => c.name));
if (!productColumns.has('logo_url')) db.exec('ALTER TABLE products ADD COLUMN logo_url TEXT');
// Pemetaan produk game ke kode cek nama akun Melostore.
if (!productColumns.has('melostore_game_code'))
  db.exec('ALTER TABLE products ADD COLUMN melostore_game_code TEXT');
if (!productColumns.has('melostore_zone_required'))
  db.exec('ALTER TABLE products ADD COLUMN melostore_zone_required INTEGER DEFAULT 0');
// Catatan region produk (mis. peringatan versi Global).
if (!productColumns.has('region_note'))
  db.exec('ALTER TABLE products ADD COLUMN region_note TEXT');
// Nama operator untuk produk pulsa (dipakai deteksi operator di halaman produk).
if (!productColumns.has('operator'))
  db.exec('ALTER TABLE products ADD COLUMN operator TEXT');

// Migrasi cara pengiriman akun: 'email' (email + password), 'link' (link akses),
// 'invite' (pelanggan isi email, admin mengirim undangan lewat chat).
const variantColumns = new Set(db.prepare('PRAGMA table_info(product_variants)').all().map((c) => c.name));
if (!variantColumns.has('login_type'))
  db.exec("ALTER TABLE product_variants ADD COLUMN login_type TEXT NOT NULL DEFAULT 'email'");

const stockColumns = new Set(db.prepare('PRAGMA table_info(stock_items)').all().map((c) => c.name));
if (!stockColumns.has('link')) db.exec('ALTER TABLE stock_items ADD COLUMN link TEXT');

// Migrasi akun pelanggan: pesanan terhubung ke users lewat user_id, dan punya
// token akses acak untuk pelacakan tanpa login (mis. pembeli kehilangan akun Google).
const orderColumns = new Set(db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
if (!orderColumns.has('user_id'))
  db.exec('ALTER TABLE orders ADD COLUMN user_id INTEGER REFERENCES users(id)');
if (!orderColumns.has('access_token')) db.exec('ALTER TABLE orders ADD COLUMN access_token TEXT');
// Refund otomatis: berapa kali pembuatan akun otomatis sudah gagal, dan bukti
// dana sudah dikembalikan ke saldo akun pembeli.
if (!orderColumns.has('am_fail_count'))
  db.exec('ALTER TABLE orders ADD COLUMN am_fail_count INTEGER NOT NULL DEFAULT 0');
if (!orderColumns.has('refunded_at')) db.exec('ALTER TABLE orders ADD COLUMN refunded_at TEXT');
if (!orderColumns.has('refunded_amount')) db.exec('ALTER TABLE orders ADD COLUMN refunded_amount INTEGER');
db.exec('CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);');
db.exec('CREATE INDEX IF NOT EXISTS idx_orders_access_token ON orders(access_token);');
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id);');
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_expires ON user_sessions(expires_at);');

// --- Sistem saldo (wallet) pelanggan ---
// Saldo disimpan per user (users.id). Semua perubahan wajib lewat wallet_ledger
// agar ada jejak audit. Penambahan/pengurangan dilakukan atomik dalam transaksi.
db.exec(`
CREATE TABLE IF NOT EXISTS wallets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('credit','debit')),
  reason TEXT,
  ref_type TEXT,
  ref_id TEXT,
  actor TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS wallet_topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  provider_ref TEXT,
  qr_payload TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_user ON wallet_ledger(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_wallet_topups_user ON wallet_topups(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_wallet_topups_ref ON wallet_topups(provider_ref);

-- Donasi BESTeh: QRIS otomatis lewat KiPay, tidak butuh akun.
CREATE TABLE IF NOT EXISTS donations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  whatsapp TEXT,
  message TEXT,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  provider_ref TEXT,
  qr_payload TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_donations_ref ON donations(provider_ref);
CREATE INDEX IF NOT EXISTS idx_donations_status ON donations(status, created_at);
`);

// --- Live chat pelanggan <-> admin ---
// Satu thread per akun pelanggan. Pesan disimpan agar admin bisa membalas
// kapan saja, termasuk saat pelanggan sedang tidak membuka halaman chat.
db.exec(`
CREATE TABLE IF NOT EXISTS chat_threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open',
  last_message_at TEXT,
  last_message_preview TEXT,
  last_sender TEXT,
  admin_unread INTEGER NOT NULL DEFAULT 0,
  user_unread INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id INTEGER NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  sender TEXT NOT NULL CHECK (sender IN ('user','admin')),
  body TEXT NOT NULL,
  attachment_url TEXT,
  attachment_type TEXT,
  attachment_name TEXT,
  read_by_admin INTEGER NOT NULL DEFAULT 0,
  read_by_user INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_chat_threads_last ON chat_threads(last_message_at);
CREATE INDEX IF NOT EXISTS idx_chat_messages_thread ON chat_messages(thread_id, id);
`);

// Migrasi lampiran gambar/video di live chat untuk database lama.
const chatColumns = new Set(db.prepare('PRAGMA table_info(chat_messages)').all().map((c) => c.name));
if (!chatColumns.has('attachment_url')) db.exec('ALTER TABLE chat_messages ADD COLUMN attachment_url TEXT');
if (!chatColumns.has('attachment_type')) db.exec('ALTER TABLE chat_messages ADD COLUMN attachment_type TEXT');
if (!chatColumns.has('attachment_name')) db.exec('ALTER TABLE chat_messages ADD COLUMN attachment_name TEXT');

// Migrasi kolom qr_payload untuk database lama.
const topupColumns = new Set(db.prepare('PRAGMA table_info(wallet_topups)').all().map((c) => c.name));
if (!topupColumns.has('qr_payload')) db.exec('ALTER TABLE wallet_topups ADD COLUMN qr_payload TEXT');

// --- API reseller ---
// Kunci akses untuk mitra yang membuat pesanan otomatis lewat API. Nilai kunci
// hanya ditampilkan sekali saat dibuat; yang disimpan adalah hash SHA-256-nya.
db.exec(`
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact TEXT,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  rate_limit INTEGER NOT NULL DEFAULT 60,
  is_active INTEGER NOT NULL DEFAULT 1,
  request_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Pesanan dari API dicatat pemilik kuncinya supaya mitra hanya melihat
// pesanannya sendiri.
const orderApiColumns = new Set(db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
if (!orderApiColumns.has('api_key_id'))
  db.exec('ALTER TABLE orders ADD COLUMN api_key_id INTEGER REFERENCES api_keys(id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_orders_api_key ON orders(api_key_id);');

// Mitra mendaftar sendiri lewat API dan membayar pesanan dari saldo deposit.
const apiKeyColumns = new Set(db.prepare('PRAGMA table_info(api_keys)').all().map((c) => c.name));
if (!apiKeyColumns.has('balance'))
  db.exec('ALTER TABLE api_keys ADD COLUMN balance INTEGER NOT NULL DEFAULT 0');
if (!apiKeyColumns.has('email')) db.exec('ALTER TABLE api_keys ADD COLUMN email TEXT');

// Riwayat mutasi saldo mitra (top up dari admin dan pemakaian untuk pesanan).
db.exec(`
CREATE TABLE IF NOT EXISTS api_key_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  api_key_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  note TEXT,
  invoice TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_api_key_ledger ON api_key_ledger(api_key_id);');

// Top up saldo mitra lewat QRIS (KiPay), sama seperti top up saldo akun biasa.
db.exec(`
CREATE TABLE IF NOT EXISTS api_key_topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  api_key_id INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  provider_ref TEXT,
  qr_payload TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_api_key_topups_key ON api_key_topups(api_key_id);');
db.exec('CREATE INDEX IF NOT EXISTS idx_api_key_topups_ref ON api_key_topups(provider_ref);');


// --- Integrasi Melostore (Melo H2H) ---
// Katalog supplier di-cache supaya admin bisa memilih SKU tanpa memanggil API
// berulang kali (batas API Melostore 20 request/menit).
db.exec(`
CREATE TABLE IF NOT EXISTS melostore_skus (
  sku_code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price INTEGER NOT NULL DEFAULT 0,
  category_name TEXT,
  brand_id INTEGER,
  brand_name TEXT,
  brand_thumbnail TEXT,
  type_name TEXT,
  server_name TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  inquiry_form_key TEXT,
  target_label TEXT,
  target_placeholder TEXT,
  zone_label TEXT,
  zone_required INTEGER NOT NULL DEFAULT 0,
  form_fields TEXT,
  notice TEXT,
  synced_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_melostore_brand ON melostore_skus(brand_id);
`);

// Paket yang dijual langsung oleh Melostore: pesanan otomatis diteruskan ke
// supplier, jadi stok lokal tidak dipakai.
const variantMeloColumns = new Set(db.prepare('PRAGMA table_info(product_variants)').all().map((c) => c.name));
for (const [name, type] of [
  ['melostore_sku', 'TEXT'],
  ['melostore_target_label', 'TEXT'],
  ['melostore_zone_label', 'TEXT']
]) {
  if (!variantMeloColumns.has(name)) db.exec(`ALTER TABLE product_variants ADD COLUMN ${name} ${type}`);
}

const orderItemMeloColumns = new Set(db.prepare('PRAGMA table_info(order_items)').all().map((c) => c.name));
for (const [name, type] of [
  ['melostore_sku', 'TEXT'],
  ['melostore_target', 'TEXT'],
  ['melostore_zone', 'TEXT'],
  ['melostore_trx_id', 'TEXT'],
  ['melostore_status', 'TEXT']
]) {
  if (!orderItemMeloColumns.has(name)) db.exec(`ALTER TABLE order_items ADD COLUMN ${name} ${type}`);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_order_items_melo ON order_items(melostore_trx_id);');

// --- Integrasi Alight Motion (auto-create akun via AM API) ---
// Integrasi dibatalkan: kolom tetap ada agar data lama tidak rusak, tetapi
// varian tidak lagi ditandai otomatis sebagai produk AM.
const variantAmColumns = new Set(db.prepare('PRAGMA table_info(product_variants)').all().map((c) => c.name));
if (!variantAmColumns.has('am_auto'))
  db.exec('ALTER TABLE product_variants ADD COLUMN am_auto INTEGER NOT NULL DEFAULT 0');

// --- Artikel / blog toko ---
db.exec(`
CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  excerpt TEXT,
  content TEXT,
  cover_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  author TEXT,
  views INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_articles_status ON articles(status, published_at);
`);

// --- Langganan AI privat (chat dengan pilihan model) ---
// Saldo chat dalam Rupiah. Setiap chat memotong saldo sebesar harga per chat model.
db.exec(`
CREATE TABLE IF NOT EXISTS ai_wallets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ai_wallet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  reason TEXT,
  ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Satu pesanan hanya menambah saldo AI sekali (idempoten).
CREATE TABLE IF NOT EXISTS ai_grants (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ai_private_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  model TEXT,
  price INTEGER NOT NULL DEFAULT 0,
  cost INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_user ON ai_private_messages(user_id, id);
`);

// Gambar yang dikirim ke chat AI (opsional).
const aiMessageColumns = new Set(
  db.prepare('PRAGMA table_info(ai_private_messages)').all().map((c) => c.name)
);
if (!aiMessageColumns.has('image_url')) db.exec('ALTER TABLE ai_private_messages ADD COLUMN image_url TEXT');

export function all(sql, params = []) {
  return db.prepare(sql).all(...params);
}
export function get(sql, params = []) {
  return db.prepare(sql).get(...params);
}
export function run(sql, params = []) {
  return db.prepare(sql).run(...params);
}
export function getSetting(key) {
  return get('SELECT value FROM settings WHERE key = ?', [key])?.value ?? null;
}
export function setSetting(key, value) {
  run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, String(value ?? '')]
  );
}
export function logActivity(actor, action, entity, entityId, detail) {
  run(
    'INSERT INTO activity_logs (actor, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?)',
    [actor || 'system', action, entity || null, entityId != null ? String(entityId) : null, detail || null]
  );
}
