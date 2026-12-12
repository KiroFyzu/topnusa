import crypto from 'node:crypto';
import { getSetting } from './db.js';

/**
 * Klien Melo H2H (melostore.id).
 * Kredensial dibaca dari tabel settings (bisa diubah dari dashboard admin)
 * atau dari environment server. Nilai tidak pernah dikirim ke browser.
 */

const DEFAULT_BASE = 'https://api.melostore.id/api/v1/h2h';

export class MelostoreError extends Error {
  constructor(message, status = 0, body = null) {
    super(message);
    this.name = 'MelostoreError';
    this.status = status;
    this.body = body;
  }
}

export function melostoreConfig() {
  const pick = (envKey, settingKey, fallback = '') =>
    String(process.env[envKey] ?? getSetting(settingKey) ?? fallback).trim();
  const apiKey = pick('MELOSTORE_API_KEY', 'melostore_api_key');
  const secretKey = pick('MELOSTORE_SECRET_KEY', 'melostore_secret_key');
  const webhookSecret = pick('MELOSTORE_WEBHOOK_SECRET', 'melostore_webhook_secret');
  const baseUrl = (pick('MELOSTORE_BASE_URL', 'melostore_base_url', DEFAULT_BASE) || DEFAULT_BASE).replace(/\/+$/, '');
  const sandboxSetting = pick('MELOSTORE_SANDBOX', 'melostore_sandbox');
  const sandbox = sandboxSetting === '1' || sandboxSetting.toLowerCase() === 'true';
  return {
    apiKey,
    secretKey,
    webhookSecret,
    baseUrl,
    sandbox,
    enabled: Boolean(apiKey && secretKey),
    storedInDatabase: Boolean(getSetting('melostore_api_key') || getSetting('melostore_secret_key'))
  };
}

export function maskSecret(value) {
  if (!value) return null;
  if (value.length <= 10) return `${value.slice(0, 3)}…`;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

async function request(path, { method = 'GET', body, timeoutMs = 25000 } = {}) {
  const cfg = melostoreConfig();
  if (!cfg.enabled) {
    throw new MelostoreError('Kredensial Melostore belum diisi. Buka menu Melostore di dashboard admin.');
  }
  const headers = {
    Accept: 'application/json',
    'X-API-Key': cfg.apiKey,
    'X-Secret-Key': cfg.secretKey
  };
  const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(`${cfg.baseUrl}${path}`, init);
  } catch (err) {
    throw new MelostoreError(`Tidak bisa menghubungi Melostore: ${err.message}`);
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    let message = data?.message || data?.error || `Melostore membalas HTTP ${res.status}`;
    if (res.status === 401) message = 'Kredensial Melostore ditolak. Periksa API Key dan Secret Key.';
    if (res.status === 403)
      message = 'Akses Melostore ditolak. Periksa status akun dan daftar IP server (191.222.34.236) di whitelist.';
    if (res.status === 429) message = 'Batas permintaan Melostore tercapai. Coba lagi sebentar.';
    throw new MelostoreError(message, res.status, data);
  }

  return data;
}

export const getProfile = () => request('/profile');
export const getBalance = () => request('/profile/balance');

function labelsFromForm(form) {
  const fields = Array.isArray(form?.fields) ? form.fields : [];
  const target = fields.find((f) => f.key === 'customer_target') || fields[0] || null;
  const zone = fields.find((f) => f.key === 'customer_target_zone') || null;
  return {
    targetLabel: target?.name || null,
    targetPlaceholder: target?.placeholder || null,
    targetRequired: target?.required !== false,
    zoneLabel: zone?.name || null,
    zoneRequired: zone?.required === true,
    notice: form?.notice?.id || form?.notice?.en || null,
    fields: fields.map((f) => ({
      key: f.key,
      name: f.name,
      type: f.type,
      required: f.required === true,
      options: Array.isArray(f.options) ? f.options.map((o) => ({ label: o.label, value: o.value })) : null
    }))
  };
}

/**
 * Ambil seluruh katalog reguler akun ini.
 * Endpoint memakai cursor (next_cursor) dan dibatasi 20 request/menit,
 * jadi antar halaman diberi jeda singkat.
 */
