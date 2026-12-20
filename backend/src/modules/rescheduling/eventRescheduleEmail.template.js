const env = require('../../config/env');
const { RESCHEDULE_REASON_LABELS } = require('./rescheduling.validation');

const DEFAULT_CLIENT_URL = 'https://www.eventhub.id.vn';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getClientBaseUrl() {
  const candidate = String(env.CLIENT_URL || DEFAULT_CLIENT_URL).trim();
  return (candidate || DEFAULT_CLIENT_URL).replace(/\/+$/, '');
}

function getTimeAndDateParts(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour12: false,
    timeZone: 'Asia/Ho_Chi_Minh',
  }).formatToParts(d);
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    time: `${byType.hour}:${byType.minute}`,
    date: `${byType.day}/${byType.month}/${byType.year}`,
  };
}

function formatVnDateTime(value, locale = 'vi') {
  const parts = getTimeAndDateParts(value);
  if (!parts) return '—';
  return locale === 'en' ? `${parts.time}, ${parts.date}` : `${parts.time}, ngày ${parts.date}`;
}

function formatScheduleRange(startValue, endValue, locale = 'vi') {
  const start = getTimeAndDateParts(startValue);
  const end = getTimeAndDateParts(endValue);
  if (!start && !end) return '—';
  if (!start) return `${end.time}, ${end.date}`;
  if (!end) return `${start.time}, ${start.date}`;
  if (start.date === end.date) {
    return `${start.time} - ${end.time}, ${start.date}`;
  }
  return locale === 'en'
    ? `${start.time} (${start.date}) - ${end.time} (${end.date})`
    : `${start.time}, ${start.date} - ${end.time}, ${end.date}`;
}

function formatVenueText(venue) {
  if (!venue) return '—';
  const parts = [venue.name, venue.address_line, venue.district, venue.city].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : '—';
}

