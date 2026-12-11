// Membuat akun Tendik awal.
//   npm run seed:dev
// Aman dijalankan berulang: akun yang emailnya sudah ada tidak diubah
// (password yang sudah diganti lewat aplikasi tidak akan ditimpa).
//
// Development : password default "password123".
// Production  : dijalankan otomatis saat Render start. Password WAJIB diisi lewat
//               env SEED_TENDIK_PASSWORD (min. 8 karakter); kalau kosong, seed dilewati.
// Opsional    : SEED_TENDIK_EMAIL dan SEED_TENDIK_NAME untuk mengganti email/nama akun.
import "dotenv/config";
import bcrypt from "bcryptjs";
import pg from "pg";
import { buildPoolConfig } from "../src/config/dbConfig.js";

const isProduction = process.env.NODE_ENV === "production";
const DEV_PASSWORD = "password123";
const PASSWORD = process.env.SEED_TENDIK_PASSWORD?.trim() || (isProduction ? "" : DEV_PASSWORD);

if (isProduction && PASSWORD.length < 8) {
  console.warn("seed: SEED_TENDIK_PASSWORD belum diisi (min. 8 karakter), akun Tendik awal tidak dibuat.");
  process.exit(0);
}

const USERS = [
  {
    full_name: process.env.SEED_TENDIK_NAME?.trim() || "Demo Tendik",
    email: (process.env.SEED_TENDIK_EMAIL?.trim() || "tendik@demo.test").toLowerCase(),
    role: "Tendik",
  },
];

const client = new pg.Client(buildPoolConfig());

try {
  await client.connect();
  const hash = await bcrypt.hash(PASSWORD, 10);

  for (const u of USERS) {
    const { rowCount } = await client.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
       SELECT role_id, $1, $2, $3, 'approved', 'local', TRUE, TRUE FROM roles WHERE role_name = $4
       ON CONFLICT (email) DO NOTHING`,
      [u.full_name, u.email, hash, u.role]
    );
    console.log(`${rowCount ? "BARU " : "ADA  "} ${u.email} (${u.role})`);
  }
  if (!isProduction && PASSWORD === DEV_PASSWORD) console.log(`Password akun demo: ${PASSWORD}`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
