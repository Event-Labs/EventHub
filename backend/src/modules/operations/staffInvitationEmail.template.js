const DEFAULT_PROD_CLIENT_URL = 'https://eventhub.id.vn';

function escapeHtml(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveEmailClientBaseUrl(requestOrigin = null) {
  const candidates = [requestOrigin, process.env.CLIENT_URL].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const parsed = new URL(String(candidate).trim());
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return parsed.origin.replace(/\/+$/, '');
      }
      if (parsed.hostname === 'eventhub.id.vn' || parsed.hostname.endsWith('.eventhub.id.vn')) {
        return DEFAULT_PROD_CLIENT_URL;
      }
    } catch (_) {
      // Ignore malformed origin/env URLs and continue to fallback
    }
  }
  return DEFAULT_PROD_CLIENT_URL;
}

function formatVietnamDateTime(value) {
  if (!value) return 'Chưa cập nhật';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Chưa cập nhật';
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(date);
}

function formatEventLocation(event = {}) {
  const parts = [
    event.venue_name,
    event.address_line,
    event.ward,
    event.district,
    event.city,
  ]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean);

  if (parts.length > 0) {
    return parts.join(', ');
  }
  if (String(event.format || '').toUpperCase() === 'ONLINE') {
    return 'Sự kiện trực tuyến (Online)';
  }
  return 'Đang cập nhật';
}

function buildInfoRowsHtml(rows) {
  return rows
    .map(
      ({ label, value }) => `
        <tr>
          <td style="padding: 8px 0; color: #94A3B8; font-size: 13px; vertical-align: top; width: 185px;">${escapeHtml(label)}:</td>
          <td style="padding: 8px 0; color: #F8FAFC; font-size: 13px; font-weight: 600; vertical-align: top;">${escapeHtml(value)}</td>
        </tr>
      `,
    )
    .join('');
}

