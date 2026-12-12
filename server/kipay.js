/**
 * Integrasi KiPay Payment Gateway (https://kipay.dev/docs).
 *
 * Dua skema didukung, keduanya memakai project, saldo, webhook, dan mode
 * sandbox/production yang sama di dashboard KiPay:
 *
 * 1. SNAP API (disarankan, credential tidak pernah muncul di URL)
 *    Base URL : https://api.kipay.biz.id/snap/v1.0
 *    POST /access-token/b2b          -> access token B2B (15 menit)
 *    POST /qr/qr-mpm-generate        -> buat transaksi + qrContent QRIS
 *    POST /qr/qr-mpm-query           -> cek status transaksi
 *    Header  : Authorization, X-TIMESTAMP, X-PARTNER-ID, X-EXTERNAL-ID, X-SIGNATURE
 *    Signature: Base64(HMAC-SHA512(clientSecret, stringToSign))
 *
 * 2. Direct API (skema lama, tetap didukung)
 *    POST /api/pay/{apiKey}/transactions
 *    GET  /api/pay/{apiKey}/transactions/{trxId}
 *    GET  /api/pay/{apiKey}/transactions/{trxId}/qr.png
 *
 * Kredensial hanya dibaca di server dan tidak pernah dikirim ke browser.
 * Jika belum ada kredensial, metode KiPay ditandai nonaktif (tidak disimulasikan).
 */
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { getSetting } from './db.js';

const SNAP_PREFIX = '/snap/v1.0';
const TOKEN_PATH = `${SNAP_PREFIX}/access-token/b2b`;
const QR_GENERATE_PATH = `${SNAP_PREFIX}/qr/qr-mpm-generate`;
const QR_QUERY_PATH = `${SNAP_PREFIX}/qr/qr-mpm-query`;

/**
 * Kredensial dibaca dari database (diatur admin di menu Pengaturan), dengan
 * environment sebagai cadangan untuk instalasi baru. Nilai tidak pernah
 * dikirim ke browser.
 */
function setting(key, fallback = '') {
  try {
    const value = getSetting(key);
    return value != null && value !== '' ? value : fallback;
  } catch {
    return fallback;
  }
}

export function kipayConfig() {
  const apiKey = setting('kipay_api_key', process.env.KIPAY_API_KEY || '');
  const clientKey = setting('kipay_snap_client_key', process.env.KIPAY_SNAP_CLIENT_KEY || '');
  const clientSecret = setting('kipay_snap_client_secret', process.env.KIPAY_SNAP_CLIENT_SECRET || '');
  const baseUrl = setting('kipay_base_url', process.env.KIPAY_BASE_URL || 'https://api.kipay.biz.id').replace(
    /\/+$/,
    ''
  );
  const webhookSecret = setting('kipay_webhook_secret', process.env.KIPAY_WEBHOOK_SECRET || '');
  const snapReady = Boolean(clientKey && clientSecret);
  return {
    apiKey,
    clientKey,
    clientSecret,
    baseUrl,
    webhookSecret,
    mode: snapReady ? 'snap' : apiKey ? 'direct' : null,
    enabled: snapReady || Boolean(apiKey)
  };
}

function notConfigured() {
  const err = new Error('KiPay belum dikonfigurasi oleh admin.');
  err.code = 'KIPAY_NOT_CONFIGURED';
  return err;
}

function providerError(message, status) {
  const err = new Error(message);
  err.code = 'KIPAY_ERROR';
  err.status = status;
  return err;
}

async function readJson(res) {
  const text = await res.text().catch(() => '');
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return null;
  }
}

function legacyEndpoint(cfg, suffix) {
  return `${cfg.baseUrl}/api/pay/${encodeURIComponent(cfg.apiKey)}${suffix}`;
}

