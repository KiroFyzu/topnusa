/**
 * Seed katalog TopNusa Market.
 * Semua harga di sini adalah HARGA MODAL supplier — bukan harga jual.
 * Seed aman dijalankan berulang: produk/varian yang sudah ada tidak ditimpa,
 * sehingga perubahan harga dari admin tidak hilang.
 */
import { all, get, run, db, logActivity } from './db.js';
import { DEFAULT_RULES, computePrice } from './pricing.js';
import { hashPassword } from './auth.js';

export const CATEGORIES = [
  { slug: 'youtube-premium', name: 'YouTube Premium', tagline: 'Premium & Family Plan', color: '#ff0000', icon: 'play' },
  { slug: 'vidio', name: 'Vidio', tagline: 'Sharing & Private', color: '#e11d48', icon: 'tv' },
  { slug: 'bstation', name: 'Bstation', tagline: 'Anime tanpa batas', color: '#f472b6', icon: 'sparkles' },
  { slug: 'gemini', name: 'Gemini', tagline: 'AI Google Premium', color: '#4285f4', icon: 'star' },
  { slug: 'capcut', name: 'CapCut', tagline: 'Edit video pro', color: '#0f172a', icon: 'scissors' },
  { slug: 'meitu', name: 'Meitu', tagline: 'Beauty & editing', color: '#fb7185', icon: 'camera' },
  { slug: 'canva', name: 'Canva', tagline: 'Desain jadi mudah', color: '#06b6d4', icon: 'palette' },
  { slug: 'wattpad', name: 'Wattpad', tagline: 'Baca tanpa iklan', color: '#f97316', icon: 'book' },
  { slug: 'spotify', name: 'Spotify', tagline: 'Musik tanpa batas', color: '#1db954', icon: 'music' },
  { slug: 'layanan', name: 'Layanan TopNusa', tagline: 'Akses & layanan', color: '#111111', icon: 'shield' }
];