function buildEventRescheduleEmail({
  customerName,
  eventTitle,
  organizerName,
  reasonCode,
  reasonNote,
  responseDeadline,
  affectedTicketsCount,
  affectedOrdersCount,
  ticketCodes = [],
  sessions = [],
  locale = 'vi',
  isReminder = false,
}) {
  const isEn = locale === 'en';
  const baseUrl = getClientBaseUrl();
  const actionUrl = `${baseUrl}/my-tickets?tab=reschedules`;
  const reasonLabel =
    RESCHEDULE_REASON_LABELS[reasonCode]?.[isEn ? 'en' : 'vi'] ||
    reasonCode ||
    (isEn ? 'Organizer schedule adjustment' : 'Ban tổ chức cần thay đổi lịch tổ chức');

  const subject = isReminder
    ? isEn
      ? `[EventHub] Reminder: Confirm your schedule choice for "${eventTitle}"`
      : `[EventHub] Nhắc nhở: Phản hồi điều chỉnh lịch sự kiện "${eventTitle}"`
    : isEn
      ? `[EventHub] Event Schedule Adjustment Notice: "${eventTitle}"`
      : `[EventHub] Thông báo điều chỉnh lịch sự kiện: "${eventTitle}"`;

  const resolvedTicketCodes =
    Array.isArray(ticketCodes) && ticketCodes.length > 0
      ? ticketCodes
      : sessions.flatMap((s) => (Array.isArray(s.ticket_codes) ? s.ticket_codes : []));
  const resolvedTicketsCount =
    typeof affectedTicketsCount === 'number' && affectedTicketsCount >= 0
      ? affectedTicketsCount
      : resolvedTicketCodes.length;
  const resolvedOrdersCount =
    typeof affectedOrdersCount === 'number' && affectedOrdersCount > 0 ? affectedOrdersCount : null;

  const uniqueDeadlines = [
    ...new Set(sessions.map((s) => (s.response_deadline ? formatVnDateTime(s.response_deadline, locale) : null)).filter(Boolean)),
  ];
  const deadlineText =
    uniqueDeadlines.length === 1
      ? uniqueDeadlines[0]
      : uniqueDeadlines.length > 1
        ? sessions
            .filter((s) => s.response_deadline)
            .map((s) => `${s.session_name || (isEn ? 'Session' : 'Phiên')}: ${formatVnDateTime(s.response_deadline, locale)}`)
            .join(' | ')
        : formatVnDateTime(responseDeadline, locale);

  const affectedSummaryParts = [];
  if (resolvedTicketsCount > 0) {
    affectedSummaryParts.push(
      isEn
        ? `${resolvedTicketsCount} ticket(s)${resolvedOrdersCount ? ` across ${resolvedOrdersCount} order(s)` : ''}`
        : `${resolvedTicketsCount} vé${resolvedOrdersCount ? ` thuộc ${resolvedOrdersCount} đơn hàng` : ''}`,
    );
  }
  if (resolvedTicketCodes.length > 0) {
    affectedSummaryParts.push(`(${resolvedTicketCodes.join(', ')})`);
  }
  const affectedSummaryText =
    affectedSummaryParts.length > 0
      ? affectedSummaryParts.join(' ')
      : isEn
        ? 'Your purchased ticket(s) in the affected session(s).'
        : 'Các vé bạn đã mua thuộc phiên bị điều chỉnh lịch.';

  const sessionRowsHtml = sessions
    .map((s) => {
      const oldSchedule = formatScheduleRange(s.old_start_time, s.old_end_time, locale);
      const newSchedule = formatScheduleRange(s.new_start_time, s.new_end_time, locale);
      const oldVenue = formatVenueText(s.old_venue);
      const newVenue = formatVenueText(s.new_venue);
      const venueUnchanged = !s.venue_changed && (oldVenue === newVenue || newVenue === '—');
      const sessionCodes = (s.ticket_codes || []).join(', ');
      const sessionDeadlineText = s.response_deadline ? formatVnDateTime(s.response_deadline, locale) : null;
      return `
        <tr>
          <td style="padding:12px;border-bottom:1px solid #1e293b;vertical-align:top;">
            <strong style="color:#f8fafc;">${escapeHtml(s.session_name || (isEn ? 'Session' : 'Phiên'))}</strong>
            ${sessionCodes ? `<div style="font-size:12px;color:#94a3b8;margin-top:4px;">${isEn ? 'Tickets' : 'Mã vé'}: ${escapeHtml(sessionCodes)}</div>` : ''}
            ${uniqueDeadlines.length > 1 && sessionDeadlineText ? `<div style="font-size:12px;color:#fbbf24;margin-top:4px;">${isEn ? 'Deadline' : 'Hạn phản hồi'}: ${escapeHtml(sessionDeadlineText)}</div>` : ''}
          </td>
          <td style="padding:12px;border-bottom:1px solid #1e293b;color:#cbd5e1;font-size:13px;vertical-align:top;">
            ${escapeHtml(oldSchedule)}
          </td>
          <td style="padding:12px;border-bottom:1px solid #1e293b;color:#fde68a;font-size:13px;vertical-align:top;">
            <strong>${escapeHtml(newSchedule)}</strong>
          </td>
        </tr>
        <tr>
          <td style="padding:10px 12px;border-bottom:1px solid #263449;color:#94a3b8;font-size:12px;vertical-align:top;">
            ${isEn ? 'Venue' : 'Địa điểm'}
          </td>
          <td style="padding:10px 12px;border-bottom:1px solid #263449;color:#cbd5e1;font-size:12px;vertical-align:top;">
            ${escapeHtml(oldVenue)}
          </td>
          <td style="padding:10px 12px;border-bottom:1px solid #263449;color:${venueUnchanged ? '#94a3b8' : '#fde68a'};font-size:12px;vertical-align:top;">
            ${escapeHtml(venueUnchanged ? (isEn ? 'No change' : 'Không thay đổi') : newVenue)}
          </td>
        </tr>
      `;
    })
    .join('');

  const signatureLine = organizerName
    ? `${organizerName} - EventHub`
    : isEn
      ? 'Event Organizer - EventHub'
      : 'Ban tổ chức sự kiện - EventHub';

  const html = `
    <div style="background:#070d1f;padding:28px 16px;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
      <div style="max-width:680px;margin:0 auto;background:#0d172e;border:1px solid rgba(201,154,71,0.35);border-radius:16px;overflow:hidden;">
        <div style="background:linear-gradient(135deg,#0d172e,#162447);padding:24px 28px;border-bottom:1px solid rgba(255,255,255,0.08);">
          <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(201,154,71,0.18);color:#e6c17a;font-size:11px;font-weight:700;letter-spacing:0.6px;">
            ${isReminder ? (isEn ? 'RESPONSE REMINDER' : 'NHẮC NHỞ PHẢN HỒI ĐIỀU CHỈNH LỊCH') : (isEn ? 'EVENT SCHEDULE ADJUSTMENT NOTICE' : 'THÔNG BÁO ĐIỀU CHỈNH LỊCH SỰ KIỆN')}
          </div>
          <h1 style="margin:12px 0 8px;font-size:20px;line-height:1.35;color:#ffffff;">${escapeHtml(eventTitle)}</h1>
          <p style="margin:0 0 6px;font-size:13px;color:#f8fafc;">
            ${isEn ? `Dear ${escapeHtml(customerName || 'Customer')},` : `Xin chào ${escapeHtml(customerName || 'Quý khách')},`}
          </p>
          <p style="margin:0;font-size:13px;line-height:1.6;color:#cbd5e1;">
            ${isEn
              ? 'The organizer has adjusted the schedule for one or more sessions of the event for which you purchased tickets. We sincerely apologize for this change and appreciate your understanding.'
              : 'Ban tổ chức đã điều chỉnh lịch tổ chức một hoặc nhiều phiên thuộc sự kiện mà bạn đã mua vé. Chúng tôi thành thật xin lỗi vì sự thay đổi này và mong bạn thông cảm.'}
          </p>
        </div>

        <div style="padding:24px 28px;">
          <div style="background:#121c38;border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:16px 18px;margin-bottom:20px;font-size:13px;line-height:1.6;">
            <div style="font-size:14px;font-weight:700;color:#e6c17a;margin-bottom:8px;">
              ${isEn ? '1. Reason for Schedule Adjustment' : '1. Lý do điều chỉnh lịch'}
            </div>
            <div style="margin-bottom:4px;color:#f8fafc;">
              <strong>${isEn ? 'Reason' : 'Lý do'}:</strong> ${escapeHtml(reasonLabel)}
            </div>
            <div style="color:#cbd5e1;">
              <strong style="color:#f8fafc;">${isEn ? 'Details' : 'Chi tiết'}:</strong> ${escapeHtml(reasonNote || '—')}
            </div>
          </div>

          <div style="margin-bottom:20px;">
            <div style="font-size:14px;font-weight:700;color:#e6c17a;margin-bottom:10px;">
              ${isEn ? '2. Details of Affected Sessions' : '2. Chi tiết các phiên bị ảnh hưởng'}
            </div>
            <table style="width:100%;border-collapse:collapse;background:#0a1226;border-radius:10px;overflow:hidden;border:1px solid #1e293b;">
              <thead>
                <tr style="background:#121c38;text-align:left;font-size:12px;color:#e6c17a;">
                  <th style="padding:10px 12px;">${isEn ? 'Details' : 'Thông tin'}</th>
                  <th style="padding:10px 12px;">${isEn ? 'Previous Schedule' : 'Lịch cũ'}</th>
                  <th style="padding:10px 12px;">${isEn ? 'New Schedule' : 'Lịch mới'}</th>
                </tr>
              </thead>
              <tbody>${sessionRowsHtml}</tbody>
            </table>

            <div style="margin-top:12px;padding:12px 14px;background:#101a34;border:1px solid rgba(255,255,255,0.08);border-radius:10px;font-size:13px;line-height:1.6;">
              <div style="color:#e2e8f0;">
                <strong style="color:#ffffff;">${isEn ? 'Affected tickets:' : 'Vé bị ảnh hưởng:'}</strong> ${escapeHtml(affectedSummaryText)}
              </div>
              <div style="margin-top:4px;color:#fbbf24;">
                <strong>${isEn ? 'Response deadline:' : 'Thời hạn phản hồi:'}</strong> ${escapeHtml(deadlineText)}
              </div>
              <div style="margin-top:4px;font-size:12px;color:#94a3b8;">
                ${isEn
                  ? 'The response deadline is determined individually for each affected session.'
                  : 'Thời hạn phản hồi được xác định riêng theo từng phiên bị ảnh hưởng.'}
              </div>
            </div>
          </div>

          <div style="margin-bottom:18px;padding:16px 18px;border-radius:12px;background:rgba(201,154,71,0.1);border:1px solid rgba(201,154,71,0.3);font-size:13px;line-height:1.65;">
            <div style="font-size:14px;font-weight:700;color:#fde68a;margin-bottom:10px;">
              ${isEn ? '3. Your Available Options' : '3. Các phương án dành cho bạn'}
            </div>
            <div style="margin-bottom:10px;">
              <strong style="color:#ffffff;">${isEn ? 'Option 1 - Accept new schedule' : 'Phương án 1 - Đồng ý tham gia theo lịch mới'}</strong>
              <ul style="margin:6px 0 0;padding-left:18px;color:#e2e8f0;">
                <li>${isEn ? 'Your ticket remains valid for the new event schedule.' : 'Vé tiếp tục có hiệu lực theo lịch tổ chức mới.'}</li>
                <li>${isEn ? 'Your ticket code and order information remain unchanged.' : 'Giữ nguyên mã vé và thông tin đơn hàng.'}</li>
                <li>${isEn ? 'Your seat position is preserved if it remains valid after the adjustment.' : 'Giữ nguyên vị trí ghế nếu vị trí đó vẫn hợp lệ sau khi điều chỉnh.'}</li>
              </ul>
            </div>
            <div>
              <strong style="color:#ffffff;">${isEn ? 'Option 2 - Request refund' : 'Phương án 2 - Yêu cầu hoàn tiền'}</strong>
              <ul style="margin:6px 0 0;padding-left:18px;color:#e2e8f0;">
                <li>${isEn ? 'You may request a refund for each affected ticket.' : 'Bạn có quyền yêu cầu hoàn tiền đối với từng vé bị ảnh hưởng.'}</li>
                <li>${isEn ? "Refund amount, method, and processing time follow the event's refund policy." : 'Số tiền hoàn, phương thức và thời gian xử lý được áp dụng theo chính sách hoàn tiền của sự kiện.'}</li>
                <li>${isEn ? 'Each ticket can choose an option independently.' : 'Mỗi vé có thể được lựa chọn phương án độc lập.'}</li>
              </ul>
            </div>
          </div>

          <div style="margin-bottom:22px;padding:16px 18px;border-radius:12px;background:#121c38;border:1px solid rgba(255,255,255,0.08);font-size:13px;line-height:1.65;">
            <div style="font-size:14px;font-weight:700;color:#e6c17a;margin-bottom:8px;">
              ${isEn ? '4. Important Notes' : '4. Lưu ý quan trọng'}
            </div>
            <ul style="margin:0;padding-left:18px;color:#cbd5e1;">
              <li>${isEn ? 'Please select your option before the displayed response deadline.' : 'Vui lòng lựa chọn phương án trước thời hạn phản hồi được hiển thị.'}</li>
              <li>${isEn ? 'Silence is not treated as accepting the new schedule or automatically requesting a refund.' : 'Việc không phản hồi không được xem là đồng ý với lịch mới hoặc tự động đồng ý hoàn tiền.'}</li>
              <li>${isEn ? 'After the deadline passes, tickets without a choice will transition to overdue pending status under EventHub procedures.' : 'Khi hết thời hạn, các vé chưa có lựa chọn sẽ chuyển sang trạng thái chờ xử lý quá hạn theo quy trình EventHub.'}</li>
              <li>${isEn ? 'Sessions whose schedules did not change are not affected.' : 'Những phiên không bị thay đổi lịch không bị ảnh hưởng.'}</li>
            </ul>
          </div>

          <div style="margin-bottom:22px;text-align:center;">
            <a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:12px 26px;border-radius:999px;background:linear-gradient(90deg,#c99a47,#e6c17a);color:#0d1b2a;font-weight:800;font-size:14px;text-decoration:none;">
              ${isEn ? 'Choose Option in My Tickets' : 'Chọn phương án trong Vé của tôi'}
            </a>
          </div>

          <div style="border-top:1px solid rgba(255,255,255,0.08);padding-top:16px;font-size:13px;line-height:1.6;color:#cbd5e1;">
            <p style="margin:0 0 10px;">
              ${isEn
                ? 'We sincerely apologize for the inconvenience and thank you for your continued support.'
                : 'Chúng tôi chân thành xin lỗi vì sự bất tiện này và cảm ơn bạn đã đồng hành cùng sự kiện.'}
            </p>
            <p style="margin:0;font-weight:700;color:#ffffff;">${isEn ? 'Best regards,' : 'Trân trọng,'}</p>
            <p style="margin:4px 0 0;color:#e6c17a;">${escapeHtml(signatureLine)}</p>
          </div>
        </div>
      </div>
    </div>
  `;

  const sessionLines = sessions
    .map((s) => {
      const oldSchedule = formatScheduleRange(s.old_start_time, s.old_end_time, locale);
      const newSchedule = formatScheduleRange(s.new_start_time, s.new_end_time, locale);
      const oldVenue = formatVenueText(s.old_venue);
      const newVenue = formatVenueText(s.new_venue);
      const venueUnchanged = !s.venue_changed && (oldVenue === newVenue || newVenue === '—');
      const sDl = s.response_deadline ? ` (${isEn ? 'Deadline' : 'Hạn phản hồi'}: ${formatVnDateTime(s.response_deadline, locale)})` : '';
      return `- ${s.session_name || 'Session'}: ${oldSchedule} -> ${newSchedule} | ${isEn ? 'Venue' : 'Địa điểm'}: ${oldVenue} -> ${venueUnchanged ? (isEn ? 'No change' : 'Không thay đổi') : newVenue}${sDl}`;
    })
    .join('\n');

  const text = isEn
    ? `EVENT SCHEDULE ADJUSTMENT NOTICE\n${eventTitle}\n\nDear ${customerName || 'Customer'},\n\nThe organizer has adjusted the schedule for one or more sessions of the event for which you purchased tickets. We sincerely apologize for this change and appreciate your understanding.\n\n1. Reason for Schedule Adjustment\nReason: ${reasonLabel}\nDetails: ${reasonNote || '—'}\n\n2. Details of Affected Sessions\n${sessionLines}\nAffected tickets: ${affectedSummaryText}\nResponse deadline: ${deadlineText}\nThe response deadline is determined individually for each affected session.\n\n3. Your Available Options\n- Option 1 - Accept new schedule: Keep ticket valid, preserve ticket code/order info and seat if valid.\n- Option 2 - Request refund: Request refund per affected ticket under the event refund policy; each ticket can choose independently.\n\n4. Important Notes\n- Please choose before the deadline.\n- No response is not treated as acceptance or automatic refund.\n- Overdue tickets without choice move to overdue pending review.\n- Unchanged sessions are unaffected.\n\nPlease visit ${actionUrl} to make your selection.\n\nBest regards,\n${signatureLine}`
    : `THÔNG BÁO ĐIỀU CHỈNH LỊCH SỰ KIỆN\n${eventTitle}\n\nXin chào ${customerName || 'Quý khách'},\n\nBan tổ chức đã điều chỉnh lịch tổ chức một hoặc nhiều phiên thuộc sự kiện mà bạn đã mua vé. Chúng tôi thành thật xin lỗi vì sự thay đổi này và mong bạn thông cảm.\n\n1. Lý do điều chỉnh lịch\nLý do: ${reasonLabel}\nChi tiết: ${reasonNote || '—'}\n\n2. Chi tiết các phiên bị ảnh hưởng\n${sessionLines}\nVé bị ảnh hưởng: ${affectedSummaryText}\nThời hạn phản hồi: ${deadlineText}\nThời hạn phản hồi được xác định riêng theo từng phiên bị ảnh hưởng.\n\n3. Các phương án dành cho bạn\nPhương án 1 - Đồng ý tham gia theo lịch mới:\n- Vé tiếp tục có hiệu lực theo lịch tổ chức mới.\n- Giữ nguyên mã vé và thông tin đơn hàng.\n- Giữ nguyên vị trí ghế nếu vị trí đó vẫn hợp lệ sau khi điều chỉnh.\n\nPhương án 2 - Yêu cầu hoàn tiền:\n- Bạn có quyền yêu cầu hoàn tiền đối với từng vé bị ảnh hưởng.\n- Số tiền hoàn, phương thức và thời gian xử lý được áp dụng theo chính sách hoàn tiền của sự kiện.\n- Mỗi vé có thể được lựa chọn phương án độc lập.\n\n4. Lưu ý quan trọng\n- Vui lòng lựa chọn phương án trước thời hạn phản hồi được hiển thị.\n- Việc không phản hồi không được xem là đồng ý với lịch mới hoặc tự động đồng ý hoàn tiền.\n- Khi hết thời hạn, các vé chưa có lựa chọn sẽ chuyển sang trạng thái chờ xử lý quá hạn theo quy trình EventHub.\n- Những phiên không bị thay đổi lịch không bị ảnh hưởng.\n\nVui lòng truy cập ${actionUrl} để chọn phương án.\n\nChúng tôi chân thành xin lỗi vì sự bất tiện này và cảm ơn bạn đã đồng hành cùng sự kiện.\nTrân trọng,\n${signatureLine}`;

  return { subject, html, text };
}

