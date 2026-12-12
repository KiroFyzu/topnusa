import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  api,
  dateID,
  dateIDWib,
  getOrderToken,
  orderUrl,
  rupiah,
  saveOrderToken,
  STATUS_LABEL,
  STATUS_TONE,
  waLink
} from '../lib/api.js';
import { BrandTile, Icon } from '../components/Icons.jsx';
import { Badge, ErrorState, Spinner } from '../components/ui.jsx';

const FLOW = [
  { key: 'pending_payment', title: 'Menunggu Pembayaran', desc: 'Selesaikan pembayaran sesuai total invoice.' },
  { key: 'paid', title: 'Pembayaran Berhasil', desc: 'Admin sudah memverifikasi pembayaranmu.' },
  { key: 'processing', title: 'Sedang Diproses', desc: 'Pesanan sedang disiapkan oleh admin.' },
  { key: 'waiting_confirm', title: 'Cek Akun & Kode OTP', desc: 'Login di aplikasi pakai akun di bawah, lalu konfirmasi selesai.' },
  { key: 'completed', title: 'Berhasil', desc: 'Produk sudah dikirim dan pesanan dikonfirmasi selesai.' }
];

function CopyValue({ label, value, mono = false }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(String(value || ''));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="akun-row">
      <span className="akun-label">{label}</span>
      <span className={`akun-value ${mono ? 'mono' : ''}`}>{value || '—'}</span>
      <button type="button" className="copy-btn" onClick={copy}>
        {copied ? 'Tersalin' : 'Salin'}
      </button>
    </div>
  );
}

/** Nomor & kode besar yang mudah dibaca dan disalin di HP. */
function BigValue({ label, value, otp = false }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(String(value || ''));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="nokos-big-block">
      <div className="nokos-big-label">{label}</div>
      <div className={`nokos-big-value ${otp ? 'otp' : ''}`}>{value || '—'}</div>
      <button type="button" className="copy-btn" onClick={copy}>
        {copied ? 'Tersalin' : 'Salin'}
      </button>
    </div>
  );
}

