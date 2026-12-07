import { createHash } from "node:crypto";
import { Router } from "express";
import { MongoServerError, ObjectId } from "mongodb";
import {
  cookieSecure,
  cleanEmail,
  cleanName,
  cleanPassword,
  endSession,
  hashPassword,
  publicUser,
  startSession,
  verifyPassword,
  withUser,
} from "../auth.js";
import { collections, type UserDoc } from "../db.js";
import { OAUTH_COOKIE, appUrl, fetchGoogleProfile, googleConfig, randomToken, redirectUri, safeNext } from "../google.js";
import { awardXp, ensureUserXp, vnDay } from "../levels.js";

export const authRouter = Router();

/** GET /api/auth/me → người dùng đang đăng nhập hoặc null */
authRouter.get("/me", withUser, async (_req, res) => {
  const user = res.locals.user;
  if (!user) {
    res.set("Cache-Control", "no-store").json({ user: null });
    return;
  }
  let xp = await ensureUserXp(user).catch(() => user.xp ?? 0);
  const dailyBonus = await awardXp(user._id, "daily", `daily:${vnDay()}`).catch(() => 0);
  xp += dailyBonus;
  res.set("Cache-Control", "no-store").json({ user: publicUser({ ...user, xp }) });
});

/** POST /api/auth/login { email, password } */
authRouter.post("/login", async (req, res) => {
  const email = cleanEmail(req.body?.email);
  const password = String(req.body?.password ?? "");
  const { users } = await collections();
  const user = await users.findOne({ email });
  // Cùng một thông báo cho cả 2 trường hợp để không lộ email nào đã đăng ký
  // Tài khoản tạo bằng Google không có mật khẩu → phải đăng nhập bằng Google
  if (!user || !user.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    res.status(401).json({ error: "Email hoặc mật khẩu không đúng" });
    return;
  }
  await startSession(res, user._id);
  res.json({ user: publicUser(user) });
});

/** POST /api/auth/register { name, email, password } → tạo tài khoản và đăng nhập luôn */
authRouter.post("/register", async (req, res) => {
  const name = cleanName(req.body?.name);
  const email = cleanEmail(req.body?.email);
  const password = cleanPassword(req.body?.password);
  const { users } = await collections();
  const user = { _id: new ObjectId(), email, name, passwordHash: await hashPassword(password), xp: 0, createdAt: new Date() };
  try {
    await users.insertOne(user);
  } catch (err) {
    if (err instanceof MongoServerError && err.code === 11000) {
      res.status(409).json({ error: "Email này đã được đăng ký" });
      return;
    }
    throw err;
  }
  await startSession(res, user._id);
  res.json({ user: publicUser(user) });
});

/** POST /api/auth/logout */
authRouter.post("/logout", async (req, res) => {
  await endSession(req, res);
  res.json({ ok: true });
});

/**
 * POST /api/auth/forgot { email }
 * Chưa có dịch vụ gửi email nên tạm thời chỉ kiểm tra định dạng và trả thành công
 * (luôn trả thành công để không lộ email nào đã đăng ký).
 */
authRouter.post("/forgot", (req, res) => {
  cleanEmail(req.body?.email);
  res.json({ ok: true });
});

/* ---------- Đăng nhập Google ---------- */

/** Thêm ?auth_error=... vào trang quay lại để giao diện báo lỗi */
const withError = (next: string, code: string) => `${next}${next.includes("?") ? "&" : "?"}auth_error=${code}`;
/** Chuyển về một trang của giao diện React */
const toApp = (path: string) => `${appUrl()}${path}`;

/**
 * GET /api/auth/google?next=/duong-dan → chuyển sang trang đăng nhập của Google.
 * Lưu state (chống giả mạo) + PKCE verifier + trang cần quay lại vào cookie ngắn hạn.
 */
authRouter.get("/google", (req, res) => {
  const next = safeNext(req.query.next);
  const cfg = googleConfig();
  if (!cfg) {
    res.redirect(toApp(withError(next, "google_config")));
    return;
  }
  const state = randomToken();
  const verifier = randomToken();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  res.cookie(OAUTH_COOKIE, JSON.stringify({ state, verifier, next }), {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure,
    path: "/api/auth/google",
    maxAge: 600_000,
  });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  res.redirect(url.toString());
});

/**
 * GET /api/auth/google/callback?code=...&state=...
 * Kiểm tra state, đổi mã lấy thông tin Google, tạo / liên kết tài khoản theo email, đặt cookie phiên.
 */
authRouter.get("/google/callback", async (req, res) => {
  const saved: string | undefined = req.cookies?.[OAUTH_COOKIE];
  res.clearCookie(OAUTH_COOKIE, { path: "/api/auth/google" });

  let flow: { state: string; verifier: string; next: string } | null = null;
  try {
    flow = saved ? JSON.parse(saved) : null;
  } catch {
    flow = null;
  }
  const next = safeNext(flow?.next);
  const code = typeof req.query.code === "string" ? req.query.code : "";

  // Người dùng bấm huỷ trên trang Google
  if (req.query.error) return res.redirect(toApp(withError(next, "google_cancel")));
  if (!flow || !code || req.query.state !== flow.state) return res.redirect(toApp(withError(next, "google_state")));

  let target = next;
  try {
    const profile = await fetchGoogleProfile(code, flow.verifier);
    if (!profile.email || !profile.email_verified) {
      target = withError(next, "google_email");
    } else {
      const email = profile.email.toLowerCase();
      const name = (profile.name || email.split("@")[0]).replace(/\s+/g, " ").trim().slice(0, 40);
      const { users } = await collections();

      // Ưu tiên tài khoản đã liên kết Google; chưa có thì nối vào tài khoản cùng email (Google đã xác minh email)
      let user: UserDoc | null = (await users.findOne({ googleId: profile.sub })) ?? (await users.findOne({ email }));
      if (user) {
        await users.updateOne(
          { _id: user._id },
          {
            $set: {
              googleId: profile.sub,
              ...(profile.picture ? { googleAvatar: profile.picture } : {}),
              // Không ghi đè ảnh người dùng đã tự chọn
              ...(profile.picture && !user.avatar ? { avatar: profile.picture } : {}),
            },
          },
        );
      } else {
        user = {
          _id: new ObjectId(),
          email,
          name,
          googleId: profile.sub,
          xp: 0,
          ...(profile.picture ? { avatar: profile.picture, googleAvatar: profile.picture } : {}),
          createdAt: new Date(),
        };
        await users.insertOne(user);
      }
      await startSession(res, user._id);
    }
  } catch (err) {
    console.error("[google]", err);
    target = withError(next, "google_failed");
  }
  res.redirect(toApp(target));
});
