import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { Icon } from '../components/Icons.jsx';

export default function ResetPassword() {
  const navigate = useNavigate();
  const savedStep = (() => {
    try {
      const raw = globalThis.localStorage?.getItem('tnm.reset.step');
      const data = raw ? JSON.parse(raw) : null;
      if (!data || !data.at || Date.now() - data.at > 30 * 60 * 1000) return null;
      return data;
    } catch {
      return null;
    }
  })();

  const [email, setEmail] = useState(savedStep?.email || '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [step, setStep] = useState(savedStep?.step === 'reset' ? 'reset' : 'email'); // 'email' | 'reset'
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);
  const [info, setInfo] = useState(null);

  const requestCode = async (e) => {
    e?.preventDefault();
    setFormError(null);
    setInfo(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      return setFormError('Format email tidak valid.');
    setSending(true);
    try {
      const res = await api('/api/auth/password/request', {
        method: 'POST',
        body: { email: email.trim() }
      });
      try {
        globalThis.localStorage?.setItem(
          'tnm.reset.step',
          JSON.stringify({ step: 'reset', email: email.trim(), at: Date.now() })
        );
      } catch {
        /* abaikan */
      }
      setStep('reset');
      setInfo(res.message || 'Kode reset password sudah dikirim ke email kamu.');
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSending(false);
    }
  };

  const savePassword = async (e) => {
    e?.preventDefault();
    setFormError(null);
    if (!/^\d{6}$/.test(code.trim())) return setFormError('Kode harus 6 digit angka.');
    if (password.length < 8) return setFormError('Password minimal 8 karakter.');
    if (password !== confirm) return setFormError('Konfirmasi password tidak sama.');
    setSaving(true);
    try {
      await api('/api/auth/password/reset', {
        method: 'POST',
        body: { email: email.trim(), code: code.trim(), password }
      });
      try {
        globalThis.localStorage?.removeItem('tnm.reset.step');
      } catch {
        /* abaikan */
      }
      navigate('/masuk?reset=1', { replace: true });
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="login-shell">
      <div className="login-card">
        <Link to="/" className="logo" style={{ marginBottom: 18 }}>
          <img className="logo-mark" src="/topnusa-logo.jpg" alt="" width="32" height="32" />
          <span>
            TopNusa
            <small>Market</small>
          </span>
        </Link>

        <h1 style={{ fontSize: 20 }}>Lupa password</h1>
        <p className="small muted" style={{ marginBottom: 18 }}>
          Masukkan email akunmu, lalu verifikasi kode yang dikirim ke email untuk membuat password baru.
        </p>

        {step === 'email' ? (
          <form onSubmit={requestCode} className="stack">
            <div>
              <label className="small" style={{ display: 'block', marginBottom: 6 }}>
                Email terdaftar
              </label>
              <input
                className="input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nama@email.com"
                autoComplete="email"
                required
              />
            </div>
            {formError && <div className="form-error">{formError}</div>}
            <button className="btn btn-block btn-lg" type="submit" disabled={sending}>
              {sending ? <span className="spinner spinner-light" /> : <Icon name="shield" size={16} />}
              {sending ? 'Mengirim kode…' : 'Kirim kode reset'}
            </button>
            <p className="small muted" style={{ textAlign: 'center' }}>
              Ingat password? <Link to="/masuk">Masuk</Link>
            </p>
          </form>
        ) : (
          <form onSubmit={savePassword} className="stack">
            <div className="small muted" style={{ marginBottom: 4 }}>
              Kode reset dikirim ke <strong>{email}</strong>
            </div>
            <div>
              <label className="small" style={{ display: 'block', marginBottom: 6 }}>
                Kode 6 digit
              </label>
              <input
                className="input"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                autoComplete="one-time-code"
                required
              />
            </div>
            <div>
              <label className="small" style={{ display: 'block', marginBottom: 6 }}>
                Password baru
              </label>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimal 8 karakter"
                autoComplete="new-password"
                required
              />
            </div>
            <div>
              <label className="small" style={{ display: 'block', marginBottom: 6 }}>
                Ulangi password baru
              </label>
              <input
                className="input"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Ulangi password baru"
                autoComplete="new-password"
                required
              />
            </div>
            {formError && <div className="form-error">{formError}</div>}
            {info && <div className="info-box">{info}</div>}
            <button className="btn btn-block btn-lg" type="submit" disabled={saving}>
              {saving ? <span className="spinner spinner-light" /> : <Icon name="check" size={16} />}
              {saving ? 'Menyimpan…' : 'Simpan password baru'}
            </button>
            <button
              type="button"
              className="btn btn-outline btn-block"
              onClick={() => {
                try {
                  globalThis.localStorage?.removeItem('tnm.reset.step');
                } catch {
                  /* abaikan */
                }
                setStep('email');
                setCode('');
                setPassword('');
                setConfirm('');
                setFormError(null);
                setInfo(null);
              }}
            >
              Ganti email
            </button>
            <button type="button" className="btn btn-soft btn-block" disabled={sending} onClick={requestCode}>
              {sending ? 'Mengirim ulang…' : 'Kirim ulang kode'}
            </button>
          </form>
        )}

        <p className="small muted mt-16">
          <Link to="/">← Kembali ke toko</Link>
        </p>
      </div>
    </div>
  );
}