function buildCustomerChoiceConfirmationEmail({
  customerName,
  eventTitle,
  sessionName,
  ticketCode,
  newStartTime,
  newEndTime,
  venue,
  choice,
  refundAmount,
  locale = 'vi',
}) {
  const isEn = locale === 'en';
  const isAccept = choice === 'ACCEPTED';
  const subject = isAccept
    ? isEn
      ? `[EventHub] Confirmed new schedule for ticket ${ticketCode}`
      : `[EventHub] Xác nhận đồng ý lịch mới cho vé ${ticketCode}`
    : isEn
      ? `[EventHub] Reschedule refund request submitted for ticket ${ticketCode}`
      : `[EventHub] Đã tiếp nhận yêu cầu hoàn tiền do dời lịch – Vé ${ticketCode}`;

  const text = isAccept
    ? isEn
      ? `Dear ${customerName || 'Customer'},\nYou have confirmed attendance for "${eventTitle}" (${sessionName}) on ${formatVnDateTime(newStartTime, locale)} - ${formatVnDateTime(newEndTime, locale)} at ${formatVenueText(venue)}. Your ticket ${ticketCode} remains valid.`
      : `Xin chào ${customerName || 'Quý khách'},\nBạn đã xác nhận đồng ý lịch mới cho sự kiện "${eventTitle}" (${sessionName}) vào lúc ${formatVnDateTime(newStartTime, locale)} - ${formatVnDateTime(newEndTime, locale)} tại ${formatVenueText(venue)}. Mã vé ${ticketCode} của bạn vẫn giữ nguyên hiệu lực.`
    : isEn
      ? `Dear ${customerName || 'Customer'},\nYour refund request for ticket ${ticketCode} (${eventTitle} - ${sessionName}) has been recorded (${Number(refundAmount || 0).toLocaleString('en-US')} VND).`
      : `Xin chào ${customerName || 'Quý khách'},\nYêu cầu hoàn tiền cho vé ${ticketCode} (${eventTitle} - ${sessionName}) đã được tiếp nhận (${Number(refundAmount || 0).toLocaleString('vi-VN')} VND).`;

  const html = `<div style="font-family:Arial,sans-serif;background:#070d1f;color:#e2e8f0;padding:24px;"><div style="max-width:600px;margin:auto;background:#0d172e;border:1px solid rgba(201,154,71,0.35);border-radius:14px;padding:22px;"><h2 style="color:#e6c17a;margin-top:0;">${escapeHtml(subject)}</h2><p style="line-height:1.6;white-space:pre-line;">${escapeHtml(text)}</p></div></div>`;

  return { subject, html, text };
}

module.exports = {
  buildEventRescheduleEmail,
  buildCustomerChoiceConfirmationEmail,
};
