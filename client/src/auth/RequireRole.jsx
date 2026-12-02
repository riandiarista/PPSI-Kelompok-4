import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { homeFor } from '../navigation'
import { useAuth } from './authContext'

// Membatasi halaman untuk role tertentu. Belum login -> ke /login (menyimpan tujuan),
// role lain -> ke halaman utama role-nya sendiri.
export default function RequireRole({ role }) {
  const { user } = useAuth()
  const location = useLocation()

  if (!user) {
    const redirectTo = `${location.pathname}${location.search || ''}`
    return <Navigate to="/login" state={{ from: redirectTo }} replace />
  }
  if (user.role !== role) return <Navigate to={homeFor(user.role)} replace />
  return <Outlet />
}
