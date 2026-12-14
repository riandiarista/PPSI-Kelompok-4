
import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import db from "./config/db.js";
import authRoutes from "./routes/auth.js";
import adminUserRoutes from "./routes/adminUsers.js";
import inventoryRoutes from "./routes/inventory.js";
import loanRoutes from "./routes/loans.js";
import handoverRoutes from "./routes/handover.js";
import pointsRoutes from "./routes/points.js";
import auditLogRoutes from "./routes/auditLogs.js";
import profileRoutes from "./routes/profile.js";

const app = express();

// Di production request datang lewat proxy Vercel/Render; ambil IP asli dari X-Forwarded-For
// supaya rate limit per IP (mis. lupa kata sandi) tidak berlaku untuk semua pengguna sekaligus.
if (process.env.NODE_ENV === "production" || process.env.TRUST_PROXY === "true") {
  app.set("trust proxy", true);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.join(__dirname, "..", "uploads");

// Serve folder upload statis untuk foto barang inventaris
app.use("/uploads", express.static(uploadsDir));
app.use("/api/uploads", express.static(uploadsDir));

// Middleware
app.use(
  cors({
    // CLIENT_URL boleh berisi beberapa alamat dipisah koma
    origin: (process.env.CLIENT_URL || "http://localhost:5173")
      .split(",")
      .map((u) => u.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  })
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Root endpoint
app.get("/", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Welcome to Enventory API",
  });
});

// Health check (API + koneksi database)
app.get("/api/health", async (req, res) => {
  try {
    await db.query("SELECT 1");
    res.status(200).json({
      success: true,
      message: "Enventory API is running",
      database: "connected",
    });
  } catch (err) {
    res.status(503).json({
      success: false,
      message: "Enventory API is running, but database is unreachable",
      database: "disconnected",
    });
  }
});

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminUserRoutes);
// Alias DELETE /api/users/:id menuju handler manajemen pengguna
app.delete("/api/users/:id", (req, res, next) => {
  req.url = `/users/${req.params.id}`;
  adminUserRoutes(req, res, next);
});
app.use("/api/inventory", inventoryRoutes);
app.use("/api/loans", loanRoutes);
app.use("/api/handover", handoverRoutes);
app.use("/api/points", pointsRoutes);
app.use("/api/audit-logs", auditLogRoutes);
app.use("/api/profile", profileRoutes);

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Endpoint not found",
  });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error(err.stack);

  res.status(err.status || 500).json({
    success: false,
    message: err.message || "Internal Server Error",
  });
});

export default app;
