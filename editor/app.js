const DB_NAME = 'topnusa';
const DB_VER = 2;
const TRACKS = [
  { id: 'video', label: 'Video' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'text', label: 'Teks' },
  { id: 'audio', label: 'Audio' },
  { id: 'audio2', label: 'Audio 2' }
];
const TRACK_ORDER = { video: 0, overlay: 1, text: 2, audio: 3, audio2: 4 };

let db = null;
let projects = [];
let clips = [];
let currentProjectId = null;
let activeId = null;
let deferredInstall = null;
let aspectRatio = '16:9';
let masterTime = 0;
let isPlaying = false;
let rafId = null;
let lastFrameTs = 0;
let timelineZoom = 60;
let snapEnabled = true;
let fps = 30;
let selectedIds = new Set();
let headDrag = null;
let tapSeek = null;
const HEADER_W = 104;
let trackState = defaultTrackState();
let exporting = false;
let exportTimer = null;
let exportRecorder = null;
let undoStack = [];
let redoStack = [];
let pendingHistory = null;
let copiedProps = null;
let saveTimer = null;
let accessData = null;
let ownerId = 'local';
let importAccept = 'video/*,image/*,audio/*';
let audioCtx = null;
let audioDest = null;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ----------------------------- IndexedDB ----------------------------- */
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('clips')) d.createObjectStore('clips', { keyPath: 'id' });
    };
    req.onsuccess = (e) => { db = e.target.result; resolve(db); };
    req.onerror = (e) => reject(e);
  });
}
function dbPut(store, obj) {
  const copy = { ...obj };
  delete copy.url;
  delete copy.media;
  delete copy._chroma;
  delete copy._audioSource;
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(copy);
    tx.oncomplete = () => res();
    tx.onerror = (e) => rej(e);
  });
}
function dbGetAll(store) {
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).getAll();
    r.onsuccess = () => res(r.result || []);
    r.onerror = (e) => rej(e);
  });
}
function dbDelete(store, id) {
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    tx.oncomplete = () => res();
    tx.onerror = (e) => rej(e);
  });
}
function dbClear() {
  return new Promise((res, rej) => {
    const tx = db.transaction(['projects', 'clips'], 'readwrite');
    tx.objectStore('projects').clear();
    tx.objectStore('clips').clear();
    tx.oncomplete = () => res();
    tx.onerror = (e) => rej(e);
  });
}

/* ----------------------------- Helpers ----------------------------- */
function toast(msg) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._t);
  t._t = setTimeout(() => { t.hidden = true; }, 2600);
}
function uid() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
function fmtTime(s, decimals = 1) {
  if (!isFinite(s)) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const d = Math.floor((s % 1) * 10);
  return m + ':' + String(sec).padStart(2, '0') + (decimals ? '.' + d : '');
}
function fmtClock(s) {
  if (!isFinite(s)) s = 0;
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const cs = Math.floor((s * 100) % 100);
  return String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0') + '.' + String(cs).padStart(2, '0');
}
function frameTime() { return 1 / (fps || 30); }
function snapFrame(t) { const f = fps || 30; return Math.round((Number(t) || 0) * f) / f; }
function cloneData(v) {
  if (v instanceof Blob || v instanceof File) return v;
  if (Array.isArray(v)) return v.map(cloneData);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) out[k] = cloneData(v[k]);
    return out;
  }
  return v;
}
function clipData(c) {
  const d = { ...c };
  delete d.media;
  delete d.url;
  delete d._chroma;
  delete d._audioSource;
  return cloneData(d);
}
function mediaKind(type) {
  const t = String(type || '');
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('audio/')) return 'audio';
  return 'image';
}
function defaultTrackState() {
  return {
    video: { locked: false, hidden: false },
    overlay: { locked: false, hidden: false },
    text: { locked: false, hidden: false },
    audio: { locked: false, hidden: false },
    audio2: { locked: false, hidden: false }
  };
}

/* ----------------------------- Access / install ----------------------------- */
function showPaywall(msg) {
  const pw = $('#paywall');
  if (pw) pw.classList.remove('hidden');
  const m = $('#paywallMsg');
  if (m && msg) m.textContent = msg;
}
async function checkAccess() {
  try {
    const res = await fetch('/api/editor/access', { credentials: 'include' });
    if (res.status === 401) { showPaywall('Masuk dulu untuk memakai editor.'); return false; }
    const data = await res.json().catch(() => ({}));
    accessData = data;
    if (data && data.user_id) ownerId = 'u' + data.user_id;
    if (data && data.allowed) return true;
    showPaywall(data && data.message ? data.message : 'Akses editor belum aktif.');
    return false;
  } catch {
    showPaywall('Tidak bisa memeriksa akses. Coba lagi.');
    return false;
  }
}
function installSetup() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    const b = $('#installBtn');
    if (b) b.hidden = false;
  });
  const b = $('#installBtn');
  if (b) b.addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice;
    deferredInstall = null;
    b.hidden = true;
  });
}

/* ----------------------------- Canvas / ratio ----------------------------- */
const canvas = $('#previewCanvas');
const ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;

function parseRatio(s) {
  const p = String(s || '16:9').split(':');
  const w = parseFloat(p[0]) || 16;
  const h = parseFloat(p[1]) || 9;
  return w / h;
}
function outputSize(ratio, height = 720) {
  const h = Math.max(2, Math.round(height));
  const w = Math.round(h * parseRatio(ratio));
  return { w: w - (w % 2), h: h - (h % 2) };
}
function applyCanvasSize() {
  if (!canvas) return;
  const sz = outputSize(aspectRatio, 720);
  canvas.width = sz.w;
  canvas.height = sz.h;
  const sel = $('#aspectSelect');
  if (sel && sel.value !== aspectRatio) sel.value = aspectRatio;
  drawFrame();
  fitPreview();
}
function fitPreview() {
  if (!canvas) return;
  const stage = $('#stage');
  if (!stage) return;
  const aw = Math.max(40, stage.clientWidth - 16);
  const ah = Math.max(40, stage.clientHeight - 16);
  const r = canvas.width / canvas.height || 16 / 9;
  let w = aw, h = w / r;
  if (h > ah) { h = ah; w = h * r; }
  canvas.style.width = Math.max(40, Math.floor(w)) + 'px';
  canvas.style.height = Math.max(40, Math.floor(h)) + 'px';
}
function resizeCanvas() {
  if (exporting) return;
  applyCanvasSize();
}

/* ----------------------------- Media ----------------------------- */
function makeMedia(c) {
  if (!c.url || c.kind === 'shape' || c.kind === 'text' || c.kind === 'mesh') return null;
  let media;
  if (c.kind === 'audio') {
    media = new Audio();
    media.preload = 'metadata';
    media.volume = c.volume == null ? 1 : c.volume;
  } else if (c.kind === 'video') {
    media = document.createElement('video');
    media.preload = 'metadata';
    media.playsInline = true;
    media.muted = false;
    media.volume = c.volume == null ? 1 : c.volume;
  } else {
    media = new Image();
  }
  media.addEventListener('loadedmetadata', () => onMediaReady(c, media));
  media.addEventListener('loadeddata', () => drawFrame());
  media.addEventListener('canplay', () => drawFrame());
  media.addEventListener('error', () => drawFrame());
  media.src = c.url;
  setTimeout(() => { onMediaReady(c, media); drawFrame(); }, 0);
  return media;
}
function onMediaReady(c, media) {
  if (!media) return;
  if (c.kind === 'video' || c.kind === 'audio') {
    const dur = media.duration;
    let changed = false;
    if (isFinite(dur) && dur > 0) {
      c.sourceDuration = dur;
      if (c.end == null) {
        if (!c._durationLocked) {
          c.end = dur;
          c.duration = Math.max(0.1, (c.end - (c.start || 0)) / (c.speed || 1));
          changed = true;
        }
      }
      if (c.end != null) c.end = Math.min(c.end, dur);
    }
    if (c.kind === 'video' && c.end == null && (!isFinite(dur) || dur === 0) && !c._durationProbe) {
      c._durationProbe = true;
      const fixDuration = () => {
        const d = media.duration;
        if (isFinite(d) && d > 0) {
          c.sourceDuration = d;
          c.end = d;
          c.duration = Math.max(0.1, d / (c.speed || 1));
          renderTimeline(); renderMediaPanel(); updateTransport(); drawFrame();
        }
        media.removeEventListener('durationchange', fixDuration);
        try { media.currentTime = c.start || 0; } catch {}
      };
      media.addEventListener('durationchange', fixDuration);
      try { media.currentTime = 1e101; } catch {}
      setTimeout(() => { media.removeEventListener('durationchange', fixDuration); if (c.end == null) { try { media.currentTime = c.start || 0; } catch {} } }, 1600);
    }
    if (changed) { renderTimeline(); renderMediaPanel(); updateTransport(); }
    if (c.kind === 'video' && media.readyState >= 2) {
      const local = clipLocalTime(c, masterTime);
      try { media.currentTime = clamp(local, c.start || 0, c.end || dur || local); } catch {}
    }
  }
  connectAudio(c);
  drawFrame();
  updateTransport();
}
function connectAudio(c) {
  if (!c.media || (c.kind !== 'video' && c.kind !== 'audio') || c._audioSource) return;
  try {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      audioDest = audioCtx.createMediaStreamDestination();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const src = audioCtx.createMediaElementSource(c.media);
    src.connect(audioCtx.destination);
    src.connect(audioDest);
    c._audioSource = src;
  } catch {}
}

/* ----------------------------- Clip model ----------------------------- */
function baseClip(projectId, kind) {
  return {
    id: uid(), projectId, kind, type: kind, name: kind,
    blob: null, url: null, media: null,
    x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1,
    chromaEnabled: false, chromaColor: '#00ff00', chromaSimilarity: 0.4,
    chromaSmoothness: 0.1, chromaSpill: 0,
    start: 0, end: null, speed: 1, volume: 1,
    timelineStart: 0, duration: 5,
    zIndex: 0, track: 'video', locked: false, visible: true,
    crop: { x: 0, y: 0, w: 1, h: 1 },
    filters: { brightness: 100, contrast: 100, saturate: 100, blur: 0 },
    transition: 'none', transitionDuration: 0.4, mask: 'none',
    text: '', fontSize: 54, fontColor: '#ffffff', fontFamily: 'Plus Jakarta Sans',
    bold: true, align: 'center', keyframes: []
  };
}
function nextStart(track) {
  const list = clips.filter(c => c.track === track);
  if (!list.length) return 0;
  return Math.max(0, Math.max(...list.map(c => c.timelineStart + c.duration)) + 0.15);
}
function createClipFromFile(f, projectId) {
  const kind = mediaKind(f.type);
  const c = baseClip(projectId, kind);
  c.type = f.type || kind;
  c.name = f.name || kind;
  c.blob = f;
  c.track = kind === 'audio' ? 'audio' : 'video';
  c.zIndex = clips.length;
  c.timelineStart = nextStart(c.track);
  c.duration = 5;
  c.url = URL.createObjectURL(f);
  c.media = makeMedia(c);
  return c;
}
function createText(projectId, preset = 'body') {
  const c = baseClip(projectId, 'text');
  c.type = 'text';
  c.track = 'text';
  c.name = preset === 'title' ? 'Teks judul' : preset === 'subtitle' ? 'Teks subtitle' : 'Teks baru';
  c.text = preset === 'title' ? 'JUDUL UTAMA' : preset === 'subtitle' ? 'Teks subtitle di sini' : 'Teks baru';
  c.fontSize = preset === 'title' ? 86 : preset === 'subtitle' ? 34 : 54;
  c.y = preset === 'subtitle' ? 0.78 : 0.5;
  c.duration = 5;
  c.timelineStart = nextStart('text');
  c.zIndex = clips.length;
  return c;
}
function createShape(projectId, shape) {
  const c = baseClip(projectId, 'shape');
  c.type = 'shape';
  c.shape = shape;
  c.name = shape === 'circle' ? 'Lingkaran' : shape === 'triangle' ? 'Segitiga' : shape === 'line' ? 'Garis' : 'Kotak';
  c.track = 'overlay';
  c.color = '#ffffff';
  c.duration = 5;
  c.timelineStart = nextStart('overlay');
  c.zIndex = clips.length;
  return c;
}
function meshRest(cols, rows) {
  const pts = [];
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      pts.push({ x: cols > 1 ? col / (cols - 1) - 0.5 : 0, y: rows > 1 ? r / (rows - 1) - 0.5 : 0 });
    }
  }
  return pts;
}
function defaultMesh() {
  const cols = 5, rows = 5;
  const rest = meshRest(cols, rows);
  return {
    cols, rows, size: 380,
    colorA: '#5b8cff', colorB: '#ff4fd8',
    wire: true, wireColor: 'rgba(255,255,255,.35)',
    rest,
    poses: [{ t: 0, pts: cloneData(rest) }]
  };
}
function normalizeMesh(m) {
  m = m && typeof m === 'object' ? m : {};
  const cols = clamp(Math.round(Number(m.cols) || 5), 2, 12);
  const rows = clamp(Math.round(Number(m.rows) || 5), 2, 12);
  const count = cols * rows;
  const out = {
    cols, rows,
    size: clamp(Number(m.size) || 380, 80, 640),
    colorA: m.colorA || '#5b8cff',
    colorB: m.colorB || '#ff4fd8',
    wire: m.wire !== false,
    wireColor: m.wireColor || 'rgba(255,255,255,.35)',
    rest: Array.isArray(m.rest) && m.rest.length === count
      ? m.rest.map(p => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 }))
      : meshRest(cols, rows),
    poses: []
  };
  const src = Array.isArray(m.poses) ? m.poses : [];
  out.poses = src
    .filter(p => p && Array.isArray(p.pts) && p.pts.length === count)
    .map(p => ({ t: Math.max(0, Number(p.t) || 0), pts: p.pts.map(q => ({ x: Number(q.x) || 0, y: Number(q.y) || 0 })) }))
    .sort((a, b) => a.t - b.t);
  if (!out.poses.length) out.poses.push({ t: 0, pts: cloneData(out.rest) });
  return out;
}
function createMesh(projectId) {
  const c = baseClip(projectId, 'mesh');
  c.type = 'mesh';
  c.track = 'overlay';
  c.name = 'Mesh 2D';
  c.mesh = defaultMesh();
  c.duration = 6;
  c.timelineStart = nextStart('overlay');
  c.zIndex = clips.length;
  return c;
}
function meshLocalTime(c) {
  return clamp(masterTime - c.timelineStart, 0, c.duration);
}
function meshPoseAt(c, t) {
  const m = c.mesh;
  if (!m) return [];
  const ps = m.poses || [];
  if (!ps.length) return m.rest || [];
  const local = clamp(t - c.timelineStart, 0, c.duration);
  if (ps.length === 1 || local <= ps[0].t) return ps[0].pts;
  const last = ps[ps.length - 1];
  if (local >= last.t) return last.pts;
  for (let i = 0; i < ps.length - 1; i++) {
    const a = ps[i], b = ps[i + 1];
    if (local >= a.t && local <= b.t) {
      const span = Math.max(0.0001, b.t - a.t);
      let u = clamp((local - a.t) / span, 0, 1);
      u = u * u * (3 - 2 * u);
      return a.pts.map((p, idx) => {
        const q = b.pts[idx] || p;
        return { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u };
      });
    }
  }
  return ps[0].pts;
}
function ensureMeshPose(c) {
  const m = c.mesh;
  const lt = snapFrame(meshLocalTime(c));
  const tol = Math.max(0.03, 0.5 / (fps || 30));
  let pose = m.poses.find(p => Math.abs(p.t - lt) <= tol);
  if (!pose) {
    pose = { t: lt, pts: meshPoseAt(c, masterTime).map(p => ({ ...p })) };
    m.poses.push(pose);
    m.poses.sort((a, b) => a.t - b.t);
  }
  return pose;
}
function writeMeshPose(c, idx, pt) {
  if (!c.mesh) return;
  const pose = ensureMeshPose(c);
  if (pose.pts[idx]) pose.pts[idx] = { x: pt.x, y: pt.y };
}
function hydrateClip(data) {
  const c = { ...data };
  if (!c.kind) {
    c.kind = c.type === 'shape' ? 'shape' : c.type === 'text' ? 'text' : c.type === 'mesh' ? 'mesh' : mediaKind(c.type);
  }
  if (c.kind === 'mesh') c.mesh = normalizeMesh(c.mesh);
  c.track = c.track || (c.kind === 'audio' ? 'audio' : c.kind === 'text' ? 'text' : (c.kind === 'shape' || c.kind === 'mesh') ? 'overlay' : 'video');
  c.x = c.x == null ? 0.5 : c.x;
  c.y = c.y == null ? 0.5 : c.y;
  c.scale = c.scale == null ? 1 : c.scale;
  c.rotation = c.rotation || 0;
  c.opacity = c.opacity == null ? 1 : c.opacity;
  c.chromaEnabled = !!c.chromaEnabled;
  c.chromaColor = c.chromaColor || '#00ff00';
  c.chromaSimilarity = c.chromaSimilarity == null ? 0.4 : c.chromaSimilarity;
  c.chromaSmoothness = c.chromaSmoothness == null ? 0.1 : c.chromaSmoothness;
  c.chromaSpill = c.chromaSpill || 0;
  c.start = Number(c.start) || 0;
  c.end = c.end == null ? null : Number(c.end);
  c.speed = Number(c.speed) || 1;
  c.volume = c.volume == null ? 1 : Number(c.volume);
  c.timelineStart = Math.max(0, Number(c.timelineStart) || 0);
  c.duration = Math.max(0.1, Number(c.duration) || 5);
  c.zIndex = Number(c.zIndex) || 0;
  c.locked = !!c.locked;
  c.visible = c.visible !== false;
  c.crop = { x: 0, y: 0, w: 1, h: 1, ...(c.crop || {}) };
  c.filters = { brightness: 100, contrast: 100, saturate: 100, blur: 0, ...(c.filters || {}) };
  c.transition = c.transition || 'none';
  c.transitionDuration = c.transitionDuration == null ? 0.4 : Number(c.transitionDuration);
  c.mask = c.mask || 'none';
  c.text = c.text == null ? c.name || 'Teks' : c.text;
  c.fontSize = Number(c.fontSize) || 54;
  c.fontColor = c.fontColor || '#ffffff';
  c.fontFamily = c.fontFamily || 'Plus Jakarta Sans';
  c.bold = c.bold !== false;
  c.align = c.align || 'center';
  c.scaleX = c.scaleX == null ? (c.scale == null ? 1 : Number(c.scale)) : Number(c.scaleX);
  c.scaleY = c.scaleY == null ? (c.scale == null ? 1 : Number(c.scale)) : Number(c.scaleY);
  c.anchorX = c.anchorX == null ? 0.5 : Number(c.anchorX);
  c.anchorY = c.anchorY == null ? 0.5 : Number(c.anchorY);
  c.maskRect = { x: 0.5, y: 0.5, w: 1, h: 1, ...(c.maskRect || {}) };
  c.maskFeather = Number(c.maskFeather) || 0;
  c.fadeIn = Number(c.fadeIn) || 0;
  c.fadeOut = Number(c.fadeOut) || 0;
  c.motionBlur = Number(c.motionBlur) || 0;
  c.shake = Number(c.shake) || 0;
  migrateKeyframes(c);
  c.url = c.blob ? URL.createObjectURL(c.blob) : (c.url || null);
  c.media = makeMedia(c);
  return c;
}
function getActive() { return clips.find(c => c.id === activeId) || null; }
function releaseClips() {
  clips.forEach(c => {
    if (c._audioSource) {
      try { c._audioSource.disconnect(); } catch {}
      c._audioSource = null;
    }
    if (c.url && String(c.url).startsWith('blob:')) {
      try { URL.revokeObjectURL(c.url); } catch {}
    }
    if (c.media) {
      try { c.media.pause(); c.media.removeAttribute('src'); c.media.load(); } catch {}
    }
  });
}

