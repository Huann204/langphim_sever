import express from "express";
import cookieParser from "cookie-parser";
import { errorHandler } from "./auth.js";
import { getDb } from "./db.js";
import { accountRouter } from "./routes/account.js";
import { analyticsRouter } from "./routes/analytics.js";
import { authRouter } from "./routes/auth.js";
import { commentsRouter } from "./routes/comments.js";
import { libraryRouter } from "./routes/library.js";
import { announcementsRouter, notificationsRouter } from "./routes/notifications.js";
import { roomsRouter } from "./routes/rooms.js";

/*
 * Máy chủ API của Làng Phim (giao diện React gọi /api/... cùng tên miền:
 * lúc dev Vite chuyển tiếp /api sang đây, lúc chạy thật Caddy / Nginx làm việc đó).
 */

const app = express();
// Chạy sau proxy: tin địa chỉ / giao thức proxy gửi kèm (cookie `secure`, req.ip)
app.set("trust proxy", 1);
app.disable("x-powered-by");

const ALLOWED_ORIGINS = (() => {
  const origins = new Set<string>(["https://langphim.online", "https://www.langphim.online"]);
  const addUrl = (raw?: string) => {
    if (!raw) return;
    try {
      const u = new URL(raw.trim());
      origins.add(u.origin);
      const host = u.hostname.toLowerCase();
      if (host.includes(".") && host !== "localhost" && !/^[\d.:]+$/.test(host)) {
        const altHost = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
        origins.add(`${u.protocol}//${altHost}${u.port ? `:${u.port}` : ""}`);
      }
    } catch {
      /* bỏ qua URL không hợp lệ */
    }
  };
  addUrl(process.env.APP_URL);
  for (const item of (process.env.CORS_ORIGINS ?? "").split(",")) addUrl(item);
  if (process.env.NODE_ENV !== "production") {
    origins.add("http://localhost:5173");
    origins.add("http://127.0.0.1:5173");
  }
  return origins;
})();

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
    res.status(204).end();
    return;
  }
  next();
});
// rawBody: để kiểm tra chữ ký của máy chủ realtime (routes/rooms.ts)
app.use(
  express.json({
    limit: "50kb",
    verify: (req, _res, buf) => {
      (req as typeof req & { rawBody?: string }).rawBody = buf.toString("utf8");
    },
  }),
);
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});
app.use("/api/auth", authRouter);
app.use("/api/account", accountRouter);
app.use("/api/library", libraryRouter);
app.use("/api/comments", commentsRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/announcements", announcementsRouter);
app.use("/api/rooms", roomsRouter);
app.use("/api/analytics", analyticsRouter);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Không có API này" });
});
app.use(errorHandler);

const port = Number(process.env.PORT) || 4000;
app.listen(port, () => {
  console.log(`[api] http://localhost:${port}`);
  // Kết nối database sẵn (và tạo index) để request đầu tiên không phải chờ
  getDb().catch((err) => console.error("[db]", err instanceof Error ? err.message : err));
});