/** Ambil kode OTP login akun langsung dari inbox emailnya. */
function OtpBox({ invoice, deliveryId }) {
  const [code, setCode] = useState(null);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const take = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const qs = new URLSearchParams({ delivery_id: String(deliveryId) });
      const token = getOrderToken(invoice);
      if (token) qs.set('token', token);
      const res = await api(`/api/orders/${encodeURIComponent(invoice)}/otp?${qs.toString()}`);
      if (res.code) {
        setCode(res.code);
      } else {
        setCode(null);
        setMessage(res.message || 'Kode belum ada di inbox akun ini.');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(String(code || ''));
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1500);
    } catch {
      setCopiedCode(false);
    }
  };

  return (
    <div className="mt-8">
      <div className="small muted" style={{ marginBottom: 6 }}>
        Login di aplikasi pakai email di atas, pilih "kirim kode", lalu ambil kodenya di sini.
      </div>
      {code && (
        <div className="row" style={{ alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <span className="mono" style={{ fontSize: 22, letterSpacing: 3, fontWeight: 700 }}>{code}</span>
          <button type="button" className="copy-btn" onClick={copyCode}>
            {copiedCode ? 'Tersalin' : 'Salin'}
          </button>
        </div>
      )}
      {message && <div className="small muted" style={{ marginBottom: 8 }}>{message}</div>}
      {error && <div className="form-error">{error}</div>}
      <button type="button" className="btn btn-sm" onClick={take} disabled={busy}>
        {busy ? 'Mengambil kode…' : code ? 'Ambil kode terbaru' : 'Ambil kode OTP'}
      </button>
    </div>
  );
}

export default function OrderStatus() {
  const { invoice } = useParams();
  const [params] = useSearchParams();
  const [order, setOrder] = useState(null);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState(null);
  const [aiMeta, setAiMeta] = useState(null);

  // Status dicek ulang otomatis ke server: selama QRIS KiPay belum lunas, dan
  // selama pesanan otomatis (top up game/voucher) masih diproses supplier.
  useEffect(() => {
    if (!order) return;
    if (['cancelled', 'failed', 'expired'].includes(order.order_status)) return;
    const unpaidKipay = order.payment_method === 'kipay' && order.payment_status !== 'paid';
    const autoRunning =
      order.auto_process &&
      order.payment_status === 'paid' &&
      ['paid', 'processing'].includes(order.order_status);
    if (!unpaidKipay && !autoRunning) return;
    const timer = setInterval(() => {
      const url = unpaidKipay
        ? orderUrl(`/api/payments/kipay/${order.invoice}/check`, order.invoice)
        : orderUrl(`/api/orders/${order.invoice}`, order.invoice);
      api(url)
        .then((res) => setOrder(res.order || res))
        .catch(() => {});
    }, unpaidKipay ? 12000 : 8000);
    return () => clearInterval(timer);
  }, [order?.invoice, order?.payment_status, order?.order_status, order?.auto_process, order?.payment_method]);

  const load = () => {
    setError(null);
    api(orderUrl(`/api/orders/${invoice}`, invoice))
      .then(setOrder)
      .catch((e) =>
        setError(
          e.status === 404
            ? 'Invoice tidak ditemukan. Periksa kembali nomornya.'
            : e.status === 403
              ? 'Pesanan ini terikat ke akun pemesannya. Masuk dengan akun Google yang dipakai saat checkout, atau buka tautan pesanan yang kamu simpan.'
              : e.message
        )
      );
  };

  // Tautan pesanan yang dibagikan berisi ?token=…; simpan agar halaman ini bisa
  // dibuka lagi tanpa login dari perangkat yang sama.
  useEffect(() => {
    const token = params.get('token');
    if (token) saveOrderToken(invoice, token);
  }, [invoice, params]);

  useEffect(load, [invoice]);

  // Pesanan langganan AI: tampilkan sisa saldo chat pembeli.
  useEffect(() => {
    if (!order || order.payment_status !== 'paid') return;
    const isAi = (order.items || []).some((it) => /langganan ai/i.test(it.product_name || ''));
    if (!isAi) return;
    api('/api/ai-private/meta')
      .then(setAiMeta)
      .catch(() => setAiMeta(null));
  }, [order?.invoice, order?.payment_status]);

  if (error)
    return (
      <div className="container" style={{ paddingTop: 20 }}>
        <ErrorState message={error} onRetry={load} />
        <div style={{ textAlign: 'center' }}>
          <Link to="/riwayat" className="btn btn-outline btn-sm">
            Cek riwayat pesanan
          </Link>
        </div>
      </div>
    );

  if (!order)
    return (
      <div className="container">
        <Spinner label="Memuat invoice…" />
      </div>
    );

  const failed = ['cancelled', 'failed'].includes(order.order_status);
  const isAuto = Boolean(order.auto_process) || Boolean(order.nokos);
  // Untuk pesanan otomatis, tiap tahap dijelaskan tanpa menunggu admin.
  const AUTO_FLOW = [
    { key: 'pending_payment', title: 'Menunggu Pembayaran', desc: 'Selesaikan pembayaran sesuai total invoice.' },
    { key: 'paid', title: 'Pembayaran Berhasil', desc: 'Pembayaran terverifikasi otomatis oleh sistem.' },
    { key: 'processing', title: 'Diproses Otomatis', desc: 'Pesanan langsung diteruskan ke sistem, tanpa antre admin.' },
    { key: 'completed', title: 'Berhasil', desc: 'Pesanan sudah masuk dan selesai otomatis.' }
  ];
  const flow = isAuto ? AUTO_FLOW : FLOW;
  const currentIndex = flow.findIndex((f) => f.key === order.order_status);
  const item = order.items[0];
  const isAiOrder = (order.items || []).some((it) => /langganan ai/i.test(it.product_name || ''));
  const wa = waLink(
    order.whatsapp_admin,
    `Halo Admin TopNusa, saya mau konfirmasi pembayaran invoice ${order.invoice} sebesar ${rupiah(
      order.total
    )}.`
  );

  const csWa = waLink(
    order.whatsapp_admin,
    `Halo CS TopNusa, login akun Alight Motion saya gagal. Invoice ${order.invoice}. Mohon dibantu ya.`
  );

  const checkPayment = async () => {
    setChecking(true);
    try {
      const res = await api(orderUrl(`/api/payments/kipay/${order.invoice}/check`, order.invoice));
      setOrder(res.order);
    } catch {
      /* biarkan status terakhir tetap tampil */
    } finally {
      setChecking(false);
    }
  };

  const confirmDone = async () => {
    if (
      !window.confirm(
        'Konfirmasi pesanan ini sudah selesai? Pastikan kamu sudah berhasil masuk ke aplikasi memakai akun di halaman ini.'
      )
    )
      return;
    setConfirming(true);
    setConfirmError(null);
    try {
      const res = await api(orderUrl(`/api/orders/${order.invoice}/confirm`, order.invoice), { method: 'POST' });
      if (res?.order) setOrder(res.order);
    } catch (err) {
      setConfirmError(err.message);
    } finally {
      setConfirming(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(order.invoice);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="container">
      <div className="page-head">
        <h1>Status pesanan</h1>
        <p>Simpan nomor invoice ini untuk mengecek pesanan kapan saja.</p>
      </div>

      <div className="card invoice-hero">
        <div>
          <div className="small muted">Nomor invoice</div>
          <div className="invoice-code">
            {order.invoice}
            <button type="button" className="copy-btn" onClick={copy}>
              {copied ? 'Tersalin' : 'Salin'}
            </button>
          </div>
          <div className="small muted mt-8">Dibuat {dateID(order.created_at)}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <Badge tone={STATUS_TONE[order.order_status] || 'muted'} dot>
            {STATUS_LABEL[order.order_status] || order.order_status}
          </Badge>
          <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6 }}>{rupiah(order.total)}</div>
        </div>
      </div>

      <div className="checkout-grid mt-16">
        <div className="stack">
          {order.nokos && (
            <div className="card nokos-card" style={{ padding: 20 }}>
              <h3 style={{ fontSize: 14, marginBottom: 4 }}>Nomor & OTP nokos</h3>
              <p className="small muted" style={{ marginBottom: 14 }}>
                Tunggu SMS masuk, lalu segarkan halaman ini untuk mengecek kode OTP sudah masuk atau belum.
              </p>
              <div className="nokos-hero">
                <BigValue label="Nomor WhatsApp" value={order.nokos.phone_number} />
                {order.nokos.otp_code ? (
                  <BigValue label="Kode OTP" value={order.nokos.otp_code} otp />
                ) : (
                  <div className="nokos-big-block">
                    <div className="nokos-big-label">Kode OTP</div>
                    <div className="small muted" style={{ marginBottom: 8 }}>
                      Belum masuk. SMS biasanya datang dalam 1–3 menit. Segarkan halaman ini untuk
                      mengecek lagi.
                    </div>
                  </div>
                )}
              </div>
              <button type="button" className="btn btn-sm" onClick={load}>
                Segarkan halaman
              </button>
              <p className="small muted" style={{ marginTop: 8, marginBottom: 0 }}>
                Kode OTP muncul di kotak ini setelah SMS masuk dan halaman disegarkan.
              </p>
            </div>
          )}

          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 14, marginBottom: 10 }}>
              {order.payment_status === 'paid' ? 'Pembayaran terverifikasi' : 'Instruksi pembayaran'}
            </h3>
            {order.instructions.type === 'transfer_bank' && order.instructions.bank && (
              <div className="info-box mb-0" style={{ marginBottom: 12 }}>
                <div className="small muted">Transfer ke</div>
                <div className="strong">
                  {order.instructions.bank} · {order.instructions.account}
                </div>
                <div className="small muted">a.n. {order.instructions.holder}</div>
              </div>
            )}
            {order.instructions.type === 'qris' && order.instructions.qris_url && (
              <img
                src={order.instructions.qris_url}
                alt="QRIS TopNusa Market"
                style={{ borderRadius: 10, marginBottom: 12, maxWidth: 220 }}
              />
            )}
            {order.instructions.type === 'kipay' && (
              <>
                <div className="summary-row">
                  <span>Nominal QRIS</span>
                  <span className="strong">{rupiah(order.instructions.amount)}</span>
                </div>
                {order.instructions.unique_code ? (
                  <div className="summary-row">
                    <span>Termasuk kode unik</span>
                    <span>+{rupiah(order.instructions.unique_code)}</span>
                  </div>
                ) : null}
                {order.instructions.fee_amount ? (
                  <div className="summary-row muted small">
                    <span>
                      Biaya layanan QRIS
                      {order.instructions.fee_borne_by === 'store'
                        ? ' (ditanggung toko)'
                        : ' (sudah termasuk di nominal)'}
                    </span>
                    <span>{rupiah(order.instructions.fee_amount)}</span>
                  </div>
                ) : null}
                <div className="muted small" style={{ fontWeight: 700, letterSpacing: 0.5, margin: '8px 0' }}>
                  TIDAK ADA BIAYA TERSEMBUNYI
                </div>
                {order.instructions.expires_at ? (
                  <div className="summary-row">
                    <span>Berlaku sampai</span>
                    <span>{dateIDWib(order.instructions.expires_at)}</span>
                  </div>
                ) : null}
                {order.payment_status !== 'paid' && order.instructions.qr_url && (
                  <div style={{ textAlign: 'center', margin: '14px 0' }}>
                    <img
                      key={order.instructions.qr_url}
                      src={orderUrl(order.instructions.qr_url, order.invoice)}
                      alt={`QRIS pembayaran ${order.invoice}`}
                      style={{ borderRadius: 12, maxWidth: 260, width: '100%', border: '1px solid var(--line)' }}
                    />
                    <div className="small muted mt-8">Scan dengan aplikasi pembayaran QRIS apa pun.</div>
                  </div>
                )}
              </>
            )}
            <ol>
              {order.instructions.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            {order.instructions.type === 'kipay' && order.payment_status !== 'paid' && (
              <button className="btn btn-outline btn-sm btn-block mt-12" type="button" onClick={checkPayment} disabled={checking}>
                {checking ? 'Memeriksa ke KiPay…' : 'Saya sudah bayar — cek status'}
              </button>
            )}
          </div>

          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 14, marginBottom: 14 }}>Perjalanan pesanan</h3>
            {failed ? (
              <div className="form-error" style={{ marginBottom: 12 }}>
                Pesanan {order.order_status === 'cancelled' ? 'dibatalkan' : 'gagal'}.{' '}
                {order.delivery_note || 'Hubungi admin bila butuh bantuan.'}
              </div>
            ) : (
              <div className="timeline">
                {flow.map((step, i) => {
                  const done = i < currentIndex;
                  const current = i === currentIndex;
                  return (
                    <div className={`tl-item ${done ? 'done' : ''} ${current ? 'current' : ''}`} key={step.key}>
                      <span className="tl-dot">
                        <Icon name={done ? 'check' : current ? 'clock' : 'box'} size={12} />
                      </span>
                      <div>
                        <strong>{step.title}</strong>
                        <small>{step.desc}</small>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {order.delivery_note && order.order_status === 'completed' && (
              <div className="delivery-box mt-16">
                <h4>Informasi produk kamu</h4>
                <p>{order.delivery_note}</p>
              </div>
            )}

            {isAiOrder && order.payment_status === 'paid' && (
              <div className="delivery-box mt-16">
                <h4>Akses chat AI kamu</h4>
                <p>
                  {aiMeta?.logged_in
                    ? aiMeta.admin_free
                      ? 'Kamu admin — chat AI bebas biaya.'
                      : `Sisa saldo chat: ${rupiah(aiMeta.balance ?? 0)}. Setiap chat memotong saldo sesuai model yang dipilih.`
                    : 'Saldo chat sudah masuk ke akunmu. Masuk dengan akun yang dipakai saat checkout untuk melihat sisa saldo.'}
                </p>
                <Link to="/ai-privat" className="btn btn-sm mt-8">
                  Buka Chat AI
                </Link>
                <p className="small muted mt-8">
                  Simpan link ini: topnusa.biz.id/ai-privat
                </p>
              </div>
            )}
          </div>

          {order.deliveries?.length > 0 && (
            <div className="card delivery-card" style={{ padding: 20 }}>
              <div className="spread" style={{ marginBottom: 6 }}>
                <h3 style={{ fontSize: 14 }}>
                  {order.login_type === 'invite'
                    ? 'Undangan kamu'
                    : order.login_type === 'link'
                      ? 'Link akses kamu'
                      : 'Data akun kamu'}
                </h3>
                {order.login_type === 'invite' && order.order_status !== 'completed' ? (
                  <Badge tone="warn">Diproses admin</Badge>
                ) : (
                  <Badge tone="success">Siap dipakai</Badge>
                )}
              </div>
              <p className="small muted" style={{ marginBottom: 12 }}>
                {order.login_type === 'invite'
                  ? order.order_status === 'completed'
                    ? 'Undangan sudah dikirim. Cek email kamu dan ikuti petunjuk dari admin.'
                    : 'Pembayaran sudah lunas. Admin akan mengirim undangan lewat chat ke email di bawah ini.'
                  : order.login_type === 'link'
                    ? 'Pembayaran sudah lunas, jadi link akses dikirim otomatis ke pesanan ini.'
                    : 'Pembayaran sudah lunas, jadi data produk dikirim otomatis ke pesanan ini.'}
              </p>
              {order.deliveries.map((d) => (
                <div className="akun-card" key={d.id}>
                  <div className="akun-head">
                    {d.product_name} · {d.variant_name}
                  </div>
                  {d.login_type === 'invite' ? (
                    <>
                      <CopyValue label="Email tujuan" value={d.email || order.email} />
                      <CopyValue
                        label="Status"
                        value={
                          order.order_status === 'completed'
                            ? d.note || 'Undangan sudah dikirim admin'
                            : 'Menunggu admin mengirim undangan lewat chat'
                        }
                      />
                    </>
                  ) : d.login_type === 'otp' ? (
                    <>
                      <CopyValue label="Email" value={d.email} />
                      <OtpBox invoice={order.invoice} deliveryId={d.id} />
                      <a
                        className="btn btn-outline btn-sm mt-8"
                        href={(() => {
                          const stored = String(d.link || '');
                          const hit =
                            stored.match(/\/mailbox\/([A-Za-z0-9_-]+)/) ||
                            stored.match(/\/mail\/([A-Za-z0-9_-]+)/);
                          return hit
                            ? `/mailbox/${hit[1]}?email=${encodeURIComponent(d.email || '')}`
                            : `https://emailqu.com/${d.email}`;
                        })()}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Lihat mailbox
                      </a>
                      <div
                        className="mt-12"
                        style={{
                          border: '1px solid var(--line, #e5e7eb)',
                          borderRadius: 12,
                          padding: '14px 16px',
                          background: 'var(--bg-soft, #f8fafc)'
                        }}
                      >
                        <div className="strong" style={{ fontSize: 13, marginBottom: 8 }}>
                          Cara pakai akun Alight Motion
                        </div>
                        <ol className="small muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
                          <li>Buka aplikasi Alight Motion, lalu pilih masuk dengan email.</li>
                          <li>Masukkan email di atas (bukan email pribadimu).</li>
                          <li>Pilih “Lupa password” / “Forgot password” supaya kode dikirim ke email itu.</li>
                          <li>Tekan tombol “Lihat mailbox”, lalu buka email terbaru dari Alight Motion.</li>
                          <li>Salin kode yang ada di email, tempel di aplikasi Alight Motion.</li>
                          <li>Buat password baru, catat baik-baik, lalu masuk ke aplikasi.</li>
                          <li>Kalau diminta kode lagi, ulangi langkah 4–5 lewat mailbox yang sama.</li>
                        </ol>
                        <div className="small muted mt-8">
                          Jangan ganti email akun dan jangan bagikan akun ini ke orang lain. Kalau kode tidak masuk,
                          tunggu 1–2 menit lalu buka mailbox lagi.
                        </div>
                      </div>
                    </>
                  ) : d.link ? (
                    <>
                      <CopyValue label="Link akses" value={d.link} />
                      <a
                        className="btn btn-outline btn-sm mt-8"
                        href={d.link}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Buka link akses
                      </a>
                    </>
                  ) : (
                    <>
                      <CopyValue label="Email" value={d.email} />
                      <CopyValue label="Password" value={d.password} mono />
                    </>
                  )}
                  {d.note && d.login_type !== 'invite' ? <CopyValue label="Catatan" value={d.note} /> : null}
                  {/alight/i.test(d.product_name || '') ? (
                    <div
                      className="mt-12"
                      style={{
                        border: '1px solid #f59e0b',
                        borderRadius: 12,
                        padding: '12px 14px',
                        background: '#fffbeb'
                      }}
                    >
                      <div className="strong" style={{ fontSize: 13, color: '#b45309', marginBottom: 4 }}>
                        Login kamu gagal?
                      </div>
                      <div className="small" style={{ color: '#92400e', lineHeight: 1.65 }}>
                        Biasanya itu karena limit dari Alight Motion. Mohon tunggu sebentar, lalu coba
                        login lagi ya.
                      </div>
                      <a
                        className="btn btn-outline btn-sm mt-8"
                        href={csWa}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Icon name="chat" size={14} /> Belum paham? Chat CS
                      </a>
                    </div>
                  ) : null}
                </div>
              ))}
              {order.login_type === 'invite' && order.order_status !== 'completed' && wa ? (
                <a className="btn btn-block mt-12" href={wa} target="_blank" rel="noreferrer">
                  Chat admin — minta undangan
                </a>
              ) : null}
              {order.order_status !== 'completed' && !isAuto && (
                <>
                  <button
                    className="btn btn-block mt-12"
                    type="button"
                    onClick={confirmDone}
                    disabled={confirming}
                  >
                    <Icon name="check" size={15} /> {confirming ? 'Menyimpan…' : 'Konfirmasi selesai'}
                  </button>
                  <p className="small muted mt-8" style={{ textAlign: 'center' }}>
                    Sudah berhasil masuk ke aplikasi dengan akun di atas? Tekan tombol ini supaya pesanan ditandai
                    selesai.
                  </p>
                  {confirmError && <div className="form-error">{confirmError}</div>}
                </>
              )}
              <a
                className="btn btn-block mt-12"
                href={orderUrl(`/api/orders/${order.invoice}/kartu`, order.invoice)}
              >
                <Icon name="receipt" size={15} /> Unduh kartu pesanan
              </a>
              <p className="small muted mt-8" style={{ textAlign: 'center' }}>
                Kartu berbentuk file yang bisa dibuka di HP/laptop dan dicetak jadi PDF.
              </p>
            </div>
          )}

          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 14, marginBottom: 12 }}>Detail pesanan</h3>
            <div className="summary-product">
              <BrandTile category={{ color: '#2563eb', icon: 'cart' }} size={42} />
              <div>
                <strong>{item?.product_name}</strong>
                <small>
                  {item?.variant_name} {item?.duration ? `· ${item.duration}` : ''}
                </small>
              </div>
              <span style={{ marginLeft: 'auto', fontWeight: 800 }}>{rupiah(item?.line_total)}</span>
            </div>
            <div className="summary-row">
              <span>Nama pemesan</span>
              <span className="strong">{order.customer_name}</span>
            </div>
            <div className="summary-row">
              <span>WhatsApp</span>
              <span className="strong">{order.whatsapp}</span>
            </div>
            {order.email && (
              <div className="summary-row">
                <span>Email</span>
                <span className="strong">{order.email}</span>
              </div>
            )}
            <div className="summary-row">
              <span>Metode pembayaran</span>
              <span className="strong">
                {order.payment_method === 'kipay'
                  ? 'QRIS via KiPay'
                  : order.payment_method.replace('_', ' ')}
              </span>
            </div>
            {order.notes && (
              <div className="summary-row">
                <span>Catatan</span>
                <span className="strong" style={{ textAlign: 'right', maxWidth: '60%' }}>
                  {order.notes}
                </span>
              </div>
            )}
            <div className="summary-row total">
              <span>Total</span>
              <span>{rupiah(order.total)}</span>
            </div>
          </div>
        </div>

        <aside className="stack">
          <div className="card" style={{ padding: 20 }}>
            {isAuto ? (
              <>
                <h3 style={{ fontSize: 13, marginBottom: 6 }}>Proses otomatis</h3>
                <p className="small muted">
                  Pesanan ini diproses otomatis oleh sistem. Tidak perlu konfirmasi ke admin —
                  status di halaman ini diperbarui sendiri sampai pesanan selesai.
                </p>
                <button
                  className="btn btn-outline btn-block btn-sm mt-12"
                  type="button"
                  onClick={load}
                >
                  Segarkan status
                </button>
              </>
            ) : (
              <>
                <h3 style={{ fontSize: 13, marginBottom: 6 }}>Status otomatis</h3>
                <p className="small muted">
                  Pembayaran dan pesanan dicek otomatis oleh sistem. Tidak perlu kirim bukti ke admin.
                  Status di halaman ini diperbarui sendiri.
                </p>
                <button
                  className="btn btn-outline btn-block btn-sm mt-12"
                  type="button"
                  onClick={load}
                >
                  Segarkan status
                </button>
              </>
            )}
          </div>

          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 13, marginBottom: 6 }}>Butuh bantuan?</h3>
            <p className="small muted">
              Sertakan nomor invoice saat menghubungi CS supaya pengecekan lebih cepat.
            </p>
            <Link to="/bantuan" className="link-arrow mt-8">
              Pusat bantuan <Icon name="arrow" size={14} />
            </Link>
          </div>
        </aside>
      </div>
      <div style={{ height: 34 }} />
    </div>
  );
}
