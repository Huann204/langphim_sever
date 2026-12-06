import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { currentUser } from "../auth.js";
import { collections } from "../db.js";
import { isAdmin } from "../notifications.js";

export const analyticsRouter = Router();

const BOT_UA_RE =
  /bot|crawl|spider|slurp|headless|lighthouse|pingdom|uptime|preview|facebookexternalhit|zalo|whatsapp|telegrambot|curl|wget|python-requests/i;
const MOBILE_UA_RE = /mobile|android|iphone|ipad|ipod/i;
const SLUG_RE = /^[a-z0-9-]{1,200}$/;
const VALID_RANGES = new Set(["today", "7d", "30d", "all"]);

type AnalyticsRange = "today" | "7d" | "30d" | "all";

/** Ngày theo múi giờ Việt Nam (UTC+7), định dạng YYYY-MM-DD */
function vnDay(offsetDays = 0): string {
  return new Date(Date.now() + 7 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
}

function recentVnDays(count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) out.push(vnDay(-i));
  return out;
}

function detectDevice(ua: string): "desktop" | "mobile" {
  return MOBILE_UA_RE.test(ua) ? "mobile" : "desktop";
}

function visitorHashOf(req: Request, ua: string, day: string): string {
  const ip = req.ip || req.socket.remoteAddress || "";
  return crypto.createHash("sha256").update(`${ip}|${ua}|${day}`).digest("hex").slice(0, 24);
}

function cleanPath(value: unknown): string {
  const raw = String(value ?? "/").trim();
  if (!raw.startsWith("/")) return "/";
  return raw.slice(0, 200);
}

function cleanReferrerSource(rawReferrer: unknown): string {
  const raw = String(rawReferrer ?? "").trim();
  if (!raw) return "Trực tiếp";
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
    if (!host || host === "localhost" || host === "127.0.0.1") return "Trực tiếp";
    const appHost = process.env.APP_URL ? new URL(process.env.APP_URL).hostname.toLowerCase().replace(/^www\./, "") : "";
    if (host === "langphim.online" || host.endsWith(".langphim.online") || (appHost && host === appHost)) {
      return "Trực tiếp";
    }
    return host.slice(0, 80);
  } catch {
    return "Trực tiếp";
  }
}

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

/**
 * POST /api/analytics/hit
 * Ghi nhận lượt truy cập trang (và lượt xem phim nếu là trang /phim/* hoặc /xem/*).
 * Luôn trả 204 để không làm chậm hoặc báo lỗi cho người xem.
 */
analyticsRouter.post("/hit", async (req, res) => {
  const ua = String(req.headers["user-agent"] ?? "");
  if (!ua || BOT_UA_RE.test(ua)) {
    res.status(204).end();
    return;
  }

  const path = cleanPath(req.body?.path);
  if (path.startsWith("/quan-tri")) {
    res.status(204).end();
    return;
  }

  try {
    const now = new Date();
    const day = vnDay(0);
    const device = detectDevice(ua);
    const visitorHash = visitorHashOf(req, ua, day);
    const source = cleanReferrerSource(req.body?.referrer);

    const { analyticsDaily, analyticsVisitors, analyticsMovies, analyticsMovieDaily, analyticsReferrers } =
      await collections();

    const visitorRes = await analyticsVisitors.updateOne(
      { _id: `${day}:${visitorHash}` },
      {
        $set: { lastSeenAt: now, lastPath: path, device },
        $setOnInsert: { day, visitorHash },
      },
      { upsert: true },
    );
    const isNewVisitor = visitorRes.upsertedCount === 1;

    const tasks: Promise<unknown>[] = [
      analyticsDaily.updateOne(
        { _id: day },
        {
          $inc: {
            views: 1,
            uniqueVisitors: isNewVisitor ? 1 : 0,
            desktop: isNewVisitor && device === "desktop" ? 1 : 0,
            mobile: isNewVisitor && device === "mobile" ? 1 : 0,
          },
        },
        { upsert: true },
      ),
    ];

    if (isNewVisitor || source !== "Trực tiếp") {
      tasks.push(
        analyticsReferrers.updateOne(
          { _id: `${day}:${source}` },
          { $inc: { views: 1 }, $setOnInsert: { day, source, createdAt: now } },
          { upsert: true },
        ),
      );
    }

    const rawMovie = req.body?.movie as { slug?: unknown; name?: unknown; poster?: unknown; kind?: unknown } | undefined;
    const slug = String(rawMovie?.slug ?? "").trim().toLowerCase();
    if (SLUG_RE.test(slug)) {
      const isWatch = rawMovie?.kind === "watch";
      const name = String(rawMovie?.name ?? "").trim().slice(0, 160);
      const posterRaw = String(rawMovie?.poster ?? "").trim();
      const poster = /^https:\/\/[^\s]+$/.test(posterRaw) ? posterRaw.slice(0, 400) : "";

      const movieMeta: Record<string, string> = {};
      if (name) movieMeta.name = name;
      if (poster) movieMeta.poster = poster;

      tasks.push(
        analyticsMovies.updateOne(
          { _id: slug },
          {
            $inc: { views: 1, watchViews: isWatch ? 1 : 0 },
            $set: { lastViewedAt: now, ...movieMeta },
          },
          { upsert: true },
        ),
        analyticsMovieDaily.updateOne(
          { _id: `${day}:${slug}` },
          {
            $inc: { views: 1, watchViews: isWatch ? 1 : 0 },
            ...(Object.keys(movieMeta).length ? { $set: movieMeta } : {}),
            $setOnInsert: { day, slug, createdAt: now },
          },
          { upsert: true },
        ),
      );
    }

    await Promise.all(tasks);
  } catch (err) {
    console.error("[analytics/hit]", err instanceof Error ? err.message : err);
  }

  res.status(204).end();
});

