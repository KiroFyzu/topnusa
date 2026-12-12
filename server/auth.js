import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, generateChatCode } from './db.js';
import { sendOtpEmail } from './resend.js';

/** Email admin yang ditulis di ADMIN_EMAILS (atau GOOGLE_ADMIN_EMAILS untuk kompatibilitas). */
export function envAdminEmails() {
  const raw = process.env.ADMIN_EMAILS || process.env.GOOGLE_ADMIN_EMAILS || '';
  return new Set(
    String(raw)
      .split(/[,;\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Daftar email admin lengkap: dari ADMIN_EMAILS di server ditambah email yang
 * diundang lewat dashboard admin (tabel admin_emails). Dibaca ulang setiap
 * request, jadi undangan langsung berlaku tanpa restart.
 */
export function adminEmails() {
  const list = envAdminEmails();
  try {
    for (const row of all('SELECT email FROM admin_emails')) {
      const email = String(row.email || '').trim().toLowerCase();
      if (email) list.add(email);
    }
  } catch {
    // Tabel belum ada (database sangat lama) — pakai daftar dari env saja.
  }
  return list;
}

/** Admin pertama yang wajib didaftarkan lebih dulu sebelum mengundang admin lain. */
export const PRIMARY_ADMIN_EMAIL = 'topnusast@gmail.com';

export function isAdminEmail(email) {
  if (!email) return false;
  const list = adminEmails();
  return list.size > 0 && list.has(String(email).trim().toLowerCase());
}

const SECRET_FILE = path.join(process.cwd(), 'data', 'session.secret');
function loadSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
  if (fs.existsSync(SECRET_FILE)) return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
  return secret;
}
const SECRET = loadSecret();
const ADMIN_COOKIE = 'tnm_admin';
const USER_COOKIE = 'tnm_session';
const OAUTH_COOKIE = 'tnm_oauth';
const OTP_TTL_MINUTES = 15;
const OTP_MAX_ATTEMPTS = 5;
const MAX_AGE = 12 * 60 * 60 * 1000;
export const USER_SESSION_DAYS = 30;
const USER_MAX_AGE = USER_SESSION_DAYS * 24 * 60 * 60 * 1000;

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

export function hashPassword(plain) {
  return bcrypt.hashSync(plain, 10);
}
export function verifyPassword(plain, hash) {
  try {
    return bcrypt.compareSync(plain, hash);
  } catch {
    return false;
  }
}

/* ------------------------------- cookies ------------------------------- */

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  const part = raw
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`));
  if (!part) return null;
  try {
    return decodeURIComponent(part.slice(name.length + 1));
  } catch {
    return null;
  }
}

const cookieBase = () => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  path: '/'
});

function sign(payload) {
  return crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}

function timingSafeEqualText(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/* ------------------------ sesi admin (password) ------------------------ */

export function createSession(res, user) {
  const payload = b64url(
    JSON.stringify({ id: user.id, u: user.username, role: user.role, exp: Date.now() + MAX_AGE })
  );
  const token = `${payload}.${sign(payload)}`;
  res.cookie(ADMIN_COOKIE, token, { ...cookieBase(), maxAge: MAX_AGE });
  return token;
}

export function destroySession(res) {
  res.clearCookie(ADMIN_COOKIE, { path: '/' });
}

export function readSession(req) {
  const token = readCookie(req, ADMIN_COOKIE);
  if (!token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  if (!timingSafeEqualText(sig, sign(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

/* --------------------------- sesi pelanggan --------------------------- */

export function createUserSession(res, req, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + USER_MAX_AGE).toISOString();
  run(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at, last_seen_at, user_agent, ip)
     VALUES (?, ?, ?, datetime('now'), ?, ?)`,
    [userId, tokenHash, expiresAt, String(req.headers['user-agent'] || '').slice(0, 250), String(req.ip || '')]
  );
  res.cookie(USER_COOKIE, token, { ...cookieBase(), maxAge: USER_MAX_AGE });
  return { token, expiresAt };
}

/** Sesi pelanggan aktif atau null. Sesi kedaluwarsa/akun nonaktif otomatis ditolak. */
export function readUserSession(req) {
  const token = readCookie(req, USER_COOKIE);
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const row = get(
    `SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.name, u.picture, u.role, u.status,
            u.google_sub, u.created_at, u.last_login_at
     FROM user_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [tokenHash]
  );
  if (!row) return null;
  if (!row.expires_at || Date.parse(row.expires_at) < Date.now()) {
    run('DELETE FROM user_sessions WHERE id = ?', [row.session_id]);
    return null;
  }
  if (row.status !== 'active') return null;
  return {
    session_id: row.session_id,
    user_id: row.id,
    email: row.email,
    name: row.name,
    picture: row.picture,
    role: row.role,
    google_sub: row.google_sub,
    created_at: row.created_at,
    last_login_at: row.last_login_at
  };
}

export function destroyUserSession(req, res) {
  const token = readCookie(req, USER_COOKIE);
  if (token) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    run('DELETE FROM user_sessions WHERE token_hash = ?', [tokenHash]);
  }
  res.clearCookie(USER_COOKIE, { path: '/' });
}

/* --------------------------- OTP login (Resend) --------------------------- */

/* ------------------- akun pelanggan (email + password) ------------------ */

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** Cari akun pelanggan berdasarkan email (termasuk hash password). */
export function findUserByEmail(email) {
  const clean = normalizeEmail(email);
  if (!clean) return null;
  return get(
    `SELECT id, email, name, picture, role, status, password_hash, created_at, last_login_at
     FROM users WHERE lower(email) = ?`,
    [clean]
  );
}

/** Buat akun pelanggan baru dengan password (setelah OTP pendaftaran valid). */
export function createUserWithPassword({ email, name, passwordHash }) {
  const clean = normalizeEmail(email);
  const safeName = String(name || '').trim().slice(0, 80) || clean.split('@')[0];
  const inserted = run(
    `INSERT INTO users (google_sub, email, password_hash, name, role, status, last_login_at, last_active_at, chat_code)
     VALUES (NULL, ?, ?, ?, ?, 'active', datetime('now'), datetime('now'), ?)`,
    [clean, passwordHash, safeName, isAdminEmail(clean) ? 'admin' : 'customer', generateChatCode()]
  );
  return findUserByEmail(clean) || { id: Number(inserted.lastInsertRowid) };
}

/** Simpan pendaftaran sementara (password sudah di-hash) sampai OTP diverifikasi. */
export function savePendingRegistration({ email, name, passwordHash }) {
  const clean = normalizeEmail(email);
  run(
    `INSERT INTO pending_registrations (email, name, password_hash, created_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(email) DO UPDATE SET
       name = excluded.name,
       password_hash = excluded.password_hash,
       created_at = datetime('now')`,
    [clean, String(name || '').trim().slice(0, 80), passwordHash]
  );
}

export function getPendingRegistration(email) {
  const clean = normalizeEmail(email);
  if (!clean) return null;
  return get('SELECT email, name, password_hash, created_at FROM pending_registrations WHERE email = ?', [clean]);
}

export function deletePendingRegistration(email) {
  run('DELETE FROM pending_registrations WHERE email = ?', [normalizeEmail(email)]);
}

/** Simpan password baru dan paksa semua sesi lama keluar. */
export function setUserPassword(userId, passwordHash) {
  run('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, userId]);
  run('DELETE FROM user_sessions WHERE user_id = ?', [userId]);
}

/* --------------------------- OTP email --------------------------- */

const OTP_PURPOSES = new Set(['login', 'register', 'reset']);

/**
 * Membuat kode OTP 6 digit, menyimpan hash-nya, dan mengirim lewat Resend.
 * Mengembalikan { ok: true } bila berhasil, melempar Error bila gagal kirim.
 */
export async function createOtp(email, ip, purpose = 'login') {
  const clean = normalizeEmail(email);
  const kind = OTP_PURPOSES.has(purpose) ? purpose : 'login';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    const err = new Error('Format email tidak valid.');
    err.code = 'INVALID_EMAIL';
    throw err;
  }
  // Bersihkan kode kedaluwarsa/terpakai untuk email & tujuan ini saja.
  run(
    "DELETE FROM otp_codes WHERE email = ? AND purpose = ? AND (expires_at < datetime('now') OR used = 1)",
    [clean, kind]
  );

  const code = String(crypto.randomInt(100000, 999999));
  const codeHash = crypto.createHash('sha256').update(code).digest('hex');
  const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000).toISOString();
  run(
    'INSERT INTO otp_codes (email, code_hash, purpose, expires_at, ip) VALUES (?, ?, ?, ?, ?)',
    [clean, codeHash, kind, expiresAt, String(ip || '').slice(0, 100)]
  );

  await sendOtpEmail(clean, code, OTP_TTL_MINUTES, kind);
  return { ok: true };
}

/**
 * Verifikasi kode OTP untuk tujuan tertentu (login/register/reset).
 * Kode langsung ditandai terpakai bila valid. Mengembalikan true/false.
 */
export function consumeOtp(email, code, purpose = 'login') {
  const clean = normalizeEmail(email);
  const kind = OTP_PURPOSES.has(purpose) ? purpose : 'login';
  const inputCode = String(code || '').trim();
  if (!clean || !/^\d{6}$/.test(inputCode)) return false;

  const row = get(
    `SELECT id, code_hash, expires_at, attempts, used FROM otp_codes
     WHERE email = ? AND purpose = ? AND used = 0 ORDER BY id DESC LIMIT 1`,
    [clean, kind]
  );
  if (!row || row.used) return false;
  if (!row.expires_at || Date.parse(row.expires_at) < Date.now()) {
    run('DELETE FROM otp_codes WHERE id = ?', [row.id]);
    return false;
  }
  if (row.attempts >= OTP_MAX_ATTEMPTS) {
    run('UPDATE otp_codes SET used = 1 WHERE id = ?', [row.id]);
    return false;
  }

  const inputHash = crypto.createHash('sha256').update(inputCode).digest('hex');
  const expected = Buffer.from(String(row.code_hash), 'hex');
  const actual = Buffer.from(inputHash, 'hex');
  const ok = expected.length === actual.length && crypto.timingSafeEqual(actual, expected);

  run('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?', [row.id]);
  if (!ok) return false;

  run('UPDATE otp_codes SET used = 1 WHERE id = ?', [row.id]);
  return true;
}

/* ------------------------- admin (password cadangan) --------------------- */

/**
 * Admin terverifikasi dari backend. Role dari database hanya dihormati bila
 * emailnya juga ada di whitelist GOOGLE_ADMIN_EMAILS — frontend tidak bisa
 * menaikkan role sendiri.
 */
export function getAdmin(req) {
  const user = readUserSession(req);
  if (user && user.role === 'admin' && isAdminEmail(user.email)) {
    return {
      id: user.user_id,
      username: user.email,
      name: user.name || user.email,
      email: user.email,
      role: 'admin',
      source: 'google'
    };
  }
  const legacy = readSession(req);
  if (legacy) {
    return {
      id: legacy.id,
      username: legacy.u,
      name: legacy.u,
      role: legacy.role,
      source: 'password'
    };
  }
  return null;
}

export function requireAdmin(req, res, next) {
  const admin = getAdmin(req);
  if (!admin) return res.status(401).json({ error: 'Silakan login sebagai admin.' });
  req.admin = admin;
  next();
}

export function requireUser(req, res, next) {
  const user = readUserSession(req);
  if (!user) return res.status(401).json({ error: 'Silakan masuk terlebih dahulu untuk melanjutkan.' });
  req.user = user;
  next();
}

/* --------------------------- state OAuth ------------------------------ */

export function setOAuthCookie(res, data) {
  const payload = b64url(JSON.stringify({ ...data, exp: Date.now() + 10 * 60 * 1000 }));
  res.cookie(OAUTH_COOKIE, `${payload}.${sign(payload)}`, { ...cookieBase(), maxAge: 10 * 60 * 1000 });
}

export function readOAuthCookie(req) {
  const token = readCookie(req, OAUTH_COOKIE);
  if (!token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig || !timingSafeEqualText(sig, sign(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function clearOAuthCookie(res) {
  res.clearCookie(OAUTH_COOKIE, { path: '/' });
}
