import crypto from 'node:crypto';

/**
 * Nomor invoice TopNusa Market.
 *
 * Bagian acak memakai crypto.randomBytes (48 bit) sehingga invoice tidak bisa
 * ditebak dari tanggal atau urutan pesanan. Invoice tetap dicek unik lewat
 * `isTaken` sebelum dipakai, dan invoice BUKAN satu-satunya autentikasi pesanan
 * (akses tetap diverifikasi lewat sesi pemilik atau token akses rahasia).
 */
export function makeInvoice(isTaken = () => false, { now = new Date() } = {}) {
  const stamp = `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}`;
  for (let i = 0; i < 20; i++) {
    const invoice = `TNM-${stamp}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    if (!isTaken(invoice)) return invoice;
  }
  // Praktis tidak terjadi; tetap acak penuh agar tidak pernah memakai timestamp.
  return `TNM-${stamp}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}
