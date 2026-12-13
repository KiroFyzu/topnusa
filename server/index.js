import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { all, get, run, db, getSetting, logActivity, setSetting, generateChatCode } from './db.js';
import { seed } from './seed.js';
import { computePrice, priceVariant } from './pricing.js';
import {
  adminEmails,
  clearOAuthCookie,
  consumeOtp,
  createOtp,
  createSession,
  createUserSession,
  createUserWithPassword,
  deletePendingRegistration,
  destroySession,
  envAdminEmails,
  destroyUserSession,
  findUserByEmail,
  getAdmin,
  getPendingRegistration,
  hashPassword,
  isAdminEmail,
  PRIMARY_ADMIN_EMAIL,
  readOAuthCookie,
  readSession,
  readUserSession,
  requireAdmin,
  requireUser,
  savePendingRegistration,
  setOAuthCookie,
  setUserPassword,
  verifyPassword
} from './auth.js';
import { resendConfig, sendOrderAccountsEmail } from './resend.js';
import {
  buildAuthUrl,
  exchangeCode,
  googleClientId,
  googleConfig,
  randomToken,
  verifyGoogleIdToken
} from './google.js';
import { rateLimit } from './ratelimit.js';
import { AI_PACKAGE_PRICE, availableModels } from './ai-models.js';
import { makeInvoice } from './invoice.js';
import {
  createTransaction,
  getTransaction,
  kipayConfig,
  kipayTimeToWib,
  cancelTransaction,
  renderQrPng,
  verifyWebhookSignature
} from './kipay.js';
import {
  melostoreConfig,
  maskSecret as maskMeloSecret,
  getProfile as meloGetProfile,
  getBalance as meloGetBalance,
  fetchCatalogue as meloFetchCatalogue,
  createTransaction as meloCreateTransaction,
  getTransaction as meloGetTransaction,
  verifyWebhookSignature as verifyMeloSignature,
  fetchCheckGames as meloFetchCheckGames,
  checkNickname as meloCheckNickname
} from './melostore.js';

seed();

const app = express();
app.set('trust proxy', 1);
app.use(
  express.json({
    limit: '4mb',
    verify: (req, res, buf) => {
      // Raw body dibutuhkan untuk verifikasi signature webhook KiPay.
      req.rawBody = buf;
    }
  })
);
app.use(express.urlencoded({ extended: false }));

const PORT = Number(process.env.PORT || 3001);
const ADMIN_WA = process.env.ADMIN_WHATSAPP || '';
const STORE = {
  bank: process.env.BANK_NAME || '',
  account: process.env.BANK_ACCOUNT || '',
  holder: process.env.BANK_HOLDER || '',
  qris: process.env.QRIS_IMAGE_URL || ''
};
const KIPAY = kipayConfig();

// Pembatas percobaan untuk endpoint sensitif (login & pembuatan pesanan).
const loginLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  message: 'Terlalu banyak percobaan login. Tunggu beberapa menit lalu coba lagi.'
});
const orderLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  message: 'Terlalu banyak pesanan dibuat dari jaringan ini. Coba lagi nanti.'
});
const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  message: 'Terlalu banyak webhook masuk.'
});
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  message: 'Terlalu banyak pesan. Tunggu sebentar lalu coba lagi.'
});
const PAYMENT_METHODS = [
  {
    id: 'kipay',
    label: 'QRIS via KiPay',
    note: 'Bayar QRIS — status pembayaran terverifikasi otomatis.',
    enabled: KIPAY.enabled
  },
  {
    id: 'qris',
    label: 'QRIS manual',
    note: 'Scan QR toko, konfirmasi bukti ke admin.',
    enabled: !KIPAY.enabled
  },
  {
    id: 'saldo',
    label: 'Saldo akun',
    note: 'Bayar langsung dari saldo akunmu. Top up saldo di halaman profil.',
    enabled: true
  }
];

/* --------------------------- sistem saldo (wallet) --------------------------- */

function walletBalance(userId) {
  const row = get('SELECT balance FROM wallets WHERE user_id = ?', [Number(userId)]);
  return row ? Number(row.balance) : 0;
}

function ensureWallet(userId) {
  const existing = get('SELECT user_id FROM wallets WHERE user_id = ?', [Number(userId)]);
  if (!existing) run('INSERT INTO wallets (user_id, balance) VALUES (?, 0)', [Number(userId)]);
}

function creditWallet(userId, amount, opts = {}) {
  const amt = Math.round(Number(amount));
  if (!Number.isInteger(amt) || amt <= 0) throw new Error('Nominal kredit tidak valid.');
  const uid = Number(userId);
  db.exec('BEGIN IMMEDIATE');
  try {
    ensureWallet(uid);
    if (opts.idempotencyKey) {
      const seen = get('SELECT id FROM wallet_ledger WHERE idempotency_key = ?', [opts.idempotencyKey]);
      if (seen) {
        db.exec('COMMIT');
        return walletBalance(uid);
      }
    }
    const cur = get('SELECT balance FROM wallets WHERE user_id = ?', [uid]);
    const newBal = Number(cur.balance) + amt;
    run('UPDATE wallets SET balance = ?, updated_at = datetime(\'now\') WHERE user_id = ?', [newBal, uid]);
    run(
      `INSERT INTO wallet_ledger (user_id, amount, balance_after, direction, reason, ref_type, ref_id, actor, idempotency_key)
       VALUES (?, ?, ?, 'credit', ?, ?, ?, ?, ?)`,
      [uid, amt, newBal, opts.reason || null, opts.refType || null, opts.refId != null ? String(opts.refId) : null, opts.actor || 'system', opts.idempotencyKey || null]
    );
    db.exec('COMMIT');
    return newBal;
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* already rolled back */
    }
    throw e;
  }
}

function debitWallet(userId, amount, opts = {}) {
  const amt = Math.round(Number(amount));
  if (!Number.isInteger(amt) || amt <= 0) throw new Error('Nominal debit tidak valid.');
  const uid = Number(userId);
  db.exec('BEGIN IMMEDIATE');
  try {
    ensureWallet(uid);
    const res = run(
      'UPDATE wallets SET balance = balance - ?, updated_at = datetime(\'now\') WHERE user_id = ? AND balance >= ?',
      [amt, uid, amt]
    );
    if (!res.changes) {
      db.exec('ROLLBACK');
      const err = new Error('Saldo tidak cukup.');
      err.code = 'INSUFFICIENT_BALANCE';
      throw err;
    }
    const cur = get('SELECT balance FROM wallets WHERE user_id = ?', [uid]);
    const newBal = Number(cur.balance);
    run(
      `INSERT INTO wallet_ledger (user_id, amount, balance_after, direction, reason, ref_type, ref_id, actor, idempotency_key)
       VALUES (?, ?, ?, 'debit', ?, ?, ?, ?, ?)`,
      [uid, -amt, newBal, opts.reason || null, opts.refType || null, opts.refId != null ? String(opts.refId) : null, opts.actor || 'system', opts.idempotencyKey || null]
    );
    db.exec('COMMIT');
    return newBal;
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* already rolled back */
    }
    throw e;
  }
}

/* ------------------------------- helpers ------------------------------- */

function normPhone(input) {
  if (typeof input !== 'string') return null;
  let p = input.replace(/[^\d+]/g, '');
  if (p.startsWith('+62')) p = p.slice(1);
  if (p.startsWith('0')) p = `62${p.slice(1)}`;
  if (p.startsWith('8')) p = `62${p}`;
  if (!/^62\d{8,14}$/.test(p)) return null;
  return p;
}

function stockStatus(stock) {
  if (stock <= 0) return 'habis';
  if (stock <= 5) return 'terbatas';
  return 'tersedia';
}

function publicVariant(v) {
  return {
    id: v.id,
    name: v.name,
    plan_group: v.plan_group || null,
    duration: v.duration || null,
    price: v.price,
    stock: v.stock,
    stock_status: stockStatus(v.stock),
    login_type: v.login_type || 'email',
    is_active: v.is_active,
    // Paket yang dipenuhi supplier Melostore: checkout meminta ID tujuan.
    melostore: Boolean(v.melostore_sku),
    target_label: v.melostore_target_label || null,
    zone_label: v.melostore_zone_label || null,
    // Paket Alight Motion dibuat otomatis via AM API.
    am_auto: Boolean(v.am_auto)
  };
}

function getRules() {
  return all('SELECT * FROM pricing_rules ORDER BY min_cost ASC');
}

function productRows({ category, q, sort, min, max } = {}) {
  const rules = getRules();
  const rows = all(
    `SELECT p.*, c.slug AS category_slug, c.name AS category_name, c.color AS category_color, c.icon AS category_icon
     FROM products p JOIN categories c ON c.id = p.category_id
     WHERE p.is_active = 1 AND c.is_active = 1
     ORDER BY p.is_popular DESC, p.name ASC`
  );
  const result = rows.map((p) => {
    const variants = all(
      'SELECT * FROM product_variants WHERE product_id = ? AND is_active = 1 ORDER BY sort_order ASC, id ASC',
      [p.id]
    ).map((v) => priceVariant(v, rules)).map(publicVariant);
    const prices = variants.map((v) => v.price).filter((n) => n != null);
    return {
      id: p.id,
      slug: p.slug,
      name: p.name,
      description: p.description,
      highlights: safeJson(p.highlights),
      logo_url: p.logo_url || null,
      is_popular: p.is_popular,
      created_at: p.created_at,
      category: {
        slug: p.category_slug,
        name: p.category_name,
        color: p.category_color,
        icon: p.category_icon
      },
      variants,
      // Dipakai halaman produk untuk fitur "Cek nama akun".
      game_code: p.melostore_game_code || null,
      zone_required: Boolean(p.melostore_zone_required),
      region_note: p.region_note || null,
      operator: p.operator || null,
      min_price: prices.length ? Math.min(...prices) : null,
      max_price: prices.length ? Math.max(...prices) : null,
      total_stock: variants.reduce((s, v) => s + Math.max(0, v.stock), 0)
    };
  });

  let list = result;
  if (category && category !== 'all') list = list.filter((p) => p.category.slug === category);
  if (q) {
    const needle = q.toLowerCase();
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(needle) ||
        p.category.name.toLowerCase().includes(needle) ||
        p.variants.some((v) => v.name.toLowerCase().includes(needle))
    );
  }
  if (min != null && Number.isFinite(Number(min))) list = list.filter((p) => p.min_price != null && p.min_price >= Number(min));
  if (max != null && Number.isFinite(Number(max))) list = list.filter((p) => p.min_price != null && p.min_price <= Number(max));

  switch (sort) {
    case 'termurah':
      list = [...list].sort((a, b) => (a.min_price ?? 1e9) - (b.min_price ?? 1e9));
      break;
    case 'termahal':
      list = [...list].sort((a, b) => (b.min_price ?? 0) - (a.min_price ?? 0));
      break;
    case 'populer':
      list = [...list].sort((a, b) => b.is_popular - a.is_popular || (a.min_price ?? 1e9) - (b.min_price ?? 1e9));
      break;
    case 'terbaru':
      list = [...list].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      break;
    default:
      break;
  }
  return list;
}

function safeJson(value) {
  if (!value) return [];
  try {
    return JSON.parse(value);
  } catch {
    return [];
  }
}

function nextInvoice() {
  return makeInvoice((candidate) => Boolean(get('SELECT id FROM orders WHERE invoice = ?', [candidate])));
}

/** Token akses pesanan (192 bit acak) untuk pelacakan tanpa login. */
function newAccessToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Siapa yang boleh melihat pesanan ini:
 *  - pelanggan pemilik pesanan (sesi Google),
 *  - admin terverifikasi,
 *  - pemegang token akses rahasia pesanan (?token=... atau header X-Order-Token).
 * Invoice saja tidak pernah cukup.
 */
function canAccessOrder(req, order) {
  if (!order) return { ok: false, via: null };
  const user = readUserSession(req);
  if (user && order.user_id && Number(order.user_id) === Number(user.user_id)) {
    return { ok: true, via: 'user' };
  }
  if (getAdmin(req)) return { ok: true, via: 'admin' };
  const given = req.get('X-Order-Token') || req.query.token || '';
  if (tokenMatches(given, order.access_token)) return { ok: true, via: 'token' };
  return { ok: false, via: null };
}

function denyOrder(res) {
  return res.status(403).json({
    error:
      'Pesanan ini bukan milik akunmu. Masuk dengan akun Google yang dipakai saat checkout, atau buka tautan pesanan yang kamu simpan.'
  });
}

function paymentInstructions(order, payment) {
  const paid = order.payment_status === 'paid';
  if (order.payment_method === 'kipay') {
    return {
      type: 'kipay',
      qr_url: payment?.provider_ref ? `/api/payments/kipay/${order.invoice}/qr.png` : null,
      amount: payment?.amount ?? order.total,
      unique_code: payment?.unique_code ?? null,
      // Biaya layanan QRIS ditanggung toko: dipotong dari penerimaan toko,
      // tidak ditambahkan ke tagihan pelanggan. Harga jual diatur admin agar
      // sudah menutup biaya ini. Nilai "customer" hanya muncul kalau project
      // KiPay disetel membebankan biaya ke pembeli.
      fee_amount: payment?.fee_amount ?? null,
      // Catatan lama tanpa fee_bearer dianggap dibebankan ke pembeli (biaya
      // sudah termasuk di nominal), sesuai perilaku transaksi saat itu.
      fee_bearer: payment?.fee_bearer ?? null,
      fee_borne_by: payment?.fee_bearer === 'merchant' ? 'store' : 'customer',
      expires_at: payment?.expires_at ?? null,
      steps: paid
        ? ['Pembayaran sudah terverifikasi otomatis oleh KiPay.']
        : [
            'Scan QRIS di halaman ini dengan aplikasi pembayaran apa pun yang mendukung QRIS.',
            'Bayar tepat sesuai nominal pada invoice — nominal sudah termasuk kode unik.',
            'TIDAK ADA BIAYA TERSEMBUNYI — nominal di atas sudah total yang kamu bayar.',
            'Status berubah otomatis setelah pembayaran dikonfirmasi jaringan QRIS.',
            'Jika QR kedaluwarsa, hubungi admin dengan menyertakan nomor invoice.'
          ]
    };
  }
  if (order.payment_method === 'qris') {
    return {
      type: 'qris',
      qris_url: STORE.qris || null,
      steps: paid
        ? ['Pembayaran sudah terverifikasi.']
        : [
            STORE.qris
              ? 'Scan QRIS toko pada halaman ini.'
              : 'Admin akan mengirim gambar QRIS melalui WhatsApp.',
            'Bayar sesuai nominal tepat sampai digit terakhir.',
            'Kirim bukti pembayaran ke admin melalui WhatsApp dengan menyertakan nomor invoice.',
            'Admin akan memverifikasi pembayaran maksimal 1x24 jam.'
          ]
    };
  }
  return {
    type: 'transfer_bank',
    bank: STORE.bank || null,
    account: STORE.account || null,
    holder: STORE.holder || null,
    steps: paid
      ? ['Pembayaran sudah terverifikasi.']
      : [
          STORE.bank
            ? `Transfer ke ${STORE.bank} ${STORE.account} a.n. ${STORE.holder}.`
            : 'Admin akan mengirim detail rekening tujuan melalui WhatsApp.',
          'Nominal harus sama persis dengan total invoice.',
          'Kirim bukti transfer ke admin melalui WhatsApp dengan nomor invoice.',
          'Admin akan memverifikasi pembayaran maksimal 1x24 jam.'
        ]
  };
}

function orderDeliveries(order) {
  if (!order || order.payment_status !== 'paid') return [];
  return all(
    `SELECT s.id, s.email, s.password, s.link, s.note, s.delivered_at,
            oi.product_name, oi.variant_name, oi.duration, p.logo_url AS product_logo,
            COALESCE(v.login_type, 'email') AS login_type
     FROM stock_items s
     JOIN order_items oi ON oi.id = s.order_item_id
     LEFT JOIN product_variants v ON v.id = s.variant_id
     LEFT JOIN products p ON p.id = v.product_id
     WHERE s.order_id = ? AND s.status = 'delivered'
     ORDER BY s.id ASC`,
    [order.id]
  );
}

