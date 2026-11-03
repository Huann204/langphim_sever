# Làng Phim API (Node.js + Express)

Máy chủ cho giao diện React ([langphim-react](../langphim-react)): tài khoản (email + Google), tủ phim
(yêu thích / lịch sử / vị trí đã xem), bình luận + đánh giá, thông báo, quản trị thông báo chung.
Dùng chung MongoDB với bản Next.js nên tài khoản và dữ liệu cũ dùng được luôn.

## Chạy

```bash
npm install
cp .env.example .env   # điền MONGODB_URI, GOOGLE_*, ADMIN_EMAILS
npm run dev            # http://localhost:4000
```

Chạy thật: `npm run build && npm start` (nên chạy bằng pm2 / systemd).

## Kết nối với giao diện

Giao diện gọi `/api/...` **cùng tên miền** (cookie phiên httpOnly, không cần CORS):

- Dev: Vite chuyển tiếp `/api` sang `http://localhost:4000` (xem `vite.config.ts` của langphim-react)
- VPS: Caddy chuyển tiếp `/api/*` sang cổng 4000 (xem `Caddyfile.example` của langphim-react)

`APP_URL` là địa chỉ web người dùng mở (vd `http://localhost:5173`, `https://langphim.online`): dùng cho
đăng nhập Google. Trong Google Cloud Console thêm Authorized redirect URI `<APP_URL>/api/auth/google/callback`.

## API

| | |
|---|---|
| `GET /api/auth/me` · `POST /api/auth/login` · `register` · `logout` · `forgot` | Tài khoản |
| `GET /api/auth/google` → `/api/auth/google/callback` | Đăng nhập Google (OAuth + PKCE) |
| `GET/PATCH /api/account` · `POST /api/account/password` | Hồ sơ, đổi mật khẩu |
| `GET /api/library` · `POST/DELETE /api/library/favorites` · `POST/DELETE /api/library/history` | Tủ phim |
| `GET/POST /api/comments` · `GET /api/comments/my-rating` · `DELETE /api/comments/:id` · `POST /:id/vote` · `POST /:id/report` | Bình luận, đánh giá |
| `GET /api/notifications` · `POST /api/notifications/read` | Chuông thông báo |
| `POST/DELETE /api/announcements` | Thông báo chung (chỉ email trong `ADMIN_EMAILS`) |

## Cấu trúc

- `src/index.ts` — khởi động Express, gắn các router
- `src/auth.ts` — mật khẩu (scrypt), phiên (cookie + sha256 trong DB), middleware `withUser` / `requireUser`, lỗi
- `src/db.ts` — kết nối MongoDB, kiểu dữ liệu, index
- `src/routes/*` — từng nhóm API
