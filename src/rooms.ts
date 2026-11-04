import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ObjectId } from "mongodb";
import { InputError } from "./auth.js";
import { collections, type RoomDoc, type UserDoc } from "./db.js";

/*
 * Phòng xem chung. MongoDB giữ thông tin phòng (tên, phim, tập, giờ chiếu, số người xem...);
 * phần đồng bộ video + chat chạy trên máy chủ realtime (langphim-realtime, Cloudflare Durable Object).
 * Hai bên tin nhau bằng chữ ký HMAC với khoá bí mật dùng chung ROOM_SECRET.
 */

/** Phòng không còn ai xem quá ngần này sau giờ chiếu thì coi như đã kết thúc */
const IDLE_END_MS = 30 * 60_000;
/** Mỗi người tối đa ngần này phòng chưa kết thúc */
export const MAX_OPEN_ROOMS = 3;
/** Vé vào phòng hết hạn sau 5 phút (trình duyệt tự xin vé mới khi kết nối lại) */
const TICKET_TTL_MS = 5 * 60_000;

export type RoomStatus = "waiting" | "live" | "ended";

export function roomStatus(r: Pick<RoomDoc, "startAt" | "endedAt" | "lastActiveAt" | "viewers">, now = Date.now()): RoomStatus {
  if (r.endedAt) return "ended";
  if (r.startAt.getTime() > now) return "waiting";
  // Đã tới giờ mà không còn ai xem một lúc lâu
  const lastActive = Math.max(r.startAt.getTime(), r.lastActiveAt?.getTime() ?? 0);
  if (!r.viewers && now - lastActive > IDLE_END_MS) return "ended";
  return "live";
}

/** Điều kiện MongoDB cho các phòng chưa kết thúc (lọc chính xác thêm bằng roomStatus) */
export function openRoomFilter(now = Date.now()) {
  return {
    endedAt: { $exists: false },
    $or: [
      { startAt: { $gt: new Date(now) } },
      { viewers: { $gt: 0 } },
      { lastActiveAt: { $gt: new Date(now - IDLE_END_MS) } },
      { startAt: { $gt: new Date(now - IDLE_END_MS) } },
    ],
  };
}

/** Thông tin phòng gửi về trình duyệt */
export function roomDto(r: RoomDoc, viewerId?: ObjectId | null) {
  return {
    id: r._id.toHexString(),
    title: r.title,
    host: { id: r.hostId.toHexString(), name: r.hostName, ...(r.hostAvatar ? { avatar: r.hostAvatar } : {}) },
    movie: r.movie,
    serverId: r.serverId,
    episodeSlug: r.episodeSlug,
    episodeName: r.episodeName,
    startAt: r.startAt.toISOString(),
    visibility: r.visibility,
    status: roomStatus(r),
    viewers: r.viewers ?? 0,
    peak: r.peak ?? 0,
    createdAt: r.createdAt.toISOString(),
    reminded: Boolean(viewerId && r.reminders?.some((id) => id.equals(viewerId))),
    isHost: Boolean(viewerId && r.hostId.equals(viewerId)),
  };
}

/* ---------- Kiểm tra dữ liệu tạo / sửa phòng ---------- */

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const cleanUrl = (v: unknown) => {
  const url = str(v, 600);
  return /^https?:\/\//i.test(url) ? url : "";
};

export function cleanRoomTitle(v: unknown, movieName: string) {
  return str(v, 80) || `Cùng xem ${movieName}`.slice(0, 80);
}

export function cleanStartAt(v: unknown): Date {
  if (v === undefined || v === null || v === "") return new Date();
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new InputError("Giờ chiếu không hợp lệ");
  const now = Date.now();
  // Cho lệch đồng hồ một chút; xa nhất 30 ngày
  if (d.getTime() < now - 5 * 60_000) throw new InputError("Giờ chiếu đã qua");
  if (d.getTime() > now + 30 * 86400_000) throw new InputError("Chỉ đặt giờ chiếu trong vòng 30 ngày");
  return d.getTime() < now ? new Date(now) : d;
}

export function cleanRoomMovie(v: Record<string, unknown>) {
  const slug = str(v.slug, 200);
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) throw new InputError("Phim không hợp lệ");
  const year = typeof v.year === "number" && v.year > 1800 && v.year < 3000 ? Math.floor(v.year) : undefined;
  return {
    slug,
    name: str(v.name, 200) || "Phim",
    ...(str(v.originName, 200) ? { originName: str(v.originName, 200) } : {}),
    poster: cleanUrl(v.poster),
    ...(cleanUrl(v.backdrop) ? { backdrop: cleanUrl(v.backdrop) } : {}),
    ...(year ? { year } : {}),
  };
}

