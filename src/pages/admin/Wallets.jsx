import { useEffect, useState } from 'react';
import { api, rupiah } from '../../lib/api.js';
import { Icon } from '../../components/Icons.jsx';
import { ErrorState, Spinner } from '../../components/ui.jsx';

export default function Wallets() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [inputs, setInputs] = useState({});
  const [byEmail, setByEmail] = useState({ email: '', amount: '', note: '' });
  const [byEmailBusy, setByEmailBusy] = useState(false);
  const [byEmailMsg, setByEmailMsg] = useState(null);

  const load = () => {
    setError(null);
    api('/api/admin/wallets')
      .then(setRows)
      .catch((e) => setError(e.message));
  };

  const addByEmail = async (e) => {
    e.preventDefault();
    setByEmailMsg(null);
    setError(null);
    setByEmailBusy(true);
    try {
      const res = await api('/api/admin/wallets/by-email', {
        method: 'POST',
        body: {
          email: byEmail.email,
          amount: Math.round(Number(byEmail.amount)),
          note: byEmail.note
        }
      });
      setByEmailMsg(`Saldo ${res.email} sekarang ${rupiah(res.balance)}.`);
      setByEmail({ email: '', amount: '', note: '' });
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setByEmailBusy(false);
    }
  };

  useEffect(load, []);

  const adjust = async (userId) => {
    const amount = Number(inputs[userId]?.amount);
    const note = inputs[userId]?.note || '';
    if (!Number.isFinite(amount) || amount === 0) {
      setError('Nominal penyesuaian tidak valid.');
      return;
    }
    setBusy(userId);
    setError(null);
    try {
      await api(`/api/admin/wallets/${userId}/adjust`, {
        method: 'POST',
        body: { amount: Math.round(amount), note }
      });
      setInputs((prev) => ({ ...prev, [userId]: { amount: '', note: '' } }));
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (error && !rows) return <ErrorState message={error} />;
  if (!rows) return <Spinner label="Memuat saldo user…" />;

  return (
    <>
      <div className="page-head">
        <h1>Saldo user</h1>
        <p>Kelola saldo (kredit/debit manual). Perubahan tercatat di ledger.</p>
      </div>

      <div className="card" style={{ padding: 20, marginBottom: 16 }}>
        <h3 style={{ fontSize: 14, marginBottom: 12 }}>Tambah saldo lewat email (fallback)</h3>
        <p className="small muted" style={{ marginBottom: 12 }}>
          Jika saldo top up tidak masuk otomatis, masukkan email pembeli dan nominal di sini.
          Email yang belum terdaftar akan disimpan sebagai akun pelanggan baru.
        </p>
        <form className="stack" onSubmit={addByEmail}>
          <input
            className="input"
            type="email"
            placeholder="email@pembeli.com"
            value={byEmail.email}
            onChange={(e) => setByEmail({ ...byEmail, email: e.target.value })}
            required
          />
          <input
            className="input"
            type="number"
            min="1"
            step="1"
            placeholder="Nominal (Rp)"
            value={byEmail.amount}
            onChange={(e) => setByEmail({ ...byEmail, amount: e.target.value })}
            required
          />
          <input
            className="input"
            placeholder="Catatan (opsional)"
            value={byEmail.note}
            onChange={(e) => setByEmail({ ...byEmail, note: e.target.value })}
          />
          <button className="btn btn-block" type="submit" disabled={byEmailBusy}>
            {byEmailBusy ? 'Memproses…' : 'Tambah saldo'}
          </button>
          {byEmailMsg && <div className="small text-green">{byEmailMsg}</div>}
        </form>
      </div>
      {error && <div className="form-error">{error}</div>}
      <div className="panel">
        <table className="table">
          <thead>
            <tr>
              <th>User</th>
              <th>Email</th>
              <th>Saldo</th>
              <th>Penyesuaian</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="td-strong">#{r.id} {r.name}</td>
                <td className="td-muted">{r.email}</td>
                <td className="td-strong">{rupiah(r.balance)}</td>
                <td>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      className="input"
                      type="number"
                      style={{ width: 110 }}
                      placeholder="+/- nominal"
                      value={inputs[r.id]?.amount || ''}
                      onChange={(e) =>
                        setInputs((prev) => ({
                          ...prev,
                          [r.id]: { ...(prev[r.id] || {}), amount: e.target.value }
                        }))
                      }
                    />
                    <input
                      className="input"
                      style={{ width: 160 }}
                      placeholder="Catatan"
                      value={inputs[r.id]?.note || ''}
                      onChange={(e) =>
                        setInputs((prev) => ({
                          ...prev,
                          [r.id]: { ...(prev[r.id] || {}), note: e.target.value }
                        }))
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy === r.id}
                      onClick={() => adjust(r.id)}
                    >
                      {busy === r.id ? '…' : 'Terapkan'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <div className="small muted">Belum ada user.</div>}
      </div>
    </>
  );
}
