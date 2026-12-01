import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { ACCESS } from "../constants/roles.js";
import { handleUploadAvatar } from "../middleware/upload.js";
import * as profileController from "../controllers/profileController.js";

const router = Router();

// Semua endpoint profil hanya untuk user yang sedang login (Peminjam, Tendik, Kadep)
router.use(authenticate, authorize(...ACCESS.kelolaProfilSendiri));

// GET /api/profile -> Lihat profil akun sendiri
router.get("/", profileController.getMyProfile);

// PUT /api/profile -> Ubah nama lengkap dan/atau foto profil akun sendiri
router.put("/", handleUploadAvatar("avatar"), profileController.updateMyProfile);

// PUT /api/profile/password -> Ubah kata sandi akun sendiri
router.put("/password", profileController.changeMyPassword);

export default router;
