import { useEffect } from 'react';
import { Icon } from './Icons.jsx';

export function Badge({ children, tone = 'muted', dot = false }) {
  return (
    <span className={`badge badge-${tone}`}>
      {dot && <span className="badge-dot" />}
      {children}
    </span>
  );
}

export function StockBadge({ status }) {
  if (status === 'habis') return <Badge tone="danger">Stok habis</Badge>;
  if (status === 'terbatas') return <Badge tone="warn">Stok terbatas</Badge>;
  return <Badge tone="success">Tersedia</Badge>;
}

export function Spinner({ label = 'Memuat…' }) {
  return (
    <div className="state-block" role="status" aria-live="polite">
      <span className="spinner" />
      <p>{label}</p>
    </div>
  );
}

export function EmptyState({ title, description, action }) {
  return (
    <div className="state-block state-empty">
      <span className="state-icon">
        <Icon name="box" size={26} />
      </span>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <div className="state-block state-error" role="alert">
      <span className="state-icon">
        <Icon name="close" size={24} />
      </span>
      <h3>Terjadi kendala</h3>
      <p>{message}</p>
      {onRetry && (
        <button className="btn btn-outline btn-sm" onClick={onRetry} type="button">
          Coba lagi
        </button>
      )}
    </div>
  );
}

export function SkeletonGrid({ count = 6 }) {
  return (
    <div className="product-grid">
      {Array.from({ length: count }).map((_, i) => (
        <div className="card skeleton-card" key={i}>
          <div className="skeleton sk-tile" />
          <div className="skeleton sk-line" style={{ width: '65%' }} />
          <div className="skeleton sk-line" style={{ width: '40%' }} />
          <div className="skeleton sk-line" style={{ width: '85%', height: 34 }} />
        </div>
      ))}
    </div>
  );
}

export function Modal({ open, title, onClose, children, footer, wide = false }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className={`modal ${wide ? 'modal-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Tutup">
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, hint, children, required }) {
  return (
    <label className="field">
      <span className="field-label">
        {label}
        {required && <span className="req">*</span>}
      </span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Toast({ message, tone, onClose }) {
  const text = typeof message === 'string' ? message : message?.message;
  const finalTone = tone || (typeof message === 'object' && message?.tone) || 'success';
  useEffect(() => {
    if (!text) return;
    const t = setTimeout(() => onClose?.(), 4000);
    return () => clearTimeout(t);
  }, [text, onClose]);
  if (!text) return null;
  return (
    <div className={`toast toast-${finalTone}`} role="status">
      <Icon name={finalTone === 'error' ? 'close' : 'check'} size={16} />
      <span>{text}</span>
    </div>
  );
}
