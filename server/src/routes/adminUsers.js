import { Router } from "express";
import bcrypt from "bcryptjs";
import db from "../config/db.js";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { ACCESS, ROLES } from "../constants/roles.js";
import { IS_FROZEN_SQL, parseFreezeInput } from "../services/accountFreeze.js";

const router = Router();

// Pendaftaran mandiri yang belum melengkapi profil (NIM & jurusan) — belum siap di-ACC Tendik
const INCOMPLETE_PENDING_SQL = `(u.registration_status = 'pending'
  AND (NULLIF(TRIM(u.nim), '') IS NULL OR NULLIF(TRIM(u.jurusan), '') IS NULL))`;

async function findRole(roleName) {
  const { rows } = await db.query(
    "SELECT role_id, role_name FROM roles WHERE role_name = $1",
    [roleName]
  );
  return rows[0] || null;
}

// Peminjaman yang masih berjalan (belum selesai) milik seorang peminjam
async function hasActiveLoans(userId) {
  const { rows } = await db.query(
    `SELECT 1
       FROM loan_requests lr
       LEFT JOIN loan_transactions lt ON lt.request_id = lr.request_id
      WHERE lr.borrower_id = $1
        AND (
          lr.request_status IN ('pending', 'approved')
          OR lt.transaction_status IN ('borrowed', 'overdue')
        )
      LIMIT 1`,
    [userId]
  );
  return rows.length > 0;
}

function parseUserId(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ success: false, message: "ID pengguna tidak valid" });
    return null;
  }
  if (id === req.user.user_id) {
    res.status(400).json({ success: false, message: "Anda tidak dapat melakukan aksi ini pada akun Anda sendiri" });
    return null;
  }
  return id;
}

// Semua endpoint admin pengguna hanya dapat diakses oleh role Tendik (kelolaAkun)
router.use(authenticate, authorize(...ACCESS.kelolaAkun));

// GET /api/admin/roles -> Daftar role yang tersedia dari database
router.get("/roles", async (req, res) => {
  try {
    const { rows } = await db.query("SELECT role_id, role_name FROM roles ORDER BY role_id ASC");
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, message: "Gagal mengambil daftar role: " + err.message });
  }
});

