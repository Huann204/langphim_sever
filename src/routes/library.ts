import { Router } from "express";
import { requireUser, userOf } from "../auth.js";
import { collections } from "../db.js";
import { awardXp } from "../levels.js";
import { cleanFavorite, cleanHistory, cleanSlug, defined, loadLibrary, saveHistoryDoc } from "../library.js";

/** Tủ phim theo tài khoản: yêu thích, lịch sử xem, vị trí đã xem từng tập */
export const libraryRouter = Router();
libraryRouter.use(requireUser);

/** GET /api/library */
libraryRouter.get("/", async (_req, res) => {
  res.set("Cache-Control", "no-store").json(await loadLibrary(userOf(res)._id));
});

/** POST /api/library/favorites { slug, name, poster, ... } — thêm phim vào yêu thích */
libraryRouter.post("/favorites", async (req, res) => {
  const user = userOf(res);
  const doc = cleanFavorite(req.body ?? {}, user._id);
  const { favorites } = await collections();
  await favorites.replaceOne({ userId: user._id, slug: doc.slug }, defined(doc), { upsert: true });
  res.json({ ok: true });
});

/** DELETE /api/library/favorites?slug=... (một phim) hoặc ?all=1 (xoá hết) */
libraryRouter.delete("/favorites", async (req, res) => {
  const user = userOf(res);
  const { favorites } = await collections();
  if (req.query.all === "1") await favorites.deleteMany({ userId: user._id });
  else await favorites.deleteOne({ userId: user._id, slug: cleanSlug(req.query.slug) });
  res.json({ ok: true });
});

/**
 * POST /api/library/history { slug, episodeSlug, position, duration, ... } — ghi tập đang xem.
 * Rời trang thì trình duyệt gửi bằng fetch keepalive (vẫn là JSON nên đọc như thường).
 */
libraryRouter.post("/history", async (req, res) => {
  const doc = cleanHistory(req.body ?? {}, userOf(res)._id);
  await saveHistoryDoc(doc);
  if (doc.position >= 60 || (doc.duration > 0 && doc.position / doc.duration >= 0.1)) {
    void awardXp(doc.userId, "watch", `watch:${doc.slug}/${doc.episodeSlug}`).catch(() => {});
  }
  res.json({ ok: true });
});

/** DELETE /api/library/history?slug=... (xoá khỏi "Xem tiếp") hoặc ?all=1 (xoá cả lịch sử và vị trí đã xem) */
libraryRouter.delete("/history", async (req, res) => {
  const user = userOf(res);
  const { history, progress } = await collections();
  if (req.query.all === "1") {
    await Promise.all([history.deleteMany({ userId: user._id }), progress.deleteMany({ userId: user._id })]);
  } else {
    await history.deleteOne({ userId: user._id, slug: cleanSlug(req.query.slug) });
  }
  res.json({ ok: true });
});
