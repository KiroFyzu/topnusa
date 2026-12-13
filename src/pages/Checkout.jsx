import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, loginLabel, rupiah, saveOrderToken } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { BrandTile, Icon } from '../components/Icons.jsx';
import { Badge, ErrorState, Field, Spinner, StockBadge } from '../components/ui.jsx';

function newKey() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function Checkout() {
  const { variantId } = useParams();
  const [params] = useSearchParams();
  const reorder = params.get('ulang') === '1';
  return <CheckoutForm key={`${variantId}:${reorder}`} variantId={variantId} reorder={reorder} />;
}

function CheckoutForm({ variantId, reorder }) {
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, error: null, product: null, variant: null });
  const [config, setConfig] = useState(null);
  const [form, setForm] = useState({ name: '', whatsapp: '', email: '', notes: '', target: '', zone: '' });
  const [method, setMethod] = useState('qris');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [walletBalance, setWalletBalance] = useState(null);
  const idempotencyKey = useMemo(newKey, []);
  const { user } = useAuth();

  // Data akun Google dipakai untuk mengisi form supaya pelanggan tidak mengetik ulang.
  useEffect(() => {
    if (!user) return;
    setForm((prev) => ({
      ...prev,
      name: prev.name || user.name || '',
      email: prev.email || user.email || ''
    }));
    api('/api/wallet')
      .then((d) => setWalletBalance(d.balance))
      .catch(() => setWalletBalance(null));
  }, [user]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: reorder ? 'no-store' : 'default' };
    Promise.all([api('/api/catalog', options), api('/api/config', options)])
      .then(([catalog, cfg]) => {
        let foundProduct = null;
        let foundVariant = null;
        for (const p of catalog.products) {
          const v = p.variants.find((x) => x.id === Number(variantId));
          if (v) {
            foundProduct = p;
            foundVariant = v;
            break;
          }
        }
        if (!foundVariant) throw new Error('Paket tidak ditemukan atau sudah tidak dijual.');
        if (reorder && foundVariant.price == null) throw new Error('Harga paket ini belum tersedia.');
        if (reorder && !foundVariant.melostore && foundVariant.stock <= 0) {
          throw new Error('Stok paket ini sedang habis. Silakan pilih paket lain di katalog.');
        }
        setState({ loading: false, error: null, product: foundProduct, variant: foundVariant });
        setConfig(cfg);
        const firstEnabled = cfg.payment_methods.find((m) => m.enabled)?.id;
        if (firstEnabled) setMethod(firstEnabled);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setState({ loading: false, error: e.message, product: null, variant: null });
        }
      });
    return () => controller.abort();
  }, [variantId, reorder]);

  const onSubmit = async (e) => {
    e.preventDefault();
    setFormError(null);
    if (form.name.trim().length < 2) return setFormError('Isi nama pemesan minimal 2 karakter.');
    if (!/^(\+?62|0)8[0-9]{7,12}$/.test(form.whatsapp.replace(/[\s-]/g, '')))
      return setFormError('Nomor WhatsApp tidak valid. Contoh: 081234567890.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim()))
      return setFormError('Isi alamat Gmail yang valid. Contoh: nama@gmail.com.');
    if (state.variant.melostore && form.target.trim().length < 3)
      return setFormError(`Isi ${state.variant.target_label || 'ID tujuan'} dulu ya.`);
    if (state.variant.melostore && state.variant.zone_label && !form.zone.trim())
      return setFormError(`Isi ${state.variant.zone_label} dulu ya.`);
    setSubmitting(true);
    try {
      const res = await api('/api/orders', {
        method: 'POST',
        body: {
          variant_id: state.variant.id,
          customer_name: form.name,
          whatsapp: form.whatsapp,
          email: form.email || null,
          notes: form.notes || null,
          payment_method: method,
          idempotency_key: idempotencyKey,
          expected_price: reorder ? state.variant.price : undefined,
          customer_target: form.target || null,
          customer_target_zone: form.zone || null
        }
      });
      // Token akses pesanan disimpan di perangkat ini agar halaman pesanan tetap
      // bisa dibuka tanpa login (mis. pelanggan berganti perangkat).
      saveOrderToken(res.order.invoice, res.access_token);
      navigate(`/pesanan/${res.order.invoice}`, { replace: true });
    } catch (err) {
      if (reorder && err.data?.code === 'PRICE_CHANGED') {
        setState((current) => ({ ...current, variant: { ...current.variant, price: err.data.price } }));
      }
      setFormError(err.message);
      setSubmitting(false);
    }
  };

  if (state.loading) {
    return (
      <div className="container">
        <Spinner label="Menyiapkan checkout…" />
      </div>
    );
  }

  if (state.error) {
    return (
      <div className="container" style={{ paddingTop: 24 }}>
        <ErrorState message={state.error} />
        <div style={{ textAlign: 'center' }}>
          <Link to="/produk" className="btn btn-outline btn-sm">
            Kembali ke katalog
          </Link>
        </div>
      </div>
    );
  }

  const { product, variant } = state;
  const isWallet = product?.category?.slug === 'e-wallet';
  const isPulsa = product?.category?.slug === 'pulsa-data' || product?.operator === 'auto';

  // Transaksi wajib memakai akun agar pesanan terhubung ke user_id dan hanya
  // bisa dibuka pemiliknya.
  if (!user) {
    const next = encodeURIComponent(`/checkout/${variant.id}${reorder ? '?ulang=1' : ''}`);
    return (
      <div className="container">
        <div className="page-head">
          <h1>Checkout</h1>
          <p>Transaksi di TopNusa wajib pakai akun. Daftar atau masuk dulu ya.</p>
        </div>
        <div className="card" style={{ padding: 22, maxWidth: 520 }}>
          <Link to={`/masuk?next=${next}`} className="btn btn-block">
            <Icon name="user" size={16} /> Masuk dengan email
          </Link>
          <Link
            to={`/daftar?next=${next}`}
            className="btn btn-outline btn-block mt-12"
          >
            <Icon name="user" size={16} /> Daftar akun baru
          </Link>
          <p className="small muted mt-12" style={{ marginBottom: 0 }}>
            Pesanan hanya bisa dibuka oleh akun yang memesan, jadi riwayat belanjamu aman.
          </p>
        </div>
        <div style={{ height: 34 }} />
      </div>
    );
  }

  return (
    <div className="container">
      <div className="page-head">
        <h1>{reorder ? 'Beli Lagi' : 'Checkout'}</h1>
        <p>
          {reorder
            ? 'Cek harga terbaru di ringkasan dan periksa tujuan pengiriman sebelum membuat invoice baru.'
            : 'Selesaikan data pesanan, lalu bayar sesuai invoice.'}
        </p>
      </div>

      <div className="steps">
        <span className="step done">
          <span className="step-num">
            <Icon name="check" size={12} />
          </span>
          Pilih produk
        </span>
        <span className="step-sep" />
        <span className="step active">
          <span className="step-num">2</span>
          Data & pembayaran
        </span>
        <span className="step-sep" />
        <span className="step">
          <span className="step-num">3</span>
          Invoice
        </span>
      </div>

      <div className="checkout-grid">
        <form className="card checkout-form" onSubmit={onSubmit}>
          {formError && <div className="form-error">{formError}</div>}

          <h3 style={{ fontSize: 15, marginBottom: 12 }}>Data pemesan</h3>
          <Field label="Nama" required hint="Nama untuk dicantumkan pada pesanan.">
            <input
              className="input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Nama lengkap"
              autoComplete="name"
              required
            />
          </Field>
          <Field
            label="Nomor WhatsApp"
            required
            hint="Untuk konfirmasi pembayaran dan bantuan. Detail akun dikirim ke Gmail."
          >
            <input
              className="input"
              value={form.whatsapp}
              onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
              placeholder="081234567890"
              inputMode="tel"
              autoComplete="tel"
              required
            />
          </Field>
          <Field
            label={
              isWallet ? 'Email untuk bukti pesanan' : variant.login_type === 'invite' ? 'Gmail yang mau diundang' : 'Gmail'
            }
            required
            hint={
              isWallet
                ? 'Bukti pesanan dan status pengiriman saldo dikirim ke email ini.'
                : variant.login_type === 'invite'
                  ? 'Admin mengirim undangan ke Gmail ini setelah pembayaran lunas.'
                  : 'Pesanan dan detail akun dikirim ke Gmail ini. Wajib diisi.'
            }
          >
            <input
              className="input"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="nama@gmail.com"
              autoComplete="email"
              required
            />
          </Field>
          {variant.melostore ? (
            <>
              <Field
                label={variant.target_label || 'ID tujuan'}
                required
                hint="Isi persis seperti yang diminta produk ini (ID game, nomor HP, atau email tujuan). Saldo langsung masuk ke ID tersebut."
              >
                <input
                  className="input"
                  value={form.target}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                  placeholder="Contoh: 123456789"
                  required
                />
              </Field>
              {variant.zone_label ? (
                <Field
                  label={variant.zone_label}
                  required
                  hint="Biasanya angka yang ada di belakang nama akun game."
                >
                  <input
                    className="input"
                    value={form.zone}
                    onChange={(e) => setForm({ ...form, zone: e.target.value })}
                    placeholder="Contoh: 1234"
                    required
                  />
                </Field>
              ) : null}
            </>
          ) : null}
          <Field label="Catatan untuk admin (opsional)">
            <textarea
              className="textarea"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Contoh: akun untuk email pribadi, minta aktivasi setelah jam 8 malam…"
              maxLength={500}
            />
          </Field>

          <div className="divider" />
          <h3 style={{ fontSize: 15, marginBottom: 10 }}>Metode pembayaran</h3>
          <div className="stack">
            {(config?.payment_methods || []).map((m) => (
              <label className={`radio-card ${method === m.id ? 'selected' : ''}`} key={m.id}>
                <input
                  type="radio"
                  name="payment"
                  value={m.id}
                  checked={method === m.id}
                  disabled={!m.enabled}
                  onChange={() => setMethod(m.id)}
                />
                <span>
                  <strong>
                    {m.label} {!m.enabled && <span className="small muted">(belum aktif)</span>}
                  </strong>
                  <small>
                    {m.note}
                    {m.id === 'saldo' && walletBalance != null
                      ? ` Saldo kamu: ${rupiah(walletBalance)}.`
                      : ''}
                  </small>
                </span>
              </label>
            ))}
          </div>

          <div className="secure-note">
            <Icon name="shield" size={14} />
            <span>
              Nominal pembayaran dihitung ulang oleh server. Jangan mentransfer nominal selain total
              invoice.
            </span>
          </div>

          <button className="btn btn-block btn-lg mt-16" type="submit" disabled={submitting}>
            {submitting ? <span className="spinner spinner-light" /> : <Icon name="receipt" size={16} />}
            {submitting ? 'Membuat invoice…' : 'Buat Invoice'}
          </button>
        </form>

        <aside className="card summary-card">
          <h3 style={{ fontSize: 14, marginBottom: 12 }}>Ringkasan pembelian</h3>
          <div className="summary-product">
            <BrandTile category={product.category} size={44} />
            <div>
              <strong>{product.name}</strong>
              <small>
                {variant.plan_group} · {variant.name}
              </small>
            </div>
          </div>
          {isWallet || isPulsa ? null : (
            <div className="summary-row">
              <span>Durasi</span>
              <span className="strong">{variant.duration || '—'}</span>
            </div>
          )}
          <div className="summary-row">
            <span>Stok</span>
            {isWallet || isPulsa ? <Badge tone="success">Selalu tersedia</Badge> : <StockBadge status={variant.stock_status} />}
          </div>
          <div className="summary-row">
            <span>{isWallet || isPulsa ? 'Pengiriman' : 'Cara kirim'}</span>
            <span className="strong">
              {isWallet ? 'Isi saldo otomatis' : isPulsa ? 'Isi pulsa otomatis' : loginLabel(variant.login_type)}
            </span>
          </div>
          <div className="summary-row">
            <span>Jumlah</span>
            <span className="strong">{isWallet || isPulsa ? '1 transaksi' : '1 akun'}</span>
          </div>
          <div className="summary-row">
            <span>Metode</span>
            <span className="strong">
              {config?.payment_methods.find((m) => m.id === method)?.label || '—'}
            </span>
          </div>
          <div className="summary-row total">
            <span>Total bayar</span>
            <span>{rupiah(variant.price)}</span>
          </div>
          <div className="secure-note">
            <Icon name="clock" size={13} />
            <span>Invoice berlaku sampai pembayaran diverifikasi admin.</span>
          </div>
          <div className="mt-12">
            <Badge tone="muted">Harga jual pelanggan</Badge>
          </div>
        </aside>
      </div>
      <div style={{ height: 34 }} />
    </div>
  );
}
