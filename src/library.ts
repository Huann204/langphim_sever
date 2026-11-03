import type { ObjectId } from "mongodb";
import { InputError } from "./auth.js";
import { collections, type FavoriteDoc, type HistoryDoc } from "./db.js";

/*
 * Yêu thích + lịch sử xem theo tài khoản (MongoDB). Dữ liệu gửi từ trình duyệt được làm sạch
 * trước khi lưu: chỉ nhận đúng các trường cần, cắt độ dài, ép kiểu số.
 */

export const MAX_HISTORY = 60;
const MAX_FAVORITES = 500;
const MAX_PROGRESS = 500;

const str = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const opt = (v: unknown, max = 300) => str(v, max) || undefined;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/** Bỏ các trường không có giá trị (MongoDB lưu undefined thành null, giao diện có thể hiện chữ "null") */
export function defined<T extends object>(doc: T): T {
  return Object.fromEntries(Object.entries(doc).filter(([, v]) => v !== undefined)) as T;
}

export function cleanSlug(v: unknown): string {
  const slug = str(v, 200);
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) throw new InputError("Phim không hợp lệ");
  return slug;
}

function cleanUrl(v: unknown): string {
  const url = str(v, 600);
  return /^https?:\/\//i.test(url) ? url : "";
}

export function cleanFavorite(v: Record<string, unknown>, userId: ObjectId): FavoriteDoc {
  const year = num(v.year);
  return {
    userId,
    slug: cleanSlug(v.slug),
    name: str(v.name, 200) || "Phim",
    originName: opt(v.originName, 200),
    poster: cleanUrl(v.poster),
    year: year ? Math.floor(year) : undefined,
    quality: opt(v.quality, 30),
    episodeCurrent: opt(v.episodeCurrent, 60),
    savedAt: new Date(),
  };
}

export function cleanHistory(v: Record<string, unknown>, userId: ObjectId): HistoryDoc {
  const episodeSlug = str(v.episodeSlug, 120);
  if (!episodeSlug) throw new InputError("Tập phim không hợp lệ");
  return {
    userId,
    slug: cleanSlug(v.slug),
    name: str(v.name, 200) || "Phim",
    originName: opt(v.originName, 200),
    poster: cleanUrl(v.poster),
    backdrop: cleanUrl(v.backdrop) || undefined,
    serverId: str(v.serverId, 40),
    episodeSlug,
    episodeName: str(v.episodeName, 120),
    position: Math.floor(num(v.position)),
    duration: Math.floor(num(v.duration)),
    updatedAt: new Date(),
  };
}

/** Dữ liệu trả về trình duyệt (bỏ _id, userId; ngày → số mili-giây như trước) */
export async function loadLibrary(userId: ObjectId) {
  const { favorites, history, progress } = await collections();
  const hidden = { projection: { _id: 0, userId: 0 } };
  const [favs, hist, prog] = await Promise.all([
    favorites.find({ userId }, hidden).sort({ savedAt: -1 }).limit(MAX_FAVORITES).toArray(),
    history.find({ userId }, hidden).sort({ updatedAt: -1 }).limit(MAX_HISTORY).toArray(),
    progress.find({ userId }, hidden).sort({ updatedAt: -1 }).limit(MAX_PROGRESS).toArray(),
  ]);
  return {
    favorites: favs.map((m) => ({ ...m, savedAt: m.savedAt.getTime() })),
    history: hist.map((h) => ({ ...h, updatedAt: h.updatedAt.getTime() })),
    progress: Object.fromEntries(prog.map((p) => [`${p.slug}/${p.episodeSlug}`, p.position])),
  };
}

/** Ghi tập đang xem + vị trí của tập đó */
export async function saveHistoryDoc(doc: HistoryDoc) {
  const { history, progress } = await collections();
  const { userId, slug, episodeSlug, position, updatedAt } = doc;
  await Promise.all([
    // Thay cả bản ghi (bỏ trường cũ không còn giá trị) nhưng giữ _id
    history.replaceOne({ userId, slug }, defined(doc), { upsert: true }),
    // Tạo mới thì MongoDB tự thêm userId / slug / episodeSlug từ điều kiện tìm
    progress.updateOne({ userId, slug, episodeSlug }, { $set: { position, updatedAt } }, { upsert: true }),
  ]);
}
