import { useEffect, useMemo, useState } from 'react';
import { api, rupiah, dateID } from '../../lib/api.js';
import { Icon } from '../../components/Icons.jsx';
import { ErrorState, Spinner } from '../../components/ui.jsx';

export default function ApiKeys() {
  const [keys, setKeys] = useState(null);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({ name: '', contact: '', rate_limit: '60' });
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(null);
  const [copied, setCopied] = useState(null);
  const [drafts, setDrafts] = useState({});

  const base = typeof window !== 'undefined' ? window.location.origin : '';

  const load = () => {
    setError(null);
    api('/api/admin/api-keys')
      .then(setKeys)
      .catch((e) => setError(e.message));
  };

  useEffect(load, []);

  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api('/api/admin/api-keys', {
        method: 'POST',
        body: {
          name: form.name,
          contact: form.contact,
          rate_limit: Number(form.rate_limit) || 60
        }
      });
      setCreated(res);
      setForm({ name: '', contact: '', rate_limit: '60' });
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (row) => {
    if (!window.confirm(`Cabut API key "${row.name}"? Pemakai key ini langsung tidak bisa membuat pesanan.`))
      return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/api-keys/${row.id}/revoke`, { method: 'POST' });
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const topup = async (row) => {
    const input = window.prompt(
      `Isi saldo untuk "${row.name}" (Rp). Saldo sekarang ${rupiah(row.balance)}.\nBoleh negatif untuk koreksi, contoh -5000.`,
      '50000'
    );
    if (input == null) return;
    const amount = Math.round(Number(String(input).replace(/[.\s]/g, '')));
    if (!Number.isFinite(amount) || !amount) {
      setError('Nominal saldo tidak valid.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/api-keys/${row.id}/topup`, { method: 'POST', body: { amount } });
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const clearDraft = (id) =>
    setDrafts((d) => {
      const next = { ...d };
      delete next[id];
      return next;
    });

  // Simpan batas per menit: bisa dari nilai yang diketik langsung atau dari
  // tombol − / + (delta). Nilai selalu dijepit ke 1–600.
  const saveRateLimit = async (row, input) => {
    const base = Number(row.rate_limit || 60);
    const isDelta = typeof input === 'number';
    const raw = isDelta ? base + input : String(input).trim();
    clearDraft(row.id);
    if (raw === '') return;
    const next = Math.min(600, Math.max(1, isDelta ? raw : Math.round(Number(raw))));
    if (!Number.isFinite(next) || next === base) return;
    const body = isDelta ? { delta: input } : { rate_limit: next };
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/api-keys/${row.id}/rate-limit`, { method: 'POST', body });
      setKeys((rows) => rows.map((r) => (r.id === row.id ? { ...r, rate_limit: next } : r)));
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async (label, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied(`Gagal menyalin ${label}. Salin manual ya.`);
    }
  };

  const examples = useMemo(() => {
    const token = created?.secret || 'KUNCI_API_MITRA';
    return {
      catalog: `curl ${base}/api/v1/catalog \\
  -H "Authorization: Bearer ${token}"`,
      order: `curl -X POST ${base}/api/v1/orders \\
  -H "Authorization: Bearer ${token}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "variant_id": 1,
    "name": "Budi Santoso",
    "whatsapp": "081234567890",
    "email": "budi@email.com",
    "idempotency_key": "order-001"
  }'`,
      status: `curl ${base}/api/v1/orders/TNM-XXXXXX \\
  -H "Authorization: Bearer ${token}"`
    };
  }, [base, created]);

  if (error && !keys) return <ErrorState message={error} />;
  if (!keys) return <Spinner label="Memuat API key…" />;

  return (
    <>
      <div className="page-head">
        <h1>API Reseller</h1>
        <p>
          Mitra bisa mendaftar sendiri di halaman publik <a href="/api-mitra">/api-mitra</a>. Dari sini
          Anda memantau kunci mereka, mengisi saldo deposit, dan mencabut kunci bila perlu. Pesanan
          mitra dibayar dari saldo deposit — pembayaran ke pelanggan mitra memakai gateway mereka sendiri.
          Batas permintaan per menit tiap mitra bisa diketik langsung di tabel (tekan Enter untuk menyimpan)
          atau diubah cepat lewat tombol − / + (rentang 1–600, tombol melompat 10).
        </p>
      </div>

      {error && <div className="form-error">{error}</div>}

      <div className="card" style={{ padding: 20, marginBottom: 16 }}>
        <h3 style={{ fontSize: 14, marginBottom: 12 }}>Buat kunci API baru</h3>
        <form className="stack" onSubmit={create}>
          <input
            className="input"
            placeholder="Nama mitra / toko (wajib)"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            required
          />
          <input
            className="input"
            placeholder="Kontak mitra: WhatsApp / email (opsional)"
            value={form.contact}
            onChange={(e) => setForm({ ...form, contact: e.target.value })}
          />
          <label className="small muted" htmlFor="rate-limit">
            Batas permintaan per menit
          </label>
          <input
            id="rate-limit"
            className="input"
            type="number"
            min="1"
            max="600"
            value={form.rate_limit}
            onChange={(e) => setForm({ ...form, rate_limit: e.target.value })}
          />
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? 'Membuat…' : 'Buat kunci API'}
          </button>
        </form>
      </div>

      {created && (
        <div className="card" style={{ padding: 20, marginBottom: 16, border: '1px solid #f59e0b' }}>
          <h3 style={{ fontSize: 14, marginBottom: 6 }}>Kunci untuk {created.name}</h3>
          <p className="small muted" style={{ marginBottom: 10 }}>
            Simpan dan kirim kunci ini sekarang. Demi keamanan, nilainya hanya ditampilkan sekali di
            sini dan tidak bisa dilihat lagi setelah halaman ditutup.
          </p>
          <pre
            style={{
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
              background: '#0f172a',
              color: '#f8fafc',
              padding: 12,
              borderRadius: 10,
              fontSize: 13,
              marginBottom: 10
            }}
          >
            {created.secret}
          </pre>
          <div className="row" style={{ gap: 8, display: 'flex' }}>
            <button type="button" className="btn btn-sm" onClick={() => copy('kunci', created.secret)}>
              <Icon name="check" size={14} /> Salin kunci
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setCreated(null)}>
              Tutup
            </button>
          </div>
        </div>
      )}

      <div className="panel" style={{ marginBottom: 16 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Nama mitra</th>
              <th>Kunci</th>
              <th>Saldo</th>
              <th>Batas / menit</th>
              <th>Pesanan</th>
              <th>Omzet lunas</th>
              <th>Terakhir dipakai</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {keys.length === 0 && (
              <tr>
                <td colSpan={9} className="muted small">
                  Belum ada mitra. Mitra bisa mendaftar sendiri di halaman /api-mitra, atau buat kunci
                  manual lewat form di atas.
                </td>
              </tr>
            )}
            {keys.map((row) => (
              <tr key={row.id}>
                <td>
                  <strong>{row.name}</strong>
                  {row.contact ? <div className="small muted">{row.contact}</div> : null}
                </td>
                <td className="small mono">{row.key_prefix}…</td>
                <td>{rupiah(row.balance)}</td>
                <td>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      title={"Kurangi 10 batas per menit"}
                      aria-label={`Kurangi batas permintaan ${row.name} per menit`}
                      onClick={() => saveRateLimit(row, -10)}
                      disabled={busy || Number(row.rate_limit) <= 1}
                    >
                      −
                    </button>
                    <input
                      className="input mono"
                      type="number"
                      inputMode="numeric"
                      min="1"
                      max="600"
                      step="1"
                      aria-label={`Batas permintaan ${row.name} per menit`}
                      title="Ketik batas per menit lalu tekan Enter"
                      value={drafts[row.id] ?? String(row.rate_limit)}
                      onChange={(e) => setDrafts((d) => ({ ...d, [row.id]: e.target.value }))}
                      onBlur={(e) => saveRateLimit(row, e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      disabled={busy}
                      style={{ width: 62, padding: '4px 6px', textAlign: 'center' }}
                    />
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      title={"Tambah 10 batas per menit"}
                      aria-label={`Tambah batas permintaan ${row.name} per menit`}
                      onClick={() => saveRateLimit(row, 10)}
                      disabled={busy || Number(row.rate_limit) >= 600}
                    >
                      +
                    </button>
                  </div>
                </td>
                <td>{row.order_count}</td>
                <td>{rupiah(row.revenue)}</td>
                <td className="small muted">{row.last_used_at ? dateID(row.last_used_at) : 'Belum dipakai'}</td>
                <td>
                  <span className={`badge ${row.is_active ? 'badge-success' : 'badge-muted'}`}>
                    {row.is_active ? 'Aktif' : 'Dicabut'}
                  </span>
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-sm" onClick={() => topup(row)} disabled={busy}>
                      Isi saldo
                    </button>
                    {row.is_active ? (
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => revoke(row)} disabled={busy}>
                        Cabut
                      </button>
                    ) : (
                      <span className="small muted">Dicabut</span>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card" style={{ padding: 20 }}>
        <h3 style={{ fontSize: 14, marginBottom: 6 }}>Cara pakai API</h3>
        <p className="small muted" style={{ marginBottom: 12 }}>
          Kirim kunci di header <span className="mono">Authorization: Bearer &lt;kunci&gt;</span>. Semua
          respons berformat JSON. Harga dan stok mengikuti data toko secara langsung.
        </p>
        <ul className="small" style={{ marginBottom: 14, paddingLeft: 18 }}>
          <li>
            <span className="mono">GET /api/v1/catalog</span> — daftar produk, paket, harga, dan stok.
          </li>
          <li>
            <span className="mono">GET /api/v1/products/:slug</span> — detail satu produk.
          </li>
          <li>
            <span className="mono">POST /api/v1/orders</span> — buat pesanan baru (isi{' '}
            <span className="mono">variant_id</span>, nama, WhatsApp, email). Harga otomatis dipotong
            dari saldo mitra; bila saldo kurang, respons <span className="mono">402 SALDO_HABIS</span>.
            Pakai <span className="mono">idempotency_key</span> agar aman dikirim ulang.
          </li>
          <li>
            <span className="mono">GET /api/v1/me</span> — saldo mitra dan mutasi terakhir.
          </li>
          <li>
            <span className="mono">POST /api/v1/register</span> — dipakai halaman pendaftaran mitra
            sendiri (<a href="/api-mitra">/api-mitra</a>).
          </li>
          <li>
            <span className="mono">GET /api/v1/orders/:invoice</span> — cek status pembayaran dan data
            akun yang sudah dikirim.
          </li>
        </ul>
        {[
          ['Katalog', 'catalog', examples.catalog],
          ['Buat pesanan', 'order', examples.order],
          ['Cek pesanan', 'status', examples.status]
        ].map(([label, key, code]) => (
          <div key={key} style={{ marginBottom: 14 }}>
            <div className="row" style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
              <strong className="small">{label}</strong>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => copy(label, code)}>
                Salin
              </button>
            </div>
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
                background: '#0f172a',
                color: '#f8fafc',
                padding: 12,
                borderRadius: 10,
                fontSize: 12,
                margin: 0
              }}
            >
              {code}
            </pre>
          </div>
        ))}
        {copied && <div className="small text-green">{copied.startsWith('Gagal') ? copied : `${copied} tersalin.`}</div>}
      </div>
    </>
  );
}
