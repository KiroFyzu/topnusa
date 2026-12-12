import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, waLink } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Icon } from '../components/Icons.jsx';

const FAQ = [
  {
    q: 'Berapa lama pesanan diproses?',
    a: 'Setelah pembayaran diverifikasi admin (maksimal 1×24 jam, biasanya lebih cepat), pesanan masuk tahap diproses. Detail akun dikirim pada halaman status pesanan dan ke Gmail kamu.'
  },
  {
    q: 'Apakah akun aman dan bergaransi?',
    a: 'Kami hanya menjual paket dari supplier resmi yang bekerja sama. Jika akun bermasalah dalam masa aktif, hubungi admin dengan nomor invoice — kami bantu pengecekan dan penggantian sesuai ketentuan supplier.'
  },
  {
    q: 'Apa beda paket sharing dan private?',
    a: 'Paket sharing menggunakan satu akun yang dipakai bersama beberapa pengguna, sehingga lebih hemat. Paket private hanya untuk kamu, lebih aman untuk data dan riwayat tontonan.'
  },
  {
    q: 'Bagaimana cara membayar?',
    a: 'Setelah checkout, kamu mendapat nomor invoice dan instruksi pembayaran (QRIS atau transfer bank). Bayar sesuai nominal, lalu konfirmasi bukti ke admin melalui WhatsApp. Nominal tidak boleh diubah.'
  },
  {
    q: 'Kenapa status pembayaran belum berubah?',
    a: 'Pembayaran diverifikasi manual oleh admin. Jika sudah lebih dari 1×24 jam, hubungi admin dengan menyertakan nomor invoice dan bukti pembayaran.'
  },
  {
    q: 'Bisakah pesanan dibatalkan?',
    a: 'Pesanan yang belum diproses dapat dibatalkan oleh admin. Stok akan dikembalikan otomatis. Hubungi admin secepatnya jika ingin membatalkan.'
  },
  {
    q: 'Apakah saya bisa melihat harga modal?',
    a: 'Tidak. Harga modal supplier dan margin adalah data internal toko. Pelanggan hanya melihat harga jual final.'
  }
];

export default function Help() {
  const { user } = useAuth();
  const [config, setConfig] = useState(null);
  const [open, setOpen] = useState(0);

  useEffect(() => {
    api('/api/config').then(setConfig).catch(() => setConfig(null));
  }, []);

  const wa = waLink(config?.whatsapp_admin, 'Halo Admin TopNusa Market, saya butuh bantuan.');

  return (
    <div className="container">
      <div className="page-head">
        <h1>Pusat bantuan</h1>
        <p>Pertanyaan umum, cara pesan, dan kontak admin.</p>
      </div>

      <div className="checkout-grid">
        <div>
          {FAQ.map((item, i) => (
            <div className="faq-item" key={item.q}>
              <button
                type="button"
                className="faq-q"
                onClick={() => setOpen(open === i ? -1 : i)}
                aria-expanded={open === i}
              >
                {item.q}
                <Icon name={open === i ? 'close' : 'arrow'} size={15} />
              </button>
              {open === i && <div className="faq-a">{item.a}</div>}
            </div>
          ))}
        </div>

        <aside className="stack" id="kontak">
          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 14, marginBottom: 6 }}>Kontak admin</h3>
            <p className="small muted">
              Layanan setiap hari 08.00 – 22.00 WIB. Sertakan nomor invoice agar pengecekan lebih
              cepat.
            </p>
            <div className="stack mt-12">
              <Link
                to={user ? '/bantuan/live-chat' : '/masuk?next=/bantuan/live-chat'}
                className="btn btn-block"
              >
                <Icon name="chat" size={16} /> Live chat dengan admin
              </Link>
              {wa ? (
                <a className="btn btn-outline btn-block" href={wa} target="_blank" rel="noreferrer">
                  Chat WhatsApp admin
                </a>
              ) : (
                <p className="small muted">
                  Nomor WhatsApp admin belum diatur di sistem. Admin dapat mengaturnya melalui
                  variabel <span className="mono">ADMIN_WHATSAPP</span>.
                </p>
              )}
            </div>
            {config?.bank && (
              <div className="info-box mt-12">
                <h4>Rekening toko</h4>
                <div className="small">
                  {config.bank.bank} · {config.bank.account}
                  <br />
                  a.n. {config.bank.holder}
                </div>
              </div>
            )}
          </div>

          <div className="card" style={{ padding: 20 }}>
            <h3 style={{ fontSize: 14, marginBottom: 6 }}>Cek pesanan</h3>
            <p className="small muted">Lihat status pembayaran dan pengiriman produk.</p>
            <div className="stack mt-12">
              <Link to="/riwayat" className="btn btn-outline btn-sm">
                Riwayat pesanan
              </Link>
              <Link to="/produk" className="btn btn-soft btn-sm">
                Lihat katalog
              </Link>
            </div>
          </div>
        </aside>
      </div>
      <div style={{ height: 34 }} />
    </div>
  );
}
