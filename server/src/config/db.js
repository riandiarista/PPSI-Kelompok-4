import "dotenv/config";
import pg from "pg";
import { buildPoolConfig } from "./dbConfig.js";

const { Pool } = pg;

// Satu pool koneksi yang dipakai bersama oleh seluruh aplikasi.
// Pemakaian: import db from "../config/db.js";
//            const { rows } = await db.query("SELECT * FROM users WHERE user_id = $1", [id]);
const pool = new Pool(buildPoolConfig());

pool.on("error", (err) => {
  console.error("Koneksi database idle error:", err.message);
});

export default pool;