function wrapEmailLayout({ heading, bodyHtml, ctaLabel, ctaUrl, footerNote }) {
  return `
<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px 12px;background-color:#070B19;font-family:Arial,Helvetica,sans-serif;color:#E2E8F0;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:640px;margin:0 auto;background-color:#0E162E;border:1px solid rgba(201,154,71,0.35);border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:24px 28px;background:linear-gradient(135deg,#0B1329 0%,#162347 100%);border-bottom:1px solid rgba(255,255,255,0.08);">
        <div style="font-size:20px;font-weight:800;letter-spacing:1.2px;color:#E6C17A;">EVENTHUB</div>
        <div style="margin-top:6px;font-size:17px;font-weight:700;color:#FFFFFF;">${escapeHtml(heading)}</div>
      </td>
    </tr>
    <tr>
      <td style="padding:26px 28px;line-height:1.65;font-size:14px;color:#E2E8F0;">
        ${bodyHtml}
        <div style="margin:26px 0;text-align:center;">
          <a href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer"
             style="display:inline-block;padding:13px 28px;background:linear-gradient(90deg,#C99A47 0%,#E6C17A 100%);color:#0D1B2A;text-decoration:none;border-radius:10px;font-weight:800;font-size:14px;">
            ${escapeHtml(ctaLabel)}
          </a>
        </div>
        <p style="margin:0 0 14px;font-size:12px;color:#94A3B8;word-break:break-all;">
          Nếu nút không hoạt động, vui lòng truy cập đường dẫn sau:<br />
          <a href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer" style="color:#E6C17A;text-decoration:underline;">${escapeHtml(ctaUrl)}</a>
        </p>
        ${footerNote}
        <p style="margin:20px 0 0;color:#CBD5E1;">
          Trân trọng,<br />
          <strong style="color:#E6C17A;">Đội ngũ EventHub</strong>
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();
}

function buildStaffInvitationEmail({
  isRegistered,
  email,
  event,
  organizer,
  invitedUser,
  invitation,
  selectedSessions = [],
  clientOrigin = null,
}) {
  const clientBaseUrl = resolveEmailClientBaseUrl(clientOrigin);
  const eventName = event?.title || 'Sự kiện EventHub';
  const organizerName = organizer?.organization_name || 'Ban tổ chức';
  const roleLabel = invitation?.staff_role || 'Staff';
  const firstSession = selectedSessions[0] || null;
  const lastSession = selectedSessions[selectedSessions.length - 1] || null;
  const startRaw = firstSession?.start_time || event?.start_time;
  const endRaw = lastSession?.end_time || event?.end_time || startRaw;
  const checkinStartRaw = firstSession?.checkin_start_time || event?.checkin_start_time || startRaw;

  const eventStartDatetime = formatVietnamDateTime(startRaw);
  const eventEndDatetime = formatVietnamDateTime(endRaw);
  const eventLocation = formatEventLocation(event);
  const checkinStartDatetime = formatVietnamDateTime(checkinStartRaw);
  const invitationExpiry = formatVietnamDateTime(invitation?.expires_at);
  const invitedEmail = invitation?.invited_email || email;

  if (isRegistered) {
    const userName = invitedUser?.full_name || invitedUser?.email || invitedEmail;
    const notificationsUrl = `${clientBaseUrl}/notifications`;
    const subject = `Lời mời tham gia đội ngũ Staff sự kiện "${eventName}"`;

    const message = [
      `Xin chào ${userName},`,
      '',
      'Bạn vừa nhận được lời mời tham gia đội ngũ nhân sự (Staff) của một sự kiện trên EventHub.',
      '',
      'THÔNG TIN LỜI MỜI',
      `- Sự kiện: ${eventName}`,
      `- Người tổ chức: ${organizerName}`,
      `- Vai trò: ${roleLabel}`,
      `- Thời gian diễn ra: ${eventStartDatetime} – ${eventEndDatetime}`,
      `- Địa điểm: ${eventLocation}`,
      `- Thời gian check-in dự kiến: ${checkinStartDatetime}`,
      `- Lời mời có hiệu lực đến: ${invitationExpiry}`,
      '',
      'QUYỀN LỢI VÀ NHIỆM VỤ',
      'Khi chấp nhận lời mời, bạn sẽ được thêm vào đội ngũ nhân sự của sự kiện và có thể sử dụng các chức năng được phân quyền, chẳng hạn như quét QR check-in, kiểm tra vé và hỗ trợ vận hành sự kiện.',
      '',
      'BẠN MUỐN THAM GIA SỰ KIỆN NÀY?',
      'Vui lòng đăng nhập EventHub và truy cập trang Thông báo để xem chi tiết lời mời.',
      `Xem lời mời trên EventHub: ${notificationsUrl}`,
      '',
      'Bạn có thể lựa chọn Chấp nhận hoặc Từ chối lời mời.',
      'Nếu bạn không mong đợi lời mời này, vui lòng bỏ qua email.',
      '',
      'Trân trọng,',
      'Đội ngũ EventHub',
    ].join('\n');

    const infoRows = [
      { label: 'Sự kiện', value: eventName },
      { label: 'Người tổ chức', value: organizerName },
      { label: 'Vai trò', value: roleLabel },
      { label: 'Thời gian diễn ra', value: `${eventStartDatetime} – ${eventEndDatetime}` },
      { label: 'Địa điểm', value: eventLocation },
      { label: 'Thời gian check-in dự kiến', value: checkinStartDatetime },
      { label: 'Lời mời có hiệu lực đến', value: invitationExpiry },
    ];

    const html = wrapEmailLayout({
      heading: 'Lời mời tham gia đội ngũ nhân sự (Staff)',
      ctaLabel: 'Xem lời mời trên EventHub',
      ctaUrl: notificationsUrl,
      bodyHtml: `
        <p style="margin:0 0 14px;">Xin chào <strong>${escapeHtml(userName)}</strong>,</p>
        <p style="margin:0 0 18px;">Bạn vừa nhận được lời mời tham gia đội ngũ nhân sự (Staff) của một sự kiện trên EventHub.</p>

        <div style="margin:0 0 18px;padding:16px 18px;background-color:#131E3D;border:1px solid rgba(255,255,255,0.1);border-radius:12px;">
          <div style="margin-bottom:8px;font-size:12px;font-weight:800;letter-spacing:0.8px;color:#E6C17A;text-transform:uppercase;">THÔNG TIN LỜI MỜI</div>
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
            ${buildInfoRowsHtml(infoRows)}
          </table>
        </div>

        <div style="margin:0 0 18px;">
          <div style="margin-bottom:6px;font-size:13px;font-weight:800;color:#E6C17A;text-transform:uppercase;">QUYỀN LỢI VÀ NHIỆM VỤ</div>
          <p style="margin:0;color:#CBD5E1;">
            Khi chấp nhận lời mời, bạn sẽ được thêm vào đội ngũ nhân sự của sự kiện và có thể sử dụng các chức năng được phân quyền, chẳng hạn như quét QR check-in, kiểm tra vé và hỗ trợ vận hành sự kiện.
          </p>
        </div>

        <div style="margin:0 0 8px;">
          <div style="margin-bottom:6px;font-size:13px;font-weight:800;color:#E6C17A;text-transform:uppercase;">BẠN MUỐN THAM GIA SỰ KIỆN NÀY?</div>
          <p style="margin:0;color:#CBD5E1;">Vui lòng đăng nhập EventHub và truy cập trang Thông báo để xem chi tiết lời mời.</p>
        </div>
      `,
      footerNote: `
        <p style="margin:0 0 10px;color:#CBD5E1;">Bạn có thể lựa chọn <strong>Chấp nhận</strong> hoặc <strong>Từ chối</strong> lời mời.</p>
        <p style="margin:0;font-size:13px;color:#94A3B8;">Nếu bạn không mong đợi lời mời này, vui lòng bỏ qua email.</p>
      `,
    });

    return { subject, message, html, clientBaseUrl };
  }

  const registerUrl = `${clientBaseUrl}/register?email=${encodeURIComponent(invitedEmail)}`;
  const subject = `Lời mời tham gia đội ngũ Staff sự kiện "${eventName}"`;

  const message = [
    'Xin chào,',
    '',
    'Bạn vừa nhận được lời mời tham gia đội ngũ nhân sự (Staff) của một sự kiện trên EventHub.',
    '',
    'Hiện tại, email của bạn chưa được đăng ký trên hệ thống EventHub. Để xem và phản hồi lời mời, vui lòng thực hiện theo hướng dẫn dưới đây.',
    '',
    'THÔNG TIN LỜI MỜI',
    `- Sự kiện: ${eventName}`,
    `- Người tổ chức: ${organizerName}`,
    `- Vai trò: ${roleLabel}`,
    `- Thời gian diễn ra: ${eventStartDatetime} – ${eventEndDatetime}`,
    `- Địa điểm: ${eventLocation}`,
    `- Thời gian check-in dự kiến: ${checkinStartDatetime}`,
    `- Email nhận lời mời: ${invitedEmail}`,
    `- Lời mời có hiệu lực đến: ${invitationExpiry}`,
    '',
    'HƯỚNG DẪN THAM GIA',
    'Bước 1: Đăng ký tài khoản EventHub',
    'Nhấn nút bên dưới để truy cập trang đăng ký. Vui lòng sử dụng chính xác địa chỉ email nhận được lời mời này.',
    `Đăng ký tài khoản EventHub: ${registerUrl}`,
    '',
    'Bước 2: Xác thực email',
    'Kiểm tra hộp thư và hoàn tất xác thực email theo hướng dẫn của hệ thống.',
    '',
    'Bước 3: Đăng nhập và xem lời mời',
    'Sau khi đăng ký thành công, đăng nhập vào EventHub và truy cập mục Thông báo.',
    '',
    'Bước 4: Xác nhận tham gia',
    'Tại thông báo lời mời, bạn có thể chọn:',
    '- Chấp nhận: Đồng ý tham gia đội ngũ Staff của sự kiện.',
    '- Từ chối: Không tham gia sự kiện này.',
    '',
    'Lưu ý:',
    '- Bạn cần đăng ký bằng đúng email được mời.',
    '- Việc đăng ký tài khoản không đồng nghĩa với việc tự động trở thành Staff.',
    `- Lời mời sẽ hết hạn sau ${invitationExpiry} nếu chưa được phản hồi.`,
    '',
    'Nếu bạn không mong đợi lời mời này, vui lòng bỏ qua email.',
    '',
    'Trân trọng,',
    'Đội ngũ EventHub',
  ].join('\n');

  const infoRows = [
    { label: 'Sự kiện', value: eventName },
    { label: 'Người tổ chức', value: organizerName },
    { label: 'Vai trò', value: roleLabel },
    { label: 'Thời gian diễn ra', value: `${eventStartDatetime} – ${eventEndDatetime}` },
    { label: 'Địa điểm', value: eventLocation },
    { label: 'Thời gian check-in dự kiến', value: checkinStartDatetime },
    { label: 'Email nhận lời mời', value: invitedEmail },
    { label: 'Lời mời có hiệu lực đến', value: invitationExpiry },
  ];

  const html = wrapEmailLayout({
    heading: 'Lời mời tham gia đội ngũ nhân sự (Staff)',
    ctaLabel: 'Đăng ký tài khoản EventHub',
    ctaUrl: registerUrl,
    bodyHtml: `
      <p style="margin:0 0 12px;">Xin chào,</p>
      <p style="margin:0 0 12px;">Bạn vừa nhận được lời mời tham gia đội ngũ nhân sự (Staff) của một sự kiện trên EventHub.</p>
      <p style="margin:0 0 18px;color:#CBD5E1;">Hiện tại, email của bạn chưa được đăng ký trên hệ thống EventHub. Để xem và phản hồi lời mời, vui lòng thực hiện theo hướng dẫn dưới đây.</p>

      <div style="margin:0 0 18px;padding:16px 18px;background-color:#131E3D;border:1px solid rgba(255,255,255,0.1);border-radius:12px;">
        <div style="margin-bottom:8px;font-size:12px;font-weight:800;letter-spacing:0.8px;color:#E6C17A;text-transform:uppercase;">THÔNG TIN LỜI MỜI</div>
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
          ${buildInfoRowsHtml(infoRows)}
        </table>
      </div>

      <div style="margin:0 0 18px;">
        <div style="margin-bottom:10px;font-size:13px;font-weight:800;color:#E6C17A;text-transform:uppercase;">HƯỚNG DẪN THAM GIA</div>
        <p style="margin:0 0 6px;"><strong>Bước 1: Đăng ký tài khoản EventHub</strong><br />
        <span style="color:#CBD5E1;">Nhấn nút bên dưới để truy cập trang đăng ký. Vui lòng sử dụng chính xác địa chỉ email nhận được lời mời này.</span></p>
        <p style="margin:10px 0 6px;"><strong>Bước 2: Xác thực email</strong><br />
        <span style="color:#CBD5E1;">Kiểm tra hộp thư và hoàn tất xác thực email theo hướng dẫn của hệ thống.</span></p>
        <p style="margin:10px 0 6px;"><strong>Bước 3: Đăng nhập và xem lời mời</strong><br />
        <span style="color:#CBD5E1;">Sau khi đăng ký thành công, đăng nhập vào EventHub và truy cập mục Thông báo.</span></p>
        <p style="margin:10px 0 6px;"><strong>Bước 4: Xác nhận tham gia</strong><br />
        <span style="color:#CBD5E1;">Tại thông báo lời mời, bạn có thể chọn:</span></p>
        <ul style="margin:4px 0 0 18px;padding:0;color:#CBD5E1;">
          <li><strong>Chấp nhận:</strong> Đồng ý tham gia đội ngũ Staff của sự kiện.</li>
          <li><strong>Từ chối:</strong> Không tham gia sự kiện này.</li>
        </ul>
      </div>

      <div style="padding:14px 16px;background-color:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.3);border-radius:10px;">
        <div style="font-size:13px;font-weight:700;color:#FBBF24;margin-bottom:6px;">Lưu ý:</div>
        <ul style="margin:0 0 0 18px;padding:0;font-size:13px;color:#FDE68A;">
          <li>Bạn cần đăng ký bằng đúng email được mời.</li>
          <li>Việc đăng ký tài khoản không đồng nghĩa với việc tự động trở thành Staff.</li>
          <li>Lời mời sẽ hết hạn sau <strong>${escapeHtml(invitationExpiry)}</strong> nếu chưa được phản hồi.</li>
        </ul>
      </div>
    `,
    footerNote: `
      <p style="margin:0;font-size:13px;color:#94A3B8;">Nếu bạn không mong đợi lời mời này, vui lòng bỏ qua email.</p>
    `,
  });

  return { subject, message, html, clientBaseUrl };
}

module.exports = {
  DEFAULT_PROD_CLIENT_URL,
  resolveEmailClientBaseUrl,
  formatVietnamDateTime,
  formatEventLocation,
  buildStaffInvitationEmail,
};
