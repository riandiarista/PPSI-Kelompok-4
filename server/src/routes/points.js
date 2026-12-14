import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { ACCESS } from "../constants/roles.js";
import * as pointsController from "../controllers/pointsController.js";

const router = Router();

router.use(authenticate);

router.get(
  "/me",
  authorize(...ACCESS.lihatPoinSendiri),
  pointsController.getMyPoints
);

router.get(
  "/me/history",
  authorize(...ACCESS.lihatPoinSendiri),
  pointsController.getMyHistory
);

router.get(
  "/rewards",
  pointsController.getRewardPeriods
);

router.get(
  "/rewards/my-awards",
  authorize(...ACCESS.lihatPoinSendiri),
  pointsController.getMyAwards
);

const kadepOnly = authorize(...ACCESS.aturPoinReward);

router.get("/admin/rules", kadepOnly, pointsController.getPointRules);
router.put("/admin/rules", kadepOnly, pointsController.updatePointRules);

router.get("/admin/rewards", kadepOnly, pointsController.listRewards);
router.post("/admin/rewards", kadepOnly, pointsController.createReward);
router.put("/admin/rewards/:id", kadepOnly, pointsController.updateReward);
router.delete("/admin/rewards/:id", kadepOnly, pointsController.deleteReward);

router.post("/admin/periods", kadepOnly, pointsController.createPeriod);
router.put("/admin/periods/:id", kadepOnly, pointsController.updatePeriod);
router.delete("/admin/periods/:id", kadepOnly, pointsController.deletePeriod);
router.get("/admin/periods/:id/leaderboard", kadepOnly, pointsController.getPeriodLeaderboard);
router.post("/admin/periods/:id/awards", kadepOnly, pointsController.giveAward);

router.delete("/admin/awards/:id", kadepOnly, pointsController.revokeAward);

export default router;
