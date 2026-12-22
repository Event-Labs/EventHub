const db = require('../../infrastructure/database/db.client');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const fieldCrypto = require('../../core/security/fieldCrypto');
const {
  encryptRefundBankAccount,
  decryptRefundBankAccount,
} = require('../../core/security/piiCrypto');
const {
  unwrapPrivateDocumentUrl,
  signDocumentUrlForView,
} = require('../uploads/uploads.service');
const env = require('../../config/env');
const logger = require('../../core/logger');
const ordersRepository = require('../orders/orders.repository');
const refundsRepository = require('./refunds.repository');
const refundPayoutAttemptsRepository = require('./refundPayoutAttempts.repository');
const refundStateMachine = require('./refundStateMachine');
const refundRuleEngine = require('./refundRuleEngine');
const payosRefundService = require('./payosRefund.service');
const paymentAuditService = require('../organizer-payments/paymentAudit.service');
const { AuditActions } = paymentAuditService;
const notificationsService = require('../notifications/notifications.service');
const { buildRefundConfirmationEmail } = require('./refundConfirmationEmail.service');
const { resolveBankName, resolveBankBin, BIN_TO_BANK_NAME } = require('../../common/utils/bankHelper');
const { extractDirectPayerBankInfo, isIntermediaryPayerAccount } = require('./refundAccountHelper');
const crypto = require('crypto');

// Apply the same session and event sale checks to single-ticket and order refunds.
const REFUND_SEAT_CAN_REOPEN = `
  es.status IN ('UPCOMING', 'ONGOING') AND es.end_time > NOW()
  AND EXISTS (
    SELECT 1 FROM events e
    JOIN ticket_types tt ON tt.event_session_id = es.id
    JOIN order_items oi ON oi.ticket_type_id = tt.id
    JOIN tickets t ON t.order_item_id = oi.id
    WHERE e.id = es.event_id AND e.status = 'PUBLISHED' AND e.deleted_at IS NULL
      AND oi.order_id = ss.order_id AND COALESCE(t.session_seat_id, oi.session_seat_id) = ss.id
      AND t.status = 'REFUNDED'
      AND (tt.sale_start IS NULL OR tt.sale_start <= NOW())
      AND (tt.sale_end IS NULL OR tt.sale_end >= NOW())
      AND e.sales_status = 'ON_SALE' AND e.end_time > NOW()
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(e.sales_blocks, '[]'::jsonb)) block
        WHERE block->>'released_at' IS NULL AND (
          COALESCE(block->'metadata'->>'scope', 'ALL') NOT IN ('SPECIFIC','SEATS','SESSIONS')
          OR (block->'metadata'->'session_ids') @> to_jsonb(es.id::text)
          OR block->'metadata'->>'ticket_type_id' = tt.id::text
          OR (block->'metadata'->'seat_ids') @> to_jsonb(s.id::text)
          OR (block->'metadata'->'seat_ids') @> to_jsonb(ss.id::text)
        )
      )
  )`;