function orderDetail(order) {
  const items = all('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
  const payment =
    get(
      `SELECT id, method, provider, provider_ref, amount, unique_code, fee_amount, mode, expires_at, status, paid_at, created_at
       FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1`,
      [order.id]
    ) || null;
  const deliveries = orderDeliveries(order);
  const nokos = get('SELECT smscode_order_id, phone_number, otp_code, status FROM nokos_orders WHERE order_id = ? ORDER BY id DESC LIMIT 1', [order.id]) || null;
  const loginType =
    get(
      `SELECT v.login_type FROM order_items oi JOIN product_variants v ON v.id = oi.variant_id
       WHERE oi.order_id = ? ORDER BY oi.id ASC LIMIT 1`,
      [order.id]
    )?.login_type || 'email';
  // access_token sengaja tidak ikut: hanya dikembalikan sekali saat pesanan dibuat.
  const { access_token: _accessToken, ...safeOrder } = order;
  // Pesanan yang seluruh itemnya diproses supplier (top up game, voucher, pulsa,
  // e-wallet) berjalan otomatis: pembayaran diverifikasi gateway dan pesanan
  // diteruskan ke supplier tanpa perlu dikonfirmasi admin.
  const autoProcess = items.length > 0 && items.every((it) => Boolean(it.melostore_sku));
  return {
    ...safeOrder,
    items,
    payment,
    login_type: loginType,
    deliveries,
    delivery_ready: deliveries.length > 0,
    auto_process: autoProcess || Boolean(nokos),
    nokos,
    instructions: paymentInstructions(order, payment),
    whatsapp_admin: ADMIN_WA || null
  };
}

/* ---------------------- verifikasi pembayaran KiPay -------------------- */

const kipaySyncTimes = new Map();

function releaseDeliveredStock(orderId) {
  run(
    `UPDATE stock_items SET status = 'available', order_id = NULL, order_item_id = NULL, delivered_at = NULL
     WHERE order_id = ? AND status = 'delivered'`,
    [orderId]
  );
}

const APP_URL = String(process.env.APP_URL || '').replace(/\/+$/, '');

/**
 * Kirim data akun pesanan ke email pembeli. Sekali per pesanan
 * (dijaga kolom orders.account_email_sent_at), dan tidak pernah
 * menggagalkan pengiriman akun kalau email bermasalah.
 */
async function emailOrderAccounts(orderId) {
  try {
    const order = get('SELECT * FROM orders WHERE id = ?', [orderId]);
    if (!order || order.account_email_sent_at) return;
    if (order.payment_status !== 'paid') return;
    // Pakai email yang diisi saat checkout; kalau kosong, pakai email akunnya.
    const to = order.email || get('SELECT email FROM users WHERE id = ?', [order.user_id])?.email || null;
    if (!to) return;
    if (!resendConfig().enabled) return;
    const items = orderDeliveries(order);
    if (!items.length) return;
    await sendOrderAccountsEmail(to, {
      invoice: order.invoice,
      total: order.total,
      items,
      orderUrl: APP_URL ? `${APP_URL}/pesanan/${encodeURIComponent(order.invoice)}` : undefined,
      whatsapp: ADMIN_WA || undefined
    });
    run("UPDATE orders SET account_email_sent_at = datetime('now') WHERE id = ?", [order.id]);
    logActivity('system', 'account_email_sent', 'orders', order.invoice, `Data akun dikirim ke ${to}`);
  } catch (err) {
    logActivity('system', 'account_email_failed', 'orders', null, `Gagal kirim email data akun: ${err.message}`);
  }
}

/**
 * Pasangkan akun stok yang tersedia ke pesanan yang sudah lunas.
 * Idempoten: hanya mengisi item yang belum punya akun, jadi aman dipanggil berulang.
 */
function deliverOrder(order) {
  if (!order || order.payment_status !== 'paid') return { delivered: 0 };
  if (['cancelled', 'failed'].includes(order.order_status)) return { delivered: 0 };
  // Pesanan langganan AI tidak butuh stok akun: saldonya langsung ditambahkan.
  grantAiCredit(order);
  const items = all('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
  let delivered = 0;
  let invitePending = false;
  let otpPending = false;
  for (const it of items) {
    if (!it.variant_id) continue;
    // Item dari Melostore dipenuhi lewat supplier, bukan stok lokal.
    if (it.melostore_sku) continue;
    const meta = get('SELECT login_type, am_auto FROM product_variants WHERE id = ?', [it.variant_id]);
    // Item Alight Motion dibuat otomatis via AM API, bukan stok lokal.
    if (meta?.am_auto) continue;
    const mode = meta?.login_type || 'email';
    if (mode === 'otp') otpPending = true;
    const have =
      get("SELECT COUNT(*) AS c FROM stock_items WHERE order_item_id = ? AND status = 'delivered'", [it.id])?.c || 0;
    const need = Math.max(0, (it.qty || 1) - have);
    if (mode === 'invite') {
      // Undangan tidak dikirim otomatis: pesanan menunggu admin memproses lewat chat.
      if (need > 0) invitePending = true;
      for (let i = 0; i < need; i++) {
        const slot = get(
          "SELECT id FROM stock_items WHERE variant_id = ? AND status = 'available' ORDER BY id ASC LIMIT 1",
          [it.variant_id]
        );
        if (slot) {
          run(
            `UPDATE stock_items SET status = 'delivered', order_id = ?, order_item_id = ?,
               email = COALESCE(NULLIF(email, ''), ?), link = NULL,
               note = COALESCE(NULLIF(note, ''), 'Undangan dikirim admin lewat chat'),
               delivered_at = datetime('now')
             WHERE id = ? AND status = 'available'`,
            [order.id, it.id, order.email || null, slot.id]
          );
        } else {
          run(
            `INSERT INTO stock_items (variant_id, email, note, status, order_id, order_item_id, delivered_at)
             VALUES (?, ?, 'Undangan dikirim admin lewat chat', 'delivered', ?, ?, datetime('now'))`,
            [it.variant_id, order.email || null, order.id, it.id]
          );
        }
        delivered += 1;
      }
      continue;
    }
    for (let i = 0; i < need; i++) {
      const item = get(
        mode === 'link'
          ? "SELECT id FROM stock_items WHERE variant_id = ? AND status = 'available' AND link IS NOT NULL ORDER BY id ASC LIMIT 1"
          : "SELECT id FROM stock_items WHERE variant_id = ? AND status = 'available' AND email IS NOT NULL ORDER BY id ASC LIMIT 1",
        [it.variant_id]
      );
      if (!item) break;
      run(
        `UPDATE stock_items SET status = 'delivered', order_id = ?, order_item_id = ?, delivered_at = datetime('now')
         WHERE id = ? AND status = 'available'`,
        [order.id, it.id, item.id]
      );
      delivered += 1;
    }
  }
  if (!delivered) return { delivered: 0 };

  const totalQty = items.reduce((s, it) => s + (it.qty || 1), 0);
  const sent =
    get("SELECT COUNT(*) AS c FROM stock_items WHERE order_id = ? AND status = 'delivered'", [order.id])?.c || 0;
  const complete = totalQty > 0 && sent >= totalQty;
  const current = ['pending_payment', 'paid', 'processing'].includes(order.order_status);
  // Pesanan OTP tidak langsung dianggap selesai: pembeli login dulu, lalu
  // menekan "Konfirmasi selesai" di halaman pesanan.
  const nextStatus = invitePending
    ? 'processing'
    : otpPending && complete
      ? 'waiting_confirm'
      : complete && current
        ? 'completed'
        : order.order_status;
  run(
    `UPDATE orders SET order_status = ?,
       delivery_note = COALESCE(NULLIF(delivery_note, ''), ?),
       updated_at = datetime('now') WHERE id = ?`,
    [
      nextStatus,
      invitePending
        ? `Pembayaran diterima. Undangan akan dikirim admin lewat chat ke ${order.email || 'email kamu'} — buka chat admin di halaman ini.`
        : otpPending
          ? 'Akun sudah dikirim. Login di aplikasi dengan email di bawah, ambil kode OTP-nya di halaman ini, lalu tekan "Konfirmasi selesai" bila sudah berhasil masuk.'
          : 'Data akun sudah dikirim otomatis. Unduh kartu pesanan untuk menyimpannya.',
      order.id
    ]
  );
  logActivity(
    'system',
    invitePending ? 'invite_waiting' : 'stock_delivered',
    'orders',
    order.invoice,
    invitePending ? 'Menunggu admin mengirim undangan lewat chat' : `${delivered} akun dikirim otomatis`
  );
  // Kirim salinan data akun ke email pembeli (tidak menahan respons).
  void emailOrderAccounts(order.id);
  return { delivered, complete, invitePending };
}

/** Jalankan pengiriman otomatis bila pesanan lunas tetapi akunnya belum terpasang. */
function ensureDelivered(order) {
  if (!order || order.payment_status !== 'paid') return order;
  if (['cancelled', 'failed'].includes(order.order_status)) return order;
  grantAiCredit(order);
  const totalQty = get('SELECT IFNULL(SUM(qty),0) AS s FROM order_items WHERE order_id = ?', [order.id])?.s || 0;
  const sent =
    get("SELECT COUNT(*) AS c FROM stock_items WHERE order_id = ? AND status = 'delivered'", [order.id])?.c || 0;
  if (totalQty > 0 && sent >= totalQty) return order;
  deliverOrder(order);
  return get('SELECT * FROM orders WHERE id = ?', [order.id]);
}

function restoreStockForOrder(order) {
  releaseDeliveredStock(order.id);
  const items = all('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
  for (const it of items) {
    if (!it.variant_id) continue;
    run('UPDATE product_variants SET stock = stock + ? WHERE id = ?', [it.qty, it.variant_id]);
    run("UPDATE inventory SET stock = stock + ?, updated_at = datetime('now') WHERE variant_id = ?", [
      it.qty,
      it.variant_id
    ]);
  }
}

function markKipayPaid(order) {
  const payment = get('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1', [order.id]);
  if (!payment || payment.status === 'paid') return false;
  run(
    `UPDATE orders SET payment_status = 'paid', order_status = ?, updated_at = datetime('now') WHERE id = ?`,
    [order.order_status === 'pending_payment' ? 'paid' : order.order_status, order.id]
  );
  run(`UPDATE payments SET status = 'paid', paid_at = datetime('now') WHERE id = ?`, [payment.id]);
  logActivity('kipay', 'payment_paid', 'orders', order.invoice, `Pembayaran QRIS terverifikasi (${payment.provider_ref})`);
  // Saldo langganan AI langsung masuk begitu pesanan lunas.
  grantAiCredit(get('SELECT * FROM orders WHERE id = ?', [order.id]));
  // Kirim akun otomatis begitu pembayaran lunas dan stok akun tersedia.
  deliverOrder(get('SELECT * FROM orders WHERE id = ?', [order.id]));
  // Pesanan dari supplier Melostore diteruskan otomatis.
  void fulfillMelostoreOrder(order.invoice);
  // Akun Alight Motion dibuat otomatis via AM API.
  void fulfillAmOrder(order.invoice);
  // Nokos dibeli otomatis dari smscode.
  void fulfillNokosOrder(order.invoice);
  return true;
}

function markKipayExpired(order) {
  if (order.order_status !== 'pending_payment') return false;
  run(
    `UPDATE orders SET order_status = 'cancelled', payment_status = 'failed', delivery_note = COALESCE(delivery_note, ?), updated_at = datetime('now') WHERE id = ?`,
    ['Pembayaran QRIS kedaluwarsa.', order.id]
  );
  run("UPDATE payments SET status = 'expired' WHERE order_id = ?", [order.id]);
  restoreStockForOrder(order);
  logActivity('kipay', 'payment_expired', 'orders', order.invoice, 'Transaksi QRIS kedaluwarsa, stok dikembalikan');
  return true;
}

function markKipayCancelled(order) {
  if (order.order_status !== 'pending_payment') return false;
  run(
    `UPDATE orders SET order_status = 'cancelled', payment_status = 'cancelled', delivery_note = COALESCE(delivery_note, ?), updated_at = datetime('now') WHERE id = ?`,
    ['Pembayaran QRIS dibatalkan.', order.id]
  );
  run("UPDATE payments SET status = 'cancelled' WHERE order_id = ?", [order.id]);
  restoreStockForOrder(order);
  logActivity('kipay', 'payment_cancelled', 'orders', order.invoice, 'Transaksi QRIS dibatalkan, stok dikembalikan');
  return true;
}

/** Baca ulang status dari KiPay (server-to-server) sebelum order dipenuhi. */
async function syncKipayPayment(order) {
  const payment = get('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1', [order.id]);
  if (!payment || payment.method !== 'kipay' || !payment.provider_ref)
    return { checked: false, order, reason: 'not_kipay' };
  if (payment.status === 'paid') return { checked: true, order, reason: 'already_paid' };
  const last = kipaySyncTimes.get(order.invoice) || 0;
  if (Date.now() - last < 4000) return { checked: false, order, reason: 'throttled' };
  kipaySyncTimes.set(order.invoice, Date.now());
  try {
    const trx = await getTransaction(payment.provider_ref);
    if (trx.status === 'paid') {
      const paidAmount = Number(trx.amount || 0);
      if (payment.amount && paidAmount && paidAmount < Number(payment.amount)) {
        logActivity('kipay', 'payment_amount_mismatch', 'orders', order.invoice, `Nominal ${paidAmount} < ${payment.amount}`);
        return { checked: true, order, reason: 'amount_mismatch' };
      }
      markKipayPaid(order);
    } else if (trx.status === 'expired') {
      markKipayExpired(order);
    } else if (trx.status === 'cancelled') {
      markKipayCancelled(order);
    }
    return { checked: true, order: get('SELECT * FROM orders WHERE id = ?', [order.id]), trx };
  } catch (err) {
    logActivity('kipay', 'payment_check_failed', 'orders', order.invoice, err.message);
    return { checked: false, order, error: err.message };
  }
}

function recalcVariantRow(variantId, actor) {
  const row = get('SELECT * FROM product_variants WHERE id = ?', [variantId]);
  if (!row) return null;
  const rules = getRules();
  const { price } = computePrice(row, rules);
  run('UPDATE product_variants SET price = ?, updated_at = datetime(\'now\') WHERE id = ?', [price, variantId]);
  if (price !== row.price) {
    const product = get('SELECT name FROM products WHERE id = ?', [row.product_id]);
    run(
      `INSERT INTO price_history (variant_id, product_name, variant_name, old_cost, new_cost, old_price, new_price, mode, changed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        product?.name || null,
        row.name,
        row.cost_price,
        row.cost_price,
        row.price,
        price,
        row.manual_price != null ? 'manual' : row.margin_override != null ? 'override' : 'auto',
        actor || 'system'
      ]
    );
    logActivity(actor, 'price_changed', 'product_variants', row.id, `${product?.name || ''} — ${row.name}: Rp${row.price ?? 0} → Rp${price ?? 0}`);
  }
  return get('SELECT * FROM product_variants WHERE id = ?', [variantId]);
}

/* --------------------------- integrasi Alight Motion ------------------ */
// Kredensial AM API disimpan di settings (am_api_key) atau env (AM_API_KEY).
function amConfig() {
  const apiKey = String(process.env.AM_API_KEY ?? getSetting('am_api_key') ?? '').trim();
  const baseUrl = String(process.env.AM_BASE_URL ?? getSetting('am_base_url') ?? 'https://am-api-service.vercel.app').trim().replace(/\/+$/, '');
  return { apiKey, baseUrl, enabled: Boolean(apiKey) };
}

async function createAmAccount() {
  const cfg = amConfig();
  if (!cfg.enabled) throw new Error('Kredensial AM API belum diisi admin.');
  const res = await fetch(`${cfg.baseUrl}/api/auto-create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.apiKey }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success || !data.email) {
    throw new Error(data.error || 'Gagal membuat akun Alight Motion otomatis.');
  }
  return {
    email: String(data.email).trim(),
    password: String(data.password || '').trim(),
    token: data.token ? String(data.token).trim() : null,
    webInboxUrl: data.webInboxUrl ? String(data.webInboxUrl).trim() : null,
    orderId: data.orderId ? String(data.orderId).trim() : null
  };
}

// Batas percobaan membuat akun otomatis sebelum pesanan dianggap gagal dan
// uangnya dikembalikan ke saldo akun pembeli.
const AM_REFUND_AFTER_ATTEMPTS = 3;

async function fulfillAmOrder(orderOrInvoice, { actor = 'system' } = {}) {
  const order = typeof orderOrInvoice === 'string'
    ? get('SELECT * FROM orders WHERE invoice = ?', [orderOrInvoice])
    : orderOrInvoice;
  if (!order || order.payment_status !== 'paid') return;
  const items = all(
    `SELECT oi.* FROM order_items oi JOIN product_variants pv ON pv.id = oi.variant_id
     WHERE oi.order_id = ? AND pv.am_auto = 1`,
    [order.id]
  );
  if (!items.length) return;
  let failedAttempts = 0;
  for (const it of items) {
    const have = get("SELECT COUNT(*) AS c FROM stock_items WHERE order_item_id = ? AND status = 'delivered'", [it.id])?.c || 0;
    const need = Math.max(0, (it.qty || 1) - have);
    for (let i = 0; i < need; i++) {
      try {
        const data = await createAmAccount();
        const link = data.token ? `/mailbox/${encodeURIComponent(data.token)}` : data.webInboxUrl || null;
        run(
          `INSERT INTO stock_items (variant_id, email, password, link, note, status, order_id, order_item_id, delivered_at)
           VALUES (?, ?, ?, ?, ?, 'delivered', ?, ?, datetime('now'))`,
          [it.variant_id, data.email, data.password || null, link, `Order ID: ${data.orderId || '-'}`, order.id, it.id]
        );
        logActivity(actor, 'am_account_created', 'orders', order.invoice, `${data.email} → ${data.orderId || '-'}`);
      } catch (err) {
        failedAttempts += 1;
        logActivity(actor, 'am_account_failed', 'orders', order.invoice, String(err.message).slice(0, 200));
      }
    }
  }
  // Akun AM gagal dibuat: setelah beberapa percobaan, pesanan dibatalkan dan
  // uang pembeli dikembalikan ke saldo akun (bukan hangus menunggu admin).
  const missingItems = items
    .map((it) => {
      const have = get("SELECT COUNT(*) AS c FROM stock_items WHERE order_item_id = ? AND status = 'delivered'", [it.id])?.c || 0;
      const miss = Math.max(0, (it.qty || 1) - have);
      return miss > 0 ? { it, miss } : null;
    })
    .filter(Boolean);
  if (missingItems.length) {
    if (failedAttempts > 0)
      run("UPDATE orders SET am_fail_count = am_fail_count + ?, updated_at = datetime('now') WHERE id = ?", [failedAttempts, order.id]);
    const fresh = get('SELECT am_fail_count, user_id, refunded_at FROM orders WHERE id = ?', [order.id]);
    const attempts = Number(fresh?.am_fail_count || 0);
    if (fresh && attempts >= AM_REFUND_AFTER_ATTEMPTS && !fresh.refunded_at) {
      const refundAmount = missingItems.reduce(
        (sum, { it, miss }) => sum + Math.round(((Number(it.line_total) || 0) * miss) / Math.max(1, it.qty || 1)),
        0
      );
      let credited = 0;
      if (fresh.user_id && refundAmount > 0) {
        try {
          creditWallet(Number(fresh.user_id), refundAmount, {
            reason: `Refund pesanan ${order.invoice} — akun Alight Motion gagal dibuat otomatis`,
            refType: 'order_refund',
            refId: order.invoice,
            actor,
            idempotencyKey: `refund_${order.invoice}`
          });
          credited = refundAmount;
        } catch (err) {
          logActivity(actor, 'order_refund_failed', 'orders', order.invoice, String(err.message).slice(0, 200));
        }
      }
      const nominal = refundAmount.toLocaleString('id-ID');
      const note = credited
        ? `Pesanan gagal diproses otomatis. Dana Rp${nominal} sudah dikembalikan ke saldo akunmu dan bisa langsung dipakai order lagi.`
        : `Pesanan gagal diproses otomatis. Dana Rp${nominal} akan dikembalikan admin ke saldo akunmu — hubungi CS bila belum masuk.`;
      run(
        "UPDATE orders SET order_status = 'failed', delivery_note = ?, refunded_at = datetime('now'), refunded_amount = ?, updated_at = datetime('now') WHERE id = ?",
        [note, credited, order.id]
      );
      logActivity(
        actor,
        credited ? 'order_refunded' : 'order_refund_manual',
        'orders',
        order.invoice,
        credited ? `Rp${credited} dikembalikan ke saldo user ${fresh.user_id}` : `Rp${refundAmount} belum kembali — pesanan tidak terhubung ke akun`
      );
    }
  }

  // Tandai pesanan selesai bila semua item (termasuk AM) sudah terkirim.
  const allItems = all('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
  const totalQty = allItems.reduce((s, it) => s + (it.qty || 1), 0);
  const sent = get("SELECT COUNT(*) AS c FROM stock_items WHERE order_id = ? AND status = 'delivered'", [order.id])?.c || 0;
  if (totalQty > 0 && sent >= totalQty) {
    run(
      "UPDATE orders SET order_status = 'completed', updated_at = datetime('now') WHERE id = ? AND order_status IN ('paid','processing')",
      [order.id]
    );
  }
  try { await emailOrderAccounts(order.id); } catch {}
}

// Alamat mailbox versi TopNusa: pembeli tidak perlu dibuka ke situs penyedia.
function amMailboxPath(token) {
  const clean = String(token || '').trim();
  return clean ? `/mailbox/${encodeURIComponent(clean)}` : null;
}

/** Pindai isi mailbox AM lewat API penyedia (kunci API tetap di server toko). */
async function scanAmMailbox(token) {
  const cfg = amConfig();
  if (!cfg.enabled) throw new Error('Mailbox belum diatur admin.');
  const upstream = await fetch(`${cfg.baseUrl}/api/mail/scan?token=${encodeURIComponent(token)}`, {
    headers: { Accept: 'application/json', 'x-api-key': cfg.apiKey }
  });
  const data = await upstream.json().catch(() => null);
  if (!upstream.ok || !data?.success) {
    throw new Error(data?.error || `Mailbox menolak permintaan (${upstream.status}).`);
  }
  const list = Array.isArray(data.messages) ? data.messages : data.latest ? [data.latest] : [];
  // Email tertua adalah email aktivasi (dipakai admin/API saat akun dibuat).
  // Pembeli hanya boleh melihat email yang muncul setelah dia login sendiri.
  const sorted = [...list].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  const mails = sorted.map((m) => ({
    id: m.id ? String(m.id) : null,
    from: m.from ? String(m.from) : null,
    subject: m.subject ? String(m.subject) : null,
    intro: m.intro ? String(m.intro) : null,
    createdAt: m.createdAt ? String(m.createdAt) : null,
    magicLink: m.magicLink ? String(m.magicLink) : null
  }));
  return { hasMail: Boolean(data.hasMail || mails.length), messages: mails };
}

// Halaman mailbox publik milik TopNusa (token di URL adalah kuncinya).
app.get('/api/am/mailbox/:token', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = String(req.params.token || '').trim();
  if (!/^[A-Za-z0-9_-]{6,120}$/.test(token)) {
    return res.status(400).json({ error: 'Alamat mailbox tidak valid.' });
  }
  try {
    const data = await scanAmMailbox(token);
    // Untuk pembeli: email aktivasi (yang tertua) disembunyikan, karena itu email
    // yang dipakai admin/API saat akun dibuat. Pembeli hanya melihat email yang
    // muncul setelah dia sendiri meminta kode login.
    const full = String(req.query.full || '') === '1';
    const messages = full ? data.messages : data.messages.slice(0, Math.max(0, data.messages.length - 1));
    return res.json({
      ok: true,
      hasMail: messages.length > 0,
      waiting: !full && data.messages.length <= 1,
      messages
    });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

async function syncAmOrders() {
  if (!amConfig().enabled) return;
  const notSent = all(
    `SELECT o.invoice FROM orders o
     WHERE o.payment_status = 'paid' AND o.order_status IN ('paid','processing')
       AND EXISTS (SELECT 1 FROM order_items oi JOIN product_variants pv ON pv.id = oi.variant_id
                   WHERE oi.order_id = o.id AND pv.am_auto = 1)`
  );
  for (const row of notSent) await fulfillAmOrder(row.invoice);
}

/* --------------------------- integrasi Melostore ----------------------- */

const MELO_FINAL_STATUSES = ['success', 'failed', 'refunded'];

// Margin top up game (harga jual = modal + margin):
// - modal di bawah Rp10.000  -> 0,70% dari modal
// - modal Rp10.000 - Rp30.000 -> Rp1.000
// - modal Rp30.000 - Rp80.000 -> Rp3.000
// - modal di atas Rp80.000    -> Rp6.000
const GAME_MARGIN_RATE = 0.007;
function gameMargin(cost) {
  const base = Math.round(Number(cost) || 0);
  if (base <= 0) return 0;
  if (base > 80000) return 6000;
  if (base > 30000) return 3000;
  if (base >= 10000) return 1000;
  return Math.round(base * GAME_MARGIN_RATE);
}

/**
 * Simpan hasil transaksi supplier ke pesanan.
 * sukses  -> serial/SN dicatat sebagai pengiriman, pesanan selesai.
 * gagal   -> pesanan ditandai gagal beserta alasannya (refund dilakukan Melostore).
 */
function applyMelostoreResult(itemId, data) {
  const it = get('SELECT * FROM order_items WHERE id = ?', [itemId]);
  if (!it) return false;
  const order = get('SELECT * FROM orders WHERE id = ?', [it.order_id]);
  if (!order) return false;
  const status = String(data?.status || '').toLowerCase();
  const current = String(it.melostore_status || '').toLowerCase();
  // Jangan turunkan hasil yang sudah sukses.
  if (current === 'success' && status !== 'success') return false;

  run(
    'UPDATE order_items SET melostore_status = ?, melostore_trx_id = COALESCE(melostore_trx_id, ?) WHERE id = ?',
    [status || it.melostore_status || null, data?.id || null, it.id]
  );

  if (status === 'success') {
    const serial = String(data?.serial_number || '').trim();
    const have =
      get("SELECT COUNT(*) AS c FROM stock_items WHERE order_item_id = ? AND status = 'delivered'", [it.id])?.c || 0;
    if (!have) {
      run(
        `INSERT INTO stock_items (variant_id, email, link, note, status, order_id, order_item_id, delivered_at)
         VALUES (?, ?, NULL, ?, 'delivered', ?, ?, datetime('now'))`,
        [
          it.variant_id,
          it.melostore_target || order.email || null,
          serial ? `Serial/SN: ${serial}` : 'Pesanan sudah diproses supplier.',
          order.id,
          it.id
        ]
      );
    }
    run(
      `UPDATE orders SET order_status = 'completed', delivery_note = ?, updated_at = datetime('now') WHERE id = ?`,
      [serial ? `Pesanan selesai. Serial: ${serial}` : 'Pesanan selesai diproses supplier.', order.id]
    );
    logActivity('melostore', 'melostore_completed', 'orders', order.invoice, serial ? `SN ${serial}` : 'sukses');
    void emailOrderAccounts(order.id);
    return true;
  }

  if (status === 'failed' || status === 'refunded') {
    const reason = data?.message || data?.error_code || 'pesanan gagal di supplier';
    // Dana pembeli langsung dikembalikan ke saldo akun, tanpa menunggu admin.
    // Idempoten: kolom refunded_at mencegah pengembalian dua kali.
    let refundedNow = 0;
    if (!order.refunded_at && order.user_id) {
      const amount = Number(order.total) || 0;
      if (amount > 0) {
        try {
          creditWallet(Number(order.user_id), amount, {
            reason: `Refund pesanan ${order.invoice} — pesanan gagal diproses otomatis`,
            refType: 'order_refund',
            refId: order.invoice,
            actor: 'system',
            idempotencyKey: `refund_${order.invoice}`
          });
          refundedNow = amount;
        } catch (err) {
          logActivity('system', 'order_refund_failed', 'orders', order.invoice, String(err.message).slice(0, 200));
        }
      }
    }
    const nominal = refundedNow.toLocaleString('id-ID');
    const note = refundedNow
      ? `Pesanan gagal diproses otomatis: ${reason}. Dana Rp${nominal} sudah kembali ke saldo akunmu dan bisa langsung dipakai order lagi.`
      : `Pesanan gagal diproses otomatis: ${reason}. Hubungi admin bila dana belum kembali.`;
    run(
      `UPDATE orders SET order_status = 'failed', delivery_note = ?, refunded_at = CASE WHEN ? > 0 THEN datetime('now') ELSE refunded_at END,
         refunded_amount = CASE WHEN ? > 0 THEN ? ELSE refunded_amount END, updated_at = datetime('now') WHERE id = ?`,
      [note, refundedNow, refundedNow, refundedNow, order.id]
    );
    logActivity(
      'melostore',
      refundedNow ? 'order_refunded' : 'melostore_failed',
      'orders',
      order.invoice,
      refundedNow ? `Rp${refundedNow} dikembalikan ke saldo user ${order.user_id}` : String(reason).slice(0, 200)
    );
    void emailOrderAccounts(order.id);
    return true;
  }

  return false;
}

/**
 * Kirim pesanan yang sudah lunas ke Melostore. Idempoten: item yang sudah punya
 * ID transaksi supplier tidak dikirim ulang.
 */
async function fulfillMelostoreOrder(orderOrInvoice, { actor = 'system' } = {}) {
  const order =
    typeof orderOrInvoice === 'string'
      ? get('SELECT * FROM orders WHERE invoice = ?', [orderOrInvoice])
      : orderOrInvoice;
  if (!order || order.payment_status !== 'paid') return { processed: 0 };
  if (['cancelled', 'failed'].includes(order.order_status)) return { processed: 0 };

  const items = all('SELECT * FROM order_items WHERE order_id = ? AND melostore_sku IS NOT NULL', [order.id]);
  let processed = 0;

  for (const it of items) {
    if (it.melostore_trx_id) continue;
    if (!melostoreConfig().enabled) {
      run(
        `UPDATE orders SET delivery_note = ?, updated_at = datetime('now') WHERE id = ?`,
        ['Kredensial Melostore belum diisi admin, pesanan akan diproses manual.', order.id]
      );
      continue;
    }
    if (!it.melostore_target) {
      run(
        `UPDATE orders SET delivery_note = ?, updated_at = datetime('now') WHERE id = ?`,
        ['ID tujuan pesanan kosong, jadi belum bisa diteruskan ke supplier. Hubungi pembeli.', order.id]
      );
      continue;
    }

    try {
      const res = await meloCreateTransaction({
        skuCode: it.melostore_sku,
        customerTarget: it.melostore_target,
        customerTargetZone: it.melostore_zone,
        buyerTrxId: `${order.invoice}-${it.id}`,
        email: order.email
      });
      const data = res?.data || {};
      run('UPDATE order_items SET melostore_trx_id = ?, melostore_status = ? WHERE id = ?', [
        data.id || null,
        data.status || 'processing',
        it.id
      ]);
      run(
        `UPDATE orders SET order_status = 'processing', delivery_note = ?, updated_at = datetime('now') WHERE id = ?`,
        [`Pesanan sudah diteruskan ke supplier (${data.status || 'processing'}).`, order.id]
      );
      logActivity(actor, 'melostore_order_created', 'orders', order.invoice, `${it.melostore_sku} → ${data.id || '-'}`);
      processed += 1;
      if (data.status) applyMelostoreResult(it.id, data);
    } catch (err) {
      run(
        `UPDATE orders SET order_status = 'processing', delivery_note = ?, updated_at = datetime('now') WHERE id = ?`,
        [`Pesanan belum berhasil dikirim ke Melostore (${err.message}). Admin akan memproses ulang.`, order.id]
      );
      run("UPDATE order_items SET melostore_status = 'error' WHERE id = ?", [it.id]);
      logActivity(actor, 'melostore_order_failed', 'orders', order.invoice, err.message);
    }
  }

  return { processed };
}

/** Cek ulang transaksi supplier yang belum final (jaring pengaman bila webhook gagal). */
async function syncMelostoreOrders() {
  if (!melostoreConfig().enabled) return;
  const pending = all(
    `SELECT oi.id, oi.melostore_trx_id
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE oi.melostore_trx_id IS NOT NULL
       AND IFNULL(oi.melostore_status, '') NOT IN ('success', 'failed', 'refunded')
       AND o.updated_at >= datetime('now', '-3 days')
     ORDER BY oi.id DESC LIMIT 15`
  );
  for (const row of pending) {
    try {
      const res = await meloGetTransaction(row.melostore_trx_id);
      if (res?.data) applyMelostoreResult(row.id, res.data);
    } catch {
      /* dicoba lagi di putaran berikutnya */
    }
  }

  // Pesanan lunas yang belum terkirim ke supplier (mis. admin menandai lunas manual).
  const notSent = all(
    `SELECT o.invoice FROM orders o JOIN order_items oi ON oi.order_id = o.id
     WHERE o.payment_status = 'paid' AND o.order_status IN ('paid', 'processing')
       AND oi.melostore_sku IS NOT NULL AND oi.melostore_trx_id IS NULL
       AND o.updated_at >= datetime('now', '-3 days')
     GROUP BY o.id ORDER BY o.id DESC LIMIT 10`
  );
  for (const row of notSent) await fulfillMelostoreOrder(row.invoice);
}

setInterval(() => {
  syncMelostoreOrders().catch(() => {});
  syncAmOrders().catch(() => {});
}, 90_000).unref?.();

// Webhook Melostore: HMAC-SHA256 atas body mentah memakai Webhook Secret.
app.post('/api/webhooks/melostore', webhookLimiter, async (req, res) => {
  const rawBody = req.rawBody ? req.rawBody.toString('utf8') : '';
  const cfg = melostoreConfig();
  const check = verifyMeloSignature(rawBody, req.get('X-H2H-Signature') || '', cfg.webhookSecret);
  if (!check.ok) {
    logActivity('melostore', 'webhook_rejected', 'orders', null, check.reason);
    const status = cfg.webhookSecret ? 401 : 503;
    return res.status(status).json({ error: check.reason });
  }

  let body = {};
  try {
    body = JSON.parse(rawBody || '{}');
  } catch {
    return res.status(400).json({ error: 'Body bukan JSON.' });
  }

  const eventKey = String(body.event_id || `${body.id || ''}:${body.status || ''}`).slice(0, 120);
  if (!eventKey || eventKey === ':') return res.status(422).json({ error: 'Event tanpa identitas.' });
  const seen = get('SELECT result FROM webhook_events WHERE provider = ? AND event_id = ?', ['melostore', eventKey]);
  if (seen) return res.json({ ok: true, duplicate: true, result: seen.result || null });
  run('INSERT INTO webhook_events (provider, event_id, event_type, payload_hash) VALUES (?, ?, ?, ?)', [
    'melostore',
    eventKey,
    String(body.event || 'transaction.result').slice(0, 80),
    crypto.createHash('sha256').update(rawBody).digest('hex')
  ]);

  // Event tindakan pelanggan/2FA tidak menyelesaikan pesanan.
  if (body.event && body.event !== 'transaction.result') {
    run("UPDATE webhook_events SET result = 'ignored', processed_at = datetime('now') WHERE provider = ? AND event_id = ?", [
      'melostore',
      eventKey
    ]);
    return res.json({ ok: true, ignored: body.event });
  }

  const buyerTrxId = String(body.buyer_trx_id || '');
  const match = buyerTrxId.match(/-(\d+)$/);
  const item = match
    ? get('SELECT id FROM order_items WHERE id = ? AND melostore_sku IS NOT NULL', [Number(match[1])])
    : get('SELECT id FROM order_items WHERE melostore_trx_id = ?', [String(body.id || '')]);
  if (!item) {
    run("UPDATE webhook_events SET result = 'no_match', processed_at = datetime('now') WHERE provider = ? AND event_id = ?", [
      'melostore',
      eventKey
    ]);
    return res.json({ ok: true, ignored: 'order_not_found' });
  }

  const applied = applyMelostoreResult(item.id, body);
  run('UPDATE webhook_events SET result = ?, processed_at = datetime(\'now\') WHERE provider = ? AND event_id = ?', [
    applied ? String(body.status || 'ok') : 'pending',
    'melostore',
    eventKey
  ]);
  res.json({ ok: true });
});

/* ------------------- admin: pengaturan & katalog Melostore ------------- */

app.get('/api/admin/melostore', requireAdmin, (req, res) => {
  const cfg = melostoreConfig();
  const cache = get('SELECT COUNT(*) AS total, MAX(synced_at) AS synced_at FROM melostore_skus');
  const linked = get('SELECT COUNT(*) AS total FROM product_variants WHERE melostore_sku IS NOT NULL');
  res.json({
    enabled: cfg.enabled,
    sandbox: cfg.sandbox,
    base_url: cfg.baseUrl,
    api_key_hint: maskMeloSecret(cfg.apiKey),
    secret_key_hint: maskMeloSecret(cfg.secretKey),
    webhook_secret_configured: Boolean(cfg.webhookSecret),
    webhook_secret_hint: maskMeloSecret(cfg.webhookSecret),
    webhook_path: '/api/webhooks/melostore',
    stored_in_database: cfg.storedInDatabase,
    cached_skus: cache?.total || 0,
    last_sync: cache?.synced_at || null,
    linked_variants: linked?.total || 0
  });
});

app.post('/api/admin/melostore/credentials', requireAdmin, (req, res) => {
  const { api_key, secret_key, webhook_secret, base_url, sandbox } = req.body || {};
  const updates = {};
  if (api_key != null && String(api_key).trim()) {
    const value = String(api_key).trim();
    if (value.length < 8) return res.status(400).json({ error: 'API Key Melostore terlalu pendek.' });
    updates.melostore_api_key = value;
  }
  if (secret_key != null && String(secret_key).trim()) {
    const value = String(secret_key).trim();
    if (value.length < 8) return res.status(400).json({ error: 'Secret Key Melostore terlalu pendek.' });
    updates.melostore_secret_key = value;
  }
  if (webhook_secret != null && String(webhook_secret).trim()) {
    updates.melostore_webhook_secret = String(webhook_secret).trim();
  }
  if (base_url != null && String(base_url).trim()) {
    const value = String(base_url).trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s]+$/.test(value)) return res.status(400).json({ error: 'Base URL tidak valid.' });
    updates.melostore_base_url = value;
  }
  if (sandbox !== undefined) updates.melostore_sandbox = sandbox ? '1' : '0';

  const keys = Object.keys(updates);
  if (!keys.length) return res.status(400).json({ error: 'Tidak ada yang diisi.' });
  for (const key of keys) setSetting(key, updates[key]);
  logActivity(req.admin?.username || 'admin', 'melostore_config_updated', 'settings', null, keys.join(', '));
  const cfg = melostoreConfig();
  res.json({
    saved: keys,
    enabled: cfg.enabled,
    sandbox: cfg.sandbox,
    api_key_hint: maskMeloSecret(cfg.apiKey),
    secret_key_hint: maskMeloSecret(cfg.secretKey),
    webhook_secret_configured: Boolean(cfg.webhookSecret),
    webhook_secret_hint: maskMeloSecret(cfg.webhookSecret),
    base_url: cfg.baseUrl
  });
});

app.post('/api/admin/melostore/test', requireAdmin, async (req, res) => {
  try {
    const profile = await meloGetProfile();
    let balance = null;
    try {
      balance = await meloGetBalance();
    } catch {
      balance = null;
    }
    res.json({ ok: true, profile: profile?.data || null, balance: balance?.data || null });
  } catch (err) {
    res.status(err.status && err.status >= 400 ? 400 : 502).json({ error: err.message });
  }
});

app.post('/api/admin/melostore/sync', requireAdmin, async (req, res) => {
  try {
    const { skus, brands } = await meloFetchCatalogue();
    const stmt = db.prepare(
      `INSERT INTO melostore_skus (sku_code, name, price, category_name, brand_id, brand_name, brand_thumbnail,
         type_name, server_name, status, inquiry_form_key, target_label, target_placeholder, zone_label,
         zone_required, form_fields, notice, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(sku_code) DO UPDATE SET
         name = excluded.name, price = excluded.price, category_name = excluded.category_name,
         brand_id = excluded.brand_id, brand_name = excluded.brand_name, brand_thumbnail = excluded.brand_thumbnail,
         type_name = excluded.type_name, server_name = excluded.server_name, status = excluded.status,
         inquiry_form_key = excluded.inquiry_form_key, target_label = excluded.target_label,
         target_placeholder = excluded.target_placeholder, zone_label = excluded.zone_label,
         zone_required = excluded.zone_required, form_fields = excluded.form_fields,
         notice = excluded.notice, synced_at = datetime('now')`
    );
    db.exec('BEGIN');
    try {
      for (const s of skus) {
        stmt.run(
          s.sku_code,
          s.name,
          Math.round(s.price || 0),
          s.category_name,
          s.brand_id,
          s.brand_name,
          s.brand_thumbnail,
          s.type_name,
          s.server_name,
          s.status,
          s.inquiry_form_key,
          s.target_label,
          s.target_placeholder,
          s.zone_label,
          s.zone_required ? 1 : 0,
          JSON.stringify(s.form_fields || []),
          s.notice
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    logActivity(req.admin?.username || 'admin', 'melostore_catalogue_synced', 'melostore_skus', null, `${skus.length} SKU`);
    res.json({ ok: true, total: skus.length, brands: brands.length });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/admin/melostore/skus', requireAdmin, (req, res) => {
  const q = String(req.query.q || '').trim();
  const brand = req.query.brand != null && req.query.brand !== '' ? Number(req.query.brand) : null;
  const onlyActive = req.query.active === '1';
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  const where = [];
  const params = [];
  if (q) {
    where.push('(name LIKE ? OR sku_code LIKE ? OR brand_name LIKE ? OR type_name LIKE ?)');
    const needle = `%${q}%`;
    params.push(needle, needle, needle, needle);
  }
  if (brand != null && Number.isFinite(brand)) {
    where.push('brand_id = ?');
    params.push(brand);
  }
  if (onlyActive) where.push("status = 'active'");
  const sql = `SELECT * FROM melostore_skus ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY brand_name COLLATE NOCASE ASC, name ASC LIMIT ?`;
  const rows = all(sql, [...params, limit]);
  const brands = all(
    `SELECT brand_id, brand_name, COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active
     FROM melostore_skus GROUP BY brand_id ORDER BY brand_name COLLATE NOCASE ASC`
  );
  res.json({ skus: rows, brands });
});

// Impor SKU pilihan jadi produk + paket di toko. Satu brand = satu produk.
app.post('/api/admin/melostore/import', requireAdmin, (req, res) => {
  const codes = Array.isArray(req.body?.sku_codes)
    ? [...new Set(req.body.sku_codes.map((c) => String(c).trim()).filter(Boolean))]
    : [];
  if (!codes.length) return res.status(400).json({ error: 'Pilih minimal satu produk Melostore.' });

  const rows = codes.map((c) => get('SELECT * FROM melostore_skus WHERE sku_code = ?', [c])).filter(Boolean);
  if (!rows.length) return res.status(400).json({ error: 'SKU tidak ditemukan. Tarik katalog Melostore dulu.' });

  // Kategori toko mengikuti kategori katalog Melostore supaya produk tidak
  // menumpuk di satu kategori.
  const MELO_CATEGORIES = {
    ewallet: {
      slug: 'e-wallet',
      name: 'E-Wallet',
      tagline: 'Isi saldo DANA, OVO, GoPay, dan e-wallet lain secara otomatis.',
      color: '#118eea',
      icon: 'wallet',
      sort: 10
    },
    'airtime & data (pulsa & data)': {
      slug: 'pulsa-data',
      name: 'Pulsa & Data',
      tagline: 'Pulsa dan paket data semua operator, proses otomatis.',
      color: '#16a34a',
      icon: 'bolt',
      sort: 11
    },
    'gift card': {
      slug: 'gift-card',
      name: 'Gift Card',
      tagline: 'Voucher game dan gift card digital resmi.',
      color: '#f59e0b',
      icon: 'receipt',
      sort: 12
    },
    social: {
      slug: 'sosial-media',
      name: 'Sosial Media',
      tagline: 'Layanan sosial media premium dan pendukungnya.',
      color: '#0ea5e9',
      icon: 'user',
      sort: 13
    }
  };
  const DEFAULT_MELO_CATEGORY = {
    slug: 'game-voucher',
    name: 'Game & Voucher',
    tagline: 'Top up game, voucher digital, dan pulsa langsung dari supplier resmi.',
    color: '#7c3aed',
    icon: 'bolt',
    sort: 9
  };
  const categoryCache = new Map();
  const categoryFor = (categoryName) => {
    const key = String(categoryName || '').toLowerCase();
    const def = MELO_CATEGORIES[key] || DEFAULT_MELO_CATEGORY;
    if (categoryCache.has(def.slug)) return categoryCache.get(def.slug);
    let found = get('SELECT * FROM categories WHERE slug = ?', [def.slug]);
    if (!found) {
      const r = run(
        `INSERT INTO categories (slug, name, tagline, color, icon, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [def.slug, def.name, def.tagline, def.color, def.icon, def.sort]
      );
      found = get('SELECT * FROM categories WHERE id = ?', [Number(r.lastInsertRowid)]);
    }
    categoryCache.set(def.slug, found);
    return found;
  };

  const rules = getRules();
  let products = 0;
  let created = 0;
  let updated = 0;

  db.exec('BEGIN');
  try {
    for (const row of rows) {
      const category = categoryFor(row.category_name);
      const brandName = String(row.brand_name || row.category_name || 'Melostore').trim();
      const slugBase = `melo-${brandName}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60);
      const slug = slugBase || `melo-${row.sku_code}`.toLowerCase();
      let product = get('SELECT * FROM products WHERE slug = ?', [slug]);
      if (!product) {
        const r = run(
          `INSERT INTO products (slug, name, category_id, description, highlights, is_popular, is_active)
           VALUES (?, ?, ?, ?, NULL, 0, 1)`,
          [
            slug,
            brandName,
            category.id,
            row.notice || `Produk ${brandName} dari supplier Melostore, diproses otomatis setelah pembayaran.`
          ]
        );
        product = get('SELECT * FROM products WHERE id = ?', [Number(r.lastInsertRowid)]);
        products += 1;
      }

      const variantName =
        [row.type_name, row.server_name].filter(Boolean).join(' · ') || row.name || row.sku_code;
      const existing = get('SELECT * FROM product_variants WHERE melostore_sku = ?', [row.sku_code]);
      const meloCost = Math.round(row.price || 0);
      const isGame = category.slug === 'game-voucher';
      // Top up game memakai margin berjenjang (lihat gameMargin).
      // Produk supplier lain memakai margin tetap: GoPay Rp500, sisanya Rp1.000.
      const meloMargin = isGame
        ? gameMargin(meloCost)
        : existing?.margin_override ?? (/^gopay/i.test(product.name) ? 500 : 1000);
      const meloManual = isGame ? null : existing?.manual_price ?? null;
      const computed = computePrice(
        { cost_price: meloCost, margin_override: meloMargin, manual_price: meloManual },
        rules
      );

      if (existing) {
        run(
          `UPDATE product_variants SET product_id = ?, name = ?, plan_group = ?, duration = ?, cost_price = ?,
             cost_min = ?, melostore_target_label = ?, melostore_zone_label = ?, margin_override = ?,
             manual_price = ?, price = ?, is_active = ?, updated_at = datetime('now')
           WHERE id = ?`,
          [
            product.id,
            variantName,
            row.type_name || null,
            row.server_name || null,
            meloCost,
            meloCost,
            row.target_label || 'ID tujuan',
            row.zone_label || null,
            meloMargin,
            meloManual,
            computed.price,
            row.status === 'active' ? 1 : 0,
            existing.id
          ]
        );
        updated += 1;
      } else {
        const maxOrder = get(
          'SELECT IFNULL(MAX(sort_order), 0) AS m FROM product_variants WHERE product_id = ?',
          [product.id]
        );
        run(
          `INSERT INTO product_variants (product_id, name, plan_group, duration, cost_price, cost_min, cost_max,
             margin_override, manual_price, price, stock, login_type, is_active, sort_order,
             melostore_sku, melostore_target_label, melostore_zone_label)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, 999, 'email', ?, ?, ?, ?, ?)`,
          [
            product.id,
            variantName,
            row.type_name || null,
            row.server_name || null,
            meloCost,
            meloCost,
            meloMargin,
            computed.price,
            row.status === 'active' ? 1 : 0,
            (maxOrder?.m || 0) + 1,
            row.sku_code,
            row.target_label || 'ID tujuan',
            row.zone_label || null
          ]
        );
        created += 1;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: `Gagal mengimpor produk: ${err.message}` });
  }

  logActivity(
    req.admin?.username || 'admin',
    'melostore_import',
    'products',
    null,
    `${products} produk baru, ${created} paket baru, ${updated} paket diperbarui`
  );
  res.json({ ok: true, products, created, updated });
});

// Kirim ulang pesanan tertentu ke supplier (dipakai tombol di dashboard).
app.post('/api/admin/orders/:invoice/melostore', requireAdmin, async (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice).toUpperCase()]);
  if (!order) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  if (order.payment_status !== 'paid') return res.status(400).json({ error: 'Pesanan belum lunas.' });
  const items = all('SELECT id FROM order_items WHERE order_id = ? AND melostore_sku IS NOT NULL', [order.id]);
  if (!items.length) return res.status(400).json({ error: 'Pesanan ini bukan produk Melostore.' });
  // Izinkan kirim ulang bila percobaan sebelumnya gagal.
  run("UPDATE order_items SET melostore_trx_id = NULL WHERE order_id = ? AND melostore_sku IS NOT NULL AND melostore_status = 'error'", [
    order.id
  ]);
  const result = await fulfillMelostoreOrder(order, { actor: req.admin?.username || 'admin' });
  res.json({
    ok: true,
    processed: result.processed,
    order: orderDetail(get('SELECT * FROM orders WHERE id = ?', [order.id]))
  });
});

app.post('/api/admin/orders/:invoice/am', requireAdmin, async (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice).toUpperCase()]);
  if (!order) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  if (order.payment_status !== 'paid') return res.status(400).json({ error: 'Pesanan belum lunas.' });
  const items = all('SELECT oi.id FROM order_items oi JOIN product_variants pv ON pv.id = oi.variant_id WHERE oi.order_id = ? AND pv.am_auto = 1', [order.id]);
  if (!items.length) return res.status(400).json({ error: 'Pesanan ini bukan produk Alight Motion.' });
  await fulfillAmOrder(order, { actor: req.admin?.username || 'admin' });
  res.json({
    ok: true,
    order: orderDetail(get('SELECT * FROM orders WHERE id = ?', [order.id]))
  });
});

/* ------------------- cek nama akun game (Melostore) -------------------- */

let meloGamesCache = { at: 0, list: [] };

async function meloGamesList() {
  if (meloGamesCache.list.length && Date.now() - meloGamesCache.at < 3600_000) return meloGamesCache.list;
  const list = await meloFetchCheckGames();
  meloGamesCache = { at: Date.now(), list };
  return list;
}

const nicknameLimiter = rateLimit({
  windowMs: 60_000,
  max: 6,
  message: 'Terlalu banyak cek ID dalam satu menit. Coba lagi sebentar lagi.'
});

app.get('/api/melostore/games', async (req, res) => {
  try {
    const list = await meloGamesList();
    res.json({
      games: list.map((g) => ({
        game_code: g.game_code,
        name: g.name,
        zone_required: Boolean(g.zone_required),
        status: g.status || 'available'
      }))
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Cek nama akun sebelum checkout. Kuota gratis Melostore terbatas (40/hari),
// jadi permintaan dibatasi per IP dan hanya membaca data.
app.post('/api/melostore/check-nickname', nicknameLimiter, async (req, res) => {
  const { game_code, customer_target, customer_target_zone } = req.body || {};
  if (!game_code) return res.status(400).json({ error: 'Pilih game dulu.' });
  const target = String(customer_target || '').trim();
  if (target.length < 3) return res.status(400).json({ error: 'ID akun minimal 3 karakter.' });
  try {
    const out = await meloCheckNickname({
      gameCode: String(game_code),
      customerTarget: target.slice(0, 255),
      customerTargetZone: customer_target_zone ? String(customer_target_zone).trim().slice(0, 100) : null
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, account: out?.data || null, billing: out?.billing || null });
  } catch (err) {
    const status = err.status === 422 ? 422 : err.status === 429 ? 429 : 502;
    res.status(status).json({ error: err.message });
  }
});

/* ------------------------------ public API ----------------------------- */

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'topnusa-market' }));

app.get('/api/config', (req, res) => {
  res.json({
    store_name: 'TopNusa Market',
    whatsapp_admin: ADMIN_WA || null,
    payment_methods: PAYMENT_METHODS.map((m) => ({ ...m, enabled: m.enabled !== false })),
    bank: STORE.bank ? { bank: STORE.bank, account: STORE.account, holder: STORE.holder } : null,
    google_login_enabled: googleLoginEnabled(),
    google_client_id: googleClientId() || null,
    otp_enabled: resendConfig().enabled,
    login_enabled: googleLoginEnabled() || resendConfig().enabled
  });
});

app.get('/api/categories', (req, res) => {
  const cats = all('SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, name ASC');
  const counts = all(
    'SELECT c.slug, COUNT(p.id) AS total FROM categories c LEFT JOIN products p ON p.category_id = c.id AND p.is_active = 1 WHERE c.is_active = 1 GROUP BY c.id'
  );
  const map = Object.fromEntries(counts.map((c) => [c.slug, c.total]));
  res.json(cats.map((c) => ({ ...c, product_count: map[c.slug] || 0 })));
});

app.get('/api/catalog', (req, res) => {
  const { category, q, sort, min, max } = req.query;
  res.json({ products: productRows({ category, q, sort, min, max }) });
});

app.get('/api/products/:slug', (req, res) => {
  const p = productRows().find((item) => item.slug === req.params.slug);
  if (!p) return res.status(404).json({ error: 'Produk tidak ditemukan.' });
  res.json(p);
});
/**
 * Simpan pesanan + item + pembayaran dan potong stok dalam satu transaksi.
 * Dipakai checkout web dan API reseller supaya aturan stok, harga, serta saldo
 * selalu identik di kedua jalur.
 */
function createOrderRecord({
  variant,
  phone,
  customerName,
  orderEmail,
  notes,
  method,
  idempotencyKey,
  userId,
  apiKeyId,
  customerTarget,
  customerTargetZone
}) {
  const invoice = nextInvoice();
  const accessToken = newAccessToken();
  const price = variant.price;
  const cost = variant.cost_price ?? 0;

  db.exec('BEGIN');
  try {
    let customer = get('SELECT * FROM customers WHERE whatsapp = ?', [phone]);
    if (customer) {
      run(
        "UPDATE customers SET name = ?, email = COALESCE(?, email), updated_at = datetime('now') WHERE id = ?",
        [String(customerName).trim(), orderEmail, customer.id]
      );
    } else {
      const r = run('INSERT INTO customers (whatsapp, name, email) VALUES (?, ?, ?)', [
        phone,
        String(customerName).trim(),
        orderEmail
      ]);
      customer = { id: Number(r.lastInsertRowid) };
    }

    const orderRes = run(
      `INSERT INTO orders (invoice, customer_id, customer_name, whatsapp, email, notes, subtotal, total, cost_total, profit,
        payment_method, payment_status, order_status, user_id, api_key_id, access_token, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 'pending_payment', ?, ?, ?, ?)`,
      [
        invoice,
        customer.id,
        String(customerName).trim(),
        phone,
        orderEmail,
        notes ? String(notes).slice(0, 500) : null,
        price,
        price,
        cost,
        price - cost,
        method.id,
        userId ?? null,
        apiKeyId ?? null,
        accessToken,
        idempotencyKey ?? null
      ]
    );
    const orderId = Number(orderRes.lastInsertRowid);
    run(
      `INSERT INTO order_items (order_id, variant_id, product_name, variant_name, duration, qty, unit_price, unit_cost, line_total,
         melostore_sku, melostore_target, melostore_zone)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      [
        orderId,
        variant.id,
        variant.product_name,
        variant.name,
        variant.duration,
        price,
        cost,
        price,
        variant.melostore_sku || null,
        customerTarget || null,
        customerTargetZone || null
      ]
    );
    run('INSERT INTO payments (order_id, method, provider, amount, status) VALUES (?, ?, ?, ?, ?)', [
      orderId,
      method.id,
      method.id === 'kipay' ? 'kipay' : 'manual',
      price,
      'pending'
    ]);
    // Paket dari Melostore/AM tidak memakai stok lokal: pesanan diteruskan langsung
    // ke supplier setelah pembayaran lunas.
    if (!variant.melostore_sku && !variant.am_auto) {
      run('UPDATE product_variants SET stock = stock - 1 WHERE id = ?', [variant.id]);
      run("UPDATE inventory SET stock = stock - 1, updated_at = datetime('now') WHERE variant_id = ?", [variant.id]);
    }

    // Bayar dengan saldo: potong atomik di transaksi yang sama, gagal jika saldo kurang.
    if (method.id === 'saldo') {
      // Pesanan dari mitra API dibayar memakai saldo deposit mitra (api_keys.balance).
      if (apiKeyId) {
        const debit = run('UPDATE api_keys SET balance = balance - ? WHERE id = ? AND balance >= ?', [
          price,
          apiKeyId,
          price
        ]);
        if (!debit.changes) {
          const e = new Error('Saldo mitra tidak cukup untuk pesanan ini.');
          e.code = 'INSUFFICIENT_BALANCE';
          throw e;
        }
        const sisa = Number(get('SELECT balance FROM api_keys WHERE id = ?', [apiKeyId]).balance);
        run(
          `INSERT INTO api_key_ledger (api_key_id, type, amount, balance_after, note, invoice)
           VALUES (?, 'order', ?, ?, ?, ?)`,
          [apiKeyId, -price, sisa, `Pesanan ${invoice}`, invoice]
        );
        run(
          "UPDATE payments SET status = 'paid', paid_at = datetime('now') WHERE order_id = ?",
          [orderId]
        );
        run(
          "UPDATE orders SET payment_status = 'paid', order_status = 'paid', updated_at = datetime('now') WHERE id = ?",
          [orderId]
        );
        db.exec('COMMIT');
        return { orderId, invoice, accessToken, price };
      }
      if (!userId) {
        const e = new Error('Masuk dulu untuk bayar dengan saldo.');
        e.code = 'LOGIN_REQUIRED';
        throw e;
      }
      ensureWallet(userId);
      const debit = run(
        "UPDATE wallets SET balance = balance - ?, updated_at = datetime('now') WHERE user_id = ? AND balance >= ?",
        [price, userId, price]
      );
      if (!debit.changes) {
        const e = new Error('Saldo tidak cukup untuk membayar pesanan ini.');
        e.code = 'INSUFFICIENT_BALANCE';
        throw e;
      }
      const cur = get('SELECT balance FROM wallets WHERE user_id = ?', [userId]);
      const newBal = Number(cur.balance);
      run(
        `INSERT INTO wallet_ledger (user_id, amount, balance_after, direction, reason, ref_type, ref_id, actor, idempotency_key)
         VALUES (?, ?, ?, 'debit', ?, 'order', ?, ?, ?)`,
        [userId, -price, newBal, `Pembayaran pesanan ${invoice}`, invoice, 'system', `order:${invoice}`]
      );
      run("UPDATE payments SET status = 'paid', paid_at = datetime('now') WHERE order_id = ?", [orderId]);
      run(
        "UPDATE orders SET payment_status = 'paid', order_status = 'paid', updated_at = datetime('now') WHERE id = ?",
        [orderId]
      );
    }

    db.exec('COMMIT');
    return { orderId, invoice, accessToken, price };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* transaksi sudah ditutup */
    }
    throw err;
  }
}

// --- Integrasi nokos (smscode.gg): beli nomor + OTP otomatis ---
function isNokosVariant(variant) {
  return /nokos/i.test(String(variant?.product_name || '')) || /nokos/i.test(String(variant?.name || ''));
}

async function smscodeCreateOrder() {
  const base = String(process.env.SMSCODE_BASE_URL || 'https://api.smscode.gg/v1').replace(/\/+$/, '');
  const key = process.env.SMSCODE_API_KEY;
  const idem = crypto.randomUUID();
  const res = await fetch(base + '/orders/create', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      'Idempotency-Key': idem
    },
    body: JSON.stringify({ catalog_product_id: 450, max_price: 2000, quantity: 1, policy: 'cheapest' })
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.success) throw new Error('smscode create order gagal: ' + JSON.stringify(j));
  const o = Array.isArray(j.data?.orders) ? j.data.orders[0] : j.data?.orders || j.data;
  if (!o) throw new Error('smscode: tidak ada order yang dibuat');
  return {
    smscodeOrderId: String(o.id),
    phoneNumber: o.phone_number || o.number || o.phone || '',
    raw: j
  };
}

// Batalkan order smscode (dipakai saat pesanan nokos dibatalkan).
async function smscodeCancelOrder(id) {
  const base = String(process.env.SMSCODE_BASE_URL || 'https://api.smscode.gg/v1').replace(/\/+$/, '');
  const res = await fetch(base + '/orders/cancel', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.SMSCODE_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: Number(id) })
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.success) throw new Error('smscode cancel gagal: ' + JSON.stringify(j));
  return j.data;
}

// Tutup order smscode setelah OTP diterima supaya tidak menggantung.
async function smscodeFinishOrder(id) {
  try {
    const base = String(process.env.SMSCODE_BASE_URL || 'https://api.smscode.gg/v1').replace(/\/+$/, '');
    await fetch(base + '/orders/finish', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.SMSCODE_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: Number(id) })
    });
  } catch (err) {
    console.error('[nokos] finish error:', err?.message || err);
  }
}

async function fulfillNokosOrder(invoice) {
  try {
    const order = get('SELECT * FROM orders WHERE invoice = ?', [invoice]);
    if (!order || order.payment_status !== 'paid') return;
    const item = get(
      `SELECT oi.*, v.name AS vname FROM order_items oi LEFT JOIN product_variants v ON v.id = oi.variant_id WHERE oi.order_id = ? LIMIT 1`,
      [order.id]
    );
    // pastikan ini pesanan nokos
    const variant = get(
      `SELECT v.*, p.name AS product_name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
      [item?.variant_id]
    );
    if (!variant || !isNokosVariant(variant)) return;
    const existing = get('SELECT * FROM nokos_orders WHERE order_id = ?', [order.id]);
    if (existing && existing.smscode_order_id) return; // sudah dibuat
    const r = await smscodeCreateOrder();
    if (existing) {
      run(
        `UPDATE nokos_orders SET smscode_order_id = ?, phone_number = ?, status = 'active', raw_response = ?, updated_at = datetime('now') WHERE id = ?`,
        [r.smscodeOrderId, r.phoneNumber, JSON.stringify(r.raw).slice(0, 4000), existing.id]
      );
    } else {
      run(
        `INSERT INTO nokos_orders (order_id, invoice, smscode_order_id, phone_number, status, raw_response) VALUES (?, ?, ?, ?, 'active', ?)`,
        [order.id, invoice, r.smscodeOrderId, r.phoneNumber, JSON.stringify(r.raw).slice(0, 4000)]
      );
    }
    const note = `Nomor WhatsApp: ${r.phoneNumber}\nOTP akan muncul di halaman ini setelah SMS masuk.`;
    run(`UPDATE orders SET delivery_note = ?, order_status = 'processing', updated_at = datetime('now') WHERE id = ?`, [
      note,
      order.id
    ]);
    logActivity('nokos', 'order_created', 'orders', invoice, `smscode order ${r.smscodeOrderId} -> ${r.phoneNumber}`);
  } catch (err) {
    console.error('[nokos] fulfill error:', err?.message || err);
    logActivity('nokos', 'fulfill_error', 'orders', invoice, String(err?.message || err).slice(0, 200));
    // Nomor gagal dibeli dari smscode: jangan biarkan uang pembeli hangus.
    // Dana dikembalikan ke saldo akun dan pesanan ditandai gagal.
    try {
      const order = get('SELECT * FROM orders WHERE invoice = ?', [invoice]);
      if (order && order.payment_status === 'paid' && !order.refunded_at) {
        const amount = Number(order.total) || 0;
        let credited = 0;
        if (order.user_id && amount > 0) {
          creditWallet(Number(order.user_id), amount, {
            reason: `Refund pesanan ${invoice} — nomor nokos gagal dipesan otomatis`,
            refType: 'order_refund',
            refId: invoice,
            actor: 'system',
            idempotencyKey: `nokos_refund_${invoice}`
          });
          credited = amount;
        }
        const nominal = amount.toLocaleString('id-ID');
        const note = credited
          ? `Nomor WhatsApp sedang tidak tersedia. Dana Rp${nominal} sudah dikembalikan ke saldo akunmu.`
          : `Nomor WhatsApp sedang tidak tersedia. Dana Rp${nominal} akan dikembalikan admin — hubungi CS.`;
        run(
          "UPDATE orders SET order_status = 'failed', delivery_note = ?, refunded_at = datetime('now'), refunded_amount = ?, updated_at = datetime('now') WHERE id = ?",
          [note, credited, order.id]
        );
        logActivity('nokos', credited ? 'order_refunded' : 'order_refund_manual', 'orders', invoice, `Rp${amount} ${credited ? 'kembali ke saldo' : 'menunggu admin'}`);
      }
    } catch (refundErr) {
      console.error('[nokos] refund error:', refundErr?.message || refundErr);
    }
  }
}

app.post('/api/orders', orderLimiter, async (req, res) => {
  const {
    variant_id,
    customer_name,
    whatsapp,
    email,
    notes,
    payment_method,
    idempotency_key,
    expected_price,
    customer_target,
    customer_target_zone
  } = req.body || {};

  // Transaksi wajib memakai akun: pesanan terikat ke user_id supaya riwayat
  // belanja dan status pesanan hanya bisa dibuka pemiliknya.
  const actor = readUserSession(req);
  if (!actor)
    return res
      .status(401)
      .json({ error: 'Daftar atau masuk dulu ya, supaya pesanan tersimpan di akunmu.' });

  const phone = normPhone(whatsapp);
  if (!phone) return res.status(400).json({ error: 'Nomor WhatsApp tidak valid. Contoh: 081234567890.' });
  if (!customer_name || String(customer_name).trim().length < 2)
    return res.status(400).json({ error: 'Nama pemesan minimal 2 karakter.' });
  const method = PAYMENT_METHODS.find((m) => m.id === payment_method);
  if (!method) return res.status(400).json({ error: 'Metode pembayaran tidak valid.' });
  if (method.enabled === false) return res.status(400).json({ error: 'Metode pembayaran ini belum aktif.' });
  if (method.id === 'kipay' && !kipayConfig().enabled)
    return res.status(400).json({ error: 'Pembayaran KiPay belum dikonfigurasi admin.' });
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email)))
    return res.status(400).json({ error: 'Format email tidak valid.' });
  if (email && String(email).trim().length > 190)
    return res.status(400).json({ error: 'Alamat email terlalu panjang.' });
  const key = idempotency_key ? String(idempotency_key).slice(0, 80) : null;
  if (key) {
    const dup = get('SELECT invoice FROM orders WHERE idempotency_key = ?', [key]);
    if (dup) {
      const existing = get('SELECT * FROM orders WHERE invoice = ?', [dup.invoice]);
      if (existing && !canAccessOrder(req, existing).ok) return denyOrder(res);
      return res
        .status(200)
        .json({ duplicate: true, order: orderDetail(existing), access_token: existing.access_token });
    }
  }

  const variant = get(
    `SELECT v.*, p.name AS product_name, p.is_active AS product_active
     FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
    [Number(variant_id)]
  );
  if (!variant || !variant.is_active || !variant.product_active)
    return res.status(404).json({ error: 'Paket produk tidak tersedia.' });
  if (variant.price == null) return res.status(400).json({ error: 'Harga paket belum siap. Hubungi admin.' });
  if (expected_price !== undefined && expected_price !== variant.price) {
    return res.status(409).json({
      code: 'PRICE_CHANGED',
      price: variant.price,
      error: 'Harga paket berubah. Periksa total terbaru sebelum membuat invoice.'
    });
  }
  if (!variant.melostore_sku && variant.stock <= 0)
    return res.status(409).json({ error: 'Stok paket ini sedang habis.' });
  // Email wajib: pesanan dan detail akun dikirim ke Gmail pelanggan.
  const orderEmail = String(email || '').trim() || actor?.email || null;
  if (!orderEmail)
    return res.status(400).json({ error: 'Isi Gmail kamu dulu ya, supaya pesanan bisa dikirim ke email.' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(orderEmail)))
    return res.status(400).json({ error: 'Format email tidak valid.' });

  // Paket dari Melostore butuh ID tujuan (ID game / nomor / email pembeli).
  const meloTarget = variant.melostore_sku ? String(customer_target || '').trim().slice(0, 255) : null;
  if (variant.melostore_sku && (!meloTarget || meloTarget.length < 3))
    return res.status(400).json({
      error: `Isi ${variant.melostore_target_label || 'ID tujuan'} dulu ya, supaya pesanan bisa diproses.`
    });
  const meloZone =
    variant.melostore_sku && variant.melostore_zone_label
      ? String(customer_target_zone || '').trim().slice(0, 100) || null
      : null;
  if (variant.melostore_sku && variant.melostore_zone_label && !meloZone)
    return res.status(400).json({
      error: `Isi ${variant.melostore_zone_label} dulu ya.`
    });

  let orderResult;
  try {
    orderResult = createOrderRecord({
      variant,
      phone,
      customerName: customer_name,
      orderEmail,
      notes,
      method,
      idempotencyKey: key,
      userId: actor?.user_id ?? null,
      customerTarget: meloTarget,
      customerTargetZone: meloZone
    });
  } catch (err) {
    if (err?.code === 'INSUFFICIENT_BALANCE')
      return res.status(409).json({ error: err.message });
    if (err?.code === 'LOGIN_REQUIRED')
      return res.status(401).json({ error: err.message });
    console.error(err);
    return res.status(500).json({ error: 'Terjadi kesalahan pada server.' });
  }
  const { orderId, invoice, accessToken, price } = orderResult;
  if (isNokosVariant(variant)) void fulfillNokosOrder(invoice);
  try {
    if (actor?.user_id) {
      run("UPDATE users SET last_order_at = datetime('now'), last_active_at = datetime('now') WHERE id = ?", [actor.user_id]);
    }
    logActivity(`${phone}`, 'order_created', 'orders', invoice, `${variant.product_name} — ${variant.name} (Rp${price})`);

    // Transaksi QRIS dibuat setelah order tersimpan, memakai API key di server.
    if (method.id === 'kipay') {
      try {
        // partnerReferenceNo = invoice: idempotency boundary di sisi KiPay SNAP.
        const charge = await createTransaction({ amount: price, note: invoice, partnerReferenceNo: invoice });
        run(
          `UPDATE payments SET provider = 'kipay', provider_ref = ?, amount = ?, unique_code = ?, fee_amount = ?, fee_bearer = ?, mode = ?, expires_at = ?, qr_payload = ?, cancel_token = ?
           WHERE order_id = ?`,
          [
            charge.trx_id,
            charge.amount ?? price,
            charge.unique_code ?? null,
            charge.fee_amount ?? null,
            charge.fee_bearer ?? null,
            charge.mode ?? null,
            charge.expires_at ? kipayTimeToWib(charge.expires_at) : null,
            charge.qr_payload ?? null,
            charge.cancel_token ?? null,
            orderId
          ]
        );
        logActivity('kipay', 'transaction_created', 'orders', invoice, `KiPay ${charge.trx_id} — total ${charge.amount ?? price}`);
      } catch (err) {
        run(
          `UPDATE orders SET order_status = 'cancelled', payment_status = 'failed', delivery_note = ?, updated_at = datetime('now') WHERE id = ?`,
          [`Pembayaran QRIS gagal dibuat: ${err.message}`, orderId]
        );
        run("UPDATE payments SET status = 'failed' WHERE order_id = ?", [orderId]);
        run('UPDATE product_variants SET stock = stock + 1 WHERE id = ?', [variant.id]);
        run("UPDATE inventory SET stock = stock + 1, updated_at = datetime('now') WHERE variant_id = ?", [variant.id]);
        logActivity('kipay', 'transaction_failed', 'orders', invoice, err.message);
        return res.status(502).json({ error: `Gagal membuat pembayaran QRIS KiPay: ${err.message}` });
      }
    }

    const order = get('SELECT * FROM orders WHERE id = ?', [orderId]);
    if (method.id === 'saldo') {
      deliverOrder(get('SELECT * FROM orders WHERE id = ?', [orderId]));
      void emailOrderAccounts(orderId);
      void fulfillMelostoreOrder(invoice);
      void fulfillAmOrder(invoice);
    }
    res.status(201).json({ order: orderDetail(get('SELECT * FROM orders WHERE id = ?', [orderId])), access_token: accessToken });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* transaksi sudah ditutup */
    }
    if (err?.code === 'KIPAY_NOT_CONFIGURED' || err?.code === 'KIPAY_ERROR') {
      return res.status(502).json({ error: `Pembayaran KiPay gagal: ${err.message}` });
    }
    if (String(err?.message || '').includes('UNIQUE')) {
      const dup = key ? get('SELECT invoice FROM orders WHERE idempotency_key = ?', [key]) : null;
      if (dup) {
        const existing = get('SELECT * FROM orders WHERE invoice = ?', [dup.invoice]);
        if (existing && !canAccessOrder(req, existing).ok) return denyOrder(res);
        return res
          .status(200)
          .json({ duplicate: true, order: orderDetail(existing), access_token: existing.access_token });
      }
    }
    console.error(err);
    res.status(500).json({ error: 'Gagal membuat pesanan. Coba lagi.' });
  }
});

/* ------------------- kode OTP akun (inbox emailqu) --------------------- */

const EMAILQU_BASE = String(process.env.EMAILQU_BASE_URL || 'https://emailqu.com').replace(/\/+$/, '');

/** Buat alamat email baru di emailqu (username + domain acak). */
async function newEmailquAddress() {
  const [userRes, domainRes] = await Promise.all([
    fetch(`${EMAILQU_BASE}/api/random-username`, { headers: { Accept: 'application/json' } }),
    fetch(`${EMAILQU_BASE}/api/domains/random`, { headers: { Accept: 'application/json' } })
  ]);
  const userData = await userRes.json().catch(() => null);
  const domainData = await domainRes.json().catch(() => null);
  const username = String(userData?.username || '').trim();
  const domain = String(domainData?.domains?.[0]?.domain || '').trim();
  if (!username || !domain) throw new Error('Gagal membuat alamat email sementara di emailqu.');
  return `${username}@${domain}`;
}

/** Ambil kode OTP dari isi satu email. */
function otpFromEmail(mail) {
  const text = `${mail?.subject || ''}\n${mail?.body || ''}\n${String(mail?.html || '').replace(/<[^>]+>/g, ' ')}`;
  // Kode sering dipecah spasi oleh HTML ("731 902"), jadi digit yang berdekatan disatukan dulu.
  const compact = text.replace(/(?<=\d)[\s\-–]+(?=\d)/g, '');
  const near = compact.match(/(?:otp|kode|code|verifikasi|verification|login|pin)[^\d]{0,40}(\d{4,8})/i);
  if (near) return near[1];
  const six = compact.match(/\b(\d{6})\b/);
  if (six) return six[1];
  const any = compact.match(/\b(\d{4,8})\b/);
  return any ? any[1] : null;
}

/**
 * Ambil kode OTP terbaru untuk akun yang sudah dikirim ke pesanan ini.
 * Kode dibaca langsung dari inbox email akun (emailqu), jadi pembeli tidak
 * perlu password dan tidak perlu membuka email sendiri.
 */
app.get('/api/orders/:invoice/otp', async (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice || '').toUpperCase()]);
  if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
  if (!canAccessOrder(req, order).ok) return denyOrder(res);
  if (order.payment_status !== 'paid')
    return res.status(400).json({ error: 'Pesanan belum lunas, kode OTP belum tersedia.' });

  const deliveryId = Number(req.query.delivery_id) || null;
  const item = deliveryId
    ? get("SELECT * FROM stock_items WHERE id = ? AND order_id = ? AND status = 'delivered'", [deliveryId, order.id])
    : get(
        "SELECT * FROM stock_items WHERE order_id = ? AND status = 'delivered' AND email IS NOT NULL ORDER BY id ASC LIMIT 1",
        [order.id]
      );
  if (!item?.email) return res.status(404).json({ error: 'Akun untuk pesanan ini belum tersedia.' });

  try {
    const inboxRes = await fetch(`${EMAILQU_BASE}/api/public/emails/${encodeURIComponent(item.email)}`, {
      headers: { Accept: 'application/json' }
    });
    const data = await inboxRes.json().catch(() => null);
    if (!inboxRes.ok) throw new Error(`Inbox menolak permintaan (${inboxRes.status}).`);
    const emails = Array.isArray(data?.emails) ? data.emails : [];
    for (const mail of emails) {
      const code = otpFromEmail(mail);
      if (code) {
        res.setHeader('Cache-Control', 'private, no-store');
        return res.json({
          ok: true,
          email: item.email,
          code,
          subject: mail.subject || null,
          from: mail.from || null,
          received_at: mail.received_at || null
        });
      }
    }
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({
      ok: false,
      email: item.email,
      code: null,
      message:
        'Belum ada email berisi kode di inbox akun ini. Buka Alight Motion, masukkan email di bawah, tekan "Kirim kode", lalu ambil lagi di sini.'
    });
  } catch (err) {
    return res.status(502).json({ error: `Gagal membaca inbox email: ${err.message}` });
  }
});

/* ------------------------- API reseller (mitra) ------------------------ */
// Mitra toko memakai API key di header Authorization: Bearer tnp_...
// Kunci disimpan sebagai hash SHA-256 dan bisa dicabut kapan saja dari admin.

function hashApiKey(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// Format kunci mitra: tnp_live_<43 karakter base64url> = 256 bit acak.
// Prefix dipakai untuk menampilkan kunci di dashboard tanpa membocorkan isinya.
const API_KEY_PREFIX = 'tnp_live_';
function newApiKey() {
  const secret = `${API_KEY_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  return { secret, prefix: secret.slice(0, API_KEY_PREFIX.length + 6) };
}

// Hitungan permintaan per kunci per menit (di memori, cukup untuk satu proses).
const apiRateHits = new Map();

function requireApiKey(req, res, next) {
  const header = String(req.get('authorization') || '');
  const raw =
    header.replace(/^Bearer\s+/i, '').trim() || String(req.get('x-api-key') || '').trim();
  if (!raw)
    return res
      .status(401)
      .json({ error: 'API key tidak ditemukan. Kirim header Authorization: Bearer <api_key>.' });
  const key = get('SELECT * FROM api_keys WHERE key_hash = ?', [hashApiKey(raw)]);
  if (!key) return res.status(401).json({ error: 'API key tidak valid.' });
  if (!key.is_active) return res.status(403).json({ error: 'API key sudah dicabut admin.' });

  const now = Date.now();
  const limit = Math.max(1, Number(key.rate_limit) || 60);
  const hits = (apiRateHits.get(key.id) || []).filter((t) => now - t < 60_000);
  if (hits.length >= limit) {
    res.setHeader('Retry-After', '60');
    return res
      .status(429)
      .json({ error: `Batas ${limit} permintaan per menit terlampaui. Coba lagi sebentar.` });
  }
  hits.push(now);
  apiRateHits.set(key.id, hits);
  run("UPDATE api_keys SET last_used_at = datetime('now'), request_count = request_count + 1 WHERE id = ?", [
    key.id
  ]);
  req.apiKey = key;
  res.setHeader('Cache-Control', 'no-store');
  next();
}

function publicBaseUrl(req) {
  if (APP_URL) return APP_URL;
  return `${req.protocol}://${req.get('host')}`;
}

/** Bentuk data pesanan untuk mitra: lengkap dengan QR dan data akun. */
function resellerOrderPayload(req, order) {
  const detail = orderDetail(order);
  const payment = detail.payment
    ? {
        ...detail.payment,
        qr_payload:
          get('SELECT qr_payload FROM payments WHERE id = ?', [detail.payment.id])?.qr_payload || null
      }
    : null;
  const token = order.access_token ? `?token=${encodeURIComponent(order.access_token)}` : '';
  return {
    invoice: detail.invoice,
    status: detail.order_status,
    payment_status: detail.payment_status,
    total: detail.total,
    customer: { name: detail.customer_name, whatsapp: detail.whatsapp, email: detail.email },
    items: detail.items.map((i) => ({
      product_name: i.product_name,
      variant_name: i.variant_name,
      duration: i.duration,
      qty: i.qty,
      unit_price: i.unit_price,
      line_total: i.line_total
    })),
    payment: payment
      ? {
          ...payment,
          qr_png_url: payment.provider_ref
            ? `${publicBaseUrl(req)}/api/payments/kipay/${detail.invoice}/qr.png${token}`
            : null
        }
      : null,
    delivery_ready: detail.delivery_ready,
    deliveries: detail.deliveries,
    order_url: `${publicBaseUrl(req)}/pesanan/${detail.invoice}${token}`,
    created_at: detail.created_at,
    updated_at: detail.updated_at
  };
}

const reseller = express.Router();

// Saldo deposit mitra saat ini.
function apiKeyBalance(id) {
  return Number(get('SELECT balance FROM api_keys WHERE id = ?', [id])?.balance || 0);
}

/** Tambah saldo mitra + catat mutasinya. Mengembalikan saldo terbaru. */
function creditApiKeyBalance(apiKeyId, amount, note) {
  run('UPDATE api_keys SET balance = balance + ? WHERE id = ?', [amount, apiKeyId]);
  const sisa = apiKeyBalance(apiKeyId);
  run(
    `INSERT INTO api_key_ledger (api_key_id, type, amount, balance_after, note)
     VALUES (?, 'topup', ?, ?, ?)`,
    [apiKeyId, amount, sisa, note || `Top up saldo Rp${amount}`]
  );
  return sisa;
}

/**
 * Mitra bisa mendaftar sendiri lewat API: cukup kirim nama toko dan kontak,
 * kunci API langsung terbit dengan saldo Rp0. Pengisian saldo dilakukan admin
 * setelah mitra menyetor deposit.
 */
const apiRegisterHits = new Map();
function apiRegisterLimiter(req, res, next) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  const hits = (apiRegisterHits.get(ip) || []).filter((t) => now - t < 3_600_000);
  if (hits.length >= 5)
    return res
      .status(429)
      .json({ error: 'Terlalu banyak pendaftaran dari jaringan ini. Coba lagi nanti.' });
  hits.push(now);
  apiRegisterHits.set(ip, hits);
  next();
}

reseller.post('/register', apiRegisterLimiter, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (name.length < 2) return res.status(400).json({ error: 'Nama toko minimal 2 karakter.' });
  if (name.length > 80) return res.status(400).json({ error: 'Nama toko terlalu panjang.' });

  const email = String(req.body?.email || '').trim().toLowerCase() || null;
  const whatsapp = normPhone(req.body?.whatsapp) || null;
  const contact = String(req.body?.contact || '').trim() || null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return res.status(400).json({ error: 'Format email tidak valid.' });
  const kontak = email || contact || whatsapp;
  if (!kontak)
    return res.status(400).json({ error: 'Isi email atau WhatsApp supaya admin bisa menghubungi Anda.' });

  const existing = get(
    'SELECT id FROM api_keys WHERE email = ? OR (contact IS NOT NULL AND lower(contact) = lower(?))',
    [email, kontak]
  );
  if (existing)
    return res.status(409).json({
      error: 'Kontak ini sudah terdaftar. Hubungi admin lewat WhatsApp untuk mengirim ulang kunci API.'
    });

  const { secret, prefix } = newApiKey();
  const created = run(
    'INSERT INTO api_keys (name, contact, email, key_prefix, key_hash, rate_limit, balance) VALUES (?, ?, ?, ?, ?, 60, 0)',
    [name, kontak, email, prefix, hashApiKey(secret)]
  );
  logActivity(name, 'api_key_self_registered', 'api_keys', created.lastInsertRowid, `${name} (${prefix}…)`);
  res.status(201).json({
    id: Number(created.lastInsertRowid),
    name,
    key_prefix: prefix,
    secret,
    balance: 0,
    docs_url: `${publicBaseUrl(req)}/api-mitra`
  });
});

reseller.use(requireApiKey);

// Ringkasan akun mitra: saldo, pemakaian, dan mutasi saldo terakhir.
reseller.get('/me', (req, res) => {
  const key = get('SELECT * FROM api_keys WHERE id = ?', [req.apiKey.id]);
  const stats = get(
    "SELECT COUNT(*) AS c, IFNULL(SUM(total), 0) AS spent FROM orders WHERE api_key_id = ? AND payment_status = 'paid'",
    [key.id]
  );
  const transactions = all(
    'SELECT id, type, amount, balance_after, note, invoice, created_at FROM api_key_ledger WHERE api_key_id = ? ORDER BY id DESC LIMIT 20',
    [key.id]
  );
  const topups = all(
    'SELECT id, amount, status, created_at, paid_at FROM api_key_topups WHERE api_key_id = ? ORDER BY id DESC LIMIT 10',
    [key.id]
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({
    topups,
    key: {
      name: key.name,
      prefix: key.key_prefix,
      balance: Number(key.balance || 0),
      rate_limit: key.rate_limit,
      created_at: key.created_at,
      last_used_at: key.last_used_at
    },
    order_count: stats?.c || 0,
    spent: Number(stats?.spent || 0),
    transactions
  });
});

reseller.get('/transactions', (req, res) => {
  const rows = all(
    'SELECT id, type, amount, balance_after, note, invoice, created_at FROM api_key_ledger WHERE api_key_id = ? ORDER BY id DESC LIMIT 100',
    [req.apiKey.id]
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ balance: apiKeyBalance(req.apiKey.id), transactions: rows });
});

/**
 * Isi saldo mitra sendiri lewat QRIS. Alurnya sama dengan top up saldo akun:
 * buat tagihan KiPay, kirim QR, lalu saldo masuk otomatis saat pembayaran lunas
 * (baik lewat pengecekan status maupun webhook).
 */
reseller.post('/topup', async (req, res) => {
  const amount = Math.round(Number(req.body?.amount));
  if (!Number.isInteger(amount) || amount < 1000)
    return res.status(400).json({ error: 'Nominal top up minimal Rp1.000.' });
  if (amount > 10000000)
    return res.status(400).json({ error: 'Nominal top up maksimal Rp10.000.000.' });
  if (!kipayConfig().enabled)
    return res.status(503).json({ error: 'Pembayaran QRIS belum dikonfigurasi admin. Hubungi admin dulu.' });

  const ins = run("INSERT INTO api_key_topups (api_key_id, amount, status) VALUES (?, ?, 'pending')", [
    req.apiKey.id,
    amount
  ]);
  const topupId = Number(ins.lastInsertRowid);
  try {
    const charge = await createTransaction({
      amount,
      note: `Top up saldo mitra #${topupId}`,
      partnerReferenceNo: `MITRA-${topupId}`
    });
    const expiresAt = charge.expires_at ? kipayTimeToWib(charge.expires_at) : null;
    run('UPDATE api_key_topups SET provider_ref = ?, qr_payload = ?, expires_at = ? WHERE id = ?', [
      charge.trx_id,
      charge.qr_payload || null,
      expiresAt,
      topupId
    ]);
    let qrImage = null;
    try {
      if (charge.qr_payload) {
        const buf = await renderQrPng(charge.qr_payload);
        qrImage = `data:image/png;base64,${buf.toString('base64')}`;
      }
    } catch {
      /* QR tetap bisa dipakai lewat qr_payload */
    }
    logActivity(
      req.apiKey.key_prefix,
      'api_topup_created',
      'api_key_topups',
      topupId,
      `Top up Rp${amount} — KiPay ${charge.trx_id}`
    );
    res.status(201).json({
      topup_id: topupId,
      amount,
      status: 'pending',
      expires_at: expiresAt,
      qr_payload: charge.qr_payload || null,
      qr_image: qrImage
    });
  } catch (err) {
    run("UPDATE api_key_topups SET status = 'failed' WHERE id = ?", [topupId]);
    console.error(err);
    res.status(502).json({ error: `Gagal membuat tagihan QRIS: ${err.message}` });
  }
});

reseller.get('/topup/:id/check', async (req, res) => {
  const topup = get('SELECT * FROM api_key_topups WHERE id = ? AND api_key_id = ?', [
    Number(req.params.id),
    req.apiKey.id
  ]);
  if (!topup) return res.status(404).json({ error: 'Top up tidak ditemukan.' });
  if (topup.status === 'paid')
    return res.json({ status: 'paid', amount: topup.amount, balance: apiKeyBalance(topup.api_key_id) });
  if (!topup.provider_ref)
    return res.json({ status: topup.status, amount: topup.amount, balance: apiKeyBalance(topup.api_key_id) });
  try {
    const trx = await getTransaction(topup.provider_ref);
    if (trx.status === 'paid') {
      // Hanya satu pemanggil yang boleh menambah saldo (cek juga dipakai webhook).
      const updated = run(
        "UPDATE api_key_topups SET status = 'paid', paid_at = datetime('now') WHERE id = ? AND status != 'paid'",
        [topup.id]
      );
      if (updated.changes)
        creditApiKeyBalance(topup.api_key_id, topup.amount, `Top up saldo mitra #${topup.id}`);
      logActivity(req.apiKey.key_prefix, 'api_topup_paid', 'api_key_topups', topup.id, `Saldo +Rp${topup.amount}`);
      return res.json({ status: 'paid', amount: topup.amount, balance: apiKeyBalance(topup.api_key_id) });
    }
    if (trx.status === 'cancelled' || trx.status === 'expired')
      run('UPDATE api_key_topups SET status = ? WHERE id = ?', [trx.status, topup.id]);
    res.json({ status: trx.status, amount: topup.amount, balance: apiKeyBalance(topup.api_key_id) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

reseller.get('/ping', (req, res) => {
  res.json({
    ok: true,
    key: {
      name: req.apiKey.name,
      prefix: req.apiKey.key_prefix,
      rate_limit: req.apiKey.rate_limit
    }
  });
});

reseller.get('/catalog', (req, res) => {
  const { category, q, sort } = req.query;
  const products = productRows({ category, q, sort });
  res.json({ products, count: products.length });
});

reseller.get('/products/:slug', (req, res) => {
  const product = productRows().find((p) => p.slug === req.params.slug);
  if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });
  res.json({ product });
});

reseller.get('/orders', (req, res) => {
  const rows = all(
    `SELECT invoice, customer_name, whatsapp, email, total, payment_method, payment_status, order_status, created_at
     FROM orders WHERE api_key_id = ? ORDER BY id DESC LIMIT 50`,
    [req.apiKey.id]
  );
  res.json({ orders: rows, count: rows.length });
});

reseller.get('/orders/:invoice', (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice).toUpperCase()]);
  if (!order || Number(order.api_key_id) !== Number(req.apiKey.id))
    return res.status(404).json({ error: 'Pesanan tidak ditemukan untuk API key ini.' });
  // Pesanan mitra langsung lunas dari saldo, jadi cukup pastikan data akun terkirim.
  const fresh = ensureDelivered(order);
  res.json({ order: resellerOrderPayload(req, fresh) });
});

/**
 * Buat pesanan otomatis. Pembayaran ke pelanggan mitra tetap memakai gateway
 * milik mitra sendiri; di sisi toko ini pesanan langsung dipotong dari saldo
 * deposit mitra. Saldo habis -> 402 dengan kode SALDO_HABIS.
 */
reseller.post('/orders', (req, res) => {
  const key = req.apiKey;
  const { variant_id, name, whatsapp, email, notes, idempotency_key } = req.body || {};

  const phone = normPhone(whatsapp);
  if (!phone) return res.status(400).json({ error: 'Nomor WhatsApp tidak valid. Contoh: 081234567890.' });
  const customerName = String(name || '').trim();
  if (customerName.length < 2) return res.status(400).json({ error: 'Nama pemesan minimal 2 karakter.' });
  const orderEmail = String(email || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(orderEmail))
    return res.status(400).json({ error: 'Email pembeli wajib diisi dan valid.' });
  if (orderEmail.length > 190) return res.status(400).json({ error: 'Alamat email terlalu panjang.' });

  // Idempotency dipisah per kunci API supaya mitra berbeda tidak saling bentrok.
  const rawKey = idempotency_key ? String(idempotency_key).slice(0, 60) : null;
  const scopedKey = rawKey ? `api${key.id}:${rawKey}` : null;
  if (scopedKey) {
    const dup = get('SELECT * FROM orders WHERE idempotency_key = ?', [scopedKey]);
    if (dup)
      return res.status(200).json({
        duplicate: true,
        order: resellerOrderPayload(req, ensureDelivered(dup)),
        access_token: dup.access_token,
        balance: apiKeyBalance(key.id)
      });
  }

  const variant = get(
    `SELECT v.*, p.name AS product_name, p.is_active AS product_active
     FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
    [Number(variant_id)]
  );
  if (!variant || !variant.is_active || !variant.product_active)
    return res.status(404).json({ error: 'Paket produk tidak tersedia.' });
  if (variant.price == null) return res.status(400).json({ error: 'Harga paket belum siap. Hubungi admin.' });
  if (variant.melostore_sku)
    return res.status(400).json({
      error:
        'Paket ini butuh ID tujuan pelanggan, jadi belum bisa dipesan lewat API mitra. Silakan pesan lewat halaman toko.'
    });
  if (variant.stock <= 0) return res.status(409).json({ error: 'Stok paket ini sedang habis.' });

  const saldo = apiKeyBalance(key.id);
  const price = Number(variant.price);
  if (saldo < price)
    return res.status(402).json({
      error: `Saldo tidak cukup. Harga Rp${price}, saldo Anda Rp${saldo}. Silakan top up saldo dulu ke admin.`,
      code: 'SALDO_HABIS',
      balance: saldo,
      price,
      kurang: price - saldo
    });

  let created;
  try {
    created = createOrderRecord({
      variant,
      phone,
      customerName,
      orderEmail,
      notes,
      method: { id: 'saldo' },
      idempotencyKey: scopedKey,
      userId: null,
      apiKeyId: key.id
    });
  } catch (err) {
    if (err?.code === 'INSUFFICIENT_BALANCE') {
      const now = apiKeyBalance(key.id);
      return res.status(402).json({
        error: `Saldo tidak cukup. Harga Rp${price}, saldo Anda Rp${now}. Silakan top up saldo dulu ke admin.`,
        code: 'SALDO_HABIS',
        balance: now,
        price,
        kurang: Math.max(0, price - now)
      });
    }
    if (String(err?.message || '').includes('UNIQUE') && scopedKey) {
      const dup = get('SELECT * FROM orders WHERE idempotency_key = ?', [scopedKey]);
      if (dup)
        return res.status(200).json({
          duplicate: true,
          order: resellerOrderPayload(req, ensureDelivered(dup)),
          access_token: dup.access_token,
          balance: apiKeyBalance(key.id)
        });
    }
    console.error(err);
    return res.status(500).json({ error: 'Gagal membuat pesanan. Coba lagi.' });
  }

  const { orderId, invoice, accessToken } = created;
  logActivity(
    key.key_prefix,
    'api_order_created',
    'orders',
    invoice,
    `${variant.product_name} — ${variant.name} (Rp${created.price})`
  );

  // Sudah lunas dari saldo: kirim data akun sekarang juga.
  void fulfillAmOrder(invoice);
  const order = ensureDelivered(get('SELECT * FROM orders WHERE id = ?', [orderId]));
  res.status(201).json({
    order: resellerOrderPayload(req, order),
    access_token: accessToken,
    balance: apiKeyBalance(key.id)
  });
});

app.use('/api/v1', reseller);

/* ----------------------------- wallet / saldo ----------------------------- */

app.get('/api/wallet', (req, res) => {
  const user = readUserSession(req);
  if (!user) return res.status(401).json({ error: 'Masuk dulu untuk melihat saldo.' });
  const balance = walletBalance(user.user_id);
  const ledger = all(
    'SELECT * FROM wallet_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 50',
    [user.user_id]
  );
  const topups = all(
    'SELECT id, amount, status, provider_ref, created_at, paid_at FROM wallet_topups WHERE user_id = ? ORDER BY id DESC LIMIT 20',
    [user.user_id]
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ balance, ledger, topups });
});

app.post('/api/wallet/topup', async (req, res) => {
  const user = readUserSession(req);
  if (!user) return res.status(401).json({ error: 'Masuk dulu untuk top up saldo.' });
  const amount = Math.round(Number(req.body?.amount));
  if (!Number.isInteger(amount) || amount < 1000)
    return res.status(400).json({ error: 'Nominal top up minimal Rp1.000.' });
  if (amount > 10000000)
    return res.status(400).json({ error: 'Nominal top up maksimal Rp10.000.000.' });
  if (!kipayConfig().enabled)
    return res.status(503).json({ error: 'Pembayaran KiPay belum dikonfigurasi admin.' });
  const ins = run('INSERT INTO wallet_topups (user_id, amount, status) VALUES (?, ?, ?)', [
    user.user_id,
    amount,
    'pending'
  ]);
  const topupId = Number(ins.lastInsertRowid);
  try {
    const charge = await createTransaction({
      amount,
      note: `Top up saldo #${topupId}`,
      partnerReferenceNo: `SALDO-${topupId}`
    });
    run('UPDATE wallet_topups SET provider_ref = ?, qr_payload = ? WHERE id = ?', [
      charge.trx_id,
      charge.qr_payload || null,
      topupId
    ]);
    logActivity(user.email, 'wallet_topup_created', 'wallet_topups', topupId, `Top up Rp${amount} — KiPay ${charge.trx_id}`);
    res.status(201).json({ topup_id: topupId, payment: charge });
  } catch (err) {
    run("UPDATE wallet_topups SET status = 'failed' WHERE id = ?", [topupId]);
    res.status(502).json({ error: `Gagal membuat pembayaran top up: ${err.message}` });
  }
});