/* ----------------------------- Animation / drawing ----------------------------- */
/* ================= Universal Animation Engine ================= */
const CH = {
  x: { label: 'Position X', group: 'transform', min: -1, max: 2, step: 0.001, fmt: v => v.toFixed(3) },
  y: { label: 'Position Y', group: 'transform', min: -1, max: 2, step: 0.001, fmt: v => v.toFixed(3) },
  scaleX: { label: 'Scale X', group: 'transform', min: 0.05, max: 5, step: 0.01, fmt: v => v.toFixed(2) + 'x' },
  scaleY: { label: 'Scale Y', group: 'transform', min: 0.05, max: 5, step: 0.01, fmt: v => v.toFixed(2) + 'x' },
  rotation: { label: 'Rotation', group: 'transform', min: -360, max: 360, step: 1, fmt: v => Math.round(v) + '°' },
  anchorX: { label: 'Anchor X', group: 'transform', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
  anchorY: { label: 'Anchor Y', group: 'transform', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
  opacity: { label: 'Opacity', group: 'transform', min: 0, max: 1, step: 0.01, fmt: v => Math.round(v * 100) + '%' },
  brightness: { label: 'Brightness', group: 'effects', min: 0, max: 200, step: 1, fmt: v => Math.round(v) + '%' },
  contrast: { label: 'Contrast', group: 'effects', min: 0, max: 200, step: 1, fmt: v => Math.round(v) + '%' },
  saturate: { label: 'Saturation', group: 'effects', min: 0, max: 200, step: 1, fmt: v => Math.round(v) + '%' },
  blur: { label: 'Blur', group: 'effects', min: 0, max: 20, step: 0.5, fmt: v => v + 'px' },
  shake: { label: 'Shake', group: 'effects', min: 0, max: 100, step: 1, fmt: v => Math.round(v) },
  maskX: { label: 'Mask X', group: 'mask', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
  maskY: { label: 'Mask Y', group: 'mask', min: 0, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
  maskW: { label: 'Mask Width', group: 'mask', min: 0.05, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
  maskH: { label: 'Mask Height', group: 'mask', min: 0.05, max: 1, step: 0.01, fmt: v => v.toFixed(2) },
  maskFeather: { label: 'Feather', group: 'mask', min: 0, max: 0.5, step: 0.01, fmt: v => v.toFixed(2) }
};
const CH_KEYS = Object.keys(CH);
const EASE_LIST = [
  ['linear', 'Linear'],
  ['easeIn', 'Ease In'],
  ['easeOut', 'Ease Out'],
  ['easeInOut', 'Ease In Out'],
  ['constant', 'Constant'],
  ['bezier', 'Bezier']
];
const EASE_BEZIER = {
  linear: [[0.33, 0.33], [0.66, 0.66]],
  easeIn: [[0.42, 0], [0.66, 0.66]],
  easeOut: [[0.33, 0.33], [0.58, 1]],
  easeInOut: [[0.42, 0], [0.58, 1]],
  constant: [[0, 0], [1, 0]],
  bezier: [[0.42, 0], [0.58, 1]]
};

function baseVal(c, k) {
  switch (k) {
    case 'x': return c.x == null ? 0.5 : c.x;
    case 'y': return c.y == null ? 0.5 : c.y;
    case 'scaleX': return c.scaleX == null ? (c.scale == null ? 1 : c.scale) : c.scaleX;
    case 'scaleY': return c.scaleY == null ? (c.scale == null ? 1 : c.scale) : c.scaleY;
    case 'rotation': return c.rotation || 0;
    case 'opacity': return c.opacity == null ? 1 : c.opacity;
    case 'anchorX': return c.anchorX == null ? 0.5 : c.anchorX;
    case 'anchorY': return c.anchorY == null ? 0.5 : c.anchorY;
    case 'brightness': return c.filters && c.filters.brightness != null ? c.filters.brightness : 100;
    case 'contrast': return c.filters && c.filters.contrast != null ? c.filters.contrast : 100;
    case 'saturate': return c.filters && c.filters.saturate != null ? c.filters.saturate : 100;
    case 'blur': return c.filters && c.filters.blur != null ? c.filters.blur : 0;
    case 'shake': return c.shake || 0;
    case 'maskX': return c.maskRect ? c.maskRect.x : 0.5;
    case 'maskY': return c.maskRect ? c.maskRect.y : 0.5;
    case 'maskW': return c.maskRect ? c.maskRect.w : 1;
    case 'maskH': return c.maskRect ? c.maskRect.h : 1;
    case 'maskFeather': return c.maskFeather || 0;
  }
  return 0;
}
function setBaseVal(c, k, v) {
  switch (k) {
    case 'x': c.x = v; break;
    case 'y': c.y = v; break;
    case 'scaleX': c.scaleX = v; if (c.scaleY == null) c.scaleY = v; break;
    case 'scaleY': c.scaleY = v; if (c.scaleX == null) c.scaleX = v; break;
    case 'rotation': c.rotation = v; break;
    case 'opacity': c.opacity = v; break;
    case 'anchorX': c.anchorX = v; break;
    case 'anchorY': c.anchorY = v; break;
    case 'brightness': case 'contrast': case 'saturate': case 'blur':
      if (!c.filters) c.filters = { brightness: 100, contrast: 100, saturate: 100, blur: 0 };
      c.filters[k] = v; break;
    case 'shake': c.shake = v; break;
    case 'maskX': case 'maskY': case 'maskW': case 'maskH':
      if (!c.maskRect) c.maskRect = { x: 0.5, y: 0.5, w: 1, h: 1 };
      c.maskRect[k.slice(4).toLowerCase()] = v; break;
    case 'maskFeather': c.maskFeather = v; break;
  }
}

function ensureChannel(c, k) {
  if (!c.ch || typeof c.ch !== 'object') c.ch = {};
  if (!Array.isArray(c.ch[k])) c.ch[k] = [];
  return c.ch[k];
}
function channelOf(c, k) { return (c.ch && Array.isArray(c.ch[k])) ? c.ch[k] : null; }
function sortChannel(c, k) { const a = channelOf(c, k); if (a) a.sort((p, q) => p.t - q.t); }
function kfAt(c, k, t) {
  const a = channelOf(c, k);
  if (!a) return null;
  const tol = Math.max(0.004, 0.5 / (fps || 30));
  return a.find(x => Math.abs(x.t - t) <= tol) || null;
}
function addKf(c, k, t, v, ease) {
  const a = ensureChannel(c, k);
  const ex = a.find(x => Math.abs(x.t - t) <= Math.max(0.004, 0.5 / (fps || 30)));
  if (ex) { ex.v = v; return ex; }
  const kf = { t: Math.max(0, t), v, ease: ease || 'linear' };
  a.push(kf);
  a.sort((p, q) => p.t - q.t);
  return kf;
}
function removeKf(c, k, kf) {
  const a = channelOf(c, k);
  if (!a) return;
  const i = a.indexOf(kf);
  if (i >= 0) a.splice(i, 1);
  if (!a.length && c.ch) delete c.ch[k];
}

function bezCoord(t, p1, p2) {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}
function bezierEase(u, p1, p2) {
  let lo = 0, hi = 1, t = u;
  for (let i = 0; i < 22; i++) {
    const x = bezCoord(t, p1[0], p2[0]);
    if (Math.abs(x - u) < 0.0005) break;
    if (x < u) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  return bezCoord(t, p1[1], p2[1]);
}
function segEase(a, b, u) {
  const ease = a.ease || 'linear';
  if (ease === 'constant') return 0;
  if (ease === 'easeIn') return u * u;
  if (ease === 'easeOut') return 1 - (1 - u) * (1 - u);
  if (ease === 'easeInOut') return u * u * (3 - 2 * u);
  if (ease === 'bezier') {
    const p1 = (a.bezier && a.bezier[0]) || EASE_BEZIER.bezier[0];
    const p2 = (b && b.bezier && b.bezier[1]) || (a.bezier && a.bezier[1]) || EASE_BEZIER.bezier[1];
    return bezierEase(clamp(u, 0, 1), p1, p2);
  }
  return u;
}
function evalChannel(c, k, t) {
  const a = channelOf(c, k);
  const base = baseVal(c, k);
  if (!a || !a.length) return base;
  const n = a.length;
  if (t <= a[0].t) return a[0].v;
  if (t >= a[n - 1].t) return a[n - 1].v;
  let i = 0;
  while (i < n - 1 && a[i + 1].t <= t) i++;
  const p = a[i], q = a[i + 1];
  const span = Math.max(0.0001, q.t - p.t);
  const u = clamp((t - p.t) / span, 0, 1);
  return p.v + (q.v - p.v) * segEase(p, q, u);
}
function animProps(c, t) {
  const out = {};
  for (const k of CH_KEYS) out[k] = evalChannel(c, k, t);
  out.scale = out.scaleX;
  return out;
}
function migrateKeyframes(c) {
  if (!c.ch || typeof c.ch !== 'object') c.ch = {};
  if (Array.isArray(c.keyframes) && c.keyframes.length) {
    for (const k of c.keyframes) {
      if (!k || !isFinite(k.time)) continue;
      if (k.x != null) addKf(c, 'x', k.time, k.x);
      if (k.y != null) addKf(c, 'y', k.time, k.y);
      if (k.scale != null) { addKf(c, 'scaleX', k.time, k.scale); addKf(c, 'scaleY', k.time, k.scale); }
      if (k.rotation != null) addKf(c, 'rotation', k.time, k.rotation);
      if (k.opacity != null) addKf(c, 'opacity', k.time, k.opacity);
    }
  }
  delete c.keyframes;
  for (const k of CH_KEYS) if (Array.isArray(c.ch[k])) c.ch[k].sort((p, q) => p.t - q.t);
}
function channelTimes(c, k) { const a = channelOf(c, k); return a ? a.map(x => x.t).sort((p, q) => p - q) : []; }
function animatedChannels(c) { return CH_KEYS.filter(k => (channelOf(c, k) || []).length > 0); }

/* ---------------- drawing ---------------- */
function filterString(c, ap) {
  const f = ap || { brightness: baseVal(c, 'brightness'), contrast: baseVal(c, 'contrast'), saturate: baseVal(c, 'saturate'), blur: baseVal(c, 'blur') };
  return `brightness(${f.brightness}%) contrast(${f.contrast}%) saturate(${f.saturate}%) blur(${f.blur}px)`;
}
function clipBox(c, w, h) {
  let bw = 140, bh = 140;
  if (c.kind === 'video' || c.kind === 'image' || c.kind === 'media') {
    const m = c.media;
    let iw = 0, ih = 0;
    if (m) { iw = c.kind === 'video' ? m.videoWidth : (m.naturalWidth || m.width); ih = c.kind === 'video' ? m.videoHeight : (m.naturalHeight || m.height); }
    if (!iw || !ih) { iw = 16; ih = 9; }
    const crop = c.crop || { x: 0, y: 0, w: 1, h: 1 };
    const sw = Math.max(1, iw * crop.w), sh = Math.max(1, ih * crop.h);
    const base = Math.min(w / sw, h / sh);
    bw = sw * base; bh = sh * base;
  } else if (c.kind === 'text') {
    const size = Math.max(8, c.fontSize || 54);
    const lines = String(c.text || '').split('\n');
    let mw = 0;
    if (ctx) {
      ctx.save();
      ctx.font = `${c.bold ? '800' : '500'} ${size}px "${c.fontFamily || 'Plus Jakarta Sans'}", system-ui, sans-serif`;
      lines.forEach(l => { mw = Math.max(mw, ctx.measureText(l).width); });
      ctx.restore();
    }
    bw = Math.max(24, mw) + size * 0.2;
    bh = Math.max(1, lines.length) * size * 1.18;
  } else if (c.shape === 'line') {
    bw = 140; bh = 18;
  } else if (c.kind === 'mesh') {
    const sz = (c.mesh && c.mesh.size) || 380;
    bw = sz; bh = sz;
  }
  return { bw, bh };
}
function shakeOffset(ap, t) {
  const amp = (ap.shake || 0) / 100;
  if (amp <= 0) return { x: 0, y: 0 };
  const f = 12;
  return { x: Math.sin(t * f * 6.283) * amp * 0.05, y: Math.cos(t * f * 6.283 * 1.7) * amp * 0.05 };
}
function fadeFactor(c, t) {
  let a = 1;
  const fi = Number(c.fadeIn) || 0;
  const fo = Number(c.fadeOut) || 0;
  const local = t - c.timelineStart;
  if (fi > 0) a *= clamp(local / fi, 0, 1);
  if (fo > 0) a *= clamp((c.duration - local) / fo, 0, 1);
  return clamp(a, 0, 1);
}
function renderClip(g, c, ap, tr, w, h) {
  const bx = clipBox(c, w, h);
  const sxs = Math.abs(ap.scaleX || 0) < 0.001 ? 0.001 : ap.scaleX;
  const sys = Math.abs(ap.scaleY || 0) < 0.001 ? 0.001 : ap.scaleY;
  const sh = shakeOffset(ap, masterTime);
  g.save();
  g.translate((ap.x + tr.dx + sh.x) * w, (ap.y + sh.y) * h);
  g.rotate((ap.rotation || 0) * Math.PI / 180);
  g.scale(sxs, sys);
  g.translate((0.5 - ap.anchorX) * bx.bw, (0.5 - ap.anchorY) * bx.bh);
  if (c.kind === 'text') {
    g.filter = filterString(c, ap);
    drawTextClip(c, g);
    g.filter = 'none';
  } else if (c.kind === 'shape') {
    g.filter = filterString(c, ap);
    drawShapeClip(c, g);
    g.filter = 'none';
  } else if (c.kind === 'mesh') {
    g.filter = filterString(c, ap);
    drawMeshClip(c, g);
    g.filter = 'none';
  } else {
    drawMediaClip(c, w, h, g, ap);
  }
  g.restore();
  return bx;
}
function drawFrame() {
  if (!ctx) return;
  const w = canvas.width, h = canvas.height;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  const empty = $('#emptyPreview');
  if (empty) empty.hidden = clips.length > 0;

  const ordered = clips
    .filter(c => c.kind !== 'audio' && c.visible !== false && trackVisible(c))
    .sort((a, b) => (TRACK_ORDER[a.track] - TRACK_ORDER[b.track]) || (a.zIndex - b.zIndex));

  for (const c of ordered) {
    if (!clipVisible(c, masterTime)) continue;
    const ap = animProps(c, masterTime);
    const tr = transitionState(c, masterTime);
    const alpha = Math.max(0, (ap.opacity == null ? 1 : ap.opacity) * tr.alpha * fadeFactor(c, masterTime));
    if (alpha <= 0.001) continue;

    const masked = c.mask === 'circle' || c.mask === 'rounded' || c.mask === 'rect';
    if (masked) {
      const tmp = maskTmp(w, h);
      tmp.g.setTransform(1, 0, 0, 1, 0, 0);
      tmp.g.globalAlpha = 1;
      tmp.g.clearRect(0, 0, w, h);
      renderClip(tmp.g, c, ap, tr, w, h);
      tmp.g.setTransform(1, 0, 0, 1, 0, 0);
      tmp.g.globalCompositeOperation = 'destination-in';
      const bx = clipBox(c, w, h);
      const sxs = Math.abs(ap.scaleX) < 0.001 ? 0.001 : ap.scaleX;
      const sys = Math.abs(ap.scaleY) < 0.001 ? 0.001 : ap.scaleY;
      const sh = shakeOffset(ap, masterTime);
      tmp.g.save();
      tmp.g.translate((ap.x + tr.dx + sh.x) * w, (ap.y + sh.y) * h);
      tmp.g.rotate((ap.rotation || 0) * Math.PI / 180);
      tmp.g.scale(sxs, sys);
      const ox = (0.5 - ap.anchorX) * bx.bw, oy = (0.5 - ap.anchorY) * bx.bh;
      const mw = Math.max(2, ap.maskW * bx.bw), mh = Math.max(2, ap.maskH * bx.bh);
      const mx = ox + ap.maskX * bx.bw, my = oy + ap.maskY * bx.bh;
      const feather = Math.max(0, ap.maskFeather || 0) * Math.min(bx.bw, bx.bh);
      if (feather > 0.4) tmp.g.filter = `blur(${feather.toFixed(2)}px)`;
      tmp.g.fillStyle = '#fff';
      if (c.mask === 'circle') {
        tmp.g.beginPath();
        tmp.g.ellipse(mx, my, mw / 2, mh / 2, 0, 0, Math.PI * 2);
        tmp.g.fill();
      } else {
        const rr = c.mask === 'rounded' ? Math.min(mw, mh) * 0.08 : 0;
        if (rr && tmp.g.roundRect) { tmp.g.beginPath(); tmp.g.roundRect(mx - mw / 2, my - mh / 2, mw, mh, rr); tmp.g.fill(); }
        else tmp.g.fillRect(mx - mw / 2, my - mh / 2, mw, mh);
      }
      tmp.g.filter = 'none';
      tmp.g.restore();
      tmp.g.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = alpha;
      ctx.drawImage(tmp, 0, 0);
      ctx.globalAlpha = 1;
    } else {
      const mb = Number(c.motionBlur) || 0;
      if (mb > 0) {
        for (let i = 1; i <= 2; i++) {
          const tt = masterTime - (i / (fps || 30)) * (1 + mb / 40);
          if (!clipVisible(c, tt)) continue;
          ctx.globalAlpha = alpha * (0.22 / i);
          renderClip(ctx, c, animProps(c, tt), transitionState(c, tt), w, h);
        }
        ctx.globalAlpha = 1;
      }
      ctx.globalAlpha = alpha;
      renderClip(ctx, c, ap, tr, w, h);
      ctx.globalAlpha = 1;
    }
  }
  updateOverlay();
  updateMeshHandles();
}
let _maskTmp = null;
function maskTmp(w, h) {
  if (!_maskTmp) { _maskTmp = document.createElement('canvas'); _maskTmp.g = _maskTmp.getContext('2d'); }
  if (_maskTmp.width !== w || _maskTmp.height !== h) { _maskTmp.width = w; _maskTmp.height = h; }
  return _maskTmp;
}
function drawTextClip(c, g = ctx) {
  const lines = String(c.text || '').split('\n');
  const size = Math.max(8, c.fontSize || 54);
  g.font = `${c.bold ? '800' : '500'} ${size}px "${c.fontFamily || 'Plus Jakarta Sans'}", system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = c.fontColor || '#fff';
  g.shadowColor = 'rgba(0,0,0,.55)';
  g.shadowBlur = 8;
  const lh = size * 1.18;
  const start = -((lines.length - 1) * lh) / 2;
  lines.forEach((line, i) => g.fillText(line, 0, start + i * lh));
  g.shadowBlur = 0;
}
function drawShapeClip(c, g = ctx) {
  const size = 140;
  g.fillStyle = c.color || '#fff';
  if (c.shape === 'circle') {
    g.beginPath(); g.arc(0, 0, size / 2, 0, Math.PI * 2); g.fill();
  } else if (c.shape === 'triangle') {
    g.beginPath(); g.moveTo(0, -size / 2); g.lineTo(size / 2, size / 2); g.lineTo(-size / 2, size / 2); g.closePath(); g.fill();
  } else if (c.shape === 'line') {
    g.fillRect(-size / 2, -4, size, 8);
  } else {
    g.fillRect(-size / 2, -size / 2, size, size);
  }
}
function hex2rgb(hex) {
  const s = String(hex || '#ffffff').replace('#', '');
  const v = s.length === 3 ? s.split('').map(x => x + x).join('') : s;
  return [parseInt(v.slice(0, 2), 16) || 0, parseInt(v.slice(2, 4), 16) || 0, parseInt(v.slice(4, 6), 16) || 0];
}
function meshCellColor(m, u, v, shade) {
  const A = hex2rgb(m.colorA), B = hex2rgb(m.colorB);
  const t = clamp(u * 0.65 + v * 0.35, 0, 1);
  const c = A.map((x, i) => clamp(Math.round((x + (B[i] - x) * t) * shade), 0, 255));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
function drawMeshClip(c, g = ctx) {
  const m = c.mesh;
  if (!m) return;
  const pts = meshPoseAt(c, masterTime);
  const cols = m.cols, rows = m.rows, S = m.size || 380;
  if (pts.length !== cols * rows) return;
  const P = pts.map(p => ({ x: p.x * S, y: p.y * S }));
  const cellW = S / Math.max(1, cols - 1), cellH = S / Math.max(1, rows - 1);
  const restArea = Math.abs(cellW * cellH);
  for (let r = 0; r < rows - 1; r++) {
    for (let col = 0; col < cols - 1; col++) {
      const i0 = r * cols + col, i1 = i0 + 1, i2 = i0 + cols, i3 = i2 + 1;
      const p0 = P[i0], p1 = P[i1], p2 = P[i2], p3 = P[i3];
      const area = Math.abs((p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y)) / 2
        + Math.abs((p2.x - p1.x) * (p3.y - p1.y) - (p3.x - p1.x) * (p2.y - p1.y)) / 2;
      const ratio = restArea > 0 ? area / restArea : 1;
      const shade = clamp(0.5 + 0.5 * ratio, 0.35, 1.28);
      g.fillStyle = meshCellColor(m, cols > 1 ? col / (cols - 1) : 0, rows > 1 ? r / (rows - 1) : 0, shade);
      g.beginPath();
      g.moveTo(p0.x, p0.y); g.lineTo(p1.x, p1.y); g.lineTo(p3.x, p3.y); g.lineTo(p2.x, p2.y);
      g.closePath();
      g.fill();
    }
  }
  if (m.wire) {
    g.strokeStyle = m.wireColor || 'rgba(255,255,255,.35)';
    g.lineWidth = 1;
    for (let r = 0; r < rows; r++) {
      g.beginPath();
      for (let col = 0; col < cols; col++) { const p = P[r * cols + col]; col ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); }
      g.stroke();
    }
    for (let col = 0; col < cols; col++) {
      g.beginPath();
      for (let r = 0; r < rows; r++) { const p = P[r * cols + col]; r ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); }
      g.stroke();
    }
  }
}
function drawMediaClip(c, cw, ch, g = ctx, ap) {
  const m = c.media;
  if (!m) return;
  if (c.kind === 'video' && clipVisible(c, masterTime)) {
    if (m.preload !== 'auto') m.preload = 'auto';
    if (m.readyState >= 1 && m.readyState < 2) {
      try { m.currentTime = clipLocalTime(c, masterTime); } catch {}
    }
  }
  if (c.kind === 'video' && m.readyState < 2) return;
  if (c.kind === 'image' && !m.complete) return;
  const dims = c.kind === 'video' ? { w: m.videoWidth, h: m.videoHeight } : { w: m.naturalWidth || m.width, h: m.naturalHeight || m.height };
  if (!dims.w || !dims.h) return;

  if (c.kind === 'video') {
    const local = clipLocalTime(c, masterTime);
    const end = c.end != null ? c.end : (m.duration || 0);
    if (isPlaying) {
      if (Math.abs(m.currentTime - local) > 0.28) { try { m.currentTime = clamp(local, c.start || 0, end || local); } catch {} }
    } else if (Math.abs(m.currentTime - local) > 0.03) {
      try { m.currentTime = clamp(local, c.start || 0, end || local); } catch {}
    }
  }

  const crop = c.crop || { x: 0, y: 0, w: 1, h: 1 };
  const sx = dims.w * crop.x, sy = dims.h * crop.y;
  const sw = Math.max(1, dims.w * crop.w), sh = Math.max(1, dims.h * crop.h);
  const base = Math.min(cw / sw, ch / sh);
  const dw = sw * base, dh = sh * base;

  g.filter = filterString(c, ap);
  if (c.chromaEnabled && (c.kind === 'video' || c.kind === 'image')) {
    const maxSide = 720;
    const sc = Math.min(1, maxSide / Math.max(sw, sh));
    const off = c._chroma || (c._chroma = document.createElement('canvas'));
    off.width = Math.max(2, Math.round(sw * sc));
    off.height = Math.max(2, Math.round(sh * sc));
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.clearRect(0, 0, off.width, off.height);
    octx.drawImage(m, sx, sy, sw, sh, 0, 0, off.width, off.height);
    const img = octx.getImageData(0, 0, off.width, off.height);
    applyChroma(img, c);
    octx.putImageData(img, 0, 0);
    g.drawImage(off, 0, 0, off.width, off.height, -dw / 2, -dh / 2, dw, dh);
  } else {
    g.drawImage(m, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
  }
  g.filter = 'none';
}

/* ---------------- preview object overlay ---------------- */
let overlayEl = null;
let obDrag = null;
function initOverlay() {
  if (overlayEl) return overlayEl;
  const stage = $('#stage');
  if (!stage) return null;
  overlayEl = document.createElement('div');
  overlayEl.className = 'obj-overlay hidden';
  overlayEl.innerHTML = `<div class="ob-box">
    <span class="ob-h" data-oh="nw"></span><span class="ob-h" data-oh="ne"></span>
    <span class="ob-h" data-oh="sw"></span><span class="ob-h" data-oh="se"></span>
    <span class="ob-h edge" data-oh="e"></span><span class="ob-h edge" data-oh="w"></span>
    <span class="ob-h edge" data-oh="n"></span><span class="ob-h edge" data-oh="s"></span>
    <span class="ob-rot" data-oh="rot" title="Putar"></span>
    <span class="ob-anchor" data-oh="anchor" title="Anchor"></span>
  </div>`;
  stage.appendChild(overlayEl);
  overlayEl.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-oh]');
    const body = e.target.closest('.ob-box');
    if (!handle && !body) return;
    if (exporting) return;
    if (e.isPrimary === false) return;
    e.preventDefault();
    e.stopPropagation();
    try { overlayEl.setPointerCapture(e.pointerId); } catch {}
    const c = getActive();
    if (!c) return;
    if (isPlaying) pause();
    const ap = animProps(c, masterTime);
    const bx = clipBox(c, canvas.width, canvas.height);
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / canvas.width;
    const mode = handle ? handle.dataset.oh : 'move';
    obDrag = {
      c, mode, ap, bx, scale,
      startX: e.clientX, startY: e.clientY,
      baseX: ap.x, baseY: ap.y, baseSX: ap.scaleX, baseSY: ap.scaleY,
      baseRot: ap.rotation, baseAX: ap.anchorX, baseAY: ap.anchorY,
      cx: rect.left + (ap.x * canvas.width) * scale,
      cy: rect.top + (ap.y * canvas.height) * scale,
      startAngle: Math.atan2(e.clientY - (rect.top + ap.y * canvas.height * scale), e.clientX - (rect.left + ap.x * canvas.width * scale)),
      moved: false
    };
    beginEdit();
    window.addEventListener('pointermove', onOverlayMove);
    window.addEventListener('pointerup', endOverlayDrag, { once: true });
    window.addEventListener('pointercancel', endOverlayDrag, { once: true });
  });
  return overlayEl;
}
function applyTransformProp(c, key, v) {
  const meta = CH[key];
  if (meta) v = clamp(v, meta.min, meta.max);
  const kf = kfAt(c, key, masterTime);
  if (kf) { kf.v = v; return 'kf'; }
  const arr = channelOf(c, key);
  if (autoKeyframe || (arr && arr.length)) { addKf(c, key, masterTime, v); return 'new'; }
  setBaseVal(c, key, v);
  return 'base';
}
function onOverlayMove(e) {
  if (!obDrag) return;
  if (e.isPrimary === false) return;
  if (e.cancelable) e.preventDefault();
  const d = obDrag;
  const c = d.c;
  const rect = canvas.getBoundingClientRect();
  const scale = rect.width / canvas.width;
  const dx = (e.clientX - d.startX) / scale;
  const dy = (e.clientY - d.startY) / scale;
  if (Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) > 2) d.moved = true;

  if (d.mode === 'move') {
    applyTransformProp(c, 'x', d.baseX + dx / canvas.width);
    applyTransformProp(c, 'y', d.baseY + dy / canvas.height);
  } else if (d.mode === 'rot') {
    const cx = rect.left + d.baseX * canvas.width * scale;
    const cy = rect.top + d.baseY * canvas.height * scale;
    const ang = Math.atan2(e.clientY - cy, e.clientX - cx);
    let deg = d.baseRot + (ang - d.startAngle) * 180 / Math.PI;
    if (e.shiftKey) deg = Math.round(deg / 15) * 15;
    applyTransformProp(c, 'rotation', deg);
  } else if (d.mode === 'anchor') {
    const px = (e.clientX - rect.left) / scale, py = (e.clientY - rect.top) / scale;
    const rad = -(d.baseRot || 0) * Math.PI / 180;
    let lx = px - d.baseX * canvas.width, ly = py - d.baseY * canvas.height;
    const rx = lx * Math.cos(rad) - ly * Math.sin(rad);
    const ry = lx * Math.sin(rad) + ly * Math.cos(rad);
    const ax = clamp(0.5 + rx / (d.bx.bw * (d.baseSX || 1)), 0, 1);
    const ay = clamp(0.5 + ry / (d.bx.bh * (d.baseSY || 1)), 0, 1);
    applyTransformProp(c, 'anchorX', ax);
    applyTransformProp(c, 'anchorY', ay);
  } else {
    const rad = -(d.baseRot || 0) * Math.PI / 180;
    const px = (e.clientX - rect.left) / scale, py = (e.clientY - rect.top) / scale;
    let lx = px - d.baseX * canvas.width, ly = py - d.baseY * canvas.height;
    const rx = lx * Math.cos(rad) - ly * Math.sin(rad);
    const ry = lx * Math.sin(rad) + ly * Math.cos(rad);
    const halfW = Math.max(8, Math.abs(rx)), halfH = Math.max(8, Math.abs(ry));
    const sx = d.mode.includes('w') || d.mode.includes('e') ? (halfW * 2) / d.bx.bw : d.baseSX;
    const sy = d.mode.includes('n') || d.mode.includes('s') ? (halfH * 2) / d.bx.bh : d.baseSY;
    applyTransformProp(c, 'scaleX', sx);
    applyTransformProp(c, 'scaleY', sy);
  }
  drawFrame();
  refreshInspectorValues();
}
function endOverlayDrag() {
  window.removeEventListener('pointermove', onOverlayMove);
  window.removeEventListener('pointerup', endOverlayDrag);
  window.removeEventListener('pointercancel', endOverlayDrag);
  if (!obDrag) return;
  const moved = obDrag.moved;
  obDrag = null;
  if (moved) {
    endEdit();
    renderInspector();
    renderTimeline();
    scheduleSave();
  } else {
    discardEdit();
  }
}
function updateOverlay() {
  const el = initOverlay();
  if (!el) return;
  const c = getActive();
  const usable = c && $('#screen-editor') && $('#screen-editor').classList.contains('active') && !exporting && c.kind !== 'audio';
  if (!usable) { el.classList.add('hidden'); return; }
  const rect = canvas.getBoundingClientRect();
  const stage = $('#stage').getBoundingClientRect();
  if (!rect.width) { el.classList.add('hidden'); return; }
  const ap = animProps(c, masterTime);
  const tr = transitionState(c, masterTime);
  const scale = rect.width / canvas.width;
  const bx = clipBox(c, canvas.width, canvas.height);
  const sh = shakeOffset(ap, masterTime);
  const cx = rect.left - stage.left + (ap.x + tr.dx + sh.x) * canvas.width * scale;
  const cy = rect.top - stage.top + (ap.y + sh.y) * canvas.height * scale;
  const bw = Math.abs(bx.bw * ap.scaleX) * scale;
  const bh = Math.abs(bx.bh * ap.scaleY) * scale;
  if (bw < 4 || bh < 4) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.style.left = cx + 'px';
  el.style.top = cy + 'px';
  el.style.width = bw + 'px';
  el.style.height = bh + 'px';
  el.style.transform = `translate(-50%,-50%) rotate(${ap.rotation || 0}deg)`;
  const box = el.querySelector('.ob-box');
  if (box) {
    box.style.setProperty('--ax', (ap.anchorX * 100).toFixed(1) + '%');
    box.style.setProperty('--ay', (ap.anchorY * 100).toFixed(1) + '%');
  }
}

/* ---------------- mesh vertex handles ---------------- */
let meshOverlay = null;
let meshDrag = null;
function initMeshOverlay() {
  if (meshOverlay) return meshOverlay;
  const stage = $('#stage');
  if (!stage) return null;
  meshOverlay = document.createElement('div');
  meshOverlay.className = 'mesh-handles hidden';
  stage.appendChild(meshOverlay);
  return meshOverlay;
}
function updateMeshHandles() {
  const el = initMeshOverlay();
  if (!el) return;
  const c = getActive();
  const ok = c && c.kind === 'mesh' && c.mesh && $('#screen-editor') && $('#screen-editor').classList.contains('active') && !exporting;
  if (!ok) {
    el.classList.add('hidden');
    if (el.innerHTML) { el.innerHTML = ''; el._key = null; }
    return;
  }
  const rect = canvas.getBoundingClientRect();
  if (!rect.width) { el.classList.add('hidden'); return; }
  const m = c.mesh;
  const pts = meshPoseAt(c, masterTime);
  const key = c.id + ':' + m.cols + 'x' + m.rows + ':' + pts.length;
  if (el._key !== key) {
    el.innerHTML = pts.map((p, i) => `<span class="mesh-dot" data-mi="${i}"></span>`).join('');
    el._key = key;
    el.querySelectorAll('.mesh-dot').forEach(dot => {
      dot.addEventListener('pointerdown', (e) => {
        const cc = getActive();
        if (!cc || cc.kind !== 'mesh') return;
        startMeshDrag(e, cc, parseInt(dot.dataset.mi, 10), animProps(cc, masterTime));
      });
    });
  }
  el.classList.remove('hidden');
  const stageRect = $('#stage').getBoundingClientRect();
  const sc = rect.width / canvas.width;
  const ap = animProps(c, masterTime);
  const bx = clipBox(c, canvas.width, canvas.height);
  const offX = (0.5 - ap.anchorX) * bx.bw, offY = (0.5 - ap.anchorY) * bx.bh;
  const rad = (ap.rotation || 0) * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const S = m.size || 380;
  const dots = el.children;
  pts.forEach((p, i) => {
    const dot = dots[i];
    if (!dot) return;
    const lx = p.x * S + offX, ly = p.y * S + offY;
    const wx = ap.x * canvas.width + (lx * cos - ly * sin) * (ap.scaleX || 1);
    const wy = ap.y * canvas.height + (lx * sin + ly * cos) * (ap.scaleY || 1);
    dot.style.left = (rect.left - stageRect.left + wx * sc) + 'px';
    dot.style.top = (rect.top - stageRect.top + wy * sc) + 'px';
    const rp = m.rest[i];
    dot.classList.toggle('on', !!rp && (Math.abs(p.x - rp.x) + Math.abs(p.y - rp.y) > 0.002));
  });
}
function meshClientToLocal(c, ap, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const sc = rect.width / canvas.width;
  const px = (clientX - rect.left) / sc, py = (clientY - rect.top) / sc;
  let lx = px - ap.x * canvas.width, ly = py - ap.y * canvas.height;
  const rad = -(ap.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const rx = lx * cos - ly * sin, ry = lx * sin + ly * cos;
  const sx = Math.abs(ap.scaleX) < 0.001 ? 0.001 : ap.scaleX;
  const sy = Math.abs(ap.scaleY) < 0.001 ? 0.001 : ap.scaleY;
  const bx = clipBox(c, canvas.width, canvas.height);
  const ox = (0.5 - ap.anchorX) * bx.bw, oy = (0.5 - ap.anchorY) * bx.bh;
  return { x: rx / sx - ox, y: ry / sy - oy };
}
function startMeshDrag(e, c, idx, ap) {
  if (exporting) return;
  e.preventDefault();
  e.stopPropagation();
  if (isPlaying) pause();
  beginEdit();
  meshDrag = { c, idx, ap, moved: false, startX: e.clientX, startY: e.clientY };
  window.addEventListener('pointermove', onMeshDragMove);
  window.addEventListener('pointerup', endMeshDrag, { once: true });
  window.addEventListener('pointercancel', endMeshDrag, { once: true });
}
function onMeshDragMove(e) {
  if (!meshDrag) return;
  const d = meshDrag;
  if (Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) > 1) d.moved = true;
  const loc = meshClientToLocal(d.c, d.ap, e.clientX, e.clientY);
  const S = (d.c.mesh && d.c.mesh.size) || 380;
  writeMeshPose(d.c, d.idx, { x: clamp(loc.x / S, -2, 2), y: clamp(loc.y / S, -2, 2) });
  drawFrame();
}
function endMeshDrag() {
  window.removeEventListener('pointermove', onMeshDragMove);
  window.removeEventListener('pointerup', endMeshDrag);
  window.removeEventListener('pointercancel', endMeshDrag);
  if (!meshDrag) return;
  const moved = meshDrag.moved;
  meshDrag = null;
  if (moved) {
    endEdit();
    renderInspector();
    renderTimeline();
    scheduleSave();
  } else {
    discardEdit();
  }
}

function clipVisible(c, t) {
  return t >= c.timelineStart - 0.0001 && t < c.timelineStart + c.duration;
}
function clipLocalTime(c, t) {
  return (c.start || 0) + (t - c.timelineStart) * (c.speed || 1);
}
function trackVisible(c) {
  const s = trackState[c.track];
  return !s || !s.hidden;
}
function transitionState(c, t) {
  const td = Number(c.transitionDuration) || 0;
  const localIn = (t - c.timelineStart) / (td || 1);
  const localOut = (c.timelineStart + c.duration - t) / (td || 1);
  let alpha = 1, dx = 0;
  if (td > 0 && c.transition !== 'none') {
    alpha = Math.min(1, Math.max(0, localIn), Math.max(0, localOut));
    if (c.transition === 'slide') {
      if (localIn < 1) dx += (1 - localIn) * 0.22;
      if (localOut < 1) dx -= (1 - localOut) * 0.22;
    }
  }
  return { alpha, dx };
}
function hexToRgb(hex) {
  const s = String(hex || '#00ff00');
  return { r: parseInt(s.slice(1, 3), 16) || 0, g: parseInt(s.slice(3, 5), 16) || 0, b: parseInt(s.slice(5, 7), 16) || 0 };
}
function applyChroma(data, c) {
  const target = hexToRgb(c.chromaColor);
  const sim = c.chromaSimilarity, smooth = c.chromaSmoothness;
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const dist = Math.sqrt((r - target.r) ** 2 + (g - target.g) ** 2 + (b - target.b) ** 2) / 441.67;
    if (dist < sim + smooth) {
      let a = 1;
      if (dist < sim) a = 0;
      else if (smooth > 0) a = (dist - sim) / smooth;
      px[i + 3] = Math.round(px[i + 3] * a);
    }
    if (c.chromaSpill > 0 && g > r && g > b) {
      const spill = Math.min(c.chromaSpill, 1);
      px[i + 1] = Math.round(g * (1 - spill) + ((r + b) / 2) * spill);
    }
  }
}

/* ----------------------------- Playback ----------------------------- */
function projectDuration() {
  let d = 0;
  clips.forEach(c => { d = Math.max(d, c.timelineStart + c.duration); });
  return Math.max(5, d);
}
function syncMedia() {
  clips.forEach(c => {
    if (!c.media || (c.kind !== 'video' && c.kind !== 'audio')) return;
    const active = clipVisible(c, masterTime);
    c.media.playbackRate = c.speed || 1;
    c.media.volume = c.volume == null ? 1 : c.volume;
    if (!isPlaying || !active) {
      try { c.media.pause(); } catch {}
      return;
    }
    const local = clamp(clipLocalTime(c, masterTime), c.start || 0, c.end != null ? c.end : (c.media.duration || 0));
    if (Math.abs(c.media.currentTime - local) > 0.3) {
      try { c.media.currentTime = local; } catch {}
    }
    c.media.play().catch(() => {});
  });
}
function play() {
  if (isPlaying) return;
  if (!clips.length) { toast('Belum ada klip'); return; }
  if (masterTime >= projectDuration() - 0.03) masterTime = 0;
  isPlaying = true;
  lastFrameTs = performance.now();
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  clips.forEach(connectAudio);
  syncMedia();
  const loop = () => {
    if (!isPlaying) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastFrameTs) / 1000);
    lastFrameTs = now;
    masterTime += dt;
    const dur = projectDuration();
    if (masterTime >= dur) {
      masterTime = dur;
      drawFrame();
      updateTransport();
      pause();
      if (exporting) finishExport();
      else toast('Selesai');
      return;
    }
    drawFrame();
    updateTransport();
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);
}
function pause() {
  isPlaying = false;
  cancelAnimationFrame(rafId);
  lastFrameTs = 0;
  syncMedia();
  drawFrame();
  updateTransport();
}
function seekTime(t) {
  masterTime = clamp(Number(t) || 0, 0, projectDuration());
  clips.forEach(c => {
    if (!c.media || (c.kind !== 'video' && c.kind !== 'audio')) return;
    if (clipVisible(c, masterTime)) {
      const local = clamp(clipLocalTime(c, masterTime), c.start || 0, c.end != null ? c.end : (c.media.duration || 0));
      try { c.media.currentTime = local; } catch {}
    }
  });
  drawFrame();
  updateTransport();
}
function updateTransport() {
  const dur = projectDuration();
  const s = $('#timeScrubber');
  if (s) { s.max = dur; s.value = clamp(masterTime, 0, dur); }
  const tl = $('#timeLabel');
  if (tl) tl.textContent = fmtTime(masterTime);
  const dl = $('#durationLabel');
  if (dl) dl.textContent = fmtTime(dur);
  const tc = $('#tlTime');
  if (tc) tc.textContent = fmtClock(masterTime) + ' · f' + Math.floor(masterTime * (fps || 30) + 1e-4);
  const st = $('#sheetTime');
  if (st) st.textContent = fmtClock(masterTime);
  const ph = $('.playhead');
  if (ph) ph.style.left = (masterTime * timelineZoom) + 'px';
  followPlayhead();
  if (exporting) {
    const pct = Math.round(clamp(masterTime / dur, 0, 1) * 100);
    const bar = $('#exProgressBar');
    const txt = $('#exProgressText');
    if (bar) bar.style.width = pct + '%';
    if (txt) txt.textContent = pct + '%';
  }
}

/* ----------------------------- Project system ----------------------------- */
async function loadProjects() {
  const allProjects = await dbGetAll('projects');
  projects = allProjects.filter(p => !p.ownerId || p.ownerId === ownerId);
  if (!projects.length) {
    const p = { id: uid(), ownerId, name: 'Proyek 1', createdAt: Date.now(), updatedAt: Date.now(), aspectRatio: '16:9', trackState: defaultTrackState() };
    projects = [p];
    await dbPut('projects', p);
  }
  for (const p of projects) {
    if (!p.trackState) p.trackState = defaultTrackState();
    if (!p.aspectRatio) p.aspectRatio = '16:9';
    if (!p.ownerId) { p.ownerId = ownerId; await dbPut('projects', p); }
  }
  const all = await dbGetAll('clips');
  if (projects[0]) {
    for (const c of all) {
      if (!c.projectId) { c.projectId = projects[0].id; await dbPut('clips', c); }
    }
  }
  renderProjects();
}
function renderProjects() {
  const box = $('#projects');
  if (!box) return;
  box.innerHTML = '';
  if (!projects.length) {
    box.innerHTML = '<p class="muted">Belum ada proyek. Tekan Proyek baru.</p>';
    return;
  }
  projects.forEach(p => {
    const div = document.createElement('div');
    div.className = 'project';
    div.innerHTML = `
      <h4>${esc(p.name)}</h4>
      <small>${new Date(p.updatedAt || p.createdAt).toLocaleDateString('id-ID')}</small>
      <span class="ratio-pill">${esc(p.aspectRatio || '16:9')}</span>
      <div class="row">
        <button class="primary small-btn" data-open="${p.id}">Buka</button>
        <button class="ghost-btn small-btn" data-rename="${p.id}">Nama</button>
        <button class="ghost-btn small-btn" data-dupe="${p.id}">Duplikat</button>
        <button class="danger small-btn" data-del="${p.id}">Hapus</button>
      </div>`;
    div.querySelector('[data-open]').addEventListener('click', () => openProject(p.id));
    div.querySelector('[data-rename]').addEventListener('click', () => renameProject(p.id));
    div.querySelector('[data-dupe]').addEventListener('click', () => duplicateProject(p.id));
    div.querySelector('[data-del]').addEventListener('click', () => deleteProject(p.id));
    box.appendChild(div);
  });
}
async function deleteProject(id) {
  if (!confirm('Hapus proyek ini?')) return;
  const all = await dbGetAll('clips');
  for (const c of all) if (c.projectId === id) await dbDelete('clips', c.id);
  await dbDelete('projects', id);
  projects = projects.filter(p => p.id !== id);
  if (currentProjectId === id) {
    releaseClips();
    currentProjectId = null; clips = []; activeId = null;
    setScreen('home');
  }
  if (!projects.length) {
    const p = { id: uid(), ownerId, name: 'Proyek 1', createdAt: Date.now(), updatedAt: Date.now(), aspectRatio: '16:9', trackState: defaultTrackState() };
    projects = [p];
    await dbPut('projects', p);
  }
  renderProjects();
  renderAll();
  toast('Proyek dihapus');
}
async function renameProject(id) {
  const p = projects.find(x => x.id === id);
  if (!p) return;
  const name = prompt('Nama proyek:', p.name);
  if (name == null) return;
  p.name = name.trim() || p.name;
  p.updatedAt = Date.now();
  await dbPut('projects', p);
  if (id === currentProjectId) $('#projectName').value = p.name;
  renderProjects();
  toast('Nama proyek disimpan');
}
async function duplicateProject(id) {
  const p = projects.find(x => x.id === id);
  if (!p) return;
  const nid = uid();
  const copy = { ...cloneData(p), id: nid, ownerId, name: p.name + ' (copy)', createdAt: Date.now(), updatedAt: Date.now() };
  projects.push(copy);
  await dbPut('projects', copy);
  const all = await dbGetAll('clips');
  for (const c of all.filter(x => x.projectId === id)) {
    const cc = { ...cloneData(c), id: uid(), projectId: nid };
    await dbPut('clips', cc);
  }
  renderProjects();
  toast('Proyek diduplikat');
}
async function openProject(id) {
  const p = projects.find(x => x.id === id);
  if (!p) return;
  if (isPlaying) pause();
  if (currentProjectId) await saveProject(true);
  releaseClips();
  currentProjectId = id;
  aspectRatio = p.aspectRatio || '16:9';
  trackState = { ...defaultTrackState(), ...(cloneData(p.trackState) || {}) };
  masterTime = 0;
  fps = Number(p.fps) || 30;
  syncFpsSelect();
  selectedIds.clear();
  selKfs = [];
  headDrag = null;
  const stored = await dbGetAll('clips');
  clips = stored.filter(c => c.projectId === id).map(hydrateClip);
  activeId = clips.length ? clips[0].id : null;
  undoStack = []; redoStack = []; pendingHistory = null;
  setScreen('editor');
  const sel = $('#aspectSelect'); if (sel) sel.value = aspectRatio;
  const pn = $('#projectName'); if (pn) pn.value = p.name;
  applyCanvasSize();
  renderTimeline(); renderInspector(); renderMediaPanel(); updateTransport(); drawFrame(); updateHistoryButtons();
  toast('Proyek dibuka');
}
async function saveProject(silent = false) {
  if (!currentProjectId) return;
  const p = projects.find(x => x.id === currentProjectId);
  if (!p) return;
  setSaveState('Menyimpan…', 'saving');
  try {
    p.updatedAt = Date.now();
    p.aspectRatio = aspectRatio;
    p.fps = fps;
    p.trackState = cloneData(trackState);
    await dbPut('projects', p);
    for (const c of clips) await dbPut('clips', c);
    setSaveState('Tersimpan');
    if (!silent) toast('Proyek disimpan');
    renderProjects();
  } catch {
    setSaveState('Gagal menyimpan');
    toast('Gagal menyimpan proyek');
  }
}
function scheduleSave() {
  if (!currentProjectId) return;
  setSaveState('Menyimpan…', 'saving');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveProject(true), 800);
}
function setSaveState(text, cls = '') {
  const el = $('#saveState');
  if (!el) return;
  el.textContent = text;
  el.className = 'save-state ' + cls;
}

/* ----------------------------- History ----------------------------- */
function snapshot() {
  return {
    aspectRatio,
    fps,
    trackState: cloneData(trackState),
    clips: clips.map(clipData)
  };
}
function beginEdit() {
  if (!pendingHistory) pendingHistory = snapshot();
}
function endEdit() {
  if (!pendingHistory) return;
  undoStack.push(pendingHistory);
  if (undoStack.length > 40) undoStack.shift();
  redoStack = [];
  pendingHistory = null;
  updateHistoryButtons();
  scheduleSave();
}
function discardEdit() {
  pendingHistory = null;
}
function pushHistory() {
  undoStack.push(snapshot());
  if (undoStack.length > 40) undoStack.shift();
  redoStack = [];
  updateHistoryButtons();
}
function updateHistoryButtons() {
  const u = $('#undoBtn'), r = $('#redoBtn');
  if (u) u.disabled = undoStack.length === 0;
  if (r) r.disabled = redoStack.length === 0;
}
async function restoreSnapshot(state) {
  releaseClips();
  aspectRatio = state.aspectRatio || '16:9';
  fps = Number(state.fps) || 30;
  syncFpsSelect();
  selectedIds.clear();
  trackState = { ...defaultTrackState(), ...(cloneData(state.trackState) || {}) };
  clips = state.clips.map(hydrateClip);
  if (!clips.some(c => c.id === activeId)) activeId = clips.length ? clips[0].id : null;
  const sel = $('#aspectSelect'); if (sel) sel.value = aspectRatio;
  applyCanvasSize();
  renderAll();
  await saveProject(true);
}
async function undo() {
  if (exporting) { toast('Tunggu ekspor selesai'); return; }
  if (!undoStack.length) return;
  if (isPlaying) pause();
  redoStack.push(snapshot());
  const s = undoStack.pop();
  await restoreSnapshot(s);
  updateHistoryButtons();
  toast('Undo');
}
async function redo() {
  if (exporting) { toast('Tunggu ekspor selesai'); return; }
  if (!redoStack.length) return;
  if (isPlaying) pause();
  undoStack.push(snapshot());
  const s = redoStack.pop();
  await restoreSnapshot(s);
  updateHistoryButtons();
  toast('Redo');
}

/* ----------------------------- Timeline ----------------------------- */
function renderTimeline() {
  const headers = $('#trackHeaders');
  const tracks = $('#tracks');
  if (!headers || !tracks) return;
  const width = Math.max(600, projectDuration() * timelineZoom + 160);
  headers.innerHTML = '';
  tracks.innerHTML = '';
  tracks.style.width = width + 'px';
  tracks.style.setProperty('--grid', Math.max(16, timelineZoom) + 'px');

  const rulerHead = document.createElement('div');
  rulerHead.className = 'ruler-head';
  rulerHead.textContent = 'Waktu';
  headers.appendChild(rulerHead);

  const ruler = document.createElement('div');
  ruler.className = 'timeline-ruler';
  ruler.style.width = width + 'px';
  ruler.innerHTML = buildRuler(width);
  tracks.appendChild(ruler);

  TRACKS.forEach(t => {
    const st = trackState[t.id] || { locked: false, hidden: false };
    const h = document.createElement('div');
    h.className = 'track-header';
    h.innerHTML = `<strong>${t.label}</strong><div class="track-btns">
      <button data-lock title="Kunci layer" class="${st.locked ? 'on' : ''}">${st.locked ? '&#128274;' : '&#128275;'}</button>
      <button data-hide title="Sembunyikan layer" class="${st.hidden ? 'on' : ''}">${st.hidden ? '&#128683;' : '&#128065;'}</button>
    </div>`;
    h.querySelector('[data-lock]').addEventListener('click', () => {
      st.locked = !st.locked; trackState[t.id] = st;
      renderTimeline(); scheduleSave();
      toast(st.locked ? 'Layer dikunci' : 'Layer dibuka');
    });
    h.querySelector('[data-hide]').addEventListener('click', () => {
      st.hidden = !st.hidden; trackState[t.id] = st;
      renderTimeline(); drawFrame(); scheduleSave();
      toast(st.hidden ? 'Layer disembunyikan' : 'Layer ditampilkan');
    });
    headers.appendChild(h);

    const row = document.createElement('div');
    row.className = 'track-row';
    row.dataset.track = t.id;
    row.style.width = width + 'px';
    clips.filter(c => c.track === t.id).forEach(c => row.appendChild(makeBar(c)));
    tracks.appendChild(row);
  });

  const ph = document.createElement('div');
  ph.className = 'playhead';
  ph.style.left = (masterTime * timelineZoom) + 'px';
  ph.innerHTML = '<span class="playhead-grip" title="Geser playhead"></span>';
  tracks.appendChild(ph);
}
function buildRuler(width) {
  const steps = [0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const step = steps.find(s => s * timelineZoom >= 54) || 600;
  const total = width / timelineZoom;
  let html = '';
  let i = 0;
  for (let t = 0; t <= total + 0.0001; t += step, i++) {
    const major = i % 5 === 0;
    html += `<div class="ruler-tick${major ? ' major' : ''}" style="left:${(t * timelineZoom).toFixed(2)}px"><span>${rulerLabel(t, step)}</span></div>`;
  }
  return html;
}
function rulerLabel(t, step) {
  if (step < 1) return t.toFixed(step < 0.1 ? 2 : 1) + 's';
  const m = Math.floor(t / 60);
  const s = Math.round(t - m * 60);
  return m + ':' + String(s).padStart(2, '0');
}
function followPlayhead() {
  if (!isPlaying || exporting) return;
  const wrap = $('#timelineScroll');
  if (!wrap) return;
  const x = headerW() + masterTime * timelineZoom;
  if (x > wrap.scrollLeft + wrap.clientWidth - 28) wrap.scrollLeft = x - wrap.clientWidth + 28;
}
function makeBar(c) {
  const bar = document.createElement('div');
  const locked = trackState[c.track] && trackState[c.track].locked;
  bar.className = 'clip-bar-item' + (c.id === activeId ? ' active' : '') + (c.id !== activeId && selectedIds.has(c.id) ? ' multi' : '') + (locked ? ' locked' : '');
  bar.dataset.id = c.id;
  bar.style.left = (c.timelineStart * timelineZoom) + 'px';
  bar.style.width = Math.max(16, c.duration * timelineZoom) + 'px';

  let thumb = '';
  if (c.kind === 'image' && c.url) thumb = `<img class="bar-thumb" src="${c.url}" alt="">`;
  else if (c.kind === 'text') thumb = `<span class="bar-fallback">T</span>`;
  else if (c.kind === 'shape') thumb = `<span class="bar-fallback">&#9633;</span>`;
  else if (c.kind === 'mesh') thumb = `<span class="bar-fallback">&#9672;</span>`;
  else if (c.kind === 'audio') thumb = `<span class="bar-fallback">&#9835;</span>`;
  else thumb = `<span class="bar-fallback">&#9654;</span>`;

  bar.innerHTML = `${thumb}<span class="bar-kind">${esc(c.kind)}</span><span class="bar-label">${esc(c.name)}</span><span class="trim l" data-trim="l"></span><span class="trim r" data-trim="r"></span>`;
  bar.addEventListener('pointerdown', (e) => {
    const trim = e.target.closest('[data-trim]');
    if (!trim && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      toggleSelect(c.id);
      return;
    }
    if (!selectedIds.has(c.id)) selectedIds.clear();
    startDrag(e, c, trim ? trim.dataset.trim : 'move');
  });
  return bar;
}

/* ----------------------------- Playhead drag / seek ----------------------------- */
function headerW() { const h = $('#trackHeaders'); return h ? h.offsetWidth : HEADER_W; }
function timeFromClientX(x) {
  const tracks = $('#tracks');
  if (!tracks) return 0;
  const r = tracks.getBoundingClientRect();
  return clamp((x - r.left) / timelineZoom, 0, projectDuration());
}
function applyScrub(clientX, allowScroll) {
  const wrap = $('#timelineScroll');
  if (wrap && allowScroll) {
    const r = wrap.getBoundingClientRect();
    if (clientX > r.right - 30) wrap.scrollLeft += 16;
    else if (clientX < r.left + headerW() + 30) wrap.scrollLeft = Math.max(0, wrap.scrollLeft - 16);
  }
  seekTime(snapFrame(timeFromClientX(clientX)));
}
function beginScrub(clientX) {
  if (isPlaying) pause();
  headDrag = { startX: clientX };
  document.body.classList.add('scrubbing');
  applyScrub(clientX, false);
}
function onScrubMove(e) {
  if (!headDrag) return;
  if (e.cancelable) e.preventDefault();
  applyScrub(e.clientX, true);
}
function endScrub() {
  window.removeEventListener('pointermove', onScrubMove);
  window.removeEventListener('pointerup', endScrub);
  window.removeEventListener('pointercancel', endScrub);
  document.body.classList.remove('scrubbing');
  headDrag = null;
}
function onTapSeekUp(e) {
  window.removeEventListener('pointercancel', onTapSeekCancel);
  if (!tapSeek) return;
  const moved = Math.abs(e.clientX - tapSeek.x) + Math.abs(e.clientY - tapSeek.y);
  tapSeek = null;
  if (moved < 12) seekTime(snapFrame(timeFromClientX(e.clientX)));
}
function onTapSeekCancel() {
  window.removeEventListener('pointerup', onTapSeekUp);
  tapSeek = null;
}
function onTimelinePointerDown(e) {
  if (e.button !== undefined && e.button !== 0) return;
  if (e.target.closest('.track-headers') || e.target.closest('.clip-bar-item')) return;
  if (isPlaying) pause();
  const isTouch = e.pointerType === 'touch';
  const direct = !!e.target.closest('.timeline-ruler') || !!e.target.closest('.playhead-grip');
  if (isTouch && !direct) {
    tapSeek = { x: e.clientX, y: e.clientY };
    window.addEventListener('pointerup', onTapSeekUp, { once: true });
    window.addEventListener('pointercancel', onTapSeekCancel, { once: true });
    return;
  }
  e.preventDefault();
  beginScrub(e.clientX);
  window.addEventListener('pointermove', onScrubMove);
  window.addEventListener('pointerup', endScrub, { once: true });
  window.addEventListener('pointercancel', endScrub, { once: true });
}
function setTimelineZoom(v) {
  const wrap = $('#timelineScroll');
  const z = clamp(Number(v) || 60, 20, 160);
  if (!wrap) { timelineZoom = z; renderTimeline(); updateTransport(); return; }
  const hw = headerW();
  const anchor = Math.max(0, (wrap.scrollLeft + wrap.clientWidth / 2 - hw) / timelineZoom);
  timelineZoom = z;
  renderTimeline();
  wrap.scrollLeft = Math.max(0, anchor * timelineZoom - wrap.clientWidth / 2 + hw);
  updateTransport();
}
function stepFrame(dir, seconds) {
  if (isPlaying) pause();
  let t;
  if (seconds) t = masterTime + dir * seconds;
  else {
    const f = fps || 30;
    t = (Math.round(masterTime * f) + dir) / f;
  }
  seekTime(clamp(t, 0, projectDuration()));
}
function toggleSelect(id) {
  if (selectedIds.has(id)) selectedIds.delete(id); else selectedIds.add(id);
  activeId = id;
  renderTimeline();
  renderInspector();
  drawFrame();
}
function syncFpsSelect() {
  const sel = $('#timelineFps');
  if (!sel) return;
  let opt = Array.from(sel.options).find(o => Number(o.value) === fps);
  if (!opt) { opt = document.createElement('option'); opt.value = String(fps); opt.textContent = String(fps); sel.appendChild(opt); }
  sel.value = String(fps);
}
function setFps(v) {
  fps = clamp(Number(v) || 30, 1, 120);
  syncFpsSelect();
  const p = projects.find(x => x.id === currentProjectId);
  if (p) { p.fps = fps; p.updatedAt = Date.now(); dbPut('projects', p).catch(() => {}); }
  updateTransport();
}

let drag = null;
function startDrag(e, c, mode) {
  if (e.button !== undefined && e.button !== 0) return;
  if (trackState[c.track] && trackState[c.track].locked) { toast('Layer terkunci'); return; }
  e.preventDefault();
  e.stopPropagation();
  if (isPlaying) pause();
  activeId = c.id;
  selectedIds = new Set([c.id]);
  if (c.groupId) clips.forEach(x => { if (x.groupId === c.groupId) selectedIds.add(x.id); });
  $$('.clip-bar-item').forEach(el => {
    el.classList.toggle('active', el.dataset.id === c.id);
    if (el.dataset.id !== c.id) el.classList.remove('multi');
  });
  renderInspector();
  beginEdit();
  drag = {
    c, mode,
    startX: e.clientX,
    orig: { timelineStart: c.timelineStart, duration: c.duration, start: c.start, end: c.end },
    moved: false,
    others: clips.filter(x => x.id !== c.id && selectedIds.has(x.id)).map(x => ({ c: x, start: x.timelineStart })),
    el: e.currentTarget.closest('.clip-bar-item')
  };
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', endDrag, { once: true });
}
function onDragMove(e) {
  if (!drag) return;
  const dx = (e.clientX - drag.startX) / timelineZoom;
  if (Math.abs(dx) > 0.015) drag.moved = true;
  const c = drag.c, o = drag.orig;
  if (drag.mode === 'move') {
    let ns = Math.max(0, o.timelineStart + dx);
    const snappedStart = snapTime(ns, c);
    if (snappedStart !== ns) ns = snappedStart;
    else {
      const snappedEnd = snapTime(ns + c.duration, c);
      if (snappedEnd !== ns + c.duration) ns = Math.max(0, snappedEnd - c.duration);
    }
    c.timelineStart = ns;
    if (drag.others) {
      const d0 = ns - o.timelineStart;
      drag.others.forEach(x => { x.c.timelineStart = Math.max(0, x.start + d0); });
    }
  } else if (drag.mode === 'r') {
    if (c.kind === 'video' || c.kind === 'audio') {
      const sourceDur = c.sourceDuration || (c.media && c.media.duration) || (o.end || o.start + o.duration * c.speed);
      let newEnd = (o.end == null ? o.start + o.duration * c.speed : o.end) + dx * (c.speed || 1);
      newEnd = clamp(newEnd, o.start + 0.1, sourceDur || newEnd);
      c.end = newEnd;
      c.duration = Math.max(0.1, (newEnd - o.start) / (c.speed || 1));
    } else {
      c.duration = Math.max(0.1, o.duration + dx);
    }
  } else if (drag.mode === 'l') {
    if (c.kind === 'video' || c.kind === 'audio') {
      let newStart = o.start + dx * (c.speed || 1);
      newStart = clamp(newStart, 0, (o.end == null ? o.start + o.duration * c.speed : o.end) - 0.1);
      const delta = (newStart - o.start) / (c.speed || 1);
      c.start = newStart;
      c.timelineStart = Math.max(0, o.timelineStart + delta);
      c.duration = Math.max(0.1, o.duration - delta);
    } else {
      const delta = clamp(dx, -o.duration + 0.1, o.timelineStart);
      c.timelineStart = Math.max(0, o.timelineStart + delta);
      c.duration = Math.max(0.1, o.duration - delta);
    }
  }
  if (drag.el) {
    drag.el.style.left = (c.timelineStart * timelineZoom) + 'px';
    drag.el.style.width = Math.max(16, c.duration * timelineZoom) + 'px';
  }
  drawFrame();
  updateTransport();
}
function endDrag() {
  window.removeEventListener('pointermove', onDragMove);
  if (!drag) return;
  if (drag.moved) {
    endEdit();
    renderTimeline();
    updateTransport();
    toast('Timeline diperbarui');
  } else {
    discardEdit();
    renderInspector();
  }
  drag = null;
}
function snapTime(value, exclude) {
  if (!snapEnabled) return value;
  const th = 9 / timelineZoom;
  const targets = [0, projectDuration()];
  clips.forEach(c => {
    if (exclude && c.id === exclude.id) return;
    targets.push(c.timelineStart, c.timelineStart + c.duration);
    if (c.ch) CH_KEYS.forEach(k => (c.ch[k] || []).forEach(kf => { if (isFinite(kf.t)) targets.push(kf.t); }));
  });
  let best = value, dist = th;
  for (const t of targets) {
    const d = Math.abs(t - value);
    if (d < dist) { dist = d; best = t; }
  }
  return best;
}
function selectClip(id, open = true) {
  activeId = id;
  renderTimeline();
  renderInspector();
  renderMediaPanel();
  drawFrame();
  if (open && window.innerWidth <= 920) openInspector();
}

/* ----------------------------- Editing actions ----------------------------- */
function setAnimProp(c, prop, value) {
  applyTransformProp(c, prop === 'scale' ? 'scaleX' : prop, value);
  return;
  const kfs = c.keyframes || [];
  if (!kfs.length) return;
  let k = kfs.find(x => Math.abs(x.time - masterTime) < 0.02);
  if (!k) {
    k = { time: masterTime, x: c.x, y: c.y, scale: c.scale, rotation: c.rotation, opacity: c.opacity };
    kfs.push(k);
    kfs.sort((a, b) => a.time - b.time);
  }
  k[prop] = value;
}
function addKeyframe(c) {
  if (!c) return;
  pushHistory();
  c.keyframes = Array.isArray(c.keyframes) ? c.keyframes : [];
  const ap = animProps(c, masterTime);
  const t = masterTime;
  c.x = ap.x; c.y = ap.y; c.scale = ap.scale; c.rotation = ap.rotation; c.opacity = ap.opacity;
  const props = { time: t, x: ap.x, y: ap.y, scale: ap.scale, rotation: ap.rotation, opacity: ap.opacity };
  c.keyframes = c.keyframes.filter(k => Math.abs(k.time - t) > 0.02);
  c.keyframes.push(props);
  c.keyframes.sort((a, b) => a.time - b.time);
  renderInspector();
  drawFrame();
  scheduleSave();
  toast('Keyframe ditambahkan di ' + t.toFixed(2) + 's');
}
function deleteKeyframe(c, k) {
  pushHistory();
  c.keyframes = (c.keyframes || []).filter(x => x !== k);
  renderInspector();
  drawFrame();
  scheduleSave();
  toast('Keyframe dihapus');
}
function duplicateClip(c = getActive()) {
  if (!c) return;
  pushHistory();
  const data = clipData(c);
  const copy = { ...cloneData(data), id: uid(), name: c.name + ' copy', timelineStart: c.timelineStart + c.duration + 0.15, zIndex: clips.length };
  copy.url = copy.blob ? URL.createObjectURL(copy.blob) : (c.url || null);
  copy.media = makeMedia(copy);
  if (copy.ch) {
    const off = copy.timelineStart - c.timelineStart;
    Object.keys(copy.ch).forEach(k => (copy.ch[k] || []).forEach(kf => { kf.t = Math.max(0, kf.t + off); }));
  }
  clips.push(copy);
  activeId = copy.id;
  renderAll();
  scheduleSave();
  toast('Klip diduplikat');
}
function deleteClip(c = getActive()) {
  if (!c) return;
  let ids = selectedIds.size > 1 && selectedIds.has(c.id) ? Array.from(selectedIds) : [c.id];
  const lockedIds = ids.filter(id => {
    const x = clips.find(y => y.id === id);
    return x && trackState[x.track] && trackState[x.track].locked;
  });
  if (lockedIds.length) {
    ids = ids.filter(id => !lockedIds.includes(id));
    toast('Sebagian klip ada di layer terkunci');
  }
  if (!ids.length) return;
  pushHistory();
  clips = clips.filter(x => !ids.includes(x.id));
  ids.forEach(id => dbDelete('clips', id).catch(() => {}));
  selectedIds.clear();
  if (!clips.some(x => x.id === activeId)) activeId = clips.length ? clips[0].id : null;
  renderAll();
  scheduleSave();
  toast(ids.length > 1 ? ids.length + ' klip dihapus' : 'Klip dihapus');
}
function setClipDuration(c, d) {
  const dur = Math.max(0.1, Number(d) || 0.1);
  c.duration = dur;
  if (c.kind === 'video' || c.kind === 'audio') {
    c.end = (c.start || 0) + dur * (c.speed || 1);
    if (c.sourceDuration) c.end = Math.min(c.end, c.sourceDuration);
    c.duration = Math.max(0.1, (c.end - (c.start || 0)) / (c.speed || 1));
  }
}
function splitActive() {
  const c = getActive();
  if (!c) { toast('Pilih klip dulu'); return; }
  if (trackState[c.track] && trackState[c.track].locked) { toast('Layer terkunci'); return; }
  const offset = masterTime - c.timelineStart;
  if (offset <= 0.08 || offset >= c.duration - 0.08) {
    toast('Geser playhead ke dalam klip'); return;
  }
  pushHistory();
  const right = { ...cloneData(clipData(c)), id: uid(), timelineStart: masterTime, duration: c.duration - offset, name: c.name + ' (2)' };
  if (c.kind === 'video' || c.kind === 'audio') {
    const srcOffset = offset * (c.speed || 1);
    right.start = (c.start || 0) + srcOffset;
    right.end = c.end;
  }
  c.duration = offset;
  if (c.kind === 'video' || c.kind === 'audio') c.end = (c.start || 0) + offset * (c.speed || 1);
  right.url = right.blob ? URL.createObjectURL(right.blob) : (c.url || null);
  right.media = makeMedia(right);
  clips.push(right);
  activeId = right.id;
  renderAll();
  scheduleSave();
  toast('Klip di-split');
}
function moveLayer(dir) {
  const c = getActive();
  if (!c) return;
  pushHistory();
  c.zIndex = (c.zIndex || 0) + dir;
  renderInspector();
  drawFrame();
  scheduleSave();
}
function copyProps() {
  const c = getActive();
  if (!c) return;
  const keys = ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'opacity', 'anchorX', 'anchorY', 'ch', 'crop', 'filters', 'mask', 'maskRect', 'maskFeather', 'fadeIn', 'fadeOut', 'motionBlur', 'shake', 'transition', 'transitionDuration', 'chromaEnabled', 'chromaColor', 'chromaSimilarity', 'chromaSmoothness', 'chromaSpill', 'fontSize', 'fontColor', 'fontFamily', 'bold'];
  copiedProps = {};
  keys.forEach(k => { if (c[k] !== undefined) copiedProps[k] = cloneData(c[k]); });
  toast('Properti klip disalin');
}
function pasteProps() {
  const c = getActive();
  if (!c || !copiedProps) { toast('Belum ada properti yang disalin'); return; }
  pushHistory();
  Object.assign(c, cloneData(copiedProps));
  renderInspector();
  drawFrame();
  scheduleSave();
  toast('Properti ditempel');
}
function resetTransform() {
  const c = getActive();
  if (!c) return;
  pushHistory();
  ['x', 'y', 'scaleX', 'scaleY', 'rotation'].forEach(k => c.ch && delete c.ch[k]);
  if (c.ch) delete c.ch.opacity;
  c.x = 0.5; c.y = 0.5; c.scale = 1; c.scaleX = 1; c.scaleY = 1; c.rotation = 0; c.opacity = 1;
  c.anchorX = 0.5; c.anchorY = 0.5;
  renderInspector(); drawFrame(); scheduleSave();
}

/* ----------------------------- Inspector ----------------------------- */
function renderKeyframeList(c) {
  const list = c.keyframes || [];
  const kfs = list.map((k, i) => ({ k, i })).sort((a, b) => a.k.time - b.k.time);
  if (!kfs.length) return '<p class="muted small">Belum ada keyframe.</p>';
  return '<div class="kf-list">' + kfs.map(({ k, i }) => `
    <div class="kf-item">
      <span>${k.time.toFixed(2)}s</span>
      <span><button class="kf-go" data-kf-go="${i}" title="Ke keyframe">&#9654;</button><button class="mini-btn danger" data-kf-del="${i}">Hapus</button></span>
    </div>`).join('') + '</div>';
}
function propRange(id, label, min, max, step, value, unit = '') {
  return `<div class="prop-head"><span>${label}</span><b id="${id}Val">${value}${unit}</b></div><input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${value}">`;
}
/* ================= Keyframe panel UI ================= */
let inspTab = 'transform';
let autoKeyframe = false;
let selKfs = [];
let kfClipboard = [];
let graphState = { channel: 'x', seg: 0, zoom: 100, panX: 0, panY: 0, drag: null };

function rerenderInspector() {
  const p = $('#editPanel');
  const top = p ? p.scrollTop : 0;
  renderInspector();
  const q = $('#editPanel');
  if (q) q.scrollTop = top;
}
function refreshDiamonds(c) {
  if (!c || !$('#editPanel')) return;
  CH_KEYS.forEach(key => {
    const btn = $(`#editPanel [data-pk="toggle"][data-prop="${key}"]`);
    if (!btn) return;
    const arr = channelOf(c, key) || [];
    btn.classList.toggle('has', arr.length > 0);
    btn.classList.toggle('on', !!kfAt(c, key, masterTime));
  });
}
function refreshInspectorValues() {
  const c = getActive();
  if (!c) return;
  CH_KEYS.forEach(key => {
    const out = $(`#editPanel [data-pval="${key}"]`);
    if (out) out.textContent = CH[key].fmt(evalChannel(c, key, masterTime));
    const sl = $(`#editPanel [data-prange="${key}"]`);
    if (sl && document.activeElement !== sl) sl.value = evalChannel(c, key, masterTime);
  });
  refreshDiamonds(c);
}
function toggleKf(c, key) {
  pushHistory();
  const ex = kfAt(c, key, masterTime);
  if (ex) removeKf(c, key, ex);
  else addKf(c, key, masterTime, evalChannel(c, key, masterTime));
  selKfs = [];
  renderTimeline();
  drawFrame();
  scheduleSave();
  rerenderInspector();
  toast(ex ? 'Keyframe dihapus' : CH[key].label + ': keyframe ditambah');
}
function goKf(c, key, dir) {
  const times = channelTimes(c, key);
  if (!times.length) { toast('Belum ada keyframe'); return; }
  const t = dir < 0 ? [...times].reverse().find(x => x < masterTime - 0.002) : times.find(x => x > masterTime + 0.002);
  if (t == null) { toast(dir < 0 ? 'Keyframe pertama' : 'Keyframe terakhir'); return; }
  seekTime(t);
  refreshInspectorValues();
}
function propRow(c, key) {
  const meta = CH[key];
  const arr = channelOf(c, key) || [];
  const kf = kfAt(c, key, masterTime);
  const v = evalChannel(c, key, masterTime);
  return `<div class="prow" data-prop="${key}">
    <div class="prow-head">
      <span class="pname">${meta.label}</span>
      <span class="pval" data-pval="${key}">${meta.fmt(v)}</span>
      <span class="kft">
        <button class="mini" data-pk="prev" data-prop="${key}" title="Keyframe sebelumnya">&#8249;</button>
        <button class="dia ${arr.length ? 'has' : ''} ${kf ? 'on' : ''}" data-pk="toggle" data-prop="${key}" title="Keyframe di playhead">&#9670;</button>
        <button class="mini" data-pk="next" data-prop="${key}" title="Keyframe berikutnya">&#8250;</button>
      </span>
    </div>
    <input type="range" data-prange="${key}" min="${meta.min}" max="${meta.max}" step="${meta.step}" value="${v}">
  </div>`;
}
function paneTransform(c) {
  const isMedia = c.kind === 'video' || c.kind === 'image';
  let html = `<div class="insp-section">
    <div class="insp-title">Layer</div>
    <label>Nama</label><input id="propName" type="text" value="${esc(c.name)}">
    <label>Track</label>
    <select id="propTrack">
      ${c.kind === 'audio'
        ? `<option value="audio" ${c.track === 'audio' ? 'selected' : ''}>Audio</option><option value="audio2" ${c.track === 'audio2' ? 'selected' : ''}>Audio 2</option>`
        : c.kind === 'text'
          ? `<option value="text">Teks</option>`
          : (c.kind === 'shape' || c.kind === 'mesh')
            ? `<option value="overlay">Overlay</option>`
            : `<option value="video" ${c.track === 'video' ? 'selected' : ''}>Video</option><option value="overlay" ${c.track === 'overlay' ? 'selected' : ''}>Overlay</option>`}
    </select>
    <div class="insp-grid" style="margin-top:6px">
      <label>Mulai timeline<input id="propTLStart" type="number" step="0.01" min="0" value="${Number(c.timelineStart.toFixed(3))}"></label>
      <label>Durasi (s)<input id="propDur" type="number" step="0.01" min="0.1" value="${Number(c.duration.toFixed(3))}"></label>
    </div>
  </div>
  <div class="insp-section">
    <div class="insp-title">Transform</div>
    ${['x', 'y', 'scaleX', 'scaleY', 'rotation', 'anchorX', 'anchorY', 'opacity'].map(k => propRow(c, k)).join('')}
    <div class="btn-grid" style="margin-top:6px">
      <button id="resetTransform">Reset transform</button><button id="copyProps">Salin efek</button>
      <button id="pasteProps">Tempel efek</button><button id="centerObj">Tengah kanvas</button>
      <button id="groupBtn">Group</button><button id="ungroupBtn">Ungroup</button>
    </div>
  </div>`;
  if (isMedia) {
    html += `<div class="insp-section">
      <div class="insp-title">Crop</div>
      ${['cropX', 'cropY', 'cropW', 'cropH'].map((id, i) => {
        const cr = c.crop || { x: 0, y: 0, w: 1, h: 1 };
        const vals = [cr.x, cr.y, cr.w, cr.h];
        const mins = [0, 0, 0.1, 0.1];
        return `<div class="prop-head"><span>${['Crop X', 'Crop Y', 'Lebar', 'Tinggi'][i]}</span><b id="${id}Val">${(vals[i] || 0).toFixed(2)}</b></div>
        <input id="${id}" type="range" min="${mins[i]}" max="1" step="0.01" value="${vals[i] || 0}">`;
      }).join('')}
    </div>`;
  }
  if (c.kind === 'text') {
    html += `<div class="insp-section">
      <div class="insp-title">Teks</div>
      <label>Isi teks</label><textarea id="textBody">${esc(c.text)}</textarea>
      <div class="prop-head"><span>Ukuran font</span><b id="fontSizeVal">${c.fontSize}px</b></div>
      <input id="fontSize" type="range" min="8" max="180" step="1" value="${c.fontSize}">
      <label>Warna</label><div class="color-line"><input id="fontColor" type="color" value="${c.fontColor}"></div>
      <label>Font</label>
      <select id="fontFamily">
        <option value="Plus Jakarta Sans" ${c.fontFamily === 'Plus Jakarta Sans' ? 'selected' : ''}>Plus Jakarta Sans</option>
        <option value="Arial" ${c.fontFamily === 'Arial' ? 'selected' : ''}>Arial</option>
        <option value="Georgia" ${c.fontFamily === 'Georgia' ? 'selected' : ''}>Georgia</option>
        <option value="Courier New" ${c.fontFamily === 'Courier New' ? 'selected' : ''}>Courier New</option>
      </select>
      <div class="check-row"><input id="textBold" type="checkbox" ${c.bold ? 'checked' : ''}><label for="textBold">Tebal</label></div>
    </div>`;
  }
  if (c.kind === 'shape') {
    html += `<div class="insp-section"><div class="insp-title">Warna elemen</div><div class="color-line"><input id="shapeColor" type="color" value="${c.color || '#ffffff'}"></div></div>`;
  }
  html += `<div class="insp-section">
    <div class="insp-title">Layer &amp; aksi</div>
    <label>Urutan layer</label><input id="propZ" type="number" value="${c.zIndex}">
    <div class="btn-grid" style="margin-top:5px">
      <button id="layerUp">Naik</button><button id="layerDown">Turun</button>
      <button id="dupClip">Duplikat</button><button id="splitClip">Split</button>
      <button id="delClip" class="danger">Hapus</button><button id="graphOpenBtn">Graph Editor</button>
    </div>
  </div>`;
  return html;
}
function paneEffects(c) {
  const isMedia = c.kind === 'video' || c.kind === 'image';
  let html = `<div class="insp-section">
    <div class="insp-title">Preset animasi</div>
    <div class="preset-grid">
      <button data-preset="fadeIn">Fade In</button>
      <button data-preset="fadeOut">Fade Out</button>
      <button data-preset="slideIn">Slide In</button>
      <button data-preset="rotateIn">Rotate In</button>
      <button data-preset="smoothZoom">Smooth Zoom</button>
      <button data-preset="shake">Shake</button>
      <button data-preset="popIn">Pop In</button>
      <button data-preset="clearAnim">Hapus animasi</button>
    </div>
  </div>
  <div class="insp-section">
    <div class="insp-title">Effects</div>
    ${['brightness', 'contrast', 'saturate', 'blur', 'shake'].map(k => propRow(c, k)).join('')}
  </div>
  <div class="insp-section">
    <div class="insp-title">Mask</div>
    <label>Jenis mask</label>
    <select id="propMask">
      <option value="none" ${(c.mask || 'none') === 'none' ? 'selected' : ''}>Tidak ada</option>
      <option value="rect" ${c.mask === 'rect' ? 'selected' : ''}>Rectangle</option>
      <option value="circle" ${c.mask === 'circle' ? 'selected' : ''}>Circle</option>
      <option value="rounded" ${c.mask === 'rounded' ? 'selected' : ''}>Sudut membulat</option>
    </select>
    ${['maskX', 'maskY', 'maskW', 'maskH', 'maskFeather'].map(k => propRow(c, k)).join('')}
  </div>
  <div class="insp-section">
    <div class="insp-title">Fade &amp; motion</div>
    <div class="insp-grid">
      <label>Fade in (s)<input id="propFadeIn" type="number" step="0.1" min="0" value="${Number(c.fadeIn || 0)}"></label>
      <label>Fade out (s)<input id="propFadeOut" type="number" step="0.1" min="0" value="${Number(c.fadeOut || 0)}"></label>
    </div>
    <div class="prop-head"><span>Motion blur</span><b id="propMBVal">${Number(c.motionBlur || 0)}</b></div>
    <input id="propMB" type="range" min="0" max="100" step="1" value="${Number(c.motionBlur || 0)}">
  </div>
  <div class="insp-section">
    <div class="insp-title">Transisi</div>
    <label>Jenis</label>
    <select id="propTransition">
      <option value="none" ${c.transition === 'none' ? 'selected' : ''}>Tidak ada</option>
      <option value="fade" ${c.transition === 'fade' ? 'selected' : ''}>Fade</option>
      <option value="slide" ${c.transition === 'slide' ? 'selected' : ''}>Slide</option>
    </select>
    <div class="prop-head"><span>Durasi</span><b id="propTransDurVal">${c.transitionDuration}s</b></div>
    <input id="propTransDur" type="range" min="0" max="2" step="0.05" value="${c.transitionDuration}">
  </div>`;
  if (isMedia) {
    html += `<div class="insp-section">
      <div class="insp-title">Chroma key</div>
      <div class="check-row"><input id="chromaOn" type="checkbox" ${c.chromaEnabled ? 'checked' : ''}><label for="chromaOn">Aktifkan chroma key</label></div>
      <label>Warna kunci</label><div class="color-line"><input id="chromaColor" type="color" value="${c.chromaColor}"></div>
      <div class="prop-head"><span>Similarity</span><b id="chromaSimVal">${c.chromaSimilarity}</b></div>
      <input id="chromaSim" type="range" min="0" max="1" step="0.01" value="${c.chromaSimilarity}">
      <div class="prop-head"><span>Smoothness</span><b id="chromaSmoothVal">${c.chromaSmoothness}</b></div>
      <input id="chromaSmooth" type="range" min="0" max="0.5" step="0.01" value="${c.chromaSmoothness}">
      <div class="prop-head"><span>Spill</span><b id="chromaSpillVal">${c.chromaSpill}</b></div>
      <input id="chromaSpill" type="range" min="0" max="1" step="0.01" value="${c.chromaSpill}">
    </div>`;
  }
  return html;
}
function kfSelected(prop, t) { return selKfs.some(s => s.prop === prop && Math.abs(s.t - t) < 0.001); }
function paneKeyframes(c) {
  const time = masterTime;
  const active = selKfs.length ? selKfs[0] : null;
  let html = `<div class="insp-section">
    <div class="insp-title">Keyframe</div>
    <div class="kf-bar">
      <button id="kfAddHere" class="primary small-btn">+ Keyframe</button>
      <button id="kfGraph" class="ghost-btn small-btn">Graph</button>
      <span class="muted small">${fmtClock(time)}</span>
    </div>`;
  if (active) {
    const kf = (channelOf(c, active.prop) || []).find(x => Math.abs(x.t - active.t) < 0.001);
    html += `<div class="kf-edit">
      <div class="kf-edit-row"><span>${CH[active.prop] ? CH[active.prop].label : active.prop}</span>
        <input id="kfTime" type="number" step="${(1 / (fps || 30)).toFixed(4)}" value="${Number(active.t.toFixed(3))}">
        <input id="kfVal" type="number" step="0.01" value="${kf ? Number(kf.v.toFixed(3)) : 0}">
      </div>
      <div class="kf-edit-row">
        <select id="kfEase">${EASE_LIST.map(([v, l]) => `<option value="${v}" ${kf && kf.ease === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button id="kfDup" class="mini-btn">Duplikat</button>
        <button id="kfCopy" class="mini-btn">Salin</button>
        <button id="kfPaste" class="mini-btn">Tempel</button>
        <button id="kfDel" class="mini-btn danger">Hapus</button>
      </div>
      <p class="muted small">${selKfs.length} keyframe dipilih</p>
    </div>`;
  }
  html += `</div>`;
  const keys = CH_KEYS.filter(k => (channelOf(c, k) || []).length > 0 || CH[k].group === 'transform');
  html += `<div class="insp-section"><div class="insp-title">Channel animasi</div>`;
  for (const key of keys) {
    const arr = channelOf(c, key) || [];
    const v = evalChannel(c, key, masterTime);
    html += `<div class="kfrow" data-prop="${key}">
      <div class="kfrow-head">
        <button class="dia ${arr.length ? 'has' : ''} ${kfAt(c, key, masterTime) ? 'on' : ''}" data-pk="toggle" data-prop="${key}" title="Keyframe di playhead">&#9670;</button>
        <span class="pname">${CH[key].label}</span>
        <span class="pval">${CH[key].fmt(v)}</span>
        <button class="mini" data-pk="prev" data-prop="${key}" title="Sebelumnya">&#8249;</button>
        <button class="mini" data-pk="next" data-prop="${key}" title="Berikutnya">&#8250;</button>
        <button class="mini kf-clear" data-kfclear="${key}" title="Hapus semua keyframe properti ini">&#10005;</button>
      </div>
      <div class="kf-strip" data-strip="${key}">
        ${arr.map(k => `<span class="kf-dot ${kfSelected(key, k.t) ? 'sel' : ''}" data-kfd="${key}" data-t="${k.t}" style="left:${clamp(((k.t - c.timelineStart) / Math.max(0.01, c.duration)) * 100, 0, 100).toFixed(2)}%"></span>`).join('')}
      </div>
    </div>`;
  }
  html += `</div>`;
  return html;
}
function paneMesh(c) {
  const m = c.mesh;
  if (!m) return '';
  const lt = meshLocalTime(c);
  const poseBtns = m.poses.map((p, i) => `<button class="mesh-pose ${Math.abs(p.t - lt) <= 0.06 ? 'on' : ''}" data-pose="${i}">${p.t.toFixed(2)}s</button>`).join('');
  return `<div class="insp-section">
    <div class="insp-title">Mesh 2D &middot; vertex</div>
    <p class="muted small">Seret titik di kanvas. Pindahkan playhead lalu seret lagi untuk membuat pose animasi baru.</p>
    <div class="btn-grid" style="margin-top:5px">
      <button id="meshPoseAdd">+ Pose di sini</button>
      <button id="meshPoseDel">Hapus pose</button>
      <button id="meshResetPose">Reset pose</button>
      <button id="meshWave">Gelombang</button>
      <button id="meshTwist">Twist</button>
      <button id="meshPulse">Denyut</button>
    </div>
    <div class="mesh-poses">${poseBtns}</div>
    <p class="muted small">${m.poses.length} pose &middot; pose aktif ditandai.</p>
  </div>
  <div class="insp-section">
    <div class="insp-title">Bentuk mesh</div>
    <div class="insp-grid">
      <label>Kolom<input id="meshCols" type="number" min="2" max="12" value="${m.cols}"></label>
      <label>Baris<input id="meshRows" type="number" min="2" max="12" value="${m.rows}"></label>
    </div>
    <div class="prop-head"><span>Ukuran</span><b id="meshSizeVal">${Math.round(m.size)}px</b></div>
    <input id="meshSize" type="range" min="80" max="640" step="10" value="${m.size}">
    <label>Warna A</label><div class="color-line"><input id="meshColorA" type="color" value="${m.colorA}"></div>
    <label>Warna B</label><div class="color-line"><input id="meshColorB" type="color" value="${m.colorB}"></div>
    <div class="check-row"><input id="meshWire" type="checkbox" ${m.wire ? 'checked' : ''}><label for="meshWire">Tampilkan garis mesh</label></div>
  </div>`;
}
function meshPreset(c, kind) {
  const m = c.mesh;
  if (!m) return;
  pushHistory();
  const D = Math.max(0.5, c.duration);
  const frames = [0, 0.25, 0.5, 0.75, 1].map(f => snapFrame(f * D));
  m.poses = frames.map((t, fi) => {
    const phase = (fi / 4) * Math.PI * 2;
    return {
      t, pts: m.rest.map((p, i) => {
        const col = i % m.cols, row = Math.floor(i / m.cols);
        const u = m.cols > 1 ? col / (m.cols - 1) : 0;
        const v = m.rows > 1 ? row / (m.rows - 1) : 0;
        let x = p.x, y = p.y;
        if (kind === 'wave') {
          y += Math.sin(phase + u * Math.PI * 2) * 0.14;
          x += Math.cos(phase + v * Math.PI * 2) * 0.05;
        } else if (kind === 'twist') {
          const a = Math.sin(phase) * 0.9 * (v - 0.5);
          const cs = Math.cos(a), sn = Math.sin(a);
          x = p.x * cs - p.y * sn; y = p.x * sn + p.y * cs;
        } else if (kind === 'pulse') {
          const k = 1 + Math.sin(phase) * 0.22 * (1 - Math.hypot(u - 0.5, v - 0.5));
          x *= k; y *= k;
        }
        return { x, y };
      })
    };
  });
  drawFrame(); rerenderInspector(); scheduleSave();
  toast('Animasi ' + kind + ' diterapkan ke mesh');
}
function bindMeshInspector(c, panel) {
  const m = c.mesh;
  const size = $('#meshSize', panel);
  if (size) {
    size.addEventListener('pointerdown', beginEdit);
    size.addEventListener('input', () => {
      m.size = clamp(parseInt(size.value, 10) || 380, 80, 640);
      const out = $('#meshSizeVal', panel);
      if (out) out.textContent = Math.round(m.size) + 'px';
      drawFrame();
    });
    size.addEventListener('change', () => { endEdit(); scheduleSave(); });
  }
  const cols = $('#meshCols', panel), rows = $('#meshRows', panel);
  const rebuild = () => {
    const nc = clamp(parseInt(cols.value, 10) || m.cols, 2, 12);
    const nr = clamp(parseInt(rows.value, 10) || m.rows, 2, 12);
    if (nc === m.cols && nr === m.rows) return;
    pushHistory();
    c.mesh = normalizeMesh({ ...m, cols: nc, rows: nr, rest: null, poses: [] });
    drawFrame(); rerenderInspector(); scheduleSave();
    toast('Grid mesh: ' + nc + ' x ' + nr);
  };
  if (cols) cols.addEventListener('change', rebuild);
  if (rows) rows.addEventListener('change', rebuild);
  const colorBind = (id, key) => {
    const el = $(id, panel);
    if (!el) return;
    el.addEventListener('focus', beginEdit);
    el.addEventListener('input', () => { m[key] = el.value; drawFrame(); });
    el.addEventListener('change', () => { endEdit(); scheduleSave(); });
  };
  colorBind('#meshColorA', 'colorA');
  colorBind('#meshColorB', 'colorB');
  const wire = $('#meshWire', panel);
  if (wire) wire.addEventListener('change', () => { m.wire = wire.checked; drawFrame(); scheduleSave(); });
  $$('.mesh-pose', panel).forEach(b => b.addEventListener('click', () => {
    const p = m.poses[parseInt(b.dataset.pose, 10)];
    if (!p) return;
    seekTime(c.timelineStart + p.t);
    rerenderInspector();
  }));
  const btn = (id, fn) => { const el = $('#' + id, panel); if (el) el.addEventListener('click', fn); };
  btn('meshPoseAdd', () => {
    pushHistory(); ensureMeshPose(c);
    drawFrame(); rerenderInspector(); scheduleSave();
    toast('Pose mesh dibuat di ' + fmtClock(masterTime));
  });
  btn('meshPoseDel', () => {
    if (m.poses.length <= 1) { toast('Minimal satu pose'); return; }
    const lt = meshLocalTime(c);
    let idx = 0;
    m.poses.forEach((p, i) => { if (Math.abs(p.t - lt) < Math.abs(m.poses[idx].t - lt)) idx = i; });
    pushHistory();
    m.poses.splice(idx, 1);
    drawFrame(); rerenderInspector(); scheduleSave();
    toast('Pose dihapus');
  });
  btn('meshResetPose', () => {
    pushHistory();
    const pose = ensureMeshPose(c);
    pose.pts = m.rest.map(p => ({ ...p }));
    drawFrame(); rerenderInspector(); scheduleSave();
    toast('Pose direset');
  });
  btn('meshWave', () => meshPreset(c, 'wave'));
  btn('meshTwist', () => meshPreset(c, 'twist'));
  btn('meshPulse', () => meshPreset(c, 'pulse'));
}
function paneAudio(c) {
  return `<div class="insp-section">
    <div class="insp-title">Audio &amp; kecepatan</div>
    <div class="prop-head"><span>Volume</span><b id="propVolVal">${Math.round((c.volume == null ? 1 : c.volume) * 100)}%</b></div>
    <input id="propVol" type="range" min="0" max="1" step="0.01" value="${c.volume == null ? 1 : c.volume}">
    <div class="prop-head"><span>Kecepatan</span><b id="propSpeedVal">${(c.speed || 1).toFixed(2)}x</b></div>
    <input id="propSpeed" type="range" min="0.25" max="2" step="0.05" value="${c.speed || 1}">
    <div class="check-row"><input id="muteClip" type="checkbox" ${c.volume === 0 ? 'checked' : ''}><label for="muteClip">Bisukan klip</label></div>
  </div>`;
}
function renderInspector() {
  const panel = $('#editPanel');
  if (!panel) return;
  const c = getActive();
  if (!c) {
    panel.innerHTML = '<p class="muted">Pilih klip untuk mengedit.</p>';
    return;
  }
  const tabs = [['transform', 'Transform'], ['effects', 'Efek'], ['keyframes', 'Keyframe']];
  if (c.kind === 'video' || c.kind === 'audio') tabs.push(['audio', 'Audio']);
  if (c.kind === 'mesh') tabs.push(['mesh', 'Mesh']);
  if (!tabs.some(t => t[0] === inspTab)) inspTab = 'transform';
  let html = `<div class="insp-top">
    <div class="insp-chips"><span class="chip">${esc(c.kind)}</span><span class="chip gray">${esc(c.track)}</span></div>
    <button id="autoKfBtn" class="auto-kf ${autoKeyframe ? 'on' : ''}" title="Auto keyframe">&#9670; Auto</button>
  </div>
  <div class="sheet-transport">
    <button data-sheet="play" title="Putar">&#9654;</button>
    <button data-sheet="pause" title="Jeda">&#10074;&#10074;</button>
    <span id="sheetTime" class="st-time">${fmtClock(masterTime)}</span>
    <span class="st-time">${fmtClock(projectDuration())}</span>
  </div>
  <div class="insp-tabs">${tabs.map(t => `<button data-itab="${t[0]}" class="${inspTab === t[0] ? 'active' : ''}">${t[1]}</button>`).join('')}</div>
  <div class="insp-pane">`;
  if (inspTab === 'transform') html += paneTransform(c);
  else if (inspTab === 'effects') html += paneEffects(c);
  else if (inspTab === 'keyframes') html += paneKeyframes(c);
  else if (inspTab === 'mesh') html += paneMesh(c);
  else html += paneAudio(c);
  html += '</div>';
  panel.innerHTML = html;
  bindInspector(c, panel);
}

function bindInspector(c, panel) {
  // tabs
  $$('[data-itab]', panel).forEach(b => b.addEventListener('click', () => { inspTab = b.dataset.itab; renderInspector(); }));
  $$('[data-sheet]', panel).forEach(b => b.addEventListener('click', () => { if (b.dataset.sheet === 'play') play(); else pause(); }));
  const autoBtn = $('#autoKfBtn', panel);
  if (autoBtn) autoBtn.addEventListener('click', () => {
    autoKeyframe = !autoKeyframe;
    autoBtn.classList.toggle('on', autoKeyframe);
    toast(autoKeyframe ? 'Auto keyframe aktif' : 'Auto keyframe nonaktif');
  });
  // per property controls
  $$('.prow', panel).forEach(row => {
    const key = row.dataset.prop;
    const range = row.querySelector('[data-prange]');
    const out = row.querySelector('[data-pval]');
    if (range) {
      range.addEventListener('pointerdown', beginEdit);
      range.addEventListener('focus', beginEdit);
      range.addEventListener('input', () => {
        const v = parseFloat(range.value);
        applyTransformProp(c, key, v);
        if (out) out.textContent = CH[key].fmt(v);
        drawFrame();
      });
      range.addEventListener('change', () => {
        endEdit();
        scheduleSave();
        drawFrame();
        refreshDiamonds(c);
      });
    }
  });
  $$('[data-pk]', panel).forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.prop;
      if (btn.dataset.pk === 'toggle') toggleKf(c, key);
      else goKf(c, key, btn.dataset.pk === 'prev' ? -1 : 1);
    });
  });
  // name, track, timing
  const name = $('#propName', panel);
  if (name) {
    name.addEventListener('focus', beginEdit);
    name.addEventListener('input', () => { c.name = name.value; });
    name.addEventListener('change', () => { endEdit(); renderTimeline(); renderMediaPanel(); scheduleSave(); });
  }
  const trackSel = $('#propTrack', panel);
  if (trackSel) trackSel.addEventListener('change', () => {
    beginEdit(); c.track = trackSel.value; c.zIndex = clips.length; endEdit(); renderAll(); scheduleSave();
  });
  const numBind = (id, apply) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('focus', beginEdit);
    el.addEventListener('change', () => {
      const v = parseFloat(el.value);
      if (!isFinite(v)) return;
      apply(v);
      endEdit();
      renderTimeline(); updateTransport(); drawFrame(); scheduleSave(); rerenderInspector();
    });
  };
  numBind('propTLStart', v => { c.timelineStart = Math.max(0, snapFrame(v)); });
  numBind('propDur', v => { setClipDuration(c, v); });
  numBind('propFadeIn', v => { c.fadeIn = Math.max(0, v); });
  numBind('propFadeOut', v => { c.fadeOut = Math.max(0, v); });
  // crop
  const bindRange = (id, apply, unit = '', labelId) => {
    const el = document.getElementById(id);
    if (!el) return;
    const out = document.getElementById(labelId || (id + 'Val'));
    el.addEventListener('pointerdown', beginEdit);
    el.addEventListener('focus', beginEdit);
    el.addEventListener('input', () => {
      const v = parseFloat(el.value);
      apply(v);
      if (out) out.textContent = unit === '%' ? Math.round(v) + '%' : (id.startsWith('crop') ? v.toFixed(2) : v + unit);
      drawFrame();
    });
    el.addEventListener('change', () => { endEdit(); scheduleSave(); });
  };
  bindRange('cropX', v => { c.crop.x = clamp(v, 0, 1 - c.crop.w); }, '.2');
  bindRange('cropY', v => { c.crop.y = clamp(v, 0, 1 - c.crop.h); }, '.2');
  bindRange('cropW', v => { c.crop.w = Math.min(v, 1 - c.crop.x); }, '.2');
  bindRange('cropH', v => { c.crop.h = Math.min(v, 1 - c.crop.y); }, '.2');
  bindRange('propTransDur', v => { c.transitionDuration = v; }, 's');
  bindRange('chromaSim', v => { c.chromaSimilarity = v; });
  bindRange('chromaSmooth', v => { c.chromaSmoothness = v; });
  bindRange('chromaSpill', v => { c.chromaSpill = v; });
  bindRange('fontSize', v => { c.fontSize = v; }, 'px');
  bindRange('propMB', v => { c.motionBlur = v; }, '', 'propMBVal');
  bindRange('propVol', v => { c.volume = v; if (c.media) c.media.volume = v; }, '%', 'propVolVal');
  bindRange('propSpeed', v => { c.speed = v; if (c.media) c.media.playbackRate = v; }, 'x', 'propSpeedVal');
  const sp = $('#propSpeed', panel);
  if (sp) sp.addEventListener('change', () => {
    if (c.end != null) c.duration = Math.max(0.1, (c.end - (c.start || 0)) / (c.speed || 1));
    renderTimeline(); updateTransport();
  });
  const mute = $('#muteClip', panel);
  if (mute) mute.addEventListener('change', () => { beginEdit(); c.volume = mute.checked ? 0 : 1; if (c.media) c.media.volume = c.volume; endEdit(); scheduleSave(); rerenderInspector(); });
  // text, shape, select fields
  const t = $('#textBody', panel);
  if (t) {
    t.addEventListener('focus', beginEdit);
    t.addEventListener('input', () => { c.text = t.value; drawFrame(); });
    t.addEventListener('change', () => { endEdit(); scheduleSave(); });
  }
  const fc = $('#fontColor', panel);
  if (fc) { fc.addEventListener('focus', beginEdit); fc.addEventListener('input', () => { c.fontColor = fc.value; drawFrame(); }); fc.addEventListener('change', () => { endEdit(); scheduleSave(); }); }
  const ff = $('#fontFamily', panel);
  if (ff) ff.addEventListener('change', () => { beginEdit(); c.fontFamily = ff.value; endEdit(); drawFrame(); scheduleSave(); });
  const tb = $('#textBold', panel);
  if (tb) tb.addEventListener('change', () => { beginEdit(); c.bold = tb.checked; endEdit(); drawFrame(); scheduleSave(); });
  const sc = $('#shapeColor', panel);
  if (sc) { sc.addEventListener('focus', beginEdit); sc.addEventListener('input', () => { c.color = sc.value; drawFrame(); }); sc.addEventListener('change', () => { endEdit(); scheduleSave(); }); }
  if (c.kind === 'mesh' && c.mesh) bindMeshInspector(c, panel);
  const mask = $('#propMask', panel);
  if (mask) mask.addEventListener('change', () => { beginEdit(); c.mask = mask.value; endEdit(); drawFrame(); scheduleSave(); rerenderInspector(); });
  const tr = $('#propTransition', panel);
  if (tr) tr.addEventListener('change', () => { beginEdit(); c.transition = tr.value; endEdit(); drawFrame(); scheduleSave(); });
  const chromaOn = $('#chromaOn', panel);
  if (chromaOn) chromaOn.addEventListener('change', () => { beginEdit(); c.chromaEnabled = chromaOn.checked; endEdit(); drawFrame(); scheduleSave(); });
  const chromaColor = $('#chromaColor', panel);
  if (chromaColor) { chromaColor.addEventListener('focus', beginEdit); chromaColor.addEventListener('input', () => { c.chromaColor = chromaColor.value; drawFrame(); }); chromaColor.addEventListener('change', () => { endEdit(); scheduleSave(); }); }
  const z = $('#propZ', panel);
  if (z) z.addEventListener('change', () => { beginEdit(); c.zIndex = parseInt(z.value) || 0; endEdit(); drawFrame(); scheduleSave(); });
  // presets
  $$('[data-preset]', panel).forEach(b => b.addEventListener('click', () => applyPreset(c, b.dataset.preset)));
  // buttons
  const bindBtn = (id, fn) => { const el = $('#' + id, panel); if (el) el.addEventListener('click', fn); };
  bindBtn('resetTransform', resetTransform);
  bindBtn('copyProps', copyProps);
  bindBtn('pasteProps', pasteProps);
  bindBtn('centerObj', () => { pushHistory(); applyTransformProp(c, 'x', 0.5); applyTransformProp(c, 'y', 0.5); drawFrame(); rerenderInspector(); scheduleSave(); });
  bindBtn('groupBtn', groupSelected);
  bindBtn('ungroupBtn', ungroupSelected);
  bindBtn('dupClip', () => duplicateClip(c));
  bindBtn('splitClip', splitActive);
  bindBtn('delClip', () => deleteClip(c));
  bindBtn('layerUp', () => moveLayer(1));
  bindBtn('layerDown', () => moveLayer(-1));
  bindBtn('graphOpenBtn', () => openGraph());
  // keyframe tab
  bindBtn('kfAddHere', () => {
    const key = selKfs.length ? selKfs[0].prop : 'x';
    pushHistory();
    addKf(c, key, masterTime, evalChannel(c, key, masterTime));
    renderTimeline(); drawFrame(); scheduleSave(); rerenderInspector();
    toast(CH[key].label + ': keyframe ditambah');
  });
  bindBtn('kfGraph', () => openGraph());
  bindBtn('kfDel', () => {
    pushHistory();
    selKfs.forEach(s => { const a = channelOf(c, s.prop); if (!a) return; const k = a.find(x => Math.abs(x.t - s.t) < 0.001); if (k) removeKf(c, s.prop, k); });
    selKfs = [];
    renderTimeline(); drawFrame(); scheduleSave(); rerenderInspector();
  });
  bindBtn('kfDup', () => {
    pushHistory();
    const add = [];
    selKfs.forEach(s => { const a = channelOf(c, s.prop); if (!a) return; const k = a.find(x => Math.abs(x.t - s.t) < 0.001); if (k) add.push({ prop: s.prop, k: { t: Math.min(c.timelineStart + c.duration, k.t + 0.2), v: k.v, ease: k.ease, bezier: k.bezier ? cloneData(k.bezier) : undefined } }); });
    add.forEach(x => { const a = ensureChannel(c, x.prop); a.push(x.k); a.sort((p, q) => p.t - q.t); });
    renderTimeline(); drawFrame(); scheduleSave(); rerenderInspector();
  });
  bindBtn('kfCopy', () => {
    if (!selKfs.length) { toast('Pilih keyframe'); return; }
    const t0 = Math.min(...selKfs.map(s => s.t));
    kfClipboard = selKfs.map(s => { const a = channelOf(c, s.prop) || []; const k = a.find(x => Math.abs(x.t - s.t) < 0.001); return k ? { prop: s.prop, off: k.t - t0, v: k.v, ease: k.ease, bezier: k.bezier ? cloneData(k.bezier) : undefined } : null; }).filter(Boolean);
    toast(kfClipboard.length + ' keyframe disalin');
  });
  bindBtn('kfPaste', () => {
    if (!kfClipboard.length) { toast('Belum ada keyframe disalin'); return; }
    pushHistory();
    kfClipboard.forEach(x => addKf(c, x.prop, masterTime + x.off, x.v, x.ease));
    renderTimeline(); drawFrame(); scheduleSave(); rerenderInspector();
    toast('Keyframe ditempel');
  });
  const kfTime = $('#kfTime', panel);
  if (kfTime) kfTime.addEventListener('change', () => {
    const v = parseFloat(kfTime.value);
    if (!isFinite(v)) return;
    moveSelectedKeys(c, v - selKfs[0].t, true);
  });
  const kfVal = $('#kfVal', panel);
  if (kfVal) kfVal.addEventListener('change', () => {
    const v = parseFloat(kfVal.value);
    if (!isFinite(v)) return;
    pushHistory();
    selKfs.forEach(s => { const a = channelOf(c, s.prop) || []; const k = a.find(x => Math.abs(x.t - s.t) < 0.001); if (k) k.v = v; });
    drawFrame(); scheduleSave(); rerenderInspector();
  });
  const kfEase = $('#kfEase', panel);
  if (kfEase) kfEase.addEventListener('change', () => {
    pushHistory();
    selKfs.forEach(s => {
      const a = channelOf(c, s.prop) || [];
      const k = a.find(x => Math.abs(x.t - s.t) < 0.001);
      if (k) { k.ease = kfEase.value; if (k.ease === 'bezier') k.bezier = cloneData(EASE_BEZIER.bezier); }
    });
    drawFrame(); scheduleSave();
  });
  $$('[data-kfclear]', panel).forEach(b => b.addEventListener('click', () => {
    const key = b.dataset.kfclear;
    if (!confirm('Hapus semua keyframe ' + CH[key].label + '?')) return;
    pushHistory();
    c.ch[key] = [];
    delete c.ch[key];
    selKfs = [];
    renderTimeline(); renderInspector(); drawFrame(); scheduleSave();
  }));
  // keyframe strip drag
  $$('.kf-strip', panel).forEach(strip => {
    const key = strip.dataset.strip;
    strip.addEventListener('pointerdown', (e) => {
      const dot = e.target.closest('[data-kfd]');
      if (!dot) {
        const r = strip.getBoundingClientRect();
        const p = clamp((e.clientX - r.left) / r.width, 0, 1);
        seekTime(snapFrame(c.timelineStart + p * c.duration));
        refreshInspectorValues();
        return;
      }
      e.preventDefault();
      const t = parseFloat(dot.dataset.t);
      const already = kfSelected(key, t);
      if (e.shiftKey) {
        if (already) selKfs = selKfs.filter(s => !(s.prop === key && Math.abs(s.t - t) < 0.001));
        else selKfs.push({ prop: key, t });
      } else if (!already) {
        selKfs = [{ prop: key, t }];
      }
      const startX = e.clientX;
      const base = selKfs.map(s => ({ ...s }));
      const rect = strip.getBoundingClientRect();
      beginEdit();
      renderInspector();
      const onMove = (ev) => {
        const dt = ((ev.clientX - startX) / rect.width) * c.duration;
        selKfs = base.map(s => ({ prop: s.prop, t: clamp(snapFrame(s.t + dt), c.timelineStart, c.timelineStart + c.duration) }));
        synthKeys(c, selKfs, base);
        drawFrame();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        endEdit();
        renderTimeline(); drawFrame(); scheduleSave(); rerenderInspector();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp, { once: true });
    });
  });
  refreshDiamonds(c);
}
function synthKeys(c, targets, base) {
  targets.forEach((s, i) => {
    const a = channelOf(c, s.prop);
    if (!a) return;
    const b = base[i];
    const k = a.find(x => Math.abs(x.t - b.t) < 0.001);
    if (k) k.t = s.t;
    a.sort((p, q) => p.t - q.t);
  });
}
function moveSelectedKeys(c, delta, absolute) {
  if (!selKfs.length) return;
  const base = selKfs.map(s => ({ ...s }));
  pushHistory();
  base.forEach(s => {
    const a = channelOf(c, s.prop);
    if (!a) return;
    const k = a.find(x => Math.abs(x.t - s.t) < 0.001);
    if (!k) return;
    k.t = absolute ? clamp(snapFrame(s.t + delta), c.timelineStart, c.timelineStart + c.duration) : clamp(snapFrame(k.t + delta), c.timelineStart, c.timelineStart + c.duration);
    a.sort((p, q) => p.t - q.t);
  });
  selKfs = base.map(s => ({ prop: s.prop, t: clamp(snapFrame(s.t + delta), c.timelineStart, c.timelineStart + c.duration) }));
  renderTimeline(); drawFrame(); scheduleSave(); rerenderInspector();
}

/* ================= presets ================= */
function applyPreset(c, name) {
  if (!c) return;
  pushHistory();
  const st = c.timelineStart;
  const en = c.timelineStart + c.duration;
  const d = Math.min(0.6, c.duration * 0.4);
  if (name === 'fadeIn') { addKf(c, 'opacity', st, 0, 'easeOut'); addKf(c, 'opacity', st + d, 1); }
  else if (name === 'fadeOut') { addKf(c, 'opacity', en - d, 1, 'easeIn'); addKf(c, 'opacity', en, 0); }
  else if (name === 'slideIn') { const x = baseVal(c, 'x'); addKf(c, 'x', st, x - 0.3, 'easeOut'); addKf(c, 'x', st + d, x); }
  else if (name === 'rotateIn') { addKf(c, 'rotation', st, -45, 'easeOut'); addKf(c, 'rotation', st + d, baseVal(c, 'rotation')); }
  else if (name === 'smoothZoom') { const sx = baseVal(c, 'scaleX'), sy = baseVal(c, 'scaleY'); addKf(c, 'scaleX', st, sx, 'easeInOut'); addKf(c, 'scaleY', st, sy, 'easeInOut'); addKf(c, 'scaleX', en, sx * 1.2); addKf(c, 'scaleY', en, sy * 1.2); }
  else if (name === 'shake') { const a = ensureChannel(c, 'shake'); a.length = 0; addKf(c, 'shake', st, 40, 'linear'); addKf(c, 'shake', st + Math.min(0.5, c.duration), 0); }
  else if (name === 'popIn') { const sx = baseVal(c, 'scaleX'), sy = baseVal(c, 'scaleY'); addKf(c, 'scaleX', st, 0.2, 'easeOut'); addKf(c, 'scaleY', st, 0.2, 'easeOut'); addKf(c, 'scaleX', st + d, sx * 1.08); addKf(c, 'scaleY', st + d, sy * 1.08); addKf(c, 'scaleX', st + d + 0.15, sx); addKf(c, 'scaleY', st + d + 0.15, sy); }
  else if (name === 'clearAnim') { c.ch = {}; selKfs = []; }
  renderTimeline(); drawFrame(); scheduleSave(); rerenderInspector();
  toast('Preset diterapkan');
}
function groupSelected() {
  const ids = selectedIds.size ? Array.from(selectedIds) : (activeId ? [activeId] : []);
  if (ids.length < 2) { toast('Pilih minimal 2 klip'); return; }
  pushHistory();
  const gid = 'g' + Date.now().toString(36);
  clips.forEach(c => { if (ids.includes(c.id)) c.groupId = gid; });
  renderAll(); scheduleSave();
  toast(ids.length + ' klip dikelompokkan');
}
function ungroupSelected() {
  const ids = selectedIds.size ? Array.from(selectedIds) : (activeId ? [activeId] : []);
  pushHistory();
  clips.forEach(c => { if (ids.includes(c.id) || c.id === activeId) delete c.groupId; });
  renderAll(); scheduleSave();
  toast('Grup dibuka');
}

/* ================= Graph editor ================= */
function openGraph() {
  initGraphEditor();
  const c = getActive();
  if (!c) { toast('Pilih klip dulu'); return; }
  const anim = CH_KEYS.filter(k => (channelOf(c, k) || []).length >= 2);
  if (!anim.length) { toast('Butuh minimal 2 keyframe pada satu properti'); return; }
  if (!anim.includes(graphState.channel)) graphState.channel = anim[0];
  graphState.seg = graphSegmentIndex(c);
  const sel = $('#graphChannel');
  if (sel) sel.innerHTML = anim.map(k => `<option value="${k}" ${k === graphState.channel ? 'selected' : ''}>${CH[k].label}</option>`).join('');
  $('#graphModal').classList.remove('hidden');
  drawGraph();
}
function graphPair(c) {
  const a = channelOf(c, graphState.channel) || [];
  if (a.length < 2) return null;
  const i = clamp(graphState.seg, 0, a.length - 2);
  return { k1: a[i], k2: a[i + 1], i };
}
function graphSegmentIndex(c) {
  const a = channelOf(c, graphState.channel) || [];
  if (a.length < 2) return 0;
  let i = 0;
  while (i < a.length - 1 && a[i + 1].t <= masterTime) i++;
  return clamp(i, 0, a.length - 2);
}
function initGraphEditor() {
  if (initGraphEditor.done) return;
  initGraphEditor.done = true;
  const modal = $('#graphModal');
  if (!modal) return;
  $('#graphClose').addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
  $('#graphChannel').addEventListener('change', (e) => { graphState.channel = e.target.value; const c = getActive(); if (c) graphState.seg = graphSegmentIndex(c); drawGraph(); });
  $('#graphPrev').addEventListener('click', () => { graphState.seg = Math.max(0, graphState.seg - 1); drawGraph(); });
  $('#graphNext').addEventListener('click', () => { const c = getActive(); const a = c ? (channelOf(c, graphState.channel) || []) : []; graphState.seg = Math.min(Math.max(0, a.length - 2), graphState.seg + 1); drawGraph(); });
  $('#graphZoom').addEventListener('input', (e) => { graphState.zoom = parseInt(e.target.value, 10) || 100; drawGraph(); });
  $('#graphReset').addEventListener('click', () => {
    const c = getActive(); const p = c && graphPair(c);
    if (!c || !p) return;
    pushHistory();
    p.k1.ease = 'linear';
    delete p.k1.bezier;
    drawGraph(); drawFrame(); scheduleSave();
    toast('Kurva direset');
  });
  const cv = $('#graphCanvas');
  cv.addEventListener('pointerdown', (e) => {
    const c = getActive(); if (!c) return;
    const p = graphPair(c); if (!p) return;
    const r = cv.getBoundingClientRect();
    const pad = 40, size = Math.min(cv.width, cv.height) - pad * 2;
    const zoom = graphState.zoom / 100;
    const ox = pad + graphState.panX, oy = cv.height - pad + graphState.panY;
    const toScreen = (x, y) => [ox + x * size * zoom, oy - y * size * zoom];
    const pts = [
      { id: 'p1', x: (p.k1.bezier ? p.k1.bezier[0][0] : EASE_BEZIER[p.k1.ease || 'linear'][0][0]), y: (p.k1.bezier ? p.k1.bezier[0][1] : EASE_BEZIER[p.k1.ease || 'linear'][0][1]) },
      { id: 'p2', x: (p.k2.bezier ? p.k2.bezier[0][0] : EASE_BEZIER[p.k2.ease || 'linear'][1][0]), y: (p.k2.bezier ? p.k2.bezier[0][1] : EASE_BEZIER[p.k2.ease || 'linear'][1][1]) }
    ];
    const hit = pts.find(pt => { const [sx, sy] = toScreen(pt.x, pt.y); return Math.hypot(e.clientX - r.left - sx, e.clientY - r.top - sy) < 18; });
    graphState.drag = { handle: hit ? hit.id : 'pan', startX: e.clientX, startY: e.clientY, panX: graphState.panX, panY: graphState.panY, p };
    if (hit) beginEdit();
    window.addEventListener('pointermove', onGraphMove);
    window.addEventListener('pointerup', onGraphUp, { once: true });
  });
  drawGraph();
}
function graphGeom() {
  const cv = $('#graphCanvas');
  const pad = 40;
  const size = Math.min(cv.width, cv.height) - pad * 2;
  const zoom = graphState.zoom / 100;
  return { cv, pad, size, zoom, ox: pad + graphState.panX, oy: cv.height - pad + graphState.panY };
}
function drawGraph() {
  const cv = $('#graphCanvas');
  if (!cv) return;
  const g = cv.getContext('2d');
  const c = getActive();
  const { pad, size, zoom, ox, oy } = graphGeom();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, cv.width, cv.height);
  g.fillStyle = '#0b0e15';
  g.fillRect(0, 0, cv.width, cv.height);
  g.strokeStyle = 'rgba(255,255,255,.07)';
  g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    g.beginPath(); g.moveTo(pad, oy - (i / 4) * size * zoom); g.lineTo(pad + size * zoom, oy - (i / 4) * size * zoom); g.stroke();
  }
  g.strokeStyle = 'rgba(255,255,255,.18)';
  g.beginPath(); g.moveTo(ox, oy); g.lineTo(ox + size * zoom, oy); g.stroke();
  g.beginPath(); g.moveTo(ox, oy); g.lineTo(ox, oy - size * zoom); g.stroke();
  const p = c && graphPair(c);
  if (!p) { g.fillStyle = '#8b96a8'; g.font = '12px sans-serif'; g.fillText('Pilih channel dengan minimal 2 keyframe', pad, 20); return; }
  const k1 = p.k1, k2 = p.k2;
  const bz = k1.bezier || EASE_BEZIER[k1.ease || 'linear'];
  const bz2 = k2.bezier || bz;
  const p1 = bz[0], p2 = bz2[1];
  if (k1.ease === 'bezier') {
    g.strokeStyle = 'rgba(91,140,255,.8)';
    g.beginPath(); g.moveTo(ox, oy);
    g.bezierCurveTo(ox + p1[0] * size * zoom, oy - p1[1] * size * zoom, ox + p2[0] * size * zoom, oy - p2[1] * size * zoom, ox + size * zoom, oy - size * zoom);
    g.stroke();
  } else {
    g.strokeStyle = '#5b8cff';
    g.beginPath();
    for (let i = 0; i <= 60; i++) {
      const u = i / 60;
      const y = segEase(k1, k2, u);
      const sx = ox + u * size * zoom, sy = oy - y * size * zoom;
      if (i === 0) g.moveTo(sx, sy); else g.lineTo(sx, sy);
    }
    g.stroke();
  }
  g.fillStyle = '#fff';
  [0, 1].forEach(v => { g.beginPath(); g.arc(ox + v * size * zoom, oy - v * size * zoom, 4, 0, Math.PI * 2); g.fill(); });
  if (k1.ease === 'bezier') {
    const drawHandle = (pt, color) => {
      g.strokeStyle = color; g.fillStyle = color;
      g.beginPath(); g.moveTo(ox, oy); g.lineTo(ox + pt[0] * size * zoom, oy - pt[1] * size * zoom); g.stroke();
      g.beginPath(); g.arc(ox + pt[0] * size * zoom, oy - pt[1] * size * zoom, 7, 0, Math.PI * 2); g.fill();
    };
    drawHandle(p1, '#8b5cf6');
    drawHandle(p2, '#3ddc97');
  }
  g.fillStyle = '#8b96a8';
  g.font = '11px sans-serif';
  g.fillText(CH[graphState.channel].label + ' — segmen ' + (p.i + 1), pad, cv.height - 12);
}
function onGraphMove(e) {
  const d = graphState.drag;
  if (!d) return;
  const c = getActive();
  if (!c) return;
  const { cv, pad, size, zoom, ox, oy } = graphGeom();
  if (d.handle === 'pan') {
    graphState.panX = d.panX + (e.clientX - d.startX);
    graphState.panY = d.panY + (e.clientY - d.startY);
    drawGraph();
    return;
  }
  const r = cv.getBoundingClientRect();
  const x = (e.clientX - r.left - ox) / (size * zoom);
  const y = (oy - (e.clientY - r.top)) / (size * zoom);
  const p = d.p;
  if (!p.k1.bezier) p.k1.bezier = cloneData(EASE_BEZIER[p.k1.ease && EASE_BEZIER[p.k1.ease] ? p.k1.ease : 'bezier']);
  p.k1.ease = 'bezier';
  if (d.handle === 'p1') p.k1.bezier[0] = [clamp(x, 0, 1), clamp(y, -0.5, 1.5)];
  else { if (!p.k2.bezier) p.k2.bezier = cloneData(p.k1.bezier); p.k2.bezier[1] = [clamp(x, 0, 1), clamp(y, -0.5, 1.5)]; }
  drawGraph();
  drawFrame();
}
function onGraphUp() {
  window.removeEventListener('pointermove', onGraphMove);
  if (graphState.drag && graphState.drag.handle !== 'pan') {
    endEdit();
    scheduleSave();
    rerenderInspector();
  }
  graphState.drag = null;
}

/* ----------------------------- Media panel / assets ----------------------------- */
function assetThumb(c) {
  if (c.kind === 'image' && c.url) return `<img class="asset-thumb" src="${c.url}" alt="">`;
  if (c.kind === 'video') return '<span class="asset-thumb">&#9654;</span>';
  if (c.kind === 'audio') return '<span class="asset-thumb">&#9835;</span>';
  return '<span class="asset-thumb">&#9633;</span>';
}
function assetItem(c) {
  return `<button class="asset-item ${c.id === activeId ? 'active' : ''}" data-asset="${c.id}">
    ${assetThumb(c)}
    <span class="asset-meta"><strong>${esc(c.name)}</strong><small>${c.duration.toFixed(1)}s · ${esc(c.track)}</small></span>
  </button>`;
}
function renderMediaPanel() {
  const media = clips.filter(c => c.kind === 'video' || c.kind === 'image');
  const audio = clips.filter(c => c.kind === 'audio');
  const m = $('#mediaList');
  const a = $('#audioList');
  if (m) m.innerHTML = media.length ? media.map(assetItem).join('') : '<p class="muted small">Belum ada media.</p>';
  if (a) a.innerHTML = audio.length ? audio.map(assetItem).join('') : '<p class="muted small">Belum ada audio.</p>';
  $$('[data-asset]').forEach(el => el.addEventListener('click', () => {
    const c = clips.find(x => x.id === el.dataset.asset);
    selectClip(el.dataset.asset);
    if (c) seekTime(c.timelineStart + 0.01);
    closeMediaPanel();
  }));
  $$('#mediaTabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === currentTab));
}
let currentTab = 'media';

/* ----------------------------- Add, import ----------------------------- */
function openAddSheet() {
  const s = $('#addSheet');
  if (s) s.classList.remove('hidden');
}
function closeAddSheet() {
  const s = $('#addSheet');
  if (s) s.classList.add('hidden');
}
function chooseFiles(accept, mode) {
  importAccept = accept;
  const input = $('#importInput');
  if (!input) return;
  input.accept = accept;
  input.click();
}
async function importFiles(files) {
  if (!currentProjectId) { toast('Buka proyek dulu'); return; }
  const list = Array.from(files || []);
  if (!list.length) return;
  pushHistory();
  let last = null;
  for (const f of list) {
    const c = createClipFromFile(f, currentProjectId);
    clips.push(c);
    last = c;
    await dbPut('clips', c);
  }
  if (last) activeId = last.id;
  renderAll();
  scheduleSave();
  toast('Diimpor: ' + list.length + ' file');
}
function addTextClip(preset) {
  if (!currentProjectId) { toast('Buka proyek dulu'); return; }
  pushHistory();
  const c = createText(currentProjectId, preset);
  clips.push(c);
  activeId = c.id;
  dbPut('clips', c).catch(() => {});
  renderAll();
  scheduleSave();
  if (window.innerWidth <= 920) openInspector();
  toast('Teks ditambahkan');
}
function addShapeClip(shape) {
  if (!currentProjectId) { toast('Buka proyek dulu'); return; }
  pushHistory();
  const c = createShape(currentProjectId, shape);
  clips.push(c);
  activeId = c.id;
  dbPut('clips', c).catch(() => {});
  renderAll();
  scheduleSave();
  if (window.innerWidth <= 920) openInspector();
  toast('Elemen ditambahkan');
}
function addMeshClip() {
  if (!currentProjectId) { toast('Buka proyek dulu'); return; }
  pushHistory();
  const c = createMesh(currentProjectId);
  clips.push(c);
  activeId = c.id;
  dbPut('clips', c).catch(() => {});
  renderAll();
  scheduleSave();
  if (window.innerWidth <= 920) openInspector();
  inspTab = 'mesh';
  rerenderInspector();
  toast('Mesh 2D ditambahkan. Seret titik di kanvas.');
}

/* ----------------------------- Panels ----------------------------- */
function openMediaPanel() {
  const p = $('#mediaPanel'); if (p) p.classList.add('open');
  const b = $('#panelBackdrop'); if (b) b.classList.remove('hidden');
}
function closeMediaPanel() {
  const p = $('#mediaPanel'); if (p) p.classList.remove('open');
  if (!($('#inspector') && $('#inspector').classList.contains('open'))) {
    const b = $('#panelBackdrop'); if (b) b.classList.add('hidden');
  }
}
function openInspector() {
  const p = $('#inspector'); if (p) p.classList.add('open');
  const b = $('#panelBackdrop'); if (b) b.classList.remove('hidden');
}
function closeInspector() {
  const p = $('#inspector'); if (p) p.classList.remove('open');
  if (!($('#mediaPanel') && $('#mediaPanel').classList.contains('open'))) {
    const b = $('#panelBackdrop'); if (b) b.classList.add('hidden');
  }
}
function closePanels() {
  closeMediaPanel(); closeInspector();
  const b = $('#panelBackdrop'); if (b) b.classList.add('hidden');
}

/* ----------------------------- Export ----------------------------- */
function pickMime(format) {
  if (!window.MediaRecorder) return null;
  const c = format === 'mp4'
    ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4']
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  return c.find(t => MediaRecorder.isTypeSupported(t)) || null;
}
function updateExportInfo() {
  const fmt = $('#exFormat') ? $('#exFormat').value : 'webm';
  const mime = pickMime(fmt);
  const info = $('#exInfo');
  if (!info) return;
  if (!window.MediaRecorder) { info.textContent = 'Browser ini tidak mendukung ekspor video.'; return; }
  if (!mime) {
    info.textContent = fmt === 'mp4' ? 'MP4 tidak didukung. Ekspor akan memakai WebM.' : 'WebM tidak didukung browser ini.';
    return;
  }
  info.textContent = 'Format: ' + mime + '. Ekspor berjalan real-time. Jangan tutup halaman.';
}
function openExportModal() {
  if (isPlaying) pause();
  const m = $('#exportModal');
  if (m) m.classList.remove('hidden');
  updateExportInfo();
  const bar = $('#exProgressBar'); if (bar) bar.style.width = '0%';
  const txt = $('#exProgressText'); if (txt) txt.textContent = '0%';
}
function closeExportModal() {
  if (exporting) { toast('Ekspor sedang berjalan'); return; }
  const m = $('#exportModal'); if (m) m.classList.add('hidden');
}
function startExport() {
  if (exporting) return;
  if (!clips.length) { toast('Belum ada klip'); return; }
  if (!window.MediaRecorder) { toast('Browser tidak mendukung ekspor'); return; }
  const fmt = $('#exFormat') ? $('#exFormat').value : 'webm';
  let mime = pickMime(fmt);
  if (!mime && fmt === 'mp4') {
    mime = pickMime('webm');
    toast('MP4 tidak didukung. Memakai WebM.');
  }
  if (!mime) { toast('Format ekspor tidak didukung browser'); return; }
  const height = parseInt($('#exRes') ? $('#exRes').value : '720', 10) || 720;
  const fps = parseInt($('#exFps') ? $('#exFps').value : '30', 10) || 30;
  const size = outputSize(aspectRatio, height);

  if (isPlaying) pause();
  masterTime = 0;
  seekTime(0);
  const oldW = canvas.width, oldH = canvas.height;
  canvas.width = size.w;
  canvas.height = size.h;
  drawFrame();

  let stream;
  try { stream = canvas.captureStream(fps); } catch { toast('Tidak bisa menangkap canvas'); return; }
  clips.forEach(connectAudio);
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  try {
    if (audioDest && audioDest.stream.getAudioTracks().length) {
      stream.addTrack(audioDest.stream.getAudioTracks()[0]);
    }
  } catch {}

  const chunks = [];
  let rec;
  try {
    rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.min(16000000, Math.round(size.w * size.h * fps * 0.12)) });
  } catch {
    if (fmt === 'mp4') {
      const wm = pickMime('webm');
      if (wm) {
        mime = wm;
        try { rec = new MediaRecorder(stream, { mimeType: wm, videoBitsPerSecond: Math.min(16000000, Math.round(size.w * size.h * fps * 0.12)) }); } catch { rec = null; }
      }
    }
    if (!rec) {
      toast('Format ekspor tidak didukung');
      canvas.width = oldW; canvas.height = oldH; drawFrame();
      return;
    }
    toast('MP4 gagal, memakai WebM.');
  }
  exportRecorder = rec;
  exporting = true;
  rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    const blob = new Blob(chunks, { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ext = mime.includes('mp4') ? 'mp4' : 'webm';
    const pname = ($('#projectName') && $('#projectName').value ? $('#projectName').value : 'topnusa').replace(/[^\w\-]+/g, '_');
    a.href = url;
    a.download = pname + '_' + height + 'p.' + ext;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    canvas.width = oldW;
    canvas.height = oldH;
    exporting = false;
    exportRecorder = null;
    clearInterval(exportTimer);
    exportTimer = null;
    applyCanvasSize();
    updateTransport();
    const bar = $('#exProgressBar'); if (bar) bar.style.width = '100%';
    const txt = $('#exProgressText'); if (txt) txt.textContent = '100%';
    toast('Ekspor selesai: ' + ext.toUpperCase());
  };
  try {
    rec.start(250);
  } catch {
    exporting = false;
    canvas.width = oldW; canvas.height = oldH; drawFrame();
    toast('Ekspor gagal dimulai');
    return;
  }
  const startBtn = $('#exStart'); if (startBtn) startBtn.disabled = true;
  play();
  exportTimer = setInterval(() => {
    const dur = projectDuration();
    updateTransport();
    if (masterTime >= dur - 0.05) finishExport();
  }, 100);
  toast('Ekspor dimulai. Jangan tutup halaman.');
}
function finishExport() {
  if (!exporting) return;
  exporting = false;
  clearInterval(exportTimer);
  exportTimer = null;
  isPlaying = false;
  cancelAnimationFrame(rafId);
  syncMedia();
  if (exportRecorder && exportRecorder.state !== 'inactive') {
    try { exportRecorder.stop(); } catch {}
  }
  const startBtn = $('#exStart'); if (startBtn) startBtn.disabled = false;
}

/* ----------------------------- Global UI ----------------------------- */
function setScreen(name) {
  if (document.body.classList.contains('editor-mode') && name !== 'editor' && currentProjectId) saveProject(true);
  if (name === 'editor' && !currentProjectId) {
    toast('Buka proyek dulu');
    name = 'home';
  }
  $$('.screen').forEach(s => s.classList.remove('active'));
  const screen = $('#screen-' + name);
  if (screen) screen.classList.add('active');
  $$('.navbtn').forEach(b => b.classList.toggle('active', b.dataset.screen === name));
  document.body.classList.toggle('editor-mode', name === 'editor');
  if (name === 'home') renderProjects();
  if (name === 'editor') updateTransport();
}
function renderAll() {
  renderTimeline();
  renderInspector();
  renderMediaPanel();
  updateTransport();
  updateHistoryButtons();
  drawFrame();
  if (!currentProjectId) return;
}
function initEvents() {
  $$('.navbtn').forEach(b => b.addEventListener('click', () => setScreen(b.dataset.screen)));
  installSetup();
  initSheet();

  $('#undoBtn').addEventListener('click', undo);
  $('#redoBtn').addEventListener('click', redo);
  $('#saveBtn').addEventListener('click', () => saveProject(false));
  $('#exportBtn').addEventListener('click', openExportModal);
  $('#exClose').addEventListener('click', closeExportModal);
  $('#exStart').addEventListener('click', startExport);
  $('#exFormat').addEventListener('change', updateExportInfo);

  $('#newProjectBtn').addEventListener('click', () => {
    const m = $('#newProjectModal');
    if (!m) return;
    $('#npName').value = 'Proyek ' + (projects.length + 1);
    $('#npRatio').value = '16:9';
    m.classList.remove('hidden');
  });
  $('#npCancel').addEventListener('click', () => $('#newProjectModal').classList.add('hidden'));
  $('#npCreate').addEventListener('click', async () => {
    const name = ($('#npName').value || '').trim() || ('Proyek ' + (projects.length + 1));
    const ratio = $('#npRatio').value || '16:9';
    const id = uid();
    const p = { id, ownerId, name, createdAt: Date.now(), updatedAt: Date.now(), aspectRatio: ratio, trackState: defaultTrackState() };
    projects.push(p);
    await dbPut('projects', p);
    $('#newProjectModal').classList.add('hidden');
    renderProjects();
    await openProject(id);
    toast('Proyek baru dibuat');
  });

  $('#projectName').addEventListener('change', () => {
    const p = projects.find(x => x.id === currentProjectId);
    if (!p) return;
    p.name = $('#projectName').value.trim() || p.name;
    p.updatedAt = Date.now();
    dbPut('projects', p).catch(() => {});
    renderProjects();
    toast('Nama proyek disimpan');
  });

  $('#aspectSelect').addEventListener('change', (e) => {
    pushHistory();
    aspectRatio = e.target.value;
    const p = projects.find(x => x.id === currentProjectId);
    if (p) { p.aspectRatio = aspectRatio; dbPut('projects', p).catch(() => {}); }
    applyCanvasSize();
    updateTransport();
    toast('Rasio video: ' + aspectRatio);
  });

  $('#playBtn').addEventListener('click', play);
  $('#pauseBtn').addEventListener('click', pause);
  $('#timeScrubber').addEventListener('input', (e) => {
    if (isPlaying) pause();
    seekTime(parseFloat(e.target.value));
  });

  $('#fullscreenBtn').addEventListener('click', () => {
    const stage = $('#stage');
    if (!stage) return;
    if (!document.fullscreenElement) {
      (stage.requestFullscreen ? stage.requestFullscreen() : Promise.reject()).catch(() => toast('Fullscreen tidak didukung'));
    } else {
      document.exitFullscreen().catch(() => {});
    }
  });

  $('#addClipBtn').addEventListener('click', openAddSheet);
  $('#addSheetClose').addEventListener('click', closeAddSheet);
  $('#addSheet').addEventListener('click', (e) => { if (e.target === $('#addSheet')) closeAddSheet(); });
  $$('#addSheet [data-add]').forEach(btn => btn.addEventListener('click', () => {
    const kind = btn.dataset.add;
    closeAddSheet();
    if (kind === 'video') chooseFiles('video/*', 'video');
    else if (kind === 'image') chooseFiles('image/*', 'image');
    else if (kind === 'audio') chooseFiles('audio/*', 'audio');
    else if (kind === 'text') addTextClip('body');
    else if (kind === 'mesh') addMeshClip();
    else addShapeClip(kind);
  }));

  $('#importInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    await importFiles(files);
  });

  if ($('#mediaImportBtn')) $('#mediaImportBtn').addEventListener('click', () => chooseFiles('video/*,image/*', 'media'));
  if ($('#audioImportBtn')) $('#audioImportBtn').addEventListener('click', () => chooseFiles('audio/*', 'audio'));
  $$('#mediaTabs button').forEach(b => b.addEventListener('click', () => {
    currentTab = b.dataset.tab;
    $$('#mediaTabs button').forEach(x => x.classList.toggle('active', x === b));
    $$('.panel-tab-pane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + currentTab));
  }));
  $$('[data-text]').forEach(b => b.addEventListener('click', () => { closeMediaPanel(); addTextClip(b.dataset.text); }));
  $$('[data-element]').forEach(b => b.addEventListener('click', () => { closeMediaPanel(); if (b.dataset.element === 'mesh') addMeshClip(); else addShapeClip(b.dataset.element); }));

  $('#splitBtn').addEventListener('click', splitActive);
  $('#dupBtn').addEventListener('click', () => duplicateClip());
  $('#delClipBtn').addEventListener('click', () => deleteClip());
  $('#timelineZoom').addEventListener('input', (e) => setTimelineZoom(e.target.value));
  $('#timelineFps').addEventListener('change', (e) => setFps(e.target.value));
  $('#prevFrameBtn').addEventListener('click', () => stepFrame(-1));
  $('#nextFrameBtn').addEventListener('click', () => stepFrame(1));
  $('#snapBtn').addEventListener('click', () => {
    snapEnabled = !snapEnabled;
    $('#snapBtn').classList.toggle('on', snapEnabled);
    toast(snapEnabled ? 'Snap aktif' : 'Snap nonaktif');
  });
  const tlWrap = $('#timelineScroll');
  if (tlWrap) {
    tlWrap.addEventListener('pointerdown', onTimelinePointerDown);
    tlWrap.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setTimelineZoom(timelineZoom - Math.sign(e.deltaY) * 8);
      const z = $('#timelineZoom');
      if (z) z.value = String(timelineZoom);
    }, { passive: false });
  }
  $('#timelineExpandBtn').addEventListener('click', () => {
    $('#timelinePanel').classList.toggle('tall');
  });

  $('#toggleMediaBtn').addEventListener('click', openMediaPanel);
  $('#closeMediaPanel').addEventListener('click', closeMediaPanel);
  $('#toggleInspectorBtn').addEventListener('click', openInspector);
  $('#closeInspector').addEventListener('click', closeInspector);
  $('#panelBackdrop').addEventListener('click', closePanels);

  $('#clearDataBtn').addEventListener('click', async () => {
    if (!confirm('Hapus semua proyek dan data di browser ini?')) return;
    await dbClear();
    releaseClips();
    projects = []; clips = []; activeId = null; currentProjectId = null;
    await loadProjects();
    setScreen('home');
    renderAll();
    toast('Data dihapus');
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (!$('#exportModal').classList.contains('hidden') || !$('#addSheet').classList.contains('hidden')) return;
    if (e.code === 'Space') { e.preventDefault(); isPlaying ? pause() : play(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteClip(); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      stepFrame(e.key === 'ArrowLeft' ? -1 : 1, e.shiftKey ? 1 : 0);
    } else if (e.key === 'Home') { e.preventDefault(); seekTime(0); }
    else if (e.key === 'End') { e.preventDefault(); seekTime(projectDuration()); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault(); redo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault(); saveProject(false);
    }
  });

  window.addEventListener('resize', () => { if (!exporting) resizeCanvas(); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => { if (!exporting) { resizeCanvas(); fitPreview(); } });
    window.visualViewport.addEventListener('scroll', () => { if (!exporting) fitPreview(); });
  }
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => { if (!exporting) { fitPreview(); } });
    const stage = $('#stage'); if (stage) ro.observe(stage);
    const ts = $('#timelineScroll'); if (ts) ro.observe(ts);
  }
  window.addEventListener('orientationchange', () => setTimeout(() => { if (!exporting) resizeCanvas(); }, 120));
  document.addEventListener('fullscreenchange', () => setTimeout(fitPreview, 60));
  document.addEventListener('visibilitychange', () => { if (document.hidden && currentProjectId) saveProject(true); });
  window.addEventListener('pagehide', () => { if (currentProjectId) saveProject(true); });

  let panelResize = null;
  $$('.panel-resize').forEach(handle => {
    handle.addEventListener('pointerdown', (e) => {
      const type = handle.dataset.resizePanel;
      if (type === 'media' && window.innerWidth <= 1080) return;
      if (type === 'inspector' && window.innerWidth <= 920) return;
      e.preventDefault();
      const rect = type === 'media' ? $('#mediaPanel').getBoundingClientRect() : $('#inspector').getBoundingClientRect();
      panelResize = { type, startX: e.clientX, startW: rect.width, right: $('#inspector').getBoundingClientRect().right };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      window.addEventListener('pointermove', onPanelResizeMove);
      window.addEventListener('pointerup', endPanelResize, { once: true });
    });
  });
  function onPanelResizeMove(e) {
    if (!panelResize) return;
    if (panelResize.type === 'media') {
      const w = clamp(panelResize.startW + (e.clientX - panelResize.startX), 170, 420);
      document.documentElement.style.setProperty('--media-w', w + 'px');
    } else {
      const w = clamp(panelResize.startW + (panelResize.startX - e.clientX), 230, 480);
      document.documentElement.style.setProperty('--insp-w', w + 'px');
    }
    fitPreview();
  }
  function endPanelResize() {
    window.removeEventListener('pointermove', onPanelResizeMove);
    panelResize = null;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    fitPreview();
  }

  const stage = $('#stage');
  if (stage) {
    stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('dragover'); });
    stage.addEventListener('dragleave', () => stage.classList.remove('dragover'));
    stage.addEventListener('drop', (e) => {
      e.preventDefault();
      stage.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) importFiles(e.dataTransfer.files);
    });
  }
}

/* ----------------------------- Boot ----------------------------- */
initEvents();

(async () => {
  const allowed = await checkAccess();
  if (!allowed) return;
  await openDB();
  await loadProjects();
  applyCanvasSize();
  renderAll();
})();

/* ----------------------------- Mobile sheet ----------------------------- */
function initSheet() {
  const insp = $('#inspector');
  if (!insp) return;
  const btn = $('#inspCollapse');
  const setCollapsed = (on) => {
    insp.classList.toggle('collapsed', on);
    if (btn) btn.innerHTML = on ? '&#8963;' : '&#8964;';
  };
  if (btn) btn.addEventListener('click', () => setCollapsed(!insp.classList.contains('collapsed')));
  const head = insp.querySelector('.panel-head');
  if (!head) return;
  let sy = null;
  head.addEventListener('pointerdown', (e) => {
    if (window.innerWidth > 920 || e.target.closest('button')) return;
    sy = e.clientY;
    try { head.setPointerCapture(e.pointerId); } catch {}
  });
  head.addEventListener('pointermove', (e) => {
    if (sy == null) return;
    const dy = e.clientY - sy;
    if (dy > 36) { setCollapsed(true); sy = null; }
    else if (dy < -36) { setCollapsed(false); sy = null; }
  });
  const clear = () => { sy = null; };
  head.addEventListener('pointerup', clear);
  head.addEventListener('pointercancel', clear);
  window.addEventListener('resize', () => { if (window.innerWidth > 920) setCollapsed(false); });
}
