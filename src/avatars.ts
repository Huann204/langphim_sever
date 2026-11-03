/**
 * Bộ "ảnh có sẵn" cho ảnh đại diện (dùng chung cho giao diện và máy chủ), chia thành nhiều gói như RoPhim.
 * Ảnh SVG từ DiceBear (https://www.dicebear.com) — miễn phí, không cần khoá; giấy phép từng kiểu
 * (CC0 hoặc CC BY 4.0) xem trong AVATAR_CREDIT. Máy chủ chỉ chấp nhận đúng các link trong danh sách này.
 *
 * Muốn thêm gói ảnh tự làm: đặt ảnh vào public/avatars/<ten-goi>/ rồi thêm một gói với `images` là các đường dẫn đó.
 */

export interface AvatarPack {
  id: string;
  name: string;
  images: string[];
}

const SEEDS = [
  "Lang", "Tre", "Sen", "Dua", "Mit", "Xoai", "Bap", "Lua", "Cau", "Dinh",
  "Song", "Nui", "Trau", "Ca", "Chim", "Hoa", "Mua", "Gio", "Trang", "Sao",
  "Me", "Bo", "Ong", "Ba", "Chu",
];
const BACKGROUNDS = ["b6e3f4", "c0aede", "d1d4f9", "ffd5dc", "ffdfbf"];

const dicebear = (style: string, seed: string, i: number) =>
  `https://api.dicebear.com/9.x/${style}/svg?seed=${seed}&backgroundColor=${BACKGROUNDS[i % BACKGROUNDS.length]}`;

/** Gói dùng một kiểu vẽ DiceBear; `salt` đổi hạt giống để các gói cùng tên làng không ra ảnh giống nhau */
const pack = (id: string, name: string, style: string, salt = ""): AvatarPack => ({
  id,
  name,
  images: SEEDS.map((seed, i) => dicebear(style, `${seed}${salt}`, i)),
});

export const AVATAR_PACKS: AvatarPack[] = [
  // Gói đầu giữ nguyên các ảnh đã dùng trước đây (cùng seed, cùng màu nền)
  pack("phieu-luu", "Phiêu Lưu Ký", "adventurer"),
  pack("tuoi-roi", "Mặt Tươi Rói", "big-smile", "1"),
  pack("doi-thuong", "Dân Chơi Đời Thường", "avataaars", "2"),
  pack("tieu-thu", "Tiểu Thư Ngọt Ngào", "lorelei", "3"),
  pack("net-chi", "Nét Vẽ Chì", "notionists", "4"),
  pack("toi-gian", "Tối Giản Mà Chất", "micah", "5"),
  pack("bieu-cam", "Biểu Cảm Lầy Lội", "fun-emoji", "6"),
  pack("pixel", "Pixel Hoài Cổ", "pixel-art", "7"),
  pack("nguoi-may", "Người Máy Vui Vẻ", "bottts", "8"),
  pack("ngon-tay", "Ngón Cái Thần Thánh", "thumbs", "9"),
];

/** Toàn bộ ảnh hợp lệ (máy chủ dùng để kiểm tra) */
export const AVATAR_PRESETS: string[] = AVATAR_PACKS.flatMap((p) => p.images);

export const AVATAR_CREDIT = "Ảnh từ DiceBear (giấy phép CC0 / CC BY 4.0 theo từng kiểu)";

export const GENDERS = [
  { value: "male", label: "Nam" },
  { value: "female", label: "Nữ" },
  { value: "unknown", label: "Không xác định" },
] as const;

export type Gender = (typeof GENDERS)[number]["value"];
