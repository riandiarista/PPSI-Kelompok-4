import bcrypt from "bcryptjs";
import fs from "fs";
import path from "path";
import db from "../config/db.js";
import { avatarUploadDir } from "../middleware/upload.js";

const AVATAR_URL_PREFIX = "/api/uploads/avatars/";
const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 150;
const MAX_NIM_LENGTH = 50;
const MAX_JURUSAN_LENGTH = 150;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 128;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function mapProfileRow(row) {
  return {
    user_id: row.user_id,
    full_name: row.full_name,
    email: row.email,
    nim: row.nim || null,
    jurusan: row.jurusan || null,
    role: row.role,
    avatar_url: row.avatar_url || null,
    auth_provider: row.auth_provider,
    registration_status: row.registration_status,
    is_active: row.is_active,
    email_verified: row.email_verified,
    must_change_password: row.must_change_password,
    has_password: Boolean(row.has_password),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function removeLocalAvatarFile(avatarUrl) {
  if (!avatarUrl || typeof avatarUrl !== "string" || !avatarUrl.startsWith(AVATAR_URL_PREFIX)) {
    return;
  }
  const filename = path.basename(avatarUrl);
  const fullPath = path.join(avatarUploadDir, filename);
  if (fullPath.startsWith(avatarUploadDir) && fs.existsSync(fullPath)) {
    fs.unlink(fullPath, () => {});
  }
}

function isValidAvatarUrl(value) {
  if (value.startsWith(AVATAR_URL_PREFIX) || value.startsWith("/uploads/avatars/")) {
    return value.length <= 500;
  }
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && value.length <= 500;
  } catch {
    return false;
  }
}

/**
 * Ambil data profil akun yang sedang login (hanya milik userId tersebut).
 */
export async function getMyProfile(userId) {
  const { rows } = await db.query(
    `SELECT u.user_id, u.full_name, u.email, u.nim, u.jurusan, r.role_name AS role,
            u.avatar_url, u.auth_provider, u.registration_status,
            u.is_active, u.email_verified, u.must_change_password,
            (u.password_hash IS NOT NULL) AS has_password,
            u.created_at, u.updated_at
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
      WHERE u.user_id = $1 AND u.deleted_at IS NULL`,
    [userId]
  );

  if (rows.length === 0) {
    throw httpError(404, "Profil pengguna tidak ditemukan");
  }

  return mapProfileRow(rows[0]);
}

/**
 * Perbarui nama lengkap, NIM, jurusan, dan/atau foto profil akun sendiri.
 * Email dan role bersifat read-only dan tidak dapat diubah.
 */
export async function updateMyProfile({
  userId,
  full_name,
  nim,
  jurusan,
  uploadedFilename = null,
  avatar_url,
  remove_avatar = false,
  attemptedBody = {},
}) {
  const { rows: currentRows } = await db.query(
    `SELECT u.user_id, u.full_name, u.email, u.nim, u.jurusan, u.role_id, r.role_name AS role,
            u.avatar_url, u.auth_provider, u.registration_status,
            u.is_active, u.email_verified, u.must_change_password,
            (u.password_hash IS NOT NULL) AS has_password,
            u.created_at, u.updated_at
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
      WHERE u.user_id = $1 AND u.deleted_at IS NULL`,
    [userId]
  );

  if (currentRows.length === 0) {
    throw httpError(404, "Pengguna tidak ditemukan");
  }
  const current = currentRows[0];

  // Tolak perubahan user_id, email, atau role secara eksplisit
  if (
    attemptedBody.user_id !== undefined &&
    Number(attemptedBody.user_id) !== current.user_id
  ) {
    throw httpError(403, "Anda hanya dapat mengubah profil akun Anda sendiri");
  }
  if (
    attemptedBody.email !== undefined &&
    String(attemptedBody.email).trim().toLowerCase() !== current.email.toLowerCase()
  ) {
    throw httpError(400, "Email tidak dapat diubah");
  }
  if (
    (attemptedBody.role !== undefined &&
      String(attemptedBody.role).trim() !== current.role) ||
    (attemptedBody.role_id !== undefined &&
      Number(attemptedBody.role_id) !== current.role_id)
  ) {
    throw httpError(400, "Role tidak dapat diubah");
  }

  const nextName =
    full_name !== undefined ? String(full_name).trim() : current.full_name;
  if (!nextName || nextName.length < MIN_NAME_LENGTH) {
    throw httpError(400, `Nama lengkap wajib diisi minimal ${MIN_NAME_LENGTH} karakter`);
  }
  if (nextName.length > MAX_NAME_LENGTH) {
    throw httpError(400, `Nama lengkap maksimal ${MAX_NAME_LENGTH} karakter`);
  }

  let nextNim = current.nim;
  if (nim !== undefined) {
    const trimmedNim = nim === null ? "" : String(nim).trim();
    if (trimmedNim.length > MAX_NIM_LENGTH) {
      throw httpError(400, `NIM maksimal ${MAX_NIM_LENGTH} karakter`);
    }
    nextNim = trimmedNim || null;
  }

  let nextJurusan = current.jurusan;
  if (jurusan !== undefined) {
    const trimmedJurusan = jurusan === null ? "" : String(jurusan).trim();
    if (trimmedJurusan.length > MAX_JURUSAN_LENGTH) {
      throw httpError(400, `Jurusan maksimal ${MAX_JURUSAN_LENGTH} karakter`);
    }
    nextJurusan = trimmedJurusan || null;
  }

  let nextAvatarUrl = current.avatar_url;
  const shouldRemove = remove_avatar === true || remove_avatar === "true";

  if (uploadedFilename) {
    nextAvatarUrl = `${AVATAR_URL_PREFIX}${uploadedFilename}`;
  } else if (shouldRemove) {
    nextAvatarUrl = null;
  } else if (avatar_url !== undefined) {
    const trimmedUrl = avatar_url === null ? "" : String(avatar_url).trim();
    if (!trimmedUrl) {
      nextAvatarUrl = null;
    } else if (!isValidAvatarUrl(trimmedUrl)) {
      throw httpError(400, "URL foto profil tidak valid");
    } else {
      nextAvatarUrl = trimmedUrl;
    }
  }

  const { rows: updatedRows } = await db.query(
    `UPDATE users
        SET full_name = $1,
            nim = $2,
            jurusan = $3,
            avatar_url = $4,
            updated_at = NOW()
      WHERE user_id = $5
      RETURNING user_id, full_name, email, nim, jurusan, avatar_url, auth_provider,
                registration_status, is_active, email_verified,
                must_change_password, (password_hash IS NOT NULL) AS has_password,
                created_at, updated_at`,
    [nextName, nextNim, nextJurusan, nextAvatarUrl, userId]
  );

  const updated = updatedRows[0];
  updated.role = current.role;

  // Bersihkan file avatar lokal lama jika diganti atau dihapus
  if (current.avatar_url && current.avatar_url !== nextAvatarUrl) {
    removeLocalAvatarFile(current.avatar_url);
  }

  await db.query(
    `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
     VALUES (NULL, 'update_profile', 'user', $1, $2)`,
    [
      userId,
      JSON.stringify({
        self_action: true,
        old_full_name: current.full_name,
        new_full_name: updated.full_name,
        avatar_changed: current.avatar_url !== updated.avatar_url,
      }),
    ]
  );

  return mapProfileRow(updated);
}

/**
 * Ubah kata sandi akun sendiri dengan validasi kata sandi lama dan baru.
 */
export async function changeMyPassword({
  userId,
  old_password,
  new_password,
  confirm_password,
}) {
  const oldPassword = String(old_password || "");
  const newPassword = String(new_password || "");

  if (!newPassword || newPassword.length < MIN_PASSWORD_LENGTH) {
    throw httpError(400, `Kata sandi baru minimal ${MIN_PASSWORD_LENGTH} karakter`);
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    throw httpError(400, `Kata sandi baru maksimal ${MAX_PASSWORD_LENGTH} karakter`);
  }
  if (confirm_password !== undefined && newPassword !== String(confirm_password)) {
    throw httpError(400, "Konfirmasi kata sandi baru tidak cocok");
  }

  const { rows } = await db.query(
    `SELECT user_id, password_hash, auth_provider
       FROM users
      WHERE user_id = $1 AND deleted_at IS NULL`,
    [userId]
  );

  if (rows.length === 0) {
    throw httpError(404, "Pengguna tidak ditemukan");
  }
  const user = rows[0];

  if (user.password_hash) {
    if (!oldPassword) {
      throw httpError(400, "Kata sandi lama wajib diisi");
    }
    const match = await bcrypt.compare(oldPassword, user.password_hash);
    if (!match) {
      throw httpError(400, "Kata sandi lama tidak sesuai");
    }
    if (newPassword === oldPassword) {
      throw httpError(400, "Kata sandi baru tidak boleh sama dengan kata sandi lama");
    }
  }

  const newHash = await bcrypt.hash(newPassword, 10);
  await db.query(
    `UPDATE users
        SET password_hash = $1,
            must_change_password = FALSE,
            updated_at = NOW()
      WHERE user_id = $2`,
    [newHash, userId]
  );

  await db.query(
    `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
     VALUES (NULL, 'change_password', 'user', $1, $2)`,
    [userId, JSON.stringify({ self_action: true, updated_by_self: true })]
  );

  return { message: "Kata sandi berhasil diperbarui" };
}
