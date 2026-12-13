import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { Icon } from './Icons.jsx';
import { useAuth } from '../lib/auth.jsx';

const NAV = [
  { to: '/', label: 'Home', end: true },
  { to: '/produk', label: 'Semua Produk' },
  { to: '/ai-privat', label: 'AI Privat' },
  { to: '/produk#kategori', label: 'Kategori' },
  { to: '/riwayat', label: 'Riwayat Pesanan' },
  { to: '/akun', label: 'Akun Saya' },
  { to: '/bantuan', label: 'Bantuan' }
];

export function Navbar() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const { user, loginEnabled } = useAuth();

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  return (
    <header className="navbar">
      <div className="container nav-inner">
        <Link to="/" className="logo" aria-label="TopNusa Market">
          <img className="logo-mark" src="/topnusa-logo.jpg" alt="" width="32" height="32" />
          <span>
            TopNusa
            <small>Market</small>
          </span>
        </Link>

        <nav className="nav-links" aria-label="Navigasi utama">
          {NAV.map((item) => (
            <NavLink
              key={item.label}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `nav-link ${isActive && !item.to.includes('#') ? 'active' : ''}`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="nav-actions">
          <Link to="/produk" className="btn btn-soft btn-sm" aria-label="Cari produk">
            <Icon name="search" size={15} /> Cari
          </Link>
          {user ? (
            <Link
              to="/akun"
              className="btn btn-soft btn-sm"
              aria-label="Akun saya"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}
            >
              {user.picture ? (
                <img
                  src={user.picture}
                  alt=""
                  style={{ width: 20, height: 20, borderRadius: '50%', objectFit: 'cover' }}
                />
              ) : (
                <Icon name="user" size={15} />
              )}
              <span style={{ maxWidth: 92, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {(user.name || 'Akun').split(' ')[0]}
              </span>
            </Link>
          ) : loginEnabled ? (
            <Link to={`/masuk?next=${encodeURIComponent(location.pathname)}`} className="btn btn-soft btn-sm">
              <Icon name="user" size={15} /> Masuk
            </Link>
          ) : (
            <Link to="/masuk" className="btn btn-soft btn-sm">
              <Icon name="user" size={15} /> Masuk
            </Link>
          )}
          <button
            type="button"
            className="mobile-toggle"
            aria-label={open ? 'Tutup menu' : 'Buka menu'}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <Icon name={open ? 'close' : 'menu'} size={19} />
          </button>
        </div>
      </div>

      {open && (
        <div className="container mobile-menu">
          {NAV.map((item) => (
            <NavLink key={item.label} to={item.to} end={item.end}>
              {item.label}
            </NavLink>
          ))}
          {user ? <NavLink to="/akun">Akun Saya</NavLink> : <NavLink to="/masuk">Masuk</NavLink>}
          <a href="/editor/">Editor</a>
        </div>
      )}
    </header>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="container">
        <div className="footer-grid">
          <div className="footer-brand">
            <Link to="/" className="logo">
              <img className="logo-mark" src="/topnusa-logo.jpg" alt="" width="32" height="32" />
              <span>
                TopNusa
                <small>Market</small>
              </span>
            </Link>
            <p>
              Your digital needs, one marketplace. Aplikasi premium dengan harga transparan, stok
              jelas, dan proses cepat.
            </p>
          </div>
          <div>
            <h4>TopNusa</h4>
            <div className="footer-links">
              <Link to="/tentang">Tentang TopNusa</Link>
              <Link to="/kebijakan-privasi">Kebijakan Privasi</Link>
              <Link to="/syarat-ketentuan">Syarat dan Ketentuan</Link>
            </div>
          </div>
          <div>
            <h4>Bantuan</h4>
            <div className="footer-links">
              <Link to="/bantuan">Pusat Bantuan</Link>
              <Link to="/api-mitra">API untuk Mitra</Link>
              <Link to="/riwayat">Riwayat Pesanan</Link>
              <Link to="/bantuan#kontak">Kontak</Link>
              <Link to="/bantuan#kontak">WhatsApp / Media Sosial</Link>
            </div>
          </div>
        </div>
        <div className="footer-bottom">
          <span>© {new Date().getFullYear()} TopNusa Market. Semua harga dalam Rupiah.</span>
          <span>Pembayaran QRIS diverifikasi otomatis.</span>
        </div>
      </div>
    </footer>
  );
}

export default function Layout() {
  return (
    <>
      <Navbar />
      <main>
        <Outlet />
      </main>
      <Footer />
    </>
  );
}
