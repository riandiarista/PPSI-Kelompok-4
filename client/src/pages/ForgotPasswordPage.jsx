import { useState } from 'react'
import { Link } from 'react-router-dom'
import AuthShell from '../components/AuthShell'
import Icon from '../components/Icon'
import { api } from '../lib/api'

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [sentMessage, setSentMessage] = useState('')

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await api('/auth/forgot-password', { method: 'POST', body: { email: email.trim() } })
      setSentMessage(res.message)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  if (sentMessage) {
    return (
      <AuthShell title="Periksa email Anda">
        <div className="flex flex-col items-center text-center gap-4">
          <div className="w-[56px] h-[56px] rounded-full bg-blue-50 text-navy flex items-center justify-center">
            <Icon name="check" size={26} />
          </div>
          <p className="text-[14px] leading-[22px] text-muted">{sentMessage}</p>
          <p className="text-[13px] leading-[20px] text-muted">
            Tidak menerima email dalam beberapa menit? Pastikan alamatnya benar, atau hubungi Tendik
            Departemen Bahasa Inggris.
          </p>
          <div className="flex w-full flex-col gap-2">
            <Link
              to="/login"
              className="w-full h-[44px] bg-navy hover:bg-navy/90 text-white rounded-[10px] font-semibold text-[14px] flex items-center justify-center"
            >
              Kembali ke halaman masuk
            </Link>
            <button
              type="button"
              onClick={() => setSentMessage('')}
              className="w-full h-[44px] border border-border-subtle rounded-[10px] font-semibold text-[14px] text-dark hover:bg-surface cursor-pointer"
            >
              Kirim ulang ke email lain
            </button>
          </div>
        </div>
      </AuthShell>
    )
  }

  return (
    <AuthShell
      title="Lupa kata sandi"
      subtitle="Masukkan email akun Anda. Kami akan mengirim tautan untuk membuat kata sandi baru."
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-[18px]">
        {error && (
          <div role="alert" className="rounded-[10px] border border-danger/30 bg-red-50 px-[14px] py-[10px] text-[14px] text-danger">
            {error}
          </div>
        )}
        <div className="flex flex-col gap-[6px]">
          <label htmlFor="forgot-email" className="font-semibold text-[14px] text-dark">Email</label>
          <input
            id="forgot-email"
            type="email"
            required
            autoComplete="email"
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="nama@email.com"
            className="w-full h-[44px] bg-white border border-border-subtle rounded-[10px] px-[14px] text-[14px] text-dark placeholder:text-muted outline-none focus:border-navy focus:ring-1 focus:ring-navy"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full h-[48px] bg-navy hover:bg-navy/90 text-white rounded-[10px] font-bold text-[15px] cursor-pointer disabled:opacity-75 disabled:cursor-not-allowed"
        >
          {loading ? 'Mengirim...' : 'Kirim tautan reset'}
        </button>
        <p className="text-center text-[13px] text-muted">
          Akun terdaftar dengan Google? Masuk dengan tombol &ldquo;Lanjutkan dengan Google&rdquo;, tanpa kata sandi.
        </p>
        <Link to="/login" className="text-center text-[14px] font-semibold text-navy hover:underline">
          &larr; Kembali ke halaman masuk
        </Link>
      </form>
    </AuthShell>
  )
}
