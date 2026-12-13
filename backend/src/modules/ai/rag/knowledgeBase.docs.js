/**
 * Curated EventHub Platform Knowledge Base Documents (Markdown).
 * Used as baseline static KB alongside live PostgreSQL `platform_policy_configs`,
 * `platform_policy_documents`, and public `events`.
 */
const PLATFORM_KB_DOCS = [
  {
    sourceType: 'faq_doc',
    sourceId: 'kb-platform-overview',
    title: 'Giới thiệu nền tảng EventHub',
    metadata: { category: 'platform', visibility: 'PUBLIC', locale: 'vi' },
    content: `# EventHub là gì?
EventHub là nền tảng công nghệ quản lý và phân phối vé sự kiện trực tuyến tại Việt Nam, kết nối Ban tổ chức và khán giả.

## Dành cho khán giả
- Khám phá đa dạng sự kiện: đại nhạc hội, live concert, kịch nghệ, triển lãm và workshop sáng tạo.
- Chọn vị trí ghế trực quan trên sơ đồ ghế thời gian thực (Seat Map).
- Thanh toán nhanh chóng qua VNPay, VietQR và thẻ ngân hàng, nhận vé điện tử mã QR check-in.

## Dành cho Ban tổ chức (Organizer)
- Đăng ký tài khoản và gửi hồ sơ "Trở thành Nhà tổ chức" (Admin phê duyệt trong 24 giờ làm việc).
- Tạo sự kiện, thiết kế sơ đồ ghế (Seat Map Designer), cấu hình hạng vé, suất diễn và quy tắc giữ chỗ.
- Theo dõi doanh thu thời gian thực và yêu cầu rút tiền (Payout) sau khi sự kiện kết thúc.`,
  },
  {
    sourceType: 'faq_doc',
    sourceId: 'kb-waiting-room-and-hold',
    title: 'Phòng chờ ảo (Waiting Room) & Thời gian giữ vé 15 phút',
    metadata: { category: 'booking', visibility: 'PUBLIC', locale: 'vi' },
    content: `# Phòng chờ ảo (Virtual Waiting Room)
Khi lưu lượng truy cập vượt ngưỡng chịu tải an toàn trong các đợt mở bán vé nóng (Flash Sale / High-Traffic), EventHub tự động đưa người dùng vào Hàng chờ ảo theo số thứ tự minh bạch.
- Màn hình phòng chờ hiển thị số thứ tự xếp hàng, thời gian ước tính còn lại và số người đang chờ.
- Không tắt trình duyệt hoặc nhấn F5 liên tục để tránh mất vị trí trong hàng đợi.

# Thời gian giữ chỗ (Seat Hold)
Khi bạn chọn vé và chuyển sang bước thanh toán, hệ thống EventHub tạm giữ ghế/vé trong vòng 15 phút.
- Trong 15 phút này, ghế được khóa an toàn để người khác không chọn trùng.
- Nếu quá 15 phút mà đơn hàng chưa thanh toán thành công, hệ thống tự động giải phóng ghế cho khán giả khác.`,
  },
  {
    sourceType: 'faq_doc',
    sourceId: 'kb-seating-rules',
    title: 'Quy tắc chọn chỗ ngồi & Chống để trống 1 ghế lẻ',
    metadata: { category: 'seating', visibility: 'PUBLIC', locale: 'vi' },
    content: `# Quy tắc chỗ ngồi trên EventHub
Tùy cấu hình của Ban tổ chức, sự kiện có sơ đồ ghế có thể áp dụng các quy tắc sau:
- Ghế ngồi liền kề: Khi đặt từ 2 vé trở lên, các ghế phải nằm cạnh nhau.
- Cùng một hàng ghế: Các ghế trong cùng đơn đặt phải nằm trên cùng một hàng ngang.
- Chống để trống 1 ghế đơn độc (Disallow Single Seat Left): Không cho phép để lại đúng 1 ghế trống lẻ kẹp giữa các ghế đã đặt hoặc sát lối đi, giúp tối ưu khán phòng cho các cặp đôi và nhóm bạn.
- Giới hạn số vé mỗi đơn: Giới hạn tối đa số vé mỗi lần đặt (thường từ 4 đến 10 vé tùy sự kiện) để chống đầu cơ.`,
  },
  {
    sourceType: 'faq_doc',
    sourceId: 'kb-payments-and-free-tickets',
    title: 'Phương thức thanh toán, Vé miễn phí 0đ & Sự cố giao dịch',
    metadata: { category: 'payment', visibility: 'PUBLIC', locale: 'vi' },
    content: `# Phương thức thanh toán hỗ trợ
- Cổng thanh toán VNPAY (VNPAY-QR, thẻ ATM nội địa, Internet Banking).
- Chuyển khoản ngân hàng tự động 24/7 qua VietQR / SePAY (xác nhận trong ~30 giây).
- Thẻ thanh toán quốc tế (Visa, MasterCard, JCB).

# Vé miễn phí (0 đồng)
Khi đặt vé miễn phí (0đ), sau khi chọn hạng vé, số lượng và nhấn "Xác nhận đặt vé", hệ thống sẽ bỏ qua cổng thanh toán ngân hàng và xuất vé điện tử kèm mã QR ngay lập tức.

# Sự cố đã trừ tiền nhưng chưa nhận được vé
Nếu tài khoản ngân hàng đã trừ tiền nhưng chưa thấy vé:
1. Kiểm tra mục Spam / Thư rác / Quảng cáo trong Email.
2. Đăng nhập EventHub và kiểm tra mục "Vé của tôi" (My Tickets).
3. Chụp biên lai chuyển khoản và liên hệ support@eventhub.vn hoặc Hotline 1900-EVENT để đối soát.`,
  },
  {
    sourceType: 'faq_doc',
    sourceId: 'kb-refund-policy-default',
    title: 'Chính sách hoàn tiền và hủy vé EventHub',
    metadata: { category: 'refund', visibility: 'PUBLIC', locale: 'vi' },
    content: `# Chính sách hoàn tiền và hủy vé trên EventHub
- Phụ thuộc hoàn toàn vào Ban tổ chức (Organizer): Cả chính sách hoàn vé (có cho hoàn hay không) lẫn tỷ lệ (%) số tiền hoàn đều do Ban tổ chức từng sự kiện tự quy định (EventHub không áp mức % cố định và không giữ doanh thu bán vé).
- Cấu hình theo sự kiện: Ban tổ chức tự thiết lập tối đa 4 mốc tỷ lệ (%) hoàn theo số ngày trước sự kiện (ví dụ hoàn 100% trước 7 ngày, 50% trước 3 ngày hoặc không hỗ trợ hoàn), hiển thị công khai trên trang chi tiết sự kiện.
- Trường hợp được/không được hoàn: Vẫn xem xét hoàn nếu sự kiện bị hủy/hoãn, thay đổi nghiêm trọng hoặc lỗi thanh toán hệ thống; không hoàn nếu tự ý bỏ tham dự, đến trễ hoặc đã check-in.
- Gửi yêu cầu tại mục "Vé của tôi" > "Yêu cầu hoàn vé" trước hạn quy định; thời gian xử lý phụ thuộc Ban tổ chức và ngân hàng.`,
  },
  {
    sourceType: 'faq_doc',
    sourceId: 'kb-checkin-and-account',
    title: 'Vé điện tử QR Code, Check-in & Hỗ trợ tài khoản',
    metadata: { category: 'checkin', visibility: 'PUBLIC', locale: 'vi' },
    content: `# Vé điện tử & Check-in tại sự kiện
- Vé điện tử kèm mã QR bảo mật được gửi về Email và lưu trong mục "Vé của tôi".
- Khi đến sự kiện, mở mã QR trên điện thoại để nhân viên soát vé (Staff) quét qua ứng dụng EventHub Scanner (không cần in vé giấy).

# Hỗ trợ tài khoản
- Quên mật khẩu: Nhấn "Quên mật khẩu" tại trang đăng nhập để nhận email đặt lại mật khẩu.
- Tài khoản bị khóa hoặc cần hỗ trợ: Liên hệ support@eventhub.vn hoặc Hotline 1900-EVENT.`,
  },
];

module.exports = { PLATFORM_KB_DOCS };
