import jwt from "jsonwebtoken";
import db from "../config/db.js";
import { JWT_SECRET } from "../config/jwt.js";
import { IS_FROZEN_SQL, frozenMessage } from "../services/accountFreeze.js";

/**
 * Memastikan request membawa token JWT yang valid
 * (header: Authorization: Bearer <token>).
 *
 * Kalau valid, mengisi req.user = { user_id, role, full_name, email, ... }.
 * Data user diambil ulang dari database setiap request, jadi akun yang
 * dinonaktifkan, ditolak, atau diganti role-nya (#20) langsung berlaku tanpa
 * menunggu token kedaluwarsa.
 */
export async function authenticate(req, res, next) {
  const header = req.get("Authorization") || "";
  const [scheme, token] = header.split(" ");

  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({
      success: false,
      message: "Silakan login terlebih dahulu",
    });
  }

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch (err) {
    const expired = err.name === "TokenExpiredError";
    return res.status(401).json({
      success: false,
      message: expired ? "Sesi berakhir, silakan login kembali" : "Token tidak valid",
    });
  }

  // Token bertujuan khusus (mis. pengisian profil pendaftaran) bukan token login
  if (payload?.purpose) {
    return res.status(401).json({ success: false, message: "Token tidak valid" });
  }

  const { rows } = await db.query(
    `SELECT u.user_id, u.full_name, u.email, u.nim, u.jurusan, u.is_active, u.registration_status,
            u.auth_provider, u.avatar_url, u.must_change_password, u.password_changed_at, r.role_name AS role,
            u.frozen_until, u.frozen_reason, ${IS_FROZEN_SQL} AS is_frozen
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
      WHERE u.user_id = $1`,
    [payload.user_id]
  );
  const user = rows[0];

  if (!user || !user.is_active) {
    return res.status(401).json({
      success: false,
      message: "Akun tidak ditemukan atau sudah dinonaktifkan",
    });
  }

  // Token yang dibuat sebelum kata sandi direset tidak berlaku lagi
  if (
    user.password_changed_at
    && Number.isFinite(payload.iat)
    && payload.iat < Math.floor(new Date(user.password_changed_at).getTime() / 1000)
  ) {
    return res.status(401).json({
      success: false,
      message: "Kata sandi akun Anda telah diubah. Silakan login kembali.",
    });
  }

  if (user.registration_status !== "approved") {
    return res.status(403).json({
      success: false,
      message:
        user.registration_status === "pending"
          ? "Pendaftaran Anda sedang menunggu persetujuan administrator."
          : "Pendaftaran Anda ditolak. Anda tidak dapat mengakses aplikasi.",
    });
  }

  // Freeze sementara (#48): token lama ikut tidak berlaku selama masa pembekuan
  if (user.is_frozen) {
    return res.status(403).json({
      success: false,
      message: frozenMessage(user),
      data: { account_status: "frozen", frozen_until: user.frozen_until },
    });
  }

  req.user = {
    user_id: user.user_id,
    role: user.role,
    full_name: user.full_name,
    email: user.email,
    nim: user.nim || null,
    jurusan: user.jurusan || null,
    registration_status: user.registration_status,
    auth_provider: user.auth_provider,
    avatar_url: user.avatar_url,
    must_change_password: user.must_change_password,
  };
  next();
}
