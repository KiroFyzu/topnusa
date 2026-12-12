import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api.js';

const AuthContext = createContext(null);

/**
 * Menyimpan status login (pelanggan Google & admin) di satu tempat supaya
 * navbar, checkout, profil, dan dashboard memakai data yang sama.
 */
export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, user: null, admin: null, googleEnabled: false, googleClientId: null, otpEnabled: false, loginEnabled: false });

  const refresh = useCallback(async () => {
    try {
      const data = await api('/api/auth/me');
      setState({
        loading: false,
        user: data?.user || null,
        admin: data?.admin || null,
        googleEnabled: Boolean(data?.google_login_enabled),
        googleClientId: data?.google_client_id || null,
        otpEnabled: Boolean(data?.otp_enabled),
        loginEnabled: Boolean(data?.login_enabled)
      });
    } catch {
      setState({ loading: false, user: null, admin: null, googleEnabled: false, googleClientId: null, otpEnabled: false, loginEnabled: false });
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setState((s) => ({ ...s, user: null, admin: null }));
  }, []);

  return (
    <AuthContext.Provider value={{ ...state, refresh, logout }}>{children}</AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth harus dipakai di dalam AuthProvider.');
  return ctx;
}

/** Alamat mulai login Google; `next` dikembalikan ke halaman asal setelah masuk. */
export function googleLoginUrl(next = '/') {
  return `/api/auth/google/start?next=${encodeURIComponent(next)}`;
}
