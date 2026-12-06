import { MongoServerError, ObjectId } from "mongodb";
import { collections, type UserDoc } from "./db.js";

/*
 * Hệ thống cấp bậc (Level & XP):
 * - Lv.1 = 0 XP, Lv.2 = 50 XP, Lv.5 = 380 XP, Lv.10 = 1.530 XP, Lv.20 = 6.080 XP, Lv.35 = 18.530 XP, Lv.50 = 37.730 XP.
 * - Mỗi hành động cộng XP đều có giới hạn ngày (UTC+7) và chống cộng trùng qua xp_events.
 */

export const XP_RULES = {
  comment: { amount: 10, dailyCap: 80 },
  review: { amount: 15, dailyCap: 60 },
  watch: { amount: 15, dailyCap: 150 },
  upvote: { amount: 5, dailyCap: 100 },
  daily: { amount: 5, dailyCap: 5 },
} as const;

export type XpKind = keyof typeof XP_RULES;

/** Ngày hiện tại theo múi giờ Việt Nam (UTC+7), định dạng YYYY-MM-DD */
export function vnDay(offsetDays = 0): string {
  return new Date(Date.now() + 7 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
}

/** Tổng XP tối thiểu để đạt cấp `level` */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  const n = Math.floor(level) - 1;
  return 50 * n + 15 * n * (n - 1);
}

/** Tính cấp độ từ tổng XP hiện có */
export function levelFromXp(xp = 0): number {
  const safe = Math.max(0, Math.floor(xp || 0));
  const disc = 35 * 35 + 60 * safe;
  let level = Math.max(1, Math.floor((-35 + Math.sqrt(disc)) / 30) + 1);
  while (xpForLevel(level + 1) <= safe) level += 1;
  while (level > 1 && xpForLevel(level) > safe) level -= 1;
  return level;
}

/**
 * Cộng XP cho người dùng theo `kind`, tự kiểm tra trần ngày và khoá chống trùng `eventKey`.
 * Trả về số XP thực tế được cộng (0 nếu đạt trần ngày hoặc trùng sự kiện).
 */
export async function awardXp(userId: ObjectId, kind: XpKind, eventKey?: string): Promise<number> {
  const { amount, dailyCap } = XP_RULES[kind];
  const day = vnDay(0);
  const { users, xpEvents } = await collections();

  const [todayAgg] = await xpEvents
    .aggregate<{ earned: number }>([
      { $match: { userId, day, kind } },
      { $group: { _id: null, earned: { $sum: "$amount" } } },
    ])
    .toArray();
  const earned = todayAgg?.earned ?? 0;
  if (earned >= dailyCap) return 0;

  const grant = Math.min(amount, dailyCap - earned);
  const id = eventKey ? `${userId.toHexString()}:${eventKey}` : new ObjectId().toHexString();
  try {
    await xpEvents.insertOne({
      _id: id,
      userId,
      kind,
      amount: grant,
      day,
      createdAt: new Date(),
    });
  } catch (err) {
    if (err instanceof MongoServerError && err.code === 11000) return 0;
    throw err;
  }

  await users.updateOne({ _id: userId }, { $inc: { xp: grant } });
  return grant;
}

/**
 * Đảm bảo tài khoản cũ đã có trường `xp`: nếu chưa có thì tính hồi tố một lần từ lịch sử xem, bình luận, đánh giá, lượt thích.
 */
export async function ensureUserXp(user: UserDoc): Promise<number> {
  if (typeof user.xp === "number") return Math.max(0, Math.floor(user.xp));

  const { users, comments, progress } = await collections();
  const [commentCount, reviewCount, upvoteAgg, progressCount] = await Promise.all([
    comments.countDocuments({ userId: user._id, kind: "comment" }),
    comments.countDocuments({ userId: user._id, kind: "review", parentId: null }),
    comments
      .aggregate<{ up: number }>([
        { $match: { userId: user._id } },
        { $group: { _id: null, up: { $sum: "$up" } } },
      ])
      .toArray(),
    progress.countDocuments({ userId: user._id }),
  ]);

  const upCount = upvoteAgg[0]?.up ?? 0;
  const initialXp =
    commentCount * XP_RULES.comment.amount +
    reviewCount * XP_RULES.review.amount +
    upCount * XP_RULES.upvote.amount +
    progressCount * XP_RULES.watch.amount;

  const res = await users.updateOne(
    { _id: user._id, xp: { $exists: false } },
    { $set: { xp: initialXp } },
  );
  if (res.modifiedCount === 1) return initialXp;
  const fresh = await users.findOne({ _id: user._id }, { projection: { xp: 1 } });
  return Math.max(0, Math.floor(fresh?.xp ?? initialXp));
}
