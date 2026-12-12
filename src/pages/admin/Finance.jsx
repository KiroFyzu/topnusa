import { useEffect, useState } from 'react';
import { api, dateID, dateOnlyID, rupiah } from '../../lib/api.js';
import { ErrorState, Spinner } from '../../components/ui.jsx';

export default function Finance() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('produk');

  useEffect(() => {
    api('/api/admin/finance')
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);

  if (error) return <ErrorState message={error} />;
  if (!data) return <Spinner label="Memuat laporan keuangan…" />;

  const s = data.summary;

  return (
    <>
      <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0,1fr))' }}>
        <div className="kpi">
          <div className="kpi-label">Total omzet</div>
          <div className="kpi-value">{rupiah(s.omzet)}</div>
          <div className="kpi-sub">{s.paid_orders} transaksi lunas</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Total modal</div>
          <div className="kpi-value">{rupiah(s.modal)}</div>
          <div className="kpi-sub">harga modal supplier</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Keuntungan kotor</div>
          <div className="kpi-value text-green">{rupiah(s.profit)}</div>
          <div className="kpi-sub">omzet − modal</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Rata-rata / transaksi</div>
          <div className="kpi-value">
            {rupiah(s.paid_orders ? Math.round(s.omzet / s.paid_orders) : 0)}
          </div>
          <div className="kpi-sub">nilai pesanan rata-rata</div>
        </div>
      </div>

      <div className="panel">
        <div className="tabs">
          {[
            ['produk', 'Keuntungan per produk'],
            ['paket', 'Per paket'],
            ['harian', 'Penjualan harian'],
            ['harga', 'Riwayat perubahan harga']
          ].map(([id, label]) => (
            <button type="button" key={id} className={`tab ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'produk' && (
          <Section
            empty="Belum ada transaksi lunas."
            rows={data.perProduct}
            columns={['Produk', 'Terjual', 'Omzet', 'Modal', 'Keuntungan']}
            render={(r) => (
              <tr key={r.product_name}>
                <td className="td-strong">{r.product_name}</td>
                <td>{r.sold}</td>
                <td>{rupiah(r.omzet)}</td>
                <td>{rupiah(r.modal)}</td>
                <td className="td-strong text-green">{rupiah(r.profit)}</td>
              </tr>
            )}
          />
        )}

        {tab === 'paket' && (
          <Section
            empty="Belum ada transaksi lunas."
            rows={data.perVariant}
            columns={['Produk', 'Paket', 'Terjual', 'Omzet', 'Keuntungan']}
            render={(r) => (
              <tr key={`${r.product_name}-${r.variant_name}`}>
                <td className="td-strong">{r.product_name}</td>
                <td className="td-muted">{r.variant_name}</td>
                <td>{r.sold}</td>
                <td>{rupiah(r.omzet)}</td>
                <td className="td-strong text-green">{rupiah(r.profit)}</td>
              </tr>
            )}
          />
        )}

        {tab === 'harian' && (
          <Section
            empty="Belum ada penjualan harian."
            rows={data.daily}
            columns={['Tanggal (WIB)', 'Pesanan', 'Omzet', 'Keuntungan']}
            render={(r) => (
              <tr key={r.day}>
                <td className="td-strong">{dateOnlyID(r.day)}</td>
                <td>{r.orders}</td>
                <td>{rupiah(r.omzet)}</td>
                <td className="text-green">{rupiah(r.profit)}</td>
              </tr>
            )}
          />
        )}

        {tab === 'harga' && (
          <Section
            empty="Belum ada perubahan harga."
            rows={data.priceHistory}
            columns={['Waktu', 'Produk', 'Paket', 'Modal', 'Harga jual', 'Mode', 'Oleh']}
            render={(r) => (
              <tr key={r.id}>
                <td className="td-muted">{dateID(r.created_at)}</td>
                <td className="td-strong">{r.product_name}</td>
                <td className="td-muted">{r.variant_name}</td>
                <td>
                  {rupiah(r.old_cost)} → {rupiah(r.new_cost)}
                </td>
                <td>
                  {rupiah(r.old_price)} → <span className="strong">{rupiah(r.new_price)}</span>
                </td>
                <td>{r.mode}</td>
                <td className="td-muted">{r.changed_by}</td>
              </tr>
            )}
          />
        )}
      </div>
    </>
  );
}

function Section({ rows, columns, render, empty }) {
  if (!rows || rows.length === 0) return <p className="small muted">{empty}</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>{rows.map(render)}</tbody>
      </table>
    </div>
  );
}
