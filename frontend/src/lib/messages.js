import { translatePhrase } from '@/i18n/phraseDictionary.js'

const TECHNICAL_MESSAGE_MAP = {
  Success: 'Thao tác thành công.',
  Error: 'Đã xảy ra lỗi. Vui lòng thử lại.',
  'Something went wrong!': 'Hệ thống đang gặp sự cố. Vui lòng thử lại sau.',
  'Invalid request data': 'Dữ liệu gửi lên chưa hợp lệ. Vui lòng kiểm tra lại.',
  'Route not found': 'Không tìm thấy chức năng yêu cầu.',
  'Could not load profile.': 'Không thể tải hồ sơ. Vui lòng thử lại.',
  'User not found': 'Không tìm thấy thông tin người dùng.',
  'Authentication required': 'Vui lòng đăng nhập để tiếp tục.',
  'Not authorized to access this route': 'Bạn không có quyền truy cập chức năng này.',
  Forbidden: 'Bạn không có quyền thực hiện thao tác này.',
  'Account is locked': 'Tài khoản của bạn đã bị khóa.',
  'Refresh token not found': 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
  'Event not found': 'Không tìm thấy thông tin sự kiện.',
  'Event cannot be submitted': 'Không thể gửi sự kiện này.',
  'Event must have at least one session before submit': 'Sự kiện cần có ít nhất một phiên trước khi gửi duyệt.',
  'Event must have at least one ticket type before submit': 'Sự kiện cần có ít nhất một loại vé trước khi gửi duyệt.',
  'Organizer profile not found': 'Không tìm thấy hồ sơ nhà tổ chức.',
  'Organizer profile not found or inactive.': 'Hồ sơ nhà tổ chức không tồn tại hoặc chưa kích hoạt.',
  'Organizer has not configured payment channel.': 'Ban tổ chức sự kiện chưa thiết lập kênh thanh toán PayOS.',
  'Organizer record not found. Please complete your organizer profile.': 'Chưa tìm thấy hồ sơ nhà tổ chức. Vui lòng hoàn tất thông tin nhà tổ chức.',
  'Venue not found': 'Không tìm thấy địa điểm.',
  'Venue name is required': 'Vui lòng nhập tên địa điểm.',
  'Address is required': 'Vui lòng nhập địa chỉ.',
  'Please resolve venue coordinates from the address': 'Vui lòng xác định tọa độ địa điểm từ địa chỉ.',
  'Venue coordinates are invalid': 'Tọa độ địa điểm không hợp lệ.',
  'Venue đang được sử dụng bởi sự kiện active': 'Địa điểm đang được sử dụng bởi sự kiện chưa kết thúc, không thể xóa.',
  'Seat map not found': 'Không tìm thấy sơ đồ ghế.',
  'Seat map name is required': 'Vui lòng nhập tên sơ đồ ghế.',
  'Seat map must have at least one seat': 'Sơ đồ ghế cần có ít nhất một ghế.',
  'Seat map đang được sử dụng bởi session active': 'Sơ đồ ghế đang được sử dụng bởi phiên sự kiện đang hoạt động.',
  'Seat map đang được sử dụng': 'Sơ đồ ghế đang được sử dụng bởi một hoặc nhiều phiên sự kiện.',
  'Order not found': 'Không tìm thấy đơn hàng.',
  'Promo code already exists': 'Mã khuyến mãi này đã tồn tại.',
  'Promo code not found': 'Không tìm thấy mã khuyến mãi.',
  'Please select at least one event for this promotion': 'Vui lòng chọn ít nhất một sự kiện cho mã khuyến mãi.',
  'Start time must be before end_time': 'Thời gian bắt đầu phải trước thời gian kết thúc.',
  'Cloudinary is not configured': 'Hệ thống tải tệp chưa được cấu hình. Vui lòng liên hệ quản trị viên.',
  'Ma OTP khong hop le': 'Mã OTP không hợp lệ hoặc đã hết hạn.',
  'No valid fields to update': 'Chưa có thông tin hợp lệ nào để cập nhật.',
  'Two-factor authentication is not supported': 'Tài khoản chưa hỗ trợ xác thực 2 lớp.',
  'Email must be verified before enabling two-factor authentication': 'Email phải được xác thực trước khi bật xác thực 2 lớp.',
  'Payment order not found': 'Không tìm thấy đơn hàng thanh toán.',
  'Invalid PayOS webhook signature': 'Chữ ký thanh toán PayOS không hợp lệ.',
  'Payment channel not configured yet': 'Kênh thanh toán chưa được kết nối.',
  'api_key and checksum_key are required for a new payment channel': 'Bắt buộc nhập API Key và Checksum Key khi kết nối thanh toán.',
  'api_key and checksum_key must be provided together': 'API Key và Checksum Key phải được điền cùng nhau.',
  'All selected events must belong to your organizer': 'Tất cả các sự kiện được chọn phải thuộc quyền sở hữu của bạn.',
  'You do not have permission to view this promo code': 'Bạn không có quyền xem mã khuyến mãi này.',
  'You do not have permission to edit this promo code': 'Bạn không có quyền chỉnh sửa mã khuyến mãi này.',
  'You do not have permission to deactivate this promo code': 'Bạn không có quyền dừng mã khuyến mãi này.',
  'No organizer verification fields changed': 'Chưa có thông tin xác minh nào được thay đổi.',
  'Organizer profile not found for this user.': 'Tài khoản chưa có hồ sơ Nhà tổ chức.',
  'Invalid ticket status': 'Trạng thái vé không hợp lệ.',
  'Ticket not found': 'Không tìm thấy vé.',
  'end_time must be later than start_time': 'Thời gian kết thúc phải diễn ra sau thời gian bắt đầu.',
  'start_time and end_time are required': 'Thời gian bắt đầu và kết thúc là bắt buộc.',
  'start_time must not be in the past': 'Thời gian bắt đầu không được ở trong quá khứ.',
  'Invalid session for ticket type': 'Phiên sự kiện cho loại vé không hợp lệ.',
  'Ticket type name is required': 'Tên loại vé không được để trống.',
  'Ticket price must be >= 0': 'Giá vé phải lớn hơn hoặc bằng 0.',
  'Ticket quantity must be > 0': 'Số lượng vé phải lớn hơn 0.',
  'Request failed with status code 400': 'Dữ liệu không hợp lệ (Mã 400). Vui lòng kiểm tra lại.',
  'Internal Server Error': 'Lỗi máy chủ nội bộ. Vui lòng thử lại sau.',
  'Network Error': 'Lỗi kết nối mạng. Vui lòng kiểm tra lại Internet.',
  'Request failed with status code 401': 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  'Request failed with status code 403': 'Bạn không có quyền thực hiện thao tác này.',
  'Request failed with status code 404': 'Không tìm thấy nội dung yêu cầu.',
  'Request failed with status code 500': 'Hệ thống gặp sự cố. Vui lòng thử lại sau.',
  'Too many login attempts, please try again after 15 minutes.': 'Bạn đã thử đăng nhập quá nhiều lần, vui lòng thử lại sau 15 phút.',
  'Too many accounts created from this IP, please try again after an hour.': 'Quá nhiều tài khoản được tạo từ địa chỉ IP này, vui lòng thử lại sau 1 giờ.',
  'Too many requests, please try again after an hour.': 'Bạn đã gửi quá nhiều yêu cầu, vui lòng thử lại sau 1 giờ.',
  'Too many verification attempts, please try again after 15 minutes.': 'Bạn đã thử xác thực quá nhiều lần, vui lòng thử lại sau 15 phút.',
  'Too many requests from this IP, please try again later.': 'Bạn đã gửi quá nhiều yêu cầu từ địa chỉ IP này, vui lòng thử lại sau.',
  'Token expired': 'Phiên đăng nhập đã hết hạn.',
  'Invalid token': 'Phiên đăng nhập không hợp lệ.',
  'Account is inactive or suspended': 'Tài khoản đang tạm ngừng hoạt động hoặc bị khóa.',
  'Session invalidated due to password change': 'Phiên đăng nhập đã kết thúc do mật khẩu vừa được thay đổi.',
  'Roles not found in token': 'Không tìm thấy thông tin phân quyền tài khoản.',
  'You do not have permission to perform this action': 'Bạn không có quyền thực hiện thao tác này.',
  'Ma OTP khong hop le hoac da het han': 'Mã OTP không hợp lệ hoặc đã hết hạn.',
  'Ma OTP da het han': 'Mã OTP đã hết hạn.',
  'Ban da nhap sai OTP qua so lan cho phep': 'Bạn đã nhập sai OTP quá số lần cho phép.',
  'Ma OTP khong chinh xac': 'Mã OTP không chính xác.',
  'Khong tim thay tai khoan': 'Không tìm thấy tài khoản.',
  'Tai khoan cua ban da bi khoa': 'Tài khoản của bạn đã bị khóa.',
  'Qua nhieu yeu cau ghep noi tu IP nay, vui long thu lai sau.': 'Quá nhiều yêu cầu ghép nối từ IP này, vui lòng thử lại sau.',
  'Qua nhieu yeu cau tu thiet bi, vui long giam tan suat.': 'Quá nhiều yêu cầu từ thiết bị, vui lòng giảm tần suất.',
  'Tan suat gui frame vuot gioi han.': 'Tần suất gửi frame vượt giới hạn.',
  'You are already an organizer': 'Bạn đã là nhà tổ chức.',
  'You already have a pending individual organizer request': 'Bạn đã có một yêu cầu đăng ký nhà tổ chức cá nhân đang chờ duyệt.',
  'Organization email is already used by another account or pending request': 'Email tổ chức đã được sử dụng bởi tài khoản hoặc yêu cầu khác.',
  'Organizer request not found': 'Không tìm thấy yêu cầu đăng ký nhà tổ chức.',
  'Approved organizer requests cannot be edited': 'Không thể chỉnh sửa yêu cầu đăng ký nhà tổ chức đã được duyệt.',
  'Organizer request not found or cannot be edited': 'Không tìm thấy yêu cầu đăng ký nhà tổ chức hoặc không thể chỉnh sửa.',
  'You already have a pending organizer profile update request': 'Bạn đã có một yêu cầu cập nhật hồ sơ nhà tổ chức đang chờ duyệt.',
  'Invalid or expired verification token': 'Liên kết xác thực không hợp lệ hoặc đã hết hạn.',
  'Organization email must be verified before approval': 'Email tổ chức phải được xác thực trước khi phê duyệt.',
  'This organizer request has already been reviewed': 'Yêu cầu đăng ký nhà tổ chức này đã được xử lý.',
  'Organization email is already used by another account': 'Email tổ chức đã được sử dụng bởi tài khoản khác.',
  'Two-factor authentication is required to view the organizer profile': 'Cần bật xác thực 2 lớp để xem hồ sơ nhà tổ chức.',
  'Notification not found': 'Không tìm thấy thông báo.',
  'Event not found or not owned by organizer': 'Không tìm thấy sự kiện hoặc sự kiện không thuộc quyền quản lý của bạn.',
  'Session not found': 'Không tìm thấy phiên sự kiện.',
  'Ticket type not found': 'Không tìm thấy loại vé.',
  'Session has no seat map assigned': 'Phiên sự kiện chưa được gán sơ đồ ghế.',
  'Payment record not found': 'Không tìm thấy bản ghi thanh toán.',
  'Subscription not found': 'Không tìm thấy gói dịch vụ.',
  'Event category not found': 'Không tìm thấy danh mục sự kiện.',
  'Event category slug already exists': 'Đường dẫn danh mục sự kiện đã tồn tại.',
  'Venue not found or not accessible': 'Địa điểm không tồn tại hoặc không có quyền truy cập.',
  'venue_id is required': 'Vui lòng chọn địa điểm.',
  'Title is required': 'Vui lòng nhập tiêu đề.',
  'start_date must be before end_date': 'Thời gian bắt đầu phải trước thời gian kết thúc.',
  'min_price must be less than or equal to max_price': 'Giá tối thiểu phải nhỏ hơn hoặc bằng giá tối đa.',
}

