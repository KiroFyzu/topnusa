import { useEffect, useMemo, useState } from 'react';
import { api, loginLabel, LOGIN_HINT, rupiah } from '../../lib/api.js';
import { Icon, ProductLogo } from '../../components/Icons.jsx';
import { Badge, ErrorState, Field, Modal, Spinner, Toast } from '../../components/ui.jsx';

const EMPTY_PRODUCT = {
  name: '',
  category_id: '',
  description: '',
  highlights: '',
  logo_url: '',
  logo_data: '',
  is_popular: false,
  is_active: true
};

function readImageFile(file, maxBytes) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve('');
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) return reject(new Error('Logo harus PNG, JPG, atau WebP.'));
    if (file.size > maxBytes) return reject(new Error('Ukuran logo maksimal 1 MB.'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.readAsDataURL(file);
  });
}

function emptyVariant(productId) {
  return {
    product_id: productId,
    name: '',
    plan_group: '',
    duration: '',
    cost_price: '',
    stock: 10,
    login_type: 'email',
    is_active: true,
    pricing_mode: 'auto',
    manual_price: '',
    margin_override: ''
  };
}

export default function AdminProducts() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [filterCat, setFilterCat] = useState('all');
  const [q, setQ] = useState('');

  const [productModal, setProductModal] = useState(null); // {mode, product}
  const [variantModal, setVariantModal] = useState(null); // {mode, variant, productName}
  const [catModal, setCatModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);

  // Stok akun: satu baris = satu akun (email + password) yang siap dikirim.
  const [stockModal, setStockModal] = useState(null); // {variant, productName}
  const [stockItems, setStockItems] = useState(null);
  const [stockForm, setStockForm] = useState({ email: '', password: '', link: '', note: '' });
  const [stockSaving, setStockSaving] = useState(false);
  const [stockError, setStockError] = useState(null);

  const load = () => {
    api('/api/admin/catalog')
      .then(setData)
      .catch((e) => setError(e.message));
  };
  useEffect(load, []);

  const visible = useMemo(() => {
    if (!data) return [];
    let list = data.products;
    if (filterCat !== 'all') list = list.filter((p) => p.category_slug === filterCat);
    if (q.trim()) {
      const n = q.toLowerCase();
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(n) ||
          p.variants.some((v) => v.name.toLowerCase().includes(n))
      );
    }
    return list;
  }, [data, filterCat, q]);

  const saveProduct = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    const body = {
      name: productModal.form.name,
      category_id: Number(productModal.form.category_id),
      description: productModal.form.description,
      highlights: productModal.form.highlights
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      logo_url: productModal.form.logo_data ? '' : productModal.form.logo_url,
      is_popular: productModal.form.is_popular,
      is_active: productModal.form.is_active
    };
    try {
      let productId = productModal.product?.id;
      if (productModal.mode === 'create') {
        const res = await api('/api/admin/products', { method: 'POST', body });
        productId = res.id;
        setToast('Produk berhasil ditambahkan.');
      } else {
        await api(`/api/admin/products/${productId}`, { method: 'PATCH', body });
        setToast('Produk diperbarui.');
      }
      if (productModal.form.logo_data) {
        await api(`/api/admin/products/${productId}/logo`, {
          method: 'POST',
          body: { logo_url: productModal.form.logo_data }
        });
      }
      setProductModal(null);
      load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const saveVariant = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    const f = variantModal.form;
    const body = {
      name: f.name,
      plan_group: f.plan_group,
      duration: f.duration,
      cost_price: f.cost_price === '' ? null : Number(f.cost_price),
      stock: Number(f.stock),
      login_type: f.login_type || 'email',
      is_active: f.is_active,
      pricing_mode: f.pricing_mode,
      manual_price: f.pricing_mode === 'manual' ? Number(f.manual_price) : null,
      margin_override: f.pricing_mode === 'override' ? Number(f.margin_override) : null,
      cost_min: f.cost_min != null && f.cost_min !== '' ? Number(f.cost_min) : undefined,
      cost_max: f.cost_max != null && f.cost_max !== '' ? Number(f.cost_max) : undefined
    };
    try {
      if (variantModal.mode === 'create') {
        await api(`/api/admin/products/${f.product_id}/variants`, {
          method: 'POST',
          body: {
            name: f.name,
            plan_group: f.plan_group,
            duration: f.duration,
            cost_price: body.cost_price,
            stock: body.stock,
            login_type: body.login_type
          }
        });
        setToast('Paket baru ditambahkan.');
      } else {
        await api(`/api/admin/variants/${variantModal.variant.id}`, { method: 'PATCH', body });
        setToast('Paket, harga, dan stok diperbarui.');
      }
      setVariantModal(null);
      load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const toggleProduct = async (p, field) => {
    try {
      await api(`/api/admin/products/${p.id}`, { method: 'PATCH', body: { [field]: !p[field] } });
      load();
    } catch (err) {
      setToast({ message: err.message, tone: 'error' });
    }
  };

  const removeProduct = async (p) => {
    if (!window.confirm(`Hapus produk "${p.name}"? Produk dengan riwayat transaksi akan dinonaktifkan.`)) return;
    try {
      const res = await api(`/api/admin/products/${p.id}`, { method: 'DELETE' });
      setToast(res.message || 'Produk dihapus.');
      load();
    } catch (err) {
      setToast({ message: err.message, tone: 'error' });
    }
  };

  const toggleVariant = async (v) => {
    try {
      await api(`/api/admin/variants/${v.id}`, { method: 'PATCH', body: { is_active: !v.is_active } });
      load();
    } catch (err) {
      setToast({ message: err.message, tone: 'error' });
    }
  };

  const removeVariant = async (v) => {
    if (!window.confirm(`Hapus paket "${v.name}"?`)) return;
    try {
      const res = await api(`/api/admin/variants/${v.id}`, { method: 'DELETE' });
      setToast(res.message || 'Paket dihapus.');
      load();
    } catch (err) {
      setToast({ message: err.message, tone: 'error' });
    }
  };

  const openStock = async (v, productName) => {
    setStockError(null);
    setStockItems(null);
    setStockForm({ email: '', password: '', link: '', note: '' });
    setStockModal({ variant: v, productName });
    try {
      const res = await api(`/api/admin/stock-items?variant_id=${v.id}`);
      setStockItems(res.items);
    } catch (err) {
      setStockError(err.message);
    }
  };

  const refreshStock = async (variantId) => {
    try {
      const res = await api(`/api/admin/stock-items?variant_id=${variantId}`);
      setStockItems(res.items);
    } catch (err) {
      setStockError(err.message);
    }
  };

  const addStockItem = async (e) => {
    e.preventDefault();
    setStockSaving(true);
    setStockError(null);
    try {
      await api('/api/admin/stock-items', {
        method: 'POST',
        body: { variant_id: stockModal.variant.id, ...stockForm }
      });
      setStockForm({ email: '', password: '', link: '', note: '' });
      await refreshStock(stockModal.variant.id);
      load();
      setToast(
        loginType === 'invite'
          ? 'Slot undangan ditambahkan. Saat lunas, pesanan masuk daftar tunggu admin.'
          : 'Stok akun ditambahkan. Pesanan yang lunas akan menerima akun ini otomatis.'
      );
    } catch (err) {
      setStockError(err.message);
    } finally {
      setStockSaving(false);
    }
  };

  const removeStockItem = async (item) => {
    if (!window.confirm(`Hapus stok ${item.email || item.link || '(slot undangan)'}?`)) return;
    setStockError(null);
    try {
      await api(`/api/admin/stock-items/${item.id}`, { method: 'DELETE' });
      await refreshStock(stockModal.variant.id);
      load();
    } catch (err) {
      setStockError(err.message);
    }
  };

  const decreaseStock = async (v) => {
    if (v.stock <= 0) return;
    if (!window.confirm(`Kurangi stok ${v.name} menjadi ${v.stock - 1}? Akun tersedia terakhir ikut dihapus.`)) return;
    try {
      await api(`/api/admin/variants/${v.id}/stock`, { method: 'POST', body: { delta: -1 } });
      load();
      if (stockModal?.variant.id === v.id) refreshStock(v.id);
    } catch (err) {
      setToast({ message: err.message, tone: 'error' });
    }
  };

  // Ubah cara kirim akun untuk paket ini (Gmail / link / undangan).
  const setLoginType = async (type) => {
    setStockError(null);
    try {
      await api(`/api/admin/variants/${stockModal.variant.id}`, { method: 'PATCH', body: { login_type: type } });
      setStockModal({ ...stockModal, variant: { ...stockModal.variant, login_type: type } });
      setStockForm({ email: '', password: '', link: '', note: '' });
      load();
    } catch (err) {
      setStockError(err.message);
    }
  };

  const addCategory = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    const fd = new FormData(e.target);
    try {
      await api('/api/admin/categories', {
        method: 'POST',
        body: { name: fd.get('name'), tagline: fd.get('tagline'), color: fd.get('color') }
      });
      setCatModal(false);
      setToast('Kategori ditambahkan.');
      load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner label="Memuat katalog admin…" />;

  const loginType = stockModal?.variant?.login_type || 'email';

  return (
    <>
      <Toast message={toast} onClose={() => setToast(null)} tone={toast?.tone} />

      <div className="panel">
        <div className="panel-head">
          <div>
            <h3>Katalog & harga</h3>
            <p>
              {data.products.length} produk ·{' '}
              {data.products.reduce((s, p) => s + p.variants.length, 0)} paket. Harga jual dihitung
              otomatis dari harga modal + margin.
            </p>
          </div>
          <div className="row">
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setCatModal(true)}>
              + Kategori
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setFormError(null);
                setProductModal({
                  mode: 'create',
                  form: { ...EMPTY_PRODUCT, category_id: data.categories[0]?.id || '' }
                });
              }}
            >
              + Produk
            </button>
          </div>
        </div>

        <div className="toolbar-row" style={{ marginBottom: 14 }}>
          <select className="select" value={filterCat} onChange={(e) => setFilterCat(e.target.value)}>
            <option value="all">Semua kategori</option>
            {data.categories.map((c) => (
              <option value={c.slug} key={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
          <div className="search-box" style={{ flex: 1, minWidth: 200 }}>
            <Icon name="search" size={16} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari produk atau paket…" />
          </div>
        </div>

        <div className="stack">
          {visible.map((p) => (
            <div key={p.id} style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14 }}>
              <div className="spread" style={{ marginBottom: 10 }}>
                <div>
                  <div className="row">
                    <ProductLogo product={p} size={30} radius={9} />
                    <strong>{p.name}</strong>
                    <span className="badge badge-muted">{p.category_name}</span>
                    {p.is_popular ? <Badge tone="info">Populer</Badge> : null}
                    <Badge tone={p.is_active ? 'success' : 'muted'}>
                      {p.is_active ? 'Aktif' : 'Nonaktif'}
                    </Badge>
                  </div>
                  <div className="small muted">
                    {p.slug} · {p.variants.length} paket
                  </div>
                </div>
                <div className="row">
                  <button className="btn btn-ghost btn-sm" type="button" onClick={() => toggleProduct(p, 'is_active')}>
                    {p.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                  </button>
                  <button className="btn btn-ghost btn-sm" type="button" onClick={() => toggleProduct(p, 'is_popular')}>
                    {p.is_popular ? 'Hapus populer' : 'Tandai populer'}
                  </button>
                  <button
                    className="btn btn-outline btn-sm"
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setProductModal({
                        mode: 'edit',
                        product: p,
                        form: {
                          name: p.name,
                          category_id: p.category_id,
                          description: p.description || '',
                          highlights: (p.highlights || []).join('\n'),
                          logo_url: p.logo_url || '',
                          logo_data: '',
                          is_popular: Boolean(p.is_popular),
                          is_active: Boolean(p.is_active)
                        }
                      });
                    }}
                  >
                    <Icon name="edit" size={14} /> Edit
                  </button>
                  <button className="btn btn-danger btn-sm" type="button" onClick={() => removeProduct(p)}>
                    Hapus
                  </button>
                </div>
              </div>

              <div className="table-wrap">
                <table className="variant-table">
                  <thead>
                    <tr>
                      <th>Paket</th>
                      <th>Durasi</th>
                      <th className="td-right">Modal</th>
                      <th className="td-right">Margin</th>
                      <th className="td-right">Harga jual</th>
                      <th>Mode</th>
                      <th className="td-right">Stok</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {p.variants.map((v) => (
                      <tr key={v.id}>
                        <td>
                          <div className="td-strong">{v.name}</div>
                          <div className="td-muted">{v.plan_group}</div>
                        </td>
                        <td className="td-muted">{v.duration || '—'}</td>
                        <td className="td-right">
                          {rupiah(v.cost_price)}
                          {v.cost_max && v.cost_max !== v.cost_price && (
                            <div className="td-muted" style={{ color: 'var(--amber)' }}>
                              rentang s.d. {rupiah(v.cost_max)}
                            </div>
                          )}
                        </td>
                        <td className="td-right">{rupiah(v.margin)}</td>
                        <td className="td-right td-strong">{rupiah(v.price)}</td>
                        <td>
                          <Badge tone={v.price_mode === 'auto' ? 'info' : v.price_mode === 'manual' ? 'warn' : 'success'}>
                            {v.price_mode === 'auto'
                              ? 'Harga otomatis'
                              : v.price_mode === 'manual'
                              ? 'Harga manual'
                              : 'Margin khusus'}
                          </Badge>
                          <div className="td-muted" style={{ marginTop: 3 }}>
                            {loginLabel(v.login_type)}
                          </div>
                        </td>
                        <td className="td-right">
                          <div className="stock-stepper">
                            <button
                              type="button"
                              className="stock-btn"
                              title="Kurangi stok"
                              onClick={() => decreaseStock(v)}
                              disabled={v.stock <= 0}
                            >
                              −
                            </button>
                            <span className={`stock-num ${v.stock <= 3 ? 'text-red' : ''}`}>{v.stock}</span>
                            <button
                              type="button"
                              className="stock-btn"
                              title="Tambah akun stok"
                              onClick={() => openStock(v, p.name)}
                            >
                              +
                            </button>
                          </div>
                          <div className="td-muted" style={{ marginTop: 2 }}>
                            {v.stock_available || 0} akun siap kirim
                          </div>
                        </td>
                        <td>
                          <Badge tone={v.is_active ? 'success' : 'muted'}>
                            {v.is_active ? 'Aktif' : 'Nonaktif'}
                          </Badge>
                        </td>
                        <td>
                          <div className="row" style={{ flexWrap: 'nowrap' }}>
                            <button
                              className="btn btn-outline btn-sm"
                              type="button"
                              onClick={() => {
                                setFormError(null);
                                setVariantModal({
                                  mode: 'edit',
                                  variant: v,
                                  form: {
                                    product_id: p.id,
                                    name: v.name,
                                    plan_group: v.plan_group || '',
                                    duration: v.duration || '',
                                    login_type: v.login_type || 'email',
                                    cost_price: v.cost_price ?? '',
                                    cost_min: v.cost_min ?? '',
                                    cost_max: v.cost_max ?? '',
                                    stock: v.stock,
                                    is_active: Boolean(v.is_active),
                                    pricing_mode: v.manual_price != null ? 'manual' : v.margin_override != null ? 'override' : 'auto',
                                    manual_price: v.manual_price ?? '',
                                    margin_override: v.margin_override ?? ''
                                  }
                                });
                              }}
                            >
                              Atur
                            </button>
                            <button className="btn btn-ghost btn-sm" type="button" onClick={() => toggleVariant(v)}>
                              {v.is_active ? 'Off' : 'On'}
                            </button>
                            <button className="btn btn-ghost btn-sm text-red" type="button" onClick={() => removeVariant(v)}>
                              Hapus
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <button
                type="button"
                className="btn btn-soft btn-sm mt-12"
                onClick={() => {
                  setFormError(null);
                  setVariantModal({ mode: 'create', form: emptyVariant(p.id), productName: p.name });
                }}
              >
                + Tambah paket
              </button>
            </div>
          ))}
          {visible.length === 0 && <p className="small muted">Tidak ada produk yang cocok.</p>}
        </div>
      </div>

      <Modal
        open={Boolean(productModal)}
        title={productModal?.mode === 'create' ? 'Tambah produk' : 'Edit produk'}
        onClose={() => setProductModal(null)}
        footer={
          <>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setProductModal(null)}>
              Batal
            </button>
            <button className="btn btn-sm" type="submit" form="product-form" disabled={saving}>
              {saving ? 'Menyimpan…' : 'Simpan'}
            </button>
          </>
        }
      >
        {productModal && (
          <form id="product-form" onSubmit={saveProduct}>
            {formError && <div className="form-error">{formError}</div>}
            <Field label="Nama produk" required>
              <input
                className="input"
                value={productModal.form.name}
                onChange={(e) => setProductModal({ ...productModal, form: { ...productModal.form, name: e.target.value } })}
                required
              />
            </Field>
            <Field label="Logo produk" hint="Unggah logo (PNG/JPG/WebP maks 1 MB) atau tempel URL gambar. Kosongkan untuk memakai ikon kategori.">
              <div className="row" style={{ alignItems: 'center', gap: 10 }}>
                {productModal.form.logo_data || productModal.form.logo_url ? (
                  <img
                    className="product-logo"
                    src={productModal.form.logo_data || productModal.form.logo_url}
                    alt="Pratinjau logo"
                    style={{ width: 46, height: 46, borderRadius: 12 }}
                  />
                ) : null}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="small"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const dataUrl = await readImageFile(file, 1024 * 1024);
                      setProductModal({
                        ...productModal,
                        form: { ...productModal.form, logo_data: dataUrl, logo_url: '' }
                      });
                    } catch (err) {
                      setFormError(err.message);
                    }
                  }}
                />
              </div>
              <input
                className="input mt-8"
                value={productModal.form.logo_url}
                placeholder="https://contoh.com/logo.png"
                onChange={(e) =>
                  setProductModal({
                    ...productModal,
                    form: { ...productModal.form, logo_url: e.target.value, logo_data: '' }
                  })
                }
              />
              {(productModal.form.logo_data || productModal.form.logo_url) && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm mt-8"
                  onClick={() =>
                    setProductModal({ ...productModal, form: { ...productModal.form, logo_url: '', logo_data: '' } })
                  }
                >
                  Hapus logo
                </button>
              )}
            </Field>
            <Field label="Kategori" required>
              <select
                value={productModal.form.category_id}
                onChange={(e) =>
                  setProductModal({ ...productModal, form: { ...productModal.form, category_id: e.target.value } })
                }
                required
              >
                {data.categories.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Deskripsi">
              <textarea
                className="textarea"
                value={productModal.form.description}
                onChange={(e) =>
                  setProductModal({ ...productModal, form: { ...productModal.form, description: e.target.value } })
                }
              />
            </Field>
            <Field label="Keunggulan" hint="Satu poin per baris.">
              <textarea
                className="textarea"
                value={productModal.form.highlights}
                onChange={(e) =>
                  setProductModal({ ...productModal, form: { ...productModal.form, highlights: e.target.value } })
                }
              />
            </Field>
            <div className="row">
              <label className="row small">
                <input
                  type="checkbox"
                  checked={productModal.form.is_popular}
                  onChange={(e) =>
                    setProductModal({ ...productModal, form: { ...productModal.form, is_popular: e.target.checked } })
                  }
                />
                Tandai populer
              </label>
              <label className="row small">
                <input
                  type="checkbox"
                  checked={productModal.form.is_active}
                  onChange={(e) =>
                    setProductModal({ ...productModal, form: { ...productModal.form, is_active: e.target.checked } })
                  }
                />
                Aktif di katalog
              </label>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={Boolean(variantModal)}
        title={variantModal?.mode === 'create' ? `Tambah paket — ${variantModal?.productName}` : 'Atur paket, harga & stok'}
        onClose={() => setVariantModal(null)}
        wide
        footer={
          <>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setVariantModal(null)}>
              Batal
            </button>
            <button className="btn btn-sm" type="submit" form="variant-form" disabled={saving}>
              {saving ? 'Menyimpan…' : 'Simpan'}
            </button>
          </>
        }
      >
        {variantModal && (
          <form id="variant-form" onSubmit={saveVariant}>
            {formError && <div className="form-error">{formError}</div>}
            <div className="inline-form">
              <Field label="Nama paket" required>
                <input
                  className="input"
                  value={variantModal.form.name}
                  onChange={(e) => setVariantModal({ ...variantModal, form: { ...variantModal.form, name: e.target.value } })}
                  required
                />
              </Field>
              <Field label="Grup paket" hint="Contoh: Sharing, Private, Paket 1 Bulan.">
                <input
                  className="input"
                  value={variantModal.form.plan_group}
                  onChange={(e) =>
                    setVariantModal({ ...variantModal, form: { ...variantModal.form, plan_group: e.target.value } })
                  }
                />
              </Field>
              <Field label="Durasi">
                <input
                  className="input"
                  placeholder="1 Bulan / 7 Hari / Lifetime"
                  value={variantModal.form.duration}
                  onChange={(e) =>
                    setVariantModal({ ...variantModal, form: { ...variantModal.form, duration: e.target.value } })
                  }
                />
              </Field>
              <Field label="Harga modal (Rp)" required hint="Harga dari supplier. Tidak ditampilkan ke pelanggan.">
                <input
                  className="input"
                  type="number"
                  min="0"
                  value={variantModal.form.cost_price}
                  onChange={(e) =>
                    setVariantModal({ ...variantModal, form: { ...variantModal.form, cost_price: e.target.value } })
                  }
                  required
                />
              </Field>
              <Field label="Modal minimum (opsional)" hint="Untuk paket dengan rentang modal.">
                <input
                  className="input"
                  type="number"
                  min="0"
                  value={variantModal.form.cost_min}
                  onChange={(e) =>
                    setVariantModal({ ...variantModal, form: { ...variantModal.form, cost_min: e.target.value } })
                  }
                />
              </Field>
              <Field label="Modal maksimum (opsional)">
                <input
                  className="input"
                  type="number"
                  min="0"
                  value={variantModal.form.cost_max}
                  onChange={(e) =>
                    setVariantModal({ ...variantModal, form: { ...variantModal.form, cost_max: e.target.value } })
                  }
                />
              </Field>
              <Field label="Stok">
                <input
                  className="input"
                  type="number"
                  min="0"
                  value={variantModal.form.stock}
                  onChange={(e) =>
                    setVariantModal({ ...variantModal, form: { ...variantModal.form, stock: e.target.value } })
                  }
                />
              </Field>
              <Field label="Cara kirim akun">
                <select
                  value={variantModal.form.login_type || 'email'}
                  onChange={(e) =>
                    setVariantModal({
                      ...variantModal,
                      form: { ...variantModal.form, login_type: e.target.value }
                    })
                  }
                >
                  <option value="email">Via Gmail (email + password)</option>
                  <option value="link">Via link (link akses)</option>
                  <option value="invite">Via undangan (admin kirim lewat chat)</option>
                </select>
              </Field>
              <Field label="Status">
                <select
                  value={variantModal.form.is_active ? '1' : '0'}
                  onChange={(e) =>
                    setVariantModal({
                      ...variantModal,
                      form: { ...variantModal.form, is_active: e.target.value === '1' }
                    })
                  }
                >
                  <option value="1">Aktif</option>
                  <option value="0">Nonaktif</option>
                </select>
              </Field>

              <div className="full">
                <div className="divider" />
                <Field label="Metode harga jual">
                  <select
                    value={variantModal.form.pricing_mode}
                    onChange={(e) =>
                      setVariantModal({ ...variantModal, form: { ...variantModal.form, pricing_mode: e.target.value } })
                    }
                  >
                    <option value="auto">Otomatis (modal + margin aturan)</option>
                    <option value="override">Margin khusus untuk paket ini</option>
                    <option value="manual">Harga jual manual</option>
                  </select>
                </Field>
              </div>

              {variantModal.form.pricing_mode === 'override' && (
                <Field label="Margin khusus (Rp)">
                  <input
                    className="input"
                    type="number"
                    min="0"
                    value={variantModal.form.margin_override}
                    onChange={(e) =>
                      setVariantModal({
                        ...variantModal,
                        form: { ...variantModal.form, margin_override: e.target.value }
                      })
                    }
                  />
                </Field>
              )}
              {variantModal.form.pricing_mode === 'manual' && (
                <Field label="Harga jual manual (Rp)" hint="Tidak akan tertimpa otomatis sampai direset ke otomatis.">
                  <input
                    className="input"
                    type="number"
                    min="0"
                    value={variantModal.form.manual_price}
                    onChange={(e) =>
                      setVariantModal({ ...variantModal, form: { ...variantModal.form, manual_price: e.target.value } })
                    }
                  />
                </Field>
              )}
            </div>
            {variantModal.mode === 'create' && (
              <p className="small muted" style={{ marginTop: 10 }}>
                Paket baru dihitung otomatis dengan margin sesuai rentang modal. Atur harga manual
                setelah paket dibuat bila perlu.
              </p>
            )}
          </form>
        )}
      </Modal>

      <Modal open={catModal} title="Tambah kategori" onClose={() => setCatModal(false)}>
        <form onSubmit={addCategory}>
          {formError && <div className="form-error">{formError}</div>}
          <Field label="Nama kategori" required>
            <input className="input" name="name" required />
          </Field>
          <Field label="Tagline">
            <input className="input" name="tagline" />
          </Field>
          <Field label="Warna aksen">
            <input className="input" name="color" type="color" defaultValue="#2563eb" />
          </Field>
          <button className="btn btn-block" type="submit" disabled={saving}>
            Simpan kategori
          </button>
        </form>
      </Modal>

      <Modal
        open={Boolean(stockModal)}
        title={`Stok — ${stockModal?.productName || ''} · ${stockModal?.variant?.name || ''}`}
        onClose={() => setStockModal(null)}
        wide
      >
        {stockModal && (
          <>
            {stockError && <div className="form-error">{stockError}</div>}
            <Field label="Cara kirim akun untuk paket ini">
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {[
                  { id: 'email', label: 'Via Gmail (email + password)' },
                  { id: 'link', label: 'Via link' },
                  { id: 'invite', label: 'Via undangan' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`btn btn-sm ${loginType === opt.id ? '' : 'btn-outline'}`}
                    onClick={() => loginType !== opt.id && setLoginType(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </Field>
            <p className="small muted" style={{ marginTop: -4 }}>{LOGIN_HINT[loginType]}</p>

            <div className="info-box">
              <strong>{stockModal.variant.stock} stok</strong> ·{' '}
              {stockItems?.filter((i) => i.status === 'available').length ?? 0}{' '}
              {loginType === 'invite' ? 'slot undangan tersisa' : 'akun siap kirim'}. Saat pembayaran lunas,{' '}
              {loginType === 'invite'
                ? 'pesanan masuk daftar tunggu dan kamu kirim undangannya lewat chat.'
                : loginType === 'link'
                  ? 'satu link otomatis dikirim ke pesanan pelanggan.'
                  : 'satu akun otomatis dipasangkan ke pesanan pelanggan.'}
            </div>

            <form onSubmit={addStockItem} className="mt-12">
              {loginType === 'email' && (
                <div className="inline-form">
                  <Field label="Email akun" required>
                    <input
                      className="input"
                      value={stockForm.email}
                      onChange={(e) => setStockForm({ ...stockForm, email: e.target.value })}
                      placeholder="akun@email.com"
                      required
                    />
                  </Field>
                  <Field label="Password akun" required>
                    <input
                      className="input"
                      value={stockForm.password}
                      onChange={(e) => setStockForm({ ...stockForm, password: e.target.value })}
                      placeholder="password akun"
                      required
                    />
                  </Field>
                </div>
              )}
              {loginType === 'link' && (
                <Field label="Link akun" required hint="Contoh link aktivasi, link redeem, atau link akun yang siap dipakai pembeli.">
                  <input
                    className="input"
                    value={stockForm.link}
                    onChange={(e) => setStockForm({ ...stockForm, link: e.target.value })}
                    placeholder="https://…"
                    required
                  />
                </Field>
              )}
              {loginType === 'invite' && (
                <p className="small muted">
                  Paket undangan tidak butuh email/password di sini. Pembeli mengisi emailnya saat checkout, lalu kamu
                  kirim undangan ke email itu lewat chat admin.
                </p>
              )}
              <Field
                label="Ketentuan / catatan"
                hint={
                  loginType === 'invite'
                    ? 'Tampil ke pelanggan sebagai status undangan. Contoh: undangan dikirim maksimal 1x24 jam.'
                    : 'Tampil ke pelanggan bersama data akun. Contoh: hanya 1 perangkat, jangan ganti profil.'
                }
              >
                <textarea
                  className="textarea"
                  value={stockForm.note}
                  onChange={(e) => setStockForm({ ...stockForm, note: e.target.value })}
                  placeholder="Masa aktif 1 bulan, jangan ubah password."
                />
              </Field>
              <button className="btn" type="submit" disabled={stockSaving}>
                {stockSaving
                  ? 'Menyimpan…'
                  : loginType === 'link'
                    ? '+ Tambah 1 link akses'
                    : loginType === 'invite'
                      ? '+ Tambah 1 slot undangan'
                      : '+ Tambah 1 stok akun'}
              </button>
            </form>

            <div className="divider" />
            <h4 style={{ marginBottom: 8, fontSize: 14 }}>Daftar stok akun</h4>
            {!stockItems ? (
              <Spinner label="Memuat stok…" />
            ) : stockItems.length === 0 ? (
              <p className="small muted">
                Belum ada stok tersimpan. Tambahkan lewat formulir di atas —{' '}
                {loginType === 'invite'
                  ? 'slot undangan dipakai untuk menandai kuota yang bisa kamu kirim manual.'
                  : loginType === 'link'
                    ? 'link akses akan dikirim otomatis ke pembeli setelah lunas.'
                    : 'akun akan dikirim otomatis ke pembeli setelah lunas.'}
              </p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{loginType === 'link' ? 'Link' : loginType === 'invite' ? 'Jenis' : 'Email'}</th>
                      {loginType !== 'invite' && <th>{loginType === 'link' ? '—' : 'Password'}</th>}
                      <th>Catatan</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {stockItems.map((item) => (
                      <tr key={item.id}>
                        <td className="td-strong">
                          {item.link ? (
                            <a href={item.link} target="_blank" rel="noreferrer" className="mono small">
                              {item.link.length > 48 ? `${item.link.slice(0, 48)}…` : item.link}
                            </a>
                          ) : loginType === 'invite' ? (
                            <span className="small muted">Slot undangan</span>
                          ) : (
                            item.email || '—'
                          )}
                        </td>
                        {loginType !== 'invite' && (
                          <td className="mono small">{item.link ? '—' : item.password}</td>
                        )}
                        <td className="td-muted">{item.note || '—'}</td>
                        <td>
                          {item.status === 'available' ? (
                            <Badge tone="success">Tersedia</Badge>
                          ) : (
                            <Badge tone="muted">Terkirim {item.invoice ? `· ${item.invoice}` : ''}</Badge>
                          )}
                        </td>
                        <td>
                          {item.status === 'available' ? (
                            <button
                              className="btn btn-ghost btn-sm text-red"
                              type="button"
                              onClick={() => removeStockItem(item)}
                            >
                              Hapus
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Modal>
    </>
  );
}
