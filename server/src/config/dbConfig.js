export function buildPoolConfig() {
  const url = process.env.DATABASE_URL?.trim();
  if (url) {
    const parsed = new URL(url);
    const sslDisabled = parsed.searchParams.get("sslmode") === "disable";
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
