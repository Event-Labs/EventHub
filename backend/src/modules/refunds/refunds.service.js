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
const refundRuleEngine = require('./refundRuleEngine');
const payosRefundService = require('./payosRefund.service');
const notificationsService = require('../notifications/notifications.service');
const { buildRefundConfirmationEmail } = require('./refundConfirmationEmail.service');
const { resolveBankName, resolveBankBin, BIN_TO_BANK_NAME } = require('../../common/utils/bankHelper');
const { extractDirectPayerBankInfo, isIntermediaryPayerAccount } = require('./refundAccountHelper');

class RefundsService {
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
      ticket_id = data.ticket_id || ticket_id || null;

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
          organizer_id: latest.organizer_id || paymentOrder?.organizer_id,
          client_id: latest.client_id || paymentOrder?.client_id,
          api_key_encrypted: latest.api_key_encrypted || paymentOrder?.api_key_encrypted,
          checksum_key_encrypted: latest.checksum_key_encrypted || paymentOrder?.checksum_key_encrypted,
          payout_client_id: latest.payout_client_id ?? paymentOrder?.payout_client_id,
          payout_api_key_encrypted: latest.payout_api_key_encrypted ?? paymentOrder?.payout_api_key_encrypted,
          payout_checksum_key_encrypted: latest.payout_checksum_key_encrypted ?? paymentOrder?.payout_checksum_key_encrypted,
          payout_status: latest.payout_status ?? paymentOrder?.payout_status,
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
          // Only release seat back to AVAILABLE if its seat belongs to the session's current seat_map
          const { rows: [seatCheck] } = await client.query(
            `SELECT ss.id
             FROM session_seats ss
             JOIN event_sessions es ON es.id = ss.event_session_id
             JOIN seats s ON s.id = ss.seat_id
             WHERE ss.id = $1 AND (es.seat_map_id IS NULL OR s.seat_map_id = es.seat_map_id)`,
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
          `UPDATE session_seats
           SET status = 'AVAILABLE', held_by = NULL, held_until = NULL, order_id = NULL
           WHERE order_id = $1 AND status != 'AVAILABLE'`,
          [lockedRefund.order_id],
        );

