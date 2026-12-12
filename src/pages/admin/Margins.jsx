import { useEffect, useMemo, useState } from 'react';
import { api, rupiah } from '../../lib/api.js';
import { Badge, ErrorState, Spinner, Toast } from '../../components/ui.jsx';

export default function Margins() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [rules, setRules] = useState([]);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [busyId, setBusyId] = useState(null);

  const load = () => {
    api('/api/admin/catalog')
      .then((d) => {
        setData(d);
        setRules(d.rules.map((r) => ({ ...r, margin: r.margin })));
      })
      .catch((e) => setError(e.message));
  };
  useEffect(load, []);

  const variants = useMemo(() => {
    if (!data) return [];
    return data.products.flatMap((p) =>
      p.variants.map((v) => ({ ...v, product_name: p.name, category: p.category_name }))
    );
  }, [data]);

  const saveRules = async () => {
    setSaving(true);
    try {
      const res = await api('/api/admin/pricing-rules', {
        method: 'PUT',
        body: { rules: rules.map((r) => ({ id: r.id, margin: Number(r.margin) })) }
      });
      setRules(res.rules);
      setToast('Aturan margin disimpan. Harga otomatis dihitung ulang.');
      load();
    } catch (err) {
      setToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const recalc = async () => {
    setSaving(true);
    try {
      const res = await api('/api/admin/recalculate', { method: 'POST' });
      setToast(`Selesai. ${res.changed} harga jual diperbarui.`);
      load();
    } catch (err) {
      setToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const draftFor = (v) => {
    if (drafts[v.id]) return drafts[v.id];
    const mode = v.manual_price != null ? 'manual' : v.margin_override != null ? 'override' : 'auto';
    return {
      mode,
      value: mode === 'manual' ? v.manual_price : mode === 'override' ? v.margin_override : v.margin
    };
  };

  const setDraft = (id, patch) => {
    const v = variants.find((x) => x.id === id);
    setDrafts((d) => ({ ...d, [id]: { ...draftFor(v), ...patch } }));
  };

  const saveVariant = async (v) => {
    const d = draftFor(v);
    setBusyId(v.id);
    try {
      await api(`/api/admin/variants/${v.id}`, {
        method: 'PATCH',
        body: {
          pricing_mode: d.mode,
          manual_price: d.mode === 'manual' ? Number(d.value) : null,
          margin_override: d.mode === 'override' ? Number(d.value) : null
        }
      });
      setToast(`Harga ${v.product_name} — ${v.name} diperbarui.`);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[v.id];
        return next;
      });
      load();
    } catch (err) {
      setToast(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner label="Memuat pengaturan margin…" />;

  return (
    <>
      <Toast message={toast} onClose={() => setToast(null)} tone={toast?.tone} />

      <div className="panel">
        <div className="panel-head">
          <div>
            <h3>Margin global berdasarkan harga modal</h3>
            <p>Harga jual = harga modal + margin rentang. Berlaku untuk semua paket otomatis.</p>
          </div>
          <div className="row">
            <button className="btn btn-outline btn-sm" type="button" onClick={recalc} disabled={saving}>
              Hitung ulang semua
            </button>
            <button className="btn btn-sm" type="button" onClick={saveRules} disabled={saving}>
              {saving ? 'Menyimpan…' : 'Simpan aturan'}
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Rentang harga modal</th>
                <th>Minimal</th>
                <th>Maksimal</th>
                <th>Margin (Rp)</th>
                <th>Contoh harga jual</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r, i) => (
                <tr key={r.id}>
                  <td className="td-strong">{r.label}</td>
                  <td>{rupiah(r.min_cost)}</td>
                  <td>{r.max_cost ? rupiah(r.max_cost) : 'tanpa batas'}</td>
                  <td>
                    <input
                      className="input"
                      style={{ width: 120 }}
                      type="number"
                      min="0"
                      value={r.margin}
                      onChange={(e) => {
                        const next = [...rules];
                        next[i] = { ...r, margin: e.target.value };
                        setRules(next);
                      }}
                    />
                  </td>
                  <td>
                    {rupiah(Number(r.min_cost) + Number(r.margin || 0))}
                    {r.max_cost ? ` – ${rupiah(Number(r.max_cost) + Number(r.margin || 0))}` : '+'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted mt-12">
          Perubahan aturan hanya menghitung ulang paket dengan mode otomatis. Harga manual dan margin
          khusus tidak ditimpa.
        </p>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h3>Harga per paket</h3>
            <p>{variants.length} paket. Ubah mode harga atau nilai margin per paket.</p>
          </div>
        </div>

        <div className="table-wrap">
          <table className="variant-table">
            <thead>
              <tr>
                <th>Produk / paket</th>
                <th className="td-right">Modal</th>
                <th className="td-right">Margin</th>
                <th className="td-right">Harga jual</th>
                <th>Mode</th>
                <th>Nilai</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {variants.map((v) => {
                const d = draftFor(v);
                const dirty = Boolean(drafts[v.id]);
                return (
                  <tr key={v.id}>
                    <td>
                      <div className="td-strong">
                        {v.product_name} · {v.name}
                      </div>
                      <div className="td-muted">
                        {v.plan_group} · {v.duration || '—'}
                      </div>
                    </td>
                    <td className="td-right">{rupiah(v.cost_price)}</td>
                    <td className="td-right">{rupiah(v.margin)}</td>
                    <td className="td-right td-strong">{rupiah(v.price)}</td>
                    <td>
                      <select
                        className="select"
                        value={d.mode}
                        onChange={(e) =>
                          setDraft(v.id, {
                            mode: e.target.value,
                            value:
                              e.target.value === 'auto'
                                ? v.margin
                                : e.target.value === 'manual'
                                ? v.manual_price ?? v.price
                                : v.margin_override ?? v.margin
                          })
                        }
                      >
                        <option value="auto">Otomatis</option>
                        <option value="override">Margin khusus</option>
                        <option value="manual">Harga manual</option>
                      </select>
                    </td>
                    <td>
                      {d.mode === 'auto' ? (
                        <span className="small muted">{rupiah(v.margin)}</span>
                      ) : (
                        <input
                          className="input"
                          style={{ width: 120 }}
                          type="number"
                          min="0"
                          value={d.value ?? ''}
                          onChange={(e) => setDraft(v.id, { value: e.target.value })}
                        />
                      )}
                    </td>
                    <td>
                      <button
                        className="btn btn-outline btn-sm"
                        type="button"
                        disabled={!dirty || busyId === v.id}
                        onClick={() => saveVariant(v)}
                      >
                        {busyId === v.id ? '…' : 'Simpan'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="row mt-12">
          <Badge tone="info">Otomatis = modal + margin aturan</Badge>
          <Badge tone="warn">Manual = harga ditentukan admin</Badge>
          <Badge tone="success">Margin khusus = override satu paket</Badge>
        </div>
      </div>
    </>
  );
}