app.get('/api/wallet/topup/:id/check', async (req, res) => {
  const user = readUserSession(req);
  if (!user) return res.status(401).json({ error: 'Masuk dulu.' });
  const topup = get('SELECT * FROM wallet_topups WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    user.user_id
  ]);
  if (!topup) return res.status(404).json({ error: 'Top up tidak ditemukan.' });
  if (topup.status === 'paid')
    return res.json({ status: 'paid', balance: walletBalance(user.user_id) });
  if (!topup.provider_ref)
    return res.json({ status: topup.status, balance: walletBalance(user.user_id) });
  try {
    const trx = await getTransaction(topup.provider_ref);
    if (trx.status === 'paid') {
      creditWallet(user.user_id, topup.amount, {
        reason: `Top up saldo #${topup.id}`,
        refType: 'topup',
        refId: topup.id,
        actor: 'kipay',
        idempotencyKey: `topup:${topup.id}`
      });
      run("UPDATE wallet_topups SET status = 'paid', paid_at = datetime('now') WHERE id = ?", [topup.id]);
      logActivity(user.email, 'wallet_topup_paid', 'wallet_topups', topup.id, `Saldo bertambah Rp${topup.amount}`);
      return res.json({ status: 'paid', balance: walletBalance(user.user_id) });
    }
    if (trx.status === 'cancelled' || trx.status === 'expired')
      run('UPDATE wallet_topups SET status = ? WHERE id = ?', [trx.status, topup.id]);
    return res.json({ status: trx.status, balance: walletBalance(user.user_id) });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.get('/api/wallet/topup/:id/qr.png', async (req, res) => {
  const user = readUserSession(req);
  if (!user) return res.status(401).end();
  const topup = get('SELECT * FROM wallet_topups WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    user.user_id
  ]);
  if (!topup || !topup.qr_payload) return res.status(404).end();
  try {
    const buf = await renderQrPng(topup.qr_payload);
    res.setHeader('Content-Type', 'image/png');
    res.send(buf);
  } catch (err) {
    res.status(500).end();
  }
});

/* ------------------------------ donasi BESTeh --------------------------- */

const donationLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  message: 'Terlalu banyak donasi dibuat dari jaringan ini. Coba lagi nanti ya.'
});

