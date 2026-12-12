import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, rupiah, dateID } from '../lib/api.js';
import { Icon } from '../components/Icons.jsx';

const STORAGE_KEY = 'tnp_api_key';

export default function ApiMitra() {
  const base = typeof window !== 'undefined' ? window.location.origin : 'https://topnusa.biz.id';

  const [form, setForm] = useState({ name: '', whatsapp: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [created, setCreated] = useState(null);

  const [keyInput, setKeyInput] = useState('');
  const [session, setSession] = useState(null);
  const [sessionError, setSessionError] = useState(null);
  const [loadingSession, setLoadingSession] = useState(false);
  const [copied, setCopied] = useState(null);

  // Top up saldo mitra sendiri lewat QRIS.
  const [topupAmount, setTopupAmount] = useState('25000');
  const [topup, setTopup] = useState(null);
  const [topupBusy, setTopupBusy] = useState(false);
  const [topupError, setTopupError] = useState(null);
  const [topupNote, setTopupNote] = useState(null);

  const copy = async (label, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied('Gagal menyalin. Salin manual ya.');
    }
  };

  const loadSession = async (key) => {
    if (!key) return;
    setLoadingSession(true);
    setSessionError(null);
    try {
      const res = await fetch(`${base}/api/v1/me`, {
        headers: { Authorization: `Bearer ${key}` }
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Gagal memuat saldo (${res.status}).`);
      setSession({ ...data, key });
      localStorage.setItem(STORAGE_KEY, key);
    } catch (err) {
      setSession(null);
      setSessionError(err.message);
    } finally {
      setLoadingSession(false);
    }
  };

  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      setKeyInput(saved);
      loadSession(saved);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const register = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api('/api/v1/register', {
        method: 'POST',
        body: { name: form.name, whatsapp: form.whatsapp, email: form.email }
      });
      setCreated(res);
      setForm({ name: '', whatsapp: '', email: '' });
      setKeyInput(res.secret);
      loadSession(res.secret);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const forget = () => {
    localStorage.removeItem(STORAGE_KEY);
    setSession(null);
    setKeyInput('');
    setSessionError(null);
    setTopup(null);
    setTopupNote(null);
  };

  const createTopup = async (e) => {
    e.preventDefault();
    if (!session) return;
    const amount = Math.round(Number(String(topupAmount).replace(/[.\s]/g, '')));
    if (!Number.isFinite(amount) || amount < 1000) {
      setTopupError('Nominal top up minimal Rp1.000.');
      return;
    }
    setTopupBusy(true);
    setTopupError(null);
    setTopupNote(null);
    try {
      const res = await fetch(`${base}/api/v1/topup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.key}` },
        body: JSON.stringify({ amount })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Gagal membuat tagihan (${res.status}).`);
      setTopup({ ...data, status: 'pending' });
    } catch (err) {
      setTopupError(err.message);
    } finally {
      setTopupBusy(false);
    }
  };

  const checkTopup = async () => {
    if (!topup || !session) return;
    try {
      const res = await fetch(`${base}/api/v1/topup/${topup.id}/check`, {
        headers: { Authorization: `Bearer ${session.key}` }
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return data?.error || null;
      if (data.status === 'paid') {
        setTopup((t) => (t ? { ...t, status: 'paid' } : t));
        setTopupNote(`Top up berhasil. Saldo sekarang ${rupiah(data.balance)}.`);
        loadSession(session.key);
      } else if (data.status === 'cancelled' || data.status === 'expired') {
        setTopup((t) => (t ? { ...t, status: data.status } : t));
      }
      return null;
    } catch {
      return null;
    }
  };

  // Cek status otomatis tiap 5 detik selama QR masih berlaku.
  useEffect(() => {
    if (!topup || topup.status !== 'pending' || !session) return undefined;
    const timer = setInterval(() => {
      checkTopup();
    }, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topup?.id, topup?.status, session?.key]);

  const token = created?.secret || session?.key || 'KUNCI_API_ANDA';

  const examples = useMemo(
    () => ({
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
  -H "Authorization: Bearer ${token}"`,
      me: `curl ${base}/api/v1/me \\
  -H "Authorization: Bearer ${token}"`
    }),
    [base, token]
  );

  return (
    <div className="container" style={{ padding: '32px 18px 64px', maxWidth: 980 }}>
      <header style={{ marginBottom: 24 }}>
        <h1 style={{ fontSize: 28, marginBottom: 8 }}>API TopNusa untuk toko &amp; bot WhatsApp</h1>
        <p className="muted" style={{ maxWidth: 720 }}>
          Hubungkan website atau bot WhatsApp Anda ke TopNusa supaya pesanan produk premium dibuat
          otomatis. Pembayaran ke pelanggan Anda tetap memakai payment gateway Anda sendiri — di sini
          pesanan hanya dipotong dari <strong>saldo deposit</strong> mitra. Daftar gratis, kunci API
          langsung terbit.
        </p>
      </header>

      {/* Daftar sendiri */}
      <section className="card" style={{ padding: 20, marginBottom: 16 }}>
        <h2 style={{ fontSize: 16, marginBottom: 4 }}>1. Daftar &amp; dapatkan kunci API</h2>
        <p className="small muted" style={{ marginBottom: 12 }}>
          Isi data toko Anda. Kunci API hanya ditampilkan sekali, jadi simpan baik-baik.
        </p>
        {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
        <form className="stack" onSubmit={register}>
          <input
            className="input"
            placeholder="Nama toko / bot (wajib)"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            required
          />
          <input
            className="input"
            placeholder="Nomor WhatsApp, contoh 081234567890"
            value={form.whatsapp}
            onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
          />
          <input
            className="input"
            type="email"
            placeholder="Email (opsional tapi disarankan)"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? 'Mendaftarkan…' : 'Daftar & terbitkan kunci API'}
          </button>
        </form>

        {created && (
          <div style={{ marginTop: 16, padding: 14, border: '1px solid #f59e0b', borderRadius: 12 }}>
            <strong className="small">Kunci API untuk {created.name}</strong>
            <p className="small muted" style={{ margin: '6px 0 10px' }}>
              Simpan sekarang. Nilainya tidak bisa dilihat lagi setelah halaman ditutup.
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
                margin: '0 0 10px'
              }}
            >
              {created.secret}
            </pre>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-sm" onClick={() => copy('Kunci API', created.secret)}>
                <Icon name="check" size={14} /> Salin kunci
              </button>
              <Link className="btn btn-outline btn-sm" to="/bantuan">
                Hubungi admin untuk isi saldo
              </Link>
            </div>
          </div>
        )}
      </section>

      {/* Dashboard saldo */}
      <section className="card" style={{ padding: 20, marginBottom: 16 }}>
        <h2 style={{ fontSize: 16, marginBottom: 4 }}>2. Cek saldo &amp; pesanan Anda</h2>
        <p className="small muted" style={{ marginBottom: 12 }}>
          Tempel kunci API Anda. Saldo dipakai otomatis setiap kali pesanan dibuat lewat API.
        </p>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            loadSession(keyInput.trim());
          }}
        >
          <input
            className="input mono"
            placeholder="tnp_…"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" type="submit" disabled={loadingSession || !keyInput.trim()}>
              {loadingSession ? 'Memeriksa…' : 'Tampilkan saldo'}
            </button>
            {session && (
              <button type="button" className="btn btn-outline" onClick={forget}>
                Lupakan kunci
              </button>
            )}
          </div>
        </form>

        {sessionError && <div className="form-error" style={{ marginTop: 12 }}>{sessionError}</div>}

        {session && (
          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
              <div className="panel" style={{ padding: 14, flex: '1 1 180px' }}>
                <div className="small muted">Saldo</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{rupiah(session.key.balance)}</div>
              </div>
              <div className="panel" style={{ padding: 14, flex: '1 1 180px' }}>
                <div className="small muted">Pesanan lunas</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{session.order_count}</div>
              </div>
              <div className="panel" style={{ padding: 14, flex: '1 1 180px' }}>
                <div className="small muted">Total belanja</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{rupiah(session.spent)}</div>
              </div>
            </div>
            <div className="small muted" style={{ marginBottom: 8 }}>
              Mitra: <strong>{session.key.name}</strong> · kunci {session.key.prefix}…
            </div>
            {session.transactions.length === 0 ? (
              <p className="small muted">Belum ada mutasi saldo.</p>
            ) : (
              <div className="panel">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Tanggal</th>
                      <th>Keterangan</th>
                      <th>Mutasi</th>
                      <th>Saldo akhir</th>
                    </tr>
                  </thead>
                  <tbody>
                    {session.transactions.map((t) => (
                      <tr key={t.id}>
                        <td className="small muted">{dateID(t.created_at)}</td>
                        <td className="small">
                          {t.note || t.type}
                          {t.invoice ? <div className="small mono muted">{t.invoice}</div> : null}
                        </td>
                        <td className={t.amount >= 0 ? 'text-green' : ''}>
                          {t.amount >= 0 ? '+' : '−'}
                          {rupiah(Math.abs(t.amount))}
                        </td>
                        <td>{rupiah(t.balance_after)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid rgba(148,163,184,0.25)' }}>
              <h3 style={{ fontSize: 14, marginBottom: 4 }}>Isi saldo sendiri (QRIS)</h3>
              <p className="small muted" style={{ marginBottom: 10 }}>
                Pilih nominal, bayar lewat QRIS, lalu saldo masuk otomatis — sama seperti top up saldo
                akun biasa.
              </p>
              {topupNote && <div className="small text-green" style={{ marginBottom: 10 }}>{topupNote}</div>}
              {topupError && <div className="form-error" style={{ marginBottom: 10 }}>{topupError}</div>}

              {!topup && (
                <form className="stack" onSubmit={createTopup}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {[10000, 25000, 50000, 100000].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`btn btn-sm ${String(n) === topupAmount ? '' : 'btn-outline'}`}
                        onClick={() => setTopupAmount(String(n))}
                      >
                        {rupiah(n)}
                      </button>
                    ))}
                  </div>
                  <input
                    className="input"
                    inputMode="numeric"
                    placeholder="Nominal top up (Rp)"
                    value={topupAmount}
                    onChange={(e) => setTopupAmount(e.target.value)}
                  />
                  <button className="btn" type="submit" disabled={topupBusy}>
                    {topupBusy ? 'Membuat QRIS…' : 'Buat QRIS top up'}
                  </button>
                </form>
              )}

              {topup && topup.status === 'pending' && (
                <div>
                  <div className="small" style={{ marginBottom: 8 }}>
                    Nominal: <strong>{rupiah(topup.amount)}</strong>
                    {topup.expires_at ? <span className="muted"> · berlaku sampai {topup.expires_at} WIB</span> : null}
                  </div>
                  {topup.qr_image ? (
                    <img
                      src={topup.qr_image}
                      alt={`QRIS top up ${rupiah(topup.amount)}`}
                      width="220"
                      height="220"
                      style={{ background: '#fff', borderRadius: 12, padding: 8, display: 'block' }}
                    />
                  ) : (
                    <p className="small muted">QR tidak tersedia. Muat ulang halaman lalu buat tagihan baru.</p>
                  )}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                    <button type="button" className="btn btn-sm" onClick={() => checkTopup()}>
                      Saya sudah bayar — cek status
                    </button>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setTopup(null)}>
                      Buat tagihan baru
                    </button>
                  </div>
                  <p className="small muted" style={{ marginTop: 8 }}>
                    Saldo bertambah otomatis begitu pembayaran lunas. Halaman ini mengecek sendiri tiap
                    5 detik.
                  </p>
                </div>
              )}

              {topup && topup.status === 'paid' && (
                <div>
                  <div className="small text-green" style={{ marginBottom: 8 }}>
                    Pembayaran diterima. Saldo sudah masuk.
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => setTopup(null)}>
                    Top up lagi
                  </button>
                </div>
              )}

              {topup && (topup.status === 'expired' || topup.status === 'cancelled' || topup.status === 'failed') && (
                <div>
                  <div className="small" style={{ marginBottom: 8 }}>
                    Tagihan sudah tidak berlaku. Silakan buat tagihan baru.
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => setTopup(null)}>
                    Buat tagihan baru
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Dokumentasi */}
      <section className="card" style={{ padding: 20 }}>
        <h2 style={{ fontSize: 16, marginBottom: 4 }}>3. Dokumentasi API</h2>
        <p className="small muted" style={{ marginBottom: 14 }}>
          Base URL: <span className="mono">{base}/api/v1</span>. Semua respons JSON. Kirim kunci di
          header <span className="mono">Authorization: Bearer &lt;kunci&gt;</span>.
        </p>

        <div className="panel" style={{ marginBottom: 16 }}>
          <table className="table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Keterangan</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="mono small">POST /register</td>
                <td className="small">Daftar sendiri, dapat kunci API. Body: name, whatsapp, email.</td>
              </tr>
              <tr>
                <td className="mono small">GET /catalog</td>
                <td className="small">Daftar produk, paket, harga, dan stok.</td>
              </tr>
              <tr>
                <td className="mono small">GET /products/:slug</td>
                <td className="small">Detail satu produk beserta paketnya.</td>
              </tr>
              <tr>
                <td className="mono small">POST /topup</td>
                <td className="small">
                  Isi saldo sendiri lewat QRIS. Body: amount (minimal 1000). Respons berisi QR dan
                  topup_id.
                </td>
              </tr>
              <tr>
                <td className="mono small">GET /topup/:id/check</td>
                <td className="small">
                  Cek status tagihan top up. Saldo masuk otomatis saat lunas.
                </td>
              </tr>
              <tr>
                <td className="mono small">GET /me</td>
                <td className="small">Nama mitra, saldo, jumlah pesanan, mutasi saldo.</td>
              </tr>
              <tr>
                <td className="mono small">GET /transactions</td>
                <td className="small">Riwayat top up dan pemakaian saldo.</td>
              </tr>
              <tr>
                <td className="mono small">POST /orders</td>
                <td className="small">
                  Buat pesanan otomatis. Body: variant_id, name, whatsapp, email, notes (opsional),
                  idempotency_key (disarankan).
                </td>
              </tr>
              <tr>
                <td className="mono small">GET /orders</td>
                <td className="small">50 pesanan terakhir milik kunci ini.</td>
              </tr>
              <tr>
                <td className="mono small">GET /orders/:invoice</td>
                <td className="small">Status pesanan + data akun yang sudah dikirim.</td>
              </tr>
            </tbody>
          </table>
        </div>

        {[
          ['Cek koneksi & saldo', 'me', examples.me],
          ['Lihat katalog', 'catalog', examples.catalog],
          ['Buat pesanan', 'order', examples.order],
          ['Cek pesanan', 'status', examples.status]
        ].map(([label, key, code]) => (
          <div key={key} style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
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

        <h3 style={{ fontSize: 14, margin: '18px 0 8px' }}>Kode error penting</h3>
        <ul className="small" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
          <li>
            <span className="mono">401</span> — kunci API tidak dikirim atau salah.
          </li>
          <li>
            <span className="mono">402 / SALDO_HABIS</span> — saldo deposit tidak cukup. Respons berisi{' '}
            <span className="mono">balance</span>, <span className="mono">price</span>, dan{' '}
            <span className="mono">kurang</span>. Top up dulu ke admin.
          </li>
          <li>
            <span className="mono">404</span> — paket produk tidak ada, atau pesanan bukan milik kunci
            ini.
          </li>
          <li>
            <span className="mono">409</span> — stok paket sedang habis.
          </li>
          <li>
            <span className="mono">429</span> — batas permintaan per menit terlampaui (default 60).
          </li>
        </ul>

        <h3 style={{ fontSize: 14, margin: '18px 0 8px' }}>Cara kerja pembayaran</h3>
        <p className="small muted" style={{ margin: 0 }}>
          Saldo deposit Anda bisa diisi sendiri kapan saja lewat QRIS (menu "Isi saldo sendiri" di atas)
          atau lewat admin. Pelanggan Anda membayar lewat website/bot Anda dengan payment gateway milik
          Anda sendiri.
          Setelah itu sistem Anda memanggil <span className="mono">POST /orders</span>; TopNusa langsung
          memotong saldo deposit mitra sebesar harga paket dan mengirim data akun di respons. Kalau saldo
          habis, pesanan ditolak dan tidak ada saldo yang terpotong.
        </p>

        {copied && (
          <div className="small text-green" style={{ marginTop: 12 }}>
            {copied.startsWith('Gagal') ? copied : `${copied} tersalin.`}
          </div>
        )}
      </section>
    </div>
  );
}
