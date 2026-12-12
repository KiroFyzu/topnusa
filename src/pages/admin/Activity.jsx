import { useEffect, useState } from 'react';
import { api, dateID } from '../../lib/api.js';
import { ErrorState, Spinner } from '../../components/ui.jsx';

export default function Activity() {
  const [logs, setLogs] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api('/api/admin/activity')
      .then((res) => setLogs(res.logs))
      .catch((e) => setError(e.message));
  }, []);

  if (error) return <ErrorState message={error} />;
  if (!logs) return <Spinner label="Memuat aktivitas…" />;

  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <h3>Riwayat aktivitas</h3>
          <p>Perubahan harga, produk, pesanan, dan login admin tercatat otomatis.</p>
        </div>
      </div>
      {logs.length === 0 ? (
        <p className="small muted">Belum ada aktivitas.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Waktu</th>
                <th>Aktor</th>
                <th>Aksi</th>
                <th>Entitas</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="td-muted nowrap">{dateID(l.created_at)}</td>
                  <td className="td-strong">{l.actor}</td>
                  <td>
                    <span className="badge badge-muted">{l.action}</span>
                  </td>
                  <td className="td-muted">
                    {l.entity}
                    {l.entity_id ? ` #${l.entity_id}` : ''}
                  </td>
                  <td>{l.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
