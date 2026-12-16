# Plan: Crypto Paper-Trading & Quant Bot Platform (Spot + Futures)

## Context

Thư mục `D:\code\Quant-Trading System` hiện chỉ có 1 file kế hoạch (`k_ho_ch_x_y_d_ng_tri_n_khai_production_crypto_paper_trading_platform.md`), chưa có code, chưa có git. Mục tiêu: dựng từ đầu nền tảng paper trading crypto real-time, có sổ cái kép, Public API ký HMAC-SHA256 cho bot, chạy 24/7 trên 1 VPS.

Hai quyết định đã chốt với bạn, khác với file gốc:
- **Phạm vi: Spot + Futures ngay từ đầu** (file gốc chỉ có schema Spot) → 7 task làm nối tiếp nhau, không ràng buộc mốc tuần.
- **Database: PostgreSQL 16** thay cho MySQL 8 / SQLite.

## Những điểm sửa so với file gốc

| Vấn đề trong file gốc | Cách làm trong plan này |
| :--- | :--- |
| `ApiKey.secretHash` — đã hash một chiều thì server không thể kiểm tra chữ ký HMAC | Lưu `secretEnc` mã hóa AES-256-GCM bằng master key trong env; secret chỉ hiện 1 lần lúc tạo |
| `clientOrderId @unique` toàn cục — 2 user trùng id sẽ đụng nhau | `@@unique([userId, clientOrderId])` |
| "Tổng LedgerEntry = 0" không đạt được nếu tiền nạp ảo từ hư không | Thêm tài khoản hệ thống theo từng asset: `SYSTEM_MINT`, `SYSTEM_MARKET` (đối ứng khớp lệnh), `SYSTEM_FEE`, `SYSTEM_FUNDING`, `SYSTEM_INSURANCE` |
| Order book Limit nằm trong Redis Sorted Set, yêu cầu khớp < 15ms | Sổ lệnh treo nằm **trong bộ nhớ của engine**, Postgres là nguồn sự thật, khởi động lại thì nạp lại lệnh `OPEN` từ DB. Redis chỉ còn pub/sub giá, rate limit, idempotency lock, leaderboard |
| Không có model Futures | Thêm `Position`, `FundingPayment`, `Liquidation`, `SymbolConfig`; `Account` có thêm `walletType` |
| Build image trên VPS 4GB dễ OOM | Build trên GitHub Actions, đẩy lên GHCR, VPS chỉ `pull` |
| "Deploy không gián đoạn" với engine đơn tiến trình | API/web rolling qua healthcheck; engine chấp nhận ngắt 2–5 giây, lệnh treo được nạp lại từ DB và quét lại theo giá hiện tại |

## Kiến trúc

Monorepo pnpm workspaces:

```
apps/api      NestJS: auth, api-key, ledger, orders, engine (spot + futures), public API, WS gateway
apps/worker   Node.js TS: WebSocket Binance Spot + Futures → chuẩn hóa → Redis pub/sub
apps/web      Next.js App Router + Tailwind + Lightweight Charts
packages/db       schema.prisma, migrations, Prisma client
packages/shared   kiểu dữ liệu chung, cấu hình symbol, hàm ký HMAC, helper Decimal
infra/        Caddyfile, docker-compose.yml, docker-compose.prod.yml, script backup/restore
examples/     bot mẫu Python
load/         kịch bản k6
```

Nguyên tắc cốt lõi:
- **Tiền**: chỉ dùng `Decimal` (Prisma Decimal / decimal.js, cột `NUMERIC(28,10)`), không bao giờ dùng `number`.
- **Ledger**: mỗi biến động tiền là 1 `transactionId` gồm các dòng cộng lại bằng 0 theo từng asset; mỗi dòng có `bucket` (`AVAILABLE`/`LOCKED`). Bảng `LedgerEntry` bất biến, chặn `UPDATE/DELETE` bằng trigger Postgres (migration SQL thô).
- **Đồng thời**: `SELECT ... FOR UPDATE` trên các dòng `Account` theo thứ tự `id` tăng dần (tránh deadlock) bên trong `prisma.$transaction`; thêm mutex theo user trong tiến trình engine.
- **Engine đơn tiến trình** chạy trong `apps/api` (tách module rõ để sau này tách tiến trình nếu cần). Khớp theo giá sàn thật, không khớp giữa các user:
  - `MARKET`: BUY khớp tại best ask, SELL tại best bid, phí taker.
  - `LIMIT`: BUY khớp khi ask ≤ giá đặt, SELL khi bid ≥ giá đặt, khớp toàn bộ tại giá đặt, phí maker. Limit vượt giá thị trường lúc đặt thì khớp ngay như taker.
