import type { ObjectId } from "mongodb";
import { collections, type CommentDoc, type NotificationDoc, type UserDoc } from "./db.js";

/** Số thông báo trả về mỗi lần mở chuông */
const LIMIT = 30;

/** Quản trị viên: email nằm trong biến môi trường ADMIN_EMAILS (phân cách bằng dấu phẩy) */
export function isAdmin(user: Pick<UserDoc, "email"> | null | undefined): boolean {
  if (!user) return false;
  const admins = (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(user.email.toLowerCase());
}

/** Một dòng trong danh sách thông báo (gửi cho trình duyệt) */
export interface NotificationItem {
  id: string;
  type: "reply" | "announcement";
  title: string;
  body: string;
  link?: string;
  avatar?: string;
  createdAt: string;
  /** Chỉ có với thông báo riêng; thông báo chung tính theo mốc readAt */
  read?: boolean;
}

/** Tên phim để ghi trong thông báo (KKPhim; không có thì thông báo không ghi tên phim) */
async function movieNameOf(slug: string): Promise<string | undefined> {
  try {
    const res = await fetch(`https://phimapi.com/phim/${encodeURIComponent(slug)}`, { signal: AbortSignal.timeout(5000) });
    const data = (await res.json()) as { movie?: { name?: string } };
    return data.movie?.name || undefined;
  } catch {
    return undefined;
  }
}

/** Chuỗi quá đông người: chỉ báo cho tối đa từng ấy người mỗi lần */
const MAX_RECIPIENTS = 50;

/**
 * Có phản hồi mới trong chuỗi bình luận `parent`: báo cho người viết bình luận gốc và những người đã
 * trả lời trong chuỗi (trừ người vừa trả lời). Mỗi người một thông báo chưa đọc cho mỗi chuỗi:
 * đã có thì cập nhật (người trả lời mới nhất, thêm vào danh sách, đưa lên đầu), chưa có thì tạo mới.
 */
export async function notifyReply(parent: CommentDoc, reply: CommentDoc) {
  const { comments, notifications } = await collections();
  const repliers = (await comments.distinct("userId", { parentId: parent._id })) as ObjectId[];
  const recipients = [parent.userId, ...repliers]
    .filter((id, i, all) => !id.equals(reply.userId) && all.findIndex((x) => x.equals(id)) === i)
    .slice(0, MAX_RECIPIENTS);
  if (!recipients.length) return;

  const movieName = await movieNameOf(parent.movieSlug);
  const latest = {
    type: "reply" as const,
    movieSlug: parent.movieSlug,
    ...(movieName ? { movieName } : {}),
    replyId: reply._id,
    fromName: reply.userName,
    fromAvatar: reply.userAvatar ?? "",
    excerpt: reply.content.replace(/\s+/g, " ").slice(0, 120),
    createdAt: reply.createdAt,
  };
  await notifications.bulkWrite(
    recipients.map((userId) => ({
      updateOne: {
        filter: { userId, commentId: parent._id, read: false },
        update: {
          $set: { ...latest, own: userId.equals(parent.userId) },
          $addToSet: { fromUserIds: reply.userId },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}

/** "Minh" / "Minh và 3 người khác" */
function whoReplied(n: NotificationDoc) {
  const others = (n.fromUserIds?.length ?? 1) - 1;
  return others > 0 ? `${n.fromName} và ${others} người khác` : n.fromName;
}

/** Thông báo chung (mọi người) + thông báo riêng (nếu đã đăng nhập), mới nhất trước */
export async function listNotifications(userId: ObjectId | null) {
  const { notifications, announcements, roomNotifications } = await collections();
  const [news, mine, rooms] = await Promise.all([
    announcements.find({}).sort({ createdAt: -1 }).limit(LIMIT).toArray(),
    userId ? notifications.find({ userId }).sort({ createdAt: -1 }).limit(LIMIT).toArray() : [],
    userId ? roomNotifications.find({ userId }).sort({ createdAt: -1 }).limit(LIMIT).toArray() : [],
  ]);
  const items: NotificationItem[] = [
    ...news.map((a) => ({
      id: a._id.toHexString(),
      type: "announcement" as const,
      title: a.title,
      body: a.content,
      link: a.link,
      createdAt: a.createdAt.toISOString(),
    })),
    ...mine.map((n) => ({
      id: n._id.toHexString(),
      type: "reply" as const,
      title: `${whoReplied(n)} đã trả lời ${n.own === false ? "trong bình luận bạn tham gia" : "bình luận của bạn"}${
        n.movieName ? ` (${n.movieName})` : ""
      }`,
      body: n.excerpt,
      link: `/phim/${n.movieSlug}#binh-luan`,
      avatar: n.fromAvatar || undefined,
      createdAt: n.createdAt.toISOString(),
      read: n.read,
    })),
    // Phòng xem chung mình bấm "Nhắc" đã bắt đầu (đọc / chưa đọc như thông báo trả lời)
    ...rooms.map((n) => ({
      id: n._id!.toHexString(),
      type: "reply" as const,
      title: n.title,
      body: n.body,
      link: `/xem-chung/${n.roomId.toHexString()}`,
      createdAt: n.createdAt.toISOString(),
      read: n.read,
    })),
  ];
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, LIMIT);
}
