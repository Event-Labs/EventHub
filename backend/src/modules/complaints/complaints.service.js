const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const logger = require('../../core/logger');
const complaintsRepository = require('./complaints.repository');
const notificationsRepository = require('../notifications/notifications.repository');
const notificationsService = require('../notifications/notifications.service');
const db = require('../../infrastructure/database/db.client');
const { sendEmail } = require('../../infrastructure/email/email.service');
const { escapeHtml } = require('../../core/security/htmlSanitizer');
const {
  unwrapPrivateDocumentUrl,
  signDocumentUrlForView,
} = require('../uploads/uploads.service');

function mapComplaintEvidence(complaint) {
  if (!complaint) return complaint;
  if (!Array.isArray(complaint.evidence_urls)) return complaint;
  return {
    ...complaint,
    evidence_urls: complaint.evidence_urls.map((u) => signDocumentUrlForView(u)),
  };
}

class ComplaintsService {
  async createComplaint(userId, payload) {
    const {
      eventId,
      organizerId,
      ticketId,
      orderId,
      category,
      title,
      description,
      evidenceUrls,
      contactEmail,
      contactPhone,
    } = payload;

    if (!title || !title.trim()) {
      throw new AppError('Tiêu đề khiếu nại không được để trống.', 400, ErrorCodes.VALIDATION_ERROR);
    }

    if (!description || !description.trim()) {
      throw new AppError('Nội dung chi tiết khiếu nại không được để trống.', 400, ErrorCodes.VALIDATION_ERROR);
    }

    if (!category) {
      throw new AppError('Vui lòng chọn danh mục khiếu nại.', 400, ErrorCodes.VALIDATION_ERROR);
    }

    // Auto-resolve event_id and order_id if ticketId is provided
    let finalEventId = eventId;
    let finalOrderId = orderId;
    let finalOrganizerId = organizerId;

    if (ticketId) {
      const ticketRes = await db.query(
        `SELECT t.id, COALESCE(t.order_id, oi.order_id) AS order_id, t.event_id, e.organizer_id, o.user_id
         FROM tickets t
         LEFT JOIN order_items oi ON oi.id = t.order_item_id
         LEFT JOIN orders o ON o.id = COALESCE(t.order_id, oi.order_id)
         LEFT JOIN events e ON e.id = t.event_id
         WHERE t.id = $1`,
        [ticketId]
      );
      if (ticketRes.rows.length === 0 || (userId && ticketRes.rows[0].user_id !== userId)) {
        throw new AppError('Vé không tồn tại hoặc không thuộc quyền sở hữu của bạn.', 403, ErrorCodes.AUTH_FORBIDDEN);
      }
      const tRow = ticketRes.rows[0];
      finalEventId = finalEventId || tRow.event_id;
      finalOrderId = finalOrderId || tRow.order_id;
      finalOrganizerId = finalOrganizerId || tRow.organizer_id;
    }

    if (finalOrderId) {
      const orderRes = await db.query(
        `SELECT id, user_id, organizer_id FROM orders WHERE id = $1`,
        [finalOrderId]
      );
      if (orderRes.rows.length === 0 || (userId && orderRes.rows[0].user_id !== userId)) {
        throw new AppError('Đơn hàng không tồn tại hoặc không thuộc quyền sở hữu của bạn.', 403, ErrorCodes.AUTH_FORBIDDEN);
      }
      finalOrganizerId = finalOrganizerId || orderRes.rows[0].organizer_id;
    }

    if (finalEventId && !finalOrganizerId) {
      const evRes = await db.query('SELECT organizer_id FROM events WHERE id = $1', [finalEventId]);
      if (evRes.rows.length > 0) {
        finalOrganizerId = evRes.rows[0].organizer_id;
      }
    }

    let finalContactEmail = contactEmail?.trim() || null;
    let finalContactPhone = contactPhone?.trim() || null;
    if (!finalContactEmail && userId) {
      const uRes = await db.query('SELECT email, phone FROM users WHERE id = $1', [userId]);
      if (uRes.rows.length > 0) {
        finalContactEmail = uRes.rows[0].email;
        finalContactPhone = finalContactPhone || uRes.rows[0].phone;
      }
    }

    const complaint = await complaintsRepository.createComplaint({
      customerId: userId,
      eventId: finalEventId,
      organizerId: finalOrganizerId,
      ticketId,
      orderId: finalOrderId,
      category,
      title: title.trim(),
      description: description.trim(),
      evidenceUrls: Array.isArray(evidenceUrls)
        ? evidenceUrls.map((u) => unwrapPrivateDocumentUrl(u)).filter(Boolean)
        : [],
      contactEmail: finalContactEmail,
      contactPhone: finalContactPhone,
    });

    // Notify customer
    try {
      await notificationsService.notifyCustomer(userId, {
        eventId: finalEventId || null,
        title: 'Khiếu nại của bạn đã được tiếp nhận',
        content: `Hệ thống EventHub đã ghi nhận khiếu nại "${complaint.title}" (Mã: #${complaint.id.slice(0, 8)}). Ban Quản trị sẽ xem xét và phản hồi trong thời gian sớm nhất.`,
        type: 'SYSTEM',
        metadata: {
          complaint_id: complaint.id,
          action_url: '/customer/complaints',
        },
      });
    } catch (notifErr) {
      logger.warn(`[ComplaintsService] Failed to send notification to customer: ${notifErr.message}`);
    }

    // Notify admins
    notificationsService.notifyAdmins({
      title: `Khiếu nại mới #${complaint.id.slice(0, 8)}`,
      content: `Khách hàng đã gửi khiếu nại về "${complaint.title}" (Danh mục: ${category}). Vui lòng kiểm tra và xử lý.`,
      type: 'SYSTEM',
      eventId: finalEventId || null,
      metadata: {
        complaint_id: complaint.id,
        action_url: '/admin/disputes',
      },
    }).catch((err) => logger.warn(`[ComplaintsService] Failed to notify admins: ${err.message}`));

    // Notify organizer if event or organizer is known
    if (finalOrganizerId) {
      (async () => {
        try {
          const orgUserRes = await db.query('SELECT user_id FROM organizers WHERE id = $1', [finalOrganizerId]);
          const orgUserId = orgUserRes.rows[0]?.user_id;
          if (orgUserId) {
            await notificationsService.notifyOrganizer(orgUserId, {
              title: `Khiếu nại mới từ khán giả: "${complaint.title}"`,
              content: `Khán giả đã gửi khiếu nại liên quan đến sự kiện của bạn. Ban Quản trị đang tiếp nhận và xem xét.`,
              type: 'SYSTEM',
              eventId: finalEventId || null,
              metadata: {
                complaint_id: complaint.id,
                event_id: finalEventId,
              },
            });
          }
        } catch (orgErr) {
          logger.warn(`[ComplaintsService] Failed to notify organizer: ${orgErr.message}`);
        }
      })();
    }

    return mapComplaintEvidence(complaint);
  }