- **Futures** (USDT-M perpetual, isolated margin, one-way mode, đòn bẩy 1–20x):
  - Ví futures riêng (`walletType = FUTURES`), chuyển tiền Spot ↔ Futures qua ledger.
  - Mark price và funding rate lấy từ stream `@markPrice@1s` của Binance Futures.
  - Thanh lý khi `margin + uPnL ≤ maintenance margin`; engine giữ chỉ mục vị thế theo giá thanh lý, kiểm tra mỗi tick mark price. Phần margin còn lại sau thanh lý vào `SYSTEM_INSURANCE`.
  - Funding mỗi 8 giờ theo rate của Binance, ghi `FundingPayment` + ledger.
  - Hỗ trợ `reduceOnly`; TP/SL để sau.

## Schema Prisma (packages/db/prisma/schema.prisma)

`User`, `RefreshToken`, `ApiKey` (`publicKey`, `secretEnc`, `permissions`, `ipWhitelist`, `lastUsedAt`), `Account` (`userId?`, `systemType?`, `walletType`, `asset`, `available`, `locked`, `version`), `LedgerEntry` (`transactionId`, `accountId`, `bucket`, `amount`, `balanceAfter`, `entryType`, `referenceId`), `Order` (thêm `market` SPOT/FUTURES, `reduceOnly`, `leverage`, `avgFillPrice`), `Trade`, `Position` (`userId`, `symbol`, `qty` có dấu, `entryPrice`, `leverage`, `margin`, `liquidationPrice`, `version`), `FundingPayment`, `Liquidation`, `SymbolConfig` (tick size, lot size, min notional, phí maker/taker, maintenance margin rate, max leverage).

## Trình tự task

Không chia theo tuần: làm xong task nào (đạt tiêu chí xong) thì sang task kế tiếp.

| Task | Việc | Tiêu chí xong |
| :--- | :--- | :--- |
| **1. Nền tảng, Auth, Ledger** | `git init`, monorepo, docker-compose dev (Postgres 16 + Redis 7), schema + migration, Auth JWT + refresh token (Argon2id), CRUD API key, `LedgerService` (post transaction, lock/unlock, transfer), nạp tiền ảo ban đầu | 100 request khóa số dư đồng thời trên 1 tài khoản: không âm, tổng ledger theo asset = 0; unit test ledger xanh |
| **2. Market data + Spot engine** | Worker: WS Binance Spot (`@bookTicker`, `@aggTrade`, kline), reconnect exponential backoff + heartbeat, publish Redis. Engine Spot: market/limit/cancel, phí, idempotency `clientOrderId`, nạp lại sổ lệnh khi khởi động | Tick → khớp limit < 15ms (đo trong tiến trình); gửi trùng `clientOrderId` trả kết quả cũ; `Trade` + `LedgerEntry` đầy đủ |
| **3. Futures lõi** | Worker thêm stream Futures (`@bookTicker`, `@markPrice@1s`); `Position`, đặt đòn bẩy, mở/tăng/giảm/đóng/đảo vị thế, tính entry price, realized PnL, giá thanh lý, chuyển ví Spot ↔ Futures | Bộ test theo bảng: mở–tăng–giảm–đảo vị thế ra đúng entry price, PnL, margin; ledger vẫn cân |
| **4. Thanh lý, funding, đối soát** | Liquidation engine, funding job 8h, leaderboard PnL (Redis sorted set, tính lại từ DB khi khởi động), job đối soát định kỳ (`Account` so với tổng `LedgerEntry`) báo Telegram khi lệch | Test giả lập giá sập: vị thế bị thanh lý đúng giá, số dư không âm; đối soát chạy sạch sau test ngẫu nhiên 10.000 lệnh |
| **5. Public Bot API** | Guard HMAC (`X-API-KEY`, `X-SIGNATURE`, `X-TIMESTAMP`, ký `timestamp+method+path+query+body`, lệch quá 5s thì từ chối, chống replay bằng Redis `SET NX`), quyền READ/TRADE, IP whitelist, rate limit token bucket Redis (20 lệnh/s/user), WebSocket stream giá + sự kiện lệnh/vị thế của user, Swagger, bot mẫu Python | `examples/bot.py` đặt/hủy lệnh spot và futures thành công; request sai chữ ký/quá hạn/vượt rate bị từ chối đúng mã lỗi |
| **6. Frontend** | Đăng nhập/đăng ký, màn hình trade Spot và Futures (biểu đồ nến, sổ giá, form lệnh, lệnh mở, vị thế, đòn bẩy), ví + lịch sử sổ cái, quản lý API key, leaderboard | Giá, lệnh, vị thế cập nhật real-time không cần F5; chạy được trên mobile |
| **7. Prod** | Dockerfile multi-stage (Next.js `standalone`), `docker-compose.prod.yml` có `mem_limit` + healthcheck + log rotation, Caddyfile HTTPS, GitHub Actions (lint/test → build → GHCR → SSH: `prisma migrate deploy` → `compose pull && up -d`), backup `pg_dump` hằng ngày lên Cloudflare R2 + thử restore, Uptime Kuma + Dozzle + cảnh báo Telegram, hardening VPS, k6 | Mỗi VM Azure 1 GB không chạm OOM sau 24h chạy; push `main` tự deploy; k6 (chạy từ máy khác) đạt 100 RPS, P99 < 200ms; restore backup thành công trên máy sạch |

