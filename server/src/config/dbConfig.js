// Konfigurasi koneksi PostgreSQL yang dipakai server dan script.
// Production (Neon): isi DATABASE_URL, contoh
//   postgresql://user:pass@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
// Development: pakai DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME.
export function buildPoolConfig() {
  const url = process.env.DATABASE_URL?.trim();
  if (url) {
    const parsed = new URL(url);
    const sslDisabled = parsed.searchParams.get("sslmode") === "disable";
    // SSL diatur lewat opsi `ssl` di bawah (setara verify-full). sslmode dibuang dari URL
    // supaya pg tidak menimpanya dan tidak memunculkan SECURITY WARNING di log.
    parsed.searchParams.delete("sslmode");
    return {
      connectionString: parsed.toString(),
      ssl: sslDisabled ? false : { rejectUnauthorized: true },
      max: Number(process.env.DB_POOL_MAX) || 10,
    };
  }
  return {
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT) || 5432,
    user: process.env.DB_USER || "postgres",
    password: String(process.env.DB_PASSWORD ?? ""),
    database: process.env.DB_NAME,
  };
}