class RefundsService {
  async cancelRefundRequest(customerId, refundId) {
    const client = await db.getClient();
    let refund;
    try {
      await client.query('BEGIN');
      // Organizer approval takes this same row lock before starting any payout.
      refund = await refundsRepository.findByIdForUpdate(refundId, client);
      if (!refund || refund.customer_id !== customerId) {
        throw new AppError('Không tìm thấy yêu cầu hoàn tiền.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }
      if (refund.status !== 'PENDING') {
        throw new AppError('Chỉ có thể hủy yêu cầu đang chờ duyệt.', 409, ErrorCodes.CONFLICT);
      }
      await client.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [refund.order_id]);
      const result = await client.query(
        `UPDATE refund_requests SET status = 'CANCELLED', updated_at = NOW(),
           audit_trail = COALESCE(audit_trail, '[]'::jsonb) || jsonb_build_array(
             jsonb_build_object('action','CUSTOMER_CANCEL_REFUND','actor_id',$2::uuid,
                                'role','CUSTOMER','timestamp',NOW(),'from','PENDING','to','CANCELLED'))
         WHERE id = $1 AND customer_id = $2 AND status = 'PENDING'`,
        [refundId, customerId],
      );
      if (!result.rowCount) {
        throw new AppError('Yêu cầu đã được xử lý.', 409, ErrorCodes.CONFLICT);
      }
      await client.query(
        `UPDATE tickets t SET status = 'VALID'
         FROM order_items oi, ticket_types tt, event_sessions es, events e
         WHERE oi.order_id = $1 AND t.order_item_id = oi.id
           AND ($2::uuid IS NULL OR t.id = $2)
           AND tt.id = oi.ticket_type_id AND es.id = COALESCE(t.event_session_id, tt.event_session_id)
           AND e.id = es.event_id AND e.status NOT IN ('CANCELLED','COMPLETED')
           AND es.status NOT IN ('CANCELLED','COMPLETED')
           AND COALESCE(es.end_time,e.end_time) > NOW()
           AND t.status = 'REFUND_PENDING' AND t.checked_in_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM refund_requests r WHERE r.order_id = $1
             AND (r.ticket_id IS NULL OR r.ticket_id = t.id)
             AND r.status NOT IN ('CANCELLED','REJECTED','FAILED'))`,
        [refund.order_id, refund.ticket_id],
      );
      await client.query(
        `UPDATE orders SET status = $2, updated_at = NOW()
         WHERE id = $1 AND status = 'REFUND_REQUESTED'
           AND NOT EXISTS (SELECT 1 FROM refund_requests WHERE order_id = $1
             AND status NOT IN ('CANCELLED','REJECTED','FAILED','REFUNDED'))`,
        [refund.order_id, Number(refund.order_total_amount) === 0 ? 'CONFIRMED' : 'PAID'],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    try {
      await notificationsService.notifyOrganizer(refund.organizer_id, {
        eventId: refund.event_id,
        title: 'Khách hàng đã hủy yêu cầu hoàn tiền',
        content: `Khách hàng đã hủy yêu cầu hoàn tiền cho vé ${refund.ticket_code || refund.id}.`,
        type: 'PAYMENT',
        metadata: { refund_id: refundId, order_id: refund.order_id, event_id: refund.event_id,
          action_url: `/organizer/refunds/${refundId}` },
      });
    } catch (error) {
      logger.warn(`[NOTIFY_REFUND_CANCELLED] ${error.message}`);
    }
    return { id: refundId, status: 'CANCELLED' };
  }

  /**
   * Customer submits a refund request for a ticket or order.
   * Performs validation via RefundRuleEngine, locks ticket atomically in REFUND_PENDING,
   * updates order status to REFUND_REQUESTED, creates the refund_requests row, and notifies organizer.
   */
  async submitRefundRequest(customerId, payload) {
    let {
      order_id,
      ticket_id,
      reason,
      customer_note,
      refund_method = 'PAYOS',
      bank_name,
      bank_account_number,
      bank_account_name,
      bank_info,
    } = payload;

    if (bank_info) {
      bank_name = bank_name || bank_info.bank_name;
      bank_account_number = bank_account_number || bank_info.account_number;
      bank_account_name = bank_account_name || bank_info.account_holder;
    }

    const client = await db.getClient();
    try {
      await client.query('BEGIN');

      // 1. Fetch order and ticket with row-level lock
      const data = await refundsRepository.getRefundContext(
        customerId,
        order_id,
        ticket_id,
        client,
        true,
      );

      if (!data) {
        throw new AppError(
          'Đơn hàng hoặc vé không tồn tại hoặc không thuộc về bạn.',
          404,
          ErrorCodes.RESOURCE_NOT_FOUND,
        );
      }

      order_id = data.order_id;
      if (!ticket_id) {
        const { rows: [ticketCountRow] } = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id WHERE oi.order_id = $1`,
          [order_id],
        );
        if (Number(ticketCountRow?.cnt || 0) > 1) {
          throw new AppError(
            'Đơn hàng có nhiều vé. Vui lòng chọn từng vé cụ thể để gửi yêu cầu hoàn tiền.',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }
        ticket_id = data.ticket_id || null;
      }

      if (ticket_id) {
        const { rows: [pendingReschedule] } = await client.query(
          `SELECT id FROM event_reschedule_ticket_responses WHERE ticket_id = $1 AND response_status = 'PENDING' LIMIT 1`,
          [ticket_id],
        );
        if (pendingReschedule) {
          throw new AppError(
            'Vé này đang nằm trong đợt dời lịch chờ xác nhận (được hoàn 100%). Vui lòng sử dụng mục Phản hồi dời lịch để yêu cầu hoàn tiền.',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }
      }

      // Resolve bank account: TH1 (fallback to original payment) vs TH2 (customer-supplied)
      const hasCustomBank = Boolean(
        (bank_account_number && String(bank_account_number).trim()) ||
        (bank_name && String(bank_name).trim())
      );

      let destinationSource = 'PAYER_ACCOUNT';

      if (hasCustomBank) {
        // TH2: Customer entered custom bank information
        destinationSource = 'CUSTOMER_INPUT';
        bank_name = bank_name ? String(bank_name).trim() : null;
        bank_account_number = bank_account_number ? String(bank_account_number).trim() : null;
        bank_account_name = bank_account_name ? String(bank_account_name).trim().toUpperCase() : null;

        if (isIntermediaryPayerAccount({ accountNumber: bank_account_number, accountHolder: bank_account_name })) {
          throw new AppError(
            'Không thể sử dụng tài khoản ví điện tử hoặc cổng trung gian làm tài khoản nhận hoàn tiền. Vui lòng nhập số tài khoản ngân hàng cá nhân.',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }
      } else {
        // TH1: Customer left bank info blank -> Fallback to original verified personal bank details
        destinationSource = 'PAYER_ACCOUNT';
        const { rows: poRows } = await client.query(
          `
          SELECT po.*
          FROM payment_orders po
          WHERE po.order_id = $1 AND po.status = 'PAID'
          ORDER BY po.paid_at DESC NULLS LAST, po.created_at DESC
          LIMIT 1
          `,
          [order_id],
        );

        const directBank = extractDirectPayerBankInfo(poRows[0], [data.organizer_id]);
        if (directBank.isIntermediary) {
          throw new AppError(
            'Đơn hàng được thanh toán qua ví điện tử hoặc cổng trung gian (như ZaloPay), hệ thống không thể tự động hoàn về ví. Vui lòng nhập đầy đủ Ngân hàng, Số tài khoản và Tên chủ tài khoản cá nhân để nhận tiền hoàn.',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }

        bank_account_number = directBank.accountNumber;
        bank_name = directBank.bankName;
        bank_account_name = directBank.accountHolder;
      }

      // 2. Check existing active refund
      const existing = await refundsRepository.findExistingActiveRefund(order_id, ticket_id, client);

      // 3. Evaluate eligibility and calculate net refund amount via Rule Engine
      const validation = refundRuleEngine.evaluateEligibility({
        ticket: ticket_id
          ? {
              id: ticket_id,
              customer_id: data.customer_id,
              status: data.ticket_status,
              checked_in_at: data.checked_in_at,
              session_seat_id: data.session_seat_id,
              session_start_time: data.session_start_time,
              session_end_time: data.session_end_time,
              final_price: data.ticket_final_price,
              unit_price: data.ticket_unit_price,
              ticket_source: data.ticket_source,
              payable_price: data.ticket_payable_price,
              refund_policy_snapshot: data.ticket_refund_policy_snapshot,
            }
          : null,
        order: {
          id: order_id,
          user_id: data.customer_id,
          status: data.order_status,
          total_amount: data.order_total_amount,
          subtotal: data.order_subtotal,
          discount_amount: data.order_discount_amount,
          refunded_amount: data.order_refunded_amount,
          platform_fee: data.order_platform_fee,
        },
        event: {
          id: data.event_id,
          start_time: data.event_start_time,
          end_time: data.event_end_time,
          refund_policy: data.event_refund_policy,
        },
        activeRefund: existing,
        customerId,
        reason,
        customerNote: customer_note,
        validateReason: true,
      });

      if (!validation.eligible) {
        throw new AppError(
          validation.reason || 'Yêu cầu hoàn tiền không hợp lệ theo chính sách của sự kiện.',
          400,
          validation.errorCode || ErrorCodes.INVALID_INPUT,
        );
      }

      // Guard against concurrent multi-ticket pending refund over-allocation
      const openRefundSum = await refundsRepository.sumOpenRefundAmountsForOrder(order_id, null, client);
      const remainingAfterOpen = Math.max(
        0,
        Number(data.order_total_amount || 0) - Number(data.order_refunded_amount || 0) - openRefundSum,
      );
      if (Number(validation.refundableAmount || 0) > remainingAfterOpen + 0.01) {
        throw new AppError(
          'Tổng số tiền các yêu cầu hoàn tiền đang mở vượt quá số tiền còn có thể hoàn của đơn hàng.',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }

      const fullReason = customer_note ? `${reason} (Ghi chú: ${customer_note})` : reason;

      // 4. Temporarily lock the ticket to REFUND_PENDING
      if (ticket_id) {
        const lockedTicket = await refundsRepository.lockTicketForRefund(ticket_id, client);
        if (!lockedTicket) {
          throw new AppError(
            'Vé không ở trạng thái hợp lệ để khóa hoàn tiền (có thể đã được xử lý hoặc thay đổi trạng thái).',
            409,
            ErrorCodes.CONFLICT,
          );
        }
      }

      // 5. Update order status to REFUND_REQUESTED
      await client.query(
        `UPDATE orders SET status = 'REFUND_REQUESTED', updated_at = now() WHERE id = $1`,
        [order_id],
      );

      // 6. Create refund_requests record with PENDING status (encrypt bank_account_number at rest)
      const encryptedBankAccountNumber = bank_account_number
        ? encryptRefundBankAccount(
            bank_account_number,
            data.event_organizer_id || data.organizer_id || 'platform',
          )
        : null;

      const created = await refundsRepository.create(
        {
          order_id,
          ticket_id: ticket_id || null,
          event_id: data.event_id,
          customer_id: customerId,
          organizer_id: data.organizer_id,
          refund_amount: validation.refundableAmount,
          refund_rate: validation.refundRate,
          policy_snapshot: validation.policy,
          reason: fullReason,
          refund_method,
          bank_name,
          bank_account_number: encryptedBankAccountNumber,
          bank_account_name,
          refund_destination_source: destinationSource,
        },
        client,
      );

      await client.query('COMMIT');

      // 7. Asynchronous Notification to Organizer & Admin
      try {
        if (data.organizer_id) {
          notificationsService
            .notifyOrganizer(data.organizer_id, {
              eventId: data.event_id,
              title: 'Yêu cầu hoàn tiền vé mới',
              content: `Có yêu cầu hoàn vé mới cho sự kiện "${data.event_title}". Mã vé: ${data.ticket_code || 'N/A'}, số tiền: ${validation.refundableAmount.toLocaleString('vi-VN')} VND.`,
              type: 'PAYMENT',
              metadata: {
                refund_id: created.id,
                order_id: order_id,
                event_id: data.event_id,
                action_url: `/organizer/refunds/${created.id}`,
              },
            })
            .catch((err) =>
              logger.warn(`[NOTIFY_ORGANIZER_REFUND_FAIL] ${err.message}`),
            );
        }

        notificationsService
          .notifyAdmins({
            eventId: data.event_id,
            title: `Yêu cầu hoàn tiền vé mới: "${data.event_title}"`,
            content: `Khách hàng đã yêu cầu hoàn vé cho sự kiện "${data.event_title}". Mã vé: ${data.ticket_code || 'N/A'}, số tiền: ${validation.refundableAmount.toLocaleString('vi-VN')} VND.`,
            type: 'PAYMENT',
            metadata: {
              refund_id: created.id,
              order_id: order_id,
              event_id: data.event_id,
              action_url: '/admin/disputes',
            },
          })
          .catch((err) =>
            logger.warn(`[NOTIFY_ADMIN_REFUND_FAIL] ${err.message}`),
          );
      } catch (notifyErr) {
        logger.warn(`[NOTIFY_ORGANIZER_FAIL] ${notifyErr.message}`);
      }

      return this.mapRefund(created);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async autoCloseExpiredRefunds() {
    try {
      const { rows } = await db.query(`
        UPDATE refund_requests
        SET auto_closed_at = NOW(),
            updated_at = NOW(),
            audit_trail = COALESCE(audit_trail, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
              'role', 'SYSTEM',
              'action', 'AUTO_CLOSE_REFUND',
              'timestamp', NOW()::text,
              'note', 'Tự động hoàn tất sau 72 giờ không có khiếu nại.'
            ))
        WHERE status = 'REFUNDED'
          AND refunded_at IS NOT NULL
          AND refunded_at <= NOW() - INTERVAL '72 hours'
          AND auto_closed_at IS NULL
          AND COALESCE(disputed, false) = false
        RETURNING id
      `);
      return rows;
    } catch (err) {
      logger.error('Failed to auto-close expired refunds:', err);
      return [];
    }
  }

  async getCustomerRefunds(customerId, filters = {}) {
    this.autoCloseExpiredRefunds().catch(() => {});
    const list = await refundsRepository.findByCustomer(customerId, filters);
    return list.map(this.mapRefund);
  }

  async getRefundDetail(refundId, userId, userRole) {
    this.autoCloseExpiredRefunds().catch(() => {});
    const refund = await refundsRepository.findById(refundId);
    if (!refund) {
      throw new AppError('Không tìm thấy yêu cầu hoàn tiền.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const roleUpper = String(userRole || '').toUpperCase();

    if (roleUpper === 'ADMIN' || roleUpper === 'SUPER_ADMIN') {
      return this.mapRefund(refund);
    }

    if (roleUpper === 'CUSTOMER' || roleUpper === 'USER') {
      if (refund.customer_id !== userId) {
        throw new AppError('Bạn không có quyền xem yêu cầu hoàn tiền này.', 403, ErrorCodes.AUTH_FORBIDDEN);
      }
      return this.mapRefund(refund);
    }

    if (roleUpper === 'ORGANIZER') {
      const isOwner =
        refund.organizer_id === userId ||
        (refund.event_id && (await refundsRepository.isEventOwnedByUser(refund.event_id, userId)));
      if (!isOwner) {
        throw new AppError('Yêu cầu hoàn tiền không thuộc sự kiện của bạn.', 403, ErrorCodes.AUTH_FORBIDDEN);
      }
      return this.mapRefund(refund);
    }

    throw new AppError('Bạn không có quyền xem yêu cầu hoàn tiền này.', 403, ErrorCodes.AUTH_FORBIDDEN);
  }

  async getOrganizerRefunds(organizerUserId, filters = {}, userRole = 'ORGANIZER') {
    this.autoCloseExpiredRefunds().catch(() => {});
    const list = await refundsRepository.findByOrganizer(organizerUserId, filters, userRole);
    return list.map(this.mapRefund);
  }

  async _resolvePayosChannelForRefund(refund, paymentOrder = null, client = db) {
    let effectiveChannel = paymentOrder;
    try {
      const latestChannelRes = await client.query(
        `SELECT * FROM organizer_payment_channels 
         WHERE organizer_id = (SELECT organizer_id FROM events WHERE id = $1)
            OR organizer_id = $2
            OR organizer_id IN (SELECT id FROM organizers WHERE user_id = $2)
         ORDER BY is_default DESC NULLS LAST, updated_at DESC LIMIT 1`,
        [refund.event_id, refund.organizer_id],
      );
      const latest = latestChannelRes.rows[0];
      if (latest) {
        effectiveChannel = {
          ...(paymentOrder || {}),
          id: latest.id || paymentOrder?.id || null,
          organizer_id: latest.organizer_id || paymentOrder?.organizer_id,
          client_id: latest.client_id || paymentOrder?.client_id,
          api_key_encrypted: latest.api_key_encrypted || paymentOrder?.api_key_encrypted,
          checksum_key_encrypted: latest.checksum_key_encrypted || paymentOrder?.checksum_key_encrypted,
          payout_client_id: latest.payout_client_id ?? paymentOrder?.payout_client_id,
          payout_api_key_encrypted: latest.payout_api_key_encrypted ?? paymentOrder?.payout_api_key_encrypted,
          payout_checksum_key_encrypted: latest.payout_checksum_key_encrypted ?? paymentOrder?.payout_checksum_key_encrypted,
          payout_status: latest.payout_status ?? paymentOrder?.payout_status,
          channel_status: latest.status ?? paymentOrder?.channel_status ?? null,
          config_version: latest.config_version ?? paymentOrder?.config_version ?? 1,
          payout_config_version: latest.payout_config_version ?? paymentOrder?.payout_config_version ?? 1,
        };
      }
    } catch (_) {
      // Fallback gracefully to paymentOrder
    }
    return effectiveChannel;
  }

  _dispatchRefundSuccessNotification(refund, updated, refundMethod = 'PAYOS') {
    setImmediate(() => {
      try {
        const emailData = buildRefundConfirmationEmail(refund, updated, {
          refundMethod,
        });

        notificationsService
          .notifyCustomer(
            refund.customer_id,
            {
              eventId: refund.event_id,
              title: 'Hoàn tiền vé thành công',
              content: `Yêu cầu hoàn tiền vé ${refund.ticket_code || 'đơn ' + refund.order_code} đã hoàn tất. Số tiền: ${Number(updated.refund_amount).toLocaleString('vi-VN')} VND.`,
              type: 'PAYMENT',
              metadata: {
                action_url: '/my-tickets',
                event_id: refund.event_id,
              },
            },
            {
              email: refund.customer_email,
              subject: emailData.subject,
              message: emailData.text,
              html: emailData.html,
            },
          )
          .catch((err) => logger.warn(`[NOTIFY_REFUND_SUCCESS_FAIL] ${err.message}`));
      } catch (err) {
        logger.warn(`[NOTIFY_REFUND_SUCCESS_ERR] ${err.message}`);
      }
    });
  }

  /**
   * Atomically & idempotently finalizes a confirmed refund inside a DB transaction:
   * - Invalidates refunded ticket(s) -> REFUNDED
   * - Releases corresponding session_seats (guarded by order_id) & GA ticket inventory
   * - Updates order_items.refunded_amount, orders.refunded_amount, payment_orders.refunded_amount
   * - Updates orders.status (REFUNDED if all tickets refunded; PAID/CONFIRMED if partial & no pending refunds remain)
   * - Restores promo_codes.used_count & per-user eligibility ONLY when the entire order is refunded
   */
  async finalizeRefundSuccessInTx(client, lockedRefund, details = {}) {
    if (lockedRefund.status === 'CANCELLED') {
      throw new AppError('Yêu cầu hoàn tiền đã bị hủy.', 409, ErrorCodes.CONFLICT);
    }
    const existingAudit = Array.isArray(lockedRefund.audit_trail) ? lockedRefund.audit_trail : [];
    const alreadyEffectsApplied = existingAudit.some(
      (entry) => entry && entry.action === 'FINALIZE_REFUND_EFFECTS',
    );

    if (lockedRefund.status === 'REFUNDED' && alreadyEffectsApplied) {
      return { refund: lockedRefund, alreadyFinalized: true };
    }

    const finalRefundAmount = Number(
      details.finalRefundAmount !== undefined && details.finalRefundAmount !== null
        ? details.finalRefundAmount
        : lockedRefund.refund_amount || 0,
    );

    const { rows: [lockedOrder] } = await client.query(
      `SELECT id, status, total_amount, refunded_amount, promo_code_id, status_reason
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [lockedRefund.order_id],
    );

    if (!alreadyEffectsApplied) {
      if (lockedOrder) {
        const currentRefunded = Number(lockedOrder.refunded_amount || 0);
        const maxTotal = Number(lockedOrder.total_amount || 0);
        if (currentRefunded + finalRefundAmount > maxTotal + 0.01) {
          throw new AppError(
            `Số tiền hoàn (${finalRefundAmount}) vượt quá phần tiền còn lại của đơn hàng (${Math.max(0, maxTotal - currentRefunded)}).`,
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }
      }

      if (lockedRefund.ticket_id) {
        const { rows: [lockedTicket] } = await client.query(
          `SELECT id, status, session_seat_id, order_item_id
           FROM tickets
           WHERE id = $1
           FOR UPDATE`,
          [lockedRefund.ticket_id],
        );

        await refundsRepository.invalidateTicketForRefund(lockedRefund.ticket_id, client);

        const seatToRelease = lockedTicket?.session_seat_id || lockedRefund.session_seat_id;
        if (seatToRelease) {
          const { rows: [seatCheck] } = await client.query(
            `SELECT ss.id
             FROM session_seats ss
             JOIN event_sessions es ON es.id = ss.event_session_id
             JOIN seats s ON s.id = ss.seat_id
             WHERE ss.id = $1
               AND ${REFUND_SEAT_CAN_REOPEN}
               AND (es.seat_map_id IS NULL OR s.seat_map_id = es.seat_map_id)`,
            [seatToRelease],
          );
          if (seatCheck) {
            await refundsRepository.releaseSessionSeat(seatToRelease, lockedRefund.order_id, client);
          }
        }

        if (lockedTicket?.order_item_id) {
          await client.query(
            `UPDATE order_items
             SET refunded_amount = COALESCE(refunded_amount, 0) + $2
             WHERE id = $1`,
            [lockedTicket.order_item_id, finalRefundAmount],
          );
        }
      } else if (lockedRefund.order_id) {
        const { rows: invalidatedTickets } = await client.query(
          `UPDATE tickets
           SET status = 'REFUNDED'
           WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = $1)
             AND status IN ('VALID', 'REFUND_PENDING', 'REFUND_REQUESTED')
           RETURNING id, session_seat_id`,
          [lockedRefund.order_id],
        );

        await client.query(
          `UPDATE session_seats ss
           SET status = 'AVAILABLE', held_by = NULL, held_until = NULL, order_id = NULL
           FROM event_sessions es, seats s
           WHERE ss.order_id = $1
             AND ss.status != 'AVAILABLE'
             AND es.id = ss.event_session_id
             AND s.id = ss.seat_id
             AND ${REFUND_SEAT_CAN_REOPEN}
             AND (es.seat_map_id IS NULL OR s.seat_map_id = es.seat_map_id)`,
          [lockedRefund.order_id],
        );

        if (invalidatedTickets.length > 0) {
          const orderTotal = Math.max(1, Number(lockedOrder?.total_amount || 1));
          const ratio = Math.min(1, Math.max(0, finalRefundAmount / orderTotal));
          await client.query(
            `UPDATE order_items
             SET refunded_amount = LEAST(
               COALESCE(final_price, unit_price * quantity),
               COALESCE(refunded_amount, 0) + ROUND(COALESCE(final_price, unit_price * quantity) * $2, 2)
             )
             WHERE order_id = $1`,
            [lockedRefund.order_id, ratio],
          );
        }
      }

      if (lockedOrder) {
        await client.query(
          `UPDATE orders
           SET refunded_amount = LEAST(GREATEST(total_amount, 0), COALESCE(refunded_amount, 0) + $2),
               updated_at = NOW()
           WHERE id = $1`,
          [lockedRefund.order_id, finalRefundAmount],
        );

        await client.query(
          `UPDATE payment_orders
           SET refunded_amount = LEAST(GREATEST(amount, 0), COALESCE(refunded_amount, 0) + $2),
               updated_at = NOW()
           WHERE id = (
             SELECT id FROM payment_orders
             WHERE order_id = $1 AND status = 'PAID'
             ORDER BY paid_at DESC NULLS LAST, created_at DESC
             LIMIT 1
           )`,
          [lockedRefund.order_id, finalRefundAmount],
        );
      }

      const remainingActive = await refundsRepository.countActiveOrderTickets(lockedRefund.order_id, client);
      const isUnissuedLatePayment = ['PAID_AFTER_EXPIRY', 'LATE_PAYMENT', 'PAID_AFTER_EVENT_CANCELLED', 'PAID_AFTER_SESSION_RESCHEDULED'].includes(
        String(lockedOrder?.status_reason || '').toUpperCase(),
      );
      if (remainingActive === 0) {
        await client.query(
          `UPDATE orders SET status = 'REFUNDED', updated_at = NOW() WHERE id = $1`,
          [lockedRefund.order_id],
        );
        if (lockedOrder?.promo_code_id && !isUnissuedLatePayment) {
          await ordersRepository.revertPromoCodeUsageForOrder(lockedRefund.order_id, client);
        }
      } else {
        // Partial refund: keep remaining valid tickets usable and keep voucher consumed on the order
        const { rows: otherOpenRefunds } = await client.query(
          `SELECT 1 FROM refund_requests
           WHERE order_id = $1 AND id != $2
             AND status IN ('PENDING', 'APPROVED', 'AWAITING_BANK_INFO', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED', 'RECONCILING')
           LIMIT 1`,
          [lockedRefund.order_id, lockedRefund.id],
        );
        if (otherOpenRefunds.length === 0) {
          const targetOrderStatus = Number(lockedOrder?.total_amount || 0) === 0 ? 'CONFIRMED' : 'PAID';
          await client.query(
            `UPDATE orders
             SET status = $2,
                 status_reason = COALESCE(status_reason, 'PARTIALLY_REFUNDED'),
                 updated_at = NOW()
             WHERE id = $1 AND status = 'REFUND_REQUESTED'`,
            [lockedRefund.order_id, targetOrderStatus],
          );
        }
      }
    }

    const nextAudit = alreadyEffectsApplied
      ? existingAudit
      : [
          ...existingAudit,
          {
            role: details.actorRole || 'SYSTEM',
            action: 'FINALIZE_REFUND_EFFECTS',
            source: details.source || 'SYSTEM',
            transaction_ref: details.transactionRef || lockedRefund.organizer_transaction_ref || null,
            gateway_ref: details.gatewayRef || lockedRefund.gateway_refund_ref || null,
            refunded_amount: finalRefundAmount,
            timestamp: new Date().toISOString(),
          },
        ];

    const updated = await refundsRepository.updateStatus(
      lockedRefund.id,
      {
        status: 'REFUNDED',
        refund_amount: finalRefundAmount,
        organizer_note: details.note !== undefined ? details.note : lockedRefund.organizer_note,
        organizer_proof_url: details.proofUrl !== undefined ? details.proofUrl : lockedRefund.organizer_proof_url,
        organizer_transaction_ref: details.transactionRef !== undefined ? details.transactionRef : lockedRefund.organizer_transaction_ref,
        gateway_refund_ref: details.gatewayRef !== undefined ? details.gatewayRef : lockedRefund.gateway_refund_ref,
        processed_by_id: details.reviewerId !== undefined ? details.reviewerId : lockedRefund.processed_by_id,
        reviewed_at: lockedRefund.reviewed_at || new Date(),
        refunded_at: lockedRefund.refunded_at || new Date(),
        failure_code: null,
        reconcile_note: null,
        audit_trail: nextAudit,
      },
      client,
    );

    if (!alreadyEffectsApplied) {
      await paymentAuditService.record({
        actorId: details.reviewerId || null,
        actorRole: details.actorRole || 'SYSTEM',
        organizerId: lockedRefund.event_organizer_id || lockedRefund.organizer_id,
        action: AuditActions.REFUND_COMPLETED,
        refundId: lockedRefund.id,
        outcome: 'SUCCESS',
        afterState: {
          status: 'REFUNDED',
          refund_amount: finalRefundAmount,
          source: details.source || 'SYSTEM',
          transaction_ref: details.transactionRef || lockedRefund.organizer_transaction_ref || null,
        },
        client,
      });
    }

    if (lockedRefund.reschedule_request_id) {
      try {
        const reschedulingService = require('../rescheduling/rescheduling.service');
        await reschedulingService.syncRescheduleStatusInTx(
          client,
          lockedRefund.reschedule_request_id,
          details.reviewerId || null,
          details.actorRole || 'SYSTEM',
        );
      } catch (syncErr) {
        logger.warn(`[RESCHEDULE_SYNC_AFTER_REFUND_ERR] ${syncErr.message}`);
      }
    }

    return { refund: updated, alreadyFinalized: false };
  }

  /**
   * Organizer approves or rejects a refund request.
   * If REJECT: reverts ticket from REFUND_PENDING to VALID, restores order to PAID if no other pending refunds.
   * If APPROVE (PayOS): transitions to PROCESSING before PayOS call; only releases ticket/seat/GA inventory & voucher when PayOS confirms completion (sync or webhook).
   */
  async processRefundByOrganizer(
    organizerUserId,
    refundId,
    payload,
    reviewerId,
    userRole = 'ORGANIZER',
    options = {},
  ) {
    const client = await db.getClient();
    let lockedRefund = null;
    let preparedAttempt = null;
    let paymentOrder = null;
    let effectiveChannel = null;
    let isManual = false;
    let finalNote = null;
    let finalProofUrl = null;
    let finalTransactionRef = null;
    let requestedAmount = 0;

    try {
      await client.query('BEGIN');

      const refund = await refundsRepository.findByIdForUpdate(refundId, client);
      if (!refund) {
        throw new AppError('Không tìm thấy yêu cầu hoàn tiền.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }

      if (userRole !== 'ADMIN' && userRole !== 'admin') {
        const isOwner =
          refund.organizer_id === organizerUserId ||
          (refund.event_id && (await refundsRepository.isEventOwnedByUser(refund.event_id, organizerUserId)));
        if (!isOwner) {
          throw new AppError('Yêu cầu hoàn tiền không thuộc sự kiện của bạn.', 403, ErrorCodes.AUTH_FORBIDDEN);
        }
      }

      const { action, proof_url, transaction_ref, refund_method } = payload;
      if (refund.status === 'CANCELLED') {
        throw new AppError('Khách hàng đã hủy yêu cầu hoàn tiền.', 409, ErrorCodes.CONFLICT);
      }
      const note = payload.organizer_note || payload.reject_reason || payload.note;
      const activeAttempt = await refundPayoutAttemptsRepository.findActiveByRefundIdForUpdate(refundId, client);

      // ─────────────────────────────────────────────────────────────
      // Case 1: Organizer REJECTS Request
      // ─────────────────────────────────────────────────────────────
      if (action === 'REJECT') {
        if (refundStateMachine.isMandatoryRefund(refund)) {
          throw new AppError(
            'Không thể từ chối yêu cầu hoàn tiền bắt buộc (do dời lịch, hủy sự kiện hoặc thanh toán trễ).',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }
        if (!refundStateMachine.canOrganizerReject(refund, Boolean(activeAttempt))) {
          throw new AppError(
            'Không thể từ chối yêu cầu hoàn tiền ở trạng thái hiện tại hoặc khi lệnh chi tiền đang xử lý/đối soát.',
            409,
            ErrorCodes.REFUND_ALREADY_PROCESSED,
          );
        }

        const existingAudit = Array.isArray(refund.audit_trail) ? refund.audit_trail : [];
        const updated = await refundsRepository.updateStatus(
          refundId,
          {
            status: 'REJECTED',
            organizer_note: note || 'Nhà tổ chức từ chối yêu cầu hoàn tiền.',
            processed_by_id: reviewerId,
            reviewed_at: new Date(),
            audit_trail: [
              ...existingAudit,
              {
                role: userRole,
                action: 'REJECT_REFUND',
                reason: note || 'Nhà tổ chức từ chối yêu cầu hoàn tiền.',
                timestamp: new Date().toISOString(),
              },
            ],
          },
          client,
        );

        await paymentAuditService.record({
          actorId: reviewerId,
          actorRole: userRole,
          organizerId: refund.event_organizer_id || refund.organizer_id,
          action: AuditActions.REFUND_REJECTED,
          refundId,
          outcome: 'SUCCESS',
          beforeState: { status: refund.status },
          afterState: { status: 'REJECTED', reason: note },
          client,
        });

        // Unlock ticket(s): REFUND_PENDING / REFUND_REQUESTED -> VALID (never release inventory or restore voucher!)
        if (refund.ticket_id) {
          await refundsRepository.unlockTicketFromRefund(refund.ticket_id, client);
        } else if (refund.order_id) {
          await client.query(
            `UPDATE tickets
             SET status = 'VALID'
             WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = $1)
               AND status IN ('REFUND_PENDING', 'REFUND_REQUESTED')`,
            [refund.order_id],
          );
        }

        // Restore order status to PAID (or CONFIRMED for 0đ orders) if no other pending refund requests exist
        const otherPending = await client.query(
          `SELECT 1 FROM refund_requests WHERE order_id = $1 AND id != $2 AND status IN ('PENDING', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED') LIMIT 1`,
          [refund.order_id, refundId],
        );
        if (otherPending.rows.length === 0) {
          const targetStatus = Number(refund.order_total_amount || 0) === 0 ? 'CONFIRMED' : 'PAID';
          await client.query(
            `UPDATE orders SET status = $1, updated_at = now() WHERE id = $2 AND status = 'REFUND_REQUESTED'`,
            [targetStatus, refund.order_id],
          );
        }

        if (refund.reschedule_request_id) {
          try {
            const reschedulingService = require('../rescheduling/rescheduling.service');
            await reschedulingService.syncRescheduleStatusInTx(client, refund.reschedule_request_id, reviewerId, userRole);
          } catch (syncErr) {
            logger.warn(`[RESCHEDULE_SYNC_AFTER_REJECT_ERR] ${syncErr.message}`);
          }
        }

        await client.query('COMMIT');

        try {
          notificationsService
            .notifyCustomer(
              refund.customer_id,
              {
                eventId: refund.event_id,
                title: 'Yêu cầu hoàn tiền vé đã bị từ chối',
                content: `Yêu cầu hoàn tiền cho vé ${refund.ticket_code || 'đơn hàng ' + refund.order_code} đã bị từ chối. Lý do: ${note || 'Không đủ điều kiện theo chính sách'}.`,
                type: 'PAYMENT',
                metadata: {
                  action_url: '/my-tickets',
                  event_id: refund.event_id,
                },
              },
              { email: refund.customer_email },
            )
            .catch((err) => logger.warn(`[NOTIFY_REFUND_REJECT_FAIL] ${err.message}`));
        } catch (e) {
          // ignore
        }

        return this.mapRefund(updated);
      }

      // ─────────────────────────────────────────────────────────────
      // Case 2: Organizer APPROVES Request (Automated PayOS or Manual)
      // ─────────────────────────────────────────────────────────────
      if (action === 'APPROVE' || action === 'REFUND' || action === 'CONFIRM_REFUNDED') {
        isManual = action === 'REFUND' || action === 'CONFIRM_REFUNDED' || refund_method === 'MANUAL_BANK_TRANSFER' || Boolean(proof_url || transaction_ref);
        finalTransactionRef = transaction_ref || null;
        finalProofUrl = unwrapPrivateDocumentUrl(proof_url) || null;
        finalNote = note;

        // Validate final_refund_amount strictly against approved amount and order remaining refundable
        const approvedCap = Number(refund.refund_amount || 0);
        requestedAmount = payload.final_refund_amount !== undefined && payload.final_refund_amount !== null
          ? Number(payload.final_refund_amount)
          : approvedCap;

        if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
          throw new AppError('Số tiền hoàn phải lớn hơn 0.', 400, ErrorCodes.INVALID_INPUT);
        }
        if (requestedAmount > approvedCap + 0.01) {
          throw new AppError(
            `Số tiền hoàn (${requestedAmount}) không được vượt quá số tiền đã duyệt (${approvedCap}).`,
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }
        const openOtherSum = await refundsRepository.sumOpenRefundAmountsForOrder(refund.order_id, refund.id, client);
        const orderRemaining = Math.max(
          0,
          Number(refund.order_total_amount || 0) - Number(refund.order_refunded_amount || 0) - openOtherSum,
        );
        if (requestedAmount > orderRemaining + 0.01) {
          throw new AppError(
            `Số tiền hoàn vượt quá số tiền còn có thể hoàn của đơn hàng (${orderRemaining}).`,
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }

        if (isManual) {
          if (!refundStateMachine.canManualRefund(refund, Boolean(activeAttempt))) {
            throw new AppError(
              'Giao dịch hoàn tiền đang được đối soát hoặc đang xử lý tự động qua payOS. Không thể chuyển sang hoàn tiền thủ công.',
              409,
              ErrorCodes.CONFLICT,
            );
          }

          const manualNote = finalNote || `Đã hoàn tiền thủ công qua chuyển khoản ngân hàng (Mã GD: ${finalTransactionRef || 'N/A'})`;
          const { refund: updated, alreadyFinalized } = await this.finalizeRefundSuccessInTx(client, refund, {
            finalRefundAmount: requestedAmount,
            note: manualNote,
            proofUrl: finalProofUrl,
            transactionRef: finalTransactionRef,
            reviewerId,
            actorRole: userRole,
            source: 'MANUAL_BANK_TRANSFER',
          });

          await client.query('COMMIT');
          if (!alreadyFinalized) {
            this._dispatchRefundSuccessNotification(refund, updated, payload.refund_method || 'MANUAL_BANK_TRANSFER');
          }
          return this.mapRefund(updated);
        }

        // Automated Gateway API via PayOS:
        if (!refundStateMachine.canAutoPayout(refund, Boolean(activeAttempt))) {
          throw new AppError(
            'Lệnh hoàn tiền qua PayOS đang được xử lý hoặc đang đối soát với đơn vị thanh toán. Vui lòng không thực hiện lại để tránh chuyển tiền trùng.',
            409,
            ErrorCodes.CONFLICT,
          );
        }

        paymentOrder = await refundsRepository.findPaymentOrderWithChannel(refund.order_id, client);
        effectiveChannel = await this._resolvePayosChannelForRefund(refund, paymentOrder, client);

        if (effectiveChannel?.channel_status === 'FROZEN' || effectiveChannel?.payout_status === 'FROZEN') {
          throw new AppError(
            'Kênh thanh toán/chi hộ PayOS đang tạm khóa khẩn cấp để xử lý bảo mật. Vui lòng mở khóa hoặc xoay vòng khóa trước khi phát lệnh chi hoàn tiền mới.',
            409,
            'PAYMENT_CHANNEL_FROZEN',
          );
        }

        // Snapshot destination bank & pre-persist deterministic reference_id + idempotency_key BEFORE calling PayOS
        const targetBankName = refund.bank_name;
        const targetBin = resolveBankBin(targetBankName);
        const decryptedAcc = refund.bank_account_number
          ? decryptRefundBankAccount(refund.bank_account_number, [
              refund.organizer_id,
              refund.event_organizer_id,
              refund.order_organizer_id,
              'platform',
            ])
          : null;

        if (!targetBin || !decryptedAcc || !refund.bank_account_name) {
          throw new AppError(
            'Thiếu thông tin tài khoản ngân hàng hợp lệ của người nhận để tạo lệnh chi PayOS.',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }

        const prevAttempt = await refundPayoutAttemptsRepository.findLatestByRefundIdForUpdate(refundId, client);
        const attemptNumber = await refundPayoutAttemptsRepository.getNextAttemptNumber(refundId, client);
        const refId = `RF_${String(refundId).replace(/-/g, '').slice(0, 12)}_${attemptNumber}`;
        const idempHex = crypto
          .createHash('sha256')
          .update(`eventhub:payos-refund:${refundId}:attempt:${attemptNumber}`)
          .digest('hex');
        const idempotencyKey = `${idempHex.slice(0, 8)}-${idempHex.slice(8, 12)}-4${idempHex.slice(13, 16)}-a${idempHex.slice(17, 20)}-${idempHex.slice(20, 32)}`;

        const encryptedSnapshotAcc = encryptRefundBankAccount(
          decryptedAcc,
          effectiveChannel?.organizer_id || refund.event_organizer_id || refund.organizer_id || 'platform',
        );

        preparedAttempt = await refundPayoutAttemptsRepository.createPreparedAttempt({
          refund_id: refundId,
          attempt_number: attemptNumber,
          previous_attempt_id: prevAttempt?.id || null,
          organizer_id: effectiveChannel?.organizer_id || refund.event_organizer_id || refund.organizer_id,
          customer_id: refund.customer_id || null,
          payment_channel_id: effectiveChannel?.id || null,
          payout_channel_version: Number(effectiveChannel?.payout_config_version || effectiveChannel?.config_version || 1),
          reference_id: refId,
          idempotency_key: idempotencyKey,
          destination_bank_bin: targetBin,
          destination_bank_name: resolveBankName(targetBankName) || targetBankName,
          destination_account_number_encrypted: encryptedSnapshotAcc,
          destination_account_holder: refund.bank_account_name,
          refund_amount: requestedAmount,
          currency: 'VND',
        }, client);

        const nextRetryCount = refund.status === 'FAILED' ? Number(refund.retry_count || 0) + 1 : Number(refund.retry_count || 0);
        const existingAudit = Array.isArray(refund.audit_trail) ? refund.audit_trail : [];

        lockedRefund = await refundsRepository.updateStatus(
          refundId,
          {
            status: 'PROCESSING',
            execution_mode: 'PAYOS_AUTO',
            gateway_refund_ref: refId,
            processed_by_id: reviewerId,
            reviewed_at: refund.reviewed_at || new Date(),
            retry_count: nextRetryCount,
            failure_code: null,
            reconcile_note: null,
            audit_trail: [
              ...existingAudit,
              {
                role: userRole,
                action: 'INITIATE_PAYOS_REFUND',
                attempt_number: attemptNumber,
                reference_id: refId,
                timestamp: new Date().toISOString(),
              },
            ],
          },
          client,
        );

        await paymentAuditService.record({
          actorId: reviewerId,
          actorRole: userRole,
          organizerId: effectiveChannel?.organizer_id || refund.event_organizer_id || refund.organizer_id,
          action: AuditActions.REFUND_SUBMITTED,
          paymentChannelId: effectiveChannel?.id || null,
          channelType: 'PAYOUT',
          refundId,
          outcome: 'SUCCESS',
          afterState: {
            attempt_number: attemptNumber,
            reference_id: refId,
            amount: requestedAmount,
          },
          configVersion: Number(effectiveChannel?.payout_config_version || effectiveChannel?.config_version || 1),
          client,
        });

        await client.query('COMMIT');
      } else {
        throw new AppError('Hành động xử lý không hợp lệ (APPROVE, REJECT, REFUND).', 400, ErrorCodes.INVALID_INPUT);
      }
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    // Phase 2: Execute PayOS Payout API OUTSIDE the DB transaction lock
    const payosResult = await payosRefundService.processRefund({
      refundRequest: {
        ...lockedRefund,
        prePersistedReferenceId: preparedAttempt.reference_id,
        prePersistedIdempotencyKey: preparedAttempt.idempotency_key,
        attempt_number: preparedAttempt.attempt_number,
      },
      paymentOrder,
      channel: effectiveChannel,
      amount: requestedAmount,
      options,
    });

    // Phase 3: Persist PayOS outcome atomically with row lock & webhook race protection
    const phase3Client = await db.getClient();
    try {
      await phase3Client.query('BEGIN');
      const freshRefund = await refundsRepository.findByIdForUpdate(refundId, phase3Client);
      const lockedAttempt = freshRefund?.payout_snapshot || null;

      const freshAudit = Array.isArray(freshRefund?.audit_trail) ? freshRefund.audit_trail : [];
      const alreadyFinalizedByWebhook =
        freshRefund?.status === 'REFUNDED' &&
        freshAudit.some((e) => e && e.action === 'FINALIZE_REFUND_EFFECTS');

      if (alreadyFinalizedByWebhook) {
        if (lockedAttempt && lockedAttempt.status !== 'COMPLETED') {
          await refundPayoutAttemptsRepository.markCompleted(lockedAttempt.id, {
            providerPayoutId: payosResult.payoutId || lockedAttempt.provider_payout_id,
          }, phase3Client);
        }
        await phase3Client.query('COMMIT');
        return this.mapRefund(freshRefund);
      }

      if (!payosResult.success) {
        // CRITICAL: Uncertain transport/timeout/5xx/606/429 MUST enter RECONCILING, NEVER FAILED!
        if (payosResult.uncertain) {
          if (lockedAttempt) {
            await refundPayoutAttemptsRepository.markReconciling(lockedAttempt.id, {
              errorCategory: payosResult.errorCategory,
              providerErrorCode: payosResult.errorCode,
              providerErrorDesc: payosResult.error,
              nextReconcileSeconds: 30,
            }, phase3Client);
          }

          const reconcilingRefund = await refundsRepository.updateStatus(
            refundId,
            {
              status: 'RECONCILING',
              execution_mode: 'PAYOS_AUTO',
              failure_code: payosResult.errorCode || 'RECONCILING',
              reconcile_note: payosResult.error || 'Giao dịch hoàn tiền đang được đối soát với payOS.',
              processed_by_id: reviewerId,
              reviewed_at: freshRefund?.reviewed_at || new Date(),
              audit_trail: [
                ...freshAudit,
                {
                  role: 'SYSTEM',
                  action: 'PAYOS_REFUND_RECONCILING',
                  error_code: payosResult.errorCode,
                  category: payosResult.errorCategory,
                  timestamp: new Date().toISOString(),
                },
              ],
            },
            phase3Client,
          );

          await paymentAuditService.record({
            actorId: reviewerId,
            actorRole: 'SYSTEM',
            organizerId: effectiveChannel?.organizer_id || freshRefund.event_organizer_id || freshRefund.organizer_id,
            action: AuditActions.REFUND_RECONCILED,
            refundId,
            outcome: 'FAILURE',
            failureReason: payosResult.error,
            client: phase3Client,
          });

          await phase3Client.query('COMMIT');
          return this.mapRefund(reconcilingRefund);
        }

        if (lockedAttempt) {
          await refundPayoutAttemptsRepository.markFailed(lockedAttempt.id, {
            errorCategory: payosResult.errorCategory,
            providerErrorCode: payosResult.errorCode,
            providerErrorDesc: payosResult.error,
          }, phase3Client);
        }

        await refundsRepository.updateStatus(
          refundId,
          {
            status: 'FAILED',
            failure_code: payosResult.errorCode || 'GATEWAY_ERROR',
            organizer_note: payosResult.error,
            processed_by_id: reviewerId,
            reviewed_at: freshRefund?.reviewed_at || new Date(),
            audit_trail: [
              ...freshAudit,
              {
                role: 'SYSTEM',
                action: 'PAYOS_REFUND_FAILED',
                error_code: payosResult.errorCode || 'GATEWAY_ERROR',
                error: payosResult.error,
                timestamp: new Date().toISOString(),
              },
            ],
          },
          phase3Client,
        );
        await paymentAuditService.record({
          actorId: reviewerId,
          actorRole: 'SYSTEM',
          organizerId: effectiveChannel?.organizer_id || freshRefund.event_organizer_id || freshRefund.organizer_id,
          action: AuditActions.REFUND_FAILED,
          refundId,
          outcome: 'FAILURE',
          failureReason: payosResult.error,
          client: phase3Client,
        });
        await phase3Client.query('COMMIT');

        throw new AppError(
          payosResult.error,
          400,
          payosResult.errorCode || 'GATEWAY_ERROR',
        );
      }

      if (payosResult.pendingConfirmation) {
        if (lockedAttempt) {
          await refundPayoutAttemptsRepository.markSubmittedOrProcessing(lockedAttempt.id, {
            status: 'PROCESSING',
            providerPayoutId: payosResult.payoutId || null,
          }, phase3Client);
        }
        const processingRefund = await refundsRepository.updateStatus(
          refundId,
          {
            status: 'PROCESSING',
            execution_mode: 'PAYOS_AUTO',
            gateway_refund_ref: payosResult.payoutId || payosResult.referenceId || preparedAttempt.reference_id,
            organizer_transaction_ref: payosResult.transactionId || null,
            organizer_note: finalNote || `Đã gửi lệnh chi hộ PayOS (${payosResult.transactionId || payosResult.payoutId}), đang chờ PayOS xác nhận hoàn tất.`,
            processed_by_id: reviewerId,
            reviewed_at: freshRefund?.reviewed_at || new Date(),
            audit_trail: [
              ...freshAudit,
              {
                role: 'SYSTEM',
                action: 'PAYOS_REFUND_PROCESSING',
                payout_id: payosResult.payoutId || null,
                reference_id: payosResult.referenceId || null,
                transaction_id: payosResult.transactionId || null,
                timestamp: new Date().toISOString(),
              },
            ],
          },
          phase3Client,
        );
        await phase3Client.query('COMMIT');
        return this.mapRefund(processingRefund);
      }

      if (lockedAttempt) {
        await refundPayoutAttemptsRepository.markCompleted(lockedAttempt.id, {
          providerPayoutId: payosResult.payoutId || null,
        }, phase3Client);
      }
      if (effectiveChannel?.id) {
        await phase3Client.query(
          `UPDATE organizer_payment_channels SET payout_verification_level = 'FULL_SIGNATURE_VERIFIED' WHERE id = $1`,
          [effectiveChannel.id],
        ).catch(() => {});
      }

      const gatewayTxRef = payosResult.transactionId;
      const gatewayRef = payosResult.payoutId || payosResult.referenceId || gatewayTxRef;
      const completedNote = finalNote || `Đã hoàn tiền tự động qua PayOS (Mã GD: ${gatewayTxRef})`;

      const { refund: updated, alreadyFinalized } = await this.finalizeRefundSuccessInTx(phase3Client, freshRefund, {
        finalRefundAmount: requestedAmount,
        note: completedNote,
        proofUrl: finalProofUrl,
        transactionRef: gatewayTxRef,
        gatewayRef,
        reviewerId,
        actorRole: userRole,
        source: 'PAYOS_AUTO',
      });

      await phase3Client.query('COMMIT');

      if (!alreadyFinalized) {
        this._dispatchRefundSuccessNotification(freshRefund, updated, payload.refund_method || 'PAYOS');
      }

      return this.mapRefund(updated);
    } catch (error) {
      await phase3Client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      phase3Client.release();
    }
  }

  /**
   * Handles PayOS Payout webhook asynchronously with strict HMAC verification,
   * Bank Snapshot cross-verification, state machine guards & idempotency.
   */
  async handlePayosPayoutWebhook(payload = {}, headers = {}) {
    const data = payload?.data || payload || {};
    const signature = headers?.['x-signature'] || headers?.['X-Signature'] || payload?.signature;

    const payoutId = data.id || null;
    const referenceId = data.referenceId || data.reference || null;
    const firstTx = Array.isArray(data.transactions) ? data.transactions[0] : null;
    const txRef = firstTx?.id || firstTx?.reference || data.transactionId || data.transaction_id || null;
    const refundId = data.refundId || data.refund_id || null;

    if (!payoutId && !referenceId && !txRef && !refundId) {
      throw new AppError('Thiếu mã tham chiếu hoàn tiền PayOS.', 400, ErrorCodes.INVALID_INPUT);
    }

    const matchedAttempt = await refundPayoutAttemptsRepository.findByReferenceOrProviderId(referenceId, payoutId);
    const matchedRefund = matchedAttempt
      ? await refundsRepository.findById(matchedAttempt.refund_id)
      : await refundsRepository.findByGatewayOrTransactionRef({
          payoutId,
          referenceId,
          txRef,
          refundId,
        });

    if (!matchedRefund) {
      throw new AppError('Không tìm thấy yêu cầu hoàn tiền tương ứng.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const paymentOrder = await refundsRepository.findPaymentOrderWithChannel(matchedRefund.order_id);
    const effectiveChannel = await this._resolvePayosChannelForRefund(matchedRefund, paymentOrder);
    const channelId = matchedAttempt?.payment_channel_id || effectiveChannel?.id || null;

    const organizerPaymentsService = require('../organizer-payments/organizerPayments.service');
    let checksumCandidates = [];
    if (channelId) {
      checksumCandidates = await organizerPaymentsService.getCandidateChecksumKeys({
        channelId,
        channelType: 'PAYOUT',
        preferredVersion: matchedAttempt?.payout_channel_version || null,
      });
    } else if (effectiveChannel?.organizer_id || matchedRefund.event_organizer_id) {
      const creds = await organizerPaymentsService.getDecryptedCredentials(
        effectiveChannel?.organizer_id || matchedRefund.event_organizer_id,
      ).catch(() => null);
      if (creds?.payout?.checksumKey) checksumCandidates.push(creds.payout.checksumKey);
      if (creds?.checksumKey) checksumCandidates.push(creds.checksumKey);
    }

    const uniqueKeys = [...new Set(checksumCandidates.filter(Boolean))];
    const signatureValid =
      Boolean(signature) &&
      uniqueKeys.some((key) => payosRefundService.verifyPayoutWebhookSignature(data, signature, key));

    if (!signatureValid) {
      logger.warn(`[PAYOS_PAYOUT_WEBHOOK] Invalid signature refundId=${matchedRefund.id}`);
      throw new AppError('Invalid PayOS payout webhook signature', 400, ErrorCodes.INVALID_INPUT);
    }

    const client = await db.getClient();
    let updatedRefund = null;
    let shouldNotifySuccess = false;
    let webhookStatusResult = 'PROCESSING';

    try {
      await client.query('BEGIN');

      const lockedRefund = await refundsRepository.findByIdForUpdate(matchedRefund.id, client);
      if (!lockedRefund) {
        throw new AppError('Không tìm thấy yêu cầu hoàn tiền.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
      }

      const lockedAttempt =
        lockedRefund?.payout_snapshot ||
        (await refundPayoutAttemptsRepository.findLatestByRefundIdForUpdate(lockedRefund.id, client));

      const existingAudit = Array.isArray(lockedRefund.audit_trail) ? lockedRefund.audit_trail : [];
      const alreadyEffectsApplied = existingAudit.some(
        (entry) => entry && entry.action === 'FINALIZE_REFUND_EFFECTS',
      );

      if (lockedRefund.status === 'REFUNDED' && alreadyEffectsApplied) {
        if (lockedAttempt && lockedAttempt.status !== 'COMPLETED') {
          await refundPayoutAttemptsRepository.markCompleted(lockedAttempt.id, {
            providerPayoutId: payoutId || lockedAttempt.provider_payout_id,
          }, client);
        }
        await client.query('COMMIT');
        return {
          ok: true,
          idempotent: true,
          status: 'REFUNDED',
          refund_id: lockedRefund.id,
        };
      }

      // Financial & Bank Snapshot cross-verification (when attempt snapshot exists)
      const webhookAmount = firstTx?.amount ?? data.amount ?? null;
      const webhookToAcc = firstTx?.toAccountNumber ?? data.toAccountNumber ?? null;
      const webhookToBin = firstTx?.toBin ?? data.toBin ?? null;
      let mismatchReason = null;

      if (lockedAttempt) {
        if (webhookAmount !== null && webhookAmount !== undefined) {
          if (Math.abs(Number(webhookAmount) - Number(lockedAttempt.refund_amount)) > 1) {
            mismatchReason = `Sai lệch số tiền webhook: expected=${lockedAttempt.refund_amount}, got=${webhookAmount}`;
          }
        }
        if (!mismatchReason && webhookToAcc && lockedAttempt.destination_account_number_encrypted) {
          const expectedAcc = decryptRefundBankAccount(lockedAttempt.destination_account_number_encrypted, [
            lockedAttempt.organizer_id,
            'platform',
          ]);
          if (expectedAcc && String(webhookToAcc).trim() !== String(expectedAcc).trim()) {
            mismatchReason = 'Sai lệch số tài khoản nhận tiền so với Bank Snapshot';
          }
        }
        if (!mismatchReason && webhookToBin && lockedAttempt.destination_bank_bin) {
          const resolvedBin = resolveBankBin(webhookToBin) || String(webhookToBin).trim();
          if (resolvedBin !== String(lockedAttempt.destination_bank_bin).trim()) {
            mismatchReason = `Sai lệch mã ngân hàng BIN: expected=${lockedAttempt.destination_bank_bin}, got=${resolvedBin}`;
          }
        }
      } else if (webhookAmount !== null && webhookAmount !== undefined) {
        if (Math.abs(Number(webhookAmount) - Number(lockedRefund.refund_amount)) > 1) {
          mismatchReason = `Sai lệch số tiền webhook: expected=${lockedRefund.refund_amount}, got=${webhookAmount}`;
        }
      }

      if (mismatchReason) {
        if (lockedAttempt) {
          await refundPayoutAttemptsRepository.recordReconcileRetry(lockedAttempt.id, {
            reconcileAttempts: Number(lockedAttempt.reconcile_attempts || 0) + 1,
            nextReconcileSeconds: 3600,
            needsManualReview: true,
            errorCategory: 'FINANCIAL_MISMATCH',
            providerErrorCode: 'WEBHOOK_SNAPSHOT_MISMATCH',
            providerErrorDesc: mismatchReason,
          }, client);
        }
        updatedRefund = await refundsRepository.updateStatus(
          lockedRefund.id,
          {
            status: 'RECONCILING',
            reconcile_note: `Webhook có chữ ký hợp lệ nhưng dữ liệu tài chính không khớp: ${mismatchReason}`,
            audit_trail: [
              ...existingAudit,
              {
                role: 'SYSTEM',
                action: 'PAYOS_WEBHOOK_FINANCIAL_MISMATCH',
                reason: mismatchReason,
                timestamp: new Date().toISOString(),
              },
            ],
          },
          client,
        );
        await paymentAuditService.record({
          organizerId: lockedRefund.event_organizer_id || lockedRefund.organizer_id,
          refundId: lockedRefund.id,
          action: AuditActions.REFUND_RECONCILED,
          outcome: 'FAILURE',
          failureReason: mismatchReason,
          client,
        });
        await client.query('COMMIT');
        await notificationsService.notifyAdmins({
          title: `Cảnh báo sai lệch Webhook hoàn tiền #${lockedRefund.refund_code || lockedRefund.id.slice(0, 8)}`,
          content: `Webhook PayOS có chữ ký hợp lệ nhưng ${mismatchReason}. Giao dịch đã được chuyển sang RECONCILING.`,
          type: 'REFUND',
          eventId: lockedRefund.event_id,
        }).catch(() => {});
        return {
          ok: true,
          mismatchDetected: true,
          status: 'RECONCILING',
          refund_id: lockedRefund.id,
        };
      }

      if (!refundStateMachine.canWebhookOrWorkerFinalize(lockedRefund)) {
        await client.query('COMMIT');
        return {
          ok: true,
          ignored: true,
          status: lockedRefund.status,
          refund_id: lockedRefund.id,
        };
      }

      const rawCode = data.code ?? payload.code;
      const approvalState = String(data.approvalState || data.status || '').toUpperCase();
      const txState = String(firstTx?.state || '').toUpperCase();

      const failedStates = new Set(['FAILED', 'REJECTED', 'CANCELLED']);
      const pendingStates = new Set(['PENDING', 'PROCESSING', 'DRAFTING', 'WAITING']);
      const successStates = new Set(['COMPLETED', 'SUCCEEDED', 'SUCCESS', 'PAID']);

      const isFailure =
        failedStates.has(approvalState) ||
        failedStates.has(txState) ||
        (rawCode !== undefined && rawCode !== null && String(rawCode) !== '00' && String(rawCode) !== '0');

      const isPending =
        !isFailure &&
        (pendingStates.has(approvalState) || pendingStates.has(txState));

      const isSuccess =
        !isFailure &&
        !isPending &&
        (successStates.has(approvalState) || successStates.has(txState) || String(rawCode) === '00');

      if (isFailure) {
        const failReason = firstTx?.errorMessage || data.desc || payload.desc || 'PayOS xác nhận giao dịch hoàn tiền thất bại.';
        const failCode = firstTx?.errorCode || approvalState || txState || String(rawCode || 'PAYOS_FAILED');
        if (lockedAttempt) {
          await refundPayoutAttemptsRepository.markFailed(lockedAttempt.id, {
            errorCategory: 'DEFINITE_PROVIDER_FAILURE',
            providerErrorCode: failCode,
            providerErrorDesc: failReason,
          }, client);
        }
        updatedRefund = await refundsRepository.updateStatus(
          lockedRefund.id,
          {
            status: 'FAILED',
            failure_code: failCode,
            organizer_note: failReason,
            gateway_refund_ref: payoutId || referenceId || lockedRefund.gateway_refund_ref,
            organizer_transaction_ref: txRef || lockedRefund.organizer_transaction_ref,
            audit_trail: [
              ...existingAudit,
              {
                role: 'SYSTEM',
                action: 'PAYOS_WEBHOOK_FAILED',
                failure_code: failCode,
                reason: failReason,
                timestamp: new Date().toISOString(),
              },
            ],
          },
          client,
        );
        await paymentAuditService.record({
          organizerId: lockedRefund.event_organizer_id || lockedRefund.organizer_id,
          refundId: lockedRefund.id,
          action: AuditActions.REFUND_FAILED,
          outcome: 'FAILURE',
          failureReason: failReason,
          client,
        });
        webhookStatusResult = 'FAILED';
      } else if (isSuccess) {
        if (lockedAttempt) {
          await refundPayoutAttemptsRepository.markCompleted(lockedAttempt.id, {
            providerPayoutId: payoutId || lockedAttempt.provider_payout_id,
          }, client);
        }
        if (channelId) {
          await client.query(
            `UPDATE organizer_payment_channels SET payout_verification_level = 'FULL_SIGNATURE_VERIFIED' WHERE id = $1`,
            [channelId],
          ).catch(() => {});
        }
        const resolvedTxRef = txRef || lockedRefund.organizer_transaction_ref || payoutId || referenceId;
        const resolvedGatewayRef = payoutId || referenceId || lockedRefund.gateway_refund_ref || resolvedTxRef;
        const expectedAmount = lockedAttempt ? Number(lockedAttempt.refund_amount) : Number(lockedRefund.refund_amount);
        const { refund: finalized, alreadyFinalized } = await this.finalizeRefundSuccessInTx(client, lockedRefund, {
          finalRefundAmount: expectedAmount,
          note: lockedRefund.organizer_note || `Đã hoàn tiền tự động qua PayOS (Mã GD: ${resolvedTxRef})`,
          transactionRef: resolvedTxRef,
          gatewayRef: resolvedGatewayRef,
          actorRole: 'SYSTEM',
          source: 'PAYOS_WEBHOOK',
        });
        updatedRefund = finalized;
        shouldNotifySuccess = !alreadyFinalized;
        webhookStatusResult = 'REFUNDED';
      } else {
        if (lockedAttempt) {
          await refundPayoutAttemptsRepository.markSubmittedOrProcessing(lockedAttempt.id, {
            status: 'PROCESSING',
            providerPayoutId: payoutId || lockedAttempt.provider_payout_id,
          }, client);
        }
        updatedRefund = await refundsRepository.updateStatus(
          lockedRefund.id,
          {
            status: 'PROCESSING',
            gateway_refund_ref: payoutId || referenceId || lockedRefund.gateway_refund_ref,
            organizer_transaction_ref: txRef || lockedRefund.organizer_transaction_ref,
            audit_trail: [
              ...existingAudit,
              {
                role: 'SYSTEM',
                action: 'PAYOS_WEBHOOK_PROCESSING',
                approval_state: approvalState || null,
                tx_state: txState || null,
                timestamp: new Date().toISOString(),
              },
            ],
          },
          client,
        );
        webhookStatusResult = 'PROCESSING';
      }

      await client.query('COMMIT');

      if (shouldNotifySuccess && updatedRefund) {
        this._dispatchRefundSuccessNotification(matchedRefund, updatedRefund, 'PAYOS');
      }

      return {
        ok: true,
        idempotent: false,
        status: webhookStatusResult,
        refund_id: matchedRefund.id,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Manually or automatically syncs an in-flight PROCESSING / RECONCILING refund with PayOS Payout status API.
   */
  async syncPayosRefundStatus(refundId, userId, userRole = 'ORGANIZER') {
    const refund = await refundsRepository.findById(refundId);
    if (!refund) {
      throw new AppError('Không tìm thấy yêu cầu hoàn tiền.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const roleUpper = String(userRole || '').toUpperCase();
    if (roleUpper !== 'ADMIN' && roleUpper !== 'SUPER_ADMIN') {
      const isOwner =
        refund.organizer_id === userId ||
        (refund.event_id && (await refundsRepository.isEventOwnedByUser(refund.event_id, userId)));
      if (!isOwner) {
        throw new AppError('Yêu cầu hoàn tiền không thuộc sự kiện của bạn.', 403, ErrorCodes.AUTH_FORBIDDEN);
      }
    }

    if (!['PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED', 'RECONCILING'].includes(refund.status)) {
      return this.mapRefund(refund);
    }

    const latestAttempt = await refundPayoutAttemptsRepository.findLatestByRefundIdForUpdate(refundId, db);
    const paymentOrder = await refundsRepository.findPaymentOrderWithChannel(refund.order_id);
    const effectiveChannel = await this._resolvePayosChannelForRefund(refund, paymentOrder);
    const organizerId = latestAttempt?.organizer_id || effectiveChannel?.organizer_id || refund.organizer_id;

    const statusRes = await payosRefundService.getPayoutStatus({
      payoutId: latestAttempt?.provider_payout_id || refund.gateway_refund_ref,
      referenceId: latestAttempt?.reference_id || refund.organizer_transaction_ref || refund.gateway_refund_ref,
      organizerId,
      channel: effectiveChannel,
      channelId: latestAttempt?.payment_channel_id || effectiveChannel?.id || null,
      payoutChannelVersion: latestAttempt?.payout_channel_version || null,
    });

    if (!statusRes.success || statusRes.state === 'UNKNOWN') {
      throw new AppError(
        statusRes.error || 'Không thể kiểm tra trạng thái giao dịch từ PayOS.',
        400,
        statusRes.errorCode || 'PAYOS_STATUS_ERROR',
      );
    }

    const client = await db.getClient();
    let updated = null;
    let notify = false;

    try {
      await client.query('BEGIN');
      const locked = await refundsRepository.findByIdForUpdate(refundId, client);
      const lockedAttempt = locked?.payout_snapshot || null;
      const audit = Array.isArray(locked?.audit_trail) ? locked.audit_trail : [];

      if (locked.status === 'REFUNDED' && audit.some((e) => e?.action === 'FINALIZE_REFUND_EFFECTS')) {
        await client.query('COMMIT');
        return this.mapRefund(locked);
      }

      if (statusRes.state === 'COMPLETED') {
        if (lockedAttempt) {
          await refundPayoutAttemptsRepository.markCompleted(lockedAttempt.id, {
            providerPayoutId: statusRes.payoutId || lockedAttempt.provider_payout_id,
          }, client);
        }
        const res = await this.finalizeRefundSuccessInTx(client, locked, {
          finalRefundAmount: lockedAttempt ? Number(lockedAttempt.refund_amount) : locked.refund_amount,
          note: `Đã hoàn tiền tự động qua PayOS (Mã GD: ${statusRes.transactionId || locked.organizer_transaction_ref})`,
          transactionRef: statusRes.transactionId || locked.organizer_transaction_ref,
          gatewayRef: statusRes.payoutId || locked.gateway_refund_ref,
          actorRole: 'SYSTEM',
          source: 'PAYOS_STATUS_SYNC',
        });
        updated = res.refund;
        notify = !res.alreadyFinalized;
      } else if (statusRes.state === 'FAILED') {
        if (lockedAttempt) {
          await refundPayoutAttemptsRepository.markFailed(lockedAttempt.id, {
            errorCategory: 'DEFINITE_PROVIDER_FAILURE',
            providerErrorCode: statusRes.errorCode || 'PAYOS_FAILED',
            providerErrorDesc: statusRes.error || 'Giao dịch chi hộ PayOS thất bại.',
          }, client);
        }
        updated = await refundsRepository.updateStatus(
          refundId,
          {
            status: 'FAILED',
            failure_code: statusRes.errorCode || 'PAYOS_FAILED',
            organizer_note: statusRes.error || 'Giao dịch chi hộ PayOS thất bại.',
            reconcile_note: null,
            audit_trail: [
              ...audit,
              {
                role: 'SYSTEM',
                action: 'PAYOS_STATUS_SYNC_FAILED',
                error_code: statusRes.errorCode,
                timestamp: new Date().toISOString(),
              },
            ],
          },
          client,
        );
      } else {
        updated = locked;
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    if (notify && updated) {
      this._dispatchRefundSuccessNotification(refund, updated, 'PAYOS');
    }

    return this.mapRefund(updated);
  }

  /**
   * Batch process multiple refund requests for an organizer
   * (e.g. bulk pay via PayOS or bulk confirm manual bank transfer)
   */
  async batchProcessRefundsByOrganizer(
    organizerUserId,
    refundIds,
    payload,
    reviewerId,
    userRole = 'ORGANIZER',
  ) {
    if (payload?.refund_method && payload.refund_method !== 'PAYOS') {
      throw new AppError(
        'Xử lý hàng loạt chỉ hỗ trợ phương thức "Hoàn tiền tự động qua PayOS". Với hình thức chuyển khoản thủ công, Ban tổ chức vui lòng xử lý từng yêu cầu để nhập mã giao dịch và tải lên biên lai đối soát theo đúng quy định.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    const results = {
      total: refundIds.length,
      successCount: 0,
      refundedCount: 0,
      processingCount: 0,
      failedCount: 0,
      items: [],
    };

    for (const refundId of refundIds) {
      try {
        const item = await this.processRefundByOrganizer(
          organizerUserId,
          refundId,
          payload,
          reviewerId,
          userRole,
        );
        results.successCount += 1;
        if (item?.status === 'PROCESSING' || item?.status === 'REFUND_PROCESSING') {
          results.processingCount += 1;
        } else {
          results.refundedCount += 1;
        }
        results.items.push({ id: refundId, success: true, data: item });
      } catch (err) {
        results.failedCount += 1;
        results.items.push({ id: refundId, success: false, error: err.message || 'Lỗi xử lý yêu cầu' });
      }
    }

    return results;
  }

  mapRefund(row) {
    if (!row) return null;

    const bankAccountNumber = row.bank_account_number
      ? decryptRefundBankAccount(row.bank_account_number, [
          row.organizer_id,
          row.event_organizer_id,
          row.order_organizer_id,
          'platform',
        ])
      : row.bank_account_number;

    const bankName = resolveBankName(row.bank_name) || row.bank_name;

    return {
      id: row.id,
      order_id: row.order_id,
      ticket_id: row.ticket_id,
      event_id: row.event_id,
      customer_id: row.customer_id,
      organizer_id: row.organizer_id,
      organizer_name: row.organizer_name || 'Ban tổ chức',
      refund_amount: Number(row.refund_amount || 0),
      reason: row.reason,
      status: row.status,
      refund_method: row.refund_method,
      bank_name: bankName,
      bank_account_number: bankAccountNumber,
      bank_account_name: row.bank_account_name,
      organizer_note: row.organizer_note,
      proof_url: signDocumentUrlForView(row.organizer_proof_url),
      transaction_ref: row.organizer_transaction_ref,
      gateway_refund_ref: row.gateway_refund_ref,
      failure_code: row.failure_code,
      reconcile_note: row.reconcile_note || null,
      retry_count: Number(row.retry_count || 0),
      processed_by_id: row.processed_by_id,
      execution_mode: row.execution_mode,
      refund_destination_source: row.refund_destination_source,
      reschedule_request_id: row.reschedule_request_id || null,
      refund_origin: row.refund_origin || 'CUSTOMER_STANDARD',
      customer_confirmed_bank_at: row.customer_confirmed_bank_at,
      auto_closed_at: row.auto_closed_at,
      order_ticket_count: row.order_ticket_count ? Number(row.order_ticket_count) : 1,
      ready_at: row.ready_at,
      due_at: row.due_at,
      disputed: Boolean(row.disputed),
      dispute_reason: row.dispute_reason,
      disputed_at: row.disputed_at,
      audit_trail: row.audit_trail,
      requested_at: row.requested_at,
      reviewed_at: row.reviewed_at,
      refunded_at: row.refunded_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
      event: {
        id: row.event_id,
        title: row.event_title,
        banner_url: row.event_banner_url,
        start_time: row.event_start_time,
        end_time: row.event_end_time,
        refund_policy:
          typeof row.event_refund_policy === 'string'
            ? JSON.parse(row.event_refund_policy)
            : row.event_refund_policy || {},
      },
      order: {
        id: row.order_id,
        order_code: row.order_code,
        subtotal: Number(row.order_subtotal || 0),
        discount_amount: Number(row.order_discount_amount || 0),
        total_amount: Number(row.order_total_amount || 0),
        status: row.order_status,
      },
      ticket: row.ticket_id
        ? {
            id: row.ticket_id,
            ticket_code: row.ticket_code,
            status: row.ticket_status,
            unit_price: Number(row.ticket_unit_price || row.ticket_type_price || 0),
            final_price: row.ticket_final_price != null ? Number(row.ticket_final_price) : null,
            checked_in_at: row.checked_in_at,
            ticket_type: {
              name: row.ticket_type_name,
              price: Number(row.ticket_type_price || 0),
            },
          }
        : null,
      customer: {
        id: row.customer_id,
        full_name: row.customer_name,
        email: row.customer_email,
        phone: row.customer_phone,
      },
      processed_by: row.processed_by_id
        ? {
            id: row.processed_by_id,
            full_name: row.processed_by_name,
          }
        : null,
    };
  }

  /**
   * Preview refund eligibility & amount calculation for a customer ticket/order
   */
  async previewRefund(customerId, ticketId, orderId = null) {
    const data = await refundsRepository.getRefundContext(customerId, orderId, ticketId);
    if (!data || data.customer_id !== customerId) {
      throw new AppError(
        'Đơn hàng hoặc vé không tồn tại hoặc không thuộc về bạn.',
        404,
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }

    const existing = await refundsRepository.findExistingActiveRefund(
      data.order_id,
      data.ticket_id || ticketId,
    );

    const validation = refundRuleEngine.evaluateEligibility({
      ticket: data.ticket_id
        ? {
            id: data.ticket_id,
            customer_id: data.customer_id,
            status: data.ticket_status,
            checked_in_at: data.checked_in_at,
            session_seat_id: data.session_seat_id,
            session_start_time: data.session_start_time,
            session_end_time: data.session_end_time,
            final_price: data.ticket_final_price,
            unit_price: data.ticket_unit_price,
            ticket_source: data.ticket_source,
            payable_price: data.ticket_payable_price,
            refund_policy_snapshot: data.ticket_refund_policy_snapshot,
          }
        : null,
      order: {
        id: data.order_id,
        user_id: data.customer_id,
        status: data.order_status,
        total_amount: data.order_total_amount,
        subtotal: data.order_subtotal,
        discount_amount: data.order_discount_amount,
        refunded_amount: data.order_refunded_amount,
        platform_fee: data.order_platform_fee,
      },
      event: {
        id: data.event_id,
        start_time: data.event_start_time,
        end_time: data.event_end_time,
        refund_policy: data.event_refund_policy,
      },
      activeRefund: existing,
      customerId,
      validateReason: false,
    });

    // Resolve original verified payment bank info if available for preview display
    let originalBankInfo = null;
    let paidViaIntermediary = false;
    try {
      const { rows: poRows } = await db.query(
        `
        SELECT po.*
        FROM payment_orders po
        WHERE po.order_id = $1 AND po.status = 'PAID'
        ORDER BY po.paid_at DESC NULLS LAST, po.created_at DESC
        LIMIT 1
        `,
        [data.order_id],
      );
      if (poRows[0]) {
        const directBank = extractDirectPayerBankInfo(poRows[0], [data.organizer_id]);
        paidViaIntermediary = directBank.isIntermediary;
        if (directBank.accountNumber || directBank.accountHolder || directBank.bankName) {
          originalBankInfo = {
            bank_name: directBank.bankName || null,
            account_number: directBank.isIntermediary ? null : directBank.accountNumber || null,
            account_holder: directBank.accountHolder || null,
          };
        }
      }
    } catch (_) {}

    const requiresBankInfo = Boolean(
      (paidViaIntermediary || !originalBankInfo?.account_number) &&
      Number(validation.refundableAmount || 0) > 0,
    );

    return {
      eligible: validation.eligible,
      days_before_event: validation.daysBeforeEvent ?? null,
      refund_rate: validation.refundRate ?? 0,
      paid_amount: validation.actualPaid ?? 0,
      refund_amount: validation.refundableAmount ?? 0,
      reason: validation.reason ?? null,
      error_code: validation.errorCode ?? null,
      policy_text: validation.policyText,
      refund_notes: validation.policy?.refund_notes || null,
      rule_matched: validation.ruleMatched || null,
      ticket_code: data.ticket_code || null,
      event_title: data.event_title || null,
      original_bank_info: originalBankInfo,
      paid_via_intermediary: paidViaIntermediary,
      requires_bank_info: requiresBankInfo,
    };
  }
}

module.exports = new RefundsService();
