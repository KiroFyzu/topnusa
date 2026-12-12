/**
 * Uji integrasi tambahan — butuh server dengan konfigurasi Google + webhook.
 *
 *   GOOGLE_CLIENT_ID=dummy GOOGLE_CLIENT_SECRET=dummy \
 *   GOOGLE_CALLBACK_URL=http://localhost:3002/api/auth/google/callback \
 *   KIPAY_WEBHOOK_SECRET=whsec_uji PORT=3002 node server/index.js
 *
 *   API_BASE=http://127.0.0.1:3002 WEBHOOK_SECRET=whsec_uji node scripts/integration-check.mjs
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.API_BASE || 'http://127.0.0.1:3002';
const SECRET = process.env.WEBHOOK_SECRET;
const DB_FILE = path.join(process.cwd(), 'data', 'topnusa.db');

let pass = 0;
let fail = 0;
const lines = [];
const check = (name, ok, detail = '') => {
  if (ok) {
    pass += 1;
    lines.push(`  OK   ${name}`);
  } else {
    fail += 1;
    lines.push(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

const db = new DatabaseSync(DB_FILE);
const run = (sql, params = []) => db.prepare(sql).run(...params);
const suffix = crypto.randomBytes(4).toString('hex');
const invoice = `TNM-990102-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
const trxRef = `TRX-WH-${suffix}`;
let orderId;

async function req(pathname, { method = 'GET', body, headers = {}, redirect = 'manual' } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    redirect,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

function signWebhook(rawBody, timestamp, deliveryId) {
  return `sha256=${crypto
    .createHmac('sha256', SECRET)
    .update(`${timestamp}.${deliveryId}.${rawBody}`)
    .digest('hex')}`;
}

try {
  lines.push('\n[9] Login email (OTP) aktif');

  const cfg = await req('/api/config');
  // OTP aktif bila RESEND_API_KEY diisi. Jika tidak, uji tetap jalan (cek 503).
  const otpEnabled = Boolean(cfg.data?.otp_enabled);
  check('Konfigurasi memuat flag otp_enabled', cfg.data && 'otp_enabled' in cfg.data);

  // Permintaan OTP pendaftaran tanpa konfigurasi yang valid harus ditolak jelas.
  const testEmail = `uji-otp-${Date.now()}@example.com`;
  const otpReq = await req('/api/auth/register/request', {
    method: 'POST',
    body: { name: 'Uji OTP', email: testEmail, password: 'password123' }
  });
  if (otpEnabled) {
    check('Permintaan OTP diterima (200) saat aktif', otpReq.status === 200, `status ${otpReq.status}`);
  } else {
    check('Permintaan OTP ditolak (503) saat belum dikonfigurasi', otpReq.status === 503, `status ${otpReq.status}`);
  }

  // Verifikasi kode salah harus ditolak.
  const badVerify = await req('/api/auth/register/verify', {
    method: 'POST',
    body: { name: 'Uji OTP', email: testEmail, password: 'password123', code: '000000' }
  });
  check('Verifikasi OTP salah ditolak (401)', badVerify.status === 401, `status ${badVerify.status}`);

  const orderAnon = await req('/api/orders', {
    method: 'POST',
    body: {
      variant_id: 23,
      customer_name: 'Uji OTP',
      whatsapp: '081234567890',
      payment_method: 'kipay'
    }
  });
  if (otpEnabled) {
    check('Checkout tanpa login ditolak (401) saat login aktif', orderAnon.status === 401, `status ${orderAnon.status}`);
  } else {
    check('Checkout tamu diizinkan saat login belum aktif', orderAnon.status !== 401, `status ${orderAnon.status}`);
  }

  lines.push('\n[10] Webhook bertanda tangan valid');
  // Pesanan uji untuk webhook (bukan transaksi nyata; provider_ref palsu).
  const inserted = run(
    `INSERT INTO orders (invoice, customer_name, whatsapp, subtotal, total, cost_total, profit,
       payment_method, payment_status, order_status)
     VALUES (?, 'Uji Webhook', '6281234567891', 1000, 1000, 500, 500, 'kipay', 'unpaid', 'pending_payment')`,
    [invoice]
  );
  orderId = Number(inserted.lastInsertRowid);
  run(
    `INSERT INTO payments (order_id, method, provider, provider_ref, amount, status)
     VALUES (?, 'kipay', 'kipay', ?, 1000, 'pending')`,
    [orderId, trxRef]
  );

  const raw = JSON.stringify({ event: 'payment.success', transaction: { trx_id: trxRef } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const deliveryId = `delivery-${suffix}`;
  const signature = signWebhook(raw, timestamp, deliveryId);

  const wrongSig = await req('/api/webhooks/kipay', {
    method: 'POST',
    body: JSON.parse(raw),
    headers: {
      'X-Webhook-Timestamp': timestamp,
      'X-Webhook-Delivery': deliveryId,
      'X-Webhook-Signature': 'sha256=palsu'
    }
  });
  check('Signature salah ditolak (401)', wrongSig.status === 401, `status ${wrongSig.status}`);

  const okHook = await req('/api/webhooks/kipay', {
    method: 'POST',
    body: JSON.parse(raw),
    headers: {
      'X-Webhook-Timestamp': timestamp,
      'X-Webhook-Delivery': deliveryId,
      'X-Webhook-Signature': signature
    }
  });
  check('Signature valid diterima (200)', okHook.status === 200, `status ${okHook.status}`);
  check('Status pesanan tidak naik dari payload webhook saja', okHook.data?.status !== 'completed');

  const dupHook = await req('/api/webhooks/kipay', {
    method: 'POST',
    body: JSON.parse(raw),
    headers: {
      'X-Webhook-Timestamp': timestamp,
      'X-Webhook-Delivery': deliveryId,
      'X-Webhook-Signature': signature
    }
  });
  check('Webhook duplikat dikenali (idempotent)', dupHook.status === 200 && dupHook.data?.duplicate === true);

  const events = db
    .prepare('SELECT COUNT(*) AS c FROM webhook_events WHERE event_id = ?')
    .get(deliveryId)?.c;
  check('Event webhook hanya tersimpan satu baris', events === 1, `${events} baris`);

  const oldTimestamp = String(Math.floor(Date.now() / 1000) - 3600);
  const stale = await req('/api/webhooks/kipay', {
    method: 'POST',
    body: JSON.parse(raw),
    headers: {
      'X-Webhook-Timestamp': oldTimestamp,
      'X-Webhook-Delivery': `delivery-old-${suffix}`,
      'X-Webhook-Signature': signWebhook(raw, oldTimestamp, `delivery-old-${suffix}`)
    }
  });
  check('Webhook kedaluwarsa (replay lama) ditolak (401)', stale.status === 401, `status ${stale.status}`);
} finally {
  if (orderId) {
    run('DELETE FROM order_items WHERE order_id = ?', [orderId]);
    run('DELETE FROM payments WHERE order_id = ?', [orderId]);
    run('DELETE FROM orders WHERE id = ?', [orderId]);
  }
  run('DELETE FROM webhook_events WHERE event_id LIKE ?', [`%${suffix}%`]);
  db.close();
}

console.log(lines.join('\n'));
console.log(`\nRingkasan integrasi: ${pass} lolos, ${fail} gagal.`);
process.exit(fail === 0 ? 0 : 1);
