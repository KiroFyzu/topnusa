/**
 * Pengiriman email transaksional lewat Resend (https://resend.com).
 *
 * Dipakai untuk mengirim kode OTP login. Tidak memakai SDK tambahan — cukup
 * fetch ke REST API Resend supaya dependensi tetap minimal dan mudah diuji.
 *
 * Konfigurasi (di .env):
 *   RESEND_API_KEY=re_...        (wajib agar OTP aktif)
 *   RESEND_FROM_EMAIL=...        (opsional; default onboarding@resend.dev untuk uji)
 *
 * Catatan: alamat pengirim harus terverifikasi di Resend. Untuk uji coba tanpa
 * domain terverifikasi, Resend mengizinkan onboarding@resend.dev (hanya mengirim
 * ke email akun Resend-mu).
 */
import { getSetting } from './db.js';

const RESEND_API_URL = 'https://api.resend.com/emails';

function setting(key, fallback = '') {
  try {
    const value = getSetting(key);
    return value != null && value !== '' ? value : fallback;
  } catch {
    return fallback;
  }
}

export function resendConfig() {
  const apiKey = String(setting('resend_api_key', process.env.RESEND_API_KEY || '')).trim();
  const fromEmail = String(setting('resend_from_email', process.env.RESEND_FROM_EMAIL || '')).trim() || 'onboarding@resend.dev';
  return { apiKey, fromEmail, enabled: apiKey.length > 0 };
}

/**
 * Kirim email OTP. Melempar Error bila gagal (caller tangani).
 * @param {string} to - alamat email penerima
 * @param {string} code - kode OTP (6 digit)
 * @param {number} [expiresMinutes=5] - masa berlaku
 * @param {'login'|'register'|'reset'} [purpose='login'] - jenis kode
 * @returns {Promise<{id:string}>}
 */
export async function sendOtpEmail(to, code, expiresMinutes = 5, purpose = 'login') {
  const cfg = resendConfig();
  if (!cfg.enabled) {
    const err = new Error('Pengiriman email belum dikonfigurasi (RESEND_API_KEY kosong).');
    err.code = 'RESEND_NOT_CONFIGURED';
    throw err;
  }
  const copy = {
    login: {
      subject: 'Kode verifikasi 2 langkah TopNusa Market',
      heading: 'Verifikasi 2 langkah',
      intro: 'Gunakan kode berikut untuk menyelesaikan proses masuk ke TopNusa Market.'
    },
    register: {
      subject: 'Kode verifikasi pendaftaran TopNusa Market',
      heading: 'Verifikasi pendaftaran',
      intro: 'Gunakan kode berikut untuk menyelesaikan pendaftaran akun TopNusa Market.'
    },
    reset: {
      subject: 'Kode reset password TopNusa Market',
      heading: 'Reset password',
      intro: 'Gunakan kode berikut untuk mengatur ulang password akun TopNusa Market.'
    }
  }[purpose] || {
    subject: 'Kode TopNusa Market',
    heading: 'Kode verifikasi',
    intro: 'Gunakan kode berikut untuk melanjutkan di TopNusa Market.'
  };

  const res = await fetch(RESEND_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      from: `TopNusa Market <${cfg.fromEmail}>`,
      to: [String(to).trim()],
      subject: copy.subject,
      html: `
        <div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px">
          <h2 style="margin:0 0 8px">${copy.heading}</h2>
          <p style="color:#555;margin:0 0 16px">${copy.intro} Berlaku ${expiresMinutes} menit.</p>
          <div style="font-size:32px;font-weight:700;letter-spacing:6px;padding:16px 20px;background:#f3f4f6;border-radius:12px;text-align:center">${code}</div>
          <p style="color:#888;font-size:13px;margin:16px 0 0">Jangan bagikan kode ini ke siapapun. Jika kamu tidak meminta kode ini, abaikan email ini.</p>
        </div>
      `,
      text: `${copy.heading} TopNusa Market: ${code}\nBerlaku ${expiresMinutes} menit. Jangan bagikan ke siapapun.`
    })
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = data?.message || data?.error || `Resend menolak permintaan (${res.status}).`;
    const err = new Error(message);
    err.code = 'RESEND_SEND_FAILED';
    err.status = res.status;
    throw err;
  }
  return { id: data?.id || null };
}
const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Kirim data akun pesanan ke email pembeli setelah pembayaran lunas.
 * @param {string} to - email pembeli
 * @param {{invoice:string,total:number,items:Array<{product_name:string,variant_name:string,duration?:string,login_type?:string,email?:string,password?:string,link?:string,note?:string}>,orderUrl?:string,whatsapp?:string}} data
 * @returns {Promise<{id:string}>}
 */
