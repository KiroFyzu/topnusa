import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icons.jsx';
import { Spinner } from '../components/ui.jsx';
import { api, rupiah } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useSeo } from '../lib/seo.js';
import './AiPrivat.css';

const LOGIN_URL = '/masuk?next=%2Fai-privat';
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const AiReply = lazy(() => import('./AiReply.jsx'));

const providerDetails = new Map([
  ['OpenAI', ['OpenAI', 'GPT']],
  ['Claude', ['Anthropic', 'Claude']],
  ['GLM', ['Zhipu AI', 'GLM']],
  ['Google', ['Google', 'Gemini / Gemma']],
  ['Kimi', ['Moonshot AI', 'Kimi']],
  ['Grok', ['xAI', 'Grok']]
]);

const providerOf = (model) => model.brand || 'Lainnya';
const providerLabel = (provider) => {
  const details = providerDetails.get(provider);
  return details ? `${details[0]} (${details[1]})` : provider;
};

async function prepareImage(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
    throw new Error('Pilih gambar PNG, JPG, atau WebP.');
  }
  if (file.size > 5 * 1024 * 1024) throw new Error('Ukuran gambar maksimal 5 MB.');

  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  try {
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  const image = canvas.toDataURL('image/webp', 0.82);
  if (image.split(',')[1].length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3) - 2) {
    throw new Error('Gambar terlalu besar setelah diproses.');
  }
  return image;
}

export default function AiPrivat() {
  const { loading, user, admin } = useAuth();
  useSeo({ title: 'AI Privat', noindex: true });
  if (loading) return <Spinner label="Memeriksa akun…" />;
  return <AiChat key={JSON.stringify([user?.id, admin?.id, Boolean(admin)])} hasUser={Boolean(user)} />;
}

