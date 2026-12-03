import { useMemo, useState } from 'react'
import Icon from './Icon'
import { api, apiDownload } from '../lib/api'

const CONDITION_LABEL = { good: 'Baik', minor_damage: 'Rusak Ringan', major_damage: 'Rusak Berat' }
const STATUS_LABEL = {
  available: 'Tersedia',
  borrowed: 'Sedang Dipinjam',
  maintenance: 'Perbaikan',
  unavailable: 'Tidak Tersedia',
}
const ROW_STATUS = {
  ready: { label: 'Siap', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  imported: { label: 'Diimpor', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  skipped: { label: 'Dilewati', className: 'bg-neutral-100 text-neutral-600 border-neutral-200' },
  error: { label: 'Error', className: 'bg-red-50 text-red-700 border-red-200' },
}

/**
 * Dialog impor data inventaris dari Excel:
 * 1) pilih file + kategori default  2) periksa (pratinjau)  3) simpan.
 */
export default function ImporInventarisModal({ categories = [], onClose, onImported }) {
  const [file, setFile] = useState(null)
  const [defaultCategoryId, setDefaultCategoryId] = useState('')
  const [skipExisting, setSkipExisting] = useState(true)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(null)
  const [rowFilter, setRowFilter] = useState('all')

  const resetPreview = () => {
    setPreview(null)
    setRowFilter('all')
    setError('')
  }

  const buildForm = (dryRun) => {
    const form = new FormData()
    form.append('file', file)
    if (defaultCategoryId) form.append('default_category_id', defaultCategoryId)
    form.append('skip_existing', String(skipExisting))
    form.append('dry_run', String(dryRun))
    return form
  }

  const handleCheck = async () => {
    if (!file) {
      setError('Pilih file Excel (.xlsx) terlebih dahulu.')
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await api('/inventory/import', { method: 'POST', body: buildForm(true) })
      setPreview(res.data)
      setRowFilter(res.data.summary.errors > 0 ? 'error' : 'all')
    } catch (err) {
      setError(err.message || 'Gagal memeriksa file')
    } finally {
      setLoading(false)
    }
  }

  const handleImport = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await api('/inventory/import', { method: 'POST', body: buildForm(false) })
      onImported?.(res.data, res.message)
    } catch (err) {
      setError(err.message || 'Gagal mengimpor data')
    } finally {
      setLoading(false)
    }
  }

  const handleTemplate = async () => {
    try {
      await apiDownload('/inventory/import/template', 'template-impor-inventaris.xlsx')
    } catch (err) {
      setError(err.message || 'Gagal mengunduh template')
    }
  }

  const visibleRows = useMemo(() => {
    if (!preview) return []
    return rowFilter === 'all' ? preview.rows : preview.rows.filter((r) => r.status === rowFilter)
  }, [preview, rowFilter])

  const summary = preview?.summary

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/60 backdrop-blur-xs p-4">
      <div className="bg-white rounded-[16px] p-6 w-full max-w-[860px] max-h-[92vh] shadow-xl flex flex-col gap-4">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-border-subtle/40">
          <div>
            <h3 className="text-[18px] font-bold text-dark">Impor Data Inventaris dari Excel</h3>
            <p className="text-[12.5px] text-muted mt-0.5">
              Setiap baris Excel menjadi satu barang. Kolom yang dibaca: Nama Barang (atau Uraian Barang), Kategori,
              Kondisi Fisik, Status Operasional, Aktif di Katalog.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-muted hover:text-dark p-1 self-start">
            <Icon name="x" size={20} />
          </button>
        </div>

        {error && (
          <div className="rounded-[10px] border border-danger/30 bg-red-50 px-3.5 py-2.5 text-[13px] text-danger">
            {error}
          </div>
        )}

        {/* Langkah 1: Pengaturan file */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2 flex flex-col gap-1.5">
            <label className="text-[13px] font-semibold text-dark">
              File Excel (.xlsx) <span className="text-danger">*</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(e) => {
                  setFile(e.target.files?.[0] || null)
                  resetPreview()
                }}
                className="flex-1 min-w-[220px] text-[13px] file:mr-3 file:rounded-[8px] file:border-0 file:bg-neutral-100 file:px-3 file:py-2 file:text-[13px] file:font-semibold file:text-dark hover:file:bg-neutral-200"
              />
              <button
                type="button"
                onClick={handleTemplate}
                className="inline-flex items-center gap-1.5 rounded-[8px] border border-border-subtle px-3 py-2 text-[12.5px] font-semibold text-navy hover:bg-neutral-50"
              >
                <Icon name="download" size={14} />
                Unduh Template
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[13px] font-semibold text-dark">Kategori default</label>
            <select
              value={defaultCategoryId}
              onChange={(e) => {
                setDefaultCategoryId(e.target.value)
                resetPreview()
              }}
              className="h-[40px] px-3 border border-border-subtle rounded-[8px] text-[14px] outline-none focus:border-navy bg-white"
            >
              <option value="">— Tidak ada —</option>
              {categories.map((c) => (
                <option key={c.category_id} value={c.category_id}>
                  {c.category_name}
                </option>
              ))}
            </select>
            <span className="text-[11.5px] text-muted">
              Dipakai untuk baris yang kolom Kategori-nya kosong atau tidak ada (mis. file pengadaan FBS).
            </span>
          </div>

          <label className="flex items-start gap-2.5 rounded-[10px] border border-border-subtle p-3 cursor-pointer self-start">
            <input
              type="checkbox"
              checked={skipExisting}
              onChange={(e) => {
                setSkipExisting(e.target.checked)
                resetPreview()
              }}
              className="mt-0.5 h-4 w-4 accent-navy"
            />
            <span className="text-[13px] text-dark">
              <span className="font-semibold">Lewati barang yang sudah ada</span>
              <span className="block text-[11.5px] text-muted">
                Nama & kategori sama persis dengan data di inventaris tidak diimpor ulang.
              </span>
            </span>
          </label>
        </div>

        {/* Langkah 2: Pratinjau */}
        {preview && (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                { key: 'all', label: 'Total baris', value: summary.total_rows, tone: 'text-dark' },
                { key: 'ready', label: 'Siap diimpor', value: summary.ready, tone: 'text-emerald-700' },
                { key: 'skipped', label: 'Dilewati', value: summary.skipped, tone: 'text-neutral-600' },
                { key: 'error', label: 'Error', value: summary.errors, tone: 'text-red-700' },
              ].map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setRowFilter(s.key)}
                  className={`rounded-[10px] border p-2.5 text-left transition ${
                    rowFilter === s.key ? 'border-navy ring-1 ring-navy' : 'border-border-subtle hover:bg-neutral-50'
                  }`}
                >
                  <div className="text-[11.5px] text-muted">{s.label}</div>
                  <div className={`text-[20px] font-extrabold ${s.tone}`}>{s.value}</div>
                </button>
              ))}
            </div>

            {summary.new_categories.length > 0 && (
              <div className="rounded-[10px] border border-blue-200 bg-blue-50 px-3 py-2 text-[12.5px] text-blue-800">
                Kategori baru yang akan dibuat: <strong>{summary.new_categories.join(', ')}</strong>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-auto rounded-[10px] border border-border-subtle">
              <table className="w-full text-left text-[12.5px]">
                <thead className="sticky top-0 bg-neutral-50 text-[11px] uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-3 py-2">Baris</th>
                    <th className="px-3 py-2">Nama Barang</th>
                    <th className="px-3 py-2">Kategori</th>
                    <th className="px-3 py-2">Kondisi</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Aktif</th>
                    <th className="px-3 py-2">Hasil</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {visibleRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-muted">
                        Tidak ada baris pada filter ini.
                      </td>
                    </tr>
                  ) : (
                    visibleRows.map((r) => {
                      const badge = ROW_STATUS[r.status] || ROW_STATUS.ready
                      return (
                        <tr key={r.row_number} className="align-top">
                          <td className="px-3 py-2 text-muted">{r.row_number}</td>
                          <td className="px-3 py-2 font-medium text-dark">{r.item_name || '-'}</td>
                          <td className="px-3 py-2">
                            {r.category_name || '-'}
                            {r.is_new_category && r.status === 'ready' && (
                              <span className="ml-1 text-[10.5px] font-semibold text-blue-700">(baru)</span>
                            )}
                          </td>
                          <td className="px-3 py-2">{CONDITION_LABEL[r.item_condition] || '-'}</td>
                          <td className="px-3 py-2">{STATUS_LABEL[r.availability_status] || '-'}</td>
                          <td className="px-3 py-2">{r.is_active === false ? 'Tidak' : 'Ya'}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-flex rounded-[6px] border px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                            {r.note && <div className="mt-1 max-w-[260px] text-[11.5px] text-muted">{r.note}</div>}
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Aksi */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {preview && summary.errors > 0 && (
            <span className="mr-auto text-[12px] text-red-700">
              {summary.errors} baris error tidak akan diimpor. Perbaiki di Excel lalu periksa ulang, atau lanjutkan.
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-[10px] bg-neutral-100 px-4 py-2.5 text-[13.5px] font-semibold text-dark hover:bg-neutral-200"
          >
            Batal
          </button>
          {!preview ? (
            <button
              type="button"
              disabled={loading || !file}
              onClick={handleCheck}
              className="inline-flex items-center gap-2 rounded-[10px] bg-navy px-4 py-2.5 text-[13.5px] font-bold text-white hover:bg-navy/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Icon name="search" size={15} />
              {loading ? 'Memeriksa...' : 'Periksa File'}
            </button>
          ) : (
            <button
              type="button"
              disabled={loading || summary.ready === 0}
              onClick={handleImport}
              className="inline-flex items-center gap-2 rounded-[10px] bg-navy px-4 py-2.5 text-[13.5px] font-bold text-white hover:bg-navy/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Icon name="upload" size={15} />
              {loading ? 'Mengimpor...' : `Impor ${summary.ready} Barang`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
