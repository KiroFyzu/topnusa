import { useEffect, useState } from 'react';
import { api, dateID, rupiah, STATUS_LABEL, STATUS_TONE, waLink } from '../../lib/api.js';
import { Badge, ErrorState, Field, Modal, Spinner, Toast } from '../../components/ui.jsx';

const TABS = [
  { id: 'all', label: 'Semua' },
  { id: 'pending_payment', label: 'Menunggu Bayar' },
  { id: 'paid', label: 'Dibayar' },
  { id: 'processing', label: 'Diproses' },
  { id: 'completed', label: 'Berhasil' },
  { id: 'failed', label: 'Gagal' },
  { id: 'cancelled', label: 'Dibatalkan' }
];

export default function AdminOrders() {
  const [orders, setOrders] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const [detail, setDetail] = useState(null);
  const [delivery, setDelivery] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [formError, setFormError] = useState(null);

  const load = () => {
    const params = new URLSearchParams();
    if (tab !== 'all') params.set('status', tab);
    if (q.trim()) params.set('q', q.trim());
    api(`/api/admin/orders?${params.toString()}`)
      .then((res) => setOrders(res))
      .catch((e) => setError(e.message));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const openDetail = async (invoice) => {
    setFormError(null);
    try {
      const res = await api(`/api/admin/orders/${invoice}`);
      setDetail(res);
      setDelivery(res.delivery_note || '');
    } catch (err) {
      setToast({ message: err.message, tone: 'error' });
    }
  };

  const updateStatus = async (payload, message) => {
    setBusy(true);
    setFormError(null);
    try {
      const res = await api(`/api/admin/orders/${detail.invoice}/status`, { method: 'POST', body: payload });
      setDetail(res.order);
      setDelivery(res.order.delivery_note || '');
      setToast(message);
      load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <>
      <Toast message={toast} onClose={() => setToast(null)} tone={toast?.tone} />

      <div className="panel">
        <div className="panel-head">
          <div>
            <h3>Daftar pesanan</h3>
            <p>Verifikasi pembayaran, proses, dan kirim produk digital.</p>
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              load();
            }}
          >
            <input
              className="input"
              style={{ width: 220 }}
              placeholder="Cari invoice / nama / WA"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button className="btn btn-outline btn-sm" type="submit">
              Cari
            </button>
          </form>
        </div>

        <div className="tabs">
          {TABS.map((t) => (
            <button
              type="button"
              key={t.id}
              className={`tab ${tab === t.id ? 'active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {!orders ? (
          <Spinner label="Memuat pesanan…" />
        ) : orders.length === 0 ? (
          <p className="small muted">Belum ada pesanan pada filter ini.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Pelanggan</th>
                  <th>Produk</th>
                  <th className="td-right">Total</th>
                  <th>Status</th>
                  <th>Waktu</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.invoice}>
                    <td className="mono">{o.invoice}</td>
                    <td>
                      <div className="td-strong">{o.customer_name}</div>
                      <div className="td-muted">{o.whatsapp}</div>
                    </td>
                    <td>
                      <div>{o.items[0]?.product_name}</div>
                      <div className="td-muted">{o.items[0]?.variant_name}</div>
                    </td>
                    <td className="td-right td-strong">{rupiah(o.total)}</td>
                    <td>
                      <Badge tone={STATUS_TONE[o.order_status] || 'muted'} dot>
                        {STATUS_LABEL[o.order_status]}
                      </Badge>
                    </td>
                    <td className="td-muted">{dateID(o.created_at)}</td>
                    <td>
                      <button className="btn btn-outline btn-sm" type="button" onClick={() => openDetail(o.invoice)}>
                        Detail
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal open={Boolean(detail)} title={`Invoice ${detail?.invoice || ''}`} onClose={() => setDetail(null)} wide>
        {detail && (
          <>
            {formError && <div className="form-error">{formError}</div>}
            <div className="spread">
              <div>
                <Badge tone={STATUS_TONE[detail.order_status] || 'muted'} dot>
                  {STATUS_LABEL[detail.order_status]}
                </Badge>{' '}
                <Badge tone={detail.payment_status === 'paid' ? 'success' : 'warn'}>
                  Pembayaran: {detail.payment_status}
                </Badge>
              </div>
              <span className="small muted">{dateID(detail.created_at)}</span>
            </div>

            <div className="divider" />
            <div className="summary-row">
              <span>Pelanggan</span>
              <span className="strong">
                {detail.customer_name} · {detail.whatsapp}
              </span>
            </div>
            {detail.email && (
              <div className="summary-row">
                <span>Email</span>
                <span>{detail.email}</span>
              </div>
            )}
            {detail.notes && (
              <div className="summary-row">
                <span>Catatan pelanggan</span>
                <span style={{ textAlign: 'right', maxWidth: '60%' }}>{detail.notes}</span>
              </div>
            )}
            <div className="summary-row">
              <span>Paket</span>
              <span className="strong">
                {detail.items[0]?.product_name} · {detail.items[0]?.variant_name}
              </span>
            </div>
            <div className="summary-row">
              <span>Metode bayar</span>
              <span>{detail.payment_method === 'kipay' ? 'QRIS via KiPay' : detail.payment_method}</span>
            </div>
            {detail.payment?.provider_ref && (
              <div className="summary-row">
                <span>Transaksi KiPay</span>
                <span className="mono small">{detail.payment.provider_ref}</span>
              </div>
            )}
            {detail.payment?.unique_code ? (
              <div className="summary-row">
                <span>Nominal QRIS</span>
                <span>
                  {rupiah(detail.payment.amount)} (kode unik {detail.payment.unique_code})
                </span>
              </div>
            ) : null}
            {detail.payment?.fee_amount ? (
              <>
                <div className="summary-row">
                  <span>
                    Biaya layanan QRIS
                    {detail.payment.fee_bearer === 'customer'
                      ? ' (dibebankan ke pembeli)'
                      : ' (ditanggung toko)'}
                  </span>
                  <span>{rupiah(detail.payment.fee_amount)}</span>
                </div>
                {detail.payment.fee_bearer !== 'customer' && (
                  <div className="summary-row">
                    <span>Diterima bersih setelah biaya</span>
                    <span>
                      {rupiah(
                        Math.max(
                          0,
                          Number(detail.payment.amount || detail.total) - Number(detail.payment.fee_amount)
                        )
                      )}
                    </span>
                  </div>
                )}
              </>
            ) : null}
            <div className="summary-row">
              <span>Total omzet</span>
              <span className="strong">{rupiah(detail.total)}</span>
            </div>
            <div className="summary-row">
              <span>Harga modal</span>
              <span>{rupiah(detail.cost_total)}</span>
            </div>
            <div className="summary-row total">
              <span>Keuntungan</span>
              <span className="text-green">{rupiah(detail.profit)}</span>
            </div>

            {detail.deliveries?.length > 0 && (
              <div className="info-box mt-12">
                <h4>
                  {detail.login_type === 'invite'
                    ? detail.order_status === 'completed'
                      ? 'Undangan sudah dikirim'
                      : 'Menunggu undangan dikirim'
                    : detail.login_type === 'link'
                      ? 'Link akses terkirim'
                      : 'Data akun terkirim otomatis'}
                </h4>
                {detail.deliveries.map((d) => (
                  <div key={d.id} className="small" style={{ marginBottom: 6, wordBreak: 'break-all' }}>
                    {d.login_type === 'invite' ? (
                      <>
                        <strong>Undangan ke {d.email || detail.email || '—'}</strong>
                        {d.note ? ` · ${d.note}` : ''}
                      </>
                    ) : d.link ? (
                      <>
                        <a href={d.link} target="_blank" rel="noreferrer" className="mono">
                          {d.link}
                        </a>
                        {d.note ? ` · ${d.note}` : ''}
                      </>
                    ) : (
                      <>
                        <strong>{d.email}</strong> / <span className="mono">{d.password}</span>
                        {d.note ? ` · ${d.note}` : ''}
                      </>
                    )}
                  </div>
                ))}
                <a className="link-arrow mt-8" href={`/api/orders/${detail.invoice}/kartu`}>
                  Unduh kartu pesanan pelanggan <span aria-hidden="true">→</span>
                </a>
              </div>
            )}

            <div className="divider" />
            <Field
              label="Informasi produk / catatan pengiriman"
              hint="Tampil ke pelanggan pada halaman status pesanan setelah pesanan selesai."
            >
              <textarea
                className="textarea"
                value={delivery}
                onChange={(e) => setDelivery(e.target.value)}
                placeholder={'Contoh:\nEmail: akun@email.com\nPassword: ******\nMasa aktif: 1 bulan'}
              />
            </Field>

            <div className="row">
              {detail.payment_method === 'kipay' && (
                <button
                  className="btn btn-outline btn-sm"
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setFormError(null);
                    try {
                      const res = await api(`/api/payments/kipay/${detail.invoice}/check`);
                      setDetail(res.order);
                      if (res.gateway_error) setFormError(`KiPay: ${res.gateway_error}`);
                      else setToast('Status pembayaran sudah dicek ke KiPay.');
                      load();
                    } catch (err) {
                      setFormError(err.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Cek status KiPay
                </button>
              )}
              {detail.payment_status !== 'paid' && (
                <button
                  className="btn btn-sm"
                  type="button"
                  disabled={busy}
                  onClick={() => updateStatus({ payment_status: 'paid' }, 'Pembayaran diverifikasi.')}
                >
                  Verifikasi pembayaran
                </button>
              )}
              {!['processing', 'completed'].includes(detail.order_status) && detail.payment_status === 'paid' && (
                <button
                  className="btn btn-outline btn-sm"
                  type="button"
                  disabled={busy}
                  onClick={() => updateStatus({ order_status: 'processing' }, 'Pesanan diproses.')}
                >
                  Tandai diproses
                </button>
              )}
              {detail.login_type === 'invite' &&
                detail.payment_status === 'paid' &&
                detail.order_status !== 'completed' && (
                  <button
                    className="btn btn-sm"
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      updateStatus(
                        {
                          order_status: 'completed',
                          payment_status: 'paid',
                          delivery_note:
                            delivery || `Undangan sudah dikirim ke ${detail.email || 'email pembeli'}.`
                        },
                        'Undangan ditandai terkirim, pesanan selesai.'
                      )
                    }
                  >
                    Tandai undangan terkirim
                  </button>
                )}
              {detail.order_status !== 'completed' && (
                <button
                  className="btn btn-outline btn-sm"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    updateStatus(
                      { order_status: 'completed', payment_status: 'paid', delivery_note: delivery },
                      'Pesanan selesai dan produk dikirim.'
                    )
                  }
                >
                  Selesaikan & kirim produk
                </button>
              )}
              {detail.order_status !== 'completed' && (
                <button
                  className="btn btn-sm"
                  type="button"
                  disabled={busy}
                  onClick={() => updateStatus({ order_status: 'processing', delivery_note: delivery }, 'Catatan pengiriman disimpan.')}
                >
                  Simpan catatan
                </button>
              )}
              {!['completed', 'cancelled'].includes(detail.order_status) && (
                <button
                  className="btn btn-danger btn-sm"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm('Batalkan pesanan ini? Stok akan dikembalikan.')) return;
                    updateStatus({ order_status: 'cancelled', delivery_note: delivery }, 'Pesanan dibatalkan, stok dikembalikan.');
                  }}
                >
                  Batalkan pesanan
                </button>
              )}
            </div>

            {detail.whatsapp && (
              <p className="small mt-12">
                <a
                  href={waLink(detail.whatsapp, `Halo ${detail.customer_name}, pesanan ${detail.invoice} di TopNusa Market.`)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Hubungi pelanggan via WhatsApp →
                </a>
              </p>
            )}
          </>
        )}
      </Modal>
    </>
  );
}
