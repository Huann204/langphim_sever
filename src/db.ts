import { MongoClient, type Collection, type Db, type ObjectId } from "mongodb";

/*
 * Kết nối MongoDB dùng chung cho cả ứng dụng (mở một lần khi có request đầu tiên).
 * Cần biến môi trường MONGODB_URI; tên database lấy từ MONGODB_DB (mặc định "langphim").
 */

export interface UserDoc {
  _id: ObjectId;
  email: string;
  name: string;
  /** Không có với tài khoản chỉ đăng nhập bằng Google */
  passwordHash?: string;
  /** Mã người dùng Google ("sub") khi đã liên kết Google */
  googleId?: string;
  /** Ảnh đại diện đang dùng (ảnh có sẵn hoặc ảnh Google) */
  avatar?: string;
  /** Ảnh từ tài khoản Google, để người dùng chọn lại được */
  googleAvatar?: string;
  gender?: "male" | "female" | "unknown";
  /** Lần cuối mở chuông thông báo: thông báo chung đăng sau mốc này là "chưa đọc" */
  notificationsReadAt?: Date;
  /** Điểm kinh nghiệm (XP) dùng để tính cấp độ (Lv.1 trở lên) */
  xp?: number;
  createdAt: Date;
}

export interface SessionDoc {
  /** sha256 của token trong cookie (không lưu token gốc) */
  _id: string;
  userId: ObjectId;
  expiresAt: Date;
}

export interface CommentDoc {
  _id: ObjectId;
  movieSlug: string;
  kind: "comment" | "review";
  /** null với bình luận gốc, có giá trị với phản hồi */
  parentId: ObjectId | null;
  userId: ObjectId;
  userName: string;
  userAvatar?: string;
  content: string;
  spoiler: boolean;
  episode?: string;
  rating?: number;
  up: number;
  down: number;
  createdAt: Date;
}

export interface VoteDoc {
  /** `${commentId}:${userId}` để mỗi người chỉ có 1 lượt bình chọn mỗi bình luận */
  _id: string;
  commentId: ObjectId;
  userId: ObjectId;
  value: 1 | -1;
}

export interface ReportDoc {
  _id?: ObjectId;
  commentId: ObjectId;
  userId: ObjectId;
  reason: string;
  createdAt: Date;
}

/** Phim yêu thích của một người dùng (mỗi người mỗi phim một bản ghi) */
export interface FavoriteDoc {
  _id?: ObjectId;
  userId: ObjectId;
  slug: string;
  name: string;
  originName?: string;
  poster: string;
  year?: number;
  quality?: string;
  episodeCurrent?: string;
  savedAt: Date;
}

/** Phim đang xem dở (mục "Xem tiếp"): tập gần nhất và vị trí đang xem */
export interface HistoryDoc {
  _id?: ObjectId;
  userId: ObjectId;
  slug: string;
  name: string;
  originName?: string;
  poster: string;
  backdrop?: string;
  serverId: string;
  episodeSlug: string;
  episodeName: string;
  position: number;
  duration: number;
  updatedAt: Date;
}

/** Vị trí đã xem của từng tập (để xem lại tập cũ vẫn tiếp tục đúng chỗ) */
export interface ProgressDoc {
  _id?: ObjectId;
  userId: ObjectId;
  slug: string;
  episodeSlug: string;
  position: number;
  updatedAt: Date;
}

/**
 * Thông báo riêng của một người: có người trả lời trong chuỗi bình luận họ viết / tham gia.
 * Gộp: mỗi người chỉ có một thông báo CHƯA ĐỌC cho mỗi chuỗi, trả lời mới thì cập nhật thông báo đó.
 */
export interface NotificationDoc {
  _id: ObjectId;
  /** Người nhận */
  userId: ObjectId;
  type: "reply";
  movieSlug: string;
  movieName?: string;
  /** Bình luận gốc của chuỗi và phản hồi mới nhất */
  commentId: ObjectId;
  replyId: ObjectId;
  /** Người nhận là người viết bình luận gốc (không có ở bản ghi cũ: coi là true) */
  own?: boolean;
  /** Người trả lời mới nhất */
  fromName: string;
  fromAvatar?: string;
  /** Những người đã trả lời (gộp trong thông báo này) */
  fromUserIds?: ObjectId[];
  /** Vài chữ đầu của phản hồi mới nhất */
  excerpt: string;
  read: boolean;
  /** Lúc có phản hồi mới nhất */
  createdAt: Date;
}

