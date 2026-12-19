# EventHub

**EventHub** là nền tảng quản lý sự kiện, bán vé trực tuyến, kiểm soát vào cổng (Check-in QR/IoT) và đối soát thanh toán/hoàn tiền tự động tích hợp **PayOS** và **AI**. Hệ thống được xây dựng theo kiến trúc phân quyền đa vai trò, tối ưu cho khả năng chịu tải cao khi mở bán vé sự kiện.

---

## Tính năng chính

### 1. Khách hàng (Customer)
- **Khám phá & tìm kiếm sự kiện:** Lọc theo danh mục, thời gian, địa điểm (tích hợp bản đồ Leaflet), lưu sự kiện yêu thích và xem thông báo mới nhất.
- **Đặt vé & giữ chỗ thời gian thực:** Chọn phiên sự kiện (Session), chọn khu vực/ghế ngồi trực quan trên sơ đồ ghế 2D/3D, áp dụng mã khuyến mãi và giữ chỗ tạm thời (Ticket Hold) chống đặt trùng.
- **Phòng chờ ảo (Waiting Room):** Tự động kích hoạt hàng đợi khi lưu lượng đặt vé vượt ngưỡng chịu tải, tránh quá tải hệ thống.
- **Thanh toán & quản lý vé:** Tạo mã QR thanh toán tự động qua **PayOS**, xuất vé điện tử kèm mã QR ngay sau khi thanh toán.
- **Hậu mãi linh hoạt:** Phản hồi khi sự kiện dời lịch (chấp nhận lịch mới hoặc yêu cầu hoàn tiền), gửi yêu cầu hoàn vé, khiếu nại và đánh giá sự kiện.

### 2. Ban tổ chức (Organizer)
- **Quản lý sự kiện & phiên bán vé:** Tạo sự kiện đa phiên, cấu hình loại vé, giá vé, mã giảm giá (Promotions) và theo dõi tiến độ bán vé theo thời gian thực.
- **Thiết kế sơ đồ ghế (SeatMap Editor + AI):** Kéo thả thiết kế sơ đồ khu vực/hàng ghế, đổi tên & đánh số hàng loạt; tích hợp **AI YOLO11** tự động nhận diện sơ đồ từ hình ảnh tải lên.
- **Cài đặt Thanh toán & Chi hộ (PayOS):** Cấu hình độc lập **Kênh thu** (nhận tiền bán vé) và **Kênh chi** (hoàn tiền tự động qua Payouts + IP Whitelist), xác thực trực tiếp 3 khóa với PayOS và mã hóa thông tin nhạy cảm bằng **AES-256**.
- **Vận hành & hậu mãi:** Phân quyền nhân viên (Staff), quản lý cổng/thiết bị check-in, xử lý yêu cầu hoàn tiền, tạo yêu cầu dời lịch/hủy sự kiện, quản lý gói dịch vụ (Subscriptions) và xuất báo cáo doanh thu.

### 3. Nhân viên vận hành (Staff)
- **Check-in bằng QR Code:** Quét mã vé trực tiếp bằng camera (`@zxing/browser`), chống quét trùng vé và ghi nhận lịch sử quét theo cổng/thiết bị.
- **Quản lý thiết bị & bán vé tại quầy:** Giám sát trạng thái thiết bị check-in (IoT Live Console), theo dõi lưu lượng vào cổng và hỗ trợ đặt vé trực tiếp (Direct Booking).

### 4. Quản trị viên (Admin / Super Admin)
- **Kiểm duyệt hệ thống:** Phê duyệt hồ sơ Ban tổ chức (có xác thực CCCD) và kiểm duyệt nội dung sự kiện (hỗ trợ đánh giá bằng AI).
- **Quản trị nền tảng:** Quản lý danh mục sự kiện, gói dịch vụ, chính sách nền tảng, giải quyết khiếu nại/tranh chấp và theo dõi phân tích tài chính toàn hệ thống.

### 5. Trợ lý & Dịch vụ AI
- **SeatMap AI (FastAPI + YOLO11):** Nhận diện đối tượng từ ảnh sơ đồ sân khấu/khán đài và tái tạo thành JSON cho `SeatMapEditor`.
- **LLM nội bộ (Ollama / Qwen3):** Hỗ trợ chatbot tư vấn khách hàng, hỗ trợ kiểm duyệt sự kiện, gợi ý nội dung và phân tích tài chính.

---

## Công nghệ sử dụng

| Thành phần | Công nghệ chính |
| :--- | :--- |
| **Frontend** | React 19, Vite 8, Tailwind CSS v4, React Router v7, TanStack Query, Zustand, React Hook Form + Zod, Three.js, Leaflet, Recharts, `@zxing/browser`, ExcelJS |
| **Backend** | Node.js, Express 5, PostgreSQL (`pg`, `pgvector`, Prisma 7), Redis (`redis` v5 kèm In-Memory fallback), JWT & Google OAuth, AES-256-GCM (`fieldCrypto`), PayOS API, Nodemailer, Winston, Jest |
| **AI Service** | Python, FastAPI, Uvicorn, YOLO11 (`seatmap_yolo_best.pt`), Ollama (GGUF / Qwen3-4B LoRA) |
| **Kiểm thử & Hiệu năng** | Jest (Unit/Integration Tests), k6 & kịch bản kiểm thử hiệu năng luồng đặt vé (`test-automation/`) |

---

## Cấu trúc thư mục

```text
EventHub/
├── frontend/          # Ứng dụng web React + Vite (Customer, Organizer, Staff, Admin)
├── backend/           # REST API Express, PostgreSQL, Redis, PayOS, Waiting Room, Auth
├── ai/                # FastAPI YOLO11 SeatMap AI (port 8001) & pipeline fine-tune Ollama
├── test-automation/   # Kịch bản kiểm thử hiệu năng (k6) và kiểm thử tự động
└── README.md
```

---

## Cài đặt & Chạy dự án (Local)

### Yêu cầu môi trường
- **Node.js** >= 18 & **npm**
- **PostgreSQL** (hỗ trợ extension `pgvector`)
- **Redis** (tùy chọn — hệ thống có cơ chế tự chuyển sang In-Memory fallback khi Redis không khả dụng)
- **Python** >= 3.10 & **Ollama** (nếu chạy dịch vụ AI)

### 1. Backend
```bash
cd backend
npm install
# Cấu hình file backend/.env (DATABASE_URL, JWT_*, REDIS_URL, SMTP_*, PAYOS_*, ...)
npm run dev
```

### 2. Frontend
```bash
cd frontend
npm install
# Cấu hình file frontend/.env (VITE_API_URL, ...)
npm run dev
```

### 3. AI Service (Tùy chọn)
```bash
cd ai
pip install -r requirements.txt
# Khởi chạy FastAPI SeatMap AI trên cổng 8001
uvicorn main:app --host 0.0.0.0 --port 8001
```
*(Xem chi tiết hướng dẫn cài đặt Ollama và YOLO11 tại [ai/README.md](./ai/README.md).)*

---

## Kiểm thử

```bash
# Chạy unit test Backend
cd backend
npm test

# Kiểm tra build Production Frontend
cd frontend
npm run build
```
