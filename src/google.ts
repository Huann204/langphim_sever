import { randomBytes } from "node:crypto";

/*
 * Đăng nhập Google theo chuẩn OAuth 2.0 (Authorization Code + PKCE), không dùng thư viện ngoài.
 * Cần biến môi trường GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET (tạo ở Google Cloud Console).
 */

export const OAUTH_COOKIE = "lp_google_oauth";

export function googleConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Trang web người dùng mở (giao diện React) */
export const appUrl = () => (process.env.APP_URL || "http://localhost:5173").replace(/\/$/, "");

/** Địa chỉ công khai của máy chủ API (tự suy ra https://api.<domain> từ APP_URL nếu không đặt API_PUBLIC_URL) */
export function apiPublicUrl(): string {
  const explicit = process.env.API_PUBLIC_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const app = appUrl();
  try {
    const u = new URL(app);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!host || host === "localhost" || !host.includes(".") || /^[\d.:]+$/.test(host)) return app;
    return `${u.protocol}//api.${host}${u.port ? `:${u.port}` : ""}`;
  } catch {
    return app;
  }
}

/** Địa chỉ Google gọi lại (phải khai báo đúng trong Google Cloud Console) */
export const redirectUri = () => `${apiPublicUrl()}/api/auth/google/callback`;

/** Chỉ cho quay lại đường dẫn nội bộ (chặn chuyển hướng sang trang lạ) */
export function safeNext(v: unknown) {
  return typeof v === "string" && v.startsWith("/") && !v.startsWith("//") ? v.slice(0, 500) : "/";
}

export const randomToken = () => randomBytes(32).toString("base64url");

export interface GoogleProfile {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
}

/** Đổi mã ủy quyền lấy access token rồi đọc thông tin người dùng */
export async function fetchGoogleProfile(code: string, verifier: string): Promise<GoogleProfile> {
  const cfg = googleConfig();
  if (!cfg) throw new Error("Chưa cấu hình GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET");

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const token = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!tokenRes.ok || !token.access_token) throw new Error(`Đổi mã Google thất bại: ${token.error ?? tokenRes.status}`);

  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${token.access_token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!infoRes.ok) throw new Error(`Đọc thông tin Google thất bại: ${infoRes.status}`);
  return (await infoRes.json()) as GoogleProfile;
}
