import { useEffect, useState, useMemo } from 'react';
import { api, dateID, rupiah } from '../../lib/api.js';
import { ErrorState, Spinner } from '../../components/ui.jsx';

export default function AdminEditor() {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = () => {
    setError(null);
    api('/api/admin/editor/access')
      .then((d) => setRows(d.users || []))
      .catch((e) => setError(e.message));
  };

  useEffect(load, []);

  const visible = useMemo(() => {
    if (!rows) return [];
    const term = q.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((u) =>
      [u.email, u.name].filter(Boolean).some((v) => String(v).toLowerCase().includes(term))
    );
  }, [rows, q]);

  const toggle = async (u, enabled) => {
    setBusy(u.id);
    setError(null);
    try {
      await api('/api/admin/editor/access', {
        method: 'POST',
        body: JSON.stringify({ user_id: u.id, enabled })
      });
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (error && !rows) return <ErrorState message={error} />;
  if (!rows) return <Spinner label="Memuat akses editor…" />;

  return (
    <>
      <div className="page-head">
        <h1>Akses Editor</h1>
        <p>
          Atur siapa yang boleh memakai TopNusa Editor. Pembelian akses 45.000/tahun
          memberi akses otomatis. Admin bisa memberi akses gratis dengan toggle di bawah.
        </p>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <input
          className="input"
          style={{ maxWidth: 300 }}
          placeholder="Cari email atau nama…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="button" className="btn btn-outline btn-sm" onClick={load}>
          Muat ulang
        </button>
      </div>

      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}

      <div className="panel">
        <table className="table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Nama</th>
              <th>Email</th>
              <th>Status akses</th>
              <th>Sumber</th>
              <th>Berlaku sampai</th>
              <th>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((u) => (
              <tr key={u.id}>
                <td className="td-muted">#{u.id}</td>
                <td className="td-strong">{u.name || '—'}</td>
                <td className="td-muted">{u.email}</td>
                <td>
                  {u.allowed ? (
                    <span className="badge badge-success">Aktif</span>
                  ) : (
                    <span className="badge badge-danger">Tidak aktif</span>
                  )}
                </td>
                <td className="td-muted">{u.source || '—'}</td>
                <td className="td-muted">
                  {u.expires_at ? dateID(u.expires_at) : u.source === 'free' ? 'Selamanya' : '—'}
                </td>
                <td>
                  {u.role === 'admin' ? (
                    <span className="small muted">admin</span>
                  ) : (
                    <button
                      type="button"
                      className={`btn btn-sm ${u.free_access === 1 ? 'btn-danger' : 'btn-outline'}`}
                      disabled={busy === u.id}
                      onClick={() => toggle(u, u.free_access !== 1)}
                    >
                      {busy === u.id ? '…' : (u.free_access === 1 ? 'Cabut gratis' : 'Beri gratis')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && (
          <div className="small muted" style={{ padding: 12 }}>Belum ada akun pelanggan.</div>
        )}
      </div>
    </>
  );
}
