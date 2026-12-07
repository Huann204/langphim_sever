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
import { ensureUserXp, levelFromXp, xpForLevel } from "../levels.js";
import { isAdmin } from "../notifications.js";

export const accountRouter = Router();
accountRouter.use(requireUser);

/** Thông tin tài khoản gửi về trang Tài khoản */
function accountDto(u: UserDoc) {
  const xp = Math.max(0, Math.floor(u.xp ?? 0));
  return {
    id: u._id.toHexString(),
    email: u.email,
    name: u.name,
    gender: u.gender ?? "unknown",
    xp,
    level: levelFromXp(xp),
    ...(u.avatar ? { avatar: u.avatar } : {}),
    ...(u.googleAvatar ? { googleAvatar: u.googleAvatar } : {}),
    hasPassword: Boolean(u.passwordHash),
    google: Boolean(u.googleId),
  };
}

/** GET /api/account → thông tin tài khoản của người đang đăng nhập */
accountRouter.get("/", async (_req, res) => {
  const user = userOf(res);
  const xp = await ensureUserXp(user).catch(() => user.xp ?? 0);
  res.set("Cache-Control", "no-store").json({ account: accountDto({ ...user, xp }) });
});

const UPLOADED_AVATAR_RE = /^https:\/\/fchat\.vn\/public\/images\/webchat\/[A-Za-z0-9._-]{1,200}\.(?:jpe?g|png|webp|gif)$/i;

/** PATCH /api/account { name?, gender?, avatar? } → cập nhật tên, giới tính, ảnh đại diện */
accountRouter.patch("/", async (req, res) => {
  const user = userOf(res);
  const body = req.body ?? {};

  const set: Partial<{ name: string; gender: Gender; avatar: string }> = {};
  const unset: Partial<{ avatar: "" }> = {};
  if (body.name !== undefined) set.name = cleanName(body.name);
  if (body.gender !== undefined) {
    if (!GENDERS.some((g) => g.value === body.gender)) throw new InputError("Giới tính không hợp lệ");
    set.gender = body.gender;
  }
  if (body.avatar !== undefined) {
    if (body.avatar === null) {
      unset.avatar = "";
    } else {
      // Cho phép ảnh có sẵn, ảnh Google của chính mình, hoặc ảnh vừa tải lên fchat
      const ok =
        typeof body.avatar === "string" &&
        (AVATAR_PRESETS.includes(body.avatar) ||
          (user.googleAvatar && body.avatar === user.googleAvatar) ||
          UPLOADED_AVATAR_RE.test(body.avatar));
      if (!ok) throw new InputError("Ảnh đại diện không hợp lệ");
      set.avatar = body.avatar;
    }
  }

  const { users, comments } = await collections();
  const userUpdate: { $set?: typeof set; $unset?: typeof unset } = {
    ...(Object.keys(set).length ? { $set: set } : {}),
    ...(Object.keys(unset).length ? { $unset: unset } : {}),
  };
  if (Object.keys(userUpdate).length) await users.updateOne({ _id: user._id }, userUpdate);

  // Đổi / gỡ tên hoặc ảnh thì cập nhật luôn trên các bình luận cũ
  const commentSet: Partial<{ userName: string; userAvatar: string }> = {
    ...(set.name && set.name !== user.name ? { userName: set.name } : {}),
    ...(set.avatar && set.avatar !== user.avatar ? { userAvatar: set.avatar } : {}),
  };
  const commentUnset: Partial<{ userAvatar: "" }> = {
    ...(unset.avatar !== undefined && user.avatar ? { userAvatar: "" } : {}),
  };
  const commentUpdate: { $set?: typeof commentSet; $unset?: typeof commentUnset } = {
    ...(Object.keys(commentSet).length ? { $set: commentSet } : {}),
    ...(Object.keys(commentUnset).length ? { $unset: commentUnset } : {}),
  };
  if (Object.keys(commentUpdate).length) await comments.updateMany({ userId: user._id }, commentUpdate);

  const nextUser = { ...user, ...set };
  if (unset.avatar !== undefined) delete nextUser.avatar;
  res.json({ account: accountDto(nextUser) });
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

/** POST /api/account/admin-level { level } → chỉ quản trị viên dùng để thử nghiệm hiệu ứng các cấp độ */
accountRouter.post("/admin-level", async (req, res) => {
  const user = userOf(res);
  if (!isAdmin(user)) throw new InputError("Không có quyền", 403);
  const level = Math.floor(Number(req.body?.level));
  if (!Number.isInteger(level) || level < 1 || level > 100) throw new InputError("Cấp độ không hợp lệ (1–100)");
  const xp = xpForLevel(level);
  const { users } = await collections();
  await users.updateOne({ _id: user._id }, { $set: { xp } });
  res.json({ account: accountDto({ ...user, xp }) });
});