export async function fetchCatalogue({ maxPages = 20, delayMs = 3200 } = {}) {
  const skus = [];
  const brands = new Map();
  let cursor = null;
  let pages = 0;

  for (;;) {
    const qs = new URLSearchParams({ limit: '500' });
    if (cursor) qs.set('cursor', cursor);
    const page = await request(`/pricelists?${qs.toString()}`);
    const rows = Array.isArray(page?.data) ? page.data : [];
    const forms = page?.meta?.inquiry_forms || {};

    const brandMap = new Map();
    for (const b of page?.meta?.brands || []) {
      brandMap.set(Number(b.id), b);
      brands.set(Number(b.id), b);
    }

    for (const row of rows) {
      const brand = brandMap.get(Number(row.brand_id)) || brands.get(Number(row.brand_id)) || null;
      const form = labelsFromForm(forms[row.inquiry_form_key]);
      skus.push({
        sku_code: String(row.sku_code),
        name: String(row.name || row.sku_code),
        price: Number(row.price) || 0,
        category_name: row.category_name || null,
        brand_id: row.brand_id != null ? Number(row.brand_id) : null,
        brand_name: brand?.name || row.category_name || null,
        brand_thumbnail: brand?.thumbnail || null,
        type_name: row.type_name || null,
        server_name: row.server_name || null,
        status: row.status || 'active',
        inquiry_form_key: row.inquiry_form_key || null,
        description: row.h2h_description || row.description || null,
        target_label: form.targetLabel,
        target_placeholder: form.targetPlaceholder,
        zone_label: form.zoneLabel,
        zone_required: form.zoneRequired,
        form_fields: form.fields,
        notice: form.notice
      });
    }

    pages += 1;
    cursor = page?.meta?.pagination?.next_cursor || null;
    const hasMore = page?.meta?.pagination?.has_more ?? Boolean(cursor);
    if (!hasMore || !cursor || pages >= maxPages) break;
    await new Promise((r) => setTimeout(r, delayMs));
  }

  return { skus, brands: [...brands.values()] };
}

export function createTransaction({ skuCode, customerTarget, customerTargetZone, buyerTrxId, email, additionalData }) {
  const cfg = melostoreConfig();
  const payload = {
    sku_code: skuCode,
    customer_target: String(customerTarget),
    buyer_trx_id: buyerTrxId
  };
  if (customerTargetZone) payload.customer_target_zone = String(customerTargetZone);
  if (email) payload.additional_data = { email: String(email) };
  if (additionalData && typeof additionalData === 'object') {
    payload.additional_data = { ...(payload.additional_data || {}), ...additionalData };
  }
  // Kosongkan = mengikuti pengaturan mode akun di dashboard Melostore.
  if (cfg.sandbox) payload.sandbox_mode = true;
  return request('/transaction', { method: 'POST', body: payload });
}

export const getTransaction = (id) => request(`/transaction/${encodeURIComponent(id)}`);

/** Daftar game yang mendukung pengecekan nama akun (endpoint publik). */
export async function fetchCheckGames() {
  const cfg = melostoreConfig();
  if (!cfg.enabled) throw new MelostoreError('Kredensial Melostore belum diisi.');
  let res;
  try {
    res = await fetch(`${cfg.baseUrl}/check-nickname/games`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20000)
    });
  } catch (err) {
    throw new MelostoreError(`Tidak bisa menghubungi Melostore: ${err.message}`);
  }
  if (!res.ok) throw new MelostoreError(`Melostore membalas HTTP ${res.status}`, res.status);
  const data = await res.json().catch(() => null);
  return Array.isArray(data?.games) ? data.games : [];
}

/** Cek nama akun game sebelum pembeli menyelesaikan pesanan. */
export function checkNickname({ gameCode, customerTarget, customerTargetZone }) {
  const body = { game_code: String(gameCode), customer_target: String(customerTarget) };
  if (customerTargetZone) body.customer_target_zone = String(customerTargetZone);
  return request('/check-nickname', { method: 'POST', body, timeoutMs: 30000 });
}

/** Signature webhook: hex HMAC-SHA256 atas body mentah memakai Webhook Secret. */
export function verifyWebhookSignature(rawBody, signature, secret) {
  if (!secret) return { ok: false, reason: 'Webhook secret Melostore belum diisi.' };
  const sig = String(signature || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sig)) return { ok: false, reason: 'Header X-H2H-Signature tidak valid.' };
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(sig, 'hex');
  if (given.length !== expected.length) return { ok: false, reason: 'Signature tidak cocok.' };
  return crypto.timingSafeEqual(expected, given)
    ? { ok: true }
    : { ok: false, reason: 'Signature tidak cocok.' };
}
