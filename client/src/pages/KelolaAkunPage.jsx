import { useEffect, useState } from 'react'
import { ROLE_LABEL, ROLES, useAuth } from '../auth/authContext'
import Icon from '../components/Icon'
import { api } from '../lib/api'

export default function KelolaAkunPage() {
  const { user: currentUser } = useAuth()

  // State data utama
  const [users, setUsers] = useState([])
  const [roles, setRoles] = useState([])
  const [stats, setStats] = useState({ total: 0, pending: 0, approved: 0, rejected: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState({ show: false, message: '', type: 'success' })

  // State filter & search
  const [activeTab, setActiveTab] = useState('all') // 'all' | 'pending' | 'approved' | 'rejected'
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')
  const [providerFilter, setProviderFilter] = useState('all')
  const [refreshKey, setRefreshKey] = useState(0)

  // Trigger refresh data
  const refreshUsers = () => {
    setLoading(true)
    setRefreshKey((k) => k + 1)
  }

  // State Modals
  const [showAddModal, setShowAddModal] = useState(false)
  const [detailUser, setDetailUser] = useState(null)
  const [acceptModal, setAcceptModal] = useState({ open: false, user: null, role: ROLES.PEMINJAM, loading: false })
  const [declineModal, setDeclineModal] = useState({ open: false, user: null, reason: '', loading: false })
  const [deleteModal, setDeleteModal] = useState({ open: false, user: null, loading: false })
  const [roleModal, setRoleModal] = useState({ open: false, user: null, role: '', loading: false, error: '' })
  const [freezeModal, setFreezeModal] = useState({ open: false, user: null, until: '', reason: '', loading: false, error: '' })
  const [unfreezingId, setUnfreezingId] = useState(null)

  // State Form Tambah Akun
  const [formData, setFormData] = useState({
    full_name: '',
    email: '',
    nim: '',
    jurusan: '',
    password: '',
    role: ROLES.PEMINJAM,
    must_change_password: true,
  })
  const [generatedPassword, setGeneratedPassword] = useState('')
  const [copiedPassword, setCopiedPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')

  // Tampilkan toast notifikasi sesaat
  const showToast = (message, type = 'success') => {
    setToast({ show: true, message, type })
    setTimeout(() => {
      setToast({ show: false, message: '', type: 'success' })
    }, 4500)
  }

  // Fetch daftar role dari database
  useEffect(() => {
    api('/admin/roles')
      .then((res) => {
        if (res.data) setRoles(res.data)
      })
      .catch((err) => {
        console.error('Gagal mengambil daftar role:', err)
      })
  }, [])

  // Fetch daftar pengguna dengan parameter filter
  useEffect(() => {
    let cancelled = false
    const queryParams = new URLSearchParams()
    if (search) queryParams.set('search', search)
    if (roleFilter !== 'all') queryParams.set('role', roleFilter)
    if (providerFilter !== 'all') queryParams.set('provider', providerFilter)
    if (activeTab === 'frozen') queryParams.set('frozen', 'true')
    else if (activeTab !== 'all') queryParams.set('status', activeTab)

    api(`/admin/users?${queryParams.toString()}`)
      .then((res) => {
        if (cancelled) return
        setUsers(res.data || [])
        setError('')
        if (res.stats) setStats(res.stats)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err.message || 'Gagal memuat data pengguna')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [search, roleFilter, providerFilter, activeTab, refreshKey])

  // Handle submit search
  const handleSearchSubmit = (e) => {
    e.preventDefault()
    refreshUsers()
  }

  // Fungsi generate password acak aman
  const generateRandomPassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*'
    let pwd = 'En#'
    for (let i = 0; i < 9; i++) {
      pwd += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    setGeneratedPassword(pwd)
    setFormData((prev) => ({ ...prev, password: pwd, must_change_password: true }))
    setCopiedPassword(false)
  }

  const handleCopyPassword = () => {
    if (generatedPassword) {
      navigator.clipboard.writeText(generatedPassword)
      setCopiedPassword(true)
      setTimeout(() => setCopiedPassword(false), 2000)
    }
  }

  // Submit Tambah Akun
  const handleAddUser = async (e) => {
    e.preventDefault()
    setFormError('')
    setSubmitting(true)

    try {
      await api('/admin/users', {
        method: 'POST',
        body: formData,
      })
      showToast(`Akun untuk "${formData.full_name}" berhasil dibuat.`, 'success')
      setShowAddModal(false)
      setFormData({
        full_name: '',
        email: '',
        nim: '',
        jurusan: '',
        password: '',
        role: ROLES.PEMINJAM,
        must_change_password: true,
      })
      setGeneratedPassword('')
      refreshUsers()
    } catch (err) {
      setFormError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  // Aksi Menyetujui Akun (Accept)
  const handleConfirmAccept = async () => {
    if (!acceptModal.user) return
    setAcceptModal((prev) => ({ ...prev, loading: true }))

    try {
      await api(`/admin/users/${acceptModal.user.user_id}/accept`, {
        method: 'POST',
        body: { role: acceptModal.role },
      })
      showToast(
        `Pendaftaran ${acceptModal.user.full_name} berhasil disetujui sebagai ${ROLE_LABEL[acceptModal.role] || acceptModal.role}.`,
        'success'
      )
      setAcceptModal({ open: false, user: null, role: ROLES.PEMINJAM, loading: false })
      refreshUsers()
    } catch (err) {
      showToast(err.message || 'Gagal menyetujui akun', 'danger')
      setAcceptModal((prev) => ({ ...prev, loading: false }))
    }
  }

  // Aksi Menolak Akun (Decline)
  const handleConfirmDecline = async () => {
    if (!declineModal.user) return
    setDeclineModal((prev) => ({ ...prev, loading: true }))

    try {
      await api(`/admin/users/${declineModal.user.user_id}/decline`, {
        method: 'POST',
        body: { reason: declineModal.reason },
      })
      showToast(`Pendaftaran ${declineModal.user.full_name} telah ditolak.`, 'danger')
      setDeclineModal({ open: false, user: null, reason: '', loading: false })
      refreshUsers()
    } catch (err) {
      showToast(err.message || 'Gagal menolak akun', 'danger')
      setDeclineModal((prev) => ({ ...prev, loading: false }))
    }
  }

  // Aksi Hapus Akun Pengguna oleh Tendik
  const handleConfirmDelete = async () => {
    if (!deleteModal.user) return
    setDeleteModal((prev) => ({ ...prev, loading: true }))

    try {
      const res = await api(`/admin/users/${deleteModal.user.user_id}`, {
        method: 'DELETE',
      })
      showToast(
        res.message || `Akun "${deleteModal.user.full_name}" berhasil dihapus.`,
        res.data?.method === 'deactivated' ? 'info' : 'success'
      )
      setDeleteModal({ open: false, user: null, loading: false })
      if (detailUser && detailUser.user_id === deleteModal.user.user_id) {
        setDetailUser(null)
      }
      refreshUsers()
    } catch (err) {
      showToast(err.message || 'Gagal menghapus akun pengguna', 'danger')
      setDeleteModal((prev) => ({ ...prev, loading: false }))
    }
  }

  // Aksi Toggle Aktif / Nonaktif
  const handleToggleActive = async (targetUser) => {
    if (targetUser.user_id === currentUser.user_id) {
      showToast('Anda tidak dapat menonaktifkan akun sendiri', 'danger')
      return
    }

    const newActiveState = !targetUser.is_active
    try {
      await api(`/admin/users/${targetUser.user_id}/status`, {
        method: 'PATCH',
        body: { is_active: newActiveState },
      })
      showToast(
        `Akun ${targetUser.full_name} berhasil ${newActiveState ? 'diaktifkan' : 'dinonaktifkan'}.`,
        newActiveState ? 'success' : 'danger'
      )
      refreshUsers()
    } catch (err) {
      showToast(err.message || 'Gagal mengubah status akun', 'danger')
    }
  }

  // Aksi Ubah Role akun (#47)
  const openRoleModal = (targetUser) => {
    const firstOther = (roles.length ? roles.map((r) => r.role_name) : Object.values(ROLES)).find(
      (r) => r !== targetUser.role
    )
    setRoleModal({ open: true, user: targetUser, role: firstOther || '', loading: false, error: '' })
  }

  const handleConfirmRole = async () => {
    if (!roleModal.user || !roleModal.role) return
    setRoleModal((prev) => ({ ...prev, loading: true, error: '' }))
    try {
      const res = await api(`/admin/users/${roleModal.user.user_id}/role`, {
        method: 'PATCH',
        body: { role: roleModal.role },
      })
      showToast(res.message || 'Role akun berhasil diubah.', 'success')
      if (detailUser?.user_id === roleModal.user.user_id) {
        setDetailUser((prev) => ({ ...prev, role: roleModal.role }))
      }
      setRoleModal({ open: false, user: null, role: '', loading: false, error: '' })
      refreshUsers()
    } catch (err) {
      setRoleModal((prev) => ({ ...prev, loading: false, error: err.message || 'Gagal mengubah role' }))
    }
  }

  // Aksi Freeze / Penonaktifan Sementara (#48)
  const openFreezeModal = (targetUser) => {
    setFreezeModal({
      open: true,
      user: targetUser,
      until: targetUser.is_frozen && targetUser.frozen_until
        ? toLocalInput(new Date(targetUser.frozen_until))
        : toLocalInput(addDays(new Date(), 7)),
      reason: targetUser.is_frozen ? targetUser.frozen_reason || '' : '',
      loading: false,
      error: '',
    })
  }

  const handleConfirmFreeze = async () => {
    if (!freezeModal.user) return
    if (!freezeModal.until) {
      setFreezeModal((prev) => ({ ...prev, error: 'Tanggal berakhir pembekuan wajib diisi' }))
      return
    }
    setFreezeModal((prev) => ({ ...prev, loading: true, error: '' }))
    try {
      const res = await api(`/admin/users/${freezeModal.user.user_id}/freeze`, {
        method: 'POST',
        body: { until: new Date(freezeModal.until).toISOString(), reason: freezeModal.reason },
      })
      showToast(res.message || 'Akun berhasil dibekukan.', 'success')
      if (detailUser?.user_id === freezeModal.user.user_id) setDetailUser(null)
      setFreezeModal({ open: false, user: null, until: '', reason: '', loading: false, error: '' })
      refreshUsers()
    } catch (err) {
      setFreezeModal((prev) => ({ ...prev, loading: false, error: err.message || 'Gagal membekukan akun' }))
    }
  }

  const handleUnfreeze = async (targetUser) => {
    setUnfreezingId(targetUser.user_id)
    try {
      const res = await api(`/admin/users/${targetUser.user_id}/unfreeze`, { method: 'POST' })
      showToast(res.message || 'Pembekuan akun dicabut.', 'success')
      if (detailUser?.user_id === targetUser.user_id) setDetailUser(null)
      refreshUsers()
    } catch (err) {
      showToast(err.message || 'Gagal mencabut pembekuan', 'danger')
    } finally {
      setUnfreezingId(null)
    }
  }

  const isSelf = (u) => u.user_id === currentUser?.user_id
  const canManage = (u) =>
    currentUser?.role === ROLES.TENDIK && !isSelf(u) && u.registration_status === 'approved'

  // Format tanggal ramah pengguna (WIB)
  const formatDate = (dateStr) => {
    if (!dateStr) return '-'
    const d = new Date(dateStr)
    return new Intl.DateTimeFormat('id-ID', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(d)
  }

  return (
    <div className="flex flex-col gap-6 w-full min-w-0 pb-12">
      {/* Toast Notification */}
      {toast.show && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-[60] flex items-center gap-3 rounded-[12px] px-4 py-3 shadow-lg border transition-all ${
            toast.type === 'success'
              ? 'bg-[#EBFDF5] border-[#A7F3D0] text-[#065F46]'
              : toast.type === 'info'
                ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
          }`}
        >
          <Icon name={toast.type === 'success' ? 'check-circle' : 'alert-circle'} size={20} />
          <span className="text-[14px] font-medium">{toast.message}</span>
        </div>
      )}

      {/* Header Halaman */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-extrabold leading-[32px] tracking-[-0.01em] text-dark sm:text-[30px] sm:leading-[38px]">
            Kelola Akun
          </h1>
          <p className="mt-1 text-[14px] leading-[20px] text-muted">
            Pusat pengelolaan akun pengguna, penentuan role, dan persetujuan pendaftaran mandiri Google.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowAddModal(true)
            setFormError('')
          }}
          className="inline-flex items-center justify-center gap-2 rounded-[10px] bg-navy px-4 py-2.5 text-[14px] font-bold text-white shadow-sm transition hover:bg-navy/90 active:bg-navy/95 cursor-pointer shrink-0"
        >
          <Icon name="plus" size={18} />
          <span>Tambah Akun</span>
        </button>
      </div>

      {/* Tab Navigasi Status */}
      <div className="flex flex-wrap gap-2 border-b border-border-subtle/40 pb-2">
        {[
          { key: 'all', label: 'Semua Akun', count: stats.total },
          { key: 'pending', label: 'Menunggu Persetujuan', count: stats.pending, highlight: stats.pending > 0 },
          { key: 'approved', label: 'Disetujui', count: stats.approved },
          { key: 'rejected', label: 'Ditolak', count: stats.rejected },
          { key: 'frozen', label: 'Dibekukan', count: stats.frozen || 0 },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`inline-flex items-center gap-2 rounded-[8px] px-3.5 py-2 text-[14px] font-semibold transition cursor-pointer ${
              activeTab === tab.key
                ? 'bg-navy text-white shadow-xs'
                : 'text-muted hover:bg-white hover:text-dark'
            }`}
          >
            <span>{tab.label}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[12px] font-bold ${
                activeTab === tab.key
                  ? 'bg-white/20 text-white'
                  : tab.highlight
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-neutral-200 text-neutral-700'
              }`}
            >
              {tab.count}
            </span>
          </button>
        ))}
      </div>

      {/* Toolbar Pencarian & Filter */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between bg-white p-3 sm:p-4 rounded-[12px] border border-border-subtle/50 shadow-2xs">
        <form onSubmit={handleSearchSubmit} className="relative flex-1">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama lengkap atau email..."
            className="w-full h-[40px] pl-10 pr-4 bg-surface border border-border-subtle/60 rounded-[8px] text-[14px] text-dark placeholder:text-muted/70 outline-none focus:border-navy focus:bg-white transition"
          />
          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted">
            <Icon name="search" size={16} />
          </span>
        </form>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Filter Role */}
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="h-[40px] px-3 bg-surface border border-border-subtle/60 rounded-[8px] text-[13px] font-medium text-dark outline-none focus:border-navy cursor-pointer"
          >
            <option value="all">Semua Role</option>
            <option value={ROLES.PEMINJAM}>Peminjam</option>
            <option value={ROLES.TENDIK}>Tendik</option>
            <option value={ROLES.KADEP}>Kadep</option>
          </select>

          {/* Filter Provider */}
          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            className="h-[40px] px-3 bg-surface border border-border-subtle/60 rounded-[8px] text-[13px] font-medium text-dark outline-none focus:border-navy cursor-pointer"
          >
            <option value="all">Semua Sumber</option>
            <option value="local">Lokal (Admin)</option>
            <option value="google">Google</option>
          </select>

          {(search || roleFilter !== 'all' || providerFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearch('')
                setRoleFilter('all')
                setProviderFilter('all')
              }}
              className="h-[40px] px-3 text-[13px] text-muted hover:text-dark font-medium transition cursor-pointer"
            >
              Reset Filter
            </button>
          )}
        </div>
      </div>

      {/* Tabel Data Akun Pengguna */}
      <div className="w-full min-w-0 overflow-hidden rounded-[14px] border border-border-subtle/60 bg-white shadow-xs">
        {loading ? (
          <div className="flex items-center justify-center py-20 text-[14px] text-muted">
            <Icon name="refresh" className="animate-spin mr-2" size={20} />
            Memuat daftar pengguna...
          </div>
        ) : error ? (
          <div className="py-12 text-center text-[14px] text-danger">
            <p>{error}</p>
            <button
              type="button"
              onClick={refreshUsers}
              className="mt-2 text-primary font-semibold underline cursor-pointer"
            >
              Coba lagi
            </button>
          </div>
        ) : users.length === 0 ? (
          <div className="py-16 px-6 text-center">
            <div className="w-12 h-12 rounded-full bg-surface text-muted flex items-center justify-center mx-auto mb-3">
              <Icon name="user" size={24} />
            </div>
            <p className="text-[16px] font-bold text-dark">Tidak ada data pengguna ditemukan</p>
            <p className="text-[14px] text-muted mt-1">
              {search || roleFilter !== 'all' || providerFilter !== 'all'
                ? 'Coba sesuaikan kata kunci pencarian atau filter yang dipilih.'
                : activeTab === 'pending'
                ? 'Tidak ada permohonan pendaftaran Google yang menunggu persetujuan.'
                : 'Belum ada akun terdaftar.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13.5px] border-collapse">
              <thead className="bg-[#FAFBF9] border-b border-border-subtle/50 text-[11.5px] font-bold uppercase tracking-wider text-muted">
                <tr>
                  <th scope="col" className="px-3.5 py-3">Pengguna</th>
                  <th scope="col" className="px-3 py-3 whitespace-nowrap">Role</th>
                  <th scope="col" className="px-3 py-3 whitespace-nowrap">Sumber &amp; Daftar</th>
                  <th scope="col" className="px-3 py-3 whitespace-nowrap">Persetujuan</th>
                  <th scope="col" className="px-3 py-3 whitespace-nowrap">Keaktifan</th>
                  <th scope="col" className="px-3.5 py-3 text-right whitespace-nowrap">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle/30 text-dark">
                {users.map((u) => {
                  const isPending = u.registration_status === 'pending'
                  const isApproved = u.registration_status === 'approved'
                  const isRejected = u.registration_status === 'rejected'
                  const isSelf = u.user_id === currentUser.user_id

                  return (
                    <tr
                      key={u.user_id}
                      onClick={() => setDetailUser(u)}
                      title={`Klik baris untuk melihat detail akun ${u.full_name}`}
                      className={`group/row cursor-pointer transition-colors hover:bg-navy/[0.035] ${
                        isPending ? 'bg-amber-50/35 hover:bg-amber-50/60' : ''
                      }`}
                    >
                      {/* Kolom Pengguna */}
                      <td className="px-3.5 py-3 min-w-[200px] max-w-[240px] xl:max-w-[320px] 2xl:max-w-[440px]">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {u.avatar_url ? (
                            <img
                              src={u.avatar_url}
                              alt={u.full_name}
                              className="w-9 h-9 rounded-full object-cover border border-border-subtle/50 shrink-0 transition-transform group-hover/row:scale-105"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-full bg-navy/10 text-navy font-bold flex items-center justify-center shrink-0 text-[13px] transition-colors group-hover/row:bg-navy group-hover/row:text-white">
                              {u.full_name
                                .split(' ')
                                .slice(0, 2)
                                .map((n) => n[0])
                                .join('')
                                .toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-dark truncate flex items-center gap-1.5" title={u.full_name}>
                              <span className="truncate group-hover/row:text-navy transition-colors">{u.full_name}</span>
                              {isSelf && (
                                <span className="shrink-0 rounded bg-navy/10 px-1.5 py-0.5 text-[10.5px] font-bold text-navy">
                                  Anda
                                </span>
                              )}
                            </div>
                            <div className="text-[12px] text-muted truncate" title={u.email}>
                              {u.email}
                            </div>
                            {(u.nim || u.jurusan) && (
                              <div className="text-[11px] text-muted/90 truncate mt-0.5" title={`${u.nim || '-'} • ${u.jurusan || '-'}`}>
                                {[u.nim, u.jurusan].filter(Boolean).join(' • ')}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Kolom Role */}
                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11.5px] font-bold ${
                              u.role === ROLES.TENDIK
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : u.role === ROLES.KADEP
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            }`}
                          >
                            {ROLE_LABEL[u.role] || u.role}
                          </span>
                          {canManage(u) && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                openRoleModal(u)
                              }}
                              className="inline-flex items-center justify-center w-6 h-6 rounded-md text-muted hover:text-navy hover:bg-navy/10 active:scale-95 transition cursor-pointer"
                              title={`Ubah role ${u.full_name}`}
                              aria-label={`Ubah role ${u.full_name}`}
                            >
                              <Icon name="edit" size={13} />
                            </button>
                          )}
                        </div>
                      </td>

                      {/* Kolom Sumber Auth & Tanggal Daftar */}
                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 text-[12.5px]">
                          {u.auth_provider === 'google' ? (
                            <>
                              <GoogleSmallIcon />
                              <span className="font-medium">Google</span>
                            </>
                          ) : (
                            <span className="font-medium text-muted">Lokal</span>
                          )}
                        </div>
                        <div className="text-[11px] text-muted mt-0.5" title={`Terdaftar pada ${formatDate(u.created_at)}`}>
                          {formatDate(u.created_at)}
                        </div>
                      </td>

                      {/* Kolom Status Persetujuan */}
                      <td className="px-3 py-3 whitespace-nowrap">
                        {isPending && (
                          <span
                            className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 text-amber-900 px-2.5 py-0.5 text-[11.5px] font-bold"
                            title="Menunggu verifikasi pendaftaran oleh Tendik"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                            Menunggu
                          </span>
                        )}
                        {isApproved && (
                          <span
                            className="inline-flex items-center gap-1 rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5 text-[11.5px] font-bold"
                            title={u.approved_by_name ? `Disetujui oleh ${u.approved_by_name}` : 'Akun telah disetujui'}
                          >
                            <Icon name="check" size={12} />
                            Disetujui
                          </span>
                        )}
                        {isRejected && (
                          <span
                            className="inline-flex items-center gap-1 rounded-full bg-red-100 text-red-800 px-2.5 py-0.5 text-[11.5px] font-bold"
                            title={u.rejection_reason ? `Alasan: ${u.rejection_reason}` : 'Pendaftaran ditolak'}
                          >
                            <Icon name="x" size={12} />
                            Ditolak
                          </span>
                        )}
                      </td>

                      {/* Kolom Status Keaktifan */}
                      <td className="px-3 py-3 whitespace-nowrap">
                        {isPending ? (
                          <span className="text-[12.5px] text-muted italic">-</span>
                        ) : u.is_frozen ? (
                          <div
                            className="flex flex-col items-start gap-0.5"
                            title={u.frozen_reason ? `Alasan beku: ${u.frozen_reason}` : 'Akun sedang dibekukan sementara'}
                          >
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11.5px] font-semibold bg-sky-50 text-sky-800 border border-sky-200">
                              <Icon name="clock" size={11} />
                              Dibekukan
                            </span>
                            <span className="text-[10.5px] text-muted">s/d {formatDate(u.frozen_until)}</span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleToggleActive(u)
                            }}
                            disabled={isSelf}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-semibold transition active:scale-[0.97] ${
                              u.is_active
                                ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200/70'
                                : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200 border border-neutral-200'
                            } ${isSelf ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}`}
                            title={
                              isSelf
                                ? 'Tidak dapat menonaktifkan akun Anda sendiri'
                                : `Klik untuk ${u.is_active ? 'menonaktifkan' : 'mengaktifkan'} akun ${u.full_name}`
                            }
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                u.is_active ? 'bg-emerald-500' : 'bg-neutral-400'
                              }`}
                            />
                            {u.is_active ? 'Aktif' : 'Nonaktif'}
                          </button>
                        )}
                      </td>

                      {/* Kolom Aksi */}
                      <td className="px-3.5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {isPending ? (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setAcceptModal({ open: true, user: u, role: ROLES.PEMINJAM, loading: false })
                                }}
                                title={`Setujui pendaftaran ${u.full_name}`}
                                className="inline-flex items-center gap-1 rounded-[8px] bg-[#14532D] hover:bg-[#166534] hover:shadow-xs active:scale-[0.97] text-white px-2.5 py-1.5 text-[12px] font-bold transition cursor-pointer"
                              >
                                <Icon name="check" size={13} />
                                <span>Setujui</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setDeclineModal({ open: true, user: u, reason: '', loading: false })
                                }}
                                title={`Tolak pendaftaran ${u.full_name}`}
                                className="inline-flex items-center gap-1 rounded-[8px] border border-danger/40 hover:bg-red-50 hover:shadow-xs active:scale-[0.97] text-danger px-2.5 py-1.5 text-[12px] font-bold transition cursor-pointer"
                              >
                                <Icon name="x" size={13} />
                                <span>Tolak</span>
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setDetailUser(u)
                              }}
                              title={`Lihat & kelola detail akun ${u.full_name}`}
                              className="inline-flex items-center gap-1 rounded-[8px] border border-border-subtle/70 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-dark hover:border-navy/40 hover:bg-navy/5 hover:text-navy hover:shadow-xs active:scale-[0.97] transition cursor-pointer"
                            >
                              <Icon name="search" size={13} />
                              <span>Detail</span>
                            </button>
                          )}

                          {/* Tombol Hapus Akun (khusus Tendik, disembunyikan untuk akun sendiri) */}
                          {currentUser?.role === ROLES.TENDIK && !isSelf && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setDeleteModal({ open: true, user: u, loading: false })
                              }}
                              className="inline-flex items-center gap-1 rounded-[8px] border border-danger/30 bg-red-50/70 hover:bg-red-100 hover:shadow-xs active:scale-[0.97] text-danger px-2.5 py-1.5 text-[12px] font-bold transition cursor-pointer"
                              title={`Hapus akun ${u.full_name}`}
                            >
                              <Icon name="trash" size={13} />
                              <span>Hapus</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MODAL 1: Tambah Akun Pengguna oleh Tendik */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-[16px] max-w-[500px] w-full p-6 shadow-xl flex flex-col gap-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-border-subtle/40">
              <div>
                <h3 className="text-[18px] font-bold text-dark">Tambah Akun Pengguna Baru</h3>
                <p className="text-[13px] text-muted">Akun langsung aktif dan dapat digunakan login.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="text-muted hover:text-dark p-1 rounded-md cursor-pointer"
              >
                <Icon name="x" size={20} />
              </button>
            </div>

            {formError && (
              <div className="rounded-[10px] border border-danger/30 bg-red-50 p-3 text-[13px] text-danger">
                {formError}
              </div>
            )}

            <form onSubmit={handleAddUser} className="flex flex-col gap-4">
              <div>
                <label className="text-[13px] font-semibold text-dark block mb-1">
                  Nama Lengkap <span className="text-danger">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={formData.full_name}
                  onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
                  placeholder="Contoh: Rian Pratama"
                  className="w-full h-[42px] px-3.5 border border-border-subtle/80 rounded-[10px] text-[14px] text-dark outline-none focus:border-navy focus:ring-1 focus:ring-navy transition"
                />
              </div>

              <div>
                <label className="text-[13px] font-semibold text-dark block mb-1">
                  Alamat Email <span className="text-danger">*</span>
                </label>
                <input
                  type="email"
                  required
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  placeholder="nama@email.com"
                  className="w-full h-[42px] px-3.5 border border-border-subtle/80 rounded-[10px] text-[14px] text-dark outline-none focus:border-navy focus:ring-1 focus:ring-navy transition"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[13px] font-semibold text-dark block mb-1">
                    NIM / NIP <span className="text-muted text-[12px] font-normal">(Opsional)</span>
                  </label>
                  <input
                    type="text"
                    maxLength={50}
                    value={formData.nim}
                    onChange={(e) => setFormData({ ...formData, nim: e.target.value })}
                    placeholder="Contoh: 2211521001"
                    className="w-full h-[42px] px-3.5 border border-border-subtle/80 rounded-[10px] text-[14px] text-dark outline-none focus:border-navy focus:ring-1 focus:ring-navy transition"
                  />
                </div>
                <div>
                  <label className="text-[13px] font-semibold text-dark block mb-1">
                    Jurusan / Prodi <span className="text-muted text-[12px] font-normal">(Opsional)</span>
                  </label>
                  <input
                    type="text"
                    maxLength={150}
                    value={formData.jurusan}
                    onChange={(e) => setFormData({ ...formData, jurusan: e.target.value })}
                    placeholder="Contoh: Sastra Inggris"
                    className="w-full h-[42px] px-3.5 border border-border-subtle/80 rounded-[10px] text-[14px] text-dark outline-none focus:border-navy focus:ring-1 focus:ring-navy transition"
                  />
                </div>
              </div>

              <div>
                <label className="text-[13px] font-semibold text-dark block mb-1">
                  Role Pengguna <span className="text-danger">*</span>
                </label>
                <select
                  value={formData.role}
                  onChange={(e) => setFormData({ ...formData, role: e.target.value })}
                  className="w-full h-[42px] px-3.5 border border-border-subtle/80 rounded-[10px] text-[14px] text-dark outline-none focus:border-navy focus:ring-1 focus:ring-navy transition cursor-pointer bg-white"
                >
                  {roles.length > 0 ? (
                    roles.map((r) => (
                      <option key={r.role_id} value={r.role_name}>
                        {ROLE_LABEL[r.role_name] || r.role_name}
                      </option>
                    ))
                  ) : (
                    <>
                      <option value={ROLES.PEMINJAM}>Peminjam</option>
                      <option value={ROLES.TENDIK}>Tenaga Kependidikan (Tendik)</option>
                      <option value={ROLES.KADEP}>Ketua Departemen (Kadep)</option>
                    </>
                  )}
                </select>
                <p className="text-[12px] text-muted mt-1">
                  Role menentukan hak akses menu dan otoritas aksi dalam sistem.
                </p>
              </div>

              <div className="border-t border-border-subtle/40 pt-3">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[13px] font-semibold text-dark">
                    Kata Sandi Awal <span className="text-danger">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={generateRandomPassword}
                    className="inline-flex items-center gap-1 text-[12px] font-bold text-primary hover:underline cursor-pointer"
                  >
                    <Icon name="refresh" size={13} />
                    <span>Buat Password Acak</span>
                  </button>
                </div>

                <div className="relative">
                  <input
                    type="text"
                    required
                    value={formData.password}
                    onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    placeholder="Minimal 6 karakter"
                    className="w-full h-[42px] pl-3.5 pr-20 border border-border-subtle/80 rounded-[10px] text-[14px] text-dark font-mono outline-none focus:border-navy focus:ring-1 focus:ring-navy transition"
                  />
                  {formData.password && (
                    <button
                      type="button"
                      onClick={handleCopyPassword}
                      className="absolute right-2 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded bg-neutral-100 hover:bg-neutral-200 text-[11px] font-bold text-dark transition cursor-pointer"
                    >
                      {copiedPassword ? 'Tersalin!' : 'Salin'}
                    </button>
                  )}
                </div>

                {generatedPassword && (
                  <div className="mt-2 p-2.5 bg-amber-50 rounded-[8px] border border-amber-200 text-[12px] text-amber-900">
                    <strong>Password Acak Dibuat:</strong> Simpan atau salin password ini untuk diberikan kepada pengguna satu kali.
                  </div>
                )}

                <div className="flex items-center gap-2 mt-3">
                  <input
                    type="checkbox"
                    id="must_change_password"
                    checked={formData.must_change_password}
                    onChange={(e) => setFormData({ ...formData, must_change_password: e.target.checked })}
                    className="w-4 h-4 rounded text-navy focus:ring-navy border-border-subtle cursor-pointer"
                  />
                  <label htmlFor="must_change_password" className="text-[13px] text-dark font-medium cursor-pointer">
                    Wajibkan ganti kata sandi saat login pertama kali
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 mt-4 pt-3 border-t border-border-subtle/40">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-[14px] font-semibold text-muted hover:text-dark cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2.5 bg-navy hover:bg-navy/90 text-white font-bold text-[14px] rounded-[10px] transition shadow-xs cursor-pointer disabled:opacity-75"
                >
                  {submitting ? 'Menyimpan...' : 'Simpan Akun'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Konfirmasi Persetujuan (Accept) */}
      {acceptModal.open && acceptModal.user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-[16px] max-w-[460px] w-full p-6 shadow-xl flex flex-col gap-4">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center">
              <Icon name="check" size={24} />
            </div>

            <div className="flex flex-col gap-1">
              <h3 className="text-[18px] font-bold text-dark">Setujui Pendaftaran Akun?</h3>
              <p className="text-[14px] text-muted">
                Pengguna berikut akan diberikan izin akses ke sistem dan dapat langsung login menggunakan akun Google-nya:
              </p>
            </div>

            <div className="flex flex-col gap-3 text-[13px]">
              <div className="p-3.5 bg-surface rounded-[10px] border border-border-subtle/50 space-y-1.5">
                <div className="flex justify-between gap-4">
                  <span className="text-muted shrink-0">Nama:</span>
                  <span className="font-bold text-dark text-right">{acceptModal.user.full_name}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-muted shrink-0">Email:</span>
                  <span className="font-semibold text-dark text-right break-all">{acceptModal.user.email}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 bg-surface rounded-[10px]">
                  <span className="text-muted block text-[11px] font-semibold uppercase">NIM / NIP</span>
                  <span className="font-bold text-dark break-all">{acceptModal.user.nim || '-'}</span>
                </div>
                <div className="p-3 bg-surface rounded-[10px]">
                  <span className="text-muted block text-[11px] font-semibold uppercase">Jurusan / Prodi</span>
                  <span className="font-bold text-dark">{acceptModal.user.jurusan || '-'}</span>
                </div>
                <div className="p-3 bg-surface rounded-[10px]">
                  <span className="text-muted block text-[11px] font-semibold uppercase">Sumber Akun</span>
                  <span className="font-bold text-dark capitalize">{acceptModal.user.auth_provider || '-'}</span>
                </div>
                <div className="p-3 bg-surface rounded-[10px]">
                  <span className="text-muted block text-[11px] font-semibold uppercase">Tanggal Pendaftaran</span>
                  <span className="font-bold text-dark">{formatDate(acceptModal.user.created_at)}</span>
                </div>
              </div>

              {acceptModal.user.google_id && (
                <div className="flex justify-between gap-4 px-1 text-[12px]">
                  <span className="text-muted shrink-0">Google User ID:</span>
                  <span className="font-mono text-dark break-all text-right">{acceptModal.user.google_id}</span>
                </div>
              )}
            </div>

            <div>
              <label htmlFor="accept-role" className="text-[13px] font-semibold text-dark block mb-1">
                Role Akun <span className="text-danger">*</span>
              </label>
              <RoleSelect
                id="accept-role"
                roles={roles}
                value={acceptModal.role}
                onChange={(role) => setAcceptModal((prev) => ({ ...prev, role }))}
              />
              <p className="text-[12px] text-muted mt-1">
                Pendaftar Google umumnya mahasiswa (Peminjam). Ubah hanya jika akun ini milik staf.
              </p>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setAcceptModal({ open: false, user: null, role: ROLES.PEMINJAM, loading: false })}
                disabled={acceptModal.loading}
                className="px-4 py-2 text-[14px] font-semibold text-muted hover:text-dark cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmAccept}
                disabled={acceptModal.loading}
                className="px-5 py-2.5 bg-[#14532D] hover:bg-[#166534] text-white font-bold text-[14px] rounded-[10px] transition shadow-xs cursor-pointer disabled:opacity-75"
              >
                {acceptModal.loading ? 'Memproses...' : 'Ya, Setujui Akun'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: Konfirmasi Penolakan (Decline) */}
      {declineModal.open && declineModal.user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-[16px] max-w-[460px] w-full p-6 shadow-xl flex flex-col gap-4">
            <div className="w-12 h-12 rounded-full bg-red-100 text-danger flex items-center justify-center">
              <Icon name="x" size={24} />
            </div>

            <div className="flex flex-col gap-1">
              <h3 className="text-[18px] font-bold text-dark">Tolak Pendaftaran Akun?</h3>
              <p className="text-[14px] text-muted">
                Pendaftaran untuk <strong>{declineModal.user.full_name}</strong> ({declineModal.user.email}) akan ditolak dan pengguna tidak dapat mengakses sistem.
              </p>
            </div>

            <div>
              <label className="text-[13px] font-semibold text-dark block mb-1">
                Alasan Penolakan <span className="text-muted text-[12px] font-normal">(Opsional)</span>
              </label>
              <textarea
                rows={3}
                value={declineModal.reason}
                onChange={(e) => setDeclineModal({ ...declineModal, reason: e.target.value })}
                placeholder="Contoh: Bukan mahasiswa aktif / data identitas tidak valid..."
                className="w-full p-3 border border-border-subtle/80 rounded-[10px] text-[13px] text-dark outline-none focus:border-navy transition resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeclineModal({ open: false, user: null, reason: '', loading: false })}
                disabled={declineModal.loading}
                className="px-4 py-2 text-[14px] font-semibold text-muted hover:text-dark cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmDecline}
                disabled={declineModal.loading}
                className="px-5 py-2.5 bg-danger hover:bg-danger/90 text-white font-bold text-[14px] rounded-[10px] transition shadow-xs cursor-pointer disabled:opacity-75"
              >
                {declineModal.loading ? 'Memproses...' : 'Tolak Pendaftaran'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 4: Detail Informasi Akun */}
      {detailUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-[16px] max-w-[520px] w-full p-6 shadow-xl flex flex-col gap-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-border-subtle/40">
              <div className="flex items-center gap-3">
                {detailUser.avatar_url ? (
                  <img
                    src={detailUser.avatar_url}
                    alt={detailUser.full_name}
                    className="w-12 h-12 rounded-full object-cover border border-border-subtle/50"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-navy/10 text-navy font-bold flex items-center justify-center text-[16px]">
                    {detailUser.full_name
                      .split(' ')
                      .slice(0, 2)
                      .map((n) => n[0])
                      .join('')
                      .toUpperCase()}
                  </div>
                )}
                <div>
                  <h3 className="text-[18px] font-bold text-dark">{detailUser.full_name}</h3>
                  <p className="text-[13px] text-muted">{detailUser.email}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailUser(null)}
                className="text-muted hover:text-dark p-1 rounded-md cursor-pointer"
              >
                <Icon name="x" size={20} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-[13px]">
              <div className="p-3 bg-surface rounded-[10px]">
                <span className="text-muted block text-[11px] font-semibold uppercase">NIM / NIP</span>
                <span className="font-bold text-dark">{detailUser.nim || '-'}</span>
              </div>
              <div className="p-3 bg-surface rounded-[10px]">
                <span className="text-muted block text-[11px] font-semibold uppercase">Jurusan / Prodi</span>
                <span className="font-bold text-dark">{detailUser.jurusan || '-'}</span>
              </div>
              <div className="p-3 bg-surface rounded-[10px]">
                <span className="text-muted block text-[11px] font-semibold uppercase">Role</span>
                <span className="font-bold text-dark">{ROLE_LABEL[detailUser.role] || detailUser.role}</span>
              </div>
              <div className="p-3 bg-surface rounded-[10px]">
                <span className="text-muted block text-[11px] font-semibold uppercase">Sumber Akun</span>
                <span className="font-bold text-dark capitalize">{detailUser.auth_provider}</span>
              </div>
              <div className="p-3 bg-surface rounded-[10px]">
                <span className="text-muted block text-[11px] font-semibold uppercase">Status Persetujuan</span>
                <span className="font-bold text-dark capitalize">{detailUser.registration_status}</span>
              </div>
              <div className="p-3 bg-surface rounded-[10px]">
                <span className="text-muted block text-[11px] font-semibold uppercase">Status Keaktifan</span>
                <span className={`font-bold ${detailUser.is_frozen ? 'text-sky-800' : 'text-dark'}`}>
                  {detailUser.is_frozen ? 'Dibekukan' : detailUser.is_active ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>
            </div>

            {detailUser.is_frozen && (
              <div className="p-3.5 rounded-[10px] border border-sky-200 bg-sky-50 text-[13px] text-sky-900 space-y-1.5">
                <div className="flex items-center gap-2 font-bold">
                  <Icon name="clock" size={15} />
                  Akun dibekukan sementara
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-sky-800/80">Berakhir:</span>
                  <span className="font-semibold">{formatDate(detailUser.frozen_until)}</span>
                </div>
                {detailUser.frozen_by_name && (
                  <div className="flex justify-between gap-3">
                    <span className="text-sky-800/80">Dibekukan oleh:</span>
                    <span className="font-semibold">{detailUser.frozen_by_name}</span>
                  </div>
                )}
                {detailUser.frozen_reason && (
                  <div className="pt-1.5 border-t border-sky-200">
                    <span className="text-sky-800/80 block mb-0.5">Alasan:</span>
                    <p className="font-medium">{detailUser.frozen_reason}</p>
                  </div>
                )}
              </div>
            )}

            {canManage(detailUser) && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => openRoleModal(detailUser)}
                  className="flex-1 min-w-[140px] h-[38px] inline-flex items-center justify-center gap-2 rounded-[10px] border border-border-subtle/80 text-[13px] font-semibold text-dark hover:bg-surface transition cursor-pointer"
                >
                  <Icon name="edit" size={15} />
                  Ubah Role
                </button>
                {detailUser.is_frozen ? (
                  <>
                    <button
                      type="button"
                      onClick={() => openFreezeModal(detailUser)}
                      className="flex-1 min-w-[140px] h-[38px] inline-flex items-center justify-center gap-2 rounded-[10px] border border-sky-200 bg-sky-50 text-[13px] font-semibold text-sky-800 hover:bg-sky-100 transition cursor-pointer"
                    >
                      <Icon name="calendar" size={15} />
                      Ubah Masa Beku
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUnfreeze(detailUser)}
                      disabled={unfreezingId === detailUser.user_id}
                      className="flex-1 min-w-[140px] h-[38px] inline-flex items-center justify-center gap-2 rounded-[10px] bg-[#14532D] hover:bg-[#166534] text-[13px] font-bold text-white transition cursor-pointer disabled:opacity-75"
                    >
                      <Icon name="refresh" size={15} className={unfreezingId === detailUser.user_id ? 'animate-spin' : ''} />
                      {unfreezingId === detailUser.user_id ? 'Memproses...' : 'Cabut Pembekuan'}
                    </button>
                  </>
                ) : (
                  detailUser.is_active && (
                    <button
                      type="button"
                      onClick={() => openFreezeModal(detailUser)}
                      className="flex-1 min-w-[140px] h-[38px] inline-flex items-center justify-center gap-2 rounded-[10px] border border-sky-200 bg-sky-50 text-[13px] font-semibold text-sky-800 hover:bg-sky-100 transition cursor-pointer"
                    >
                      <Icon name="clock" size={15} />
                      Bekukan Sementara
                    </button>
                  )
                )}
              </div>
            )}

            <div className="space-y-2 text-[13px] p-3.5 bg-surface/70 rounded-[10px] border border-border-subtle/40">
              <div className="flex justify-between">
                <span className="text-muted">Tanggal Pendaftaran:</span>
                <span className="font-medium text-dark">{formatDate(detailUser.created_at)}</span>
              </div>
              {detailUser.approved_at && (
                <div className="flex justify-between">
                  <span className="text-muted">Disetujui Pada:</span>
                  <span className="font-medium text-dark">{formatDate(detailUser.approved_at)}</span>
                </div>
              )}
              {detailUser.approved_by_name && (
                <div className="flex justify-between">
                  <span className="text-muted">Disetujui Oleh:</span>
                  <span className="font-medium text-dark">{detailUser.approved_by_name}</span>
                </div>
              )}
              {detailUser.rejected_at && (
                <div className="flex justify-between">
                  <span className="text-muted">Ditolak Pada:</span>
                  <span className="font-medium text-danger">{formatDate(detailUser.rejected_at)}</span>
                </div>
              )}
              {detailUser.rejected_by_name && (
                <div className="flex justify-between">
                  <span className="text-muted">Ditolak Oleh:</span>
                  <span className="font-medium text-dark">{detailUser.rejected_by_name}</span>
                </div>
              )}
              {detailUser.rejection_reason && (
                <div className="pt-2 border-t border-border-subtle/30">
                  <span className="text-muted block mb-1">Alasan Penolakan:</span>
                  <p className="text-danger font-medium">{detailUser.rejection_reason}</p>
                </div>
              )}
              {detailUser.google_id && (
                <div className="pt-2 border-t border-border-subtle/30 flex justify-between text-[11px]">
                  <span className="text-muted">Google User ID:</span>
                  <span className="font-mono text-dark">{detailUser.google_id}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-3">
              {currentUser?.role === ROLES.TENDIK && detailUser.user_id !== currentUser?.user_id && (
                <button
                  type="button"
                  onClick={() => {
                    const u = detailUser
                    setDeleteModal({ open: true, user: u, loading: false })
                  }}
                  className="flex-1 h-[40px] border border-danger/40 bg-red-50 hover:bg-red-100 text-danger rounded-[10px] text-[14px] font-bold transition cursor-pointer inline-flex items-center justify-center gap-2"
                >
                  <Icon name="trash" size={16} />
                  <span>Hapus Akun</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setDetailUser(null)}
                className={`h-[40px] bg-navy text-white rounded-[10px] text-[14px] font-semibold hover:bg-navy/90 transition cursor-pointer ${
                  currentUser?.role === ROLES.TENDIK && detailUser.user_id !== currentUser?.user_id
                    ? 'flex-1'
                    : 'w-full'
                }`}
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
      {/* MODAL 5: Konfirmasi Hapus Akun Pengguna oleh Tendik */}
      {deleteModal.open && deleteModal.user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-[16px] max-w-[480px] w-full p-6 shadow-xl flex flex-col gap-5">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-full bg-red-100 text-danger flex items-center justify-center shrink-0">
                <Icon name="trash" size={24} />
              </div>
              <div className="flex-1">
                <h3 className="text-[18px] font-bold text-dark">Hapus Akun Pengguna?</h3>
                <p className="text-[13px] text-muted mt-0.5">
                  Tindakan ini tidak dapat dibatalkan. Pastikan akun yang akan dihapus sudah benar.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeleteModal({ open: false, user: null, loading: false })}
                disabled={deleteModal.loading}
                className="text-muted hover:text-dark p-1 rounded-md cursor-pointer disabled:opacity-50"
              >
                <Icon name="x" size={20} />
              </button>
            </div>

            {/* Identitas Akun Target */}
            <div className="p-3.5 bg-surface rounded-[10px] border border-border-subtle/50 text-[13px] space-y-2">
              <div className="flex justify-between">
                <span className="text-muted">Nama Pengguna:</span>
                <span className="font-bold text-dark">{deleteModal.user.full_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Alamat Email:</span>
                <span className="font-semibold text-dark font-mono text-[12px]">{deleteModal.user.email}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Role:</span>
                <span className="font-bold text-navy">{ROLE_LABEL[deleteModal.user.role] || deleteModal.user.role}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Status Keaktifan:</span>
                <span className={`font-semibold ${deleteModal.user.is_active ? 'text-emerald-700' : 'text-neutral-600'}`}>
                  {deleteModal.user.is_active ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>
            </div>

            {/* Peringatan & Aturan Bisnis */}
            <div className="p-3 bg-red-50/80 rounded-[10px] border border-red-200 flex items-start gap-2.5 text-[12px] text-red-900 leading-[18px]">
              <Icon name="alert-circle" size={18} className="text-danger shrink-0 mt-0.5" />
              <div>
                <strong>Peringatan Penting:</strong> Akun yang belum pernah meminjam atau beraktivitas akan dihapus permanen. Akun yang sudah memiliki riwayat peminjaman/aktivitas tidak dihapus, melainkan <strong>dinonaktifkan</strong> agar riwayat dan laporan tetap utuh (dapat diaktifkan kembali). Akun yang memiliki peminjaman aktif atau tanggungan barang tidak dapat dihapus.
              </div>
            </div>

            {/* Tombol Aksi */}
            <div className="flex items-center justify-end gap-3 pt-2 border-t border-border-subtle/40">
              <button
                type="button"
                onClick={() => setDeleteModal({ open: false, user: null, loading: false })}
                disabled={deleteModal.loading}
                className="px-4 py-2 text-[14px] font-semibold text-muted hover:text-dark cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleteModal.loading}
                className="px-5 py-2.5 bg-danger hover:bg-danger/90 text-white font-bold text-[14px] rounded-[10px] transition shadow-xs cursor-pointer disabled:opacity-75 inline-flex items-center gap-2"
              >
                {deleteModal.loading ? (
                  <>
                    <Icon name="refresh" className="animate-spin" size={16} />
                    <span>Menghapus...</span>
                  </>
                ) : (
                  <>
                    <Icon name="trash" size={16} />
                    <span>Ya, Hapus Akun</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 6: Ubah Role Akun (#47) */}
      {roleModal.open && roleModal.user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-[16px] max-w-[460px] w-full p-6 shadow-xl flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[18px] font-bold text-dark">Ubah Role Akun</h3>
                <p className="text-[13px] text-muted mt-0.5">
                  {roleModal.user.full_name} · {roleModal.user.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRoleModal({ open: false, user: null, role: '', loading: false, error: '' })}
                disabled={roleModal.loading}
                className="text-muted hover:text-dark p-1 rounded-md cursor-pointer"
                aria-label="Tutup"
              >
                <Icon name="x" size={20} />
              </button>
            </div>

            {roleModal.error && (
              <div className="rounded-[10px] border border-danger/30 bg-red-50 p-3 text-[13px] text-danger">
                {roleModal.error}
              </div>
            )}

            <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
              <div>
                <span className="text-[12px] font-semibold text-muted block mb-1">Role saat ini</span>
                <div className="h-[42px] px-3.5 flex items-center rounded-[10px] bg-surface text-[14px] font-semibold text-dark">
                  {ROLE_LABEL[roleModal.user.role] || roleModal.user.role}
                </div>
              </div>
              <span className="h-[42px] flex items-center text-muted" aria-hidden="true">→</span>
              <div>
                <label htmlFor="new-role" className="text-[12px] font-semibold text-muted block mb-1">
                  Role baru
                </label>
                <RoleSelect
                  id="new-role"
                  roles={roles}
                  value={roleModal.role}
                  exclude={roleModal.user.role}
                  onChange={(role) => setRoleModal((prev) => ({ ...prev, role }))}
                />
              </div>
            </div>

            <div className="p-3 bg-amber-50 rounded-[10px] border border-amber-200 text-[12px] text-amber-900 leading-[18px]">
              Hak akses berubah seketika, termasuk pada sesi login yang sedang berjalan. Peminjam yang masih
              memiliki pengajuan atau peminjaman berjalan tidak dapat diubah role-nya.
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setRoleModal({ open: false, user: null, role: '', loading: false, error: '' })}
                disabled={roleModal.loading}
                className="px-4 py-2 text-[14px] font-semibold text-muted hover:text-dark cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmRole}
                disabled={roleModal.loading || !roleModal.role}
                className="px-5 py-2.5 bg-navy hover:bg-navy/90 text-white font-bold text-[14px] rounded-[10px] transition shadow-xs cursor-pointer disabled:opacity-75"
              >
                {roleModal.loading ? 'Menyimpan...' : 'Simpan Role'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 7: Bekukan Akun Sementara (#48) */}
      {freezeModal.open && freezeModal.user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-[16px] max-w-[480px] w-full p-6 shadow-xl flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-full bg-sky-100 text-sky-700 flex items-center justify-center shrink-0">
                <Icon name="clock" size={24} />
              </div>
              <div className="flex-1">
                <h3 className="text-[18px] font-bold text-dark">
                  {freezeModal.user.is_frozen ? 'Ubah Masa Pembekuan' : 'Bekukan Akun Sementara'}
                </h3>
                <p className="text-[13px] text-muted mt-0.5">
                  {freezeModal.user.full_name} · {freezeModal.user.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFreezeModal({ open: false, user: null, until: '', reason: '', loading: false, error: '' })}
                disabled={freezeModal.loading}
                className="text-muted hover:text-dark p-1 rounded-md cursor-pointer"
                aria-label="Tutup"
              >
                <Icon name="x" size={20} />
              </button>
            </div>

            <p className="text-[13px] text-muted leading-[19px]">
              Selama dibekukan, pengguna tidak dapat login dan sesi yang sedang berjalan langsung terputus. Akun aktif
              kembali secara otomatis setelah tanggal berakhir, tanpa perlu diaktifkan manual.
            </p>

            {freezeModal.error && (
              <div className="rounded-[10px] border border-danger/30 bg-red-50 p-3 text-[13px] text-danger">
                {freezeModal.error}
              </div>
            )}

            <div>
              <label htmlFor="freeze-until" className="text-[13px] font-semibold text-dark block mb-1">
                Dibekukan sampai <span className="text-danger">*</span>
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {[1, 3, 7, 14, 30].map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() =>
                      setFreezeModal((prev) => ({ ...prev, until: toLocalInput(addDays(new Date(), days)) }))
                    }
                    className="px-2.5 py-1 rounded-md border border-border-subtle/80 text-[12px] font-semibold text-dark hover:bg-surface transition cursor-pointer"
                  >
                    {days} hari
                  </button>
                ))}
              </div>
              <input
                id="freeze-until"
                type="datetime-local"
                value={freezeModal.until}
                min={toLocalInput(new Date())}
                onChange={(e) => setFreezeModal((prev) => ({ ...prev, until: e.target.value }))}
                className="w-full h-[42px] px-3.5 border border-border-subtle/80 rounded-[10px] text-[14px] text-dark outline-none focus:border-navy focus:ring-1 focus:ring-navy transition"
              />
              <p className="text-[12px] text-muted mt-1">Maksimal 365 hari. Untuk penonaktifan permanen, gunakan status Nonaktif.</p>
            </div>

            <div>
              <label htmlFor="freeze-reason" className="text-[13px] font-semibold text-dark block mb-1">
                Alasan <span className="text-danger">*</span>
              </label>
              <textarea
                id="freeze-reason"
                rows={3}
                value={freezeModal.reason}
                onChange={(e) => setFreezeModal((prev) => ({ ...prev, reason: e.target.value }))}
                placeholder="Contoh: Terlambat mengembalikan barang berulang kali"
                className="w-full p-3 border border-border-subtle/80 rounded-[10px] text-[13px] text-dark outline-none focus:border-navy transition resize-none"
              />
              <p className="text-[12px] text-muted mt-1">Alasan ditampilkan kepada pengguna saat mencoba login.</p>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2 border-t border-border-subtle/40">
              <button
                type="button"
                onClick={() => setFreezeModal({ open: false, user: null, until: '', reason: '', loading: false, error: '' })}
                disabled={freezeModal.loading}
                className="px-4 py-2 text-[14px] font-semibold text-muted hover:text-dark cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmFreeze}
                disabled={freezeModal.loading}
                className="px-5 py-2.5 bg-sky-700 hover:bg-sky-800 text-white font-bold text-[14px] rounded-[10px] transition shadow-xs cursor-pointer disabled:opacity-75"
              >
                {freezeModal.loading
                  ? 'Menyimpan...'
                  : freezeModal.user.is_frozen
                  ? 'Simpan Perubahan'
                  : 'Bekukan Akun'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function RoleSelect({ id, roles, value, onChange, exclude }) {
  const names = roles.length > 0 ? roles.map((r) => r.role_name) : Object.values(ROLES)
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full h-[42px] px-3.5 border border-border-subtle/80 rounded-[10px] text-[14px] text-dark outline-none focus:border-navy focus:ring-1 focus:ring-navy transition cursor-pointer bg-white"
    >
      {names
        .filter((name) => name !== exclude)
        .map((name) => (
          <option key={name} value={name}>
            {ROLE_LABEL[name] || name}
          </option>
        ))}
    </select>
  )
}

function addDays(date, days) {
  const d = new Date(date)
  d.setDate(d.getDate() + days)
  return d
}

// Format Date ke nilai input datetime-local (waktu lokal browser)
function toLocalInput(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function GoogleSmallIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.27 21.43 7.35 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.25C.45 8.18 0 9.98 0 12s.45 3.82 1.25 5.42l4.03-3.15z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.35 0 3.27 2.57 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
      />
    </svg>
  )
}
