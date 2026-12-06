import { ObjectId } from "mongodb";
import { InputError } from "./auth.js";
import { collections, type CommentDoc } from "./db.js";
import { levelFromXp } from "./levels.js";
import { isAdmin } from "./notifications.js";

/** Định dạng gửi về trình duyệt, khớp kiểu `Comment` trong lib/comments.ts của giao diện */
export interface CommentDto {
  id: string;
  movieSlug: string;
  kind: "comment" | "review";
  user: { id: string; name: string; avatar?: string; level: number; admin?: boolean };
  content: string;
  spoiler: boolean;
  createdAt: string;
  episode?: string;
  rating?: number;
  up: number;
  down: number;
  myVote: -1 | 0 | 1;
  replies: CommentDto[];
}

export type AuthorMeta = { level: number; admin?: boolean };

export async function loadAuthorMeta(userIds: ObjectId[]): Promise<Map<string, AuthorMeta>> {
  const map = new Map<string, AuthorMeta>();
  if (!userIds.length) return map;
  const uniqueMap = new Map<string, ObjectId>();
  for (const id of userIds) uniqueMap.set(id.toHexString(), id);
  const { users } = await collections();
  const docs = await users
    .find({ _id: { $in: [...uniqueMap.values()] } }, { projection: { xp: 1, email: 1 } })
    .toArray();
  for (const u of docs) {
    map.set(u._id.toHexString(), {
      level: levelFromXp(u.xp ?? 0),
      ...(isAdmin(u) ? { admin: true } : {}),
    });
  }
  return map;
}

export const MAX_CONTENT = 1000;

export function parseId(v: unknown): ObjectId {
  const s = String(v ?? "");
  if (!ObjectId.isValid(s)) throw new InputError("Mã bình luận không hợp lệ");
  return new ObjectId(s);
}

export function cleanSlug(v: unknown): string {
  const slug = String(v ?? "").trim();
  if (!/^[a-z0-9-]{1,200}$/.test(slug)) throw new InputError("Phim không hợp lệ");
  return slug;
}

export function cleanKind(v: unknown): "comment" | "review" {
  return v === "review" ? "review" : "comment";
}

function toDto(
  c: CommentDoc,
  votes: Map<string, 1 | -1>,
  authors: Map<string, AuthorMeta>,
  replies: CommentDto[] = [],
): CommentDto {
  const id = c._id.toHexString();
  const meta = authors.get(c.userId.toHexString());
  return {
    id,
    movieSlug: c.movieSlug,
    kind: c.kind,
    user: {
      id: c.userId.toHexString(),
      name: c.userName,
      ...(c.userAvatar ? { avatar: c.userAvatar } : {}),
      level: meta?.level ?? 1,
      ...(meta?.admin ? { admin: true } : {}),
    },
    content: c.content,
    spoiler: c.spoiler,
    createdAt: c.createdAt.toISOString(),
    episode: c.episode,
    rating: c.rating,
    up: c.up,
    down: c.down,
    myVote: votes.get(id) ?? 0,
    replies,
  };
}

/** Bình luận gốc mới nhất (tối đa 100) kèm phản hồi và lựa chọn bình chọn của người đang xem */
export async function listComments(movieSlug: string, kind: "comment" | "review", viewerId: ObjectId | null) {
  const { comments, votes } = await collections();
  const roots = await comments.find({ movieSlug, kind, parentId: null }).sort({ createdAt: -1 }).limit(100).toArray();
  const replies = roots.length
    ? await comments
        .find({ parentId: { $in: roots.map((r) => r._id) } })
        .sort({ createdAt: 1 })
        .toArray()
    : [];

  const allDocs = [...roots, ...replies];
  const myVotes = new Map<string, 1 | -1>();
  if (viewerId && roots.length) {
    const ids = allDocs.map((c) => c._id);
    for (const v of await votes.find({ userId: viewerId, commentId: { $in: ids } }).toArray()) {
      myVotes.set(v.commentId.toHexString(), v.value);
    }
  }
  const authors = await loadAuthorMeta(allDocs.map((c) => c.userId));

  const byParent = new Map<string, CommentDto[]>();
  for (const r of replies) {
    const key = r.parentId!.toHexString();
    byParent.set(key, [...(byParent.get(key) ?? []), toDto(r, myVotes, authors)]);
  }
  return roots.map((r) => toDto(r, myVotes, authors, byParent.get(r._id.toHexString()) ?? []));
}

/** Bình luận mới trên toàn hệ thống để hiển thị trong dải Top bình luận ở trang chủ. */
export async function listTopComments(limit: number, viewerId: ObjectId | null) {
  const { comments, votes } = await collections();
  const items = await comments
    .find({ kind: "comment", parentId: null, content: { $ne: "" } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();

  const replies = items.length
    ? await comments.find({ parentId: { $in: items.map((c) => c._id) } }).sort({ createdAt: 1 }).toArray()
    : [];
  const authors = await loadAuthorMeta([...items, ...replies].map((c) => c.userId));

  const byParent = new Map<string, CommentDto[]>();
  for (const reply of replies) {
    const key = reply.parentId!.toHexString();
    byParent.set(key, [...(byParent.get(key) ?? []), toDto(reply, new Map(), authors)]);
  }

  const myVotes = new Map<string, 1 | -1>();
  if (viewerId && items.length) {
    for (const v of await votes.find({ userId: viewerId, commentId: { $in: items.map((c) => c._id) } }).toArray()) {
      myVotes.set(v.commentId.toHexString(), v.value);
    }
  }
  return items.map((c) => toDto(c, myVotes, authors, byParent.get(c._id.toHexString()) ?? []));
}

/** Thống kê cộng đồng công khai cho các bảng xếp hạng dưới slider bình luận. */
export async function communityStats(viewerId: ObjectId | null) {
  const { comments, favorites } = await collections();
  const [lively, favoriteMovies, latestDocs] = await Promise.all([
    comments
      .aggregate<{ slug: string; count: number }>([
        { $match: { kind: "comment", parentId: null } },
        { $group: { _id: "$movieSlug", count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: 10 },
        { $project: { _id: 0, slug: "$_id", count: 1 } },
      ])
      .toArray(),
    favorites
      .aggregate<{ slug: string; name: string; poster: string; count: number }>([
        { $sort: { savedAt: -1 } },
        { $group: { _id: "$slug", name: { $first: "$name" }, poster: { $first: "$poster" }, count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: 10 },
        { $project: { _id: 0, slug: "$_id", name: 1, poster: 1, count: 1 } },
      ])
      .toArray(),
    comments.find({ kind: "comment", parentId: null, content: { $ne: "" } }).sort({ createdAt: -1 }).limit(8).toArray(),
  ]);

  const myVotes = new Map<string, 1 | -1>();
  if (viewerId && latestDocs.length) {
    const { votes } = await collections();
    for (const vote of await votes.find({ userId: viewerId, commentId: { $in: latestDocs.map((c) => c._id) } }).toArray()) {
      myVotes.set(vote.commentId.toHexString(), vote.value);
    }
  }
  const authors = await loadAuthorMeta(latestDocs.map((c) => c.userId));
  return { lively, favorites: favoriteMovies, latest: latestDocs.map((comment) => toDto(comment, myVotes, authors)) };
}

export function dto(c: CommentDoc, author?: AuthorMeta): CommentDto {
  const authors = author ? new Map([[c.userId.toHexString(), author]]) : new Map<string, AuthorMeta>();
  return toDto(c, new Map(), authors);
}