export function cleanEpisode(body: Record<string, unknown>) {
  const serverId = str(body.serverId, 40);
  const episodeSlug = str(body.episodeSlug, 120);
  if (!/^[a-z]{2}-\d+$/.test(serverId) || !episodeSlug) throw new InputError("Tập phim không hợp lệ");
  return { serverId, episodeSlug, episodeName: str(body.episodeName, 60) || episodeSlug };
}

export function cleanVisibility(v: unknown): RoomDoc["visibility"] {
  return v === "private" ? "private" : "public";
}

/* ---------- Chữ ký với máy chủ realtime ---------- */

function secret() {
  const s = process.env.ROOM_SECRET;
  if (!s || s.length < 32) throw new Error("Thiếu ROOM_SECRET (chuỗi ngẫu nhiên ≥ 32 ký tự, giống bên langphim-realtime)");
  return s;
}

const b64url = (buf: Buffer | string) => Buffer.from(buf).toString("base64url");
const sign = (data: string) => createHmac("sha256", secret()).update(data).digest();

export interface TicketPayload {
  /** Mã phòng */
  r: string;
  /** Mã người dùng; khách chưa đăng nhập là "guest-..." */
  u: string;
  /** Tên, ảnh hiển thị trong phòng */
  n: string;
  a?: string;
  /** Chủ phòng: được điều khiển video */
  h: boolean;
  /** Khách: chỉ xem, không chat */
  g: boolean;
  /** Hết hạn (ms) */
  exp: number;
}

/** Vé vào phòng: "<dữ liệu>.<chữ ký>", máy chủ realtime kiểm tra chữ ký là biết đúng người, không cần hỏi lại */
export function issueTicket(room: RoomDoc, user: UserDoc | null): string {
  const payload: TicketPayload = {
    r: room._id.toHexString(),
    u: user ? user._id.toHexString() : `guest-${randomBytes(6).toString("hex")}`,
    n: user?.name ?? "Khách",
    ...(user?.avatar ? { a: user.avatar } : {}),
    h: Boolean(user && room.hostId.equals(user._id)),
    g: !user,
    exp: Date.now() + TICKET_TTL_MS,
  };
  const data = b64url(JSON.stringify(payload));
  return `${data}.${b64url(sign(data))}`;
}

/** Yêu cầu từ máy chủ realtime: header x-signature = HMAC(thời điểm + "." + nội dung), lệch tối đa 5 phút */
export function verifyRealtimeRequest(rawBody: string, timestamp: string | undefined, signature: string | undefined) {
  if (!timestamp || !signature || Math.abs(Date.now() - Number(timestamp)) > 5 * 60_000) return false;
  const expected = sign(`${timestamp}.${rawBody}`);
  const got = Buffer.from(signature, "base64url");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Gửi lệnh tới máy chủ realtime (đặt giờ chiếu, kết thúc phòng...); lỗi thì chỉ ghi log */
export async function callRealtime(path: string, body: unknown) {
  const base = process.env.REALTIME_URL?.replace(/\/$/, "");
  if (!base) return;
  const raw = JSON.stringify(body);
  const ts = String(Date.now());
  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-timestamp": ts, "x-signature": b64url(sign(`${ts}.${raw}`)) },
      body: raw,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error(`[realtime] ${res.status} ${path}`);
  } catch (err) {
    console.error(`[realtime] FAILED ${path} :: ${err instanceof Error ? err.message : err}`);
  }
}

/* ---------- Nhắc giờ chiếu ---------- */

/** Phòng tới giờ chiếu: báo cho những người đã bấm "Nhắc" (hiện trên chuông thông báo) */
export async function notifyRoomStarted(roomId: ObjectId) {
  const { rooms, roomNotifications } = await collections();
  const room = await rooms.findOne({ _id: roomId });
  if (!room?.reminders?.length || room.remindedAt) return;
  await rooms.updateOne({ _id: room._id }, { $set: { remindedAt: new Date() } });
  await roomNotifications.insertMany(
    room.reminders.map((userId) => ({
      userId,
      roomId: room._id,
      title: `Phòng "${room.title}" đã bắt đầu chiếu`,
      body: `${room.movie.name} · ${room.episodeName}`,
      read: false,
      createdAt: new Date(),
    })),
  );
}
