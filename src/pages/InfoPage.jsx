import { useLocation } from 'react-router-dom';

const CONTENT = {
  '/tentang': {
    title: 'Tentang TopNusa',
    intro:
      'TopNusa adalah toko online yang dibangun oleh Pradipta A.R dan Apple F. dengan tujuan menghadirkan layanan pembelian produk digital yang praktis, mudah, dan terpercaya bagi seluruh pelanggan.',
    sections: [
      {
        h: 'Produk digital dalam satu tempat',
        p: 'TopNusa hadir sebagai platform digital yang menyediakan berbagai kebutuhan, mulai dari layanan aplikasi premium, akun game, top up game, hingga berbagai produk digital lainnya.'
      },
      {
        h: 'Kemudahan bagi semua orang',
        p: 'Kami percaya bahwa perkembangan teknologi harus memberikan kemudahan bagi semua orang. Oleh karena itu, TopNusa terus berupaya mengembangkan layanan dengan mengutamakan kenyamanan pelanggan, kemudahan transaksi, serta pelayanan yang responsif.'
      },
      {
        h: '🎁 Promo dan Diskon Menarik',
        p: [
          'TopNusa juga menghadirkan berbagai promo spesial dan diskon menarik pada tanggal-tanggal tertentu. Mulai dari promo tanggal kembar, perayaan hari spesial, hingga event khusus TopNusa.',
          'Kami ingin memberikan kesempatan kepada pelanggan untuk mendapatkan produk digital favorit dengan penawaran harga yang lebih hemat dan menguntungkan.',
          'Jangan lewatkan berbagai promo spesial dari TopNusa karena selalu ada kejutan menarik untuk pelanggan kami!'
        ]
      },
      {
        h: 'Visi Kami',
        p: 'Menjadi platform toko digital yang inovatif, terpercaya, dan mampu memenuhi berbagai kebutuhan digital masyarakat Indonesia.'
      },
      {
        h: 'Misi Kami',
        list: [
          'Menyediakan berbagai produk digital dengan harga kompetitif.',
          'Memberikan pengalaman berbelanja yang mudah, cepat, dan nyaman.',
          'Mengembangkan sistem transaksi yang aman dan efisien.',
          'Mengutamakan kepuasan serta kepercayaan pelanggan.',
          'Terus berinovasi mengikuti perkembangan teknologi.'
        ]
      },
      {
        h: 'Komitmen TopNusa',
        p: [
          'Bagi kami, TopNusa bukan sekadar toko online, melainkan sebuah langkah awal untuk membangun bisnis digital yang terus berkembang.',
          'Kami akan terus belajar, berinovasi, dan meningkatkan kualitas layanan agar dapat memberikan pengalaman terbaik bagi setiap pelanggan.',
          'TopNusa — Your Digital Needs, One Place.',
          'Terima kasih telah menjadi bagian dari perjalanan TopNusa! 💙'
        ]
      }
    ]
  },
  '/kebijakan-privasi': {
    title: 'Kebijakan Privasi',
    intro: 'Kami mengumpulkan data seperlunya untuk memproses pesananmu.',
    sections: [
      {
        h: 'Data yang dikumpulkan',
        p: 'Nama, nomor WhatsApp, Gmail (wajib, untuk pengiriman produk), catatan pesanan, dan riwayat transaksi. Data ini digunakan untuk memproses dan mengirim produk digital.'
      },
      {
        h: 'Penyimpanan dan akses',
        p: 'Data pesanan hanya dapat diakses admin toko yang terautentikasi. Password admin disimpan dalam bentuk hash, bukan teks biasa.'
      },
      {
        h: 'Pembayaran',
        p: 'Kami tidak menyimpan data kartu atau PIN. Verifikasi pembayaran dilakukan berdasarkan bukti transfer dan dicatat pada riwayat transaksi.'
      },
      {
        h: 'Penghapusan data',
        p: 'Kamu dapat meminta penghapusan data dengan menghubungi admin dan menyertakan nomor invoice.'
      }
    ]
  },
  '/syarat-ketentuan': {
    title: 'Syarat dan Ketentuan',
    intro: 'Dengan memesan di TopNusa Market, kamu menyetujui ketentuan berikut.',
    sections: [
      {
        h: 'Pemesanan',
        p: 'Pesanan dibuat berdasarkan ketersediaan stok. Sistem memvalidasi stok dan harga di server saat pesanan dibuat, sehingga harga tidak dapat diubah dari browser.'
      },
      {
        h: 'Pembayaran',
        p: 'Nominal pembayaran harus sama dengan total invoice. Pesanan dengan pembayaran tidak sesuai nominal akan ditolak atau menunggu konfirmasi admin.'
      },
      {
        h: 'Penggunaan produk',
        p: 'Paket sharing tidak boleh mengubah email, password, atau profil akun. Pelanggaran dapat menyebabkan akun dinonaktifkan tanpa pengembalian dana.'
      },
      {
        h: 'Pembatalan dan garansi',
        p: 'Pembatalan hanya dapat dilakukan sebelum pesanan diproses. Garansi mengikuti ketentuan supplier untuk masa aktif yang bersangkutan.'
      }
    ]
  }
};

export default function InfoPage() {
  const { pathname } = useLocation();
  const data = CONTENT[pathname] || CONTENT['/tentang'];
  return (
    <div className="container" style={{ maxWidth: 760 }}>
      <div className="page-head">
        <h1>{data.title}</h1>
        <p>{data.intro}</p>
      </div>
      <div className="card" style={{ padding: 22 }}>
        {data.sections.map((s) => (
          <div key={s.h} style={{ marginBottom: 18 }}>
            <h3 style={{ fontSize: 14, marginBottom: 5 }}>{s.h}</h3>
            {(Array.isArray(s.p) ? s.p : s.p ? [s.p] : []).map((par) => (
              <p key={par} style={{ color: 'var(--ink-2)', fontSize: 13.5, marginBottom: 8 }}>
                {par}
              </p>
            ))}
            {s.list && (
              <ol style={{ color: 'var(--ink-2)', fontSize: 13.5, paddingLeft: 20, margin: 0 }}>
                {s.list.map((item) => (
                  <li key={item} style={{ marginBottom: 4 }}>
                    {item}
                  </li>
                ))}
              </ol>
            )}
          </div>
        ))}
      </div>
      <div style={{ height: 34 }} />
    </div>
  );
}
