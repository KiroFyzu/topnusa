import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import ProductCard from '../components/ProductCard.jsx';
import { EmptyState, ErrorState, SkeletonGrid } from '../components/ui.jsx';

const SORTS = [
  { id: 'populer', label: 'Produk populer' },
  { id: 'termurah', label: 'Harga termurah' },
  { id: 'termahal', label: 'Harga tertinggi' },
  { id: 'terbaru', label: 'Produk terbaru' }
];

const PRICE_FILTERS = [
  { id: 'all', label: 'Semua harga', min: null, max: null },
  { id: 'low', label: '< Rp10.000', min: 0, max: 10000 },
  { id: 'mid', label: 'Rp10.000 – Rp25.000', min: 10000, max: 25000 },
  { id: 'high', label: '> Rp25.000', min: 25000, max: null }
];

export default function Catalog() {
  const [params, setParams] = useSearchParams();
  const [products, setProducts] = useState(null);
  const [categories, setCategories] = useState([]);
  const [error, setError] = useState(null);
  const [q, setQ] = useState(params.get('q') || '');
  const category = params.get('kategori') || 'all';
  const sort = params.get('sort') || 'populer';
  const price = params.get('harga') || 'all';

  const load = () => {
    setError(null);
    Promise.all([api('/api/catalog'), api('/api/categories')])
      .then(([catalog, cats]) => {
        setProducts(catalog.products);
        setCategories(cats);
      })
      .catch((e) => setError(e.message));
  };

  useEffect(load, []);

  const update = (key, value) => {
    const next = new URLSearchParams(params);
    if (!value || value === 'all') next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const visible = useMemo(() => {
    if (!products) return null;
    const needle = q.trim().toLowerCase();
    const range = PRICE_FILTERS.find((f) => f.id === price) || PRICE_FILTERS[0];
    let list = products;
    if (category !== 'all') list = list.filter((p) => p.category.slug === category);
    if (needle)
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(needle) ||
          p.category.name.toLowerCase().includes(needle) ||
          p.variants.some((v) => v.name.toLowerCase().includes(needle))
      );
    if (range.min != null) list = list.filter((p) => (p.min_price ?? 0) >= range.min);
    if (range.max != null) list = list.filter((p) => (p.min_price ?? 0) <= range.max);

    const sorted = [...list];
    if (sort === 'termurah') sorted.sort((a, b) => (a.min_price ?? 1e9) - (b.min_price ?? 1e9));
    if (sort === 'termahal') sorted.sort((a, b) => (b.min_price ?? 0) - (a.min_price ?? 0));
    if (sort === 'terbaru') sorted.sort((a, b) => b.id - a.id);
    if (sort === 'populer')
      sorted.sort((a, b) => b.is_popular - a.is_popular || (a.min_price ?? 1e9) - (b.min_price ?? 1e9));
    return sorted;
  }, [products, q, category, sort, price]);

  return (
    <>
      <div className="container page-head">
        <h1>Katalog produk</h1>
        <p>Semua aplikasi premium TopNusa Market dalam satu halaman.</p>
      </div>

      <div className="container">
        <div className="toolbar">
          <div className="search-box">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" strokeWidth="2" />
              <path d="M15.5 15.5L20 20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              placeholder="Cari aplikasi atau paket, misal: Canva, Spotify 3 bulan…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Cari produk"
            />
          </div>

          <div className="chip-row" id="kategori" aria-label="Filter kategori">
            <button
              type="button"
              className={`chip ${category === 'all' ? 'active' : ''}`}
              onClick={() => update('kategori', 'all')}
            >
              Semua
            </button>
            {categories.map((c) => (
              <button
                type="button"
                key={c.slug}
                className={`chip ${category === c.slug ? 'active' : ''}`}
                onClick={() => update('kategori', c.slug)}
              >
                {c.name}
              </button>
            ))}
          </div>

          <div className="toolbar-row">
            <select
              className="select"
              value={price}
              onChange={(e) => update('harga', e.target.value)}
              aria-label="Filter harga"
            >
              {PRICE_FILTERS.map((f) => (
                <option value={f.id} key={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={sort}
              onChange={(e) => update('sort', e.target.value)}
              aria-label="Urutkan"
            >
              {SORTS.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <span className="result-count">{visible ? `${visible.length} produk` : 'Memuat…'}</span>
          </div>
        </div>

        {error ? (
          <ErrorState message={error} onRetry={load} />
        ) : !visible ? (
          <SkeletonGrid count={6} />
        ) : visible.length === 0 ? (
          <EmptyState
            title="Produk tidak ditemukan"
            description="Coba kata kunci lain, atau reset filter kategori dan harga."
            action={
              <button
                className="btn btn-outline btn-sm"
                type="button"
                onClick={() => {
                  setQ('');
                  setParams(new URLSearchParams(), { replace: true });
                }}
              >
                Reset filter
              </button>
            }
          />
        ) : (
          <div className="product-grid">
            {visible.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        )}
      </div>
      <div style={{ height: 34 }} />
    </>
  );
}
