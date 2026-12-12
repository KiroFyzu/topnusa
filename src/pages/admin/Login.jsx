import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { googleLoginUrl } from '../../lib/auth.jsx';
import { Field } from '../../components/ui.jsx';

function GoogleMark({ size = 17 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M45.1 24.5c0-1.6-.1-2.7-.4-3.9H24v7.1h12.1c-.2 1.9-1.6 4.7-4.5 6.6l-.1.3 6.5 5 .5.1c4.1-3.8 6.6-9.4 6.6-15.2Z"
      />
      <path
        fill="#34A853"
        d="M24 46c5.9 0 10.9-2 14.5-5.3l-6.9-5.4c-1.9 1.3-4.4 2.2-7.6 2.2-5.8 0-10.7-3.8-12.4-9.1l-.3.1-6.7 5.2-.1.3C7.9 41 15.4 46 24 46Z"
      />
      <path
        fill="#FBBC05"
        d="M11.6 28.4A13.9 13.9 0 0 1 10.8 24c0-1.5.3-3 .8-4.4l-.1-.3-6.8-5.3-.2.1A22 22 0 0 0 2 24c0 3.5.9 6.9 2.5 9.9l7.1-5.5Z"
      />
      <path
        fill="#EA4335"
        d="M24 10.4c4.1 0 6.9 1.8 8.5 3.3l6.2-6C34.9 4.2 29.9 2 24 2 15.4 2 7.9 7 4.5 14.1l7.1 5.5C15.3 14.2 20.2 10.4 24 10.4Z"
      />
    </svg>
  );
}

export default function AdminLogin() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [form, setForm] = useState({ username: '', password: '' });
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loginEnabled, setLoginEnabled] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);

  useEffect(() => {
    api('/api/auth/me')
      .then((data) => {
        setLoginEnabled(Boolean(data?.login_enabled));
        setGoogleEnabled(Boolean(data?.google_login_enabled));
        if (data?.admin) navigate('/admin', { replace: true });
      })
      .catch(() => {});
  }, [navigate]);

  useEffect(() => {
    if (params.get('error') === 'not_admin') {
      setError('Email itu bukan admin TopNusa. Minta admin menambahkan emailmu di ADMIN_EMAILS.');
    }
  }, [params]);

  const onSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await api('/api/admin/login', { method: 'POST', body: form });
      navigate('/admin', { replace: true });
    } catch (err) {
      setError(err.message);
      setLoading(false);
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
        <h1 style={{ fontSize: 20 }}>Masuk Dashboard Admin</h1>
        <p className="small muted" style={{ marginBottom: 18 }}>
          Hanya email admin yang terdaftar di server yang bisa membuka dashboard.
        </p>
        {error && <div className="form-error">{error}</div>}

        {(loginEnabled || googleEnabled) && (
          <>
            <Link to={`/masuk?next=${encodeURIComponent('/admin')}`} className="btn btn-block">
              Masuk dengan email (OTP)
            </Link>
            {googleEnabled && (
              <a className="btn btn-outline btn-block mt-8" href={googleLoginUrl('/admin')}>
                <GoogleMark /> Atau masuk dengan Google
              </a>
            )}
            <div className="divider" />
            <p className="small muted" style={{ marginTop: 0 }}>
              Atau masuk dengan akun admin cadangan:
            </p>
          </>
        )}

        <form onSubmit={onSubmit}>
          <Field label="Username / email" required>
            <input
              className="input"
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
              autoComplete="username"
              required
            />
          </Field>
          <Field label="Password" required>
            <input
              className="input"
              type="password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              autoComplete="current-password"
              required
            />
          </Field>
          <button className="btn btn-block" type="submit" disabled={loading}>
            {loading ? 'Memeriksa…' : 'Masuk'}
          </button>
        </form>
        <p className="small muted mt-16">
          <Link to="/">← Kembali ke toko</Link>
        </p>
      </div>
    </div>
  );
}