        if (invalidatedTickets.length > 0) {
          await client.query(
            `UPDATE order_items
             SET refunded_amount = COALESCE(final_price, unit_price * quantity)
             WHERE order_id = $1`,
            [lockedRefund.order_id],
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
      if (remainingActive === 0) {
        await client.query(
          `UPDATE orders SET status = 'REFUNDED', updated_at = NOW() WHERE id = $1`,
          [lockedRefund.order_id],
        );
        if (lockedOrder?.promo_code_id) {
          await ordersRepository.revertPromoCodeUsageForOrder(lockedRefund.order_id, client);
        }
      } else {
        // Partial refund: keep remaining valid tickets usable and keep voucher consumed on the order
        const { rows: otherOpenRefunds } = await client.query(
          `SELECT 1 FROM refund_requests
           WHERE order_id = $1 AND id != $2
             AND status IN ('PENDING', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING', 'SUBMITTED')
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
        audit_trail: nextAudit,
      },
      client,
    );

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
      const note = payload.organizer_note || payload.reject_reason || payload.note;

      // ─────────────────────────────────────────────────────────────
      // Case 1: Organizer REJECTS Request
      // ─────────────────────────────────────────────────────────────
      if (action === 'REJECT') {
        if (refund.refund_origin === 'EVENT_RESCHEDULED' || refund.reschedule_request_id) {
          throw new AppError(
            'Không thể từ chối yêu cầu hoàn tiền phát sinh từ dời lịch sự kiện.',
            400,
            ErrorCodes.INVALID_INPUT,
          );
        }
        if (!['PENDING', 'FAILED', 'APPROVED', 'PROCESSING', 'REFUND_PROCESSING'].includes(refund.status)) {
          throw new AppError(
            'Yêu cầu này đã được xử lý bởi người dùng khác hoặc đã hoàn tất.',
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
        if (!['PENDING', 'FAILED', 'PROCESSING', 'REFUND_PROCESSING', 'APPROVED'].includes(refund.status)) {
          throw new AppError(
            'Yêu cầu này đã được xử lý bởi người dùng khác hoặc đã hoàn tất.',
            409,
            ErrorCodes.REFUND_ALREADY_PROCESSED,
          );
        }

        isManual = action === 'REFUND' || action === 'CONFIRM_REFUNDED' || refund_method === 'MANUAL_BANK_TRANSFER' || Boolean(proof_url || transaction_ref);
        finalTransactionRef = transaction_ref || null;
        finalProofUrl = unwrapPrivateDocumentUrl(proof_url) || null;
        finalNote = note;
        requestedAmount = payload.final_refund_amount || refund.refund_amount;

        if (isManual) {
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
        // Phase 1: Transition refund to PROCESSING (REFUND_PROCESSING) while keeping ticket & inventory locked
        if (
          refund.execution_mode === 'PAYOS_AUTO' &&
          refund.gateway_refund_ref &&
          ['PROCESSING', 'REFUND_PROCESSING'].includes(refund.status) &&
          !options.forceRetry
        ) {
          throw new AppError(
            'Lệnh hoàn tiền qua PayOS đang được xử lý và chờ PayOS xác nhận. Vui lòng đồng bộ trạng thái hoặc chờ webhook từ PayOS.',
            409,
            ErrorCodes.CONFLICT,
          );
        }

        const nextRetryCount = refund.status === 'FAILED' ? Number(refund.retry_count || 0) + 1 : Number(refund.retry_count || 0);
        const existingAudit = Array.isArray(refund.audit_trail) ? refund.audit_trail : [];

        lockedRefund = await refundsRepository.updateStatus(
          refundId,
          {
            status: 'PROCESSING',
            execution_mode: 'PAYOS_AUTO',
            processed_by_id: reviewerId,
            reviewed_at: refund.reviewed_at || new Date(),
            retry_count: nextRetryCount,
            failure_code: null,
            audit_trail: [
              ...existingAudit,
              {
                role: userRole,
                action: 'INITIATE_PAYOS_REFUND',
                retry_count: nextRetryCount,
                timestamp: new Date().toISOString(),
              },
            ],
          },
          client,
        );

        paymentOrder = await refundsRepository.findPaymentOrderWithChannel(refund.order_id, client);
        effectiveChannel = await this._resolvePayosChannelForRefund(refund, paymentOrder, client);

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
      refundRequest: lockedRefund,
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

      const freshAudit = Array.isArray(freshRefund?.audit_trail) ? freshRefund.audit_trail : [];
      const alreadyFinalizedByWebhook =
        freshRefund?.status === 'REFUNDED' &&
        freshAudit.some((e) => e && e.action === 'FINALIZE_REFUND_EFFECTS');

      if (alreadyFinalizedByWebhook) {
        await phase3Client.query('COMMIT');
        return this.mapRefund(freshRefund);
      }

      if (!payosResult.success) {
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
        await phase3Client.query('COMMIT');

        throw new AppError(
          payosResult.error,
          400,
          payosResult.errorCode || 'GATEWAY_ERROR',
        );
      }

      if (payosResult.pendingConfirmation) {
        const processingRefund = await refundsRepository.updateStatus(
          refundId,
          {
            status: 'PROCESSING',
            execution_mode: 'PAYOS_AUTO',
            gateway_refund_ref: payosResult.payoutId || payosResult.referenceId || payosResult.transactionId,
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
   * Handles PayOS Payout webhook asynchronously with strict HMAC verification & idempotency.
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

    const matchedRefund = await refundsRepository.findByGatewayOrTransactionRef({
      payoutId,
      referenceId,
      txRef,
      refundId,
    });

    if (!matchedRefund) {
      throw new AppError('Không tìm thấy yêu cầu hoàn tiền tương ứng.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const checksumCandidates = [];
    const paymentOrder = await refundsRepository.findPaymentOrderWithChannel(matchedRefund.order_id);
    const effectiveChannel = await this._resolvePayosChannelForRefund(matchedRefund, paymentOrder);

    const orgId = effectiveChannel?.organizer_id || paymentOrder?.organizer_id || matchedRefund.organizer_id;
    if (orgId) {
      try {
        const organizerPaymentsService = require('../organizer-payments/organizerPayments.service');
        const creds = await organizerPaymentsService.getDecryptedCredentials(orgId);
        if (creds?.payout?.checksumKey) checksumCandidates.push(creds.payout.checksumKey);
        if (creds?.checksumKey) checksumCandidates.push(creds.checksumKey);
      } catch (_) {}
    }

    const tryDecryptKey = (rawVal, fieldName) => {
      if (!rawVal) return null;
      if (!fieldCrypto.isEncrypted(rawVal)) return rawVal;
      for (const candidateOrg of [orgId, matchedRefund.organizer_id, matchedRefund.event_organizer_id, 'platform']) {
        if (!candidateOrg) continue;
        try {
          const decrypted = fieldCrypto.decrypt(rawVal, candidateOrg, fieldName, { allowLegacy: true });
          if (decrypted) return decrypted;
        } catch (_) {}
      }
      return null;
    };

    const rawPayoutChecksum = tryDecryptKey(effectiveChannel?.payout_checksum_key_encrypted, 'payos_payout_checksum_key');
    const rawInboundChecksum = tryDecryptKey(effectiveChannel?.checksum_key_encrypted, 'payos_checksum_key');
    if (rawPayoutChecksum) checksumCandidates.push(rawPayoutChecksum);
    if (rawInboundChecksum) checksumCandidates.push(rawInboundChecksum);
    if (env.PLATFORM_PAYOS_CHECKSUM_KEY) checksumCandidates.push(env.PLATFORM_PAYOS_CHECKSUM_KEY);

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

      const existingAudit = Array.isArray(lockedRefund.audit_trail) ? lockedRefund.audit_trail : [];
      const alreadyEffectsApplied = existingAudit.some(
        (entry) => entry && entry.action === 'FINALIZE_REFUND_EFFECTS',
      );

      if (lockedRefund.status === 'REFUNDED' && alreadyEffectsApplied) {
        await client.query('COMMIT');
        return {
          ok: true,
          idempotent: true,
          status: 'REFUNDED',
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
        webhookStatusResult = 'FAILED';
      } else if (isSuccess) {
        const resolvedTxRef = txRef || lockedRefund.organizer_transaction_ref || payoutId || referenceId;
        const resolvedGatewayRef = payoutId || referenceId || lockedRefund.gateway_refund_ref || resolvedTxRef;
        const { refund: finalized, alreadyFinalized } = await this.finalizeRefundSuccessInTx(client, lockedRefund, {
          finalRefundAmount: data.amount || lockedRefund.refund_amount,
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
   * Manually or automatically syncs an in-flight PROCESSING refund with PayOS Payout status API.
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

    if (!['PROCESSING', 'REFUND_PROCESSING'].includes(refund.status)) {
      return this.mapRefund(refund);
    }

    const paymentOrder = await refundsRepository.findPaymentOrderWithChannel(refund.order_id);
    const effectiveChannel = await this._resolvePayosChannelForRefund(refund, paymentOrder);
    const organizerId = effectiveChannel?.organizer_id || paymentOrder?.organizer_id || refund.organizer_id;

    const statusRes = await payosRefundService.getPayoutStatus({
      payoutId: refund.gateway_refund_ref,
      referenceId: refund.organizer_transaction_ref,
      organizerId,
      channel: effectiveChannel,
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
      const audit = Array.isArray(locked?.audit_trail) ? locked.audit_trail : [];

      if (locked.status === 'REFUNDED' && audit.some((e) => e?.action === 'FINALIZE_REFUND_EFFECTS')) {
        await client.query('COMMIT');
        return this.mapRefund(locked);
      }

      if (statusRes.state === 'COMPLETED') {
        const res = await this.finalizeRefundSuccessInTx(client, locked, {
          finalRefundAmount: locked.refund_amount,
          note: `Đã hoàn tiền tự động qua PayOS (Mã GD: ${statusRes.transactionId || locked.organizer_transaction_ref})`,
          transactionRef: statusRes.transactionId || locked.organizer_transaction_ref,
          gatewayRef: statusRes.payoutId || locked.gateway_refund_ref,
          actorRole: 'SYSTEM',
          source: 'PAYOS_STATUS_SYNC',
        });
        updated = res.refund;
        notify = !res.alreadyFinalized;
      } else if (statusRes.state === 'FAILED') {
        updated = await refundsRepository.updateStatus(
          refundId,
          {
            status: 'FAILED',
            failure_code: statusRes.errorCode || 'PAYOS_FAILED',
            organizer_note: statusRes.error || 'Giao dịch chi hộ PayOS thất bại.',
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
            account_number: directBank.accountNumber
              ? `${directBank.accountNumber.slice(0, 3)}***${directBank.accountNumber.slice(-3)}`
              : null,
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
