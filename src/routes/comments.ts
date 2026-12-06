import { Router } from "express";
import { ObjectId } from "mongodb";
import { InputError, requireUser, userOf, withUser } from "../auth.js";
import { MAX_CONTENT, cleanKind, cleanSlug, communityStats, dto, listComments, listTopComments, parseId } from "../comments.js";
import { collections, type CommentDoc } from "../db.js";
import { awardXp, ensureUserXp, levelFromXp } from "../levels.js";
import { isAdmin, notifyReply } from "../notifications.js";

export const commentsRouter = Router();

/** GET /api/comments?slug=...&kind=comment|review */
commentsRouter.get("/", withUser, async (req, res) => {
  const items = await listComments(cleanSlug(req.query.slug), cleanKind(req.query.kind), res.locals.user?._id ?? null);
  res.set("Cache-Control", "no-store").json({ items });
});

/** GET /api/comments/top?limit=20 → bình luận được yêu thích nhất trên toàn bộ phim */
commentsRouter.get("/top", withUser, async (req, res) => {
  const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 12));
  const items = await listTopComments(limit, res.locals.user?._id ?? null);
  res.set("Cache-Control", "no-store").json({ items });
});

/** GET /api/comments/community → bảng sôi nổi, yêu thích và bình luận mới */
commentsRouter.get("/community", withUser, async (_req, res) => {
  const data = await communityStats(res.locals.user?._id ?? null);
  res.set("Cache-Control", "no-store").json(data);
});

/** GET /api/comments/my-rating?slug=... → mức đánh giá của người đang đăng nhập cho phim (hoặc null) */
commentsRouter.get("/my-rating", withUser, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const user = res.locals.user;
  if (!user) {
    res.json({ rating: null });
    return;
  }
  const { comments } = await collections();
  const review = await comments.findOne({ movieSlug: cleanSlug(req.query.slug), kind: "review", parentId: null, userId: user._id });
  res.json({ rating: review?.rating ?? null });
});

/**
 * POST /api/comments { slug, kind, content, spoiler, episode?, rating?, parentId? }
 * - parentId có giá trị: trả lời một bình luận
 * - kind = "review": mỗi người chỉ có 1 đánh giá cho mỗi phim (đánh giá mới thay đánh giá cũ)
 */
commentsRouter.post("/", requireUser, async (req, res) => {
  const user = userOf(res);
  const body = req.body ?? {};
  const movieSlug = cleanSlug(body.slug);
  let kind = cleanKind(body.kind);
  const content = String(body.content ?? "").trim().slice(0, MAX_CONTENT);
  const rating = body.rating === undefined || body.rating === null ? undefined : Number(body.rating);

  const { comments } = await collections();
  let parentId: ObjectId | null = null;
  let parent: CommentDoc | null = null;
  if (body.parentId) {
    parent = await comments.findOne({ _id: parseId(body.parentId) });
    if (!parent || parent.parentId) throw new InputError("Không tìm thấy bình luận để trả lời");
    parentId = parent._id;
    kind = parent.kind;
  }

  const isReview = kind === "review" && !parentId;
  if (isReview) {
    if (!rating || rating < 1 || rating > 5 || !Number.isInteger(rating)) throw new InputError("Mức đánh giá không hợp lệ");
  } else if (!content) {
    throw new InputError("Nội dung bình luận đang trống");
  }

  const doc: CommentDoc = {
    _id: new ObjectId(),
    movieSlug,
    kind,
    parentId,
    userId: user._id,
    userName: user.name,
    ...(user.avatar ? { userAvatar: user.avatar } : {}),
    content,
    spoiler: Boolean(body.spoiler),
    ...(body.episode ? { episode: String(body.episode).slice(0, 40) } : {}),
    ...(isReview ? { rating } : {}),
    up: 0,
    down: 0,
    createdAt: new Date(),
  };

  const baseXp = await ensureUserXp(user).catch(() => user.xp ?? 0);
  if (isReview) {
    // Thay đánh giá cũ của người này; các phản hồi chuyển sang đánh giá mới
    const old = await comments.findOne({ movieSlug, kind: "review", parentId: null, userId: user._id });
    if (old) {
      await comments.deleteOne({ _id: old._id });
      await comments.updateMany({ parentId: old._id }, { $set: { parentId: doc._id } });
    }
  }
  await comments.insertOne(doc);
  // Báo cho những người trong chuỗi; lỗi khi tạo thông báo không làm hỏng việc đăng bình luận
  if (parent) await notifyReply(parent, doc).catch((err) => console.error("[notify]", err));
  const xpGain = await awardXp(user._id, isReview ? "review" : "comment", isReview ? `review:${movieSlug}` : undefined).catch(() => 0);
  res.json({ item: dto(doc, { level: levelFromXp(baseXp + xpGain), ...(isAdmin(user) ? { admin: true } : {}) }) });
});

