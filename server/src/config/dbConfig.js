// Konfigurasi koneksi PostgreSQL yang dipakai server dan script.
// Production (Neon): isi DATABASE_URL, contoh
//   postgresql://user:pass@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
// Development: pakai DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME.
export function buildPoolConfig() {
  const url = process.env.DATABASE_URL?.trim();
  if (url) {
    return {
      connectionString: url,
      // Neon mewajibkan SSL; sslmode di URL juga dihormati oleh pg.
      ssl: /sslmode=disable/.test(url) ? false : { rejectUnauthorized: true },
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
