import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadDir = path.join(__dirname, "..", "..", "uploads", "items");
const avatarUploadDir = path.join(__dirname, "..", "..", "uploads", "avatars");

// Pastikan direktori tujuan upload tersedia
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
if (!fs.existsSync(avatarUploadDir)) {
  fs.mkdirSync(avatarUploadDir, { recursive: true });
}

// Konfigurasi penyimpanan disk multer
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || ".jpg";
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `item-${uniqueSuffix}${ext}`);
  },
});

// Filter jenis file gambar (JPG, JPEG, PNG, WEBP)
const fileFilter = (req, file, cb) => {
  const allowedExtensions = [".jpg", ".jpeg", ".png", ".webp"];
  const allowedMimes = ["image/jpeg", "image/png", "image/webp"];

  const ext = path.extname(file.originalname).toLowerCase();
  const mime = file.mimetype.toLowerCase();

  if (allowedExtensions.includes(ext) && allowedMimes.includes(mime)) {
    cb(null, true);
  } else {
    const error = new Error("Format file tidak didukung. Harap unggah gambar dengan format JPG, JPEG, PNG, atau WEBP.");
    error.status = 400;
    cb(error, false);
  }
};

// Batas ukuran maksimal file 5MB
const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
  },
});

/**
 * Middleware wrapper untuk menangkap error multer secara rapi dan mengembalikan JSON HTTP 400
 */
export function handleUploadSingle(fieldName = "image") {
  const multerMiddleware = upload.single(fieldName);

  return (req, res, next) => {
    multerMiddleware(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({
            success: false,
            message: "Ukuran file terlalu besar. Ukuran maksimal foto barang adalah 5 MB.",
          });
        }
        return res.status(400).json({
          success: false,
          message: `Gagal mengunggah foto: ${err.message}`,
        });
      } else if (err) {
        return res.status(400).json({
          success: false,
          message: err.message || "Gagal memproses unggahan file foto barang",
        });
      }
      next();
    });
  };
}

// Konfigurasi upload foto profil (avatar) ke server/uploads/avatars
const avatarStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, avatarUploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || ".jpg";
    const userId = req.user?.user_id || "user";
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `avatar-${userId}-${uniqueSuffix}${ext}`);
  },
});

const uploadAvatar = multer({
  storage: avatarStorage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
  },
});

/**
 * Middleware upload satu file foto profil dengan penanganan error JSON HTTP 400.
 */
export function handleUploadAvatar(fieldName = "avatar") {
  const multerMiddleware = uploadAvatar.single(fieldName);

  return (req, res, next) => {
    multerMiddleware(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({
            success: false,
            message: "Ukuran file terlalu besar. Ukuran maksimal foto profil adalah 5 MB.",
          });
        }
        return res.status(400).json({
          success: false,
          message: `Gagal mengunggah foto profil: ${err.message}`,
        });
      } else if (err) {
        return res.status(400).json({
          success: false,
          message: err.message || "Gagal memproses unggahan foto profil",
        });
      }
      next();
    });
  };
}

export { avatarUploadDir };
export default upload;

// Konfigurasi upload file Excel untuk impor inventaris (disimpan di memori, tidak ke disk)
const uploadExcel = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === ".xlsx") {
      cb(null, true);
    } else {
      const error = new Error("Format file tidak didukung. Harap unggah file Excel berformat .xlsx.");
      error.status = 400;
      cb(error, false);
    }
  },
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
  },
});

/**
 * Middleware upload satu file Excel (.xlsx) dengan penanganan error JSON HTTP 400.
 */
export function handleUploadExcel(fieldName = "file") {
  const multerMiddleware = uploadExcel.single(fieldName);

  return (req, res, next) => {
    multerMiddleware(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        return res.status(400).json({
          success: false,
          message:
            err.code === "LIMIT_FILE_SIZE"
              ? "Ukuran file terlalu besar. Ukuran maksimal file Excel adalah 5 MB."
              : `Gagal mengunggah file: ${err.message}`,
        });
      } else if (err) {
        return res.status(400).json({
          success: false,
          message: err.message || "Gagal memproses unggahan file Excel",
        });
      }
      next();
    });
  };
}
