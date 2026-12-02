import fs from "fs";
import * as profileService from "../services/profileService.js";

function cleanupUploadedFile(file) {
  if (file?.path && fs.existsSync(file.path)) {
    fs.unlink(file.path, () => {});
  }
}

export async function getMyProfile(req, res, next) {
  try {
    const profile = await profileService.getMyProfile(req.user.user_id);
    res.json({
      success: true,
      data: { user: profile },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateMyProfile(req, res, next) {
  try {
    const body = req.body || {};
    const updated = await profileService.updateMyProfile({
      userId: req.user.user_id,
      full_name: body.full_name,
      nim: body.nim,
      jurusan: body.jurusan,
      uploadedFilename: req.file?.filename || null,
      avatar_url: body.avatar_url,
      remove_avatar: body.remove_avatar,
      attemptedBody: body,
    });

    res.json({
      success: true,
      message: "Profil berhasil diperbarui",
      data: { user: updated },
    });
  } catch (err) {
    cleanupUploadedFile(req.file);
    next(err);
  }
}

export async function changeMyPassword(req, res, next) {
  try {
    const body = req.body || {};
    const result = await profileService.changeMyPassword({
      userId: req.user.user_id,
      old_password: body.old_password,
      new_password: body.new_password,
      confirm_password: body.confirm_password,
    });

    res.json({
      success: true,
      message: result.message,
    });
  } catch (err) {
    next(err);
  }
}