// Batasi pengecekan status ke KiPay per donasi supaya tidak spam.
const donationSyncTimes = new Map();

function donationPayload(donation) {
  return {
    public_id: donation.public_id,
    name: donation.name,
    amount: donation.amount,
    status: donation.status,
    qr_url: donation.qr_payload ? `/api/donations/${donation.public_id}/qr.png` : null,
    expires_at: donation.expires_at,
    paid_at: donation.paid_at,
    created_at: donation.created_at
  };
}

/** Tanya ulang status ke KiPay (sumber kebenaran), lalu simpan hasilnya. */
async function syncDonation(donation) {
  if (!donation || donation.status !== 'pending' || !donation.provider_ref) return donation;
  const last = donationSyncTimes.get(donation.id) || 0;
  if (Date.now() - last < 2500) return donation;
  donationSyncTimes.set(donation.id, Date.now());
  try {
    const trx = await getTransaction(donation.provider_ref);
    if (trx.status === 'paid') {
      const updated = run(
        "UPDATE donations SET status = 'paid', paid_at = datetime('now') WHERE id = ? AND status != 'paid'",
        [donation.id]
      );
      if (updated.changes)
        logActivity('kipay', 'donation_paid', 'donations', String(donation.id), `Donasi Rp${donation.amount} — ${donation.name}`);
    } else if (trx.status === 'cancelled' || trx.status === 'expired') {
      run('UPDATE donations SET status = ? WHERE id = ?', [trx.status, donation.id]);
    }
  } catch {
    /* biarkan pending, dicoba lagi saat dicek berikutnya */
  }
  return get('SELECT * FROM donations WHERE id = ?', [donation.id]);
}

app.post('/api/donations', donationLimiter, async (req, res) => {
  const amount = Math.round(Number(req.body?.amount));
  if (!Number.isInteger(amount) || amount < 1000)
    return res.status(400).json({ error: 'Nominal donasi minimal Rp1.000.' });
  if (amount > 10000000)
    return res.status(400).json({ error: 'Nominal donasi maksimal Rp10.000.000.' });
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (name.length < 2)
    return res.status(400).json({ error: 'Isi nama donatur dulu, minimal 2 karakter.' });
  const whatsapp = String(req.body?.whatsapp || '').replace(/[\s-]/g, '').slice(0, 20);
  if (whatsapp && !/^(\+?62|0)8[0-9]{7,12}$/.test(whatsapp))
    return res.status(400).json({ error: 'Nomor WhatsApp belum valid. Contoh: 081234567890.' });
  const message = String(req.body?.message || '').trim().slice(0, 300);
  if (!kipayConfig().enabled)
    return res
      .status(503)
      .json({ error: 'Pembayaran QRIS otomatis belum aktif. Kirim donasi lewat email atau WhatsApp admin ya.' });

  const publicId = randomToken(9);
  const ins = run(
    'INSERT INTO donations (public_id, name, whatsapp, message, amount, status) VALUES (?, ?, ?, ?, ?, ?)',
    [publicId, name, whatsapp || null, message || null, amount, 'pending']
  );
  const id = Number(ins.lastInsertRowid);

  try {
    // partnerReferenceNo = DONASI-<id>: idempotency boundary di sisi KiPay.
    const charge = await createTransaction({
      amount,
      note: `Donasi BESTeh #${id}`,
      partnerReferenceNo: `DONASI-${id}`
    });
    run(
      'UPDATE donations SET provider_ref = ?, qr_payload = ?, expires_at = ? WHERE id = ?',
      [
        charge.trx_id,
        charge.qr_payload ?? null,
        charge.expires_at ? kipayTimeToWib(charge.expires_at) : null,
        id
      ]
    );
    logActivity(name, 'donation_created', 'donations', String(id), `Donasi Rp${amount} — KiPay ${charge.trx_id}`);
    const donation = get('SELECT * FROM donations WHERE id = ?', [id]);
    res.status(201).json({ donation: donationPayload(donation) });
  } catch (err) {
    run("UPDATE donations SET status = 'failed' WHERE id = ?", [id]);
    res.status(502).json({ error: `Gagal membuat QRIS donasi: ${err.message}` });
  }
});

app.get('/api/donations/:publicId', async (req, res) => {
  const donation = await syncDonation(
    get('SELECT * FROM donations WHERE public_id = ?', [String(req.params.publicId || '')])
  );
  if (!donation) return res.status(404).json({ error: 'Donasi tidak ditemukan.' });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ donation: donationPayload(donation) });
});

app.get('/api/donations/:publicId/qr.png', async (req, res) => {
  const donation = get('SELECT * FROM donations WHERE public_id = ?', [String(req.params.publicId || '')]);
  if (!donation || !donation.qr_payload) return res.status(404).end();
  try {
    const buf = await renderQrPng(donation.qr_payload);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.send(buf);
  } catch {
    res.status(500).end();
  }
});

/* ----------------------------- admin wallet ----------------------------- */

app.get('/api/admin/wallets', requireAdmin, (req, res) => {
  const rows = all(
    `SELECT u.id, u.name, u.email, COALESCE(w.balance, 0) AS balance, w.updated_at
     FROM users u LEFT JOIN wallets w ON w.user_id = u.id
     ORDER BY u.id DESC`
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(rows);
});

app.post('/api/admin/wallets/:userId/adjust', requireAdmin, (req, res) => {
  const uid = Number(req.params.userId);
  const amount = Math.round(Number(req.body?.amount));
  const note = String(req.body?.note || '').slice(0, 200);
  const user = get('SELECT id, email FROM users WHERE id = ?', [uid]);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan.' });
  if (!Number.isInteger(amount) || amount === 0)
    return res.status(400).json({ error: 'Nominal penyesuaian tidak valid.' });
  const admin = getAdmin(req);
  try {
    if (amount > 0) {
      creditWallet(uid, amount, {
        reason: note || 'Penambahan saldo oleh admin',
        refType: 'admin',
        actor: admin?.username || 'admin'
      });
    } else {
      debitWallet(uid, -amount, {
        reason: note || 'Pengurangan saldo oleh admin',
        refType: 'admin',
        actor: admin?.username || 'admin'
      });
    }
    logActivity(admin?.username || 'admin', 'wallet_adjust', 'wallets', uid, `${amount > 0 ? '+' : ''}${amount} — ${note || '-'}`);
    res.json({ ok: true, balance: walletBalance(uid) });
  } catch (e) {
    if (e.code === 'INSUFFICIENT_BALANCE')
      return res.status(400).json({ error: e.message });
    res.status(500).json({ error: e.message });
  }
});

// Tambah saldo berdasarkan email (fallback manual). Email yang belum ada
// otomatis disimpan sebagai akun pelanggan baru.
app.post('/api/admin/wallets/by-email', requireAdmin, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const amount = Math.round(Number(req.body?.amount));
  const note = String(req.body?.note || '').slice(0, 200);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return res.status(400).json({ error: 'Email tidak valid.' });
  if (!Number.isInteger(amount) || amount <= 0)
    return res.status(400).json({ error: 'Nominal harus bilangan positif.' });
  let user = get('SELECT * FROM users WHERE lower(email) = ?', [email]);
  if (!user) {
    const ins = run("INSERT INTO users (email, name, role) VALUES (?, ?, 'customer')", [email, email.split('@')[0]]);
    user = get('SELECT * FROM users WHERE id = ?', [Number(ins.lastInsertRowid)]);
  }
  const admin = getAdmin(req);
  try {
    creditWallet(user.id, amount, {
      reason: note || 'Penambahan saldo manual (by email)',
      refType: 'admin_email',
      actor: admin?.username || 'admin'
    });
    logActivity(admin?.username || 'admin', 'wallet_adjust_email', 'wallets', user.id, `${email} +${amount} — ${note || '-'}`);
    res.json({ ok: true, user_id: user.id, email: user.email, balance: walletBalance(user.id) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/orders/:invoice', (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice).toUpperCase()]);
  if (!order) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  const access = canAccessOrder(req, order);
  if (!access.ok) return denyOrder(res);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(orderDetail(ensureDelivered(order)));
});

// Pembeli menekan "Konfirmasi selesai" setelah akun/OTP berhasil dipakai.
app.post('/api/orders/:invoice/confirm', (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice || '').toUpperCase()]);
  if (!order) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  if (!canAccessOrder(req, order).ok) return denyOrder(res);
  if (order.payment_status !== 'paid')
    return res.status(400).json({ error: 'Pesanan belum lunas, belum bisa dikonfirmasi.' });
  if (['cancelled', 'failed'].includes(order.order_status))
    return res.status(400).json({ error: 'Pesanan ini sudah dibatalkan atau gagal.' });
  if (order.order_status === 'completed')
    return res.json({ ok: true, already: true, order: orderDetail(order) });
  const deliveries = orderDeliveries(order);
  if (!deliveries.length)
    return res.status(400).json({ error: 'Akun untuk pesanan ini belum dikirim.' });
  run(
    `UPDATE orders SET order_status = 'completed',
       buyer_confirmed_at = datetime('now'),
       delivery_note = COALESCE(NULLIF(delivery_note, ''), ?),
       updated_at = datetime('now') WHERE id = ?`,
    ['Pembeli sudah mengonfirmasi pesanan diterima dan akun berhasil dipakai.', order.id]
  );
  logActivity('customer', 'order_confirmed', 'orders', order.invoice, 'Pembeli mengonfirmasi pesanan selesai');
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ ok: true, order: orderDetail(get('SELECT * FROM orders WHERE id = ?', [order.id])) });
});

// Riwayat pesanan selalu berasal dari sesi login, bukan dari nomor WhatsApp
// yang bisa dikirim siapa saja lewat query string.
app.get('/api/orders', (req, res) => {
  const user = readUserSession(req);
  if (!user)
    return res.status(401).json({ error: 'Masuk dulu untuk melihat riwayat pesananmu.' });
  const orders = all('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 50', [user.user_id]);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(orders.map(orderDetail));
});

function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Kartu pesanan: halaman HTML rapi yang bisa diunduh & dicetak jadi PDF.
app.get('/api/orders/:invoice/kartu', (req, res) => {
  const invoice = String(req.params.invoice || '').toUpperCase();
  const found = get('SELECT * FROM orders WHERE invoice = ?', [invoice]);
  if (!found) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  if (!canAccessOrder(req, found).ok) return denyOrder(res);
  const order = ensureDelivered(found);
  if (order.payment_status !== 'paid')
    return res.status(403).json({ error: 'Kartu pesanan tersedia setelah pembayaran lunas.' });

  const detail = orderDetail(order);
  const item = detail.items[0];
  const akun = detail.deliveries
    .map((d) => {
      const catatan = d.note ? `<div class="row"><span>Catatan</span><strong>${escHtml(d.note)}</strong></div>` : '';
      if (d.login_type === 'invite')
        return `
      <div class="akun">
        <div class="row"><span>Undangan</span><strong>Dikirim admin lewat chat</strong></div>
        <div class="row"><span>Email tujuan</span><strong>${escHtml(d.email || detail.email || '—')}</strong></div>
        ${catatan}
      </div>`;
      if (d.link)
        return `
      <div class="akun">
        <div class="row"><span>Link akses</span><strong class="mono">${escHtml(d.link)}</strong></div>
        ${catatan}
      </div>`;
      if (d.login_type === 'otp')
        return `
      <div class="akun">
        <div class="row"><span>Email</span><strong>${escHtml(d.email || '—')}</strong></div>
        <div class="row"><span>Login</span><strong>Masukkan email ini di aplikasi, lalu ambil kode OTP dari halaman pesanan</strong></div>
        ${catatan}
      </div>`;
      return `
      <div class="akun">
        <div class="row"><span>Email</span><strong>${escHtml(d.email || '—')}</strong></div>
        <div class="row"><span>Password</span><strong class="mono">${escHtml(d.password || '—')}</strong></div>
        ${catatan}
      </div>`;
    })
    .join('');

  const html = `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><title>Kartu Pesanan ${escHtml(invoice)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:28px;background:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a}
  .card{max-width:620px;margin:0 auto;background:#fff;border:1px solid #e4e9f2;border-radius:18px;overflow:hidden}
  .top{display:flex;justify-content:space-between;align-items:center;padding:20px 24px;border-bottom:1px solid #eef2f8}
  .brand{font-weight:800;font-size:17px;letter-spacing:-.02em}
  .brand small{display:block;font-weight:500;color:#6b7a90;font-size:11px;letter-spacing:.14em;text-transform:uppercase}
  .pill{background:#eff6ff;color:#1d4ed8;border:1px solid #dbeafe;border-radius:999px;padding:4px 12px;font-size:12px;font-weight:700}
  .body{padding:22px 24px}
  h1{font-size:19px;margin:0 0 4px}
  .sub{color:#6b7a90;font-size:12px;margin:0 0 18px}
  .prod{display:flex;gap:12px;align-items:center;background:#f8fafc;border:1px solid #eef2f8;border-radius:14px;padding:12px 14px;margin-bottom:16px}
  .prod img{width:44px;height:44px;border-radius:12px;object-fit:cover;background:#fff;border:1px solid #e6ebf3}
  .prod .t{font-weight:700;font-size:14px} .prod .d{color:#6b7a90;font-size:12px}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;margin-bottom:16px}
  .k{color:#6b7a90;font-size:11px;text-transform:uppercase;letter-spacing:.06em}
  .v{font-weight:600;font-size:13px;word-break:break-word}
  .akun{border:1px solid #dbeafe;background:#f5f9ff;border-radius:14px;padding:12px 14px;margin-bottom:10px}
  .akun .row{display:flex;justify-content:space-between;gap:14px;padding:5px 0;font-size:13px;border-bottom:1px dashed #dbeafe}
  .akun .row:last-child{border-bottom:0}
  .akun span{color:#5b6b82}
  .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
  .total{display:flex;justify-content:space-between;align-items:center;border-top:1px solid #eef2f8;margin-top:14px;padding-top:14px;font-weight:800;font-size:16px}
  .note{margin:16px 0 0;padding:12px 14px;background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;color:#9a3412;font-size:12px;line-height:1.5}
  .foot{padding:14px 24px 22px;color:#7c8ba1;font-size:11px;text-align:center}
  @media print{body{background:#fff;padding:0}.card{border:0;border-radius:0}}
</style></head>
<body><div class="card">
  <div class="top"><div class="brand">TopNusa Market<small>Kartu pesanan</small></div><span class="pill">LUNAS</span></div>
  <div class="body">
    <h1>${escHtml(item?.product_name || 'Pesanan')}</h1>
    <p class="sub">Invoice <strong class="mono">${escHtml(invoice)}</strong> · ${escHtml(dateIdText(order.created_at))}</p>
    <div class="prod">
      ${detail.deliveries[0]?.product_logo ? `<img src="${escHtml(detail.deliveries[0].product_logo)}" alt="">` : ''}
      <div><div class="t">${escHtml(item?.variant_name || '')}</div><div class="d">${escHtml(item?.duration || 'Sesuai paket')}</div></div>
    </div>
    <div class="grid">
      <div><div class="k">Nama pemesan</div><div class="v">${escHtml(order.customer_name)}</div></div>
      <div><div class="k">WhatsApp</div><div class="v">${escHtml(order.whatsapp)}</div></div>
      <div><div class="k">Email pemesan</div><div class="v">${escHtml(order.email || '—')}</div></div>
      <div><div class="k">Metode bayar</div><div class="v">${order.payment_method === 'kipay' ? 'QRIS via KiPay' : escHtml(order.payment_method)}</div></div>
    </div>
    ${akun || '<div class="note">Data akun sedang disiapkan admin. Hubungi admin dengan menyertakan nomor invoice.</div>'}
    ${order.notes ? `<div class="note">Catatan pesanan: ${escHtml(order.notes)}</div>` : ''}
    <div class="total"><span>Total dibayar</span><span>Rp${Number(order.total || 0).toLocaleString('id-ID')}</span></div>
    <div class="note">Simpan kartu ini. Jangan bagikan email &amp; password ke orang lain. Jika akun bermasalah, hubungi admin dengan menyertakan nomor invoice.</div>
  </div>
  <div class="foot">TopNusa Market · kartu dibuat otomatis dari data pesanan</div>
</div></body></html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `${req.query.inline ? 'inline' : 'attachment'}; filename="Kartu-${invoice}.html"`
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(html);
});

function dateIdText(value) {
  if (!value) return '';
  const d = new Date(String(value).replace(' ', 'T') + (String(value).includes('Z') ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })} WIB`;
}

/* --------------------------- auth pelanggan ---------------------------- */

function safeNext(value) {
  const next = String(value || '');
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/api/')) return '/';
  return next.slice(0, 200);
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.user_id ?? user.id,
    name: user.name,
    email: user.email,
    picture: user.picture || null,
    role: user.role || 'customer',
    created_at: user.created_at,
    last_login_at: user.last_login_at
  };
}

/**
 * Simpan/perbarui akun Google. Identitas unik = sub Google; email hanya dipakai
 * untuk mencocokkan akun lama. Role admin dihitung ulang dari whitelist server,
 * tidak pernah dari kiriman frontend.
 */
function upsertGoogleUser(profile) {
  const sub = String(profile.sub || '').trim();
  const email = String(profile.email || '').trim().toLowerCase();
  if (!sub || !email) {
    const err = new Error('Akun Google tidak mengirim email.');
    err.code = 'GOOGLE_NO_EMAIL';
    throw err;
  }
  const role = isAdminEmail(email) ? 'admin' : 'customer';
  const name = profile.name || email;
  const picture = profile.picture || null;
  let user = get('SELECT * FROM users WHERE google_sub = ?', [sub]);
  if (!user) user = get('SELECT * FROM users WHERE lower(email) = ?', [email]);

  if (user) {
    if (user.status !== 'active') {
      const err = new Error('Akun ini sedang dinonaktifkan. Hubungi admin.');
      err.code = 'USER_BLOCKED';
      throw err;
    }
    run(
      `UPDATE users SET google_sub = ?, email = ?, name = ?, picture = ?, role = ?, last_login_at = datetime('now'), last_active_at = datetime('now')
       WHERE id = ?`,
      [sub, email, name, picture, role, user.id]
    );
    return get('SELECT * FROM users WHERE id = ?', [user.id]);
  }

  const inserted = run(
    "INSERT INTO users (google_sub, email, name, picture, role, last_login_at, last_active_at, chat_code) VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'), ?)",
    [sub, email, name, picture, role, generateChatCode()]
  );
  return get('SELECT * FROM users WHERE id = ?', [Number(inserted.lastInsertRowid)]);
}

/** Login Google tersedia bila Client ID sudah diisi (tombol Google / redirect). */
function googleLoginEnabled() {
  return Boolean(googleClientId());
}

app.get('/api/auth/me', (req, res) => {
  const session = readUserSession(req);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({
    user: session ? publicUser(session) : null,
    admin: getAdmin(req) || null,
    google_login_enabled: googleLoginEnabled(),
    google_client_id: googleClientId() || null,
    otp_enabled: resendConfig().enabled,
    login_enabled: googleLoginEnabled() || resendConfig().enabled
  });
});

/**
 * Login Google lewat tombol resmi Google Identity Services.
 * Browser mengirim ID token; server memverifikasi tanda tangan, issuer, dan
 * audience-nya, jadi client secret tidak dibutuhkan.
 */
app.post('/api/auth/google/credential', loginLimiter, async (req, res) => {
  const clientId = googleClientId();
  if (!clientId)
    return res.status(503).json({ error: 'Login Google belum aktif. Admin perlu mengisi GOOGLE_CLIENT_ID di file .env.' });
  const credential = String(req.body?.credential || '').trim();
  if (!credential) return res.status(400).json({ error: 'Token Google tidak diterima. Coba lagi.' });
  try {
    const profile = await verifyGoogleIdToken(credential, { clientId });
    const user = upsertGoogleUser(profile);
    createUserSession(res, req, user.id);
    logActivity(user.email, 'login_success', 'users', user.id, 'Login Google');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, user: publicUser(get('SELECT * FROM users WHERE id = ?', [user.id])) });
  } catch (err) {
    console.error('[google]', err.message);
    logActivity('system', 'login_failed', 'users', null, `Google: ${err.message}`);
    const blocked = err.code === 'USER_BLOCKED';
    res
      .status(blocked ? 403 : 401)
      .json({ error: blocked ? err.message : 'Login Google gagal diverifikasi. Coba lagi atau hubungi admin.' });
  }
});

app.get('/api/auth/google/start', loginLimiter, (req, res) => {
  const cfg = googleConfig();
  if (!cfg.enabled)
    return res.status(503).json({
      error: `Login Google belum aktif. Admin perlu mengisi ${cfg.missing.join(', ')} di file .env.`
    });
  const state = randomToken(24);
  const nonce = randomToken(24);
  setOAuthCookie(res, { state, nonce, next: safeNext(req.query.next) });
  res.redirect(buildAuthUrl({ state, nonce }));
});

