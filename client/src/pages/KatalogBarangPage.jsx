import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/authContext'
import Icon from '../components/Icon'
import { api } from '../lib/api'

// Harus sama dengan server/src/constants/loanRules.js
const MAX_DURATION_DAYS = 7
const MAX_ADVANCE_DAYS = 30

// "YYYY-MM-DD" hari ini dalam WIB
function todayWib() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

// Rentang dari server [mulai, selesai) -> "20 – 21 Nov 2026"
function formatRentang(start, end) {
  const fmt = (d) =>
    new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Jakarta',
    }).format(d)
  const s = new Date(start)
  const last = new Date(new Date(end).getTime() - 1)
  return fmt(s) === fmt(last) ? fmt(s) : `${fmt(s)} – ${fmt(last)}`
}

// Pemetaan badge status operasional inventaris
const STATUS_CONFIG = {
  available: {
    label: 'Tersedia',
    badgeClass: 'bg-[#EBF7EE] text-[#1E7E34] border-[#D4EDDA]',
    isAvailable: true,
  },
  borrowed: {
    label: 'Sedang dipinjam',
    badgeClass: 'bg-[#FFF6E5] text-[#B76E00] border-[#FFE8B8]',
    isAvailable: false,
  },
  maintenance: {
    label: 'Perbaikan',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    isAvailable: false,
  },
  unavailable: {
    label: 'Tidak tersedia',
    badgeClass: 'bg-neutral-100 text-neutral-500 border-neutral-200',
    isAvailable: false,
  },
}

