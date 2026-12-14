import * as pointsService from "../services/pointsService.js";
import * as rewardAdminService from "../services/rewardAdminService.js";
import * as pointSettingsService from "../services/pointSettingsService.js";

export async function getMyPoints(req, res, next) {
  try {
    const data = await pointsService.getMyPoints(req.user.user_id);
    res.json({
      success: true,
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function getMyHistory(req, res, next) {
  try {
    const { page, limit, type } = req.query;
    const data = await pointsService.getMyPointHistory({
      userId: req.user.user_id,
      page,
      limit,
      type,
    });
    res.json({
      success: true,
      data: data.items,
      pagination: data.pagination,
    });
  } catch (err) {
    next(err);
  }
}

export async function getRewardPeriods(req, res, next) {
  try {
    const data = await pointsService.getRewardPeriods();
    res.json({
      success: true,
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function getMyAwards(req, res, next) {
  try {
    const data = await pointsService.getMyAwards(req.user.user_id);
    res.json({
      success: true,
      data,
    });
  } catch (err) {
    next(err);
  }
}



function handle(fn, status = 200) {
  return async (req, res, next) => {
    try {
      const data = await fn(req);
      if (status === 204) return res.status(204).end();
      res.status(status).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  };
}

export const getPointRules = handle(() => rewardAdminService.getPointRules());

export const updatePointRules = handle((req) =>
  pointSettingsService.updatePointSettings(req.user.user_id, req.body)
);

export const listRewards = handle(() => rewardAdminService.listRewards());

export const createReward = handle(
  (req) => rewardAdminService.createReward(req.user.user_id, req.body),
  201
);

export const updateReward = handle((req) =>
  rewardAdminService.updateReward(req.user.user_id, req.params.id, req.body)
);

export const deleteReward = handle(
  (req) => rewardAdminService.deleteReward(req.user.user_id, req.params.id),
  204
);

export const createPeriod = handle(
  (req) => rewardAdminService.createPeriod(req.user.user_id, req.body),
  201
);

export const updatePeriod = handle((req) =>
  rewardAdminService.updatePeriod(req.user.user_id, req.params.id, req.body)
);

export const deletePeriod = handle((req) =>
  rewardAdminService.deletePeriod(req.user.user_id, req.params.id), 204
);

export const getPeriodLeaderboard = handle((req) =>
  rewardAdminService.getPeriodLeaderboard(req.params.id, { limit: req.query.limit })
);

export const giveAward = handle(
  (req) => rewardAdminService.giveAward(req.user.user_id, req.params.id, req.body),
  201
);

export const revokeAward = handle(
  (req) => rewardAdminService.revokeAward(req.user.user_id, req.params.id),
  204
);
