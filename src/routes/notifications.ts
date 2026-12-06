import { Router, type NextFunction, type Request, type Response } from "express";
import { ObjectId } from "mongodb";
import { InputError, currentUser, requireUser, userOf, withUser } from "../auth.js";
import { collections } from "../db.js";
import { isAdmin, listNotifications } from "../notifications.js";

export const notificationsRouter = Router(); 

/**
 * GET /api/notifications → { items, readAt }
 * Chưa đăng nhập: chỉ thông báo chung, readAt = null (trình duyệt tự nhớ mốc đã đọc).
 */
notificationsRouter.get("/", withUser, async (_req, res) => {
  const user = res.locals.user;
  const items = await listNotifications(user?._id ?? null);
  res.set("Cache-Control", "no-store").json({ items, readAt: user?.notificationsReadAt?.toISOString() ?? null });
});

/** POST /api/notifications/read: đã mở chuông → đánh dấu tất cả là đã đọc */
notificationsRouter.post("/read", requireUser, async (_req, res) => {
  const user = userOf(res);
  const { users, notifications, roomNotifications } = await collections();
  await Promise.all([
    users.updateOne({ _id: user._id }, { $set: { notificationsReadAt: new Date() } }),
    notifications.updateMany({ userId: user._id, read: false }, { $set: { read: true } }),
    roomNotifications.updateMany({ userId: user._id, read: false }, { $set: { read: true } }),
  ]);
  res.json({ ok: true });
});

/* ---------- Thông báo chung (quản trị viên) ---------- */

export const announcementsRouter = Router();

/** Chỉ quản trị viên (email trong ADMIN_EMAILS) */
async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const user = await currentUser(req);
  if (!isAdmin(user)) {
    res.status(403).json({ error: "Không có quyền" });
    return;
  }
  res.locals.user = user;
  next();
}
announcementsRouter.use(requireAdmin);

/** Link hợp lệ: đường dẫn trong web (/phim/...) hoặc https://... */
function cleanLink(v: unknown): string | undefined {
  const link = String(v ?? "").trim();
  if (!link) return undefined;
  if ((link.startsWith("/") && !link.startsWith("//")) || /^https:\/\/[^\s]+$/.test(link)) return link.slice(0, 300);
  throw new InputError("Link phải bắt đầu bằng / hoặc https://");
}

/** POST /api/announcements { title, content, link? } */
announcementsRouter.post("/", async (req, res) => {
  const title = String(req.body?.title ?? "").trim().slice(0, 120);
  const content = String(req.body?.content ?? "").trim().slice(0, 1000);
  if (!title) throw new InputError("Tiêu đề đang trống");
  const link = cleanLink(req.body?.link);
  const { announcements } = await collections();
  const doc = { _id: new ObjectId(), title, content, ...(link ? { link } : {}), createdAt: new Date() };
  await announcements.insertOne(doc);
  res.json({ id: doc._id.toHexString() });
});

/** DELETE /api/announcements?id=... */
announcementsRouter.delete("/", async (req, res) => {
  const id = String(req.query.id ?? "");
  if (!ObjectId.isValid(id)) throw new InputError("Mã thông báo không hợp lệ");
  const { announcements } = await collections();
  await announcements.deleteOne({ _id: new ObjectId(id) });
  res.json({ ok: true });
});
