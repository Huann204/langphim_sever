import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextFunction, Request, Response } from "express";
import type { ObjectId } from "mongodb";
import { collections, type UserDoc } from "./db.js";
import { levelFromXp } from "./levels.js";
import { isAdmin } from "./notifications.js";

/*
 * Xác thực:
 * - Mật khẩu băm bằng scrypt + muối ngẫu nhiên (thư viện có sẵn của Node, không cần cài thêm)
 * - Phiên đăng nhập: token ngẫu nhiên trong cookie httpOnly; database chỉ lưu sha256 của token.
 *   Giao diện gọi /api/... cùng tên miền (Vite / Caddy chuyển tiếp sang máy chủ này) nên cookie dùng được bình thường.
 */

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export const SESSION_COOKIE = "lp_session";
const SESSION_DAYS = 30;
export const isProd = process.env.NODE_ENV === "production";
export const cookieSecure = isProd || (process.env.APP_URL?.trim().startsWith("https://") ?? false);

/**
 * Tên miền dùng chung cho cookie phiên (vd ".langphim.online") để gọi thẳng `api.langphim.online`
 * từ `langphim.online` vẫn gửi kèm cookie đăng nhập. Localhost / IP giữ host-only (undefined).
 */
function cookieDomain(): string | undefined {
  const explicit = process.env.COOKIE_DOMAIN?.trim();
  if (explicit) return explicit;
  const raw = process.env.APP_URL?.trim();
  if (!raw) return undefined;
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
    if (!host || host === "localhost" || !host.includes(".") || /^[\d.:]+$/.test(host)) return undefined;
    return `.${host}`;
  } catch {
    return undefined;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt:${salt.toString("base64")}:${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltB64, hashB64] = stored.split(":");
  if (algo !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const sessionToken = (req: Request): string | undefined => req.cookies?.[SESSION_COOKIE];

/** Thông tin người dùng gửi về trình duyệt (không có mật khẩu); `admin`: hiện menu quản trị */
export function publicUser(u: Pick<UserDoc, "_id" | "name" | "email" | "avatar" | "xp">) {
  const xp = Math.max(0, Math.floor(u.xp ?? 0));
  return {
    id: u._id.toHexString(),
    name: u.name,
    email: u.email,
    xp,
    level: levelFromXp(xp),
    ...(u.avatar ? { avatar: u.avatar } : {}),
    ...(isAdmin(u) ? { admin: true } : {}),
  };
}

/** Tạo phiên mới và đặt cookie */
export async function startSession(res: Response, userId: ObjectId) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  const { sessions } = await collections();
  await sessions.insertOne({ _id: sha256(token), userId, expiresAt });
  const domain = cookieDomain();
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure,
    path: "/",
    ...(domain ? { domain } : {}),
    expires: expiresAt,
  });
}

export async function endSession(req: Request, res: Response) {
  const token = sessionToken(req);
  if (token) {
    const { sessions } = await collections();
    await sessions.deleteOne({ _id: sha256(token) });
  }
  const domain = cookieDomain();
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  if (domain) res.clearCookie(SESSION_COOKIE, { path: "/", domain });
}

/** Xoá mọi phiên của người dùng trừ phiên hiện tại (dùng khi đổi mật khẩu) */
export async function endOtherSessions(req: Request, userId: ObjectId) {
  const { sessions } = await collections();
  await sessions.deleteMany({ userId, _id: { $ne: sha256(sessionToken(req) ?? "") } });
}

/** Người dùng của phiên hiện tại, null nếu chưa đăng nhập hoặc phiên hết hạn */
export async function currentUser(req: Request): Promise<UserDoc | null> {
  const token = sessionToken(req);
  if (!token) return null;
  const { sessions, users } = await collections();
  const session = await sessions.findOne({ _id: sha256(token), expiresAt: { $gt: new Date() } });
  if (!session) return null;
  return users.findOne({ _id: session.userId });
}

/* ---------- Middleware ---------- */

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      /** Có sau middleware `withUser` / `requireUser` */
      user: UserDoc | null;
    }
  }
}

/** Đọc người dùng hiện tại vào res.locals.user (null nếu chưa đăng nhập) */
export async function withUser(req: Request, res: Response, next: NextFunction) {
  res.locals.user = await currentUser(req);
  next();
}

/** Bắt buộc đăng nhập: chưa đăng nhập thì trả 401 */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  res.locals.user = await currentUser(req);
  if (!res.locals.user) {
    res.status(401).json({ error: "Vui lòng đăng nhập" });
    return;
  }
  next();
}

/** Người dùng đã qua requireUser */
export const userOf = (res: Response) => res.locals.user!;

/* ---------- Kiểm tra dữ liệu gửi lên ---------- */

/** Lỗi do dữ liệu gửi lên: trả về trình duyệt với mã `status` và thông báo này */
export class InputError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function cleanEmail(v: unknown): string {
  const email = String(v ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) throw new InputError("Email không hợp lệ");
  return email;
}

export function cleanPassword(v: unknown): string {
  const password = String(v ?? "");
  if (password.length < 6) throw new InputError("Mật khẩu phải có ít nhất 6 ký tự");
  if (password.length > 128) throw new InputError("Mật khẩu quá dài");
  return password;
}

export function cleanName(v: unknown): string {
  const name = String(v ?? "").replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 40) throw new InputError("Tên hiển thị cần từ 2 đến 40 ký tự");
  return name;
}

/** Trả lỗi JSON thống nhất cho các API (Express 5 tự chuyển lỗi của hàm async tới đây) */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof InputError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error("[api]", err);
  res.status(500).json({ error: "Máy chủ đang bận, vui lòng thử lại" });
}