/** Phòng xem chung (đồng bộ video + chat chạy trên máy chủ realtime, xem rooms.ts) */
export interface RoomDoc {
  _id: ObjectId;
  hostId: ObjectId;
  hostName: string;
  hostAvatar?: string;
  title: string;
  movie: { slug: string; name: string; originName?: string; poster: string; backdrop?: string; year?: number };
  /** Tập + server đang chiếu (chủ phòng đổi tập thì máy chủ realtime báo về) */
  serverId: string;
  episodeSlug: string;
  episodeName: string;
  /** Giờ bắt đầu chiếu (tạo phòng chiếu ngay thì là lúc tạo) */
  startAt: Date;
  /** public: hiện trong danh sách; private: chỉ ai có link */
  visibility: "public" | "private";
  /** Số người đang xem / cao nhất (máy chủ realtime báo về) */
  viewers?: number;
  peak?: number;
  /** Lần cuối còn người xem */
  lastActiveAt?: Date;
  /** Chủ phòng bấm kết thúc */
  endedAt?: Date;
  /** Những người bấm "Nhắc" và lúc đã gửi nhắc */
  reminders?: ObjectId[];
  remindedAt?: Date;
  createdAt: Date;
}

/** Thông báo riêng: phòng mình bấm "Nhắc" đã tới giờ chiếu */
export interface RoomNotificationDoc {
  _id?: ObjectId;
  userId: ObjectId;
  roomId: ObjectId;
  title: string;
  body: string;
  read: boolean;
  createdAt: Date;
}

/** Thông báo chung do quản trị viên đăng, ai vào web cũng thấy */
export interface AnnouncementDoc {
  _id: ObjectId;
  title: string;
  content: string;
  /** Link khi bấm vào (đường dẫn trong web hoặc https://...) */
  link?: string;
  createdAt: Date;
}

/** Thống kê truy cập gộp theo ngày (UTC+7): YYYY-MM-DD */
export interface AnalyticsDailyDoc {
  _id: string;
  views: number;
  uniqueVisitors: number;
  desktop: number;
  mobile: number;
}

/** Khách truy cập theo ngày (đếm khách duy nhất trong ngày & số người đang online 5 phút gần nhất) */
export interface AnalyticsVisitorDoc {
  /** `${day}:${visitorHash}` */
  _id: string;
  day: string;
  visitorHash: string;
  lastPath: string;
  device: "desktop" | "mobile";
  lastSeenAt: Date;
}

/** Tổng lượt xem từng phim toàn thời gian */
export interface AnalyticsMovieDoc {
  /** Slug phim */
  _id: string;
  name?: string;
  poster?: string;
  views: number;
  watchViews: number;
  lastViewedAt: Date;
}

/** Lượt xem từng phim theo ngày (để lọc Top phim Hôm nay / 7 ngày / 30 ngày) */
export interface AnalyticsMovieDailyDoc {
  /** `${day}:${slug}` */
  _id: string;
  day: string;
  slug: string;
  name?: string;
  poster?: string;
  views: number;
  watchViews: number;
  createdAt: Date;
}

/** Nguồn truy cập (referrer) theo ngày */
export interface AnalyticsReferrerDoc {
  /** `${day}:${source}` */
  _id: string;
  day: string;
  source: string;
  views: number;
  createdAt: Date;
}

/** Nhật ký cộng điểm kinh nghiệm (chống cộng trùng & tính giới hạn ngày) */
export interface XpEventDoc {
  _id: string;
  userId: ObjectId;
  kind: "comment" | "review" | "watch" | "upvote" | "daily";
  amount: number;
  day: string;
  createdAt: Date;
}

let mongo: Promise<{ client: MongoClient; db: Db }> | undefined;