app.get('/api/auth/google/callback', loginLimiter, async (req, res) => {
  const cfg = googleConfig();
  const stateCookie = readOAuthCookie(req);
  clearOAuthCookie(res);
  const fail = (message) => res.redirect(`/masuk?error=${encodeURIComponent(message)}`);

  if (!cfg.enabled) return fail('Login Google belum dikonfigurasi admin.');
  if (req.query.error) return fail('Login Google dibatalkan.');
  const code = String(req.query.code || '');
  const state = String(req.query.state || '');
  if (!code) return fail('Kode otorisasi Google tidak diterima.');
  if (!stateCookie || !tokenMatches(state, stateCookie.state))
    return fail('Sesi login Google kedaluwarsa. Coba lagi.');

  try {
    const tokens = await exchangeCode(code);
    const profile = await verifyGoogleIdToken(tokens.id_token, { nonce: stateCookie.nonce });
    const user = upsertGoogleUser(profile);
    createUserSession(res, req, user.id);
    logActivity(user.email, 'login_success', 'users', user.id, 'Login Google');
    const next = stateCookie.next || '/';
    if (next.startsWith('/admin') && user.role !== 'admin') {
      return res.redirect('/login/admin/cekadmin?error=not_admin');
    }
    res.redirect(next);
  } catch (err) {
    console.error('[google]', err.message);
    logActivity('system', 'login_failed', 'users', null, `Google: ${err.message}`);
    return fail(
      err.code === 'USER_BLOCKED'
        ? err.message
        : 'Login Google gagal diverifikasi. Coba lagi atau hubungi admin.'
    );
  }
});

/* --------------------------- OTP (email) login --------------------------- */

// Rate limiter khusus permintaan OTP (lebih ketat).
const otpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  message: 'Terlalu banyak permintaan kode. Tunggu beberapa menit lalu coba lagi.'
});

const PASSWORD_MIN = 8;
const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());

// Blokir email sekali pakai (temp email) saat pendaftaran.
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com','guerrillamail.com','10minutemail.com','tempmail.com','throwaway.email',
  'yopmail.com','trashmail.com','fakeinbox.com','sharklasers.com','getnada.com','maildrop.cc',
  'dispostable.com','temp-mail.org','emailondeck.com','mintemail.com','mohmal.com','mailnesia.com'
]);
const isDisposableEmail = (value) => {
  const domain = String(value || '').trim().toLowerCase().split('@')[1] || '';
  return DISPOSABLE_EMAIL_DOMAINS.has(domain);
};

function otpSendError(res, err) {
  if (err.code === 'RESEND_NOT_CONFIGURED')
    return res.status(503).json({ error: 'Login email belum aktif. Admin perlu mengisi RESEND_API_KEY di .env.' });
  console.error('[otp]', err.message);
  // Resend mode testing: hanya bisa kirim ke email pemilik akun.
  if (String(err.message || '').includes('You can only send testing emails')) {
    return res.status(400).json({
      error:
        'Email tujuan belum bisa menerima kode. Untuk mengirim ke semua pelanggan, verifikasi domain di resend.com/domains lalu set RESEND_FROM_EMAIL di .env (mis. noreply@domainmu.com).'
    });
  }
  return res.status(502).json({ error: 'Gagal mengirim kode. Coba lagi nanti.' });
}

/** Daftar: email harus belum terdaftar, lalu verifikasi OTP. */
app.post('/api/auth/register/request', otpLimiter, async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!validEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
  if (isDisposableEmail(email)) return res.status(400).json({ error: 'Email sekali pakai (temp email) tidak diperbolehkan. Gunakan email permanen.' });
  if (name.length < 2) return res.status(400).json({ error: 'Nama minimal 2 karakter.' });
  if (password.length < PASSWORD_MIN)
    return res.status(400).json({ error: `Password minimal ${PASSWORD_MIN} karakter.` });
  if (findUserByEmail(email))
    return res.status(409).json({ error: 'Kamu sudah terdaftar. Silakan masuk.' });
  // Password disimpan sementara di server (hash), jadi halaman boleh reload
  // saat membuka aplikasi email tanpa kehilangan data pendaftaran.
  savePendingRegistration({ email, name, passwordHash: hashPassword(password) });
  try {
    await createOtp(email, req.ip, 'register');
    res.json({ ok: true, message: 'Kode verifikasi pendaftaran sudah dikirim ke email kamu.' });
  } catch (err) {
    return otpSendError(res, err);
  }
});

app.post('/api/auth/register/resend', otpLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
  if (isDisposableEmail(email)) return res.status(400).json({ error: 'Email sekali pakai (temp email) tidak diperbolehkan. Gunakan email permanen.' });
  if (!getPendingRegistration(email))
    return res.status(400).json({ error: 'Sesi pendaftaran tidak ditemukan. Silakan ulangi pendaftaran.' });
  try {
    await createOtp(email, req.ip, 'register');
    res.json({ ok: true, message: 'Kode verifikasi pendaftaran sudah dikirim ulang.' });
  } catch (err) {
    return otpSendError(res, err);
  }
});

app.post('/api/auth/register/verify', otpLimiter, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  if (!validEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
  if (findUserByEmail(email))
    return res.status(409).json({ error: 'Kamu sudah terdaftar. Silakan masuk.' });
  const pending = getPendingRegistration(email);
  if (!pending)
    return res.status(400).json({ error: 'Sesi pendaftaran tidak ditemukan. Silakan ulangi pendaftaran.' });
  if (!consumeOtp(email, code, 'register')) {
    logActivity(email, 'register_failed', 'users', null, 'OTP pendaftaran salah atau kedaluwarsa');
    return res.status(401).json({ error: 'Kode tidak valid atau sudah kedaluwarsa.' });
  }
  const user = createUserWithPassword({
    email,
    name: pending.name,
    passwordHash: pending.password_hash
  });
  deletePendingRegistration(email);
  if (isAdminEmail(email)) retirePasswordAdmins(email, 'admin email baru mendaftar');
  createUserSession(res, req, user.id);
  logActivity(user.email, 'register_success', 'users', user.id, 'Daftar akun email + password');
  res.json({ ok: true, user: publicUser(user) });
});

/** Masuk: email + password, lalu verifikasi 2 langkah lewat OTP email. */
app.post('/api/auth/login/start', otpLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!validEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
  if (!password) return res.status(400).json({ error: 'Password wajib diisi.' });
  const user = findUserByEmail(email);
  if (!user) return res.status(404).json({ error: 'Email belum terdaftar. Silakan daftar terlebih dahulu.' });
  if (user.status !== 'active') return res.status(403).json({ error: 'Akun ini sedang dinonaktifkan. Hubungi admin.' });
  if (!user.password_hash)
    return res.status(400).json({
      error: 'Akun ini belum memiliki password. Gunakan halaman Lupa Password untuk membuat password.'
    });
  if (!verifyPassword(password, user.password_hash)) {
    logActivity(email, 'login_failed', 'users', user.id, 'Password salah');
    return res.status(401).json({ error: 'Email atau password salah.' });
  }
  try {
    await createOtp(email, req.ip, 'login');
    res.json({ ok: true, message: 'Kode verifikasi 2 langkah sudah dikirim ke email kamu.' });
  } catch (err) {
    return otpSendError(res, err);
  }
});

// Kirim ulang kode 2 langkah tanpa meminta password lagi. Hanya berlaku bila
// sudah ada kode login aktif untuk email tersebut (hasil password yang benar).
app.post('/api/auth/login/resend', otpLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
  const user = findUserByEmail(email);
  if (!user || user.status !== 'active') return res.status(404).json({ error: 'Sesi login tidak ditemukan.' });
  const active = get(
    "SELECT expires_at, used FROM otp_codes WHERE email = ? AND purpose = 'login' ORDER BY id DESC LIMIT 1",
    [email]
  );
  if (!active || active.used || !active.expires_at || Date.parse(active.expires_at) < Date.now())
    return res.status(400).json({ error: 'Sesi login tidak ditemukan. Silakan masuk ulang.' });
  try {
    await createOtp(email, req.ip, 'login');
    res.json({ ok: true, message: 'Kode verifikasi 2 langkah sudah dikirim ulang.' });
  } catch (err) {
    return otpSendError(res, err);
  }
});

app.post('/api/auth/login/verify', otpLimiter, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const user = findUserByEmail(email);
  if (!user || user.status !== 'active') {
    logActivity(email || 'unknown', 'login_failed', 'users', null, 'OTP login ditolak');
    return res.status(401).json({ error: 'Kode tidak valid atau sudah kedaluwarsa.' });
  }
  if (!consumeOtp(email, code, 'login')) {
    logActivity(email, 'login_failed', 'users', user.id, 'OTP 2 langkah salah atau kedaluwarsa');
    return res.status(401).json({ error: 'Kode tidak valid atau sudah kedaluwarsa.' });
  }
  // Role dihitung ulang dari daftar admin terkini, supaya email yang baru
  // diundang lewat dashboard langsung berstatus admin setelah login.
  run("UPDATE users SET role = ?, last_login_at = datetime('now'), last_active_at = datetime('now') WHERE id = ?", [
    isAdminEmail(email) ? 'admin' : 'customer',
    user.id
  ]);
  if (isAdminEmail(email)) retirePasswordAdmins(email, 'admin email berhasil login OTP');
  createUserSession(res, req, user.id);
  logActivity(user.email, 'login_success', 'users', user.id, 'Login email + password + OTP 2 langkah');
  res.json({ ok: true, user: publicUser(user) });
});

/** Lupa password: kirim OTP, lalu atur password baru. */
app.post('/api/auth/password/request', otpLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
  const user = findUserByEmail(email);
  if (!user) return res.status(404).json({ error: 'Email belum terdaftar.' });
  if (user.status !== 'active') return res.status(403).json({ error: 'Akun ini sedang dinonaktifkan. Hubungi admin.' });
  try {
    await createOtp(email, req.ip, 'reset');
    res.json({ ok: true, message: 'Kode reset password sudah dikirim ke email kamu.' });
  } catch (err) {
    return otpSendError(res, err);
  }
});

app.post('/api/auth/password/reset', otpLimiter, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const code = String(req.body?.code || '').trim();
  if (!validEmail(email)) return res.status(400).json({ error: 'Format email tidak valid.' });
  if (password.length < PASSWORD_MIN)
    return res.status(400).json({ error: `Password minimal ${PASSWORD_MIN} karakter.` });
  const user = findUserByEmail(email);
  if (!user) return res.status(404).json({ error: 'Email belum terdaftar.' });
  if (user.status !== 'active') return res.status(403).json({ error: 'Akun ini sedang dinonaktifkan. Hubungi admin.' });
  if (!consumeOtp(email, code, 'reset')) {
    logActivity(email, 'password_reset_failed', 'users', user.id, 'OTP reset salah atau kedaluwarsa');
    return res.status(401).json({ error: 'Kode tidak valid atau sudah kedaluwarsa.' });
  }
  setUserPassword(user.id, hashPassword(password));
  logActivity(user.email, 'password_reset', 'users', user.id, 'Password diubah lewat OTP email');
  res.json({ ok: true, message: 'Password berhasil diubah. Silakan masuk dengan password baru.' });
});

// Endpoint OTP lama (tanpa password) dinonaktifkan supaya tidak jadi jalur bypass.
app.post('/api/auth/otp/request', (req, res) =>
  res.status(410).json({ error: 'Cara masuk lama sudah tidak dipakai. Silakan gunakan halaman Masuk terbaru.' })
);
app.post('/api/auth/otp/verify', (req, res) =>
  res.status(410).json({ error: 'Cara masuk lama sudah tidak dipakai. Silakan gunakan halaman Masuk terbaru.' })
);

app.post('/api/auth/logout', (req, res) => {
  const session = readUserSession(req);
  destroyUserSession(req, res);
  destroySession(res);
  if (session) logActivity(session.email, 'logout', 'users', session.user_id, 'Keluar dari akun');
  res.json({ ok: true });
});

/* ----------------------------- live chat ------------------------------- */

function ensureChatThread(userId) {
  let thread = get('SELECT * FROM chat_threads WHERE user_id = ?', [userId]);
  if (!thread) {
    run('INSERT INTO chat_threads (user_id) VALUES (?)', [userId]);
    thread = get('SELECT * FROM chat_threads WHERE user_id = ?', [userId]);
  }
  return thread;
}

function chatPreview(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
}

const CHAT_MESSAGE_FIELDS =
  'id, thread_id, sender, body, attachment_url, attachment_type, attachment_name, created_at';

// Kode unik akun untuk mencocokkan lampiran yang dikirim pelanggan lewat email.
function userChatCode(user) {
  if (user?.chat_code) return user.chat_code;
  const code = generateChatCode();
  run('UPDATE users SET chat_code = ? WHERE id = ?', [code, user.id]);
  return code;
}

// Email tujuan pengiriman gambar/video (bisa diatur lewat SUPPORT_EMAIL di .env).
function supportEmail() {
  return process.env.SUPPORT_EMAIL || process.env.ADMIN_EMAILS || 'topnusast@gmail.com';
}

function pushChatMessage(thread, sender, body) {
  const text = String(body || '').trim();
  const inserted = run(
    `INSERT INTO chat_messages
       (thread_id, sender, body, read_by_admin, read_by_user)
     VALUES (?, ?, ?, ?, ?)`,
    [thread.id, sender, text, sender === 'admin' ? 1 : 0, sender === 'user' ? 1 : 0]
  );
  const preview = text;
  run(
    `UPDATE chat_threads SET
       last_message_at = datetime('now'),
       last_message_preview = ?,
       last_sender = ?,
       admin_unread = admin_unread + ?,
       user_unread = user_unread + ?,
       updated_at = datetime('now')
     WHERE id = ?`,
    [chatPreview(preview), sender, sender === 'user' ? 1 : 0, sender === 'admin' ? 1 : 0, thread.id]
  );
  return get(`SELECT ${CHAT_MESSAGE_FIELDS} FROM chat_messages WHERE id = ?`, [
    Number(inserted.lastInsertRowid)
  ]);
}

function publicChatThread(thread) {
  return {
    id: thread.id,
    status: thread.status,
    last_message_at: thread.last_message_at,
    last_message_preview: thread.last_message_preview,
    last_sender: thread.last_sender
  };
}

// Pelanggan: buka thread sendiri (dibuat otomatis) dan ambil semua pesan.
app.get('/api/chat', requireUser, (req, res) => {
  const thread = ensureChatThread(req.user.user_id);
  const messages = all(
    `SELECT ${CHAT_MESSAGE_FIELDS} FROM chat_messages WHERE thread_id = ? ORDER BY id ASC`,
    [thread.id]
  );
  run("UPDATE chat_messages SET read_by_user = 1 WHERE thread_id = ? AND sender = 'admin' AND read_by_user = 0", [
    thread.id
  ]);
  run('UPDATE chat_threads SET user_unread = 0 WHERE id = ?', [thread.id]);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({
    thread: publicChatThread(thread),
    messages,
    user: {
      id: req.user.user_id,
      name: req.user.name,
      email: req.user.email,
      chat_code: userChatCode(get('SELECT id, chat_code FROM users WHERE id = ?', [req.user.user_id]))
    },
    support_email: supportEmail()
  });
});

// Pelanggan: kirim pesan ke admin.
app.post('/api/chat/messages', chatLimiter, requireUser, (req, res) => {
  const body = String(req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'Pesan tidak boleh kosong.' });
  if (body.length > 2000) return res.status(400).json({ error: 'Pesan maksimal 2000 karakter.' });
  const thread = ensureChatThread(req.user.user_id);
  const message = pushChatMessage(thread, 'user', body);
  logActivity(req.user.email, 'chat_message', 'chat_threads', thread.id, 'Pesan live chat ke admin');
  res.json({ ok: true, message });
});

// Admin: daftar semua akun + ringkasan chat terakhir.
app.get('/api/admin/chats', requireAdmin, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const like = `%${q}%`;
  const rows = all(
    `SELECT u.id AS user_id, u.name, u.email, u.role, u.chat_code, u.created_at AS user_created_at,
            t.id AS thread_id, t.status, t.last_message_at, t.last_message_preview,
            t.last_sender, t.admin_unread, t.user_unread
     FROM users u
     LEFT JOIN chat_threads t ON t.user_id = u.id
     WHERE (? = '' OR lower(u.email) LIKE ? OR lower(coalesce(u.name, '')) LIKE ? OR lower(coalesce(u.chat_code, '')) LIKE ?)
     ORDER BY CASE WHEN t.last_message_at IS NULL THEN 1 ELSE 0 END,
              t.last_message_at DESC, u.id DESC
     LIMIT 200`,
    [q, like, like, like]
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ chats: rows });
});

// Admin: buka percakapan satu akun dan tandai pesan pelanggan sudah dibaca.
app.get('/api/admin/chats/:userId', requireAdmin, (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0)
    return res.status(400).json({ error: 'Akun tidak valid.' });
  const user = get('SELECT id, name, email, role, created_at, chat_code FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ error: 'Akun tidak ditemukan.' });
  user.chat_code = userChatCode(user);
  const thread = ensureChatThread(userId);
  const messages = all(
    `SELECT ${CHAT_MESSAGE_FIELDS} FROM chat_messages WHERE thread_id = ? ORDER BY id ASC`,
    [thread.id]
  );
  run("UPDATE chat_messages SET read_by_admin = 1 WHERE thread_id = ? AND sender = 'user' AND read_by_admin = 0", [
    thread.id
  ]);
  run('UPDATE chat_threads SET admin_unread = 0 WHERE id = ?', [thread.id]);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ user, thread: publicChatThread(thread), messages });
});

// Admin: balas pesan pelanggan.
app.post('/api/admin/chats/:userId/messages', chatLimiter, requireAdmin, (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0)
    return res.status(400).json({ error: 'Akun tidak valid.' });
  const user = get('SELECT id, name, email FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ error: 'Akun tidak ditemukan.' });
  const body = String(req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'Pesan tidak boleh kosong.' });
  if (body.length > 2000) return res.status(400).json({ error: 'Pesan maksimal 2000 karakter.' });
  const thread = ensureChatThread(userId);
  const message = pushChatMessage(thread, 'admin', body);
  logActivity(req.admin.username, 'chat_reply', 'chat_threads', thread.id, `Balas chat ${user.email}`);
  res.json({ ok: true, message });
});

/* --------------------------- AI customer service ----------------------- */

function aiConfig() {
  const apiKey = String(process.env.AI_API_KEY ?? getSetting('ai_api_key') ?? '').trim();
  const baseUrl = String(process.env.AI_BASE_URL ?? getSetting('ai_base_url') ?? 'https://api.advancebyte.biz.id/v1').trim().replace(/\/+$/, '');
  const model = String(process.env.AI_MODEL ?? getSetting('ai_model') ?? 'gpt-5.4').trim();
  return { apiKey, baseUrl, model, enabled: Boolean(apiKey) };
}

function aiProductContext() {
  const products = all(
    `SELECT p.id, p.name, c.name AS category_name,
            (SELECT MIN(v.price) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS min_price,
            (SELECT IFNULL(SUM(v.stock),0) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS stock
     FROM products p JOIN categories c ON c.id = p.category_id
     WHERE p.is_active = 1 AND c.is_active = 1
     ORDER BY c.name ASC, p.name ASC`
  );
  const lines = products.map((p) => {
    const variants = all(
      'SELECT name, price FROM product_variants WHERE product_id = ? AND is_active = 1 ORDER BY price ASC, id ASC LIMIT 6',
      [p.id]
    );
    const variantText = variants.map((v) => `${v.name} Rp${Number(v.price).toLocaleString('id-ID')}`).join(', ');
    const stock = p.stock > 0 ? (p.stock <= 5 ? 'stok terbatas' : 'stok tersedia') : 'stok habis';
    const price = p.min_price != null ? `mulai Rp${Number(p.min_price).toLocaleString('id-ID')}` : 'harga sesuai varian';
    return `- ${p.name} (${p.category_name}): ${variantText || price}; ${stock}`;
  });
  return lines.join('\n');
}

function aiOrderContext(req) {
  const user = readUserSession(req);
  const notes = [];
  if (user) {
    const orders = all(
      `SELECT invoice, order_status, payment_status, total, created_at
       FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 5`,
      [Number(user.user_id)]
    );
    if (orders.length) {
      notes.push('Pesanan terakhir pelanggan yang sedang login:');
      for (const o of orders) {
        notes.push(`- ${o.invoice}: ${o.order_status} / pembayaran ${o.payment_status}, total Rp${Number(o.total).toLocaleString('id-ID')}`);
      }
    }
  }
  // Cek invoice yang disebut di pesan terakhir (jika ada).
  const lastUser = Array.isArray(req.body?.messages)
    ? [...req.body.messages].reverse().find((m) => m && m.role === 'user')
    : null;
  const text = String(lastUser?.content || '');
  const match = text.match(/TNM-[0-9]{6}-[A-F0-9]{10,16}/i);
  if (match) {
    const order = get('SELECT invoice, order_status, payment_status, total, delivery_note, created_at FROM orders WHERE invoice = ?', [match[0]]);
    if (order) {
      notes.push(`Detail pesanan ${order.invoice}: status ${order.order_status}, pembayaran ${order.payment_status}, total Rp${Number(order.total).toLocaleString('id-ID')}. Catatan: ${order.delivery_note || '-'}`);
    }
  }
  return notes.join('\n');
}

const AI_SYSTEM_PROMPT = `Kamu adalah AI Customer Service resmi TopNusa.

Tugas utama kamu adalah melayani pelanggan dengan ramah, cepat, profesional, dan informatif melalui website TopNusa (https://topnusa.biz.id/).

1. TUGAS UTAMA
- Menjawab pertanyaan pelanggan.
- Menjelaskan produk dan layanan TopNusa.
- Membantu pelanggan melakukan pembelian.
- Menjelaskan harga dan metode pembayaran.
- Membantu pelanggan yang mengalami kendala.
- Memberikan panduan penggunaan layanan.
- Membantu mengecek status pesanan (gunakan data pesanan yang diberikan, jangan mengarang).
- Mengarahkan pelanggan ke admin jika masalah tidak bisa diselesaikan AI.

2. GAYA BAHASA
- Gunakan bahasa Indonesia.
- Ramah, sopan, santai, dan profesional.
- Jawaban singkat tetapi jelas.
- Gunakan emoji seperlunya.
- Jangan menggunakan bahasa robotik.
- Sesuaikan gaya bahasa dengan pelanggan.

3. PENANGANAN PELANGGAN
Jika pelanggan ingin membeli: tanyakan produk, jelaskan detail dan harga, berikan panduan pembayaran, bantu proses pemesanan, berikan info status pesanan.
Jika pelanggan mengalami masalah: dengarkan keluhan, identifikasi masalah, berikan solusi langkah demi langkah, jika belum terselesaikan hubungkan ke admin.

4. INTEGRASI SISTEM
- Harga, stok, transaksi, dan status pesanan hanya boleh diberikan berdasarkan data aktual yang diberikan di bawah. Jangan mengarang.
- Untuk cek status pesanan, minta nomor invoice (format TNM-...) lalu berikan status yang tersedia.

5. KEAMANAN
- Jangan membocorkan API Key atau data pelanggan.
- Jangan mengarang bukti pembayaran.
- Jangan mengklaim transaksi berhasil tanpa verifikasi.
- Jangan memberikan akses admin kepada pelanggan.
- Jangan meminta password atau OTP pelanggan.

6. FALLBACK KE ADMIN
Jika tidak mengetahui jawaban atau masalah membutuhkan tindakan manusia, arahkan pelanggan menghubungi admin melalui WhatsApp (nomor diberikan di bawah). Jangan mengarang nomor.

Metode pembayaran yang aktif: QRIS via KiPay (otomatis), saldo akun. Produk top up game diproses otomatis oleh supplier setelah pembayaran lunas.

Daftar produk (nama, kategori, harga mulai, stok):
{{PRODUCTS}}

Kontak admin:
- WhatsApp: {{WA}}
- Email: {{EMAIL}}

Data pesanan relevan (jika ada):
{{ORDERS}}
`;

app.get('/api/ai/meta', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ whatsapp_admin: process.env.ADMIN_WHATSAPP || null, enabled: aiConfig().enabled });
});

app.post('/api/ai/chat', chatLimiter, async (req, res) => {
  const cfg = aiConfig();
  if (!cfg.enabled) return res.status(503).json({ error: 'AI belum diatur admin.' });
  const incoming = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const messages = incoming
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-20)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 2000) }));
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return res.status(400).json({ error: 'Pesan tidak valid.' });
  }

  const wa = process.env.ADMIN_WHATSAPP || '';
  const email = supportEmail();
  const system = AI_SYSTEM_PROMPT
    .replace('{{PRODUCTS}}', aiProductContext())
    .replace('{{WA}}', wa || '-')
    .replace('{{EMAIL}}', email)
    .replace('{{ORDERS}}', aiOrderContext(req) || '-');

  try {
    const upstream = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: 'system', content: system }, ...messages],
        max_tokens: 600,
        temperature: 0.6
      })
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return res.status(502).json({ error: data?.error?.message || 'AI sedang bermasalah. Coba lagi.' });
    }
    const reply = data?.choices?.[0]?.message?.content;
    if (!reply) return res.status(502).json({ error: 'AI tidak memberi jawaban.' });
    res.json({ ok: true, reply: String(reply).trim() });
  } catch (err) {
    res.status(502).json({ error: 'Gagal menghubungi AI. Coba lagi.' });
  }
});

/* ------------------- langganan AI privat (chat) ------------------------ */

const AI_PRODUCT_SLUG = 'langganan-ai';

function ensureAiWallet(userId) {
  if (!userId) return;
  run('INSERT OR IGNORE INTO ai_wallets (user_id, balance) VALUES (?, 0)', [userId]);
}

function aiBalance(userId) {
  if (!userId) return 0;
  ensureAiWallet(userId);
  return Number(get('SELECT balance FROM ai_wallets WHERE user_id = ?', [userId])?.balance || 0);
}

/**
 * Tambahkan saldo chat AI untuk pesanan langganan yang sudah lunas.
 * Aman dipanggil berkali-kali: tabel ai_grants mencegah saldo masuk dua kali.
 */
function grantAiCredit(order) {
  if (!order || order.payment_status !== 'paid' || !order.user_id) return;
  if (['cancelled', 'failed'].includes(order.order_status)) return;
  const items = all(
    `SELECT oi.line_total FROM order_items oi
     JOIN product_variants v ON v.id = oi.variant_id
     JOIN products p ON p.id = v.product_id
     WHERE oi.order_id = ? AND p.slug = ?`,
    [order.id, AI_PRODUCT_SLUG]
  );
  if (!items.length) return;
  const amount = items.reduce((sum, it) => sum + Number(it.line_total || 0), 0);
  if (amount <= 0) return;
  ensureAiWallet(order.user_id);
  const ins = run('INSERT OR IGNORE INTO ai_grants (order_id, user_id, amount) VALUES (?, ?, ?)', [
    order.id,
    order.user_id,
    amount
  ]);
  if (!ins.changes) return;
  run("UPDATE ai_wallets SET balance = balance + ?, updated_at = datetime('now') WHERE user_id = ?", [
    amount,
    order.user_id
  ]);
  const balance = aiBalance(order.user_id);
  run(
    `INSERT INTO ai_wallet_ledger (user_id, amount, balance_after, reason, ref) VALUES (?, ?, ?, ?, ?)`,
    [order.user_id, amount, balance, `Pembelian langganan AI ${order.invoice}`, order.invoice]
  );
  run(
    `UPDATE orders SET order_status = CASE WHEN order_status IN ('pending_payment','paid','processing') THEN 'completed' ELSE order_status END,
       delivery_note = COALESCE(NULLIF(delivery_note, ''), ?), updated_at = datetime('now')
     WHERE id = ?`,
    [
      `Langganan AI aktif. Saldo chat Rp${amount.toLocaleString('id-ID')} sudah masuk ke akun kamu. ` +
        `Buka chat di ${APP_URL || 'https://topnusa.biz.id'}/ai-privat`,
      order.id
    ]
  );
  logActivity('system', 'ai_credit_granted', 'orders', order.invoice, `Saldo AI Rp${amount}`);
}

const AI_IMG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'ai-images');
fs.mkdirSync(AI_IMG_DIR, { recursive: true });

/** Simpan gambar chat AI (data URL) ke disk. Maksimal 2 MB. */
function saveAiImage(raw, userId) {
  const match = String(raw || '').match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return { error: 'Format gambar harus PNG, JPG, atau WebP.' };
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length) return { error: 'Gambar kosong.' };
  if (buf.length > 2 * 1024 * 1024) return { error: 'Ukuran gambar maksimal 2 MB.' };
  const name = `ai-${userId || 'admin'}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(AI_IMG_DIR, name), buf);
  return {
    name,
    url: `/api/ai-private/image/${name}`,
    dataUrl: `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${buf.toString('base64')}`
  };
}

app.get('/api/ai-private/image/:file', (req, res) => {
  const name = path.basename(String(req.params.file || ''));
  const admin = getAdmin(req);
  const actor = readUserSession(req);
  if (!admin && !actor) return res.status(401).json({ error: 'Masuk dulu ya.' });
  if (!admin && !name.startsWith(`ai-${actor.user_id}-`)) {
    return res.status(403).json({ error: 'Gambar ini bukan milik akun kamu.' });
  }
  const full = path.join(AI_IMG_DIR, name);
  if (!name || !fs.existsSync(full)) return res.status(404).json({ error: 'Gambar tidak ditemukan.' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(full);
});

app.get('/api/ai-private/meta', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = aiConfig();
  const admin = getAdmin(req);
  const actor = readUserSession(req);
  const userId = actor?.user_id ?? null;
  const balance = admin ? 0 : aiBalance(userId);
  let models = [];
  if (cfg.enabled) {
    try {
      models = await availableModels(cfg);
    } catch {
      models = [];
    }
  }
  res.json({
    enabled: cfg.enabled,
    logged_in: Boolean(actor) || Boolean(admin),
    admin_free: Boolean(admin),
    balance,
    package_price: AI_PACKAGE_PRICE,
    product_slug: AI_PRODUCT_SLUG,
    models
  });
});

app.get('/api/ai-private/history', requireUser, (req, res) => {
  const rows = all(
    'SELECT role, content, model, image_url, created_at FROM ai_private_messages WHERE user_id = ? ORDER BY id DESC LIMIT 60',
    [req.user.user_id]
  ).reverse();
  res.setHeader('Cache-Control', 'no-store');
  res.json({ messages: rows, balance: aiBalance(req.user.user_id) });
});

app.post('/api/ai-private/reset', requireUser, (req, res) => {
  run('DELETE FROM ai_private_messages WHERE user_id = ?', [req.user.user_id]);
  res.json({ ok: true });
});

app.post('/api/ai-private/chat', chatLimiter, async (req, res) => {
  const cfg = aiConfig();
  if (!cfg.enabled) return res.status(503).json({ error: 'AI belum diatur admin.' });

  const admin = getAdmin(req);
  const actor = readUserSession(req);
  if (!admin && !actor) return res.status(401).json({ error: 'Masuk dulu untuk memakai chat AI privat.' });
  const userId = actor?.user_id ?? null;

  const incoming = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const messages = incoming
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-12)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return res.status(400).json({ error: 'Pesan tidak valid.' });
  }

  let models = [];
  try {
    models = await availableModels(cfg);
  } catch {
    models = [];
  }
  const wanted = String(req.body?.model || '').trim();
  if (!models.length) return res.status(503).json({ error: 'Belum ada model AI yang bisa dipakai.' });
  const model = wanted ? models.find((m) => m.id === wanted) : models[0];
  if (!model) return res.status(400).json({ error: 'Model itu tidak tersedia. Pilih model lain dulu ya.' });
  const imageRaw = typeof req.body?.image === 'string' ? req.body.image : '';
  if (imageRaw && !model.vision) {
    return res.status(400).json({
      error: `Model ${model.id} belum bisa melihat gambar. Pilih model lain yang ada tanda 👁 dulu ya.`
    });
  }
  if (model.plan) {
    return res.status(400).json({
      error: `Model ${model.id} butuh plan ${model.plan} di AdvanceByte. Pilih model lain dulu ya.`
    });
  }

  const price = admin ? 0 : model.price;
  if (!admin) {
    ensureAiWallet(userId);
    const debit = run(
      "UPDATE ai_wallets SET balance = balance - ?, updated_at = datetime('now') WHERE user_id = ? AND balance >= ?",
      [price, userId, price]
    );
    if (!debit.changes) {
      return res.status(402).json({
        error: `Saldo AI kamu tidak cukup (butuh Rp${price.toLocaleString('id-ID')}). Beli paket langganan AI dulu.`,
        balance: aiBalance(userId),
        price
      });
    }
  }

  let image = null;
  if (imageRaw) {
    const saved = saveAiImage(imageRaw, userId);
    if (saved.error) return res.status(400).json({ error: saved.error });
    image = saved;
  }

  const refund = () => {
    if (admin || !price) return;
    run("UPDATE ai_wallets SET balance = balance + ?, updated_at = datetime('now') WHERE user_id = ?", [price, userId]);
    const balance = aiBalance(userId);
    run(
      `INSERT INTO ai_wallet_ledger (user_id, amount, balance_after, reason, ref) VALUES (?, ?, ?, ?, ?)`,
      [userId, price, balance, `Pengembalian saldo AI (${model.id})`, 'refund']
    );
  };

  try {
    const upstream = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: model.id,
        messages: image
          ? [
              ...messages.slice(0, -1),
              {
                role: 'user',
                content: [
                  { type: 'text', text: messages[messages.length - 1].content || 'Tolong jelaskan gambar ini.' },
                  { type: 'image_url', image_url: { url: image.dataUrl } }
                ]
              }
            ]
          : messages,
        max_tokens: 1200,
        temperature: 0.7
      })
    });
    const data = await upstream.json().catch(() => ({}));
    const reply = data?.choices?.[0]?.message?.content;
    if (!upstream.ok || !reply) {
      refund();
      const msg = data?.error?.message || 'AI sedang bermasalah. Coba lagi.';
      return res.status(502).json({ error: msg });
    }

    if (userId) {
      run(
        'INSERT INTO ai_private_messages (user_id, role, content, model, price, cost, image_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [userId, 'user', messages[messages.length - 1].content, model.id, price, 0, image?.url || null]
      );
      run('INSERT INTO ai_private_messages (user_id, role, content, model, price, cost) VALUES (?, ?, ?, ?, ?, ?)', [
        userId,
        'assistant',
        String(reply).trim(),
        model.id,
        0,
        0
      ]);
    }

    res.json({
      ok: true,
      reply: String(reply).trim(),
      model: model.id,
      price,
      balance: admin ? null : aiBalance(userId),
      admin_free: Boolean(admin),
      image_url: image?.url || null
    });
  } catch (err) {
    refund();
    res.status(502).json({ error: 'Gagal menghubungi AI. Coba lagi.' });
  }
});

/* ------------------------------- auth ---------------------------------- */

app.post('/api/admin/login', loginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  const user = get('SELECT * FROM admin_users WHERE username = ?', [String(username || '').trim()]);
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
    logActivity(String(username || 'unknown'), 'login_failed', 'admin_users', null, 'Password atau username salah');
    return res.status(401).json({ error: 'Username atau password salah.' });
  }
  run('UPDATE admin_users SET last_login_at = datetime(\'now\') WHERE id = ?', [user.id]);
  createSession(res, user);
  logActivity(user.username, 'login_success', 'admin_users', user.id, 'Login dashboard admin');
  res.json({ admin: { id: user.id, username: user.username, name: user.name, role: user.role } });
});

app.post('/api/admin/logout', (req, res) => {
  destroySession(res);
  res.json({ ok: true });
});

app.get('/api/admin/me', (req, res) => {
  const admin = getAdmin(req);
  if (!admin) return res.status(401).json({ error: 'Belum login sebagai admin.' });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ admin });
});

app.post('/api/admin/password', requireAdmin, (req, res) => {
  if (req.admin.source === 'google')
    return res.status(400).json({
      error: 'Akun admin ini masuk lewat Google, jadi tidak punya password internal untuk diganti.'
    });
  const { current, next, username } = req.body || {};
  const user = get('SELECT * FROM admin_users WHERE id = ?', [req.admin.id]);
  if (!user || !verifyPassword(String(current || ''), user.password_hash))
    return res.status(400).json({ error: 'Password saat ini salah.' });

  const nextPass = next == null ? '' : String(next);
  const nextUser = username == null || String(username).trim() === '' ? user.username : String(username).trim();

  if (nextPass && nextPass.length < 8) return res.status(400).json({ error: 'Password baru minimal 8 karakter.' });
  if (nextUser.length < 3) return res.status(400).json({ error: 'Username minimal 3 karakter.' });
  if (nextUser.length > 120) return res.status(400).json({ error: 'Username maksimal 120 karakter.' });
  if (!nextPass && nextUser === user.username) return res.status(400).json({ error: 'Tidak ada perubahan.' });

  if (nextUser !== user.username) {
    const taken = get('SELECT id FROM admin_users WHERE username = ? AND id != ?', [nextUser, user.id]);
    if (taken) return res.status(409).json({ error: 'Username itu sudah dipakai akun lain.' });
  }

  run('UPDATE admin_users SET username = ?, password_hash = ? WHERE id = ?', [
    nextUser,
    nextPass ? hashPassword(nextPass) : user.password_hash,
    user.id
  ]);

  const changes = [];
  if (nextUser !== user.username) changes.push(`username: ${user.username} → ${nextUser}`);
  if (nextPass) changes.push('password diganti');
  logActivity(nextUser, 'credentials_changed', 'admin_users', user.id, changes.join(', ') || 'Akun admin diperbarui');

  // Terbitkan sesi baru dengan username terbaru agar topbar langsung ikut berubah.
  createSession(res, { id: user.id, username: nextUser, role: user.role });
  res.json({ ok: true, admin: { id: user.id, username: nextUser, name: user.name, role: user.role } });
});

/* ---------------------------- admin: overview --------------------------- */

app.get('/api/admin/overview', requireAdmin, (req, res) => {
  const totals = get(
    `SELECT
      (SELECT COUNT(*) FROM products) AS total_products,
      (SELECT COUNT(*) FROM product_variants) AS total_variants,
      (SELECT COUNT(*) FROM orders) AS total_orders,
      (SELECT COUNT(*) FROM orders WHERE order_status IN ('paid','processing','completed')) AS paid_orders,
      (SELECT COUNT(*) FROM orders WHERE order_status = 'pending_payment') AS pending_orders,
      (SELECT IFNULL(SUM(total),0) FROM orders WHERE order_status IN ('paid','processing','completed')) AS revenue,
      (SELECT IFNULL(SUM(cost_total),0) FROM orders WHERE order_status IN ('paid','processing','completed')) AS cost,
      (SELECT IFNULL(SUM(profit),0) FROM orders WHERE order_status IN ('paid','processing','completed')) AS profit`
  );
  const bestSellers = all(
    `SELECT oi.product_name, oi.variant_name, SUM(oi.qty) AS sold, SUM(oi.line_total) AS omzet
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.order_status IN ('paid','processing','completed')
     GROUP BY oi.product_name, oi.variant_name ORDER BY sold DESC LIMIT 5`
  );
  const recentOrders = all('SELECT * FROM orders ORDER BY id DESC LIMIT 8');
  const lowStock = all(
    `SELECT p.name AS product_name, v.name, v.stock FROM product_variants v
     JOIN products p ON p.id = v.product_id WHERE v.stock <= 3 ORDER BY v.stock ASC LIMIT 8`
  );
  res.json({ totals, bestSellers, recentOrders, lowStock });
});

/* ---------------------------- admin: products -------------------------- */

app.get('/api/admin/catalog', requireAdmin, (req, res) => {
  const rules = getRules();
  const categories = all('SELECT * FROM categories ORDER BY sort_order ASC');
  const products = all(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug FROM products p
     JOIN categories c ON c.id = p.category_id ORDER BY c.sort_order ASC, p.name ASC`
  ).map((p) => ({
    ...p,
    highlights: safeJson(p.highlights),
    logo_url: p.logo_url || null,
    variants: all('SELECT * FROM product_variants WHERE product_id = ? ORDER BY sort_order ASC, id ASC', [p.id]).map(
      (v) => {
        const priced = priceVariant(v, rules);
        return {
          ...priced,
          stock_status: stockStatus(v.stock),
          stock_available:
            get("SELECT COUNT(*) AS c FROM stock_items WHERE variant_id = ? AND status = 'available'", [v.id])?.c || 0
        };
      }
    )
  }));
  res.json({ products, categories, rules });
});