// GET /api/admin/users -> Daftar pengguna dengan fitur pencarian dan filter
router.get("/users", async (req, res) => {
  try {
    const search = String(req.query.search || "").trim();
    const roleFilter = String(req.query.role || "").trim();
    const statusFilter = String(req.query.status || "").trim();
    const providerFilter = String(req.query.provider || "").trim();
    const activeFilter = req.query.is_active;

    // Pendaftaran yang profilnya belum lengkap belum boleh tampil untuk di-ACC
    const conditions = ["u.deleted_at IS NULL", `NOT ${INCOMPLETE_PENDING_SQL}`];
    const params = [];

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(u.full_name ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
    }

    if (roleFilter && roleFilter !== "all") {
      params.push(roleFilter);
      conditions.push(`r.role_name = $${params.length}`);
    }

    if (statusFilter && statusFilter !== "all") {
      params.push(statusFilter);
      conditions.push(`u.registration_status = $${params.length}`);
    }

    if (providerFilter && providerFilter !== "all") {
      params.push(providerFilter);
      conditions.push(`u.auth_provider = $${params.length}`);
    }

    if (activeFilter !== undefined && activeFilter !== "" && activeFilter !== "all") {
      params.push(activeFilter === "true");
      conditions.push(`u.is_active = $${params.length}`);
    }

    if (req.query.frozen === "true") {
      conditions.push(IS_FROZEN_SQL);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const query = `
      SELECT
        u.user_id,
        u.full_name,
        u.email,
        u.nim,
        u.jurusan,
        u.role_id,
        r.role_name AS role,
        u.is_active,
        u.registration_status,
        u.auth_provider,
        u.google_id,
        u.avatar_url,
        u.email_verified,
        u.must_change_password,
        u.created_at,
        u.updated_at,
        u.approved_at,
        u.approved_by,
        appr.full_name AS approved_by_name,
        u.rejected_at,
        u.rejected_by,
        rej.full_name AS rejected_by_name,
        u.rejection_reason,
        u.frozen_at,
        u.frozen_until,
        u.frozen_reason,
        u.frozen_by,
        frz.full_name AS frozen_by_name,
        ${IS_FROZEN_SQL} AS is_frozen
      FROM users u
      JOIN roles r ON r.role_id = u.role_id
      LEFT JOIN users appr ON appr.user_id = u.approved_by
      LEFT JOIN users rej ON rej.user_id = u.rejected_by
      LEFT JOIN users frz ON frz.user_id = u.frozen_by
      ${whereClause}
      ORDER BY
        CASE WHEN u.registration_status = 'pending' THEN 0 ELSE 1 END,
        u.created_at DESC
    `;

    const { rows } = await db.query(query, params);

    // Ambil statistik ringkas untuk tab filter
    const { rows: statsRows } = await db.query(`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE registration_status = 'pending') AS pending,
        COUNT(*) FILTER (WHERE registration_status = 'approved') AS approved,
        COUNT(*) FILTER (WHERE registration_status = 'rejected') AS rejected,
        COUNT(*) FILTER (WHERE frozen_until IS NOT NULL AND frozen_until > NOW()) AS frozen
      FROM users u
      WHERE deleted_at IS NULL AND NOT ${INCOMPLETE_PENDING_SQL}
    `);

    res.json({
      success: true,
      data: rows,
      stats: {
        total: Number(statsRows[0]?.total || 0),
        pending: Number(statsRows[0]?.pending || 0),
        approved: Number(statsRows[0]?.approved || 0),
        rejected: Number(statsRows[0]?.rejected || 0),
        frozen: Number(statsRows[0]?.frozen || 0),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: "Gagal mengambil daftar pengguna: " + err.message });
  }
});

// GET /api/admin/users/:id -> Detail pengguna
router.get("/users/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: "ID pengguna tidak valid" });
    }

    const { rows } = await db.query(
      `SELECT
        u.user_id,
        u.full_name,
        u.email,
        u.nim,
        u.jurusan,
        u.role_id,
        r.role_name AS role,
        u.is_active,
        u.registration_status,
        u.auth_provider,
        u.google_id,
        u.avatar_url,
        u.email_verified,
        u.must_change_password,
        u.created_at,
        u.updated_at,
        u.approved_at,
        u.approved_by,
        appr.full_name AS approved_by_name,
        u.rejected_at,
        u.rejected_by,
        rej.full_name AS rejected_by_name,
        u.rejection_reason,
        u.frozen_at,
        u.frozen_until,
        u.frozen_reason,
        u.frozen_by,
        frz.full_name AS frozen_by_name,
        ${IS_FROZEN_SQL} AS is_frozen
      FROM users u
      JOIN roles r ON r.role_id = u.role_id
      LEFT JOIN users appr ON appr.user_id = u.approved_by
      LEFT JOIN users rej ON rej.user_id = u.rejected_by
      LEFT JOIN users frz ON frz.user_id = u.frozen_by
      WHERE u.user_id = $1 AND u.deleted_at IS NULL`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }

    res.json({ success: true, data: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: "Gagal mengambil detail pengguna: " + err.message });
  }
});

