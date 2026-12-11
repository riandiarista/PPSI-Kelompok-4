import croppedIcon from '../assets/cropped-icon.png'

/** Kerangka halaman publik sederhana (lupa / reset kata sandi). */
export default function AuthShell({ title, subtitle, children }) {
  return (
    <div className="min-h-screen w-full bg-surface font-sans flex flex-col items-center justify-center p-6 selection:bg-gold selection:text-navy">
      <div className="mb-6 flex items-center gap-3">
        <div className="w-[40px] h-[40px] bg-gold rounded-[10px] flex items-center justify-center overflow-hidden shadow-sm">
          <img src={croppedIcon} alt="Logo UNP" className="w-[34px] h-[34px] object-contain" />
        </div>
        <div className="leading-tight">
          <p className="font-bold text-[14px] text-dark">Departemen Bahasa Inggris</p>
          <p className="text-[13px] text-muted">Universitas Negeri Padang</p>
        </div>
      </div>

      <div className="w-full max-w-[420px] rounded-[16px] border border-border-subtle bg-white p-6 sm:p-8 shadow-sm">
        <h1 className="font-extrabold text-[24px] leading-[30px] text-dark tracking-[-0.01em]">{title}</h1>
        {subtitle && <p className="mt-2 text-[14px] leading-[21px] text-muted">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  )
}