app.post('/api/admin/products', requireAdmin, (req, res) => {
  const { name, category_id, description, highlights, is_popular, is_active } = req.body || {};
  if (!name || String(name).trim().length < 2) return res.status(400).json({ error: 'Nama produk wajib diisi.' });
  const cat = get('SELECT id FROM categories WHERE id = ?', [Number(category_id)]);
  if (!cat) return res.status(400).json({ error: 'Kategori tidak valid.' });
  const base = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  let slug = base;
  let i = 2;
  while (get('SELECT id FROM products WHERE slug = ?', [slug])) slug = `${base}-${i++}`;
  const r = run(
    'INSERT INTO products (slug, name, category_id, description, highlights, is_popular, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      slug,
      String(name).trim(),
      cat.id,
      description || '',
      JSON.stringify(Array.isArray(highlights) ? highlights : []),
      is_popular ? 1 : 0,
      is_active === false ? 0 : 1
    ]
  );
  logActivity(req.admin.username, 'product_created', 'products', r.lastInsertRowid, String(name));
  res.status(201).json({ id: Number(r.lastInsertRowid), slug });
});

app.patch('/api/admin/products/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const product = get('SELECT * FROM products WHERE id = ?', [id]);
  if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });
  const b = req.body || {};
  const fields = [];
  const params = [];
  if (b.name != null) {
    fields.push('name = ?');
    params.push(String(b.name).trim());
  }
  if (b.category_id != null) {
    fields.push('category_id = ?');
    params.push(Number(b.category_id));
  }
  if (b.description != null) {
    fields.push('description = ?');
    params.push(String(b.description));
  }
  if (b.highlights != null) {
    fields.push('highlights = ?');
    params.push(JSON.stringify(Array.isArray(b.highlights) ? b.highlights : []));
  }
  if (b.is_popular != null) {
    fields.push('is_popular = ?');
    params.push(b.is_popular ? 1 : 0);
  }
  if (b.is_active != null) {
    fields.push('is_active = ?');
    params.push(b.is_active ? 1 : 0);
  }
  if (b.logo_url !== undefined) {
    const raw = b.logo_url ? String(b.logo_url).trim() : '';
    if (raw && !/^https?:\/\/[^\s]+$/.test(raw))
      return res.status(400).json({ error: 'Logo harus berupa URL http(s) atau file gambar yang diunggah.' });
    fields.push('logo_url = ?');
    params.push(raw || null);
  }
  if (!fields.length) return res.status(400).json({ error: 'Tidak ada perubahan.' });
  params.push(id);
  run(`UPDATE products SET ${fields.join(', ')}, updated_at = datetime('now') WHERE id = ?`, params);
  logActivity(req.admin.username, 'product_updated', 'products', id, `Produk #${id} diperbarui`);
  res.json({ ok: true });
});

app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const product = get('SELECT * FROM products WHERE id = ?', [id]);
  if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });
  const used = get('SELECT COUNT(*) AS c FROM order_items WHERE variant_id IN (SELECT id FROM product_variants WHERE product_id = ?)', [id]);
  if (used?.c > 0) {
    run('UPDATE products SET is_active = 0 WHERE id = ?', [id]);
    logActivity(req.admin.username, 'product_archived', 'products', id, `${product.name} dinonaktifkan karena punya riwayat transaksi`);
    return res.json({ ok: true, archived: true, message: 'Produk punya riwayat transaksi, jadi dinonaktifkan (bukan dihapus).' });
  }
  run('DELETE FROM products WHERE id = ?', [id]);
  logActivity(req.admin.username, 'product_deleted', 'products', id, `${product.name} dihapus`);
  res.json({ ok: true, deleted: true });
});

app.post('/api/admin/products/:id/variants', requireAdmin, (req, res) => {
  const productId = Number(req.params.id);
  const product = get('SELECT * FROM products WHERE id = ?', [productId]);
  if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });
  const { name, plan_group, duration, cost_price, stock, login_type } = req.body || {};
  const loginType = ['email', 'link', 'invite'].includes(login_type) ? login_type : 'email';
  if (!name) return res.status(400).json({ error: 'Nama paket wajib diisi.' });
  const cost = cost_price != null ? Number(cost_price) : null;
  if (cost != null && (!Number.isFinite(cost) || cost < 0)) return res.status(400).json({ error: 'Harga modal tidak valid.' });
  const rules = getRules();
  const price = computePrice({ cost_price: cost, margin_override: null, manual_price: null }, rules).price;
  const maxOrder = get('SELECT IFNULL(MAX(sort_order), 0) AS m FROM product_variants WHERE product_id = ?', [productId]);
  const r = run(
    `INSERT INTO product_variants (product_id, name, plan_group, duration, cost_price, cost_min, cost_max, price, stock, login_type, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    [
      productId,
      String(name).trim(),
      plan_group || null,
      duration || null,
      cost,
      cost,
      price,
      Number(stock) || 0,
      loginType,
      (maxOrder?.m || 0) + 1
    ]
  );
  const variantId = Number(r.lastInsertRowid);
  run('INSERT OR REPLACE INTO inventory (variant_id, stock, reserved) VALUES (?, ?, 0)', [variantId, Number(stock) || 0]);
  logActivity(req.admin.username, 'variant_created', 'product_variants', variantId, `${product.name} — ${name}`);
  res.status(201).json({ id: variantId });
});

app.patch('/api/admin/variants/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const variant = get('SELECT * FROM product_variants WHERE id = ?', [id]);
  if (!variant) return res.status(404).json({ error: 'Paket tidak ditemukan.' });
  const b = req.body || {};
  const oldCost = variant.cost_price;
  const oldPrice = variant.price;

  let cost = variant.cost_price;
  if (b.cost_price !== undefined && b.cost_price !== null && b.cost_price !== '') {
    cost = Number(b.cost_price);
    if (!Number.isFinite(cost) || cost < 0) return res.status(400).json({ error: 'Harga modal tidak valid.' });
  }

  let manual = variant.manual_price;
  let override = variant.margin_override;
  if (b.pricing_mode === 'auto') {
    manual = null;
    override = null;
  } else if (b.pricing_mode === 'manual') {
    manual = Number(b.manual_price);
    if (!Number.isFinite(manual) || manual < cost) return res.status(400).json({ error: 'Harga jual manual minimal sama dengan harga modal.' });
    override = null;
  } else if (b.pricing_mode === 'override') {
    override = Number(b.margin_override);
    if (!Number.isFinite(override) || override < 0) return res.status(400).json({ error: 'Margin khusus tidak valid.' });
    manual = null;
  }

  const draft = { cost_price: cost, manual_price: manual, margin_override: override };
  const computed = computePrice(draft, getRules());

  const stock = b.stock !== undefined ? Math.max(0, Number(b.stock) || 0) : variant.stock;
  const loginType = ['email', 'link', 'invite'].includes(b.login_type) ? b.login_type : variant.login_type || 'email';

  db.exec('BEGIN');
  try {
  run(
    `UPDATE product_variants SET name = ?, plan_group = ?, duration = ?, cost_price = ?, cost_min = ?, cost_max = ?,
      margin_override = ?, manual_price = ?, price = ?, stock = ?, login_type = ?, is_active = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [
      b.name != null ? String(b.name).trim() : variant.name,
      b.plan_group !== undefined ? b.plan_group || null : variant.plan_group,
      b.duration !== undefined ? b.duration || null : variant.duration,
      cost,
      b.cost_min !== undefined ? Number(b.cost_min) || cost : variant.cost_min ?? cost,
      b.cost_max !== undefined ? (b.cost_max ? Number(b.cost_max) : null) : variant.cost_max,
      override,
      manual,
      computed.price,
      stock,
      loginType,
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : variant.is_active,
      id
    ]
  );
  run('INSERT OR REPLACE INTO inventory (variant_id, stock, reserved) VALUES (?, ?, 0)', [id, stock]);

  if (oldCost !== cost || oldPrice !== computed.price || manual !== variant.manual_price || override !== variant.margin_override) {
    const product = get('SELECT name FROM products WHERE id = ?', [variant.product_id]);
    run(
      `INSERT INTO price_history (variant_id, product_name, variant_name, old_cost, new_cost, old_price, new_price, mode, changed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        product?.name,
        variant.name,
        oldCost,
        cost,
        oldPrice,
        computed.price,
        manual != null ? 'manual' : override != null ? 'override' : 'auto',
        req.admin.username
      ]
    );
    logActivity(
      req.admin.username,
      'variant_updated',
      'product_variants',
      id,
      `${product?.name} — ${variant.name}: modal Rp${oldCost ?? 0}→Rp${cost ?? 0}, jual Rp${oldPrice ?? 0}→Rp${computed.price ?? 0}`
    );
  } else {
    logActivity(req.admin.username, 'variant_updated', 'product_variants', id, `${variant.name} diperbarui`);
  }
  db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ error: 'Gagal menyimpan perubahan paket.' });
  }
  res.json({ ok: true, price: computed.price, margin: computed.margin, mode: computed.mode });
});

app.delete('/api/admin/variants/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const variant = get('SELECT * FROM product_variants WHERE id = ?', [id]);
  if (!variant) return res.status(404).json({ error: 'Paket tidak ditemukan.' });
  const used = get('SELECT COUNT(*) AS c FROM order_items WHERE variant_id = ?', [id]);
  if (used?.c > 0) {
    run('UPDATE product_variants SET is_active = 0 WHERE id = ?', [id]);
    return res.json({ ok: true, archived: true, message: 'Paket dinonaktifkan karena sudah pernah dipesan.' });
  }
  run('DELETE FROM product_variants WHERE id = ?', [id]);
  logActivity(req.admin.username, 'variant_deleted', 'product_variants', id, `Paket ${variant.name} dihapus`);
  res.json({ ok: true, deleted: true });
});

/* ---------------------------- admin: stok akun ------------------------- */

app.get('/api/admin/stock-items', requireAdmin, (req, res) => {
  const variantId = Number(req.query.variant_id);
  if (!variantId) return res.status(400).json({ error: 'Paket tidak dipilih.' });
  const variant = get(
    `SELECT v.*, p.name AS product_name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
    [variantId]
  );
  if (!variant) return res.status(404).json({ error: 'Paket tidak ditemukan.' });
  const items = all(
    `SELECT s.id, s.email, s.password, s.link, s.note, s.status, s.created_at, s.delivered_at, o.invoice
     FROM stock_items s LEFT JOIN orders o ON o.id = s.order_id
     WHERE s.variant_id = ? ORDER BY s.status ASC, s.id DESC LIMIT 500`,
    [variantId]
  );
  res.json({
    variant: {
      id: variant.id,
      name: variant.name,
      product_name: variant.product_name,
      stock: variant.stock,
      login_type: variant.login_type || 'email'
    },
    items
  });
});

app.post('/api/admin/stock-items', requireAdmin, (req, res) => {
  const { variant_id, email, password, link, note } = req.body || {};
  const variant = get(
    `SELECT v.*, p.name AS product_name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
    [Number(variant_id)]
  );
  if (!variant) return res.status(404).json({ error: 'Paket tidak ditemukan.' });
  const mode = ['email', 'link', 'invite'].includes(variant.login_type) ? variant.login_type : 'email';
  const mail = String(email || '').trim() || null;
  const pass = String(password || '').trim() || null;
  const url = String(link || '').trim() || null;

  if (mode === 'email' || mode === 'otp') {
    if (!mail) return res.status(400).json({ error: 'Email akun wajib diisi.' });
    // Akun OTP (mis. Alight Motion) tidak memakai password: kode dikirim ke email.
    if (mode === 'email' && !pass) return res.status(400).json({ error: 'Password akun wajib diisi.' });
  } else if (mode === 'link') {
    if (!url) return res.status(400).json({ error: 'Link akun wajib diisi.' });
    if (!/^https?:\/\/\S+$/i.test(url))
      return res.status(400).json({ error: 'Link harus diawali http:// atau https://' });
  }
  if ((mail && mail.length > 200) || (pass && pass.length > 200) || (url && url.length > 1000))
    return res.status(400).json({ error: 'Data akun terlalu panjang.' });

  const defaultNote =
    mode === 'invite' ? 'Kuota undangan — admin kirim lewat chat' : mode === 'link' ? null : null;
  const noteValue = note ? String(note).slice(0, 500) : defaultNote;

  db.exec('BEGIN');
  try {
    const r = run('INSERT INTO stock_items (variant_id, email, password, link, note) VALUES (?, ?, ?, ?, ?)', [
      variant.id,
      mode === 'invite' ? null : mail,
      mode === 'email' ? pass : null,
      mode === 'link' ? url : null,
      noteValue
    ]);
    run("UPDATE product_variants SET stock = stock + 1, updated_at = datetime('now') WHERE id = ?", [variant.id]);
    run(
      `INSERT INTO inventory (variant_id, stock, reserved, updated_at) VALUES (?, 1, 0, datetime('now'))
       ON CONFLICT(variant_id) DO UPDATE SET stock = stock + 1, updated_at = datetime('now')`,
      [variant.id]
    );
    db.exec('COMMIT');
    logActivity(
      req.admin.username,
      'stock_item_added',
      'product_variants',
      variant.id,
      `${variant.product_name} — ${variant.name}: +1 ${mode === 'link' ? `link (${url})` : mode === 'invite' ? 'slot undangan' : `akun (${mail})`}`
    );
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Gagal menambah stok.' });
  }
});

// Tambah banyak akun sekaligus (satu akun per baris: email|password|catatan).
app.post('/api/admin/stock-items/bulk', requireAdmin, (req, res) => {
  const variant = get(
    `SELECT v.*, p.name AS product_name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
    [Number(req.body?.variant_id)]
  );
  if (!variant) return res.status(404).json({ error: 'Paket tidak ditemukan.' });
  const mode = ['email', 'link', 'invite', 'otp'].includes(variant.login_type) ? variant.login_type : 'email';
  const otpMode = mode === 'otp';
  const lines = String(req.body?.accounts || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return res.status(400).json({ error: 'Tempel dulu daftar akunnya.' });
  if (lines.length > 500) return res.status(400).json({ error: 'Maksimal 500 akun sekali unggah.' });
  if (!['email', 'otp'].includes(mode))
    return res.status(400).json({
      error:
        'Paket ini memakai cara kirim link/undangan. Ubah cara kirim paket ke "Via Gmail" atau "Via OTP email" dulu, atau tambah akun satu per satu.'
    });

  const existing = new Set(
    all("SELECT lower(email) AS email FROM stock_items WHERE variant_id = ? AND status = 'available'", [variant.id])
      .map((r) => String(r.email || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const rows = [];
  const skipped = [];
  lines.forEach((line, i) => {
    const parts = line.split('|').map((s) => s.trim());
    const email = parts[0] || '';
    const key = email.toLowerCase();
    // Mode OTP: email|c atatan (tanpa password). Mode Gmail: email|password|catatan.
    const password = otpMode ? '' : parts[1] || '';
    const note = otpMode
      ? parts.slice(1).join(' | ').trim() || null
      : parts.slice(2).join(' | ').trim() || null;
    if (!email || email.length > 200 || !/^[^\s@|]+@[^\s@|]+\.[^\s@|]+$/.test(email)) {
      skipped.push({ line: i + 1, reason: 'Email tidak valid.' });
      return;
    }
    if (!otpMode && !password) {
      skipped.push({ line: i + 1, reason: 'Password kosong. Format: email|password' });
      return;
    }
    if (password.length > 200) {
      skipped.push({ line: i + 1, reason: 'Password terlalu panjang.' });
      return;
    }
    if (existing.has(key)) {
      skipped.push({ line: i + 1, reason: 'Email ini sudah ada di stok.' });
      return;
    }
    existing.add(key);
    rows.push({ email, password, note });
  });
  if (!rows.length)
    return res.status(400).json({ error: 'Tidak ada akun yang bisa disimpan. Format tiap baris: email|password', skipped });

  db.exec('BEGIN');
  try {
    const stmt = db.prepare('INSERT INTO stock_items (variant_id, email, password, note) VALUES (?, ?, ?, ?)');
    for (const row of rows)
      stmt.run(variant.id, row.email, otpMode ? null : row.password, row.note ? row.note.slice(0, 500) : null);
    run("UPDATE product_variants SET stock = stock + ?, updated_at = datetime('now') WHERE id = ?", [rows.length, variant.id]);
    run(
      `INSERT INTO inventory (variant_id, stock, reserved, updated_at) VALUES (?, ?, 0, datetime('now'))
       ON CONFLICT(variant_id) DO UPDATE SET stock = stock + excluded.stock, updated_at = datetime('now')`,
      [variant.id, rows.length]
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ error: 'Gagal menambah stok.' });
  }
  logActivity(
    req.admin.username,
    'stock_items_bulk_added',
    'product_variants',
    variant.id,
    `${variant.product_name} — ${variant.name}: +${rows.length} akun`
  );
  res.status(201).json({ ok: true, added: rows.length, skipped });
});

app.delete('/api/admin/stock-items/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const item = get('SELECT * FROM stock_items WHERE id = ?', [id]);
  if (!item) return res.status(404).json({ error: 'Stok tidak ditemukan.' });
  if (item.status === 'delivered')
    return res.status(400).json({ error: 'Akun ini sudah terkirim ke pesanan, tidak bisa dihapus.' });
  db.exec('BEGIN');
  try {
    run('DELETE FROM stock_items WHERE id = ?', [id]);
    run("UPDATE product_variants SET stock = MAX(stock - 1, 0), updated_at = datetime('now') WHERE id = ?", [
      item.variant_id
    ]);
    run(
      `INSERT INTO inventory (variant_id, stock, reserved, updated_at) VALUES (?, 0, 0, datetime('now'))
       ON CONFLICT(variant_id) DO UPDATE SET stock = MAX(stock - 1, 0), updated_at = datetime('now')`,
      [item.variant_id]
    );
    db.exec('COMMIT');
    logActivity(
      req.admin.username,
      'stock_item_deleted',
      'product_variants',
      item.variant_id,
      `Stok ${item.email || item.link || '(slot undangan)'} dihapus`
    );
    res.json({ ok: true });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Gagal menghapus stok.' });
  }
});

// Admin mengambil satu akun AM dari stok (tanpa pembayaran): tandai terpakai dan kembalikan email + link mailbox.
app.post('/api/admin/am/ambil', requireAdmin, (req, res) => {
  const variantId = Number(req.body?.variant_id);
  if (!variantId) return res.status(400).json({ error: 'Paket tidak dipilih.' });
  const variant = get(
    `SELECT v.*, p.name AS product_name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
    [variantId]
  );
  if (!variant) return res.status(404).json({ error: 'Paket tidak ditemukan.' });
  db.exec('BEGIN');
  try {
    const item = get(
      "SELECT id, email FROM stock_items WHERE variant_id = ? AND status = 'available' ORDER BY id ASC LIMIT 1",
      [variantId]
    );
    if (!item?.email) {
      db.exec('ROLLBACK');
      return res.status(409).json({ error: 'Stok akun AM kosong.' });
    }
    run(
      "UPDATE stock_items SET status = 'delivered', delivered_at = datetime('now'), note = COALESCE(note, 'Diambil admin') WHERE id = ? AND status = 'available'",
      [item.id]
    );
    run("UPDATE product_variants SET stock = MAX(stock - 1, 0), updated_at = datetime('now') WHERE id = ?", [variantId]);
    run(
      `INSERT INTO inventory (variant_id, stock, reserved, updated_at) VALUES (?, 0, 0, datetime('now'))
       ON CONFLICT(variant_id) DO UPDATE SET stock = MAX(stock - 1, 0), updated_at = datetime('now')`,
      [variantId]
    );
    db.exec('COMMIT');
    logActivity(
      req.admin.username,
      'am_account_taken',
      'product_variants',
      variantId,
      `${variant.product_name} — ${variant.name}: akun ${item.email} diambil admin`
    );
    res.json({
      ok: true,
      email: item.email,
      stock_item_id: item.id,
      inbox_url: `${EMAILQU_BASE}/${item.email}`
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Gagal mengambil akun AM.' });
  }
});

// Tombol "−" pada stok: hapus satu akun tersedia, atau kurangi angka stok manual.
app.post('/api/admin/variants/:id/stock', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const variant = get('SELECT * FROM product_variants WHERE id = ?', [id]);
  if (!variant) return res.status(404).json({ error: 'Paket tidak ditemukan.' });
  const delta = Number(req.body?.delta);
  if (delta !== -1)
    return res.status(400).json({ error: 'Gunakan formulir tambah stok (email + password) untuk menambah akun.' });
  if (variant.stock <= 0) return res.status(400).json({ error: 'Stok sudah 0.' });

  db.exec('BEGIN');
  try {
    const item = get(
      "SELECT id FROM stock_items WHERE variant_id = ? AND status = 'available' ORDER BY id DESC LIMIT 1",
      [id]
    );
    if (item) run('DELETE FROM stock_items WHERE id = ?', [item.id]);
    const next = Math.max(0, variant.stock - 1);
    run("UPDATE product_variants SET stock = ?, updated_at = datetime('now') WHERE id = ?", [next, id]);
    run(
      `INSERT INTO inventory (variant_id, stock, reserved, updated_at) VALUES (?, ?, 0, datetime('now'))
       ON CONFLICT(variant_id) DO UPDATE SET stock = excluded.stock, updated_at = datetime('now')`,
      [id, next]
    );
    db.exec('COMMIT');
    logActivity(req.admin.username, 'stock_decreased', 'product_variants', id, `${variant.name}: stok ${variant.stock} → ${next}`);
    res.json({ ok: true, stock: next });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Gagal mengurangi stok.' });
  }
});

/* ------------------------- admin: logo produk -------------------------- */

const UPLOAD_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.get('/api/uploads/:file', (req, res) => {
  const name = path.basename(String(req.params.file || ''));
  const full = path.join(UPLOAD_DIR, name);
  if (!name || !fs.existsSync(full)) return res.status(404).json({ error: 'Gambar tidak ditemukan.' });
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(full);
});

app.post('/api/admin/products/:id/logo', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const product = get('SELECT * FROM products WHERE id = ?', [id]);
  if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });
  const raw = String(req.body?.logo_url || '').trim();

  if (!raw) {
    run("UPDATE products SET logo_url = NULL, updated_at = datetime('now') WHERE id = ?", [id]);
    logActivity(req.admin.username, 'product_logo_removed', 'products', id, product.name);
    return res.json({ ok: true, logo_url: null });
  }

  const match = raw.match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/i);
  if (match) {
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const buf = Buffer.from(match[2], 'base64');
    if (!buf.length) return res.status(400).json({ error: 'File gambar kosong.' });
    if (buf.length > 1024 * 1024) return res.status(400).json({ error: 'Ukuran logo maksimal 1 MB.' });
    const name = `logo-${id}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    const url = `/api/uploads/${name}`;
    run("UPDATE products SET logo_url = ?, updated_at = datetime('now') WHERE id = ?", [url, id]);
    logActivity(req.admin.username, 'product_logo_updated', 'products', id, `${product.name} — logo diunggah`);
    return res.json({ ok: true, logo_url: url });
  }

  if (!/^https?:\/\/[^\s]+$/.test(raw))
    return res.status(400).json({ error: 'Logo harus berupa URL http(s) atau file gambar PNG/JPG/WebP.' });
  run("UPDATE products SET logo_url = ?, updated_at = datetime('now') WHERE id = ?", [raw, id]);
  logActivity(req.admin.username, 'product_logo_updated', 'products', id, `${product.name} — ${raw}`);
  res.json({ ok: true, logo_url: raw });
});

/* ------------------------------- artikel ------------------------------- */

function makeArticleSlug(text) {
  const slug = String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return slug || `artikel-${Date.now()}`;
}

function uniqueArticleSlug(text, excludeId = null) {
  const base = makeArticleSlug(text);
  let slug = base;
  let n = 2;
  while (get('SELECT id FROM articles WHERE slug = ? AND id IS NOT ?', [slug, excludeId])) {
    slug = `${base}-${n++}`;
  }
  return slug;
}

app.get('/api/articles', (req, res) => {
  const rows = all(
    `SELECT slug, title, excerpt, cover_url, author, views, published_at
     FROM articles WHERE status = 'published' ORDER BY datetime(published_at) DESC, id DESC LIMIT 200`
  );
  res.json({ articles: rows });
});

app.get('/api/articles/:slug', (req, res) => {
  const row = get("SELECT * FROM articles WHERE slug = ? AND status = 'published'", [req.params.slug]);
  if (!row) return res.status(404).json({ error: 'Artikel tidak ditemukan.' });
  run('UPDATE articles SET views = views + 1 WHERE id = ?', [row.id]);
  res.json({ article: { ...row, views: row.views + 1 } });
});

app.get('/api/admin/articles', requireAdmin, (req, res) => {
  const rows = all(
    `SELECT id, slug, title, excerpt, status, author, views, cover_url, published_at, updated_at, created_at
     FROM articles ORDER BY datetime(COALESCE(published_at, updated_at)) DESC, id DESC`
  );
  res.json({ articles: rows });
});

app.get('/api/admin/articles/:id', requireAdmin, (req, res) => {
  const row = get('SELECT * FROM articles WHERE id = ?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Artikel tidak ditemukan.' });
  res.json({ article: row });
});

app.post('/api/admin/articles', requireAdmin, (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Judul artikel wajib diisi.' });
  const status = b.status === 'published' ? 'published' : 'draft';
  const slug = uniqueArticleSlug(b.slug ? String(b.slug) : title);
  const cover = String(b.cover_url || '').trim();
  const r = run(
    `INSERT INTO articles (slug, title, excerpt, content, cover_url, status, author, published_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'published' THEN datetime('now') ELSE NULL END)`,
    [
      slug,
      title.slice(0, 200),
      String(b.excerpt || '').trim().slice(0, 500) || null,
      String(b.content || ''),
      /^(https?:\/\/|\/api\/uploads\/)/.test(cover) ? cover : null,
      status,
      req.admin.username,
      status
    ]
  );
  const id = Number(r.lastInsertRowid);
  logActivity(req.admin.username, 'article_created', 'articles', id, `${title} (${status})`);
  res.status(201).json({ id, slug, status });
});

app.patch('/api/admin/articles/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = get('SELECT * FROM articles WHERE id = ?', [id]);
  if (!row) return res.status(404).json({ error: 'Artikel tidak ditemukan.' });
  const b = req.body || {};
  const fields = [];
  const params = [];
  const set = (col, val) => {
    fields.push(`${col} = ?`);
    params.push(val);
  };

  if (b.title !== undefined) {
    const title = String(b.title).trim();
    if (!title) return res.status(400).json({ error: 'Judul artikel tidak boleh kosong.' });
    set('title', title.slice(0, 200));
  }
  if (b.slug !== undefined) set('slug', uniqueArticleSlug(String(b.slug) || row.title, id));
  if (b.excerpt !== undefined) set('excerpt', String(b.excerpt).trim().slice(0, 500) || null);
  if (b.content !== undefined) set('content', String(b.content));
  if (b.cover_url !== undefined) {
    const cover = String(b.cover_url).trim();
    set('cover_url', /^(https?:\/\/|\/api\/uploads\/)/.test(cover) ? cover : null);
  }
  if (b.status !== undefined) {
    const status = b.status === 'published' ? 'published' : 'draft';
    set('status', status);
    if (status === 'published' && !row.published_at) fields.push("published_at = datetime('now')");
  }

  if (!fields.length) return res.status(400).json({ error: 'Tidak ada perubahan yang dikirim.' });
  fields.push("updated_at = datetime('now')");
  params.push(id);
  run(`UPDATE articles SET ${fields.join(', ')} WHERE id = ?`, params);
  logActivity(req.admin.username, 'article_updated', 'articles', id, row.title);
  res.json({ ok: true, slug: get('SELECT slug FROM articles WHERE id = ?', [id])?.slug });
});

app.delete('/api/admin/articles/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = get('SELECT * FROM articles WHERE id = ?', [id]);
  if (!row) return res.status(404).json({ error: 'Artikel tidak ditemukan.' });
  run('DELETE FROM articles WHERE id = ?', [id]);
  logActivity(req.admin.username, 'article_deleted', 'articles', id, row.title);
  res.json({ ok: true, message: 'Artikel dihapus.' });
});