/**
 * POST /api/analytics/ping
 * Nhịp tim định kỳ mỗi ~4 phút để đếm chính xác số người đang online trong 5 phút gần nhất.
 */
analyticsRouter.post("/ping", async (req, res) => {
  const ua = String(req.headers["user-agent"] ?? "");
  if (!ua || BOT_UA_RE.test(ua)) {
    res.status(204).end();
    return;
  }

  const path = cleanPath(req.body?.path);
  if (path.startsWith("/quan-tri")) {
    res.status(204).end();
    return;
  }

  try {
    const now = new Date();
    const day = vnDay(0);
    const device = detectDevice(ua);
    const visitorHash = visitorHashOf(req, ua, day);
    const { analyticsDaily, analyticsVisitors } = await collections();

    const visitorRes = await analyticsVisitors.updateOne(
      { _id: `${day}:${visitorHash}` },
      {
        $set: { lastSeenAt: now, lastPath: path, device },
        $setOnInsert: { day, visitorHash },
      },
      { upsert: true },
    );
    if (visitorRes.upsertedCount === 1) {
      await analyticsDaily.updateOne(
        { _id: day },
        {
          $inc: {
            views: 1,
            uniqueVisitors: 1,
            desktop: device === "desktop" ? 1 : 0,
            mobile: device === "mobile" ? 1 : 0,
          },
        },
        { upsert: true },
      );
    }
  } catch (err) {
    console.error("[analytics/ping]", err instanceof Error ? err.message : err);
  }

  res.status(204).end();
});

/**
 * GET /api/analytics/stats?range=today|7d|30d|all
 * Chỉ quản trị viên mới xem được.
 */
