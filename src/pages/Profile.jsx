import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { api, dateID, rupiah, STATUS_LABEL, STATUS_TONE } from '../lib/api.js';
import { Icon } from '../components/Icons.jsx';
import { Badge, EmptyState, ErrorState, Spinner } from '../components/ui.jsx';

export default function Profile() {
  const { user, loginEnabled, loading, logout } = useAuth();
  const [orders, setOrders] = useState(null);
  const [error, setError] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [topupAmount, setTopupAmount] = useState('');
  const [topup, setTopup] = useState(null);

  const TOPUP_KEY = 'tnm.topup';
  const saveTopup = (t) => {
    try {
      if (t) localStorage.setItem(TOPUP_KEY, JSON.stringify(t));
      else localStorage.removeItem(TOPUP_KEY);
    } catch (e) {}
  };
  const restoreTopup = async () => {
    let saved = null;
    try {
      const raw = localStorage.getItem(TOPUP_KEY);
      if (raw) saved = JSON.parse(raw);
    } catch (e) {}
    if (!saved?.topup_id) return;
    try {
      const res = await api(`/api/wallet/topup/${saved.topup_id}/check`);
      if (res.status === 'paid') {
        localStorage.removeItem(TOPUP_KEY);
        setTopup(null);
        loadWallet();
      } else if (['expired', 'cancelled', 'failed'].includes(res.status)) {
        localStorage.removeItem(TOPUP_KEY);
        setTopup(null);
        setTopupError('QRIS sudah kadaluarsa/dibatalkan. Silakan buat top up baru.');
      } else {
        const merged = { ...saved, status: res.status };
        setTopup(merged);
        saveTopup(merged);
      }
    } catch (e) {
      // keep saved so user can retry
      setTopup(saved);
    }
  };
  const [topupError, setTopupError] = useState(null);
  const [topupBusy, setTopupBusy] = useState(false);
  const navigate = useNavigate();

  const loadWallet = () => {
    if (!user) return;
    api('/api/wallet')
      .then(setWallet)
      .catch(() => {});
  };

  useEffect(() => {
    if (!user) {
      setOrders(null);
      setWallet(null);
      return;
    }
    setError(null);
    api('/api/orders')
      .then(setOrders)
      .catch((e) => setError(e.message));
    loadWallet();
    restoreTopup();
  }, [user]);

  const startTopup = async (e) => {
    e.preventDefault();
    setTopupError(null);
    const amount = Number(topupAmount);
    if (!Number.isFinite(amount) || amount < 1000) {
      setTopupError('Nominal minimal Rp1.000.');
      return;
    }
    setTopupBusy(true);
    try {
      const res = await api('/api/wallet/topup', { method: 'POST', body: { amount: Math.round(amount) } });
      setTopup(res);
      saveTopup(res);
    } catch (err) {
      setTopupError(err.message);
    } finally {
      setTopupBusy(false);
    }
  };

  const cancelTopup = () => {
    setTopup(null);
    setTopupAmount('');
    saveTopup(null);
    setTopupError(null);
  };

  const checkTopup = async () => {
    if (!topup) return;
    try {
      const res = await api(`/api/wallet/topup/${topup.topup_id}/check`);
      if (res.status === 'paid') {
        setTopup(null);
        setTopupAmount('');
        saveTopup(null);
        loadWallet();
      } else if (['expired', 'cancelled', 'failed'].includes(res.status)) {
        setTopup(null);
        saveTopup(null);
        setTopupError('QRIS sudah kadaluarsa/dibatalkan. Silakan buat top up baru.');
      } else {
        setTopup((t) => {
          const merged = { ...t, status: res.status };
          saveTopup(merged);
          return merged;
        });
      }
    } catch (err) {
      setTopupError(err.message);
    }
  };

  useEffect(() => {
    if (!topup?.topup_id) return;
    const timer = setInterval(() => {
      checkTopup();
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') checkTopup();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [topup?.topup_id]);

  const onLogout = async () => {
    await logout();
    navigate('/', { replace: true });
  };

  if (loading) {
    return (
      <div className="container">
        <Spinner label="Memuat akun…" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="container">
        <div className="page-head">
          <h1>Profil kamu</h1>
          <p>Masuk dengan email untuk melihat akun dan riwayat transaksimu.</p>
        </div>
        <div className="card" style={{ padding: 22, maxWidth: 520 }}>
          {loginEnabled ? (
            <Link to="/masuk?next=/akun" className="btn btn-block">
              <Icon name="user" size={16} /> Masuk dengan email
            </Link>
          ) : (
            <p className="small muted">
              Login email belum aktif. Admin perlu mengisi <code>RESEND_API_KEY</code> di file <code>.env</code>.
            </p>
          )}
          <p className="small muted mt-12">
            Belum punya akun? <Link to="/daftar">Daftar di sini</Link>.
          </p>
        </div>
        <div style={{ height: 34 }} />
      </div>
    );
  }

  const totalSpent = (orders || []).reduce((sum, o) => sum + (o.payment_status === 'paid' ? o.total : 0), 0);
  const paidCount = (orders || []).filter((o) => o.payment_status === 'paid').length;

  return (
    <div className="container">
      <div className="page-head">
        <h1>Profil kamu</h1>
        <p>Akun Google-mu adalah identitas pesanan di TopNusa Market.</p>
      </div>

      <div className="checkout-grid">
        <div className="stack">
          <div className="card" style={{ padding: 20 }}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
              {user.picture ? (
                <img
                  src={user.picture}
                  alt={`Foto profil ${user.name}`}
                  style={{ width: 64, height: 64, borderRadius: '50%', objectFit: 'cover' }}
                />
              ) : (
                <span className="brand-tile" style={{ width: 64, height: 64, borderRadius: '50%' }}>
                  <Icon name="user" size={28} />
                </span>
              )}
              <div style={{ minWidth: 0 }}>
                <h2 style={{ fontSize: 18 }}>{user.name || 'Pelanggan TopNusa'}</h2>
                <div className="small muted" style={{ wordBreak: 'break-word' }}>
                  {user.email}
                </div>
                <div className="mt-8">
                  <Badge tone={user.role === 'admin' ? 'info' : 'muted'}>
                    {user.role === 'admin' ? 'Admin' : 'Pelanggan'}
                  </Badge>
                </div>
              </div>
            </div>

            <div className="divider" />
            <div className="summary-row">
              <span>User ID</span>
              <span className="strong mono">#{user.id}</span>
            </div>
            <div className="summary-row">
              <span>Bergabung</span>
              <span className="strong">{dateID(user.created_at)}</span>
            </div>
            <div className="summary-row">
              <span>Terakhir masuk</span>
              <span className="strong">{dateID(user.last_login_at)}</span>
            </div>
            <div className="summary-row">
              <span>Transaksi lunas</span>
              <span className="strong">{paidCount}</span>
            </div>
            <div className="summary-row total">
              <span>Total belanja</span>
              <span>{rupiah(totalSpent)}</span>
            </div>
          </div>

          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 14, marginBottom: 12 }}>Saldo akun</h3>
            <div className="summary-row total">
              <span>Saldo tersedia</span>
              <span>{rupiah(wallet?.balance ?? 0)}</span>
            </div>
            <p className="small muted mt-8">
              Saldo bisa dipakai untuk membayar pesanan (pilih metode "Saldo akun" saat checkout).
              Top up melalui QRIS; saldo masuk otomatis setelah pembayaran terverifikasi.
            </p>
            <form className="stack mt-12" onSubmit={startTopup}>
              <input
                className="input"
                type="number"
                min="1000"
                step="1"
                value={topupAmount}
                onChange={(e) => setTopupAmount(e.target.value)}
                placeholder="Nominal top up (min Rp1.000)"
              />
              <button className="btn btn-block" type="submit" disabled={topupBusy}>
                {topupBusy ? 'Membuat QR…' : 'Top up saldo'}
              </button>
              {topupError && <div className="form-error">{topupError}</div>}
            </form>
            {topup && (
              <div className="card" style={{ padding: 14, marginTop: 12 }}>
                <div className="strong">Bayar top up #{topup.topup_id}</div>
                <div className="small muted mt-8">Nominal: {rupiah(topup.payment?.amount || Number(topupAmount))}</div>
                {topup.payment?.qr_payload && (
                  <img
                    src={`/api/wallet/topup/${topup.topup_id}/qr.png`}
                    alt="QR top up"
                    style={{ width: '100%', maxWidth: 260, marginTop: 10, borderRadius: 8 }}
                  />
                )}
                <div className="stack mt-12">
                  <button type="button" className="btn btn-outline btn-sm" onClick={checkTopup}>
                    Cek status pembayaran
                  </button>
                  <button type="button" className="btn btn-soft btn-sm" onClick={cancelTopup}>
                    Batal / Hapus QRIS
                  </button>
                  <div className="small muted">Status: {topup.status || 'pending'}</div>
                </div>
              </div>
            )}
            {wallet?.ledger?.length > 0 && (
              <div className="mt-12">
                <div className="small muted" style={{ marginBottom: 6 }}>Riwayat saldo</div>
                <div className="stack">
                  {wallet.ledger.map((l) => (
                    <div key={l.id} className="spread small">
                      <span>{l.reason || l.ref_type || 'Penyesuaian'}</span>
                      <span className={l.direction === 'credit' ? 'text-green' : 'text-red'}>
                        {l.direction === 'credit' ? '+' : ''}{rupiah(l.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 14, marginBottom: 12 }}>Riwayat transaksi</h3>
            {error && <ErrorState message={error} />}
            {!error && orders === null && <Spinner label="Memuat pesanan…" />}
            {!error && orders && orders.length === 0 && (
              <EmptyState
                title="Belum ada transaksi"
                description="Pesanan yang kamu buat dengan akun ini akan muncul di sini."
                action={
                  <Link to="/produk" className="btn btn-outline btn-sm">
                    Mulai belanja
                  </Link>
                }
              />
            )}
            {orders && orders.length > 0 && (
              <div className="stack">
                {orders.map((o) => (
                  <Link className="card" style={{ padding: 14 }} to={`/pesanan/${o.invoice}`} key={o.invoice}>
                    <div className="spread">
                      <div>
                        <div className="mono strong">{o.invoice}</div>
                        <div className="small muted mt-8">
                          {o.items[0]?.product_name} · {o.items[0]?.variant_name}
                        </div>
                        <div className="small muted">{dateID(o.created_at)}</div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <Badge tone={STATUS_TONE[o.order_status] || 'muted'} dot>
                          {STATUS_LABEL[o.order_status]}
                        </Badge>
                        <div className="strong mt-8">{rupiah(o.total)}</div>
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>

        <aside className="stack">
          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 13, marginBottom: 6 }}>Keamanan akun</h3>
            <p className="small muted">
              Akun dilindungi password dan verifikasi 2 langkah lewat kode email. Ganti password
              kapan saja lewat halaman <Link to="/lupa-password">Lupa password</Link>.
            </p>
            <div className="small muted mt-8">
              Ingin keluar dari perangkat lain? Hapus sesi aktif di halaman profil ini.
            </div>
          </div>

          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 13, marginBottom: 6 }}>Pengaturan akun</h3>
            <p className="small muted">Tidak ada password internal untuk diganti.</p>
            <button type="button" className="btn btn-outline btn-block mt-12" onClick={onLogout}>
              <Icon name="logout" size={15} /> Keluar
            </button>
            <Link to="/riwayat" className="btn btn-soft btn-block mt-8">
              Semua riwayat pesanan
            </Link>
          </div>
        </aside>
      </div>
      <div style={{ height: 34 }} />
    </div>
  );
}