/** DELETE /api/comments/:id → chỉ người viết mới xoá được (xoá kèm phản hồi và lượt bình chọn) */
commentsRouter.delete("/:id", requireUser, async (req, res) => {
  const user = userOf(res);
  const id = parseId(req.params.id);
  const { comments, votes } = await collections();
  const c = await comments.findOne({ _id: id });
  if (!c) {
    res.json({ ok: true });
    return;
  }
  if (!c.userId.equals(user._id)) throw new InputError("Bạn không thể xoá bình luận này", 403);

  const replies = await comments.find({ parentId: c._id }, { projection: { _id: 1 } }).toArray();
  const ids = [c._id, ...replies.map((r) => r._id)];
  await comments.deleteMany({ _id: { $in: ids } });
  await votes.deleteMany({ commentId: { $in: ids } });
  res.json({ ok: true });
});

/** POST /api/comments/:id/vote { value: 1 | -1 | 0 } (0 = bỏ bình chọn) */
commentsRouter.post("/:id/vote", requireUser, async (req, res) => {
  const user = userOf(res);
  const commentId = parseId(req.params.id);
  const value = req.body?.value === 1 ? 1 : req.body?.value === -1 ? -1 : 0;

  const { comments, votes } = await collections();
  const target = await comments.findOne({ _id: commentId }, { projection: { _id: 1, userId: 1 } });
  if (!target) {
    throw new InputError("Bình luận không còn tồn tại", 404);
  }
  const key = `${commentId.toHexString()}:${user._id.toHexString()}`;
  if (value === 0) await votes.deleteOne({ _id: key });
  else await votes.updateOne({ _id: key }, { $set: { commentId, userId: user._id, value } }, { upsert: true });

  // Thưởng XP khi nhận lượt thích từ người khác (chống trùng mỗi người/bình luận qua eventKey)
  if (value === 1 && !target.userId.equals(user._id)) {
    void awardXp(target.userId, "upvote", `upvote:${commentId.toHexString()}:${user._id.toHexString()}`).catch(() => {});
  }

  // Đếm lại cho chính xác (tránh lệch số khi bấm liên tục)
  const [up, down] = await Promise.all([
    votes.countDocuments({ commentId, value: 1 }),
    votes.countDocuments({ commentId, value: -1 }),
  ]);
  await comments.updateOne({ _id: commentId }, { $set: { up, down } });
  res.json({ up, down, myVote: value });
});

/** POST /api/comments/:id/report { reason } → lưu báo cáo để quản trị xem sau */
commentsRouter.post("/:id/report", requireUser, async (req, res) => {
  const user = userOf(res);
  const commentId = parseId(req.params.id);
  const { reports } = await collections();
  await reports.updateOne(
    { commentId, userId: user._id },
    { $set: { reason: String(req.body?.reason ?? "other").slice(0, 200), createdAt: new Date() } },
    { upsert: true },
  );
  res.json({ ok: true });
});