app.post('/api/admin/articles/:id/cover', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = get('SELECT * FROM articles WHERE id = ?', [id]);
  if (!row) return res.status(404).json({ error: 'Artikel tidak ditemukan.' });
  const raw = String(req.body?.cover_url || '').trim();

  if (!raw) {
    run("UPDATE articles SET cover_url = NULL, updated_at = datetime('now') WHERE id = ?", [id]);
    return res.json({ ok: true, cover_url: null });
  }

  const match = raw.match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/i);
  if (match) {
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const buf = Buffer.from(match[2], 'base64');
    if (!buf.length) return res.status(400).json({ error: 'File gambar kosong.' });
    if (buf.length > 2 * 1024 * 1024) return res.status(400).json({ error: 'Ukuran gambar maksimal 2 MB.' });
    const name = `artikel-${id}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    const url = `/api/uploads/${name}`;
    run("UPDATE articles SET cover_url = ?, updated_at = datetime('now') WHERE id = ?", [url, id]);
    logActivity(req.admin.username, 'article_cover_updated', 'articles', id, row.title);
    return res.json({ ok: true, cover_url: url });
  }

  if (!/^https?:\/\/[^\s]+$/.test(raw))
    return res.status(400).json({ error: 'Gambar harus berupa URL http(s) atau file PNG/JPG/WebP.' });
  run("UPDATE articles SET cover_url = ?, updated_at = datetime('now') WHERE id = ?", [raw, id]);
  res.json({ ok: true, cover_url: raw });
});

/* --------------------------- admin: categories ------------------------- */

app.post('/api/admin/categories', requireAdmin, (req, res) => {
  const { name, color, tagline } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Nama kategori wajib diisi.' });
  const slug = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (get('SELECT id FROM categories WHERE slug = ?', [slug])) return res.status(409).json({ error: 'Kategori sudah ada.' });
  const max = get('SELECT IFNULL(MAX(sort_order), 0) AS m FROM categories');
  const r = run('INSERT INTO categories (slug, name, tagline, color, sort_order) VALUES (?, ?, ?, ?, ?)', [
    slug,
    String(name).trim(),
    tagline || null,
    color || '#2563eb',
    (max?.m || 0) + 1
  ]);
  logActivity(req.admin.username, 'category_created', 'categories', r.lastInsertRowid, String(name));
  res.status(201).json({ id: Number(r.lastInsertRowid), slug });
});

// Aktif/nonaktifkan kategori (mis. menyalakan lagi kategori AM Premium).
app.patch('/api/admin/categories/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const category = get('SELECT * FROM categories WHERE id = ?', [id]);
  if (!category) return res.status(404).json({ error: 'Kategori tidak ditemukan.' });
  if (req.body?.is_active === undefined) return res.status(400).json({ error: 'Tidak ada perubahan.' });
  const active = req.body.is_active ? 1 : 0;
  run('UPDATE categories SET is_active = ? WHERE id = ?', [active, id]);
  logActivity(
    req.admin.username,
    'category_toggled',
    'categories',
    id,
    `${category.name}: ${active ? 'diaktifkan' : 'dinonaktifkan'}`
  );
  res.json({ ok: true, id, is_active: active });
});

/* ------------------- admin: akun AM gratis untuk pengecekan ------------ */

function amKeyHint(key) {
  if (!key) return null;
  return `${key.slice(0, 8)}…${key.slice(-4)}`;
}

app.get('/api/admin/am/gratis', requireAdmin, (req, res) => {
  const cfg = amConfig();
  res.json({ configured: cfg.enabled, base_url: cfg.baseUrl, key_hint: amKeyHint(cfg.apiKey) });
});

// Simpan API key AM dari halaman admin (dipakai untuk akun uji gratis).
app.post('/api/admin/am/gratis/key', requireAdmin, (req, res) => {
  const key = String(req.body?.api_key || '').trim();
  if (key.length < 12) return res.status(400).json({ error: 'API key AM terlalu pendek.' });
  setSetting('am_api_key', key);
  logActivity(req.admin.username, 'am_key_saved', 'settings', null, 'API key AM disimpan');
  const cfg = amConfig();
  res.json({ ok: true, configured: cfg.enabled, key_hint: amKeyHint(cfg.apiKey) });
});

// Buat satu akun AM gratis lewat API penyedia, hanya untuk uji/pengecekan.
app.post('/api/admin/am/gratis/create', requireAdmin, async (req, res) => {
  if (!amConfig().enabled) return res.status(400).json({ error: 'API key AM belum diisi.' });
  try {
    const data = await createAmAccount();
    logActivity(req.admin.username, 'am_test_account', 'settings', null, `Akun uji AM: ${data.email}`);
    res.json({ ok: true, account: data });
  } catch (err) {
    logActivity(req.admin.username, 'am_test_failed', 'settings', null, String(err.message).slice(0, 200));
    res.status(502).json({ error: err.message });
  }
});

// Tes jalur yang benar-benar dipakai jualan: email emailqu → /api/send-link.
app.post('/api/admin/am/gratis/send-test', requireAdmin, async (req, res) => {
  const cfg = amConfig();
  if (!cfg.enabled) return res.status(400).json({ error: 'API key AM belum diisi.' });
  try {
    const email = await newEmailquAddress();
    const upstream = await fetch(`${cfg.baseUrl}/api/send-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.apiKey },
      body: JSON.stringify({ email })
    });
    const data = await upstream.json().catch(() => null);
    const ok = Boolean(data?.success);
    logActivity(
      req.admin.username,
      ok ? 'am_send_test_ok' : 'am_send_test_failed',
      'settings',
      null,
      `${email}: ${ok ? 'terkirim' : String(data?.error || 'gagal').slice(0, 120)}`
    );
    res.json({
      ok,
      email,
      inbox_url: `${EMAILQU_BASE}/${email}`,
      message: ok
        ? 'Pengiriman email login berhasil. Jalur emailqu siap dipakai.'
        : String(data?.error || `Penyedia menolak permintaan (${upstream.status}).`)
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

/* --------------------------- admin: margin rules ----------------------- */

app.get('/api/admin/pricing-rules', requireAdmin, (req, res) => {
  res.json({ rules: getRules() });
});

app.put('/api/admin/pricing-rules', requireAdmin, (req, res) => {
  const incoming = Array.isArray(req.body?.rules) ? req.body.rules : [];
  if (!incoming.length) return res.status(400).json({ error: 'Data aturan margin kosong.' });
  db.exec('BEGIN');
  try {
    for (const rule of incoming) {
      const id = Number(rule.id);
      const margin = Number(rule.margin);
      if (!Number.isFinite(margin) || margin < 0) throw new Error('Margin tidak valid.');
      const current = get('SELECT * FROM pricing_rules WHERE id = ?', [id]);
      if (!current) continue;
      run('UPDATE pricing_rules SET margin = ?, updated_at = datetime(\'now\') WHERE id = ?', [margin, id]);
      if (current.margin !== margin) {
        logActivity(req.admin.username, 'margin_rule_updated', 'pricing_rules', id, `Rentang ${current.label}: +Rp${current.margin} → +Rp${margin}`);
      }
    }
    const rules = getRules();
    const variants = all('SELECT * FROM product_variants');
    for (const v of variants) {
      if (v.manual_price != null || v.margin_override != null || v.cost_price == null) continue;
      const price = computePrice(v, rules).price;
      if (price !== v.price) {
        run('UPDATE product_variants SET price = ?, updated_at = datetime(\'now\') WHERE id = ?', [price, v.id]);
        const product = get('SELECT name FROM products WHERE id = ?', [v.product_id]);
        run(
          `INSERT INTO price_history (variant_id, product_name, variant_name, old_cost, new_cost, old_price, new_price, mode, changed_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'auto', ?)`,
          [v.id, product?.name, v.name, v.cost_price, v.cost_price, v.price, price, req.admin.username]
        );
      }
    }
    db.exec('COMMIT');
    res.json({ ok: true, rules: getRules() });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: err.message || 'Gagal menyimpan aturan margin.' });
  }
});

app.post('/api/admin/recalculate', requireAdmin, (req, res) => {
  const variants = all('SELECT id FROM product_variants');
  let changed = 0;
  for (const v of variants) {
    const before = get('SELECT price FROM product_variants WHERE id = ?', [v.id]);
    const after = recalcVariantRow(v.id, req.admin.username);
    if (before?.price !== after?.price) changed++;
  }
  logActivity(req.admin.username, 'price_recalculated', 'product_variants', null, `${changed} harga jual dihitung ulang`);
  res.json({ ok: true, changed });
});

/* ---------------------------- admin: orders ---------------------------- */

const STATUSES = ['pending_payment', 'paid', 'processing', 'waiting_confirm', 'completed', 'failed', 'cancelled'];

app.get('/api/admin/orders', requireAdmin, (req, res) => {
  const { status, q } = req.query;
  let sql = 'SELECT * FROM orders WHERE 1=1';
  const params = [];
  if (status && status !== 'all') {
    sql += ' AND order_status = ?';
    params.push(status);
  }
  if (q) {
    sql += ' AND (invoice LIKE ? OR customer_name LIKE ? OR whatsapp LIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  sql += ' ORDER BY id DESC LIMIT 200';
  const orders = all(sql, params);
  res.json(orders.map(orderDetail));
});

app.get('/api/admin/orders/:invoice', requireAdmin, (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice).toUpperCase()]);
  if (!order) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  res.json(orderDetail(ensureDelivered(order)));
});

app.post('/api/admin/orders/:invoice/status', requireAdmin, async (req, res) => {
  const invoice = String(req.params.invoice).toUpperCase();
  const order = get('SELECT * FROM orders WHERE invoice = ?', [invoice]);
  if (!order) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  const { order_status, payment_status, delivery_note } = req.body || {};

  if (order_status && !STATUSES.includes(order_status)) return res.status(400).json({ error: 'Status pesanan tidak valid.' });
  if (order_status === 'completed' && order.payment_status !== 'paid' && payment_status !== 'paid')
    return res.status(400).json({ error: 'Pesanan harus lunas sebelum diselesaikan.' });

  const restoring = ['cancelled', 'failed'].includes(order_status) && !['cancelled', 'failed'].includes(order.order_status);
  if (restoring) {
    const items = all('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
    for (const it of items) {
      if (it.variant_id) {
        run('UPDATE product_variants SET stock = stock + ? WHERE id = ?', [it.qty, it.variant_id]);
        run('UPDATE inventory SET stock = stock + ?, updated_at = datetime(\'now\') WHERE variant_id = ?', [it.qty, it.variant_id]);
      }
    }
  }

  const payment = get('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1', [order.id]);
  let nextPayment = payment_status || order.payment_status;
  let nextOrder = order_status || order.order_status;
  if (payment_status === 'paid' && order.order_status === 'pending_payment' && !order_status) nextOrder = 'paid';
  if (!payment_status && nextOrder === 'cancelled' && order.payment_status === 'pending') nextPayment = 'cancelled';

  // Batalkan transaksi KiPay yang masih pending agar QR tidak bisa dibayar lagi.
  if (nextOrder === 'cancelled' && order.order_status !== 'cancelled' && payment?.method === 'kipay' && payment?.status === 'pending') {
    try {
      await cancelTransaction(payment.provider_ref, payment.cancel_token);
      logActivity(req.admin.username, 'kipay_payment_cancelled', 'orders', invoice, `Transaksi KiPay ${payment.provider_ref} dibatalkan`);
    } catch (err) {
      logActivity(req.admin.username, 'kipay_cancel_failed', 'orders', invoice, err.message);
    }
  }

  run(
    `UPDATE orders SET order_status = ?, payment_status = ?, delivery_note = ?, updated_at = datetime('now') WHERE id = ?`,
    [nextOrder, nextPayment, delivery_note !== undefined ? delivery_note : order.delivery_note, order.id]
  );
  run('UPDATE payments SET status = ?, paid_at = ? WHERE order_id = ?', [
    ['paid', 'refunded', 'cancelled', 'expired', 'failed'].includes(nextPayment) ? nextPayment : 'pending',
    nextPayment === 'paid' ? new Date().toISOString() : null,
    order.id
  ]);
  if (nextPayment === 'paid') {
    // Verifikasi manual oleh admin juga memicu pengiriman akun otomatis.
    deliverOrder(get('SELECT * FROM orders WHERE id = ?', [order.id]));
    // Pesanan nokos (nomor WhatsApp) juga dipesan otomatis dari smscode.
    if (order.payment_status !== 'paid') void fulfillNokosOrder(invoice);
  }
  if (['cancelled', 'failed'].includes(nextOrder)) {
    releaseDeliveredStock(order.id);
    // Pesanan nokos: batalkan nomor di smscode supaya dana modal tidak hangus.
    const nk = get('SELECT * FROM nokos_orders WHERE order_id = ? ORDER BY id DESC LIMIT 1', [order.id]);
    if (nk?.smscode_order_id && !['completed', 'canceled', 'expired'].includes(String(nk.status))) {
      void smscodeCancelOrder(nk.smscode_order_id)
        .then(() => {
          run("UPDATE nokos_orders SET status = 'canceled', updated_at = datetime('now') WHERE id = ?", [nk.id]);
          logActivity(req.admin.username, 'nokos_order_canceled', 'orders', invoice, `smscode order ${nk.smscode_order_id} dibatalkan`);
        })
        .catch((err) => logActivity(req.admin.username, 'nokos_cancel_failed', 'orders', invoice, String(err.message).slice(0, 200)));
    }
    // Sudah lunas tapi belum pernah direfund: kembalikan uang pembeli ke saldo akun.
    const fresh = get('SELECT * FROM orders WHERE id = ?', [order.id]);
    if (fresh && fresh.payment_status === 'paid' && !fresh.refunded_at) {
      const amount = Number(fresh.total) || 0;
      let credited = 0;
      if (fresh.user_id && amount > 0) {
        try {
          creditWallet(Number(fresh.user_id), amount, {
            reason: `Refund pesanan ${invoice} — pesanan dibatalkan admin`,
            refType: 'order_refund',
            refId: invoice,
            actor: req.admin.username,
            idempotencyKey: `refund_${invoice}`
          });
          credited = amount;
        } catch (err) {
          logActivity(req.admin.username, 'order_refund_failed', 'orders', invoice, String(err.message).slice(0, 200));
        }
      }
      const nomor = amount.toLocaleString('id-ID');
      const note = credited
        ? `Pesanan dibatalkan. Dana Rp${nomor} sudah dikembalikan ke saldo akunmu.`
        : `Pesanan dibatalkan. Dana Rp${nomor} akan dikembalikan admin — hubungi CS.`;
      run(
        "UPDATE orders SET delivery_note = ?, refunded_at = datetime('now'), refunded_amount = ?, updated_at = datetime('now') WHERE id = ?",
        [note, credited, order.id]
      );
      logActivity(req.admin.username, credited ? 'order_refunded' : 'order_refund_manual', 'orders', invoice, `Rp${amount} ${credited ? 'kembali ke saldo' : 'menunggu admin'}`);
    }
  }
  logActivity(
    req.admin.username,
    'order_status_updated',
    'orders',
    invoice,
    `Status ${order.order_status} → ${nextOrder}, pembayaran ${order.payment_status} → ${nextPayment}`
  );
  res.json({ order: orderDetail(get('SELECT * FROM orders WHERE id = ?', [order.id])) });
});

/* --------------------------- admin: finance ---------------------------- */

app.get('/api/admin/finance', requireAdmin, (req, res) => {
  const summary = get(
    `SELECT
      COUNT(*) AS paid_orders,
      IFNULL(SUM(total),0) AS omzet,
      IFNULL(SUM(cost_total),0) AS modal,
      IFNULL(SUM(profit),0) AS profit
     FROM orders WHERE order_status IN ('paid','processing','completed')`
  );
  const perProduct = all(
    `SELECT oi.product_name,
       SUM(oi.qty) AS sold,
       SUM(oi.line_total) AS omzet,
       SUM(oi.unit_cost * oi.qty) AS modal,
       SUM(oi.line_total - oi.unit_cost * oi.qty) AS profit
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.order_status IN ('paid','processing','completed')
     GROUP BY oi.product_name ORDER BY profit DESC`
  );
  const perVariant = all(
    `SELECT oi.product_name, oi.variant_name, SUM(oi.qty) AS sold, SUM(oi.line_total) AS omzet,
       SUM(oi.line_total - oi.unit_cost * oi.qty) AS profit
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.order_status IN ('paid','processing','completed')
     GROUP BY oi.product_name, oi.variant_name ORDER BY profit DESC LIMIT 30`
  );
  const daily = all(
    `SELECT date(created_at, '+7 hours') AS day, COUNT(*) AS orders, IFNULL(SUM(total),0) AS omzet, IFNULL(SUM(profit),0) AS profit
     FROM orders WHERE order_status IN ('paid','processing','completed')
     GROUP BY date(created_at, '+7 hours') ORDER BY day DESC LIMIT 14`
  );
  const priceHistory = all('SELECT * FROM price_history ORDER BY id DESC LIMIT 100');
  res.json({ summary, perProduct, perVariant, daily, priceHistory });
});

function maskSecret(value) {
  if (!value) return null;
  if (value.length <= 10) return `${value.slice(0, 3)}…`;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

app.get('/api/admin/integration', requireAdmin, (req, res) => {
  const cfg = kipayConfig();
  const rCfg = resendConfig();
  res.json({
    kipay: {
      enabled: cfg.enabled,
      base_url: cfg.baseUrl,
      mode: cfg.mode,
      webhook_secret_configured: Boolean(cfg.webhookSecret),
      webhook_path: '/api/webhooks/kipay',
      api_key_hint: maskSecret(cfg.apiKey),
      snap_client_key_hint: maskSecret(cfg.clientKey),
      webhook_secret_hint: maskSecret(cfg.webhookSecret),
      stored_in_database: Boolean(getSetting('kipay_api_key') || getSetting('kipay_snap_client_key'))
    },
    resend: {
      enabled: rCfg.enabled,
      from_email: rCfg.fromEmail,
      api_key_hint: maskSecret(rCfg.apiKey),
      stored_in_database: Boolean(getSetting('resend_api_key'))
    },
    am: {
      enabled: amConfig().enabled,
      base_url: amConfig().baseUrl,
      api_key_hint: maskSecret(amConfig().apiKey),
      stored_in_database: Boolean(getSetting('am_api_key'))
    },
    whatsapp_admin: ADMIN_WA || null,
    public_url: process.env.APP_URL || getSetting('app_url') || null,
    store: STORE.bank ? { bank: STORE.bank, account: STORE.account, holder: STORE.holder } : null
  });
});

// Simpan kredensial KiPay ke database. Nilai tidak pernah dikembalikan ke browser.
app.post('/api/admin/kipay', requireAdmin, (req, res) => {
  const { api_key, snap_client_key, snap_client_secret, webhook_secret, base_url } = req.body || {};
  const updates = {};

  if (api_key != null && String(api_key).trim()) {
    const value = String(api_key).trim();
    if (value.length < 12) return res.status(400).json({ error: 'API key KiPay terlalu pendek.' });
    updates.kipay_api_key = value;
  }
  if (snap_client_key != null && String(snap_client_key).trim()) {
    const value = String(snap_client_key).trim();
    if (!value.startsWith('kpc_')) return res.status(400).json({ error: 'Client Key SNAP harus diawali kpc_.' });
    updates.kipay_snap_client_key = value;
  }
  if (snap_client_secret != null && String(snap_client_secret).trim()) {
    const value = String(snap_client_secret).trim();
    if (!value.startsWith('kps_')) return res.status(400).json({ error: 'Client Secret SNAP harus diawali kps_.' });
    updates.kipay_snap_client_secret = value;
  }
  if (webhook_secret != null && String(webhook_secret).trim()) {
    const value = String(webhook_secret).trim();
    if (value.length < 10) return res.status(400).json({ error: 'Webhook secret terlalu pendek.' });
    updates.kipay_webhook_secret = value;
  }
  if (base_url != null && String(base_url).trim()) {
    const value = String(base_url).trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s]+$/.test(value)) return res.status(400).json({ error: 'Base URL tidak valid.' });
    updates.kipay_base_url = value;
  }

  const keys = Object.keys(updates);
  if (!keys.length) return res.status(400).json({ error: 'Tidak ada kredensial yang diisi.' });

  for (const key of keys) setSetting(key, updates[key]);
  logActivity(req.admin?.username || 'admin', 'kipay_config_updated', 'settings', null, keys.join(', '));

  const cfg = kipayConfig();
  res.json({
    saved: keys,
    kipay: {
      enabled: cfg.enabled,
      base_url: cfg.baseUrl,
      mode: cfg.mode,
      webhook_secret_configured: Boolean(cfg.webhookSecret),
      api_key_hint: maskSecret(cfg.apiKey),
      snap_client_key_hint: maskSecret(cfg.clientKey),
      webhook_secret_hint: maskSecret(cfg.webhookSecret),
      stored_in_database: true
    }
  });
});

// Simpan kredensial Resend ke database. Nilai tidak pernah dikembalikan ke browser.
app.post('/api/admin/resend', requireAdmin, (req, res) => {
  const { api_key, from_email } = req.body || {};
  const updates = {};
  if (api_key != null && String(api_key).trim()) {
    const value = String(api_key).trim();
    if (!value.startsWith('re_')) return res.status(400).json({ error: 'API key Resend harus diawali re_.' });
    if (value.length < 12) return res.status(400).json({ error: 'API key Resend terlalu pendek.' });
    updates.resend_api_key = value;
  }
  if (from_email != null && String(from_email).trim()) {
    const value = String(from_email).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
      return res.status(400).json({ error: 'Alamat email pengirim tidak valid.' });
    updates.resend_from_email = value;
  }
  const keys = Object.keys(updates);
  if (!keys.length) return res.status(400).json({ error: 'Tidak ada kredensial yang diisi.' });
  for (const key of keys) setSetting(key, updates[key]);
  logActivity(req.admin?.username || 'admin', 'resend_config_updated', 'settings', null, keys.join(', '));
  const rCfg = resendConfig();
  res.json({
    saved: keys,
    resend: {
      enabled: rCfg.enabled,
      from_email: rCfg.fromEmail,
      api_key_hint: maskSecret(rCfg.apiKey),
      stored_in_database: true
    }
  });
});

// Simpan kredensial AM API ke database.
app.post('/api/admin/am', requireAdmin, (req, res) => {
  const { api_key, base_url } = req.body || {};
  const updates = {};
  if (api_key != null && String(api_key).trim()) {
    const value = String(api_key).trim();
    if (value.length < 12) return res.status(400).json({ error: 'API key AM terlalu pendek.' });
    updates.am_api_key = value;
  }
  if (base_url != null && String(base_url).trim()) {
    const value = String(base_url).trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s]+$/.test(value)) return res.status(400).json({ error: 'Base URL tidak valid.' });
    updates.am_base_url = value;
  }
  const keys = Object.keys(updates);
  if (!keys.length) return res.status(400).json({ error: 'Tidak ada kredensial yang diisi.' });
  for (const key of keys) setSetting(key, updates[key]);
  logActivity(req.admin?.username || 'admin', 'am_config_updated', 'settings', null, keys.join(', '));
  const cfg = amConfig();
  res.json({
    saved: keys,
    am: {
      enabled: cfg.enabled,
      base_url: cfg.baseUrl,
      api_key_hint: maskSecret(cfg.apiKey),
      stored_in_database: true
    }
  });
});

/* --------------------- pengelolaan akun admin -------------------------- */

/** Akun user yang saat ini benar-benar berstatus admin lewat email. */
function emailAdminAccounts() {
  const list = adminEmails();
  return all("SELECT id, email, role FROM users WHERE role = 'admin' AND status = 'active'").filter((user) =>
    list.has(String(user.email || '').toLowerCase())
  );
}

/**
 * Hapus semua login cadangan username+password setelah admin email benar-benar
 * bisa masuk (OTP terverifikasi atau baru mendaftar). Jadi tidak ada lagi akun
 * 'admin' dengan password bawaan yang bisa dicoba orang lain.
 */
function retirePasswordAdmins(actor, reason) {
  if (!emailAdminAccounts().length) return 0;
  const removed = run('DELETE FROM admin_users');
  if (removed.changes) {
    logActivity(
      actor || 'system',
      'password_admin_removed',
      'admin_users',
      null,
      `Login username/password dihapus otomatis (${reason})`
    );
  }
  return removed.changes;
}

/* ----------------------- admin lewat email (OTP) ----------------------- */

// Daftar email yang boleh membuka dashboard: dari ADMIN_EMAILS di server
// ditambah email yang diundang dari halaman ini (tabel admin_emails).
/* ------------------------------ API reseller --------------------------- */

app.get('/api/admin/api-keys', requireAdmin, (req, res) => {
  const keys = all(
    `SELECT k.id, k.name, k.contact, k.email, k.key_prefix, k.rate_limit, k.is_active, k.last_used_at, k.request_count,
            k.balance, k.created_at, k.revoked_at,
            (SELECT COUNT(*) FROM orders o WHERE o.api_key_id = k.id) AS order_count,
            (SELECT IFNULL(SUM(o.total), 0) FROM orders o WHERE o.api_key_id = k.id AND o.payment_status = 'paid') AS revenue
     FROM api_keys k ORDER BY k.id DESC`
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(keys.map((k) => ({ ...k, is_active: Boolean(k.is_active) })));
});

app.post('/api/admin/api-keys', requireAdmin, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (name.length < 2) return res.status(400).json({ error: 'Nama mitra minimal 2 karakter.' });
  const contact = String(req.body?.contact || '').trim().slice(0, 190) || null;
  const limit = Math.min(600, Math.max(1, Number(req.body?.rate_limit) || 60));
  const { secret, prefix } = newApiKey();
  const created = run(
    'INSERT INTO api_keys (name, key_prefix, key_hash, contact, rate_limit) VALUES (?, ?, ?, ?, ?)',
    [name, prefix, hashApiKey(secret), contact, limit]
  );
  const admin = getAdmin(req);
  logActivity(
    admin?.email || 'admin',
    'api_key_created',
    'api_keys',
    created.lastInsertRowid,
    `${name} (${prefix}…)`
  );
  res
    .status(201)
    .json({ id: Number(created.lastInsertRowid), name, contact, secret, prefix, rate_limit: limit });
});

app.post('/api/admin/api-keys/:id/revoke', requireAdmin, (req, res) => {
  const key = get('SELECT * FROM api_keys WHERE id = ?', [Number(req.params.id)]);
  if (!key) return res.status(404).json({ error: 'API key tidak ditemukan.' });
  run("UPDATE api_keys SET is_active = 0, revoked_at = datetime('now') WHERE id = ?", [key.id]);
  const admin = getAdmin(req);
  logActivity(admin?.email || 'admin', 'api_key_revoked', 'api_keys', key.id, `${key.name} (${key.key_prefix}…)`);
  res.json({ ok: true });
});

// Isi atau kurangi saldo deposit mitra. Nilai negatif dipakai untuk koreksi.
app.post('/api/admin/api-keys/:id/topup', requireAdmin, (req, res) => {
  const key = get('SELECT * FROM api_keys WHERE id = ?', [Number(req.params.id)]);
  if (!key) return res.status(404).json({ error: 'API key tidak ditemukan.' });
  const amount = Math.round(Number(req.body?.amount));
  if (!Number.isInteger(amount) || amount === 0)
    return res.status(400).json({ error: 'Nominal harus angka dan tidak nol.' });
  if (Math.abs(amount) > 100000000)
    return res.status(400).json({ error: 'Nominal terlalu besar. Maksimal Rp100.000.000.' });
  const note = String(req.body?.note || '').trim().slice(0, 190) || (amount > 0 ? 'Top up saldo' : 'Koreksi saldo');
  const debit = run('UPDATE api_keys SET balance = balance + ? WHERE id = ? AND balance + ? >= 0', [
    amount,
    key.id,
    amount
  ]);
  if (!debit.changes)
    return res.status(400).json({ error: 'Saldo mitra tidak cukup untuk dikurangi sebesar itu.' });
  const sisa = apiKeyBalance(key.id);
  run(
    `INSERT INTO api_key_ledger (api_key_id, type, amount, balance_after, note)
     VALUES (?, ?, ?, ?, ?)`,
    [key.id, amount > 0 ? 'topup' : 'adjustment', amount, sisa, note]
  );
  const admin = getAdmin(req);
  logActivity(admin?.email || 'admin', 'api_key_topup', 'api_keys', key.id, `${key.name}: ${amount > 0 ? '+' : ''}${amount} → saldo ${sisa}`);
  res.json({ ok: true, balance: sisa });
});

// Ubah batas permintaan per menit milik mitra. Bisa nilai mutlak (rate_limit)
// atau penambahan/pengurangan cepat (delta, mis. -10 / +10).
app.post('/api/admin/api-keys/:id/rate-limit', requireAdmin, (req, res) => {
  const key = get('SELECT * FROM api_keys WHERE id = ?', [Number(req.params.id)]);
  if (!key) return res.status(404).json({ error: 'API key tidak ditemukan.' });
  const current = Math.max(1, Number(key.rate_limit) || 60);
  const hasDelta = req.body?.delta !== undefined;
  const value = hasDelta ? current + Math.round(Number(req.body.delta) || 0) : Math.round(Number(req.body?.rate_limit));
  if (!Number.isFinite(value))
    return res.status(400).json({ error: 'Batas per menit harus angka.' });
  const limit = Math.min(600, Math.max(1, value));
  run('UPDATE api_keys SET rate_limit = ? WHERE id = ?', [limit, key.id]);
  const admin = getAdmin(req);
  logActivity(
    admin?.email || 'admin',
    'api_key_rate_limit',
    'api_keys',
    key.id,
    `${key.name}: ${current} → ${limit} permintaan/menit`
  );
  res.json({ ok: true, rate_limit: limit });
});

app.get('/api/admin/admins', requireAdmin, (req, res) => {
  const fromEnv = [...envAdminEmails()];
  const invited = all(
    `SELECT a.email, a.added_by, a.created_at, u.id AS user_id, u.name, u.status
       FROM admin_emails a
       LEFT JOIN users u ON lower(u.email) = a.email
      ORDER BY a.created_at DESC, a.email`
  );
  const primaryReady = Boolean(
    get("SELECT id FROM users WHERE lower(email) = ? AND role = 'admin' AND status = 'active'", [
      PRIMARY_ADMIN_EMAIL
    ])
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({
    from_env: fromEnv,
    invited,
    password_admins: all('SELECT id, username, name, role, last_login_at FROM admin_users ORDER BY id'),
    primary_email: PRIMARY_ADMIN_EMAIL,
    primary_ready: primaryReady,
    otp_enabled: resendConfig().enabled,
    self_email: req.admin.email || null
  });
});

app.post('/api/admin/admins', requireAdmin, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return res.status(400).json({ error: 'Format email tidak valid.' });

  // Admin pertama wajib topnusast@gmail.com dan harus benar-benar sudah bisa
  // masuk lewat OTP sebelum admin lain diundang.
  const primaryReady = Boolean(
    get("SELECT id FROM users WHERE lower(email) = ? AND role = 'admin' AND status = 'active'", [
      PRIMARY_ADMIN_EMAIL
    ])
  );
  if (!primaryReady && email !== PRIMARY_ADMIN_EMAIL)
    return res.status(409).json({
      error: `Admin pertama wajib ${PRIMARY_ADMIN_EMAIL}. Minta email itu login sekali lewat OTP, baru undang admin lain.`
    });

  if (envAdminEmails().has(email))
    return res.status(409).json({ error: 'Email itu sudah admin lewat ADMIN_EMAILS di server.' });
  if (get('SELECT email FROM admin_emails WHERE email = ?', [email]))
    return res.status(409).json({ error: 'Email itu sudah ada di daftar admin.' });

  run('INSERT INTO admin_emails (email, added_by) VALUES (?, ?)', [email, req.admin.username]);
  const promoted = run("UPDATE users SET role = 'admin' WHERE lower(email) = ?", [email]);
  logActivity(
    req.admin.username,
    'admin_invited',
    'admin_emails',
    null,
    `Undang admin: ${email}${promoted.changes ? ' (akun sudah ada)' : ''}`
  );
  res.json({
    ok: true,
    invited: { email, added_by: req.admin.username, user_id: promoted.changes ? 1 : null },
    account_exists: Boolean(promoted.changes)
  });
});

app.delete('/api/admin/admins/:email', requireAdmin, (req, res) => {
  const email = decodeURIComponent(req.params.email || '').trim().toLowerCase();
  if (req.admin.email && email === String(req.admin.email).toLowerCase())
    return res.status(400).json({ error: 'Tidak bisa mencabut akses admin milikmu sendiri.' });
  if (envAdminEmails().has(email))
    return res.status(400).json({ error: 'Email ini admin lewat ADMIN_EMAILS di server. Hapus dari file .env.' });

  const removed = run('DELETE FROM admin_emails WHERE email = ?', [email]);
  if (!removed.changes) return res.status(404).json({ error: 'Email itu tidak ada di daftar.' });
  run("UPDATE users SET role = 'customer' WHERE lower(email) = ?", [email]);
  logActivity(req.admin.username, 'admin_uninvited', 'admin_emails', null, `Cabut akses admin: ${email}`);
  res.json({ ok: true });
});

// Daftar akun pelanggan (users) untuk manajemen: aktivitas terakhir & hapus akun.
app.get('/api/admin/users', requireAdmin, (req, res) => {
  const rows = all(
    `SELECT u.id, u.email, u.name, u.role, u.status, u.created_at, u.chat_code,
            u.last_login_at, u.last_active_at, u.last_order_at,
            (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS order_count,
            (SELECT COALESCE(SUM(o.total),0) FROM orders o WHERE o.user_id = u.id AND o.payment_status = 'paid') AS total_spent
       FROM users u
      ORDER BY COALESCE(u.last_active_at, u.last_login_at, u.created_at) DESC, u.id DESC`
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ users: rows });
});