export const PRODUCTS = [
  {
    slug: 'youtube-premium',
    name: 'YouTube Premium',
    category: 'youtube-premium',
    popular: 1,
    description:
      'Nikmati YouTube tanpa iklan, bisa putar video di background, dan unduh video untuk ditonton offline. Semua paket diaktifkan pada akun Google kamu.',
    highlights: ['Tanpa iklan di semua video', 'Background play', 'Download offline', 'YouTube Music Premium'],
    variants: [
      { name: 'Famplan', plan_group: 'Family Plan', duration: '1 Bulan', cost: 1000 },
      { name: 'Indplan', plan_group: 'Individual Plan', duration: '1 Bulan', cost: 700 },
      { name: 'Famhead', plan_group: 'Family Plan', duration: '1 Bulan', cost: 700 },
      { name: 'Famhead Acc S', plan_group: 'Family Plan (Akun S)', duration: '1 Bulan', cost: 6000 }
    ]
  },
  {
    slug: 'vidio-premium',
    name: 'Vidio Premium',
    category: 'vidio',
    popular: 1,
    description:
      'Streaming film, series, dan pertandingan olahraga langsung di Vidio tanpa iklan. Tersedia paket sharing maupun private dengan akses semua device atau khusus TV.',
    highlights: ['Akses film & series premium', 'Live sport', 'Tanpa iklan', 'Pilihan sharing / private'],
    variants: [
      { name: 'Alldev 1 Bulan', plan_group: 'Sharing', duration: '1 Bulan', cost: 21000 },
      { name: 'Mobile 1 Bulan', plan_group: 'Sharing', duration: '1 Bulan', cost: 16000 },
      { name: 'Alldev 1 Bulan', plan_group: 'Private', duration: '1 Bulan', cost: 36000 },
      { name: 'Mobile 1 Bulan', plan_group: 'Private', duration: '1 Bulan', cost: 21000 },
      { name: 'Only TV 1 Tahun', plan_group: 'Private', duration: '1 Tahun', cost: 4000 }
    ]
  },
  {
    slug: 'bstation-premium',
    name: 'Bstation Premium',
    category: 'bstation',
    description:
      'Tonton anime dan drama Asia favoritmu di Bstation tanpa iklan, dengan kualitas hingga 1080p dan akses episode lebih awal.',
    highlights: ['Anime tanpa iklan', 'Kualitas 1080p', 'Download offline', 'Akses episode lebih awal'],
    variants: [
      { name: 'Sharing 1 Bulan', plan_group: 'Sharing', duration: '1 Bulan', cost: 4000 },
      { name: 'Sharing 1 Tahun', plan_group: 'Sharing', duration: '1 Tahun', cost: 7000 },
      { name: 'Premium Private 1 Bulan', plan_group: 'Private', duration: '1 Bulan', cost: 24000 }
    ]
  },
  {
    slug: 'gemini-premium',
    name: 'Gemini Premium',
    category: 'gemini',
    popular: 1,
    description:
      'Akses Google Gemini versi Plus atau Pro untuk membantu pekerjaan, menulis, riset, dan membuat gambar dengan AI. Aktivasi melalui invite atau akun siap pakai.',
    highlights: ['Model AI terbaru Google', 'Akses via invite resmi', 'Cocok untuk produktivitas', 'Bisa pilih Plus atau Pro'],
    variants: [
      { name: '1 Bulan Plus via Invite', plan_group: 'Plus via Invite', duration: '1 Bulan', cost: 7000 },
      { name: '1 Bulan Pro via Invite', plan_group: 'Pro via Invite', duration: '1 Bulan', cost: 8500 },
      { name: '1 Bulan Head Acc B', plan_group: 'Head Account B', duration: '1 Bulan', cost: 8000 },
      { name: '1 Tahun Plus Acc B', plan_group: 'Plus Account B', duration: '1 Tahun', cost: 17000 }
    ]
  },
  {
    slug: 'capcut-pro',
    name: 'CapCut Pro',
    category: 'capcut',
    popular: 1,
    description:
      'Buka semua fitur premium CapCut: tanpa watermark, efek dan template eksklusif, serta export kualitas tinggi untuk konten kamu.',
    highlights: ['Tanpa watermark', 'Semua efek & template pro', 'Export kualitas tinggi', 'Cloud storage'],
    variants: [
      { name: '7 Hari Sharing', plan_group: 'Sharing', duration: '7 Hari', cost: 2100 },
      { name: '7 Hari Private', plan_group: 'Private', duration: '7 Hari', cost: 2800 },
      { name: '1 Bulan Sharing', plan_group: 'Sharing', duration: '1 Bulan', cost: 12000 },
      { name: '1 Bulan Private', plan_group: 'Private', duration: '1 Bulan', cost: 19000 }
    ]
  },
  {
    slug: 'meitu-premium',
    name: 'Meitu Premium',
    category: 'meitu',
    description:
      'Akses fitur premium Meitu untuk edit foto dan video beauty dengan hasil natural. Tersedia paket 7 hari dan 14 hari.',
    highlights: ['Semua filter premium', 'Beauty & retouch instan', 'Tanpa watermark', 'Akun siap pakai'],
    variants: [
      {
        name: '7 Hari Acc S',
        plan_group: 'Acc S',
        duration: '7 Hari',
        cost: 2000,
        cost_min: 2000,
        cost_max: 3000,
        pending_cost: true
      },
      { name: '14 Hari Acc S', plan_group: 'Acc S', duration: '14 Hari', cost: 4000 }
    ]
  },
  {
    slug: 'canva-pro',
    name: 'Canva Pro',
    category: 'canva',
    popular: 1,
    description:
      'Desain apa saja dengan jutaan template, foto, dan elemen premium Canva. Tersedia paket bulanan, tiga bulan, hingga lifetime.',
    highlights: ['Jutaan elemen premium', 'Hapus background', 'Brand kit & Magic Studio', 'Bisa untuk tim'],
    variants: [
      { name: 'Member', plan_group: 'Paket 1 Bulan', duration: '1 Bulan', cost: 200 },
      { name: 'Design', plan_group: 'Paket 1 Bulan', duration: '1 Bulan', cost: 400 },
      { name: 'Admin', plan_group: 'Paket 1 Bulan', duration: '1 Bulan', cost: 700 },
      { name: 'Head', plan_group: 'Paket 1 Bulan', duration: '1 Bulan', cost: 3500 },
      { name: 'Member', plan_group: 'Paket 3 Bulan', duration: '3 Bulan', cost: 500 },
      { name: 'Design', plan_group: 'Paket 3 Bulan', duration: '3 Bulan', cost: 900 },
      { name: 'Admin', plan_group: 'Paket 3 Bulan', duration: '3 Bulan', cost: 2000 },
      { name: 'Head', plan_group: 'Paket 3 Bulan', duration: '3 Bulan', cost: 5500 },
      { name: 'Edu Lifetime NG', plan_group: 'Lifetime', duration: 'Lifetime', cost: 4000 }
    ]
  },
  {
    slug: 'wattpad-premium',
    name: 'Wattpad Premium',
    category: 'wattpad',
    description:
      'Baca cerita favorit tanpa iklan dan nikmati fitur premium Wattpad lainnya. Tersedia paket sharing yang hemat dan private yang lebih aman.',
    highlights: ['Baca tanpa iklan', 'Akses cerita premium', 'Offline reading', 'Pilihan sharing / private'],
    variants: [
      { name: '1 Bulan Sharing', plan_group: 'Sharing', duration: '1 Bulan', cost: 5000 },
      { name: '1 Bulan Private', plan_group: 'Private', duration: '1 Bulan', cost: 13000 }
    ]
  },
  {
    slug: 'spotify-premium',
    name: 'Spotify Premium',
    category: 'spotify',
    popular: 1,
    description:
      'Musik dan podcast tanpa iklan, kualitas audio tinggi, dan bebas skip lagu. Pilih paket Family Plan, Individual FG, atau Individual NG sesuai kebutuhan.',
    highlights: ['Tanpa iklan', 'Download offline', 'Kualitas audio tinggi', 'Bisa upgrade ke akun sendiri'],
    variants: [
      { name: '1 Bulan FamPlan FG', plan_group: 'Family Plan', duration: '1 Bulan', cost: 13000 },
      { name: '1 Bulan Individual FG', plan_group: 'Individual FG', duration: '1 Bulan', cost: 14000 },
      { name: '1 Bulan Individual NG', plan_group: 'Individual NG', duration: '1 Bulan', cost: 8000 },
      { name: '3 Bulan Individual NG', plan_group: 'Individual NG', duration: '3 Bulan', cost: 10000 },
      { name: '14 Hari FG', plan_group: 'Individual FG', duration: '14 Hari', cost: 6000 }
    ]
  },
  {
    slug: 'topnusa-editor',
    name: 'TopNusa Editor',
    category: 'layanan',
    popular: 1,
    description:
      'Akses editor video TopNusa di browser selama 1 tahun. Bayar sekali, pakai selama 1 tahun.',
    highlights: ['Editor video di browser', 'Pratinjau langsung', 'Ekspor WebM/MP4', 'Akses 1 tahun'],
    variants: [
      { name: 'Akses 1 Tahun', plan_group: 'Editor', duration: '1 Tahun', cost: 45000, manual_price: 45000, stock: 999999, grants_editor_access: 1 }
    ]
  }
];