// POST /api/admin/users -> Pembuatan akun pengguna secara langsung oleh Tendik
router.post("/users", async (req, res) => {
  try {
    const fullName = String(req.body?.full_name || "").trim();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const roleName = String(req.body?.role || "").trim();
    const nim = req.body?.nim !== undefined ? String(req.body.nim || "").trim() || null : null;
    const jurusan = req.body?.jurusan !== undefined ? String(req.body.jurusan || "").trim() || null : null;
    const mustChangePassword = Boolean(req.body?.must_change_password);

    // Validasi field wajib
    if (!fullName || fullName.length < 2) {
      return res.status(400).json({
        success: false,
        message: "Nama lengkap wajib diisi minimal 2 karakter",
      });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || !emailRegex.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Format email tidak valid",
      });
    }

    if (!password || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Kata sandi wajib diisi minimal 6 karakter",
      });
    }

    if (!roleName) {
      return res.status(400).json({
        success: false,
        message: "Role pengguna wajib dipilih",
      });
    }

    // Periksa apakah role terdaftar di database
    const { rows: roleRows } = await db.query(
      "SELECT role_id, role_name FROM roles WHERE role_name = $1",
      [roleName]
    );

    if (roleRows.length === 0) {
      return res.status(400).json({
        success: false,
        message: `Role "${roleName}" tidak terdaftar di sistem`,
      });
    }

    const roleId = roleRows[0].role_id;

    // Periksa keunikan email
    const { rows: existingUser } = await db.query(
      "SELECT user_id FROM users WHERE LOWER(email) = $1",
      [email]
    );

    if (existingUser.length > 0) {
      return res.status(409).json({
        success: false,
        message: "Email sudah terdaftar untuk akun lain",
      });
    }

    // Hash kata sandi menggunakan bcrypt
    const passwordHash = await bcrypt.hash(password, 10);

    // Akun yang dibuat Tendik otomatis berstatus aktif dan approved
    const { rows: createdRows } = await db.query(
      `INSERT INTO users (
        role_id, full_name, email, nim, jurusan, password_hash, is_active,
        registration_status, auth_provider, email_verified,
        approved_at, approved_by, must_change_password
      ) VALUES (
        $1, $2, $3, $4, $5, $6, TRUE,
        'approved', 'local', TRUE,
        NOW(), $7, $8
      )
      RETURNING
        user_id, full_name, email, nim, jurusan, role_id, is_active,
        registration_status, auth_provider, email_verified,
        must_change_password, created_at`,
      [roleId, fullName, email, nim, jurusan, passwordHash, req.user.user_id, mustChangePassword]
    );

    const newUser = createdRows[0];
    newUser.role = roleName;

    // Inisialisasi gamifikasi jika role Peminjam
    if (roleName === "Peminjam") {
      await db.query(
        "INSERT INTO user_gamifications (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
        [newUser.user_id]
      );
    }

    // Catat ke audit log
    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'create_user', 'user', $2, $3)`,
      [
        req.user.user_id,
        newUser.user_id,
        JSON.stringify({
          created_email: newUser.email,
          role: roleName,
          created_by: req.user.full_name,
        }),
      ]
    );

    res.status(201).json({
      success: true,
      message: "Akun pengguna berhasil dibuat",
      data: newUser,
    });
  } catch (err) {
    console.error("Gagal membuat akun pengguna:", err);
    res.status(500).json({ success: false, message: "Gagal membuat akun: " + err.message });
  }
});

// POST /api/admin/users/:id/accept -> Menyetujui pendaftaran mandiri (Pending -> Approved)
// Mendukung juga rute alternatif PUT /api/admin/users/:id/approve
const handleApprove = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: "ID pengguna tidak valid" });
    }

    const { rows: userRows } = await db.query(
      `SELECT u.user_id, u.full_name, u.email, u.registration_status, r.role_name AS role,
              ${INCOMPLETE_PENDING_SQL} AS profile_incomplete
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
        WHERE u.user_id = $1 AND u.deleted_at IS NULL`,
      [id]
    );

    if (userRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }

    const targetUser = userRows[0];

    if (targetUser.profile_incomplete) {
      return res.status(400).json({
        success: false,
        message: "Pendaftar belum melengkapi profil (NIM & jurusan), akun belum dapat disetujui.",
      });
    }

    // Backend memvalidasi bahwa akun masih berstatus Pending
    if (targetUser.registration_status !== "pending") {
      return res.status(400).json({
        success: false,
        message: `Hanya akun berstatus "Menunggu Persetujuan" yang dapat disetujui. Status saat ini: ${targetUser.registration_status}`,
      });
    }

    // Tendik dapat menetapkan role akun baru saat menyetujui (#47).
    // Tanpa input role, akun tetap menjadi Peminjam seperti alur pendaftaran mandiri.
    const requestedRole = String(req.body?.role || "").trim() || targetUser.role || ROLES.PEMINJAM;
    const role = await findRole(requestedRole);
    if (!role) {
      return res.status(400).json({
        success: false,
        message: `Role "${requestedRole}" tidak terdaftar di sistem`,
      });
    }

    const { rows: updatedRows } = await db.query(
      `UPDATE users
          SET registration_status = 'approved',
              role_id = $3,
              approved_at = NOW(),
              approved_by = $1,
              rejected_at = NULL,
              rejected_by = NULL,
              rejection_reason = NULL,
              updated_at = NOW()
        WHERE user_id = $2
        RETURNING *`,
      [req.user.user_id, id, role.role_id]
    );
    updatedRows[0].role = role.role_name;

    // Gamifikasi hanya untuk Peminjam
    if (role.role_name === ROLES.PEMINJAM) {
      await db.query(
        "INSERT INTO user_gamifications (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
        [id]
      );
    }

    // Catat ke audit log
    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'approve_user_registration', 'user', $2, $3)`,
      [
        req.user.user_id,
        id,
        JSON.stringify({
          user_email: targetUser.email,
          approved_by_email: req.user.email,
          role: role.role_name,
        }),
      ]
    );

    res.json({
      success: true,
      message: `Pendaftaran ${targetUser.full_name} berhasil disetujui sebagai ${role.role_name}. Pengguna kini dapat mengakses aplikasi.`,
      data: updatedRows[0],
    });
  } catch (err) {
    res.status(500).json({ success: false, message: "Gagal menyetujui akun: " + err.message });
  }
};