  async getMyComplaints(userId) {
    const list = await complaintsRepository.findCustomerComplaints(userId);
    return Array.isArray(list) ? list.map(mapComplaintEvidence) : list;
  }

  async getAdminComplaints(filters) {
    const data = await complaintsRepository.findComplaints(filters);
    if (data && Array.isArray(data.items)) {
      return { ...data, items: data.items.map(mapComplaintEvidence) };
    }
    return data;
  }

  async getComplaintById(id, actor = null) {
    const complaint = await complaintsRepository.findComplaintById(id);
    if (!complaint) {
      throw new AppError('Không tìm thấy khiếu nại.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }
    if (actor) {
      const roles = (Array.isArray(actor.roles) ? actor.roles : [actor.role])
        .filter(Boolean)
        .map((r) => String(r).toUpperCase());
      const isAdmin = roles.includes('ADMIN') || roles.includes('SUPER_ADMIN');
      const actorId = actor.sub || actor.id;
      const isOwner = Boolean(actorId && String(complaint.customer_id) === String(actorId));
      if (!isAdmin && !isOwner) {
        throw new AppError('Bạn không có quyền xem khiếu nại này.', 403, ErrorCodes.AUTH_FORBIDDEN);
      }
    }
    return mapComplaintEvidence(complaint);
  }

  async updateComplaintStatus(id, { status, adminNote, adminUserId }) {
    const validStatuses = ['PENDING', 'IN_PROGRESS', 'RESOLVED', 'REJECTED'];
    if (!validStatuses.includes(status)) {
      throw new AppError('Trạng thái khiếu nại không hợp lệ.', 400, ErrorCodes.VALIDATION_ERROR);
    }

    const existing = await complaintsRepository.findComplaintById(id);
    if (!existing) {
      throw new AppError('Không tìm thấy khiếu nại.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const updated = await complaintsRepository.updateComplaintStatus(id, {
      status,
      adminNote: adminNote?.trim() || null,
      resolvedById: adminUserId,
    });

    // Notify customer if resolved or rejected
    if (['RESOLVED', 'REJECTED'].includes(status) && existing.customer_id) {
      const statusLabel = status === 'RESOLVED' ? 'Đã được giải quyết' : 'Đã được xử lý / Bác bỏ';
      try {
        await notificationsService.notifyCustomer(existing.customer_id, {
          eventId: existing.event_id || null,
          title: `Khiếu nại #${existing.id.slice(0, 8)}: ${statusLabel}`,
          content: `Ban Quản trị EventHub đã phản hồi khiếu nại "${existing.title}": ${adminNote ? `"${adminNote}"` : 'Trạng thái khiếu nại đã được cập nhật.'}`,
          type: 'SYSTEM',
          metadata: {
            complaint_id: existing.id,
            action_url: '/customer/complaints',
          },
        });
      } catch (notifErr) {
        logger.warn(`[ComplaintsService] Failed to send resolution notification: ${notifErr.message}`);
      }

      // Send email to customer
      const targetEmail = existing.contact_email || existing.customer_email;
      if (targetEmail) {
        try {
          const emailSubject = `[EventHub] Phản hồi khiếu nại #${existing.id.slice(0, 8)}: ${statusLabel}`;
          const emailHtml = `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
              <h2 style="color: #0f172a; margin-top: 0; padding-bottom: 12px; border-bottom: 2px solid #C99A47;">
                Phản hồi khiếu nại từ Ban Quản trị EventHub
              </h2>
              <p style="color: #334155; font-size: 15px;">Xin chào <strong>${escapeHtml(existing.customer_name || 'Quý khách')}</strong>,</p>
              <p style="color: #334155; font-size: 14px; line-height: 1.6;">
                Ban Quản trị EventHub đã xem xét và phản hồi về khiếu nại của bạn:
              </p>
              <div style="background-color: #f8fafc; border-left: 4px solid #C99A47; border-radius: 4px; padding: 14px 18px; margin: 18px 0;">
                <p style="margin: 0 0 8px 0; font-size: 14px; color: #1e293b;"><strong>Mã khiếu nại:</strong> #${escapeHtml(existing.id.slice(0, 8))}</p>
                <p style="margin: 0 0 8px 0; font-size: 14px; color: #1e293b;"><strong>Tiêu đề:</strong> ${escapeHtml(existing.title)}</p>
                <p style="margin: 0 0 8px 0; font-size: 14px; color: #1e293b;"><strong>Trạng thái:</strong> <span style="color: ${status === 'RESOLVED' ? '#10b981' : '#ef4444'}; font-weight: bold;">${escapeHtml(statusLabel)}</span></p>
                ${existing.event_title ? `<p style="margin: 0; font-size: 14px; color: #1e293b;"><strong>Sự kiện:</strong> ${escapeHtml(existing.event_title)}</p>` : ''}
              </div>
              <div style="background-color: #f1f5f9; border-radius: 8px; padding: 16px 20px; margin: 18px 0;">
                <h4 style="margin: 0 0 8px 0; color: #0f172a; font-size: 14px;">Nội dung phản hồi từ Admin:</h4>
                <p style="margin: 0; color: #334155; font-size: 14px; line-height: 1.6; white-space: pre-line;">${escapeHtml(adminNote || 'Khiếu nại của bạn đã được tiếp nhận và xử lý theo quy định.')}</p>
              </div>
              <p style="color: #64748b; font-size: 13px; line-height: 1.5; margin-top: 24px; border-top: 1px solid #e2e8f0; padding-top: 14px;">
                Cảm ơn bạn đã phản ánh thông tin giúp cộng đồng EventHub ngày một hoàn thiện hơn.<br/>
                Nếu có thêm thắc mắc, bạn có thể xem chi tiết tại mục <em>Khiếu nại & Phản ánh</em> trên hệ thống.
              </p>
            </div>
          `;
          setImmediate(() => {
            sendEmail({
              email: targetEmail,
              subject: emailSubject,
              message: `Phản hồi khiếu nại #${existing.id.slice(0, 8)}: ${statusLabel}\n\nNội dung phản hồi: ${adminNote || 'Đã xử lý'}`,
              html: emailHtml,
            })
              .then(() => {
                logger.info(`[ComplaintsService] Sent resolution email to ${targetEmail} for complaint #${existing.id}`);
              })
              .catch((mailErr) => {
                logger.warn(`[ComplaintsService] Failed to send complaint resolution email: ${mailErr.message}`);
              });
          });
        } catch (mailErr) {
          logger.warn(`[ComplaintsService] Failed to send complaint resolution email: ${mailErr.message}`);
        }
      }
    }

    return updated;
  }

  async getComplaintStats() {
    return complaintsRepository.getComplaintStats();
  }
}

module.exports = new ComplaintsService();

