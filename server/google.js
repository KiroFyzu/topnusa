/**
 * Google OAuth 2.0 / OpenID Connect untuk TopNusa Market.
 *
 * Alur yang dipakai adalah Authorization Code flow di sisi server:
 *   1. Browser diarahkan ke accounts.google.com dengan state + nonce acak.
 *   2. Google mengembalikan ?code=... ke GOOGLE_CALLBACK_URL.
 *   3. Server menukar code + client secret ke endpoint token Google.
 *   4. ID token yang diterima diverifikasi (signature JWKS, issuer, audience,
 *      exp, iat, nonce) sebelum dipakai membuat sesi.
 *
 * Tidak ada password Google yang disimpan, dan client secret tidak pernah
 * dikirim ke browser.
 */
import crypto from 'node:crypto';

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const VALID_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

export const OAUTH_SCOPE = 'openid email profile';

/** Client ID Google. Cukup ini untuk login lewat tombol Google Identity Services. */
export function googleClientId() {
  return String(process.env.GOOGLE_CLIENT_ID || '').trim();
}

export function googleConfig() {
  const clientId = googleClientId();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const callbackUrl = String(process.env.GOOGLE_CALLBACK_URL || '').trim();
  const missing = [];
  if (!clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (!callbackUrl) missing.push('GOOGLE_CALLBACK_URL');
  return {
    clientId,
    clientSecret,
    callbackUrl,
    enabled: missing.length === 0,
    missing
  };
}

/** Daftar email admin dari GOOGLE_ADMIN_EMAILS (pisahkan dengan koma). */
export function adminEmails() {
  return new Set(
    String(process.env.GOOGLE_ADMIN_EMAILS || '')
      .split(/[,;\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function isAdminEmail(email) {
  if (!email) return false;
  const list = adminEmails();
  return list.size > 0 && list.has(String(email).trim().toLowerCase());
}

/** URL halaman persetujuan Google. `state` & `nonce` dibuat oleh pemanggil. */
export function buildAuthUrl({ state, nonce, prompt = 'select_account' }) {
  const cfg = googleConfig();
  if (!cfg.enabled) {
    const err = new Error('Login Google belum dikonfigurasi.');
    err.code = 'GOOGLE_NOT_CONFIGURED';
    throw err;
  }
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.callbackUrl,
    response_type: 'code',
    scope: OAUTH_SCOPE,
    state,
    nonce,
    prompt,
    access_type: 'online',
    include_granted_scopes: 'true'
  });
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

/** Tukar authorization code menjadi token (server-to-server, pakai client secret). */
export async function exchangeCode(code) {
  const cfg = googleConfig();
  if (!cfg.enabled) {
    const err = new Error('Login Google belum dikonfigurasi.');
    err.code = 'GOOGLE_NOT_CONFIGURED';
    throw err;
  }
  const body = new URLSearchParams({
    code: String(code),
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.callbackUrl,
    grant_type: 'authorization_code'
  });
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.id_token) {
    const message = data?.error_description || data?.error || `Google menolak penukaran kode (${res.status}).`;
    const err = new Error(message);
    err.code = 'GOOGLE_TOKEN_ERROR';
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ------------------------------ ID token ------------------------------- */

let jwksCache = { keys: [], fetchedAt: 0 };

/** Ambil kunci publik Google (di-cache 1 jam, atau saat kid tidak ditemukan). */
export async function fetchJwks({ force = false } = {}) {
  if (!force && jwksCache.keys.length && Date.now() - jwksCache.fetchedAt < 60 * 60 * 1000) {
    return jwksCache;
  }
  const res = await fetch(JWKS_URL, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Gagal mengambil kunci publik Google (${res.status}).`);
  const data = await res.json().catch(() => null);
  if (!Array.isArray(data?.keys)) throw new Error('Format kunci publik Google tidak dikenali.');
  jwksCache = { keys: data.keys, fetchedAt: Date.now() };
  return jwksCache;
}

function decodeSegment(segment) {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

/**
 * Verifikasi Google ID token.
 * @param {string} idToken
 * @param {{ jwks?: {keys: object[]}, clientId?: string, nonce?: string|null, now?: number }} [opts]
 * @returns {Promise<object>} payload token yang sudah tervalidasi
 */
export async function verifyGoogleIdToken(idToken, opts = {}) {
  if (typeof idToken !== 'string') throw new Error('ID token tidak ada.');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('Format ID token tidak valid.');
  const [headerB64, payloadB64, signatureB64] = parts;

  let header;
  let payload;
  try {
    header = decodeSegment(headerB64);
    payload = decodeSegment(payloadB64);
  } catch {
    throw new Error('ID token tidak dapat dibaca.');
  }
  if (header?.alg !== 'RS256') throw new Error('Algoritma ID token tidak didukung.');

  const jwks = opts.jwks || (await fetchJwks());
  let keys = jwks.keys || [];
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk && !opts.jwks) {
    // Kunci mungkin sudah dirotasi Google: ambil ulang sekali.
    keys = (await fetchJwks({ force: true })).keys;
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('Kunci publik untuk ID token tidak ditemukan.');

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const signed = Buffer.from(`${headerB64}.${payloadB64}`);
  const valid = crypto.verify(
    'RSA-SHA256',
    signed,
    publicKey,
    Buffer.from(signatureB64, 'base64url')
  );
  if (!valid) throw new Error('Signature ID token tidak valid.');

  const clientId = opts.clientId || googleClientId();
  if (!clientId) throw new Error('GOOGLE_CLIENT_ID belum diatur.');
  const now = opts.now ?? Date.now();
  const nowSec = Math.floor(now / 1000);

  if (!VALID_ISSUERS.has(payload.iss)) throw new Error('Issuer ID token tidak dikenali.');
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(clientId)) throw new Error('Audience ID token tidak cocok dengan Client ID.');
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) throw new Error('ID token sudah kedaluwarsa.');
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 120)
    throw new Error('Waktu terbit ID token tidak wajar.');
  if (opts.nonce && payload.nonce !== opts.nonce) throw new Error('Nonce ID token tidak cocok.');
  if (!payload.sub) throw new Error('ID token tidak memuat subject (sub).');
  if (payload.email && payload.email_verified === false)
    throw new Error('Email Google belum terverifikasi.');

  return payload;
}

/** State & nonce acak untuk satu percobaan login. */
export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}
