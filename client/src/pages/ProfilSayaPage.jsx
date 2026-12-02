import { useEffect, useRef, useState } from 'react'
import { ROLE_LABEL, useAuth } from '../auth/authContext'
import Icon from '../components/Icon'
import { api } from '../lib/api'

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
const MAX_AVATAR_BYTES = 5 * 1024 * 1024 // 5 MB

function getInitials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return 'U'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[words.length - 1][0]).toUpperCase()
}

export default function ProfilSayaPage() {
  const { user, updateUser } = useAuth()
  const fileInputRef = useRef(null)

  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  // Form Profil (Nama Lengkap, NIM, Jurusan & Foto Profil)
  const [fullName, setFullName] = useState('')
  const [nim, setNim] = useState('')
  const [jurusan, setJurusan] = useState('')
  const [avatarFile, setAvatarFile] = useState(null)
  const [avatarPreview, setAvatarPreview] = useState('')
  const [removeAvatar, setRemoveAvatar] = useState(false)
  const [avatarLoadError, setAvatarLoadError] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileSuccess, setProfileSuccess] = useState('')
  const [profileError, setProfileError] = useState('')

  // Form Ganti Kata Sandi
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showOldPwd, setShowOldPwd] = useState(false)
  const [showNewPwd, setShowNewPwd] = useState(false)
  const [showConfirmPwd, setShowConfirmPwd] = useState(false)
  const [savingPassword, setSavingPassword] = useState(false)
  const [passwordSuccess, setPasswordSuccess] = useState('')
  const [passwordError, setPasswordError] = useState('')

  // Ambil data profil aktual milik pengguna yang login
  useEffect(() => {
    let cancelled = false
    api('/profile')
      .then((res) => {
        if (cancelled) return
        const fetched = res.data?.user
        if (fetched) {
          setProfile(fetched)
          setFullName(fetched.full_name || '')
          setNim(fetched.nim || '')
          setJurusan(fetched.jurusan || '')
          setAvatarLoadError(false)
          updateUser(fetched)
        }
        setLoadError('')
      })
      .catch((err) => {
        if (cancelled) return
        setLoadError(err.message || 'Gagal memuat data profil')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [updateUser])

  // Bersihkan object URL preview saat berubah/unmount
  useEffect(() => {
    return () => {
      if (avatarPreview) URL.revokeObjectURL(avatarPreview)
    }
  }, [avatarPreview])

  const activeProfile = profile || user
  const displayedAvatarUrl = avatarPreview
    ? avatarPreview
    : !removeAvatar && activeProfile?.avatar_url && !avatarLoadError
      ? activeProfile.avatar_url
      : ''

  const handleFileChange = (e) => {
    const file = e.target.files?.[0]
    if (!file) return

    setProfileError('')
    setProfileSuccess('')

    if (!ALLOWED_IMAGE_TYPES.includes(file.type.toLowerCase())) {
      setProfileError('Format file tidak didukung. Harap pilih gambar JPG, JPEG, PNG, atau WEBP.')
      e.target.value = ''
      return
    }

    if (file.size > MAX_AVATAR_BYTES) {
      setProfileError('Ukuran file terlalu besar. Ukuran maksimal foto profil adalah 5 MB.')
      e.target.value = ''
      return
    }

    if (avatarPreview) URL.revokeObjectURL(avatarPreview)
    setAvatarFile(file)
    setAvatarPreview(URL.createObjectURL(file))
    setRemoveAvatar(false)
    setAvatarLoadError(false)
  }

  const handleRemovePhoto = () => {
    setProfileError('')
    setProfileSuccess('')
    if (avatarPreview) URL.revokeObjectURL(avatarPreview)
    setAvatarFile(null)
    setAvatarPreview('')
    setRemoveAvatar(true)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleCancelSelectedFile = () => {
    setProfileError('')
    if (avatarPreview) URL.revokeObjectURL(avatarPreview)
    setAvatarFile(null)
    setAvatarPreview('')
    setRemoveAvatar(false)
    setAvatarLoadError(false)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleProfileSubmit = async (e) => {
    e.preventDefault()
    setProfileError('')
    setProfileSuccess('')

    const trimmedName = fullName.trim()
    if (trimmedName.length < 2) {
      setProfileError('Nama lengkap wajib diisi minimal 2 karakter.')
      return
    }
    if (trimmedName.length > 150) {
      setProfileError('Nama lengkap maksimal 150 karakter.')
      return
    }

    setSavingProfile(true)
    try {
      let body
      if (avatarFile) {
        const formData = new FormData()
        formData.append('full_name', trimmedName)
        formData.append('nim', nim.trim())
        formData.append('jurusan', jurusan.trim())
        formData.append('avatar', avatarFile)
        body = formData
      } else {
        body = {
          full_name: trimmedName,
          nim: nim.trim(),
          jurusan: jurusan.trim(),
          remove_avatar: removeAvatar,
        }
      }

      const res = await api('/profile', {
        method: 'PUT',
        body,
      })

      const updatedUser = res.data?.user
      if (updatedUser) {
        setProfile(updatedUser)
        setFullName(updatedUser.full_name || trimmedName)
        setNim(updatedUser.nim || '')
        setJurusan(updatedUser.jurusan || '')
        setAvatarLoadError(false)
        updateUser(updatedUser)
      }

      if (avatarPreview) URL.revokeObjectURL(avatarPreview)
      setAvatarFile(null)
      setAvatarPreview('')
      setRemoveAvatar(false)
      if (fileInputRef.current) fileInputRef.current.value = ''

      setProfileSuccess(res.message || 'Profil berhasil diperbarui.')
    } catch (err) {
      setProfileError(err.message || 'Gagal memperbarui profil.')
    } finally {
      setSavingProfile(false)
    }
  }

  const handlePasswordSubmit = async (e) => {
    e.preventDefault()
    setPasswordError('')
    setPasswordSuccess('')

    const hasPassword = profile?.has_password ?? true
    if (hasPassword && !oldPassword) {
      setPasswordError('Kata sandi lama wajib diisi.')
      return
    }
    if (!newPassword || newPassword.length < 6) {
      setPasswordError('Kata sandi baru minimal 6 karakter.')
      return
    }
    if (newPassword.length > 128) {
      setPasswordError('Kata sandi baru maksimal 128 karakter.')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Konfirmasi kata sandi baru tidak cocok.')
      return
    }
    if (hasPassword && newPassword === oldPassword) {
      setPasswordError('Kata sandi baru tidak boleh sama dengan kata sandi lama.')
      return
    }

    setSavingPassword(true)
    try {
      const res = await api('/profile/password', {
        method: 'PUT',
        body: {
          old_password: oldPassword,
          new_password: newPassword,
          confirm_password: confirmPassword,
        },
      })

      setOldPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setProfile((prev) => (prev ? { ...prev, has_password: true, must_change_password: false } : prev))
      updateUser({ must_change_password: false })
      setPasswordSuccess(res.message || 'Kata sandi berhasil diperbarui.')
    } catch (err) {
      setPasswordError(err.message || 'Gagal memperbarui kata sandi.')
    } finally {
      setSavingPassword(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-[14px] border border-neutral-200 bg-white py-16 text-[13.5px] text-muted shadow-2xs">
        <Icon name="refresh" size={16} className="animate-spin text-primary" />
        Memuat profil akun...
      </div>
    )
  }

  const roleLabel = ROLE_LABEL[activeProfile?.role] || activeProfile?.role || '-'
  const hasPassword = profile?.has_password ?? true

  return (
    <div className="flex flex-col gap-6">
      {/* Header Halaman */}
      <div>
        <h1 className="text-[26px] font-extrabold tracking-[-0.01em] text-dark sm:text-[30px] sm:leading-[38px]">
          Profil Saya
        </h1>
        <p className="mt-1 text-[13.5px] text-muted">
          Kelola informasi akun, foto profil, dan keamanan kata sandi Anda.
        </p>
      </div>

      {loadError && (
        <div className="rounded-[12px] border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-danger">
          {loadError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        {/* Kolom Kiri: Ringkasan Profil */}
        <section className="rounded-[16px] border border-neutral-200/90 bg-white p-6 shadow-2xs lg:col-span-4">
          <div className="flex flex-col items-center text-center">
            <div className="relative mb-4">
              {displayedAvatarUrl ? (
                <img
                  src={displayedAvatarUrl}
                  alt={activeProfile?.full_name || 'Foto Profil'}
                  onError={() => setAvatarLoadError(true)}
                  className="h-28 w-28 rounded-full border-2 border-neutral-200 object-cover bg-surface"
                />
              ) : (
                <div className="flex h-28 w-28 items-center justify-center rounded-full border-2 border-neutral-200 bg-navy text-[28px] font-bold text-white select-none">
                  {getInitials(activeProfile?.full_name)}
                </div>
              )}

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Ganti foto profil"
                aria-label="Ganti foto profil"
                className="absolute bottom-0 right-0 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border-2 border-white bg-primary text-white shadow-sm transition hover:bg-navy"
              >
                <Icon name="camera" size={16} />
              </button>
            </div>

            <h2 className="text-[18px] font-bold text-dark break-words max-w-full">
              {activeProfile?.full_name || '-'}
            </h2>
            <p className="mt-0.5 text-[13px] text-muted break-all">
              {activeProfile?.email || '-'}
            </p>

            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <span className="inline-flex items-center rounded-full border border-[#D0E2FB] bg-[#EBF2FC] px-3 py-1 text-[12px] font-semibold text-primary">
                {roleLabel}
              </span>
              <span className="inline-flex items-center rounded-full border border-[#D4EDDA] bg-[#EBF7EE] px-3 py-1 text-[12px] font-semibold text-[#1E7E34]">
                Akun Aktif
              </span>
            </div>
          </div>

          <div className="mt-6 border-t border-neutral-200/80 pt-4 text-[12.5px] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-muted">Role Sistem</span>
              <span className="font-semibold text-dark">{activeProfile?.role || '-'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">Metode Masuk</span>
              <span className="font-semibold text-dark">
                {activeProfile?.auth_provider === 'google' ? 'Google OAuth' : 'Email & Kata Sandi'}
              </span>
            </div>
          </div>

          <div className="mt-4 rounded-[10px] bg-surface p-3 text-[12px] leading-relaxed text-muted">
            Email dan role bersifat tetap sesuai data sistem dan tidak dapat diubah secara mandiri.
          </div>
        </section>

        {/* Kolom Kanan: Form Informasi Profil & Ganti Kata Sandi */}
        <div className="flex flex-col gap-6 lg:col-span-8">
          {/* Card 1: Informasi Profil */}
          <section className="rounded-[16px] border border-neutral-200/90 bg-white p-5 shadow-2xs sm:p-6">
            <div className="mb-4 border-b border-neutral-200/80 pb-3">
              <h2 className="text-[17px] font-bold text-dark">Informasi Profil</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">
                Perbarui nama lengkap dan foto profil akun Anda.
              </p>
            </div>

            {profileSuccess && (
              <div className="mb-4 flex items-center gap-2 rounded-[10px] border border-[#D4EDDA] bg-[#EBF7EE] px-3.5 py-2.5 text-[13px] font-medium text-[#1E7E34]">
                <Icon name="check-circle" size={16} />
                <span>{profileSuccess}</span>
              </div>
            )}

            {profileError && (
              <div className="mb-4 flex items-center gap-2 rounded-[10px] border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] font-medium text-danger">
                <Icon name="alert-circle" size={16} />
                <span>{profileError}</span>
              </div>
            )}

            <form onSubmit={handleProfileSubmit} className="flex flex-col gap-4">
              {/* Kontrol Foto Profil */}
              <div>
                <label className="mb-1.5 block text-[13px] font-semibold text-dark">
                  Foto Profil
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png, image/jpeg, image/jpg, image/webp"
                  onChange={handleFileChange}
                  className="hidden"
                />

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex cursor-pointer items-center gap-2 rounded-[8px] border border-neutral-300 bg-white px-3.5 py-2 text-[13px] font-semibold text-dark transition hover:bg-neutral-50"
                  >
                    <Icon name="image" size={15} />
                    <span>{displayedAvatarUrl ? 'Ganti Foto' : 'Unggah Foto'}</span>
                  </button>

                  {avatarFile && (
                    <button
                      type="button"
                      onClick={handleCancelSelectedFile}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-neutral-200 bg-surface px-3 py-2 text-[12.5px] font-medium text-muted transition hover:text-dark"
                    >
                      Batalkan Pilihan
                    </button>
                  )}

                  {displayedAvatarUrl && (
                    <button
                      type="button"
                      onClick={handleRemovePhoto}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-red-200 bg-white px-3 py-2 text-[12.5px] font-semibold text-danger transition hover:bg-red-50"
                    >
                      <Icon name="trash" size={14} />
                      <span>Hapus Foto</span>
                    </button>
                  )}
                </div>

                <p className="mt-1.5 text-[11.5px] text-muted">
                  {avatarFile
                    ? `File dipilih: ${avatarFile.name} (${(avatarFile.size / 1024).toFixed(1)} KB)`
                    : removeAvatar
                      ? 'Foto profil akan dihapus saat perubahan disimpan.'
                      : 'Format JPG, JPEG, PNG, atau WEBP dengan ukuran maksimal 5 MB.'}
                </p>
              </div>

              {/* Nama Lengkap (Editable) */}
              <div>
                <label htmlFor="profile-fullname" className="mb-1.5 block text-[13px] font-semibold text-dark">
                  Nama Lengkap <span className="text-danger">*</span>
                </label>
                <input
                  id="profile-fullname"
                  type="text"
                  required
                  minLength={2}
                  maxLength={150}
                  value={fullName}
                  onChange={(e) => {
                    setFullName(e.target.value)
                    setProfileError('')
                    setProfileSuccess('')
                  }}
                  placeholder="Masukkan nama lengkap"
                  className="h-[42px] w-full rounded-[10px] border border-neutral-300 bg-white px-3.5 text-[13.5px] text-dark outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15"
                />
              </div>

              {/* NIM & Jurusan (Editable) */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="profile-nim" className="mb-1.5 block text-[13px] font-semibold text-dark">
                    NIM / NIP
                  </label>
                  <input
                    id="profile-nim"
                    type="text"
                    maxLength={50}
                    value={nim}
                    onChange={(e) => {
                      setNim(e.target.value)
                      setProfileError('')
                      setProfileSuccess('')
                    }}
                    placeholder="Contoh: 2211521001"
                    className="h-[42px] w-full rounded-[10px] border border-neutral-300 bg-white px-3.5 text-[13.5px] text-dark outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15"
                  />
                </div>

                <div>
                  <label htmlFor="profile-jurusan" className="mb-1.5 block text-[13px] font-semibold text-dark">
                    Jurusan / Program Studi
                  </label>
                  <input
                    id="profile-jurusan"
                    type="text"
                    maxLength={150}
                    value={jurusan}
                    onChange={(e) => {
                      setJurusan(e.target.value)
                      setProfileError('')
                      setProfileSuccess('')
                    }}
                    placeholder="Contoh: Sastra Inggris"
                    className="h-[42px] w-full rounded-[10px] border border-neutral-300 bg-white px-3.5 text-[13.5px] text-dark outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15"
                  />
                </div>
              </div>

              {/* Email & Role (Read-only) */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="profile-email" className="mb-1.5 block text-[13px] font-semibold text-dark">
                    Email
                  </label>
                  <div className="relative">
                    <input
                      id="profile-email"
                      type="email"
                      readOnly
                      disabled
                      value={activeProfile?.email || ''}
                      className="h-[42px] w-full cursor-not-allowed rounded-[10px] border border-neutral-200 bg-surface px-3.5 pr-9 text-[13.5px] text-muted"
                    />
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted">
                      <Icon name="lock" size={15} />
                    </span>
                  </div>
                  <p className="mt-1 text-[11.5px] text-muted">Email hanya dapat dilihat.</p>
                </div>

                <div>
                  <label htmlFor="profile-role" className="mb-1.5 block text-[13px] font-semibold text-dark">
                    Role
                  </label>
                  <div className="relative">
                    <input
                      id="profile-role"
                      type="text"
                      readOnly
                      disabled
                      value={roleLabel}
                      className="h-[42px] w-full cursor-not-allowed rounded-[10px] border border-neutral-200 bg-surface px-3.5 pr-9 text-[13.5px] text-muted"
                    />
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted">
                      <Icon name="lock" size={15} />
                    </span>
                  </div>
                  <p className="mt-1 text-[11.5px] text-muted">Role hanya dapat dilihat.</p>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="inline-flex cursor-pointer items-center justify-center rounded-[10px] bg-primary px-5 py-2.5 text-[13.5px] font-semibold text-white shadow-xs transition hover:bg-navy disabled:cursor-not-allowed disabled:opacity-65"
                >
                  {savingProfile ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </section>

          {/* Card 2: Ganti Kata Sandi */}
          <section className="rounded-[16px] border border-neutral-200/90 bg-white p-5 shadow-2xs sm:p-6">
            <div className="mb-4 border-b border-neutral-200/80 pb-3">
              <h2 className="text-[17px] font-bold text-dark">Ganti Kata Sandi</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">
                Gunakan kata sandi yang kuat minimal 6 karakter untuk menjaga keamanan akun.
              </p>
            </div>

            {!hasPassword && (
              <div className="mb-4 rounded-[10px] border border-[#FFE8B8] bg-[#FFF6E5] px-3.5 py-2.5 text-[12.5px] text-[#855302]">
                Akun ini terdaftar melalui Google dan belum memiliki kata sandi lokal. Isi kata sandi baru di bawah jika Anda ingin dapat masuk menggunakan email dan kata sandi.
              </div>
            )}

            {passwordSuccess && (
              <div className="mb-4 flex items-center gap-2 rounded-[10px] border border-[#D4EDDA] bg-[#EBF7EE] px-3.5 py-2.5 text-[13px] font-medium text-[#1E7E34]">
                <Icon name="check-circle" size={16} />
                <span>{passwordSuccess}</span>
              </div>
            )}

            {passwordError && (
              <div className="mb-4 flex items-center gap-2 rounded-[10px] border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] font-medium text-danger">
                <Icon name="alert-circle" size={16} />
                <span>{passwordError}</span>
              </div>
            )}

            <form onSubmit={handlePasswordSubmit} className="flex flex-col gap-4">
              {hasPassword && (
                <div>
                  <label htmlFor="old-password" className="mb-1.5 block text-[13px] font-semibold text-dark">
                    Kata Sandi Lama <span className="text-danger">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="old-password"
                      type={showOldPwd ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={oldPassword}
                      onChange={(e) => {
                        setOldPassword(e.target.value)
                        setPasswordError('')
                        setPasswordSuccess('')
                      }}
                      placeholder="Masukkan kata sandi saat ini"
                      className="h-[42px] w-full rounded-[10px] border border-neutral-300 bg-white px-3.5 pr-10 text-[13.5px] text-dark outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15"
                    />
                    <button
                      type="button"
                      onClick={() => setShowOldPwd((v) => !v)}
                      aria-label={showOldPwd ? 'Sembunyikan kata sandi lama' : 'Tampilkan kata sandi lama'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-muted hover:text-dark"
                    >
                      <Icon name={showOldPwd ? 'eye-off' : 'eye'} size={16} />
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="new-password" className="mb-1.5 block text-[13px] font-semibold text-dark">
                    Kata Sandi Baru <span className="text-danger">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="new-password"
                      type={showNewPwd ? 'text' : 'password'}
                      required
                      minLength={6}
                      maxLength={128}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value)
                        setPasswordError('')
                        setPasswordSuccess('')
                      }}
                      placeholder="Minimal 6 karakter"
                      className="h-[42px] w-full rounded-[10px] border border-neutral-300 bg-white px-3.5 pr-10 text-[13.5px] text-dark outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPwd((v) => !v)}
                      aria-label={showNewPwd ? 'Sembunyikan kata sandi baru' : 'Tampilkan kata sandi baru'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-muted hover:text-dark"
                    >
                      <Icon name={showNewPwd ? 'eye-off' : 'eye'} size={16} />
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="confirm-password" className="mb-1.5 block text-[13px] font-semibold text-dark">
                    Konfirmasi Kata Sandi Baru <span className="text-danger">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="confirm-password"
                      type={showConfirmPwd ? 'text' : 'password'}
                      required
                      minLength={6}
                      maxLength={128}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value)
                        setPasswordError('')
                        setPasswordSuccess('')
                      }}
                      placeholder="Ulangi kata sandi baru"
                      className="h-[42px] w-full rounded-[10px] border border-neutral-300 bg-white px-3.5 pr-10 text-[13.5px] text-dark outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPwd((v) => !v)}
                      aria-label={showConfirmPwd ? 'Sembunyikan konfirmasi kata sandi' : 'Tampilkan konfirmasi kata sandi'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-muted hover:text-dark"
                    >
                      <Icon name={showConfirmPwd ? 'eye-off' : 'eye'} size={16} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="inline-flex cursor-pointer items-center justify-center rounded-[10px] bg-navy px-5 py-2.5 text-[13.5px] font-semibold text-white shadow-xs transition hover:bg-primary disabled:cursor-not-allowed disabled:opacity-65"
                >
                  {savingPassword ? 'Menyimpan...' : 'Ubah Kata Sandi'}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </div>
  )
}
