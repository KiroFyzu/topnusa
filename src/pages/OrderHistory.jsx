import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, dateID, rupiah, savedOrderInvoices, orderUrl, STATUS_LABEL, STATUS_TONE } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Icon } from '../components/Icons.jsx';
import { Badge, EmptyState, ErrorState, Spinner } from '../components/ui.jsx';

function OrderCard({ order }) {
  const items = order.items || [];
  const canReorder = ['completed', 'failed', 'cancelled', 'expired'].includes(order.order_status);
  const reorderItems = canReorder
    ? items.filter((item) => Number.isSafeInteger(item.variant_id) && item.variant_id > 0)
    : [];

  return (
    <article className="card" style={{ padding: 16 }}>
      <Link className="spread" to={`/pesanan/${order.invoice}`}>
        <div>
          <div className="mono strong">{order.invoice}</div>
          <div className="small muted mt-8">
            {items[0]?.product_name} · {items[0]?.variant_name}
          </div>
          <div className="small muted">{dateID(order.created_at)}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <Badge tone={STATUS_TONE[order.order_status] || 'muted'} dot>
            {STATUS_LABEL[order.order_status]}
          </Badge>
          <div className="strong mt-8">{rupiah(order.total)}</div>
        </div>
      </Link>
      {reorderItems.length > 0 && (
        <div className="row mt-12">
          {reorderItems.map((item) => (
            <Link className="btn btn-outline btn-sm" key={item.id} to={`/checkout/${item.variant_id}?ulang=1`}>
              {items.length === 1 ? 'Beli Lagi' : `Beli Lagi · ${item.product_name} · ${item.variant_name}`}
            </Link>
          ))}
        </div>
      )}
    </article>
  );
}

export default function OrderHistory() {
  const { user, loginEnabled, loading: authLoading } = useAuth();
  const [orders, setOrders] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    setError(null);
    setOrders(null);

    if (user) {
      setLoading(true);
      api('/api/orders')
        .then((res) => active && setOrders(res))
        .catch((err) => active && setError(err.message))
        .finally(() => active && setLoading(false));
    } else {
      // Tanpa login, hanya pesanan yang token aksesnya tersimpan di perangkat ini.
      const invoices = savedOrderInvoices().slice(0, 20);
      if (!invoices.length) {
        setOrders([]);
        return () => {
          active = false;
        };
      }
      setLoading(true);
      Promise.all(
        invoices.map((invoice) =>
          api(orderUrl(`/api/orders/${encodeURIComponent(invoice)}`, invoice)).catch(() => null)
        )
      )
        .then((list) => active && setOrders(list.filter(Boolean)))
        .catch(() => active && setOrders([]))
        .finally(() => active && setLoading(false));
    }

    return () => {
      active = false;
    };
  }, [user]);

  return (
    <div className="container">
      <div className="page-head">
        <h1>Riwayat pesanan</h1>
        <p>
          {user
            ? `Pesanan dengan akun ${user.email} tersimpan otomatis di sini.`
            : '            Masuk dengan email agar seluruh riwayat pesananmu tersimpan dan bisa dibuka dari perangkat mana pun.'}
        </p>
      </div>

      {!authLoading && !user && (
        <div className="card" style={{ padding: 18, marginBottom: 16 }}>
          {loginEnabled ? (
            <Link to="/masuk?next=/riwayat" className="btn">
              <Icon name="user" size={15} /> Masuk dengan email
            </Link>
          ) : (
            <Link to="/masuk" className="btn">
              <Icon name="user" size={15} /> Masuk
            </Link>
          )}
          <p className="small muted mt-8" style={{ marginBottom: 0 }}>
            Tanpa login, hanya pesanan yang dibuat di perangkat ini yang bisa ditampilkan.
          </p>
        </div>
      )}

      <div className="mt-16">
        {(loading || authLoading) && <Spinner label="Memuat pesanan…" />}
        {error && <ErrorState message={error} />}
        {!loading && orders && orders.length === 0 && (
          <EmptyState
            title="Belum ada pesanan"
            description={
              user
                ? 'Pesanan yang kamu buat dengan akun ini akan muncul di sini.'
                :                 'Masuk dengan email, atau buat pesanan baru untuk melihat riwayat di sini.'
            }
            action={
              <Link to="/produk" className="btn btn-outline btn-sm">
                Mulai belanja
              </Link>
            }
          />
        )}
        {!loading && orders && orders.length > 0 && (
          <div className="stack">
            {orders.map((o) => (
              <OrderCard order={o} key={o.invoice} />
            ))}
          </div>
        )}
      </div>
      <div style={{ height: 34 }} />
    </div>
  );
}
