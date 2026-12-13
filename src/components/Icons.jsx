const appLogos = import.meta.glob('../assets/app-logos/*.webp', { eager: true, import: 'default' });

const PATHS = {
  play: <path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" />,
  tv: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M9 21h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  sparkles: (
    <path
      d="M12 3l1.8 4.7L18.5 9.5 13.8 11.3 12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3Zm6 10l.9 2.3L21 16l-2.1.7L18 19l-.9-2.3L15 16l2.1-.7L18 13Z"
      fill="currentColor"
    />
  ),
  star: <path d="M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8L3.5 9.7l5.9-.9L12 3.5Z" fill="currentColor" />,
  scissors: (
    <>
      <circle cx="6" cy="6" r="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="6" cy="18" r="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M8.2 7.6L19 18M8.2 16.4L19 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  camera: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="13.5" r="3.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M8 7l1.5-2h5L16 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  palette: (
    <>
      <path
        d="M12 3a9 9 0 100 18c1.4 0 2-.9 2-1.9 0-1.4-1.2-1.9-1.2-3 0-1 .8-1.6 1.8-1.6H17a4 4 0 004-4C21 6.4 17 3 12 3Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <circle cx="8" cy="9" r="1.4" fill="currentColor" />
      <circle cx="12" cy="7" r="1.4" fill="currentColor" />
      <circle cx="7" cy="14" r="1.4" fill="currentColor" />
    </>
  ),
  book: (
    <>
      <path d="M5 4h6a3 3 0 013 3v13H8a3 3 0 00-3 3V4Z" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M19 4h-3a3 3 0 00-2 .8" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  music: (
    <>
      <circle cx="7" cy="17" r="2.6" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="18" cy="15" r="2.6" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M9.6 17V7l10.8-2v10" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" />
    </>
  ),
  headphones: (
    <path
      d="M4 14v-2a8 8 0 1116 0v2M4 14a2.5 2.5 0 012.5-2.5H7v6H6.5A2.5 2.5 0 014 15v-1Zm16 0a2.5 2.5 0 00-2.5-2.5H17v6h.5A2.5 2.5 0 0020 15v-1Z"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    />
  ),
  search: <path d="M10.5 4a6.5 6.5 0 104.1 11.5l4.2 4.2 1.4-1.4-4.2-4.2A6.5 6.5 0 0010.5 4Zm0 2a4.5 4.5 0 110 9 4.5 4.5 0 010-9Z" fill="currentColor" />,
  cart: (
    <>
      <path d="M3 4h2.2l2.3 10.5h10.2L20 7H6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="9" cy="19" r="1.6" fill="currentColor" />
      <circle cx="17" cy="19" r="1.6" fill="currentColor" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />,
  shield: <path d="M12 3l7 3v5.5c0 4.3-2.9 7.6-7 9.5-4.1-1.9-7-5.2-7-9.5V6l7-3Z" fill="none" stroke="currentColor" strokeWidth="2" />,
  bolt: <path d="M13 3L5 14h5l-1 7 8-11h-5l1-7Z" fill="currentColor" />,
  arrow: <path d="M5 12h13m-5-6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />,
  close: <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
  home: <path d="M4 11l8-7 8 7v8a1 1 0 01-1 1h-4v-6H9v6H5a1 1 0 01-1-1v-8Z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />,
  grid: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  receipt: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M9 8h6M9 12h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  wallet: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M3 10h18M16.5 14.5h1.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M6 6V5a2 2 0 012-2h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  percent: (
    <>
      <circle cx="7" cy="7" r="2.2" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="17" cy="17" r="2.2" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M6 18L18 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M12 7.5V12l3 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  box: (
    <>
      <path d="M3.5 8.5L12 4l8.5 4.5v7L12 20l-8.5-4.5v-7Z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M3.5 8.5L12 13l8.5-4.5M12 13v7" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.6" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M4.5 20c0-3.6 3.4-6 7.5-6s7.5 2.4 7.5 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  logout: (
    <>
      <path d="M14 4H6a1 1 0 00-1 1v14a1 1 0 001 1h8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M17 8l4 4-4 4M11 12h10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4l10-10-4-4L4 16v4Z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M13.5 6.5l4 4" stroke="currentColor" strokeWidth="2" />
    </>
  ),
  trend: <path d="M4 17l5-5 3 3 7-7m0 0h-5m5 0v5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
  chat: (
    <>
      <path d="M4 5h16v11H9l-5 4V5Z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M8 9h8M8 12h5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="8.5" cy="9.5" r="1.6" fill="currentColor" />
      <path d="M4 17l5-5 4 4 3-3 4 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="6" width="12" height="12" rx="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M15 11.2l5-2.7v7l-5-2.7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </>
  )
};

export function Icon({ name, size = 20, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={className}
      style={{ display: 'block', flexShrink: 0 }}
    >
      {PATHS[name] || PATHS.grid}
    </svg>
  );
}

export function ProductLogo({ product, size = 46, radius = 14 }) {
  const url = product?.logo_url;
  if (url) {
    return (
      <img
        className="product-logo"
        src={url}
        alt={`Logo ${product?.name || 'produk'}`}
        loading="lazy"
        style={{ width: size, height: size, borderRadius: radius }}
      />
    );
  }
  return <BrandTile category={product?.category} size={size} radius={radius} />;
}

export function BrandTile({ category, size = 48, radius = 14 }) {
  const logo = appLogos[`../assets/app-logos/${category?.slug}.webp`];
  if (logo) {
    return (
      <img
        className="product-logo"
        src={logo}
        alt=""
        loading="lazy"
        style={{ width: size, height: size, borderRadius: radius, objectFit: 'contain' }}
      />
    );
  }
  const color = category?.color || '#2563eb';
  return (
    <span
      className="brand-tile"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: `linear-gradient(145deg, ${color}1f, ${color}12)`,
        color,
        border: `1px solid ${color}26`
      }}
    >
      <Icon name={category?.icon} size={Math.round(size * 0.5)} />
    </span>
  );
}