async function readLegacyError(res) {
  const data = await readJson(res);
  const message =
    data?.message ||
    data?.error?.message ||
    data?.error ||
    (typeof data === 'string' ? data : '') ||
    `KiPay menolak permintaan (${res.status}).`;
  return providerError(typeof message === 'string' ? message : `KiPay error (${res.status})`, res.status);
}

/* ----------------------------- SNAP helpers ----------------------------- */

// ISO-8601 tanpa milidetik, UTC ("Z") — format yang dipakai contoh resmi KiPay.
function snapTimestamp() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function signSnap(secret, data) {
  return crypto.createHmac('sha512', secret).update(data).digest('base64');
}

let tokenCache = { key: null, token: null, expiresAt: 0 };

async function getAccessToken(cfg) {
  const cacheKey = `${cfg.baseUrl}|${cfg.clientKey}|${cfg.clientSecret}`;
  if (tokenCache.key === cacheKey && tokenCache.token && Date.now() < tokenCache.expiresAt) {
    return tokenCache.token;
  }
  const ts = snapTimestamp();
  const res = await fetch(`${cfg.baseUrl}${TOKEN_PATH}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-TIMESTAMP': ts,
      'X-CLIENT-KEY': cfg.clientKey,
      'X-SIGNATURE': signSnap(cfg.clientSecret, `${cfg.clientKey}|${ts}`)
    },
    body: JSON.stringify({ grantType: 'client_credentials' })
  });
  const data = await readJson(res);
  if (!res.ok || data?.responseCode !== '2007300' || !data?.accessToken) {
    const err = providerError(
      data?.responseMessage || `KiPay menolak access token (${res.status}).`,
      res.status
    );
    err.snapCode = data?.responseCode || null;
    throw err;
  }
  const ttl = Math.max(30, Number(data.expiresIn || 900) - 30);
  tokenCache = { key: cacheKey, token: data.accessToken, expiresAt: Date.now() + ttl * 1000 };
  return data.accessToken;
}

async function snapRequest(cfg, path, payload) {
  const token = await getAccessToken(cfg);
  const ts = snapTimestamp();
  // JSON.stringify menghasilkan body minified — hash harus dihitung dari versi ini.
  const body = JSON.stringify(payload);
  const bodyHash = crypto.createHash('sha256').update(body).digest('hex');
  const stringToSign = `POST:${path}:${token}:${bodyHash}:${ts}`;
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-TIMESTAMP': ts,
      'X-PARTNER-ID': cfg.clientKey,
      'X-EXTERNAL-ID': crypto.randomUUID(),
      'X-SIGNATURE': signSnap(cfg.clientSecret, stringToSign)
    },
    body
  });
  const data = await readJson(res);
  if (!res.ok || !data || !String(data.responseCode || '').startsWith('2')) {
    const err = providerError(
      data?.responseMessage || `KiPay menolak permintaan (${res.status}).`,
      res.status
    );
    err.snapCode = data?.responseCode || null;
    throw err;
  }
  return data;
}

function snapStatus(data) {
  const code = String(data?.latestTransactionStatus ?? '');
  if (code === '00') return 'paid';
  if (code === '03' || code === '01' || code === '02' || code === '') {
    // Generate belum punya latestTransactionStatus: transaksi baru = pending.
    return 'pending';
  }
  if (code === '05' || code === '06') return 'cancelled';
  if (code === '04') return 'refunded';
  return 'pending';
}

// Jam server KiPay berjalan di WIT (UTC+9), 2 jam di depan WIB. Semua waktu
// tanpa penanda zona dari API mereka (mis. expires_at) harus dibaca sebagai WIT.
const KIPAY_OFFSET = '+09:00';

function parseKipayLocal(expiresAt) {
  if (!expiresAt) return null;
  let value = String(expiresAt).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(value)) {
    value = `${value.replace(' ', 'T')}${KIPAY_OFFSET}`;
  }
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? ts : null;
}

/** Waktu lokal KiPay (WIT) tanpa zona → teks WIB tanpa zona, mis. "2026-12-02 19:37:26". */
export function kipayTimeToWib(value) {
  const ts = parseKipayLocal(value);
  if (ts === null) return value ?? null;
  return new Date(ts + 7 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function isPastExpiry(expiresAt) {
  const ts = parseKipayLocal(expiresAt);
  return ts !== null && ts < Date.now();
}

function normalizeSnap(data) {
  const info = data?.additionalInfo || {};
  const amount = Number(data?.amount?.value ?? 0);
  const requested = Number(info?.requestedAmount?.value ?? amount ?? 0);
  const status = snapStatus(data);
  return {
    trx_id: data.referenceNo || null,
    mode: info.mode || null,
    status: status === 'pending' && isPastExpiry(info.expiresAt) ? 'expired' : status,
    requested_amount: Math.round(requested),
    unique_code: info.uniqueCode ?? null,
    amount: amount ? Math.round(amount) : Math.round(requested),
    fee_amount: Number(info?.feeAmount?.value || 0) || null,
    // "merchant" = biaya layanan ditanggung toko (tidak menambah tagihan pembeli),
    // "customer" = biaya ditambahkan ke nominal yang dibayar pembeli.
    fee_bearer: data?.fee_bearer ?? info?.feeBearer ?? null,
    expires_at: info.expiresAt ?? null,
    qr_payload: data.qrContent ?? null,
    cancel_token: data.cancel_token ?? null
  };
}

function snapValidity(minutes = 30) {
  // KiPay menerima ISO-8601 dengan zona waktu; pakai WIB (+07:00).
  const d = new Date(Date.now() + minutes * 60 * 1000 + 7 * 60 * 60 * 1000);
  return `${d.toISOString().replace(/\.\d{3}Z$/, '')}+07:00`;
}

/* ------------------------------ operasi API ----------------------------- */

/** Buat transaksi QRIS. `amount` = harga jual; KiPay menambahkan kode unik. */
export async function createTransaction({ amount, note, partnerReferenceNo }) {
  const cfg = kipayConfig();
  if (!cfg.enabled) throw notConfigured();

  if (cfg.mode === 'snap') {
    const reference = String(partnerReferenceNo || note || '').slice(0, 64);
    const payload = {
      partnerReferenceNo: reference,
      amount: { value: `${Math.round(Number(amount))}.00`, currency: 'IDR' },
      validityPeriod: snapValidity(30)
    };
    if (note) payload.additionalInfo = { note: String(note).slice(0, 160) };
    try {
      const trx = await snapRequest(cfg, QR_GENERATE_PATH, payload);
      return normalizeSnap(trx);
    } catch (err) {
      // 4094701 = partnerReferenceNo sudah dipakai: baca transaksi yang ada,
      // jangan buat tagihan kedua.
      if (err.snapCode === '4094701') {
        const trx = await snapRequest(cfg, QR_QUERY_PATH, {
          originalPartnerReferenceNo: reference,
          serviceCode: '47'
        });
        return normalizeSnap(trx);
      }
      throw err;
    }
  }

  const res = await fetch(legacyEndpoint(cfg, '/transactions'), {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: Math.round(Number(amount)), note: note || undefined })
  });
  if (!res.ok) throw await readLegacyError(res);
  const data = await res.json();
  return {
    trx_id: data.trx_id,
    mode: data.mode ?? null,
    status: data.status ?? 'pending',
    requested_amount: data.requested_amount ?? Math.round(Number(amount)),
    unique_code: data.unique_code ?? null,
    amount: data.amount ?? Math.round(Number(amount)),
    fee_amount: data.fee_amount ?? null,
    fee_bearer: data.fee_bearer ?? null,
    expires_at: data.expires_at ?? null,
    qr_payload: data.qr_payload ?? null,
    cancel_token: data.cancel_token ?? null
  };
}

/** Baca status transaksi — sumber kebenaran sebelum order dipenuhi. */
export async function getTransaction(trxId) {
  const cfg = kipayConfig();
  if (!cfg.enabled) throw notConfigured();

  if (cfg.mode === 'snap') {
    const trx = await snapRequest(cfg, QR_QUERY_PATH, {
      originalReferenceNo: String(trxId),
      serviceCode: '47'
    });
    const normalized = normalizeSnap(trx);
    return {
      ...normalized,
      trx_id: normalized.trx_id || String(trxId),
      status: normalized.status
    };
  }

  const res = await fetch(legacyEndpoint(cfg, `/transactions/${encodeURIComponent(trxId)}`), {
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) throw await readLegacyError(res);
  const data = await res.json();
  return { ...data, status: data.status ?? 'pending', amount: Number(data.amount ?? 0) };
}

/** Batalkan transaksi KiPay yang masih pending (Direct only). */
export async function cancelTransaction(trxId, cancelToken) {
  const cfg = kipayConfig();
  if (!cfg.enabled) throw notConfigured();
  if (cfg.mode !== 'direct') {
    const err = providerError('Pembatalan transaksi KiPay hanya didukung pada skema Direct.');
    err.code = 'KIPAY_CANCEL_UNSUPPORTED';
    throw err;
  }
  if (!cancelToken) {
    const err = providerError('Token pembatalan KiPay tidak tersedia.');
    err.code = 'KIPAY_CANCEL_TOKEN_MISSING';
    throw err;
  }
  const res = await fetch(legacyEndpoint(cfg, `/transactions/${encodeURIComponent(trxId)}/cancel`), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${cancelToken}`
    }
  });
  if (!res.ok) throw await readLegacyError(res);
  const data = await res.json();
  return { ...data, status: data.status ?? 'cancelled', amount: Number(data.amount ?? 0) };
}

