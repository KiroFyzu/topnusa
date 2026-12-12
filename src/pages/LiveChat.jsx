import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { api, dateID } from '../lib/api.js';
import { Icon } from '../components/Icons.jsx';
import { Spinner } from '../components/ui.jsx';

// Alasan pengiriman gambar yang bisa dipilih pelanggan sebelum membuka Gmail.
const GMAIL_REASONS = [
  'Bukti transfer pembayaran',
  'Konfirmasi pesanan',
  'Kendala akun atau login',
  'Garansi atau klaim',
  'Lainnya'
];

export default function LiveChat() {
  const { user, loading } = useAuth();
  const [params] = useSearchParams();
  const next = params.get('next') || '/bantuan/live-chat';
  const [messages, setMessages] = useState(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [chatCode, setChatCode] = useState('');
  const [supportEmail, setSupportEmail] = useState('');
  const [reason, setReason] = useState(GMAIL_REASONS[0]);
  const bottomRef = useRef(null);

  const load = async () => {
    try {
      const data = await api('/api/chat');
      setMessages(data.messages || []);
      setChatCode(data.user?.chat_code || '');
      setSupportEmail(data.support_email || '');
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    if (!user) return undefined;
    load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [user]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages?.length]);

  const send = async (e) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      await api('/api/chat/messages', { method: 'POST', body: { body } });
      setText('');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  // Template email: pelanggan tinggal lampirkan gambarnya lalu kirim.
  // mailto dipakai supaya di HP langsung membuka aplikasi Gmail (bila jadi
  // aplikasi email bawaan). Tautan web disediakan untuk yang memakai browser.
  const mailSubject = `Gambar untuk TopNusa - ${chatCode || 'kode akun'}`;
  const mailBody = [
    'Halo Admin TopNusa',
    `Ini Gambar Yang Ingin Saya Kirimkan untuk ${reason}`,
    `Kode Unik Saya: ${chatCode || '-'}`,
    'Berikut Gambar Saya'
  ].join('\n');
  const mailQuery = `su=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`;
  const gmailAppLink = `mailto:${encodeURIComponent(supportEmail || '')}?${mailQuery}`;
  const gmailWebLink = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(
    supportEmail || ''
  )}&${mailQuery}`;

  if (loading) return <Spinner label="Memeriksa akun…" />;

  if (!user) {
    return (
      <div className="container">
        <div className="page-head">
          <h1>Live chat</h1>
          <p>Masuk dulu supaya admin tahu akun dan pesananmu.</p>
        </div>
        <div className="card" style={{ padding: 22, maxWidth: 520 }}>
          <p className="small muted" style={{ marginBottom: 14 }}>
            Live chat terhubung dengan akun TopNusa kamu. Setelah masuk, kamu bisa langsung mengirim pesan ke admin.
          </p>
          <Link to={`/masuk?next=${encodeURIComponent(next)}`} className="btn btn-block">
            <Icon name="user" size={16} /> Masuk untuk live chat
          </Link>
          <p className="small muted mt-12">
            Belum punya akun? <Link to={`/daftar?next=${encodeURIComponent(next)}`}>Daftar dulu</Link>.
          </p>
        </div>
        <div style={{ height: 34 }} />
      </div>
    );
  }

  return (
    <div className="container">
      <div className="page-head">
        <h1>Live chat dengan admin</h1>
        <p>Kirim pertanyaanmu langsung di kolom bawah. Admin membalas di halaman ini juga.</p>
      </div>

      <div className="card" style={{ padding: 16, marginBottom: 14 }}>
        <strong style={{ display: 'block', marginBottom: 6 }}>Kirim gambar atau video lewat email</strong>
        <p className="small muted" style={{ marginBottom: 10 }}>
          Live chat hanya untuk teks. Untuk mengirim gambar/video (bukti transfer, tangkapan layar, dsb), kirim email ke{' '}
          <strong>{supportEmail || '…'}</strong> dan tulis kode unik akunmu di subjek atau isi email:
        </p>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            padding: '8px 12px',
            borderRadius: 10,
            border: '1px dashed var(--border, #cbd5e1)',
            fontFamily: 'ui-monospace, monospace',
            fontSize: 16,
            fontWeight: 700,
            letterSpacing: 1
          }}
        >
          {chatCode || 'memuat kode…'}
        </div>
        <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <label className="small muted" htmlFor="alasan-gambar">
            Gambar ini untuk
          </label>
          <select
            id="alasan-gambar"
            className="input"
            style={{ maxWidth: 260 }}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          >
            {GMAIL_REASONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <a className="btn btn-sm" href={gmailAppLink}>
            Buka Gmail &amp; kirim foto
          </a>
          <a className="small muted" href={gmailWebLink} target="_blank" rel="noopener noreferrer">
            atau buka Gmail di browser
          </a>
        </div>
        <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>
          Kode ini khusus akunmu, jadi admin bisa mencocokkan lampiran yang masuk. Gmail akan terbuka dengan pesan yang
          sudah terisi — tinggal lampirkan gambarnya lalu kirim.
        </p>
      </div>

      <div className="card chat-card">
        <div className="chat-head">
          <div>
            <strong>Admin TopNusa</strong>
            <div className="small muted">Layanan 08.00 – 22.00 WIB</div>
          </div>
          <span className="badge badge-info">Live chat</span>
        </div>

        <div className="chat-thread">
          {messages === null ? (
            <div className="state-block" role="status">
              <span className="spinner" />
              <p>Memuat percakapan…</p>
            </div>
          ) : messages.length === 0 ? (
            <div className="chat-empty">
              <Icon name="chat" size={28} />
              <p>Belum ada pesan. Tulis pertanyaanmu, admin akan membalas di sini.</p>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className={`chat-msg ${m.sender === 'user' ? 'is-user' : 'is-admin'}`}>
                <div className="chat-bubble">
                  {m.body && <div className="chat-text">{m.body}</div>}
                </div>
                <div className="chat-meta">
                  {m.sender === 'user' ? 'Kamu' : 'Admin'} · {dateID(m.created_at)}
                </div>
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>

        {error && <div className="form-error">{error}</div>}

        <form className="chat-form" onSubmit={send}>
          <textarea
            className="input"
            rows={2}
            maxLength={2000}
            placeholder="Tulis pesan untuk admin…"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="chat-actions">
            <button className="btn" type="submit" disabled={sending || !text.trim()}>
              {sending ? 'Mengirim…' : 'Kirim'}
            </button>
          </div>
        </form>
      </div>

      <p className="small muted mt-16">
        <Link to="/bantuan">← Kembali ke pusat bantuan</Link>
      </p>
      <div style={{ height: 34 }} />
    </div>
  );
}