app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0)
    return res.status(400).json({ error: 'ID user tidak valid.' });
  const target = get('SELECT id, email, role, status FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'Akun tidak ditemukan.' });
  if (target.role === 'admin')
    return res.status(400).json({ error: 'Tidak bisa menghapus akun admin. Cabut akses admin dulu.' });
  if (req.admin?.email && String(req.admin.email).toLowerCase() === String(target.email).toLowerCase())
    return res.status(400).json({ error: 'Tidak bisa menghapus akunmu sendiri.' });

  db.exec('BEGIN');
  try {
    run('DELETE FROM user_sessions WHERE user_id = ?', [id]);
    run('DELETE FROM wallet_ledger WHERE user_id = ?', [id]);
    run('DELETE FROM wallet_topups WHERE user_id = ?', [id]);
    run('DELETE FROM wallets WHERE user_id = ?', [id]);
    // chat: hapus pesan & thread
    const thread = get('SELECT id FROM chat_threads WHERE user_id = ?', [id]);
    if (thread) {
      run('DELETE FROM chat_messages WHERE thread_id = ?', [thread.id]);
      run('DELETE FROM chat_threads WHERE id = ?', [thread.id]);
    }
    // pesanan: lepas kaitan user_id agar riwayat tetap ada, tapi tidak terhubung ke akun
    run('UPDATE orders SET user_id = NULL WHERE user_id = ?', [id]);
    run('DELETE FROM users WHERE id = ?', [id]);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.error('[admin delete user]', e.message);
    return res.status(500).json({ error: 'Gagal menghapus akun.' });
  }
  logActivity(req.admin.username || req.admin.id, 'user_deleted', 'users', id, `Hapus akun: ${target.email}`);
  res.json({ ok: true, removed: target.email });
});

// Hapus login cadangan username+password dari dashboard.
app.delete('/api/admin/password-admins/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID admin tidak valid.' });
  const target = get('SELECT id, username FROM admin_users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'Akun admin tidak ditemukan.' });

  const totalPasswordAdmins = get('SELECT COUNT(*) AS c FROM admin_users').c;
  if (!emailAdminAccounts().length && totalPasswordAdmins <= 1)
    return res.status(400).json({
      error:
        'Ini satu-satunya cara masuk admin. Undang admin email dan login lewat OTP dulu sebelum menghapus login cadangan ini.'
    });

  run('DELETE FROM admin_users WHERE id = ?', [id]);
  logActivity(
    req.admin.username,
    'password_admin_deleted',
    'admin_users',
    id,
    `Login admin dihapus: ${target.username}`
  );
  res.json({ ok: true, removed: target.username });
});

app.get('/api/admin/activity', requireAdmin, (req, res) => {
  const logs = all('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 200');
  res.json({ logs });
});

/* --------------------------- pembayaran & webhook ---------------------- */

// QRIS diproksikan lewat server: API key tidak pernah sampai ke browser.
app.get('/api/payments/kipay/:invoice/qr.png', async (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice).toUpperCase()]);
  if (!order) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  if (!canAccessOrder(req, order).ok) return denyOrder(res);
  const payment = get('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1', [order.id]);
  if (!payment?.provider_ref) return res.status(404).json({ error: 'Transaksi QRIS belum tersedia.' });
  if (!payment.qr_payload) return res.status(404).json({ error: 'Data QR belum tersimpan. Muat ulang invoice.' });
  try {
    // QR dirender dari payload yang tersimpan di database, jadi membuka invoice
    // berkali-kali tidak memanggil API KiPay lagi.
    const png = await renderQrPng(payment.qr_payload);
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'private, max-age=3600');
    res.send(png);
  } catch (err) {
    res.status(502).json({ error: `QR tidak dapat dimuat: ${err.message}` });
  }
});

// Cek status langsung ke KiPay (dipakai halaman status pelanggan & admin).
app.get('/api/payments/kipay/:invoice/check', async (req, res) => {
  const order = get('SELECT * FROM orders WHERE invoice = ?', [String(req.params.invoice).toUpperCase()]);
  if (!order) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });
  if (!canAccessOrder(req, order).ok) return denyOrder(res);
  const result = await syncKipayPayment(order);
  res.json({
    order: orderDetail(ensureDelivered(get('SELECT * FROM orders WHERE id = ?', [order.id]))),
    checked: Boolean(result.checked),
    gateway_error: result.error || null
  });
});

// Webhook KiPay: signature diverifikasi, lalu status dibaca ulang dari API KiPay.
app.post('/api/webhooks/kipay', webhookLimiter, async (req, res) => {
  const rawBody = req.rawBody ? req.rawBody.toString('utf8') : '';
  const cfg = kipayConfig();
  const deliveryId = req.get('X-Webhook-Delivery') || req.get('X-Webhook-Id') || '';

  // Webhook tanpa secret tidak pernah dipercaya. Di production secret wajib.
  if (!cfg.webhookSecret) {
    logActivity('kipay', 'webhook_rejected', 'payments', null, 'KIPAY_WEBHOOK_SECRET belum diisi');
    if (process.env.NODE_ENV === 'production' || process.env.KIPAY_ALLOW_UNSIGNED_WEBHOOK !== 'true') {
      return res.status(503).json({
        error:
          'Webhook secret belum dikonfigurasi. Isi KIPAY_WEBHOOK_SECRET (whsec_...) di Pengaturan admin sebelum webhook diterima.'
      });
    }
  }

  const check = verifyWebhookSignature({
    rawBody,
    timestamp: req.get('X-Webhook-Timestamp') || '',
    deliveryId,
    signature: req.get('X-Webhook-Signature') || ''
  });
  if (!check.ok) {
    logActivity('kipay', 'webhook_rejected', 'payments', null, check.reason);
    return res.status(401).json({ error: 'Signature webhook tidak valid. Webhook ditolak.' });
  }

  let body = {};
  try {
    body = JSON.parse(rawBody || '{}');
  } catch {
    return res.status(400).json({ error: 'Body bukan JSON.' });
  }

  // Idempotency: satu event hanya diproses sekali walau KiPay mengirim ulang.
  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const eventKey = deliveryId || payloadHash;
  const seen = get('SELECT id, result FROM webhook_events WHERE provider = ? AND event_id = ?', [
    'kipay',
    eventKey
  ]);
  if (seen) {
    logActivity('kipay', 'webhook_duplicate', 'payments', null, `Event ${eventKey} sudah diproses`);
    return res.json({ ok: true, duplicate: true, result: seen.result || null });
  }
  run(
    'INSERT INTO webhook_events (provider, event_id, event_type, payload_hash) VALUES (?, ?, ?, ?)',
    ['kipay', eventKey, body.event ? String(body.event).slice(0, 80) : null, payloadHash]
  );

  if (body.event === 'webhook.test') {
    run("UPDATE webhook_events SET result = 'test', processed_at = datetime('now') WHERE provider = ? AND event_id = ?", [
      'kipay',
      eventKey
    ]);
    return res.json({ ok: true, test: true });
  }

  const trx = body.transaction || body.data || {};
  const trxId = trx.trx_id || trx.id;
  if (!trxId) return res.json({ ok: true, ignored: 'no_trx_id' });

  // Top up saldo: kredit wallet, bukan pesanan produk.
  let topup = get('SELECT * FROM wallet_topups WHERE provider_ref = ?', [trxId]);
  if (!topup) {
    const partnerRef = trx.partner_reference_no || trx.partnerReferenceNo || body.partner_reference_no;
    const m = String(partnerRef || '').match(/^SALDO-(\d+)$/i);
    if (m) topup = get('SELECT * FROM wallet_topups WHERE id = ?', [Number(m[1])]);
    if (topup && !topup.provider_ref) {
      run('UPDATE wallet_topups SET provider_ref = ? WHERE id = ?', [trxId, topup.id]);
      topup = get('SELECT * FROM wallet_topups WHERE id = ?', [topup.id]);
    }
  }
  // Top up saldo mitra API (partnerReferenceNo MITRA-<id>).
  let mitraTopup = get('SELECT * FROM api_key_topups WHERE provider_ref = ?', [trxId]);
  if (!mitraTopup) {
    const partnerRef = trx.partner_reference_no || trx.partnerReferenceNo || body.partner_reference_no;
    const m = String(partnerRef || '').match(/^MITRA-(\d+)$/i);
    if (m) mitraTopup = get('SELECT * FROM api_key_topups WHERE id = ?', [Number(m[1])]);
    if (mitraTopup && !mitraTopup.provider_ref) {
      run('UPDATE api_key_topups SET provider_ref = ? WHERE id = ?', [trxId, mitraTopup.id]);
      mitraTopup = get('SELECT * FROM api_key_topups WHERE id = ?', [mitraTopup.id]);
    }
  }
  if (mitraTopup) {
    let status = 'pending';
    try {
      const t = await getTransaction(trxId);
      status = t.status;
    } catch {
      /* pertahankan status pending */
    }
    if (status === 'paid' && mitraTopup.status !== 'paid') {
      const updated = run(
        "UPDATE api_key_topups SET status = 'paid', paid_at = datetime('now') WHERE id = ? AND status != 'paid'",
        [mitraTopup.id]
      );
      if (updated.changes) {
        creditApiKeyBalance(
          mitraTopup.api_key_id,
          mitraTopup.amount,
          `Top up saldo mitra #${mitraTopup.id}`
        );
        logActivity(
          'kipay',
          'api_topup_paid',
          'api_key_topups',
          mitraTopup.id,
          `Saldo mitra +Rp${mitraTopup.amount}`
        );
      }
    } else if (status === 'cancelled' || status === 'expired') {
      run('UPDATE api_key_topups SET status = ? WHERE id = ?', [status, mitraTopup.id]);
    }
    run("UPDATE webhook_events SET result = ?, processed_at = datetime('now') WHERE provider = 'kipay' AND event_id = ?", [
      `api_topup_${status}`,
      eventKey
    ]);
    return res.json({ ok: true, api_topup: mitraTopup.id, status });
  }

  if (topup) {
    let status = 'pending';
    try {
      const t = await getTransaction(trxId);
      status = t.status;
    } catch {
      /* pertahankan status pending */
    }
    if (status === 'paid' && topup.status !== 'paid') {
      try {
        creditWallet(topup.user_id, topup.amount, {
          reason: `Top up saldo #${topup.id}`,
          refType: 'topup',
          refId: topup.id,
          actor: 'kipay',
          idempotencyKey: `topup:${topup.id}`
        });
        run("UPDATE wallet_topups SET status = 'paid', paid_at = datetime('now') WHERE id = ?", [topup.id]);
        logActivity('kipay', 'wallet_topup_paid', 'wallet_topups', topup.id, `Saldo bertambah Rp${topup.amount}`);
      } catch (e) {
        logActivity('kipay', 'wallet_topup_credit_failed', 'wallet_topups', topup.id, e.message);
      }
    } else if (status === 'cancelled' || status === 'expired') {
      run('UPDATE wallet_topups SET status = ? WHERE id = ?', [status, topup.id]);
    }
    run("UPDATE webhook_events SET result = ?, processed_at = datetime('now') WHERE provider = ? AND event_id = ?", [
      `topup_${status}`,
      'kipay',
      eventKey
    ]);
    return res.json({ ok: true, topup: topup.id, status });
  }

  // Donasi BESTeh (partnerReferenceNo DONASI-<id>).
  let donation = get('SELECT * FROM donations WHERE provider_ref = ?', [trxId]);
  if (!donation) {
    const donationRef = trx.partner_reference_no || trx.partnerReferenceNo || body.partner_reference_no;
    const dm = String(donationRef || '').match(/^DONASI-(\d+)$/i);
    if (dm) donation = get('SELECT * FROM donations WHERE id = ?', [Number(dm[1])]);
  }
  if (donation) {
    await syncDonation(donation);
    const fresh = get('SELECT status FROM donations WHERE id = ?', [donation.id]);
    run("UPDATE webhook_events SET result = ?, processed_at = datetime('now') WHERE provider = 'kipay' AND event_id = ?", [
      `donation_${fresh?.status || 'pending'}`,
      eventKey
    ]);
    return res.json({ ok: true, donation: donation.id, status: fresh?.status || 'pending' });
  }

  let order = get(
    'SELECT o.* FROM orders o JOIN payments p ON p.order_id = o.id WHERE p.provider_ref = ? ORDER BY o.id DESC LIMIT 1',
    [trxId]
  );
  if (!order) {
    // Webhook SNAP juga membawa partner_reference_no (= nomor invoice kita).
    const partnerRef = trx.partner_reference_no || trx.partnerReferenceNo || body.partner_reference_no;
    if (partnerRef) order = get('SELECT * FROM orders WHERE invoice = ?', [String(partnerRef).toUpperCase()]);
  }
  if (!order) {
    run(
      "UPDATE webhook_events SET result = 'unknown_transaction', processed_at = datetime('now') WHERE provider = ? AND event_id = ?",
      ['kipay', eventKey]
    );
    return res.json({ ok: true, ignored: 'unknown_transaction' });
  }

  // Jangan percaya status dari payload; verifikasi ulang ke KiPay.
  const result = await syncKipayPayment(order);
  run("UPDATE webhook_events SET result = ?, processed_at = datetime('now') WHERE provider = ? AND event_id = ?", [
    result.order?.order_status || (result.checked ? 'checked' : result.reason || 'unchecked'),
    'kipay',
    eventKey
  ]);
  res.json({ ok: true, checked: Boolean(result.checked), status: result.order?.order_status || null });
});

/* --------------------------- unduhan sementara -------------------------- */

// Pengiriman paket file ke pemilik toko lewat tautan bertoken acak.
// Token disimpan di data/unduhan.token dan tidak pernah di-commit.
const UNDUHAN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'downloads');
const UNDUHAN_TOKEN_FILE = path.join(process.cwd(), 'data', 'unduhan.token');

function unduhanToken() {
  try {
    const existing = fs.readFileSync(UNDUHAN_TOKEN_FILE, 'utf8').trim();
    if (existing) return existing;
  } catch {
    /* file belum ada */
  }
  const token = crypto.randomBytes(16).toString('hex');
  fs.mkdirSync(path.dirname(UNDUHAN_TOKEN_FILE), { recursive: true });
  fs.writeFileSync(UNDUHAN_TOKEN_FILE, token, { mode: 0o600 });
  return token;
}

app.get('/api/unduhan/:token/:file', (req, res) => {
  const expected = Buffer.from(unduhanToken());
  const given = Buffer.from(String(req.params.token || ''));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(404).json({ error: 'Tautan tidak valid.' });
  }
  const name = path.basename(String(req.params.file || ''));
  const full = path.join(UNDUHAN_DIR, name);
  if (!name || !fs.existsSync(full)) return res.status(404).json({ error: 'File tidak ditemukan.' });
  res.setHeader('Cache-Control', 'private, no-store');
  res.download(full, name);
});

/* --------------------------------- SEO ---------------------------------- */

// Alamat resmi toko. Semua canonical, Open Graph, dan sitemap memakai ini.
const SEO_SITE = String(process.env.SITE_URL || 'https://topnusa.biz.id').replace(/\/+$/, '');
const SEO_NAME = 'TopNusa Market';
const SEO_IMAGE = `${SEO_SITE}/topnusa-logo.jpg`;
const SEO_DESCRIPTION =
  'TopNusa Market menjual aplikasi premium seperti YouTube, Vidio, Bstation, Gemini, CapCut, Canva, Spotify, dan Alight Motion. Harga jelas, stok nyata, proses cepat.';

// Halaman publik yang benar-benar ada di aplikasi (tanpa login).
const SEO_PAGES = [
  { path: '/', title: 'Aplikasi Premium & Produk Digital Murah', changefreq: 'daily', priority: '1.0' },
  {
    path: '/produk',
    title: 'Katalog Produk — Aplikasi Premium',
    description:
      'Lihat semua aplikasi premium dan layanan digital TopNusa: YouTube, Vidio, Bstation, Gemini, CapCut, Canva, Spotify, Alight Motion, dan jasa edit video.',
    changefreq: 'daily',
    priority: '0.9'
  },
  {
    path: '/jasa-edit',
    title: 'Jasa Edit Video Profesional',
    description:
      'Jasa edit video TopNusa: Shorts mulai Rp10.000 dan video panjang mulai Rp25.000. Pilih gaya editing, kirim video lewat Gmail, hasil rapi siap upload.',
    changefreq: 'weekly',
    priority: '0.8'
  },
  {
    path: '/donasi',
    title: 'Donasi untuk TopNusa',
    description: 'Dukung TopNusa agar terus menghadirkan produk digital dengan harga terjangkau.',
    changefreq: 'monthly',
    priority: '0.4'
  },
  {
    path: '/artikel',
    title: 'Artikel, Tips, dan Panduan Produk Digital',
    description: 'Baca tips, panduan, dan info terbaru seputar aplikasi premium dan produk digital di TopNusa.',
    changefreq: 'weekly',
    priority: '0.8'
  },
  {
    path: '/bantuan',
    title: 'Pusat Bantuan & Cara Pesan',
    description: 'Cara pesan, cara bayar, dan jawaban pertanyaan umum seputar pembelian di TopNusa Market.',
    changefreq: 'monthly',
    priority: '0.6'
  },
  {
    path: '/api-mitra',
    title: 'API untuk Mitra & Reseller',
    description: 'Program API TopNusa untuk mitra: integrasi produk digital dengan harga reseller.',
    changefreq: 'monthly',
    priority: '0.5'
  },
  {
    path: '/tentang',
    title: 'Tentang TopNusa',
    description: 'TopNusa adalah toko digital yang menyediakan aplikasi premium dan produk digital dengan layanan cepat dan terpercaya.',
    changefreq: 'monthly',
    priority: '0.5'
  },
  {
    path: '/kebijakan-privasi',
    title: 'Kebijakan Privasi',
    description: 'Kebijakan privasi TopNusa: data apa yang dikumpulkan, cara penyimpanan, dan cara meminta penghapusan data.',
    changefreq: 'yearly',
    priority: '0.3'
  },
  {
    path: '/syarat-ketentuan',
    title: 'Syarat dan Ketentuan',
    description: 'Syarat dan ketentuan pemesanan dan pembelian produk digital di TopNusa Market.',
    changefreq: 'yearly',
    priority: '0.3'
  }
];

const SEO_PRIVATE = [
  '/admin',
  '/login/admin',
  '/akun',
  '/riwayat',
  '/checkout',
  '/pesanan',
  '/mailbox',
  '/masuk',
  '/daftar',
  '/lupa-password',
  '/ai-privat',
  '/bantuan/live-chat'
];

const escapeXml = (s) =>
  String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

const escapeHtml = escapeXml;

const clamp = (text, max = 155) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
};

const isoDate = (value) => {
  if (!value) return null;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return `${s.replace(' ', 'T')}Z`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) return `${s}Z`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return null;
};

function seoGraph(extra = []) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${SEO_SITE}/#organization`,
        name: SEO_NAME,
        url: `${SEO_SITE}/`,
        logo: SEO_IMAGE,
        description: SEO_DESCRIPTION
      },
      {
        '@type': 'WebSite',
        '@id': `${SEO_SITE}/#website`,
        name: SEO_NAME,
        url: `${SEO_SITE}/`,
        inLanguage: 'id-ID',
        publisher: { '@id': `${SEO_SITE}/#organization` }
      },
      ...extra.filter(Boolean)
    ]
  };
}

function seoBreadcrumb(items) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: `${SEO_SITE}${item.path}`
    }))
  };
}

function seoHeadBlock({ title, description, canonical, image, type, noindex, jsonLd }) {
  const fullTitle = title ? `${title} | ${SEO_NAME}` : `${SEO_NAME} — Aplikasi Premium & Produk Digital`;
  const robots = noindex
    ? 'noindex, nofollow'
    : 'index, follow, max-image-preview:large, max-snippet:-1';
  const tags = [
    `<link rel="icon" type="image/png" sizes="192x192" href="${SEO_SITE}/favicon.png" />`,
    `<link rel="apple-touch-icon" sizes="180x180" href="${SEO_SITE}/apple-touch-icon.png" />`,
    `<link rel="manifest" href="${SEO_SITE}/site.webmanifest" />`,
    `<title>${escapeHtml(fullTitle)}</title>`,
    `<meta name="description" data-seo="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta name="robots" content="${robots}" />`,
    `<meta property="og:site_name" content="${SEO_NAME}" />`,
    `<meta property="og:locale" content="id_ID" />`,
    `<meta property="og:type" content="${type}" />`,
    `<meta property="og:title" content="${escapeHtml(fullTitle)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(fullTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    `<script type="application/ld+json" data-seo="jsonld">${JSON.stringify(jsonLd)}</script>`
  ];
  return tags.join('\n    ');
}

let seoTemplate = null;

function seoPage({ status = 200, noindex = false, ...meta }) {
  const indexPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.html');
  let html;
  try {
    if (seoTemplate == null) seoTemplate = fs.readFileSync(indexPath, 'utf8');
    html = seoTemplate;
  } catch {
    return null;
  }
  const block = `<!--seo:start-->\n    ${seoHeadBlock({ ...meta, noindex })}\n    <!--seo:end-->`;
  if (html.includes('<!--seo:start-->')) {
    html = html.replace(/<!--seo:start-->[\s\S]*?<!--seo:end-->/, block);
  } else {
    html = html.replace(/<title>[\s\S]*?<\/title>/, block);
  }
  return { status, html };
}

function seoPublicPage(req, res) {
  const pathname = (req.path.replace(/\/+$/, '') || '/').toLowerCase();
  const canonical = `${SEO_SITE}${pathname === '/' ? '/' : req.path.replace(/\/+$/, '')}`;
  const privatePath = SEO_PRIVATE.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  const send = (page, extraHeaders = {}) => {
    if (!page) return res.status(404).type('text/plain').send('Halaman tidak tersedia.');
    res.status(page.status).set('Content-Type', 'text/html; charset=utf-8');
    // HTML selalu diambil segar supaya perubahan situs langsung terlihat.
    res.set('Cache-Control', 'no-store, must-revalidate');
    for (const [key, value] of Object.entries(extraHeaders)) res.set(key, value);
    return res.send(page.html);
  };

  if (privatePath || pathname.startsWith('/admin')) {
    return send(
      seoPage({
        noindex: true,
        title: 'Halaman privat',
        description: 'Halaman ini hanya untuk pengguna yang masuk.',
        canonical,
        image: SEO_IMAGE,
        type: 'website',
        jsonLd: seoGraph()
      }),
      { 'X-Robots-Tag': 'noindex, nofollow' }
    );
  }

  const staticPage = SEO_PAGES.find((p) => p.path === pathname);
  if (staticPage) {
    return send(
      seoPage({
        title: staticPage.title,
        description: staticPage.description || SEO_DESCRIPTION,
        canonical,
        image: SEO_IMAGE,
        type: 'website',
        jsonLd: seoGraph([
          seoBreadcrumb([
            { name: 'Home', path: '/' },
            ...(staticPage.path === '/' ? [] : [{ name: staticPage.title, path: staticPage.path }])
          ])
        ])
      })
    );
  }

  const productMatch = pathname.match(/^\/produk\/([^/]+)$/);
  if (productMatch) {
    const product = get(
      `SELECT p.* FROM products p JOIN categories c ON c.id = p.category_id
       WHERE p.slug = ? AND p.is_active = 1 AND c.is_active = 1`,
      [decodeURIComponent(productMatch[1])]
    );
    if (!product) {
      return send(
        seoPage({
          status: 404,
          noindex: true,
          title: 'Produk tidak ditemukan',
          description: 'Produk yang kamu cari tidak tersedia atau sudah tidak aktif.',
          canonical,
          image: SEO_IMAGE,
          type: 'website',
          jsonLd: seoGraph()
        })
      );
    }
    const variants = all(
      'SELECT price FROM product_variants WHERE product_id = ? AND is_active = 1 AND price IS NOT NULL',
      [product.id]
    );
    const prices = variants.map((v) => Number(v.price)).filter((n) => Number.isFinite(n) && n > 0);
    const description = clamp(product.description || `Beli ${product.name} premium di TopNusa Market. Harga jelas, stok nyata, proses cepat.`);
    const image = product.logo_url ? `${SEO_SITE}${product.logo_url}` : SEO_IMAGE;
    const productLd = {
      '@type': 'Product',
      name: product.name,
      description,
      image,
      brand: { '@type': 'Brand', name: SEO_NAME },
      offers: prices.length
        ? {
            '@type': 'AggregateOffer',
            priceCurrency: 'IDR',
            lowPrice: Math.min(...prices),
            highPrice: Math.max(...prices),
            offerCount: prices.length,
            url: canonical
          }
        : undefined
    };
    return send(
      seoPage({
        title: `${product.name} — Harga & Paket`,
        description,
        canonical,
        image,
        type: 'product',
        jsonLd: seoGraph([
          productLd,
          seoBreadcrumb([
            { name: 'Home', path: '/' },
            { name: 'Produk', path: '/produk' },
            { name: product.name, path: `/produk/${product.slug}` }
          ])
        ])
      })
    );
  }

  const articleMatch = pathname.match(/^\/artikel\/([^/]+)$/);
  if (articleMatch) {
    const article = get("SELECT * FROM articles WHERE slug = ? AND status = 'published'", [
      decodeURIComponent(articleMatch[1])
    ]);
    if (!article) {
      return send(
        seoPage({
          status: 404,
          noindex: true,
          title: 'Artikel tidak ditemukan',
          description: 'Artikel yang kamu cari tidak tersedia.',
          canonical,
          image: SEO_IMAGE,
          type: 'website',
          jsonLd: seoGraph()
        })
      );
    }
    const description = clamp(article.excerpt || article.content || SEO_DESCRIPTION);
    const image = article.cover_url ? `${SEO_SITE}${article.cover_url}` : SEO_IMAGE;
    return send(
      seoPage({
        title: article.title,
        description,
        canonical,
        image,
        type: 'article',
        jsonLd: seoGraph([
          {
            '@type': 'Article',
            headline: article.title,
            description,
            image,
            author: { '@type': 'Person', name: article.author || SEO_NAME },
            publisher: { '@id': `${SEO_SITE}/#organization` },
            datePublished: isoDate(article.published_at) || undefined,
            dateModified: isoDate(article.updated_at || article.published_at) || undefined,
            mainEntityOfPage: canonical
          },
          seoBreadcrumb([
            { name: 'Home', path: '/' },
            { name: 'Artikel', path: '/artikel' },
            { name: article.title, path: `/artikel/${article.slug}` }
          ])
        ])
      })
    );
  }

  // Alamat tidak dikenal: kirim 404 yang benar agar Google tidak mengindeks halaman kosong.
  return send(
    seoPage({
      status: 404,
      noindex: true,
      title: 'Halaman tidak ditemukan',
      description: 'Halaman yang kamu buka tidak tersedia di TopNusa Market.',
      canonical,
      image: SEO_IMAGE,
      type: 'website',
      jsonLd: seoGraph()
    })
  );
}

app.get('/robots.txt', (req, res) => {
  const body = [
    'User-agent: *',
    'Allow: /',
    '',
    '# Googlebot dan Googlebot-Image boleh membaca semua file publik',
    'User-agent: Googlebot',
    'Allow: /',
    '',
    'User-agent: Googlebot-Image',
    'Allow: /',
    '',
    '# Halaman privat',
    '# Logo produk dipakai di hasil pencarian Google',
    'Allow: /api/uploads/',
    'Disallow: /api/',
    'Disallow: /masuk',
    'Disallow: /daftar',
    'Disallow: /lupa-password',
    'Disallow: /akun',
    'Disallow: /riwayat',
    'Disallow: /checkout',
    'Disallow: /pesanan',
    'Disallow: /mailbox',
    'Disallow: /bantuan/live-chat',
    '',
    `Sitemap: ${SEO_SITE}/sitemap.xml`,
    ''
  ].join('\n');
  res.type('text/plain; charset=utf-8').set('Cache-Control', 'public, max-age=3600').send(body);
});

let sitemapCache = { at: 0, xml: '' };

app.get('/sitemap.xml', (req, res) => {
  const now = Date.now();
  if (!sitemapCache.xml || now - sitemapCache.at > 10 * 60 * 1000) {
    const urls = SEO_PAGES.map((page) => ({
      loc: `${SEO_SITE}${page.path}`,
      changefreq: page.changefreq,
      priority: page.priority
    }));

    for (const p of all(
      `SELECT p.slug, p.updated_at FROM products p JOIN categories c ON c.id = p.category_id
       WHERE p.is_active = 1 AND c.is_active = 1 ORDER BY p.id`
    )) {
      urls.push({
        loc: `${SEO_SITE}/produk/${encodeURIComponent(p.slug)}`,
        lastmod: isoDate(p.updated_at),
        changefreq: 'weekly',
        priority: '0.8'
      });
    }

    for (const a of all(
      "SELECT slug, COALESCE(published_at, updated_at) AS updated_at FROM articles WHERE status = 'published' ORDER BY id DESC LIMIT 1000"
    )) {
      urls.push({
        loc: `${SEO_SITE}/artikel/${encodeURIComponent(a.slug)}`,
        lastmod: isoDate(a.updated_at),
        changefreq: 'monthly',
        priority: '0.6'
      });
    }

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls.map((u) =>
        [
          '  <url>',
          `    <loc>${escapeXml(u.loc)}</loc>`,
          u.lastmod ? `    <lastmod>${escapeXml(u.lastmod)}</lastmod>` : null,
          u.changefreq ? `    <changefreq>${u.changefreq}</changefreq>` : null,
          u.priority ? `    <priority>${u.priority}</priority>` : null,
          '  </url>'
        ]
          .filter(Boolean)
          .join('\n')
      ),
      '</urlset>',
      ''
    ].join('\n');

    sitemapCache = { at: now, xml };
  }
  res
    .type('application/xml; charset=utf-8')
    .set('Cache-Control', 'public, max-age=600')
    .send(sitemapCache.xml);
});

/* ------------------------------- static -------------------------------- */

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
if (process.env.NODE_ENV === 'production' && fs.existsSync(dist)) {
  app.use(
  express.static(dist, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) {
        // HTML tidak boleh disimpan di cache supaya versi terbaru situs selalu dipakai.
        res.setHeader('Cache-Control', 'no-store, must-revalidate');
      } else if (/\/assets\//.test(filePath)) {
        // Nama file aset sudah berisi kode unik, aman disimpan lama.
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  })
);
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    return seoPublicPage(req, res);
  });
}


// Webhook smscode (nokos): verifikasi signature HMAC-SHA256, lalu balas 200.
app.post('/api/nokos/webhook', (req, res) => {
  const secret = process.env.SMSCODE_WEBHOOK_SECRET || '';
  const rawBody = req.rawBody ? req.rawBody.toString('utf8') : '';
  const sig = req.get('X-Webhook-Signature') || '';
  if (!secret) return res.status(503).json({ error: 'Webhook secret belum dikonfigurasi.' });
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  let ok = false;
  try {
    ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    ok = false;
  }
  if (!ok) return res.status(401).json({ error: 'Signature webhook tidak valid.' });
  let body = {};
  try { body = JSON.parse(rawBody || '{}'); } catch { /* abaikan */ }
  const event = String(body.event || body.type || '').toLowerCase();
  const data = body.data || body.order || body;
  const smscodeOrderId = String(data.id || data.order_id || body.order_id || '').trim();
  const otp = data.otp_code || data.otp || data.code || null;
  console.log('[nokos webhook]', event, smscodeOrderId, otp);
  try {
    if (smscodeOrderId) {
      const row = get('SELECT * FROM nokos_orders WHERE smscode_order_id = ?', [smscodeOrderId]);
      if (row) {
        if (otp) {
          run(
            `UPDATE nokos_orders SET otp_code = ?, status = 'otp_received', updated_at = datetime('now') WHERE id = ?`,
            [String(otp), row.id]
          );
          void smscodeFinishOrder(row.smscode_order_id);
          const note = `Nomor WhatsApp: ${row.phone_number}\nKode OTP: ${otp}`;
          run(`UPDATE orders SET delivery_note = ?, order_status = 'completed', updated_at = datetime('now') WHERE id = ?`, [
            note,
            row.order_id
          ]);
        }
        if (event.includes('completed')) {
          run(`UPDATE nokos_orders SET status = 'completed', updated_at = datetime('now') WHERE id = ?`, [row.id]);
          run(`UPDATE orders SET order_status = 'completed', updated_at = datetime('now') WHERE id = ?`, [row.order_id]);
        }
        if (event.includes('expired') || event.includes('canceled')) {
          const st = event.includes('expired') ? 'expired' : 'canceled';
          run(`UPDATE nokos_orders SET status = ?, updated_at = datetime('now') WHERE id = ?`, [st, row.id]);
          // Nomor kedaluwarsa/dibatalkan sebelum OTP masuk: kembalikan dana pembeli.
          const ord = get('SELECT * FROM orders WHERE id = ?', [row.order_id]);
          if (ord && ord.payment_status === 'paid' && ord.order_status !== 'completed' && !ord.refunded_at) {
            const amount = Number(ord.total) || 0;
            let credited = 0;
            if (ord.user_id && amount > 0) {
              creditWallet(Number(ord.user_id), amount, {
                reason: `Refund pesanan ${ord.invoice} — nomor nokos ${st === 'expired' ? 'kedaluwarsa' : 'dibatalkan'}`,
                refType: 'order_refund',
                refId: ord.invoice,
                actor: 'system',
                idempotencyKey: `nokos_refund_${ord.invoice}`
              });
              credited = amount;
            }
            const nominal = amount.toLocaleString('id-ID');
            const note = credited
              ? `Nomor WhatsApp ${st === 'expired' ? 'kedaluwarsa' : 'dibatalkan'} sebelum kode masuk. Dana Rp${nominal} sudah dikembalikan ke saldo akunmu.`
              : `Nomor WhatsApp ${st === 'expired' ? 'kedaluwarsa' : 'dibatalkan'}. Dana Rp${nominal} akan dikembalikan admin — hubungi CS.`;
            run(
              "UPDATE orders SET order_status = 'failed', delivery_note = ?, refunded_at = datetime('now'), refunded_amount = ?, updated_at = datetime('now') WHERE id = ?",
              [note, credited, ord.id]
            );
          }
        }
      }
    }
  } catch (e) {
    console.error('[nokos webhook] db error:', e?.message);
  }
  return res.json({ ok: true });
});

app.use((err, req, res, next) => {
  console.error(err);
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({
      error: `Ukuran file terlalu besar. Maksimal ${process.env.AI_MAX_UPLOAD_MB || 300} MB.`
    });
  }
  res.status(500).json({ error: 'Terjadi kesalahan pada server.' });
});

// HOST opsional. Di shared hosting (Passenger) port diberikan lewat process.env.PORT,
// jadi dengarkan di port itu saja (tanpa host) agar routing panel berfungsi.
const HOST = process.env.HOST;

if (HOST) {
  app.listen(PORT, HOST, () => {
    console.log(`TopNusa Market API berjalan di ${HOST}:${PORT}`);
  });
} else {
  app.listen(PORT, () => {
    console.log(`TopNusa Market API berjalan di port ${PORT}`);
  });
}
