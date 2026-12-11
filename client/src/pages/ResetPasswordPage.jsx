import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import AuthShell from '../components/AuthShell'
import Icon from '../components/Icon'
import { api } from '../lib/api'

const MIN_LENGTH = 6

export default function ResetPasswordPage() {
  const [params] = useSearchParams()
  const token = params.get('token') || ''

  // 'checking' | 'valid' | 'invalid' | 'done'
  const [status, setStatus] = useState(token ? 'checking' : 'invalid')
  const [maskedEmail, setMaskedEmail] = useState('')
  const [invalidMessage, setInvalidMessage] = useState('Tautan reset tidak lengkap. Silakan minta tautan baru.')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    api('/auth/reset-password/verify', { method: 'POST', body: { token } })
      .then((res) => {
        if (cancelled) return
        setMaskedEmail(res.data?.email || '')
        setStatus('valid')
      })
      .catch((err) => {
        if (cancelled) return
        setInvalidMessage(err.message)
        setStatus('invalid')
      })
    return () => {
      cancelled = true
    }
  }, [token])

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    if (password.length < MIN_LENGTH) {
      setError(`Kata sandi baru minimal ${MIN_LENGTH} karakter`)
      return
    }
    if (password !== confirm) {
      setError('Konfirmasi kata sandi tidak cocok')
      return
    }
    setSaving(true)
    try {
      await api('/auth/reset-password', { method: 'POST', body: { token, new_password: password } })
      setStatus('done')
    } catch (err) {
      if (err.status === 400 && /tautan/i.test(err.message)) {
        setInvalidMessage(err.message)
        setStatus('invalid')
      } else {
        setError(err.message)
      }
    } finally {
      setSaving(false)
    }
  }

  if (status === 'checking') {
    return (
      <AuthShell title="Atur ulang kata sandi">
        <p className="flex items-center gap-2 text-[14px] text-muted">
          <Icon name="refresh" size={16} className="animate-spin" /> Memeriksa tautan reset...
        </p>
      </AuthShell>
    )
  }

  if (status === 'invalid') {
    return (
      <AuthShell title="Tautan tidak berlaku">
        <div className="flex flex-col items-center text-center gap-4">
          <div className="w-[56px] h-[56px] rounded-full bg-red-50 text-danger flex items-center justify-center">
            <Icon name="x-circle" size={26} />
          </div>
          <p className="text-[14px] leading-[22px] text-muted">{invalidMessage}</p>
          <Link
            to="/lupa-password"
            className="w-full h-[44px] bg-navy hover:bg-navy/90 text-white rounded-[10px] font-semibold text-[14px] flex items-center justify-center"
          >
            Minta tautan baru
          </Link>
          <Link to="/login" className="text-[14px] font-semibold text-navy hover:underline">Kembali ke halaman masuk</Link>
        </div>
      </AuthShell>
    )
  }

  if (status === 'done') {
    return (
      <AuthShell title="Kata sandi diperbarui">
        <div className="flex flex-col items-center text-center gap-4">
          <div className="w-[56px] h-[56px] rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <Icon name="check" size={26} />
          </div>
          <p className="text-[14px] leading-[22px] text-muted">
            Kata sandi Anda berhasil diatur ulang. Semua sesi login sebelumnya telah diakhiri. Silakan masuk dengan
            kata sandi baru.
          </p>
          <Link
            to="/login"
            replace
            className="w-full h-[44px] bg-navy hover:bg-navy/90 text-white rounded-[10px] font-semibold text-[14px] flex items-center justify-center"
          >
            Masuk sekarang
          </Link>
        </div>
      </AuthShell>
    )
  }

  const inputClass =
    'w-full h-[44px] bg-white border border-border-subtle rounded-[10px] pl-[14px] pr-[44px] text-[14px] text-dark placeholder:text-muted outline-none focus:border-navy focus:ring-1 focus:ring-navy'

  return (
    <AuthShell
      title="Buat kata sandi baru"
      subtitle={maskedEmail ? `Untuk akun ${maskedEmail}` : undefined}
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-[18px]">
        {error && (
          <div role="alert" className="rounded-[10px] border border-danger/30 bg-red-50 px-[14px] py-[10px] text-[14px] text-danger">
            {error}
          </div>
        )}
        <div className="flex flex-col gap-[6px]">
          <label htmlFor="new-password" className="font-semibold text-[14px] text-dark">Kata sandi baru</label>
          <div className="relative">
            <input
              id="new-password"
              type={show ? 'text' : 'password'}
              required
              autoFocus
              autoComplete="new-password"
              minLength={MIN_LENGTH}
              maxLength={72}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={`Minimal ${MIN_LENGTH} karakter`}
              className={inputClass}
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
              aria-pressed={show}
              className="absolute right-2 top-1/2 -translate-y-1/2 flex h-[32px] w-[32px] items-center justify-center rounded-[8px] text-muted hover:text-dark hover:bg-surface cursor-pointer"
            >
              <Icon name={show ? 'eye-off' : 'eye'} size={18} />
            </button>
          </div>
        </div>
        <div className="flex flex-col gap-[6px]">
          <label htmlFor="confirm-password" className="font-semibold text-[14px] text-dark">Konfirmasi kata sandi baru</label>
          <input
            id="confirm-password"
            type={show ? 'text' : 'password'}
            required
            autoComplete="new-password"
            maxLength={72}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Ulangi kata sandi baru"
            className={inputClass}
          />
        </div>
        <button
          type="submit"
          disabled={saving}
          className="w-full h-[48px] bg-navy hover:bg-navy/90 text-white rounded-[10px] font-bold text-[15px] cursor-pointer disabled:opacity-75 disabled:cursor-not-allowed"
        >
          {saving ? 'Menyimpan...' : 'Simpan kata sandi baru'}
        </button>
      </form>
    </AuthShell>
  )
}