const VIETNAMESE_PATTERN = /[À-ỹ]/

export function getActiveLocale() {
  try {
    const docLang = typeof document !== 'undefined' ? document.documentElement?.lang : ''
    if (docLang === 'en' || docLang === 'vi') return docLang
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('eventhub_locale') : ''
    if (saved === 'en' || saved === 'vi') return saved
  } catch {
    // Ignore storage/DOM access errors
  }
  return 'vi'
}

export function normalizeMessage(message, fallback = 'Đã xảy ra lỗi. Vui lòng thử lại.', locale = getActiveLocale()) {
  const resolvedFallback = locale === 'en'
    ? translatePhrase(fallback, 'en')
    : (TECHNICAL_MESSAGE_MAP[fallback] || translatePhrase(fallback, 'vi'))

  if (!message) return resolvedFallback

  const value = String(message).trim()
  if (!value) return resolvedFallback

  if (locale === 'en') {
    if (VIETNAMESE_PATTERN.test(value)) {
      return translatePhrase(value, 'en')
    }
    if (TECHNICAL_MESSAGE_MAP[value] && /^(Ma OTP|Ban da nhap|Khong tim thay|Tai khoan|Qua nhieu|Tan suat)/i.test(value)) {
      return translatePhrase(TECHNICAL_MESSAGE_MAP[value], 'en')
    }
    return value
  }

  if (TECHNICAL_MESSAGE_MAP[value]) {
    return TECHNICAL_MESSAGE_MAP[value]
  }

  if (VIETNAMESE_PATTERN.test(value)) {
    return value
  }

  return translatePhrase(value, 'vi')
}

export function getApiMessage(error, fallback = 'Đã xảy ra lỗi. Vui lòng thử lại.') {
  const locale = getActiveLocale()
  const apiError = error?.response?.data
  const issues = apiError?.errors || apiError?.data

  if (Array.isArray(issues) && issues.length > 0) {
    const messages = issues
      .map((item) => normalizeMessage(item?.message, 'Dữ liệu chưa hợp lệ.', locale))
      .filter(Boolean)

    if (messages.length > 0) {
      return messages.join(', ')
    }
  }

  return normalizeMessage(apiError?.message || error?.message, fallback, locale)
}