export function seed() {
  // 1. Aturan margin (hanya jika belum ada)
  const ruleCount = get('SELECT COUNT(*) AS c FROM pricing_rules');
  if (!ruleCount || ruleCount.c === 0) {
    for (const r of DEFAULT_RULES) {
      run(
        'INSERT INTO pricing_rules (min_cost, max_cost, margin, label, is_active) VALUES (?, ?, ?, ?, 1)',
        [r.min_cost, r.max_cost, r.margin, r.label]
      );
    }
  }

  // 2. Kategori (hapus kategori game permanen bila ada residu)
  for (const [i, c] of CATEGORIES.entries()) {
    const existing = get('SELECT id FROM categories WHERE slug = ?', [c.slug]);
    if (existing) {
      run('UPDATE categories SET name = ?, tagline = ?, color = ?, icon = ?, sort_order = ? WHERE id = ?', [
        c.name,
        c.tagline,
        c.color,
        c.icon,
        i,
        existing.id
      ]);
    } else {
      run(
        'INSERT INTO categories (slug, name, tagline, color, icon, sort_order, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)',
        [c.slug, c.name, c.tagline, c.color, c.icon, i]
      );
    }
  }
  const gameSlugs = ['akun-game', 'top-up-game', 'mobile-legends', 'free-fire', 'pubg-mobile', 'roblox', 'valorant'];
  for (const slug of gameSlugs) {
    run('DELETE FROM categories WHERE slug = ?', [slug]);
  }

  const rules = all('SELECT * FROM pricing_rules');

  // 3. Produk + varian
  for (const p of PRODUCTS) {
    const cat = get('SELECT id FROM categories WHERE slug = ?', [p.category]);
    if (!cat) continue;
    let product = get('SELECT * FROM products WHERE slug = ?', [p.slug]);
    if (!product) {
      run(
        'INSERT INTO products (slug, name, category_id, description, highlights, is_popular, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)',
        [p.slug, p.name, cat.id, p.description, JSON.stringify(p.highlights || []), p.popular ? 1 : 0]
      );
      product = get('SELECT * FROM products WHERE slug = ?', [p.slug]);
    }
    for (const [i, v] of p.variants.entries()) {
      const existing = get('SELECT * FROM product_variants WHERE product_id = ? AND name = ? AND IFNULL(plan_group, \'\') = ?', [
        product.id,
        v.name,
        v.plan_group || ''
      ]);
      if (existing) {
        // Pastikan flag akses editor & harga manual tetap sinkron untuk varian lama.
        run('UPDATE product_variants SET grants_editor_access = ?, manual_price = COALESCE(manual_price, ?) WHERE id = ?', [
          v.grants_editor_access ? 1 : existing.grants_editor_access || 0,
          v.manual_price ?? null,
          existing.id
        ]);
        continue;
      }
      const computed = computePrice(
        { cost_price: v.cost, margin_override: null, manual_price: v.manual_price ?? null },
        rules
      );
      const result = run(
        `INSERT INTO product_variants
         (product_id, name, plan_group, duration, cost_price, cost_min, cost_max, margin_override, manual_price, price, stock, is_active, sort_order, grants_editor_access)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 1, ?, ?)`,
        [
          product.id,
          v.name,
          v.plan_group || null,
          v.duration || null,
          v.cost,
          v.cost_min || v.cost,
          v.cost_max || null,
          v.manual_price ?? null,
          computed.price,
          v.stock || 20,
          i,
          v.grants_editor_access ? 1 : 0
        ]
      );
      run('INSERT OR IGNORE INTO inventory (variant_id, stock, reserved) VALUES (?, ?, 0)', [result.lastInsertRowid, v.stock || 20]);
    }
  }

  // 4. Admin cadangan (username + password) — hanya dibuat bila admin memang
  // mengisi ADMIN_USERNAME / ADMIN_PASSWORD di .env. Tanpa itu tidak ada akun
  // berpassword bawaan, supaya password default yang diketahui publik tidak
  // muncul kembali setelah tabel admin_users dikosongkan atau server restart.
  const adminCount = get('SELECT COUNT(*) AS c FROM admin_users');
  if (!adminCount || adminCount.c === 0) {
    const envUsername = String(process.env.ADMIN_USERNAME || '').trim();
    const envPassword = String(process.env.ADMIN_PASSWORD || '').trim();
    if (envUsername && envPassword.length >= 8) {
      run('INSERT INTO admin_users (username, name, password_hash, role) VALUES (?, ?, ?, ?)', [
        envUsername,
        'Admin TopNusa',
        hashPassword(envPassword),
        'admin'
      ]);
      console.log(`[TopNusa] Login cadangan admin siap: username ${envUsername}`);
      logActivity('system', 'seed_admin', 'admin_users', null, `Admin awal dibuat: ${envUsername}`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seed();
  console.log('Seed selesai.');
  const stats = get(
    'SELECT (SELECT COUNT(*) FROM categories) AS categories, (SELECT COUNT(*) FROM products) AS products, (SELECT COUNT(*) FROM product_variants) AS variants'
  );
  console.log(stats);
}
