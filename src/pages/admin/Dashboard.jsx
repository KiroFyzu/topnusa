import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, dateID, rupiah, STATUS_LABEL, STATUS_TONE } from '../../lib/api.js';
import { Icon } from '../../components/Icons.jsx';
import { Badge, ErrorState, Spinner } from '../../components/ui.jsx';

export default function Dashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api('/api/admin/overview')
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);

  if (error) return <ErrorState message={error} />;
  if (!data) return <Spinner label="Memuat ringkasan…" />;

  const t = data.totals;

  return (
    <>
      <div className="kpi-grid">
        <div className="kpi">
          <div className="kpi-label">
            <Icon name="box" size={13} /> Total produk
          </div>
          <div className="kpi-value">{t.total_products}</div>
          <div className="kpi-sub">{t.total_variants} paket aktif</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">
            <Icon name="receipt" size={13} /> Total pesanan
          </div>
          <div className="kpi-value">{t.total_orders}</div>
          <div className="kpi-sub">{t.pending_orders} menunggu bayar</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">
            <Icon name="check" size={13} /> Transaksi berhasil
          </div>
          <div className="kpi-value">{t.paid_orders}</div>
          <div className="kpi-sub">lunas / diproses / selesai</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">
            <Icon name="wallet" size={13} /> Pendapatan
          </div>
          <div className="kpi-value">{rupiah(t.revenue)}</div>
          <div className="kpi-sub">modal {rupiah(t.cost)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">
            <Icon name="trend" size={13} /> Keuntungan
          </div>
          <div className="kpi-value text-green">{rupiah(t.profit)}</div>
          <div className="kpi-sub">harga jual − modal</div>
        </div>
      </div>

      <div className="admin-cols">
        <div className="panel">
          <div className="panel-head">
            <div>
              <h3>Produk terlaris</h3>
              <p>Berdasarkan pesanan yang sudah lunas.</p>
            </div>
          </div>
          {data.bestSellers.length === 0 ? (
            <p className="small muted">Belum ada penjualan. Data muncul setelah ada pesanan dibayar.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Produk</th>
                    <th>Paket</th>
                    <th className="td-right">Terjual</th>
                    <th className="td-right">Omzet</th>
                  </tr>
                </thead>
                <tbody>
                  {data.bestSellers.map((b) => (
                    <tr key={`${b.product_name}-${b.variant_name}`}>
                      <td className="td-strong">{b.product_name}</td>
                      <td className="td-muted">{b.variant_name}</td>
                      <td className="td-right">{b.sold}</td>
                      <td className="td-right">{rupiah(b.omzet)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel-head">
            <div>
              <h3>Pesanan terbaru</h3>
              <p>8 transaksi terakhir.</p>
            </div>
            <Link to="/admin/pesanan" className="link-arrow">
              Semua <Icon name="arrow" size={13} />
            </Link>
          </div>
          {data.recentOrders.length === 0 ? (
            <p className="small muted">Belum ada pesanan masuk.</p>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {data.recentOrders.map((o) => (
                <Link key={o.invoice} to="/admin/pesanan" className="hero-list-row" style={{ background: 'var(--soft)' }}>
                  <span className="meta">
                    <strong>
                      {o.customer_name} · <span className="mono">{o.invoice}</span>
                    </strong>
                    <small>{dateID(o.created_at)}</small>
                  </span>
                  <Badge tone={STATUS_TONE[o.order_status] || 'muted'}>{STATUS_LABEL[o.order_status]}</Badge>
                  <span className="hero-list-price">{rupiah(o.total)}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h3>Stok menipis</h3>
            <p>Paket dengan stok ≤ 3, segera tambah stok.</p>
          </div>
          <Link to="/admin/produk" className="link-arrow">
            Kelola stok <Icon name="arrow" size={13} />
          </Link>
        </div>
        {data.lowStock.length === 0 ? (
          <p className="small muted">Semua paket memiliki stok aman.</p>
        ) : (
          <div className="row">
            {data.lowStock.map((s) => (
              <span className="badge badge-warn" key={`${s.product_name}-${s.name}`}>
                {s.product_name} · {s.name}: {s.stock}
              </span>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
