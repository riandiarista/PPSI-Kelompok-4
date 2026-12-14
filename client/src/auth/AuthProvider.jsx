import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, getToken, setToken } from '../lib/api'
import { AuthContext } from './authContext'

export default function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [checking, setChecking] = useState(() => Boolean(getToken()))

  useEffect(() => {
    const savedDevUser = localStorage.getItem('dev_mock_user')
    if (savedDevUser) {
      try {
        setUser(JSON.parse(savedDevUser))
        setChecking(false)
        return
      } catch {
        localStorage.removeItem('dev_mock_user')
      }
    }

    if (!getToken()) return
    let cancelled = false
    api('/auth/me')
      .then((res) => {
        if (!cancelled) setUser(res.data.user)
      })
      .catch(() => {
        if (!cancelled) setToken(null)
      })
      .finally(() => {
        if (!cancelled) setChecking(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const login = useCallback(async (email, password) => {
    try {
      const res = await api('/auth/login', { method: 'POST', body: { email, password } })
      setToken(res.data.token)
      setUser(res.data.user)
      return res.data.user
    } catch (err) {
      if (import.meta.env.DEV && (err.message?.includes('Tidak dapat terhubung') || err.message?.includes('Failed to fetch'))) {
        const role = email.includes('tendik') ? 'Tendik' : email.includes('kadep') ? 'Kadep' : 'Peminjam'
        const devUser = {
          user_id: 1,
          full_name: email.includes('tendik') ? 'Demo Tendik' : email.includes('kadep') ? 'Demo Kadep' : 'Demo Peminjam',
          email,
          role,
        }
        localStorage.setItem('dev_mock_user', JSON.stringify(devUser))
        setUser(devUser)
        return devUser
      }
      throw err
    }
  }, [])

  const loginWithGoogle = useCallback(async (credential) => {
    const res = await api('/auth/google', { method: 'POST', body: { credential } })
    if (res.data?.token) {
      setToken(res.data.token)
      setUser(res.data.user)
      return { success: true, user: res.data.user }
    }
    return {
      success: false,
      pending: res.data?.registration_status === 'pending',
      data: res.data,
      message: res.message,
    }
  }, [])

  const completeProfile = useCallback(async (profileToken, fields) => {
    return api('/auth/complete-profile', {
      method: 'POST',
      body: { profile_token: profileToken, ...fields },
    })
  }, [])

  const changePassword = useCallback(async (oldPassword, newPassword) => {
    const res = await api('/auth/change-password', {
      method: 'POST',
      body: { old_password: oldPassword, new_password: newPassword },
    })
    setUser((prev) => (prev ? { ...prev, must_change_password: false } : prev))
    return res
  }, [])

  const updateUser = useCallback((updatedFields) => {
    setUser((prev) => {
      const next = prev ? { ...prev, ...updatedFields } : updatedFields
      try {
        if (localStorage.getItem('dev_mock_user') && next) {
          localStorage.setItem('dev_mock_user', JSON.stringify(next))
        }
      } catch {}
      return next
    })
  }, [])

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' })
    } catch {}
    localStorage.removeItem('dev_mock_user')
    setToken(null)
    setUser(null)
  }, [])

  const value = useMemo(
    () => ({ user, checking, login, loginWithGoogle, completeProfile, changePassword, updateUser, logout }),
    [user, checking, login, loginWithGoogle, completeProfile, changePassword, updateUser, logout]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
