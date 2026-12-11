import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import AuthProvider from './auth/AuthProvider'
import RequireRole from './auth/RequireRole'
import { useAuth } from './auth/authContext'
import AppLayout from './components/AppLayout'
import { homeFor, MENUS } from './navigation'
import LoginPage from './pages/LoginPage'
import ForgotPasswordPage from './pages/ForgotPasswordPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import KelolaAkunPage from './pages/KelolaAkunPage'
import KelolaInventarisPage from './pages/KelolaInventarisPage'
import KatalogBarangPage from './pages/KatalogBarangPage'
import AntreanPersetujuanPage from './pages/AntreanPersetujuanPage'
import SerahTerimaPage from './pages/SerahTerimaPage'
import PengembalianPage from './pages/PengembalianPage'
import PoinRewardPage from './pages/PoinRewardPage'
import AturanPoinRewardPage from './pages/AturanPoinRewardPage'
import PlaceholderPage from './pages/PlaceholderPage'
import HistoryReportPage from './pages/HistoryReportPage'
import StatusNotifikasiPage from './pages/StatusNotifikasiPage'
import ProfilSayaPage from './pages/ProfilSayaPage'

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  )
}

function AppRoutes() {
  const { user, checking } = useAuth()

  // Menunggu cek sesi ke server supaya tidak "berkedip" ke halaman login
  if (checking) {
    return <div className="flex min-h-screen items-center justify-center text-[14px] text-muted">Memuat...</div>
  }

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/lupa-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />

      {Object.entries(MENUS).map(([role, menu]) => (
        <Route key={role} element={<RequireRole role={role} />}>
          <Route element={<AppLayout />}>
            {menu.map((item) => (
              <Route
                key={item.path}
                path={item.path}
                element={
                  item.path === '/tendik/akun' ? (
                    <KelolaAkunPage />
                  ) : item.path === '/tendik/inventaris' ? (
                    <KelolaInventarisPage />
                  ) : item.path === '/peminjam/katalog' ? (
                    <KatalogBarangPage />
                  ) : item.path === '/peminjam/status' ? (
                    <StatusNotifikasiPage />
                  ) : item.path === '/peminjam/poin' ? (
                    <PoinRewardPage />
                  ) : item.path === '/kadep/antrean' ? (
                    <AntreanPersetujuanPage />
                  ) : item.path === '/tendik/serah-terima' ? (
                    <SerahTerimaPage />
                  ) : item.path === '/tendik/pengembalian' ? (
                    <PengembalianPage />
                  ) : item.path === '/kadep/aturan-poin' ? (
                    <AturanPoinRewardPage />
                  ) : item.path === '/kadep/laporan' ? (
                    <HistoryReportPage isKadep />
                  ) : item.path === '/tendik/laporan' ? (
                    <HistoryReportPage />
                  ) : item.path === '/peminjam/profil' || item.path === '/tendik/profil' || item.path === '/kadep/profil' ? (
                    <ProfilSayaPage />
                  ) : (
                    <PlaceholderPage title={item.label} />
                  )
                }
              />
            ))}
          </Route>
        </Route>
      ))}

      <Route path="*" element={<Navigate to={user ? homeFor(user.role) : '/login'} replace />} />
    </Routes>
  )
}
