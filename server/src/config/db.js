import "dotenv/config";
import pg from "pg";
import { buildPoolConfig } from "./dbConfig.js";

const { Pool } = pg;

const pool = new Pool(buildPoolConfig());

pool.on("error", (err) => {
  console.error("Koneksi database idle error:", err.message);
});

export default pool;