export async function sendOrderAccountsEmail(to, data) {
  const cfg = resendConfig();
  if (!cfg.enabled) {
    const err = new Error('Pengiriman email belum dikonfigurasi (RESEND_API_KEY kosong).');
    err.code = 'RESEND_NOT_CONFIGURED';
    throw err;
  }

  const rows = data.items
    .map((item) => {
      const detail = [];
      if (item.email) detail.push(`Email: ${item.email}`);
      if (item.password) detail.push(`Password: ${item.password}`);
      if (item.link) detail.push(`Link akses: ${item.link}`);
      if (item.note) detail.push(`Catatan: ${item.note}`);
      const lines = detail.length
        ? detail
        : [item.login_type === 'invite' ? 'Undangan dikirim admin lewat chat.' : 'Detail akun menyusul dari admin.'];
      return `
        <tr>
          <td style="padding:12px 0;border-bottom:1px solid #eee">
            <div style="font-weight:600;color:#111">${escapeHtml(item.product_name)} · ${escapeHtml(item.variant_name)}${item.duration ? ` · ${escapeHtml(item.duration)}` : ''}</div>
            <div style="color:#333;font-size:14px;margin-top:6px;white-space:pre-line">${escapeHtml(lines.join('\n'))}</div>
          </td>
        </tr>`;
    })
    .join('');

  const orderLink = data.orderUrl
    ? `<p style="margin:16px 0 0"><a href="${escapeHtml(data.orderUrl)}" style="color:#0b2a8a">Buka halaman pesanan</a></p>`
    : '';
  const waLine = data.whatsapp
    ? `<p style="color:#888;font-size:13px;margin:8px 0 0">Butuh bantuan? Hubungi admin di WhatsApp ${escapeHtml(data.whatsapp)}.</p>`
    : '';
  const plain = data.items
    .map((item) => {
      const detail = [
        item.email ? `Email: ${item.email}` : null,
        item.password ? `Password: ${item.password}` : null,
        item.link ? `Link akses: ${item.link}` : null,
        item.note ? `Catatan: ${item.note}` : null
      ].filter(Boolean);
      return `${item.product_name} - ${item.variant_name}\n${detail.length ? detail.join('\n') : 'Detail akun menyusul dari admin.'}`;
    })
    .join('\n\n');

  const res = await fetch(RESEND_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      from: `TopNusa Market <${cfg.fromEmail}>`,
      to: [String(to).trim()],
      subject: `Data akun pesanan ${data.invoice} — TopNusa Market`,
      html: `
        <div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px">
          <h2 style="margin:0 0 8px">Pembayaran diterima 🎉</h2>
          <p style="color:#555;margin:0 0 4px">Terima kasih sudah berbelanja. Berikut data akun untuk pesanan <strong>${escapeHtml(data.invoice)}</strong>.</p>
          <p style="color:#555;margin:0 0 16px">Total dibayar: <strong>Rp${Number(data.total || 0).toLocaleString('id-ID')}</strong></p>
          <table style="width:100%;border-collapse:collapse">${rows}</table>
          ${orderLink}
          ${waLine}
          <p style="color:#888;font-size:13px;margin:16px 0 0">Simpan email ini. Jangan bagikan data akun ke orang lain.</p>
        </div>
      `,
      text: `Pembayaran diterima. Pesanan ${data.invoice} — total Rp${Number(data.total || 0).toLocaleString('id-ID')}\n\n${plain}\n\n${data.orderUrl ? `Buka pesanan: ${data.orderUrl}\n` : ''}Simpan email ini dan jangan bagikan data akun ke orang lain.`
    })
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = body?.message || body?.error || `Resend menolak permintaan (${res.status}).`;
    const err = new Error(message);
    err.code = 'RESEND_SEND_FAILED';
    err.status = res.status;
    throw err;
  }
  return { id: body?.id || null };
}
