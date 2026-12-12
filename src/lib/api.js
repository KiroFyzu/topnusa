export async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Permintaan gagal (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const rupiah = (n) =>
  n == null ? '—' : `Rp${Number(n).toLocaleString('id-ID')}`;

// Semua jam di toko ini ditampilkan dalam WIB (Asia/Jakarta), apa pun zona
// waktu perangkat yang membuka. Database menyimpan UTC, sedangkan jam dari
// KiPay (mis. masa berlaku QR) dikirim sebagai waktu lokal WIB tanpa penanda.
export const TIMEZONE = 'Asia/Jakarta';

function parseDate(value, naiveAs = 'utc') {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value).trim();
  // Epoch detik/milidetik.
  if (/^\d{9,13}$/.test(s)) {
    const n = Number(s);
    return new Date(s.length <= 10 ? n * 1000 : n);
  }
  // "2026-12-02 10:44:16" (tanpa zona waktu).
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(s)) {
    return new Date(`${s.replace(' ', 'T')}${naiveAs === 'wib' ? '+07:00' : 'Z'}`);
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatWib(d) {
  const text = d.toLocaleString('id-ID', {
    timeZone: TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
  return `${text} WIB`;
}

/** Jam dari database (UTC) → teks WIB. */
export const dateID = (value) => {
  const d = parseDate(value, 'utc');
  if (!d) return value ? String(value) : '—';
  return formatWib(d);
};

/** Tanggal saja (mis. hasil GROUP BY harian) → teks WIB. */
export const dateOnlyID = (value) => {
  if (!value) return '—';
  const d = parseDate(value, 'utc');
  if (!d) return String(value);
  return d.toLocaleDateString('id-ID', { timeZone: TIMEZONE, day: '2-digit', month: 'short', year: 'numeric' });
};

/** Jam yang sudah dalam WIB tanpa penanda (mis. expires_at dari KiPay). */
export const dateIDWib = (value) => {
  const d = parseDate(value, 'wib');
  if (!d) return value ? String(value) : '—';
  return formatWib(d);
};

// Cara pengiriman akun per paket.
export const LOGIN_LABEL = {
  email: 'Via Gmail',
  link: 'Via link',
  invite: 'Via undangan'
};

export const LOGIN_HINT = {
  email: 'Email + password dikirim otomatis setelah pembayaran lunas.',
  link: 'Link akses dikirim otomatis setelah pembayaran lunas.',
  invite: 'Kamu isi email tujuan, admin mengirim undangan lewat chat setelah pembayaran lunas.'
};

export const loginLabel = (type) => LOGIN_LABEL[type] || LOGIN_LABEL.email;

// Deteksi operator seluler dari prefix nomor HP Indonesia.
const OPERATOR_PREFIX = [
  { name: 'Telkomsel', slug: 'telkomsel', prefixes: ['0811', '0812', '0813', '0821', '0822', '0823', '0851', '0852', '0853'] },
  { name: 'Indosat', slug: 'indosat', prefixes: ['0814', '0815', '0816', '0855', '0856', '0857', '0858'] },
  { name: 'XL', slug: 'xl', prefixes: ['0817', '0818', '0819', '0859', '0877', '0878'] },
  { name: 'Axis', slug: 'axis', prefixes: ['0831', '0832', '0833', '0838'] },
  { name: 'Tri', slug: 'tri', prefixes: ['0895', '0896', '0897', '0898', '0899'] },
  { name: 'Smartfren', slug: 'smartfren', prefixes: ['0881', '0882', '0883', '0884', '0885', '0886', '0887', '0888', '0889'] }
];

export function detectOperator(input) {
  let digits = String(input || '').replace(/[^0-9]/g, '');
  if (!digits) return null;
  if (digits.startsWith('62')) digits = '0' + digits.slice(2);
  if (digits.startsWith('8')) digits = '0' + digits;
  if (!digits.startsWith('08') || digits.length < 4) return null;
  const prefix = digits.slice(0, 4);
  for (const op of OPERATOR_PREFIX) {
    if (op.prefixes.includes(prefix)) return op;
  }
  return null;
}

export const STATUS_LABEL = {
  pending_payment: 'Menunggu Pembayaran',
  paid: 'Pembayaran Berhasil',
  processing: 'Sedang Diproses',
  completed: 'Berhasil',
  failed: 'Gagal',
  cancelled: 'Dibatalkan'
};

export const STATUS_TONE = {
  pending_payment: 'warn',
  paid: 'info',
  processing: 'info',
  completed: 'success',
  failed: 'danger',
  cancelled: 'muted'
};

/* --------------------- token akses pesanan (tanpa login) --------------- */

const ORDER_TOKEN_KEY = 'tnm.orderTokens';

function readOrderTokens() {
  try {
    const raw = globalThis.localStorage?.getItem(ORDER_TOKEN_KEY);
    const map = raw ? JSON.parse(raw) : {};
    return map && typeof map === 'object' ? map : {};
  } catch {
    return {};
  }
}

/** Simpan token akses pesanan supaya halaman pesanan tetap bisa dibuka. */
export function saveOrderToken(invoice, token) {
  if (!invoice || !token) return;
  try {
    const map = readOrderTokens();
    map[String(invoice).toUpperCase()] = String(token);
    globalThis.localStorage?.setItem(ORDER_TOKEN_KEY, JSON.stringify(map));
  } catch {
    /* localStorage bisa diblokir; sesi login tetap menjadi jalur utama */
  }
}

export function getOrderToken(invoice) {
  if (!invoice) return null;
  return readOrderTokens()[String(invoice).toUpperCase()] || null;
}

/** Daftar invoice yang tokennya tersimpan di perangkat ini. */
export function savedOrderInvoices() {
  return Object.keys(readOrderTokens());
}

/** Tambahkan token akses ke URL pesanan/pembayaran bila tersedia. */
export function orderUrl(path, invoice) {
  const token = getOrderToken(invoice);
  if (!token) return path;
  return `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

export function waLink(number, text) {
  if (!number) return null;
  const clean = String(number).replace(/[^\d]/g, '');
  return `https://wa.me/${clean}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}
