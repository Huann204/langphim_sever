import { Router, type Request } from "express";
import { ObjectId } from "mongodb";
import { InputError, requireUser, userOf, withUser } from "../auth.js";
import { collections, type RoomDoc } from "../db.js";
import {
  MAX_OPEN_ROOMS,
  callRealtime,
  cleanEpisode,
  cleanRoomMovie,
  cleanRoomTitle,
  cleanStartAt,
  cleanVisibility,
  issueTicket,
  notifyRoomStarted,
  openRoomFilter,
  roomDto,
  roomStatus,
  verifyRealtimeRequest,
} from "../rooms.js";

export const roomsRouter = Router();

const PAGE_SIZE = 24;

function roomId(v: unknown): ObjectId {
  const s = String(v ?? "");
  if (!ObjectId.isValid(s)) throw new InputError("Không tìm thấy phòng", 404);
  return new ObjectId(s);
}

async function findRoom(id: unknown) {
  const { rooms } = await collections();
  const room = await rooms.findOne({ _id: roomId(id) });
  if (!room) throw new InputError("Không tìm thấy phòng", 404);
  return room;
}

/** Chỉ chủ phòng */
async function hostRoom(req: Request, userId: ObjectId) {
  const room = await findRoom(req.params.id);
  if (!room.hostId.equals(userId)) throw new InputError("Bạn không phải chủ phòng", 403);
  return room;
}

/**
 * GET /api/rooms?tab=new|popular&page=1 — phòng công khai.
 * Mới nhất: theo lúc tạo. Phổ biến: phòng đang chiếu đông người lên trước, rồi tới phòng từng đông nhất.
 */
