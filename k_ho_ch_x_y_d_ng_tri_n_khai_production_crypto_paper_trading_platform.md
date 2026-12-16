# Kế hoạch Xây dựng & Triển khai Production: Crypto Paper-Trading & Quant Bot Platform

**Mục tiêu:** Xây dựng nền tảng giao dịch crypto giả lập thời gian thực (Spot/Futures Paper Trading) tích hợp hệ thống Sổ cái kép (Double-Entry Ledger) và Public API chuẩn `HMAC-SHA256` cho phép người dùng cắm bot tự động, đóng gói thành sản phẩm hoàn chỉnh chạy 24/7 trên VPS (tối ưu cho cấu hình 2 vCPU / 4GB RAM).

---

## 1. Kiến trúc Hệ thống & Tech Stack

* **Edge & Reverse Proxy:** **Caddy** (tự động cấp/gia hạn SSL Let's Encrypt, nén Brotli/Gzip, rate limit cơ bản ở tầng edge).
* **Backend Core & Matching Engine:** **NestJS (TypeScript)** — xử lý Auth, Quản lý API Key, Sổ cái kép và khớp lệnh Limit/Market.
* **Market Data Worker:** **Node.js (TypeScript)** hoặc **Go** — duy trì kết nối WebSocket tới Binance/Bybit Public Stream (`@bookTicker`, `@aggTrade`), chuẩn hóa tick giá và phát tán qua Redis.
* **ORM, Database & Cache:**
  * **Prisma ORM:** Quản lý schema, migrations, type-safe queries và Interactive Transactions (`prisma.$transaction`).
  * **Database Engine (MySQL 8 hoặc SQLite WAL mode):** Lưu trữ dữ liệu giao dịch, tài khoản, sổ cái bất biến với cơ chế khóa đồng thời (`SELECT ... FOR UPDATE` qua `prisma.$queryRaw` hoặc Optimistic Concurrency Control).
  * **Redis 7:** Pub/Sub luồng giá real-time, lưu trữ Idempotency lock, Rate Limiting (Token Bucket) và bảng xếp hạng PnL (Sorted Sets).
* **Frontend:** **Next.js (App Router) + TailwindCSS + TradingView Lightweight Charts** (biểu đồ nến real-time, sổ lệnh, dashboard quản lý API Key & PnL).
* **DevOps & Observability:** Docker Compose (Multi-stage build), GitHub Actions (CI/CD), Uptime Kuma / Dozzle, Telegram Bot Alerting, Cloudflare R2 / S3 (Off-site DB Backup).

---

## 2. Thiết kế Core Logic & Prisma Schema

### Nguyên tắc Sổ cái Kép (Double-Entry Ledger)
Không cập nhật trực tiếp cột số dư một cách rời rạc. Mọi biến động tiền (nạp tiền ảo ban đầu, khóa ký quỹ khi đặt lệnh, khớp lệnh, trả phí giao dịch) đều được bọc trong `prisma.$transaction()` để ghi thành 2 dòng đối ứng trong bảng `LedgerEntry` (một dòng âm ở tài khoản nguồn, một dòng dương ở tài khoản đích).

### Cấu trúc Model Chính (`schema.prisma`)
1. **`User`**: `id`, `email`, `passwordHash` (Argon2/PBKDF2), `createdAt`.
2. **`ApiKey`**: `id`, `userId`, `publicKey`, `secretHash`, `permissions` (`READ`, `TRADE`), `ipWhitelist`, `createdAt`.
3. **`Account`**: `id`, `userId`, `asset` (`USDT`, `BTC`, `ETH`), `availableBalance` (`Decimal @db.Decimal(20, 8)`), `lockedBalance` (`Decimal @db.Decimal(20, 8)`), `version` (Optimistic Lock).
4. **`LedgerEntry`**: `id`, `transactionId`, `accountId`, `amount` (`Decimal @db.Decimal(20, 8)`), `balanceAfter` (`Decimal @db.Decimal(20, 8)`), `entryType` (`DEPOSIT`, `ORDER_LOCK`, `TRADE_SETTLE`, `FEE`), `referenceId`, `createdAt`.
5. **`Order`**: `id`, `clientOrderId` (`@unique` - Idempotency Key), `userId`, `symbol` (`BTCUSDT`), `side` (`BUY`/`SELL`), `type` (`LIMIT`/`MARKET`), `price`, `quantity`, `filledQuantity`, `status` (`OPEN`, `PARTIALLY_FILLED`, `FILLED`, `CANCELED`), `createdAt`.
6. **`Trade`**: `id`, `orderId`, `userId`, `symbol`, `price`, `quantity`, `fee`, `realizedPnl`, `executedAt`.

---

## 3. Lộ trình Thực hiện Chi tiết (4 Tuần)

| Giai đoạn | Hạng mục công việc | Tiêu chí hoàn thành (Definition of Done) |
| :--- | :--- | :--- |
| **Tuần 1: Core Ledger & Auth** | • Khởi tạo monorepo (Backend NestJS, Worker, Frontend Next.js).<br>• Thiết kế `schema.prisma` và chạy `prisma migrate` cho 6 model lõi.<br>• Xây dựng luồng Auth (JWT + Refresh Token) và trang tạo `API_KEY` / `API_SECRET`.<br>• Viết module chuyển tiền nội bộ & khóa số dư (`available` $\rightarrow$ `locked`) dùng `prisma.$transaction` kết hợp Pessimistic/Optimistic Locking. | • Chạy test script bắn 100 request đặt lệnh cùng lúc trên 1 tài khoản: số dư không bao giờ âm, tổng `LedgerEntry` luôn bằng 0.<br>• Gửi trùng `clientOrderId` trả về đúng kết quả cũ mà không trừ tiền lần 2. |
| **Tuần 2: Market Stream & Matching** | • Viết Market Data Worker kết nối WebSocket sàn (tự động reconnect với Exponential Backoff khi rớt mạng).<br>• Đẩy giá Best Bid/Ask vào Redis Pub/Sub.<br>• Xây dựng Matching Engine: khớp ngay lập tức lệnh `MARKET` theo giá thị trường; lưu lệnh `LIMIT` vào Redis Sorted Set (Order Book nội bộ) và tự động khớp khi giá stream chạm mức giá đặt.<br>• Tính toán phí Maker/Taker và cập nhật bảng xếp hạng PnL. | • Độ trễ từ lúc nhận tick giá từ sàn đến lúc khớp lệnh Limit treo trên hệ thống dưới 15ms.<br>• Lịch sử khớp lệnh ghi đầy đủ vào `Trade` và `LedgerEntry` qua Prisma. |
| **Tuần 3: Public Bot API & Frontend** | • Xây dựng Guard xác thực chữ ký `HMAC-SHA256` qua header `X-API-KEY`, `X-SIGNATURE`, `X-TIMESTAMP` (từ chối request trễ quá 5 giây để chống Replay Attack).<br>• Tích hợp Redis Rate Limiter (ví dụ: tối đa 20 lệnh/giây/user).<br>• Xây dựng UI Next.js: biểu đồ TradingView real-time, form đặt lệnh tay, bảng theo dõi lệnh mở, lịch sử sổ cái và bảng xếp hạng Leaderboard. | • Viết được 1 file script Python mẫu gọi vào API để đặt/hủy lệnh tự động thành công.<br>• Giao diện cập nhật giá và trạng thái khớp lệnh real-time qua WebSocket/SSE không cần F5. |
| **Tuần 4: Đóng gói Prod & Deploy VPS** | • Viết `Dockerfile` multi-stage tối ưu dung lượng (chỉ copy `node_modules/.prisma` và bản build).<br>• Cấu hình `docker-compose.prod.yml` giới hạn RAM cứng (`mem_limit`) cho Database, Redis và các app.<br>• Trỏ domain về VPS, cấu hình `Caddyfile` bật HTTPS tự động.<br>• Thiết lập GitHub Actions CI/CD (test $\rightarrow$ `prisma migrate deploy` $\rightarrow$ build image $\rightarrow$ SSH deploy).<br>• Cài cronjob backup DB lên Cloudflare R2 và gắn cảnh báo Telegram khi container down. | • Hệ thống chạy ổn định trên VPS 4GB RAM (tổng RAM tiêu thụ dưới 2.5GB).<br>• Push code lên nhánh `main` tự động chạy migration và deploy không gián đoạn dịch vụ.<br>• Chạy load test `k6` đạt tối thiểu 300 RPS ổn định với P99 latency < 100ms. |

---

## 4. Phân bổ Tài nguyên trên VPS (4GB RAM)

Để tránh lỗi Out-Of-Memory (OOM Killer) trên VPS, cấu hình giới hạn tài nguyên trong `docker-compose.prod.yml` theo mức trần sau:

* **Database (MySQL 8):** `1.0 GB` RAM (tinh chỉnh `innodb_buffer_pool_size = 512M`). *(Nếu dùng SQLite WAL mode với Prisma thì chỉ tốn ~100MB RAM, dư thêm tài nguyên cho Backend).*
* **Backend API + Matching Engine (NestJS + Prisma):** `800 MB` RAM.
* **Next.js Frontend:** `512 MB` RAM.
* **Market Data Worker:** `256 MB` RAM.
* **Redis 7:** `256 MB` RAM (cấu hình `maxmemory 200mb`, `maxmemory-policy noeviction` để không mất dữ liệu lệnh treo).
* **Caddy + Monitoring (Uptime Kuma / Dozzle):** `256 MB` RAM.
* **Hệ điều hành & Buffer dự phòng:** `~900 MB` RAM (kèm tạo thêm `2GB` Swap file trên ổ cứng VPS).