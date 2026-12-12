/**
 * Uji keamanan TopNusa Market (jalankan dengan server API aktif di port 3001).
 *   node scripts/security-check.mjs
 *
 * Yang diuji: verifikasi Google ID token, entropy invoice, kepemilikan pesanan,
 * riwayat pesanan, QR/payment, webhook tanpa secret, role admin dari whitelist,
 * session kedaluwarsa, dan rate limiting login.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeInvoice } from '../server/invoice.js';
import { verifyGoogleIdToken } from '../server/google.js';

const BASE = process.env.API_BASE || 'http://127.0.0.1:3001';
const DB_FILE = path.join(process.cwd(), 'data', 'topnusa.db');

let pass = 0;
let fail = 0;
const lines = [];

function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    lines.push(`  OK   ${name}`);
  } else {
    fail += 1;
    lines.push(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function req(pathname, { method = 'GET', cookie, token, body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(token ? { 'X-Order-Token': token } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  const text = await res.text();
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

/* ------------------------- 1. Google ID token --------------------------- */

async function testGoogleTokens() {
  lines.push('\n[1] Verifikasi Google ID token');
  const clientId = 'test-client-id.apps.googleusercontent.com';
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid', alg: 'RS256', use: 'sig' };
  const jwks = { keys: [jwk] };
  const now = Math.floor(Date.now() / 1000);
  const nonce = 'nonce-abc';

  const sign = (payload, header = { alg: 'RS256', kid: 'test-kid', typ: 'JWT' }, key = privateKey) => {
    const h = Buffer.from(JSON.stringify(header)).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url');
    return `${h}.${p}.${sig}`;
  };

  const basePayload = {
    iss: 'https://accounts.google.com',
    aud: clientId,
    sub: '1234567890',
    email: 'pelanggan@example.com',
    email_verified: true,
    name: 'Pelanggan',
    picture: 'https://example.com/p.jpg',
    iat: now,
    exp: now + 300,
    nonce
  };

  const okToken = sign(basePayload);
  const verified = await verifyGoogleIdToken(okToken, { jwks, clientId, nonce, now: Date.now() });
  check('Token valid diterima & sub dibaca', verified.sub === '1234567890');

  let rejected = false;
  try {
    await verifyGoogleIdToken(sign({ ...basePayload, exp: now - 10 }), { jwks, clientId, nonce });
  } catch {
    rejected = true;
  }
  check('Token kedaluwarsa ditolak', rejected);

  rejected = false;
  try {
    await verifyGoogleIdToken(sign({ ...basePayload, aud: 'client-lain' }), { jwks, clientId, nonce });
  } catch {
    rejected = true;
  }
  check('Audience salah ditolak', rejected);

  rejected = false;
  try {
    await verifyGoogleIdToken(sign({ ...basePayload, iss: 'https://evil.example.com' }), { jwks, clientId, nonce });
  } catch {
    rejected = true;
  }
  check('Issuer palsu ditolak', rejected);

  rejected = false;
  try {
    await verifyGoogleIdToken(sign({ ...basePayload, nonce: 'nonce-lain' }), { jwks, clientId, nonce });
  } catch {
    rejected = true;
  }
  check('Nonce tidak cocok ditolak (anti-replay)', rejected);

  rejected = false;
  const parts = okToken.split('.');
  const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;
  try {
    await verifyGoogleIdToken(tampered, { jwks, clientId, nonce });
  } catch {
    rejected = true;
  }
  check('Signature diubah ditolak', rejected);

  rejected = false;
  try {
    const noneToken = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${
      parts[1]
    }.`;
    await verifyGoogleIdToken(noneToken, { jwks, clientId, nonce });
  } catch {
    rejected = true;
  }
  check('Algoritma "none" ditolak', rejected);

  rejected = false;
  try {
    // Ditandatangani dengan kunci lain (bukan kunci Google) → signature tidak valid.
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    await verifyGoogleIdToken(sign(basePayload, { alg: 'RS256', kid: 'test-kid' }, other), {
      jwks,
      clientId,
      nonce
    });
  } catch {
    rejected = true;
  }
  check('Token bertanda tangan kunci asing ditolak', rejected);

  rejected = false;
  try {
    await verifyGoogleIdToken(sign({ ...basePayload, email_verified: false }), { jwks, clientId, nonce });
  } catch {
    rejected = true;
  }
  check('Email Google belum terverifikasi ditolak', rejected);
}

/* ---------------------------- 2. Invoice ------------------------------- */

function testInvoiceEntropy() {
  lines.push('\n[2] Entropy nomor invoice');
  const seen = new Set();
  let formatOk = true;
  for (let i = 0; i < 2000; i++) {
    const inv = makeInvoice(() => false, { now: new Date('2026-12-02T10:00:00Z') });
    if (!/^TNM-261202-[0-9A-F]{12}$/.test(inv)) formatOk = false;
    seen.add(inv);
  }
  check('Format invoice TNM-YYMMDD-12 hex', formatOk);
  check('2000 invoice semuanya unik (tanpa tabrakan)', seen.size === 2000, `${seen.size} unik`);
  const first = makeInvoice(() => false);
  const second = makeInvoice(() => false);
  check('Dua invoice berurutan berbeda total', first !== second);
  let calls = 0;
  const collisionSafe = makeInvoice(() => {
    calls += 1;
    return calls === 1; // kandidat pertama dianggap sudah dipakai
  });
  check('Invoice yang sudah ada dilewati (cek unik)', calls === 2 && collisionSafe.length > 0);
}

/* ----------------------- 3. Database & akses --------------------------- */

await testGoogleTokens();
testInvoiceEntropy();

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA foreign_keys = ON;');

const run = (sql, params = []) => db.prepare(sql).run(...params);
const get = (sql, params = []) => db.prepare(sql).get(...params);

const suffix = crypto.randomBytes(4).toString('hex');
const ownerEmail = `uji-owner-${suffix}@example.com`;
const otherEmail = `uji-other-${suffix}@example.com`;
const fakeAdminEmail = `uji-admin-${suffix}@example.com`;
const ownerToken = crypto.randomBytes(32).toString('base64url');
const otherToken = crypto.randomBytes(32).toString('base64url');
const adminToken = crypto.randomBytes(32).toString('base64url');
const accessToken = crypto.randomBytes(24).toString('base64url');
const expiresSoon = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const expired = new Date(Date.now() - 60 * 1000).toISOString();
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');

function createUser(email, role = 'customer') {
  const r = run('INSERT INTO users (google_sub, email, name, role, status) VALUES (?, ?, ?, ?, ?)', [
    `sub-${crypto.randomBytes(8).toString('hex')}`,
    email,
    'Uji Coba',
    role,
    'active'
  ]);
  return Number(r.lastInsertRowid);
}

let ownerId;
let orderId;
let testInvoice;

try {
  ownerId = createUser(ownerEmail);
  const otherId = createUser(otherEmail);
  const fakeAdminId = createUser(fakeAdminEmail, 'admin');

  run('INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)', [
    ownerId,
    hash(ownerToken),
    expiresSoon
  ]);
  run('INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)', [
    otherId,
    hash(otherToken),
    expiresSoon
  ]);
  run('INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)', [
    fakeAdminId,
    hash(adminToken),
    expiresSoon
  ]);
  // Sesi kedaluwarsa untuk menguji penolakan.
  run('INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)', [
    ownerId,
    hash('expired-token-' + suffix),
    expired
  ]);

  testInvoice = `TNM-990101-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const order = run(
    `INSERT INTO orders (invoice, customer_name, whatsapp, email, subtotal, total, cost_total, profit,
       payment_method, payment_status, order_status, user_id, access_token)
     VALUES (?, 'Uji Coba', '6281234567890', ?, 10000, 10000, 5000, 5000, 'kipay', 'unpaid', 'pending_payment', ?, ?)`,
    [testInvoice, ownerEmail, ownerId, accessToken]
  );
  orderId = Number(order.lastInsertRowid);
  run(
    `INSERT INTO order_items (order_id, product_name, variant_name, qty, unit_price, unit_cost, line_total)
     VALUES (?, 'YouTube Premium', '1 Bulan', 1, 10000, 5000, 10000)`,
    [orderId]
  );
  run(
    `INSERT INTO payments (order_id, method, provider, provider_ref, amount, status)
     VALUES (?, 'kipay', 'kipay', 'TRX-UJI', 10000, 'pending')`,
    [orderId]
  );

  lines.push('\n[3] Kepemilikan pesanan & data sensitif');
  const anon = await req(`/api/orders/${testInvoice}`);
  check('Detail pesanan tanpa login/token ditolak (403)', anon.status === 403, `status ${anon.status}`);
  check(
    'Respons ditolak tidak membocorkan data akun',
    anon.data && !JSON.stringify(anon.data).toLowerCase().includes('password') && !('items' in anon.data)
  );

  const wrongToken = await req(`/api/orders/${testInvoice}`, { token: crypto.randomBytes(24).toString('base64url') });
  check('Token akses salah ditolak (403)', wrongToken.status === 403, `status ${wrongToken.status}`);

  const viaToken = await req(`/api/orders/${testInvoice}?token=${encodeURIComponent(accessToken)}`);
  check('Token akses benar diterima', viaToken.status === 200 && viaToken.data?.invoice === testInvoice);
  check('access_token tidak ikut dikirim di detail', !('access_token' in (viaToken.data || {})));

  const viaOwner = await req(`/api/orders/${testInvoice}`, { cookie: `tnm_session=${ownerToken}` });
  check('Pemilik pesanan (sesi Google) bisa membuka pesanan', viaOwner.status === 200);

  const viaOther = await req(`/api/orders/${testInvoice}`, { cookie: `tnm_session=${otherToken}` });
  check('Pengguna lain tidak bisa membuka pesanan orang lain (403)', viaOther.status === 403);

  const viaExpired = await req(`/api/orders/${testInvoice}`, {
    cookie: `tnm_session=${'expired-token-' + suffix}`
  });
  check('Sesi kedaluwarsa ditolak', viaExpired.status === 403);

  const historyAnon = await req(`/api/orders?whatsapp=6281234567890`);
  check('Riwayat via nomor WhatsApp tanpa login ditolak (401)', historyAnon.status === 401);

  const historyOwner = await req('/api/orders', { cookie: `tnm_session=${ownerToken}` });
  const ownerHasOrder =
    historyOwner.status === 200 && Array.isArray(historyOwner.data) && historyOwner.data.some((o) => o.invoice === testInvoice);
  check('Riwayat milik sendiri berisi pesanan tersebut', ownerHasOrder);
  const historyOther = await req('/api/orders', { cookie: `tnm_session=${otherToken}` });
  const otherSeesIt =
    historyOther.status === 200 && Array.isArray(historyOther.data) && historyOther.data.some((o) => o.invoice === testInvoice);
  check('Pengguna lain tidak melihat pesanan itu di riwayatnya', !otherSeesIt);

  lines.push('\n[4] QRIS & status pembayaran');
  const qrAnon = await req(`/api/payments/kipay/${testInvoice}/qr.png`);
  check('QR pembayaran tanpa hak akses ditolak (403)', qrAnon.status === 403, `status ${qrAnon.status}`);
  const checkAnon = await req(`/api/payments/kipay/${testInvoice}/check`);
  check('Cek status pembayaran tanpa hak akses ditolak (403)', checkAnon.status === 403, `status ${checkAnon.status}`);
  const qrOwner = await req(`/api/payments/kipay/${testInvoice}/qr.png`, {
    cookie: `tnm_session=${ownerToken}`
  });
  check('Pemilik lolos pemeriksaan akses QRIS (bukan 403)', qrOwner.status !== 403, `status ${qrOwner.status}`);

  lines.push('\n[5] Webhook KiPay');
  const unsigned = await req('/api/webhooks/kipay', {
    method: 'POST',
    body: { event: 'payment.success', transaction: { trx_id: 'TRX-UJI' } }
  });
  check(
    'Webhook tanpa secret ditolak (503)',
    unsigned.status === 503,
    `status ${unsigned.status}`
  );
  const badSig = await req('/api/webhooks/kipay', {
    method: 'POST',
    body: { event: 'payment.success', transaction: { trx_id: 'TRX-UJI' } },
    headers: {
      'X-Webhook-Timestamp': String(Math.floor(Date.now() / 1000)),
      'X-Webhook-Delivery': `delivery-${suffix}`,
      'X-Webhook-Signature': 'sha256=palsu'
    }
  });
  check('Webhook dengan signature palsu ditolak', badSig.status === 401 || badSig.status === 503, `status ${badSig.status}`);

  lines.push('\n[6] Admin & role');
  const adminAnon = await req('/api/admin/me');
  check('Dashboard admin tanpa login ditolak (401)', adminAnon.status === 401);
  const adminAsCustomer = await req('/api/admin/me', { cookie: `tnm_session=${ownerToken}` });
  check('Pelanggan tidak bisa membuka API admin (401)', adminAsCustomer.status === 401);
  const adminAsFake = await req('/api/admin/me', { cookie: `tnm_session=${adminToken}` });
  check(
    'Role admin di database tanpa whitelist GOOGLE_ADMIN_EMAILS tetap ditolak',
    adminAsFake.status === 401,
    `status ${adminAsFake.status}`
  );
  const adminOrders = await req('/api/admin/orders', { cookie: `tnm_session=${adminToken}` });
  check('API admin lain juga tertutup untuk role tanpa whitelist', adminOrders.status === 401);

  lines.push('\n[7] Konfigurasi login Google');
  const me = await req('/api/auth/me');
  check('/api/auth/me tanpa sesi mengembalikan user null', me.status === 200 && me.data?.user === null);
  const start = await req('/api/auth/google/start');
  check(
    'Login Google belum dikonfigurasi ditolak dengan jelas (503)',
    start.status === 503 && String(start.data?.error || '').includes('GOOGLE_CLIENT_ID')
  );

  lines.push('\n[8] Rate limiting');
  const legacyLogin = await req('/api/admin/login', {
    method: 'POST',
    body: { username: 'topnusast@gmail.com//+', password: 'apakahaku@D0raemons3piNtar?' }
  });
  check(
    'Login admin cadangan (password) tetap bisa dipakai',
    legacyLogin.status === 200 && Boolean(legacyLogin.data?.admin),
    `status ${legacyLogin.status}`
  );

  let limited = false;
  let statuses = [];
  for (let i = 0; i < 25; i++) {
    const r = await req('/api/admin/login', {
      method: 'POST',
      body: { username: `tidak-ada-${i}@example.com`, password: 'salah-terus' }
    });
    statuses.push(r.status);
    if (r.status === 429) {
      limited = true;
      break;
    }
  }
  check('Percobaan login berulang dibatasi (429)', limited, `status: ${statuses.join(',')}`);
} finally {
  // Bersihkan seluruh data uji agar database toko kembali seperti semula.
  if (orderId) {
    run('DELETE FROM order_items WHERE order_id = ?', [orderId]);
    run('DELETE FROM payments WHERE order_id = ?', [orderId]);
    run('DELETE FROM orders WHERE id = ?', [orderId]);
  }
  for (const email of [ownerEmail, otherEmail, fakeAdminEmail]) {
    const u = get('SELECT id FROM users WHERE email = ?', [email]);
    if (u) {
      run('DELETE FROM user_sessions WHERE user_id = ?', [u.id]);
      run('DELETE FROM users WHERE id = ?', [u.id]);
    }
  }
  run("DELETE FROM activity_logs WHERE actor LIKE 'uji-%' OR detail LIKE '%uji-owner-%'");
  db.close();
}

console.log(lines.join('\n'));
console.log(`\nRingkasan: ${pass} lolos, ${fail} gagal.`);
process.exit(fail === 0 ? 0 : 1);
