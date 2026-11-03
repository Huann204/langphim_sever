import { Router } from "express";
import {
  InputError,
  cleanName,
  cleanPassword,
  endOtherSessions,
  hashPassword,
  requireUser,
  userOf,
  verifyPassword,
} from "../auth.js";
import { AVATAR_PRESETS, GENDERS, type Gender } from "../avatars.js";
import { collections, type UserDoc } from "../db.js";

export const accountRouter = Router();
accountRouter.use(requireUser);

/** Thông tin tài khoản gửi về trang Tài khoản */
function accountDto(u: UserDoc) {
  return {
    id: u._id.toHexString(),
    email: u.email,
    name: u.name,
    gender: u.gender ?? "unknown",
    ...(u.avatar ? { avatar: u.avatar } : {}),
    ...(u.googleAvatar ? { googleAvatar: u.googleAvatar } : {}),
    hasPassword: Boolean(u.passwordHash),
    google: Boolean(u.googleId),
  };
}

/** GET /api/account → thông tin tài khoản của người đang đăng nhập */
accountRouter.get("/", (_req, res) => {
  res.set("Cache-Control", "no-store").json({ account: accountDto(userOf(res)) });
});

/** PATCH /api/account { name?, gender?, avatar? } → cập nhật tên, giới tính, ảnh đại diện */
accountRouter.patch("/", async (req, res) => {
  const user = userOf(res);
  const body = req.body ?? {};

  const set: Partial<{ name: string; gender: Gender; avatar: string }> = {};
  if (body.name !== undefined) set.name = cleanName(body.name);
  if (body.gender !== undefined) {
    if (!GENDERS.some((g) => g.value === body.gender)) throw new InputError("Giới tính không hợp lệ");
    set.gender = body.gender;
  }
  if (body.avatar !== undefined) {
    // Chỉ cho chọn ảnh có sẵn hoặc lại ảnh Google của chính mình
    const ok = AVATAR_PRESETS.includes(body.avatar) || (user.googleAvatar && body.avatar === user.googleAvatar);
    if (!ok) throw new InputError("Ảnh đại diện không hợp lệ");
    set.avatar = body.avatar;
  }

  const { users, comments } = await collections();
  if (Object.keys(set).length) await users.updateOne({ _id: user._id }, { $set: set });
  // Đổi tên / ảnh thì cập nhật luôn trên các bình luận cũ
  const onComments = {
    ...(set.name && set.name !== user.name ? { userName: set.name } : {}),
    ...(set.avatar && set.avatar !== user.avatar ? { userAvatar: set.avatar } : {}),
  };
  if (Object.keys(onComments).length) await comments.updateMany({ userId: user._id }, { $set: onComments });

  res.json({ account: accountDto({ ...user, ...set }) });
});

/**
 * POST /api/account/password { current?, password }
 * - Tài khoản đã có mật khẩu: phải nhập đúng mật khẩu hiện tại
 * - Tài khoản tạo bằng Google (chưa có mật khẩu): đặt mật khẩu mới để đăng nhập được bằng email
 */
accountRouter.post("/password", async (req, res) => {
  const user = userOf(res);
  const password = cleanPassword(req.body?.password);
  if (user.passwordHash && !(await verifyPassword(String(req.body?.current ?? ""), user.passwordHash))) {
    throw new InputError("Mật khẩu hiện tại không đúng");
  }
  const { users } = await collections();
  await users.updateOne({ _id: user._id }, { $set: { passwordHash: await hashPassword(password) } });
  // Đổi mật khẩu thì đăng xuất các thiết bị khác (giữ phiên hiện tại)
  if (user.passwordHash) await endOtherSessions(req, user._id);
  res.json({ ok: true, hasPassword: true });
});
