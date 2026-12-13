# TopNusa Market

TopNusa Market adalah toko aplikasi premium dengan katalog, checkout, pelacakan pesanan, serta dashboard admin untuk mengelola produk, harga, margin, dan transaksi.

Situs produksi tersedia di [topnusa.biz.id](https://topnusa.biz.id/).

## Menjalankan secara lokal

Gunakan Node.js 24 dan npm. Backend memakai modul bawaan `node:sqlite`.

```bash
git clone https://github.com/KiroFyzu/topnusa.git
cd topnusa
npm ci
cp .env.example .env
```

Jalankan API dan frontend di dua terminal dari direktori proyek.

```bash
# Terminal 1 — API di http://127.0.0.1:3001
npm run dev:api
```

```bash
# Terminal 2 — frontend di http://localhost:3000
npm run dev:web
```

Buka [http://localhost:3000](http://localhost:3000) untuk melihat toko. Vite meneruskan permintaan `/api` ke backend di port `3001`. API membuat database SQLite dan mengisi katalog awal saat dijalankan dengan database baru. Cek status API dengan `curl http://127.0.0.1:3001/api/health`.

## Konfigurasi

Lihat [`.env.example`](.env.example) untuk pengaturan server dan contoh konfigurasi integrasi.

| Keperluan | Pengaturan |
| --- | --- |
| Melihat katalog lokal | Gunakan konfigurasi lokal bawaan dari `.env.example`. |
| Login pelanggan dan checkout | Konfigurasikan login email OTP melalui Resend atau login Google OAuth. Gunakan URL callback yang sesuai dengan lingkungan tempat aplikasi berjalan. |
| Akses dashboard admin | Isi `ADMIN_EMAILS` dengan alamat email admin. |
| Pembayaran melalui KiPay | Isi kredensial proyek KiPay dan `KIPAY_WEBHOOK_SECRET` untuk memverifikasi webhook. |

Simpan `.env`, kredensial, database, dan cadangan di luar Git. Data aplikasi lokal disimpan di `data/`.

## Build produksi

```bash
npm run build
npm start
```

Vite menghasilkan aset di `dist/`. `npm start` menjalankan Express dalam mode produksi untuk menyajikan frontend dan API. Untuk deployment publik, atur `APP_URL` ke URL HTTPS situs. TopNusa menggunakan Nginx sebagai reverse proxy di produksi.

## Struktur proyek

| Direktori | Isi |
| --- | --- |
| `src/` | Frontend React untuk toko dan dashboard admin. |
| `server/` | API Express, database SQLite, serta integrasi autentikasi dan pembayaran. |
| `editor/` | Aset aplikasi editor yang disajikan melalui rute `/editor/` di Nginx produksi. |
| `public/` | Aset statis frontend. |
| `scripts/` | Skrip deployment dan pemeriksaan proyek. |