## Cấu hình VPS (Azure for Students)

Chỉ dùng **Azure (gói Student)**, ngân sách còn **~57 USD**. Tôi không mở được link portal của bạn (cần đăng nhập), số liệu dưới lấy từ trang giá công khai; cần đối chiếu lại với blade Free Services trước khi tạo.

### $57 mua được bao nhiêu tháng nếu thuê 1 VM đủ 4 GB

| VM (Linux, pay-as-you-go) | Giá VM/tháng | + IP public (~$3.65, ước tính) | $57 dùng được |
| :--- | :--- | :--- | :--- |
| B2s (2 vCPU / 4 GB), Southeast Asia | ~$38.5 | ~$42 | **~1.3 tháng** |
| B2als_v2 (2 vCPU / 4 GB AMD), Southeast Asia | ~$34.5 | ~$38 | **~1.5 tháng** |
| B2als_v2, Central India (vùng rẻ nhất) | ~$18 | ~$21.6 | **~2.6 tháng** |
| B1ms (1 vCPU / 2 GB) | ~$17.5 | ~$21 | ~2.7 tháng, nhưng thiếu RAM |

Kết luận: trả tiền cho 1 VM 4 GB thì $57 chỉ đủ 1.5–2.5 tháng. Không nên đi hướng này.

### Khuyến nghị: ghép các dịch vụ free, $57 chỉ trả IP → đủ ~12 tháng

Gói Student cho free mỗi tháng 750 giờ **cho từng loại** B1s, B2pts v2 (ARM), B2ats v2 (AMD), cùng 750 giờ Azure Database for PostgreSQL Flexible Server B1ms + 32 GB storage. 750 giờ = chạy 24/7 đúng 1 máy mỗi loại.

| Thành phần | Dịch vụ Azure | Cấu hình | Chi phí |
| :--- | :--- | :--- | :--- |
| VM-A: Caddy + API/Engine + Worker + Redis | **B2ats v2** | 2 vCPU AMD / 1 GB, Ubuntu 24.04, swap 2 GB | Free 750h |
| VM-B: Next.js + Uptime Kuma + Dozzle | **B2pts v2** (ARM64) | 2 vCPU / 1 GB, không cần IP public, đi qua VNet | Free 750h |
| Database | **PostgreSQL Flexible Server B1ms** | 1 vCore / 2 GB / 32 GB, Postgres 16, private access trong VNet, backup tự động | Free 750h |
| Ổ đĩa | 2 × Premium SSD **P6 64 GB** | chọn đúng P6 khi tạo VM | Free (cần xác nhận trong blade) |
| IP public | 1 Standard static IPv4 cho VM-A | | ~$3.65/tháng |