router.post("/users/:id/accept", handleApprove);
router.put("/users/:id/approve", handleApprove);

// POST /api/admin/users/:id/decline -> Menolak pendaftaran mandiri (Pending -> Rejected)
// Mendukung juga rute alternatif PUT /api/admin/users/:id/reject
const handleDecline = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: "ID pengguna tidak valid" });
    }

    const reason = String(req.body?.reason || "").trim();

    const { rows: userRows } = await db.query(
      `SELECT u.user_id, u.full_name, u.email, u.registration_status
         FROM users u
        WHERE u.user_id = $1 AND u.deleted_at IS NULL`,
      [id]
    );

    if (userRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }

    const targetUser = userRows[0];

    // Backend memvalidasi bahwa akun masih berstatus Pending
    if (targetUser.registration_status !== "pending") {
      return res.status(400).json({
        success: false,
        message: `Hanya akun berstatus "Menunggu Persetujuan" yang dapat ditolak. Status saat ini: ${targetUser.registration_status}`,
      });
    }

    const { rows: updatedRows } = await db.query(
      `UPDATE users
          SET registration_status = 'rejected',
              rejected_at = NOW(),
              rejected_by = $1,
              rejection_reason = $2,
              updated_at = NOW()
        WHERE user_id = $3
        RETURNING *`,
      [req.user.user_id, reason || null, id]
    );

    // Catat ke audit log
    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'reject_user_registration', 'user', $2, $3)`,
      [
        req.user.user_id,
        id,
        JSON.stringify({
          user_email: targetUser.email,
          rejected_by_email: req.user.email,
          reason: reason || null,
        }),
      ]
    );

    res.json({
      success: true,
      message: `Pendaftaran ${targetUser.full_name} telah ditolak.`,
      data: updatedRows[0],
    });
  } catch (err) {
    res.status(500).json({ success: false, message: "Gagal menolak akun: " + err.message });
  }
};

router.post("/users/:id/decline", handleDecline);
router.put("/users/:id/reject", handleDecline);

// PATCH /api/admin/users/:id/status -> Toggle status aktif / nonaktif akun
router.patch("/users/:id/status", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: "ID pengguna tidak valid" });
    }

    if (id === req.user.user_id) {
      return res.status(400).json({
        success: false,
        message: "Anda tidak dapat mengubah status keaktifan akun Anda sendiri",
      });
    }

    const isActive = Boolean(req.body?.is_active);

    const { rows } = await db.query(
      `UPDATE users
          SET is_active = $1,
              updated_at = NOW()
        WHERE user_id = $2 AND deleted_at IS NULL
        RETURNING user_id, full_name, email, is_active`,
      [isActive, id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }

    // Catat ke audit log
    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'toggle_user_active', 'user', $2, $3)`,
      [
        req.user.user_id,
        id,
        JSON.stringify({
          is_active: isActive,
          user_email: rows[0].email,
        }),
      ]
    );

    res.json({
      success: true,
      message: `Status akun ${rows[0].full_name} berhasil ${isActive ? "diaktifkan" : "dinonaktifkan"}`,
      data: rows[0],
    });
  } catch (err) {
    res.status(500).json({ success: false, message: "Gagal mengubah status akun: " + err.message });
  }
});

