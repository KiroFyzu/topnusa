import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, rupiah } from '../lib/api.js';
import { BrandTile, Icon } from '../components/Icons.jsx';
import ProductCard from '../components/ProductCard.jsx';
import { ErrorState, SkeletonGrid } from '../components/ui.jsx';

const STEPS = [
  { t: 'Pilih produk', d: 'Cari aplikasi premium dan paket yang kamu butuhkan.' },
  { t: 'Isi data', d: 'Nama, nomor WhatsApp, dan Gmail aktif untuk pengiriman akun.' },
  { t: 'Bayar invoice', d: 'Bayar sesuai nominal, lalu kirim bukti ke admin.' },
  { t: 'Terima produk', d: 'Pesanan diproses dan detail akun dikirim ke pesananmu.' }
];

const TRUST = [
  { icon: 'check', t: 'Harga jual jelas' },
  { icon: 'bolt', t: 'Proses cepat' },
  { icon: 'shield', t: 'Stok dicek sistem' }
];

export default function Home() {
  const [data, setData] = useState(null);
  const [categories, setCategories] = useState([]);
  const [error, setError] = useState(null);

  const load = () => {
    setError(null);
    Promise.all([api('/api/catalog'), api('/api/categories')])
      .then(([catalog, cats]) => {
        setData(catalog.products);
        setCategories(cats);
      })
      .catch((e) => setError(e.message));
  };

  useEffect(load, []);

  const popular = data ? data.filter((p) => p.is_popular).slice(0, 4) : [];
  const newest = data ? [...data].sort((a, b) => b.id - a.id).slice(0, 3) : [];
  const cheapest = data
    ? [...data].sort((a, b) => (a.min_price ?? 1e9) - (b.min_price ?? 1e9)).slice(0, 3)
    : [];

  return (
    <>
      <section className="hero">
        <div className="container hero-grid">
          <div>
            <span className="eyebrow">
              <Icon name="shield" size={13} /> 10 layanan premium · stok transparan
            </span>
            <h1>
              Aplikasi premium, <em>satu marketplace.</em>
            </h1>
            <p className="hero-sub">
              YouTube, Vidio, Bstation, Gemini, CapCut, Meitu, Canva, Wattpad, Spotify, dan AM
              Premium. Pilih paket, bayar invoice, akun diproses cepat oleh admin.
            </p>
            <div className="hero-cta">
              <Link to="/produk" className="btn btn-lg">
                Lihat katalog <Icon name="arrow" size={16} />
              </Link>
              <Link to="/bantuan" className="btn btn-outline btn-lg">
                Cara pesan
              </Link>
            </div>
          </div>

          <div className="hero-panel">
            <div className="hero-panel-head">
              <h3>Paket paling terjangkau</h3>
              <span className="badge badge-info">Hari ini</span>
            </div>
            <div className="hero-list">
              {(cheapest.length ? cheapest : []).map((p) => {
                const v = [...p.variants].sort((a, b) => (a.price ?? 1e9) - (b.price ?? 1e9))[0];
                return (
                  <Link className="hero-list-row" to={`/produk/${p.slug}`} key={p.slug}>
                    <BrandTile category={p.category} size={36} radius={11} />
                    <span className="meta">
                      <strong>{p.name}</strong>
                      <small>
                        {v?.name} · {v?.duration}
                      </small>
                    </span>
                    <span className="hero-list-price">{rupiah(v?.price)}</span>
                  </Link>
                );
              })}
              {!cheapest.length && <div className="skeleton" style={{ height: 150 }} />}
            </div>
          </div>
        </div>
      </section>

      <section className="section" id="kategori">
        <div className="container">
          <div className="section-head">
            <div>
              <h2>Kategori aplikasi</h2>
              <p>Sepuluh layanan premium pilihan, tanpa kategori game.</p>
            </div>
            <Link to="/produk" className="link-arrow">
              Lihat semua <Icon name="arrow" size={14} />
            </Link>
          </div>
          <div className="cat-grid">
            {categories.map((c) => (
              <Link className="cat-card" to={`/produk?kategori=${c.slug}`} key={c.slug}>
                <BrandTile category={c} size={42} radius={12} />
                <span className="cat-text">
                  <strong>{c.name}</strong>
                  <small>{c.product_count} produk</small>
                </span>
                <span className="cat-arrow" aria-hidden="true">
                  <Icon name="arrow" size={13} />
                </span>
              </Link>
            ))}
            {!categories.length &&
              Array.from({ length: 5 }).map((_, i) => (
                <div className="skeleton" key={i} style={{ height: 112, borderRadius: 13 }} />
              ))}
          </div>
        </div>
      </section>

      <section className="section section-soft">
        <div className="container">
          <div className="section-head">
            <div>
              <h2>Produk populer</h2>
              <p>Paling sering dipesan pelanggan TopNusa Market.</p>
            </div>
            <Link to="/produk?sort=populer" className="link-arrow">
              Lihat semua <Icon name="arrow" size={14} />
            </Link>
          </div>
          {error ? (
            <ErrorState message={error} onRetry={load} />
          ) : !data ? (
            <SkeletonGrid />
          ) : (
            <div className="product-grid popular-grid">
              {popular.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="why-band">
            <div className="why-intro">
              <h2>Kenapa pilih TopNusa?</h2>
              <p>Karena kami selalu memberikan layanan terbaik untukmu.</p>
            </div>
            <div className="why-items">
              {TRUST.map((item) => (
                <div className="why-item" key={item.t}>
                  <Icon name={item.icon} size={22} />
                  <span>{item.t}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="section-head">
            <div>
              <h2>Produk terbaru</h2>
              <p>Katalog yang baru ditambahkan ke toko.</p>
            </div>
          </div>
          {data && (
            <div className="product-grid">
              {newest.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="section-head">
            <div>
              <h2>Cara pesan</h2>
              <p>Empat langkah, tanpa langganan berulang.</p>
            </div>
          </div>
          <div className="step-grid">
            {STEPS.map((s, i) => (
              <div className="how-card" key={s.t}>
                <div className="how-num">{i + 1}</div>
                <h4>{s.t}</h4>
                <p>{s.d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="cta-band">
            <div>
              <h2>Siap pesan aplikasi premium?</h2>
              <p>Pilih paket favoritmu, isi nomor WhatsApp dan Gmail, lalu selesaikan pembayaran.</p>
            </div>
            <Link to="/produk" className="btn btn-lg">
              Mulai belanja <Icon name="arrow" size={16} />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
