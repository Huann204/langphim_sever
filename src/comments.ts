import { ObjectId } from "mongodb";
import { InputError } from "./auth.js";
import { collections, type CommentDoc } from "./db.js";

/** Định dạng gửi về trình duyệt, khớp kiểu `Comment` trong lib/comments.ts của giao diện */
export interface CommentDto {
  id: string;
  movieSlug: string;
  kind: "comment" | "review";
  user: { id: string; name: string; avatar?: string };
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

function toDto(c: CommentDoc, votes: Map<string, 1 | -1>, replies: CommentDto[] = []): CommentDto {
  const id = c._id.toHexString();
  return {
    id,
    movieSlug: c.movieSlug,
    kind: c.kind,
    user: { id: c.userId.toHexString(), name: c.userName, ...(c.userAvatar ? { avatar: c.userAvatar } : {}) },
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

  const myVotes = new Map<string, 1 | -1>();
  if (viewerId && roots.length) {
    const ids = [...roots, ...replies].map((c) => c._id);
    for (const v of await votes.find({ userId: viewerId, commentId: { $in: ids } }).toArray()) {
      myVotes.set(v.commentId.toHexString(), v.value);
    }
  }

  const byParent = new Map<string, CommentDto[]>();
  for (const r of replies) {
    const key = r.parentId!.toHexString();
    byParent.set(key, [...(byParent.get(key) ?? []), toDto(r, myVotes)]);
  }
  return roots.map((r) => toDto(r, myVotes, byParent.get(r._id.toHexString()) ?? []));
}

export function dto(c: CommentDoc): CommentDto {
  return toDto(c, new Map());
}
