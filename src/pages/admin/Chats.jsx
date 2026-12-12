import { useEffect, useRef, useState } from 'react';
import { api, dateID } from '../../lib/api.js';
import { Icon } from '../../components/Icons.jsx';
import { ErrorState, Spinner } from '../../components/ui.jsx';

export default function Chats() {
  const [chats, setChats] = useState(null);
  const [q, setQ] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef(null);
  const qRef = useRef('');

  const loadList = async (term = q) => {
    try {
      const data = await api(`/api/admin/chats?q=${encodeURIComponent(term)}`);
      setChats(data.chats || []);
    } catch (err) {
      setError(err.message);
    }
  };

  const loadChat = async (userId) => {
    try {
      const data = await api(`/api/admin/chats/${userId}`);
      setSelected(data);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    qRef.current = q;
    const timer = setTimeout(() => loadList(q), 250);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    loadList();
    const timer = setInterval(() => loadList(qRef.current), 6000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selectedId) return undefined;
    loadChat(selectedId);
    const timer = setInterval(() => loadChat(selectedId), 5000);
    return () => clearInterval(timer);
  }, [selectedId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [selected?.messages?.length]);

  const send = async (e) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || sending || !selectedId) return;
    setSending(true);
    setError(null);
    try {
      await api(`/api/admin/chats/${selectedId}/messages`, { method: 'POST', body: { body } });
      setText('');
      await loadChat(selectedId);
      await loadList();
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  if (error && !chats) return <ErrorState message={error} />;
  if (!chats) return <Spinner label="Memuat daftar akun…" />;

  return (
    <>
      <div className="page-head">
        <h1>Live chat</h1>
        <p>
          Pilih akun pelanggan untuk membuka percakapan. Gambar/video tidak lagi dikirim lewat chat: pelanggan mengirimnya
          lewat email dengan kode unik akun (tertera di setiap akun), lalu admin mencocokkan kodenya.
        </p>
      </div>

      {error && <div className="form-error">{error}</div>}

      <div className="chat-admin">
        <div className="card chat-accounts">
          <div className="chat-search">
            <Icon name="search" size={15} />
            <input
              className="input"
              placeholder="Cari nama, email, atau kode akun…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <div className="chat-account-list">
            {chats.length === 0 ? (
              <div className="small muted" style={{ padding: 14 }}>
                Tidak ada akun yang cocok.
              </div>
            ) : (
              chats.map((c) => (
                <button
                  key={c.user_id}
                  type="button"
                  className={`chat-account ${selectedId === c.user_id ? 'active' : ''}`}
                  onClick={() => setSelectedId(c.user_id)}
                >
                  <span className="brand-tile" style={{ width: 34, height: 34, flexShrink: 0 }}>
                    <Icon name="user" size={16} />
                  </span>
                  <span className="chat-account-main">
                    <span className="chat-account-name">
                      {c.name || c.email}
                      {c.admin_unread > 0 && <span className="chat-unread">{c.admin_unread}</span>}
                    </span>
                    <span className="chat-account-email">{c.email}</span>
                    <span className="chat-account-email" style={{ fontFamily: 'ui-monospace, monospace' }}>
                      {c.chat_code || '—'}
                    </span>
                    <span className="chat-account-preview">
                      {c.last_message_preview || 'Belum ada chat'}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="card chat-panel">
          {!selected ? (
            <div className="chat-empty">
              <Icon name="chat" size={30} />
              <p>Pilih akun di sebelah kiri untuk mulai membalas live chat.</p>
            </div>
          ) : (
            <>
              <div className="chat-head">
                <div>
                  <strong>{selected.user.name || selected.user.email}</strong>
                  <div className="small muted">{selected.user.email}</div>
                  <div className="small muted" style={{ fontFamily: 'ui-monospace, monospace' }}>
                    Kode unik: <strong>{selected.user.chat_code || '—'}</strong>
                  </div>
                </div>
                <span className="badge badge-info">Akun #{selected.user.id}</span>
              </div>

              <div className="chat-thread">
                {selected.messages.length === 0 ? (
                  <div className="chat-empty">
                    <Icon name="chat" size={26} />
                    <p>Belum ada pesan dari akun ini. Kamu bisa memulai percakapan.</p>
                  </div>
                ) : (
                  selected.messages.map((m) => (
                    <div key={m.id} className={`chat-msg ${m.sender === 'admin' ? 'is-user' : 'is-admin'}`}>
                      <div className="chat-bubble">
                        {m.body && <div className="chat-text">{m.body}</div>}
                      </div>
                      <div className="chat-meta">
                        {m.sender === 'admin' ? 'Kamu (admin)' : selected.user.name || 'Pelanggan'} ·{' '}
                        {dateID(m.created_at)}
                      </div>
                    </div>
                  ))
                )}
                <div ref={bottomRef} />
              </div>

              <form className="chat-form" onSubmit={send}>
                <textarea
                  className="input"
                  rows={2}
                  maxLength={2000}
                  placeholder={`Balas ${selected.user.name || selected.user.email}…`}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <div className="chat-actions">
                  <button className="btn" type="submit" disabled={sending || !text.trim()}>
                    {sending ? 'Mengirim…' : 'Kirim'}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </>
  );
}
