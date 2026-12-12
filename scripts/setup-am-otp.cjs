// Membuat ulang produk "Alight Motion Premium" dengan paket mode OTP email.
// Aman dijalankan berulang: kalau produk sudah ada, tidak membuat duplikat.
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('data/topnusa.db');

const category = db.prepare("SELECT * FROM categories WHERE slug = 'am-premium'").get();
if (!category) {
  console.log('Kategori am-premium tidak ada. Batal.');
  process.exit(1);
}
if (!category.is_active) {
  db.prepare('UPDATE categories SET is_active = 1 WHERE id = ?').run(category.id);
  console.log('Kategori AM Premium diaktifkan.');
}

let product = db.prepare("SELECT * FROM products WHERE slug = 'alight-motion-premium'").get();
if (!product) {
  const r = db
    .prepare(
      `INSERT INTO products (slug, name, category_id, description, highlights, is_popular, is_active)
       VALUES (?, ?, ?, ?, ?, 0, 1)`
    )
    .run(
      'alight-motion-premium',
      'Alight Motion Premium',
      category.id,
      'Akun Alight Motion premium siap pakai. Login cukup pakai email dan kode OTP yang muncul otomatis di halaman pesanan — tanpa password.',
      JSON.stringify(['Login via OTP, tanpa password', 'Akun premium siap pakai', 'Kode OTP tampil otomatis di halaman pesanan'])
    );
  product = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(r.lastInsertRowid));
  console.log(`Produk dibuat: id ${product.id}`);
} else {
  db.prepare('UPDATE products SET is_active = 1, category_id = ? WHERE id = ?').run(category.id, product.id);
  console.log(`Produk sudah ada: id ${product.id}`);
}

const plans = [
  { name: '1 Bulan', duration: '30 hari', price: 15000 },
  { name: '3 Bulan', duration: '90 hari', price: 35000 },
  { name: '6 Bulan', duration: '180 hari', price: 65000 },
  { name: '1 Tahun', duration: '365 hari', price: 109000 }
];

plans.forEach((plan, i) => {
  const existing = db
    .prepare('SELECT * FROM product_variants WHERE product_id = ? AND name = ?')
    .get(product.id, plan.name);
  if (existing) {
    db.prepare(
      'UPDATE product_variants SET login_type = ?, is_active = 1, sort_order = ? WHERE id = ?'
    ).run('otp', i + 1, existing.id);
    console.log(`Paket ${plan.name} sudah ada (id ${existing.id}), diatur ke OTP.`);
    return;
  }
  const r = db
    .prepare(
      `INSERT INTO product_variants (product_id, name, duration, price, stock, login_type, is_active, sort_order)
       VALUES (?, ?, ?, ?, 0, 'otp', 1, ?)`
    )
    .run(product.id, plan.name, plan.duration, plan.price, i + 1);
  db.prepare('INSERT OR IGNORE INTO inventory (variant_id, stock) VALUES (?, 0)').run(Number(r.lastInsertRowid));
  console.log(`Paket ${plan.name} dibuat (id ${r.lastInsertRowid}, Rp ${plan.price}).`);
});

console.log('Selesai.');