// PATCH /api/admin/users/:id/role -> Mengubah role akun oleh Tendik (#47)
router.patch("/users/:id/role", async (req, res) => {
  try {
    const id = parseUserId(req, res);
    if (id === null) return;

    const roleName = String(req.body?.role || "").trim();
    if (!roleName) {
      return res.status(400).json({ success: false, message: "Role baru wajib dipilih" });
    }

    const newRole = await findRole(roleName);
    if (!newRole) {
      return res.status(400).json({ success: false, message: `Role "${roleName}" tidak terdaftar di sistem` });
    }

    const { rows: userRows } = await db.query(
      `SELECT u.user_id, u.full_name, u.email, u.is_active, u.registration_status, r.role_name AS role
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
        WHERE u.user_id = $1 AND u.deleted_at IS NULL`,
      [id]
    );
    if (userRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }
    const target = userRows[0];

    if (target.registration_status !== "approved") {
      return res.status(400).json({
        success: false,
        message:
          target.registration_status === "pending"
            ? "Akun ini masih menunggu persetujuan. Tentukan role-nya saat menyetujui pendaftaran."
            : "Role akun yang pendaftarannya ditolak tidak dapat diubah",
      });
    }

    if (target.role === newRole.role_name) {
      return res.status(400).json({ success: false, message: `Akun ini sudah memiliki role ${newRole.role_name}` });
    }

    // Peminjam dengan peminjaman berjalan tidak boleh berganti role agar transaksinya tetap utuh
    if (target.role === ROLES.PEMINJAM && (await hasActiveLoans(id))) {
      return res.status(400).json({
        success: false,
        message:
          "Role tidak dapat diubah karena pengguna masih memiliki pengajuan atau peminjaman yang belum selesai",
      });
    }

    // Jangan sampai tidak ada Kadep aktif yang bisa memproses persetujuan peminjaman
    if (target.role === ROLES.KADEP) {
      const { rows: kadepRows } = await db.query(
        `SELECT COUNT(*)::int AS total
           FROM users u
           JOIN roles r ON r.role_id = u.role_id
          WHERE r.role_name = $1
            AND u.user_id <> $2
            AND u.is_active = TRUE
            AND u.deleted_at IS NULL
            AND u.registration_status = 'approved'`,
        [ROLES.KADEP, id]
      );
      if (kadepRows[0].total === 0) {
        return res.status(400).json({
          success: false,
          message: "Role tidak dapat diubah karena ini satu-satunya akun Kadep aktif. Tetapkan Kadep lain terlebih dahulu.",
        });
      }
    }

    const { rows: updatedRows } = await db.query(
      `UPDATE users SET role_id = $1, updated_at = NOW()
        WHERE user_id = $2
        RETURNING user_id, full_name, email, role_id, is_active, registration_status`,
      [newRole.role_id, id]
    );
    const updated = { ...updatedRows[0], role: newRole.role_name };

    if (newRole.role_name === ROLES.PEMINJAM) {
      await db.query(
        "INSERT INTO user_gamifications (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
        [id]
      );
    }

    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'change_user_role', 'user', $2, $3)`,
      [
        req.user.user_id,
        id,
        JSON.stringify({
          user_email: target.email,
          from_role: target.role,
          to_role: newRole.role_name,
          changed_by: req.user.full_name,
        }),
      ]
    );

    res.json({
      success: true,
      message: `Role ${target.full_name} berhasil diubah dari ${target.role} menjadi ${newRole.role_name}`,
      data: updated,
    });
  } catch (err) {
    console.error("Gagal mengubah role pengguna:", err);
    res.status(500).json({ success: false, message: "Gagal mengubah role: " + err.message });
  }
});

// POST /api/admin/users/:id/freeze -> Bekukan akun sementara sampai tanggal tertentu (#48)
// Body: { until: ISO datetime, reason: string }
router.post("/users/:id/freeze", async (req, res) => {
  try {
    const id = parseUserId(req, res);
    if (id === null) return;

    const input = parseFreezeInput(req.body);
    if (input.error) {
      return res.status(400).json({ success: false, message: input.error });
    }

    const { rows: userRows } = await db.query(
      `SELECT u.user_id, u.full_name, u.email, u.is_active, u.registration_status, r.role_name AS role,
              ${IS_FROZEN_SQL} AS is_frozen
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
        WHERE u.user_id = $1 AND u.deleted_at IS NULL`,
      [id]
    );
    if (userRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }
    const target = userRows[0];

    if (target.registration_status !== "approved") {
      return res.status(400).json({
        success: false,
        message: "Hanya akun yang sudah disetujui yang dapat dibekukan",
      });
    }
    if (!target.is_active) {
      return res.status(400).json({
        success: false,
        message: "Akun ini sudah nonaktif. Pembekuan hanya berlaku untuk akun aktif.",
      });
    }

    const { rows: updatedRows } = await db.query(
      `UPDATE users
          SET frozen_at = NOW(),
              frozen_until = $1,
              frozen_reason = $2,
              frozen_by = $3,
              updated_at = NOW()
        WHERE user_id = $4
        RETURNING user_id, full_name, email, frozen_at, frozen_until, frozen_reason, frozen_by`,
      [input.until, input.reason, req.user.user_id, id]
    );

    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'freeze_user', 'user', $2, $3)`,
      [
        req.user.user_id,
        id,
        JSON.stringify({
          user_email: target.email,
          role: target.role,
          frozen_until: input.until.toISOString(),
          reason: input.reason,
          extended: target.is_frozen,
          frozen_by: req.user.full_name,
        }),
      ]
    );

    res.json({
      success: true,
      message: target.is_frozen
        ? `Masa pembekuan akun ${target.full_name} berhasil diperbarui`
        : `Akun ${target.full_name} berhasil dibekukan sementara`,
      data: { ...updatedRows[0], is_frozen: true },
    });
  } catch (err) {
    console.error("Gagal membekukan akun:", err);
    res.status(500).json({ success: false, message: "Gagal membekukan akun: " + err.message });
  }
});

