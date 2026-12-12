import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { api } from '../lib/api.js';
import { Icon } from '../components/Icons.jsx';

export default function Login() {
  const { user, googleEnabled, googleClientId, loginEnabled, loading, refresh } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const error = params.get('error');
  const next = params.get('next') || '/';

  // Simpan langkah & email sementara supaya kalau halaman ter-reload saat
  // membuka aplikasi email, kamu tetap di langkah memasukkan kode.
  const savedStep = (() => {
    try {
      const raw = globalThis.localStorage?.getItem('tnm.login.step');
      const data = raw ? JSON.parse(raw) : null;
      if (!data || !data.at || Date.now() - data.at > 30 * 60 * 1000) return null;
      return data;
    } catch {
      return null;
    }
  })();

  const [email, setEmail] = useState(savedStep?.email || '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState(savedStep?.step === 'code' ? 'code' : 'credentials');
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [formError, setFormError] = useState(null);
  const [info, setInfo] = useState(params.get('reset') ? 'Password berhasil diubah. Silakan masuk dengan password baru.' : null);
  const googleBtnRef = useRef(null);

  useEffect(() => {
    try {
      if (step === 'code' && email)
        globalThis.localStorage?.setItem('tnm.login.step', JSON.stringify({ step, email, at: Date.now() }));
      else globalThis.localStorage?.removeItem('tnm.login.step');
    } catch {
      /* localStorage bisa diblokir browser */
    }
  }, [step, email]);

  const clearSavedStep = () => {
    try {
      globalThis.localStorage?.removeItem('tnm.login.step');
    } catch {
      /* abaikan */
    }
  };

  const startLogin = async (e) => {
    e?.preventDefault();
    setFormError(null);
    setInfo(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      return setFormError('Format email tidak valid.');
    if (!password) return setFormError('Password wajib diisi.');
    setSending(true);
    try {
      const res = await api('/api/auth/login/start', {
        method: 'POST',
        body: { email: email.trim(), password }
      });
      // Simpan segera (bukan menunggu effect) supaya pindah aplikasi/reload
      // tidak mengembalikan halaman ke form password.
      try {
        globalThis.localStorage?.setItem(
          'tnm.login.step',
          JSON.stringify({ step: 'code', email: email.trim(), at: Date.now() })
        );
      } catch {
        /* abaikan */
      }
      setStep('code');
      setInfo(res.message || 'Kode verifikasi 2 langkah sudah dikirim ke email kamu.');
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSending(false);
    }
  };

  const resendCode = async () => {
    setFormError(null);
    setInfo(null);
    setSending(true);
    try {
      const res = await api('/api/auth/login/resend', {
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

  const verifyCode = async (e) => {
    e?.preventDefault();
    setFormError(null);
    if (!/^\d{6}$/.test(code.trim())) return setFormError('Kode harus 6 digit angka.');
    setVerifying(true);
    try {
      await api('/api/auth/login/verify', {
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

  const handleGoogleCredential = async (response) => {
    setFormError(null);
    try {
      await api('/api/auth/google/credential', {
        method: 'POST',
        body: { credential: response.credential }
      });
      await refresh();
      navigate(next, { replace: true });
    } catch (err) {
      setFormError(err.message);
    }
  };

  useEffect(() => {
    if (!googleEnabled || !googleClientId || !googleBtnRef.current) return;
    const render = () => {
      if (!window.google?.accounts?.id) return;
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: handleGoogleCredential
      });
      window.google.accounts.id.renderButton(googleBtnRef.current, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'rectangular',
        width: 320
      });
    };
    if (window.google?.accounts?.id) {
      render();
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = render;
    document.head.appendChild(script);
  }, [googleEnabled, googleClientId, next]);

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

        <h1 style={{ fontSize: 20 }}>{user ? 'Kamu sudah masuk' : 'Masuk ke TopNusa'}</h1>
        <p className="small muted" style={{ marginBottom: 18 }}>
          {user
            ? 'Akunmu sudah terhubung. Semua pesanan tersimpan otomatis di akun ini.'
            : 'Masuk dengan email dan password, lalu verifikasi 2 langkah lewat kode email.'}
        </p>

        {error && <div className="form-error">{error}</div>}

        {loading ? (
          <div className="state-block" role="status">
            <span className="spinner" />
            <p>Memeriksa sesi…</p>
          </div>
        ) : user ? (
          <div className="stack">
            <div className="card" style={{ padding: 16 }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                {user.picture ? (
                  <img
                    src={user.picture}
                    alt=""
                    style={{ width: 42, height: 42, borderRadius: '50%', objectFit: 'cover' }}
                  />
                ) : (
                  <span className="brand-tile" style={{ width: 42, height: 42 }}>
                    <Icon name="user" size={20} />
                  </span>
                )}
                <div>
                  <strong>{user.name}</strong>
                  <div className="small muted">{user.email}</div>
                </div>
              </div>
            </div>
            <Link to={next} className="btn btn-block">
              Lanjutkan <Icon name="arrow" size={15} />
            </Link>
            <Link to="/akun" className="btn btn-outline btn-block">
              Buka profil & pesanan
            </Link>
          </div>
        ) : loginEnabled ? (
          <div className="stack">
            {step === 'credentials' ? (
              <form onSubmit={startLogin} className="stack">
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
                <div>
                  <label className="small" style={{ display: 'block', marginBottom: 6 }}>
                    Password
                  </label>
                  <input
                    className="input"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password akunmu"
                    autoComplete="current-password"
                    required
                  />
                </div>
                {formError && <div className="form-error">{formError}</div>}
                {info && <div className="info-box">{info}</div>}
                <button className="btn btn-block btn-lg" type="submit" disabled={sending}>
                  {sending ? <span className="spinner spinner-light" /> : <Icon name="user" size={16} />}
                  {sending ? 'Memeriksa…' : 'Masuk'}
                </button>
                <div className="small muted" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <Link to="/lupa-password">Lupa password?</Link>
                  <Link to="/daftar">Belum punya akun? Daftar</Link>
                </div>
              </form>
            ) : (
              <form onSubmit={verifyCode} className="stack">
                <div className="small muted" style={{ marginBottom: 4 }}>
                  Kode 2 langkah dikirim ke <strong>{email}</strong>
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
                  {verifying ? 'Memverifikasi…' : 'Verifikasi & Masuk'}
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-block"
                  onClick={() => {
                    clearSavedStep();
                    setStep('credentials');
                    setCode('');
                    setFormError(null);
                    setInfo(null);
                  }}
                >
                  Ganti email / password
                </button>
                <button
                  type="button"
                  className="btn btn-soft btn-block"
                  disabled={sending}
                  onClick={resendCode}
                >
                  {sending ? 'Mengirim ulang…' : 'Kirim ulang kode'}
                </button>
              </form>
            )}

            {googleEnabled && (
              <>
                <div className="divider" />
                <div ref={googleBtnRef} style={{ display: 'flex', justifyContent: 'center' }} />
              </>
            )}
          </div>
        ) : (
          <div className="info-box" style={{ marginBottom: 0 }}>
            <strong>Login email belum aktif.</strong>
            <p className="small" style={{ margin: '6px 0 0' }}>
              Admin perlu mengisi <code>RESEND_API_KEY</code> (dan opsional <code>GOOGLE_CLIENT_ID</code>) di file <code>.env</code>,
              lalu menyalakan ulang server. Sementara itu kamu masih bisa memesan sebagai tamu.
            </p>
          </div>
        )}

        <p className="small muted mt-16">
          <Link to="/">← Kembali ke toko</Link>
        </p>
      </div>
    </div>
  );
}