/** Ambil gambar QR dari API Direct (SNAP tidak menyediakan URL gambar QR). */
export async function getQrPng(trxId) {
  const cfg = kipayConfig();
  if (!cfg.enabled) throw notConfigured();
  if (cfg.mode === 'snap') {
    const err = providerError('SNAP tidak menyediakan endpoint gambar QR.');
    err.code = 'KIPAY_NO_QR_IMAGE';
    throw err;
  }
  const res = await fetch(legacyEndpoint(cfg, `/transactions/${encodeURIComponent(trxId)}/qr.png`), {
    headers: { Accept: 'image/png' }
  });
  if (!res.ok) throw await readLegacyError(res);
  return Buffer.from(await res.arrayBuffer());
}

/** Render qrContent (string QRIS) menjadi PNG — dipakai skema SNAP. */
export async function renderQrPng(content) {
  if (!content) throw providerError('String QRIS tidak tersedia.');
  return QRCode.toBuffer(String(content), {
    type: 'png',
    width: 640,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#0f172aff', light: '#ffffffff' }
  });
}

/**
 * Verifikasi signature webhook (sama untuk Direct dan SNAP).
 * HMAC-SHA256(secret, `${timestamp}.${deliveryId}.${rawBody}`) => "sha256=<hex>"
 */
export function verifyWebhookSignature({ rawBody, timestamp, deliveryId, signature }) {
  const cfg = kipayConfig();
  if (!cfg.webhookSecret) return { ok: false, reason: 'webhook_secret_not_configured' };
  if (!timestamp || !deliveryId || !signature) return { ok: false, reason: 'missing_headers' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'bad_timestamp' };
  const tsMs = ts > 1e12 ? ts : ts * 1000;
  if (Math.abs(Date.now() - tsMs) > 5 * 60 * 1000) return { ok: false, reason: 'stale_timestamp' };
  const expected = `sha256=${crypto
    .createHmac('sha256', cfg.webhookSecret)
    .update(`${timestamp}.${deliveryId}.${rawBody}`)
    .digest('hex')}`;
  const a = Buffer.from(String(signature));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return { ok: false, reason: 'signature_mismatch' };
  return { ok: crypto.timingSafeEqual(a, b), reason: 'signature_mismatch' };
}