// POST /api/admin/users/:id/unfreeze -> Cabut pembekuan sebelum masanya berakhir (#48)
router.post("/users/:id/unfreeze", async (req, res) => {
  try {
    const id = parseUserId(req, res);
    if (id === null) return;

    const { rows: userRows } = await db.query(
      `SELECT u.user_id, u.full_name, u.email, u.frozen_until, ${IS_FROZEN_SQL} AS is_frozen
         FROM users u
        WHERE u.user_id = $1 AND u.deleted_at IS NULL`,
      [id]
    );
    if (userRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }
    const target = userRows[0];

    if (!target.is_frozen) {
      return res.status(400).json({ success: false, message: "Akun ini sedang tidak dibekukan" });
    }

    const { rows: updatedRows } = await db.query(
      `UPDATE users
          SET frozen_at = NULL,
              frozen_until = NULL,
              frozen_reason = NULL,
              frozen_by = NULL,
              updated_at = NOW()
        WHERE user_id = $1
        RETURNING user_id, full_name, email, is_active`,
      [id]
    );

    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'unfreeze_user', 'user', $2, $3)`,
      [
        req.user.user_id,
        id,
        JSON.stringify({
          user_email: target.email,
          previous_frozen_until: target.frozen_until,
          unfrozen_by: req.user.full_name,
        }),
      ]
    );

    res.json({
      success: true,
      message: `Pembekuan akun ${target.full_name} telah dicabut. Pengguna dapat login kembali.`,
      data: { ...updatedRows[0], is_frozen: false },
    });
  } catch (err) {
    console.error("Gagal mencabut pembekuan akun:", err);
    res.status(500).json({ success: false, message: "Gagal mencabut pembekuan: " + err.message });
  }
});

// DELETE /api/admin/users/:id -> Hapus akun pengguna oleh Tendik
router.delete("/users/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: "ID pengguna tidak valid" });
    }

    // 1. Otorisasi ketat: hanya peran Tendik yang dapat menghapus akun
    if (req.user?.role !== "Tendik") {
      return res.status(403).json({
        success: false,
        message: "Hanya Tendik yang memiliki hak akses untuk menghapus akun pengguna",
      });
    }

    // 2. Cegah penghapusan diri sendiri
    if (id === req.user.user_id) {
      return res.status(400).json({
        success: false,
        message: "Anda tidak dapat menghapus akun Anda sendiri yang sedang aktif digunakan",
      });
    }

    // 3. Periksa keberadaan target pengguna
    const { rows: userRows } = await db.query(
      `SELECT u.user_id, u.full_name, u.email, u.is_active, u.deleted_at, r.role_name AS role
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
        WHERE u.user_id = $1`,
      [id]
    );

    if (userRows.length === 0 || userRows[0].deleted_at) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }

    const targetUser = userRows[0];

    // 4. Validasi Integritas Data:
    // Sebelum menghapus akun pengguna target, periksa apakah pengguna masih memiliki transaksi
    // peminjaman yang berstatus aktif/berjalan atau tanggungan barang yang belum dikembalikan.
    const { rows: activeLoans } = await db.query(
      `SELECT lr.request_id, lr.request_status, lt.transaction_status
         FROM loan_requests lr
         LEFT JOIN loan_transactions lt ON lt.request_id = lr.request_id
        WHERE lr.borrower_id = $1
          AND (
            lr.request_status IN ('pending', 'approved')
            OR lt.transaction_status IN ('borrowed', 'overdue')
          )
        LIMIT 1`,
      [id]
    );

    if (activeLoans.length > 0) {
      return res.status(400).json({
        success: false,
        message:
          "Pengguna tidak dapat dihapus karena masih memiliki transaksi peminjaman aktif atau tanggungan barang yang belum dikembalikan",
      });
    }

    // 5. Penanganan Relasi Database:
    // - Akun yang pernah terlibat peminjaman (sebagai peminjam maupun petugas), punya
    //   riwayat poin/reward, atau tercatat sebagai pelaku di audit_logs TIDAK dihapus,
    //   melainkan dinonaktifkan agar riwayat & laporan tetap utuh.
    // - Akun tanpa riwayat tersebut (mis. baru daftar, disetujui/ditolak, belum pernah
    //   meminjam) dihapus permanen.
    const { rows: historyRows } = await db.query(
      `SELECT 1 FROM (
         SELECT borrower_id AS uid FROM loan_requests WHERE borrower_id = $1
         UNION ALL
         SELECT approver_id AS uid FROM approval_decisions WHERE approver_id = $1
         UNION ALL
         SELECT handover_by AS uid FROM loan_transactions WHERE handover_by = $1
         UNION ALL
         SELECT confirmed_by AS uid FROM return_inspections WHERE confirmed_by = $1
         UNION ALL
         SELECT user_id AS uid FROM point_transactions WHERE user_id = $1
         UNION ALL
         SELECT user_id AS uid FROM reward_awards WHERE user_id = $1
         UNION ALL
         SELECT actor_user_id AS uid FROM audit_logs WHERE actor_user_id = $1
       ) t LIMIT 1`,
      [id]
    );

    let method = historyRows.length > 0 ? "deactivated" : "hard_delete";

    if (method === "hard_delete") {
      try {
        await db.query("DELETE FROM users WHERE user_id = $1", [id]);
      } catch (err) {
        // Masih ada relasi lain yang melindungi data (FK / audit_logs append-only):
        // jangan gagal, nonaktifkan saja.
        if (err.code !== "23503" && !/append-only/i.test(err.message || "")) throw err;
        method = "deactivated";
      }
    }

    if (method === "deactivated") {
      if (!targetUser.is_active) {
        return res.status(409).json({
          success: false,
          message: `Akun ${targetUser.full_name} memiliki riwayat peminjaman/aktivitas sehingga tidak dapat dihapus, dan saat ini sudah nonaktif.`,
        });
      }
      await db.query(
        `UPDATE users SET is_active = FALSE, updated_at = NOW() WHERE user_id = $1`,
        [id]
      );
    }

    // 6. Catat aktivitas ke audit_logs
    await db.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, $2, 'user', $3, $4)`,
      [
        req.user.user_id,
        method === "deactivated" ? "deactivate_user" : "delete_user",
        id,
        JSON.stringify({
          deleted_user_id: id,
          deleted_user_name: targetUser.full_name,
          deleted_user_email: targetUser.email,
          role: targetUser.role,
          method,
          reason: method === "deactivated" ? "Akun memiliki riwayat, dinonaktifkan sebagai pengganti hapus" : undefined,
          deleted_by: req.user.full_name,
        }),
      ]
    );

    res.json({
      success: true,
      message:
        method === "deactivated"
          ? `Akun ${targetUser.full_name} (${targetUser.email}) memiliki riwayat peminjaman/aktivitas sehingga tidak dihapus, melainkan dinonaktifkan.`
          : `Akun pengguna ${targetUser.full_name} (${targetUser.email}) berhasil dihapus permanen`,
      data: {
        user_id: id,
        full_name: targetUser.full_name,
        email: targetUser.email,
        method,
      },
    });
  } catch (err) {
    console.error("Gagal menghapus akun pengguna:", err);
    res.status(500).json({ success: false, message: "Gagal menghapus akun: " + err.message });
  }
});

export default router;

