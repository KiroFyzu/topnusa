import { useEffect, useState, useMemo } from 'react';
import { api, dateID, rupiah } from '../../lib/api.js';
import { ErrorState, Spinner } from '../../components/ui.jsx';

const THREE_MONTHS_MS = 90 * 24 * 60 * 60 * 1000;

function lastActivityAt(u) {
  return u.last_active_at || u.last_order_at || u.last_login_at || u.created_at;
}

function isInactive(u) {
  const d = new Date(lastActivityAt(u).replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return false;
  return Date.now() - d.getTime() > THREE_MONTHS_MS;
}

export default function Users() {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [filterInactive, setFilterInactive] = useState(false);
  const [confirmId, setConfirmId] = useState(null);

  const load = () => {
    setError(null);
    api('/api/admin/users')
      .then((d) => setRows(d.users || []))
      .catch((e) => setError(e.message));
  };

  useEffect(load, []);

  const visible = useMemo(() => {
    if (!rows) return [];
    const term = q.trim().toLowerCase();
    const bySearch = term
      ? rows.filter((u) =>
          [u.email, u.name, u.chat_code]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(term))
        )
      : rows;
    if (!filterInactive) return bySearch;
    return bySearch.filter(isInactive);
  }, [rows, filterInactive, q]);

  const remove = async (u) => {
    setBusy(u.id);
    setError(null);
    try {
      await api(`/api/admin/users/${u.id}`, { method: 'DELETE' });
      setConfirmId(null);
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (error && !rows) return <ErrorState message={error} />;
  if (!rows) return <Spinner label="Memuat akun pelanggan…" />;

  const inactiveCount = rows.filter(isInactive).length;

  return (
    <>
      <div className="page-head">
        <h1>Akun Pelanggan</h1>
        <p>
          Daftar akun pelanggan, aktivitas terakhir, dan total belanja. Hapus akun yang
          tidak aktif lebih dari 3 bulan bila perlu.
        </p>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <input
          className="input"
          style={{ maxWidth: 300 }}
          placeholder="Cari email, nama, atau kode akun…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <input
            type="checkbox"
            checked={filterInactive}
            onChange={(e) => setFilterInactive(e.target.checked)}
          />
          Hanya yang tidak aktif &gt; 3 bulan ({inactiveCount})
        </label>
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
              <th>Kode unik</th>
              <th>Role</th>
              <th>Status</th>
              <th>Terakhir aktif</th>
              <th>Terakhir beli</th>
              <th>Pesanan</th>
              <th>Total belanja</th>
              <th>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((u) => (
              <tr key={u.id}>
                <td className="td-muted">#{u.id}</td>
                <td className="td-strong">{u.name || '—'}</td>
                <td className="td-muted">{u.email}</td>
                <td className="td-muted" style={{ fontFamily: 'ui-monospace, monospace' }}>
                  {u.chat_code || '—'}
                </td>
                <td>{u.role}</td>
                <td>{u.status}</td>
                <td className="td-muted">{dateID(u.last_active_at || u.last_login_at)}</td>
                <td className="td-muted">{u.last_order_at ? dateID(u.last_order_at) : '—'}</td>
                <td>{u.order_count}</td>
                <td>{rupiah(u.total_spent)}</td>
                <td>
                  {u.role === 'admin' ? (
                    <span className="small muted">admin</span>
                  ) : confirmId === u.id ? (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busy === u.id}
                        onClick={() => remove(u)}
                      >
                        {busy === u.id ? '…' : 'Ya, hapus'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        onClick={() => setConfirmId(null)}
                      >
                        Batal
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-outline"
                      onClick={() => setConfirmId(u.id)}
                    >
                      Hapus
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && (
          <div className="small muted" style={{ padding: 12 }}>
            {filterInactive ? 'Tidak ada akun tidak aktif > 3 bulan.' : 'Belum ada akun pelanggan.'}
          </div>
        )}
      </div>
    </>
  );
}
