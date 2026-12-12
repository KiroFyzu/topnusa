import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { Icon } from '../components/Icons.jsx';

export default function Register() {
  const { refresh } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = params.get('next') || '/';

  const savedStep = (() => {
    try {
      const raw = globalThis.localStorage?.getItem('tnm.register.step');
      const data = raw ? JSON.parse(raw) : null;
      if (!data || !data.at || Date.now() - data.at > 30 * 60 * 1000) return null;
      return data;
    } catch {
      return null;
    }
  })();

  const [name, setName] = useState(savedStep?.name || '');
  const [email, setEmail] = useState(savedStep?.email || '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState(savedStep?.step === 'otp' ? 'otp' : 'form'); // 'form' | 'otp'
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [formError, setFormError] = useState(null);
  const [info, setInfo] = useState(null);

  const validate = () => {
    if (name.trim().length < 2) return 'Nama minimal 2 karakter.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Format email tidak valid.';
    if (password.length < 8) return 'Password minimal 8 karakter.';
    if (password !== confirm) return 'Konfirmasi password tidak sama.';
    return null;
  };

  const requestOtp = async (e) => {
    e?.preventDefault();
    setFormError(null);
    setInfo(null);
    const invalid = validate();
    if (invalid) return setFormError(invalid);
    setSending(true);
    try {
      const res = await api('/api/auth/register/request', {
        method: 'POST',
        body: { name: name.trim(), email: email.trim(), password }
      });
      // Hanya nama & email yang disimpan; password sudah di-hash di server.
      try {
        globalThis.localStorage?.setItem(
          'tnm.register.step',
          JSON.stringify({ step: 'otp', name: name.trim(), email: email.trim(), at: Date.now() })
        );
      } catch {
        /* abaikan */
      }
      setStep('otp');
      setInfo(res.message || 'Kode verifikasi pendaftaran sudah dikirim ke email kamu.');
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSending(false);
    }
  };

  const clearSavedStep = () => {
    try {
      globalThis.localStorage?.removeItem('tnm.register.step');
    } catch {
      /* abaikan */
    }
  };

  const resendOtp = async () => {
    setFormError(null);
    setInfo(null);
    setSending(true);
    try {
      const res = await api('/api/auth/register/resend', {
        method: 'POST',
        body: { email: email.trim() }
      });
      setInfo(res.message || 'Kode verifikasi sudah dikirim ulang.');
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSending(false);
    }
  };

  const verifyOtp = async (e) => {
    e?.preventDefault();
    setFormError(null);
    if (!/^\d{6}$/.test(code.trim())) return setFormError('Kode harus 6 digit angka.');
    setVerifying(true);
    try {
      await api('/api/auth/register/verify', {
        method: 'POST',
        body: { email: email.trim(), code: code.trim() }
      });
      clearSavedStep();
      await refresh();
      navigate(next, { replace: true });
    } catch (err) {
      setFormError(err.message);
    } finally {
      setVerifying(false);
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

        <h1 style={{ fontSize: 20 }}>Daftar akun TopNusa</h1>
        <p className="small muted" style={{ marginBottom: 18 }}>
          Buat akun dengan email, password, dan verifikasi kode email. Setelah terdaftar, kamu bisa masuk dengan verifikasi 2 langkah.
        </p>

        {step === 'form' ? (
          <form onSubmit={requestOtp} className="stack">
            <div>
              <label className="small" style={{ display: 'block', marginBottom: 6 }}>
                Nama
              </label>
              <input
                className="input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Nama kamu"
                autoComplete="name"
                required
              />
            </div>
            <div>
              <label className="small" style={{ display: 'block', marginBottom: 6 }}>
                Email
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
            <div>
              <label className="small" style={{ display: 'block', marginBottom: 6 }}>
                Password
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
                Ulangi password
              </label>
              <input
                className="input"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Ulangi password"
                autoComplete="new-password"
                required
              />
            </div>
            {formError && <div className="form-error">{formError}</div>}
            <button className="btn btn-block btn-lg" type="submit" disabled={sending}>
              {sending ? <span className="spinner spinner-light" /> : <Icon name="user" size={16} />}
              {sending ? 'Mengirim kode…' : 'Daftar & kirim kode'}
            </button>
            <p className="small muted" style={{ textAlign: 'center' }}>
              Sudah punya akun? <Link to={`/masuk?next=${encodeURIComponent(next)}`}>Masuk</Link>
            </p>
          </form>
        ) : (
          <form onSubmit={verifyOtp} className="stack">
            <div className="small muted" style={{ marginBottom: 4 }}>
              Kode verifikasi dikirim ke <strong>{email}</strong>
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
            {formError && <div className="form-error">{formError}</div>}
            {info && <div className="info-box">{info}</div>}
            <button className="btn btn-block btn-lg" type="submit" disabled={verifying}>
              {verifying ? <span className="spinner spinner-light" /> : <Icon name="check" size={16} />}
              {verifying ? 'Memverifikasi…' : 'Verifikasi & buat akun'}
            </button>
            <button
              type="button"
              className="btn btn-outline btn-block"
              onClick={() => {
                clearSavedStep();
                setStep('form');
                setCode('');
                setPassword('');
                setConfirm('');
                setFormError(null);
                setInfo(null);
              }}
            >
              Ganti data pendaftaran
            </button>
            <button type="button" className="btn btn-soft btn-block" disabled={sending} onClick={resendOtp}>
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
