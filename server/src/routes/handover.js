import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { ACCESS } from "../constants/roles.js";
import * as handoverController from "../controllers/handoverController.js";
import * as returnController from "../controllers/returnController.js";

const router = Router();

router.use(authenticate);

router.get(
  "/pending",
  authorize(...ACCESS.serahTerimaBarang),
  handoverController.getPendingHandovers
);

router.post(
  "/:requestId/confirm",
  authorize(...ACCESS.serahTerimaBarang),
  handoverController.confirmHandover
);

router.post(
  "/:requestId/cancel-expired",
  authorize(...ACCESS.serahTerimaBarang),
  handoverController.cancelExpiredHandover
);

router.get(
  "/active",
  authorize(...ACCESS.cekPengembalian),
  returnController.getActiveLoans
);

router.get(
  "/returns/:loanId/preview",
  authorize(...ACCESS.cekPengembalian),
  returnController.previewReturn
);

router.post(
  "/returns/:loanId/confirm",
  authorize(...ACCESS.cekPengembalian),
  returnController.confirmReturn
);

export default router;
