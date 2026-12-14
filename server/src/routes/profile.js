import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { ACCESS } from "../constants/roles.js";
import { handleUploadAvatar } from "../middleware/upload.js";
import * as profileController from "../controllers/profileController.js";

const router = Router();

router.use(authenticate, authorize(...ACCESS.kelolaProfilSendiri));

router.get("/", profileController.getMyProfile);

router.put("/", handleUploadAvatar("avatar"), profileController.updateMyProfile);

router.put("/password", profileController.changeMyPassword);

export default router;