async function connect() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("Thiếu biến môi trường MONGODB_URI");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);

  // Tạo index một lần (bỏ qua nếu đã có)
  await Promise.all([
    db.collection<UserDoc>("users").createIndex({ email: 1 }, { unique: true }),
    db.collection<UserDoc>("users").createIndex({ googleId: 1 }, { unique: true, sparse: true }),
    // Phiên hết hạn tự xoá
    db.collection<SessionDoc>("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection<CommentDoc>("comments").createIndex({ movieSlug: 1, kind: 1, parentId: 1, createdAt: -1 }),
    db.collection<CommentDoc>("comments").createIndex({ kind: 1, parentId: 1, createdAt: -1 }),
    db.collection<CommentDoc>("comments").createIndex({ kind: 1, parentId: 1, up: -1, createdAt: -1 }),
    db.collection<CommentDoc>("comments").createIndex({ parentId: 1, createdAt: 1 }),
    db.collection<VoteDoc>("votes").createIndex({ commentId: 1 }),
    db.collection<ReportDoc>("reports").createIndex({ commentId: 1 }),
    db.collection<FavoriteDoc>("favorites").createIndex({ userId: 1, slug: 1 }, { unique: true }),
    db.collection<FavoriteDoc>("favorites").createIndex({ userId: 1, savedAt: -1 }),
    db.collection<FavoriteDoc>("favorites").createIndex({ slug: 1, savedAt: -1 }),
    db.collection<HistoryDoc>("history").createIndex({ userId: 1, slug: 1 }, { unique: true }),
    db.collection<HistoryDoc>("history").createIndex({ userId: 1, updatedAt: -1 }),
    db.collection<ProgressDoc>("progress").createIndex({ userId: 1, slug: 1, episodeSlug: 1 }, { unique: true }),
    db.collection<ProgressDoc>("progress").createIndex({ userId: 1, updatedAt: -1 }),
    db.collection<NotificationDoc>("notifications").createIndex({ userId: 1, createdAt: -1 }),
    // Tìm thông báo chưa đọc của một chuỗi để gộp
    db.collection<NotificationDoc>("notifications").createIndex({ userId: 1, commentId: 1, read: 1 }),
    // Thông báo riêng tự xoá sau 90 ngày
    db.collection<NotificationDoc>("notifications").createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 }),
    db.collection<AnnouncementDoc>("announcements").createIndex({ createdAt: -1 }),
    db.collection<RoomDoc>("rooms").createIndex({ visibility: 1, createdAt: -1 }),
    db.collection<RoomDoc>("rooms").createIndex({ hostId: 1, createdAt: -1 }),
    db.collection<RoomNotificationDoc>("room_notifications").createIndex({ userId: 1, createdAt: -1 }),
    db.collection<RoomNotificationDoc>("room_notifications").createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 }),
    db.collection<AnalyticsVisitorDoc>("analytics_visitors").createIndex({ lastSeenAt: 1 }, { expireAfterSeconds: 48 * 3600 }),
    db.collection<AnalyticsVisitorDoc>("analytics_visitors").createIndex({ day: 1 }),
    db.collection<AnalyticsMovieDoc>("analytics_movies").createIndex({ views: -1 }),
    db.collection<AnalyticsMovieDailyDoc>("analytics_movie_daily").createIndex({ day: 1, views: -1 }),
    db.collection<AnalyticsMovieDailyDoc>("analytics_movie_daily").createIndex({ createdAt: 1 }, { expireAfterSeconds: 35 * 24 * 3600 }),
    db.collection<AnalyticsReferrerDoc>("analytics_referrers").createIndex({ day: 1, views: -1 }),
    db.collection<AnalyticsReferrerDoc>("analytics_referrers").createIndex({ createdAt: 1 }, { expireAfterSeconds: 35 * 24 * 3600 }),
    db.collection<XpEventDoc>("xp_events").createIndex({ userId: 1, day: 1, kind: 1 }),
    db.collection<XpEventDoc>("xp_events").createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 }),
  ]);
  return { client, db };
}

export async function getDb(): Promise<Db> {
  mongo ??= connect().catch((err) => {
    mongo = undefined; // lần sau thử kết nối lại
    throw err;
  });
  return (await mongo).db;
}

export async function collections() {
  const db = await getDb();
  return {
    users: db.collection<UserDoc>("users") as Collection<UserDoc>,
    sessions: db.collection<SessionDoc>("sessions"),
    comments: db.collection<CommentDoc>("comments"),
    votes: db.collection<VoteDoc>("votes"),
    reports: db.collection<ReportDoc>("reports"),
    favorites: db.collection<FavoriteDoc>("favorites"),
    history: db.collection<HistoryDoc>("history"),
    progress: db.collection<ProgressDoc>("progress"),
    notifications: db.collection<NotificationDoc>("notifications"),
    announcements: db.collection<AnnouncementDoc>("announcements"),
    rooms: db.collection<RoomDoc>("rooms"),
    roomNotifications: db.collection<RoomNotificationDoc>("room_notifications"),
    analyticsDaily: db.collection<AnalyticsDailyDoc>("analytics_daily"),
    analyticsVisitors: db.collection<AnalyticsVisitorDoc>("analytics_visitors"),
    analyticsMovies: db.collection<AnalyticsMovieDoc>("analytics_movies"),
    analyticsMovieDaily: db.collection<AnalyticsMovieDailyDoc>("analytics_movie_daily"),
    analyticsReferrers: db.collection<AnalyticsReferrerDoc>("analytics_referrers"),
    xpEvents: db.collection<XpEventDoc>("xp_events"),
  };
}
