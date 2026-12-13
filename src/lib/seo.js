import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

// Alamat resmi toko. Semua canonical, Open Graph, dan sitemap memakai ini.
export const SITE_URL = 'https://topnusa.biz.id';
export const SITE_NAME = 'TopNusa Market';
export const DEFAULT_IMAGE = `${SITE_URL}/topnusa-logo.jpg`;
const DEFAULT_DESCRIPTION =
  'TopNusa Market menjual aplikasi premium seperti YouTube, Vidio, Bstation, Gemini, CapCut, Canva, Spotify, dan Alight Motion. Harga jelas, stok nyata, proses cepat.';

// Halaman yang tidak boleh muncul di hasil Google.
const PRIVATE_PREFIXES = [
  '/admin',
  '/login/admin',
  '/akun',
  '/riwayat',
  '/checkout',
  '/pesanan',
  '/mailbox',
  '/masuk',
  '/daftar',
  '/lupa-password',
  '/ai-privat',
  '/bantuan/live-chat'
];

export function isPrivatePath(pathname) {
  const p = String(pathname || '/');
  return PRIVATE_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

export function absoluteUrl(pathname = '/') {
  const clean = `/${String(pathname || '/').replace(/^\/+/, '')}`.replace(/\/+$/, '') || '/';
  return `${SITE_URL}${clean === '/' ? '/' : clean}`;
}

function upsertMeta(key, content) {
  if (content == null) return;
  let el = document.head.querySelector(`meta[data-seo="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute('data-seo', key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', String(content));
}

function upsertProperty(property, content) {
  if (content == null) return;
  let el = document.head.querySelector(`meta[property="${property}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute('property', property);
    document.head.appendChild(el);
  }
  el.setAttribute('content', String(content));
}

function upsertNamedMeta(name, content) {
  if (content == null) return;
  let el = document.head.querySelector(`meta[name="${name}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute('name', name);
    document.head.appendChild(el);
  }
  el.setAttribute('content', String(content));
}

function upsertCanonical(href) {
  let el = document.head.querySelector('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function upsertJsonLd(data) {
  let el = document.head.querySelector('script[data-seo="jsonld"]');
  if (!data) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('script');
    el.setAttribute('type', 'application/ld+json');
    el.setAttribute('data-seo', 'jsonld');
    document.head.appendChild(el);
  }
  el.textContent = JSON.stringify(data);
}

export function useSeo({
  title,
  description = DEFAULT_DESCRIPTION,
  path,
  type = 'website',
  image = DEFAULT_IMAGE,
  noindex = false,
  jsonLd = null
} = {}) {
  const location = useLocation();
  const pathname = path || location.pathname;

  useEffect(() => {
    const pageTitle = title ? `${title} | ${SITE_NAME}` : `${SITE_NAME} — Aplikasi Premium & Produk Digital`;
    const canonical = absoluteUrl(pathname);
    document.title = pageTitle;
    upsertMeta('description', description);
    upsertCanonical(canonical);
    upsertMeta(
      'robots',
      noindex || isPrivatePath(pathname)
        ? 'noindex, nofollow'
        : 'index, follow, max-image-preview:large, max-snippet:-1'
    );
    upsertProperty('og:site_name', SITE_NAME);
    upsertProperty('og:locale', 'id_ID');
    upsertProperty('og:type', type);
    upsertProperty('og:title', pageTitle);
    upsertProperty('og:description', description);
    upsertProperty('og:url', canonical);
    upsertProperty('og:image', image);
    upsertNamedMeta('twitter:card', 'summary_large_image');
    upsertNamedMeta('twitter:title', pageTitle);
    upsertNamedMeta('twitter:description', description);
    upsertNamedMeta('twitter:image', image);
    upsertJsonLd(jsonLd);
  }, [title, description, pathname, type, image, noindex, jsonLd]);

  return null;
}

/** Jaga meta robots tetap benar saat pindah halaman. */
export function RouteSeo() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (isPrivatePath(pathname)) {
      upsertMeta('robots', 'noindex, nofollow');
    } else {
      upsertMeta('robots', 'index, follow, max-image-preview:large, max-snippet:-1');
    }
  }, [pathname]);
  return null;
}

/* ------------------------------ JSON-LD ------------------------------- */

export const organizationJsonLd = {
  '@type': 'Organization',
  '@id': `${SITE_URL}/#organization`,
  name: SITE_NAME,
  url: `${SITE_URL}/`,
  logo: DEFAULT_IMAGE,
  description: DEFAULT_DESCRIPTION
};

export const websiteJsonLd = {
  '@type': 'WebSite',
  '@id': `${SITE_URL}/#website`,
  name: SITE_NAME,
  url: `${SITE_URL}/`,
  inLanguage: 'id-ID',
  publisher: { '@id': `${SITE_URL}/#organization` }
};

export function breadcrumbJsonLd(items) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: absoluteUrl(item.path)
    }))
  };
}

export function graph(...nodes) {
  return { '@context': 'https://schema.org', '@graph': nodes.filter(Boolean) };
}

export function productJsonLd(product) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  const prices = variants.map((v) => Number(v.price)).filter((n) => Number.isFinite(n) && n > 0);
  const inStock = variants.some((v) => Number(v.stock) > 0);
  return {
    '@type': 'Product',
    name: product?.name,
    description: product?.description || DEFAULT_DESCRIPTION,
    image: absoluteUrl(product?.logo_url || '/topnusa-logo.jpg'),
    brand: { '@type': 'Brand', name: product?.category?.name || SITE_NAME },
    offers: prices.length
      ? {
          '@type': 'AggregateOffer',
          priceCurrency: 'IDR',
          lowPrice: Math.min(...prices),
          highPrice: Math.max(...prices),
          offerCount: prices.length,
          availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          url: absoluteUrl(`/produk/${product?.slug || ''}`)
        }
      : undefined
  };
}

export function articleJsonLd(article, pathname) {
  return {
    '@type': 'Article',
    headline: article?.title,
    description: article?.excerpt || DEFAULT_DESCRIPTION,
    image: article?.cover_url ? absoluteUrl(article.cover_url) : DEFAULT_IMAGE,
    author: { '@type': 'Person', name: article?.author || SITE_NAME },
    publisher: { '@id': `${SITE_URL}/#organization` },
    datePublished: article?.published_at || undefined,
    dateModified: article?.updated_at || article?.published_at || undefined,
    mainEntityOfPage: absoluteUrl(pathname)
  };
}
