import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { Icon } from '../../components/Icons.jsx';
import { Spinner } from '../../components/ui.jsx';

const MENU = [
  { to: '/admin', label: 'Dashboard', icon: 'grid', end: true },
  { to: '/admin/produk', label: 'Produk & Stok', icon: 'box' },
  { to: '/admin/editor', label: 'Editor', icon: 'scissors' },
  { to: '/admin/pesanan', label: 'Transaksi', icon: 'receipt' },
  { to: '/admin/keuangan', label: 'Keuangan', icon: 'wallet' },
  { to: '/admin/saldo', label: 'Saldo user', icon: 'wallet' },
  { to: '/admin/pengguna', label: 'Akun Pelanggan', icon: 'user' },
  { to: '/admin/margin', label: 'Margin & Harga', icon: 'percent' },
  { to: '/admin/chat', label: 'Live Chat', icon: 'chat' },
  { to: '/admin/api', label: 'API Reseller', icon: 'bolt' },
  { to: '/admin/melostore', label: 'Melostore', icon: 'box' },
  { to: '/admin/aktivitas', label: 'Riwayat Aktivitas', icon: 'clock' },
  { to: '/admin/pengaturan', label: 'Pengaturan', icon: 'shield' }
];

const TITLES = {
  '/admin': 'Dashboard',
  '/admin/produk': 'Manajemen Produk',
  '/admin/editor': 'Akses Editor',
  '/admin/pesanan': 'Manajemen Transaksi',
  '/admin/keuangan': 'Laporan Keuangan',
  '/admin/saldo': 'Saldo user',
  '/admin/pengguna': 'Manajemen Akun Pelanggan',
  '/admin/margin': 'Pengaturan Margin & Harga',
  '/admin/chat': 'Live Chat',
  '/admin/api': 'API Reseller',
  '/admin/melostore': 'Integrasi Melostore',
  '/admin/aktivitas': 'Riwayat Aktivitas',
  '/admin/pengaturan': 'Pengaturan Admin'
};

export default function AdminApp() {
  const [admin, setAdmin] = useState(undefined);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    api('/api/admin/me')
      .then((d) => setAdmin(d.admin))
      .catch(() => setAdmin(null));
  }, []);

  useEffect(() => {
    if (admin === null) navigate('/login/admin/cekadmin', { replace: true });
  }, [admin, navigate]);

  if (admin === undefined)
    return (
      <div className="admin-shell">
        <Spinner label="Memeriksa sesi admin…" />
      </div>
    );
  if (admin === null) return null;

  const logout = async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    navigate('/login/admin/cekadmin', { replace: true });
  };

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <Link to="/admin" className="logo">
          <img className="logo-mark" src="/topnusa-logo.jpg" alt="" width="32" height="32" />
          <span>
            TopNusa
            <small>Admin</small>
          </span>
        </Link>
        <nav className="admin-nav">
          {MENU.map((m) => (
            <NavLink
              key={m.to}
              to={m.to}
              end={m.end}
              className={({ isActive }) => `admin-link ${isActive ? 'active' : ''}`}
            >
              <Icon name={m.icon} size={17} />
              {m.label}
            </NavLink>
          ))}
        </nav>
        <div style={{ marginTop: 24, padding: '0 8px' }}>
          <Link to="/" className="small" style={{ color: 'var(--muted)' }}>
            ← Lihat toko
          </Link>
        </div>
      </aside>

      <div className="admin-main">
        <div className="admin-topbar">
          <div className="admin-topbar-inner">
            <h2>{TITLES[location.pathname] || 'Admin'}</h2>
            <span className="badge badge-info">{admin.name}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={logout}>
              <Icon name="logout" size={14} /> Keluar
            </button>
          </div>
          <div className="admin-mobile-nav">
            {MENU.map((m) => (
              <NavLink key={m.to} to={m.to} end={m.end}>
                {m.label}
              </NavLink>
            ))}
          </div>
        </div>
        <div className="admin-content">
          <Outlet context={{ admin }} />
        </div>
      </div>
    </div>
  );
}