analyticsRouter.get("/stats", requireAdmin, async (req, res) => {
  const rawRange = String(req.query.range ?? "7d");
  const range: AnalyticsRange = VALID_RANGES.has(rawRange) ? (rawRange as AnalyticsRange) : "7d";

  const today = vnDay(0);
  const days7 = recentVnDays(7);
  const days30 = recentVnDays(30);
  const days7Set = new Set(days7);
  const rangeDays = range === "today" ? [today] : range === "7d" ? days7 : days30;
  const fiveMinAgo = new Date(Date.now() - 5 * 60_000);

  const { analyticsDaily, analyticsVisitors, analyticsMovies, analyticsMovieDaily, analyticsReferrers } =
    await collections();

  const [onlineRows, totalAgg, recentDailyDocs, referrerRows, topMovies] = await Promise.all([
    analyticsVisitors
      .aggregate<{ _id: "desktop" | "mobile"; count: number }>([
        { $match: { lastSeenAt: { $gte: fiveMinAgo } } },
        { $group: { _id: "$device", count: { $sum: 1 } } },
      ])
      .toArray(),

    analyticsDaily
      .aggregate<{ views: number; uniqueVisitors: number; desktop: number; mobile: number }>([
        {
          $group: {
            _id: null,
            views: { $sum: "$views" },
            uniqueVisitors: { $sum: "$uniqueVisitors" },
            desktop: { $sum: "$desktop" },
            mobile: { $sum: "$mobile" },
          },
        },
      ])
      .toArray(),

    analyticsDaily.find({ _id: { $in: days30 } }).toArray(),

    analyticsReferrers
      .aggregate<{ _id: string; views: number }>([
        { $match: { day: { $in: rangeDays } } },
        { $group: { _id: "$source", views: { $sum: "$views" } } },
        { $sort: { views: -1 } },
        { $limit: 10 },
      ])
      .toArray(),

    range === "all"
      ? analyticsMovies
          .find()
          .sort({ views: -1 })
          .limit(15)
          .toArray()
          .then((docs) =>
            docs.map((d) => ({
              slug: d._id,
              name: d.name || d._id,
              poster: d.poster,
              views: d.views,
              watchViews: d.watchViews,
            })),
          )
      : analyticsMovieDaily
          .aggregate<{ _id: string; name?: string; poster?: string; views: number; watchViews: number }>([
            { $match: { day: { $in: rangeDays } } },
            { $sort: { createdAt: 1 } },
            {
              $group: {
                _id: "$slug",
                name: { $last: "$name" },
                poster: { $last: "$poster" },
                views: { $sum: "$views" },
                watchViews: { $sum: "$watchViews" },
              },
            },
            { $sort: { views: -1 } },
            { $limit: 15 },
          ])
          .toArray()
          .then((docs) =>
            docs.map((d) => ({
              slug: d._id,
              name: d.name || d._id,
              poster: d.poster,
              views: d.views,
              watchViews: d.watchViews,
            })),
          ),
  ]);

  const onlineByDevice = { desktop: 0, mobile: 0 };
  for (const r of onlineRows) {
    if (r._id === "desktop") onlineByDevice.desktop = r.count;
    else if (r._id === "mobile") onlineByDevice.mobile = r.count;
  }
  const onlineNow = onlineByDevice.desktop + onlineByDevice.mobile;

  const byDay = new Map(recentDailyDocs.map((d) => [d._id, d]));
  const daily = days30.map((date) => {
    const doc = byDay.get(date);
    return {
      date,
      views: doc?.views ?? 0,
      uniqueVisitors: doc?.uniqueVisitors ?? 0,
      desktop: doc?.desktop ?? 0,
      mobile: doc?.mobile ?? 0,
    };
  });

  const sumDays = (rows: typeof daily) =>
    rows.reduce(
      (acc, r) => ({
        views: acc.views + r.views,
        uniqueVisitors: acc.uniqueVisitors + r.uniqueVisitors,
        desktop: acc.desktop + r.desktop,
        mobile: acc.mobile + r.mobile,
      }),
      { views: 0, uniqueVisitors: 0, desktop: 0, mobile: 0 },
    );

  const todayRow = daily[daily.length - 1] ?? { views: 0, uniqueVisitors: 0, desktop: 0, mobile: 0 };
  const last7dSum = sumDays(daily.filter((d) => days7Set.has(d.date)));
  const last30dSum = sumDays(daily);
  const allSum = totalAgg[0] ?? { views: 0, uniqueVisitors: 0, desktop: 0, mobile: 0 };

  const activeDeviceSource =
    range === "today" ? todayRow : range === "7d" ? last7dSum : range === "30d" ? last30dSum : allSum;

  res.set("Cache-Control", "no-store").json({
    range,
    onlineNow,
    onlineByDevice,
    summary: {
      today: { views: todayRow.views, uniqueVisitors: todayRow.uniqueVisitors },
      last7d: { views: last7dSum.views, uniqueVisitors: last7dSum.uniqueVisitors },
      last30d: { views: last30dSum.views, uniqueVisitors: last30dSum.uniqueVisitors },
      total: { views: allSum.views, uniqueVisitors: allSum.uniqueVisitors },
    },
    daily,
    devices: {
      desktop: activeDeviceSource.desktop,
      mobile: activeDeviceSource.mobile,
    },
    referrers: referrerRows.map((r) => ({ source: r._id, views: r.views })),
    topMovies,
    generatedAt: new Date().toISOString(),
  });
});