roomsRouter.get("/", withUser, async (req, res) => {
  const page = Math.max(1, Math.min(50, Number(req.query.page) || 1));
  const popular = req.query.tab === "popular";
  const { rooms } = await collections();
  const list = await rooms
    .find({ visibility: "public" })
    .sort(popular ? { viewers: -1, peak: -1, createdAt: -1 } : { createdAt: -1 })
    .skip((page - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE + 1)
    .toArray();
  const viewer = res.locals.user?._id ?? null;
  res.set("Cache-Control", "no-store").json({
    items: list.slice(0, PAGE_SIZE).map((r) => roomDto(r, viewer)),
    hasMore: list.length > PAGE_SIZE,
  });
});

/** GET /api/rooms/mine — phòng của tôi (trang Quản lý) */
roomsRouter.get("/mine", requireUser, async (_req, res) => {
  const user = userOf(res);
  const { rooms } = await collections();
  const list = await rooms.find({ hostId: user._id }).sort({ createdAt: -1 }).limit(100).toArray();
  res.set("Cache-Control", "no-store").json({ items: list.map((r) => roomDto(r, user._id)) });
});

/** GET /api/rooms/:id */
roomsRouter.get("/:id", withUser, async (req, res) => {
  const room = await findRoom(req.params.id);
  res.set("Cache-Control", "no-store").json({ room: roomDto(room, res.locals.user?._id ?? null) });
});

/**
 * POST /api/rooms { movie: {slug, name, poster, ...}, serverId, episodeSlug, episodeName, title?, startAt?, visibility? }
 * Giao diện chỉ cho chọn server có link m3u8 (link nhúng của nguồn khác không đồng bộ được).
 */
roomsRouter.post("/", requireUser, async (req, res) => {
  const user = userOf(res);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const movie = cleanRoomMovie((body.movie ?? {}) as Record<string, unknown>);
  const { rooms } = await collections();
  const open = await rooms.countDocuments({ hostId: user._id, ...openRoomFilter() });
  if (open >= MAX_OPEN_ROOMS) {
    throw new InputError(`Bạn đang có ${open} phòng chưa kết thúc, hãy kết thúc bớt trước khi tạo phòng mới`);
  }
  const room: RoomDoc = {
    _id: new ObjectId(),
    hostId: user._id,
    hostName: user.name,
    ...(user.avatar ? { hostAvatar: user.avatar } : {}),
    title: cleanRoomTitle(body.title, movie.name),
    movie,
    ...cleanEpisode(body),
    startAt: cleanStartAt(body.startAt),
    visibility: cleanVisibility(body.visibility),
    viewers: 0,
    peak: 0,
    createdAt: new Date(),
  };
  await rooms.insertOne(room);
  // Máy chủ realtime hẹn giờ: tới giờ chiếu thì gửi nhắc (kể cả lúc phòng chưa có ai)
  await callRealtime(`/rooms/${room._id.toHexString()}/schedule`, { startAt: room.startAt.getTime() });
  res.json({ room: roomDto(room, user._id) });
});

/** PATCH /api/rooms/:id { title?, visibility?, startAt? } — chủ phòng; giờ chiếu chỉ đổi được khi chưa chiếu */
roomsRouter.patch("/:id", requireUser, async (req, res) => {
  const user = userOf(res);
  const room = await hostRoom(req, user._id);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const set: Partial<RoomDoc> = {};
  if (body.title !== undefined) set.title = cleanRoomTitle(body.title, room.movie.name);
  if (body.visibility !== undefined) set.visibility = cleanVisibility(body.visibility);
  if (body.startAt !== undefined) {
    if (roomStatus(room) !== "waiting") throw new InputError("Phòng đã bắt đầu chiếu, không đổi giờ được");
    set.startAt = cleanStartAt(body.startAt);
  }
  const { rooms } = await collections();
  if (Object.keys(set).length) await rooms.updateOne({ _id: room._id }, { $set: set });
  if (set.startAt) await callRealtime(`/rooms/${room._id.toHexString()}/schedule`, { startAt: set.startAt.getTime() });
  res.json({ room: roomDto({ ...room, ...set }, user._id) });
});

/** POST /api/rooms/:id/end — chủ phòng kết thúc phòng (mọi người trong phòng nhận thông báo kết thúc) */
roomsRouter.post("/:id/end", requireUser, async (req, res) => {
  const user = userOf(res);
  const room = await hostRoom(req, user._id);
  const { rooms } = await collections();
  const endedAt = new Date();
  await rooms.updateOne({ _id: room._id }, { $set: { endedAt, viewers: 0 } });
  await callRealtime(`/rooms/${room._id.toHexString()}/end`, {});
  res.json({ room: roomDto({ ...room, endedAt, viewers: 0 }, user._id) });
});

/** DELETE /api/rooms/:id — chủ phòng xoá phòng */
roomsRouter.delete("/:id", requireUser, async (req, res) => {
  const user = userOf(res);
  const room = await hostRoom(req, user._id);
  const { rooms, roomNotifications } = await collections();
  await Promise.all([rooms.deleteOne({ _id: room._id }), roomNotifications.deleteMany({ roomId: room._id })]);
  await callRealtime(`/rooms/${room._id.toHexString()}/end`, {});
  res.json({ ok: true });
});

/** POST /api/rooms/:id/remind — bật / tắt nhắc giờ chiếu (hiện trên chuông khi phòng bắt đầu) */
roomsRouter.post("/:id/remind", requireUser, async (req, res) => {
  const user = userOf(res);
  const room = await findRoom(req.params.id);
  const on = !room.reminders?.some((id) => id.equals(user._id));
  const { rooms } = await collections();
  await rooms.updateOne({ _id: room._id }, on ? { $addToSet: { reminders: user._id } } : { $pull: { reminders: user._id } });
  res.json({ reminded: on });
});

/** POST /api/rooms/:id/ticket — vé vào phòng cho máy chủ realtime (khách chưa đăng nhập: chỉ xem) */
roomsRouter.post("/:id/ticket", withUser, async (req, res) => {
  const room = await findRoom(req.params.id);
  if (roomStatus(room) === "ended") throw new InputError("Phòng đã kết thúc", 410);
  res.set("Cache-Control", "no-store").json({
    ticket: issueTicket(room, res.locals.user),
    url: process.env.REALTIME_URL?.replace(/\/$/, "") ?? null,
  });
});

/* ---------- Máy chủ realtime gọi về (có chữ ký) ---------- */

function requireRealtime(req: Request) {
  const raw = (req as Request & { rawBody?: string }).rawBody ?? "";
  if (!verifyRealtimeRequest(raw, req.get("x-timestamp"), req.get("x-signature"))) {
    throw new InputError("Chữ ký không hợp lệ", 401);
  }
}

/** POST /api/rooms/:id/presence { viewers, serverId?, episodeSlug?, episodeName? } — số người xem, tập đang chiếu */
roomsRouter.post("/:id/presence", async (req, res) => {
  requireRealtime(req);
  const id = roomId(req.params.id);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const viewers = Math.max(0, Math.min(100_000, Math.floor(Number(body.viewers) || 0)));
  const { rooms } = await collections();
  await rooms.updateOne(
    { _id: id },
    {
      $set: {
        viewers,
        ...(viewers ? { lastActiveAt: new Date() } : {}),
        ...(body.episodeSlug ? cleanEpisode(body) : {}),
      },
      $max: { peak: viewers },
    },
  );
  res.json({ ok: true });
});

/** POST /api/rooms/:id/started — tới giờ chiếu (hẹn giờ trên máy chủ realtime): gửi nhắc */
roomsRouter.post("/:id/started", async (req, res) => {
  requireRealtime(req);
  await notifyRoomStarted(roomId(req.params.id));
  res.json({ ok: true });
});
