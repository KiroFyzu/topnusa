import { useEffect, useMemo, useState } from 'react';
import { api, rupiah } from '../../lib/api.js';
import { Badge, Field, Toast } from '../../components/ui.jsx';

/**
 * Integrasi produk dari melolostore.id (Melo H2H):
 * kunci API, tes koneksi, tarik katalog supplier, lalu impor SKU jadi produk toko.
 */
export default function Melostore() {
  const [info, setInfo] = useState(null);
  const [form, setForm] = useState({
    api_key: '',
    secret_key: '',
    webhook_secret: '',
    base_url: '',
    sandbox: false
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);

  const [syncing, setSyncing] = useState(false);
  const [catalog, setCatalog] = useState({ skus: [], brands: [] });
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [q, setQ] = useState('');
  const [brand, setBrand] = useState('');
  const [onlyActive, setOnlyActive] = useState(true);
  const [selected, setSelected] = useState(() => new Set());
  const [importing, setImporting] = useState(false);

  const loadInfo = async () => {
    const data = await api('/api/admin/melostore').catch(() => null);
    if (data) setInfo(data);
  };

  useEffect(() => {
    loadInfo();
  }, []);

  const loadCatalog = async (params = {}) => {
    const qs = new URLSearchParams();
    const query = params.q ?? q;
    const brandId = params.brand ?? brand;
    if (query) qs.set('q', query);
    if (brandId) qs.set('brand', brandId);
    if (params.onlyActive ?? onlyActive) qs.set('active', '1');
    qs.set('limit', '400');
    const data = await api(`/api/admin/melostore/skus?${qs.toString()}`);
    setCatalog(data);
    setCatalogLoaded(true);
    return data;
  };

  useEffect(() => {
    if (info?.cached_skus > 0) loadCatalog().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.cached_skus]);

  const saveCredentials = async (e) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await api('/api/admin/melostore/credentials', { method: 'POST', body: form });
      setInfo((prev) => ({ ...prev, ...res, enabled: res.enabled, sandbox: res.sandbox }));
      setForm({ api_key: '', secret_key: '', webhook_secret: '', base_url: '', sandbox: res.sandbox });
      setToast('Kredensial Melostore disimpan. Langsung aktif tanpa restart.');
      await loadInfo();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    setTestResult(null);
    setError(null);
    setTesting(true);
    try {
      const res = await api('/api/admin/melostore/test', { method: 'POST' });
      setTestResult(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setTesting(false);
    }
  };

  const syncCatalogue = async () => {
    setError(null);
    setSyncing(true);
    try {
      const res = await api('/api/admin/melostore/sync', { method: 'POST' });
      await loadInfo();
      await loadCatalog();
      setToast(`Katalog ditarik: ${res.total} produk dari ${res.brands} brand.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSyncing(false);
    }
  };

  const toggle = (code) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const visibleCodes = useMemo(() => catalog.skus.map((s) => s.sku_code), [catalog.skus]);
  const allVisibleSelected = visibleCodes.length > 0 && visibleCodes.every((c) => selected.has(c));

  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleCodes.forEach((c) => next.delete(c));
      else visibleCodes.forEach((c) => next.add(c));
      return next;
    });
  };

  const importSelected = async () => {
    setError(null);
    setImporting(true);
    try {
      const res = await api('/api/admin/melostore/import', {
        method: 'POST',
        body: { sku_codes: [...selected] }
      });
      setSelected(new Set());
      await loadInfo();
      setToast(
        `Selesai: ${res.products} produk baru, ${res.created} paket baru, ${res.updated} paket diperbarui. Cek di menu Produk & Stok.`
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  };

  const webhookUrl =
    typeof window !== 'undefined' && info?.webhook_path
      ? `${window.location.origin}${info.webhook_path}`
      : info?.webhook_path;

  return (
    <>
      <Toast message={toast} onClose={() => setToast(null)} />

      <div className="admin-cols">
        <div className="panel">
          <div className="panel-head">
            <div>
              <h3>Koneksi Melostore</h3>
              <p>
                Produk diambil dan pesanan diproses lewat Melo H2H (melostore.id). Kunci hanya dibaca di
                server.
              </p>
            </div>
          </div>

          <div className="summary-row">
            <span>Status</span>
            <span>
              {info?.enabled ? <Badge tone="success">Terhubung</Badge> : <Badge tone="warn">Belum diisi</Badge>}
            </span>
          </div>
          <div className="summary-row">
            <span>Mode</span>
            <span>{info?.sandbox ? 'Sandbox (uji coba)' : 'Live'}</span>
          </div>
          <div className="summary-row">
            <span>API key tersimpan</span>
            <span className="mono small">{info?.api_key_hint || '—'}</span>
          </div>
          <div className="summary-row">
            <span>Secret key tersimpan</span>
            <span className="mono small">{info?.secret_key_hint || '—'}</span>
          </div>
          <div className="summary-row">
            <span>Webhook secret</span>
            <span>
              {info?.webhook_secret_configured ? (
                <Badge tone="success">Terpasang</Badge>
              ) : (
                <Badge tone="warn">Belum diisi</Badge>
              )}
            </span>
          </div>
          <div className="summary-row">
            <span>URL webhook</span>
            <span className="mono small" style={{ textAlign: 'right', maxWidth: '60%' }}>
              {webhookUrl || '—'}
            </span>
          </div>
          <div className="summary-row">
            <span>Katalog tersimpan</span>
            <span>
              {info?.cached_skus || 0} produk
              {info?.last_sync ? <span className="small muted"> · {info.last_sync} UTC</span> : null}
            </span>
          </div>
          <div className="summary-row">
            <span>Paket toko dari Melostore</span>
            <span>{info?.linked_variants || 0} paket</span>
          </div>

          {error && <div className="form-error">{error}</div>}

          <form onSubmit={saveCredentials} className="mt-12">
            <Field
              label="API Key"
              hint={info?.api_key_hint ? `Tersimpan: ${info.api_key_hint}. Kosongkan bila tidak diubah.` : 'Dari dashboard Melo H2H → Credentials.'}
            >
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={form.api_key}
                onChange={(e) => setForm({ ...form, api_key: e.target.value })}
              />
            </Field>
            <Field label="Secret Key">
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={form.secret_key}
                onChange={(e) => setForm({ ...form, secret_key: e.target.value })}
              />
            </Field>
            <Field label="Webhook Secret" hint="Dipakai untuk memverifikasi hasil pesanan yang dikirim Melostore.">
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={form.webhook_secret}
                onChange={(e) => setForm({ ...form, webhook_secret: e.target.value })}
              />
            </Field>
            <Field
              label="Base URL"
              hint={`Kosongkan untuk memakai ${info?.base_url || 'https://api.melostore.id/api/v1/h2h'}.`}
            >
              <input
                className="input"
                value={form.base_url}
                onChange={(e) => setForm({ ...form, base_url: e.target.value })}
                placeholder={info?.base_url || 'https://api.melostore.id/api/v1/h2h'}
              />
            </Field>
            <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
              <input
                type="checkbox"
                checked={form.sandbox}
                onChange={(e) => setForm({ ...form, sandbox: e.target.checked })}
              />
              Mode sandbox (pesanan tidak memotong saldo Melostore)
            </label>
            <div className="row">
              <button className="btn" type="submit" disabled={saving}>
                {saving ? 'Menyimpan…' : 'Simpan kredensial'}
              </button>
              <button
                className="btn btn-outline"
                type="button"
                onClick={testConnection}
                disabled={testing || !info?.enabled}
              >
                {testing ? 'Menghubungi…' : 'Tes koneksi'}
              </button>
            </div>
          </form>

          {testResult ? (
            <div className="info-box mt-12">
              <div className="strong">{testResult.profile?.name || 'Akun Melostore'}</div>
              <div className="small">
                Tier: {testResult.profile?.tier?.name || '—'} · Saldo:{' '}
                {testResult.balance?.h2h_balance != null
                  ? rupiah(testResult.balance.h2h_balance)
                  : testResult.profile?.h2h_balance != null
                    ? rupiah(testResult.profile.h2h_balance)
                    : '—'}
              </div>
              <div className="small muted">
                Pastikan IP server 191.222.34.236 sudah terdaftar di whitelist Melostore untuk mode live.
              </div>
            </div>
          ) : null}
        </div>

        <div className="panel mb-0">
          <div className="panel-head">
            <div>
              <h3>Impor produk</h3>
              <p>
                Tarik katalog supplier, centang produk yang mau dijual, lalu impor. Harga jual otomatis
                memakai aturan Margin &amp; Harga dari harga modal Melostore.
              </p>
            </div>
          </div>

          <div className="row">
            <button className="btn btn-outline" type="button" onClick={syncCatalogue} disabled={syncing || !info?.enabled}>
              {syncing ? 'Menarik katalog…' : 'Tarik katalog Melostore'}
            </button>
            <span className="small muted">Katalog besar butuh beberapa menit (batas API 20 permintaan/menit).</span>
          </div>

          <form
            className="row mt-12"
            onSubmit={(e) => {
              e.preventDefault();
              loadCatalog().catch((err) => setError(err.message));
            }}
          >
            <input
              className="input"
              placeholder="Cari nama produk atau SKU…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              style={{ maxWidth: 260 }}
            />
            <select className="input" value={brand} onChange={(e) => setBrand(e.target.value)} style={{ maxWidth: 220 }}>
              <option value="">Semua brand</option>
              {catalog.brands.map((b) => (
                <option key={b.brand_id ?? 'x'} value={b.brand_id ?? ''}>
                  {b.brand_name || 'Tanpa brand'} ({b.total})
                </option>
              ))}
            </select>
            <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={onlyActive}
                onChange={(e) => setOnlyActive(e.target.checked)}
              />
              Hanya tersedia
            </label>
            <button className="btn btn-sm btn-outline" type="submit">
              Terapkan
            </button>
          </form>

          <div className="row mt-12">
            <span className="small muted">
              {catalogLoaded ? `${catalog.skus.length} produk ditampilkan · ${selected.size} dipilih` : 'Katalog belum dimuat.'}
            </span>
            <button
              className="btn btn-sm"
              type="button"
              onClick={importSelected}
              disabled={!selected.size || importing}
            >
              {importing ? 'Mengimpor…' : `Impor ${selected.size || ''} produk terpilih`}
            </button>
          </div>

          <div className="table-wrap mt-12">
            <table className="table">
              <thead>
                <tr>
                  <th>
                    <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} aria-label="Pilih semua" />
                  </th>
                  <th>Produk</th>
                  <th>Brand</th>
                  <th>Modal</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {catalog.skus.map((s) => (
                  <tr key={s.sku_code}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selected.has(s.sku_code)}
                        onChange={() => toggle(s.sku_code)}
                        aria-label={`Pilih ${s.name}`}
                      />
                    </td>
                    <td>
                      <div className="strong small">{s.name}</div>
                      <div className="mono small muted">{s.sku_code}</div>
                    </td>
                    <td className="small">{s.brand_name || '—'}</td>
                    <td className="small">{rupiah(s.price)}</td>
                    <td>
                      {s.status === 'active' ? (
                        <Badge tone="success">Tersedia</Badge>
                      ) : (
                        <Badge tone="muted">Habis</Badge>
                      )}
                    </td>
                  </tr>
                ))}
                {catalogLoaded && !catalog.skus.length ? (
                  <tr>
                    <td colSpan={5} className="small muted">
                      Tidak ada produk yang cocok. Tarik katalog dulu atau ubah kata kunci.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
