import { Link } from 'react-router-dom';
import { ProductLogo } from './Icons.jsx';
import { Badge, StockBadge } from './ui.jsx';
import { rupiah } from '../lib/api.js';

export default function ProductCard({ product }) {
  const cheapest = [...product.variants].sort((a, b) => (a.price ?? 1e9) - (b.price ?? 1e9))[0];
  const stock =
    product.total_stock <= 0 ? 'habis' : product.total_stock <= 10 ? 'terbatas' : 'tersedia';

  return (
    <article className="card product-card">
      <div className="pc-top">
        <ProductLogo product={product} size={46} />
        <div className="pc-id">
          <div className="pc-cat">{product.category.name}</div>
          <h3 className="pc-name">{product.name}</h3>
        </div>
        {product.is_popular ? <Badge tone="info">Populer</Badge> : null}
      </div>

      <p className="pc-desc">{product.description}</p>

      <div className="pc-chips">
        <Badge tone="muted">{product.variants.length} paket</Badge>
        {cheapest?.duration && <Badge tone="muted">Mulai {cheapest.duration}</Badge>}
        <StockBadge status={stock} />
      </div>

      <div className="pc-price-row">
        <div>
          <div className="pc-price-label">Mulai dari</div>
          <div className="pc-price">
            {rupiah(cheapest?.price)} <small>/ paket</small>
          </div>
        </div>
      </div>

      <div className="pc-actions">
        <Link className="btn btn-outline btn-sm" to={`/produk/${product.slug}`}>
          Detail
        </Link>
        <Link
          className="btn btn-sm"
          to={cheapest ? `/produk/${product.slug}?variant=${cheapest.id}` : `/produk/${product.slug}`}
        >
          <Icon name="cart" size={15} /> Beli
        </Link>
      </div>
    </article>
  );
}

function Icon({ name, size }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0 }}>
      {name === 'cart' ? (
        <>
          <path d="M3 4h2.2l2.3 10.5h10.2L20 7H6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="9" cy="19" r="1.6" fill="currentColor" />
          <circle cx="17" cy="19" r="1.6" fill="currentColor" />
        </>
      ) : null}
    </svg>
  );
}
