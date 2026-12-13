import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, detectOperator, LOGIN_HINT, loginLabel, rupiah } from '../lib/api.js';
import { Icon, ProductLogo } from '../components/Icons.jsx';
import { Badge, ErrorState, Spinner, StockBadge } from '../components/ui.jsx';

const operatorLogos = import.meta.glob('../assets/operator-logos/*.webp', { eager: true, import: 'default' });

export default function ProductDetail() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [product, setProduct] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setProduct(null);
    setError(null);
    api(`/api/products/${slug}`)
      .then(setProduct)
      .catch((e) => setError(e.status === 404 ? 'Produk tidak ditemukan atau sudah tidak aktif.' : e.message));
  }, [slug]);

  const preselected = Number(params.get('variant'));
  const firstAvailable = useMemo(
    () => product?.variants.find((v) => v.stock > 0) || product?.variants[0],
    [product]
  );
  const [selectedId, setSelectedId] = useState(null);
  const [checkTarget, setCheckTarget] = useState('');
  const [checkZone, setCheckZone] = useState('');
  const [checkAccount, setCheckAccount] = useState(null);
  const [checkError, setCheckError] = useState(null);
  const [checking, setChecking] = useState(false);
  const [phone, setPhone] = useState('');

  const runCheck = async () => {
    setCheckError(null);
    setCheckAccount(null);
    if (checkTarget.trim().length < 3) return setCheckError('Isi ID akun minimal 3 karakter.');
    setChecking(true);
    try {
      const res = await api('/api/melostore/check-nickname', {
        method: 'POST',
        body: {
          game_code: product.game_code,
          customer_target: checkTarget.trim(),
          customer_target_zone: checkZone.trim() || null
        }
      });
      setCheckAccount(res.account);
    } catch (err) {
      setCheckError(err.message);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!product) return;
    const fromQuery = product.variants.find((v) => v.id === preselected);
    setSelectedId(fromQuery?.id ?? firstAvailable?.id ?? null);
  }, [product, preselected, firstAvailable]);

  if (error) {
    return (
      <div className="container" style={{ paddingTop: 24 }}>
        <ErrorState message={error} />
        <div style={{ textAlign: 'center' }}>
          <Link to="/produk" className="btn btn-outline btn-sm">
            Kembali ke katalog
          </Link>
        </div>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="container">
        <Spinner label="Memuat detail produk…" />
      </div>
    );
  }

  const selected = product.variants.find((v) => v.id === selectedId) || firstAvailable;
  const isPulsa = product.category.slug === 'pulsa-data' || product.operator === 'auto';
  const groups = [];
  for (const v of product.variants) {
    const key = v.plan_group || 'Paket';
    let group = groups.find((g) => g.name === key);
    if (!group) {
      group = {
        name: key,
        logo: isPulsa ? operatorLogos[`../assets/operator-logos/${key.toLowerCase()}.webp`] : undefined,
        variants: []
      };
      groups.push(group);
    }
    group.variants.push(v);
  }

  const isWallet = product.category.slug === 'e-wallet';
  const soldOut = !selected || (!isWallet && !isPulsa && selected.stock <= 0);

  const detectedOperator = isPulsa && product.operator === 'auto' ? detectOperator(phone) : null;
  const visibleGroups =
    isPulsa && product.operator === 'auto' && detectedOperator
      ? groups.filter((g) => g.name.toLowerCase() === detectedOperator.name.toLowerCase())
      : groups;
  const displayGroups = visibleGroups.length ? visibleGroups : groups;

  return (
    <div className="container">
      <div className="page-head">
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <Link to="/">Home</Link>
          <span>/</span>
          <Link to="/produk">Semua Produk</Link>
          <span>/</span>
          <Link to={`/produk?kategori=${product.category.slug}`}>{product.category.name}</Link>
          <span>/</span>
          <span>{product.name}</span>
        </nav>
      </div>

      <div className="detail-grid">
        <div className="card detail-main">
          <div className="detail-head">
            <ProductLogo product={product} size={62} radius={18} />
            <div>
              <div className="pc-cat">{product.category.name}</div>
              <h1>{product.name}</h1>
              <div className="row mt-8">
                {product.is_popular && <Badge tone="info">Populer</Badge>}
                <Badge tone="muted">
                  {product.category.slug === 'e-wallet' || product.category.slug === 'pulsa-data'
                    ? `${product.variants.length} pilihan nominal`
                    : `${product.variants.length} paket tersedia`}
                </Badge>
              </div>
            </div>
          </div>

          {product.region_note ? (
            <div className="info-box mt-12" style={{ borderColor: '#f59e0b' }}>
              <strong>Perhatian</strong>
              <p className="small" style={{ marginBottom: 0 }}>
                {product.region_note}
              </p>
            </div>
          ) : null}

          <p className="detail-desc">{product.description}</p>

          {product.highlights?.length > 0 && (
            <ul className="highlight-list">
              {product.highlights.map((h) => (
                <li key={h}>
                  <Icon name="check" size={15} /> {h}
                </li>
              ))}
            </ul>
          )}

          {product.operator ? (
            <div className="info-box mt-16">
              <h4>Cek operator nomor</h4>
              <p className="small muted" style={{ marginBottom: 8 }}>
                Masukkan nomor HP tujuan, operatornya dideteksi otomatis dari prefix nomornya.
              </p>
              <input
                className="input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="08xxxxxxxxxx"
                inputMode="tel"
                style={{ maxWidth: 220 }}
              />
              {phone.replace(/[^0-9]/g, '').length >= 4 ? (
                (() => {
                  const detected = detectOperator(phone);
                  if (!detected)
                    return (
                      <div className="small mt-8" style={{ color: '#b42318' }}>
                        Nomor belum dikenali. Pastikan awalan nomor benar (contoh: 0812…).
                      </div>
                    );
                  const expected = String(product.operator).toLowerCase();
                  const compatible =
                    expected === 'auto' ||
                    detected.slug === expected ||
                    (expected === 'by.u' && detected.slug === 'telkomsel');
                  return (
                    <div className="small mt-8" style={{ color: compatible ? '#0f7b3f' : '#b42318' }}>
                      Terdeteksi: <strong>{detected.name}</strong>{' '}
                      {compatible
                        ? expected === 'auto'
                          ? '— cocok, pilih nominal di bawah.'
                          : `— cocok dengan produk ${product.operator}.`
                        : `— produk ini untuk ${product.operator}. Ganti produk atau periksa kembali nomornya.`}
                    </div>
                  );
                })()
              ) : null}
            </div>
          ) : null}

          {product.game_code ? (
            <div className="info-box mt-16">
              <h4>Cek nama akun</h4>
              <p className="small muted" style={{ marginBottom: 8 }}>
                Opsional. Masukkan ID akun game kamu untuk memastikan tujuan top up sudah benar.
              </p>
              <div className="row">
                <input
                  className="input"
                  value={checkTarget}
                  onChange={(e) => setCheckTarget(e.target.value)}
                  placeholder="ID akun / User ID"
                  style={{ maxWidth: 200 }}
                />
                {product.zone_required ? (
                  <input
                    className="input"
                    value={checkZone}
                    onChange={(e) => setCheckZone(e.target.value)}
                    placeholder="Zone / Server ID"
                    style={{ maxWidth: 160 }}
                  />
                ) : null}
                <button className="btn btn-sm" type="button" onClick={runCheck} disabled={checking}>
                  {checking ? 'Mengecek…' : 'Cek ID'}
                </button>
              </div>
              {checkError && <div className="form-error mt-8">{checkError}</div>}
              {checkAccount?.username ? (
                <div className="small mt-8">
                  Nama akun: <strong>{checkAccount.username}</strong>
                  {checkAccount.region ? ` · ${checkAccount.region}` : ''}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="divider" />

          <h3 style={{ fontSize: 15, marginBottom: 4 }}>Pilih paket</h3>
          <p className="small muted">Setiap paket punya durasi dan harga sendiri.</p>

          {displayGroups.map((group) => (
            <div className="variant-group" key={group.name}>
              <h4 className={group.logo ? 'variant-provider-heading' : undefined}>
                {group.logo && <img src={group.logo} alt="" width={46} height={26} loading="lazy" />}
                {group.name}
              </h4>
              {group.variants.map((v) => {
                const disabled = v.stock <= 0;
                return (
                  <div
                    key={v.id}
                    role="radio"
                    aria-checked={selected?.id === v.id}
                    tabIndex={disabled ? -1 : 0}
                    className={`variant-row ${selected?.id === v.id ? 'selected' : ''} ${
                      disabled ? 'disabled' : ''
                    }`}
                    onClick={() => !disabled && setSelectedId(v.id)}
                    onKeyDown={(e) => {
                      if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        setSelectedId(v.id);
                      }
                    }}
                  >
                    <span className="variant-radio" aria-hidden="true" />
                    <span className="v-meta">
                      <strong>{v.name}</strong>
                      <small>
                        {isWallet
                          ? 'Stok selalu tersedia · Saldo dikirim otomatis'
                          : isPulsa
                            ? 'Stok selalu tersedia · Pulsa dikirim otomatis'
                            : `${v.duration || 'Durasi sesuai paket'} · ${
                                v.stock > 0 ? `Sisa ${v.stock}` : 'Stok habis'
                              } · ${loginLabel(v.login_type)}`}
                      </small>
                    </span>
                    <StockBadge status={v.stock_status} />
                    <span className="variant-price">{rupiah(v.price)}</span>
                  </div>
                );
              })}
            </div>
          ))}

          <div className="info-box mt-16">
            <h4>Ketentuan pembelian</h4>
            <ol>
              {isPulsa ? (
                <>
                  <li>Isi nomor HP tujuan dengan benar — pulsa langsung dikirim ke nomor itu.</li>
                  <li>Operator dideteksi otomatis dari prefix nomor, pilih nominal operator yang cocok.</li>
                  <li>Tidak perlu email, password, atau link apa pun.</li>
                  <li>Stok selalu tersedia, pembelian tidak dibatasi.</li>
                  <li>Simpan nomor invoice untuk mengecek status pesanan.</li>
                </>
              ) : isWallet ? (
                <>
                  <li>Isi nomor HP e-wallet tujuan dengan benar — saldo langsung dikirim ke nomor itu.</li>
                  <li>Tidak perlu email, password, atau link apa pun.</li>
                  <li>Stok selalu tersedia, pembelian tidak dibatasi.</li>
                  <li>Harga yang tampil adalah harga jual final untuk pelanggan.</li>
                  <li>Simpan nomor invoice untuk mengecek status pesanan.</li>
                </>
              ) : (
                <>
                  <li>Pastikan Gmail aktif — detail produk dikirim ke pesananmu dan ke Gmail kamu.</li>
                  <li>Harga yang tampil adalah harga jual final untuk pelanggan.</li>
                  <li>Pembayaran diverifikasi admin manual, maksimal 1×24 jam.</li>
                  <li>Paket sharing menggunakan sistem berbagi akun; jangan ubah data akun.</li>
                  <li>Simpan nomor invoice untuk mengecek status pesanan.</li>
                </>
              )}
            </ol>
          </div>
        </div>

        <aside className="card buy-box">
          <div className="pc-price-label">Harga paket terpilih</div>
          <div className="price-now">{rupiah(selected?.price)}</div>
          <div className="row mt-8">
            {selected && <Badge tone="info">{selected.duration}</Badge>}
            {selected && <StockBadge status={selected.stock_status} />}
          </div>

          <div className="divider" />
          <div className="summary-row">
            <span>Produk</span>
            <span className="strong">{product.name}</span>
          </div>
          <div className="summary-row">
            <span>Paket</span>
            <span className="strong">{selected?.plan_group}</span>
          </div>
          {isWallet || isPulsa ? null : (
            <div className="summary-row">
              <span>Durasi</span>
              <span className="strong">{selected?.duration || '—'}</span>
            </div>
          )}
          <div className="summary-row">
            <span>{isWallet ? 'Pengiriman' : isPulsa ? 'Pengiriman' : 'Cara kirim'}</span>
            <span className="strong">
              {isWallet ? 'Isi saldo otomatis' : isPulsa ? 'Isi pulsa otomatis' : loginLabel(selected?.login_type)}
            </span>
          </div>
          <div className="summary-row">
            <span>Jumlah</span>
            <span className="strong">{isWallet || isPulsa ? '1 transaksi' : '1 akun'}</span>
          </div>
          <div className="summary-row total">
            <span>Total</span>
            <span>{rupiah(selected?.price)}</span>
          </div>

          <button
            type="button"
            className="btn btn-block btn-lg mt-12"
            disabled={soldOut}
            onClick={() => navigate(`/checkout/${selected.id}`)}
          >
            <Icon name="cart" size={16} />
            {soldOut ? 'Stok habis' : 'Beli Sekarang'}
          </button>
          <div className="secure-note">
            <Icon name="shield" size={13} />
            <span>
              {isWallet
                ? 'SALDO MU AKAN DIKIRIM SETELAH PEMBAYARAN LUNAS'
                : isPulsa
                  ? 'PULSA AKAN DIKIRIM SETELAH PEMBAYARAN LUNAS'
                  : LOGIN_HINT[selected?.login_type] || LOGIN_HINT.email}
            </span>
          </div>
        </aside>
      </div>
      <div style={{ height: 34 }} />
    </div>
  );
}