Chi phí thực ~$4/tháng → $57 đủ **hơn 12 tháng**, tức bị giới hạn bởi thời hạn free 12 tháng chứ không phải bởi tiền.

`mem_limit` trên VM-A (1 GB): API+Engine 512 MB (`--max-old-space-size=384`), Worker 128 MB, Redis 64 MB (`maxmemory 48mb`), Caddy 64 MB. VM-B: Next.js 384 MB, Uptime Kuma + Dozzle 256 MB.

Hệ quả cho plan:
- Bỏ container Postgres ở prod; `DATABASE_URL` trỏ tới Flexible Server (dev vẫn dùng Postgres trong docker-compose). Prisma pool ≤ 10 vì B1ms giới hạn kết nối.
- Image `apps/web` build `linux/arm64` (buildx trên GitHub Actions); các image khác `linux/amd64`.
- Dòng B là burstable: CPU nền chỉ ~20%/vCPU, chạy tải cao kéo dài sẽ hết credit và bị bóp. Hạ mục tiêu k6 xuống **100 RPS, P99 < 200ms**; mục tiêu tick → khớp < 15ms vẫn giữ (xử lý trong bộ nhớ).
- Nếu sau này cần mạnh hơn: đổi VM-A sang B2als_v2 (resize tại chỗ, không phải dựng lại).

Cần bạn kiểm tra trong blade Free Services trước khi tạo tài nguyên:
1. VPS bạn đang dùng thuộc loại nào. Nếu là B1s thì B2ats v2 và B2pts v2 vẫn còn nguyên 750h; nếu nó đang là B2ats v2 thì VM-A phải đổi sang B1s (1 vCPU / 1 GB), chật hơn.
2. Thời hạn free còn lại (12 tháng tính từ lúc kích hoạt/gia hạn gói Student) và có mục P6 disk, PostgreSQL B1ms hay không.
3. Vùng: ưu tiên **Southeast Asia (Singapore)**; **không chọn vùng Mỹ** vì Binance chặn IP Mỹ (HTTP 451). Một số vùng không mở B2ats v2/B2pts v2 cho subscription Student, khi đó thử East Asia hoặc Central India.

Bắt buộc làm ngay khi tạo: đặt **Budget alert $5/tháng** trong Cost Management; NSG chỉ mở 80/443 và 22 (giới hạn theo IP của bạn); SSH bằng key; Postgres không bật public access; Redis không publish cổng.

Nguồn giá: [azurespeed B2als_v2](https://www.azurespeed.com/AzureVmPricing/Standard_B2als_v2), [azurespeed B2s](https://www.azurespeed.com/AzureVmPricing/Standard_B2s), [Azure Hub VM pricing](https://azurehub.org/tools/vm-pricing/), [Azure for Students](https://azure.microsoft.com/free/students/), [Azure free services](https://azure.microsoft.com/en-in/pricing/free-services/).

## Verification

- **Ledger/đồng thời**: test tích hợp (Jest + Postgres thật qua docker-compose) bắn 100 lệnh song song; assert số dư ≥ 0 và `SUM(amount) = 0` theo asset.
- **Engine**: test theo bảng với chuỗi tick giả lập cho spot, futures, thanh lý, funding; đo độ trễ tick → khớp bằng `performance.now()`.
- **API bot**: chạy `examples/bot.py` với môi trường dev; test e2e cho chữ ký sai, timestamp cũ, replay, vượt rate limit.
- **Frontend**: mở app trong trình duyệt, đặt lệnh tay spot + futures, xác nhận cập nhật real-time.
- **Prod**: `docker stats` kiểm tra RAM, k6 từ máy ngoài VPS, tắt thử 1 container để xem cảnh báo Telegram, restore bản backup R2 vào Postgres trống rồi chạy job đối soát.

## Cách thực hiện

Làm lần lượt Task 1 → 7, task nào đạt tiêu chí xong (test xanh) thì chuyển ngay sang task kế tiếp, không dừng chờ theo mốc thời gian. Bắt đầu từ Task 1: `git init`, dựng monorepo, schema, ledger.