export default function KatalogBarangPage() {
  const { user } = useAuth()

  // State Data Aktual Database
  const [catalog, setCatalog] = useState({ items: [], version: -1, error: '' })
  const [refreshKey, setRefreshKey] = useState(0)
  const { items } = catalog
  const loading = catalog.version !== refreshKey
  const fetchError = loading ? '' : catalog.error

  // State Filter & Pencarian
  const [search, setSearch] = useState('')
  const [activeFilter, setActiveFilter] = useState('all') // 'all' | 'available' | 'borrowed' | 'maintenance'
  const [activeCategory, setActiveCategory] = useState('all') // 'all' | nama kategori
  const [cart, setCart] = useState([])
  const [purpose, setPurpose] = useState('')
  const cartCardRef = useRef(null)
  const [cartMaxHeight, setCartMaxHeight] = useState(null)

  // Tinggi keranjang mengikuti ruang layar yang tersisa supaya tombol kirim selalu terlihat
  useEffect(() => {
    const el = cartCardRef.current
    if (!el) return undefined
    const GAP = 24
    const desktop = window.matchMedia('(min-width: 1024px)')
    let frame = 0
    const update = () => {
      frame = 0
      if (!desktop.matches) {
        setCartMaxHeight(null)
        return
      }
      const top = Math.max(el.getBoundingClientRect().top, GAP)
      setCartMaxHeight(Math.max(Math.round(window.innerHeight - top - GAP), 320))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, { capture: true, passive: true })
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, { capture: true })
    }
  }, [])
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [submittedCart, setSubmittedCart] = useState(null)

  // State Cek Ketersediaan & Bentrok Jadwal
  const [availabilityVersion, setAvailabilityVersion] = useState(0)

  // Status periode reward: peminjaman hanya dibuka saat ada periode aktif dari Kadep
  const [periodStatus, setPeriodStatus] = useState(null) // null = belum dimuat
  const [periodVersion, setPeriodVersion] = useState(0)
  const loansOpen = periodStatus?.loans_open !== false

  useEffect(() => {
    let cancelled = false
    api('/loans/active-period')
      .then((res) => {
        if (!cancelled) setPeriodStatus(res.data)
      })
      .catch(() => {
        // Gagal memuat status: biarkan server yang menolak saat pengajuan dikirim
        if (!cancelled) setPeriodStatus(null)
      })
    return () => {
      cancelled = true
    }
  }, [periodVersion, refreshKey])

  // 1. Ambil data inventaris aktual langsung dari API backend / database PostgreSQL
  useEffect(() => {
    let cancelled = false

    api('/inventory/items')
      .then((res) => {
        if (cancelled) return
        const fetched = res.data || []
        const mapped = fetched.map((item) => ({
          ...item,
          item_condition_label:
            item.item_condition === 'good'
              ? 'Kondisi baik'
              : item.item_condition === 'minor_damage'
              ? 'Rusak ringan'
              : 'Rusak berat',
        }))
        setCatalog({ items: mapped, version: refreshKey, error: '' })
      })
      .catch((err) => {
        if (!cancelled) {
          setCatalog((current) => ({
            ...current,
            version: refreshKey,
            error: err.message || 'Gagal memuat katalog barang dari server',
          }))
        }
      })

    return () => {
      cancelled = true
    }
  }, [refreshKey])

  const cartItemIds = new Set(cart.map((item) => item.item_id))

  function addToCart(item) {
    setFormError('')
    setCart((current) => {
      if (current.some((entry) => entry.item_id === item.item_id)) return current
      const { item_id, item_name, category_name } = item
      return [...current, { item_id, item_name, category_name, borrow_date: '', duration_days: 1 }]
    })
  }

  function updateCartItem(itemId, changes) {
    setFormError('')
    setCart((current) => current.map((item) => item.item_id === itemId ? { ...item, ...changes } : item))
  }

  function removeFromCart(itemId) {
    setFormError('')
    setCart((current) => current.filter((item) => item.item_id !== itemId))
  }

  // Daftar kategori unik (beserta jumlah barang) dari data inventaris
  const categories = useMemo(() => {
    const map = new Map()
    for (const it of items) {
      const name = it.category_name || 'Tanpa kategori'
      map.set(name, (map.get(name) || 0) + 1)
    }
    return [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name, 'id'))
  }, [items])

  // Barang dalam kategori terpilih (dasar untuk hitungan status & filter)
  const categoryItems = useMemo(() => {
    if (activeCategory === 'all') return items
    return items.filter((it) => (it.category_name || 'Tanpa kategori') === activeCategory)
  }, [items, activeCategory])

  // Hitung jumlah item per status operasional dalam kategori terpilih
  const counts = useMemo(() => {
    return {
      all: categoryItems.length,
      available: categoryItems.filter((it) => it.availability_status === 'available').length,
      borrowed: categoryItems.filter((it) => it.availability_status === 'borrowed').length,
      maintenance: categoryItems.filter((it) => it.availability_status === 'maintenance').length,
    }
  }, [categoryItems])

  // Filter daftar item berdasarkan kategori, kata kunci pencarian, dan status pill
  const filteredItems = useMemo(() => {
    return categoryItems.filter((item) => {
      const matchSearch =
        search.trim() === '' ||
        item.item_name.toLowerCase().includes(search.toLowerCase()) ||
        item.category_name?.toLowerCase().includes(search.toLowerCase())

      const matchFilter =
        activeFilter === 'all'
          ? true
          : item.availability_status === activeFilter

      return matchSearch && matchFilter
    })
  }, [categoryItems, search, activeFilter])

  // 3. Handle pengiriman formulir pengajuan peminjaman ke backend
  const handleSubmitLoan = async (e) => {
    e.preventDefault()
    setFormError('')

    if (!user) {
      setFormError('Anda harus login terlebih dahulu untuk mengajukan peminjaman.')
      return
    }

    if (!cart.length || submitting) {
      return
    }

    if (!purpose.trim()) {
      setFormError('Keperluan peminjaman wajib diisi.')
      return
    }

    setSubmitting(true)

    try {
      // Kirim pengajuan ke endpoint resmi backend POST /api/loans/request
      const res = await api('/loans/request', {
        method: 'POST',
        body: {
          purpose: purpose.trim(),
          items: cart.map(({ item_id, borrow_date, duration_days }) => ({ item_id, borrow_date, duration_days })),
        },
      })

      setSubmittedCart({ ...res.data, message: res.message })
      setCart([])
      setPurpose('')
      setRefreshKey((k) => k + 1)
    } catch (err) {
      const missingItem = err.status === 404 && cart.find((item) => item.item_id === err.data?.item_id)
      setFormError(missingItem ? `${missingItem.item_name}: ${err.message}` : err.message || 'Gagal mengajukan peminjaman.')
      setAvailabilityVersion((v) => v + 1)
      setPeriodVersion((v) => v + 1)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header Halaman: Judul, Subjudul & Pencarian */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-[26px] font-extrabold tracking-[-0.01em] text-[#14231F] sm:text-[30px] sm:leading-[38px]">
            Katalog barang
          </h1>
          <p className="mt-1 text-[13.5px] text-[#4A5B56]">
            Tambahkan barang ke keranjang, lalu tentukan jadwal masing-masing barang.
          </p>
          <a href="#keranjang" className="mt-2 inline-block text-[13px] font-semibold text-[#1E3F70] underline lg:hidden">
            Lihat keranjang ({cart.length})
          </a>
        </div>

        {/* Input Cari Nama Barang */}
        <div className="w-full sm:w-[260px] lg:w-[280px]">
          <label htmlFor="search-input" className="mb-1.5 block text-[13px] font-medium text-[#14231F]">
            Cari nama barang
          </label>
          <div className="relative">
            <input
              id="search-input"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Contoh: proyektor"
              className="w-full rounded-[10px] border border-neutral-300 bg-white px-3.5 py-2 text-[13.5px] text-[#14231F] placeholder:text-neutral-400 focus:border-[#1E3F70] focus:outline-none focus:ring-2 focus:ring-[#1E3F70]/15"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600"
                aria-label="Bersihkan pencarian"
              >
                <Icon name="x" size={14} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Filter Status Pills Berdasarkan Data Aktual Database */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveFilter('all')}
          className={`rounded-full px-4 py-1.5 text-[13px] font-medium transition ${
            activeFilter === 'all'
              ? 'bg-[#1E3F70] text-white shadow-sm'
              : 'border border-neutral-300 bg-white text-[#14231F] hover:bg-neutral-50'
          }`}
        >
          Semua · {counts.all}
        </button>

        <button
          type="button"
          onClick={() => setActiveFilter('available')}
          className={`rounded-full px-4 py-1.5 text-[13px] font-medium transition ${
            activeFilter === 'available'
              ? 'bg-[#1E3F70] text-white shadow-sm'
              : 'border border-neutral-300 bg-white text-[#14231F] hover:bg-neutral-50'
          }`}
        >
          Tersedia · {counts.available}
        </button>

        <button
          type="button"
          onClick={() => setActiveFilter('borrowed')}
          className={`rounded-full px-4 py-1.5 text-[13px] font-medium transition ${
            activeFilter === 'borrowed'
              ? 'bg-[#1E3F70] text-white shadow-sm'
              : 'border border-neutral-300 bg-white text-[#14231F] hover:bg-neutral-50'
          }`}
        >
          Sedang dipinjam · {counts.borrowed}
        </button>

        {counts.maintenance > 0 && (
          <button
            type="button"
            onClick={() => setActiveFilter('maintenance')}
            className={`rounded-full px-4 py-1.5 text-[13px] font-medium transition ${
              activeFilter === 'maintenance'
                ? 'bg-[#1E3F70] text-white shadow-sm'
                : 'border border-neutral-300 bg-white text-[#14231F] hover:bg-neutral-50'
            }`}
          >
            Perbaikan · {counts.maintenance}
          </button>
        )}

        {/* Filter Kategori */}
        <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
          <label htmlFor="category-filter" className="shrink-0 text-[13px] font-medium text-[#14231F]">
            Kategori
          </label>
          <select
            id="category-filter"
            value={activeCategory}
            onChange={(e) => setActiveCategory(e.target.value)}
            className="w-full min-w-0 rounded-[10px] border border-neutral-300 bg-white px-3 py-1.5 text-[13px] text-[#14231F] focus:border-[#1E3F70] focus:outline-none focus:ring-2 focus:ring-[#1E3F70]/15 sm:w-[240px]"
          >
            <option value="all">Semua kategori · {items.length}</option>
            {categories.map((cat) => (
              <option key={cat.name} value={cat.name}>
                {cat.name} · {cat.count}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Peminjaman belum dibuka: tidak ada periode reward aktif */}
      {!loansOpen && (
        <div role="status" className="flex items-start gap-3 rounded-[12px] border border-[#FFE8B8] bg-[#FFF6E5] p-4 text-[#855302]">
          <Icon name="clock" size={20} className="mt-0.5 shrink-0" />
          <div>
            <p className="text-[14px] font-bold">Peminjaman belum dibuka</p>
            <p className="mt-0.5 text-[13px] leading-relaxed">
              Belum ada periode poin &amp; reward yang aktif. Anda tetap dapat melihat katalog, tetapi pengajuan
              peminjaman baru bisa dilakukan setelah Ketua Departemen membuat periode.
            </p>
          </div>
        </div>
      )}

      {/* Notifikasi Error Fetch */}
      {fetchError && (
        <div className="rounded-[10px] border border-red-200 bg-red-50 p-4 text-[13px] text-red-700">
          {fetchError}
        </div>
      )}

      {/* Konten Utama: 2 Kolom (Katalog Grid di Kiri + Form Pengajuan di Kanan) */}
      <div className="flex flex-col items-start gap-6 lg:flex-row">
        {/* Kolom Kiri: Grid Kartu Barang */}
        <div className="min-w-0 flex-1 w-full">
          {loading ? (
            <div className="flex items-center justify-center gap-2 rounded-[14px] border border-neutral-200 bg-white py-20 text-[13.5px] text-[#4A5B56] shadow-sm">
              <Icon name="refresh" size={18} className="animate-spin text-[#1E3F70]" />
              Memuat data barang dari database...
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="rounded-[14px] border border-dashed border-neutral-300 bg-white px-6 py-16 text-center">
              <Icon name="search" size={32} className="mx-auto text-neutral-400" />
              <p className="mt-3 text-[15px] font-bold text-[#14231F]">Barang tidak ditemukan</p>
              <p className="mt-1 text-[13px] text-[#4A5B56]">
                Tidak ada barang yang cocok dengan kata kunci atau filter yang dipilih.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearch('')
                  setActiveFilter('all')
                  setActiveCategory('all')
                }}
                className="mt-4 inline-flex items-center gap-2 rounded-[8px] bg-[#1E3F70] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#163056]"
              >
                Reset pencarian & filter
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {filteredItems.map((item) => {
                const statusInfo = STATUS_CONFIG[item.availability_status] || STATUS_CONFIG.available
                const inCart = cartItemIds.has(item.item_id)
                const isAvailable = statusInfo.isAvailable

                return (
                  <div
                    key={item.item_id}
                    className={`flex flex-col justify-between rounded-[14px] bg-white p-4 transition ${
                      inCart
                        ? 'border border-[#1E3F70] shadow-sm'
                        : 'border border-neutral-200/90 hover:border-neutral-300'
                    }`}
                  >
                    <div>
                      {/* Foto Barang */}
                      {item.image_url ? (
                        <div className="mb-3.5 h-32 w-full overflow-hidden rounded-[10px] bg-neutral-100 border border-neutral-200/60 flex items-center justify-center">
                          <img
                            src={item.image_url}
                            alt={item.item_name}
                            className="h-full w-full object-cover"
                            onError={(e) => {
                              e.currentTarget.onerror = null
                              e.currentTarget.style.display = 'none'
                              if (e.currentTarget.parentElement) {
                                e.currentTarget.parentElement.innerHTML =
                                  '<div class="flex h-32 w-full select-none items-center justify-center rounded-[10px] bg-[#E5EAE8]/70 text-[13px] font-medium text-neutral-400">Foto barang</div>'
                              }
                            }}
                          />
                        </div>
                      ) : (
                        <div className="mb-3.5 flex h-32 w-full select-none items-center justify-center rounded-[10px] bg-[#E5EAE8]/70 text-[13px] font-medium text-neutral-400">
                          Foto barang
                        </div>
                      )}

                      {/* Nama Barang */}
                      <h3 className="line-clamp-1 text-[15px] font-bold text-[#14231F]">
                        {item.item_name}
                      </h3>

                      {/* Kategori dan Kondisi */}
                      <p className="mt-0.5 text-[12px] text-[#4A5B56]">
                        {item.category_name} · {item.item_condition_label || 'Kondisi baik'}
                      </p>

                      {/* Baris Status Ketersediaan & Stok */}
                      <div className="mt-2.5 mb-3.5 flex items-center justify-between">
                        <span
                          className={`inline-block rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusInfo.badgeClass}`}
                        >
                          {statusInfo.label}
                        </span>
                        <span className="text-[11.5px] text-[#4A5B56]">
                          Stok: <strong className={isAvailable ? 'text-[#1E7E34]' : 'text-neutral-500'}>
                            {isAvailable ? '1 unit' : '0 unit'}
                          </strong>
                        </span>
                      </div>
                    </div>

                    {/* Tombol Aksi per Kartu */}
                    <div>
                      <button
                        type="button"
                        disabled={submitting || inCart || !isAvailable || !loansOpen}
                        onClick={() => addToCart(item)}
                        className="w-full rounded-[8px] bg-[#1E3F70] py-2 text-center text-[13px] font-semibold text-white hover:bg-[#163056] disabled:bg-[#EEF2F0] disabled:text-[#4A5B56]"
                      >
                        {inCart
                          ? 'Di keranjang'
                          : !loansOpen
                          ? 'Peminjaman belum dibuka'
                          : isAvailable
                          ? 'Tambah ke keranjang'
                          : 'Belum tersedia'}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>


        <section id="keranjang" className="w-full shrink-0 scroll-mt-6 lg:sticky lg:top-6 lg:w-[360px] xl:w-[390px]">
          <div
            ref={cartCardRef}
            style={cartMaxHeight ? { maxHeight: cartMaxHeight } : undefined}
            className="flex flex-col rounded-[16px] border border-neutral-200/90 bg-white p-5 shadow-sm sm:p-6 lg:max-h-[calc(100dvh-3rem)]"
          >
            <div className="flex shrink-0 items-center justify-between gap-2">
              <h2 className="text-[20px] font-bold leading-tight text-[#14231F]">Keranjang peminjaman</h2>
              <span className="shrink-0 text-[12px] font-semibold text-[#4A5B56]" aria-live="polite">
                {cart.length} barang
              </span>
            </div>

            {cart.length === 0 ? (
              <p className="mt-3 rounded-[10px] bg-[#F6F7F5] p-3 text-[13px] text-[#4A5B56]">
                {loansOpen ? 'Belum ada barang di keranjang.' : 'Keranjang dapat digunakan setelah periode peminjaman dibuka.'}
              </p>
            ) : (
              <form onSubmit={handleSubmitLoan} className="mt-4 flex min-h-0 flex-1 flex-col gap-4">
                <div className="-mx-1 min-h-0 flex-1 px-1 pb-1 lg:overflow-y-auto lg:overscroll-contain">
                <fieldset disabled={submitting} className="flex min-w-0 flex-col gap-3">
                  {cart.map((item) => (
                    <CartItem
                      key={item.item_id}
                      item={item}
                      availabilityVersion={availabilityVersion}
                      onChange={(changes) => updateCartItem(item.item_id, changes)}
                      onRemove={() => removeFromCart(item.item_id)}
                    />
                  ))}

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-[13px]">
                      <label htmlFor="loan-purpose" className="font-medium text-[#14231F]">Keperluan peminjaman</label>
                      <span className="text-[11px] text-[#4A5B56]">{purpose.length}/500</span>
                    </div>
                    <textarea
                      id="loan-purpose"
                      rows={3}
                      required
                      maxLength={500}
                      value={purpose}
                      onChange={(e) => {
                        setPurpose(e.target.value)
                        setFormError('')
                      }}
                      placeholder="Jelaskan kegiatan yang memerlukan barang-barang ini"
                      className="w-full resize-none rounded-[10px] border border-neutral-300 p-3 text-[13px] text-[#14231F] placeholder:text-neutral-400 focus:border-[#1E3F70] focus:outline-none focus:ring-2 focus:ring-[#1E3F70]/15"
                    />
                  </div>
                </fieldset>
                </div>

                <p className="shrink-0 text-[12px] leading-relaxed text-[#4A5B56]">
                  Pengajuan akhir pekan ditinjau pada hari kerja berikutnya. Persetujuan dilakukan untuk setiap barang.
                </p>
                {formError && (
                  <p role="alert" className="shrink-0 rounded-[8px] bg-red-50 p-2.5 text-[12.5px] text-red-700">
                    {formError}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={submitting || !loansOpen}
                  className="w-full shrink-0 rounded-[10px] bg-[#14532D] py-2.5 text-[14px] font-semibold text-white hover:bg-[#0f3f22] disabled:cursor-not-allowed disabled:bg-neutral-300"
                >
                  {submitting ? 'Mengirim?' : 'Kirim pengajuan keranjang'}
                </button>
              </form>
            )}
          </div>
        </section>
      </div>

      {submittedCart && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="cart-submitted-title" className="flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col rounded-[16px] bg-white p-6 shadow-xl">
            <div className="mx-auto mb-4 flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
              <Icon name="check" size={24} />
            </div>

            <h3 id="cart-submitted-title" className="text-center text-[18px] font-bold text-[#14231F]">
              Keranjang #{submittedCart.cart_id} terkirim
            </h3>
            <p className="mt-2 text-center text-[13.5px] text-[#4A5B56]">{submittedCart.message}</p>
            <ul className="my-4 divide-y divide-neutral-200 overflow-y-auto rounded-[10px] bg-[#F6F7F5] px-3 text-[12.5px] text-[#14231F]">
              {submittedCart.items.map((item) => (
                <li key={item.request_id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                  <span className="font-semibold">{item.item_name}</span>
                  <span>{formatRentang(item.planned_start_at, item.planned_end_at)}</span>
                  {item.pending_overlaps > 0 && (
                    <p className="w-full text-[#855302]">Ada {item.pending_overlaps} pengajuan lain untuk jadwal yang beririsan.</p>
                  )}
                </li>
              ))}
            </ul>

            <div className="flex flex-col gap-2">
              <Link
                to={`/peminjam/status?cart_id=${submittedCart.cart_id}`}
                className="w-full rounded-[10px] bg-[#1E3F70] py-2.5 text-center text-[13.5px] font-medium text-white hover:bg-[#163056]"
              >
                Lihat Status &amp; Notifikasi
              </Link>
              <button
                type="button"
                onClick={() => setSubmittedCart(null)}
                className="w-full rounded-[10px] border border-neutral-300 py-2.5 text-center text-[13.5px] font-medium text-[#14231F] hover:bg-neutral-50"
              >
                Tutup &amp; Ajukan Lainnya
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function CartItem({ item, availabilityVersion, onChange, onRemove }) {
  const { item_id, item_name, category_name, borrow_date, duration_days } = item
  const [checked, setChecked] = useState(null)
  const today = todayWib()
  const latest = addDays(today, MAX_ADVANCE_DAYS)
  const query = borrow_date && new URLSearchParams({ item_id, borrow_date, duration_days }).toString()

  useEffect(() => {
    if (!query) return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const res = await api(`/loans/availability?${query}`)
        if (!cancelled) setChecked({ query, availabilityVersion, result: res.data })
      } catch (err) {
        if (!cancelled) setChecked({ query, availabilityVersion, error: err.message })
      }
    }, 250)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, availabilityVersion])

  const currentCheck = checked?.query === query && checked.availabilityVersion === availabilityVersion ? checked : null
  const fieldClass = 'w-full min-w-0 rounded-[8px] border border-neutral-300 bg-white px-2 py-2 text-[13px] text-[#14231F] focus:border-[#1E3F70] focus:outline-none focus:ring-2 focus:ring-[#1E3F70]/15'

  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-neutral-200 p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[14px] font-bold text-[#14231F]">{item_name}</h3>
          <p className="text-[12px] text-[#4A5B56]">{category_name}</p>
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Hapus ${item_name} dari keranjang`}
          className="shrink-0 rounded px-1 py-0.5 text-[12px] font-semibold text-red-700 hover:bg-red-50"
        >
          Hapus
        </button>
      </div>

      <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-2">
        <label className="text-[12px] font-medium text-[#14231F]">
          Tanggal pinjam
          <input
            type="date"
            required
            min={today}
            max={latest}
            value={borrow_date}
            onChange={(e) => onChange({ borrow_date: e.target.value })}
            aria-label={`Tanggal pinjam ${item_name}`}
            className={fieldClass}
          />
        </label>
        <label className="text-[12px] font-medium text-[#14231F]">
          Durasi
          <select
            value={duration_days}
            onChange={(e) => onChange({ duration_days: Number(e.target.value) })}
            aria-label={`Durasi ${item_name}`}
            className={fieldClass}
          >
            {Array.from({ length: MAX_DURATION_DAYS }, (_, i) => i + 1).map((days) => (
              <option key={days} value={days}>{days} hari</option>
            ))}
          </select>
        </label>
      </div>

      <AvailabilityStatus
        enabled={Boolean(query)}
        loading={!currentCheck}
        result={currentCheck?.result}
        error={currentCheck?.error}
      />
    </div>
  )
}

function AvailabilityStatus({ enabled, loading, result, error }) {
  if (!enabled) return null

  const box = 'rounded-[10px] p-3 text-[12.5px] leading-relaxed'

  if (loading) {
    return <div className={`${box} bg-[#F6F7F5] text-[#4A5B56]`}>Mengecek ketersediaan jadwal…</div>
  }

  if (error) {
    return <div className={`${box} bg-red-50 text-red-700`}>{error}</div>
  }

  if (!result) return null

  if (!result.available) {
    return (
      <div className={`${box} bg-red-50 text-red-700`} role="alert">
        <p className="font-semibold">{result.reason}</p>
        {result.conflicts?.length > 0 && (
          <ul className="mt-1 list-disc pl-4">
            {result.conflicts.map((c) => (
              <li key={`${c.start}-${c.end}`}>
                {formatRentang(c.start, c.end)}
                {c.status === 'pending' ? ' (pengajuan Anda)' : ' (sudah disetujui)'}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1">Silakan pilih tanggal atau durasi lain.</p>
      </div>
    )
  }

  if (result.pending_overlaps > 0) {
    return (
      <div className={`${box} bg-[#FEF6E6] text-[#855302]`}>
        Jadwal masih bisa diajukan, tetapi ada {result.pending_overlaps} pengajuan lain yang menunggu persetujuan di
        tanggal yang beririsan. Ketua Departemen akan memilih salah satu.
      </div>
    )
  }

  return (
    <div className={`${box} bg-[#EBF7EE] text-[#1E7E34]`}>
      Barang tersedia untuk {formatRentang(result.period.start, result.period.end)}.
    </div>
  )
}
