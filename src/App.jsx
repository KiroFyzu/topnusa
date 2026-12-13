import { Route, Routes, Link } from 'react-router-dom';
import Layout from './components/Layout.jsx';
import Home from './pages/Home.jsx';
import Catalog from './pages/Catalog.jsx';
import ProductDetail from './pages/ProductDetail.jsx';
import Checkout from './pages/Checkout.jsx';
import OrderStatus from './pages/OrderStatus.jsx';
import OrderHistory from './pages/OrderHistory.jsx';
import Login from './pages/Login.jsx';
import Register from './pages/Register.jsx';
import ResetPassword from './pages/ResetPassword.jsx';
import LiveChat from './pages/LiveChat.jsx';
import Profile from './pages/Profile.jsx';
import Help from './pages/Help.jsx';
import InfoPage from './pages/InfoPage.jsx';
import ApiMitra from './pages/ApiMitra.jsx';
import AiPrivat from './pages/AiPrivat.jsx';
import AdminApp from './pages/admin/AdminApp.jsx';
import AdminLogin from './pages/admin/Login.jsx';
import Dashboard from './pages/admin/Dashboard.jsx';
import AdminProducts from './pages/admin/Products.jsx';
import AdminEditor from './pages/admin/Editor.jsx';
import AdminOrders from './pages/admin/Orders.jsx';
import AdminFinance from './pages/admin/Finance.jsx';
import AdminWallets from './pages/admin/Wallets.jsx';
import AdminUsers from './pages/admin/Users.jsx';
import AdminMargins from './pages/admin/Margins.jsx';
import AdminActivity from './pages/admin/Activity.jsx';
import AdminSettings from './pages/admin/Settings.jsx';
import AdminChats from './pages/admin/Chats.jsx';
import AdminApi from './pages/admin/Api.jsx';
import AdminMelostore from './pages/admin/Melostore.jsx';
import { RouteSeo } from './lib/seo.js';

function NotFound() {
  return (
    <div className="container" style={{ padding: '80px 18px', textAlign: 'center' }}>
      <h1 style={{ fontSize: 28 }}>Halaman tidak ditemukan</h1>
      <p className="muted mt-8">Tautan yang kamu buka tidak tersedia.</p>
      <Link to="/" className="btn mt-16">
        Kembali ke home
      </Link>
    </div>
  );
}

export default function App() {
  return (
    <>
      <RouteSeo />
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<Home />} />
          <Route path="/produk" element={<Catalog />} />
          <Route path="/produk/:slug" element={<ProductDetail />} />
          <Route path="/checkout/:variantId" element={<Checkout />} />
          <Route path="/pesanan/:invoice" element={<OrderStatus />} />
          <Route path="/riwayat" element={<OrderHistory />} />
          <Route path="/masuk" element={<Login />} />
          <Route path="/daftar" element={<Register />} />
          <Route path="/lupa-password" element={<ResetPassword />} />
          <Route path="/akun" element={<Profile />} />
          <Route path="/bantuan" element={<Help />} />
          <Route path="/bantuan/live-chat" element={<LiveChat />} />
          <Route path="/api-mitra" element={<ApiMitra />} />
          <Route path="/ai-privat" element={<AiPrivat />} />
          <Route path="/tentang" element={<InfoPage />} />
          <Route path="/kebijakan-privasi" element={<InfoPage />} />
          <Route path="/syarat-ketentuan" element={<InfoPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>

        {/* Login admin tidak ditautkan di mana pun. Buka alamat ini langsung di browser. */}
        <Route path="/login/admin/cekadmin" element={<AdminLogin />} />
        <Route path="/admin" element={<AdminApp />}>
          <Route index element={<Dashboard />} />
          <Route path="produk" element={<AdminProducts />} />
          <Route path="editor" element={<AdminEditor />} />
          <Route path="pesanan" element={<AdminOrders />} />
          <Route path="keuangan" element={<AdminFinance />} />
          <Route path="saldo" element={<AdminWallets />} />
          <Route path="pengguna" element={<AdminUsers />} />
          <Route path="margin" element={<AdminMargins />} />
          <Route path="aktivitas" element={<AdminActivity />} />
          <Route path="chat" element={<AdminChats />} />
          <Route path="api" element={<AdminApi />} />
          <Route path="melostore" element={<AdminMelostore />} />
          <Route path="pengaturan" element={<AdminSettings />} />
        </Route>
      </Routes>
    </>
  );
}