function AiChat({ hasUser }) {
  const [meta, setMeta] = useState(null);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [messages, setMessages] = useState([]);
  const [modelId, setModelId] = useState('');
  const [provider, setProvider] = useState('');
  const [search, setSearch] = useState('');
  const [text, setText] = useState('');
  const [image, setImage] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [sending, setSending] = useState(false);
  const [resetting, setResetting] = useState(false);
  const thread = useRef(null);
  const attachment = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    Promise.all([
      api('/api/ai-private/meta', options),
      hasUser ? api('/api/ai-private/history', options) : Promise.resolve(null)
    ]).then(([info, history]) => {
      if (controller.signal.aborted) return;
      setMeta(info);
      setMessages(history?.messages || []);
      const models = info.models || [];
      const preferred = models.find((model) => model.id === 'gpt-5.4' && !model.plan)
        || models.find((model) => !model.plan && !model.agent)
        || models.find((model) => !model.plan);
      setModelId(preferred?.id || '');
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [hasUser, reload]);

  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [messages, sending]);

  const models = meta?.models || [];
  const providers = [...new Set(models.map(providerOf))].sort((a, b) =>
    providerLabel(a).localeCompare(providerLabel(b), 'id')
  );
  const model = models.find((item) => item.id === modelId);
  const query = search.trim().toLowerCase();
  const matchesSearch = (item) => {
    const brand = providerOf(item);
    const company = providerDetails.get(brand)?.[0] || '';
    return `${item.id} ${brand} ${company}`.toLowerCase().includes(query);
  };
  const visibleModels = models.filter((item) => (!provider || providerOf(item) === provider) && matchesSearch(item));
  const modelOptions = visibleModels.includes(model) || !model ? visibleModels : [model, ...visibleModels];
  const balance = meta?.balance ?? 0;
  const busy = sending || resetting;
  const canCompose = meta?.logged_in && meta.enabled && model && !model.plan && !busy;
  const canSend = canCompose && !preparing && (text.trim() || image) && (!image || model.vision);

  function changeProvider(event) {
    const next = event.target.value;
    setProvider(next);
    if (model && (!next || providerOf(model) === next)) return;
    const available = models.filter((item) => !item.plan && (!next || providerOf(item) === next));
    setModelId((available.find(matchesSearch) || available[0])?.id || '');
  }

  async function attach(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setPreparing(true);
    setError('');
    try {
      setImage(await prepareImage(file));
    } catch (err) {
      setError(err.message);
    } finally {
      setPreparing(false);
    }
  }

  async function send(event) {
    event.preventDefault();
    if (!canSend) return;
    const content = text.trim() || 'Tolong jelaskan gambar ini.';
    const prompt = { role: 'user', content };
    setSending(true);
    setError('');
    setNotice('');
    try {
      const reply = await api('/api/ai-private/chat', {
        method: 'POST',
        body: {
          model: model.id,
          messages: [...messages.slice(-11), prompt].map(({ role, content }) => ({ role, content })),
          image: image || undefined
        }
      });
      setMessages((current) => [...current, {
        ...prompt, image_url: reply.image_url || image
      }, { role: 'assistant', content: reply.reply }]);
      setText('');
      setImage('');
      if (reply.balance != null) {
        setMeta((current) => ({ ...current, balance: reply.balance }));
        setNotice(`Biaya chat ${rupiah(reply.price)}. Sisa saldo ${rupiah(reply.balance)}.`);
      }
    } catch (err) {
      if (err.data?.balance != null) setMeta((current) => ({ ...current, balance: err.data.balance }));
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  async function reset() {
    if (busy || !messages.length || !window.confirm('Hapus riwayat chat AI Privat?')) return;
    setResetting(true);
    setError('');
    setNotice('');
    try {
      if (hasUser) await api('/api/ai-private/reset', { method: 'POST' });
      setMessages([]);
      setNotice('Riwayat chat dihapus.');
    } catch (err) {
      setError(err.message);
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="container ai-private">
      <h1>AI Privat</h1>
      {!meta ? (
        error ? (
          <div className="form-error" role="alert">
            {error}{' '}
            <button className="btn btn-soft btn-sm" onClick={() => { setError(''); setReload(reload + 1); }}>
              Coba lagi
            </button>
          </div>
        ) : <Spinner label="Memuat AI Privat…" />
      ) : (
        <div className="ai-private-layout mt-16">
          <section className="card chat-card" aria-label="Chat AI Privat">
            <div className="chat-head">
              <div>
                <strong>{model?.id || 'Chat AI'}</strong>
                <div className="small muted">
                  {meta.admin_free ? 'Akses admin bebas biaya' : model && `${rupiah(model.price)} per chat`}
                </div>
              </div>
              {meta.logged_in && (
                <button className="btn btn-soft btn-sm" onClick={reset} disabled={busy || !messages.length}>
                  Hapus riwayat
                </button>
              )}
            </div>
            <div className="chat-thread" ref={thread} role="log" aria-label="Riwayat chat">
              {!meta.logged_in ? (
                <div className="chat-empty">
                  <p>Masuk dengan akun yang dipakai untuk membeli paket AI Privat.</p>
                  <Link className="btn" to={LOGIN_URL}>Masuk</Link>
                </div>
              ) : !messages.length && (
                <div className="chat-empty"><p>Tulis pesan untuk memulai chat.</p></div>
              )}
              {messages.map((message, index) => (
                <div className={`chat-msg ${message.role === 'user' ? 'is-user' : 'is-admin'}`} key={index}>
                  <div className="chat-bubble">
                    {message.image_url && <img className="ai-private-image" src={message.image_url} alt="Lampiran chat" />}
                    {message.role === 'assistant' ? (
                      <Suspense fallback={message.content}>
                        <AiReply content={message.content} />
                      </Suspense>
                    ) : message.content}
                  </div>
                </div>
              ))}
              {sending && <div className="chat-msg is-admin"><div className="chat-bubble">AI sedang menulis…</div></div>}
            </div>
            {meta.logged_in && (
              <form className="ai-private-form" onSubmit={send}>
                {!meta.enabled && <p className="small muted">Layanan AI sedang tidak aktif.</p>}
                {error && <div className="form-error" role="alert">{error}</div>}
                {image && (
                  <div className="ai-private-preview">
                    <img className="ai-private-image" src={image} alt="Pratinjau lampiran" />
                    <button className="btn btn-soft btn-sm" type="button" disabled={busy} onClick={() => setImage('')}>
                      Hapus gambar
                    </button>
                    {!model?.vision && <small>Pilih model yang mendukung gambar untuk mengirim lampiran ini.</small>}
                  </div>
                )}
                <textarea
                  className="input" aria-label="Pesan" placeholder="Tulis pesan…" rows={3} maxLength={4000}
                  value={text} onChange={(event) => setText(event.target.value)} disabled={!canCompose}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.form.requestSubmit();
                    }
                  }}
                />
                <div className="ai-private-actions">
                  <input type="file" ref={attachment} hidden accept="image/png,image/jpeg,image/webp" onChange={attach} />
                  <button
                    className="btn btn-soft btn-sm" type="button" onClick={() => attachment.current.click()}
                    disabled={!canCompose || !model?.vision || preparing}
                  >
                    <Icon name="image" size={16} /> {preparing ? 'Menyiapkan…' : 'Lampirkan gambar'}
                  </button>
                  <button className="btn btn-sm" type="submit" disabled={!canSend}>
                    {sending ? 'Mengirim…' : 'Kirim'}
                  </button>
                </div>
                {notice && <p className="small muted" role="status">{notice}</p>}
              </form>
            )}
          </section>

          <aside className="card ai-private-side">
            <h2>Model dan saldo</h2>
            {meta.logged_in && (
              <div className="ai-private-saldo">
                <span>Saldo AI</span>
                <strong>{meta.admin_free ? 'Bebas biaya' : rupiah(balance)}</strong>
              </div>
            )}
            <label htmlFor="ai-private-provider">Provider</label>
            <select
              id="ai-private-provider" className="input" value={provider}
              onChange={changeProvider} disabled={busy || !providers.length}
            >
              <option value="">Semua provider</option>
              {providers.map((item) => (
                <option key={item} value={item}>{providerLabel(item)}</option>
              ))}
            </select>
            <label htmlFor="ai-private-search">Cari model</label>
            <input
              id="ai-private-search" className="input" type="search" value={search}
              onChange={(event) => setSearch(event.target.value)} placeholder="Contoh: Gemini"
            />
            <label htmlFor="ai-private-model">Pilih model</label>
            <select
              id="ai-private-model" className="input" value={modelId}
              onChange={(event) => setModelId(event.target.value)} disabled={busy || !modelOptions.length}
            >
              {!modelId && <option value="">Belum ada model aktif</option>}
              {modelOptions.map((item) => (
                <option key={item.id} value={item.id} disabled={Boolean(item.plan)}>
                  {item.id} · {item.plan ? `Perlu plan ${item.plan}` : `${rupiah(item.price)}/chat`}
                  {item.vision ? ' · Gambar' : ''}
                </option>
              ))}
            </select>
            {!meta.admin_free && (
              <Link className="btn btn-sm" to={`/produk/${meta.product_slug || 'langganan-ai'}`}>
                Beli paket {rupiah(meta.package_price)}
              </Link>
            )}
            <div className="ai-private-models">
              <table>
                <caption>Perkiraan chat per paket</caption>
                <thead><tr><th scope="col">Model</th><th scope="col">Harga</th><th scope="col">Chat</th></tr></thead>
                <tbody>
                  {visibleModels.map((item) => (
                    <tr key={item.id}>
                      <td>{item.id}</td>
                      <td>{item.plan ? '—' : rupiah(item.price)}</td>
                      <td>{item.plan ? '—' : item.chats}</td>
                    </tr>
                  ))}
                  {!visibleModels.length && <tr><td colSpan={3}>Model tidak ditemukan.</td></tr>}
                </tbody>
              </table>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
