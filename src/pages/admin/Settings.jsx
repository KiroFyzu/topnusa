import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { Badge, Field, Toast } from '../../components/ui.jsx';

export default function Settings() {
  const { admin } = useOutletContext();
  const [loginName, setLoginName] = useState(admin.username);
  const [form, setForm] = useState({ current: '', username: admin.username, next: '', confirm: '' });
  const [integration, setIntegration] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [kipayForm, setKipayForm] = useState({
    api_key: '',
    snap_client_key: '',
    snap_client_secret: '',
    webhook_secret: '',
    base_url: ''
  });
  const [savingKipay, setSavingKipay] = useState(false);
  const [kipayError, setKipayError] = useState(null);
  const [resendForm, setResendForm] = useState({ api_key: '', from_email: '' });
  const [savingResend, setSavingResend] = useState(false);
  const [resendError, setResendError] = useState(null);
  const [admins, setAdmins] = useState(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteError, setInviteError] = useState(null);
  const [savingInvite, setSavingInvite] = useState(false);

  useEffect(() => {
    api('/api/admin/integration').then(setIntegration).catch(() => {});
    api('/api/admin/admins').then(setAdmins).catch(() => {});
  }, []);

  const inviteAdmin = async (e) => {
    e.preventDefault();
    setInviteError(null);
    setSavingInvite(true);
    try {
      const res = await api('/api/admin/admins', { method: 'POST', body: { email: inviteEmail } });
      setAdmins(await api('/api/admin/admins'));
      setInviteEmail('');
      setToast(
        res.account_exists
          ? `${res.invited.email} sekarang admin. Silakan login dan buka /admin.`
          : `${res.invited.email} diundang. Email itu perlu daftar dulu di halaman Daftar sebelum bisa login.`
      );
    } catch (err) {
      setInviteError(err.message);
    } finally {
      setSavingInvite(false);
    }
  };

  const removeAdmin = async (email) => {
    setInviteError(null);
    try {
      await api(`/api/admin/admins/${encodeURIComponent(email)}`, { method: 'DELETE' });
      setAdmins(await api('/api/admin/admins'));
      setToast(`Akses admin untuk ${email} dihapus.`);
    } catch (err) {
      setInviteError(err.message);
    }
  };

  const removePasswordAdmin = async (id, username) => {
    setInviteError(null);
    try {
      await api(`/api/admin/password-admins/${id}`, { method: 'DELETE' });
      setAdmins(await api('/api/admin/admins'));
      setToast(`Login admin "${username}" dihapus.`);
    } catch (err) {
      setInviteError(err.message);
    }
  };

  const saveKipay = async (e) => {
    e.preventDefault();
    setKipayError(null);
    setSavingKipay(true);
    try {
      const res = await api('/api/admin/kipay', { method: 'POST', body: kipayForm });
      setIntegration((prev) => ({ ...prev, kipay: res.kipay }));
      setKipayForm({ api_key: '', snap_client_key: '', snap_client_secret: '', webhook_secret: '', base_url: '' });
      setToast('Kredensial KiPay disimpan di database. Langsung aktif tanpa restart.');
    } catch (err) {
      setKipayError(err.message);
    } finally {
      setSavingKipay(false);
    }
  };

  const saveResend = async (e) => {
    e.preventDefault();
    setResendError(null);
    setSavingResend(true);
    try {
      const res = await api('/api/admin/resend', { method: 'POST', body: resendForm });
      setIntegration((prev) => ({ ...prev, resend: res.resend }));
      setResendForm({ api_key: '', from_email: '' });
      setToast('Kredensial Resend disimpan di database. Langsung aktif tanpa restart.');
    } catch (err) {
      setResendError(err.message);
    } finally {
      setSavingResend(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    const username = form.username.trim();
    const passwordFilled = form.next.length > 0;
    const usernameChanged = username !== loginName;

    if (!passwordFilled && !usernameChanged) return setError('Isi password baru atau ubah username dulu.');
    if (username.length < 3) return setError('Username minimal 3 karakter.');
    if (passwordFilled && form.next !== form.confirm) return setError('Konfirmasi password tidak sama.');
    if (passwordFilled && form.next.length < 8) return setError('Password baru minimal 8 karakter.');

    setSaving(true);
    try {
      const res = await api('/api/admin/password', {
        method: 'POST',
        body: { current: form.current, username, next: form.next }
      });
      setLoginName(res.admin.username);
      setForm({ current: '', username: res.admin.username, next: '', confirm: '' });
      setToast(
        passwordFilled && usernameChanged
          ? 'Username dan password admin berhasil diganti.'
          : passwordFilled
            ? 'Password admin berhasil diganti.'
            : 'Username admin berhasil diganti.'
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const kipay = integration?.kipay;
  const webhookUrl =
    kipay && typeof window !== 'undefined'
      ? `${integration?.public_url || window.location.origin}${kipay.webhook_path}`
      : kipay?.webhook_path;

  return (
    <>
      <Toast message={toast} onClose={() => setToast(null)} />

      <div className="admin-cols">
        <div className="panel">
          <div className="panel-head">
            <div>
              <h3>Akun admin</h3>
              <p>
                Login sebagai <strong>{loginName}</strong> ({admin.name}).
              </p>
            </div>
          </div>
          {error && <div className="form-error">{error}</div>}
          <form onSubmit={submit}>
            <Field label="Password saat ini" required>
              <input
                className="input"
                type="password"
                value={form.current}
                onChange={(e) => setForm({ ...form, current: e.target.value })}
                autoComplete="current-password"
                required
              />
            </Field>
            <Field label="Username / email login" required hint="Dipakai untuk masuk ke dashboard admin.">
              <input
                className="input"
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                autoComplete="username"
                required
              />
            </Field>
            <Field label="Password baru" hint="Minimal 8 karakter. Kosongkan bila hanya ingin mengganti username.">
              <input
                className="input"
                type="password"
                value={form.next}
                onChange={(e) => setForm({ ...form, next: e.target.value })}
                autoComplete="new-password"
              />
            </Field>
            <Field label="Ulangi password baru" hint="Wajib bila password baru diisi.">
              <input
                className="input"
                type="password"
                value={form.confirm}
                onChange={(e) => setForm({ ...form, confirm: e.target.value })}
                autoComplete="new-password"
              />
            </Field>
            <button className="btn" type="submit" disabled={saving}>
              {saving ? 'Menyimpan…' : 'Simpan username & password'}
            </button>
          </form>
        </div>

        <div className="panel mb-0">
          <div className="panel-head">
            <div>
              <h3>Admin lewat email (OTP)</h3>
              <p>
                Undang email siapa pun (termasuk Gmail) jadi admin. Mereka masuk lewat halaman{' '}
                <strong>Masuk</strong> memakai password dan kode OTP yang dikirim ke email itu, lalu bisa
                membuka dashboard ini.
              </p>
            </div>
          </div>
          {inviteError && <div className="form-error">{inviteError}</div>}
          <form onSubmit={inviteAdmin}>
            <Field
              label="Email yang diundang"
              hint="Email ini harus punya akun di toko. Kalau belum, minta dia daftar dulu di halaman Daftar."
            >
              <input
                className="input"
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="nama@gmail.com"
                required
              />
            </Field>
            <button className="btn" type="submit" disabled={savingInvite}>
              {savingInvite ? 'Menyimpan…' : 'Undang jadi admin'}
            </button>
          </form>
          {admins?.otp_enabled === false && (
            <p className="small muted mt-12">
              Email OTP belum aktif. Isi kredensial Resend di atas dulu, supaya kode login bisa terkirim ke
              email yang diundang.
            </p>
          )}
          <div className="mt-12">
            {admins?.invited?.length ? (
              admins.invited.map((row) => (
                <div className="summary-row" key={row.email}>
                  <span className="mono small">{row.email}</span>
                  <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {row.user_id ? (
                      <Badge tone="success">Punya akun</Badge>
                    ) : (
                      <Badge tone="warn">Belum daftar</Badge>
                    )}
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => removeAdmin(row.email)}
                    >
                      Hapus akses
                    </button>
                  </span>
                </div>
              ))
            ) : (
              <p className="small muted">Belum ada email yang diundang dari dashboard.</p>
            )}
          </div>
          <div className="mt-12">
            <p className="small strong" style={{ marginBottom: 6 }}>
              Login cadangan (username &amp; password)
            </p>
            {admins?.password_admins?.length ? (
              admins.password_admins.map((row) => (
                <div className="summary-row" key={row.id}>
                  <span className="mono small">{row.username}</span>
                  <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <Badge tone="muted">Password</Badge>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => removePasswordAdmin(row.id, row.username)}
                    >
                      Hapus
                    </button>
                  </span>
                </div>
              ))
            ) : (
              <p className="small muted">
                Tidak ada login cadangan. Semua admin masuk lewat email + OTP.
              </p>
            )}
            <p className="small muted mt-8">
              Login ini terhapus otomatis setelah admin email berhasil masuk lewat OTP.
            </p>
          </div>
          {admins?.from_env?.length ? (
            <p className="small muted mt-12">
              Dari <span className="mono">ADMIN_EMAILS</span> di server: {admins.from_env.join(', ')} — ubah
              lewat file <span className="mono">.env</span>.
            </p>
          ) : null}
          {admins && admins.primary_ready === false ? (
            <p className="small muted mt-12">
              Admin pertama wajib <span className="mono">{admins.primary_email}</span>. Minta email itu login
              lewat OTP dulu sebelum mengundang admin lain.
            </p>
          ) : null}
        </div>

        <div className="stack">
          <div className="panel mb-0">
            <div className="panel-head">
              <div>
                <h3>Email OTP (Resend)</h3>
                <p>Kredensial hanya dibaca di server, tidak pernah dikirim ke browser.</p>
              </div>
            </div>
            <div className="summary-row">
              <span>Status Resend</span>
              <span>
                {integration?.resend?.enabled ? (
                  <Badge tone="success">Aktif</Badge>
                ) : (
                  <Badge tone="warn">Belum dikonfigurasi</Badge>
                )}
              </span>
            </div>
            <div className="summary-row">
              <span>Email pengirim</span>
              <span className="mono small">{integration?.resend?.from_email || '—'}</span>
            </div>
            <div className="summary-row">
              <span>API key tersimpan</span>
              <span className="mono small">{integration?.resend?.api_key_hint || '—'}</span>
            </div>
            <div className="summary-row">
              <span>Disimpan di</span>
              <span>{integration?.resend?.stored_in_database ? 'Database (bisa diubah di sini)' : 'Environment server'}</span>
            </div>
            {resendError && <div className="form-error">{resendError}</div>}
            <form onSubmit={saveResend} className="mt-12">
              <Field label="API key Resend" hint={integration?.resend?.api_key_hint ? `Tersimpan: ${integration.resend.api_key_hint}. Kosongkan bila tidak diubah.` : 'Diawali re_.'}>
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={resendForm.api_key}
                  onChange={(e) => setResendForm({ ...resendForm, api_key: e.target.value })}
                  placeholder="re_…"
                />
              </Field>
              <Field label="Email pengirim" hint="Harus terverifikasi di Resend. Kosongkan untuk pakai default.">
                <input
                  className="input"
                  type="email"
                  value={resendForm.from_email}
                  onChange={(e) => setResendForm({ ...resendForm, from_email: e.target.value })}
                  placeholder="noreply@topnusa.biz.id"
                />
              </Field>
              <button className="btn" type="submit" disabled={savingResend}>
                {savingResend ? 'Menyimpan…' : 'Simpan kredensial Resend'}
              </button>
            </form>
          </div>

          <div className="panel mb-0">
            <div className="panel-head">
              <div>
                <h3>Pembayaran QRIS (KiPay)</h3>
                <p>Kredensial hanya dibaca di server, tidak pernah dikirim ke browser.</p>
              </div>
            </div>
            <div className="summary-row">
              <span>Status KiPay</span>
              <span>
                {kipay?.enabled ? (
                  <Badge tone="success">Aktif</Badge>
                ) : (
                  <Badge tone="warn">Belum dikonfigurasi</Badge>
                )}
              </span>
            </div>
            <div className="summary-row">
              <span>Skema API</span>
              <span>{kipay?.mode === 'snap' ? 'SNAP' : kipay?.mode === 'direct' ? 'Direct' : '—'}</span>
            </div>
            <div className="summary-row">
              <span>Base URL</span>
              <span className="mono small">{kipay?.base_url || '—'}</span>
            </div>
            <div className="summary-row">
              <span>Webhook secret</span>
              <span>
                {kipay?.webhook_secret_configured ? (
                  <Badge tone="success">Terpasang</Badge>
                ) : (
                  <Badge tone="warn">Belum diisi</Badge>
                )}
              </span>
            </div>
            <div className="summary-row">
              <span>URL webhook</span>
              <span className="mono small" style={{ textAlign: 'right', maxWidth: '60%' }}>
                {webhookUrl || '—'}
              </span>
            </div>
            <div className="summary-row">
              <span>API key tersimpan</span>
              <span className="mono small">{kipay?.api_key_hint || '—'}</span>
            </div>
            <div className="summary-row">
              <span>Disimpan di</span>
              <span>{kipay?.stored_in_database ? 'Database (bisa diubah di sini)' : 'Environment server'}</span>
            </div>

            {kipayError && <div className="form-error">{kipayError}</div>}
            <form onSubmit={saveKipay} className="mt-12">
              <Field
                label="API key KiPay (skema Direct)"
                hint={kipay?.api_key_hint ? `Tersimpan: ${kipay.api_key_hint}. Kosongkan bila tidak diubah.` : 'Diawali qpg_ atau apg_.'}
              >
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={kipayForm.api_key}
                  onChange={(e) => setKipayForm({ ...kipayForm, api_key: e.target.value })}
                  placeholder="qpg_pub_…"
                />
              </Field>
              <Field label="Client Key SNAP" hint="Diawali kpc_. Isi bersama Client Secret untuk memakai SNAP.">
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={kipayForm.snap_client_key}
                  onChange={(e) => setKipayForm({ ...kipayForm, snap_client_key: e.target.value })}
                  placeholder={kipay?.snap_client_key_hint || 'kpc_…'}
                />
              </Field>
              <Field label="Client Secret SNAP">
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={kipayForm.snap_client_secret}
                  onChange={(e) => setKipayForm({ ...kipayForm, snap_client_secret: e.target.value })}
                  placeholder="kps_…"
                />
              </Field>
              <Field label="Webhook secret" hint="Dari Dashboard → Projects → Webhook URL.">
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={kipayForm.webhook_secret}
                  onChange={(e) => setKipayForm({ ...kipayForm, webhook_secret: e.target.value })}
                  placeholder={kipay?.webhook_secret_hint || 'whsec_…'}
                />
              </Field>
              <Field label="Base URL" hint={`Kosongkan untuk memakai ${kipay?.base_url || 'https://api.kipay.biz.id'}.`}>
                <input
                  className="input"
                  value={kipayForm.base_url}
                  onChange={(e) => setKipayForm({ ...kipayForm, base_url: e.target.value })}
                  placeholder={kipay?.base_url || 'https://api.kipay.biz.id'}
                />
              </Field>
              <button className="btn" type="submit" disabled={savingKipay}>
                {savingKipay ? 'Menyimpan…' : 'Simpan kredensial'}
              </button>
            </form>
            <p className="small muted mt-12">
              Nilai disimpan di database server dan tidak pernah dikirim ke browser. Cukup isi
              salah satu skema: Direct (API key) atau SNAP (Client Key + Secret).
            </p>
          </div>

          <div className="panel mb-0">
            <div className="panel-head">
              <div>
                <h3>Kontak toko</h3>
                <p>Nomor WhatsApp yang dipakai pelanggan untuk konfirmasi.</p>
              </div>
            </div>
            <div className="info-box">
              <div className="strong">{integration?.whatsapp_admin || 'Belum diatur'}</div>
              <div className="small muted">Diatur lewat variabel ADMIN_WHATSAPP di server.</div>
            </div>
            <p className="small muted mt-12">
              Toko tidak memakai transfer bank. Semua pembayaran melalui QRIS KiPay.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
